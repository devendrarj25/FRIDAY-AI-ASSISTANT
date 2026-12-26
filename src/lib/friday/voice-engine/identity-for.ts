/**
 * FRIDAY · one identity, every engine.
 *
 * `identityFor(engine, language, settings)` is the single function every speak path asks for the numbers it sends
 * to an engine: the voice id, the pace, the pitch offset, the style, how the delivery tags are written for that
 * engine, and the finishing step (loudness) that makes FRIDAY Voice, the online voice, the system voice and the page's
 * own speech sound like one person. A new engine is one row in `PROFILE_ENGINES`, not a new branch in the speak code.
 *
 *   - Pace: the mood fixes a target pace (words per second against FRIDAY Voice at pace 1.0). FRIDAY Voice multiplies
 *     the recipe's own speed in the kernel, so it is sent `pace * target / recipeScale`; every other engine is sent
 *     `pace * target / paceBias`. One setting therefore gives the same words per second everywhere.
 *   - Pitch: one offset in semitones, bounded by `PITCH_MAX_ST` for every engine, and only where the engine honours
 *     it (`PROFILE_ENGINES[engine].pitch`). Where it is dropped the identity says so in `notes`.
 *   - Tags: FRIDAY Voice reads them, the keyed and system voices get only `[pause:N]` (turned into a break or silence
 *     in the main process, never spoken), the rest get punctuation. A tag is never read aloud.
 *   - Loudness: `finish` names the shared finishing step (the kernel for FRIDAY Voice and Kokoro and the light Hindi
 *     voice, the renderer for a WAV the online voices return, the engine's own volume for the mp3 of the online
 *     Neural voice, nothing for the system voices that expose no samples) and the trim the owner chose.
 *   - `version` is a hash of everything above, folded into every audio cache key, so a change of voice map, mood,
 *     trim or pitch can never replay an old clip.
 *
 * No clock, no storage, no engine call: a pure function of its arguments, tested without a speaker.
 */
import { stripDeliveryTags, keepForSpeech } from "./delivery-tags";
import { factorToSemitones, PROFILE_ENGINES, type ProfileLanguage } from "./friday-voice-profile";
import type { SpeakingEngineId } from "../tts-ladder";
import {
  cleanMood,
  cleanVoiceId,
  LOUDNESS_TRIM_MAX_DB,
  VOICE_MOODS,
  type EngineVoiceMap,
  type VoiceMood,
} from "./identity-prefs";

/** `realtime` is the speech-to-speech path; it is listed so the table is complete, and it is not wired into Auto. */
export type IdentityEngine = SpeakingEngineId | "realtime";

/** The one mood control: it picks the recipe and the matching pace, pitch and delivery on every engine. */
export { VOICE_MOODS, type VoiceMood };

/** The bound on the pitch offset on every engine, in semitones. */
export const PITCH_MAX_ST = 2;
/** The loudness target of the shared finishing step and the owner's trim range (the kernel's `FINISH_*`). */
export const FINISH_TARGET_LUFS = -19;
export { LOUDNESS_TRIM_MAX_DB };

/**
 * Each mood: the recipe FRIDAY Voice speaks with, the pace every engine is brought to (a multiple of the owner's
 * pace), the pitch offset it adds, and the style an engine with styles may take. The recipe speed values mirror
 * `kernel/friday_voice_recipes.json` (`speed_scale`); a test reads that file and fails if they drift.
 */
export const MOODS: Record<
  VoiceMood,
  {
    recipe: "friday" | "friday-bright" | "friday-calm";
    pace: number;
    pitchSt: number;
    azureStyle: string;
  }
> = {
  // Playful and natural leave the voice as it is (no stretch, no pitch step): the words carry the difference.
  playful: { recipe: "friday", pace: 1, pitchSt: 0, azureStyle: "friendly" },
  cheerful: { recipe: "friday-bright", pace: 1, pitchSt: 0.5, azureStyle: "cheerful" },
  gentle: { recipe: "friday-calm", pace: 0.97, pitchSt: 0, azureStyle: "gentle" },
  calm: { recipe: "friday-calm", pace: 0.94, pitchSt: -0.5, azureStyle: "calm" },
  natural: { recipe: "friday", pace: 1, pitchSt: 0, azureStyle: "" },
};

/** The kernel's own speed multiplier of each recipe (`speed_scale` in `friday_voice_recipes.json`). */
export const RECIPE_SPEED_SCALE: Record<string, number> = {
  friday: 0.97,
  "friday-bright": 1,
  "friday-calm": 0.94,
};

/** The mood a stored style reads as when the owner never chose a mood: FRIDAY (default) is playful. */
export function moodFromStyle(style: unknown): VoiceMood {
  if (style === "friday-bright") return "cheerful";
  if (style === "friday-calm") return "calm";
  return "playful";
}

/** A voice picked by itself: a bundled preset or one of the sister voices of FRIDAY Voice Live. It has no mood recipe. */
const PRESET_STYLE = /^(F[1-5]|M[12]|sister-[a-g])$/;

/**
 * The mood in effect: the owner's choice, else the stored style's (a bundled preset is "natural": no recipe pace), else
 * the mood Auto chose for this turn (spoken-manner.ts).
 */
export function moodOf(
  settings: Pick<IdentitySettings, "voiceMood" | "localVoiceStyle" | "autoMood">,
): VoiceMood {
  if (settings.voiceMood) return settings.voiceMood;
  if (settings.autoMood && (!settings.localVoiceStyle || settings.localVoiceStyle === "friday"))
    return settings.autoMood;
  return PRESET_STYLE.test(settings.localVoiceStyle)
    ? "natural"
    : moodFromStyle(settings.localVoiceStyle);
}

export { cleanMood, cleanVoiceId, type EngineVoiceMap };

export type IdentitySettings = {
  /** The owner's pace (the Voice speed setting). */
  rate: number;
  /** The owner's pitch in semitones (the pitch setting read through `factorToSemitones`). */
  pitchSt: number;
  /** The stored local style: "", the recipes, or a bundled preset. */
  localVoiceStyle: string;
  /** The mood the owner chose; "" derives it from `localVoiceStyle`. */
  voiceMood: VoiceMood | "";
  /** The mood Auto chose for the turn being answered, read when the owner chose none. */
  autoMood?: VoiceMood;
  /** The per-engine voice map. */
  engineVoices: EngineVoiceMap;
  /** The owner's loudness trim in dB (-6 to +6). */
  loudnessTrimDb: number;
  /** The owner's existing picks that already name a voice (the online Neural voice per language, the keyed voices). */
  hindiVoice?: string;
  englishVoice?: string;
  sarvamSpeaker?: string;
  azureVoice?: string;
};

export const DEFAULT_IDENTITY_SETTINGS: IdentitySettings = {
  rate: 1,
  pitchSt: 0,
  localVoiceStyle: "",
  voiceMood: "",
  engineVoices: {},
  loudnessTrimDb: 0,
  hindiVoice: "",
  englishVoice: "",
  sarvamSpeaker: "",
  azureVoice: "",
};

export type FinishPlan =
  | { kind: "kernel"; targetLufs: number; trimDb: number }
  | { kind: "renderer"; targetLufs: number; trimDb: number }
  /** The online Neural voice returns mp3 (no decoder here): its level is moved only through the engine's own volume. */
  | { kind: "engine-volume"; targetLufs: number; trimDb: number }
  /** The page's own speech and the system voice expose no samples: nothing to finish. */
  | { kind: "none"; targetLufs: number; trimDb: number };

export type Identity = {
  engine: IdentityEngine;
  language: ProfileLanguage;
  mood: VoiceMood;
  /** The voice id sent to the engine ("" lets the engine pick its own for the language). */
  voiceId: string;
  /** The style sent to the engine (FRIDAY Voice recipe or preset; the Azure speaking style); "" for none. */
  style: string;
  /** The pace value this engine is sent. */
  rate: number;
  /** Words per second against FRIDAY Voice at pace 1.0, the same on every engine for one setting. */
  effectivePace: number;
  /** The pitch offset in semitones this engine honours (0 where it cannot take one). */
  pitchSt: number;
  /** How this engine takes delivery tags (`PROFILE_ENGINES[engine].tags`). */
  textPrep: "keeps" | "silence" | "punctuation";
  finish: FinishPlan;
  /** The owner's loudness trim in dB. */
  gainDb: number;
  /** A hash of every number above, for audio cache keys. */
  version: number;
  /** Plain words about anything the engine did not take (a dropped pitch, a missing language). */
  notes: string[];
};

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, Number.isFinite(value) ? value : 0));
const round = (value: number, places: number): number => {
  const k = 10 ** places;
  return Math.round(value * k) / k;
};

/** "hi-IN", "hi", "en-US" and anything else read as Hindi or English. */
export const identityLanguage = (lang: string | undefined): ProfileLanguage =>
  /^hi/i.test(lang ?? "") ? "hi" : "en";

/** The edge Neural voices and the Azure pair FRIDAY uses when the owner chose none (both female Indian voices). */
export const DEFAULT_ONLINE_VOICE: Record<ProfileLanguage, string> = {
  hi: "hi-IN-SwaraNeural",
  en: "en-IN-NeerjaNeural",
};
const KOKORO_VOICE: Record<ProfileLanguage, string> = { hi: "hf_alpha", en: "af_heart" };

/** The pace this engine is sent for the owner's pace `rate` (one setting, the same words per second everywhere). */
export function paceFor(
  engine: IdentityEngine,
  rate: number,
  mood: VoiceMood,
  style: string,
): number {
  if (engine === "realtime") return clamp(rate, 0.6, 1.6);
  const caps = PROFILE_ENGINES[engine];
  const target = MOODS[mood].pace;
  // FRIDAY Voice: the kernel multiplies the recipe's own speed, so it is divided out here; a preset has none.
  const divisor = engine === "supertonic" ? (RECIPE_SPEED_SCALE[style] ?? 1) : caps.paceBias;
  return round(clamp((rate * target) / divisor, caps.paceRange[0], caps.paceRange[1]), 3);
}

/** The words-per-second multiplier an engine really speaks at for the pace it was sent (the equal-pace check). */
export function effectivePaceOf(engine: IdentityEngine, sent: number, style: string): number {
  if (engine === "realtime") return sent;
  const multiplier =
    engine === "supertonic" ? (RECIPE_SPEED_SCALE[style] ?? 1) : PROFILE_ENGINES[engine].paceBias;
  return round(sent * multiplier, 3);
}

/** 32-bit FNV-1a of a string; used only to make a cache key change when the identity does. */
export function hash32(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** The part of the settings that can change what a clip sounds like (the pace is per clause, so it is not here). */
export function identityVersionOf(settings: IdentitySettings): number {
  const voices: Array<[string, string, string]> = [];
  for (const [engine, byLanguage] of Object.entries(settings.engineVoices).sort(([a], [b]) =>
    a < b ? -1 : 1,
  )) {
    for (const [language, voice] of Object.entries(byLanguage ?? {}).sort(([a], [b]) =>
      a < b ? -1 : 1,
    )) {
      if (voice) voices.push([engine, language, voice]);
    }
  }
  return hash32(
    JSON.stringify([
      "identity-v1",
      voices,
      moodOf(settings),
      settings.localVoiceStyle,
      round(clamp(settings.loudnessTrimDb, -LOUDNESS_TRIM_MAX_DB, LOUDNESS_TRIM_MAX_DB), 1),
      round(clamp(settings.pitchSt, -PITCH_MAX_ST, PITCH_MAX_ST), 2),
      settings.hindiVoice ?? "",
      settings.englishVoice ?? "",
      settings.sarvamSpeaker ?? "",
      settings.azureVoice ?? "",
    ]),
  );
}

function voiceFor(
  engine: IdentityEngine,
  language: ProfileLanguage,
  settings: IdentitySettings,
  style: string,
): string {
  if (engine === "realtime") return "";
  const own = cleanVoiceId(settings.engineVoices[engine]?.[language]);
  if (own) return own;
  switch (engine) {
    case "supertonic":
      return style;
    case "kokoro":
      return KOKORO_VOICE[language];
    case "edge": {
      const pick = language === "hi" ? settings.hindiVoice : settings.englishVoice;
      const neural = typeof pick === "string" && /Neural$/.test(pick);
      return neural && pick.startsWith(language === "hi" ? "hi-" : "en-")
        ? pick
        : DEFAULT_ONLINE_VOICE[language];
    }
    case "azure-speech":
      return cleanVoiceId(settings.azureVoice) || DEFAULT_ONLINE_VOICE[language];
    case "sarvam":
      return cleanVoiceId(settings.sarvamSpeaker);
    default:
      return "";
  }
}

function finishFor(engine: IdentityEngine, trimDb: number): FinishPlan {
  const base = { targetLufs: FINISH_TARGET_LUFS, trimDb };
  if (engine === "supertonic" || engine === "hindi-light" || engine === "kokoro")
    return { kind: "kernel", ...base };
  if (engine === "sarvam" || engine === "azure-speech" || engine === "sapi")
    return { kind: "renderer", ...base };
  if (engine === "edge") return { kind: "engine-volume", ...base };
  return { kind: "none", ...base };
}

/** The identity of FRIDAY's voice on one engine and language, from the owner's settings. */
export function identityFor(
  engine: IdentityEngine,
  language: ProfileLanguage | string,
  settings: IdentitySettings = DEFAULT_IDENTITY_SETTINGS,
  options: { rate?: number } = {},
): Identity {
  const lang = language === "hi" || language === "en" ? language : identityLanguage(language);
  const mood = moodOf(settings);
  const notes: string[] = [];
  const trim = round(
    clamp(settings.loudnessTrimDb, -LOUDNESS_TRIM_MAX_DB, LOUDNESS_TRIM_MAX_DB),
    1,
  );
  const rate = options.rate ?? settings.rate;
  if (engine === "realtime") {
    return {
      engine,
      language: lang,
      mood,
      voiceId: "",
      style: "",
      rate: paceFor(engine, rate, mood, ""),
      effectivePace: clamp(rate, 0.6, 1.6),
      pitchSt: 0,
      textPrep: "punctuation",
      finish: finishFor(engine, trim),
      gainDb: trim,
      version: identityVersionOf(settings),
      notes: [
        "The realtime path is not used by Auto mode in this build; the voice here is the provider's own.",
      ],
    };
  }
  const caps = PROFILE_ENGINES[engine];
  if (!caps.languages.includes(lang)) {
    notes.push(
      `${engine} does not speak ${lang === "hi" ? "Hindi" : "English"}; another engine takes the line.`,
    );
  }

  // The style: FRIDAY Voice speaks the mood's recipe unless the owner pinned a bundled preset; the Azure voices take
  // a speaking style only when the main process finds it in the voice's own list.
  let style = "";
  if (engine === "supertonic") {
    const preset = PRESET_STYLE.test(settings.localVoiceStyle) ? settings.localVoiceStyle : "";
    // A style kept in the per-engine voice map wins over the mood's recipe (the owner's pick for this engine).
    const mapped = cleanVoiceId(settings.engineVoices.supertonic?.[lang]);
    const known = (PROFILE_ENGINES.supertonic.styles as readonly string[]).includes(mapped);
    style = (known && mapped) || preset || MOODS[mood].recipe;
  } else if (engine === "azure-speech") {
    style = MOODS[mood].azureStyle;
  }

  let pitchSt = 0;
  const wantedPitch = clamp(settings.pitchSt + MOODS[mood].pitchSt, -9, 9);
  if (caps.pitch) {
    pitchSt = round(clamp(wantedPitch, -caps.pitchRangeSt, caps.pitchRangeSt), 2);
    if (Math.abs(wantedPitch) > caps.pitchRangeSt)
      notes.push(`Pitch is held to ${caps.pitchRangeSt} semitones on ${engine}.`);
  } else if (Math.abs(wantedPitch) >= 0.01) {
    notes.push(`${engine} cannot change pitch; the pitch setting is left out there.`);
  }
  if (engine === "azure-speech" && style) {
    notes.push("The speaking style is used only when the voice lists it.");
  }

  const sent = paceFor(engine, rate, mood, style);
  const out: Identity = {
    engine,
    language: lang,
    mood,
    voiceId: voiceFor(engine, lang, settings, style),
    style,
    rate: sent,
    effectivePace: effectivePaceOf(engine, sent, style),
    pitchSt,
    textPrep: caps.tags,
    finish: finishFor(engine, trim),
    gainDb: trim,
    version: identityVersionOf(settings),
    notes,
  };
  return out;
}

/**
 * Semitones of a per-clause expression multiplier (a question rises a little) added to the identity's own offset for
 * the engines that honour pitch: the total stays inside the engine's bound. FRIDAY Voice takes the identity's offset
 * only (its recipe already carries the clause expression).
 */
export function pitchWithExpression(identity: Identity, expressionFactor: number): number {
  if (identity.engine === "realtime" || identity.engine === "supertonic") return identity.pitchSt;
  const caps = PROFILE_ENGINES[identity.engine];
  if (!caps.pitch) return 0;
  const extra = factorToSemitones(expressionFactor > 0 ? expressionFactor : 1);
  return round(clamp(identity.pitchSt + extra, -caps.pitchRangeSt, caps.pitchRangeSt), 2);
}

/* ------------------------------------------------------------------ delivery tags */

const CANONICAL_TAGS =
  /[ \t]?\[(?:(pause)(?::(\d{1,4}))?|warm|soft|excited|calm|breath|sigh|laugh-soft|slow|fast)\]/g;

/** A pause tag as punctuation: a short one is a comma, a longer one ends the thought. */
export const pauseAsPunctuation = (ms: number): string => (ms <= 300 ? ", " : ". ");

/**
 * The text of a line for one engine's way of taking delivery tags (see the module header). FRIDAY Voice keeps the
 * tags it reads; the keyed and system voices keep only `[pause:N]` for the main process to turn into a break or
 * silence; the rest get punctuation. Only a line already vouched for as FRIDAY's own words carries tags at all (the
 * caller passes plain text otherwise); a tag in anything else is removed here too, so it is never spoken.
 */
export function prepareTextForEngine(
  text: string,
  engine: IdentityEngine,
  options: { trusted?: boolean } = {},
): string {
  if (!text || !text.includes("[")) return text;
  if (options.trusted === false) return stripDeliveryTags(text);
  const handling = engine === "realtime" ? "punctuation" : PROFILE_ENGINES[engine].tags;
  const kept = keepForSpeech(text);
  if (handling === "keeps") return kept;
  return kept
    .replace(
      CANONICAL_TAGS,
      (
        _whole: string,
        pause: string | undefined,
        ms: string | undefined,
        offset: number,
        full: string,
      ) => {
        if (!pause) return "";
        const wait = ms === undefined ? 300 : Number(ms);
        if (handling === "silence") return ` [pause:${wait}]`;
        // A pause beside punctuation already is one: it adds nothing, and never doubles it ("fine., then").
        const before = full.slice(0, offset).trimEnd().slice(-1);
        const after = full.slice(offset + _whole.length).trimStart()[0] ?? "";
        if (/[.,;:!?…।॥]/.test(before) || /[.,;:!?…।॥]/.test(after)) return "";
        return pauseAsPunctuation(wait).trimEnd();
      },
    )
    .replace(/[ \t]{2,}/g, " ")
    .replace(/ +([,.])/g, "$1")
    .trim();
}
