/**
 * FRIDAY · Settings, Voice, the FRIDAY voice card: what the card says and writes (pure).
 *
 * One identity, every engine. The card shows the engine and voice that really spoke last, the engine that would speak
 * with no network, the mood, the loudness trim and one voice per engine and language. The functions here read the
 * facts the page hands in (nothing here reads a store, a device or the network) and build the voice patches, so the
 * page only draws them and a test can run each rule.
 */
import {
  VOICE_MOODS,
  type EngineVoiceMap,
  type VoiceMood,
} from "@/lib/friday/voice-engine/identity-for";
import { LOUDNESS_TRIM_MAX_DB } from "@/lib/friday/voice-engine/identity-for";
import {
  speakingEngineRows,
  type EngineFacts,
  type SpeakingEngineRow,
} from "@/lib/friday/voice-engine/speaking-engines";
import { withEngineVoice } from "@/lib/friday/voice-engine/voice-identity-store";
import type { VoiceOption } from "@/lib/friday/voice-engine/voice-preview";
import type { SpeakingEngineId } from "@/lib/friday/tts-ladder";
import type { VoicePreferences } from "@/lib/friday/preferences";

export const MOOD_OPTIONS: ReadonlyArray<{ id: VoiceMood | ""; label: string; hint: string }> = [
  {
    id: "",
    label: "Auto (the local voice style)",
    hint: "Reads the style the local voice already has.",
  },
  { id: "natural", label: "Natural", hint: "Even and plain." },
  { id: "warm", label: "Warm", hint: "A little softer and slower." },
  { id: "bright", label: "Bright", hint: "A little lighter and quicker." },
  { id: "calm", label: "Calm", hint: "Lower and steady." },
];

/** The moods the card offers are exactly the moods the identity knows. */
export const MOOD_IDS: readonly string[] = ["", ...VOICE_MOODS];

export const LOUDNESS_TRIM_RANGE = {
  min: -LOUDNESS_TRIM_MAX_DB,
  max: LOUDNESS_TRIM_MAX_DB,
  step: 0.5,
} as const;

/**
 * The engine that would speak with no network: the first voice that is on this PC and can speak now, in the order the
 * ladder walks. Online voices are never the answer; with nothing on this PC able to speak it says so.
 */
export function offlineFallback(facts: EngineFacts): {
  engine: SpeakingEngineId | null;
  line: string;
} {
  const rows = speakingEngineRows({ ...facts, online: false });
  const local = rows.find((row) => row.privacy === "on-device" && row.available);
  return local
    ? { engine: local.id, line: `If offline: ${local.label}.` }
    : {
        engine: null,
        line: "If offline: no voice on this PC can speak yet; captions would carry the reply.",
      };
}

/** The voices of a list that can speak one language (a voice listed for both languages counts for each). */
export function voicesForLanguage(
  voices: readonly VoiceOption[],
  language: "hi" | "en",
): VoiceOption[] {
  return voices.filter((voice) => {
    const lang = voice.language.toLowerCase();
    return lang === "" || lang.includes(language) || lang === "hi+en";
  });
}

/**
 * What picking one voice writes. The per-engine map is the identity's one source; the online Neural voice also keeps
 * the Hindi and English voice choices of the older rows in step (they are the same behaviour), so the two never differ.
 */
export function engineVoicePatch(
  voice: Pick<VoicePreferences, "engineVoices" | "hindiVoice" | "englishVoice">,
  engine: SpeakingEngineId,
  language: "hi" | "en",
  voiceId: string,
): Partial<VoicePreferences> {
  const map: EngineVoiceMap = withEngineVoice(voice.engineVoices ?? {}, engine, language, voiceId);
  const patch: Partial<VoicePreferences> = { engineVoices: map };
  if (engine === "edge" && voiceId) {
    if (language === "hi") patch.hindiVoice = voiceId;
    else patch.englishVoice = voiceId;
  }
  return patch;
}

/** The voice the map holds for one engine and language ("" when none: the engine's own default speaks). */
export const engineVoiceOf = (
  map: EngineVoiceMap | undefined,
  engine: SpeakingEngineId,
  language: "hi" | "en",
): string => map?.[engine]?.[language] ?? "";

/** The engines the voice map offers a picker for: every visible row (a hidden paid row is left out). */
export function mapEngines(rows: readonly SpeakingEngineRow[]): SpeakingEngineRow[] {
  return rows.filter((row) => !row.hidden);
}

/** Plain words for the loudness trim. */
export function loudnessLine(db: number): string {
  if (!Number.isFinite(db) || db === 0) return "0 dB (the shared level)";
  return `${db > 0 ? "+" : ""}${db.toFixed(1)} dB`;
}
