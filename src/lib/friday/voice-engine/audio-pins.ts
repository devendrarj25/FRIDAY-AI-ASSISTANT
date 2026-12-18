/**
 * FRIDAY · the manual override layer of the listening front end (pure, typed).
 *
 * FRIDAY chooses the echo handling, the noise suppression and the turn tuning for each PC on her own (`audio-plan.ts`).
 * Every one of those choices can be pinned by the owner; Auto is the default and a pin never goes past a firewall.
 *
 * Two kinds of pin share one meaning, "the owner chose this, so Auto leaves it alone":
 *   · a stored legacy key that differs from its shipped default (`voice.echoReference`, `voice.ears.pcAudioRef`,
 *     `voice.noiseSuppression`, `voice.ears.denoise`, `voice.ears.vad`, `voice.turn.classifier`, `voice.sttSize`,
 *     `voice.ears.eagerness`) — the keys Settings > Voice already writes, so an install from before this layer keeps
 *     what it had;
 *   · the three keys of `voice.audioPins`, for the picks a legacy key cannot say: the browser's echo control pinned
 *     as it is (never upgraded), echo handling off, the browser's noise filter pinned as it is, and tuning frozen.
 *
 * The preference keys are declared here as constants so no other file spells them twice.
 */

/** The stored keys this layer owns. */
export const AUDIO_PREF_KEYS = {
  pins: "voice.audioPins",
  tuning: "voice.audioTuning",
} as const;

/** `auto`: FRIDAY decides for this PC. `browser`: the browser's own echo control only, never upgraded. `off`: no echo control at all. */
export const ECHO_PINS = ["auto", "browser", "off"] as const;
/** `auto`: FRIDAY decides. `browser`: the browser's own noise filter only, no clean-up copy, never upgraded. */
export const NOISE_PINS = ["auto", "browser"] as const;
/** `auto`: the measured latency may step the ear size and the end-of-speech wait. `frozen`: nothing is stepped. */
export const TUNING_PINS = ["auto", "frozen"] as const;

export type EchoPin = (typeof ECHO_PINS)[number];
export type NoisePin = (typeof NOISE_PINS)[number];
export type TuningPin = (typeof TUNING_PINS)[number];

/** `voice.audioPins` (shape version 1). */
export type AudioPins = {
  v: 1;
  echo: EchoPin;
  noise: NoisePin;
  tuning: TuningPin;
};

export const DEFAULT_AUDIO_PINS: Readonly<AudioPins> = Object.freeze({
  v: 1,
  echo: "auto",
  noise: "auto",
  tuning: "auto",
});

const pickOf = <T extends string>(list: readonly T[], value: unknown, fallback: T): T =>
  (list as readonly unknown[]).includes(value) ? (value as T) : fallback;

/** A missing, partial or hand-edited `voice.audioPins` reads Auto key by key; an unknown word is Auto. */
export function sanitizeAudioPins(input: unknown): AudioPins {
  const src = (input && typeof input === "object" && !Array.isArray(input) ? input : {}) as {
    [K in keyof AudioPins]?: unknown;
  };
  return {
    v: 1,
    echo: pickOf(ECHO_PINS, src.echo, "auto"),
    noise: pickOf(NOISE_PINS, src.noise, "auto"),
    tuning: pickOf(TUNING_PINS, src.tuning, "auto"),
  };
}

/** True when every pin is Auto. */
export const pinsAreAuto = (pins: AudioPins): boolean =>
  pins.echo === "auto" && pins.noise === "auto" && pins.tuning === "auto";

/* ------------------------------------------------------------- what the legacy keys say */

/** The echo handling the two legacy switches read as: `auto` is neither on. */
export type LegacyEcho = "auto" | "own" | "pc" | "both";
/** The noise handling the legacy keys read as: `auto` is the shipped default (browser filter on, no clean-up copy). */
export type LegacyNoise = "auto" | "off" | "gtcrn" | "dpdfnet2";
/**
 * The clean-up engines FRIDAY can run: the two ONNX ones in kernel/denoise_onnx.py. RNNoise was a third name here, but
 * nothing ships or runs it (the wheel is not installed by setup and the streaming ear has no wrapper for it), so it is
 * not a pick any more; a stored `rnnoise` is read as `gtcrn` (`migrateCleanupName`).
 */
export const CLEANUP_ENGINES = ["gtcrn", "dpdfnet2"] as const;
export type CleanupEngine = (typeof CLEANUP_ENGINES)[number];

export const isCleanupEngine = (value: unknown): value is CleanupEngine =>
  (CLEANUP_ENGINES as readonly unknown[]).includes(value);

/** The name a stored clean-up pick reads as: the retired `rnnoise` becomes the small engine that is actually installed (`gtcrn`). */
export const migrateCleanupName = <T>(value: T): T | "gtcrn" =>
  value === "rnnoise" ? "gtcrn" : value;

export function legacyEchoOf(keys: { echoReference?: unknown; pcAudioRef?: unknown }): LegacyEcho {
  const own = keys.echoReference === true;
  const pc = keys.pcAudioRef === true;
  return own && pc ? "both" : own ? "own" : pc ? "pc" : "auto";
}

export function legacyNoiseOf(keys: {
  noiseSuppression?: unknown;
  denoise?: unknown;
}): LegacyNoise {
  const denoise = migrateCleanupName(keys.denoise);
  if (isCleanupEngine(denoise)) return denoise;
  return keys.noiseSuppression === false ? "off" : "auto";
}

/* ------------------------------------------------------------- the typed API a page or a script writes through */

/** The slice of `voice` the pin API reads. */
export type PinnableVoice = {
  audioPins?: unknown;
  echoReference?: unknown;
  noiseSuppression?: unknown;
  ears?: { pcAudioRef?: unknown; denoise?: unknown } | null | undefined;
};

/** The voice patch for one pin. It writes the pin and the legacy keys it implies, so the other rows read the same pick. */
export type PinPatch = {
  audioPins: AudioPins;
  echoReference?: boolean;
  noiseSuppression?: boolean;
  ears?: Record<string, unknown>;
};

/** What the owner picked for the echo, as the page sees it: the pin, or the legacy pick when one is stored. */
export type EchoPick = "auto" | "browser" | "off" | "own" | "pc" | "both";
export type NoisePick = "auto" | "browser" | "off" | CleanupEngine;

/** The echo pick the stored keys say. A legacy pick wins over a pin of `browser`/`off`: it is the later, more specific write. */
export function echoPickOf(voice: PinnableVoice): EchoPick {
  const legacy = legacyEchoOf({
    echoReference: voice.echoReference,
    pcAudioRef: voice.ears?.pcAudioRef,
  });
  if (legacy !== "auto") return legacy;
  return sanitizeAudioPins(voice.audioPins).echo;
}

/** The noise pick the stored keys say; the same precedence as the echo. */
export function noisePickOf(voice: PinnableVoice): NoisePick {
  const legacy = legacyNoiseOf({
    noiseSuppression: voice.noiseSuppression,
    denoise: voice.ears?.denoise,
  });
  if (legacy !== "auto") return legacy;
  return sanitizeAudioPins(voice.audioPins).noise;
}

export const tuningPinOf = (voice: PinnableVoice): TuningPin =>
  sanitizeAudioPins(voice.audioPins).tuning;

/** The patch that sets the echo pick. `auto` clears the pin and both legacy switches. */
export function echoPinPatch(pick: EchoPick, voice: PinnableVoice): PinPatch {
  const pins = sanitizeAudioPins(voice.audioPins);
  const ears: Record<string, unknown> = { ...(voice.ears ?? {}) };
  const next: AudioPins = { ...pins, echo: pick === "browser" || pick === "off" ? pick : "auto" };
  ears["pcAudioRef"] = pick === "pc" || pick === "both";
  return { audioPins: next, echoReference: pick === "own" || pick === "both", ears };
}

/** The patch that sets the noise pick. `auto` clears the pin and puts the browser filter and the clean-up copy back. */
export function noisePinPatch(pick: NoisePick, voice: PinnableVoice): PinPatch {
  const pins = sanitizeAudioPins(voice.audioPins);
  const ears: Record<string, unknown> = { ...(voice.ears ?? {}) };
  const next: AudioPins = { ...pins, noise: pick === "browser" ? "browser" : "auto" };
  ears["denoise"] = isCleanupEngine(pick) ? pick : "off";
  return { audioPins: next, noiseSuppression: pick !== "off", ears };
}

/** The patch that freezes or releases the measured tuning. */
export function tuningPinPatch(pick: TuningPin, voice: PinnableVoice): { audioPins: AudioPins } {
  return { audioPins: { ...sanitizeAudioPins(voice.audioPins), tuning: pick } };
}

/** The patch that puts every pin back on Auto (the legacy keys are the other rows' to reset). */
export const resetPinsPatch = (): { audioPins: AudioPins } => ({
  audioPins: { ...DEFAULT_AUDIO_PINS },
});
