/**
 * FRIDAY · governed memory recall
 *
 * The one entry point a chat or voice turn uses to get its memory lines. It does not store or rank rows itself; it
 * composes what already exists, in the order a small local model can afford:
 *
 *   1. The hot cache (`memory.retrieve`): lexical, BM25 with the pool's own IDF and vector hits fused, over the query
 *      and its Roman/Devanagari variants. Synchronous, always runs, and is the whole answer when nothing else answers.
 *   2. SQLite FTS5 (`memstore.search`), only when the owner switched the store to dual or sqlite and the kernel answers
 *      inside the time budget (voice 400 ms, chat 1500 ms, the same numbers as kernel/memory.py).
 *   3. The vector index, only when the cheap tier graded weak (not "correct") and the caller brought no vector hits.
 *   4. Reciprocal rank fusion over the lexical, bm25, fts, vector, entity and temporal lists. A row that only the FTS or
 *      the vector list found must be backed by the vector list or by real word overlap (a vector hit is the gate).
 *   5. `governRecall` (scope, authority, tombstones, sensitive inference, staleness, budget) when the fabric is on.
 *   6. The privacy firewall: a row that is SENSITIVE never goes into a recall for a cloud model.
 *   7. A token cap, cut at a row boundary.
 *
 * Every line shown carries its row id, tier, source and the lists that placed it (`used`), and the engine keeps the
 * packet as the latest retrieval so the Memory page can say why a line was there. Only rows actually shown count as used.
 */

import {
  memory,
  MEMORY_STORE_MODE_KEY,
  type MemoryItem,
  type RecallPacket,
} from "../self/memory-engine";
import { autonomy } from "../self/autonomy";
import { readLocalState } from "../persist";
import { governRecall, memoryFabricEnabled } from "./memory-fabric";
import { looksSensitive } from "./memory-policy";
import {
  expandQuery,
  foldScript,
  gradeRetrieval,
  matchVectorRows,
  reciprocalRankFusion,
  retrievalEntities,
  retrievalTerms,
  temporalIntent,
  type RetrievalGrade,
  type VectorSnippet,
} from "./retrieval";

export type RecallMode = "voice" | "chat";

/** How long a recall may wait for the kernel: what the kernel itself allows (kernel/memory.py RECALL_TIMEOUT_*). */
export const RECALL_BUDGET_MS: Record<RecallMode, number> = { voice: 400, chat: 1500 };
export const DEFAULT_RECALL_TOKENS = 2048;
const MIN_RECALL_TOKENS = 256;
const MAX_RECALL_TOKENS = 8192;
/** Rows an FTS-only hit must beat in rank, and the share of the question's words it must hold, to be let in. */
const FTS_GATE_RANK = 6;
const FTS_GATE_SHARE = 0.5;

export type RecallHit = { item: MemoryItem; score: number };

export type RecallRequest = {
  prompt: string;
  /** Rows to show at most. Default 6. */
  k?: number;
  mode?: RecallMode;
  /**
   * Where the turn is answered. Unset counts as a cloud turn: SENSITIVE and local-only rows are removed and counted.
   * Only a caller that knows the turn stays on this PC passes `false`.
   */
  forCloud?: boolean;
  projectId?: string;
  /** A conversation digest that biases the ranking, as `memory.retrieve` takes it. */
  context?: string;
  /** Vector hits the caller already has. When given, the vector index is not asked again. */
  vectorHits?: VectorSnippet[];
  /** Token cap for the lines. Default: the owner's Memory recall budget setting, 2048. */
  maxTokens?: number;
  /** One line per shown row. Default `[tier] title: text`. The token cap is measured on these lines. */
  format?: (hit: RecallHit) => string;
  /** Rows tagged "reflection" (what went wrong before) lead the result. */
  reflectionsFirst?: boolean;
  /** Count the shown rows as used and keep the packet as the latest retrieval. Default true. */
  record?: boolean;
  /* Test seams: every one defaults to the live thing. */
  now?: number;
  clock?: () => number;
  budgetMs?: number;
  ftsSearch?: (
    query: string,
    k: number,
    projectId?: string,
    timeoutMs?: number,
  ) => Promise<MemoryItem[] | null>;
  vectorQuery?: (query: string, k: number) => Promise<VectorSnippet[]>;
  race?: <T>(work: Promise<T>, ms: number, fallback: T) => Promise<T>;
};

export type RecallResult = {
  hits: RecallHit[];
  lines: string[];
  used: RecallPacket["used"];
  withheld: { id: string; reason: string }[];
  /** SENSITIVE rows removed because the turn goes to a cloud model. Their ids are not listed anywhere. */
  cloudBlocked: number;
  strategy: string;
  /** The lists that contributed: always "lexical", plus "fts" and "vector" when they answered. */
  channels: string[];
  /** The kernel was expected to answer and did not, or a firewall of the fabric ran without its vector side. */
  degraded: boolean;
  grade: RetrievalGrade;
  /** Rows cut by the token cap. */
  cut: number;
  tokens: number;
  ms: number;
};

/** A conservative token count (Devanagari costs more per character than Latin). */
export function recallTokens(text: string): number {
  return Math.ceil(String(text || "").length / 3);
}

function tokenCap(request: RecallRequest): number {
  let cap = request.maxTokens;
  if (cap === undefined) {
    try {
      cap = Number(autonomy.getSnapshot().memoryRecallTokens);
    } catch {
      cap = DEFAULT_RECALL_TOKENS;
    }
  }
  if (!Number.isFinite(cap) || !cap) cap = DEFAULT_RECALL_TOKENS;
  return Math.min(MAX_RECALL_TOKENS, Math.max(MIN_RECALL_TOKENS, Math.floor(cap)));
}

/** A row that must stay on this PC: SENSITIVE rows, rows the owner marked local-only, and words the firewall would class SENSITIVE. */
export function staysLocal(item: MemoryItem): boolean {
  if (item.sensitivity === "sensitive") return true;
  if (item.tags.includes("local-only")) return true;
  return looksSensitive(`${item.title} ${item.text}`);
}

function defaultFormat(hit: RecallHit): string {
  return `[${hit.item.tier}] ${hit.item.title}: ${hit.item.text}`;
}

const raceDeadline = <T>(work: Promise<T>, ms: number, fallback: T): Promise<T> =>
  new Promise((resolve) => {
    const timer = setTimeout(() => resolve(fallback), Math.max(1, ms));
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(fallback);
      },
    );
  });

/** The FTS list of the kernel's SQLite copy. Null when the store is not switched on, or the kernel did not answer. */
async function defaultFtsSearch(
  query: string,
  k: number,
  projectId?: string,
  timeoutMs?: number,
): Promise<MemoryItem[] | null> {
  const mode = readLocalState<{ mode?: string }>(MEMORY_STORE_MODE_KEY)?.mode;
  if (mode !== "dual" && mode !== "sqlite") return null;
  const { memoryStore } = await import("../self/memory-store");
  const rows = await memoryStore.search(query, {
    k,
    near: true,
    ...(timeoutMs ? { timeoutMs } : {}),
  });
  if (!rows) return null;
  return projectId ? rows : rows.filter((row) => !row.projectId);
}

async function defaultVectorQuery(query: string, k: number): Promise<VectorSnippet[]> {
  const { vectorIndex } = await import("./vector-index");
  return vectorIndex.queryHits(query, k, "none");
}

/** Whether the owner switched the SQLite copy on: only then can FTS answer, so only then is silence a degradation. */
function storeSwitchedOn(): boolean {
  const mode = readLocalState<{ mode?: string }>(MEMORY_STORE_MODE_KEY)?.mode;
  return mode === "dual" || mode === "sqlite";
}

type Extras = {
  /** Row ids in FTS rank order, or null when FTS did not answer. */
  ftsRows: MemoryItem[] | null;
  vectorHits: VectorSnippet[];
  /** The vector index answered because the cheap tier was weak. */
  escalated: boolean;
  /** FTS was switched on but did not answer inside the budget. */
  ftsMissed?: boolean;
};

const NO_EXTRAS: Extras = { ftsRows: null, vectorHits: [], escalated: false };

/** The question's words across every spelling it was expanded to, for the overlap gate. */
function questionTerms(prompt: string): string[] {
  return [...new Set(expandQuery(prompt).flatMap((variant) => retrievalTerms(variant)))];
}

function overlapShare(terms: string[], item: MemoryItem): number {
  if (!terms.length) return 0;
  const hay = foldScript(`${item.title} ${item.text} ${item.tags.join(" ")}`);
  return terms.filter((term) => hay.includes(term)).length / terms.length;
}

/** The synchronous part: floor, fusion, governance, privacy, packing. Used by both entry points. */
function compose(request: RecallRequest, extras: Extras, startedAt: number): RecallResult {
  const clock = request.clock ?? (() => Date.now());
  const now = request.now ?? Date.now();
  const k = Math.max(1, request.k ?? 6);
  const wide = Math.max(k * 3, 12);
  const prompt = request.prompt;
  const trace = new Map<string, string[]>();
  const vectorHits = request.vectorHits?.length ? request.vectorHits : extras.vectorHits;

  const floor = memory.retrieve(prompt, wide, {
    touch: false,
    trace,
    ...(request.context ? { context: request.context } : {}),
    ...(request.projectId ? { projectId: request.projectId } : {}),
    ...(vectorHits.length ? { vectorHits } : {}),
  });
  const channels = new Set<string>(["lexical"]);
  const ftsRows = extras.ftsRows;
  if (ftsRows) channels.add("fts");
  if (vectorHits.length) channels.add("vector");
  const extra = new Map<string, string[]>();
  const note = (id: string, channel: string) => extra.set(id, [...(extra.get(id) ?? []), channel]);

  // Fuse only when a second source actually answered; offline, the order is the hot cache's, exactly as before.
  let ordered: RecallHit[] = floor;
  let fused = false;
  if ((ftsRows && ftsRows.length) || extras.escalated) {
    const poolRows = memory.recallPool(request.projectId, now);
    const byId = new Map(poolRows.map((item) => [item.id, item]));
    const floorIds = new Set(floor.map((hit) => hit.item.id));
    const terms = questionTerms(prompt);
    const vectorIds = matchVectorRows(
      [...byId.values()]
        .filter((item) => floorIds.has(item.id) || ftsRows?.some((row) => row.id === item.id))
        .map((item) => ({
          id: item.id,
          title: item.title,
          score: floor.find((hit) => hit.item.id === item.id)?.score ?? 0.1,
        })),
      vectorHits,
      terms,
    );
    const ftsOrder = (ftsRows ?? [])
      .map((row) => byId.get(row.id))
      .filter((row): row is MemoryItem => Boolean(row));
    const candidates = new Map<string, RecallHit>();
    for (const hit of floor) candidates.set(hit.item.id, hit);
    ftsOrder.forEach((item, rank) => {
      note(item.id, "fts");
      if (candidates.has(item.id)) return;
      // An FTS-only row is lexical evidence the ranker did not see; the vector list or real word overlap must back it.
      const share = overlapShare(terms, item);
      if (vectorIds.has(item.id) || (rank < FTS_GATE_RANK && share >= FTS_GATE_SHARE)) {
        candidates.set(item.id, {
          item,
          score: Number(Math.min(0.4, 0.22 + 0.2 * share).toFixed(2)),
        });
      }
    });
    for (const id of vectorIds) if (candidates.has(id)) note(id, "vector");
    const rows = [...candidates.values()];
    const entities = retrievalEntities(prompt);
    const entityList = rows
      .map((hit) => {
        const hay = foldScript(`${hit.item.title} ${hit.item.text}`);
        return { id: hit.item.id, n: entities.filter((entity) => hay.includes(entity)).length };
      })
      .filter((row) => row.n > 0)
      .sort((a, b) => b.n - a.n);
    entityList.forEach((row) => note(row.id, "entity"));
    const intent = temporalIntent(prompt);
    const fresh = (item: MemoryItem) => item.freshnessAt ?? item.updatedAt;
    const temporalList =
      intent === "neutral"
        ? []
        : [...rows]
            .sort((a, b) =>
              intent === "current" ? fresh(b.item) - fresh(a.item) : fresh(a.item) - fresh(b.item),
            )
            .map((hit) => ({ id: hit.item.id }));
    if (temporalList.length) channels.add("temporal");
    if (entityList.length) channels.add("entity");
    const lists: { id: string }[][] = [
      floor.map((hit) => ({ id: hit.item.id })),
      ftsOrder.filter((item) => candidates.has(item.id)).map((item) => ({ id: item.id })),
      rows.filter((hit) => vectorIds.has(hit.item.id)).map((hit) => ({ id: hit.item.id })),
      entityList.map((row) => ({ id: row.id })),
      temporalList,
    ].filter((list) => list.length);
    ordered = reciprocalRankFusion(lists)
      .map((row) => candidates.get(row.id))
      .filter((row): row is RecallHit => Boolean(row));
    fused = true;
  }
  if (request.reflectionsFirst) {
    ordered = [
      ...ordered.filter((hit) => hit.item.tags.includes("reflection")),
      ...ordered.filter((hit) => !hit.item.tags.includes("reflection")),
    ];
  }

  // The privacy firewall: SENSITIVE rows never go into a recall that a cloud model will read.
  let cloudBlocked = 0;
  if (request.forCloud !== false) {
    const kept: RecallHit[] = [];
    for (const hit of ordered) {
      if (staysLocal(hit.item)) cloudBlocked += 1;
      else kept.push(hit);
    }
    ordered = kept;
  }

  let strategy = "lexical";
  let degraded = Boolean(extras.ftsMissed);
  let withheld: { id: string; reason: string }[] = [];
  let admitted: RecallHit[] = ordered.slice(0, k);
  if (memoryFabricEnabled() && ordered.length) {
    const governed = governRecall({
      prompt,
      // Fused order is kept through governance by handing it a descending score; the shown score is restored below.
      hits: fused
        ? ordered.map((hit, index) => ({ item: hit.item, score: 1 - index * 0.01 }))
        : ordered,
      now,
      budget: k,
      vectorsAvailable: vectorHits.length > 0,
      ...(request.projectId ? { projectId: request.projectId } : {}),
    });
    strategy = governed.strategy;
    degraded = degraded || governed.degraded;
    withheld = governed.withheld;
    const shown = new Map(ordered.map((hit) => [hit.item.id, hit.score]));
    admitted = governed.admitted.map((row) => ({
      item: row.item,
      score: shown.get(row.item.id) ?? row.score,
    }));
  }

  // The token cap, cut at a row boundary: rank order is kept, and the first row that does not fit ends the list.
  const format = request.format ?? defaultFormat;
  const cap = tokenCap(request);
  const hits: RecallHit[] = [];
  const lines: string[] = [];
  let tokens = 0;
  let cut = 0;
  for (const hit of admitted) {
    const line = format(hit);
    const cost = recallTokens(line);
    if (cut || tokens + cost > cap) {
      cut += 1;
      continue;
    }
    hits.push(hit);
    lines.push(line);
    tokens += cost;
  }
  const used = hits.map((hit) => ({
    id: hit.item.id,
    title: hit.item.title,
    score: Number(hit.score.toFixed(2)),
    source: String(hit.item.source),
    tier: hit.item.tier,
    channels: [...new Set([...(trace.get(hit.item.id) ?? []), ...(extra.get(hit.item.id) ?? [])])],
  }));
  const ms = Math.max(0, clock() - startedAt);
  if (request.record !== false && used.length) {
    memory.noteRecall(
      used.map((row) => row.id),
      { used, withheld, strategy, degraded, tokens, ms },
      now,
    );
  }
  return {
    hits,
    lines,
    used,
    withheld,
    cloudBlocked,
    strategy,
    channels: [...channels],
    degraded,
    grade: gradeRetrieval(floor).grade,
    cut,
    tokens,
    ms,
  };
}

/**
 * The synchronous recall: the hot cache, governed, private and capped. It is what a turn gets when the kernel does not
 * answer in time, and it is what the planner and the run recorder use, which cannot wait.
 */
export function recallMemoryNow(request: RecallRequest): RecallResult {
  const clock = request.clock ?? (() => Date.now());
  return compose(request, NO_EXTRAS, clock());
}

/**
 * The full recall. Starts from the hot-cache floor, asks FTS5 while the budget lasts, asks the vector index only when
 * the floor is weak, fuses, governs and caps. A kernel that is slow or absent costs the turn nothing past the budget.
 */
export async function recallMemory(request: RecallRequest): Promise<RecallResult> {
  const clock = request.clock ?? (() => Date.now());
  const startedAt = clock();
  const mode: RecallMode = request.mode ?? "chat";
  const budget = request.budgetMs ?? RECALL_BUDGET_MS[mode];
  const remaining = () => budget - (clock() - startedAt);
  const race = request.race ?? raceDeadline;
  const k = Math.max(1, request.k ?? 6);
  const wide = Math.max(k * 3, 12);

  const floorGrade = gradeRetrieval(
    memory.retrieve(request.prompt, wide, {
      touch: false,
      ...(request.context ? { context: request.context } : {}),
      ...(request.projectId ? { projectId: request.projectId } : {}),
      ...(request.vectorHits?.length ? { vectorHits: request.vectorHits } : {}),
    }),
  ).grade;

  let ftsRows: MemoryItem[] | null = null;
  if (remaining() > 0 && storeSwitchedOn()) {
    const search = request.ftsSearch ?? defaultFtsSearch;
    const variants = expandQuery(request.prompt);
    ftsRows = await race(
      search(variants.join(" "), wide, request.projectId, Math.max(10, remaining())).catch(
        () => null,
      ),
      remaining(),
      null,
    );
  }
  let vectorHits: VectorSnippet[] = [];
  let escalated = false;
  // Escalate to the vector index only when the cheap tier is not sure (Simon: a cheap tier first, a costly one on need).
  if (floorGrade !== "correct" && !request.vectorHits?.length && remaining() > 0) {
    const query = request.vectorQuery ?? defaultVectorQuery;
    vectorHits = await race(
      query(request.prompt, 8).catch(() => []),
      remaining(),
      [],
    );
    escalated = vectorHits.length > 0;
  }
  return compose(
    request,
    { ftsRows, vectorHits, escalated, ftsMissed: storeSwitchedOn() && ftsRows === null },
    startedAt,
  );
}
