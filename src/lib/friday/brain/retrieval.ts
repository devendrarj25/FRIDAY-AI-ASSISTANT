/**
 * FRIDAY · retrieval ranking
 *
 * Shared scoring for Memory (`memory.retrieve`) and Knowledge
 * (`brainKnowledge.recall`). Not a second store or a second retriever —
 * those methods still own read/write. Ranking is the piece that actually
 * differs from storage, so it lives here once.
 *
 * Pipeline: query understanding → candidate generation → ranking →
 * filtering → context assembly. Signals: keyword overlap, term Jaccard
 * (paraphrase-ish), entity tokens, recency, importance/confidence, source
 * reliability, task/conversation hint, verification. Low-value hits are
 * dropped so context is not flooded. Not a second store.
 */

import lexiconJson from "../../../../config/hinglish-lexicon.json" with { type: "json" };

const STOP = new Set([
  "the",
  "and",
  "for",
  "with",
  "that",
  "this",
  "from",
  "have",
  "your",
  "you",
  "are",
  "was",
  "its",
  "into",
  "what",
  "when",
  "how",
  "can",
  "please",
  "friday",
]);

const FOLD: Record<string, string> = {
  owns: "owned",
  owner: "owned",
  owned: "owned",
};

/**
 * One term contract for memory, retrieval and the fabric: letters, marks and digits of every script (the
 * Devanagari vowel signs and the virama are marks, so a plain letter split shatters a Hindi word), after NFC so the
 * precomposed nukta letters and their base-plus-nukta form are one key. `+#.` stay inside a word as before.
 */
export const TERM_SPLIT = /[^\p{L}\p{M}\p{N}+#.]+/u;
export const WORD_SPLIT = /[^\p{L}\p{M}\p{N}]+/u;
const INVISIBLE = /[\u200b-\u200d\u2060\ufeff]/g;

/** Hindi function words that carry no recall signal (the Devanagari mirror of STOP). */
export const HINDI_STOP = new Set(
  "है हैं था थी थे हूँ हूं हो का की के को में मैं मुझे हम तुम आप और से पर यह ये वह वो एक भी तो ही कि क्या".split(" "),
);

/** Lowercase, NFC, no zero-width characters: the form every term and every haystack is compared in. */
export function foldScript(text: string): string {
  return String(text || "")
    .normalize("NFC")
    .replace(INVISIBLE, "")
    .toLowerCase();
}

/** A non-Latin word is shorter than a Latin one for the same meaning, so its floor is two characters. */
export const isTermWord = (word: string, min: number): boolean =>
  /^\p{ASCII}*$/u.test(word) ? word.length > min : word.length > 1 && !HINDI_STOP.has(word);

export function retrievalTerms(text: string): string[] {
  return foldScript(text)
    .split(TERM_SPLIT)
    .filter((word) => isTermWord(word, 2) && !STOP.has(word))
    .map((word) => FOLD[word] ?? word);
}

/** Proper-noun / identifier tokens for entity retrieval. */
export function retrievalEntities(text: string): string[] {
  const named = String(text || "").match(/\b[A-Z][a-zA-Z0-9+.#_-]{2,}\b/g) ?? [];
  const extra = retrievalTerms(text).filter((word) => word.length > 4);
  return [...new Set([...named.map((word) => word.toLowerCase()), ...extra])];
}

export function termJaccard(a: string[], b: string[]): number {
  if (!a.length || !b.length) return 0;
  const left = new Set(a);
  const right = new Set(b);
  let inter = 0;
  for (const word of left) if (right.has(word)) inter += 1;
  return inter / new Set([...left, ...right]).size;
}

/** Query understanding: terms + entities (not a second parser). */
export function understandQuery(query: string): { terms: string[]; entities: string[] } {
  return { terms: retrievalTerms(query), entities: retrievalEntities(query) };
}

/* ------------------------------------------------------------ entity aliases */

const ALIAS_PATTERNS: RegExp[] = [
  /\b([A-Z][\w-]+(?: [A-Z][\w-]+)?) \((?:also (?:known|called) as|aka|a\.k\.a\.?) ([A-Z][\w-]+(?: [A-Z][\w-]+)?)\)/g,
  /\b([A-Z][\w-]+(?: [A-Z][\w-]+)?),? (?:aka|a\.k\.a\.?|also known as|also called) ([A-Z][\w-]+(?: [A-Z][\w-]+)?)/g,
];
const aliasMap = new Map<string, Set<string>>();

/** Learn "X aka Y" style links from a stored text, so a question about Y can find facts written about X. */
export function registerEntityAliases(text: string): number {
  let learned = 0;
  for (const pattern of ALIAS_PATTERNS) {
    for (const match of String(text || "").matchAll(pattern)) {
      const a = match[1]?.trim().toLowerCase();
      const b = match[2]?.trim().toLowerCase();
      if (!a || !b || a === b) continue;
      for (const [from, to] of [
        [a, b],
        [b, a],
      ] as const) {
        const set = aliasMap.get(from) ?? new Set<string>();
        if (!set.has(to)) learned += 1;
        set.add(to);
        aliasMap.set(from, set);
      }
    }
  }
  return learned;
}

export function aliasesOf(entity: string): string[] {
  return [
    ...(aliasMap.get(
      String(entity || "")
        .trim()
        .toLowerCase(),
    ) ?? []),
  ];
}

export function clearEntityAliasesForTests(): void {
  aliasMap.clear();
}

/* ---------------------------------------------------------------- reranker */

/**
 * An optional second-stage scorer for the top hits, for example a local cross-encoder the owner chose to
 * download. It must be synchronous and offline. When none is set, ranking is exactly what it was. A scorer
 * that throws or returns nonsense is ignored for that query.
 */
export type Reranker = (query: string, texts: string[]) => number[];
let reranker: Reranker | null = null;
export function setReranker(next: Reranker | null): void {
  reranker = next;
}

function applyReranker<T>(
  query: string,
  hits: RankedHit<T>[],
  textOf: (hit: RankedHit<T>) => string,
): RankedHit<T>[] {
  if (!reranker || hits.length < 2) return hits;
  try {
    const scores = reranker(query, hits.map(textOf));
    if (!Array.isArray(scores) || scores.length !== hits.length) return hits;
    if (!scores.every((value) => Number.isFinite(value))) return hits;
    return hits
      .map((hit, index) => ({ hit, blend: hit.score * 0.5 + (scores[index] as number) * 0.5 }))
      .sort((a, b) => b.blend - a.blend)
      .map((row) => row.hit);
  } catch {
    return hits;
  }
}

/* ------------------------------------------------------------ script variants */

type LexiconPair = readonly [string, string];
const SCRIPT_DATA = lexiconJson as unknown as {
  sureHindi: LexiconPair[];
  sureHindiAdded: LexiconPair[];
  ambiguous: LexiconPair[];
  loanwords: LexiconPair[];
};

/** Roman spelling -> Devanagari, and Devanagari -> every Roman spelling, from the one table the voice engine and the kernel read. */
let scriptTables: { toDevanagari: Map<string, string>; toRoman: Map<string, string[]> } | null =
  null;

function scriptMaps() {
  if (scriptTables) return scriptTables;
  const toDevanagari = new Map<string, string>();
  const toRoman = new Map<string, string[]>();
  const link = (romans: string[], devanagari: string[]) => {
    const dev = devanagari.map((word) => word.normalize("NFC"));
    for (const roman of romans) if (!toDevanagari.has(roman)) toDevanagari.set(roman, dev[0] ?? "");
    for (const word of dev) {
      const known = toRoman.get(word) ?? [];
      for (const roman of romans) if (!known.includes(roman)) known.push(roman);
      toRoman.set(word, known);
    }
  };
  for (const [variants, devanagari] of [...SCRIPT_DATA.sureHindi, ...SCRIPT_DATA.sureHindiAdded]) {
    link(variants.split("|"), [devanagari]);
  }
  // An ambiguous word ("hai", "me") is only ever recognised as a function word to leave out, never turned into a term.
  for (const [variants, devanagari] of SCRIPT_DATA.ambiguous) {
    if (!HINDI_STOP.has(devanagari.normalize("NFC"))) continue;
    for (const roman of variants.split("|")) {
      if (!toDevanagari.has(roman)) toDevanagari.set(roman, devanagari.normalize("NFC"));
    }
  }
  for (const [latin, spellings] of SCRIPT_DATA.loanwords) link([latin], spellings.split("|"));
  scriptTables = { toDevanagari, toRoman };
  return scriptTables;
}

/**
 * The same question in the other script: Roman Hindi words become Devanagari and Devanagari words become Roman
 * (every spelling the shared lexicon lists, first spelling first), so "mera naam kya hai" finds a row written
 * "मेरा नाम देव है" and the reverse. A word whose Devanagari form is a stop word is left out (it would match every
 * row), and a word the table does not know stays as written. Nothing is returned when no word was mapped.
 */
export function expandScripts(query: string): string[] {
  const text = foldScript(query);
  if (!text.trim()) return [];
  const { toDevanagari, toRoman } = scriptMaps();
  const words = text.split(/([^\p{L}\p{M}\p{N}]+)/u);
  const out = new Set<string>();
  const build = (pick: (word: string, nth: number) => string | null, nth: number) => {
    let changed = false;
    const rebuilt = words
      .map((word, index) => {
        if (index % 2 === 1 || !word) return word;
        const mapped = pick(word, nth);
        if (mapped === null) return word;
        changed = true;
        return mapped;
      })
      .join("")
      .replace(/\s+/g, " ")
      .trim();
    if (changed && rebuilt && rebuilt !== text.trim()) out.add(rebuilt);
  };
  build((word) => {
    if (/^\p{ASCII}*$/u.test(word)) {
      const dev = toDevanagari.get(word);
      return dev ? (HINDI_STOP.has(dev) ? "" : dev) : null;
    }
    return null;
  }, 0);
  const hasAlternate = words.some((word) => (toRoman.get(word.normalize("NFC"))?.length ?? 0) > 1);
  for (let nth = 0; nth < (hasAlternate ? 2 : 1); nth += 1) {
    build((word, which) => {
      if (/^\p{ASCII}*$/u.test(word)) return null;
      if (HINDI_STOP.has(word)) return "";
      const romans = toRoman.get(word.normalize("NFC"));
      return romans ? (romans[which] ?? romans[0] ?? null) : null;
    }, nth);
  }
  return [...out];
}

/**
 * HyDE-lite / multi-query without an LLM (Gao et al. 2022 idea, lexical only):
 * rewrite the ask into phrases that look like stored beliefs, then retrieve those.
 */
export function expandQuery(query: string): string[] {
  const text = String(query || "").trim();
  if (!text) return [];
  const variants = new Set<string>([text]);
  const whoOwns = text.match(/\bwho owns\s+(.+?)(?:[?.!]|$)/i);
  if (whoOwns?.[1]) {
    const target = whoOwns[1].trim();
    variants.add(`${target} owned-by`);
    variants.add(`${target} owner`);
  }
  const whatIs = text.match(/\bwhat(?: is|'s)\s+(.+?)(?:[?.!]|$)/i);
  if (whatIs?.[1]) {
    const target = whatIs[1].trim();
    variants.add(`${target} is-a`);
    variants.add(`${target} definition`);
  }
  const latest = text.match(/\b(?:latest|current)\s+(.+?)(?:[?.!]|$)/i);
  if (latest?.[1]) variants.add(`${latest[1].trim()} release`);
  const why = text.match(/\bwhy (?:did|does|is)\s+(.+?)(?:[?.!]|$)/i);
  if (why?.[1]) {
    const target = why[1].trim();
    variants.add(`${target} failed`);
    variants.add(`${target} cause`);
  }
  const whoIs = text.match(/\bwho is\s+(.+?)(?:[?.!]|$)/i);
  if (whoIs?.[1]) variants.add(`${whoIs[1].trim()} identity`);
  const whereIs = text.match(/\bwhere (?:is|are)\s+(.+?)(?:[?.!]|$)/i);
  if (whereIs?.[1]) variants.add(`${whereIs[1].trim()} located-in`);
  const howTo = text.match(/\bhow (?:do I|to|can I)\s+(.+?)(?:[?.!]|$)/i);
  if (howTo?.[1]) {
    const target = howTo[1].trim();
    variants.add(`${target} steps`);
    variants.add(`${target} method`);
  }
  const related = text.match(/\bhow is\s+(.+?)\s+related to\s+(.+?)(?:[?.!]|$)/i);
  if (related?.[1] && related[2]) {
    variants.add(`${related[1].trim()} ${related[2].trim()}`);
    variants.add(`${related[1].trim()} owned-by`);
  }
  const bridged = bridgeHinglish(text);
  if (bridged && bridged !== text.toLowerCase()) variants.add(bridged);
  for (const script of expandScripts(text)) variants.add(script);
  const lowered = text.toLowerCase();
  for (const [entity, aliases] of aliasMap) {
    if (!lowered.includes(entity)) continue;
    const pattern = new RegExp(entity.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "ig");
    for (const alias of aliases) variants.add(text.replace(pattern, alias));
  }
  return [...variants].slice(0, 8);
}

/** The few Hinglish words that carry a question, mapped to the English words stored facts use. */
const HINGLISH: Record<string, string> = {
  abhi: "now current",
  aaj: "today",
  kahan: "where",
  kaha: "where",
  rehta: "live",
  rehti: "live",
  rehte: "live",
  rahta: "live",
  kaun: "who",
  kya: "what",
  kitna: "how much",
  kitni: "how much",
  kab: "when",
  pehle: "earlier before",
  purana: "old previous",
  naya: "new",
  mera: "my owner",
  meri: "my owner",
  mere: "my owner",
  hai: "",
  hain: "",
  tha: "was",
  thi: "was",
  ka: "",
  ki: "",
  ke: "",
};

function bridgeHinglish(text: string): string {
  const words = String(text || "")
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter(Boolean);
  if (!words.some((word) => word in HINGLISH)) return "";
  return words
    .map((word) => (word in HINGLISH ? HINGLISH[word] : word))
    .filter(Boolean)
    .join(" ");
}

/**
 * ColBERT-style late interaction without embeddings (Khattab & Zaharia 2020
 * idea): each query term scores its best exact/prefix match in the document.
 */
export function lateInteraction(queryTerms: string[], docTerms: string[]): number {
  if (!queryTerms.length || !docTerms.length) return 0;
  let sum = 0;
  for (const query of queryTerms) {
    let best = 0;
    for (const doc of docTerms) {
      if (doc === query) {
        best = 1;
        break;
      }
      if (doc.startsWith(query) || query.startsWith(doc)) best = Math.max(best, 0.6);
    }
    sum += best;
  }
  return sum / queryTerms.length;
}

/**
 * Maximal Marginal Relevance (Carbonell & Goldstein 1998). λ near 1 keeps
 * relevance; lower λ spreads hits so identity rows do not flood the window.
 */
export function mmrRerank<T>(
  hits: RankedHit<T>[],
  textOf: (hit: RankedHit<T>) => string,
  k: number,
  lambda = 0.72,
): RankedHit<T>[] {
  if (hits.length <= 1) return hits.slice(0, k);
  const picked: RankedHit<T>[] = [];
  const rest = [...hits];
  while (picked.length < k && rest.length) {
    let bestIdx = 0;
    let best = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < rest.length; i += 1) {
      const cand = rest[i]!;
      const candTerms = retrievalTerms(textOf(cand));
      let maxSim = 0;
      for (const have of picked) {
        maxSim = Math.max(maxSim, termJaccard(candTerms, retrievalTerms(textOf(have))));
      }
      const mmr = lambda * cand.score - (1 - lambda) * maxSim;
      if (mmr > best) {
        best = mmr;
        bestIdx = i;
      }
    }
    picked.push(rest.splice(bestIdx, 1)[0]!);
  }
  return picked;
}

export type EvidenceRef = {
  source: string;
  provenance?: string;
  confidence: number;
  freshnessAt?: number;
  updatedAt: number;
  verified?: boolean;
};

export type BeliefJudgment = {
  winner: "existing" | "incoming" | "ambiguous";
  sufficient: boolean;
  reason: string;
};

/** How much to trust a source. Owner/user outranks unverified chat. */
export function sourceReliability(source: string, provenance?: string): number {
  const origin = String(provenance || "").toLowerCase();
  if (origin === "user") return 1;
  if (origin === "verified") return 0.85;
  const from = String(source || "").toLowerCase();
  if (from.startsWith("library:")) return 0.9;
  if (/\b(identity|first-run|owner)\b/.test(from) || from === "user") return 0.95;
  if (/\b(governance|verified)\b/.test(from)) return 0.8;
  if (/^memory\//.test(from)) return 0.7;
  if (/\b(unverified|guess|chat)\b/.test(from)) return 0.35;
  if (origin === "observed") return 0.5;
  return 0.55;
}

/**
 * Decide whether new evidence is enough to treat as the current belief.
 * Never invents a resolution: ambiguous pairs stay both-preserved.
 */
export function compareBeliefs(existing: EvidenceRef, incoming: EvidenceRef): BeliefJudgment {
  const existingQ = sourceReliability(existing.source, existing.provenance);
  const incomingQ = sourceReliability(incoming.source, incoming.provenance);
  if (incomingQ >= 0.9 && existingQ < 0.8) {
    return {
      winner: "incoming",
      sufficient: true,
      reason: "owner/user source outranks weaker stored evidence",
    };
  }
  if (existingQ >= 0.9 && incomingQ < 0.8) {
    return {
      winner: "existing",
      sufficient: true,
      reason: "stored owner/user belief outranks weaker new evidence",
    };
  }
  const existingAt = existing.freshnessAt ?? existing.updatedAt;
  const incomingAt = incoming.freshnessAt ?? incoming.updatedAt;
  const newer = incomingAt - existingAt > 60_000;
  const gap = incoming.confidence - existing.confidence;
  if (incoming.verified && newer && gap >= 0.25 && incomingQ >= existingQ) {
    return {
      winner: "incoming",
      sufficient: true,
      reason: "newer verified evidence with a clear confidence gap",
    };
  }
  if (existing.verified && incoming.verified !== true && existingQ >= incomingQ) {
    return {
      winner: "existing",
      sufficient: true,
      reason: "stored verified belief; incoming is unverified",
    };
  }
  return {
    winner: "ambiguous",
    sufficient: false,
    reason: "both sides stay with provenance; FRIDAY will not invent a resolution",
  };
}

export type RankSignals = EvidenceRef & {
  /** Stable id for hybrid fusion (memory/knowledge row id). */
  id?: string;
  title: string;
  text: string;
  tags?: string[];
  pinned?: boolean;
  permanent?: boolean;
  contradiction?: boolean;
  uses?: number;
  hits?: number;
  tierWeight?: number;
  /** True when this record is the current belief among a resolved pair. */
  preferred?: boolean;
  scope?: string;
  /** Optional graph-neighborhood boost (0–1) from the knowledge store. */
  relatedBoost?: number;
  /** Conversation / temporal hint already tokenized into `text` by the caller. */
  importance?: number;
};

/** Optional kernel/vector snippet to fuse with lexical ranking (Cormack RRF). */
export type VectorSnippet = {
  title: string;
  snippet: string;
  score: number;
  /** Canonical memory/knowledge row id when the kernel echoed it. */
  id?: string;
};

export type RankedHit<T> = { item: T; score: number };

const PAST_CUE =
  /\b(before|earlier|previous(?:ly)?|used to|formerly|originally|first|old|lived|used|was|were|had|pehle|purana)\b/i;

const CURRENT_ASK =
  /\b(current(?:ly)?|now|latest|today|these days|right now|newest|recent(?:ly)?|abhi|aaj|filhaal|ab ka)\b/i;
const HISTORY_ASK =
  /\b(originally|earlier|before|used to|previous(?:ly)?|history|at that time|back then|first time|old|ago|former(?:ly)?|pehle|purana|puraana|tab)\b/i;

/**
 * Whether a question is about how things are now, how they were, or neither. A question about now
 * should be answered from the newest record; a question about the past must not be pushed toward
 * the newest one; anything else keeps the default balance.
 */
export function temporalIntent(query: string): "current" | "history" | "neutral" {
  const text = String(query || "");
  if (HISTORY_ASK.test(text)) return "history";
  if (CURRENT_ASK.test(text)) return "current";
  return "neutral";
}

/** Weight of recency in the mixed score for a question. The neutral value is the long-standing 0.12. */
export function recencyWeightFor(query: string): number {
  const intent = temporalIntent(query);
  return intent === "current" ? 0.3 : intent === "history" ? 0 : 0.12;
}

export function recencyScore(at: number, now = Date.now()): number {
  const ageDays = Math.max(0, (now - at) / 86_400_000);
  return 1 / (1 + ageDays / 14);
}

export function retrievalScore(
  item: RankSignals,
  query: string,
  taskHint = "",
  now = Date.now(),
): number {
  const understood = understandQuery(query);
  const words = understood.terms;
  const taskWords = retrievalTerms(taskHint);
  // Folded like the query terms, or a query word such as "owner" (folded to "owned") would never be found.
  const hay = foldScript(`${item.title} ${item.text} ${(item.tags ?? []).join(" ")}`).replace(
    /\b(owns|owner|owned)\b/g,
    "owned",
  );
  const hayTerms = retrievalTerms(hay);
  const overlap = words.filter((word) => hay.includes(word)).length;
  const jaccard = termJaccard(words, hayTerms);
  const late = lateInteraction(words, hayTerms);
  const semantic = words.length ? 0.55 * (overlap / words.length) + 0.25 * jaccard + 0.2 * late : 0;
  const entities = understood.entities.filter((token) => hay.includes(token));
  const entity = understood.entities.length ? entities.length / understood.entities.length : 0;
  const taskOverlap = taskWords.filter((word) => hay.includes(word)).length;
  const task = taskWords.length ? taskOverlap / taskWords.length : 0;
  if (!overlap && !item.pinned && !item.permanent) return 0;
  if (!overlap) {
    // Pinned/permanent identity is a prior, not a retrieval hit — keep it
    // below the default minScore so it does not flood unrelated turns.
    return 0.12;
  }

  const freshAt = item.freshnessAt ?? item.updatedAt;
  const recency = recencyScore(freshAt, now);
  const quality = sourceReliability(item.source, item.provenance);
  const scope =
    item.scope === "owner"
      ? 1
      : item.scope === "project"
        ? 0.7
        : item.scope === "session"
          ? 0.4
          : 0.65;
  const verified =
    item.verified || item.provenance === "verified" || item.provenance === "user" || item.permanent
      ? 1
      : 0.45;
  const usage = Math.min(0.18, ((item.uses ?? 0) + (item.hits ?? 0)) * 0.02);
  const pin = item.pinned || item.permanent ? (semantic >= 0.35 ? 0.1 : 0.02) : 0;
  // A question about the past is answered by a record that speaks of the past.
  const tense = temporalIntent(query) === "history" && PAST_CUE.test(hay) ? 0.1 : 0;
  const preferred = item.preferred ? 0.12 : 0;
  const related = Math.min(0.12, item.relatedBoost ?? 0);
  const importance = Math.min(0.08, item.importance ?? 0);
  const contradictionPenalty = item.contradiction && !item.preferred ? 0.08 : 0;
  const weight = item.tierWeight ?? 1;
  const mixed =
    semantic * 0.32 +
    entity * 0.08 +
    task * 0.12 +
    recency * recencyWeightFor(query) +
    item.confidence * 0.1 +
    quality * 0.1 +
    scope * 0.04 +
    verified * 0.08 +
    usage +
    tense +
    pin +
    preferred +
    related +
    importance;
  return Math.max(0, Math.min(1, mixed * weight - contradictionPenalty));
}

/**
 * Which rows a kernel vector hit stands for: the row the kernel named by id, a row whose title the snippet repeats, or a
 * row that already scores a little and shares words with the snippet. The one rule for ranking and for recall.
 */
export function matchVectorRows(
  rows: { id: string; title: string; score: number }[],
  hits: VectorSnippet[],
  queryTerms: string[],
): Set<string> {
  const matched = new Set<string>();
  for (const hit of hits) {
    if (hit.id) {
      for (const row of rows) {
        if (row.id === hit.id) matched.add(row.id);
      }
    }
    const hay = `${hit.title} ${hit.snippet}`.toLowerCase();
    for (const row of rows) {
      const needle = row.title.toLowerCase();
      if (needle && hay.includes(needle.slice(0, Math.min(24, needle.length)))) {
        matched.add(row.id);
      } else if (termJaccard(queryTerms, retrievalTerms(hay)) >= 0.2 && row.score > 0.08) {
        matched.add(row.id);
      }
    }
  }
  return matched;
}

export function rankByRetrieval<T>(
  items: T[],
  query: string,
  map: (item: T) => RankSignals,
  options: {
    k?: number;
    minScore?: number;
    taskHint?: string;
    now?: number;
    vectorHits?: VectorSnippet[];
    /** Receives, per row id, the ranked lists that placed it (lexical, bm25, vector). Reading only. */
    trace?: Map<string, string[]>;
  } = {},
): RankedHit<T>[] {
  const k = options.k ?? 6;
  const minScore = options.minScore ?? 0.22;
  const taskHint = options.taskHint ?? "";
  const now = options.now ?? Date.now();
  const variants = expandQuery(query);
  const used = variants.length ? variants : [query];
  const queryTerms = [...new Set(used.flatMap((variant) => retrievalTerms(variant)))];
  const signalled = items.map((item) => ({ item, signals: map(item) }));
  const docTerms = signalled.map((row) =>
    retrievalTerms(`${row.signals.title} ${row.signals.text}`),
  );
  // The real collection: how common each word is across this pool, and how long a row usually is.
  const stats = bm25Stats(docTerms);
  const rows = signalled.map(({ item, signals }, index) => {
    const score = Math.max(
      ...used.map((variant) => retrievalScore(signals, variant, taskHint, now)),
    );
    return {
      item,
      signals,
      id: signals.id || `${index}:${signals.title}`,
      score,
      bm25: bm25Lite(queryTerms, docTerms[index] ?? [], stats.avgDl, stats),
    };
  });

  const lexical = rows.filter((row) => row.score >= minScore).sort((a, b) => b.score - a.score);

  const vectorIds = matchVectorRows(
    rows.map((row) => ({ id: row.id, title: row.signals.title, score: row.score })),
    options.vectorHits ?? [],
    queryTerms,
  );

  const pool = rows.filter((row) => row.score >= minScore || vectorIds.has(row.id));
  if (!pool.length) return lexical.slice(0, k).map((row) => ({ item: row.item, score: row.score }));

  const bm25List = [...pool].sort((a, b) => b.bm25 - a.bm25);
  const lists: { id: string }[][] = [
    lexical.map((row) => ({ id: row.id })),
    bm25List.map((row) => ({ id: row.id })),
  ];
  if (vectorIds.size) {
    lists.push(pool.filter((row) => vectorIds.has(row.id)).map((row) => ({ id: row.id })));
  }
  const fused = reciprocalRankFusion(lists);
  if (options.trace) {
    const note = (name: string, list: { id: string }[]) =>
      list.forEach((row) =>
        options.trace!.set(row.id, [...(options.trace!.get(row.id) ?? []), name]),
      );
    note("lexical", lists[0] ?? []);
    note("bm25", lists[1] ?? []);
    if (lists[2]) note("vector", lists[2]);
  }
  const byId = new Map(pool.map((row) => [row.id, row]));
  const fusedHits = fused
    .map((row) => {
      const hit = byId.get(row.id);
      if (!hit) return null;
      const vectorBoost = vectorIds.has(row.id) ? 0.06 : 0;
      return { item: hit.item, score: Math.min(1, hit.score + vectorBoost), id: hit.id };
    })
    .filter((row): row is RankedHit<T> & { id: string } => Boolean(row));
  const textOf = (hit: RankedHit<T> & { id?: string }) => {
    const row = typeof hit.id === "string" ? byId.get(hit.id) : undefined;
    return row ? `${row.signals.title} ${row.signals.text}` : "";
  };
  const diverse = mmrRerank(fusedHits, textOf, k).map((hit) => ({
    item: hit.item,
    score: hit.score,
    ...(typeof (hit as { id?: string }).id === "string" ? { id: (hit as { id?: string }).id } : {}),
  }));
  return applyReranker(query, diverse as RankedHit<T>[], textOf).map((hit) => ({
    item: hit.item,
    score: hit.score,
  }));
}

/** Cap assembled context so a turn is not flooded with near-misses. */
export function assembleRetrievalContext<T>(
  hits: RankedHit<T>[],
  line: (hit: RankedHit<T>) => string,
  maxChars = 1800,
): { lines: string[]; dropped: number } {
  const lines: string[] = [];
  let used = 0;
  let dropped = 0;
  for (const hit of hits) {
    const text = line(hit);
    if (used + text.length > maxChars && lines.length) {
      dropped += 1;
      continue;
    }
    lines.push(text);
    used += text.length;
  }
  return { lines, dropped };
}

export type EvidenceCard = {
  source: string;
  when: number;
  reliability: number;
  verified: boolean;
  contradiction: boolean;
  newerEvidence: boolean;
  /** true = current belief, false = not current, null = no rival to compare */
  current: boolean | null;
};

/** Where it came from, when, how reliable, and whether newer evidence exists. */
export function describeEvidence(item: RankSignals, peers: RankSignals[] = []): EvidenceCard {
  const when = item.freshnessAt ?? item.updatedAt;
  const reliability = sourceReliability(item.source, item.provenance);
  const verified = Boolean(
    item.verified || item.provenance === "verified" || item.provenance === "user",
  );
  const newerEvidence = peers.some((peer) => {
    if (peer === item) return false;
    const peerWhen = peer.freshnessAt ?? peer.updatedAt;
    return peerWhen > when;
  });
  const rivals = peers.filter((peer) => peer !== item);
  let current: boolean | null = null;
  if (rivals.length) {
    const judgment = compareBeliefs(item, rivals[0]!);
    if (!judgment.sufficient) current = null;
    else current = judgment.winner === "existing";
  }
  return {
    source: item.source,
    when,
    reliability,
    verified,
    contradiction: Boolean(item.contradiction),
    newerEvidence,
    current: rivals.length ? current : null,
  };
}

export function formatEvidenceLine(card: EvidenceCard): string {
  const when = new Date(card.when).toISOString();
  const bits = [
    `source: ${card.source}`,
    `at: ${when}`,
    `reliability: ${card.reliability.toFixed(2)}`,
    `confidence-class: ${card.verified ? "verified" : "observed"}`,
  ];
  if (card.newerEvidence) bits.push("newer evidence exists");
  if (card.contradiction) {
    bits.push(
      card.current === true
        ? "current belief (rival preserved)"
        : card.current === false
          ? "not current (preserved)"
          : "unresolved contradiction",
    );
  }
  return bits.join(", ");
}

/**
 * Robertson/Sparck Jones BM25 (k1=1.2, b=0.75). Called with two arguments it keeps the collection-free IDF prior it
 * always had. `stats` gives it the real collection: the average document length and, per term, how many documents
 * hold it out of how many (`docs`), so a rare word outranks a word every row holds.
 */
export type Bm25Stats = { avgDl: number; docs: number; df: ReadonlyMap<string, number> };

export function bm25Lite(
  queryTerms: string[],
  docTerms: string[],
  avgDl = 40,
  stats?: Bm25Stats,
): number {
  if (!queryTerms.length || !docTerms.length) return 0;
  const tf = new Map<string, number>();
  for (const term of docTerms) tf.set(term, (tf.get(term) ?? 0) + 1);
  const dl = docTerms.length;
  const average = stats?.avgDl ?? avgDl;
  const k1 = 1.2;
  const b = 0.75;
  let score = 0;
  for (const term of new Set(queryTerms)) {
    const freq = tf.get(term) ?? 0;
    if (!freq) continue;
    const idf = stats
      ? Math.log(
          1 + (stats.docs - (stats.df.get(term) ?? 1) + 0.5) / ((stats.df.get(term) ?? 1) + 0.5),
        )
      : Math.log(1 + 1.5);
    score += idf * ((freq * (k1 + 1)) / (freq + k1 * (1 - b + b * (dl / Math.max(1, average)))));
  }
  return score;
}

/** Collection statistics for `bm25Lite` from the term lists of a pool. */
export function bm25Stats(docs: string[][]): Bm25Stats {
  const df = new Map<string, number>();
  let total = 0;
  for (const terms of docs) {
    total += terms.length;
    for (const term of new Set(terms)) df.set(term, (df.get(term) ?? 0) + 1);
  }
  return { avgDl: docs.length ? Math.max(1, total / docs.length) : 40, docs: docs.length, df };
}

/**
 * Reciprocal Rank Fusion (Cormack, Clarke, Buettcher, SIGIR 2009).
 * Combines rank lists without mixing incompatible raw scores. k=60 is the
 * published default later used by Elasticsearch hybrid search.
 */
export function reciprocalRankFusion(
  lists: { id: string }[][],
  k = 60,
): { id: string; score: number }[] {
  const scores = new Map<string, number>();
  for (const list of lists) {
    list.forEach((row, index) => {
      scores.set(row.id, (scores.get(row.id) ?? 0) + 1 / (k + index + 1));
    });
  }
  return [...scores.entries()]
    .map(([id, score]) => ({ id, score }))
    .sort((a, b) => b.score - a.score);
}

/** CRAG-style retrieval evaluator (Yan et al. 2024) — grades hits, not the model. */
export type RetrievalGrade = "correct" | "ambiguous" | "incorrect";

export function gradeRetrieval(hits: { score: number }[]): {
  grade: RetrievalGrade;
  reason: string;
} {
  if (!hits.length) {
    return { grade: "incorrect", reason: "no retrieval hits" };
  }
  const top = hits[0]?.score ?? 0;
  if (top >= 0.45) return { grade: "correct", reason: "top hit is strong enough to use" };
  if (top >= 0.22) return { grade: "ambiguous", reason: "hits exist but are weak" };
  return { grade: "incorrect", reason: "hits below usefulness" };
}
