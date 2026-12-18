/**
 * FRIDAY · the voice engine mode in the main process (Local, Cloud, Hybrid, Auto), one per stage.
 *
 * The same words and rules as src/lib/friday/voice-engine/voice-mode.ts (a test keeps the two in step). The ear
 * (listening) and the speaker (speaking) each have a mode in the voice preferences file (`voice.earMode`,
 * `voice.speakerMode`); an install saved before the split has only `voice.engineMode`, which both stages read until
 * they are set. This module reads them, never writes them, and only ever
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

const STAGES = Object.freeze(["ear", "speaker"]);

/** The words a result carries when a stage stayed on this PC (the TS twin has the same text). */
const STAYED_LOCAL_NOTE = Object.freeze({
  sensitive: "stayed local, sensitive",
  privacy: "stayed local, privacy mode",
  local: "stayed local, voice mode is Local",
});

/** The mode of one stage from the stored voice preferences: its own word, else the legacy `engineMode`, else auto. */
function stageMode(voice, stage) {
  const own = stage === "ear" ? voice?.earMode : voice?.speakerMode;
  return sanitizeMode(MODES.includes(own) ? own : voice?.engineMode);
}

/** Why a stage stays on this PC (a key of STAYED_LOCAL_NOTE), or null when the mode leaves the cloud open. */
function stayedLocalReason(modeInput, facts = {}) {
  if (facts.privacyMode === true) return "privacy";
  if (facts.sensitive === true) return "sensitive";
  return sanitizeMode(modeInput) === "local" ? "local" : null;
}

/**
 * Every cloud lane the mode page can list, by stage. `connected` is true only where this main process really has a
 * request built for it; the rest are listed so the owner sees them but stay closed ("not connected here yet").
 * `unverified` marks a lane whose provider page was not fetched for this table (research record 2026-12-13 in
 * docs/FRIDAY_VOICE_ENGINE.md): such a lane is also a paid lane until proof is read, so it stays hidden until paid
 * access is on (the billing firewall: electron/voice-cloud.cjs PAID_PROVIDERS decides who costs money).
 * A key is only ever read through `hasCloudKey` (Electron safeStorage); nothing here stores or holds one.
 */
const CLOUD_LANES = Object.freeze([
  {
    id: "openai",
    stage: "ear",
    label: "OpenAI speech to text",
    connected: true,
    unverified: false,
  },
  { id: "groq", stage: "ear", label: "Groq Whisper", connected: true, unverified: false },
  {
    id: "sarvam",
    stage: "ear",
    label: "Sarvam speech to text",
    connected: true,
    unverified: false,
  },
  {
    id: "azure-speech",
    stage: "ear",
    label: "Azure Speech to text",
    connected: false,
    unverified: true,
  },
  { id: "sarvam", stage: "speaker", label: "Sarvam voice", connected: true, unverified: false },
  {
    id: "azure-speech",
    stage: "speaker",
    label: "Azure Speech voice",
    connected: true,
    unverified: false,
  },
  {
    id: "google-chirp",
    stage: "speaker",
    label: "Google Chirp 3 HD voice",
    connected: false,
    unverified: true,
  },
  {
    id: "elevenlabs",
    stage: "speaker",
    label: "ElevenLabs voice",
    connected: false,
    unverified: true,
  },
  {
    id: "deepgram",
    stage: "ear",
    label: "Deepgram speech to text",
    connected: false,
    unverified: true,
  },
  {
    id: "cloudflare",
    stage: "ear",
    label: "Cloudflare Workers AI Whisper",
    connected: false,
    unverified: true,
  },
]);

/** The ear lanes only (the older name, kept for callers that listed the speech-to-text lanes). */
const CLOUD_STT_LANES = Object.freeze(CLOUD_LANES.filter((lane) => lane.stage === "ear"));

/** What a mode allows before the per-call gates; privacy mode and sensitive text always win. */
function modeGates(modeInput, facts = {}) {
  const mode = sanitizeMode(modeInput);
  if (facts.privacyMode === true || facts.sensitive === true || mode === "local") {
    const why = stayedLocalReason(mode, facts);
    return {
      mode,
      cloudAllowed: false,
      cloudFirst: false,
      cloudOnHardOnly: false,
      stayedLocal: STAYED_LOCAL_NOTE[why],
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
    stayedLocal: null,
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
 *   realGate?: (provider: string, stage: string) => { ok?: boolean, error?: string },
 *   laneHealth?: () => Record<string, { state: string, retryInS?: number, lastError?: string }>,
 *   localState?: () => Promise<{ stt?: object, tts?: object }>,
 * }} deps
 * `realGate` is the gate the speech engine itself asks before an upload (electron/voice-cloud.cjs `gate`): when it is
 * wired, a lane is Ready only if that gate says yes, so the page can never say Ready where the upload is refused.
 * `laneHealth` is the ear's own cooldown view (electron/stt.cjs `cloudEarLanes`), shown next to each ear lane.
 */
function createVoiceMode({
  prefs,
  paidUnlocked = () => false,
  costsMoney = () => true,
  hasCloudKey = () => false,
  realGate = null,
  laneHealth = () => ({}),
  localState = async () => ({}),
}) {
  const voice = () => {
    try {
      return prefs() || {};
    } catch {
      return {};
    }
  };
  /** The ear's mode (what the speech engine route reads); `speakerMode()` is the speaking stage's. */
  const mode = () => stageMode(voice(), "ear");
  const speakerMode = () => stageMode(voice(), "speaker");

  /** The settings part of a cloud gate for one stage (ear by default). `{ ok: true }` or the plain reason it is refused. */
  function sttGate(provider, facts = {}, stage = "ear") {
    const v = voice();
    const gates = modeGates(stageMode(v, stage), { privacyMode: v.privacyMode === true, ...facts });
    if (!gates.cloudAllowed)
      return { ok: false, reason: gates.reason, stayedLocal: gates.stayedLocal };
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
   * The verdict for one line of one stage before any cloud call: may it leave this PC at all, and when not, the
   * visible note (`stayed local, sensitive` and its siblings). Privacy mode beats SENSITIVE beats the stage mode, and
   * the same words are returned in every mode, so a turn never switches to the PC silently.
   */
  function decide(stage, text = "") {
    const v = voice();
    const sensitive = textIsSensitive(text);
    const gates = modeGates(stageMode(v, stage), {
      privacyMode: v.privacyMode === true,
      sensitive,
    });
    return {
      stage,
      mode: gates.mode,
      cloud: gates.cloudAllowed,
      stayedLocal: gates.stayedLocal,
      reason: gates.reason,
    };
  }

  /**
   * What the owner would see on the mode page: the mode, the cloud lanes that are visible under the billing firewall
   * (a lane that costs money, or has no free-allowance proof, is not listed until paid access is on) with whether
   * each one can be used right now, and the local pieces as the speech runtime reports them.
   */
  async function status() {
    const v = voice();
    const picked = mode();
    const modes = { ear: picked, speaker: speakerMode() };
    const stayed = {};
    for (const stage of STAGES) {
      const why = stayedLocalReason(modes[stage], { privacyMode: v.privacyMode === true });
      stayed[stage] = why ? STAYED_LOCAL_NOTE[why] : null;
    }
    const paid = (() => {
      try {
        return paidUnlocked() === true;
      } catch {
        return false;
      }
    })();
    const lanes = [];
    let hiddenLanes = 0;
    // Keyed lanes the billing firewall keeps hidden, by stage: the page says they wait for paid access.
    const waitingPaid = { ear: [], speaker: [] };
    let health = {};
    try {
      health = laneHealth() || {};
    } catch {
      health = {};
    }
    for (const lane of CLOUD_LANES) {
      const costs = costsMoney(lane.id) === true;
      if (costs && !paid) {
        hiddenLanes += 1;
        if (lane.connected && hasCloudKey(lane.id)) waitingPaid[lane.stage].push(lane.id);
        continue;
      }
      const gate = sttGate(lane.id, {}, lane.stage);
      // The engine's own gate has the last word (it also checks the spend approval, the quotas and the connection).
      let real = null;
      if (gate.ok && lane.connected && realGate) {
        try {
          real = realGate(lane.id, lane.stage) || { ok: false };
        } catch {
          real = { ok: false, error: "the cloud gate could not be read" };
        }
      }
      const open = gate.ok && lane.connected && (real ? real.ok === true : true);
      lanes.push({
        id: lane.id,
        label: lane.label,
        kind: lane.stage === "ear" ? "stt" : "tts",
        stage: lane.stage,
        keySaved: hasCloudKey(lane.id),
        connected: lane.connected,
        unverified: lane.unverified,
        state: open ? "ready" : "blocked",
        why: open
          ? ""
          : !lane.connected
            ? "not connected here yet (unverified: the provider page was not fetched)"
            : gate.ok && real
              ? String(real.error || "the cloud gate refused")
              : gate.reason,
        ...(lane.stage === "ear" && health[lane.id] ? { health: health[lane.id] } : {}),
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
      earMode: modes.ear,
      speakerMode: modes.speaker,
      stayedLocal: stayed,
      privacyMode: v.privacyMode === true,
      paidAccess: paid,
      hiddenLanes,
      waitingPaid,
      lanes,
      local,
    };
  }

  return { mode, speakerMode, sttGate, textIsSensitive, decide, status };
}

module.exports = {
  MODES,
  DEFAULT_MODE,
  HYBRID_LOW_CONFIDENCE,
  CLOUD_STT_LANES,
  CLOUD_LANES,
  STAGES,
  STAYED_LOCAL_NOTE,
  stageMode,
  stayedLocalReason,
  sanitizeMode,
  modeGates,
  isHardClip,
  createVoiceMode,
};
