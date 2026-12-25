/**
 * FRIDAY · memory policy
 *
 * Never store every chat line as permanent memory. Importance + confidence
 * decide keep vs skip. Conflict = same title, disagreeing body.
 */

import type { MemoryItem, MemoryTier } from "../self/memory-engine";
import {
  defaultTierForKind,
  meaningsDisagree,
  memoryContentTokens,
  tokenJaccard,
} from "../self/memory-engine";
import { shouldRememberChats, shouldStayOffRecord } from "../settings-runtime";
import { autonomy, type ApprovalLevel } from "../self/autonomy";
import { hasCue } from "../self/memory-cues";
import type { MemoryCandidate } from "./memory-extract";
import markerTable from "../../../../config/sensitive-markers.json";

export { meaningsDisagree };

const CHATTER = /^(hi|hello|hey|thanks|thank you|ok|okay|yes|no|hmm+|lol)\b/i;
/** Hinglish and Devanagari acknowledgements: chatter only when they are the whole line ("haan ji", "theek hai"). */
const HINGLISH_CHATTER = new RegExp(
  `^(?:haan|haanji|ji|ji haan|nahi|nahin|theek hai|thik hai|achha|accha|shukriya|dhanyavad|dhanyawad|bas|chalo|hmm+|\u0939\u093e\u0901|\u0939\u093e\u0902|\u091c\u0940|\u0928\u0939\u0940\u0902|\u0920\u0940\u0915 \u0939\u0948|\u0905\u091a\u094d\u091b\u093e|\u0936\u0941\u0915\u094d\u0930\u093f\u092f\u093e|\u0927\u0928\u094d\u092f\u0935\u093e\u0926)[\\s.!,]*$`,
  "iu",
);
const isChatter = (text: string): boolean => CHATTER.test(text) || HINGLISH_CHATTER.test(text);

/**
 * A row pattern may hold {{name}} placeholders: {{words.list}} is a word list of the table joined
 * with |, any other name a piece from its `fragments`; the other readers expand them the same way.
 */
function expandPattern(pattern: string): string {
  const parts: Record<string, string> = { ...markerTable.fragments };
  for (const [name, list] of Object.entries(markerTable.words)) {
    parts[`words.${name}`] = list.join("|");
  }
  let text = pattern;
  for (let depth = 0; depth < 8 && text.includes("{{"); depth += 1) {
    text = text.replace(/\{\{([\w.]+)\}\}/g, (_match, name: string) => {
      const part = parts[name];
      if (part === undefined) throw new Error(`unknown sensitive-marker fragment: ${name}`);
      return part;
    });
  }
  return text;
}

/**
 * The SENSITIVE text markers (English, Hindi, Hinglish) are ONE table,
 * `config/sensitive-markers.json`, read here, by `electron/privacy-firewall.cjs` and by
 * `kernel/privacy.py`. The renderer keeps no copy, so it never stores credential-like
 * text as memory even when it cannot load the main-process module.
 */
const SENSITIVE_MARKERS = markerTable.markers.map(
  (row) => new RegExp(expandPattern(row.pattern), row.flags),
);

/**
 * Speech-to-text writes a secret as people say it ("O T P", a Devanagari digit, "pass word").
 * The `normalise` section of the same table says how to fold that; the three readers run the
 * same steps in the same order (electron/privacy-firewall.cjs, kernel/privacy.py). The character
 * classes live in the table only.
 */
function buildNormaliser(spec: typeof markerTable.normalise): (text: string) => string {
  const dropped = new Set(spec.dropChars.map((hex) => Number.parseInt(hex, 16)));
  const digits = spec.digitRanges.map(
    ([lo, hi]) => [Number.parseInt(lo ?? "0", 16), Number.parseInt(hi ?? "0", 16)] as const,
  );
  const separators = new RegExp(`[${spec.separators}]+`, "g");
  const runs = spec.units.map((unit) => {
    const one = `[${unit.letter}]${unit.marks ? `[${unit.marks}]*` : ""}`;
    return new RegExp(
      `(?<![${unit.guard}])${one}(?:[${spec.separators}]+${one}(?![${unit.guard}])){${spec.minRun - 1},}`,
      "g",
    );
  });
  const pairs = spec.joinPairs.map((pair) => ({
    re: new RegExp(
      `(?<![${pair.guard}])${pair.parts.join(`[${spec.separators}]+`)}(?![${pair.guard}])`,
      "g",
    ),
    joined: pair.parts.join(""),
  }));
  return (text) => {
    let out = String(text ?? "").normalize(spec.form as "NFKC");
    out = Array.from(out, (ch) => {
      const code = ch.codePointAt(0) ?? 0;
      if (dropped.has(code)) return "";
      const range = digits.find(([lo, hi]) => code >= lo && code <= hi);
      return range ? String(code - range[0]) : ch;
    }).join("");
    if (spec.lowercase) out = out.toLowerCase();
    for (const run of runs) out = out.replace(run, (match) => match.replace(separators, ""));
    for (const pair of pairs) out = out.replace(pair.re, pair.joined);
    return out;
  };
}

/** The text the markers are matched against, besides the raw text. */
export const normaliseSensitiveText = buildNormaliser(markerTable.normalise);

/** Same financial rule as electron/privacy-firewall.cjs. Bare words do not match. */
export function financialIdentityHit(text: string): boolean {
  const value = String(text || "");
  if (/\b[A-Z]{5}\d{4}[A-Z]\b/i.test(value)) return true;
  if (/\b\d{4}[ -]\d{4}[ -]\d{4}\b/.test(value)) return true;
  if (/\b\d{3}-\d{2}-\d{4}\b/.test(value)) return true;
  if (/\b(?:aadhaar|aadhar)\b[\s:#-]*(?:number|no\.?)?[\s:#-]*\d(?:[ -]?\d){11}\b/i.test(value))
    return true;
  if (
    /\b(?:ssn|social security)\b[\s:#-]*(?:number|no\.?)?[\s:#-]*\d{3}[-\s]?\d{2}[-\s]?\d{4}\b/i.test(
      value,
    )
  )
    return true;
  const passport = /\bpassport\b[\s:#-]*(?:number|no\.?)?[\s:#-]*([A-Z0-9][A-Z0-9-]{5,14})/i.exec(
    value,
  );
  if (passport && /\d/.test(passport[1] || "")) return true;
  const cleaned = value.replace(
    /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi,
    " ",
  );
  const cards = /(?<![A-Za-z0-9+])\d(?:[ -]?\d){12,18}(?![A-Za-z0-9])/g;
  let match: RegExpExecArray | null;
  while ((match = cards.exec(cleaned))) {
    const raw = match[0];
    if (raw.startsWith("+")) continue;
    if (/^\d{1,3}[ -]\d{5}[ -]\d{5}$/.test(raw)) continue;
    if (/^\d{3}[ -]\d{3}[ -]\d{4}$/.test(raw)) continue;
    const digits = raw.replace(/\D/g, "");
    if (digits.length < 13 || digits.length > 19) continue;
    if (digits.length === 13) {
      const n = Number(digits);
      if (n >= 1_000_000_000_000 && n <= 4_102_444_800_000) continue;
    }
    if (luhnOk(digits)) return true;
  }
  return false;
}

function luhnOk(digits: string): boolean {
  if (!/^\d{13,19}$/.test(digits)) return false;
  let sum = 0;
  let alt = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let n = digits.charCodeAt(i) - 48;
    if (alt) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    alt = !alt;
  }
  return sum % 10 === 0;
}

/** A secret named by a key whose value is a quoted text ("password":"x"), as in electron/privacy-firewall.cjs. */
const NAMED_VALUE =
  /(password|passwd|passcode|secret|api[_-]?key|access[_-]?token|private[_-]?key)["']?\s*[:=]\s*["'](?![<$%{([])(?=[^"'\s]{4,})/gi;
const JSON_LETTERS: Record<string, string> = { n: "\n", r: "\r", t: "\t", b: " ", f: "\f" };

/** The text itself, then what it says where it is JSON (up to three layers); the same steps as the main process. */
function readings(text: string): string[] {
  const out = [text];
  let last = text;
  for (let depth = 0; depth < 3; depth += 1) {
    if (!/\\(?:[nrtbf"]|u[0-9a-f]{4})/i.test(last)) break;
    last = last.replace(
      /\\(?:u([0-9a-f]{4})|([\s\S]))/gi,
      (_match, hex: string | undefined, letter: string) =>
        hex ? String.fromCharCode(parseInt(hex, 16)) : (JSON_LETTERS[letter] ?? letter),
    );
    out.push(last);
  }
  const named = last.replace(NAMED_VALUE, (_match, name: string) => ` ${name.replace("_", " ")}: `);
  return named === last ? out : [...out, named];
}

/** True when the text would be classified SENSITIVE by the privacy firewall. */
export function looksSensitive(text: string): boolean {
  const seen = new Set(
    readings(String(text || "")).flatMap((form) => [form, normaliseSensitiveText(form)]),
  );
  return [...seen].some(
    (form) => financialIdentityHit(form) || SENSITIVE_MARKERS.some((re) => re.test(form)),
  );
}

export type MemoryVerdict = {
  keep: boolean;
  importance: number;
  confidence: number;
  tier: MemoryTier;
  reason: string;
};

/**
 * What the owner's Learning settings allow. Learning off keeps automatic learning out of memory; "verified only"
 * keeps an unverified outcome from being promoted past an episode. The owner's own words (`owner` true, or left
 * unset) are never held back by either: telling FRIDAY something is not automatic learning.
 */
function learningAllows(input: { ok?: boolean; sourced?: boolean; owner?: boolean }): {
  allowed: boolean;
  cap: MemoryTier | null;
} {
  if (input.owner !== false) return { allowed: true, cap: null };
  let settings: { learningEnabled?: boolean; learnVerifiedOnly?: boolean };
  try {
    settings = autonomy.getSnapshot();
  } catch {
    return { allowed: true, cap: null };
  }
  if (settings.learningEnabled === false) return { allowed: false, cap: null };
  const verified = input.ok === true || input.sourced === true;
  if (settings.learnVerifiedOnly !== false && !verified) return { allowed: true, cap: "episodic" };
  return { allowed: true, cap: null };
}

const DURABLE: MemoryTier[] = ["semantic", "permanent"];

export function considerMemory(input: {
  text: string;
  title?: string;
  ok?: boolean;
  kind?: string;
  sourced?: boolean;
  /** False for automatic learning (an inferred line, an unverified outcome); unset means the owner said it. */
  owner?: boolean;
  /** The owner asked for exactly this to be remembered ("remember that ..."): worth keeping whatever its length. */
  explicit?: boolean;
}): MemoryVerdict {
  const verdict = considerMemoryBase(input);
  if (!verdict.keep && input.explicit && verdict.reason === "working context only") {
    return {
      keep: true,
      importance: 0.8,
      confidence: 0.9,
      tier: "semantic",
      reason: "the owner asked to remember this",
    };
  }
  if (!verdict.keep) return verdict;
  const rule = learningAllows(input);
  if (!rule.allowed) {
    return {
      ...verdict,
      keep: false,
      reason: "learning is switched off in Settings (Autonomy, Learning)",
    };
  }
  if (rule.cap && DURABLE.includes(verdict.tier)) {
    return {
      ...verdict,
      tier: rule.cap,
      reason: `${verdict.reason} (unverified: kept as an episode, Settings keeps learning to verified results)`,
    };
  }
  return verdict;
}

function considerMemoryBase(input: {
  text: string;
  title?: string;
  ok?: boolean;
  kind?: string;
  sourced?: boolean;
}): MemoryVerdict {
  const text = String(input.text || "").trim();
  if (!text || isChatter(text) || text.length < 12) {
    return {
      keep: false,
      importance: 0.05,
      confidence: 0.2,
      tier: "working",
      reason: "chatter or too short — not stored",
    };
  }
  if (looksSensitive(text) || looksSensitive(String(input.title || ""))) {
    return {
      keep: false,
      importance: 0,
      confidence: 1,
      tier: "working",
      reason: "sensitive credential-like text is never stored as memory",
    };
  }
  if (!shouldRememberChats()) {
    return {
      keep: false,
      importance: 0,
      confidence: 1,
      tier: "working",
      reason: "conversation memory is paused in Settings",
    };
  }
  if (input.sourced && input.ok) {
    return {
      keep: true,
      importance: 0.8,
      confidence: 0.8,
      tier: "semantic",
      reason: "sourced research with provenance",
    };
  }
  if (input.ok === false) {
    return {
      keep: true,
      importance: 0.55,
      confidence: 0.5,
      tier: "temporary",
      reason: "failed attempt — keep briefly so the next try can avoid it",
    };
  }
  // English standing words here; the Hinglish and Devanagari ones (hamesha, kabhi nahi, pasand, mera naam, yaad rakh)
  // are the "durable" list of config/memory-cues.json, the one table the memory write path reads.
  const important =
    /\b(prefer|always|never|root|owner|remember)\b/i.test(text) || hasCue("durable", text);
  return {
    keep: text.length > 40 || important,
    importance: important ? 0.75 : 0.4,
    confidence: 0.6,
    tier: important ? "permanent" : "working",
    reason: important ? "standing preference or fact" : "working context only",
  };
}

/** Named "is this worth remembering" gate — same policy, not a second filter. */
export function isWorthRemembering(input: {
  text: string;
  title?: string;
  ok?: boolean;
  kind?: string;
  sourced?: boolean;
}): boolean {
  return considerMemory(input).keep;
}

export function detectConflict(
  items: MemoryItem[],
  incoming: { title: string; text: string },
): MemoryItem | null {
  const title = incoming.title.trim().toLowerCase();
  const body = incoming.text.trim().toLowerCase();
  if (!title || !body) return null;
  const same = items.find((item) => item.title.toLowerCase() === title && !item.pinned);
  if (same && same.text.trim().toLowerCase() !== body) return same;
  const polar = items.find(
    (item) =>
      item.tier !== "archived" &&
      !item.pinned &&
      meaningsDisagree(`${item.title} ${item.text}`, `${incoming.title} ${incoming.text}`),
  );
  return polar ?? null;
}

export type TurnLine = { role: "user" | "assistant"; text: string };

export type TurnFact = {
  id: string;
  text: string;
  source: string;
  at: number;
  privacy?: "local" | "cloud";
  pinned?: boolean;
};

/**
 * The full transcript stays with the caller. The model packet is the recent
 * turns plus facts that match this ask. Sensitive text and local-only facts
 * stay out of that packet. Each fact keeps its source and age.
 */
export function packTurnContext(input: {
  transcript: TurnLine[];
  facts: TurnFact[];
  ask: string;
  now: number;
  maxTurns?: number;
  maxFacts?: number;
}): {
  localTranscript: TurnLine[];
  forModel: { turns: TurnLine[]; facts: Array<TurnFact & { ageMs: number | null }> };
  withheld: string[];
} {
  const transcript = Array.isArray(input.transcript) ? input.transcript : [];
  const maxTurns = input.maxTurns ?? 8;
  const maxFacts = input.maxFacts ?? 4;
  const askTerms = memoryContentTokens(input.ask);
  const withheld: string[] = [];
  const ranked = (input.facts || [])
    .map((fact) => {
      const text = String(fact.text || "");
      if (!text.trim() || looksSensitive(text) || fact.privacy === "local") {
        if (fact.id) withheld.push(fact.id);
        return null;
      }
      const overlap = tokenJaccard(askTerms, memoryContentTokens(text));
      const ageMs = fact.at > 0 ? Math.max(0, input.now - fact.at) : null;
      return { fact: { ...fact, text, ageMs }, overlap };
    })
    .filter((row): row is { fact: TurnFact & { ageMs: number | null }; overlap: number } =>
      Boolean(row),
    )
    .filter((row) => row.overlap > 0 || row.fact.pinned)
    .sort(
      (a, b) =>
        b.overlap - a.overlap ||
        Number(Boolean(b.fact.pinned)) - Number(Boolean(a.fact.pinned)) ||
        b.fact.at - a.fact.at,
    )
    .slice(0, maxFacts)
    .map((row) => row.fact);
  return {
    localTranscript: transcript,
    forModel: { turns: transcript.slice(-Math.max(1, maxTurns)), facts: ranked },
    withheld,
  };
}

/** Profile fields the owner already saved. Age is unknown until a fact has a time. */
export function profileFacts(profile: {
  preferredName?: string;
  occupation?: string;
  location?: string;
  languages?: string;
  notes?: string;
}): TurnFact[] {
  const rows: Array<[string, string, string]> = [
    ["name", "preferred name", profile.preferredName || ""],
    ["occupation", "occupation", profile.occupation || ""],
    ["location", "location", profile.location || ""],
    ["languages", "languages", profile.languages || ""],
    ["notes", "note", profile.notes || ""],
  ];
  return rows
    .filter(([, , text]) => text.trim().length > 0)
    .map(([id, label, text]) => ({
      id: `profile:${id}`,
      text: id === "notes" ? text.trim() : `${label} is ${text.trim()}`,
      source: "profile",
      at: 0,
    }));
}

/** Backup copy. Credential text is blank. Each row keeps its source and age. */
export function redactForExport<
  T extends {
    title: string;
    text: string;
    source: string;
    createdAt: number;
    freshnessAt?: number;
  },
>(items: T[], now: number): Array<T & { ageMs: number | null }> {
  return items.map((item) => {
    const at = item.freshnessAt ?? item.createdAt;
    const sensitive = looksSensitive(item.text) || looksSensitive(item.title);
    return {
      ...item,
      title: sensitive ? "withheld" : item.title,
      text: sensitive ? "" : item.text,
      source: item.source || "unknown",
      ageMs: at > 0 ? Math.max(0, now - at) : null,
    };
  });
}

/* ------------------------------------------------------------- write gate */

export type WriteAction = "store" | "ask" | "refuse";

/** What the gate needs besides the candidate. Anything left out is read from Settings (the autonomy snapshot). */
export type WriteGateState = {
  /** The owner's dial: strict is "Ask every time", balanced and trusted are "Balanced", full is "Full autonomy". */
  dial?: ApprovalLevel;
  /** Incognito: nothing is remembered. */
  incognito?: boolean;
  learningEnabled?: boolean;
  learnVerifiedOnly?: boolean;
  rememberChats?: boolean;
  /** The owner has just said yes to this exact fact (a staged "remember that", an approved proposal). */
  confirmed?: boolean;
  /** The words came from outside the owner (a page, the screen, a mail, a tool). */
  tainted?: boolean;
  /** The desktop vault can seal a sensitive row. Without it a sensitive fact is refused. */
  vaultReady?: boolean;
};

export type WriteVerdict = {
  action: WriteAction;
  reason: string;
  /** The tier the row is written to when the action is store (or once the owner says yes to an ask). */
  tier: MemoryTier;
  /** What to ask the owner when the action is ask. */
  question?: string;
};

function settingsOf(): {
  dial: ApprovalLevel;
  incognito: boolean;
  learningEnabled: boolean;
  learnVerifiedOnly: boolean;
} {
  try {
    const snap = autonomy.getSnapshot() as {
      approvalLevel?: ApprovalLevel;
      learningEnabled?: boolean;
      learnVerifiedOnly?: boolean;
      memoryIncognito?: boolean;
    };
    return {
      dial: snap.approvalLevel ?? "balanced",
      incognito: snap.memoryIncognito === true || shouldStayOffRecord(),
      learningEnabled: snap.learningEnabled !== false,
      learnVerifiedOnly: snap.learnVerifiedOnly !== false,
    };
  } catch {
    return { dial: "balanced", incognito: false, learningEnabled: true, learnVerifiedOnly: true };
  }
}

/**
 * Decide what happens to one candidate fact before it is written. The order is fixed:
 * refuse (incognito, paused memory, credential-like text, words from outside, a one-off task nobody asked to keep,
 * learning switched off for a guess, a guessed sensitive fact), then the owner's yes, then the dial:
 * Ask every time confirms each; Balanced stores what the owner asked for or stated plainly and asks for a guess, a
 * sensitive fact or a weak read ("main yeh yaad rakhun?"); Full stores everything that was not refused.
 * A guessed sensitive fact (health, religion, politics, sexuality, money, identity) is refused on every dial.
 */
export function gateWrite(candidate: MemoryCandidate, state: WriteGateState = {}): WriteVerdict {
  const settings = settingsOf();
  const dial = state.dial ?? settings.dial;
  const kept: MemoryTier = candidate.durability === "one-off" ? "temporary" : "working";
  const refuse = (reason: string): WriteVerdict => ({ action: "refuse", reason, tier: kept });

  if (state.incognito ?? settings.incognito) return refuse("incognito: nothing is remembered");
  if (!(state.rememberChats ?? shouldRememberChats())) {
    return refuse("conversation memory is paused in Settings");
  }
  if (looksSensitive(candidate.text) || looksSensitive(candidate.title)) {
    return refuse("sensitive credential-like text is never stored as memory");
  }
  if (state.tainted) return refuse("words from outside the owner are an episode, never a fact");
  if (candidate.durability === "one-off" && !candidate.explicit) {
    return refuse("a task for now, not a fact to keep");
  }
  if (candidate.inferred && !(state.learningEnabled ?? settings.learningEnabled)) {
    return refuse("learning is switched off in Settings (Autonomy, Learning)");
  }
  if (candidate.inferred && candidate.sensitivity === "sensitive") {
    return refuse("sensitive attributes are not inferred");
  }
  if (candidate.sensitivity === "sensitive" && !(state.vaultReady ?? true)) {
    return refuse("secure storage is unavailable, so a sensitive fact is not stored");
  }

  let tier: MemoryTier =
    candidate.durability === "one-off" ? "temporary" : defaultTierForKind(candidate.kind);
  // An unverified guess stays an episode when Settings keeps learning to verified results.
  if (candidate.inferred && (state.learnVerifiedOnly ?? settings.learnVerifiedOnly)) {
    if (tier === "semantic" || tier === "permanent") tier = "episodic";
  }
  const ask = (reason: string): WriteVerdict => ({
    action: "ask",
    reason,
    tier,
    question: `Main yeh yaad rakhun? "${candidate.text.slice(0, 160)}"`,
  });

  if (state.confirmed) return { action: "store", reason: "the owner said yes", tier };
  if (dial === "strict") return ask("Ask every time is on");
  if (dial === "full") return { action: "store", reason: "Full autonomy", tier };
  // Balanced (and the step between): what the owner asked for or stated plainly, and is neither private nor weak.
  if (candidate.inferred) return ask("a guess, not something the owner said");
  if (candidate.sensitivity === "sensitive") return ask("a sensitive fact: asked first");
  if (candidate.confidence < 0.6) return ask("a weak read: asked first");
  return {
    action: "store",
    reason: candidate.explicit ? "the owner asked to remember this" : "the owner said this plainly",
    tier,
  };
}

/** Deleting or clearing memory is never done on a guess or by autonomy: the owner always decides. */
export function gateDelete(action: "delete" | "clear"): WriteVerdict {
  return {
    action: "ask",
    reason: `${action} always needs the owner`,
    tier: "working",
  };
}
