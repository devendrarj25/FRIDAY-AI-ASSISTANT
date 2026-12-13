/**
 * FRIDAY · memory cues
 *
 * ONE reader of config/memory-cues.json: the words that say a line is a durable fact, a one-off task, a
 * negation, a relationship, or a personal-sensitive subject (health, religion, politics, sexuality, money,
 * identity), in English, Roman Hinglish and Devanagari. The memory engine, the extractor and the write gate all
 * read it here; none of them keeps a second word list. The credential markers stay in
 * config/sensitive-markers.json and are never read from this table.
 */

import cueTable from "../../../../config/memory-cues.json";

export type PersonalSensitivity = "public" | "personal" | "sensitive";

type CueListName =
  "durable" | "standing" | "preference" | "like" | "oneOff" | "negation" | "remember";

const LETTER = "\\p{L}\\p{M}\\p{N}";

/** One cue word as a pattern: `*` takes any letters, a space any run of spaces, the rest is literal. */
function cuePiece(word: string): string {
  return word
    .trim()
    .split("*")
    .map((part) =>
      part
        .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
        .replace(/\s+/g, "\\s+")
        .replace(/['’]/g, "['’]?"),
    )
    .join("[\\p{L}\\p{M}]*");
}

/** Every word of a list as one case-folded, letter-bounded regex (a Devanagari word is bounded the same way). */
export function compileCues(words: readonly string[]): RegExp {
  const pieces = words.filter((word) => word.trim()).map(cuePiece);
  if (!pieces.length) return /(?!)/u;
  return new RegExp(`(?<![${LETTER}])(?:${pieces.join("|")})(?![${LETTER}])`, "iu");
}

const LISTS: Record<CueListName, RegExp> = {
  durable: compileCues(cueTable.durable),
  standing: compileCues(cueTable.standing),
  preference: compileCues(cueTable.preference),
  like: compileCues(cueTable.like),
  oneOff: compileCues(cueTable.oneOff),
  negation: compileCues(cueTable.negation),
  remember: compileCues(cueTable.remember),
};

const SENSITIVE_CLASSES = Object.entries(cueTable.sensitive).map(
  ([name, words]) => [name, compileCues(words)] as const,
);
const PERSONAL_CLASSES = Object.entries(cueTable.personal).map(
  ([name, words]) => [name, compileCues(words)] as const,
);

/** Every compiled cue regex by name, for the parity test (the table is the only list). */
export const cueRegexes: Readonly<Record<string, RegExp>> = Object.freeze({
  ...LISTS,
  ...Object.fromEntries(SENSITIVE_CLASSES.map(([name, re]) => [`sensitive.${name}`, re])),
  ...Object.fromEntries(PERSONAL_CLASSES.map(([name, re]) => [`personal.${name}`, re])),
});

export const cueVersion: string = cueTable.version;

/** True when the text holds a cue of the named list. */
export function hasCue(list: CueListName, text: string): boolean {
  return LISTS[list].test(String(text || ""));
}

/** The relation a word names ("bhai" is "brother"), or null. */
export function relationFor(word: string): string | null {
  const key = String(word || "")
    .trim()
    .toLowerCase();
  const table = cueTable.relations as Record<string, string>;
  return Object.prototype.hasOwnProperty.call(table, key) ? (table[key] ?? null) : null;
}

/** The relation words of the table, longest first, as one alternation for an extractor pattern. */
export function relationWords(): string[] {
  return Object.keys(cueTable.relations).sort((a, b) => b.length - a.length);
}

export const SINGLE_VALUED_PREDICATES: ReadonlySet<string> = new Set(
  cueTable.singleValuedPredicates,
);
export const TASTE_PREDICATES: ReadonlySet<string> = new Set(cueTable.tasteFamily);

/**
 * How private a line is: "sensitive" for health, religion, politics, sexuality, money and identity; "personal"
 * for relationships; "public" otherwise. A credential-like line is a different, stricter class
 * (`looksSensitive` in brain/memory-policy.ts) and is refused before this is asked.
 */
export function classifyPersonalSensitivity(text: string): {
  sensitivity: PersonalSensitivity;
  category: string | null;
} {
  const value = String(text || "");
  for (const [name, re] of SENSITIVE_CLASSES) {
    if (re.test(value)) return { sensitivity: "sensitive", category: name };
  }
  for (const [name, re] of PERSONAL_CLASSES) {
    if (re.test(value)) return { sensitivity: "personal", category: name };
  }
  return { sensitivity: "public", category: null };
}

const UNTRUSTED = new Set(cueTable.untrustedOrigins.map((name) => name.toLowerCase()));

/**
 * True when a writer's source or provenance names an outside origin (a page, the screen, a mail, a calendar, an MCP
 * client, a tool, a transcript). Matches the whole name or its first part ("web/page", "mcp:client", "mail-thread").
 * Internal FRIDAY writers (task, reflection, skill) are not listed: they are quoted at recall by `isNonOwnerRow`.
 */
export function isUntrustedOriginName(name: string | undefined): boolean {
  const value = String(name ?? "")
    .trim()
    .toLowerCase();
  if (!value) return false;
  if (UNTRUSTED.has(value)) return true;
  const head = value.split(/[/:\s_-]/, 1)[0] ?? "";
  return UNTRUSTED.has(head);
}
