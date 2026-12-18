/**
 * FRIDAY · the voice engine mode (Local, Cloud, Hybrid, Auto) and what each mode allows (pure).
 *
 * One word per install, `voice.engineMode`, set from Settings > Voice. It never widens a permission on its own:
 * every gate that existed stays (cloud voice switched on, provider allowed, a key saved in the main process, privacy
 * mode off, the billing firewall, the quota), and the mode only narrows or orders what those gates leave open.
 *   · local  no cloud request of any kind; speech is heard and spoken on this PC;
 *   · cloud  the cloud lane that passes every gate is the first choice, local is the safety net when none passes;
 *   · hybrid local first; the cloud is asked only for a clip the local ear was not sure about, while the quota lasts;
 *   · auto   today's behaviour: this PC's hardware profile and the router decide, local by default.
 * Privacy mode and SENSITIVE text always force local, in every mode. The mode is never read to choose a model: model
 * choice stays in the router after both firewalls.
 */

export const ENGINE_MODE_PICKS = ["auto", "local", "cloud", "hybrid"] as const;
export type EngineMode = (typeof ENGINE_MODE_PICKS)[number];

export const ENGINE_MODE_DEFAULT: EngineMode = "auto";

/** An unknown or missing word reads `auto`, the order FRIDAY always had. */
export function sanitizeEngineMode(value: unknown): EngineMode {
  return (ENGINE_MODE_PICKS as readonly unknown[]).includes(value)
    ? (value as EngineMode)
    : ENGINE_MODE_DEFAULT;
}

/**
 * The mode an install that has no `engineMode` yet starts in, read once from the older cloud voice switches: cloud on
 * with local off was cloud-first, cloud on with local on was local with a cloud fallback (hybrid), everything else
 * stays `auto` (cloud off means no cloud call either way).
 */
export function engineModeFromCloudPrefs(
  cloud: { cloudEnabled?: unknown; localEnabled?: unknown } | null | undefined,
): EngineMode {
  if (!cloud || typeof cloud !== "object" || cloud.cloudEnabled !== true) return "auto";
  return cloud.localEnabled === false ? "cloud" : "hybrid";
}

/**
 * The two stages of a voice turn that each have their own mode: the ear (listening, speech to text) and the speaker
 * (speaking, text to speech). They are stored as `voice.earMode` and `voice.speakerMode`. The older single word,
 * `voice.engineMode`, is kept only as the value an install saved before the split starts both stages from.
 */
export const VOICE_STAGES = ["ear", "speaker"] as const;
export type VoiceStage = (typeof VOICE_STAGES)[number];

/** The words an answer carries when a stage stayed on this PC, so the page can show why instead of switching silently. */
export const STAYED_LOCAL_NOTE = {
  sensitive: "stayed local, sensitive",
  privacy: "stayed local, privacy mode",
  local: "stayed local, voice mode is Local",
} as const;
export type StayedLocalReason = keyof typeof STAYED_LOCAL_NOTE;

/**
 * The mode of one stage from the stored voice preferences. A stage word that is missing reads the legacy
 * `engineMode`, and a missing legacy word reads `auto`, so an install saved before the split behaves as it did.
 */
export function stageMode(
  voice: { earMode?: unknown; speakerMode?: unknown; engineMode?: unknown } | null | undefined,
  stage: VoiceStage,
): EngineMode {
  const own = stage === "ear" ? voice?.earMode : voice?.speakerMode;
  const picked = (ENGINE_MODE_PICKS as readonly unknown[]).includes(own) ? own : voice?.engineMode;
  return sanitizeEngineMode(picked);
}

/** Why a stage stays on this PC for the given facts, or null when the mode leaves the cloud open. */
export function stayedLocalReason(
  mode: unknown,
  facts: { privacyMode?: boolean; sensitive?: boolean } = {},
): StayedLocalReason | null {
  if (facts.privacyMode === true) return "privacy";
  if (facts.sensitive === true) return "sensitive";
  return sanitizeEngineMode(mode) === "local" ? "local" : null;
}

/** What a mode allows before the per-call gates (consent, key, privacy, billing, quota) are asked. */
export type ModeGates = {
  mode: EngineMode;
  /** A cloud lane may be considered at all. */
  cloudAllowed: boolean;
  /** The cloud lane is tried before the local one. */
  cloudFirst: boolean;
  /** Local runs first and the cloud is asked only for a hard clip. */
  cloudOnHardOnly: boolean;
  /** The local engine may answer (false only for a cloud-only call that has nothing local to fall back on). */
  localAllowed: boolean;
  reason: string;
};

export function modeGates(
  modeInput: unknown,
  facts: { privacyMode?: boolean; sensitive?: boolean } = {},
): ModeGates {
  const mode = sanitizeEngineMode(modeInput);
  if (facts.privacyMode === true || facts.sensitive === true || mode === "local") {
    return {
      mode,
      cloudAllowed: false,
      cloudFirst: false,
      cloudOnHardOnly: false,
      localAllowed: true,
      reason:
        facts.privacyMode === true
          ? "privacy mode keeps this on the PC"
          : facts.sensitive === true
            ? "sensitive content stays on the PC"
            : "voice mode is Local",
    };
  }
  return {
    mode,
    cloudAllowed: true,
    cloudFirst: mode === "cloud",
    cloudOnHardOnly: mode === "hybrid",
    localAllowed: true,
    reason:
      mode === "cloud"
        ? "voice mode is Cloud: an allowed lane first, local when none passes"
        : mode === "hybrid"
          ? "voice mode is Hybrid: local first, cloud for a hard clip"
          : "voice mode is Auto: this PC and the router decide",
  };
}

/** Which of the pieces of one voice turn a mode may send off this PC, for the status line of the page. */
export function modeSummary(mode: EngineMode): string {
  switch (mode) {
    case "local":
      return "Everything stays on this PC. No cloud request is ever made.";
    case "cloud":
      return "An allowed cloud lane with a saved key is used first; this PC speaks and listens when none passes.";
    case "hybrid":
      return "This PC listens and speaks first; an allowed cloud lane is asked only for a clip that was hard to hear.";
    default:
      return "FRIDAY decides from this PC's hardware and the router: local by default, cloud only where you allowed it.";
  }
}

/** Hybrid asks the cloud only when the local ear's own confidence is below this (electron/voice-mode.cjs has the same number). */
export const HYBRID_LOW_CONFIDENCE = 0.55;
/** An empty clip whose silence probability is above this is silence, not a hard clip: nothing is uploaded for it. */
export const SILENCE_PROBABILITY = 0.5;

/** A clip the local ear was not sure about: no text with no known reason, or a low own score. */
export function isHardClip(result: {
  text?: string;
  confidence?: number | null | undefined;
  avgLogprob?: number | null | undefined;
  noSpeechProb?: number | null | undefined;
  emptyReason?: string | undefined;
}): boolean {
  const text = String(result.text ?? "").trim();
  if (!text) {
    if (result.emptyReason) return false;
    return typeof result.noSpeechProb === "number" && result.noSpeechProb < SILENCE_PROBABILITY;
  }
  if (typeof result.confidence === "number") return result.confidence < HYBRID_LOW_CONFIDENCE;
  // The decoder's average log probability: below about -1.0 it was unsure.
  if (typeof result.avgLogprob === "number") return result.avgLogprob < -1.0;
  return false;
}

/**
 * What one Auto-mode dictation request tells the main process about the cloud ear. Only Cloud and Hybrid ear mode
 * ever ask for it, privacy mode never does, and a request is a request: the main process still checks the cloud
 * gate (consent, provider, privacy, billing, quota, key), the lane's cooldown and the network, and a refusal there
 * is heard by this PC's ear. Re-read on every utterance, so a mode change applies to the next one.
 *   · `start`: the status asked when listening begins may offer a cloud ear when this PC has none (no wake gate yet);
 *   · `speculative`: an early or provisional read is a guess and is never uploaded;
 *   · `sensitive`: the last turn or reply was sensitive (a secret asked for or said), so the follow-up, a PIN or a
 *     password, is heard by this PC's ear and never offered to a cloud ear;
 *   · otherwise a clip is offered to the cloud only once FRIDAY knows she is being spoken to: the wake word was
 *     heard in the audio, hands-free is on, or a conversation window or an open question is live. Ambient speech
 *     with no wake word never leaves this PC to be checked for one.
 */
export function earLocalOnly(
  voice: { earMode?: unknown; engineMode?: unknown; privacyMode?: unknown } | null | undefined,
  facts: {
    start?: boolean;
    speculative?: boolean;
    wakeHeard?: boolean;
    handsFree?: boolean;
    conversationOpen?: boolean;
    sensitive?: boolean;
  } = {},
): boolean {
  if (voice?.privacyMode === true || facts.speculative === true || facts.sensitive === true) {
    return true;
  }
  const mode = stageMode(voice, "ear");
  if (mode !== "cloud" && mode !== "hybrid") return true;
  if (facts.start === true) return false;
  return !(facts.wakeHeard === true || facts.handsFree === true || facts.conversationOpen === true);
}
