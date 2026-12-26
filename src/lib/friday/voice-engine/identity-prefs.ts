/**
 * The small, import-free part of the voice identity that the preferences store needs to clean what it saves. It lives
 * apart from the identity code so the first screen (which reads preferences) does not pull in the voice engines.
 */

/**
 * Every engine FRIDAY can speak with, as one id vocabulary for the identity layer, the profile and the manual picker.
 * `supertonic` is FRIDAY Voice (her own, on this PC); `edge` is the online Neural voice; `sapi` is the Windows voice
 * made in the main process and `browser` the page's own speech synthesis.
 */
export const SPEAKING_ENGINE_IDS = [
  "supertonic",
  "hindi-light",
  "kokoro",
  "edge",
  "sarvam",
  "azure-speech",
  "sapi",
  "browser",
] as const;
export type SpeakingEngineId = (typeof SPEAKING_ENGINE_IDS)[number];

/** The manual engine pick: automatic (the ladder) or one engine. */
export type SpeakingPick = "auto" | SpeakingEngineId;

/** The one mood list. A mood picks the voice clip or recipe, the pace and pitch, and how she words the answer. */
export const VOICE_MOODS = ["playful", "cheerful", "gentle", "calm", "natural"] as const;
export type VoiceMood = (typeof VOICE_MOODS)[number];

/** The names two moods had before; a stored one keeps its sound. */
const FORMER_MOODS: Record<string, VoiceMood> = { warm: "gentle", bright: "cheerful" };

export const LOUDNESS_TRIM_MAX_DB = 6;

/** A voice id per engine and language the owner may keep (Settings > Voice, the per-engine voice map). */
export type EngineVoiceMap = Partial<
  Record<SpeakingEngineId, Partial<Record<"hi" | "en", string>>>
>;

export const cleanMood = (value: unknown): VoiceMood | "" =>
  (VOICE_MOODS as readonly unknown[]).includes(value)
    ? (value as VoiceMood)
    : typeof value === "string" && Object.hasOwn(FORMER_MOODS, value)
      ? FORMER_MOODS[value]!
      : "";

/** A voice id as stored: a short plain token, no control characters, no markup. */
export function cleanVoiceId(value: unknown): string {
  return typeof value === "string"
    ? value
        .replace(/[\p{Cc}\p{Cf}<>&"']/gu, "")
        .trim()
        .slice(0, 80)
    : "";
}

const isEngineId = (value: unknown): value is SpeakingEngineId =>
  typeof value === "string" && (SPEAKING_ENGINE_IDS as readonly string[]).includes(value);

/** Any stored or imported shape as a safe per-engine voice map (unknown engines, languages and bad ids dropped). */
export function sanitizeEngineVoices(raw: unknown): EngineVoiceMap {
  const out: EngineVoiceMap = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [engine, byLanguage] of Object.entries(raw as Record<string, unknown>)) {
    if (!isEngineId(engine) || !byLanguage || typeof byLanguage !== "object") continue;
    const row = byLanguage as Record<string, unknown>;
    const entry: Partial<Record<"hi" | "en", string>> = {};
    for (const code of ["hi", "en"] as const) {
      const id = cleanVoiceId(row[code]);
      if (id) entry[code] = id;
    }
    if (entry.hi || entry.en) out[engine] = entry;
  }
  return out;
}

export function sanitizeLoudnessTrim(raw: unknown): number {
  const n = typeof raw === "string" && raw.trim() !== "" ? Number(raw) : raw;
  if (typeof n !== "number" || !Number.isFinite(n)) return 0;
  return Math.round(Math.min(LOUDNESS_TRIM_MAX_DB, Math.max(-LOUDNESS_TRIM_MAX_DB, n)) * 10) / 10;
}

export function sanitizeSpeakingPick(raw: unknown): SpeakingPick {
  return isEngineId(raw) ? raw : "auto";
}
