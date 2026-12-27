/**
 * FRIDAY · heard-turn hints for the Brain: the small, pure rules behind two things only.
 *
 *  1. Which language and letters the reply uses (`replyScript`): Hinglish first, English for English, and the letters
 *     the surface needs (a voice reads Hindi from Devanagari, the owner reads it in Roman).
 *  2. A short clarifying question, instead of acting, when the ear was not sure what it heard.
 *
 * The hints are metadata about the words, never part of them, and they carry no authority: nothing here can
 * approve, confirm, unlock or widen anything, and the only effect of a hint is to say less or ask once. Only the
 * six fields below are ever read; any other property on the object the caller hands in is ignored, so a richer
 * turn record can be passed as it is and the rest never travels. Nothing here reads a store, a clock or the window.
 */

/** Below this ear confidence (0 to 1) a heard line is not acted on: the owner is asked once. Tunable. */
export const TURN_CONFIDENCE_FLOOR = 0.45;

/** A clipped line (cut at the length cap) may have lost words, so it needs this much more certainty. */
export const CLIPPED_FLOOR_BONUS = 0.1;

/** Beyond this share of the minority script the line is a real mix and is answered in Hinglish. */
export const MIX_REPLY_SHARE = 0.15;

/** After one clarifying question the next turn is taken as heard, so the owner is never asked twice in a row. */
export const CLARIFY_WINDOW_MS = 30_000;

const HEARD_ECHO_CHARS = 80;

export type TurnHintLang = "hi" | "en" | "hi-en" | "";

/** The six fields the Brain accepts. Every one is optional input metadata. */
export type TurnHints = {
  lang: TurnHintLang;
  mix: number;
  confidence: number | null;
  eager: boolean;
  clipped: boolean;
  /**
   * True when a Hindi or Hinglish line was heard in Roman letters ("aaj mausam kaisa hai"). The script mix of
   * such a line is 0, so without this flag it would read as plain English. Optional for callers; `cleanTurnHints`
   * always sets it.
   */
  romanised?: boolean;
};

const LANGS: readonly TurnHintLang[] = ["hi", "en", "hi-en", ""];

/** Copy the six known fields out of whatever came in, with safe types. Anything else is dropped. */
export function cleanTurnHints(raw: unknown): TurnHints | null {
  if (!raw || typeof raw !== "object") return null;
  const source = raw as Record<string, unknown>;
  const lang = LANGS.includes(source["lang"] as TurnHintLang)
    ? (source["lang"] as TurnHintLang)
    : "";
  const mixValue = source["mix"];
  const mix =
    typeof mixValue === "number" && Number.isFinite(mixValue)
      ? Math.max(0, Math.min(1, mixValue))
      : 0;
  const confidenceValue = source["confidence"];
  const confidence =
    typeof confidenceValue === "number" && Number.isFinite(confidenceValue)
      ? Math.max(0, Math.min(1, confidenceValue))
      : null;
  return {
    lang,
    mix,
    confidence,
    eager: source["eager"] === true,
    clipped: source["clipped"] === true,
    romanised: source["romanised"] === true,
  };
}

/** Where the answer goes: `voice` is read by a voice that speaks Hindi from Devanagari, `chat` is read on the screen. */
export type ReplySurface = "voice" | "chat";
/** Settings, reply language. `follow-user` answers in the language he used. */
export type ReplyPin = "follow-user" | "english" | "hindi" | "hinglish";
export type ReplyLanguageName = "english" | "hindi" | "hinglish";
/**
 * The letters of the answer: `latin` everything in Latin letters (English, and Hinglish the way he types it), `mixed`
 * Hindi words in Devanagari and English words in Latin, `devanagari` Hindi in Devanagari on the screen.
 */
export type ReplyLetters = "latin" | "mixed" | "devanagari";

/** How the line that names the language of one answer opens (kernel/router.py `_TURN_LANGUAGE` reads it too). */
export const TURN_LANGUAGE = "Reply language for this turn:";

/**
 * The one line for each answer, with a sample, because a small model follows a sample better than a rule. The smallest
 * one also repeats it word for word (Qwen 3.5 2B, 2026-12-27), so a sample never says that something was done.
 */
const SCRIPT_LINE: Record<string, string> = {
  "hinglish/latin":
    'Reply in Hinglish written only in Latin letters, the way he types, e.g. "Haan, ye idea mujhe pasand aaya." Never use Devanagari letters.',
  "hinglish/mixed":
    'Speak natural Hinglish: Hindi words in Devanagari, English words in Latin letters, e.g. "हाँ, ये idea मुझे पसंद आया।" Never write Hindi words in Latin letters.',
  "hindi/devanagari":
    "Reply in Hindi written in Devanagari; names, technical terms and code stay in Latin letters.",
  "hindi/mixed": "Speak Hindi in Devanagari; names and technical terms stay in Latin letters.",
  "english/latin": "Reply in simple Indian English.",
};

/**
 * The short form for one turn. The spoken one carries a sample of its own: Gemma 4 E4B, which speaks on small cards,
 * wrote no Hindi word in Devanagari on the rule alone and some with it (a few answers, our own test, 2026-12-27). What
 * still comes in Latin letters is put into Devanagari before it is spoken (kernel/tts_frontend.py).
 */
const TURN_LINE: Record<string, string> = {
  "hinglish/latin": "Hinglish, only in Latin letters (no Devanagari).",
  "hinglish/mixed":
    'Hinglish, Hindi words in Devanagari, English words in Latin letters, e.g. "अरे, tension मत लो!"',
  "hindi/devanagari": "Hindi in Devanagari.",
  "hindi/mixed": "Hindi in Devanagari.",
  "english/latin": "English.",
};

/**
 * The ONE rule for the language and the letters of an answer, for every prompt builder (Hinglish first):
 *
 *   he used            chat                      voice (the caption shows it in Roman, roman-caption.ts)
 *   Roman Hinglish     Roman Hinglish            Hindi in Devanagari, English in Latin
 *   Devanagari, mixed  Roman Hinglish            the same
 *   English            English                   English
 *
 * A reply language pinned in Settings wins over what one line sounded like, and pinned Hindi is the one way to
 * Devanagari on the screen. `lang` "" (nothing usable was heard) gives null: the standing rule of the prompt holds.
 */
export function replyScript(
  surface: ReplySurface,
  lang: TurnHintLang,
  pin: ReplyPin = "follow-user",
): { language: ReplyLanguageName; letters: ReplyLetters; line: string; turnLine: string } | null {
  const language: ReplyLanguageName | null =
    pin !== "follow-user"
      ? pin
      : lang === "en"
        ? "english"
        : lang === "hi" || lang === "hi-en"
          ? "hinglish"
          : null;
  if (!language) return null;
  const letters: ReplyLetters =
    language === "english"
      ? "latin"
      : surface === "voice"
        ? "mixed"
        : language === "hindi"
          ? "devanagari"
          : "latin";
  const key = `${language}/${letters}`;
  return { language, letters, line: SCRIPT_LINE[key]!, turnLine: TURN_LINE[key]! };
}

/** The words that ask for Devanagari itself, or for a translation: then the answer keeps the letters the model chose. */
const ASKS_FOR_LETTERS =
  /devana?gari|देवनागरी|(?<![a-z])(?:shuddh?|pure)\s+hindi|(?<![a-z])hindi\s+(?:me|mein|main|script|letters|font)(?![a-z])|(?<![a-z])in\s+hindi(?![a-z])|(?:हिंदी|हिन्दी)\s+में|translat|anuva+d|अनुवाद|matlab\s+hindi/i;

/** True when a typed line asks for Hindi letters or a translation, so nothing may be turned into Roman for it. */
export function asksForDevanagari(line: string): boolean {
  return ASKS_FOR_LETTERS.test(String(line ?? ""));
}

/**
 * The reply-language line for this turn, or "" when the hints say nothing usable or the owner pinned a reply
 * language in Settings (the standing language rule of the prompt already says it).
 */
export function replyLanguageLine(
  hints: (Pick<TurnHints, "lang"> & Partial<TurnHints>) | null,
  pinned: boolean,
  surface: ReplySurface = "voice",
): string {
  if (!hints || pinned) return "";
  // An English line with one Hindi word in it is an English line, and the other way round. A Roman Hinglish line has no
  // Devanagari, so its script mix is 0 although it is Hindi: the ear says so with `romanised`.
  if (
    hints.lang === "hi-en" &&
    hints.mix !== undefined &&
    hints.mix < MIX_REPLY_SHARE &&
    !(hints.romanised === true && hints.mix === 0)
  )
    return `${TURN_LANGUAGE} he spoke mostly one language with a few words of the other. Answer in that main language: ${TURN_LINE["english/latin"]!.replace(".", "")}, or ${replyScript(surface, "hi")!.turnLine}`;
  const script = replyScript(surface, hints.lang);
  return script ? `${TURN_LANGUAGE} ${script.turnLine}` : "";
}

/** True when the ear was not sure enough for this line to be acted on. An unknown confidence never blocks. */
export function needsClarification(
  hints: TurnHints | null,
  floor: number = TURN_CONFIDENCE_FLOOR,
): boolean {
  if (!hints || hints.confidence === null) return false;
  const bar = hints.clipped ? Math.min(1, floor + CLIPPED_FLOOR_BONUS) : floor;
  return hints.confidence < bar;
}

/** A run of four or more digits (spaces or dashes between them allowed): a PIN, code or number, never echoed. */
const DIGIT_RUN = /\d(?:[\s-]?\d){3,}/;

/**
 * One short question in the owner's language: what was heard, and a request to say it again. The line is
 * spoken aloud, so `echo: false` (the caller found it sensitive) or a digit run leaves the quote out.
 */
export function clarificationLine(
  hints: TurnHints | null,
  heard: string,
  options: { echo?: boolean } = {},
): string {
  const trimmed = String(heard ?? "")
    .replace(/\s+/g, " ")
    .trim();
  const quote = options.echo !== false && !DIGIT_RUN.test(trimmed);
  const echo = !quote
    ? ""
    : trimmed.length > HEARD_ECHO_CHARS
      ? `${trimmed.slice(0, HEARD_ECHO_CHARS).trimEnd()}…`
      : trimmed;
  const hindi = hints?.lang === "hi" || hints?.lang === "hi-en";
  if (hindi) {
    return echo
      ? `मुझे ठीक से सुनाई नहीं दिया। क्या आपने कहा: “${echo}”? कृपया एक बार फिर बताइए।`
      : "मुझे ठीक से सुनाई नहीं दिया। कृपया एक बार फिर बताइए।";
  }
  return echo
    ? `I didn't catch that clearly. Did you say “${echo}”? Please say it once more.`
    : "I didn't catch that clearly. Please say it once more.";
}
