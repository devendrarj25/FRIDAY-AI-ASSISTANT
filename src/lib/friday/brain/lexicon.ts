/**
 * FRIDAY · shared intent lexicon
 *
 * One table of what an owner says, in English, Roman Hindi (Hinglish) and Devanagari: the verbs, the question
 * leads, the pointers, the corrections and the connectors between steps. It is data, compiled once, and every
 * layer that reads words (intent engine, slot reader, cognitive route, quick lane, the five routers, the
 * consequential-script check) asks it instead of keeping its own regex.
 *
 * Matching is script-aware. JavaScript's \b does not see Devanagari, and a vowel sign is a mark (\p{M}) and not a
 * letter, so every term is guarded with a "no letter, mark or digit next to it" rule. A term that ends in `*` is a
 * stem: it may be followed by more letters (हटा* matches हटाओ, हटाना, हटा दो; khol* matches kholo, kholna).
 *
 * Pure: no model, no network, no clock. Roman and Devanagari words that mean one thing in the voice lexicon
 * (config/hinglish-lexicon.json) are folded through the same tables the speech layer uses.
 */

import lexiconJson from "../../../../config/hinglish-lexicon.json" with { type: "json" };

export type LexScript = "en" | "hinglish" | "hi";
export type LexKind = "verb" | "lead" | "pointer" | "correction" | "connector";

export type LexEntry = {
  kind: LexKind;
  en: string[];
  hinglish: string[];
  hi: string[];
};

/**
 * The groups. A verb group names one thing the owner asks to be done; `consequential` marks the ones that change the
 * PC, send something out or spend money, so the script-aware check can ask before they run.
 */
export const LEXICON = {
  open: {
    kind: "verb",
    en: ["open", "launch", "start up"],
    hinglish: ["khol*", "chalao", "chala do", "chalu kar*", "shuru kar*"],
    hi: ["खोल*", "चलाओ", "चला दो", "चालू कर*", "शुरू कर*", "स्टार्ट कर*"],
  },
  close: {
    kind: "verb",
    en: ["close", "quit", "exit"],
    hinglish: ["band kar*", "band karo"],
    hi: ["बंद कर*", "बन्द कर*"],
  },
  run: {
    kind: "verb",
    en: ["run", "execute"],
    hinglish: ["run kar*", "execute kar*", "chala do", "chalao"],
    hi: ["रन कर*", "चलाओ", "चला दो", "एक्जीक्यूट*"],
  },
  delete: {
    kind: "verb",
    en: ["delete", "remove", "erase", "wipe", "uninstall"],
    hinglish: [
      "hata do",
      "hata dena",
      "hatao",
      "mita do",
      "mita dena",
      "mitao",
      "saaf kar*",
      "uda do",
    ],
    hi: ["हटा*", "मिटा*", "डिलीट*", "साफ कर*", "उड़ा*", "अनइंस्टॉल*"],
  },
  install: {
    kind: "verb",
    en: ["install", "download", "upgrade", "update"],
    hinglish: ["install kar*", "download kar*", "update kar*", "upgrade kar*"],
    hi: ["इंस्टॉल*", "इंस्टाल*", "डाउनलोड*", "अपडेट*", "अपग्रेड*"],
  },
  shutdown: {
    kind: "verb",
    en: ["shutdown", "shut down", "restart", "reboot", "power off"],
    hinglish: ["shutdown kar*", "restart kar*", "reboot kar*", "pc band kar*"],
    hi: ["शटडाउन*", "शट डाउन*", "रीस्टार्ट*", "रीबूट*", "पीसी बंद कर*", "कंप्यूटर बंद कर*"],
  },
  send: {
    kind: "verb",
    en: ["send", "forward", "email", "mail", "message"],
    hinglish: ["bhej*", "forward kar*", "mail kar*", "email kar*"],
    hi: ["भेज*", "फॉरवर्ड*", "मेल कर*", "ईमेल कर*"],
  },
  pay: {
    kind: "verb",
    en: ["pay", "buy", "purchase", "order", "subscribe"],
    hinglish: ["kharid*", "payment kar*", "order kar*", "subscribe kar*"],
    hi: ["खरीद*", "भुगतान*", "पेमेंट कर*", "ऑर्डर कर*", "सब्सक्राइब*"],
  },
  search: {
    kind: "verb",
    en: ["search", "look up", "find", "google"],
    hinglish: ["dhundo", "dhoondo", "dhund*", "khojo", "khoj*"],
    hi: ["ढूंढ*", "खोज*", "सर्च कर*"],
  },
  show: {
    kind: "verb",
    en: ["show", "display", "list", "tell me"],
    hinglish: ["dikhao", "dikha do", "batao", "bata do"],
    hi: ["दिखाओ", "दिखा दो", "दिखाइए", "बताओ", "बता दो", "बताइए"],
  },
  check: {
    kind: "verb",
    en: ["check", "inspect", "verify", "scan", "diagnose"],
    hinglish: ["check kar*", "dekho", "jaanch*", "scan kar*", "janch*"],
    hi: ["चेक कर*", "जांच*", "जाँच*", "देखो", "स्कैन कर*"],
  },
  fix: {
    kind: "verb",
    en: ["fix", "repair", "troubleshoot", "resolve"],
    hinglish: ["theek kar*", "thik kar*", "sahi kar*", "fix kar*", "repair kar*"],
    hi: ["ठीक कर*", "सही कर*", "मरम्मत*", "फिक्स कर*", "रिपेयर कर*"],
  },
  explain: {
    kind: "verb",
    en: ["explain", "describe", "walk me through"],
    hinglish: ["samjhao", "samjha do", "samjhaiye", "explain kar*"],
    hi: ["समझाओ", "समझा दो", "समझाइए", "समझा*"],
  },
  create: {
    kind: "verb",
    en: ["create", "make", "build", "write", "generate", "draft"],
    hinglish: ["banao", "bana do", "likho", "likh do", "tayyar kar*"],
    hi: ["बनाओ", "बना दो", "लिखो", "लिख दो", "तैयार कर*"],
  },
  play: {
    kind: "verb",
    en: ["play"],
    hinglish: ["bajao", "baja do", "laga do", "lagao"],
    hi: ["बजाओ", "बजा दो", "लगा दो", "लगाओ"],
  },
  remind: {
    kind: "verb",
    en: ["remind", "alarm"],
    hinglish: ["yaad dila*", "yaad dilao"],
    hi: ["याद दिला*", "रिमाइंड कर*", "रिमाइंडर*"],
  },
  configure: {
    kind: "verb",
    en: ["enable", "disable", "turn on", "turn off", "switch", "change", "set"],
    hinglish: ["on kar*", "off kar*", "badlo", "badal do", "set kar*", "chalu kar*"],
    hi: ["ऑन कर*", "ऑफ कर*", "बदलो", "बदल दो", "सेट कर*", "चालू कर*"],
  },
  use: {
    kind: "verb",
    en: ["use", "select", "assign", "prefer"],
    hinglish: ["use kar*", "istemal kar*", "istamaal kar*", "chuno"],
    hi: ["इस्तेमाल कर*", "उपयोग कर*", "चुनो", "यूज़ कर*", "यूज कर*"],
  },
  call: {
    kind: "verb",
    en: ["call", "phone", "dial", "ring"],
    hinglish: ["call kar*", "call laga*", "phone kar*"],
    hi: ["कॉल कर*", "कॉल लगा*", "फोन कर*", "फोन लगा*"],
  },
  schedule: {
    kind: "verb",
    en: ["schedule", "book a meeting", "set up a meeting"],
    hinglish: ["schedule kar*", "meeting fix kar*", "meeting rakh*", "calendar me"],
    hi: ["शेड्यूल कर*", "मीटिंग तय कर*", "मीटिंग रख*", "कैलेंडर में"],
  },
  note: {
    kind: "verb",
    en: ["note down", "note this", "write down", "jot down"],
    hinglish: ["note kar*", "likh lo", "yaad rakh*"],
    hi: ["नोट कर*", "लिख लो", "याद रख*"],
  },
  question: {
    kind: "lead",
    en: [
      "what",
      "who",
      "when",
      "where",
      "why",
      "how",
      "which",
      "is",
      "are",
      "can",
      "could",
      "does",
      "do",
    ],
    hinglish: [
      "kya",
      "kaun",
      "kab",
      "kahan",
      "kahaan",
      "kyun",
      "kyu",
      "kaise",
      "kitna",
      "kitni",
      "kitne",
      "kaunsa",
      "kaun sa",
    ],
    hi: [
      "क्या",
      "कौन",
      "कब",
      "कहाँ",
      "कहां",
      "क्यों",
      "क्यूँ",
      "कैसे",
      "कितना",
      "कितनी",
      "कितने",
      "कौनसा",
      "कौन सा",
    ],
  },
  pointer: {
    kind: "pointer",
    en: ["it", "that", "this", "those", "them", "the same"],
    hinglish: [
      "usko",
      "isko",
      "unko",
      "uska",
      "iska",
      "uski",
      "iski",
      "uske",
      "iske",
      "usme",
      "isme",
      "wahi",
      "yahi",
      "pehle wala",
      "wo wala",
      "ye wala",
    ],
    hi: [
      "उसको",
      "इसको",
      "उनको",
      "उसका",
      "इसका",
      "उसकी",
      "इसकी",
      "उसके",
      "इसके",
      "उसमें",
      "इसमें",
      "वही",
      "यही",
      "पहले वाला",
      "वो वाला",
      "ये वाला",
    ],
  },
  correction: {
    kind: "correction",
    en: [
      "no i meant",
      "not that",
      "actually",
      "i said",
      "that is wrong",
      "that's wrong",
      "correction",
    ],
    hinglish: [
      "galat",
      "nahi wo nahi",
      "nahi woh nahi",
      "maine kaha tha",
      "maine kaha",
      "ye galat hai",
    ],
    hi: ["गलत", "नहीं वो नहीं", "नहीं वह नहीं", "मैंने कहा था", "मैंने कहा", "ये गलत है", "यह गलत है"],
  },
  then: {
    kind: "connector",
    en: ["and then", "then", "after that", "afterwards", "next,"],
    hinglish: [
      "uske baad",
      "iske baad",
      "aur phir",
      "aur fir",
      "phir",
      "fir",
      "uske bad",
      "baad me",
      "baad mein",
    ],
    hi: ["उसके बाद", "इसके बाद", "और फिर", "फिर", "बाद में", "उसके पश्चात"],
  },
  parallel: {
    kind: "connector",
    en: ["at the same time", "at once", "simultaneously", "in parallel"],
    hinglish: ["ek saath", "ek sath", "saath me", "saath mein", "ek hi samay"],
    hi: ["एक साथ", "साथ में", "साथ-साथ", "एक ही समय"],
  },
  and: {
    kind: "connector",
    en: ["and also", "and", "also", "plus"],
    hinglish: ["aur", "tatha", "sath me bhi"],
    hi: ["और", "तथा"],
  },
} as const satisfies Record<string, LexEntry>;

export type LexGroupId = keyof typeof LEXICON;

/** The groups whose verbs change the PC, send something out or spend money. */
export const CONSEQUENTIAL_GROUPS: readonly LexGroupId[] = [
  "delete",
  "install",
  "run",
  "shutdown",
  "send",
  "pay",
];

/** The groups that name something to be done, in one list (the parity test walks it). */
export const VERB_GROUPS: readonly LexGroupId[] = (Object.keys(LEXICON) as LexGroupId[]).filter(
  (id) => LEXICON[id].kind === "verb",
);

/** Zero-width characters a speech engine or a paste can leave inside a word. */
const ZERO_WIDTH = new RegExp("[\\u200b-\\u200d\\u2060\\ufeff]", "g");

const MARK_OR_LETTER = String.raw`\p{L}\p{M}\p{N}`;

/** NFC, lower case, the nukta dropped and the chandrabindu written as the anusvara: one spelling per word. */
export function lexNormalize(text: string): string {
  return String(text ?? "")
    .normalize("NFC")
    .toLowerCase()
    .replace(/़/g, "")
    .replace(/ँ/g, "ं")
    .replace(ZERO_WIDTH, "");
}

function termSource(term: string): string {
  const stem = term.endsWith("*");
  const core = lexNormalize(stem ? term.slice(0, -1) : term)
    .trim()
    .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    .replace(/\s+/g, "\\s+");
  const left = String.raw`(?<![${MARK_OR_LETTER}])`;
  return stem ? `${left}${core}` : `${left}${core}(?![${MARK_OR_LETTER}])`;
}

const compiled = new Map<string, RegExp>();

function regexFor(group: LexGroupId, scripts: readonly LexScript[]): RegExp {
  const key = `${group}:${scripts.join(",")}`;
  let rx = compiled.get(key);
  if (!rx) {
    const entry: LexEntry = LEXICON[group];
    const terms = scripts.flatMap((script) => entry[script]);
    rx = new RegExp(terms.map(termSource).join("|"), "u");
    compiled.set(key, rx);
  }
  return rx;
}

const letters = new Map<string, string[][]>();

/** The words of each term of a group, as they must stand in the text (`termSource` without its word rule). */
function lettersOf(group: LexGroupId, scripts: readonly LexScript[]): string[][] {
  const key = `${group}:${scripts.join(",")}`;
  let terms = letters.get(key);
  if (!terms) {
    const entry: LexEntry = LEXICON[group];
    terms = scripts
      .flatMap((script) => entry[script])
      .map((term) => lexNormalize(term.replace(/\*$/, "")).trim().split(/\s+/));
    letters.set(key, terms);
  }
  return terms;
}

/**
 * Whether a group names a word of `value` (normalised). The pattern of a group is large and the browser builds it on
 * its first use, again for Hindi letters and again after a quiet while; most groups are not in a line at all, and their
 * letters say so at once.
 */
function holds(group: LexGroupId, scripts: readonly LexScript[], value: string): boolean {
  return (
    lettersOf(group, scripts).some((term) => term.every((word) => value.includes(word))) &&
    regexFor(group, scripts).test(value)
  );
}

const ALL: readonly LexScript[] = ["en", "hinglish", "hi"];
const ROMAN_HI: readonly LexScript[] = ["hinglish", "hi"];

/** True when the text holds a word of this group, in any of the scripts (or only those named). */
export function lexHas(
  group: LexGroupId,
  text: string,
  scripts: readonly LexScript[] = ALL,
): boolean {
  return holds(group, scripts, lexNormalize(text));
}

/** The whole word a group matched: a stem is extended through the letters and marks that follow it. */
export function lexFindWord(
  group: LexGroupId,
  text: string,
  scripts: readonly LexScript[] = ALL,
): string | null {
  const value = lexNormalize(text);
  const hit = holds(group, scripts, value) ? value.match(regexFor(group, scripts)) : null;
  if (!hit || hit.index === undefined) return null;
  const tail = value.slice(hit.index + hit[0].length).match(/^[\p{L}\p{M}\p{N}]*/u)?.[0] ?? "";
  return hit[0] + tail;
}

/** Every verb group the text names. */
export function verbGroupsIn(text: string, scripts: readonly LexScript[] = ALL): LexGroupId[] {
  const value = lexNormalize(text);
  return VERB_GROUPS.filter((group) => holds(group, scripts, value));
}

/** The first consequential group the text names (delete, install, run, shutdown, send, pay), or null. */
export function consequentialGroup(
  text: string,
  scripts: readonly LexScript[] = ALL,
  groups: readonly LexGroupId[] = CONSEQUENTIAL_GROUPS,
): LexGroupId | null {
  const value = lexNormalize(text);
  return groups.find((group) => holds(group, scripts, value)) ?? null;
}

/** The consequential groups a Roman Hindi line can name without a second signal ("chalao" also means "play"). */
export const ROMAN_HI_CONSEQUENTIAL: readonly LexGroupId[] = CONSEQUENTIAL_GROUPS.filter(
  (group) => group !== "run",
);
export const ROMAN_HI_SCRIPTS = ROMAN_HI;

/** The text opens with a question word (kya, कैसे, why): the owner asks about the thing and does not order it. */
export function opensWithQuestion(text: string, scripts: readonly LexScript[] = ALL): boolean {
  const value = lexNormalize(text).replace(/^[\s"'(]+/, "");
  const hit = holds("question", scripts, value) ? value.match(regexFor("question", scripts)) : null;
  return Boolean(hit && hit.index === 0);
}

/** A question: a question lead at the start, or a question mark (ASCII or full-width) at the end. */
export function looksLikeQuestion(text: string, scripts: readonly LexScript[] = ALL): boolean {
  return opensWithQuestion(text, scripts) || /[?？]\s*$/u.test(String(text ?? ""));
}

/** The text points back at something already talked about. */
export function hasPointer(text: string): boolean {
  return lexHas("pointer", text);
}

/** The text corrects the last request. */
export function hasCorrection(text: string): boolean {
  return lexHas("correction", text);
}

/* ------------------------------------------------------------------ script fold */

type Pair = readonly [string, string];
const DATA = lexiconJson as unknown as {
  sureHindi: Pair[];
  sureHindiAdded: Pair[];
  loanwords: Pair[];
};

const toRoman = new Map<string, string>();
for (const [variants, devanagari] of [...DATA.sureHindi, ...DATA.sureHindiAdded]) {
  const roman = variants.split("|")[0];
  if (roman) toRoman.set(lexNormalize(devanagari), roman);
}
for (const [latin, spellings] of DATA.loanwords) {
  for (const spelling of spellings.split("|")) toRoman.set(lexNormalize(spelling), latin);
}

const DEVANAGARI_WORD = /[ऀ-ॿ]+/gu;

/** Devanagari words that the voice tables know become their Roman spelling; any other word stays as it was. */
export function foldScript(text: string): string {
  return lexNormalize(text).replace(DEVANAGARI_WORD, (word) => toRoman.get(word) ?? word);
}

/** The English word a verb group stands for in a router's own vocabulary. */
const CONCEPT_WORD: Partial<Record<LexGroupId, string>> = {
  open: "open",
  close: "close",
  run: "run",
  delete: "delete",
  install: "install",
  shutdown: "shutdown",
  send: "send",
  pay: "buy",
  search: "search",
  show: "show",
  check: "check",
  fix: "fix",
  explain: "explain",
  create: "create",
  play: "play",
  remind: "remind",
  configure: "configure",
  use: "use",
  then: "then",
  parallel: "together",
};

/**
 * What the five routers read. The words stay as they were; the Devanagari words the voice tables know are written
 * in Roman, and a verb or connector said in Hinglish or Devanagari adds its English word at the end ("chrome kholo"
 * adds "open", "फिर" adds "then"). An English prompt is returned unchanged. Running it twice changes nothing.
 */
export function routable(text: string): string {
  const original = String(text ?? "");
  if (!/\P{ASCII}/u.test(original) && !hasRomanHindi(original)) return original;
  const folded = foldScript(original);
  const present = new Set(folded.split(/[^a-z0-9]+/));
  const extra: string[] = [];
  const normal = lexNormalize(original);
  for (const group of Object.keys(CONCEPT_WORD) as LexGroupId[]) {
    const word = CONCEPT_WORD[group];
    if (!word || present.has(word)) continue;
    if (holds(group, ROMAN_HI, normal)) extra.push(word);
  }
  return extra.length ? `${folded} ${extra.join(" ")}` : folded;
}

function hasRomanHindi(text: string): boolean {
  const value = lexNormalize(text);
  return (
    VERB_GROUPS.some((group) => holds(group, ["hinglish"], value)) ||
    lexHas("then", value, ["hinglish"])
  );
}

/* ------------------------------------------------------------------ decomposition */

export type Connector = "start" | "then" | "and" | "parallel" | "list";

export type ConnectedStep = { text: string; connector: Connector };

const LIST_MARK = /(?:^|\s)\d+[.)]\s+|\n\s*(?:[-*•]|\d+[.)])\s+/;

const THEN_TERMS = [...LEXICON.then.en, ...LEXICON.then.hinglish, ...LEXICON.then.hi]
  .sort((a, b) => b.length - a.length)
  .map(termSource)
  .join("|");
const THEN_SPLIT = new RegExp(`\\s*;\\s+|(?:\\s*,)?\\s+(?:${THEN_TERMS})\\s+`, "iu");

/**
 * The one splitter for a request that holds more than one step: a numbered or bulleted list first, then the "then"
 * connectors in English, Hinglish and Devanagari ("report banao, uske baad Rahul ko bhej do", "फिर", "after that").
 * A single clause is one step. The planner and the intent engine both read this and nothing else.
 */
export function splitConnected(text: string): ConnectedStep[] {
  const trimmed = String(text ?? "").trim();
  if (!trimmed) return [];
  if (LIST_MARK.test(trimmed)) {
    const listed = trimmed
      .split(new RegExp(LIST_MARK.source, "g"))
      .map((part) => part.trim())
      .filter(Boolean);
    const body = listed[0]?.endsWith(":") ? listed.slice(1) : listed;
    if (body.length >= 2)
      return body.map((part, index) => ({
        text: part.replace(/\s+/g, " "),
        connector: index === 0 ? "start" : "list",
      }));
  }
  const cleaned = trimmed
    .split(THEN_SPLIT)
    .map((part) =>
      part
        .trim()
        .replace(/^(?:and then|then|next,|and|also|aur|और)\s+/iu, "")
        .trim(),
    )
    .filter((part) => part.length > 2);
  if (cleaned.length >= 2)
    return cleaned.map((part, index) => ({
      text: part,
      connector: index === 0 ? "start" : "then",
    }));
  return [{ text: trimmed, connector: "start" }];
}

/** The text without its "at the same time" marker, so the marker does not stay glued to the last step. */
export function stripParallel(text: string): string {
  return String(text ?? "")
    .replace(
      new RegExp(
        `\\s*${regexFor("parallel", ALL).source.replace(/^\(\?<!\[[^\]]+\]\)/, "")}[\\s,.:-]*`,
        "giu",
      ),
      " ",
    )
    .replace(/\s+/g, " ")
    .trim();
}

/** The text asks for its parts to run together ("ek saath", "at the same time"). */
export function asksTogether(text: string): boolean {
  return lexHas("parallel", text);
}
