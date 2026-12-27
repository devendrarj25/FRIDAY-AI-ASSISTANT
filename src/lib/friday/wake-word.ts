/**
 * FRIDAY · wake-word matching (local, transcript stage).
 *
 * Auto Mode listens locally and stays passive: nothing is dispatched to the
 * brain until FRIDAY's name is actually heard. The previous implementation
 * built a `\bfriday\b` RegExp straight from the preference, which failed on
 * every realistic transcript faster-whisper produces:
 *
 *   · "Friday," / "friday." / "FRIDAY!"   — punctuation glued to the word
 *   · "hey friday" / "okay friday"        — the natural spoken carrier
 *   · "फ्राइडे" / "फ्रायडे"                 — Hindi transcription of the name
 *   · "fridey" / "frday" / "fridy"        — one-character recognition slips (two edits do not wake)
 *   · "fry day" / "फ्राई डे"                — the name split in two tokens by the ear
 *   · `\b` does not fire at all between Devanagari characters in JS
 *
 * Everything here is pure string work on an ALREADY transcribed utterance —
 * no audio leaves the machine, and there is exactly one matcher for the whole
 * app so Auto Mode, the tray and the tests agree on what "heard FRIDAY" means.
 */

import { fixScript, lexiconKey } from "./voice-engine/hinglish-lexicon";

/**
 * Words people put in front of the name that must not become the command: the English ones and the Hindi and
 * Hinglish call words ("suno Friday", "oye Friday", "arey Friday", "ऐ फ्राइडे").
 */
const CARRIERS = new Set([
  "hey",
  "hi",
  "hello",
  "ok",
  "okay",
  "yo",
  "suno",
  "sun",
  "arey",
  "are",
  "arre",
  "oye",
  "oy",
  "ae",
  "अरे",
  "हे",
  // How the Hindi ear writes "hey" and a fast "suno".
  "ही",
  "ह",
  "हैलो",
  "हेलो",
  "सनो",
  "ऐ",
  "सुनो",
  "ओए",
  "ओय",
]);

/**
 * Devanagari (and other) spellings that mean the configured Latin wake word, and the Latin Hinglish spellings an ear
 * writes that are two edits away and would fail the one-slip rule ("fraide", "frayday", "phriday").
 */
const TRANSLITERATIONS: Record<string, string[]> = {
  friday: [
    "फ्राइडे",
    "फ्रायडे",
    "फ्रिडे",
    "फ्रीडे",
    "फ्राईडे",
    "फ्रैडे",
    "फराइडे",
    "fraide",
    "fraidey",
    "fryday",
    "frayday",
    "phriday",
  ],
};

/**
 * The slips of the Hindi ear on the name, measured over seven voices ("फ्रादे", "फ्राडे", "फ्रिदय", "फ्रईद"): फ्र, any
 * vowels, and the "day". No Hindi word is built so; "फ्राइड" (fried) and "फ्री" have no "day" and stay what they are.
 */
const HINDI_SLIPS: Record<string, RegExp> = {
  friday: /^फ्र[ािीेैइईय]*(?:[डद](?:े|ै|ए|्?य|ये)|द)$/u,
};

/** The same slip as two words, heard from two of seven voices: the "day" became a word of its own. */
const HINDI_SPLIT: Record<string, RegExp> = {
  friday: /^फ्र(?:ा|ाय|ाई|ाइ)? (?:नहीं|नई|ने|डे|दे|दी)$/u,
};

/** Only its first half ("फ्रई अभी टाइम क्या …"). None of these is a word: "फ्राई" (fry) and "फ्री" (free) are left out. */
const HINDI_STUB: Record<string, RegExp> = {
  friday: /^फ्र(?:ा|ई|इ|ाइ|ाय|ाए)?$/u,
};

/** Strip punctuation but keep letters/digits in any script (Latin + Devanagari). */
export function normalizeTranscript(text: string): string {
  return String(text || "")
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\s]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Classic Levenshtein, capped — one recognition slip must still wake FRIDAY. */
function distance(a: string, b: string): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > 2) return 3;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const row = [i];
    for (let j = 1; j <= b.length; j += 1) {
      row[j] = Math.min(
        (prev[j] ?? 0) + 1,
        (row[j - 1] ?? 0) + 1,
        (prev[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    prev = row;
  }
  return prev[b.length] ?? 3;
}

/** Does this single token mean the wake word? */
export function isWakeToken(token: string, wakeWord: string): boolean {
  const want = normalizeTranscript(wakeWord) || "friday";
  const got = normalizeTranscript(token);
  if (!got) return false;
  if (got === want) return true;
  // The nukta and the chandrabindu are spelling noise ("फ़्राइडे" is "फ्राइडे"): compare on the lexicon key.
  const gotKey = lexiconKey(got);
  if ((TRANSLITERATIONS[want] ?? []).some((t) => lexiconKey(normalizeTranscript(t)) === gotKey))
    return true;
  if (
    HINDI_SLIPS[want]?.test(
      got
        .normalize("NFD")
        .replace(/\u093c/g, "")
        .normalize("NFC"),
    )
  )
    return true;
  // A five-letter-plus name tolerates exactly one slip ("fridey", "frday").
  if (want.length >= 5 && /^[\p{Script=Latin}]+$/u.test(got) && distance(got, want) <= 1)
    return true;
  return false;
}

export type WakeMatch = {
  /** The wake word really appeared in this utterance. */
  matched: boolean;
  /** What the wake word looked like in the transcript ("Friday," → "friday"). */
  token: string;
  /** Everything after the wake word, carriers removed — may be empty. */
  command: string;
  /** The name opens the utterance (only carriers such as "hey" before it); false mid-sentence or unmatched. */
  leading: boolean;
  /** Human-readable reason, recorded in the voice trace. */
  detail: string;
};

/**
 * Find the wake word anywhere in the utterance and return the command that
 * follows it. Only a *leading* wake word (optionally behind "hey"/"okay")
 * strips text; a name mentioned mid-sentence still wakes FRIDAY but keeps the
 * whole utterance as the command, which is what people actually mean when they
 * say "and FRIDAY, open Chrome".
 */
export function matchWakeWord(text: string, wakeWord = "friday"): WakeMatch {
  const raw = String(text || "").trim();
  const tokens = normalizeTranscript(raw).split(" ").filter(Boolean);
  if (!tokens.length)
    return { matched: false, token: "", command: "", leading: false, detail: "empty transcript" };

  let index = tokens.findIndex((t) => isWakeToken(t, wakeWord));
  // The ear may split the name in two ("fry day", "फ्राई डे"): two neighbours that join into it are the name.
  let width = 1;
  if (index < 0) {
    // At the head of a line only: "फ्रा नहीं अभी टाइम …" is her name and not a word of Hindi.
    const head = tokens.findIndex((t) => !CARRIERS.has(t));
    const name = wakeWord.toLowerCase();
    if (head >= 0 && HINDI_SPLIT[name]?.test(tokens.slice(head, head + 2).join(" "))) {
      index = head;
      width = 2;
    } else if (
      head >= 0 &&
      tokens.length - head > 3 &&
      HINDI_STUB[name]?.test((tokens[head] ?? "").normalize("NFC"))
    )
      index = head;
  }
  if (index < 0) {
    const split = tokens.findIndex(
      (t, i) => i + 1 < tokens.length && isWakeToken(t + (tokens[i + 1] ?? ""), wakeWord),
    );
    if (split >= 0) {
      index = split;
      width = 2;
    }
  }
  if (index < 0)
    return {
      matched: false,
      token: "",
      command: raw,
      leading: false,
      detail: "no wake word in transcript",
    };

  // Only carriers ("hey", "okay") may precede the name for a leading match.
  const leading = tokens.slice(0, index).every((t) => CARRIERS.has(t));
  // "Friday's open notepad" normalises to "friday s open notepad": the lone "s" is the possessive, not a word.
  const after = tokens.slice(index + width);
  if (after[0] === "s") after.shift();
  const rest = after.join(" ").trim();
  const token = tokens.slice(index, index + width).join(" ");
  return {
    matched: true,
    token,
    command: leading ? rest : normalizeTranscript(raw),
    leading,
    detail: leading
      ? `wake word matched "${token}"${rest ? "" : " (name only)"}`
      : `wake word matched "${token}" mid-sentence`,
  };
}

/** "stop" / "ruko" / "रुक जाओ" / "cancel" — an interruption, never a task to execute. */
const STOP =
  /^(?:friday[\s,]*)?(stop|stop it|cancel|quiet|shut up|enough|be quiet|nevermind|never mind|wait|hold on|ruko|ruk jao|ruk ja|bas|chup|बस|रुक|रुको|रुक जाओ|चुप)$/i;

/** Words around a stop that do not change it: "please stop", "ok stop", "nahi ruko", "ruko yaar". */
const STOP_FILLER = new Set(
  "friday please plz ok okay hey achha accha haan han ji yaar now ab abhi nahi no bhai फ्राइडे कृपया प्लीज अब अभी नहीं जी".split(
    " ",
  ),
);

/**
 * The whole phrase must be one of these, so "stop the music", "stop recording" and "the bus stop" stay requests.
 * Hindi, Hinglish and English; each one ends her speech only, never a task (`classifyVoiceControl` names a task).
 */
const STOP_PHRASES = new Set(
  [
    "stop it",
    "stop talking",
    "stop speaking",
    "stop reading",
    "stop right there",
    "stop there",
    "stop stop",
    "cancel that",
    "cancel it",
    "enough now",
    "that s enough",
    "that is enough",
    "wait a second",
    "wait a minute",
    "hold it",
    "hold up",
    "pause",
    "ruko zara",
    "zara ruko",
    "thoda ruko",
    "ruk",
    "rukiye",
    "ruk jaiye",
    "ek minute",
    "ek second",
    "ek sec",
    "bas karo",
    "bas kar do",
    "bas kar",
    "bas itna",
    "bas bas",
    "chup raho",
    "chup ho jao",
    "chup kar",
    "chup karo",
    "band karo",
    "band kar do",
    "mat bolo",
    "mat bol",
    "बस करो",
    "बस कर दो",
    "रुकिए",
    "ठहरो",
    "थोड़ा रुको",
    "एक मिनट",
    "चुप हो जाओ",
    "चुप रहो",
    "बंद करो",
    "बंद कर दो",
  ].map((p) => p.normalize("NFC")),
);

/** The short words that always stop her, named or not: "stop", "ruko", "bas", "wait". */
export function isPlainStop(text: string): boolean {
  return STOP.test(normalizeTranscript(text));
}

export function isStopCommand(text: string): boolean {
  const norm = normalizeTranscript(text);
  if (STOP.test(norm)) return true;
  const tokens = norm.split(" ").filter(Boolean);
  let from = 0;
  let to = tokens.length;
  while (from < to && STOP_FILLER.has(tokens[from] ?? "")) from += 1;
  while (to > from && STOP_FILLER.has(tokens[to - 1] ?? "")) to -= 1;
  const isStop = (words: string[]) => {
    const said = words.join(" ").normalize("NFC");
    return said.length > 0 && (STOP.test(said) || STOP_PHRASES.has(said));
  };
  const core = tokens.slice(from, to);
  // "Bas, chup ho jao", "stop, enough": two stops one after the other are one stop, not a request.
  return (
    isStop(core) ||
    core.some((_, at) => at > 0 && isStop(core.slice(0, at)) && isStop(core.slice(at)))
  );
}

/**
 * True when the recognised text is FRIDAY's own TTS coming back through the
 * microphone. Caller must also check that she was recently speaking.
 */
export function isSelfEchoTranscript(
  heard: string,
  spoken: string,
  options: { speaking?: boolean } = {},
): boolean {
  if (echoOf(normalizeTranscript(heard), normalizeTranscript(spoken), options)) return true;
  // Her line in one script and the ear's in the other ("main madad kar sakti hoon" / "मैं मदद कर सकती हूँ") share no
  // letters: put both on the lexicon's script and key, then compare again.
  const h = scriptKeyed(heard);
  const s = scriptKeyed(spoken);
  if (h !== "" && s !== "" && echoOf(h, s, options)) return true;
  return options.speaking === true && soundsLikePartOf(heard, spoken);
}

const OUTLINE: ReadonlyArray<readonly [RegExp, string]> = [
  [/ph|फ/g, "f"],
  [/ch+|sh|[चछशषस]/g, "s"],
  [/[bp]h?|[पबभ]/g, "p"],
  [/[td]h?|[टठडढतथद]|ध/g, "t"],
  [/[kgqcx]h?|[कखगघ]/g, "k"],
  [/[jz]h?|[जझ]/g, "j"],
  [/[wv]|व/g, "v"],
  [/n|न|ण|ं|ँ/g, "n"],
  [/म/g, "m"],
  [/र/g, "r"],
  [/ल/g, "l"],
  [/ह/g, "h"],
];

/** The consonants of a line in both scripts alike, without the breaks between words ("Har raat woh" → "hrtvh"). */
function outline(text: string): string {
  let out = normalizeTranscript(text)
    .normalize("NFD")
    .replace(/\u093c/g, "");
  for (const [from, to] of OUTLINE) out = out.replace(from, to);
  return out.replace(/[^fsptkjvnmrlh]/g, "").replace(/(.)\1+/g, "$1");
}

/**
 * Her own voice out of the loudspeaker is soft and dull, and the ear writes it down wrong: "हर रात वह छत पर जाती" came back
 * as "Harat" and as "हा रात वह छत आरो जाती", and she stopped to answer it. The consonants survive. Asked only while she
 * speaks, of three consonants or more; a short piece has to stand in her line exactly, a longer one nearly.
 */
function soundsLikePartOf(heard: string, spoken: string): boolean {
  // "Stop" has the consonants of "chhat par": a stop is his, whatever she is saying.
  if (isStopCommand(heard)) return false;
  const h = outline(heard);
  const s = outline(spoken);
  if (h.length < 3 || s.length < h.length) return false;
  if (s.includes(h)) return true;
  if (h.length < 7) return false;
  // The fewest slips with which the piece stands anywhere in her line.
  let row = new Array<number>(s.length + 1).fill(0);
  for (let i = 1; i <= h.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= s.length; j += 1)
      next[j] = Math.min(
        (row[j] ?? 0) + 1,
        (next[j - 1] ?? 0) + 1,
        (row[j - 1] ?? 0) + (h[i - 1] === s[j - 1] ? 0 : 1),
      );
    row = next;
  }
  return Math.min(...row) <= Math.floor(h.length / 4);
}

/** Lower case words on the one script policy and the lexicon key, so the two scripts of a word compare equal. */
function scriptKeyed(text: string): string {
  return normalizeTranscript(fixScript(String(text || "")))
    .split(" ")
    .filter(Boolean)
    .map(lexiconKey)
    .join(" ");
}

function echoOf(h: string, s: string, options: { speaking?: boolean }): boolean {
  if (!h || !s || h.length < 3) return false;
  // After she has finished (only the tail of the room's sound is left), a few words that sit inside what she said
  // are far more likely the owner answering her ("open it" after "Do you want me to open it now?") than an echo.
  // Only her last words count as an echo then. While she is speaking, any part of her sentence can come back.
  const tail = options.speaking === false;
  if (tail && h.split(" ").length <= 4) return s.endsWith(h);
  if (s.includes(h)) return true;
  const prefix = s.slice(0, Math.min(s.length, Math.max(24, h.length)));
  if (prefix.length >= 8 && h.includes(prefix)) return true;
  const heardTokens = h.split(" ").filter((word) => word.length > 2);
  const spokenTokens = new Set(s.split(" ").filter((word) => word.length > 2));
  if (heardTokens.length < 2 || spokenTokens.size < 2) return false;
  let hit = 0;
  for (const word of heardTokens) if (spokenTokens.has(word)) hit += 1;
  return hit / heardTokens.length >= 0.75;
}
