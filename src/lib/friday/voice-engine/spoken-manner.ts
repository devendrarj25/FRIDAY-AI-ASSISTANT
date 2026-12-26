/**
 * FRIDAY · how the spoken answer of this turn is said: how long it may be and in which mood.
 *
 * One small state that three readers share, so the words, the voice and the length always agree: the voice-mode block
 * of the prompt (conversation-style `voiceModeBlock`), the spoken cap (brain/cognitive-route `spokenCapStep`) and the
 * voice identity (identity-for `moodOf`). Auto mode notes each turn before it goes to the Brain.
 *
 *   - Length: the owner's pick (`voice.replyLength`), and one step more for a single turn in which he asks for detail.
 *   - Mood: the owner's pick (`voice.voiceMood`). On Auto she is playful in small talk, natural while she works, and
 *     gentle when something went wrong or his voice sounds tense.
 *
 * Pure apart from that one state: no store, no clock.
 */
import { cleanMood, type VoiceMood } from "./identity-prefs";

export const REPLY_LENGTHS = ["short", "normal", "long"] as const;
export type ReplyLength = (typeof REPLY_LENGTHS)[number];

export const REPLY_LENGTH_OPTIONS: ReadonlyArray<{ id: ReplyLength; label: string; hint: string }> =
  [
    { id: "short", label: "Short", hint: "One or two sentences. Say “in detail” for more." },
    { id: "normal", label: "Normal", hint: "About three sentences." },
    { id: "long", label: "Long", hint: "Up to six sentences." },
  ];

export const cleanReplyLength = (value: unknown): ReplyLength =>
  REPLY_LENGTHS.find((id) => id === value) ?? "short";

/**
 * What each length allows aloud (the caption and the chat keep the whole answer) and the tokens a model may spend. The
 * prompt asks for the length itself; this is the net under it, one sentence wider, so an answer that is one short
 * sentence too long is said to its end and only a real speech is cut with "the rest is on screen".
 */
export const SPOKEN_LIMITS: Record<
  ReplyLength,
  { sentences: number; chars: number; maxTokens: number }
> = {
  short: { sentences: 3, chars: 320, maxTokens: 180 },
  normal: { sentences: 4, chars: 450, maxTokens: 180 },
  long: { sentences: 7, chars: 950, maxTokens: 380 },
};

/** He asked for more than a short answer in this very line ("detail mein", "poora batao", "explain", "step by step"). */
const WANTS_MORE =
  /\b(?:in (?:more |full )?detail|detail(?:s|ed)? (?:mein|me|se)|vistaar|vistar|poor[ai] (?:batao|bata|samjhao|kahani|story)|pura (?:batao|bata|samjhao)|samjha ?(?:o|ao|do|iye)|step by step|explain|elaborate|tell me (?:more|everything)|aur (?:batao|bata|bolo)|long answer|lamb[ai] (?:jawab|answer)|(?:kahani|story) (?:sunao|suna)|tell me a story)\b|विस्तार|पूर[ाी] (?:बताओ|बता|समझाओ|कहानी)|समझाओ|समझाइए|और बताओ|कहानी सुनाओ|डिटेल/iu;

export const asksForMore = (text: string): boolean => WANTS_MORE.test(String(text || ""));

/** Small talk: a greeting, thanks, a joke, how are you. Everything else is work. */
const SMALL_TALK =
  /^(?:hey|hi+|hello|namaste|good (?:morning|evening|night|afternoon)|thank(?:s| you)|shukriya|dhanyavaad|bye|kais[ei] ho|kya haal|kya kar rah[ie] ho|how are you|what'?s up|love you|miss you|i(?:'| a)?m bored|bore ho raha)\b|\b(?:joke|chutkula|shayari|mazaak|mazak|gaana|bored|pyaar|cute|funny|haha+|lol)\b|नमस्ते|शुक्रिया|कैसी हो|क्या हाल|चुटकुला|मज़ाक|शायरी/iu;

export type TurnFacts = {
  text: string;
  /** The tone reading of his voice (voice-tone `label`), when there is one. */
  tone?: string | null;
  /** The turn before ended in a failure, or something she was doing just failed. */
  failed?: boolean;
};

/** The mood of one turn on Auto. */
export function autoMoodFor(facts: TurnFacts): VoiceMood {
  if (facts.failed || facts.tone === "tense") return "gentle";
  return SMALL_TALK.test(facts.text.trim()) ? "playful" : "natural";
}

export type SpokenManner = { length: ReplyLength; mood: VoiceMood };

let turn: { more: boolean; mood: VoiceMood } = { more: false, mood: "playful" };

/** Note the turn that is about to be answered aloud. */
export function noteSpokenTurn(facts: TurnFacts): void {
  turn = { more: asksForMore(facts.text), mood: autoMoodFor(facts) };
}

/** The mood Auto is in now (playful before the first turn: that is her character). */
export const turnMood = (): VoiceMood => turn.mood;

/** The length and mood of the answer being made now, from the owner's voice preferences and the turn. */
export function spokenManner(voice: { replyLength?: unknown; voiceMood?: unknown }): SpokenManner {
  return {
    length: turn.more ? "long" : cleanReplyLength(voice.replyLength),
    mood: cleanMood(voice.voiceMood) || turn.mood,
  };
}

/** Tests start from the first turn. */
export function resetSpokenManner(): void {
  turn = { more: false, mood: "playful" };
}
