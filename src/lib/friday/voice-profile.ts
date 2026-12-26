/**
 * FRIDAY · the owner's own voice, renderer side.
 *
 * Settings → Voice records short samples of the owner (electron/voice-enroll.cjs keeps them and the kernel builds a
 * voiceprint and a personal "Friday" template from them). This file holds the guided prompts, what is enough,
 * and the three decisions Auto mode takes from a scored utterance:
 *
 *   * a sensitive command from a voice that is not surely his is not run, and a match never approves anything
 *     (speakerDecision in voice-session.ts can only block);
 *   * with "only answer my voice" on, only his voice is answered: another voice is ignored, and so is one that cannot
 *     be told, unless he was clearly heard a moment ago or said her name in a very short line. A stop from anybody is
 *     obeyed, and FRIDAY's own voice coming back through the microphone is never him;
 *   * with the personal wake on, the owner saying "Friday" wakes her even when the transcriber wrote something else.
 *
 * Nothing is sent anywhere. With no saved voice every function here is a no-op and `scoreUtterance` answers at once.
 */
import { desktopApi } from "./desktop";
import { seedToneBaseline } from "./voice-tone";
import type { SpeakerVerdict } from "./voice-session";
import type {
  VoiceEnrollCounts,
  VoiceEnrollStatus,
  VoicePrivacyDeleteResult,
  VoicePrivacyStatus,
  VoiceMatchResult,
  VoiceProfileSummary,
} from "./desktop";

export type EnrollPrompt = {
  id: string;
  kind: "wake" | "speech";
  language: "en" | "hi" | "hinglish";
  /** What to say. `{wake}` is replaced by the wake word. */
  text: string;
  /** How to say it (wake takes vary on purpose: the template must cover the owner's real voice). */
  hint: string;
};

const WAKE_HINTS = [
  "in your normal voice",
  "in your normal voice again",
  "a little softer, as if the room is quiet",
  "a little louder",
  "from a bit farther away from the microphone",
  "quickly",
  "slowly",
  "as if you are calling her from across the room",
];

export const WAKE_PROMPTS: EnrollPrompt[] = WAKE_HINTS.map((hint, index) => ({
  id: `wake-${index + 1}`,
  kind: "wake",
  language: "en",
  text: "{wake}",
  hint,
}));

export const SPEECH_PROMPTS: EnrollPrompt[] = [
  {
    id: "en-1",
    kind: "speech",
    language: "en",
    text: "{wake}, what is on my calendar for tomorrow?",
    hint: "natural pace",
  },
  {
    id: "en-2",
    kind: "speech",
    language: "en",
    text: "Please open the downloads folder and show me the newest file.",
    hint: "natural pace",
  },
  {
    id: "en-3",
    kind: "speech",
    language: "en",
    text: "Remind me to call my brother at six in the evening.",
    hint: "natural pace",
  },
  {
    id: "hi-1",
    kind: "speech",
    language: "hi",
    text: "{wake}, आज मौसम कैसा है?",
    hint: "Hindi, natural pace",
  },
  {
    id: "hi-2",
    kind: "speech",
    language: "hi",
    text: "मेरी आज की सारी मीटिंग्स की सूची बताओ।",
    hint: "Hindi",
  },
  {
    id: "hi-3",
    kind: "speech",
    language: "hi",
    text: "कृपया स्क्रीन की चमक थोड़ी कम कर दो।",
    hint: "Hindi",
  },
  {
    id: "hg-1",
    kind: "speech",
    language: "hinglish",
    text: "{wake}, mera kal ka schedule batao aur ek reminder laga do.",
    hint: "Hinglish",
  },
  {
    id: "hg-2",
    kind: "speech",
    language: "hinglish",
    text: "Yeh file copy karke Desktop par rakh do.",
    hint: "Hinglish",
  },
  {
    id: "hg-3",
    kind: "speech",
    language: "hinglish",
    text: "Aaj ka kaam ek ek karke yaad dilana, please.",
    hint: "Hinglish",
  },
  {
    id: "hg-4",
    kind: "speech",
    language: "hinglish",
    text: "Notepad kholo aur likho: kal subah nau baje meeting hai.",
    hint: "Hinglish",
  },
];

export const ALL_PROMPTS: EnrollPrompt[] = [...WAKE_PROMPTS, ...SPEECH_PROMPTS];

/**
 * The guided recording, one line at a time: six sentences first (two of each way he talks), which is enough to know
 * him, then five calls of her name. The rest of the prompts make it surer and stay in the full list.
 */
export const GUIDE_PROMPTS: EnrollPrompt[] =
  "hg-1 hi-1 en-1 hg-4 hi-2 en-2 wake-1 wake-3 wake-4 wake-5 wake-6"
    .split(" ")
    .map((id) => ALL_PROMPTS.find((prompt) => prompt.id === id)!);

/** The next line of the guide that has no recording yet, or null when it is complete. */
export function nextGuidePrompt(recorded: ReadonlySet<string>): EnrollPrompt | null {
  return GUIDE_PROMPTS.find((prompt) => !recorded.has(prompt.id)) ?? null;
}

/** What was built, in plain words. */
export function profileVerdict(summary: VoiceProfileSummary | null | undefined): {
  tone: "good" | "weak" | "none";
  title: string;
  line: string;
} {
  const speaker = summary?.speaker;
  if (!speaker?.ready)
    return {
      tone: "none",
      title: "Needs more recordings",
      line: speaker?.reasons.length
        ? `Not ready: ${speaker.reasons.join("; ")}.`
        : "Record the sentences, then build.",
    };
  if (speaker.check !== "neural")
    return {
      tone: "weak",
      title: "Basic check only",
      line: "The speaker model is not on this PC, so about one other voice in ten can pass as yours.",
    };
  if (speaker.quality === "strong")
    return {
      tone: "good",
      title: "Strong",
      line: "Your recordings are alike and clear: FRIDAY knows your voice well.",
    };
  return speaker.quality === "good"
    ? {
        tone: "good",
        title: "Good",
        line: "FRIDAY knows your voice. A few more recordings make her surer.",
      }
    : {
        tone: "weak",
        title: "Needs more recordings",
        line: "Your recordings differ a lot. Redo the quiet or noisy ones where you usually talk to her.",
      };
}

/** The result of one test sentence, in plain words. `guest` is the test with somebody else. */
export function testVerdictLine(verdict: SpeakerVerdict | null, guest: boolean): string {
  if (verdict === null) return "No voice is saved yet, so there is nothing to compare with.";
  if (verdict === "herself") return "That was FRIDAY's own voice.";
  if (guest) {
    if (verdict === "owner") return "Sounds like you. Choose Strict below, then try again.";
    return verdict === "other"
      ? "Not you. Good, she can tell you apart."
      : "Not clear enough to pass as you.";
  }
  if (verdict === "owner") return "That is you.";
  return verdict === "other"
    ? "That did not sound like you. Speak in your normal voice, or record again."
    : "Not sure. Say a whole sentence, a little closer to the microphone.";
}

export function promptText(prompt: EnrollPrompt, wakeWord: string): string {
  return prompt.text.replace("{wake}", (wakeWord || "Friday").trim() || "Friday");
}

/** What the kernel needs before it builds each part (kernel/voice_enroll.py has the same numbers). */
export const MIN_WAKE_TAKES = 5;
export const GOOD_WAKE_TAKES = 8;
export const MIN_SPEECH_CLIPS = 6;
export const MIN_SPEECH_SECONDS = 12;

export type EnrollProgress = {
  wakeTakes: number;
  speechClips: number;
  speechSeconds: number;
  wakeEnough: boolean;
  speechEnough: boolean;
  canBuild: boolean;
  /** One plain line saying what is still missing, or "" when nothing is. */
  missing: string;
};

export function enrollProgress(counts: VoiceEnrollCounts | null | undefined): EnrollProgress {
  const wakeTakes = counts?.wakeTakes ?? 0;
  const speechClips = counts?.speechClips ?? 0;
  const speechSeconds = counts?.speechSeconds ?? 0;
  const wakeEnough = wakeTakes >= MIN_WAKE_TAKES;
  const speechEnough = speechClips >= MIN_SPEECH_CLIPS && speechSeconds >= MIN_SPEECH_SECONDS;
  const missing: string[] = [];
  if (!speechEnough) {
    const clips = Math.max(0, MIN_SPEECH_CLIPS - speechClips);
    missing.push(
      clips > 0
        ? `${clips} more sentence${clips === 1 ? "" : "s"}`
        : `about ${Math.max(1, Math.ceil(MIN_SPEECH_SECONDS - speechSeconds))} more seconds of speech`,
    );
  }
  if (!wakeEnough) {
    const takes = MIN_WAKE_TAKES - wakeTakes;
    missing.push(`${takes} more take${takes === 1 ? "" : "s"} of the wake word`);
  }
  return {
    wakeTakes,
    speechClips,
    speechSeconds,
    wakeEnough,
    speechEnough,
    // The voiceprint needs the sentences; the personal wake needs the takes. Either part is worth building.
    canBuild: speechEnough || wakeEnough,
    missing: missing.length ? `Still needed: ${missing.join(" and ")}.` : "",
  };
}

// ----------------------------------------------------------------------------- the three decisions
export type VoiceSettingsView = {
  /** Block a sensitive command from a voice that does not match (never approves anything). */
  recogniseMyVoice: boolean;
  /** Ignore what clearly is not the owner's voice. A stop is always heard. */
  ownerVoiceOnly: boolean;
  /** The owner's own "Friday" template may wake her when the transcript missed the word. */
  personalWake: boolean;
  /** How sure FRIDAY must be, around the line the kernel calibrated from his own recordings. */
  bar: SpeakerBar;
};

export type SpeakerBar = "relaxed" | "normal" | "strict";

/** The three steps of the speaker match bar. The numbers move the calibrated line; they are never a line themselves. */
export const SPEAKER_BARS: ReadonlyArray<{
  id: SpeakerBar;
  label: string;
  hint: string;
  shift: number;
}> = [
  {
    id: "relaxed",
    label: "Relaxed",
    hint: "Knows you more easily, also tired or far away. A similar voice passes more often.",
    shift: -0.07,
  },
  { id: "normal", label: "Normal", hint: "The line measured from your own recordings.", shift: 0 },
  {
    id: "strict",
    label: "Strict",
    hint: "Harder for a similar voice. She asks you to repeat more often.",
    shift: 0.07,
  },
];

/** The stored bar. A number is the raw bar of an older FRIDAY on another scale: it reads as Normal, never compared. */
export function parseSpeakerBar(value: string | undefined | null): SpeakerBar {
  return SPEAKER_BARS.find((row) => row.id === value)?.id ?? "normal";
}

/** The two lines of the basic check, for an answer that names none. */
const BASIC_OWN_AT = 0.75;
const BASIC_OTHER_BELOW = 0.65;
/** Speech under this is hard to judge (kernel/voice_enroll.py SHORT_VOICED_MS). */
export const SHORT_VOICED_MS = 1200;
/** After a turn that was clearly his, a turn that cannot be told is still taken as his for this long. */
export const OWNER_HEARD_MS = 60_000;

/** Whose voice this turn was, at the owner's bar. `null` only when no voice is saved: nothing to compare with. */
export function speakerVerdict(
  voice: VoiceMatchResult | null | undefined,
  bar: SpeakerBar = "normal",
): SpeakerVerdict | null {
  const speaker = voice?.speaker;
  if (!speaker?.enrolled) return null;
  if (speaker.similarity == null) return "unsure";
  if (speaker.verdict === "herself") return "herself";
  const shift = SPEAKER_BARS.find((row) => row.id === bar)?.shift ?? 0;
  if (speaker.similarity >= (speaker.ownAt ?? BASIC_OWN_AT) + shift) return "owner";
  return speaker.similarity < (speaker.otherBelow ?? BASIC_OTHER_BELOW) + shift
    ? "other"
    : "unsure";
}

/** Too little speech to tell anybody by it. */
const tooShort = (voice: VoiceMatchResult | null | undefined): boolean =>
  Boolean(voice?.speaker) &&
  (voice!.speaker!.voicedMs === undefined
    ? voice!.speaker!.similarity == null
    : voice!.speaker!.voicedMs < SHORT_VOICED_MS);

export type VoiceTurnGate = {
  /** Drop the whole utterance: it was not the owner's voice, or not surely enough while he asked for only his. */
  ignore: boolean;
  /** Whose voice it was; null without a saved voice. */
  who: SpeakerVerdict | null;
  /** The owner's personal "Friday" template matched although the transcript did not carry the word. */
  personalWake: boolean;
  reason: string;
};

export function voiceTurnGate(input: {
  voice: VoiceMatchResult | null | undefined;
  settings: VoiceSettingsView;
  transcriptWake: boolean;
  isStop: boolean;
  words: number;
  /** A voice is saved, so a turn that brought no score is "unsure" and not "nobody is saved". */
  saved?: boolean;
  /** The last turn that clearly was his is less than OWNER_HEARD_MS old. */
  ownerJustHeard?: boolean;
}): VoiceTurnGate {
  const { voice, settings } = input;
  const who = speakerVerdict(voice, settings.bar) ?? (input.saved ? "unsure" : null);
  const drop = (reason: string): VoiceTurnGate => ({
    ignore: true,
    who,
    personalWake: false,
    reason,
  });
  if (!input.isStop) {
    if (who === "herself") return drop("FRIDAY's own voice");
    if (settings.ownerVoiceOnly && who === "other") return drop("not the owner's voice");
    if (
      settings.ownerVoiceOnly &&
      who === "unsure" &&
      !input.ownerJustHeard &&
      !(input.transcriptWake && tooShort(voice))
    )
      return drop("not sure it was the owner's voice");
  }
  // A template match only ever helps the owner: it needs the owner's voice to match when that can be told.
  if (
    settings.personalWake &&
    !input.transcriptWake &&
    voice?.wake?.ready === true &&
    voice.wake.matched === true &&
    who !== "other" &&
    who !== "herself" &&
    input.words <= 3
  ) {
    return {
      ignore: false,
      who,
      personalWake: true,
      reason: "the owner's own Friday template matched",
    };
  }
  return { ignore: false, who, personalWake: false, reason: "" };
}

/** What the caption says when a turn was not taken because the voice was not sure (or could not be checked at all). */
export function unsureVoiceLine(language: string, checked: boolean): string {
  if (language === "en")
    return checked
      ? "I am not sure that was you. Please say it again."
      : "I could not check your voice. Please say it again.";
  if (language === "hi")
    return checked
      ? "आपकी आवाज़ पक्की नहीं हुई, दोबारा बोलिए।"
      : "आपकी आवाज़ जाँच नहीं पाई, दोबारा बोलिए।";
  return checked
    ? "Aapki awaaz pakki nahi hui, dobara boliye."
    : "Aapki awaaz check nahi ho paayi, dobara boliye.";
}

/** The one polite line for somebody else, when the owner allows one (`voice.strangerReply`). */
export function strangerLine(language: string): string {
  if (language === "en") return "Sorry, I only answer my owner's voice.";
  if (language === "hi") return "माफ़ कीजिए, मैं सिर्फ़ अपने ओनर की आवाज़ पर जवाब देती हूँ।";
  return "Sorry, main sirf apne owner ki awaaz par jawab deti hoon.";
}

/** A polite line at most this often, so a talkative room is not answered line after line. */
export const STRANGER_LINE_EVERY_MS = 60_000;

/** May the polite line be said now? Only to a voice that surely is not his and that called her by name. */
export function strangerReplyDue(input: {
  setting: unknown;
  who: SpeakerVerdict | null;
  called: boolean;
  speaking: boolean;
  lastAt: number;
  now: number;
}): boolean {
  return (
    input.setting === "polite" &&
    input.who === "other" &&
    input.called &&
    !input.speaking &&
    input.now - input.lastAt >= STRANGER_LINE_EVERY_MS
  );
}

/** What the page may promise about "Only answer my voice" now, and whether the switch may be turned on. */
export function ownerOnlyState(status: VoiceEnrollStatus | null | undefined): {
  ready: boolean;
  check: "neural" | "basic" | "";
  line: string;
} {
  const speaker = status?.profile.summary?.speaker;
  if (!status?.profile.built || !speaker?.ready)
    return { ready: false, check: "", line: "Record your voice first." };
  if ((status.profile.check ?? speaker.check) === "neural")
    return {
      ready: true,
      check: "neural",
      line: "Ready. She answers only you; a stop from anybody is obeyed.",
    };
  return {
    ready: true,
    check: "basic",
    line: "Basic check only: about one other voice in ten passes. The speaker model makes it strong.",
  };
}

/** Names and words the owner listed, split on commas and line breaks, trimmed, de-duplicated, at most 30. */
export function parseVocabulary(value: string | undefined | null): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of String(value ?? "").split(/[,\n;]+/)) {
    const word = raw.trim().slice(0, 40);
    const key = word.toLowerCase();
    if (!word || seen.has(key)) continue;
    seen.add(key);
    out.push(word);
    if (out.length >= 30) break;
  }
  return out;
}

/** For `speakerDecision`: the score of this turn, when the owner turned recognition on and a voice is saved. */
export function speakerInput(
  voice: VoiceMatchResult | null | undefined,
  settings: VoiceSettingsView,
  /** The turn came from a recogniser that gives no audio to score, while a voice is saved. */
  unverifiedSource = false,
): { verdict: SpeakerVerdict | null; enrolled: boolean; tooShort: boolean; unverified: boolean } {
  if (settings.recogniseMyVoice && unverifiedSource && !voice) {
    return { verdict: null, enrolled: true, tooShort: false, unverified: true };
  }
  if (!settings.recogniseMyVoice || !voice?.speaker?.enrolled) {
    return { verdict: null, enrolled: false, tooShort: false, unverified: false };
  }
  return {
    verdict: speakerVerdict(voice, settings.bar),
    enrolled: true,
    tooShort: tooShort(voice),
    unverified: false,
  };
}

// ----------------------------------------------------------------------------- state and the bridge
type State = { status: VoiceEnrollStatus | null; loadedAt: number };
let state: State = { status: null, loadedAt: 0 };
const listeners = new Set<() => void>();

export function subscribeVoiceProfile(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function voiceProfileSnapshot(): VoiceEnrollStatus | null {
  return state.status;
}

let seededFor = 0;

function publish(status: VoiceEnrollStatus | null) {
  state = { status, loadedAt: Date.now() };
  // The owner's recordings tell how they usually sound: start the tone reading from that, once per built profile.
  const base = status?.profile.summary?.baseline;
  if (status?.profile.built && base && status.profile.builtAt !== seededFor) {
    seededFor = status.profile.builtAt;
    seedToneBaseline(base);
  }
  for (const listener of [...listeners]) listener();
}

/** Read what is saved. Cheap; the Auto mode scorer calls it once at start and after every change. */
export async function refreshVoiceProfile(): Promise<VoiceEnrollStatus | null> {
  const api = desktopApi();
  if (!api?.voiceEnrollStatus) return null;
  try {
    const status = await api.voiceEnrollStatus();
    publish(status?.ok ? status : null);
    return state.status;
  } catch {
    return state.status;
  }
}

/** True when a saved profile can score utterances: only then is the per-utterance IPC worth paying. */
export function voiceProfileBuilt(): boolean {
  return state.status?.profile.built === true;
}

/** Score one utterance. Answers `null` at once when no voice is saved, so a PC without one pays nothing. */
export async function scoreUtterance(payload: {
  audioBytes: Uint8Array;
  mime?: string;
  learn?: boolean;
}): Promise<VoiceMatchResult | null> {
  if (!voiceProfileBuilt()) return null;
  const api = desktopApi();
  if (!api?.voiceEnrollScore) return null;
  try {
    const result = await api.voiceEnrollScore(payload);
    return result?.ok ? result : null;
  } catch {
    return null;
  }
}

export async function saveSample(input: {
  prompt: EnrollPrompt;
  take: number;
  text: string;
  wavBytes: Uint8Array;
}): Promise<{ ok: boolean; message: string }> {
  const api = desktopApi();
  if (!api?.voiceEnrollSaveSample)
    return { ok: false, message: "Recording samples needs the desktop app." };
  const result = await api.voiceEnrollSaveSample({
    id: `${input.prompt.id}-${input.take}`,
    kind: input.prompt.kind,
    promptId: input.prompt.id,
    text: input.text,
    language: input.prompt.language,
    wavBytes: input.wavBytes,
  });
  await refreshVoiceProfile();
  return result.ok
    ? { ok: true, message: "Saved." }
    : { ok: false, message: result.detail || result.reason || "That recording was not saved." };
}

export async function deleteSample(id: string): Promise<void> {
  await desktopApi()?.voiceEnrollDeleteSample?.(id);
  await refreshVoiceProfile();
}

export async function buildProfile(): Promise<{
  ok: boolean;
  message: string;
  summary?: VoiceProfileSummary;
}> {
  const api = desktopApi();
  if (!api?.voiceEnrollBuild)
    return { ok: false, message: "Building a voiceprint needs the desktop app." };
  const result = await api.voiceEnrollBuild();
  await refreshVoiceProfile();
  return result.ok
    ? {
        ok: true,
        message: "Your voice profile is ready.",
        ...(result.summary ? { summary: result.summary } : {}),
      }
    : { ok: false, message: result.error || "The voice profile was not built." };
}

export async function clearRecordings(): Promise<void> {
  await desktopApi()?.voiceEnrollClearRecordings?.();
  await refreshVoiceProfile();
}

/** Removes the recordings and the profile. False when something stayed on the disk. */
export async function forgetMyVoice(): Promise<boolean> {
  const status = await desktopApi()?.voiceEnrollForget?.();
  publish(status ?? null);
  return status?.ok === true;
}

// ----------------------------------------------------------------------------- consent and "Delete my voice data"
/** What is kept, and whether the owner agreed to it. `null` outside the desktop app. */
export async function loadVoicePrivacy(): Promise<VoicePrivacyStatus | null> {
  const api = desktopApi();
  if (!api?.voicePrivacyStatus) return null;
  try {
    const status = await api.voicePrivacyStatus();
    return status?.ok ? status : null;
  } catch {
    return null;
  }
}

/** The owner agrees that a voice sample may be stored on this PC. Needed before the first recording is saved. */
export async function giveVoiceConsent(): Promise<{ ok: boolean; message: string }> {
  const api = desktopApi();
  if (!api?.voicePrivacyConsent)
    return { ok: false, message: "Saving a voice sample needs the desktop app." };
  try {
    const result = await api.voicePrivacyConsent();
    return result?.ok
      ? { ok: true, message: "Saved. You can delete your voice data at any time." }
      : { ok: false, message: result?.detail || "Your agreement could not be saved." };
  } catch {
    return { ok: false, message: "Your agreement could not be saved." };
  }
}

/** One plain line for what "Delete my voice data" removed, or what stayed. */
export function describeVoiceDelete(result: VoicePrivacyDeleteResult | null | undefined): string {
  if (!result) return "Voice data could not be deleted: FRIDAY did not answer.";
  if (!result.ok && !result.removed) return result.detail || "Voice data could not be deleted.";
  const removed = result.removed;
  const parts: string[] = [];
  if (removed) {
    parts.push(`${removed.samples} recording${removed.samples === 1 ? "" : "s"}`);
    if (removed.profile) parts.push("the voiceprint");
    if (removed.ownVoices)
      parts.push(
        `${removed.ownVoices} voice${removed.ownVoices === 1 ? "" : "s"} made from your own`,
      );
    parts.push(`${removed.wavs} kept clip${removed.wavs === 1 ? "" : "s"}`);
    if (removed.consent) parts.push("the consent record");
  }
  const done = `Deleted ${parts.join(", ")}.`;
  return result.left.length ? `${done} Still there: ${result.left.join(", ")}.` : done;
}

/** Delete every piece of voice data: enrolment samples and voiceprint, kept utterance clips, the consent record. */
export async function deleteMyVoiceData(): Promise<{
  ok: boolean;
  message: string;
  status: VoicePrivacyStatus | null;
}> {
  const api = desktopApi();
  if (!api?.voicePrivacyDeleteAll)
    return { ok: false, message: "Deleting voice data needs the desktop app.", status: null };
  let result: VoicePrivacyDeleteResult | null;
  try {
    result = await api.voicePrivacyDeleteAll();
  } catch {
    result = null;
  }
  await refreshVoiceProfile();
  return {
    ok: result?.ok === true,
    message: describeVoiceDelete(result),
    status: result?.status ?? null,
  };
}

/** Reset the cache (tests). */
export function resetVoiceProfileForTests(): void {
  seededFor = 0;
  state = { status: null, loadedAt: 0 };
  listeners.clear();
}
