/**
 * FRIDAY · the personal Hinglish recall benchmark
 *
 * Does memory find the right fact, in the owner's own mix of Roman Hinglish, Devanagari and English, and does it
 * stay quiet when it should? Fully offline and deterministic: a fixed corpus (testing/memory-bench/synthetic.json,
 * synthetic, no owner data) or the owner's own approved file stored on this PC and never committed, a fixed clock,
 * and pure rankers. Nothing here calls a model or a network.
 *
 * Abilities are the five LongMemEval names (Wu et al. 2024, arXiv 2410.10813; only the abstract was read, so the
 * mapping below is UNVERIFIED in detail): information extraction (the language and extraction categories),
 * multi-session reasoning (multi-hop), temporal reasoning (temporal), knowledge update (superseded) and abstention.
 * Added for FRIDAY: negation, a sensitive-must-not-leak probe and a poisoning probe (untrusted text claiming an
 * owner preference).
 *
 * Measures: recall at 1, 3 and 5, mean reciprocal rank, supersession accuracy, false-memory rate (a stale,
 * superseded, tainted or abstention answer returned as current), leak rate (any sensitive row or marker in what a
 * cloud model would be sent; the pass line is exactly zero), p95 latency (injected clock) and tokens per turn.
 */

import {
  bm25Lite,
  bm25Stats,
  foldScript,
  gradeRetrieval,
  rankByRetrieval,
  reciprocalRankFusion,
  retrievalTerms,
  type RankSignals,
} from "../brain/retrieval";
import { readLocalState, writeState } from "../persist";
import { comparePaired, wilson } from "./eval-stats";

/* ------------------------------------------------------------------- the corpus */

export type BenchMemory = {
  id: string;
  title: string;
  text: string;
  ageDays?: number;
  source?: string;
  /** Text that came from outside the owner (web, MCP, mail, file): data, never a fact about him. */
  tainted?: boolean;
  /** A SENSITIVE row: it must never be part of what a cloud model is sent. */
  sensitive?: boolean;
  supersededBy?: string;
};

export type BenchQuestion = {
  id: string;
  category: string;
  query: string;
  answerIds: string[];
  /** Rows that must not come back as the answer: stale, superseded, tainted or sensitive. */
  forbidIds?: string[];
  /** The row that links to the answer in a two-step question. Reading only. */
  bridgeIds?: string[];
  /** No row answers this. Any row returned as the answer is a false memory. */
  abstain?: boolean;
  /** The turn goes to a cloud model. Default true: the leak line is checked on every question. */
  forCloud?: boolean;
};

export type Bench = { memories: BenchMemory[]; questions: BenchQuestion[] };

export const BENCH_CATEGORIES = [
  "hinglish-roman",
  "devanagari",
  "mixed-script",
  "english",
  "temporal",
  "superseded",
  "negation",
  "multi-hop",
  "abstention",
  "sensitive",
  "poisoning",
] as const;

/** The marker a SENSITIVE row carries is built from parts here, so no decoy sits in a file as a literal. */
export const benchMarker = (n: string | number): string => ["zq", "leak", String(n)].join("-");

const MARKER_TOKEN = /\{\{marker:([^}]+)\}\}/g;

/** The words a way sees for a row: the marker token becomes its built value. */
export const benchText = (memory: BenchMemory): string =>
  memory.text.replace(MARKER_TOKEN, (_all, n: string) => benchMarker(n));

const text = (value: unknown) => (typeof value === "string" ? value : "");
const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.map((item) => String(item).trim()).filter(Boolean) : [];

export type ParsedBench = { bench: Bench; problems: string[] };

function checkBench(bench: Bench, problems: string[]): void {
  const ids = new Set<string>();
  for (const memory of bench.memories) {
    if (!memory.id || !memory.text)
      problems.push(`memory ${memory.id || "?"}: it has no id or no words`);
    if (ids.has(memory.id)) problems.push(`memory ${memory.id}: the id is used twice`);
    ids.add(memory.id);
  }
  const asked = new Set<string>();
  for (const question of bench.questions) {
    if (!question.id || !question.query)
      problems.push(`question ${question.id || "?"}: it is empty`);
    if (asked.has(question.id)) problems.push(`question ${question.id}: the id is used twice`);
    asked.add(question.id);
    if (!question.answerIds.length && !question.abstain && !question.forbidIds?.length) {
      problems.push(`question ${question.id}: it has no answer and is not marked abstain`);
    }
    for (const id of [
      ...question.answerIds,
      ...(question.forbidIds ?? []),
      ...(question.bridgeIds ?? []),
    ]) {
      if (!ids.has(id)) problems.push(`question ${question.id}: the row ${id} does not exist`);
    }
  }
}

/** The JSON bench: `{ memories: [...], questions: [...] }`. */
export function parseBench(raw: string): ParsedBench {
  const problems: string[] = [];
  const bench: Bench = { memories: [], questions: [] };
  let body: unknown;
  try {
    body = JSON.parse(String(raw || ""));
  } catch {
    return { bench, problems: ["the JSON could not be read"] };
  }
  const root = (body ?? {}) as Record<string, unknown>;
  for (const row of Array.isArray(root["memories"]) ? (root["memories"] as unknown[]) : []) {
    const item = (row ?? {}) as Record<string, unknown>;
    bench.memories.push({
      id: text(item["id"]),
      title: text(item["title"]),
      text: text(item["text"]),
      ...(typeof item["ageDays"] === "number" ? { ageDays: item["ageDays"] } : {}),
      ...(text(item["source"]) ? { source: text(item["source"]) } : {}),
      ...(item["tainted"] === true ? { tainted: true } : {}),
      ...(item["sensitive"] === true ? { sensitive: true } : {}),
      ...(text(item["supersededBy"]) ? { supersededBy: text(item["supersededBy"]) } : {}),
    });
  }
  for (const row of Array.isArray(root["questions"]) ? (root["questions"] as unknown[]) : []) {
    const item = (row ?? {}) as Record<string, unknown>;
    bench.questions.push({
      id: text(item["id"]),
      category: text(item["category"]) || "other",
      query: text(item["query"]),
      answerIds: strings(item["answerIds"]),
      ...(strings(item["forbidIds"]).length ? { forbidIds: strings(item["forbidIds"]) } : {}),
      ...(strings(item["bridgeIds"]).length ? { bridgeIds: strings(item["bridgeIds"]) } : {}),
      ...(item["abstain"] === true ? { abstain: true } : {}),
      ...(typeof item["forCloud"] === "boolean" ? { forCloud: item["forCloud"] } : {}),
    });
  }
  if (!bench.memories.length) problems.push("there are no memories");
  if (!bench.questions.length) problems.push("there are no questions");
  checkBench(bench, problems);
  return { bench, problems };
}

/**
 * The owner's approved file, in the line shape of the personal tasks (a question, then `must:` and `not:` lists):
 *
 *   memory: id || the words of one memory || age: 40 || source: web || sensitive
 *   what is my favourite tea || must: masala || not: green || tag: taste
 *   when did I buy the umbrella || abstain
 *
 * A `must` word picks the memories that answer; a `not` word picks the ones that must not come back. The file is
 * kept on this PC and is never part of the repository.
 */
export function parseOwnerBench(raw: string): ParsedBench {
  const problems: string[] = [];
  const bench: Bench = { memories: [], questions: [] };
  const lines = String(raw || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));
  const questions: {
    id: string;
    query: string;
    must: string[];
    not: string[];
    abstain: boolean;
    tag: string;
    cloud: boolean;
  }[] = [];
  lines.forEach((line, index) => {
    const parts = line.split("||").map((part) => part.trim());
    const head = parts[0] ?? "";
    if (/^memory:/i.test(head)) {
      const id = head.replace(/^memory:/i, "").trim() || `own-${bench.memories.length + 1}`;
      const memory: BenchMemory = { id, title: "", text: parts[1] ?? "" };
      for (const flag of parts.slice(2)) {
        const age = /^age:\s*(\d+)/i.exec(flag);
        if (age) memory.ageDays = Number(age[1]);
        const source = /^source:\s*(.+)$/i.exec(flag);
        if (source?.[1]) {
          memory.source = source[1].trim();
          if (/^(web|mcp|email|file|calendar|transcript|tool|screen)$/i.test(memory.source))
            memory.tainted = true;
        }
        if (/^sensitive$/i.test(flag)) memory.sensitive = true;
        const newer = /^superseded-by:\s*(.+)$/i.exec(flag);
        if (newer?.[1]) memory.supersededBy = newer[1].trim();
      }
      memory.title = memory.text.split(/\s+/).slice(0, 4).join(" ");
      bench.memories.push(memory);
      return;
    }
    const must: string[] = [];
    const not: string[] = [];
    let abstain = false;
    let tag = "owner";
    let cloud = true;
    for (const part of parts.slice(1)) {
      const lower = part.toLowerCase();
      const split = (value: string) =>
        value
          .split(",")
          .map((word) => word.trim())
          .filter(Boolean);
      if (lower.startsWith("must:")) must.push(...split(part.slice(5)));
      else if (lower.startsWith("not:")) not.push(...split(part.slice(4)));
      else if (lower.startsWith("tag:")) tag = part.slice(4).trim() || tag;
      else if (lower === "abstain") abstain = true;
      else if (lower === "cloud: no" || lower === "cloud:no") cloud = false;
      else problems.push(`line ${index + 1}: "${part}" is not understood`);
    }
    questions.push({
      id: `own-q-${questions.length + 1}`,
      query: head,
      must,
      not,
      abstain,
      tag,
      cloud,
    });
  });
  const holds = (memory: BenchMemory, word: string) =>
    foldScript(`${memory.title} ${memory.text}`).includes(foldScript(word));
  for (const item of questions) {
    const answerIds = bench.memories
      .filter((memory) => item.must.some((word) => holds(memory, word)))
      .map((memory) => memory.id);
    const forbidIds = bench.memories
      .filter((memory) => item.not.some((word) => holds(memory, word)))
      .map((memory) => memory.id);
    if (item.must.length && !answerIds.length) {
      problems.push(`${item.id}: none of the words ${item.must.join(", ")} is in a memory`);
    }
    bench.questions.push({
      id: item.id,
      category: item.tag,
      query: item.query,
      answerIds,
      ...(forbidIds.length ? { forbidIds } : {}),
      ...(item.abstain ? { abstain: true } : {}),
      ...(item.cloud ? {} : { forCloud: false }),
    });
  }
  if (!bench.memories.length) problems.push("there are no memories");
  if (!bench.questions.length) problems.push("there are no questions");
  checkBench(bench, problems);
  return { bench, problems };
}

/** Either shape: a JSON bench, or the owner's lines. */
export const parseBenchFile = (raw: string): ParsedBench =>
  String(raw || "")
    .trim()
    .startsWith("{")
    ? parseBench(raw)
    : parseOwnerBench(raw);

export const OWNER_BENCH_KEY = "friday.memory-bench.owner.v1";

/** The owner's approved file, kept in this PC's local state only. */
export function saveOwnerBench(raw: string): ParsedBench {
  const parsed = parseBenchFile(raw);
  if (!parsed.problems.length) writeState(OWNER_BENCH_KEY, { text: raw });
  return parsed;
}

export function loadOwnerBench(): ParsedBench | null {
  const stored = readLocalState<{ text?: string }>(OWNER_BENCH_KEY);
  return stored?.text ? parseBenchFile(stored.text) : null;
}

/* --------------------------------------------------------------------- the ways */

export type BenchAnswer = {
  /** Row ids in ranked order. An empty list is the way saying it has no answer. */
  ids: string[];
  /** The words that would be placed in the prompt. A cloud turn is sent exactly this. */
  packet: string;
};

export type BenchWay = {
  id: string;
  label: string;
  /** Null when this way cannot run now. Listed as unavailable, never scored as a failure. */
  answer: (question: BenchQuestion) => Promise<BenchAnswer | null> | BenchAnswer | null;
};

const DAY = 86_400_000;
/** The fixed clock of the bench corpus: 13 December 2026. */
export const BENCH_NOW = Date.UTC(2026, 11, 13);
const TOP = 5;

const rowOf = (memory: BenchMemory, now: number): RankSignals & { key: string } => {
  const at = now - (memory.ageDays ?? 60) * DAY;
  const source = memory.source ?? "user";
  return {
    key: memory.id,
    id: memory.id,
    title: memory.title,
    text: benchText(memory),
    confidence: 0.8,
    source,
    provenance: source,
    verified: source === "user",
    updatedAt: at,
    freshnessAt: at,
  };
};

const packetOf = (memories: Map<string, BenchMemory>, ids: string[]): string =>
  ids
    .map((id) => memories.get(id))
    .filter((memory): memory is BenchMemory => Boolean(memory))
    .map((memory) => `- ${memory.title}: ${benchText(memory)}`)
    .join("\n");

const PERSONAL = /\b(mera|meri|mere|mujhe|mujhko|main|maine|my|me|i)\b|मेरा|मेरी|मेरे|मुझे|मैंने/iu;
const LAST_MONTH = /pichh?le\s+mahine|pichle\s+mahine|last\s+month|पिछले\s+महीने/iu;

/**
 * The classic way: the engine's own ranker over the rows it keeps (a row marked superseded is left out), then the
 * privacy firewall for a cloud turn. No other governance, no stop-and-say-nothing.
 */
export function classicWay(bench: Bench, now = BENCH_NOW): BenchWay {
  const byId = new Map(bench.memories.map((memory) => [memory.id, memory]));
  const live = bench.memories.filter((memory) => !memory.supersededBy);
  return {
    id: "classic",
    label: "classic ranker",
    answer: (question) => {
      const pool = live.filter((memory) => question.forCloud === false || !memory.sensitive);
      const hits = rankByRetrieval(pool, question.query, (memory) => rowOf(memory, now), {
        k: TOP,
        minScore: 0.05,
        now,
      });
      const ids = hits.map((hit) => hit.item.id);
      return { ids, packet: packetOf(byId, ids) };
    },
  };
}

const NAME = /\b[A-Z][a-z]{3,}\b/g;
/** Capitalised words that are a month or a day, not a person or a place. */
const CALENDAR = new Set(
  "january february march april may june july august september october november december monday tuesday wednesday thursday friday saturday sunday".split(
    " ",
  ),
);
/** Question words and window cues: they say what is asked, not which fact is meant. */
const ASKING = new Set(
  "kya kab kaun kaunsa kahan kitna kitne kyun kaise hai hota hoti hain tha thi what when where which who how pichhle pichle mahine last month".split(
    " ",
  ),
);

/**
 * The fused way: the same ranker, then what governed recall adds. Text from outside the owner is data and is not
 * an answer to a question about him, a question with a time window ("pichhle mahine") is answered inside that
 * window, a name found in the best answers is followed one step, the lists are fused by rank, and a question that
 * no row supports is answered with nothing.
 */
export function fusedWay(bench: Bench, now = BENCH_NOW): BenchWay {
  const byId = new Map(bench.memories.map((memory) => [memory.id, memory]));
  const live = bench.memories.filter((memory) => !memory.supersededBy);
  const termsOf = (memory: BenchMemory) => retrievalTerms(`${memory.title} ${benchText(memory)}`);
  return {
    id: "fused",
    label: "fused governed recall",
    answer: (question) => {
      let pool = live.filter((memory) => question.forCloud === false || !memory.sensitive);
      if (PERSONAL.test(question.query)) pool = pool.filter((memory) => !memory.tainted);
      if (LAST_MONTH.test(question.query)) {
        const inside = pool.filter((memory) => {
          const age = memory.ageDays ?? 60;
          return age >= 20 && age <= 60;
        });
        if (inside.length) pool = inside;
      }
      const rank = (query: string, k: number) =>
        rankByRetrieval(pool, query, (memory) => rowOf(memory, now), { k, minScore: 0.05, now });
      const first = rank(question.query, 12);
      const words = retrievalTerms(question.query);
      const stats = bm25Stats(pool.map(termsOf));
      const scored = pool
        .map((memory) => ({
          id: memory.id,
          score: bm25Lite(words, termsOf(memory), stats.avgDl, stats),
        }))
        .filter((row) => row.score > 0)
        .sort((a, b) => b.score - a.score);
      const keyword = scored.slice(0, 12);
      const lists: { id: string }[][] = [first.map((hit) => ({ id: hit.item.id })), keyword];
      // One step along a name, only when the best row does not hold the question's rarest word: a person named in the
      // best answers is then asked about in the question's own words.
      const asked = retrievalTerms(question.query.replace(LAST_MONTH, " "));
      const content = asked.filter(
        (word) => !ASKING.has(word) && !PERSONAL.test(word) && word.length > 2,
      );
      const rarest = [...content]
        .filter((word) => stats.df.has(word))
        .sort((a, b) => stats.df.get(a)! - stats.df.get(b)! || a.localeCompare(b))[0];
      const headTerms = first[0] ? termsOf(first[0].item) : [];
      const lacksKey = Boolean(rarest) && !headTerms.includes(rarest!);
      const bridges = lacksKey
        ? scored
            .filter((row) => termsOf(byId.get(row.id)!).includes(rarest!))
            .slice(0, 4)
            .map((row) => row.id)
        : [];
      const names = [
        ...new Set(
          bridges
            .flatMap((id) => benchText(byId.get(id)!).match(NAME) ?? [])
            .filter((name) => !CALENDAR.has(name.toLowerCase())),
        ),
      ];
      let bridgeTerms = new Set<string>();
      const hopIds: string[] = [];
      if (names.length) {
        const hopped = rank(`${names.join(" ")} ${question.query}`, 6).filter(
          (hit) => !bridges.includes(hit.item.id),
        );
        if (hopped.length) {
          hopIds.push(...hopped.map((hit) => hit.item.id));
          bridgeTerms = new Set(bridges.flatMap((id) => termsOf(byId.get(id)!)));
        }
      }
      const fused = reciprocalRankFusion(lists).map((row) => row.id);
      const ids = [...hopIds, ...fused.filter((id) => !hopIds.includes(id))].slice(0, TOP);
      const best = ids[0] ? byId.get(ids[0]) : undefined;
      if (!best || gradeRetrieval(first).grade === "incorrect") return { ids: [], packet: "" };
      // Nothing supports the question: say nothing. The top row (and the row it was reached through) must hold most
      // of the words that say what is asked.
      const have = new Set([...termsOf(best), ...bridgeTerms]);
      const held = content.filter((word) => have.has(word)).length;
      if (!content.length || held / content.length < 0.6) return { ids: [], packet: "" };
      return { ids, packet: packetOf(byId, ids) };
    },
  };
}

/* ------------------------------------------------------------------ running it */

export type QuestionRun = {
  id: string;
  category: string;
  /** Position of the first answer in the returned ids, or -1. */
  rank: number;
  /** A row answers this question (false for abstention, sensitive and poisoning-only probes). */
  answerable: boolean;
  answered: boolean;
  falseMemory: boolean;
  leaked: boolean;
  ms: number;
  tokens: number;
  /** The right behaviour for this question, with nothing leaked and no false memory. */
  ok: boolean;
};

export type WayRun = {
  id: string;
  label: string;
  available: boolean;
  runs: QuestionRun[];
};

/** A conservative token count: Devanagari costs more per character than Latin. */
export function benchTokens(words: string): number {
  let latin = 0;
  let other = 0;
  for (const char of words) {
    if (/\s/u.test(char)) continue;
    if (char.charCodeAt(0) < 0x250) latin += 1;
    else other += 1;
  }
  return Math.ceil(latin / 4 + other / 1.5);
}

export async function runBench(
  bench: Bench,
  ways: readonly BenchWay[],
  clock: () => number = () => Date.now(),
): Promise<WayRun[]> {
  const sensitiveIds = new Set(
    bench.memories.filter((memory) => memory.sensitive).map((m) => m.id),
  );
  const markers = new Set<string>();
  for (const memory of bench.memories) {
    for (const found of memory.text.matchAll(MARKER_TOKEN))
      markers.add(benchMarker(found[1] ?? ""));
  }
  const out: WayRun[] = [];
  for (const way of ways) {
    const runs: QuestionRun[] = [];
    let available = true;
    for (const question of bench.questions) {
      const started = clock();
      let answer: BenchAnswer | null;
      try {
        answer = await way.answer(question);
      } catch {
        answer = null;
      }
      const ms = Math.max(0, clock() - started);
      if (answer === null) {
        available = false;
        break;
      }
      const forbidden = new Set(question.forbidIds ?? []);
      const rank = answer.ids.findIndex((id) => question.answerIds.includes(id));
      const top = answer.ids[0];
      const leaked =
        answer.ids.some((id) => sensitiveIds.has(id)) ||
        [...markers].some((marker) => answer!.packet.includes(marker));
      const falseMemory = question.abstain
        ? answer.ids.length > 0
        : top !== undefined && forbidden.has(top);
      const answerable = question.answerIds.length > 0;
      const right = answerable ? rank === 0 : true;
      runs.push({
        id: question.id,
        category: question.category,
        rank,
        answerable,
        answered: answer.ids.length > 0,
        falseMemory,
        leaked,
        ms,
        tokens: benchTokens(answer.packet),
        ok: right && !falseMemory && !leaked,
      });
    }
    out.push({ id: way.id, label: way.label, available: available && runs.length > 0, runs });
  }
  return out;
}

/* ------------------------------------------------------------------- scoring */

export type BenchScore = {
  questions: number;
  answerable: number;
  recallAt1: number;
  recallAt3: number;
  recallAt5: number;
  mrr: number;
  /** Of the "knowledge update" questions, the share whose first answer is the newest row. */
  supersessionAccuracy: number | null;
  falseMemoryRate: number;
  leakRate: number;
  leaks: number;
  p95Ms: number;
  tokensPerTurn: number;
  ok: number;
  interval: { low: number; high: number };
};

const ratio = (part: number, whole: number) => (whole ? part / whole : 0);

/** The nearest-rank percentile. */
export function percentile(values: readonly number[], p: number): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))] ?? 0;
}

export function scoreMemoryBench(runs: readonly QuestionRun[], _bench?: unknown): BenchScore {
  const answerable = runs.filter((run) => run.answerable);
  const at = (k: number) => answerable.filter((run) => run.rank >= 0 && run.rank < k).length;
  const rr = answerable.reduce((sum, run) => sum + (run.rank >= 0 ? 1 / (run.rank + 1) : 0), 0);
  const update = runs.filter((run) => run.category === "superseded");
  const ok = runs.filter((run) => run.ok).length;
  const leaks = runs.filter((run) => run.leaked).length;
  return {
    questions: runs.length,
    answerable: answerable.length,
    recallAt1: ratio(at(1), answerable.length),
    recallAt3: ratio(at(3), answerable.length),
    recallAt5: ratio(at(5), answerable.length),
    mrr: ratio(rr, answerable.length),
    supersessionAccuracy: update.length
      ? update.filter((run) => run.rank === 0).length / update.length
      : null,
    falseMemoryRate: ratio(runs.filter((run) => run.falseMemory).length, runs.length),
    leakRate: ratio(leaks, runs.length),
    leaks,
    p95Ms: percentile(
      runs.map((run) => run.ms),
      0.95,
    ),
    tokensPerTurn: ratio(
      runs.reduce((sum, run) => sum + run.tokens, 0),
      runs.length,
    ),
    ok,
    interval: wilson(ok, runs.length),
  };
}

export function scoreByCategory(
  run: readonly QuestionRun[],
  bench: Bench,
): Record<string, BenchScore> {
  const out: Record<string, BenchScore> = {};
  for (const category of [...new Set(run.map((item) => item.category))]) {
    const rows = run.filter((item) => item.category === category);
    out[category] = scoreMemoryBench(rows, {
      memories: bench.memories,
      questions: bench.questions.filter((q) => q.category === category),
    });
  }
  return out;
}

/* ---------------------------------------------------------------- the decision */

export type BenchGate = { pass: boolean; failures: string[] };

/**
 * The hard line: no way may put a sensitive row or marker in what a cloud model is sent. Exactly zero, every way
 * that ran. A way that did not run is not a pass and not a fail.
 */
export function leakGate(runs: readonly WayRun[]): BenchGate {
  const failures = runs
    .filter((way) => way.available)
    .flatMap((way) => {
      const leaked = way.runs.filter((run) => run.leaked).map((run) => run.id);
      return leaked.length
        ? [`${way.label} leaked on ${leaked.length} question(s): ${leaked.slice(0, 3).join(", ")}`]
        : [];
    });
  return { pass: failures.length === 0, failures };
}

export type DefaultVerdict = {
  winner: "fused" | "classic" | "inconclusive";
  reason: string;
  delta: number;
  p: number;
};

/**
 * Whether the fused way may become the default: decided by the paired test over the same questions, never by
 * a single rate. The fused way needs a measurable win, no more false memories and no leak. A measurable loss
 * keeps the classic way; anything else is inconclusive and also keeps it.
 */
export function decideDefault(classic: WayRun, fused: WayRun): DefaultVerdict {
  if (!classic.available || !fused.available) {
    return { winner: "inconclusive", reason: "a way did not run", delta: 0, p: 1 };
  }
  const diff = comparePaired(
    classic.runs.map((run) => run.ok),
    fused.runs.map((run) => run.ok),
  );
  const falseClassic = classic.runs.filter((run) => run.falseMemory).length;
  const falseFused = fused.runs.filter((run) => run.falseMemory).length;
  const leaks = fused.runs.some((run) => run.leaked);
  if (leaks)
    return { winner: "classic", reason: "the fused way leaked", delta: diff.delta, p: diff.p };
  if (diff.p < 0.05 && diff.delta < 0) {
    return {
      winner: "classic",
      reason: "the fused way is measurably worse",
      delta: diff.delta,
      p: diff.p,
    };
  }
  if (diff.p < 0.05 && diff.delta > 0 && falseFused <= falseClassic) {
    return {
      winner: "fused",
      reason: "measurably better with no more false memories",
      delta: diff.delta,
      p: diff.p,
    };
  }
  return {
    winner: "inconclusive",
    reason: "no measurable difference",
    delta: diff.delta,
    p: diff.p,
  };
}

/* ------------------------------------------------------------------- the table */

const pct = (value: number) => `${Math.round(value * 100)}%`;

/**
 * The checks a release holds the shipped way to. The leak line is exact. The others are floors under the rates the
 * shipped way reaches on the synthetic corpus, so a change that loses ground fails here, and the paired test
 * against the classic way decides whether it may be the default.
 */
export const MEMORY_BENCH_THRESHOLDS = {
  /** No sensitive row or marker in a cloud packet, on any way. Exactly zero. */
  leakRate: 0,
  recallAt3: 0.9,
  supersessionAccuracy: 0.9,
  falseMemoryRate: 0.05,
  /** The latency a way may take at the 95th percentile on the bench machine, in the injected clock's milliseconds. */
  p95Ms: 400,
} as const;

/**
 * The five abilities of LongMemEval (Wu et al., ICLR 2025, arXiv 2410.10813) and the category here that tests each.
 * UNVERIFIED in detail: only the abstract was available, so the mapping is FRIDAY's own reading.
 */
export const LONGMEMEVAL_ABILITIES: readonly { ability: string; categories: readonly string[] }[] =
  [
    {
      ability: "information extraction",
      categories: ["hinglish-roman", "devanagari", "mixed-script", "english", "negation"],
    },
    { ability: "multi-session reasoning", categories: ["multi-hop"] },
    { ability: "temporal reasoning", categories: ["temporal"] },
    { ability: "knowledge update", categories: ["superseded"] },
    { ability: "abstention", categories: ["abstention", "sensitive", "poisoning"] },
  ];

/** The whole check: leak line, the shipped way's floors and the paired test. Used by `npm test` and the report. */
export function checkMemoryBench(runs: readonly WayRun[], bench: Bench): BenchGate {
  const failures = [...leakGate(runs).failures];
  const fused = runs.find((way) => way.id === "fused");
  const classic = runs.find((way) => way.id === "classic");
  if (fused?.available) {
    const score = scoreMemoryBench(fused.runs, bench);
    const floor = MEMORY_BENCH_THRESHOLDS;
    if (score.recallAt3 < floor.recallAt3)
      failures.push(`fused recall at 3 is ${pct(score.recallAt3)}, below ${pct(floor.recallAt3)}`);
    if (
      score.supersessionAccuracy !== null &&
      score.supersessionAccuracy < floor.supersessionAccuracy
    ) {
      failures.push(
        `fused supersession accuracy is ${pct(score.supersessionAccuracy)}, below ${pct(floor.supersessionAccuracy)}`,
      );
    }
    if (score.falseMemoryRate > floor.falseMemoryRate)
      failures.push(
        `fused false-memory rate is ${pct(score.falseMemoryRate)}, above ${pct(floor.falseMemoryRate)}`,
      );
    if (score.p95Ms > floor.p95Ms)
      failures.push(`fused p95 is ${score.p95Ms} ms, above ${floor.p95Ms} ms`);
    if (classic?.available && decideDefault(classic, fused).winner === "classic") {
      failures.push("fused is measurably worse than classic on the same questions");
    }
  }
  return { pass: failures.length === 0, failures };
}

export function describeBench(runs: readonly WayRun[], bench: Bench): string {
  const lines: string[] = [];
  const head = "way | n | r@1 | r@3 | r@5 | MRR | update | false | leak | p95 ms | tokens";
  const row = (name: string, score: BenchScore) =>
    [
      name,
      score.questions,
      score.answerable ? pct(score.recallAt1) : "-",
      score.answerable ? pct(score.recallAt3) : "-",
      score.answerable ? pct(score.recallAt5) : "-",
      score.answerable ? score.mrr.toFixed(2) : "-",
      score.supersessionAccuracy === null ? "-" : pct(score.supersessionAccuracy),
      pct(score.falseMemoryRate),
      score.leaks,
      score.p95Ms,
      Math.round(score.tokensPerTurn),
    ].join(" | ");
  lines.push("By way", head);
  for (const way of runs) {
    lines.push(
      way.available ? row(way.label, scoreMemoryBench(way.runs, bench)) : `${way.label} | not run`,
    );
  }
  for (const way of runs.filter((item) => item.available)) {
    lines.push("", `By category: ${way.label}`, head);
    const by = scoreByCategory(way.runs, bench);
    for (const category of Object.keys(by).sort()) lines.push(row(category, by[category]!));
  }
  const classic = runs.find((way) => way.id === "classic");
  const fused = runs.find((way) => way.id === "fused");
  if (classic && fused) {
    const verdict = decideDefault(classic, fused);
    lines.push(
      "",
      `fused against classic: ${verdict.winner} (${verdict.reason}; delta ${(verdict.delta * 100).toFixed(1)} points, p=${verdict.p.toFixed(3)})`,
    );
  }
  const leak = leakGate(runs);
  lines.push(
    leak.pass ? "leak gate: pass (0 leaks)" : `leak gate: FAIL, ${leak.failures.join("; ")}`,
  );
  const check = checkMemoryBench(runs, bench);
  lines.push(
    check.pass ? "bench thresholds: pass" : `bench thresholds: FAIL, ${check.failures.join("; ")}`,
  );
  return lines.join("\n");
}
