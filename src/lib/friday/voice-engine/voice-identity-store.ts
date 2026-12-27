/**
 * FRIDAY · where the voice identity settings live.
 *
 * Four settings belong to the identity, and each has one stored key in the voice preferences the app already keeps
 * (no second store). The keys are declared here for the Settings page to bind; until the preferences store lists
 * them (its sanitiser keeps only the fields it knows), a value set here is kept for this session only and
 * `saveIdentityPatch` says so, so a control never claims a saved choice that was dropped.
 *
 *   - `engineVoices`  per-engine voice map: `{ [engine]: { hi?: voiceId, en?: voiceId } }`, default `{}`.
 *   - `voiceMood`     "playful" | "cheerful" | "gentle" | "calm" | "natural" | "" (Auto: the style FRIDAY already stores, else the mood of the turn), default "".
 *   - `loudnessTrimDb` the owner's loudness trim, -6 to +6 dB, default 0.
 *   - `speakingEngine` the manual engine pick: "auto" (the ladder, default) or one engine id, default "auto".
 *
 * Pure functions plus one small in-memory fallback; the preferences port is injected.
 */
import type { SpeakingEngineId } from "../tts-ladder";
import {
  sanitizeEngineVoices,
  sanitizeLoudnessTrim,
  sanitizeSpeakingPick,
  type SpeakingPick,
} from "./identity-prefs";
export { sanitizeEngineVoices, sanitizeLoudnessTrim, sanitizeSpeakingPick, type SpeakingPick };
import {
  cleanMood,
  cleanVoiceId,
  DEFAULT_IDENTITY_SETTINGS,
  LOUDNESS_TRIM_MAX_DB,
  type EngineVoiceMap,
  type IdentitySettings,
  type VoiceMood,
} from "./identity-for";
import { factorToSemitones } from "./friday-voice-profile";
import { turnMood } from "./spoken-manner";

/** The preference keys of the identity (voice preferences). Names are part of the contract with Settings. */
export const IDENTITY_PREF_KEYS = {
  engineVoices: "engineVoices",
  voiceMood: "voiceMood",
  loudnessTrimDb: "loudnessTrimDb",
  speakingEngine: "speakingEngine",
} as const;

export const IDENTITY_PREF_DEFAULTS = {
  engineVoices: {} as EngineVoiceMap,
  voiceMood: "" as VoiceMood | "",
  loudnessTrimDb: 0,
  speakingEngine: "auto" as SpeakingPick,
};

export type IdentityPatch = Partial<{
  engineVoices: EngineVoiceMap;
  voiceMood: VoiceMood | "";
  loudnessTrimDb: number;
  speakingEngine: SpeakingPick;
}>;

/** What this session holds when the preferences store does not yet keep a key (cleared by `resetIdentitySession`). */
let session: IdentityPatch = {};
export const resetIdentitySession = (): void => {
  session = {};
};

/** The identity settings from the voice preferences, with the session values for keys the store does not keep. */
export function identitySettingsFromPrefs(voice: Record<string, unknown>): IdentitySettings {
  const has = (key: string): boolean => Object.prototype.hasOwnProperty.call(voice, key);
  const factor = typeof voice["pitch"] === "number" ? voice["pitch"] : 1;
  const rate =
    typeof voice["rate"] === "number" && Number.isFinite(voice["rate"]) ? voice["rate"] : 1;
  return {
    ...DEFAULT_IDENTITY_SETTINGS,
    rate,
    pitchSt: factorToSemitones(factor),
    localVoiceStyle: typeof voice["localVoiceStyle"] === "string" ? voice["localVoiceStyle"] : "",
    voiceMood: has("voiceMood") ? cleanMood(voice["voiceMood"]) : (session.voiceMood ?? ""),
    autoMood: turnMood(),
    engineVoices: has("engineVoices")
      ? sanitizeEngineVoices(voice["engineVoices"])
      : (session.engineVoices ?? {}),
    loudnessTrimDb: has("loudnessTrimDb")
      ? sanitizeLoudnessTrim(voice["loudnessTrimDb"])
      : (session.loudnessTrimDb ?? 0),
    hindiVoice: typeof voice["hindiVoice"] === "string" ? voice["hindiVoice"] : "",
    englishVoice: typeof voice["englishVoice"] === "string" ? voice["englishVoice"] : "",
  };
}

/** The manual engine pick from the preferences (or this session), "auto" when none. */
export function speakingPickFromPrefs(voice: Record<string, unknown>): SpeakingPick {
  return Object.prototype.hasOwnProperty.call(voice, "speakingEngine")
    ? sanitizeSpeakingPick(voice["speakingEngine"])
    : (session.speakingEngine ?? "auto");
}

/** A new map with one engine's voice for one language set (an empty id clears it). Pure. */
export function withEngineVoice(
  map: EngineVoiceMap,
  engine: SpeakingEngineId,
  language: "hi" | "en",
  voiceId: string,
): EngineVoiceMap {
  const next = sanitizeEngineVoices(map);
  const id = cleanVoiceId(voiceId);
  const entry = { ...(next[engine] ?? {}) };
  if (id) entry[language] = id;
  else delete entry[language];
  if (entry.hi || entry.en) next[engine] = entry;
  else delete next[engine];
  return next;
}

/** The port the app gives: write a patch to the voice preferences and read the voice preferences back. */
export type IdentityPrefsPort = {
  write: (patch: Record<string, unknown>) => void;
  read: () => Record<string, unknown>;
};

export type SaveResult = {
  /** The value is in effect now (this session at least). */
  applied: true;
  /** The preferences store kept it, so it is there after a restart. False until the store lists the key. */
  persisted: boolean;
  /** Plain words for the page when it did not persist. */
  note: string;
};

/** Clean, apply and (where the store keeps the key) save one patch; says honestly whether it will survive a restart. */
export function saveIdentityPatch(patch: IdentityPatch, port: IdentityPrefsPort): SaveResult {
  const clean: IdentityPatch = {};
  if (patch.engineVoices !== undefined)
    clean.engineVoices = sanitizeEngineVoices(patch.engineVoices);
  if (patch.voiceMood !== undefined) clean.voiceMood = cleanMood(patch.voiceMood);
  if (patch.loudnessTrimDb !== undefined)
    clean.loudnessTrimDb = sanitizeLoudnessTrim(patch.loudnessTrimDb);
  if (patch.speakingEngine !== undefined)
    clean.speakingEngine = sanitizeSpeakingPick(patch.speakingEngine);
  session = { ...session, ...clean };
  try {
    port.write(clean as Record<string, unknown>);
  } catch {
    return { applied: true, persisted: false, note: "Kept for this session; saving failed." };
  }
  const back = port.read();
  const kept = (Object.keys(clean) as Array<keyof IdentityPatch>).every(
    (key) =>
      Object.prototype.hasOwnProperty.call(back, key) &&
      JSON.stringify(back[key]) === JSON.stringify(clean[key]),
  );
  return {
    applied: true,
    persisted: kept,
    note: kept ? "" : "Kept for this session; the settings store does not save this yet.",
  };
}
