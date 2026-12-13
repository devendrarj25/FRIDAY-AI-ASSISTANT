/**
 * FRIDAY · the voice engine mode in the main process (Local, Cloud, Hybrid, Auto).
 *
 * The same words and rules as src/lib/friday/voice-engine/voice-mode.ts (a test keeps the two in step). The mode
 * lives in the voice preferences file (`voice.engineMode`); this module reads it, never writes it, and only ever
 * NARROWS what the existing gates leave open: cloud voice switched on, the provider on the allowed list, privacy mode
 * off, the billing firewall (a lane that costs money or has no free-allowance proof is refused until paid access is
 * on), a key saved in the credential store. Privacy mode and SENSITIVE text force local in every mode. Model choice
 * is not made here: it stays in kernel/router.py after both firewalls.
 */
const { classify } = require("./privacy-firewall.cjs");

const MODES = Object.freeze(["auto", "local", "cloud", "hybrid"]);
const DEFAULT_MODE = "auto";

const sanitizeMode = (value) => (MODES.includes(value) ? value : DEFAULT_MODE);

/** Hybrid asks the cloud only when the local ear's own confidence is below this (the TS twin has the same number). */
const HYBRID_LOW_CONFIDENCE = 0.55;
/** An empty clip whose silence probability is above this is silence, not a hard clip: nothing is uploaded for it. */
const SILENCE_PROBABILITY = 0.5;

/** The cloud lanes this main process can transcribe through (electron/stt.cjs CLOUD_STT) with their wire names. */
const CLOUD_STT_LANES = Object.freeze([
  { id: "openai", label: "OpenAI speech to text" },
  { id: "groq", label: "Groq Whisper" },
]);

/** What a mode allows before the per-call gates; privacy mode and sensitive text always win. */
function modeGates(modeInput, facts = {}) {
  const mode = sanitizeMode(modeInput);
  if (facts.privacyMode === true || facts.sensitive === true || mode === "local") {
    return {
      mode,
      cloudAllowed: false,
      cloudFirst: false,
      cloudOnHardOnly: false,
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
    reason: `voice mode is ${mode}`,
  };
}

/** A clip the local ear was not sure about: no text with no known reason, or a low own score. */
function isHardClip(result) {
  const text = String(result?.text ?? "").trim();
  if (!text) {
    if (result?.emptyReason) return false;
    return typeof result?.noSpeechProb === "number" && result.noSpeechProb < SILENCE_PROBABILITY;
  }
  if (typeof result?.confidence === "number") return result.confidence < HYBRID_LOW_CONFIDENCE;
  if (typeof result?.avgLogprob === "number") return result.avgLogprob < -1.0;
  return false;
}

/**
 * @param {{
 *   prefs: () => any,
 *   paidUnlocked?: () => boolean,
 *   costsMoney?: (provider: string) => boolean,
 *   hasCloudKey?: (provider: string) => boolean,
 *   localState?: () => Promise<{ stt?: object, tts?: object }>,
 * }} deps
 */
function createVoiceMode({
  prefs,
  paidUnlocked = () => false,
  costsMoney = () => true,
  hasCloudKey = () => false,
  localState = async () => ({}),
}) {
  const voice = () => {
    try {
      return prefs() || {};
    } catch {
      return {};
    }
  };
  const mode = () => sanitizeMode(voice().engineMode);

  /** The settings part of a cloud speech-to-text gate. `{ ok: true }` or the plain reason it is refused. */
  function sttGate(provider, facts = {}) {
    const v = voice();
    const gates = modeGates(v.engineMode, { privacyMode: v.privacyMode === true, ...facts });
    if (!gates.cloudAllowed) return { ok: false, reason: gates.reason };
    const cloud = v.cloudVoice || {};
    if (cloud.cloudEnabled !== true) return { ok: false, reason: "cloud voice is switched off" };
    if (!Array.isArray(cloud.allowedProviders) || !cloud.allowedProviders.includes(provider))
      return { ok: false, reason: "that provider is not on the allowed list" };
    let paidOff = true;
    try {
      paidOff = costsMoney(provider) === true && paidUnlocked() !== true;
    } catch {
      paidOff = true;
    }
    if (paidOff)
      return { ok: false, reason: "paid access is off (this lane costs money or is unproven)" };
    if (!hasCloudKey(provider)) return { ok: false, reason: "no key is saved for that provider" };
    return { ok: true, reason: gates.reason };
  }

  /** A transcript the privacy firewall calls SENSITIVE is never sent on for a second, cloud opinion. */
  const textIsSensitive = (text) => {
    try {
      return classify(String(text || "")).level === "sensitive";
    } catch {
      return true;
    }
  };

  /**
   * What the owner would see on the mode page: the mode, the cloud lanes that are visible under the billing firewall
   * (a lane that costs money, or has no free-allowance proof, is not listed until paid access is on) with whether
   * each one can be used right now, and the local pieces as the speech runtime reports them.
   */
  async function status() {
    const v = voice();
    const picked = mode();
    const paid = (() => {
      try {
        return paidUnlocked() === true;
      } catch {
        return false;
      }
    })();
    const lanes = [];
    let hiddenLanes = 0;
    for (const lane of CLOUD_STT_LANES) {
      const costs = costsMoney(lane.id) === true;
      if (costs && !paid) {
        hiddenLanes += 1;
        continue;
      }
      const gate = sttGate(lane.id);
      lanes.push({
        id: lane.id,
        label: lane.label,
        kind: "stt",
        keySaved: hasCloudKey(lane.id),
        state: gate.ok ? "ready" : "blocked",
        why: gate.ok ? "" : gate.reason,
      });
    }
    let local = {};
    try {
      local = (await localState()) || {};
    } catch {
      local = {};
    }
    return {
      ok: true,
      mode: picked,
      privacyMode: v.privacyMode === true,
      paidAccess: paid,
      hiddenLanes,
      lanes,
      local,
    };
  }

  return { mode, sttGate, textIsSensitive, status };
}

module.exports = {
  MODES,
  DEFAULT_MODE,
  HYBRID_LOW_CONFIDENCE,
  CLOUD_STT_LANES,
  sanitizeMode,
  modeGates,
  isHardClip,
  createVoiceMode,
};
