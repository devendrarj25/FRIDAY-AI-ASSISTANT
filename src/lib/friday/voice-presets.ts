/**
 * FRIDAY · her own voice: the best-known defaults, the presets, and what Settings → Voice → FRIDAY's voice offers.
 *
 * The default is a female Indian voice that speaks Hindi and English: Swara for Hindi and Neerja for Indian
 * English (the only female hi-IN and en-IN voices Microsoft's online neural service lists). Microsoft's neural
 * voices infer their own intonation, so "natural" means close to the voice's own pace and pitch: small changes
 * sound better than large ones, and the presets stay close to that.
 *
 * Nothing here plays audio. The pickers set preferences; `neuralVoiceFor` (voice-library.ts) reads them per clause,
 * so a Hinglish reply is spoken by the Hindi voice for Devanagari and by the English voice for Latin runs.
 */
import type { VoicePreferences } from "./preferences";
import type { VoiceMood } from "./voice-engine/identity-prefs";

export type IndianVoice = {
  id: string;
  label: string;
  lang: "hi-IN" | "en-IN";
  /** One plain line on how it sounds. */
  note: string;
};

/** Female Indian voices of the online neural service, in the order they are offered. */
export const INDIAN_FEMALE_VOICES: IndianVoice[] = [
  {
    id: "hi-IN-SwaraNeural",
    label: "Swara · Hindi (India)",
    lang: "hi-IN",
    note: "Friendly, positive. Reads Devanagari and Hinglish; the default Hindi voice.",
  },
  {
    id: "en-IN-NeerjaNeural",
    label: "Neerja · English (India)",
    lang: "en-IN",
    note: "Friendly, positive Indian English; the default English voice.",
  },
  {
    id: "en-IN-NeerjaExpressiveNeural",
    label: "Neerja Expressive · English (India)",
    lang: "en-IN",
    note: "The same voice with more emotion in her delivery.",
  },
];

export const DEFAULT_HINDI_VOICE = "hi-IN-SwaraNeural";
export const DEFAULT_ENGLISH_VOICE = "en-IN-NeerjaNeural";

export type VoicePresetId = VoiceMood;

export type VoicePreset = { id: VoicePresetId; label: string; hint: string };

/** The Delivery buttons are the moods: one list, one stored key (`voiceMood`), the same words everywhere. */
export const VOICE_PRESETS: VoicePreset[] = [
  { id: "playful", label: "Playful", hint: "Light and teasing, her own character." },
  { id: "cheerful", label: "Cheerful", hint: "Brighter and happier." },
  { id: "gentle", label: "Gentle", hint: "Soft and a little slower." },
  { id: "calm", label: "Calm", hint: "Lower and steady." },
  { id: "natural", label: "Natural", hint: "Even and plain." },
];

/** Auto, beside the list: the mood follows the talk (voice-engine/spoken-manner.ts). */
export const AUTO_MOOD = {
  id: "" as const,
  label: "Auto",
  hint: "Playful in small talk, natural at work, gentle when something went wrong.",
};

/** Her own pace, pitch and volume: what the three sliders stand on until the owner moves them. */
export const NEUTRAL_DELIVERY = {
  rate: 0.97,
  pitch: 1,
  volume: 1,
  expressiveSpeech: true,
  whisperMode: false,
} as const;

/** What "Reset to the best voice" sets: the voices, the neutral sliders, Auto mood; never the owner's own choices. */
export function bestVoiceFields(): Partial<VoicePreferences> {
  return {
    hindiVoice: DEFAULT_HINDI_VOICE,
    englishVoice: DEFAULT_ENGLISH_VOICE,
    voicePreset: "auto",
    voiceMood: "",
    localVoiceStyle: "",
    ...NEUTRAL_DELIVERY,
    speakReplies: true,
    hinglish: true,
  };
}

/** A mood press: the mood alone carries the pace and pitch, so the sliders go back to neutral and nothing adds up. */
export function presetFields(id: VoicePresetId | ""): Partial<VoicePreferences> {
  return { voicePreset: id || "auto", voiceMood: id, ...NEUTRAL_DELIVERY };
}

/** The slider position of a stored pitch factor in semitones, inside what every engine can really do (two). */
export const PITCH_LIMIT_ST = 2;
export function pitchSemitones(factor: number): number {
  const st = Number.isFinite(factor) && factor > 0 ? 12 * Math.log2(factor) : 0;
  return Math.round(Math.min(PITCH_LIMIT_ST, Math.max(-PITCH_LIMIT_ST, st)) * 4) / 4;
}
/** The factor stored for a slider position. */
export const pitchFactor = (semitones: number): number =>
  Math.round(2 ** (Math.min(PITCH_LIMIT_ST, Math.max(-PITCH_LIMIT_ST, semitones)) / 12) * 10_000) /
  10_000;
/** "+0.5 semitones", "her own pitch". */
export const pitchLine = (factor: number): string => {
  const st = pitchSemitones(factor);
  return st === 0
    ? "her own pitch"
    : `${st > 0 ? "+" : ""}${st} semitone${Math.abs(st) === 1 ? "" : "s"}`;
};

/** The sample lines the preview buttons speak: Hindi, English and a Hinglish line of the kind she really says. */
export const PREVIEW_LINES = {
  hi: "नमस्ते, मैं फ्राइडे हूँ। आज मैं आपकी कैसे मदद करूँ?",
  en: "Hello, I'm Friday. How can I help you today?",
  hinglish: "Namaste, main Friday hoon. Aaj ka schedule check karoon ya ek reminder laga doon?",
} as const;

/** The first FRIDAY shipped a bright, slightly slow delivery. An install still on exactly those numbers never chose them. */
const OLD_DEFAULT = { rate: 0.96, pitch: 1.12, volume: 1 };
/** The numbers the Delivery buttons set before they became moods. */
const OLD_PRESETS: ReadonlyArray<{ mood: VoiceMood; rate: number; pitch: number; volume: number }> =
  [
    { mood: "gentle", rate: 0.93, pitch: 1.04, volume: 0.95 },
    { mood: "cheerful", rate: 1.06, pitch: 1.04, volume: 1 },
    { mood: "calm", rate: 0.92, pitch: 0.96, volume: 0.95 },
  ];
/** The two local styles that were moods in disguise. */
const OLD_STYLES: Record<string, VoiceMood> = {
  "friday-bright": "cheerful",
  "friday-calm": "calm",
};
export const VOICE_PRESET_VERSION = 2;

/**
 * Move a saved voice to today's shape, once for each step. Step 1: the first shipped numbers become the neutral ones.
 * Step 2: a Delivery button that was pressed, or a "bright" or "calm" local style, becomes the mood it meant. Anything
 * the owner changed himself (even one slider) is left exactly as it is, and a mood he already chose wins.
 */
export function upgradeVoiceDefaults<T extends Partial<VoicePreferences>>(
  voice: T,
): { voice: T; changed: boolean } {
  const from = voice.voicePresetVersion ?? 0;
  if (from >= VOICE_PRESET_VERSION) return { voice, changed: false };
  const at = (row: { rate: number; pitch: number; volume: number }) =>
    voice.rate === row.rate && voice.pitch === row.pitch && voice.volume === row.volume;
  const pressed = OLD_PRESETS.find(at);
  const styled = OLD_STYLES[String(voice.localVoiceStyle ?? "")];
  const neutral = (from < 1 && at(OLD_DEFAULT)) || pressed !== undefined;
  const mood = voice.voiceMood || pressed?.mood || styled;
  return {
    voice: {
      ...voice,
      ...(neutral
        ? {
            rate: NEUTRAL_DELIVERY.rate,
            pitch: NEUTRAL_DELIVERY.pitch,
            volume: NEUTRAL_DELIVERY.volume,
          }
        : {}),
      ...(mood ? { voiceMood: mood } : {}),
      ...(styled ? { localVoiceStyle: "" } : {}),
      voicePresetVersion: VOICE_PRESET_VERSION,
    },
    changed: true,
  };
}

/** The Edge neural pitch offset, in Hz, for the pitch multiplier (1 = the voice's own pitch). Clamped to ±40 Hz. */
export function pitchOffsetHz(pitch: number): number {
  const value = Number(pitch);
  if (!Number.isFinite(value)) return 0;
  return Math.max(-40, Math.min(40, Math.round((value - 1) * 150)));
}
