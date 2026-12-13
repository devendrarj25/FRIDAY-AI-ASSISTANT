/**
 * True when a number or a name inside the statement changed ("Pixel 6" to "Pixel 9", "Jaipur" to "Udaipur"),
 * as opposed to the same fact worded again. Numbers and capitalised words after the first word are compared.
 */
export function valueChanged(before: string, after: string): boolean {
  const marks = (text: string): Set<string> => {
    const body = String(text || "")
      .trim()
      .split(/\s+/)
      .slice(1)
      .join(" ");
    return new Set(body.match(/\b\d[\d.,:/-]*|\b[A-Z][a-z]\w+/g) ?? []);
  };
  const left = marks(before);
  const right = marks(after);
  if (!left.size || !right.size) return false;
  if (left.size === right.size && [...left].every((mark) => right.has(mark))) return false;
  return true;
}

/**
 * FRIDAY · memory engine
 *
 * Six real memory tiers with their own retention rules, persisted locally and
 * retrieved by relevance + recency + usage. Nothing here is simulated: every
 * record is written by an actual FRIDAY event (a completed run, a user
 * correction, an approved improvement, an imported document).
 */

import { redactForExport } from "../brain/memory-policy";
import {
  readDiskState,
  readLocalState,
  registerFlush,
  restoreFromDisk,
  writeState,
} from "../persist";
import {
  foldScript,
  isTermWord,
  rankByRetrieval,
  registerEntityAliases,
  retrievalTerms,
  TERM_SPLIT,
  type RankSignals,
  type VectorSnippet,
} from "../brain/retrieval";
import {
  coerceMemoryTier,
  shouldStoreLongTerm,
  shouldAutoClearMemory,
  shouldStayOffRecord,
} from "../settings-runtime";
import { autonomy } from "./autonomy";
import { retrievalTier, secretStaysOutOfMemory } from "./run-receipt";
import { hasCue, isUntrustedOriginName, type PersonalSensitivity } from "./memory-cues";
import {
  memoryVaultReady,
  primeMemoryVault,
  releaseSensitive,
  sealSensitive,
  VAULT_STUB_TITLE,
} from "./memory-vault";

export type MemoryTier =
  "working" | "temporary" | "episodic" | "semantic" | "permanent" | "archived";

/** Distinguishable categories on the one memory store — not a second engine. */
export type MemoryKind =
  | "working"
  | "short-term"
  | "episodic"
  | "semantic"
  | "procedural"
  | "project"
  | "experience"
  | "decision"
  | "preference"
  | "failure";

export type MemoryScope = "owner" | "project" | "session";

export type MemoryItem = {
  id: string;
  tier: MemoryTier;
  title: string;
  text: string;
  tags: string[];
  source: string;
  confidence: number;
  createdAt: number;
  updatedAt: number;
  lastUsedAt: number;
  uses: number;
  pinned: boolean;
  expiresAt?: number;
  kind?: MemoryKind;
  context?: string;
  verified?: boolean;
  freshnessAt?: number;
  scope?: MemoryScope;
  projectId?: string;
  relatedIds?: string[];
  relevance?: number;
  /** Set when a rival record disagrees — both are kept until one is superseded. */
  contradiction?: boolean;
  /** When set, this record is no longer current. Retrieval skips it. */
  supersededAt?: number;
  /** The period the fact is true for. Outside it the record is history, not a current answer. */
  validFrom?: number;
  validUntil?: number;
  /** Why the record stopped being current (replaced, corrected, expired), so a question about the past can say so. */
  invalidReason?: string;
  /** Who wrote the row. A clash never erases the older provenance. */
  provenance?: string;
  /** Up to when confidence has already been decayed. Decay only ever counts the time after this stamp. */
  decayedAt?: number;
  /** How many nightly consolidation passes folded something into this row (merged a duplicate, settled it). */
  consolidations?: number;
  /**
   * How private the words are. "sensitive" (health, religion, politics, sexuality, money, identity) rows keep their
   * words in the desktop vault and are a stub here; "personal" and "public" rows are ordinary.
   */
  sensitivity?: PersonalSensitivity;
  /** The words came from outside the owner (a page, the screen, a mail, a tool): the row is an episode, never a fact. */
  taint?: boolean;
  /** A fact in the triple form ("user", "likes", "chai"); a same-subject, same-predicate row can supersede it. */
  subject?: string | null;
  predicate?: string | null;
  object?: string | null;
  /** 0..1 how much the row matters, when the writer knew; ranks the rows kept when a tier is over its cap. */
  importance?: number;
  /** A one-way fingerprint of the words, kept for a sealed row whose text is not here. */
  fingerprint?: string;
};

/** A 53-bit string hash (cyrb53): one way, so a stored fingerprint cannot be read back into the sentence. */
function hashFold(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/**
 * The same sentence worded with other case, spacing or punctuation folds to one fingerprint. Forgetting a
 * fact keeps this fingerprint (a one-way hash, never the text), so the same sentence inferred again is refused.
 * Very short text is not fingerprinted: it would collide with unrelated rows.
 */
export function contentFingerprint(text: string): string {
  const folded = foldScript(String(text || ""))
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
  return folded.length >= 8 ? `fp1:${hashFold(folded)}` : "";
}

/**
 * The triple object of a sealed (private) row: a one-way key, so the row can still be matched ("same subject, same
 * predicate, same object") without the words being stored beside it.
 */
export function sealedObjectKey(object: string): string {
  const folded = foldScript(String(object || ""))
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
  return folded ? `sealed:${hashFold(folded)}` : "";
}

/**
 * A clash is kept as two rows unless the owner (or an explicit correction)
 * is allowed to supersede. A protected first-run row is never overwritten.
 */
export function resolveKnowledgeClash(input: {
  clashes: boolean;
  explicit: boolean;
  protectedSource: boolean;
  kindAllows: boolean;
}): "store" | "keep-both" | "supersede" {
  if (!input.clashes) return "store";
  if (!input.explicit || input.protectedSource || !input.kindAllows) return "keep-both";
  return "supersede";
}

export type MemoryTierSpec = {
  id: MemoryTier;
  label: string;
  note: string;
  /** 0 = never expires. */
  ttlMs: number;
  cap: number;
  weight: number;
};

export const memoryTiers: MemoryTierSpec[] = [
  {
    id: "working",
    label: "Working",
    note: "The current request: turns, intermediate results, active facts",
    ttlMs: 30 * 60 * 1000,
    cap: 40,
    weight: 1.25,
  },
  {
    id: "temporary",
    label: "Temporary",
    note: "Short-lived notes kept for the session or a few hours",
    ttlMs: 12 * 60 * 60 * 1000,
    cap: 120,
    weight: 1.0,
  },
  {
    id: "episodic",
    label: "Episodic",
    note: "What actually happened: tasks, runs, repairs, upgrades",
    ttlMs: 30 * 24 * 60 * 60 * 1000,
    cap: 400,
    weight: 0.95,
  },
  {
    id: "semantic",
    label: "Semantic",
    note: "Learned patterns, workflows and how-to knowledge",
    ttlMs: 0,
    cap: 400,
    weight: 1.15,
  },
  {
    id: "permanent",
    label: "Permanent",
    note: "Owner identity, preferences and standing rules",
    ttlMs: 0,
    cap: 200,
    weight: 1.4,
  },
  {
    id: "archived",
    label: "Archived",
    note: "Retired records kept for audit and restore",
    ttlMs: 0,
    cap: 600,
    weight: 0.4,
  },
];

const tierSpec = new Map(memoryTiers.map((t) => [t.id, t]));

export type MemoryState = {
  items: MemoryItem[];
  counts: Record<MemoryTier, number>;
  lastWriteAt: number;
};

const STORAGE_KEY = "friday.memory.v1";
const BACKUP_KEY = "friday.memory.backup.v1";
/** The snapshot before the latest one: two generations, so one bad pass cannot overwrite the only copy. */
const BACKUP_PREV_KEY = "friday.memory.backup.prev.v1";
/** Every namespace that holds a copy of memory rows (the live record and both snapshots). */
export const MEMORY_STATE_KEYS = [STORAGE_KEY, BACKUP_KEY, BACKUP_PREV_KEY] as const;
/** A background snapshot is skipped when the record shrank by more than this share since the last one. */
const BACKUP_SHRINK_GUARD = 0.25;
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

let seq = 0;
const newId = () => `mem-${Date.now().toString(36)}-${(seq += 1).toString(36)}`;

const terms = (text: string) =>
  foldScript(text)
    .split(TERM_SPLIT)
    .filter((w) => isTermWord(w, 2) && !STOP.has(w));

const FILLER = new Set([
  "always",
  "never",
  "prefer",
  "please",
  "whenever",
  "possible",
  "rather",
  "than",
  "over",
  "use",
  "using",
  "want",
  "would",
  "like",
  "instead",
  "not",
  "just",
  "really",
  "very",
  "also",
  "dont",
  "paid",
]);

/** Content tokens used to recognise paraphrases of the same fact/preference. */
export function memoryContentTokens(text: string): string[] {
  return terms(text).filter((word) => !FILLER.has(word));
}

export function tokenJaccard(a: string[], b: string[]): number {
  if (!a.length || !b.length) return 0;
  const left = new Set(a);
  const right = new Set(b);
  let inter = 0;
  for (const word of left) if (right.has(word)) inter += 1;
  return inter / new Set([...left, ...right]).size;
}

/** Cheap paraphrase folding — not a second embedding model. */
const TOKEN_FOLD: Record<string, string> = {
  always: "prefer",
  whenever: "prefer",
  usually: "prefer",
  offline: "local",
  ondevice: "local",
  onprem: "local",
};

export function foldedTokens(text: string): string[] {
  return memoryContentTokens(text).map((word) => TOKEN_FOLD[word] ?? word);
}

export function memoriesSimilar(
  a: { title: string; text: string; kind?: MemoryKind },
  b: { title: string; text: string; kind?: MemoryKind },
): boolean {
  if (a.kind && b.kind && a.kind !== b.kind) return false;
  const left = foldedTokens(`${a.title} ${a.text}`);
  const right = foldedTokens(`${b.title} ${b.text}`);
  const score = tokenJaccard(left, right);
  return score >= 0.5;
}

/** Importance from existing fields — not a second ranking store. */
export function memoryImportance(item: {
  pinned?: boolean;
  verified?: boolean;
  confidence: number;
  uses: number;
  contradiction?: boolean;
  importance?: number;
}): number {
  let score = item.confidence * 0.4;
  if (item.pinned) score += 0.3;
  if (item.verified) score += 0.2;
  score += Math.min(0.2, item.uses * 0.02);
  if (item.contradiction) score -= 0.15;
  // A writer that knew how much the row matters (the extractor, the owner's own "remember that") lifts it.
  if (typeof item.importance === "number" && Number.isFinite(item.importance)) {
    score = Math.max(score, Math.min(1, item.importance) * 0.9);
  }
  return Math.max(0, Math.min(1, score));
}

/** True when two statements assert and negate the same content token. */
export function meaningsDisagree(a: string, b: string): boolean {
  const left = polarityTokens(a);
  const right = polarityTokens(b);
  if (!left.asserted.length || !right.asserted.length) return false;
  if (left.asserted.some((token) => right.negated.includes(token))) return true;
  if (right.asserted.some((token) => left.negated.includes(token))) return true;
  return false;
}

function polarityTokens(text: string): { asserted: string[]; negated: string[] } {
  const raw = String(text || "").toLowerCase();
  const negated: string[] = [];
  const patterns = [
    /\bnot\s+([a-z0-9+#.]+)/g,
    /\binstead\s+of\s+([a-z0-9+#.]+)/g,
    /\brather\s+than\s+([a-z0-9+#.]+)/g,
    /\bover\s+(?:paid\s+)?([a-z0-9+#.]+)/g,
    /\bnever\s+(?:use\s+)?([a-z0-9+#.]+)/g,
  ];
  for (const pattern of patterns) {
    let match: RegExpExecArray | null = pattern.exec(raw);
    while (match) {
      const word = match[1] ?? "";
      if (word.length > 2 && !FILLER.has(word) && !STOP.has(word)) negated.push(word);
      match = pattern.exec(raw);
    }
  }
  // Hinglish and Devanagari: "chai pasand nahi" negates chai, "mat <verb>" negates the verb.
  for (const pattern of HINGLISH_NEGATIONS) {
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null = pattern.exec(raw);
    while (match) {
      const word = foldScript(match[1] ?? "");
      if (isTermWord(word, 2) && !FILLER.has(word) && !STOP.has(word)) negated.push(word);
      match = pattern.exec(raw);
    }
  }
  const asserted = memoryContentTokens(text).filter((token) => !negated.includes(token));
  return { asserted, negated };
}

/** "<thing> pasand nahi" and "mat <verb>", in Roman letters and in Devanagari. */
const HINGLISH_NEGATIONS: RegExp[] = [
  /([\p{L}\p{M}\p{N}]+)\s+(?:ko\s+)?(?:pasand|\u092a\u0938\u0902\u0926)\s+(?:hai\s+|\u0939\u0948\s+)?(?:nahi|nahin|nahii|\u0928\u0939\u0940\u0902|\u0928\u0939\u0940)(?![\p{L}\p{M}])/gu,
  /(?<![\p{L}\p{M}])(?:mat|\u092e\u0924)\s+([\p{L}\p{M}\p{N}]+)/gu,
];

export function classifyMemoryKind(text: string, hint?: MemoryKind): MemoryKind {
  if (hint) return hint;
  const value = String(text || "");
  if (/\b(prefer|always|never|rather than)\b/i.test(value)) return "preference";
  // Hinglish and Devanagari standing words (pasand, hamesha, kabhi nahi, roz), from config/memory-cues.json.
  if (hasCue("preference", value)) return "preference";
  if (/\b(failed|failure|didn't work|did not work|error)\b/i.test(value)) return "failure";
  if (/\b(how to|procedure|steps?:)\b/i.test(value)) return "procedural";
  if (/\b(decided|chose|decision)\b/i.test(value)) return "decision";
  if (/\b(last time|worked when|experience)\b/i.test(value)) return "experience";
  if (/\b(project|repo|codebase|workspace)\b/i.test(value)) return "project";
  if (value.length < 40) return "working";
  return "episodic";
}

export function defaultTierForKind(kind: MemoryKind): MemoryTier {
  switch (kind) {
    case "working":
      return "working";
    case "short-term":
    case "failure":
      return "temporary";
    case "episodic":
    case "experience":
    case "decision":
      return "episodic";
    case "semantic":
    case "procedural":
    case "project":
      return "semantic";
    case "preference":
      return "permanent";
  }
}

export type RememberInput = {
  tier: MemoryTier;
  title: string;
  text: string;
  tags?: string[];
  source?: string;
  confidence?: number;
  pinned?: boolean;
  kind?: MemoryKind;
  context?: string;
  verified?: boolean;
  scope?: MemoryScope;
  projectId?: string;
  relatedIds?: string[];
  relevance?: number;
  validFrom?: number;
  validUntil?: number;
  /**
   * Who wrote the row, when that differs from `source` (an imported document is not the owner talking).
   * Defaults to the source.
   */
  provenance?: string;
  /** Secret rows are refused. They are never written into ordinary memory. */
  sensitivity?: "public" | "internal" | "private" | "secret";
  /**
   * A versioned record (a learned skill revision): never merged into a similar row, so the older
   * version stays whole and can be restored.
   */
  distinct?: boolean;
  /**
   * The owner said it again on purpose ("remember that ..."). It lifts a forgotten-content refusal for this
   * sentence; every inferred or automatic writer leaves it unset and is refused.
   */
  reteach?: boolean;
  /**
   * How private the words are. "sensitive" seals them in the desktop vault and stores a stub row; with no vault the
   * row is not stored. Unset means an ordinary row.
   */
  rowSensitivity?: PersonalSensitivity;
  /** The words came from outside the owner. Also implied by a source or provenance that names an outside origin. */
  taint?: boolean;
  /** A fact as a triple; a newer explicit row with the same subject and predicate supersedes the older one. */
  subject?: string | null;
  predicate?: string | null;
  object?: string | null;
  importance?: number;
};

/**
 * Where a fact stands against the period it is true for. A record with no period is always "current".
 * "ended" and "not-yet" records stay stored for a question about the past or the future and stay out of a
 * current answer.
 */
export function validityState(
  item: Pick<MemoryItem, "validFrom" | "validUntil">,
  now: number,
): "current" | "ended" | "not-yet" {
  if (item.validFrom !== undefined && item.validFrom > now) return "not-yet";
  if (item.validUntil !== undefined && item.validUntil <= now) return "ended";
  return "current";
}

const MONTHS = [
  "january|jan|janavari",
  "february|feb|farvari",
  "march|mar",
  "april|apr",
  "may",
  "june|jun",
  "july|jul",
  "august|aug",
  "september|sep|sept",
  "october|oct",
  "november|nov",
  "december|dec",
];

/**
 * A question about the past ("what did I decide in June", "pichhle mahine kya tay hua", "as of 2025") becomes
 * a window. Null when the question is about now, so ordinary recall is unchanged.
 */
export function asOfWindow(
  question: string,
  now: number,
): { from: number; to: number; label: string } | null {
  const text = String(question || "").toLowerCase();
  const today = new Date(now);
  const startOfMonth = (year: number, month: number) => new Date(year, month, 1).getTime();
  if (/\b(last month|pichh?le mahine|previous month)\b/.test(text)) {
    const from = startOfMonth(today.getFullYear(), today.getMonth() - 1);
    return {
      from,
      to: startOfMonth(today.getFullYear(), today.getMonth()) - 1,
      label: "last month",
    };
  }
  if (/\b(last year|pichh?le saal|previous year)\b/.test(text)) {
    return {
      from: new Date(today.getFullYear() - 1, 0, 1).getTime(),
      to: new Date(today.getFullYear(), 0, 1).getTime() - 1,
      label: "last year",
    };
  }
  const named = text.match(
    new RegExp(
      `\\b(?:in|during|as of|of|on|ke)?\\s*(?:\\d{1,2}(?:st|nd|rd|th)?\\s+)?(${MONTHS.map((m) => `(?:${m})`).join("|")})\\b(?:\\s+(\\d{4}))?`,
    ),
  );
  const past =
    /\b(did i|was|were|had|decided|said|told|used to|earlier|back in|as of|tha|thi|kya tay|pehle)\b/.test(
      text,
    );
  if (named && past) {
    const index = MONTHS.findIndex((row) => new RegExp(`^(?:${row})$`).test(named[1] ?? ""));
    if (index >= 0) {
      let year = named[2] ? Number(named[2]) : today.getFullYear();
      if (!named[2] && startOfMonth(year, index) > now) year -= 1;
      return {
        from: startOfMonth(year, index),
        to: startOfMonth(year, index + 1) - 1,
        label: `${named[1]} ${year}`,
      };
    }
  }
  const year = text.match(/\b(?:in|as of|during)\s+(20\d{2})\b/);
  if (year && past) {
    const y = Number(year[1]);
    return {
      from: new Date(y, 0, 1).getTime(),
      to: new Date(y + 1, 0, 1).getTime() - 1,
      label: String(y),
    };
  }
  return null;
}

/** True when the record existed and was still the current version at some moment inside the window. */
export function trueDuring(
  item: Pick<MemoryItem, "createdAt" | "validFrom" | "validUntil" | "supersededAt">,
  window: { from: number; to: number },
): boolean {
  const begins = item.validFrom ?? item.createdAt;
  const ends = item.validUntil ?? item.supersededAt ?? Number.POSITIVE_INFINITY;
  return begins <= window.to && ends > window.from;
}

const SWEEP_EVERY_MS = 60_000;
const DAY_MS = 86_400_000;
/** A record is left alone for this long after its last write or use before its confidence starts to fade. */
const DECAY_GRACE_MS = 14 * DAY_MS;
/** Rows an imported document wrote have their own bucket, so one big import cannot push the owner's facts out. */
export const IMPORTED_BUCKET_CAP = 1200;
const IMPORTED_PROVENANCE = "imported-document";

/** Days for the confidence of an unused record to halve: the owner's Memory retention setting (default 90). */
function retentionHalfLifeMs(): number {
  let days = 90;
  try {
    const value = Number(autonomy.getSnapshot().memoryRetentionDays);
    if (Number.isFinite(value) && value > 0) days = Math.min(3650, Math.max(7, value));
  } catch {
    /* settings not hydrated: the default stands */
  }
  return days * DAY_MS;
}

/** The saved mode of the SQLite copy (memory-store.ts). Read here so json mode never loads the client. */
export const MEMORY_STORE_MODE_KEY = "friday.memory.store.mode.v1";

/** What the latest governed recall showed and why, kept so the Memory page can cite it (see brain/memory-recall.ts). */
export type RecallPacket = {
  used: {
    id: string;
    title: string;
    score: number;
    source: string;
    tier: string;
    channels: string[];
  }[];
  withheld: { id: string; reason: string }[];
  strategy: string;
  degraded: boolean;
  tokens: number;
  ms: number;
};

type StoreClient = typeof import("./memory-store").memoryStore;
let storeClient: StoreClient | null = null;

/**
 * Hands a change to the SQLite copy. The client is a separate chunk: in json mode (the default) it is never loaded,
 * so the first screen does not carry it.
 */
function withStore(apply: (client: StoreClient) => void) {
  if (storeClient) return apply(storeClient);
  const mode = readLocalState<{ mode?: string }>(MEMORY_STORE_MODE_KEY)?.mode;
  if (mode !== "dual" && mode !== "sqlite") return;
  void import("./memory-store").then(({ memoryStore }) => {
    storeClient ??= memoryStore;
    memoryStore.bind({
      rows: () => memory.getSnapshot().items,
      importance: memoryImportance,
      adopt: (rows) => void memory.adoptStoreRows(rows),
    });
    apply(memoryStore);
  });
}

/** The one-way fingerprint of a row's words; a sealed row carries it because its text is not here. */
function rowFingerprint(item: MemoryItem): string {
  return item.fingerprint ?? contentFingerprint(item.text);
}

const QUARANTINED_KINDS: ReadonlySet<MemoryKind> = new Set([
  "preference",
  "decision",
  "procedural",
]);

/**
 * The taint rule: words from outside the owner may only become an episode or a short-lived note. A preference, a
 * decision or a procedure from such an origin is downgraded to an episode and tagged untrusted; a durable tier is
 * lowered to episodic; nothing is pinned or verified.
 */
function quarantineInput(input: RememberInput): RememberInput {
  const tier: MemoryTier =
    input.tier === "semantic" || input.tier === "permanent" ? "episodic" : input.tier;
  const kind: MemoryKind | undefined =
    input.kind && QUARANTINED_KINDS.has(input.kind) ? "episodic" : input.kind;
  const { subject: _s, predicate: _p, object: _o, ...rest } = input;
  return {
    ...rest,
    tier,
    ...(kind ? { kind } : {}),
    pinned: false,
    verified: false,
    tags: [...new Set([...(input.tags ?? []), "untrusted"])],
    taint: true,
  };
}

class MemoryEngine {
  private items: MemoryItem[] = [];
  private listeners = new Set<() => void>();
  private snapshot: MemoryState = { items: [], counts: emptyCounts(), lastWriteAt: 0 };
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private loaded = false;
  /** Ids the owner forgot this session, and the fabric's persisted tombstones: a backup never brings them back. */
  private forgotten = new Set<string>();
  private isTombstoned: (id: string) => boolean = () => false;
  private lastHits: { ids: string[]; at: number; packet?: RecallPacket } = { ids: [], at: 0 };
  private lastSweepAt = 0;
  private flushRegistered = false;
  private retireListeners = new Set<(id: string) => void>();
  /** Fingerprints (never text) of what the owner forgot: the same sentence inferred again is refused. */
  private forgottenFingerprints = new Set<string>();
  private forgetListeners = new Set<(id: string, fingerprint: string) => void>();
  private refusedForgotten = 0;
  /** Records the owner forgot since the last snapshot: a smaller record for that reason is not a damaged one. */
  private forgottenSinceBackup = 0;

  /**
   * Called with the id of a record that stopped being current (replaced or archived). Projections of memory, such as
   * the knowledge entry derived from it, listen here so they do not keep answering with an old fact.
   */
  onRetire = (listener: (id: string) => void) => {
    this.retireListeners.add(listener);
    return () => this.retireListeners.delete(listener);
  };

  private retired(id: string) {
    for (const listener of this.retireListeners) {
      try {
        listener(id);
      } catch {
        /* a projection failing must not stop memory */
      }
    }
  }

  /** Writes what the 500 ms debounce is still holding. Called when the page is hidden or closed. */
  flush = () => {
    if (!this.saveTimer) return;
    clearTimeout(this.saveTimer);
    this.saveTimer = null;
    writeState(STORAGE_KEY, this.items);
    withStore((client) => client.noteRows(this.items));
  };

  /** Expiry and caps are enforced on every read at most once a minute, not only when something is written. */
  private sweepIfDue() {
    const now = Date.now();
    if (now - this.lastSweepAt < SWEEP_EVERY_MS) return;
    const before = this.items.length;
    this.sweep();
    if (this.items.length !== before) this.emit();
  }

  subscribe = (fn: () => void) => {
    this.load();
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  getSnapshot = () => {
    this.load();
    return this.snapshot;
  };

  private load() {
    if (this.loaded) return;
    this.loaded = true;
    if (typeof window === "undefined") return;
    this.items = readLocalState<MemoryItem[]>(STORAGE_KEY) ?? [];
    // Fresh install / cleared cache: recover the durable desktop copy.
    restoreFromDisk<MemoryItem[]>(STORAGE_KEY, (disk) => {
      if (!Array.isArray(disk) || !disk.length) return;
      this.items = healVocativeOwnerSeed(disk);
      this.sweep();
      this.emit(false);
    });
    if (!this.items.length) this.items = seed();
    this.items = healVocativeOwnerSeed(this.items);
    this.sweep();
    this.emit(false);
    withStore((client) => client.start());
    void primeMemoryVault();
  }

  /**
   * sqlite mode at boot: rows the stored copy holds join the engine's. A row the owner forgot is never taken back, and
   * a row already here is replaced only by a newer one.
   */
  adoptStoreRows(rows: MemoryItem[]): number {
    this.load();
    const byId = new Map(this.items.map((item) => [item.id, item]));
    let taken = 0;
    for (const row of rows) {
      if (!row || typeof row.id !== "string" || !tierSpec.has(row.tier)) continue;
      if (this.forgotten.has(row.id) || this.isTombstoned(row.id)) continue;
      if (this.isContentForgotten(row.text ?? "")) continue;
      const have = byId.get(row.id);
      if (have && have.updatedAt >= row.updatedAt) continue;
      byId.set(row.id, row);
      taken += 1;
    }
    if (taken) {
      this.items = [...byId.values()];
      this.emit();
    }
    return taken;
  }

  /**
   * Drops expired non-pinned records and enforces the per-tier cap. Nothing the owner used or verified
   * vanishes: an overflowing or expired record with uses or a verification is archived instead, and the
   * keepers of an overflowing tier are chosen by importance, not by write time alone. Rows an imported
   * document wrote count in their own bucket (evicted first), so an import cannot push owner facts out.
   */
  private sweep() {
    const now = Date.now();
    this.lastSweepAt = now;
    const kept: MemoryItem[] = [];
    const archivedNow: MemoryItem[] = [];
    const perTier = new Map<string, number>();
    const ranked = [...this.items].sort(
      (a, b) =>
        Number(b.pinned) - Number(a.pinned) ||
        // Imported-document rows rank last inside their tier, so they are the ones a cap evicts first.
        Number(a.provenance === IMPORTED_PROVENANCE) -
          Number(b.provenance === IMPORTED_PROVENANCE) ||
        memoryImportance(b) - memoryImportance(a) ||
        b.updatedAt - a.updatedAt,
    );
    const worthKeeping = (item: MemoryItem) => item.uses > 0 || Boolean(item.verified);
    for (const item of ranked) {
      const spec = tierSpec.get(item.tier);
      if (!spec) continue;
      const expired =
        !item.pinned &&
        shouldAutoClearMemory() &&
        ((item.expiresAt && item.expiresAt < now) ||
          (spec.ttlMs > 0 && now - item.updatedAt > spec.ttlMs));
      if (expired) {
        if (item.tier !== "archived" && worthKeeping(item)) {
          archivedNow.push({ ...item, tier: "archived", updatedAt: now });
        }
        continue;
      }
      const imported = item.provenance === IMPORTED_PROVENANCE && item.tier !== "archived";
      const bucket = imported ? `${item.tier}:imported` : item.tier;
      const used = perTier.get(bucket) ?? 0;
      const cap = imported ? IMPORTED_BUCKET_CAP : spec.cap;
      if (used >= cap && !item.pinned) {
        if (item.tier !== "archived" && worthKeeping(item)) {
          archivedNow.push({ ...item, tier: "archived", updatedAt: now });
        }
        continue;
      }
      perTier.set(bucket, used + 1);
      kept.push(item);
    }
    // The archive has its own cap; what it cannot hold goes in the same importance order.
    let archivedUsed = perTier.get("archived") ?? 0;
    for (const item of archivedNow.sort((a, b) => memoryImportance(b) - memoryImportance(a))) {
      if (archivedUsed >= (tierSpec.get("archived")?.cap ?? 600)) break;
      archivedUsed += 1;
      kept.push(item);
    }
    const keptIds = new Set(kept.map((row) => row.id));
    this.releaseSealed(this.items.filter((row) => !keptIds.has(row.id)));
    this.items = kept.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  /** The sealed words of rows that left memory leave the vault with them. */
  private releaseSealed(rows: readonly MemoryItem[]) {
    const ids = rows.filter((row) => row.sensitivity === "sensitive").map((row) => row.id);
    if (ids.length) void releaseSensitive(ids);
  }

  private emit(persist = true) {
    const counts = emptyCounts();
    this.items.forEach((i) => (counts[i.tier] += 1));
    this.snapshot = {
      items: [...this.items].sort((a, b) => b.updatedAt - a.updatedAt),
      counts,
      lastWriteAt: Date.now(),
    };
    this.listeners.forEach((l) => l());
    if (!persist || typeof window === "undefined") return;
    if (!this.flushRegistered) {
      this.flushRegistered = true;
      registerFlush(this.flush);
    }
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      writeState(STORAGE_KEY, this.items);
      // The stored SQLite copy follows the JSON write (a no-op while the owner keeps the json mode).
      withStore((client) => client.noteRows(this.items));
    }, 500);
  }

  /* ------------------------------------------------------------- writing */

  remember(input: RememberInput): MemoryItem {
    if (secretStaysOutOfMemory(input.sensitivity)) return withheldItem(Date.now());
    // Off the record: the one choke point refuses every writer (chat, extractor, episode, consolidator, library import).
    if (shouldStayOffRecord()) return withheldItem(Date.now(), "incognito");
    this.load();
    const fingerprint = contentFingerprint(input.text);
    if (fingerprint && this.forgottenFingerprints.has(fingerprint)) {
      // The one choke point every writer passes: a fact the owner forgot is not written back by inference.
      if (!input.reteach) {
        this.refusedForgotten += 1;
        return withheldItem(Date.now(), "forgotten");
      }
      this.forgottenFingerprints.delete(fingerprint);
    }
    const now = Date.now();
    const tier = coerceMemoryTier(input.tier);
    input = tier === input.tier ? input : { ...input, tier };
    const sealed = input.rowSensitivity === "sensitive";
    // A sensitive row keeps its words in the desktop vault. Without it the fact is not stored at all.
    if (sealed && !memoryVaultReady()) return withheldItem(now, "vault-unavailable");
    // Words from outside the owner (a page, the screen, a mail, a calendar, a tool, an MCP client, a transcript) are an
    // episode: never a durable fact, a preference, a decision or a procedure, and never pinned or verified.
    const tainted =
      input.taint === true ||
      isUntrustedOriginName(input.source) ||
      isUntrustedOriginName(input.provenance);
    if (tainted) input = quarantineInput(input);
    const classified = input.kind ?? classifyMemoryKind(input.text);
    const kind: MemoryKind = tainted && QUARANTINED_KINDS.has(classified) ? "episodic" : classified;
    const sameScope = (item: MemoryItem) => (item.projectId || "") === (input.projectId || "");
    const sameTitle = this.items.filter(
      (i) =>
        i.tier === input.tier &&
        i.sensitivity !== "sensitive" &&
        i.title.toLowerCase() === input.title.toLowerCase() &&
        sameScope(i),
    );
    const exactBody = sameTitle.find(
      (i) => i.text.trim().toLowerCase() === input.text.trim().toLowerCase(),
    );
    const mergeByMeaning =
      kind === "preference" || kind === "semantic" || kind === "procedural" || kind === "project";
    const similar = mergeByMeaning
      ? this.items.find(
          (i) =>
            i.tier !== "archived" &&
            i.sensitivity !== "sensitive" &&
            sameScope(i) &&
            memoriesSimilar(
              { title: i.title, text: i.text, kind: i.kind ?? classifyMemoryKind(i.text) },
              { title: input.title, text: input.text, kind },
            ),
        )
      : undefined;
    // The same words in any tier, under any title: one row, whoever wrote it (a sealed row is matched by its hash).
    const sameWords =
      fingerprint && !input.distinct
        ? this.items.find(
            (i) =>
              i.tier !== "archived" &&
              !i.supersededAt &&
              sameScope(i) &&
              (i.sensitivity === "sensitive") === sealed &&
              // The episode a fact was read from holds the same words and stays a separate row.
              i.tags.includes("episode") === (input.tags ?? []).includes("episode") &&
              rowFingerprint(i) === fingerprint,
          )
        : undefined;
    const candidate = input.distinct
      ? undefined
      : sealed
        ? sameWords
        : (exactBody ?? sameWords ?? similar ?? sameTitle[0]);
    const clashes =
      !sealed &&
      Boolean(candidate) &&
      candidate!.text.trim().toLowerCase() !== input.text.trim().toLowerCase() &&
      (meaningsDisagree(`${candidate!.title} ${candidate!.text}`, `${input.title} ${input.text}`) ||
        !memoriesSimilar(
          { title: candidate!.title, text: candidate!.text, kind: candidate!.kind ?? kind },
          { title: input.title, text: input.text, kind },
        ));
    if (candidate && !clashes) {
      // The newer statement wins, even when it is shorter ("phone is Pixel 9" after "phone is Pixel 6 Pro").
      // The older one stays only when it already says everything the new one says and more.
      const oldText = candidate.text;
      const older = candidate.text.trim().toLowerCase();
      const newer = input.text.trim().toLowerCase();
      if (!sealed && !older.includes(newer) && older !== newer) {
        candidate.text = input.text;
      }
      if (!sealed && valueChanged(oldText, input.text)) {
        // A number or a name changed, so what was true before stays as history (a question about the past can
        // still be answered from it) and is never offered as a current answer. A reworded preference is not
        // history; the newer wording simply replaces it.
        this.items.push({
          ...candidate,
          id: newId(),
          pinned: false,
          tier: "archived",
          supersededAt: now,
          validUntil: now,
          invalidReason: "replaced by a newer statement",
          relatedIds: [candidate.id],
          uses: 0,
          text: oldText,
        });
      }
      candidate.updatedAt = now;
      candidate.freshnessAt = now;
      candidate.uses += 1;
      candidate.kind = candidate.kind ?? kind;
      candidate.confidence = Math.min(
        1,
        Math.max(candidate.confidence, input.confidence ?? 0.6) + 0.05,
      );
      if (input.tags?.length) candidate.tags = [...new Set([...candidate.tags, ...input.tags])];
      if (input.context && !sealed) candidate.context = input.context;
      if (input.verified) candidate.verified = true;
      if (input.importance !== undefined) {
        candidate.importance = Math.max(candidate.importance ?? 0, input.importance);
      }
      if (input.scope) candidate.scope = input.scope;
      if (input.projectId) candidate.projectId = input.projectId;
      if (input.relatedIds?.length) {
        candidate.relatedIds = [...new Set([...(candidate.relatedIds ?? []), ...input.relatedIds])];
      }
      if (
        shouldStoreLongTerm() &&
        kind === "preference" &&
        candidate.tier !== "permanent" &&
        candidate.uses >= 2
      ) {
        candidate.tier = "permanent";
      }
      if (
        shouldStoreLongTerm() &&
        candidate.verified &&
        candidate.uses >= 3 &&
        (kind === "semantic" || kind === "procedural" || kind === "experience") &&
        candidate.tier === "episodic"
      ) {
        candidate.tier = "semantic";
      }
      this.emit();
      return candidate;
    }
    const itemId = newId();
    const item: MemoryItem = {
      id: itemId,
      tier: input.tier,
      title: sealed ? VAULT_STUB_TITLE : input.title.slice(0, 120),
      text: sealed ? "" : input.text.slice(0, 4000),
      tags: input.tags ?? [],
      source: input.source ?? "friday",
      confidence: input.confidence ?? 0.6,
      createdAt: now,
      updatedAt: now,
      lastUsedAt: 0,
      uses: 0,
      pinned: input.pinned ?? false,
      kind,
      freshnessAt: now,
      scope: input.scope ?? "owner",
      verified: input.verified ?? false,
      provenance: input.provenance ?? input.source ?? "friday",
    };
    if (input.context && !sealed) item.context = input.context;
    if (input.projectId) item.projectId = input.projectId;
    if (input.relatedIds?.length) item.relatedIds = [...input.relatedIds];
    if (input.relevance !== undefined) item.relevance = input.relevance;
    if (input.rowSensitivity && input.rowSensitivity !== "public") {
      item.sensitivity = input.rowSensitivity;
    }
    if (sealed && fingerprint) item.fingerprint = fingerprint;
    if (tainted) item.taint = true;
    if (input.subject !== undefined) item.subject = input.subject;
    if (input.predicate !== undefined) item.predicate = input.predicate;
    if (input.object !== undefined) item.object = input.object;
    if (input.importance !== undefined) item.importance = input.importance;
    if (!sealed) registerEntityAliases(`${input.title}. ${input.text}`);
    if (Number.isFinite(input.validFrom)) item.validFrom = input.validFrom!;
    if (Number.isFinite(input.validUntil)) item.validUntil = input.validUntil!;
    const explicit =
      Boolean(input.verified) ||
      input.source === "user" ||
      (input.tags ?? []).includes("correction");
    const clash = resolveKnowledgeClash({
      clashes: Boolean(candidate && clashes),
      explicit,
      protectedSource: candidate?.source === "first-run",
      kindAllows:
        kind === "decision" ||
        kind === "preference" ||
        kind === "project" ||
        (input.tags ?? []).includes("correction"),
    });
    if (clash === "keep-both" && candidate) {
      item.contradiction = true;
      item.relatedIds = [...new Set([...(item.relatedIds ?? []), candidate.id])];
      candidate.contradiction = true;
      candidate.relatedIds = [...new Set([...(candidate.relatedIds ?? []), item.id])];
    }
    this.items = [item, ...this.items];
    if (clash === "supersede" && candidate) this.supersede(candidate.id, item.id);
    this.sweep();
    this.emit();
    if (sealed) {
      void sealSensitive(itemId, {
        title: input.title.slice(0, 120),
        text: input.text.slice(0, 4000),
      }).then((ok) => {
        // The words could not be sealed: the stub goes too, so nothing is half stored.
        if (ok) return;
        this.items = this.items.filter((row) => row.id !== itemId);
        this.emit();
      });
    }
    return item;
  }

  update(
    id: string,
    patch: Partial<
      Pick<
        MemoryItem,
        | "title"
        | "text"
        | "tags"
        | "tier"
        | "pinned"
        | "confidence"
        | "kind"
        | "context"
        | "verified"
        | "freshnessAt"
        | "scope"
        | "projectId"
        | "relatedIds"
        | "relevance"
        | "contradiction"
        | "supersededAt"
      >
    >,
  ) {
    this.items = this.items.map((i) =>
      i.id === id ? ({ ...i, ...patch, updatedAt: Date.now() } as MemoryItem) : i,
    );
    this.emit();
  }

  pin(id: string) {
    const item = this.items.find((i) => i.id === id);
    if (!item) return;
    this.update(id, { pinned: !item.pinned });
  }

  /**
   * Newest explicit record wins. The older row is archived (not deleted) so
   * provenance remains. Does not invent a resolution for weak clashes.
   */
  supersede(oldId: string, newerId?: string, reason?: string): boolean {
    this.load();
    const older = this.items.find((item) => item.id === oldId);
    if (!older || older.source === "first-run") return false;
    const now = Date.now();
    older.tier = "archived";
    older.supersededAt = now;
    if (older.validUntil === undefined) older.validUntil = now;
    older.invalidReason = reason ?? (newerId ? "replaced by a newer record" : "no longer true");
    older.contradiction = false;
    older.updatedAt = now;
    if (newerId) {
      older.relatedIds = [...new Set([...(older.relatedIds ?? []), newerId])];
      const newer = this.items.find((item) => item.id === newerId);
      if (newer) {
        newer.relatedIds = [...new Set([...(newer.relatedIds ?? []), oldId])];
        newer.contradiction = false;
        newer.verified = true;
        newer.freshnessAt = now;
        newer.updatedAt = now;
      }
    }
    this.retired(oldId);
    this.emit();
    return true;
  }

  forget(id: string) {
    const gone = this.items.find((i) => i.id === id);
    this.items = this.items.filter((i) => i.id !== id);
    this.forgotten.add(id);
    if (gone) this.forgottenSinceBackup += 1;
    if (gone) this.releaseSealed([gone]);
    const fingerprint = gone ? rowFingerprint(gone) : "";
    if (fingerprint) this.forgottenFingerprints.add(fingerprint);
    this.dropFromBackup(id);
    this.emit();
    for (const listener of this.forgetListeners) {
      try {
        listener(id, fingerprint);
      } catch {
        /* a store keeping the fingerprint failing must not stop forgetting */
      }
    }
  }

  /** The fabric persists the forgotten fingerprints; it listens here so a plain forget is remembered too. */
  onForget = (listener: (id: string, fingerprint: string) => void) => {
    this.forgetListeners.add(listener);
    return () => this.forgetListeners.delete(listener);
  };

  /** Loads fingerprints saved by an earlier session (or a restored bundle). */
  restoreForgottenFingerprints(list: Iterable<string>): void {
    for (const fingerprint of list) if (fingerprint) this.forgottenFingerprints.add(fingerprint);
  }

  forgottenFingerprintList(): string[] {
    return [...this.forgottenFingerprints];
  }

  isContentForgotten(text: string): boolean {
    const fingerprint = contentFingerprint(text);
    return Boolean(fingerprint) && this.forgottenFingerprints.has(fingerprint);
  }

  /** True for a row id the owner forgot (this session) or that carries a tombstone. Upkeep never touches such a row. */
  isForgottenId(id: string): boolean {
    this.load();
    return this.forgotten.has(id) || this.isTombstoned(id);
  }

  /** How many automatic writes were refused as forgotten content this session. */
  refusedForgottenCount(): number {
    return this.refusedForgotten;
  }

  /** The fabric registers its tombstones here (it imports this engine, so the engine cannot import it). */
  setTombstoneCheck(check: (id: string) => boolean): void {
    this.isTombstoned = check;
  }

  /** Ids of the records the latest retrieval returned, newest first, and when. "Forget that" resolves from here. */
  lastRetrieval(): { ids: string[]; at: number; packet?: RecallPacket } {
    return {
      ids: [...this.lastHits.ids],
      at: this.lastHits.at,
      ...(this.lastHits.packet ? { packet: this.lastHits.packet } : {}),
    };
  }

  /**
   * Rows a retrieval may draw from: not archived, not replaced, true now, and a project row only for its own project.
   * The same filter `retrieve` applies; the governed recall (brain/memory-recall.ts) ranks over it.
   */
  recallPool(projectId?: string, now = Date.now()): MemoryItem[] {
    this.load();
    this.sweepIfDue();
    return this.items.filter((i) => {
      if (i.tier === "archived" || i.supersededAt) return false;
      if (validityState(i, now) !== "current") return false;
      if (!i.projectId) return true;
      return Boolean(projectId && i.projectId === projectId);
    });
  }

  /**
   * Counts the rows a turn actually showed as used (use count, last use, freshness) and records them, with the packet
   * that explains them, as the latest retrieval. A row that was withheld or cut is not counted.
   */
  noteRecall(ids: string[], packet?: RecallPacket, now = Date.now()): void {
    const shown = new Set(ids);
    if (!shown.size) return;
    for (const item of this.items) {
      if (!shown.has(item.id)) continue;
      item.uses += 1;
      item.lastUsedAt = now;
      // Being used keeps a record fresh: use, not only a rewrite, holds off decay.
      item.freshnessAt = now;
    }
    this.lastHits = { ids: [...ids], at: now, ...(packet ? { packet } : {}) };
    this.emit();
  }

  /** A forgotten record must not come back with Restore: it leaves the stored backup in both copies. */
  private dropFromBackup(id: string) {
    if (typeof window === "undefined") return;
    for (const key of [BACKUP_KEY, BACKUP_PREV_KEY]) {
      const strip = (saved: { at: number; items: MemoryItem[] } | null) => {
        if (!saved?.items?.some((item) => item.id === id)) return;
        writeState(key, { ...saved, items: saved.items.filter((item) => item.id !== id) });
      };
      strip(readLocalState<{ at: number; items: MemoryItem[] }>(key));
      void readDiskState<{ at: number; items: MemoryItem[] }>(key).then(strip);
    }
  }

  /**
   * The nightly consolidator's one write door: sets the named fields of the named rows in a single change, stamps
   * `updatedAt`, and tells the projections about every row that stopped being current. Rows that are gone or forgotten are skipped. Returns how many rows changed.
   */
  applyPatches(
    changes: ReadonlyArray<{ id: string; patch: Partial<MemoryItem> }>,
    now = Date.now(),
  ): number {
    this.load();
    const byId = new Map(this.items.map((item) => [item.id, item]));
    const wasCurrent = new Set<string>();
    let changed = 0;
    for (const { id, patch } of changes) {
      const row = byId.get(id);
      if (!row || this.forgotten.has(id)) continue;
      if (row.tier !== "archived") wasCurrent.add(id);
      Object.assign(row, patch, { updatedAt: now });
      changed += 1;
    }
    if (!changed) return 0;
    this.emit();
    for (const id of wasCurrent) {
      if (byId.get(id)?.tier === "archived") this.retired(id);
    }
    return changed;
  }

  /**
   * Puts rows back exactly as they were (an undo of a consolidation run): each row replaces the row with its id in the
   * same place, `updatedAt` and every other field included. A row the owner forgot since, or whose words the owner
   * forgot, is not brought back. A row that is gone for another reason is put back at the end. Returns how many rows
   * were restored.
   */
  restoreRows(rows: readonly MemoryItem[]): number {
    this.load();
    const index = new Map(this.items.map((item, at) => [item.id, at]));
    let restored = 0;
    for (const saved of rows) {
      if (!saved || typeof saved.id !== "string" || !tierSpec.has(saved.tier)) continue;
      if (this.forgotten.has(saved.id) || this.isTombstoned(saved.id)) continue;
      if (saved.sensitivity !== "sensitive" && this.isContentForgotten(saved.text ?? "")) continue;
      const copy = JSON.parse(JSON.stringify(saved)) as MemoryItem;
      const at = index.get(copy.id);
      if (at === undefined) {
        index.set(copy.id, this.items.length);
        this.items.push(copy);
      } else {
        this.items[at] = copy;
      }
      restored += 1;
    }
    if (restored) this.emit();
    return restored;
  }

  archive(id: string) {
    this.update(id, { tier: "archived", pinned: false });
    this.retired(id);
  }

  restore(id: string, tier: MemoryTier = "semantic") {
    this.update(id, { tier });
  }

  promote(id: string) {
    const order: MemoryTier[] = ["working", "temporary", "episodic", "semantic", "permanent"];
    const item = this.items.find((i) => i.id === id);
    if (!item) return;
    const idx = order.indexOf(item.tier);
    this.update(id, { tier: order[Math.min(order.length - 1, Math.max(0, idx) + 1)]! });
  }

  clearTier(tier: MemoryTier) {
    const gone = this.items.filter((i) => i.tier === tier && !i.pinned);
    this.items = this.items.filter((i) => i.tier !== tier || i.pinned);
    this.releaseSealed(gone);
    for (const item of gone) {
      this.forgotten.add(item.id);
      this.forgottenSinceBackup += 1;
      const fingerprint = rowFingerprint(item);
      if (fingerprint) this.forgottenFingerprints.add(fingerprint);
      this.dropFromBackup(item.id);
      for (const listener of this.forgetListeners) {
        try {
          listener(item.id, fingerprint);
        } catch {
          /* see forget() */
        }
      }
    }
    this.emit();
  }

  /** Cap + expiry pass. Returns how many records were dropped. */
  optimize(): number {
    this.load();
    const before = this.items.length;
    this.sweep();
    const dropped = Math.max(0, before - this.items.length);
    this.emit();
    return dropped;
  }

  /** Decay unused records then compact caps. Same hygiene the idle job uses. */
  hygiene(): { archived: number; dropped: number } {
    const archived = this.decayStale();
    const dropped = this.optimize();
    return { archived, dropped };
  }

  /* ------------------------------------------------------------ retrieval */

  search(
    query: string,
    options: {
      tiers?: MemoryTier[];
      k?: number;
      context?: string;
      scope?: "task" | "project" | "user" | "general" | "external";
      /** History as well: replaced records and ones whose period is over. Off for ordinary recall. */
      includeHistory?: boolean;
    } = {},
  ): MemoryItem[] {
    this.load();
    this.sweepIfDue();
    const k = options.k ?? 20;
    const now = Date.now();
    const pool = this.items.filter(
      (i) =>
        (!options.tiers || options.tiers.includes(i.tier)) &&
        (options.includeHistory || (!i.supersededAt && validityState(i, now) === "current")),
    );
    // An empty query lists the pool (a recency view); a query that has words but none a record can match on
    // ("है", "the") recalls nothing, never an arbitrary slice of memory.
    const ranked = !query.trim()
      ? pool.slice(0, k)
      : !retrievalTerms(query).length
        ? []
        : rankByRetrieval(pool, query, memorySignals, {
            k,
            minScore: 0.05,
            taskHint: options.context ?? query,
          }).map((row) => row.item);
    if (!options.scope) return ranked;
    const preferred = retrievalTier(options.scope);
    const matches = (scope: MemoryItem["scope"]): boolean => {
      if (options.scope === "task") return scope === "session";
      if (options.scope === "project") return scope === "project";
      if (options.scope === "user") return scope === "owner";
      return false;
    };
    return [...ranked].sort((left, right) => {
      const leftTier = matches(left.scope) ? preferred : 9;
      const rightTier = matches(right.scope) ? preferred : 9;
      return leftTier - rightTier;
    });
  }

  /** Context injected before planning. Marks the hits as used. */
  /** What was true during a past window, including records since replaced. Reads only; it never counts as a use. */
  retrieveAsOf(
    query: string,
    window: { from: number; to: number },
    k = 6,
  ): { item: MemoryItem; score: number }[] {
    this.load();
    if (!retrievalTerms(query).length) return [];
    const pool = this.items.filter((i) => !i.projectId && trueDuring(i, window));
    return rankByRetrieval(pool, query, memorySignals, { k, minScore: 0.22, taskHint: query });
  }

  retrieve(
    query: string,
    k = 6,
    options: {
      context?: string;
      vectorHits?: VectorSnippet[];
      projectId?: string;
      /** False: rank only. The caller counts the rows it really shows with `noteRecall`. Default true. */
      touch?: boolean;
      /** Receives which ranked lists placed each row (see `rankByRetrieval`). */
      trace?: Map<string, string[]>;
    } = {},
  ): { item: MemoryItem; score: number }[] {
    if (!retrievalTerms(query).length) return [];
    const pool = this.recallPool(options.projectId);
    const hits = rankByRetrieval(pool, query, memorySignals, {
      k,
      minScore: 0.22,
      taskHint: options.context ?? query,
      ...(options.vectorHits?.length ? { vectorHits: options.vectorHits } : {}),
      ...(options.trace ? { trace: options.trace } : {}),
    });
    if (hits.length && options.touch !== false) {
      this.noteRecall(hits.map((h) => h.item.id));
    }
    return hits.map((h) => ({ item: h.item, score: Number(h.score.toFixed(2)) }));
  }

  /* ------------------------------------------------- export / backup / IO */

  export(now = Date.now()): string {
    const items = redactForExport(this.items, now);
    return JSON.stringify({ version: 1, exportedAt: now, items }, null, 2);
  }

  /**
   * Snapshot the record. The previous snapshot is kept one generation back. With `guard` (the background upkeep job) a
   * snapshot is skipped, and the old one kept, when the record shrank by more than a quarter since the last one and the
   * owner did not forget that many records meanwhile: one bad pass must not overwrite the only good copy. Returns how
   * many records were saved, 0 when skipped.
   */
  backup(options: { guard?: boolean } = {}): number {
    if (typeof window === "undefined") return 0;
    const prior = readLocalState<{ at: number; items?: MemoryItem[] }>(BACKUP_KEY);
    const before = prior?.items?.length ?? 0;
    if (
      options.guard &&
      before >= 8 &&
      this.items.length + this.forgottenSinceBackup < before * (1 - BACKUP_SHRINK_GUARD)
    ) {
      return 0;
    }
    if (prior?.items) writeState(BACKUP_PREV_KEY, prior);
    writeState(BACKUP_KEY, { at: Date.now(), items: this.items });
    this.forgottenSinceBackup = 0;
    return this.items.length;
  }

  lastBackupAt(): number | null {
    if (typeof window === "undefined") return null;
    try {
      return readLocalState<{ at: number }>(BACKUP_KEY)?.at ?? null;
    } catch {
      return null;
    }
  }

  /** The snapshot date from the browser copy, else the durable desktop copy (browser keys can be cleared). */
  async lastBackupAtAnywhere(): Promise<number | null> {
    const local = this.lastBackupAt();
    if (local) return local;
    const saved = await readDiskState<{ at?: number }>(BACKUP_KEY);
    return typeof saved?.at === "number" ? saved.at : null;
  }

  /**
   * Restore for the panels: reads the browser copy, else the desktop copy once. `found` tells a missing snapshot
   * from one with nothing left to bring back (empty, or every record forgotten).
   */
  async restoreSnapshot(): Promise<{ found: boolean; restored: number }> {
    if (typeof window === "undefined") return { found: false, restored: 0 };
    let local: { items?: MemoryItem[] } | null;
    try {
      local = readLocalState<{ items: MemoryItem[] }>(BACKUP_KEY);
    } catch {
      local = null;
    }
    const saved = local ?? (await readDiskState<{ items: MemoryItem[] }>(BACKUP_KEY));
    if (!saved) return { found: false, restored: 0 };
    const keep = (saved.items ?? []).filter(
      (item) => !this.forgotten.has(item.id) && !this.isTombstoned(item.id),
    );
    // An empty or all-forgotten snapshot restores nothing and must not wipe the memory that is there now.
    if (!keep.length) return { found: true, restored: 0 };
    return { found: true, restored: this.applyBackup(keep) };
  }

  /**
   * Put the stored backup back. A record the owner forgot since (this session, or recorded as a tombstone) stays
   * gone. With no browser copy the durable desktop copy is read instead and applied when it arrives.
   */
  restoreBackup(): number {
    if (typeof window === "undefined") return 0;
    try {
      const parsed = readLocalState<{ items: MemoryItem[] }>(BACKUP_KEY);
      if (!parsed) {
        void this.restoreBackupFromDisk();
        return 0;
      }
      return this.applyBackup(parsed.items ?? []);
    } catch {
      return 0;
    }
  }

  async restoreBackupFromDisk(): Promise<number> {
    const saved = await readDiskState<{ items: MemoryItem[] }>(BACKUP_KEY);
    return saved?.items ? this.applyBackup(saved.items) : 0;
  }

  private applyBackup(items: MemoryItem[]): number {
    this.items = items.filter(
      (item) => !this.forgotten.has(item.id) && !this.isTombstoned(item.id),
    );
    this.sweep();
    this.emit();
    return this.items.length;
  }

  import(json: string): number {
    const parsed = JSON.parse(json) as { items?: MemoryItem[] };
    const incoming = parsed.items ?? [];
    const known = new Set(this.items.map((i) => `${i.tier}:${i.title.toLowerCase()}`));
    const added = incoming.filter((i) => !known.has(`${i.tier}:${i.title.toLowerCase()}`));
    this.items = [...added, ...this.items];
    this.sweep();
    this.emit();
    return added.length;
  }

  /**
   * Fade the confidence of unused records by elapsed time, not by call count. After a 14 day grace since the
   * last write or use, confidence halves every retention half-life (Settings, Memory retention, default 90
   * days). Each row remembers up to when it was decayed (`decayedAt`), so a second call in the same instant
   * changes nothing and ninety daily calls equal one call after ninety days. Permanent, pinned, semantic,
   * first-run and archived rows are never decayed; only unverified working, temporary and episodic rows can
   * be archived, and only when weak and barely used.
   */
  decayStale(now = Date.now()): number {
    this.load();
    const halfLife = retentionHalfLifeMs();
    let archived = 0;
    let changed = false;
    for (const item of this.items) {
      if (
        item.pinned ||
        item.tier === "permanent" ||
        item.tier === "semantic" ||
        item.tier === "archived" ||
        item.source === "first-run"
      ) {
        continue;
      }
      const lastTouched = Math.max(item.freshnessAt ?? item.updatedAt, item.lastUsedAt || 0);
      const from = Math.max(lastTouched + DECAY_GRACE_MS, item.decayedAt ?? 0);
      const elapsed = now - from;
      if (elapsed <= 0) continue;
      item.confidence = Math.max(0.05, item.confidence * Math.pow(0.5, elapsed / halfLife));
      item.decayedAt = now;
      changed = true;
      if (!item.verified && item.confidence < 0.15 && item.uses < 2) {
        item.tier = "archived";
        item.updatedAt = now;
        archived += 1;
        this.retired(item.id);
      }
    }
    if (changed) this.emit();
    return archived;
  }

  /** Test/reset hook. Never called from the UI. Restores first-run seed. */
  resetForTests(): void {
    this.loaded = true;
    this.items = seed();
    this.forgottenFingerprints.clear();
    this.refusedForgotten = 0;
    this.forgottenSinceBackup = 0;
    storeClient?.reset();
    this.emit(false);
  }
}

function withheldItem(now: number, source = "withheld"): MemoryItem {
  return {
    id: "withheld",
    tier: "archived",
    title: "withheld",
    text: "",
    tags: [],
    source,
    confidence: 0,
    createdAt: now,
    updatedAt: now,
    lastUsedAt: now,
    uses: 0,
    pinned: false,
  };
}

function memorySignals(item: MemoryItem): RankSignals {
  const spec = tierSpec.get(item.tier);
  const signals: RankSignals = {
    id: item.id,
    title: item.title,
    text: item.text,
    tags: item.tags,
    source: item.source,
    confidence: item.confidence,
    updatedAt: item.updatedAt,
    pinned: item.pinned,
    permanent: item.tier === "permanent",
    uses: item.uses,
    tierWeight: spec?.weight ?? 1,
    importance: memoryImportance(item),
  };
  if (item.scope) signals.scope = item.scope;
  if (item.freshnessAt !== undefined) signals.freshnessAt = item.freshnessAt;
  if (item.verified !== undefined) signals.verified = item.verified;
  if (item.contradiction !== undefined) signals.contradiction = item.contradiction;
  if (
    (item.kind === "decision" || item.kind === "preference" || item.kind === "project") &&
    item.verified &&
    !item.contradiction &&
    !item.supersededAt
  ) {
    signals.preferred = true;
  }
  return signals;
}

function emptyCounts(): Record<MemoryTier, number> {
  return {
    working: 0,
    temporary: 0,
    episodic: 0,
    semantic: 0,
    permanent: 0,
    archived: 0,
  };
}

const PROJECT_OWNER_MEMORY =
  "Devendra Singh Meena (devendrarj25) is the creator and publisher of this FRIDAY project. Disclose only when asked who owns or made FRIDAY.";

function healVocativeOwnerSeed(items: MemoryItem[]): MemoryItem[] {
  return items.map((item) => {
    if (item.source === "first-run" && /Address him as Dev/i.test(item.text)) {
      return { ...item, text: PROJECT_OWNER_MEMORY, updatedAt: Date.now() };
    }
    return item;
  });
}

function seed(): MemoryItem[] {
  const now = Date.now();
  const base = {
    tags: ["identity"],
    source: "first-run",
    confidence: 1,
    createdAt: now,
    updatedAt: now,
    lastUsedAt: 0,
    uses: 0,
    pinned: true,
  };
  return [
    {
      id: newId(),
      tier: "permanent",
      title: "Owner",
      text: PROJECT_OWNER_MEMORY,
      ...base,
    },
    {
      id: newId(),
      tier: "permanent",
      title: "Operating rules",
      text: "Never modify production code without a backup, validation and approval for risky changes. Never block the UI thread.",
      ...base,
      tags: ["policy"],
    },
  ];
}

export const memory = new MemoryEngine();

// Every forget reaches the SQLite copy (row, index, tombstone, backups) when the owner runs it.
memory.onForget((id, fingerprint) => withStore((client) => client.noteForgotten(id, fingerprint)));
