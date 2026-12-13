/**
 * FRIDAY · nightly memory consolidator
 *
 * Once a day, when nothing of the owner's is running, FRIDAY tidies what she remembers, in one pass on the one memory
 * engine (no second store):
 *
 *   score every live row  ->  promote verified recurring episodes to facts  ->  fold near-duplicates into one row
 *   ->  move stale, unused rows to History  ->  expire rows past their date  ->  derive beliefs with their evidence.
 *
 * The pass is built so that it cannot quietly eat the owner's memory:
 *
 *  - `planConsolidation` is pure and deterministic: the same rows and the same clock give the same plan, and a second
 *    pass over the result plans nothing.
 *  - A plan that would destructively change (fold, move to History, expire) more than a quarter of the live rows is
 *    refused whole: nothing is applied and nothing is written.
 *  - Pinned, first-run, identity and forgotten rows are never touched. A private (sensitive) row is scored here and
 *    is never read by a model; words from outside the owner never become a belief.
 *  - Before the first row changes, the full "before" copy of every row the pass will touch is written to
 *    `<ROOT>/memory/consolidations/<runId>.json` and flushed to disk. `undoConsolidation(runId)` puts those rows back
 *    exactly and removes the beliefs the pass created.
 *  - The dial decides who acts: Ask proposes the whole plan to the owner; Balanced applies promotions, beliefs and
 *    exact duplicates of owner-verified rows and asks for the rest; Full applies it all. Stop everything (the kill
 *    switch) is read before the pass and between every step, and leaves the rows as they were after the last step
 *    that finished.
 *
 * Weights and thresholds live in `config/memory-consolidation.json`.
 */

import cfgRaw from "../../../../config/memory-consolidation.json";
import { brainKnowledge, deriveKnowledgeFromMemory } from "../brain/knowledge-base";
import { promoteIfEvidenced } from "../brain/memory-fabric";
import { notifications } from "../notifications";
import { readLocalState, writeState } from "../persist";
import { autonomy, type ApprovalLevel } from "./autonomy";
import { recurringPreferences } from "./dreaming";
import { governance } from "./governance";
import {
  contentFingerprint,
  foldedTokens,
  MEMORY_STORE_MODE_KEY,
  meaningsDisagree,
  memoriesSimilar,
  memory,
  valueChanged,
  type MemoryItem,
} from "./memory-engine";

/* ------------------------------------------------------------------ config */

export type ConsolidationWeights = {
  relevance: number;
  frequency: number;
  diversity: number;
  recency: number;
  consolidation: number;
  richness: number;
};

export type ConsolidationConfig = {
  weights: ConsolidationWeights;
  thresholds: { promote: number; belief: number; demote: number };
  promoteMinUses: number;
  demoteMaxUses: number;
  demoteMinAgeDays: Record<"working" | "temporary" | "episodic" | "semantic", number>;
  recencyHalfLifeDays: number;
  richnessChars: number;
  maxDestructiveShare: number;
  window: { startHour: number; endHour: number; catchUpHours: number };
};

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

const num = (value: unknown, fallback: number, min: number, max: number): number => {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

const at = (node: unknown, ...path: string[]): unknown => {
  let cur: unknown = node;
  for (const key of path) {
    if (!cur || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[key];
  }
  return cur;
};

/** Reads the config table, clamping every value, so a damaged file can only fall back to a safe number. */
export function parseConsolidationConfig(raw: unknown): ConsolidationConfig {
  return {
    weights: {
      relevance: num(at(raw, "weights", "relevance"), 0.3, 0, 1),
      frequency: num(at(raw, "weights", "frequency"), 0.24, 0, 1),
      diversity: num(at(raw, "weights", "diversity"), 0.15, 0, 1),
      recency: num(at(raw, "weights", "recency"), 0.15, 0, 1),
      consolidation: num(at(raw, "weights", "consolidation"), 0.1, 0, 1),
      richness: num(at(raw, "weights", "richness"), 0.06, 0, 1),
    },
    thresholds: {
      promote: num(at(raw, "thresholds", "promote"), 0.3, 0, 1),
      belief: num(at(raw, "thresholds", "belief"), 0.35, 0, 1),
      demote: num(at(raw, "thresholds", "demote"), 0.12, 0, 1),
    },
    promoteMinUses: num(at(raw, "promote", "minUses"), 2, 0, 50),
    demoteMaxUses: num(at(raw, "demote", "maxUses"), 1, 0, 50),
    demoteMinAgeDays: {
      working: num(at(raw, "demote", "minAgeDays", "working"), 3, 1, 3650),
      temporary: num(at(raw, "demote", "minAgeDays", "temporary"), 14, 1, 3650),
      episodic: num(at(raw, "demote", "minAgeDays", "episodic"), 45, 1, 3650),
      semantic: num(at(raw, "demote", "minAgeDays", "semantic"), 180, 1, 3650),
    },
    recencyHalfLifeDays: num(at(raw, "recencyHalfLifeDays"), 30, 1, 3650),
    richnessChars: num(at(raw, "richnessChars"), 240, 20, 4000),
    // A safety value: the config can only make the guard stricter than the shipped quarter, never looser.
    maxDestructiveShare: num(at(raw, "guard", "maxDestructiveShare"), 0.25, 0, 0.25),
    window: {
      startHour: Math.round(num(at(raw, "window", "startHour"), 1, 0, 23)),
      endHour: Math.round(num(at(raw, "window", "endHour"), 6, 1, 24)),
      catchUpHours: num(at(raw, "window", "catchUpHours"), 30, 6, 24 * 14),
    },
  };
}

export const CONSOLIDATION_CONFIG: ConsolidationConfig = parseConsolidationConfig(cfgRaw);

/* ------------------------------------------------------------------ scoring */

const clamp01 = (value: number) => Math.min(1, Math.max(0, Number.isFinite(value) ? value : 0));

export type RowSignals = {
  relevance: number;
  frequency: number;
  diversity: number;
  recency: number;
  consolidation: number;
  richness: number;
};

/** Six 0..1 signals of how much a row has earned its place. Pure: only the row, the clock and the config. */
export function rowSignals(
  row: MemoryItem,
  now: number,
  config: ConsolidationConfig = CONSOLIDATION_CONFIG,
): RowSignals {
  const touched = Math.max(row.lastUsedAt || 0, row.freshnessAt ?? 0, row.updatedAt || 0);
  const ageDays = Math.max(0, now - touched) / DAY_MS;
  const contexts = [row.context, row.projectId].filter(Boolean).length;
  return {
    relevance: clamp01(typeof row.relevance === "number" ? row.relevance : row.uses / 5),
    frequency: clamp01(1 - Math.pow(0.5, row.uses / 3)),
    diversity: clamp01((contexts + (row.relatedIds?.length ?? 0)) / 3),
    recency: clamp01(Math.pow(0.5, ageDays / config.recencyHalfLifeDays)),
    consolidation: clamp01((row.consolidations ?? 0) / 3),
    richness: clamp01(
      Math.min(1, (row.text?.length ?? 0) / config.richnessChars) * 0.7 +
        (row.tags?.length ? 0.15 : 0) +
        (row.title ? 0.15 : 0),
    ),
  };
}

/** The weighted sum of the six signals, 0..1. */
export function scoreRow(
  row: MemoryItem,
  now: number,
  config: ConsolidationConfig = CONSOLIDATION_CONFIG,
): number {
  const s = rowSignals(row, now, config);
  const w = config.weights;
  const total = w.relevance + w.frequency + w.diversity + w.recency + w.consolidation + w.richness;
  if (total <= 0) return 0;
  return clamp01(
    (w.relevance * s.relevance +
      w.frequency * s.frequency +
      w.diversity * s.diversity +
      w.recency * s.recency +
      w.consolidation * s.consolidation +
      w.richness * s.richness) /
      total,
  );
}

/* --------------------------------------------------------------------- plan */

export type Dial = "ask" | "balanced" | "full";

/** The autonomy dial as the consolidator reads it. Trusted keeps asking for the destructive part, like Balanced. */
export function dialFromLevel(level: ApprovalLevel): Dial {
  if (level === "strict") return "ask";
  if (level === "full") return "full";
  return "balanced";
}

export type PlanOp =
  | { op: "promote"; id: string; sig: number; score: number }
  | {
      op: "merge";
      keeperId: string;
      loserIds: string[];
      /** `updatedAt` of the keeper and every loser when planned: a row that changed since is left alone. */
      sigs: Record<string, number>;
      exact: boolean;
      ownerVerified: boolean;
    }
  | { op: "demote"; id: string; sig: number; score: number }
  | { op: "expire"; id: string; sig: number }
  | { op: "belief"; id: string; sig: number; score: number };

export type ConsolidationPlan = {
  at: number;
  ops: PlanOp[];
  /** Rows that were live (not archived, not replaced) when the plan was made. */
  active: number;
  /** Rows the plan would fold, move to History or expire. */
  destructive: number;
  /** destructive / active. */
  share: number;
  guardTripped: boolean;
  protectedRows: number;
  scores: Record<string, number>;
};

export type PlanOptions = {
  config?: ConsolidationConfig;
  /** True for a row the owner forgot or that carries a tombstone. */
  isForgotten?: (row: MemoryItem) => boolean;
  /** Memory ids that already have a belief derived from them. */
  beliefSources?: ReadonlySet<string>;
  /** False when the owner turned learning off: nothing is promoted and no belief is derived. */
  learn?: boolean;
  /** Owner-verified preferences the owner keeps restating (see `recurringPreferences` in dreaming.ts). */
  recurring?: ReadonlySet<string>;
};

/** What recurrence adds to a row's score. */
const RECURRING_BONUS = 0.15;

const IDENTITY_TAGS = new Set(["identity", "owner-identity", "user-profile", "first-run"]);

const isLive = (row: MemoryItem) => row.tier !== "archived" && !row.supersededAt;

/** Why a row is off limits to every consolidation step, or "" when it is not. */
export function protectedReason(row: MemoryItem, forgotten = false): string {
  if (forgotten) return "forgotten";
  if (row.pinned) return "pinned";
  if (row.source === "first-run") return "first-run";
  if ((row.tags ?? []).some((tag) => IDENTITY_TAGS.has(tag))) return "identity";
  return "";
}

const destructiveCount = (ops: readonly PlanOp[]): number =>
  ops.reduce(
    (sum, op) =>
      op.op === "merge"
        ? sum + op.loserIds.length
        : op.op === "demote" || op.op === "expire"
          ? sum + 1
          : sum,
    0,
  );

/** The destructive share of the live rows, the number the 25 percent guard reads. */
export function destructiveShare(ops: readonly PlanOp[], rows: readonly MemoryItem[]): number {
  const active = rows.filter(isLive).length;
  return active ? destructiveCount(ops) / active : 0;
}

const normalText = (row: MemoryItem) =>
  `${row.text ?? ""}`.trim().toLowerCase().replace(/\s+/g, " ");

const keeperOrder = (scores: Record<string, number>) => (a: MemoryItem, b: MemoryItem) =>
  Number(Boolean(b.verified)) - Number(Boolean(a.verified)) ||
  (scores[b.id] ?? 0) - (scores[a.id] ?? 0) ||
  b.updatedAt - a.updatedAt ||
  (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** The most rows one token may index before it is treated as a stop word when looking for near-duplicates. */
const MAX_TOKEN_POSTINGS = 40;

function planMerges(
  pool: readonly MemoryItem[],
  scores: Record<string, number>,
  taken: Set<string>,
): PlanOp[] {
  const rows = [...pool].sort(keeperOrder(scores));
  const tokens = rows.map((row) => new Set(foldedTokens(`${row.title} ${row.text}`)));
  const postings = new Map<string, number[]>();
  tokens.forEach((set, index) => {
    for (const token of set) {
      const list = postings.get(token) ?? [];
      list.push(index);
      postings.set(token, list);
    }
  });
  const fingerprints = rows.map((row) => contentFingerprint(row.text ?? ""));
  const byFingerprint = new Map<string, number[]>();
  fingerprints.forEach((print, index) => {
    if (!print) return;
    const list = byFingerprint.get(print) ?? [];
    list.push(index);
    byFingerprint.set(print, list);
  });

  const compatible = (a: MemoryItem, b: MemoryItem) =>
    a.tier === b.tier &&
    (a.projectId || "") === (b.projectId || "") &&
    Boolean(a.taint) === Boolean(b.taint) &&
    (a.scope ?? "owner") === (b.scope ?? "owner");

  const ops: PlanOp[] = [];
  const used = new Set<number>();
  for (let i = 0; i < rows.length; i += 1) {
    if (used.has(i)) continue;
    const keeper = rows[i]!;
    const partners = new Set<number>();
    for (const j of byFingerprint.get(fingerprints[i]!) ?? []) if (j !== i) partners.add(j);
    const shared = new Map<number, number>();
    for (const token of tokens[i]!) {
      const list = postings.get(token) ?? [];
      if (list.length > MAX_TOKEN_POSTINGS) continue;
      for (const j of list) if (j !== i) shared.set(j, (shared.get(j) ?? 0) + 1);
    }
    for (const [j, count] of shared) if (count >= 2) partners.add(j);
    const losers: number[] = [];
    for (const j of [...partners].sort((a, b) => a - b)) {
      if (used.has(j) || j === i) continue;
      const other = rows[j]!;
      if (!compatible(keeper, other)) continue;
      const exactWords = Boolean(fingerprints[i]) && fingerprints[i] === fingerprints[j];
      const same =
        exactWords ||
        (memoriesSimilar(
          { title: keeper.title, text: keeper.text, ...(keeper.kind ? { kind: keeper.kind } : {}) },
          { title: other.title, text: other.text, ...(other.kind ? { kind: other.kind } : {}) },
        ) &&
          !meaningsDisagree(`${keeper.title} ${keeper.text}`, `${other.title} ${other.text}`) &&
          !valueChanged(keeper.text, other.text));
      if (same) losers.push(j);
    }
    if (!losers.length) continue;
    used.add(i);
    for (const j of losers) used.add(j);
    const loserRows = losers.map((j) => rows[j]!);
    const exact = losers.every(
      (j) =>
        normalText(rows[j]!) === normalText(keeper) ||
        (Boolean(fingerprints[i]) && fingerprints[j] === fingerprints[i]),
    );
    ops.push({
      op: "merge",
      keeperId: keeper.id,
      loserIds: loserRows.map((row) => row.id),
      sigs: Object.fromEntries([keeper, ...loserRows].map((row) => [row.id, row.updatedAt])),
      exact,
      ownerVerified: Boolean(keeper.verified) && loserRows.every((row) => Boolean(row.verified)),
    });
    taken.add(keeper.id);
    for (const row of loserRows) taken.add(row.id);
  }
  return ops;
}

/**
 * The plan for one pass. Pure and deterministic: rows in any order, the same clock, the same config give the same
 * ops. A second plan over the rows after the first was applied is empty.
 */
export function planConsolidation(
  rows: readonly MemoryItem[],
  now: number,
  options: PlanOptions = {},
): ConsolidationPlan {
  const config = options.config ?? CONSOLIDATION_CONFIG;
  const forgotten = options.isForgotten ?? (() => false);
  const beliefSources = options.beliefSources ?? new Set<string>();
  const learn = options.learn !== false;
  const recurring = options.recurring ?? new Set<string>();
  const live = rows.filter(isLive);
  const ordered = [...live].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const scores: Record<string, number> = {};
  for (const row of ordered) {
    const base = scoreRow(row, now, config) + (recurring.has(row.id) ? RECURRING_BONUS : 0);
    scores[row.id] = Math.round(clamp01(base) * 10_000) / 10_000;
  }

  let protectedRows = 0;
  const candidates: MemoryItem[] = [];
  for (const row of ordered) {
    if (protectedReason(row, forgotten(row))) protectedRows += 1;
    else candidates.push(row);
  }
  const isSensitive = (row: MemoryItem) => row.sensitivity === "sensitive";

  const ops: PlanOp[] = [];
  const gone = new Set<string>();
  const folded = new Set<string>();

  // 1. Past their date.
  for (const row of candidates) {
    if (row.expiresAt !== undefined && row.expiresAt <= now) {
      ops.push({ op: "expire", id: row.id, sig: row.updatedAt });
      gone.add(row.id);
    }
  }

  // 2. Near-duplicates fold into one row. A private row's words are a stub, so it is never compared.
  const mergePool = candidates.filter((row) => !gone.has(row.id) && !isSensitive(row));
  const merges = planMerges(mergePool, scores, folded);
  ops.push(...merges);
  for (const op of merges) if (op.op === "merge") for (const id of op.loserIds) gone.add(id);

  // 3. Stale and unused rows move to History. Verified rows and rows with a dispute are left for the owner.
  for (const row of candidates) {
    if (gone.has(row.id) || folded.has(row.id)) continue;
    if (row.verified || row.contradiction || row.tier === "permanent") continue;
    const spec = config.demoteMinAgeDays[row.tier as keyof ConsolidationConfig["demoteMinAgeDays"]];
    if (spec === undefined) continue;
    const touched = Math.max(row.lastUsedAt || 0, row.freshnessAt ?? 0, row.updatedAt || 0);
    if ((now - touched) / DAY_MS < spec) continue;
    if (row.uses > config.demoteMaxUses) continue;
    if ((scores[row.id] ?? 0) >= config.thresholds.demote) continue;
    ops.push({ op: "demote", id: row.id, sig: row.updatedAt, score: scores[row.id] ?? 0 });
    gone.add(row.id);
  }

  // 4. Verified, recurring episodes settle as facts. Words from outside the owner and private rows never do.
  const promoted = new Set<string>();
  if (learn) {
    for (const row of candidates) {
      if (gone.has(row.id) || row.tier !== "episodic") continue;
      if (row.taint || isSensitive(row) || row.contradiction) continue;
      if (!row.verified || row.confidence < 0.7) continue;
      if (row.uses < config.promoteMinUses && !recurring.has(row.id)) continue;
      if ((scores[row.id] ?? 0) < config.thresholds.promote) continue;
      ops.push({ op: "promote", id: row.id, sig: row.updatedAt, score: scores[row.id] ?? 0 });
      promoted.add(row.id);
    }

    // 5. A durable, evidenced fact gets a belief with its evidence. Existing beliefs are never derived twice.
    for (const row of candidates) {
      if (gone.has(row.id) || beliefSources.has(row.id)) continue;
      if (row.tier !== "semantic" && row.tier !== "permanent") continue;
      if (row.taint || isSensitive(row) || row.contradiction) continue;
      if (!row.verified && row.confidence < 0.7) continue;
      if (!(row.relatedIds?.length || row.uses >= 3 || recurring.has(row.id))) continue;
      if ((scores[row.id] ?? 0) < config.thresholds.belief) continue;
      ops.push({ op: "belief", id: row.id, sig: row.updatedAt, score: scores[row.id] ?? 0 });
    }
  }

  const destructive = destructiveCount(ops);
  const share = live.length ? destructive / live.length : 0;
  return {
    at: now,
    ops,
    active: live.length,
    destructive,
    share,
    guardTripped: share > config.maxDestructiveShare,
    protectedRows,
    scores,
  };
}

/** The ids of every row an op reads or changes. */
export function opRowIds(op: PlanOp): string[] {
  return op.op === "merge" ? [op.keeperId, ...op.loserIds] : [op.id];
}

/** What the dial lets happen without asking (`auto`) and what waits for the owner (`ask`). */
export function splitByDial(
  plan: ConsolidationPlan,
  dial: Dial,
): { auto: PlanOp[]; ask: PlanOp[] } {
  if (dial === "full") return { auto: [...plan.ops], ask: [] };
  if (dial === "ask") return { auto: [], ask: [...plan.ops] };
  const auto: PlanOp[] = [];
  const ask: PlanOp[] = [];
  for (const op of plan.ops) {
    const safe =
      op.op === "promote" ||
      op.op === "belief" ||
      (op.op === "merge" && op.exact && op.ownerVerified);
    (safe ? auto : ask).push(op);
  }
  return { auto, ask };
}

/* ---------------------------------------------------------------- the judge */

export type JudgeRow = { id: string; title: string; text: string };

/**
 * An optional local model that may veto a fold ("these two are not the same thing"). It can only remove a merge,
 * never add one, it is never shown a private or outside-origin row, and an error keeps the plan as it was.
 * A cloud model is never given here.
 */
export type ConsolidationJudge = (pair: {
  keeper: JudgeRow;
  loser: JudgeRow;
}) => Promise<"merge" | "keep">;

export async function refineWithJudge(
  plan: ConsolidationPlan,
  rows: readonly MemoryItem[],
  judge: ConsolidationJudge,
): Promise<ConsolidationPlan> {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const ops: PlanOp[] = [];
  for (const op of plan.ops) {
    if (op.op !== "merge") {
      ops.push(op);
      continue;
    }
    const keeper = byId.get(op.keeperId);
    if (!keeper || keeper.sensitivity === "sensitive" || keeper.taint) {
      ops.push(op);
      continue;
    }
    const folded: string[] = [];
    for (const id of op.loserIds) {
      const loser = byId.get(id);
      if (!loser || loser.sensitivity === "sensitive" || loser.taint) {
        folded.push(id);
        continue;
      }
      const verdict = await Promise.resolve()
        .then(() =>
          judge({
            keeper: { id: keeper.id, title: keeper.title, text: keeper.text },
            loser: { id: loser.id, title: loser.title, text: loser.text },
          }),
        )
        .catch((): "merge" => "merge");
      if (verdict === "merge") folded.push(id);
    }
    if (folded.length) {
      const sigs = Object.fromEntries([op.keeperId, ...folded].map((id) => [id, op.sigs[id] ?? 0]));
      ops.push({ ...op, loserIds: folded, sigs });
    }
  }
  const destructive = destructiveCount(ops);
  const share = plan.active ? destructive / plan.active : 0;
  return {
    ...plan,
    ops,
    destructive,
    share,
    guardTripped: share > CONSOLIDATION_CONFIG.maxDestructiveShare,
  };
}

/* ------------------------------------------------------------------- files */

export type ConsolidationFileKind = "consolidations" | "summaries";

export type ConsolidationFiles = {
  /** Resolves true only once the body is durably on disk. */
  write(kind: ConsolidationFileKind, name: string, body: unknown): Promise<boolean>;
  read(kind: ConsolidationFileKind, name: string): Promise<unknown>;
  list(kind: ConsolidationFileKind): Promise<string[]>;
};

type FilesBridge = {
  write?: (kind: string, name: string, body: unknown) => Promise<boolean>;
  read?: (kind: string, name: string) => Promise<unknown>;
  list?: (kind: string) => Promise<string[]>;
};

const previewFiles = new Map<string, Map<string, unknown>>();

/** The desktop files under the FRIDAY root; in the browser preview (no bridge) the browser copy stands in. */
export function defaultConsolidationFiles(): ConsolidationFiles {
  const bridge =
    typeof window === "undefined"
      ? undefined
      : (window as unknown as { friday?: { memoryConsolidation?: FilesBridge } }).friday
          ?.memoryConsolidation;
  if (bridge?.write && bridge.read && bridge.list) {
    const { write, read, list } = bridge;
    return {
      write: async (kind, name, body) => {
        try {
          return (await write(kind, name, body)) === true;
        } catch {
          return false;
        }
      },
      read: async (kind, name) => {
        try {
          return (await read(kind, name)) ?? null;
        } catch {
          return null;
        }
      },
      list: async (kind) => {
        try {
          const names = await list(kind);
          return Array.isArray(names) ? names.filter((n) => typeof n === "string") : [];
        } catch {
          return [];
        }
      },
    };
  }
  const bag = (kind: string) => {
    let held = previewFiles.get(kind);
    if (!held) {
      held = new Map(
        Object.entries(readLocalState<Record<string, unknown>>(`friday.memory.${kind}.v1`) ?? {}),
      );
      previewFiles.set(kind, held);
    }
    return held;
  };
  return {
    write: async (kind, name, body) => {
      const held = bag(kind);
      held.set(name, JSON.parse(JSON.stringify(body)));
      writeState(`friday.memory.${kind}.v1`, Object.fromEntries(held));
      return true;
    },
    read: async (kind, name) => {
      const value = bag(kind).get(name);
      return value === undefined ? null : JSON.parse(JSON.stringify(value));
    },
    list: async (kind) => [...bag(kind).keys()].sort(),
  };
}

/* ------------------------------------------------------------------ target */

/** The rows the consolidator reads and writes. The default is the memory engine; a test hands in its own. */
export type ConsolidationTarget = {
  rows(): MemoryItem[];
  apply(changes: ReadonlyArray<{ id: string; patch: Partial<MemoryItem> }>, now: number): number;
  restore(rows: readonly MemoryItem[]): number;
  isForgotten(row: MemoryItem): boolean;
};

export const engineTarget: ConsolidationTarget = {
  rows: () => memory.getSnapshot().items,
  apply: (changes, now) => memory.applyPatches(changes, now),
  restore: (rows) => memory.restoreRows(rows),
  isForgotten: (row) =>
    memory.isForgottenId(row.id) ||
    (row.sensitivity !== "sensitive" && memory.isContentForgotten(row.text ?? "")),
};

/* ------------------------------------------------------------------ report */

export type ConsolidationStatus =
  "applied" | "partial" | "proposed" | "empty" | "guard" | "halted" | "off" | "failed";

export type ConsolidationReport = {
  runId: string | null;
  at: number;
  dial: Dial;
  status: ConsolidationStatus;
  /** Promotions to facts and beliefs derived, with the titles of a few. */
  learned: { promoted: number; beliefs: number; titles: string[] };
  /** Duplicates folded into one row (`merged` rows were archived) and the rows that took them in. */
  changed: { merged: number; kept: number; titles: string[] };
  /** Rows moved to History (`demoted`) or past their date (`expired`). */
  dropped: { demoted: number; expired: number; titles: string[] };
  skipped: {
    /** An op whose row changed after the plan was made. */
    changedSinceScan: number;
    /** Live rows no step may touch (pinned, first-run, identity, forgotten). */
    protectedRows: number;
    /** Ops waiting for the owner. */
    awaitingApproval: number;
    /** Ops left undone because Stop everything came on mid-run. */
    halted: number;
  };
  guardTripped: boolean;
  /** The destructive share the guard measured. */
  guardShare: number;
  /** A reason in words when nothing was applied. */
  note: string;
};

const MAX_TITLES = 5;
const PRIVATE_TITLE = "a private memory";

function emptyReport(
  at: number,
  dial: Dial,
  status: ConsolidationStatus,
  note = "",
): ConsolidationReport {
  return {
    runId: null,
    at,
    dial,
    status,
    learned: { promoted: 0, beliefs: 0, titles: [] },
    changed: { merged: 0, kept: 0, titles: [] },
    dropped: { demoted: 0, expired: 0, titles: [] },
    skipped: { changedSinceScan: 0, protectedRows: 0, awaitingApproval: 0, halted: 0 },
    guardTripped: status === "guard",
    guardShare: 0,
    note,
  };
}

const titleOf = (row: MemoryItem) =>
  row.sensitivity === "sensitive" ? PRIVATE_TITLE : (row.title || "untitled").slice(0, 80);

/** What a run did, as short phrases. */
function reportBits(report: ConsolidationReport): string[] {
  return [
    report.learned.promoted ? `${report.learned.promoted} settled as facts` : "",
    report.learned.beliefs ? `${report.learned.beliefs} beliefs added` : "",
    report.changed.merged ? `${report.changed.merged} duplicates folded` : "",
    report.dropped.demoted ? `${report.dropped.demoted} moved to History` : "",
    report.dropped.expired ? `${report.dropped.expired} expired` : "",
    report.skipped.awaitingApproval ? `${report.skipped.awaitingApproval} waiting for you` : "",
  ].filter(Boolean);
}

/** One short line for the owner, the notification text. */
export function reportLine(report: ConsolidationReport): string {
  if (report.status === "guard") {
    return `Memory tidy-up held back: it would have changed ${Math.round(report.guardShare * 100)}% of what I remember. Nothing was changed.`;
  }
  const parts = reportBits(report);
  return parts.length
    ? `Memory tidy-up: ${parts.join(", ")}.`
    : "Memory tidy-up: nothing to change.";
}

/* -------------------------------------------------------------- run record */

export type RunRecord = {
  version: 1;
  runId: string;
  at: number;
  dial: Dial;
  status: "applying" | "done" | "halted";
  /** The full rows as they were before the run changed anything. */
  rows: MemoryItem[];
  /** Knowledge entries the run created; an undo removes them. */
  beliefsCreated: string[];
  counts: { promoted: number; beliefs: number; merged: number; demoted: number; expired: number };
  undoneAt?: number;
};

export type RunIndexEntry = {
  runId: string;
  at: number;
  title: string;
  undo: string;
  undoneAt?: number;
};

const INDEX_KEY = "friday.memory.consolidation.v1";
const INDEX_CAP = 40;

type IndexState = { lastRunAt: number; runs: RunIndexEntry[] };
let indexState: IndexState | null = null;
const runListeners = new Set<(entry: RunIndexEntry) => void>();

function loadIndex(): IndexState {
  if (indexState) return indexState;
  const saved = readLocalState<Partial<IndexState>>(INDEX_KEY);
  indexState = {
    lastRunAt: Number.isFinite(saved?.lastRunAt) ? Number(saved?.lastRunAt) : 0,
    runs: Array.isArray(saved?.runs)
      ? saved.runs
          .filter((entry): entry is RunIndexEntry =>
            Boolean(entry && typeof entry.runId === "string"),
          )
          .slice(-INDEX_CAP)
      : [],
  };
  return indexState;
}

function saveIndex() {
  const state = loadIndex();
  state.runs = state.runs.slice(-INDEX_CAP);
  writeState(INDEX_KEY, state);
}

/** The runs this machine has made, oldest first. The voice journal and the memory page read them. */
export function consolidationRuns(): RunIndexEntry[] {
  return loadIndex().runs.map((entry) => ({ ...entry }));
}

export function lastConsolidationAt(): number {
  return loadIndex().lastRunAt;
}

/** Called after every run that changed rows; the voice undo journal subscribes. */
export function onConsolidationRun(listener: (entry: RunIndexEntry) => void): () => void {
  runListeners.add(listener);
  return () => void runListeners.delete(listener);
}

function noteRun(entry: RunIndexEntry, at: number) {
  const state = loadIndex();
  state.lastRunAt = Math.max(state.lastRunAt, at);
  state.runs = [...state.runs.filter((run) => run.runId !== entry.runId), entry];
  saveIndex();
  for (const listener of runListeners) {
    try {
      listener(entry);
    } catch {
      /* a listener failing must not undo a finished run */
    }
  }
}

/** Marks that a pass looked at memory today, even when it changed nothing, so it is not tried again the same night. */
export function noteConsolidationChecked(at: number) {
  const state = loadIndex();
  state.lastRunAt = Math.max(state.lastRunAt, at);
  saveIndex();
}

/** Test hook: forget the cached index so a test starts clean. */
export function resetConsolidationState() {
  indexState = null;
  previewFiles.clear();
}

/* ----------------------------------------------------------------- schedule */

/**
 * Whether the nightly pass is due: not run in the last 20 hours, and either inside the owner's quiet window or so
 * long since the last pass (`catchUpHours`) that waiting for the night would leave memory untidy.
 */
export function consolidationDue(input: {
  now: number;
  lastRunAt: number;
  localHour: number;
  config?: ConsolidationConfig;
}): boolean {
  const config = input.config ?? CONSOLIDATION_CONFIG;
  const since = input.now - input.lastRunAt;
  if (input.lastRunAt > 0 && since < 20 * HOUR_MS) return false;
  const { startHour, endHour, catchUpHours } = config.window;
  const inWindow = input.localHour >= startHour && input.localHour < endHour;
  return inWindow || input.lastRunAt === 0 || since >= catchUpHours * HOUR_MS;
}

/* -------------------------------------------------------------------- apply */

export type ApplyContext = {
  dial: Dial;
  now: number;
  target?: ConsolidationTarget;
  files?: ConsolidationFiles;
  /** Read before the run and between steps. Defaults to Stop everything. */
  isHalted?: () => boolean;
  /** Settles one episode as a fact. Defaults to the fabric's evidence rule. */
  promote?: (row: MemoryItem) => boolean;
  /** Derives one belief from a row. Defaults to the knowledge base. */
  deriveBelief?: (row: MemoryItem) => void;
  /** Ids of the knowledge entries now present, to tell which the run created. */
  knowledgeIds?: () => string[];
  /** Files what the dial does not apply for the owner to approve. Defaults to the governance gate. */
  propose?: (proposal: Proposal) => void;
  /** Asks the SQLite copy to rebuild from the rows. Defaults to that client, loaded only in its modes. */
  rebuildMirror?: () => Promise<void>;
  /** The owner already said yes to exactly these ops. They apply whatever the dial. */
  approved?: boolean;
  notify?: boolean;
};

export type Proposal = {
  id: string;
  title: string;
  rationale: string;
  plan: ConsolidationPlan;
  dial: Dial;
};

const hash36 = (text: string): string => {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
};

const dayOf = (at: number) => new Date(at).toISOString().slice(0, 10);

const cloneRow = (row: MemoryItem): MemoryItem => JSON.parse(JSON.stringify(row)) as MemoryItem;

async function defaultRebuildMirror(): Promise<void> {
  const mode = readLocalState<{ mode?: string }>(MEMORY_STORE_MODE_KEY)?.mode;
  if (mode !== "dual" && mode !== "sqlite") return;
  const { memoryStore } = await import("./memory-store");
  await memoryStore.rebuildFromRows();
}

function defaultPropose(proposal: Proposal): void {
  if (governance.get(proposal.id)) return;
  let appliedRunId: string | null = null;
  void governance
    .submit({
      id: proposal.id,
      kind: "research",
      title: proposal.title.slice(0, 100),
      rationale: proposal.rationale,
      risk: "review",
      evidence: [`${proposal.plan.ops.length} step(s) over ${proposal.plan.active} live memories`],
      dryRun: async () => ({
        ok: true,
        detail: describePlan(proposal.plan.ops),
      }),
      apply: async () => {
        const report = await applyConsolidation(proposal.plan, {
          dial: "full",
          now: Date.now(),
          approved: true,
        });
        appliedRunId = report.runId;
        return {
          ok:
            report.status === "applied" || report.status === "partial" || report.status === "empty",
          detail: reportLine(report),
          ...(report.runId ? { checkpoint: report.runId } : {}),
        };
      },
      rollback: async (checkpoint) => {
        const id = checkpoint ?? appliedRunId;
        if (!id) return { ok: true, detail: "nothing to roll back" };
        const undone = await undoConsolidation(id);
        return {
          ok: undone.ok,
          detail: undone.ok ? `${undone.restored} memories restored` : undone.reason,
        };
      },
    })
    .catch(() => undefined);
}

/** "3 promotions, 2 duplicate folds, ..." for the dry run and the approval card. */
export function describePlan(ops: readonly PlanOp[]): string {
  const count = (kind: PlanOp["op"]) => ops.filter((op) => op.op === kind).length;
  const folded = ops.reduce((sum, op) => (op.op === "merge" ? sum + op.loserIds.length : sum), 0);
  const bits = [
    count("promote") ? `${count("promote")} settled as facts` : "",
    count("belief") ? `${count("belief")} beliefs derived` : "",
    folded ? `${folded} duplicates folded` : "",
    count("demote") ? `${count("demote")} moved to History` : "",
    count("expire") ? `${count("expire")} expired` : "",
  ].filter(Boolean);
  return bits.length
    ? `${bits.join(", ")}; every row is saved first and can be restored`
    : "no change";
}

type Tally = {
  promoted: number;
  beliefs: number;
  merged: number;
  kept: number;
  demoted: number;
  expired: number;
  changedSinceScan: number;
  haltedOps: number;
  learned: string[];
  changed: string[];
  dropped: string[];
};

/**
 * Applies the part of the plan the dial allows now and files the rest for the owner. Order: expire, fold, History,
 * promote, beliefs. Before the first row changes, the "before" copy of every row the run will touch is on disk; if it
 * cannot be written, nothing changes. Stop everything is read before the run and before each step or row.
 */
export async function applyConsolidation(
  plan: ConsolidationPlan,
  ctx: ApplyContext,
): Promise<ConsolidationReport> {
  const target = ctx.target ?? engineTarget;
  const files = ctx.files ?? defaultConsolidationFiles();
  const halted = ctx.isHalted ?? (() => autonomy.getSnapshot().halted);
  const now = ctx.now;
  const dial = ctx.approved ? "full" : ctx.dial;
  const base = emptyReport(now, dial, "empty");
  base.skipped.protectedRows = plan.protectedRows;
  base.guardShare = plan.share;

  if (halted()) return { ...base, status: "halted", note: "Stop everything is on" };

  // The guard reads the rows as they are now, not as they were when an approved proposal was made.
  const liveNow = target.rows();
  const share = ctx.approved ? destructiveShare(plan.ops, liveNow) : plan.share;
  base.guardShare = share;
  if (share > CONSOLIDATION_CONFIG.maxDestructiveShare) {
    const report = {
      ...base,
      status: "guard" as const,
      guardTripped: true,
      note: "too large a change",
    };
    if (ctx.notify !== false) pushNotice(report);
    return report;
  }
  if (!plan.ops.length) return { ...base, note: "nothing to tidy" };

  const { auto, ask } = ctx.approved
    ? { auto: [...plan.ops], ask: [] as PlanOp[] }
    : splitByDial(plan, dial);

  if (ask.length) {
    const proposal: Proposal = {
      id: `memory-consolidation-${dayOf(now)}-${hash36(JSON.stringify(ask.map(opRowIds)))}`,
      title: "Tidy my memory",
      rationale: `${describePlan(ask)}.`,
      plan: {
        ...plan,
        ops: ask,
        destructive: destructiveCount(ask),
        share: destructiveShare(ask, liveNow),
      },
      dial,
    };
    (ctx.propose ?? defaultPropose)(proposal);
  }
  base.skipped.awaitingApproval = ask.length;

  if (!auto.length) {
    return {
      ...base,
      status: ask.length ? "proposed" : "empty",
      note: ask.length ? "waiting for your approval" : "nothing to tidy",
    };
  }

  // The run id names the file; it is the same for the same plan at the same time.
  const runId = `cons-${now.toString(36)}-${hash36(JSON.stringify(auto.map(opRowIds)))}`;
  const wanted = new Set(auto.flatMap(opRowIds));
  const before = liveNow.filter((row) => wanted.has(row.id)).map(cloneRow);
  const record: RunRecord = {
    version: 1,
    runId,
    at: now,
    dial,
    status: "applying",
    rows: before,
    beliefsCreated: [],
    counts: { promoted: 0, beliefs: 0, merged: 0, demoted: 0, expired: 0 },
  };
  // Write ahead: the run changes nothing until the undo copy is durable.
  if (!(await files.write("consolidations", runId, record))) {
    return {
      ...base,
      status: "failed",
      note: "could not save the undo copy, so nothing was changed",
    };
  }

  const tally: Tally = {
    promoted: 0,
    beliefs: 0,
    merged: 0,
    kept: 0,
    demoted: 0,
    expired: 0,
    changedSinceScan: 0,
    haltedOps: 0,
    learned: [],
    changed: [],
    dropped: [],
  };
  const promote = ctx.promote ?? ((row: MemoryItem) => promoteIfEvidenced(row).promoted);
  const deriveBelief =
    ctx.deriveBelief ??
    ((row: MemoryItem) => {
      deriveKnowledgeFromMemory(row);
    });
  const knowledgeIds =
    ctx.knowledgeIds ?? (() => brainKnowledge.getSnapshot().entries.map((entry) => entry.id));
  const beliefsBefore = new Set(knowledgeIds());

  const current = () => new Map(target.rows().map((row) => [row.id, row]));
  /** Rows this run already changed: a later step of the same run may change them again. */
  const own = new Set<string>();
  const commit = (changes: ReadonlyArray<{ id: string; patch: Partial<MemoryItem> }>) => {
    for (const change of changes) own.add(change.id);
    return target.apply(changes, now);
  };
  const usable = (rows: Map<string, MemoryItem>, id: string, sig: number | undefined) => {
    const row = rows.get(id);
    if (!row || row.tier === "archived" || row.supersededAt) return null;
    if (sig !== undefined && !own.has(id) && row.updatedAt !== sig) return null;
    if (target.isForgotten(row)) return null;
    return row;
  };

  const steps: Array<{ name: PlanOp["op"]; run: () => void }> = [
    {
      name: "expire",
      run: () => {
        const rows = current();
        const changes: Array<{ id: string; patch: Partial<MemoryItem> }> = [];
        for (const op of auto) {
          if (op.op !== "expire") continue;
          const row = usable(rows, op.id, op.sig);
          if (!row) {
            tally.changedSinceScan += 1;
            continue;
          }
          changes.push({
            id: row.id,
            patch: {
              tier: "archived",
              pinned: false,
              invalidReason: "expired",
              validUntil: row.validUntil ?? row.expiresAt ?? now,
            },
          });
          tally.dropped.push(titleOf(row));
        }
        tally.expired += commit(changes);
      },
    },
    {
      name: "merge",
      run: () => {
        const rows = current();
        const changes: Array<{ id: string; patch: Partial<MemoryItem> }> = [];
        for (const op of auto) {
          if (op.op !== "merge") continue;
          const keeper = usable(rows, op.keeperId, op.sigs[op.keeperId]);
          if (!keeper) {
            tally.changedSinceScan += op.loserIds.length;
            continue;
          }
          const losers = op.loserIds
            .map((id) => usable(rows, id, op.sigs[id]))
            .filter((row): row is MemoryItem => Boolean(row));
          tally.changedSinceScan += op.loserIds.length - losers.length;
          if (!losers.length) continue;
          const everyone = [keeper, ...losers];
          changes.push({
            id: keeper.id,
            patch: {
              relatedIds: [
                ...new Set([...(keeper.relatedIds ?? []), ...losers.map((row) => row.id)]),
              ].slice(-24),
              uses: everyone.reduce((sum, row) => sum + row.uses, 0),
              confidence: Math.max(...everyone.map((row) => row.confidence)),
              lastUsedAt: Math.max(...everyone.map((row) => row.lastUsedAt || 0)),
              freshnessAt: Math.max(...everyone.map((row) => row.freshnessAt ?? row.updatedAt)),
              tags: [...new Set(everyone.flatMap((row) => row.tags ?? []))],
              consolidations: (keeper.consolidations ?? 0) + 1,
            },
          });
          for (const loser of losers) {
            changes.push({
              id: loser.id,
              patch: {
                tier: "archived",
                pinned: false,
                supersededAt: now,
                validUntil: loser.validUntil ?? now,
                invalidReason: `merged into ${keeper.id}`,
                relatedIds: [...new Set([...(loser.relatedIds ?? []), keeper.id])],
                contradiction: false,
              },
            });
          }
          tally.merged += losers.length;
          tally.kept += 1;
          tally.changed.push(titleOf(keeper));
        }
        commit(changes);
      },
    },
    {
      name: "demote",
      run: () => {
        const rows = current();
        const changes: Array<{ id: string; patch: Partial<MemoryItem> }> = [];
        for (const op of auto) {
          if (op.op !== "demote") continue;
          const row = usable(rows, op.id, op.sig);
          if (!row) {
            tally.changedSinceScan += 1;
            continue;
          }
          changes.push({
            id: row.id,
            patch: {
              tier: "archived",
              pinned: false,
              invalidReason: "history",
              validUntil: row.validUntil ?? now,
            },
          });
          tally.dropped.push(titleOf(row));
        }
        tally.demoted += commit(changes);
      },
    },
    {
      name: "promote",
      run: () => {
        for (const op of auto) {
          if (op.op !== "promote") continue;
          if (halted()) {
            tally.haltedOps += 1;
            continue;
          }
          const row = usable(current(), op.id, op.sig);
          if (!row) {
            tally.changedSinceScan += 1;
            continue;
          }
          // Settling a fact also derives its belief; the ones this creates are recorded for an undo too.
          const known = new Set(knowledgeIds());
          if (!promote(row)) continue;
          const made = knowledgeIds().filter((id) => !known.has(id));
          for (const id of made) record.beliefsCreated.push(id);
          tally.beliefs += made.length;
          commit([{ id: row.id, patch: { consolidations: (row.consolidations ?? 0) + 1 } }]);
          tally.promoted += 1;
          tally.learned.push(titleOf(row));
        }
      },
    },
    {
      name: "belief",
      run: () => {
        for (const op of auto) {
          if (op.op !== "belief") continue;
          if (halted()) {
            tally.haltedOps += 1;
            continue;
          }
          const row = usable(current(), op.id, op.sig);
          if (!row) {
            tally.changedSinceScan += 1;
            continue;
          }
          const known = new Set(knowledgeIds());
          deriveBelief(row);
          const made = knowledgeIds().filter((id) => !known.has(id));
          for (const id of made) record.beliefsCreated.push(id);
          if (made.length) {
            tally.beliefs += made.length;
            tally.learned.push(titleOf(row));
          }
        }
      },
    },
  ];

  let stopped = false;
  for (const step of steps) {
    if (!auto.some((op) => op.op === step.name)) continue;
    if (halted()) {
      stopped = true;
      tally.haltedOps += auto.filter((op) => op.op === step.name).length;
      continue;
    }
    step.run();
  }
  stopped = stopped || tally.haltedOps > 0;

  record.status = stopped ? "halted" : "done";
  record.counts = {
    promoted: tally.promoted,
    beliefs: tally.beliefs,
    merged: tally.merged,
    demoted: tally.demoted,
    expired: tally.expired,
  };
  // The beliefs this run created are recorded so an undo can remove them. If this write fails the rows are still
  // restorable from the copy written ahead.
  await files.write("consolidations", runId, record);

  const report: ConsolidationReport = {
    ...base,
    runId,
    status: stopped ? "partial" : "applied",
    learned: {
      promoted: tally.promoted,
      beliefs: tally.beliefs,
      titles: tally.learned.slice(0, MAX_TITLES),
    },
    changed: { merged: tally.merged, kept: tally.kept, titles: tally.changed.slice(0, MAX_TITLES) },
    dropped: {
      demoted: tally.demoted,
      expired: tally.expired,
      titles: tally.dropped.slice(0, MAX_TITLES),
    },
    skipped: {
      ...base.skipped,
      changedSinceScan: tally.changedSinceScan,
      halted: tally.haltedOps,
    },
    note: stopped ? "Stop everything came on during the run" : "",
  };

  await saveSummary(files, report);
  const touched = tally.promoted + tally.beliefs + tally.merged + tally.demoted + tally.expired;
  if (touched) {
    noteRun(
      {
        runId,
        at: now,
        title: `Tidied memory: ${reportBits(report).join(", ")}`.slice(0, 200),
        undo: `Put ${before.length} memories back as they were.`,
      },
      now,
    );
    void (ctx.rebuildMirror ?? defaultRebuildMirror)().catch(() => undefined);
  }
  if (ctx.notify !== false) pushNotice(report);
  return report;
}

function pushNotice(report: ConsolidationReport) {
  if (report.status === "empty" || report.status === "halted" || report.status === "off") return;
  notifications.push({
    id: `memory:consolidation:${dayOf(report.at)}`,
    level: report.status === "guard" || report.status === "failed" ? "warn" : "info",
    title: "Memory tidy-up",
    detail: reportLine(report),
    source: "Memory",
    route: "/memory",
  });
}

type DaySummary = { date: string; runs: ConsolidationReport[] };

async function saveSummary(files: ConsolidationFiles, report: ConsolidationReport) {
  const date = dayOf(report.at);
  try {
    const saved = (await files.read("summaries", date)) as Partial<DaySummary> | null;
    const runs = Array.isArray(saved?.runs) ? saved.runs : [];
    const body: DaySummary = { date, runs: [...runs, report].slice(-20) };
    await files.write("summaries", date, body);
  } catch {
    /* the summary is a convenience; the run record is the one that matters */
  }
}

/* --------------------------------------------------------------------- undo */

export type UndoResult =
  { ok: true; restored: number; keptNewer: number } | { ok: false; reason: string };

export type UndoContext = {
  target?: ConsolidationTarget;
  files?: ConsolidationFiles;
  forgetBelief?: (id: string) => boolean;
  rebuildMirror?: () => Promise<void>;
  now?: number;
};

/**
 * Puts every row a run touched back exactly as it was before the run, and removes the beliefs the run created. A row
 * the owner forgot since is not brought back, and a row the owner edited after the run keeps the newer words
 * (`keptNewer` counts them). The run file is kept, marked undone, so a second undo does nothing.
 */
export async function undoConsolidation(runId: string, ctx: UndoContext = {}): Promise<UndoResult> {
  const files = ctx.files ?? defaultConsolidationFiles();
  const target = ctx.target ?? engineTarget;
  const saved = (await files.read("consolidations", runId).catch(() => null)) as RunRecord | null;
  if (!saved || saved.version !== 1 || saved.runId !== runId || !Array.isArray(saved.rows)) {
    return { ok: false, reason: "I do not have the saved copy of that tidy-up any more." };
  }
  if (saved.undoneAt) return { ok: false, reason: "That tidy-up was already undone." };
  // A row the owner changed after the run (its stamp is neither the run's nor the saved one) keeps the newer words.
  const now = new Map(target.rows().map((row) => [row.id, row.updatedAt]));
  const back = saved.rows.filter((row) => {
    const stamp = now.get(row.id);
    return stamp === undefined || stamp === saved.at || stamp === row.updatedAt;
  });
  const restored = target.restore(back);
  const forget = ctx.forgetBelief ?? ((id: string) => brainKnowledge.forget(id));
  for (const id of saved.beliefsCreated ?? []) forget(id);
  const at = ctx.now ?? Date.now();
  await files.write("consolidations", runId, { ...saved, undoneAt: at });
  const state = loadIndex();
  state.runs = state.runs.map((entry) =>
    entry.runId === runId ? { ...entry, undoneAt: at } : entry,
  );
  saveIndex();
  void (ctx.rebuildMirror ?? defaultRebuildMirror)().catch(() => undefined);
  return { ok: true, restored, keptNewer: saved.rows.length - back.length };
}

/**
 * Forgetting reaches the tidy-up files too: the "before" copy of every row a run touched (memory/consolidations) holds
 * the words, and the day summaries hold row titles. Rows of the forgotten ids or sentences leave the copies (an undo of
 * the rest still works), and the matching summary lines go. Returns how many copies were removed and files rewritten.
 */
export async function scrubConsolidationFiles(
  wanted: { ids: readonly string[]; texts: readonly string[]; titles?: readonly string[] },
  files: ConsolidationFiles = defaultConsolidationFiles(),
): Promise<{ dropped: number; files: number }> {
  const ids = new Set(wanted.ids);
  const prints = new Set(wanted.texts.map((text) => contentFingerprint(text)).filter(Boolean));
  const titles = new Set(
    (wanted.titles ?? []).map((title) => title.trim().toLowerCase()).filter(Boolean),
  );
  let dropped = 0;
  let rewritten = 0;
  const gone = (row: MemoryItem) =>
    ids.has(row.id) ||
    (row.sensitivity !== "sensitive" && prints.has(contentFingerprint(row.text ?? "")));
  for (const name of await files.list("consolidations").catch(() => [] as string[])) {
    const saved = (await files.read("consolidations", name).catch(() => null)) as RunRecord | null;
    if (!saved || !Array.isArray(saved.rows)) continue;
    const kept = saved.rows.filter((row) => !gone(row));
    if (kept.length === saved.rows.length) continue;
    dropped += saved.rows.length - kept.length;
    if (await files.write("consolidations", name, { ...saved, rows: kept })) rewritten += 1;
  }
  if (titles.size) {
    for (const name of await files.list("summaries").catch(() => [] as string[])) {
      const saved = (await files.read("summaries", name).catch(() => null)) as DaySummary | null;
      if (!saved || !Array.isArray(saved.runs)) continue;
      let touched = 0;
      const clean = (list: unknown): string[] =>
        (Array.isArray(list) ? (list as string[]) : []).filter((line) => {
          const hit = typeof line === "string" && titles.has(line.trim().toLowerCase());
          if (hit) touched += 1;
          return !hit;
        });
      const runs = saved.runs.map((run) => ({
        ...run,
        learned: { ...run.learned, titles: clean(run.learned?.titles) },
        changed: { ...run.changed, titles: clean(run.changed?.titles) },
        dropped: { ...run.dropped, titles: clean(run.dropped?.titles) },
      }));
      if (!touched) continue;
      dropped += touched;
      if (await files.write("summaries", name, { ...saved, runs })) rewritten += 1;
    }
  }
  return { dropped, files: rewritten };
}

/* ------------------------------------------------------------- the one run */

export type RunOptions = Partial<Omit<ApplyContext, "dial" | "now">> & {
  now?: number;
  dial?: Dial;
  config?: ConsolidationConfig;
  judge?: ConsolidationJudge;
  /** Owner settings; read from the autonomy record when not given. */
  learn?: boolean;
};

/** One whole pass: read the rows, plan, apply what the dial allows, file the rest. Never throws. */
export async function runConsolidation(options: RunOptions = {}): Promise<ConsolidationReport> {
  const now = options.now ?? Date.now();
  const settings = autonomy.getSnapshot();
  const dial = options.dial ?? dialFromLevel(settings.approvalLevel);
  const halted = options.isHalted ?? (() => autonomy.getSnapshot().halted);
  if (halted()) return emptyReport(now, dial, "halted", "Stop everything is on");
  if (options.dial === undefined && settings.autonomyEnabled === false) {
    return emptyReport(now, dial, "off", "background work is switched off");
  }
  try {
    const target = options.target ?? engineTarget;
    const rows = target.rows();
    const beliefSources = new Set(
      brainKnowledge
        .getSnapshot()
        .entries.map((entry) => entry.derivedFromMemoryId)
        .filter((id): id is string => typeof id === "string"),
    );
    let plan = planConsolidation(rows, now, {
      ...(options.config ? { config: options.config } : {}),
      isForgotten: (row) => target.isForgotten(row),
      beliefSources,
      learn: options.learn ?? settings.learningEnabled !== false,
      recurring: new Set(recurringPreferences(rows, now)),
    });
    if (options.judge) plan = await refineWithJudge(plan, rows, options.judge);
    const { judge: _judge, learn: _learn, config: _config, ...rest } = options;
    return await applyConsolidation(plan, { ...rest, dial, now, isHalted: halted });
  } catch (error) {
    return emptyReport(now, dial, "failed", error instanceof Error ? error.message : String(error));
  }
}
