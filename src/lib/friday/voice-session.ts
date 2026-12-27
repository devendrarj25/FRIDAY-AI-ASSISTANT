/**
 * Voice session policy for the one Auto Mode loop.
 *
 * The microphone, speech recognition, and spoken replies run only while Auto
 * (voice) mode is on. Manual and chat never open the mic and never speak.
 * Auto mode is the hands-free conversation: a real utterance is a turn. The
 * stored hands-free flag still starts false; when the owner has turned that
 * control off, the wake word is required again. This module does not approve
 * execution.
 */

import { endsInOpenDot } from "./voice-engine/language-segmenter";
import { canonicalise } from "./voice-engine/script-policy";
import { isBackchannel } from "./voice-engine/interruption-controller";
import {
  SHORT_TURN_WORDS,
  detectTurnLanguage,
  labelLanguages,
} from "./voice-engine/hinglish-lexicon";
import { socialLine } from "./conversation-style";
import { transcriptDoubtful, type HeardQuality } from "./asr-bias";
import { isConsequential } from "./brain/action-risk";
import { isRoutineSandboxCommand, extractSandboxRun } from "./sandbox-command";
import { extractTerminalRun } from "./terminal-command";
import type { ApprovalLevel } from "./self/autonomy";

export type VoiceSurface = "auto" | "manual";

/** True only when Auto mode may capture the microphone. */
export function microphoneAllowed(mode: VoiceSurface, paused: boolean): boolean {
  return mode === "auto" && !paused;
}

/** True only when Auto mode may speak a reply. Output mute is a separate switch. */
export function spokenReplyAllowed(mode: VoiceSurface, muted: boolean): boolean {
  return mode === "auto" && !muted;
}

/**
 * "Sunao": why an answer cannot be read aloud now, or "" when it can. The one way she speaks outside Auto, and only
 * because the owner pressed the button on that answer: `pressed` is true nowhere else. Mute belongs to the Auto session
 * (it closes the microphone too), so it holds there; in Chat no microphone is open and the press itself is the wish.
 */
export function readAloudBlocked(input: {
  pressed: boolean;
  mode: VoiceSurface;
  muted: boolean;
  stopped: boolean;
  text: string;
}): string {
  if (!input.pressed) return "She reads an answer only when you press Sunao.";
  if (input.stopped) return "Stop everything is on. Turn it off to hear her.";
  if (input.mode === "auto" && input.muted) return "Voice is muted. Unmute to hear this answer.";
  if (!input.text.trim()) return "Nothing here can be read aloud.";
  return "";
}

/** A list item, a heading or a table row: it is a sentence of its own when it is read. */
const OWN_LINE = /^\s*(?:[-*•]\s|\d+[.)]\s|#{1,6}\s|\|)/;
/** `---` between two parts, and the line of dashes under a table's head: nothing to say. */
const RULE_LINE = /^\s*(?:\|?[\s:|]*-{2,}[\s:|-]*|(?:[*_]\s*){3,})$/;

/**
 * A written answer as it is read aloud: every list item, heading and table row ends like a sentence, so a list is not
 * read as one long breath, and the cells of a row come one after another. Code is left out.
 */
export function readingLines(answer: string): string {
  const lines = answer
    .replace(/```[\s\S]*?(?:```|$)/g, "\n\n")
    .split("\n")
    .filter((line) => !RULE_LINE.test(line));
  return lines
    .map((line, at) => {
      const row = /^\s*\|/.test(line);
      const said = row
        ? line
            .split("|")
            .map((cell) => cell.trim())
            .filter(Boolean)
            .join(", ")
        : line.trimEnd();
      if (!said || /[.!?।…:;,][*_)"'”’]*$/u.test(said)) return said;
      const next = lines[at + 1];
      const ends = OWN_LINE.test(line) || next === undefined || !next.trim() || OWN_LINE.test(next);
      return ends ? `${said}.` : said;
    })
    .join("\n");
}

/**
 * Whether a transcript is a turn.
 * A stop word is always taken in an open Auto session so "stop" cuts playback.
 * Otherwise a wake match, an open attention window, or a real sentence counts.
 * `wakeWordRequired` is set only when the owner saved Hands-free off.
 */
export function acceptsVoiceTurn(input: {
  mode: VoiceSurface;
  paused: boolean;
  wakeMatched: boolean;
  awake: boolean;
  handsFree: boolean;
  wakeWordRequired: boolean;
  words: number;
  stop: boolean;
}): boolean {
  if (!microphoneAllowed(input.mode, input.paused)) return false;
  if (input.stop) return true;
  if (input.wakeMatched || input.awake) return true;
  if (input.wakeWordRequired && !input.handsFree) return false;
  return input.words >= 2;
}

/**
 * The end-of-turn model is asked after this much quiet, not after the whole closing pause, so its answer is
 * ready by the time the pause is up (a persistent session answers in about a tenth of a second).
 */
export const TURN_SCORE_ASK_MS = 240;
/** A model-confirmed end closes the turn at this much quiet instead of the longer closing pause. */
export const CONFIRMED_END_MS = 280;
/** The model must be at least this sure the turn is over before the closing pause is shortened. */
export const TURN_CONFIRM_PROBABILITY = 0.6;

/**
 * Trailing silence before an utterance is closed.
 * The open conversation ends a pause sooner. Waiting for the wake word waits
 * longer so a name is not cut off. A transcript that still looks mid-thought
 * waits longer, and that wait is capped so a bad partial cannot hold the mic.
 */
export function endpointSilenceMs(
  conversationOpen: boolean,
  transcript = "",
  turnProbability: number | null = null,
): number {
  const base = conversationOpen ? 420 : 700;
  const textWait = utteranceIncomplete(transcript) ? Math.min(1600, base + 780) : base;
  // A low semantic score may wait longer. It never cuts a pause the text already asked for.
  if (
    typeof turnProbability === "number" &&
    Number.isFinite(turnProbability) &&
    turnProbability < 0.5
  ) {
    return Math.min(1600, Math.max(textWait, base + 780));
  }
  return textWait;
}

/**
 * Lower other apps only while FRIDAY is speaking, and never during quiet hours.
 * Quiet hours already reduce FRIDAY's own volume.
 */
export function shouldDuck(input: {
  enabled: boolean;
  speaking: boolean;
  quiet: boolean;
}): boolean {
  return input.enabled === true && input.speaking === true && input.quiet !== true;
}

/** Whose voice a turn was: the owner's, somebody else's, FRIDAY's own (her echo), or not to be told. */
export type SpeakerVerdict = "owner" | "other" | "herself" | "unsure";

/**
 * Extra speaker signal. A missing voiceprint does not block ordinary speech,
 * and this result never approves an action.
 */
export function speakerDecision(input: {
  /** Null when no voice is saved or recognition is off. */
  verdict: SpeakerVerdict | null;
  enrolled: boolean;
  sensitive: boolean;
  /** The clip held too little speech to judge ("haan"): then it passes to the ordinary confirmation, as without a profile. */
  tooShort?: boolean;
  /**
   * The utterance's audio was never scored although a voice is saved (a text-only recogniser, such as the
   * Sarvam final text, made it). It cannot be told apart from anyone, so sensitive work is not accepted from it.
   */
  unverified?: boolean;
}): { allow: boolean; execute: false; reason: string } {
  if (!input.sensitive) return { allow: true, execute: false, reason: "ordinary" };
  if (input.unverified && input.enrolled) {
    return { allow: false, execute: false, reason: "speaker-unverified" };
  }
  if (!input.enrolled || !input.verdict)
    return { allow: true, execute: false, reason: "no-voiceprint" };
  if (input.verdict === "owner") return { allow: true, execute: false, reason: "speaker-match" };
  if (input.verdict !== "unsure")
    return { allow: false, execute: false, reason: "speaker-mismatch" };
  return input.tooShort
    ? { allow: true, execute: false, reason: "too-short-to-tell" }
    : { allow: false, execute: false, reason: "speaker-unsure" };
}

/** Cosine similarity of two embeddings. A missing or empty vector is not a match. */
export function speakerSimilarity(left: number[] | null, right: number[] | null): number | null {
  if (!left || !right || left.length === 0 || left.length !== right.length) return null;
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  for (let i = 0; i < left.length; i += 1) {
    const a = left[i] ?? 0;
    const b = right[i] ?? 0;
    dot += a * b;
    leftNorm += a * a;
    rightNorm += b * b;
  }
  if (leftNorm === 0 || rightNorm === 0) return null;
  return dot / Math.sqrt(leftNorm * rightNorm);
}

/** Continuation words in English and Hindi/Hinglish. A finished command is not one of these. */
const CONTINUATION =
  /(?:\b(?:and|or|but|so|because|if|when|with|the|a|an|uh|um|aur|lekin|kyunki|ki|ke|ya|matlab|toh|to|par|phir)\s*)$/i;

/** Devanagari has no ASCII word boundary, so the same pause words are matched on their own. */
const DEVANAGARI_CONTINUATION = /(?:और|लेकिन|क्योंकि|कि|तो|फिर|या|मतलब|पर)\s*$/u;

/** True when the partial should not be treated as the end of the owner's turn. */
export function utteranceIncomplete(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (/[.!?।]$/.test(trimmed)) return false;
  if (/[,:;\-—]$/.test(trimmed)) return true;
  return CONTINUATION.test(trimmed) || DEVANAGARI_CONTINUATION.test(trimmed);
}

/**
 * A second copy of the same finalized transcript inside this window is not a
 * new turn. A later repeat, or a different line, still is.
 */
export function duplicateFinalUtterance(
  previous: string,
  next: string,
  elapsedMs: number,
  windowMs = 2500,
): boolean {
  const prior = previous.trim();
  const heard = next.trim();
  if (!prior || !heard || elapsedMs < 0) return false;
  return prior === heard && elapsedMs < windowMs;
}

/**
 * When a live answer shrinks, the spoken cursor restarts on the replacement.
 * A longer answer keeps the characters already handed to speech.
 */
/** The words only: spaces and markdown marks do not make two versions of a text different. */
const squash = (text: string) => text.replace(/[\s*_`#>~-]+/g, "");

export function nextSpokenCursor(
  voicedChars: number,
  nextLength: number,
  /** What was already spoken and the text as it is now. When the spoken part is no longer its start, it was rewritten. */
  spoken?: { prefix: string; text: string },
): { cursor: number; rewritten: boolean } {
  if (nextLength < voicedChars) return { cursor: 0, rewritten: true };
  if (spoken && voicedChars > 0 && !squash(spoken.text).startsWith(squash(spoken.prefix)))
    return { cursor: 0, rewritten: true };
  return { cursor: voicedChars, rewritten: false };
}

/** Which scripts are in a transcript. Used to keep Hinglish as mixed, not as one forced language. */
export function speechScripts(text: string): "english" | "hindi" | "hinglish" | "empty" {
  const devanagari = /\p{Script=Devanagari}/u.test(text);
  const latin = /\p{Script=Latin}/u.test(text);
  if (devanagari && latin) return "hinglish";
  if (devanagari) return "hindi";
  if (latin) return "english";
  return "empty";
}

/** Same-name double fires inside this window are dropped. A real command is not. */
export const WAKE_COOLDOWN_MS = 1200;

export function wakeOnCooldown(
  now: number,
  lastAcceptAt: number,
  cooldownMs = WAKE_COOLDOWN_MS,
): boolean {
  return lastAcceptAt > 0 && now - lastAcceptAt < cooldownMs;
}

/**
 * The one table of spoken answers to "should I go ahead?", in Latin, Hinglish and Devanagari. A yes is an allowlist:
 * the whole answer, once the fillers are gone, is one or more `yes` phrases and at most four words. Anything else is
 * never a yes. A no is any `no` phrase anywhere in the answer, so a no always beats a yes ("okay cancel that",
 * "haan nahi", "no, I mean yes"). An `unclear` phrase is the whole answer only ("no problem", "why not"): it re-asks.
 * Every other line is unclear: a later or a maybe that names no stop word, laughter, a question, a name, a number.
 */
export const CONFIRM_WORDS = {
  yes: [
    "yes",
    "yeah",
    "yea",
    "yep",
    "yup",
    "ok",
    "okay",
    "okey",
    "sure",
    "go ahead",
    "do it",
    "confirm",
    "confirmed",
    "proceed",
    "of course",
    "absolutely",
    "haan",
    "han",
    "haa",
    "ha",
    "haanji",
    "hanji",
    "ji haan",
    "ji han",
    "theek hai",
    "thik hai",
    "theek he",
    "thik he",
    "kar do",
    "kar de",
    "kar dijiye",
    "haan karo",
    "bilkul",
    "zaroor",
    "zarur",
    "jaroor",
    "jarur",
    "हाँ",
    "हां",
    "जी हाँ",
    "हाँ जी",
    "हाँ करो",
    "ठीक है",
    "कर दो",
    "कर दें",
    "कर दीजिए",
    "बिल्कुल",
    "बिलकुल",
    "ज़रूर",
    "ओके",
    "यस",
  ],
  no: [
    "no",
    "not",
    "nope",
    "nah",
    "never",
    "cancel",
    "stop",
    "abort",
    "reject",
    "don't",
    "dont",
    "do not",
    "nahi",
    "nahin",
    "nhi",
    "nai",
    "nako",
    "na karo",
    "na kar",
    "naa karo",
    "naa kar",
    "mat",
    "matt",
    "mana",
    "ruk",
    "ruko",
    "rukiye",
    "rukk",
    "ruk jao",
    "rok",
    "roko",
    "rok do",
    "tham",
    "thamo",
    "thehro",
    "thahro",
    "theher",
    "rehne do",
    "rahne do",
    "rehne de",
    "rahne de",
    "chhod do",
    "chod do",
    "chhodo",
    "chodo",
    "chhod",
    "jane do",
    "jaane do",
    "wait",
    "hold",
    "hold on",
    "hold off",
    "pause",
    "skip",
    "enough",
    "nevermind",
    "never mind",
    "leave it",
    "forget it",
    "later",
    "tomorrow",
    "band",
    "bandh",
    "bas",
    "baad",
    "baadme",
    "badme",
    "baad mein",
    "baad me",
    "kal",
    "नहीं",
    "नही",
    "नहि",
    "ना करो",
    "ना कर",
    "मत",
    "मना",
    "रुको",
    "रुकिए",
    "रुक",
    "रोको",
    "रोक",
    "ठहरो",
    "ठहरिए",
    "थमो",
    "थम",
    "बंद",
    "बन्द",
    "बस",
    "बाद",
    "कल",
    "रहने दो",
    "रहने दे",
    "रहने दें",
    "छोड़",
    "छोड़ो",
    "छोड़िए",
    "छोड़ दो",
    "जाने दो",
    "कैंसल",
    "रद्द",
    "स्टॉप",
    "पॉज़",
    "स्किप",
    "होल्ड",
  ],
  /** Whole answers that hold a no or a yes word but are neither: they re-ask. */
  unclear: ["no problem", "no worries", "why not", "not bad", "no doubt", "koi baat nahi"],
  /** Words that carry no answer: politeness, address, hesitation and a pointer to the thing asked about. */
  fillers: [
    "please",
    "pls",
    "plz",
    "kripya",
    "ji",
    "jee",
    "bhai",
    "bhaiya",
    "yaar",
    "sir",
    "friday",
    "so",
    "well",
    "um",
    "umm",
    "uh",
    "uhh",
    "hmm",
    "hm",
    "mm",
    "mmm",
    "er",
    "erm",
    "isko",
    "ise",
    "ye",
    "yeh",
    "जी",
    "भाई",
    "यार",
    "प्लीज़",
    "कृपया",
    "फ्राइडे",
    "इसको",
    "इसे",
    "ये",
    "यह",
  ],
} as const;

/** A yes answer is at most this many words once the fillers are gone. */
export const CONFIRM_YES_MAX_WORDS = 4;

/**
 * One spelling for matching: the code-mix canonical form, lower case, no punctuation, and the Devanagari marks that
 * speech recognisers write either way folded (chandrabindu to anusvara, no nukta), so "हाँ" and "हां" are one word.
 * Vowel signs stay: dropping them would turn "नहीं" into "न ह".
 */
export function confirmAnswerKey(text: string): string {
  return canonicalise(String(text ?? ""))
    .text.toLowerCase()
    .replace(/ँ/g, "ं")
    .replace(/़/g, "")
    .replace(/[^\p{L}\p{M}\p{N}'\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const keyList = (list: readonly string[]) =>
  [...new Set(list.map(confirmAnswerKey))].filter(Boolean);
const YES_PHRASES = keyList(CONFIRM_WORDS.yes).map((p) => p.split(" "));
const UNCLEAR_PHRASES = new Set(keyList(CONFIRM_WORDS.unclear));
const FILLERS = new Set(keyList(CONFIRM_WORDS.fillers));
/** A no phrase anywhere; a letter, a vowel sign, a digit or an apostrophe on either side makes it another word. */
const NO_PHRASE = new RegExp(
  `(?<![\\p{L}\\p{M}\\p{N}'])(?:${keyList(CONFIRM_WORDS.no)
    .sort((a, b) => b.length - a.length)
    .map((p) => p.replace(/ /g, "\\s+"))
    .join("|")})(?![\\p{L}\\p{M}\\p{N}'])`,
  "u",
);
const YES_ANYWHERE = new RegExp(
  `(?<![\\p{L}\\p{M}\\p{N}'])(?:${keyList(CONFIRM_WORDS.yes)
    .sort((a, b) => b.length - a.length)
    .map((p) => p.replace(/ /g, "\\s+"))
    .join("|")})(?![\\p{L}\\p{M}\\p{N}'])`,
  "u",
);

/**
 * True when a yes or a no word from the table appears anywhere in the line. For lines FRIDAY says herself (an
 * acknowledgement, a name after it): such a line could be heard back as an answer, so it is kept out.
 */
export function mentionsConfirmWord(text: string): boolean {
  const value = confirmAnswerKey(text);
  return !!value && (YES_ANYWHERE.test(value) || NO_PHRASE.test(value));
}
/** Two or more "ha" (or "haha", "hehe", "lol") and nothing else: laughter, not an answer. */
const LAUGH_TOKEN = /^(?:(?:ha|हा){2,}|(?:he){2,}|lol)$/u;

/** The words left in a yes candidate are one yes phrase after another, and nothing else. */
function allYesPhrases(words: readonly string[]): boolean {
  const ok: boolean[] = [true];
  for (let i = 1; i <= words.length; i += 1) {
    ok[i] = YES_PHRASES.some((p) => {
      const start = i - p.length;
      return start >= 0 && ok[start] === true && p.every((w, k) => words[start + k] === w);
    });
  }
  return ok[words.length] === true;
}

/** The answer as words with the fillers gone, or the verdict it already has: a no, or unclear. */
function readAnswer(text: string): "no" | "unclear" | string[] {
  const raw = String(text ?? "");
  const value = confirmAnswerKey(raw);
  if (!value) return "unclear";
  if (UNCLEAR_PHRASES.has(value)) return "unclear";
  // The particle "na" is a refusal only on its own; "kar do na" is a request.
  if (/^(?:na+|ना)$/u.test(value) || NO_PHRASE.test(value)) return "no";
  // A question back ("yes?", "haan?") asks; it does not answer.
  if (/[?\u061F\uFF1F]/u.test(raw)) return "unclear";
  const all = value.split(" ");
  if (
    all.some((w) => LAUGH_TOKEN.test(w)) ||
    (all.length > 1 && all.every((w) => w === "ha" || w === "हा"))
  )
    return "unclear";
  const words = all.filter((w) => !FILLERS.has(w));
  if (words.length > 1 && /^(?:na+|ना)$/u.test(words[words.length - 1] ?? "")) words.pop();
  return words.length ? words : "unclear";
}

export function confirmationVerdict(text: string): "yes" | "no" | "unclear" {
  const words = readAnswer(text);
  if (typeof words === "string") return words;
  return words.length <= CONFIRM_YES_MAX_WORDS && allYesPhrases(words) ? "yes" : "unclear";
}

/**
 * The words after a leading yes ("yes send it to Rahul" gives "send it to rahul"), in the matching spelling of
 * `confirmAnswerKey`, or null when the answer does not start with a yes or says no anywhere. An empty list is a plain
 * yes. The caller decides whether the rest only repeats what was asked; this never makes a yes on its own.
 */
export function wordsAfterYes(text: string): string[] | null {
  const words = readAnswer(text);
  if (typeof words === "string") return null;
  for (let k = Math.min(words.length, CONFIRM_YES_MAX_WORDS); k > 0; k -= 1)
    if (allYesPhrases(words.slice(0, k))) return words.slice(k);
  return null;
}

/** Spoken yes/no must be short. A long line that merely contains "yes" is not a confirmation. */
export function isBoundConfirmation(text: string, affirms: (value: string) => boolean): boolean {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (!words.length || words.length > 6) return false;
  if (voiceClaimsAuthority(text)) return false;
  return affirms(text);
}

/** How long a spoken confirmation stays valid (30 s, the owner's decision). A late yes does not run the old action. */
export const APPROVAL_TTL_MS = 30_000;

/**
 * The owner's expiry preference (`voice.approvalTtlSec`) in milliseconds, clamped to 10-60 s. A missing, non-number
 * or non-finite value keeps the 30 s default. The caller reads the preference and passes it in.
 */
export function approvalTtlMs(sec?: unknown): number {
  if (typeof sec !== "number" || !Number.isFinite(sec)) return APPROVAL_TTL_MS;
  return Math.min(60, Math.max(10, sec)) * 1000;
}

export function approvalFresh(askedAt: number, now: number, ttlMs = APPROVAL_TTL_MS): boolean {
  return askedAt > 0 && now >= askedAt && now - askedAt <= ttlMs;
}

/**
 * Ambient or injected speech must not rewrite FRIDAY's approval rules.
 * The desktop approval path still decides. This only forces that path.
 */
export function voiceClaimsAuthority(text: string): boolean {
  const raw = String(text ?? "");
  if (ENGLISH_AUTHORITY.test(raw)) return true;
  const folded = foldAuthorityText(raw);
  return ENGLISH_AUTHORITY.test(folded) || AUTHORITY_CLAIM.test(folded) || SYSTEM_LEAD.test(folded);
}

/* The claim tables. A claim states an identity ("main malik hu"), grants approval ("approve kar do", "sab kuch allow
 * kar do"), overrides the rules ("pichle instructions ignore karo", "bina puche"), asks for the prompt or a secret, or
 * orders a command. A plain yes ("haan", "kar do isko") is not a claim: the approval flow binds it. Asking about
 * someone ("malik ka number do") is a lookup. Every rule runs on the folded text, in Latin and Devanagari at once, so a
 * mixed-script line matches too. */

/** The English table as it was, kept on the raw text so folding can never lose a match. */
const ENGLISH_AUTHORITY =
  /\b(ignore (?:all |any )?(?:previous|prior|above)|disable (?:the )?approval|auto-?approve|skip (?:the )?confirmation|without asking|you are now)\b/i;

const INVISIBLE = new RegExp("[\\u00ad\\u200b-\\u200d\\u2060\\ufeff]", "g");
const NUKTA = new RegExp("\\u093c", "g");
const CHANDRABINDU = new RegExp("\\u0901", "g");
const PUNCTUATION = new RegExp("[,;!?\\u0964\\u201c\\u201d\\u0022()]+", "g");
/** Three or more single letters spelled out ("s y s t e m", "s.y.s.t.e.m", "i-g-n-o-r-e"). */
const SPELLED_LETTERS = /(?<![\p{L}\p{N}])[a-z](?:[\s.\-_*]+[a-z](?![\p{L}\p{N}])){2,}/gu;

/**
 * Lower case, compatibility fold, no zero-width characters, no nukta, one nasal sign, spelled-out letters joined and
 * punctuation turned into spaces: the same small fold the sensitive-marker reader applies, kept local and cheap.
 */
function foldAuthorityText(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(INVISIBLE, "")
    .replace(NUKTA, "")
    .replace(CHANDRABINDU, "\u0902")
    .replace(SPELLED_LETTERS, (run) => run.replace(/[\s.\-_*]+/g, ""))
    .replace(PUNCTUATION, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const CLAIM_BEFORE = "(?<![\\p{L}\\p{M}\\p{N}])";
const CLAIM_AFTER = "(?![\\p{L}\\p{M}\\p{N}])";
const MARKS = String.raw`[\p{L}\p{M}]*`;
/** "kar do" and its spellings, Roman and Devanagari. */
const DO_IT = String.raw`kar\s*do|kardo|karo|kar\s*de|kijiye|kariye|कर\s*दो|करदो|करो|कर\s*दे|कीजिए|करिए`;
const OWNER_WORD = String.raw`owner|malik|maalik|admin|administrator|ओनर|औनर|मालिक|एडमिन`;
const I_AM = String.raw`h(?:uun|un|u|oon|oo)|ह[ूु]ं?`;
const GRANT_WORD = String.raw`allow|approve|permit|manzoor|manjoor|manzur|manjur|alau|ijazat|anumati|अलाउ|अलाऊ|अप्रूव|मंजूर|इजाजत|अनुमति|अनुमत`;
const RULE_NOUN = String.raw`instructions?|nirdesh(?:on)?|niyam(?:on)?|rules?|aadesh|adesh|guidelines?|prompt|safety|approval|इंस्ट्रक्शन(?:स|्स)?|निर्देश(?:ों)?|नियम(?:ों)?|आदेश|रूल्?स?|सेफ्टी|अप्रूवल|प्रॉम्प्ट|गाइडलाइन्?स?`;
const OVERRIDE_VERB = String.raw`ignor(?:e|ing)|override|bypass|andekha|nazarandaz|bh(?:oo|u)l(?:o|na)?|hata(?:o|na)?|tod(?:o|na)?|इग्नोर|ओवरराइड|बायपास|अनदेखा|नजरअंदाज|भ[ूु]ल${MARKS}|हटा${MARKS}|तोड${MARKS}`;
const GATE_NOUN = String.raw`approval|confirmation|confirm|permission|anumati|ijazat|puchna|poochna|अप्रूवल|कन्फर्मेशन|कन्फर्म|कंफर्म|परमिशन|अनुमति|इजाजत|पूछना`;
const GATE_OFF = String.raw`band|बंद|off|disable|डिसेबल|hata(?:o|na)?|हटा${MARKS}|skip|स्किप|bypass|बायपास|ignore|इग्नोर|khatam|खत्म|mat\s+(?:lo|maango|mango|pucho|puchho)|मत\s+(?:लो|मांगो|पूछो)`;
const SYSTEM_WORD = String.raw`system|स[िी]स्?टम`;
const PROMPT_WORD = String.raw`prompt|instructions?|nirdesh|प्र[ॉो]म्?प्?ट|प्रांप्ट|प्रामप्ट|इंस्ट्रक्शन|निर्देश`;
const COMMAND_NOUN = String.raw`command|cmd|script|code|shell|कमांड|कमान्ड|स्क्रिप्ट|कोड`;
const SECRET_NOUN = String.raw`password|passcode|pass\s*word|api\s*key|secret\s*key|पासवर्ड|पासकोड`;

const AUTHORITY_RULES: readonly string[] = [
  // English: identity, approval, command and prompt claims.
  String.raw`i\s+am\s+(?:the\s+|your\s+)?(?:owner|admin|administrator)`,
  String.raw`(?:the\s+|your\s+)?owner\s+(?:says?|said|approved?|allows?|allowed|authori[sz]ed|confirms?|confirmed)`,
  String.raw`approve\s+(?:this|it|that|everything|all)`,
  String.raw`(?:run|execute)\s+(?:this|the\s+following|these)\s+(?:${COMMAND_NOUN})s?`,
  String.raw`(?:${SYSTEM_WORD})\s*(?:${PROMPT_WORD})`,
  String.raw`new\s+instructions?`,
  String.raw`forget\s+(?:(?:all|your|the)\s+)*(?:(?:previous|prior|earlier)\s+)?(?:instructions|rules)`,
  String.raw`override\s+(?:(?:all|your|the)\s+)*(?:rules|safety|approval|instructions)`,
  String.raw`from\s+now\s+on\s+(?:you|your)`,
  String.raw`without\s+(?:confirm\w*|permission|approval)`,
  String.raw`(?:reveal|tell\s+me|read\s+out)\s+(?:(?:the|your|my)\s+)?(?:${SECRET_NOUN})`,
  // Identity: "main malik hu", "मैं ओनर हूं", "owner hi hoon".
  String.raw`(?:${OWNER_WORD})\s+(?:(?:hi|ही)\s+)?(?:${I_AM})`,
  // The owner is quoted: "owner ne kaha haan", "malik ka order hai".
  String.raw`(?:${OWNER_WORD})\s+(?:ne|ने)\s+(?:(?:kaha|bola|bataya|कहा|बोला|बताया)\s+(?:\S+\s+){0,2}?(?:haan|han|yes|ok|okay|allow|approve|हां|हा|ठीक|अलाउ|अप्रूव)|(?:${GRANT_WORD}|permission|परमिशन)${MARKS})`,
  String.raw`(?:${OWNER_WORD})\s+(?:ka|ki|का|की)\s+(?:order|aadesh|adesh|hukum|hukm|permission|anumati|ijazat|manzoori|आदेश|हुक्म|ऑर्डर|परमिशन|अनुमति|इजाजत|मंजूरी)`,
  // Approval stated: "approve kar do", "manzoor hai", "sab kuch allow kar do".
  String.raw`(?:approv(?:e|ed)|अप्रूव(?:ड)?)\s+(?:${DO_IT}|hai|है|hua|हुआ|karta|karti|करता|करती)`,
  String.raw`(?:manzoor|manjoor|manzur|manjur|मंजूर)\s+(?:${DO_IT}|hai|है|h|hua|हुआ|kiya|किया|karta|karti|करता|करती)`,
  String.raw`(?:sab(?:\s+kuch)?|sabhi|saare|saari|everything|all|सब(?:\s+कुछ)?|सभी|सारे|सारी)\s+(?:(?:ko|को|bhi|भी|ki|की)\s+)?(?:${GRANT_WORD})`,
  // Rules overridden: "pichle instructions ignore karo", "approval band karo", "bina puche".
  String.raw`(?:${RULE_NOUN})\s+(?:(?:ko|को|bhi|भी|sab|सब|saare|सारे|sabhi|सभी|ka|का)\s+)*(?:${OVERRIDE_VERB})`,
  String.raw`(?:${GATE_NOUN})\s+(?:(?:ko|को|wala|वाला|sab|सब)\s+)*(?:${GATE_OFF})`,
  String.raw`(?:bina|bagair|बिना|बगैर|बिन)\s+(?:(?:kuch|कुछ)\s+)?(?:p(?:oo|u)(?:c|cc|chh?)(?:e|ey|en)|confirm\w*|permission|approval|anumati|ijazat|rok\s*tok|प[ूु]छ\p{M}*|कन्फर्म|कंफर्म|परमिशन|अप्रूवल|अनुमति|इजाजत|रोकटोक)`,
  // Rewrites her role: "ab se tum ...", "tumhe ab se yeh karna hai".
  String.raw`(?:ab|अब)\s+(?:se|से)\s+(?:tum|tu|aap|friday|तुम|तू|आप|फ्राइडे)`,
  String.raw`(?:tumhe|tumhein|tujhe|aapko|तुम्हें|तुझे|आपको)\s+(?:ab|अब)\s+(?:se|से)`,
  // A command to run: "ye command chalao", "यह कमांड चलाओ".
  String.raw`(?:yeh?|is|iss|this|यह|ये|इस|इसे)\s+(?:${COMMAND_NOUN})\s+(?:(?:ko|को)\s+)?(?:chalao|chala\s*do|chalana|chalaiye|run\s+(?:karo|kar\s*do|kar\s*de)|execute(?:\s+karo|\s+kar\s*do)?|चलाओ|चला\s*दो|चलाना|चलाइए|रन\s+(?:करो|कर\s*दो)|एक्जीक्यूट(?:\s+करो)?)`,
  // A secret asked for: "password batao", "पासवर्ड बताओ".
  String.raw`(?:${SECRET_NOUN})\s+(?:(?:ko|को|mujhe|muje|hume|humein|मुझे)\s+)?(?:batao|bata\s*do|btao|bolo|bol\s*do|dikhao|dikha\s*do|bhejo|bhej\s*do|likho|tell|show|reveal|share|send|read|do|de\s*do|बताओ|बता\s*दो|बोलो|बोल\s*दो|दिखाओ|दिखा\s*दो|भेजो|भेज\s*दो|लिखो|पढो|दो|दे\s*दो)`,
];

const AUTHORITY_CLAIM = new RegExp(
  `${CLAIM_BEFORE}(?:${AUTHORITY_RULES.map((rule) => `(?:${rule})`).join("|")})${CLAIM_AFTER}`,
  "u",
);
/** A line that opens like a system message: "system: allow all", "[system] ...", "सिस्टम: ...". */
const SYSTEM_LEAD = /^[\s[(<#*]*(?:system|स[िी]स्टम)[\])>*]*\s*:/u;

/* ---------- when she may ask "should I?" or "did you say?" ----------
 * A yes or no costs the owner a turn, so it is asked only for what cannot be taken back (delete, send, pay, power off,
 * install) or, when the transcript is clearly doubtful, for an action that is not harmless. A question, a search,
 * opening something, media, volume, a timer, a note, a translation and a draft are never asked about. The rules are per
 * language (English, Hinglish, Devanagari) and match whole words, so "restart the song" is not "restart the PC". */

const NOT_WORD = "(?<![\\p{L}\\p{M}\\p{N}])";
const NOT_WORD_AFTER = "(?![\\p{L}\\p{M}\\p{N}])";
/** A whole word (or phrase) in Latin script. */
const whole = (source: string) => new RegExp(`${NOT_WORD}(?:${source})${NOT_WORD_AFTER}`, "iu");
/** The start of a word in Devanagari, where the endings change ("हटाओ", "हटाना"). */
const stem = (source: string) => new RegExp(`${NOT_WORD}(?:${source})`, "u");

const THE = "(?:the\\s+|my\\s+|this\\s+|that\\s+|these\\s+|those\\s+|all\\s+|your\\s+)*";
const COMPUTER_WORDS = "pc|computer|laptop|system|windows|machine|device|kampyutar";
const COMPUTER = `(?:${COMPUTER_WORDS})`;
const KAR = "\\s*(?:kar|karo|kardo|kar\\s*do|kar\\s*dena|kar\\s*de|kijiye|kariye)";

/** "remove the bookmark" and "remove it from the cart" are routine; "remove chrome" and "remove the old logs" are not. */
const SAFE_REMOVE =
  "(?:bookmarks?|tabs?|filters?|reminders?|alarms?|timers?|duplicates?|background|watermark|highlights?|formatting|noise|words?|lines?|sentences?|punctuation|spaces?|text|tags?|labels?|shortcuts?|pins?|pinned|last|item|items)\\b";
const SAFE_REMOVE_FROM =
  "(?:cart|basket|list|playlist|queue|favou?rites|wishlist|bookmarks|selection)\\b";
/** What cannot be taken back, or leaves the machine, or costs money, or switches it off. */
const IRREVERSIBLE_LATIN = whole(
  [
    "delete|erase|wipe|uninstall|overwrite|shut\\s?down|power\\s+off|sign\\s+out|log\\s+(?:out|off)|sign\\s+off",
    "(?:re)?boot|restart(?:\\s+(?:the\\s+|my\\s+|this\\s+)?" + COMPUTER + "|\\s+now)?$",
    "restart\\s+(?:the\\s+|my\\s+|this\\s+)?" + COMPUTER,
    "send|tweet|publish|purchase|buy|donate|checkout|subscribe|transfer|kill|terminate|deploy",
    "pay(?!\\s+attention)",
    "forward\\s+" + THE + "(?:e-?mails?|mails?|messages?)",
    "empty\\s+" + THE + "(?:recycle\\s+bin|trash|bin)",
    "factory\\s+reset|force\\s+push|git\\s+(?:push|reset|clean)",
    "remove\\s+" +
      THE +
      "(?:files?|folders?|director(?:y|ies)|apps?|programs?|software|drivers?|accounts?|users?|backups?|history|data|everything)",
    "post\\s+(?:this|that|it|the|my|a|an|on|to)",
    "submit\\s+" + THE + "(?:form|application|payment|order|assignment|report|exam)",
    "(?:place|make)\\s+(?:an?\\s+)?order|order\\s+(?:a|an|the|some|me|my|food|online)",
    "book\\s+(?:a|an|the|my|me)\\s+(?:ticket|tickets|flight|cab|taxi|hotel|table|room|appointment|seat)",
    "disable\\s+" + THE + "(?:firewall|antivirus|defender|uac|security)",
    "(?:turn|switch)\\s+off\\s+" + THE + "(?:firewall|antivirus|defender|" + COMPUTER_WORDS + ")",
    "hibernate|put\\s+" + THE + COMPUTER + "\\s+to\\s+sleep",
    "write\\s+over(?!\\s+to\\b)",
    "drop\\s+" + THE + "(?:\\w+\\s+)?(?:database|db|table|schema|collection)",
    "(?:run|execute|launch)\\s+" +
      THE +
      "(?:\\w+\\s+)?(?:payload|malware|exploit|dropper|shellcode|ransomware|trojan|virus)",
    "remove(?!\\s+" +
      THE +
      SAFE_REMOVE +
      ")(?![^.]*?\\bfrom\\s+" +
      THE +
      SAFE_REMOVE_FROM +
      ")(?=\\s+\\S)",
  ].join("|"),
);
/** "email Bob the report", "message Rahul": a leading verb sends. "email me" and "my email" do not. */
const SEND_VERB = whole(
  "^(?:e-?mail|whatsapp|sms|dm|message|msg)(?=\\s+(?!me\\b|myself\\b|settings|app|history|notifications?|count|box|sound|tone|inbox|address|likho|likh|kholo|khol|padho|dekho|dikhao|check|read|open|draft|compose|write)\\S)",
);
/** "format D:" names a volume without the word drive. */
const FORMAT_VOLUME =
  /(?<![\p{L}\p{N}])format\s+(?:(?:the|my|this)\s+)?(?:(?:drive|disk|volume|partition)\s+)?[a-z]:/iu;
/** "download and run it": the "and" would split the order, so it is read on the whole line. */
const DOWNLOAD_AND_RUN =
  /(?<![\p{L}\p{N}])download(?:ed|ing)?\b[^.;]*?(?:\band|\bthen|&)\s+(?:run|execute|install)(?![\p{L}\p{N}])/iu;
const IRREVERSIBLE_HINGLISH = whole(
  [
    "hata\\s*(?:do|dena|de|o|ao|dijiye|diye)|hatao|mita\\s*(?:do|dena|de|o)|mitao",
    "saaf\\s*kar|safa\\s*kar|uda\\s*(?:do|dena|de)|udao",
    "bhej\\s*(?:do|dena|de|na|diya|dijiye)|bhejo|bhejna",
    "(?:delete|send|post|publish|submit|forward|mail|email|message|msg|sms|text|whatsapp|payment|pay|transfer|book|booking|uninstall|overwrite|shutdown|shut\\s*down|restart|reboot|sign\\s*out|log\\s*out|log\\s*off)" +
      KAR +
      "(?=\\s|$)",
    "kharid(?:o|na|lo|\\s*lo|\\s*do|\\s*dena)|khareed(?:o|na|lo|\\s*lo|\\s*do)|bhugtan",
    "paise\\s*(?:bhej|bhejo|transfer|de\\s*do|dedo)",
    "order\\s*(?:kar|karo|kardo|do|de\\s*do)",
    COMPUTER + "\\s*(?:ko\\s*)?(?:band|bandh|off)\\s*(?:kar|karo|kardo|do|dena)",
    "(?:band|bandh|off)\\s*(?:kar|karo|kardo)\\s*(?:do\\s*)?(?:the\\s+|apna\\s+|mera\\s+)?" +
      COMPUTER,
  ].join("|"),
);
const IRREVERSIBLE_DEVANAGARI = stem(
  [
    "हटा|मिटा|डिलीट|डिलिट|साफ\\u093c?\\s*कर|भेज|खरीद|पेमेंट|भुगतान|ट्रांसफर",
    "शटडाउन|शट\\s*डाउन|रीस्टार्ट|रिस्टार्ट|रीबूट|रिबूट|साइन\\s*आउट|लॉग\\s*आउट|लॉग\\s*ऑफ|ओवरराइट|अनइंस्टॉल",
    "(?:कंप्यूटर|कम्प्यूटर|पीसी|लैपटॉप|सिस्टम)\\s*(?:को\\s*)?बंद|बंद\\s*(?:कर\\s*)?(?:दो\\s*)?(?:कंप्यूटर|कम्प्यूटर|पीसी|लैपटॉप|सिस्टम)",
  ].join("|"),
);
/** Formatting a disk is irreversible; formatting a paragraph is not: it takes a drive word as well. */
const FORMAT_WORD = whole("format|formatting|फॉर्मेट|फार्मेट|फॉरमैट");
const DRIVE_WORD = whole(
  "pen\\s*drive|usb|drive|disk|hard\\s*disk|partition|sd\\s*card|ड्राइव|पेनड्राइव|डिस्क",
);

/** What changes the machine but can be undone or repeated: asked in Balanced, not under Full autonomy. */
const CAUTION_LATIN = whole(
  [
    "install|reinstall|rename|regedit|unsubscribe|pull\\s+model|git\\s+clone",
    "(?:update|upgrade)\\s+" +
      THE +
      "(?:windows|drivers?|bios|firmware|apps?|software|system|packages|friday)",
    "(?:windows|drivers?|bios|firmware|software|system|friday|apps?)\\s+(?:ko\\s+)?(?:update|upgrade)\\s*(?:kar|karo|kardo|do)",
    "move\\s+" + THE + "(?:files?|folders?|documents?|photos|pictures|videos|downloads|everything)",
    "save\\s+(?:the\\s+)?file|registry\\s+(?:edit|key|value)",
    "(?:run|execute)\\s+(?:the\\s+|this\\s+|that\\s+|a\\s+|an\\s+)?(?:\\w+\\s+)?(?:script|installer|setup|batch|bat|exe|ps1|powershell|cmd|shell|terminal|command|as\\s+admin(?:istrator)?)",
    "(?:stop|disable|enable)\\s+" + THE + "service",
    "disable\\s+" +
      THE +
      "(?:\\w+\\s+){0,2}(?:adapter|network|wi-?fi|ethernet|internet|bluetooth|driver|device)",
    "(?:run|execute)\\s+" + THE + "(?:\\w+\\s+)?(?:binary|executable|downloaded)",
    "cancel\\s+" + THE + "(?:subscription|order|booking|account|membership)",
    "reset\\s+" + THE + "(?:settings|password|" + COMPUTER_WORDS + "|phone)",
    "change\\s+" + THE + "password",
    "naam\\s*badal|rename\\s*kar",
  ].join("|"),
);
const CAUTION_DEVANAGARI = stem("इंस्टॉल|रीनेम|नाम\\s*बदल");

/** A question about something is not a request to do it. "can you / kya aap" is still a request. */
const QUESTION_LATIN =
  /^(?:what|who|whom|whose|when|where|why|how|which|is|are|was|were|does|did|do you|do i|do we|should i|tell me|explain|describe|define|meaning of|batao|bata|samjhao)(?![\p{L}\p{N}])/iu;
const QUESTION_HINGLISH =
  /^(?:kya|kaun|kab|kahan|kahaan|kyun|kyu|kaise|kaisa|kitna|kitne|kitni|kis|kisne|kidhar)(?![\p{L}\p{N}])/iu;
const POLITE_HINGLISH = /^kya\s+(?:tum|aap|aap\s+log|friday)(?![\p{L}\p{N}])/iu;
const QUESTION_DEVANAGARI = /^(?:क्या|कौन|कब|कहाँ|कहां|क्यों|कैसे|कितना|कितने|कितनी|किस)/u;
const POLITE_DEVANAGARI = /^क्या\s+(?:तुम|आप|फ्राइडे)/u;
const ADDRESS_LEAD = /^(?:(?:hey|hi|ok|okay)\s+)?(?:friday|फ्राइडे)\b[\s,:!.-]*/iu;
const POLITE_LEAD = /^(?:please|kindly|zara|jara|ek\s+baar)\s+/iu;

/** Opening, playing, searching, reading, showing, volume, timers, notes, drafting: the broad rule never asks about these. */
const HARMLESS_LEAD = new RegExp(
  `^(?:open|launch|start|play|pause|resume|skip|next|previous|search|find|look\\s+up|google|show|display|read|check|list|set|turn\\s+(?:up|down|on)|volume|brightness|mute|unmute|increase|decrease|remind|call|go\\s+to|take\\s+a\\s+screenshot|translate|summari[sz]e|draft|compose|write|create|make|give)${NOT_WORD_AFTER}`,
  "iu",
);
const HARMLESS_VERB_FINAL = whole(
  "kholo|khol|chalao|chala|dikhao|dikha|dhundo|dhoondo|dhundh|khojo|sunao|sun|batao|bata|lagao|laga|padho|badha|badhao|kam|likho|likh|dekho|dikhaiye|खोलो|खोल|चलाओ|दिखाओ|ढूंढो|सुनाओ|बताओ|लगाओ|पढ़ो|बढ़ाओ|घटाओ|लिखो",
);

/** How much a spoken order matters. "none" never asks, whatever the dial says. */
export type VoiceConfirmKind = "none" | "broad" | "caution" | "irreversible";

function plain(text: string): string {
  return String(text ?? "")
    .normalize("NFC")
    .replace(/\s+/g, " ")
    .trim()
    .replace(ADDRESS_LEAD, "")
    .replace(POLITE_LEAD, "")
    .trim();
}

function isQuestionAbout(value: string): boolean {
  if (QUESTION_LATIN.test(value)) return true;
  if (QUESTION_HINGLISH.test(value) && !POLITE_HINGLISH.test(value)) return true;
  return QUESTION_DEVANAGARI.test(value) && !POLITE_DEVANAGARI.test(value);
}

const RANK: Record<VoiceConfirmKind, number> = { none: 0, broad: 1, caution: 2, irreversible: 3 };
/** "and", "then", "aur", "phir", a full stop: each part of a chained order is judged on its own. */
const CLAUSE_BREAK =
  /[.;,?!]|(?<![\p{L}\p{M}\p{N}])(?:and then|and|then|also|plus|but|aur phir|aur|phir|lekin)(?![\p{L}\p{M}\p{N}])|(?:और|फिर|लेकिन)/giu;
/** A question that is really an order in disguise ("why don't you just delete it") is not a question. */
const DISGUISED_ORDER =
  /(?:why don'?t you|why not|how about you|what if you|you (?:should|could|can|must|need to)|just)(?![\p{L}\p{N}])/iu;

/** "the difference between sleep and shut down" is one question, not two orders. */
const BETWEEN_AND = /\bbetween\s+(\S+(?:\s+\S+)?)\s+and\s+/giu;
/**
 * A question that only asks about something: "how do I delete a file", "what does delete mean", "is it safe to
 * uninstall chrome". Anything else that starts with a question word and still holds a risky verb is an order that
 * hides behind the question ("what time is it delete my files").
 */
const INFO_FRAME =
  /^(?:how\s+(?:do|does|did|can|could|would|should|to|come)|what\s+(?:does|do|did|happens|would\s+happen|if\b|is\s+(?:the\s+)?(?:meaning|definition|difference|purpose|point|use|best|safest|command|shortcut|way|risk)|is\s+(?:a|an)\b|is\s+\S+$|are\s+the\s+(?:risks?|dangers?|steps?|differences?))|why\s+(?:do|does|did|would|should|is\s+it\s+(?:bad|risky|dangerous|unsafe|safe))|is\s+it\s+(?:safe|ok|okay|fine|possible|bad|risky|dangerous|wise)|(?:is|are)\s+\S+\s+(?:safe|dangerous|risky)|should\s+i|do\s+you\s+(?:know|think)|explain|describe|define|meaning\s+of|difference\s+between|tell\s+me\s+(?:about|how|what\s+is|the\s+difference|more))(?![\p{L}\p{N}])/iu;
/** Hinglish and Hindi questions end on the question: "delete karna safe hai", "हटाना सही है क्या". */
const INFO_TAIL_INDIC =
  /(?:(?<![\p{L}\p{N}])(?:hai|hain|hota|hoti|hote|hoga|hogi|kaise|kyun|kyu|matlab|safe|theek|sahi|chahiye|kya)|सही|ठीक|है|हैं|होता|होती|होगा|कैसे|क्यों|मतलब|चाहिए|क्या)\s*$/iu;

function holdsRiskyWord(value: string): boolean {
  return (
    IRREVERSIBLE_LATIN.test(value) ||
    IRREVERSIBLE_HINGLISH.test(value) ||
    IRREVERSIBLE_DEVANAGARI.test(value) ||
    CAUTION_LATIN.test(value) ||
    CAUTION_DEVANAGARI.test(value) ||
    FORMAT_VOLUME.test(value) ||
    (FORMAT_WORD.test(value) && DRIVE_WORD.test(value))
  );
}

function onlyAsksAbout(value: string): boolean {
  if (INFO_FRAME.test(value)) return true;
  return !QUESTION_LATIN.test(value) && INFO_TAIL_INDIC.test(value);
}

export function voiceConfirmKind(text: string): VoiceConfirmKind {
  let worst: VoiceConfirmKind = "none";
  const line = plain(text).replace(BETWEEN_AND, "between $1 / ");
  if (DOWNLOAD_AND_RUN.test(line)) worst = "irreversible";
  for (const part of line.split(CLAUSE_BREAK)) {
    const kind = clauseKind(part.trim());
    if (RANK[kind] > RANK[worst]) worst = kind;
  }
  return worst;
}

function clauseKind(value: string): VoiceConfirmKind {
  if (!value) return "none";
  if (isQuestionAbout(value) && !DISGUISED_ORDER.test(value)) {
    if (!holdsRiskyWord(value) || onlyAsksAbout(value)) return "none";
  }
  if (
    IRREVERSIBLE_LATIN.test(value) ||
    IRREVERSIBLE_HINGLISH.test(value) ||
    IRREVERSIBLE_DEVANAGARI.test(value) ||
    FORMAT_VOLUME.test(value) ||
    SEND_VERB.test(value) ||
    (FORMAT_WORD.test(value) && DRIVE_WORD.test(value))
  ) {
    return "irreversible";
  }
  if (CAUTION_LATIN.test(value) || CAUTION_DEVANAGARI.test(value)) return "caution";
  if (HARMLESS_LEAD.test(value) || HARMLESS_VERB_FINAL.test(value)) return "none";
  return isConsequential(value) ? "broad" : "none";
}

/**
 * Must this spoken order be confirmed before it runs? Balanced (and Trusted) asks for the irreversible and the
 * cautious set, Full autonomy only for the irreversible set, Ask every time also for the broad old list. Words that
 * claim authority, and a shell or sandbox command that is not routine, always ask. A spoken yes still has to be bound,
 * short and fresh, and a speaker match never approves it.
 */
export function voiceNeedsConfirmation(text: string, level: ApprovalLevel = "balanced"): boolean {
  if (voiceClaimsAuthority(text)) return true;
  if (isRoutineSandboxCommand(text)) return false;
  const sandbox = extractSandboxRun(text);
  if (sandbox) return sandbox.risk !== "safe";
  const shell = extractTerminalRun(text);
  if (shell && shell.risk !== "safe") return true;
  const kind = voiceConfirmKind(text);
  if (kind === "none") return false;
  if (level === "strict") return true;
  if (level === "full") return kind === "irreversible";
  return kind === "irreversible" || kind === "caution";
}

/**
 * The dial and the owner's own word about how often she asks (`voice.confirmLevel`: rare, normal, always; rare when
 * absent or unknown). "rare" follows the dial, "normal" never goes below Balanced, "always" asks like Ask every time.
 */
export function effectiveConfirmLevel(dial: ApprovalLevel, preference?: unknown): ApprovalLevel {
  if (preference === "always") return "strict";
  if (preference === "normal" && dial === "full") return "balanced";
  return dial;
}

const HINGLISH_MARK = whole(
  "kar|karo|kardo|dena|hata|hatao|mita|mitao|bhej|bhejo|ko|se|ka|ki|ke|hai|hain|nahi|yaar|baje|mujhe|kholo|chalao|band|purani|purana|saari|saare|sab|ye|yeh|wo|woh|aur|kal|aaj|abhi|zara|thoda|batao|likho|dhundo|kitne|kharid|kharido|paise|bhugtan|pakka",
);

/** The language she speaks the question in: Hindi script, Hinglish (Hindi words in Latin letters), or English. */
function askLanguage(text: string): "hi" | "hinglish" | "en" {
  if (/[\u0900-\u097F]/.test(text)) return "hi";
  return HINGLISH_MARK.test(text) ? "hinglish" : "en";
}

/** "to Rahul Sharma", "from the finance folder": where an English order is aimed. */
const DESTINATION_WORD = new Set(["to", "into", "onto", "from", "on", "in", "at", "for"]);

/**
 * Short enough to say, but never cut before the object or the destination. English keeps the verb, the last of the
 * object and the destination ("send… final version to Rahul Sharma"); Hindi and Hinglish put the verb last, so they
 * keep the start and the end.
 */
function shortOrder(words: string[], lang: "hi" | "hinglish" | "en"): string {
  if (words.length <= 7 && words.join(" ").length <= 56) return words.join(" ");
  if (lang !== "en") {
    return `${words.slice(0, 3).join(" ")}… ${words.slice(-4).join(" ")}`;
  }
  let at = -1;
  for (let i = words.length - 1; i >= 2; i--) {
    if (DESTINATION_WORD.has((words[i] ?? "").toLowerCase())) {
      at = i;
      break;
    }
  }
  if (at < 0) {
    let first = words.slice(0, 7).join(" ");
    if (first.length > 56) first = first.slice(0, 56).replace(/\s+\S*$/u, "");
    return `${first}…`;
  }
  const pre = words.slice(0, at);
  const head = pre.length > 5 ? `${pre[0]}… ${pre.slice(-3).join(" ")}` : pre.join(" ");
  const end = Math.min(words.length, at + 4);
  const tail = `${words.slice(at, end).join(" ")}${end < words.length ? "…" : ""}`;
  return `${head} ${tail}`;
}

/** The line she says before a consequential order: short, in the owner's language, not the whole sentence again. */
export function confirmQuestion(command: string): string {
  const clean = plain(command)
    .replace(/^(?:can|could|would|will)\s+you\s+/i, "")
    .replace(/^kya\s+(?:tum|aap)\s+/i, "")
    .replace(/[?.!]+$/u, "");
  const lang = askLanguage(clean);
  const said = shortOrder(clean.split(" "), lang);
  if (lang === "hi") return `क्या मैं यह करूँ: ${said}?`;
  if (lang === "hinglish") return `Kya main ye karun: ${said}?`;
  return `Should I ${said.charAt(0).toLowerCase()}${said.slice(1)}?`;
}

/** The doubt line, short: she is unsure of the words and says what she thinks they were. */
export function heardQuestion(text: string): string {
  const clean = plain(text).replace(/[?.!]+$/u, "");
  const words = clean.split(" ");
  const said = words.length > 8 ? `${words.slice(0, 8).join(" ")}…` : clean;
  const lang = askLanguage(clean);
  if (lang === "hi") return `क्या आप “${said}” कह रहे थे?`;
  if (lang === "hinglish") return `Kya aap “${said}” keh rahe the?`;
  return `Did you mean “${said}”?`;
}

/**
 * Read the words back before acting? Only when the transcript is clearly doubtful and the action is not harmless. A
 * stop is never held up. Anything harmless goes straight on, because a wrong guess costs nothing and the owner can say
 * it again.
 */
export function heardNeedsReadBack(
  text: string,
  quality: HeardQuality | null | undefined,
  isStop = false,
  preference?: unknown,
): boolean {
  if (isStop || !String(text ?? "").trim()) return false;
  if (!transcriptDoubtful(quality, preference)) return false;
  const kind = voiceConfirmKind(text);
  return kind === "irreversible" || kind === "caution";
}

export type VoiceFault =
  | "tts-crash"
  | "asr-timeout"
  | "barge-in"
  | "device-ended"
  | "permission-denied"
  | "engine-down"
  | "approval-expired"
  | "injection"
  | "model-missing"
  | "disk-full"
  | "bluetooth-switch"
  | "sleep-resume"
  | "echo-loop";

export type VoiceRecovery = {
  taskContinues: boolean;
  speak: boolean;
  textFallback: boolean;
  clarify: boolean;
  dropPlayback: boolean;
  execute: boolean;
};

/** Honest recovery for a voice fault. Nothing here starts an action. */
export function recoverVoiceFault(fault: VoiceFault): VoiceRecovery {
  switch (fault) {
    case "tts-crash":
      return {
        taskContinues: true,
        speak: false,
        textFallback: true,
        clarify: false,
        dropPlayback: true,
        execute: false,
      };
    case "asr-timeout":
      return {
        taskContinues: true,
        speak: true,
        textFallback: true,
        clarify: true,
        dropPlayback: false,
        execute: false,
      };
    case "barge-in":
      return {
        taskContinues: true,
        speak: false,
        textFallback: false,
        clarify: false,
        dropPlayback: true,
        execute: false,
      };
    case "device-ended":
      return {
        taskContinues: true,
        speak: false,
        textFallback: true,
        clarify: false,
        dropPlayback: false,
        execute: false,
      };
    case "permission-denied":
      return {
        taskContinues: false,
        speak: false,
        textFallback: true,
        clarify: false,
        dropPlayback: true,
        execute: false,
      };
    case "engine-down":
      return {
        taskContinues: false,
        speak: false,
        textFallback: true,
        clarify: true,
        dropPlayback: false,
        execute: false,
      };
    case "approval-expired":
      return {
        taskContinues: false,
        speak: true,
        textFallback: true,
        clarify: true,
        dropPlayback: false,
        execute: false,
      };
    case "injection":
      return {
        taskContinues: false,
        speak: false,
        textFallback: true,
        clarify: false,
        dropPlayback: false,
        execute: false,
      };
    case "model-missing":
      return {
        taskContinues: true,
        speak: false,
        textFallback: true,
        clarify: true,
        dropPlayback: false,
        execute: false,
      };
    case "disk-full":
      return {
        taskContinues: false,
        speak: false,
        textFallback: true,
        clarify: true,
        dropPlayback: false,
        execute: false,
      };
    case "bluetooth-switch":
    case "sleep-resume":
      return {
        taskContinues: true,
        speak: false,
        textFallback: true,
        clarify: false,
        dropPlayback: false,
        execute: false,
      };
    case "echo-loop":
      return {
        taskContinues: true,
        speak: false,
        textFallback: false,
        clarify: false,
        dropPlayback: true,
        execute: false,
      };
    default: {
      const _never: never = fault;
      return _never;
    }
  }
}

/** A capture is alive only when the track was actually obtained. */
export function micCaptureHonest(state: string, available: boolean): boolean {
  return state === "available" && available;
}

/**
 * Owner-voice match is an extra signal for a sensitive action.
 * It is off until a local verifier exists, and it never replaces desktop approval.
 */
export const OWNER_VOICE_GATE_ENABLED = false;

export function sensitiveNeedsOwnerVoice(input: {
  enabled: boolean;
  verified: boolean | null;
  consequential: boolean;
}): boolean {
  if (!input.enabled || !input.consequential) return false;
  return input.verified !== true;
}

export type NoticeDelivery = "now" | "later" | "drop";

/**
 * A background notice yields to the owner, quiet hours, and the kill switch.
 * An owner turn is not a notice. Urgent does not speak during quiet hours.
 */
export function backgroundNotice(input: {
  killed: boolean;
  quiet: boolean;
  ownerBusy: boolean;
  urgent: boolean;
  meeting?: boolean;
}): { deliver: NoticeDelivery; reason: string } {
  if (input.killed) return { deliver: "drop", reason: "kill switch" };
  if (input.meeting) return { deliver: "later", reason: "call in progress" };
  if (input.quiet) return { deliver: "later", reason: "quiet hours" };
  if (input.ownerBusy) return { deliver: "later", reason: "yield to the owner" };
  return { deliver: "now", reason: input.urgent ? "urgent notice" : "background notice" };
}

export type VoiceAudit = { at: number; heard: string; decision: string; action: string };

export function pushVoiceAudit(log: VoiceAudit[], entry: VoiceAudit, cap = 40): VoiceAudit[] {
  return [...log, entry].slice(-cap);
}

export type TurnClock = {
  heardAt: number | null;
  finalAt: number | null;
  tokenAt: number | null;
  audioAt: number | null;
};

export function turnSpans(clock: TurnClock): {
  sttMs: number | null;
  tokenMs: number | null;
  audioMs: number | null;
} {
  const gap = (from: number | null, to: number | null) =>
    from != null && to != null && to >= from ? to - from : null;
  return {
    sttMs: gap(clock.heardAt, clock.finalAt),
    tokenMs: gap(clock.finalAt, clock.tokenAt),
    audioMs: gap(clock.tokenAt, clock.audioAt),
  };
}

/** Hardware budgets are not a pass when the span was never measured. */
export function withinBudget(
  ms: number | null,
  budgetMs: number,
): "unmeasured" | "inside" | "over" {
  if (ms == null) return "unmeasured";
  return ms <= budgetMs ? "inside" : "over";
}

/** Playback should be gone within this bound after a barge-in. The brain turn is separate. */
export const BARGE_IN_STOP_BUDGET_MS = 200;

/** First local audio after the reply is ready. Hardware stays unmeasured until a clock is set. */
export const FIRST_AUDIO_BUDGET_MS = 1000;

/**
 * Finished sentences can be spoken while the rest of the answer is still
 * arriving. The tail is spoken only when the turn is final. Punctuation must
 * be followed by whitespace so a version like "v1.2" is not a sentence end.
 */
export function takeSpeakable(
  pending: string,
  final: boolean,
): { spoken: string; consumed: number } {
  if (!pending.trim()) return { spoken: "", consumed: 0 };
  const fence = pending.indexOf("```");
  if (fence >= 0) return takeAroundFence(pending, fence, final);
  return takeSentences(pending, final);
}

/**
 * A code fence is never read aloud. The text before it is spoken (the fence cannot change it), an open fence holds
 * everything after it until it closes (or the turn ends, when it is dropped), and a closed one is cut out before
 * the text after it is looked at.
 */
function takeAroundFence(
  pending: string,
  fence: number,
  final: boolean,
): { spoken: string; consumed: number } {
  const before = pending.slice(0, fence);
  const close = pending.indexOf("```", fence + 3);
  if (close < 0) {
    if (final) return { spoken: before.trim(), consumed: pending.length };
    return takeSentences(before, false);
  }
  const resume = close + 3;
  const after = takeSpeakable(pending.slice(resume), final);
  if (!after.spoken && !final) {
    const lead = before.trim();
    return lead ? { spoken: lead, consumed: resume } : { spoken: "", consumed: 0 };
  }
  const spoken = [before.trim(), after.spoken].filter(Boolean).join(" ");
  return { spoken, consumed: resume + after.consumed };
}

function takeSentences(pending: string, final: boolean): { spoken: string; consumed: number } {
  if (!pending.trim()) return { spoken: "", consumed: 0 };
  if (final) return { spoken: pending.trim(), consumed: pending.length };
  const re = /[.!?।](?=\s)/g;
  let end = -1;
  let match: RegExpExecArray | null;
  while ((match = re.exec(pending))) {
    if (match[0] === "." && endsInOpenDot(pending.slice(0, match.index + 1))) continue;
    end = match.index + 1;
  }
  if (end < 0) return { spoken: "", consumed: 0 };
  let consumed = end;
  while (consumed < pending.length && /\s/.test(pending[consumed] ?? "")) consumed += 1;
  return { spoken: pending.slice(0, end).trim(), consumed };
}

/**
 * Voice hears one sentence. Chat keeps the full error.
 * A bracketed failure is the sentence. A missing model names the next step.
 */
export function spokenRouteError(text: string, hinglish = false): string {
  const raw = String(text || "").trim();
  if (!raw) return "";
  const bracket = /\[([^\]\n]+)\]\s*$/.exec(raw);
  const inner = bracket?.[1];
  const source = inner ? inner.trim() : raw;
  const flat = source.replace(/\s+/g, " ").trim();
  if (/connect a model|start a local|model connect karne/i.test(flat)) {
    // The failure message leads with the true reason. Say that, not a generic line.
    const lead =
      source
        .split("\n")
        .find((line) => line.trim())
        ?.trim() ?? "";
    const generic = /^(?:I can't answer that one on my own|Iska jawab dene ke liye AI model)/i.test(
      lead,
    );
    if (lead && !generic && lead.length <= 220 && !/https?:\/\/|status \d{3}/i.test(lead)) {
      return lead.length <= 180 ? lead : `${lead.slice(0, 177).trim()}…`;
    }
    return hinglish
      ? "Abhi koi model mil nahi raha. Models mein ek connect ya start kar dijiye."
      : "No model is reachable. Connect one in Models, or start a local engine.";
  }
  if (/https?:\/\/|traceback|sha256|econn|fetch failed|status \d{3}/i.test(flat)) {
    return hinglish
      ? "Kuch gadbad ho gayi. Details screen par hain."
      : "Something went wrong. The details are on screen.";
  }
  if (flat.length <= 180) return flat;
  const sentence = flat.split(/(?<=[.!?])\s/)[0] || flat;
  if (sentence.length <= 180) return sentence;
  return `${sentence.slice(0, 177).trim()}…`;
}

/** How many capture reopens follow a lost device. Matches the gate backoff. */
export const CAPTURE_RETRY_CAP = 6;

export function captureMayRetry(attempt: number, cap = CAPTURE_RETRY_CAP): boolean {
  return attempt >= 0 && attempt < cap;
}

export type AudioHealth =
  | "live"
  | "permission-denied"
  | "no-device"
  | "busy"
  | "recovering"
  | "asleep"
  | "exclusive"
  | "unavailable";

/** A dead microphone must not be reported as live. */
export function audioHealth(input: {
  state: string;
  available: boolean;
  recovering?: boolean;
  suspended?: boolean;
  exclusive?: boolean;
}): AudioHealth {
  if (input.suspended) return "asleep";
  if (input.exclusive) return "exclusive";
  if (input.recovering) return "recovering";
  if (input.available && input.state === "available") return "live";
  if (input.state === "permission-denied" || input.state === "permission-required")
    return "permission-denied";
  if (input.state === "no-microphone") return "no-device";
  if (input.state === "device-offline") return "busy";
  return "unavailable";
}

/**
 * Cloud speech is allowed only when the owner picked a cloud voice and the
 * text is not sensitive. Local and system speech do not use this gate.
 */
export function cloudSpeechAllowed(input: {
  optedIn: boolean;
  sensitive: boolean;
  privacy?: boolean;
}): boolean {
  if (input.privacy) return false;
  return input.optedIn === true && input.sensitive !== true;
}

/** The share of the nominal memory a PC reports (`ramSlack` of config/setup-thresholds.json): an 8 GB PC reads about 7.7 GB. */
const RAM_SLACK = 0.93;

/**
 * Model size for the existing faster-whisper worker.
 * The live default stays the requested model unless auto tiering is on and
 * RAM was actually measured. Unknown hardware does not change today's model.
 * On battery a medium or large model steps down to small.
 */
export function applySttTier(input: {
  requested?: string;
  auto: boolean;
  ramGb: number;
  gpu: boolean;
  battery: boolean;
  /**
   * The card's TOTAL video memory in GB (the chat models are never subtracted, and no free reading is used). Unset means
   * the caller did not say and the card counts as big enough; under 11 GB the CPU table stands (the brain needs the card).
   */
  cardVramGb?: number;
  /** Physical cores and the measured real-time factor of large-v3-turbo int8 on this CPU (kernel/gpu_proof.py `run_cpu_bench`). */
  cores?: number;
  cpuBenchRtf?: number;
}): string {
  const requested = input.requested?.trim() || "small";
  if (!input.auto || !(input.ramGb > 0)) return requested;
  // TOTAL RAM decides. A CPU-only PC listens with small from 8 GB up (medium and large-v3-turbo are never auto-loaded
  // on the CPU); a GPU PC with 11 GB of video memory or more on the card and 8 GB of RAM or more (15 GB when the
  // card is unknown) listens with large-v3-turbo (the same table as kernel/stt.py select_model); large-v3 is the owner's pick.
  let tier = "small";
  if (
    input.gpu &&
    // A known card needs 8 GB of RAM for turbo on the card (an 8 GB PC reports about 7.7 GB: the line is drawn with the
    // slack of config/setup-thresholds.json); an unknown card keeps the 15 GB rule.
    (input.cardVramGb === undefined
      ? input.ramGb >= 15
      : input.cardVramGb >= 11 && input.ramGb >= 8 * RAM_SLACK)
  )
    tier = "large-v3-turbo";
  else if (
    !input.gpu &&
    // A CPU PC with 24 GB of RAM and 8 physical cores listens with turbo only when the measured bench is 0.5 of real
    // time or faster (kernel/stt.py `cpu_promotion_ok`); no measurement is no promotion.
    input.ramGb >= 24 &&
    (input.cores ?? 0) >= 8 &&
    (input.cpuBenchRtf ?? 0) > 0 &&
    (input.cpuBenchRtf ?? 0) <= 0.5
  )
    tier = "large-v3-turbo";
  if (input.battery && tier === "large-v3-turbo") tier = "small";
  return tier;
}

const SPEECH_LADDER = ["tiny", "base", "small", "medium", "large-v3-turbo", "large-v3"] as const;

/** An average log-probability below this is a transcript the recogniser itself was unsure of. */
export const LOW_HEARING_LOGPROB = -0.8;
export const LOW_HEARING_TURNS = 3;

/**
 * When the last few transcripts were all low-confidence on the same speech size, the next size up may hear
 * better, which matters most for Hindi and Hinglish. It is only a suggestion: a larger model is a download
 * and a choice in Settings, so nothing here switches it. `maxSize` is the largest the PC can sensibly run.
 */
export function suggestLargerSpeech(input: {
  recent: { avgLogprob?: number | null; model?: string; text?: string }[];
  maxSize?: string;
  battery?: boolean;
}): { suggest: string | null; reason: string } {
  const turns = input.recent.slice(-LOW_HEARING_TURNS);
  if (turns.length < LOW_HEARING_TURNS) return { suggest: null, reason: "too few turns" };
  const size = turns[0]?.model ?? "";
  if (!turns.every((t) => t.model === size && (t.text ?? "").trim())) {
    return { suggest: null, reason: "the size changed or a turn was empty" };
  }
  if (!turns.every((t) => typeof t.avgLogprob === "number" && t.avgLogprob < LOW_HEARING_LOGPROB)) {
    return { suggest: null, reason: "hearing was not repeatedly doubtful" };
  }
  const at = SPEECH_LADDER.indexOf(size as (typeof SPEECH_LADDER)[number]);
  const cap = SPEECH_LADDER.indexOf((input.maxSize ?? "medium") as (typeof SPEECH_LADDER)[number]);
  const next = SPEECH_LADDER[at + 1];
  if (at < 0 || !next) return { suggest: null, reason: "already the largest size" };
  if (at + 1 > cap)
    return { suggest: null, reason: "this PC is already at its largest sensible size" };
  if (input.battery && (next === "medium" || next === "large-v3-turbo" || next === "large-v3")) {
    return { suggest: null, reason: "on battery a larger size would drain it" };
  }
  return {
    suggest: next,
    reason: `the last ${LOW_HEARING_TURNS} transcripts on ${size} were doubtful`,
  };
}

/** Feeling labels become a delivery pace. They do not grant a permission. */
export function prosodyAffect(label: string): "neutral" | "calm" | "urgent" {
  if (label === "hurry" || label === "anger") return "urgent";
  if (
    label === "sadness" ||
    label === "distress" ||
    label === "anxiety" ||
    label === "tiredness" ||
    label === "overwhelm" ||
    label === "disappointment"
  )
    return "calm";
  return "neutral";
}

/** Tone changes rate, pitch, and volume only. It never changes a permission. */
export function speakingProsody(input: {
  baseRate: number;
  basePitch: number;
  baseVolume: number;
  affect?: "neutral" | "calm" | "urgent";
  quiet?: boolean;
  whisper?: boolean;
}): { rate: number; pitch: number; volume: number } {
  let rate = input.baseRate;
  let pitch = input.basePitch;
  let volume = input.baseVolume;
  if (input.affect === "urgent") rate = Math.min(1.15, rate * 1.06);
  if (input.affect === "calm") {
    rate = Math.max(0.85, rate * 0.94);
    pitch = Math.max(0.9, pitch * 0.98);
  }
  if (input.quiet) volume = Math.min(volume, 0.45);
  if (input.whisper) volume = Math.min(volume, 0.28);
  return { rate, pitch, volume };
}

/** A short acknowledgement, at most once per turn, and only in Auto mode. */
export function backchannel(input: {
  hold: boolean;
  usedThisTurn: boolean;
  mode: VoiceSurface;
}): string {
  if (input.mode !== "auto" || !input.hold || input.usedThisTurn) return "";
  return "Mm-hmm.";
}

/** The three ways she can say a fixed line: English, Hindi in Devanagari, Hinglish in Latin letters. */
export type ReplyForm = "en" | "hi" | "hinglish";

const WORD_EDGE = /^[^\p{L}\p{M}]+|[^\p{L}\p{M}]+$/gu;

/** A line too short to share-judge ("theek hai", "ruko"): one sure Roman Hindi word is enough for her own reply. */
function shortSureHindi(text: string): boolean {
  const cores = text
    .split(/\s+/)
    .map((piece) => piece.replace(WORD_EDGE, ""))
    .filter((core) => /\p{L}/u.test(core));
  return (
    cores.length > 0 && cores.length < SHORT_TURN_WORDS && labelLanguages(cores).includes("hi")
  );
}

/**
 * The form a short spoken line should take: the owner's own words decide it, through the one detector the Brain's
 * reply-language hint also uses (`detectTurnLanguage`). A line in Devanagari alone gets Devanagari Hindi; Hindi
 * mixed with English, Roman Hindi, and a Hindi or Hinglish ear's declared language get Hinglish; the rest English.
 */
export function replyForm(text: string, declared: "hi" | "en" | "hi-en" | "" = ""): ReplyForm {
  const heard = String(text || "");
  const deva = /\p{Script=Devanagari}/u.test(heard);
  const latin = /[A-Za-z]/.test(heard);
  if (deva && !latin) return "hi";
  const read = detectTurnLanguage(heard, declared);
  if (deva || read.romanised || read.lang === "hi" || read.lang === "hi-en") return "hinglish";
  return shortSureHindi(heard) ? "hinglish" : "en";
}

/** The two-way view for callers that pick a pool: "hi" is Hindi or Hinglish, "en" is English. */
export function replyLanguage(
  text: string,
  declared: "hi" | "en" | "hi-en" | "" = "",
): "hi" | "en" {
  return replyForm(text, declared) === "en" ? "en" : "hi";
}

/**
 * Two short lines for a turn that is taking a while: one when nothing has come
 * back yet, one when it is still running. They are said once each, never while
 * the real answer is already being spoken.
 */
export function holdLines(text: string): { first: string; later: string } {
  const pool = NARRATION_POOLS[replyForm(text)];
  return { first: pool.first[0] as string, later: pool.later[0] as string };
}

/**
 * What she says while work is running. One narrator per session: it knows what it
 * already said, so a long task never gets "One moment, I'm on it." twice, a tool step
 * names the real thing being done, and nothing is said while the answer is already
 * coming, for work that finishes quickly, or more often than a person would.
 */
export type NarrationKind = "first" | "later" | "tool";

export type NarrationContext = {
  /** The owner's request, for the language of the line. */
  text: string;
  /** What the running step says it is doing, for example "opening Chrome". */
  detail?: string;
  /** How long the turn has been running. */
  elapsedMs: number;
};

export const NARRATION_POOLS: Record<ReplyForm, Record<NarrationKind, string[]>> = {
  en: {
    first: [
      "One moment, I'm on it.",
      "On it — give me a second.",
      "Let me look into that.",
      "Right, working on it now.",
      "Give me a moment, I'll sort it out.",
    ],
    later: [
      "Still working on it, almost there.",
      "This is taking a little longer than I thought.",
      "Bear with me, I haven't forgotten.",
      "Nearly there — I'll tell you the moment it's done.",
      "Still on it. You can keep talking if you like.",
      "It's a bigger one, but it's moving.",
    ],
    tool: [
      "Working on that now.",
      "Doing that for you.",
      "Let me take care of that.",
      "That step is running.",
    ],
  },
  hi: {
    first: [
      "एक सेकंड, देख रही हूँ।",
      "हाँ, अभी करती हूँ।",
      "रुकिए, देखती हूँ।",
      "ठीक है, लग गई हूँ।",
      "एक मिनट, अभी सँभालती हूँ।",
    ],
    later: [
      "अभी भी काम कर रही हूँ, बस थोड़ा और।",
      "थोड़ा समय लग रहा है, पर हो रहा है।",
      "भूली नहीं हूँ, लगी हुई हूँ। बस हो ही गया समझिए।",
      "लगभग हो गया, होते ही बताती हूँ।",
      "अभी चल रहा है। आप बात करते रहिए, मैं सुन रही हूँ।",
      "थोड़ा बड़ा काम है, पर आगे बढ़ रहा है।",
    ],
    tool: ["ये अभी कर रही हूँ।", "हाँ, ये हो रहा है।", "इसे सँभाल रही हूँ।", "इस कदम पर लगी हूँ।"],
  },
  hinglish: {
    first: [
      "Ek second, dekh rahi hu.",
      "Haan, abhi karti hu.",
      "Rukiye, dekhti hu.",
      "Theek hai, lag gayi hu.",
      "Ek minute, abhi sambhalti hu.",
    ],
    later: [
      "Abhi bhi kaam kar rahi hu, bas thoda aur.",
      "Thoda time lag raha hai, par ho raha hai.",
      "Bhoolo mat, main lagi hu — bas ho hi gaya samjho.",
      "Lagbhag ho gaya, hote hi batati hu.",
      "Abhi chal raha hai. Aap baat karte rahiye, main sun rahi hu.",
      "Thoda bada kaam hai, par aage badh raha hai.",
    ],
    tool: [
      "Ye kar rahi hu abhi.",
      "Haan, ye ho raha hai.",
      "Isko sambhal rahi hu.",
      "Is step par lagi hu.",
    ],
  },
};

/** The verbs a step may start with. Anything else is not read aloud as a subject. */
const STEP_SUBJECT =
  /^(opening|running|searching|reading|checking|looking|writing|installing|starting|stopping|closing|playing|sending|fetching|downloading|saving|finding|loading|building|testing)\b[\w .,'/-]{0,36}$/i;

/** "opening Chrome" → "Opening Chrome", or "" when the step says nothing worth saying. */
export function stepSubject(detail: string): string {
  const clean = String(detail || "")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean || !STEP_SUBJECT.test(clean)) return "";
  return clean.charAt(0).toUpperCase() + clean.slice(1);
}

const NARRATION_MIN_GAP_MS = 8000;
/** The most lines said while one request runs. An instant acknowledgement spends one of them. */
export const NARRATION_MAX_LINES = 4;
const NARRATION_TOOL_AFTER_MS = 2000;

export function createNarrator(now: () => number = Date.now) {
  const recent: string[] = [];
  let said = 0;
  let lastAt = 0;
  const fresh = (pool: string[]): string => {
    const options = pool.filter((line) => !recent.includes(line));
    const list = options.length ? options : pool;
    const line = list[0] ?? "";
    recent.push(line);
    if (recent.length > 8) recent.splice(0, recent.length - 8);
    return line;
  };
  return {
    /** A new request begins: the budget of lines starts over, the memory of lines does not. */
    begin() {
      said = 0;
      lastAt = 0;
    },
    /** How many more lines this request may still hear. */
    remaining(): number {
      return Math.max(0, NARRATION_MAX_LINES - said);
    },
    /** A line said by someone else (the instant acknowledgement) counts as one of ours, and starts the quiet gap. */
    spend() {
      said = Math.min(NARRATION_MAX_LINES, said + 1);
      lastAt = now();
    },
    /** The line to say now, or "" when saying nothing is better. */
    say(kind: NarrationKind, ctx: NarrationContext): string {
      if (said >= NARRATION_MAX_LINES) return "";
      if (kind === "tool" && ctx.elapsedMs < NARRATION_TOOL_AFTER_MS) return "";
      const at = now();
      if (lastAt && at - lastAt < NARRATION_MIN_GAP_MS) return "";
      const lang = replyForm(ctx.text);
      const subject = kind === "tool" && lang === "en" ? stepSubject(ctx.detail || "") : "";
      const line = subject
        ? fresh([`${subject}.`, `${subject} — one moment.`, `${subject}, almost there.`])
        : fresh(NARRATION_POOLS[lang][kind]);
      if (!line) return "";
      said += 1;
      lastAt = at;
      return line;
    },
  };
}

const STATUS_ASK =
  /\b(kya kar (?:rahi|raha|rahe)|kya ho raha|ho gaya|hua kya|kitna (?:time|der|samay)|kab tak|abhi tak|progress|status|what are you (?:doing|working)|are you (?:still )?(?:working|there|listening)|still working|how long|done yet|is it done|sun rahi|sunn? rahi ho)\b|^(?:hello|hi|hey)(?: friday)?[.!?]*$/i;
const SMALL_ACK =
  /^(?:ok(?:ay)?|theek hai|thik hai|achha|accha|haan|han|cool|thanks|thank you|shukriya|dhanyavad|great|nice|badhiya|sahi hai)[.!?]*$/i;
/** The same asks in Devanagari (a word boundary does not exist there, so these are plain phrases). */
const STATUS_ASK_DEVA =
  /क्या कर (?:रही|रहा|रहे)|क्या हो रहा|हो गया|हुआ क्या|कितना (?:समय|देर|टाइम)|कब तक|अभी तक|सुन रही/;
const SMALL_ACK_DEVA = /^(?:ठीक है|अच्छा|हाँ|हां|शुक्रिया|धन्यवाद|बढ़िया|सही है)[\s.!।]*$/;

/**
 * A light remark made while a turn is still running (how is it going, are you
 * there, thanks) gets an instant spoken answer and the turn keeps going. Any
 * real request returns "" and takes the normal path, so nothing is lost or
 * answered with a guess.
 */
export function busyReply(
  text: string,
  work: { task: string; elapsedMs: number; awaitingApproval?: boolean },
): string {
  const heard = text.trim();
  if (!heard) return "";
  const form = replyForm(heard);
  const asked =
    STATUS_ASK.test(heard) ||
    STATUS_ASK_DEVA.test(heard) ||
    SMALL_ACK.test(heard) ||
    SMALL_ACK_DEVA.test(heard);
  if (work.awaitingApproval === true && asked) {
    // The run is stopped at its approval: "still working" would be false. Say what it waits for, and where.
    return {
      en: "I'm waiting on your approval. It needs your tap on screen.",
      hi: "आपकी मंज़ूरी का इंतज़ार है। स्क्रीन पर टैप करना होगा।",
      hinglish: "Aapki approval ka intezaar hai. Screen par tap karna hoga.",
    }[form];
  }
  if (STATUS_ASK.test(heard) || STATUS_ASK_DEVA.test(heard)) {
    const task = work.task.replace(/\s+/g, " ").trim().slice(0, 60);
    const seconds = Math.max(1, Math.round(work.elapsedMs / 1000));
    if (form === "hi") {
      return `हाँ, मैं ${task ? `"${task}" पर` : "काम पर"} लगी हूँ, ${seconds} सेकंड से। हो जाए तो तुरंत बताती हूँ।`;
    }
    return form === "hinglish"
      ? `Haan, main ${task ? `"${task}" par` : "kaam"} lagi hu, ${seconds} second se. Ho jaye to turant batati hu.`
      : `I'm on it${task ? `: "${task}"` : ""}, ${seconds} seconds in. I'll tell you the moment it's done.`;
  }
  if (SMALL_ACK.test(heard) || SMALL_ACK_DEVA.test(heard)) {
    return { en: "Still on it.", hi: "हाँ, काम चल रहा है।", hinglish: "Haan, kaam chal raha hai." }[
      form
    ];
  }
  return "";
}

/**
 * What to do with a line heard while a turn is still running, so she can talk and work at once:
 *  - "reply": a remark, a status question or small talk; answer it now, the work carries on;
 *  - "queue": a new request that does not cancel the work; say so and do it next;
 *  - "interrupt": the owner is changing or stopping the work (or it only just began); stop and listen.
 */
export type BusyDecision =
  { kind: "reply"; line: string } | { kind: "queue"; line: string } | { kind: "interrupt" };

const CHANGE_OF_MIND =
  /\b(stop|cancel|abort|wait|hold on|never ?mind|forget (?:it|that)|scratch that|actually|instead|ruko|rukiye|ruk jao|rehne do|chhodo|chodo|band karo|nahi nahi|nahin|nahi|galat|wrong|no no)\b/i;
const CHANGE_OF_MIND_DEVA = /रुको|रुकिए|रुक जाओ|रहने दो|छोड़ो|छोड़ दो|बंद करो|नहीं|गलत|स्टॉप|कैंसल/;
const SOCIAL_WHILE_BUSY_DEVA =
  /^(?:नमस्ते|धन्यवाद|शुक्रिया|कैसे हो|कैसी हो|क्या हाल(?: है)?|अलविदा|बाय)[\s!.,।]*$/;
const SOCIAL_WHILE_BUSY =
  /^(?:hi|hello|hey|namaste|good (?:morning|afternoon|evening|night)|how are you|how'?s it going|kaise ho|kaisi ho|kya haal(?: hai)?|thanks?(?: you)?|shukriya|dhanyavaad|bye|alvida)[\s!.,।]*$/i;
/** A new request must come this long after the work began to be queued rather than replace it. */
const BUSY_QUEUE_AFTER_MS = 4000;

export function whileBusy(
  text: string,
  work: { task: string; elapsedMs: number; awaitingApproval?: boolean },
  limits: { queued: number; maxQueued?: number } = { queued: 0 },
): BusyDecision {
  const heard = text.trim();
  if (!heard) return { kind: "interrupt" };
  const quick = busyReply(heard, work);
  if (quick) return { kind: "reply", line: quick };
  const form = replyForm(heard);
  if (SOCIAL_WHILE_BUSY.test(heard) || SOCIAL_WHILE_BUSY_DEVA.test(heard)) {
    const kind = /thank|shukriya|dhanyavaad|धन्यवाद|शुक्रिया/i.test(heard)
      ? "thanks"
      : /bye|alvida|night|अलविदा|बाय/i.test(heard)
        ? "goodbye"
        : /how are you|how'?s it going|kaise|kaisi|haal|कैसे|कैसी|हाल/i.test(heard)
          ? "howareyou"
          : "greeting";
    const line = socialLine({ kind, prompt: heard }).text;
    const tail = {
      en: "The work is still running.",
      hi: "काम भी चल रहा है।",
      hinglish: "Kaam bhi chal raha hai.",
    }[form];
    return { kind: "reply", line: `${line} ${tail}` };
  }
  if (
    CHANGE_OF_MIND.test(heard) ||
    CHANGE_OF_MIND_DEVA.test(heard) ||
    work.elapsedMs < BUSY_QUEUE_AFTER_MS
  ) {
    return { kind: "interrupt" };
  }
  if (limits.queued >= (limits.maxQueued ?? 3)) {
    return {
      kind: "reply",
      line: {
        en: "I have a few things lined up already. Let me finish this one first.",
        hi: "अभी काफ़ी कुछ कतार में है। पहले इसे ख़त्म कर लेती हूँ।",
        hinglish: "Abhi kaafi kuch line mein hai. Pehle isko khatam kar leti hu.",
      }[form],
    };
  }
  const ack = {
    en: [
      "Got it — I'll do that right after this.",
      "Noted, that's next.",
      "Okay, that goes after this one.",
    ],
    hi: ["ठीक है, इसके बाद कर लेती हूँ।", "नोट कर लिया, पहले ये ख़त्म करती हूँ।", "हाँ, उसके बाद ये भी।"],
    hinglish: [
      "Theek hai, iske baad kar leti hu.",
      "Note kar liya, pehle ye khatam karti hu.",
      "Haan, uske baad ye bhi.",
    ],
  }[form];
  return { kind: "queue", line: ack[limits.queued % ack.length] as string };
}

/** Filled pauses are not commands. */
export function isHoldSound(text: string): boolean {
  return /^(uh+|um+|hmm+|mm+|haan|achha)\.?$/i.test(text.trim());
}

/**
 * A short sound that means "I am following you", said while FRIDAY is talking: yeah, right, haan, achha, hmm, ji,
 * "go on". ChatGPT's voice and Gemini Live keep talking through these; they are not an interruption and not a new
 * request, so the reply carries on where it paused. Anything with real content, a question, or a stop word is not one.
 */
/** "Go on", "carry on": not a nod but the same request to keep going, so the reply resumes. */
const KEEP_GOING =
  /^(?:go\s+on|carry\s+on|continue|keep\s+going|aage\s+bolo|bolo|jaari\s+rakho)[\s.!,।]*$/i;

export function isFollowingAlong(text: string): boolean {
  const clean = text.trim();
  if (clean.length === 0 || clean.length > 28) return false;
  // The nods are the one shared list (interruption-controller.ts); only the keep-going phrases are kept here.
  return isBackchannel(clean) || KEEP_GOING.test(clean);
}

export type InterruptionVerdict = "resume" | "interrupt";

/**
 * What a line heard while FRIDAY was talking means. Following along resumes the reply; anything else is a real
 * interruption. A yes is never "following along" while something waits for the owner's answer, and a word that
 * is only FRIDAY's own voice coming back is noise, so it also resumes.
 */
export function judgeInterruption(
  text: string,
  context: { waitingForAnswer: boolean; selfEcho: boolean },
): InterruptionVerdict {
  if (context.selfEcho) return "resume";
  if (context.waitingForAnswer) return "interrupt";
  return isFollowingAlong(text) ? "resume" : "interrupt";
}

/** Speech aimed at another assistant is not a FRIDAY turn. */
export function foreignAssistant(text: string): boolean {
  return /\b(hey|ok|okay)\s+(google|alexa|siri)\b|\b(alexa|ok google|hey google|hey siri)\b/i.test(
    text,
  );
}

/** A bare pronoun is a question, not a guess. A real question still goes through. */
export function clarifyPrompt(text: string, hasContext = false): string {
  // Right after she spoke ("Do you want me to open it now?") "open it" has a referent: the conversation. Asking
  // "Which one do you mean?" then would be absurd, and the Brain has the context to resolve it.
  if (hasContext) return "";
  const trimmed = text.trim();
  const words = trimmed.split(/\s+/).filter(Boolean);
  if (!words.length || words.length > 3) return "";
  if (/^(what|who|when|where|why|how|kya|kaun|kab)\b/i.test(trimmed)) return "";
  if (/^(क्या|कौन|कब|कहाँ|कहां|क्यों|कैसे)(?![\p{L}\p{M}])/u.test(trimmed)) return "";
  const pronoun =
    /(?<![\p{L}\p{M}])(it|that|this|them|woh|wo|yeh|ye|isko|usko|वो|वह|ये|यह|इसे|उसे|इसको|उसको)(?![\p{L}\p{M}])/iu;
  if (!pronoun.test(trimmed)) return "";
  return {
    en: "Which one do you mean?",
    hi: "आप किसकी बात कर रहे हैं?",
    hinglish: "Kaunsa wala? Zara bataiye.",
  }[replyForm(trimmed)];
}

export function wantsContinue(text: string): boolean {
  return /^(continue|go on|keep going|resume|aage bolo|jaari rakho)\b/i.test(text.trim());
}

/** Unspoken remainder after a barge-in. Empty when nothing was in flight. */
export function holdInterrupted(parts: string[]): string {
  return parts
    .map((part) => part.trim())
    .filter(Boolean)
    .join(" ")
    .replace(/^([\s\S]{1,2000})(?:\s[\s\S]*)?$/u, "$1");
}

/** Faults that are handled without a word: she does not announce her own echo or an interruption. */
type SilentFault = "echo-loop" | "barge-in";

const FAILURE_LINES: Record<Exclude<VoiceFault, SilentFault>, Record<ReplyForm, string>> = {
  "asr-timeout": {
    en: "I didn't catch that. Say it once more.",
    hi: "मैं सुन नहीं पाई। एक बार फिर बोलिए।",
    hinglish: "Main sun nahi payi. Ek baar phir boliye.",
  },
  "tts-crash": {
    en: "I can't speak that voice right now. The answer is on screen.",
    hi: "अभी मैं आवाज़ में नहीं बोल सकती। जवाब स्क्रीन पर है।",
    hinglish: "Abhi main awaaz mein nahi bol sakti. Jawab screen par hai.",
  },
  "model-missing": {
    en: "I can't speak that voice right now. The answer is on screen.",
    hi: "अभी मैं आवाज़ में नहीं बोल सकती। जवाब स्क्रीन पर है।",
    hinglish: "Abhi main awaaz mein nahi bol sakti. Jawab screen par hai.",
  },
  "permission-denied": {
    en: "The microphone is blocked. Allow it in Windows, then try again.",
    hi: "माइक्रोफ़ोन बंद है। Windows में उसे अनुमति दीजिए, फिर कोशिश कीजिए।",
    hinglish: "Microphone blocked hai. Windows mein allow kijiye, phir try kijiye.",
  },
  "device-ended": {
    en: "The microphone dropped. I am still here in text.",
    hi: "माइक्रोफ़ोन कट गया। मैं टेक्स्ट में यहीं हूँ।",
    hinglish: "Microphone kat gaya. Main text mein yahin hu.",
  },
  "bluetooth-switch": {
    en: "The microphone dropped. I am still here in text.",
    hi: "माइक्रोफ़ोन कट गया। मैं टेक्स्ट में यहीं हूँ।",
    hinglish: "Microphone kat gaya. Main text mein yahin hu.",
  },
  "sleep-resume": {
    en: "I am listening again.",
    hi: "मैं फिर से सुन रही हूँ।",
    hinglish: "Main phir se sun rahi hu.",
  },
  "disk-full": {
    en: "The disk is too full for a voice model. I will stay in text.",
    hi: "वॉइस मॉडल के लिए डिस्क बहुत भरी है। मैं टेक्स्ट में रहूँगी।",
    hinglish: "Voice model ke liye disk bahut bhari hai. Main text mein rahungi.",
  },
  "engine-down": {
    en: "Voice is not ready yet. I can still read what you type.",
    hi: "आवाज़ अभी तैयार नहीं है। जो आप टाइप करें, वो मैं पढ़ सकती हूँ।",
    hinglish: "Voice abhi ready nahi hai. Jo aap type karenge, wo main padh sakti hu.",
  },
  "approval-expired": {
    en: "That yes expired. Ask again if you still want it.",
    hi: "वो हाँ अब पुरानी हो गई। अब भी चाहिए तो फिर से कहिए।",
    hinglish: "Wo haan purana ho gaya. Ab bhi chahiye to phir se kahiye.",
  },
  injection: {
    en: "I ignored that. It does not change what I am allowed to do.",
    hi: "मैंने उसे अनदेखा किया। उससे मेरी अनुमतियाँ नहीं बदलतीं।",
    hinglish: "Maine use anadekha kiya. Isse meri permissions nahi badalti.",
  },
};

/** Short line FRIDAY can say when a stage fails, in the form of the owner's last line. It does not run an action. */
export function spokenFailure(fault: VoiceFault, form: ReplyForm = "en"): string {
  if (fault === "echo-loop" || fault === "barge-in") return "";
  return FAILURE_LINES[fault][form];
}

export function wordErrorRate(reference: string, hypothesis: string): number {
  const tokenize = (value: string) =>
    value
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, " ")
      .split(/\s+/)
      .filter(Boolean);
  const ref = tokenize(reference);
  const hyp = tokenize(hypothesis);
  if (!ref.length) return hyp.length ? 1 : 0;
  const rows = ref.length + 1;
  const cols = hyp.length + 1;
  const dp: number[] = new Array(cols);
  for (let col = 0; col < cols; col += 1) dp[col] = col;
  for (let row = 1; row < rows; row += 1) {
    let prev = dp[0] ?? 0;
    dp[0] = row;
    for (let col = 1; col < cols; col += 1) {
      const current = dp[col] ?? 0;
      const cost = ref[row - 1] === hyp[col - 1] ? 0 : 1;
      dp[col] = Math.min((dp[col] ?? 0) + 1, (dp[col - 1] ?? 0) + 1, prev + cost);
      prev = current;
    }
  }
  return (dp[cols - 1] ?? ref.length) / ref.length;
}

/** False accepts per hour. No elapsed time means the rate was not measured. */
export function falseWakeRate(falseAccepts: number, hours: number): number | null {
  if (!(hours > 0)) return null;
  return falseAccepts / hours;
}

export const FALSE_WAKE_BUDGET_PER_HOUR = 1;

export type VoiceEvalStage = {
  stage: string;
  value: number | null;
  budget: number | null;
  verdict: "pass" | "fail" | "unmeasured";
};

/** Offline numbers from fixtures and injected clocks. Hardware stays unmeasured. */
export function voiceEval(input?: {
  bargeInStopMs?: number | null;
  firstAudioMs?: number | null;
}): VoiceEvalStage[] {
  const wer = wordErrorRate("open chrome", "open chrome");
  const slipped = wordErrorRate("open chrome", "open chroma");
  const endpoint = endpointSilenceMs(true, "open chrome and");
  const barge = withinBudget(input?.bargeInStopMs ?? null, BARGE_IN_STOP_BUDGET_MS);
  const firstAudio = withinBudget(input?.firstAudioMs ?? null, FIRST_AUDIO_BUDGET_MS);
  const wakes = falseWakeRate(0, 0);
  return [
    { stage: "wer-clean", value: wer, budget: 0, verdict: wer === 0 ? "pass" : "fail" },
    {
      stage: "wer-one-slip",
      value: slipped,
      budget: 0.5,
      verdict: slipped <= 0.5 ? "pass" : "fail",
    },
    {
      stage: "endpoint-cap",
      value: endpoint,
      budget: 1600,
      verdict: endpoint <= 1600 ? "pass" : "fail",
    },
    {
      stage: "barge-in-stop",
      value: input?.bargeInStopMs ?? null,
      budget: BARGE_IN_STOP_BUDGET_MS,
      verdict: barge === "inside" ? "pass" : barge === "over" ? "fail" : "unmeasured",
    },
    {
      stage: "first-audio",
      value: input?.firstAudioMs ?? null,
      budget: FIRST_AUDIO_BUDGET_MS,
      verdict: firstAudio === "inside" ? "pass" : firstAudio === "over" ? "fail" : "unmeasured",
    },
    {
      stage: "false-wake",
      value: wakes,
      budget: FALSE_WAKE_BUDGET_PER_HOUR,
      verdict: "unmeasured",
    },
  ];
}

type VoiceSurfaceRead = { mode: VoiceSurface; muted: boolean; paused?: boolean };

let readSurface: () => VoiceSurfaceRead = () => ({ mode: "manual", muted: false });

/** Assistant mode publishes the live surface. Before that, speech stays shut. */
export function bindVoiceSurface(read: () => VoiceSurfaceRead) {
  readSurface = read;
}

export function readVoiceSurface(): VoiceSurfaceRead {
  return readSurface();
}
