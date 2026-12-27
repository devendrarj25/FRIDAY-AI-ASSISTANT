/**
 * FRIDAY · Settings, Voice, "Engines (manual)": every engine the owner may pick by hand (pure).
 *
 * Auto stays the default of every row. A manual pick is a stored key the listening and speaking paths read (a key no
 * path reads yet is marked `pending` and said on the page in plain words; today every row is read). Each option carries its state
 * (ready, needs a download, blocked by privacy, needs paid access, not on this PC) and one reason line, taken from the
 * registries and gates FRIDAY already has: the engine registry for the ears, the wake, the noise clean-up, the speech
 * detector and the turn model; the speaking-engine rows for the voices; the speech-size choices for the Whisper sizes.
 * A pick that cannot work now stays chosen but the row says, in `fallbackNote`, what FRIDAY does instead, so nothing
 * fails silently. No pick ever reaches past a firewall: an online option is `blocked-privacy` under Privacy mode or
 * Local mode, and a lane that costs money, or whose cost is unknown, is left out until paid access is on.
 *
 * Nothing here reads a store, a device or the network; the page hands in the facts and writes the patches.
 */
import {
  EAR_PICK_LANGS,
  EARS_DENOISE_PICKS,
  STREAM_ENGINE_PICKS,
  TTS_ENGINE_PICKS,
  type EarEnginePicks,
  type VoicePreferences,
} from "@/lib/friday/preferences";
import { sttChoices, type SpeechBudgetView } from "@/lib/friday/voice-engine/voice-choices";
import {
  speakingEngineRows,
  type EngineFacts as SpeakingFacts,
} from "@/lib/friday/voice-engine/speaking-engines";
import {
  isUsable,
  unusableReason,
  voiceEngineById,
  VOICE_ENGINES,
  type VoiceEngine,
  type VoiceLang,
} from "@/lib/friday/voice-engine/voice-engine-registry";
import { ENGINE_MODE_PICKS, modeGates, stageMode } from "@/lib/friday/voice-engine/voice-mode";
import {
  cloudPrefsForMode,
  sanitizeCloudPrefs,
} from "@/lib/friday/voice-engine/voice-cloud-settings";
import { SPEAKING_ENGINE_IDS, type SpeakingEngineId } from "@/lib/friday/tts-ladder";

export type ChoiceState =
  "ready" | "needs-download" | "blocked-privacy" | "needs-paid" | "not-on-this-pc";

export const CHOICE_STATE_LABEL: Record<ChoiceState, string> = {
  ready: "Ready",
  "needs-download": "Needs a download",
  "blocked-privacy": "Blocked by privacy",
  "needs-paid": "Needs paid access",
  "not-on-this-pc": "Not on this PC",
};

export type ManualOption = {
  value: string;
  label: string;
  state: ChoiceState;
  /** One plain line: why it is in this state, or what it is for when ready. */
  reason: string;
  /** The owner may pick it. A pick that is not ready still saves and says what happens instead. */
  selectable: boolean;
};

export type ManualRowId =
  | "ear-en"
  | "ear-hi"
  | "ear-hinglish"
  | "ear-size"
  | "stream-ear"
  | "speaking"
  | "wake"
  | "echo"
  | "noise"
  | "turn"
  | "route-ear"
  | "route-speaker";

export type ManualRow = {
  id: ManualRowId;
  label: string;
  hint: string;
  /** The stored pick as an option value ("auto" when none). */
  value: string;
  options: ManualOption[];
  /** Shown when the stored pick cannot work now: what FRIDAY does instead. Empty when nothing is wrong. */
  fallbackNote: string;
  /** "pending": the pick is saved, and the path that would read it is not wired yet; the page says so. */
  reader: "wired" | "pending";
  /** Options left out of the list by the billing firewall (paid or unknown cost). */
  hiddenCount: number;
};

export type ManualFacts = {
  desktop: boolean;
  privacyMode: boolean;
  /** The billing firewall's answer for paid use. */
  paidAccess: boolean;
  online: boolean;
  /** Model ids on disk (the model store's map); null when it has not been read. */
  installed: Readonly<Record<string, string | null | undefined>> | null;
  budget: SpeechBudgetView;
  /** The facts the speaking-engine rows read (the page builds them from the voice status and the key status). */
  speaking: SpeakingFacts;
  /** A native wake model is ready. FRIDAY ships none, so this is false until the owner places one. */
  wakeModelReady: boolean;
};

const have = (facts: ManualFacts, id: string): boolean | null =>
  facts.installed ? Boolean(facts.installed[id]) : null;

/* ------------------------------------------------------------------- listening ears */

const LANG_NAME: Record<VoiceLang, string> = { hi: "Hindi", en: "English", hinglish: "Hinglish" };

function earOption(engine: VoiceEngine, lang: VoiceLang, facts: ManualFacts): ManualOption {
  const speaks = engine.languages[lang];
  const langNote =
    speaks === "yes"
      ? `${LANG_NAME[lang]}: yes`
      : speaks === "unverified"
        ? `${LANG_NAME[lang]}: not measured`
        : `${LANG_NAME[lang]}: no`;
  const base = { value: engine.id, label: engine.label };
  if (engine.runtime === "cloud") {
    if (facts.privacyMode)
      return {
        ...base,
        state: "blocked-privacy",
        reason: "Privacy mode keeps listening on this PC.",
        selectable: false,
      };
    if (engine.lane && !engine.lane.connected && facts.paidAccess)
      return {
        ...base,
        state: "not-on-this-pc",
        reason: "FRIDAY has no connection for this online ear yet.",
        selectable: false,
      };
    return {
      ...base,
      state: facts.paidAccess ? "not-on-this-pc" : "needs-paid",
      reason: facts.paidAccess
        ? "An online ear is switched on under Cloud voice, not here."
        : "An online ear stays hidden until paid access is on.",
      selectable: false,
    };
  }
  if (!isUsable(engine)) {
    return {
      ...base,
      state: "not-on-this-pc",
      reason: shorten(unusableReason(engine)),
      selectable: false,
    };
  }
  const onDisk = engine.pinRepo ? have(facts, engine.id) : true;
  if (onDisk === false)
    return {
      ...base,
      state: "needs-download",
      reason: `${langNote}. Download it on the Models page first.`,
      selectable: true,
    };
  return { ...base, state: "ready", reason: langNote, selectable: true };
}

/** A registry sentence cut to one short line for a reason. */
function shorten(text: string): string {
  const line = String(text || "")
    .replace(/\s+/g, " ")
    .trim();
  if (!line) return "Not built into FRIDAY yet.";
  const first = line.split(/(?<=[.;:])\s/)[0] ?? line;
  return first.length > 140 ? `${first.slice(0, 137)}...` : first;
}

function earRow(
  lang: VoiceLang,
  voice: Pick<VoicePreferences, "earEngines">,
  facts: ManualFacts,
): ManualRow {
  const picked = (voice.earEngines ?? {})[lang] ?? "auto";
  const options: ManualOption[] = [
    {
      value: "auto",
      label: "Auto",
      state: "ready",
      reason: "FRIDAY picks the ear for each turn from this PC and the language.",
      selectable: true,
    },
  ];
  let hiddenCount = 0;
  for (const engine of VOICE_ENGINES) {
    if (engine.role !== "stt" || engine.languages[lang] === "no") continue;
    // A part of another engine (the Quick ear's vocabulary file) is not an ear of its own.
    if (engine.id === "moonshine-ear-vocab") continue;
    // The last-resort Windows ear is a rung of the automatic order, never a pick; and an ear whose pick the speech worker
    // does not honour for this language is not offered for it (kernel/ear_pick.py reads the pick per language).
    if (engine.status === "system-fallback") continue;
    if (engine.pickLangs && !engine.pickLangs.includes(lang)) continue;
    const option = earOption(engine, lang, facts);
    if (option.state === "needs-paid") {
      hiddenCount += 1;
      continue;
    }
    options.push(option);
  }
  const chosen = options.find((option) => option.value === picked);
  let fallbackNote = "";
  if (picked !== "auto") {
    if (!chosen) {
      fallbackNote = `The ear you picked (${picked}) is not in this build, so Auto chooses the ear.`;
    } else if (chosen.state !== "ready") {
      fallbackNote = `${chosen.label}: ${chosen.reason} Until then the usual order chooses the ear for each ${LANG_NAME[lang]} turn, and Voice Diagnostics says which ear heard it.`;
    }
  }
  return {
    id: lang === "hi" ? "ear-hi" : lang === "en" ? "ear-en" : "ear-hinglish",
    label:
      lang === "hi" ? "Hindi ear" : lang === "en" ? "English ear" : "Hinglish ear (Roman letters)",
    hint: `Which ear listens when the recognition language is ${LANG_NAME[lang]} (Auto language keeps its own order). FRIDAY's own ears and the others the registry lists are both here.`,
    value: chosen ? picked : "auto",
    options,
    fallbackNote,
    // Read by the live listening path: the turn asks the speech worker for the picked ear first (`earPickForTurn`).
    reader: "wired",
    hiddenCount,
  };
}

/** A ladder with the pick first when it can listen, else the ladder unchanged with the reason (a pure reorder). */
export function applyEarPick(
  ladder: readonly string[],
  pick: string | undefined,
  usable: (id: string) => boolean,
): { ids: string[]; note: string } {
  if (!pick || pick === "auto") return { ids: [...ladder], note: "" };
  if (!usable(pick)) {
    return {
      ids: [...ladder],
      note: `The ear you picked (${pick}) cannot listen now, so the usual order is used.`,
    };
  }
  return { ids: [pick, ...ladder.filter((id) => id !== pick)], note: "" };
}

/* -------------------------------------------------------- speech size, stream ear */

function sizeRow(voice: Pick<VoicePreferences, "sttSize">, facts: ManualFacts): ManualRow {
  const choices = sttChoices({ budget: facts.budget, installed: facts.installed });
  const options: ManualOption[] = choices.map((choice) => {
    if (choice.value === "auto")
      return {
        value: "auto",
        label: choice.label,
        state: "ready",
        reason: "The size measured for this PC.",
        selectable: true,
      };
    const state: ChoiceState = choice.installed === false ? "needs-download" : "ready";
    const parts: string[] = [];
    if (choice.installed === false) parts.push("Not downloaded: use the button under the row.");
    if (choice.fits === false)
      parts.push("Over this PC's speech budget; it may be slow or not load.");
    if (choice.fits === true && choice.installed !== false) parts.push("Fits this PC.");
    return {
      value: choice.value,
      label: choice.label,
      state,
      reason: parts.join(" ") || "Listens on this PC.",
      selectable: true,
    };
  });
  const picked = voice.sttSize || "auto";
  const chosen = options.find((option) => option.value === picked);
  const fallbackNote =
    picked !== "auto" && chosen?.state === "needs-download"
      ? `The ${picked} size is not downloaded, so FRIDAY listens with the nearest size that is.`
      : "";
  return {
    id: "ear-size",
    label: "Listening ear size",
    hint: "The speech model size FRIDAY Ear uses. A bigger size hears Hindi and Hinglish better and needs more memory.",
    value: chosen ? picked : "auto",
    options,
    fallbackNote,
    reader: "wired",
    hiddenCount: 0,
  };
}

const STREAM_ENGINE_LABEL: Record<(typeof STREAM_ENGINE_PICKS)[number], string> = {
  off: "Off: the normal listening path",
  auto: "Auto: on when this PC is fast enough",
  nemotron: "FRIDAY Ear Live",
  "stream-ear-nemotron": "FRIDAY Ear Live, int8 (the pinned download)",
};

function streamRow(voice: Pick<VoicePreferences, "streamEngine">, facts: ManualFacts): ManualRow {
  const modelOn = have(facts, "stream-ear-nemotron");
  const options: ManualOption[] = STREAM_ENGINE_PICKS.map((value) => {
    if (value === "off")
      return {
        value,
        label: STREAM_ENGINE_LABEL[value],
        state: "ready",
        reason: "Words appear only when you finish speaking.",
        selectable: true,
      };
    if (value === "auto")
      return {
        value,
        label: STREAM_ENGINE_LABEL[value],
        state: "ready",
        reason: "Needs 12 GB of memory, 4 cores and a passing speed check; otherwise it stays off.",
        selectable: true,
      };
    const state: ChoiceState = modelOn === false ? "needs-download" : "ready";
    return {
      value,
      label: STREAM_ENGINE_LABEL[value],
      state,
      reason:
        state === "needs-download"
          ? "The streaming model is not on this PC. Download it on the Models page."
          : "Runs on this PC only. Not yet tried on a real microphone.",
      selectable: true,
    };
  });
  const picked = voice.streamEngine;
  const chosen = options.find((option) => option.value === picked);
  const fallbackNote =
    chosen && chosen.state === "needs-download"
      ? "The streaming model is not downloaded, so the normal listening path carries on."
      : "";
  return {
    id: "stream-ear",
    label: "Streaming ear (live words)",
    hint: "Words appear while you speak, on this PC only.",
    value: chosen ? picked : "auto",
    options,
    fallbackNote,
    reader: "wired",
    hiddenCount: 0,
  };
}

/* ---------------------------------------------------------------- speaking engine */

/** The pick the stored keys mean: the manual pick, else the older voice engine picker's word. */
export function speakingPickOf(
  voice: Pick<VoicePreferences, "speakingEngine" | "ttsEngine">,
): "auto" | SpeakingEngineId {
  if (voice.speakingEngine && voice.speakingEngine !== "auto") return voice.speakingEngine;
  const legacy = voice.ttsEngine;
  return legacy && legacy !== "auto" ? (legacy as SpeakingEngineId) : "auto";
}

/** What picking a speaking engine writes: the manual pick, and the older picker's word when it knows the engine. */
export function speakingPickPatch(
  pick: "auto" | SpeakingEngineId,
): Pick<VoicePreferences, "speakingEngine" | "ttsEngine"> {
  const legacy = (TTS_ENGINE_PICKS as readonly string[]).includes(pick)
    ? (pick as VoicePreferences["ttsEngine"])
    : "auto";
  return { speakingEngine: pick, ttsEngine: legacy };
}

function speakingRow(
  voice: Pick<VoicePreferences, "speakingEngine" | "ttsEngine">,
  facts: ManualFacts,
): ManualRow {
  const rows = speakingEngineRows(facts.speaking);
  const options: ManualOption[] = [
    {
      value: "auto",
      label: "Auto",
      state: "ready",
      reason: "FRIDAY's own voice first; the others only when it cannot speak.",
      selectable: true,
    },
  ];
  let hiddenCount = 0;
  for (const row of rows) {
    if (row.hidden) {
      hiddenCount += 1;
      continue;
    }
    let state: ChoiceState = "ready";
    if (!row.available) {
      if (/privacy|Local/i.test(row.reason)) state = "blocked-privacy";
      else if (/not installed|not ready/i.test(row.reason)) state = "needs-download";
      else state = "not-on-this-pc";
    }
    options.push({
      value: row.id,
      label: row.label,
      state,
      reason: row.available
        ? row.privacy === "cloud"
          ? "Online: the text of the line goes to that service."
          : "Speaks on this PC."
        : `${row.reason}.`,
      selectable: true,
    });
  }
  const picked = speakingPickOf(voice);
  const chosen = options.find((option) => option.value === picked);
  const fallbackNote =
    picked !== "auto" && chosen && chosen.state !== "ready"
      ? `${chosen.label}: ${chosen.reason} Until then the usual voice order speaks.`
      : picked !== "auto" && !chosen
        ? "That voice is hidden until paid access is on, so the usual voice order speaks."
        : "";
  return {
    id: "speaking",
    label: "Speaking engine",
    hint: "Who speaks. An online voice is refused under Privacy mode and Local mode, whatever is picked.",
    value: chosen ? picked : "auto",
    options,
    fallbackNote,
    reader: "wired",
    hiddenCount,
  };
}

/* --------------------------------------------------------- wake, echo, noise, turn */

type WakeKeys = Pick<VoicePreferences, "liveWake" | "personalWake">;

export const WAKE_PICKS = ["auto", "transcript", "model"] as const;

/** The wake pick the two stored switches read as. Auto is what FRIDAY ships: the transcript plus the owner's recordings. */
export function wakePickOf(voice: WakeKeys): (typeof WAKE_PICKS)[number] {
  if (voice.liveWake === true) return "model";
  return voice.personalWake === false ? "transcript" : "auto";
}

export function wakePatch(pick: (typeof WAKE_PICKS)[number]): WakeKeys {
  if (pick === "model") return { liveWake: true, personalWake: true };
  if (pick === "transcript") return { liveWake: false, personalWake: false };
  return { liveWake: false, personalWake: true };
}

function wakeRow(voice: WakeKeys, facts: ManualFacts): ManualRow {
  const transcript = voiceEngineById.get("transcript-wake");
  const model = voiceEngineById.get("wake-embed") ?? voiceEngineById.get("openwakeword");
  const options: ManualOption[] = [
    {
      value: "auto",
      label: "Auto: the transcript matcher and my own recordings",
      state: "ready",
      reason:
        "What FRIDAY ships: the name in the words the ear wrote, and your own saved recordings of it.",
      selectable: true,
    },
    {
      value: "transcript",
      label: transcript?.label ?? "Wake word by transcript matching",
      state: "ready",
      reason: "Only the words the ear wrote; your recordings are not used.",
      selectable: true,
    },
    {
      value: "model",
      label: "A wake model, live (needs a model in the wake folder)",
      state: facts.wakeModelReady ? "ready" : "not-on-this-pc",
      reason: facts.wakeModelReady
        ? "Scores the microphone on this PC as you talk."
        : shorten(model ? unusableReason(model) : "No wake model ships with FRIDAY."),
      selectable: true,
    },
  ];
  const picked = wakePickOf(voice);
  return {
    id: "wake",
    label: "Wake engine",
    hint: "What wakes FRIDAY. It never opens the microphone; Auto mode alone does that.",
    value: picked,
    options,
    fallbackNote:
      picked === "model" && !facts.wakeModelReady
        ? "No wake model is ready, so the transcript matcher wakes her."
        : "",
    reader: "wired",
    hiddenCount: 0,
  };
}

type EchoKeys = Pick<VoicePreferences, "echoReference"> & { pcAudioRef: boolean };
export const ECHO_PICKS = ["auto", "own", "pc", "both"] as const;

/** The echo pick the two stored switches read as. Auto is neither on: the browser's own echo control only. */
export function echoPickOf(keys: EchoKeys): (typeof ECHO_PICKS)[number] {
  if (keys.echoReference && keys.pcAudioRef) return "both";
  if (keys.echoReference) return "own";
  if (keys.pcAudioRef) return "pc";
  return "auto";
}

export function echoPatch(
  pick: (typeof ECHO_PICKS)[number],
  ears: Record<string, unknown> | undefined,
): { echoReference: boolean; ears: Record<string, unknown> } {
  return {
    echoReference: pick === "own" || pick === "both",
    ears: { ...(ears ?? {}), pcAudioRef: pick === "pc" || pick === "both" },
  };
}

function echoRow(keys: EchoKeys, facts: ManualFacts): ManualRow {
  const options: ManualOption[] = [
    {
      value: "auto",
      label: "Auto: FRIDAY decides for this PC",
      state: "ready",
      reason:
        "The browser's own control on a headset; on speakers her own voice is also subtracted. See Listening plan in Microphone.",
      selectable: true,
    },
    {
      value: "own",
      label: "Subtract FRIDAY's own voice from the microphone",
      state: "ready",
      reason: "Experimental. Lets you interrupt without a headset. Unverified on your PC.",
      selectable: true,
    },
    {
      value: "pc",
      label: "Use the PC's own playback as the echo reference",
      state: facts.desktop ? "ready" : "not-on-this-pc",
      reason: facts.desktop
        ? "Experimental. Needs the desktop app's streaming ear."
        : "Needs the FRIDAY desktop app.",
      selectable: true,
    },
    {
      value: "both",
      label: "Both references",
      state: facts.desktop ? "ready" : "not-on-this-pc",
      reason: "Experimental.",
      selectable: true,
    },
  ];
  const picked = echoPickOf(keys);
  const chosen = options.find((option) => option.value === picked);
  return {
    id: "echo",
    label: "Echo canceller",
    hint: "How her own voice is kept out of what the microphone hears.",
    value: picked,
    options,
    fallbackNote:
      chosen && chosen.state !== "ready"
        ? `${chosen.reason} Until then the browser's own echo control is used.`
        : "",
    reader: "wired",
    hiddenCount: 0,
  };
}

type NoiseKeys = { noiseSuppression: boolean; denoise: (typeof EARS_DENOISE_PICKS)[number] };
export const NOISE_PICKS = [
  "auto",
  "off",
  ...EARS_DENOISE_PICKS.filter((id) => id !== "off"),
] as const;

const DENOISE_REGISTRY_ID: Record<string, string> = {
  gtcrn: "denoise-gtcrn",
  dpdfnet2: "denoise-dpdfnet",
};

/** The noise pick the two stored switches read as. Auto: the browser filter on, no clean-up copy. */
export function noisePickOf(keys: NoiseKeys): string {
  if (keys.denoise !== "off") return keys.denoise;
  return keys.noiseSuppression === false ? "off" : "auto";
}

export function noisePatch(
  pick: string,
  ears: Record<string, unknown> | undefined,
): { noiseSuppression: boolean; ears: Record<string, unknown> } {
  const denoise =
    (EARS_DENOISE_PICKS as readonly string[]).includes(pick) && pick !== "off" ? pick : "off";
  return {
    // A clean-up copy leaves the browser filter as it was; Off switches the browser filter off; Auto puts both back.
    noiseSuppression: pick !== "off",
    ears: { ...(ears ?? {}), denoise },
  };
}

function noiseRow(keys: NoiseKeys, facts: ManualFacts): ManualRow {
  const options: ManualOption[] = [
    {
      value: "auto",
      label: "Auto: FRIDAY decides for this PC and this room",
      state: "ready",
      reason:
        "The browser's filter; a clean-up copy only in a loud room. See Listening plan in Microphone.",
      selectable: true,
    },
    {
      value: "off",
      label: "No noise suppression",
      state: "ready",
      reason: "For a studio or headset microphone that is already clean.",
      selectable: true,
    },
  ];
  for (const id of EARS_DENOISE_PICKS) {
    if (id === "off") continue;
    const engine = voiceEngineById.get(DENOISE_REGISTRY_ID[id] ?? id);
    const label = id === "gtcrn" ? "FRIDAY Denoise Lite (very small)" : "FRIDAY Denoise";
    if (!engine || !isUsable(engine)) {
      options.push({
        value: id,
        label,
        state: "not-on-this-pc",
        reason: shorten(engine ? unusableReason(engine) : "Not in this build."),
        selectable: true,
      });
      continue;
    }
    const onDisk = engine.pinRepo ? have(facts, engine.id) : true;
    options.push({
      value: id,
      label,
      state: onDisk === false ? "needs-download" : "ready",
      reason:
        onDisk === false
          ? "Its model is not downloaded. Get it on the Models page."
          : "A cleaned copy goes to the speech model only. Judge it on your own voice.",
      selectable: true,
    });
  }
  const picked = noisePickOf(keys);
  const chosen = options.find((option) => option.value === picked);
  return {
    id: "noise",
    label: "Noise suppression",
    hint: "The browser's own filter, or FRIDAY's clean-up copy for the speech model.",
    value: chosen ? picked : "auto",
    options,
    fallbackNote:
      chosen && chosen.state !== "ready"
        ? `${chosen.label}: ${chosen.reason} Until then the plain sound is used.`
        : "",
    reader: "wired",
    hiddenCount: 0,
  };
}

type TurnKeys = { vad: "auto" | "silero" | "energy"; classifier: "off" | "shadow" | "live" };
export const TURN_PICKS = ["auto", "energy", "silero", "smart-turn"] as const;

/** The turn-taking pick the stored detector and classifier read as. */
export function turnPickOf(keys: TurnKeys): (typeof TURN_PICKS)[number] {
  if (keys.classifier === "live") return "smart-turn";
  if (keys.vad === "silero") return "silero";
  if (keys.vad === "energy") return "energy";
  return "auto";
}

export function turnPatch(pick: (typeof TURN_PICKS)[number]): {
  vad: TurnKeys["vad"];
  classifier: TurnKeys["classifier"];
} {
  switch (pick) {
    case "energy":
      return { vad: "energy", classifier: "shadow" };
    case "silero":
      return { vad: "silero", classifier: "shadow" };
    case "smart-turn":
      return { vad: "auto", classifier: "live" };
    default:
      return { vad: "auto", classifier: "shadow" };
  }
}

function turnRow(keys: TurnKeys, facts: ManualFacts): ManualRow {
  const gate = have(facts, "silero-vad");
  const smart = have(facts, "smart-turn");
  const options: ManualOption[] = [
    {
      value: "auto",
      label: "Auto: the Listen Gate when installed, else loudness",
      state: "ready",
      reason:
        "The end of a turn is the speech detector plus the silence timer; the turn model only scores.",
      selectable: true,
    },
    {
      value: "energy",
      label: "Loudness only (built in)",
      state: "ready",
      reason: "No model needed; it can mistake a loud room for speech.",
      selectable: true,
    },
    {
      value: "silero",
      label: "FRIDAY Listen Gate (speech detector)",
      state: gate === false ? "needs-download" : "ready",
      reason:
        gate === false
          ? "Its model is not downloaded. Get it on the Models page."
          : "A small model that tells speech from noise.",
      selectable: true,
    },
    {
      value: "smart-turn",
      label: "FRIDAY Turn (knows when you finished a sentence)",
      state: smart === false ? "needs-download" : "ready",
      reason:
        smart === false
          ? "Its model is not downloaded. Get it on the Models page."
          : "Stored live, but it only scores until its gates are met on this PC.",
      selectable: true,
    },
  ];
  const picked = turnPickOf(keys);
  const chosen = options.find((option) => option.value === picked);
  return {
    id: "turn",
    label: "Turn-taking",
    hint: "How FRIDAY decides you have started and finished speaking.",
    value: picked,
    options,
    fallbackNote:
      chosen && chosen.state === "needs-download"
        ? `${chosen.label} is not downloaded, so the loudness detector and the silence timer decide.`
        : "",
    reader: "wired",
    hiddenCount: 0,
  };
}

/* -------------------------------------------------------------------- routing */

const ROUTE_LABEL: Record<(typeof ENGINE_MODE_PICKS)[number], string> = {
  auto: "Auto: local first, online only when local cannot and both firewalls allow it",
  local: "Local: only on this PC",
  cloud: "Cloud: online first where allowed",
  hybrid: "Hybrid: local, with an online fallback where allowed",
};

function routeRow(
  stage: "ear" | "speaker",
  voice: Pick<VoicePreferences, "earMode" | "speakerMode" | "engineMode">,
  facts: ManualFacts,
): ManualRow {
  const gates = modeGates("cloud", { privacyMode: facts.privacyMode });
  const options: ManualOption[] = ENGINE_MODE_PICKS.map((value) => {
    const online = value === "cloud" || value === "hybrid";
    if (online && facts.privacyMode)
      return {
        value,
        label: ROUTE_LABEL[value],
        state: "blocked-privacy",
        reason: gates.reason || "Privacy mode keeps speech on this PC.",
        selectable: true,
      };
    if (online && !facts.paidAccess)
      return {
        value,
        label: ROUTE_LABEL[value],
        state: "ready",
        reason: "Only lanes that are free (with proof) or paid for are used; the rest stay hidden.",
        selectable: true,
      };
    return {
      value,
      label: ROUTE_LABEL[value],
      state: "ready",
      reason: value === "local" ? "Nothing leaves this PC." : "Allowed.",
      selectable: true,
    };
  });
  const picked = stageMode(voice, stage);
  const chosen = options.find((option) => option.value === picked);
  return {
    id: stage === "ear" ? "route-ear" : "route-speaker",
    label: stage === "ear" ? "Listening route" : "Speaking route",
    hint: "Where speech may be heard or spoken: local, online or both.",
    value: picked,
    options,
    fallbackNote:
      chosen && chosen.state === "blocked-privacy"
        ? "Privacy mode is on, so this stays on this PC whatever is picked."
        : "",
    reader: "wired",
    hiddenCount: 0,
  };
}

/** What picking a route writes (the same as the Voice mode picker: the mode and the cloud switches it implies). */
export function routePatch(
  stage: "ear" | "speaker",
  mode: (typeof ENGINE_MODE_PICKS)[number],
  cloudVoice: unknown,
): Pick<VoicePreferences, "cloudVoice"> &
  Partial<Pick<VoicePreferences, "earMode" | "speakerMode">> {
  return {
    ...(stage === "ear" ? { earMode: mode } : { speakerMode: mode }),
    cloudVoice: cloudPrefsForMode(
      sanitizeCloudPrefs(cloudVoice as Parameters<typeof sanitizeCloudPrefs>[0]),
      mode,
    ),
  };
}

/* ----------------------------------------------------------------- all the rows */

export type ManualVoice = Pick<
  VoicePreferences,
  | "earEngines"
  | "sttSize"
  | "streamEngine"
  | "speakingEngine"
  | "ttsEngine"
  | "liveWake"
  | "personalWake"
  | "echoReference"
  | "noiseSuppression"
  | "earMode"
  | "speakerMode"
  | "engineMode"
> & {
  ears: { pcAudioRef: boolean; denoise: (typeof EARS_DENOISE_PICKS)[number]; vad: TurnKeys["vad"] };
  turn: { classifier: TurnKeys["classifier"] };
};

/** Every row of the section, in the order the page draws them. */
export function manualEngineRows(voice: ManualVoice, facts: ManualFacts): ManualRow[] {
  return [
    earRow("en", voice, facts),
    earRow("hi", voice, facts),
    earRow("hinglish", voice, facts),
    sizeRow(voice, facts),
    streamRow(voice, facts),
    speakingRow(voice, facts),
    wakeRow(voice, facts),
    echoRow({ echoReference: voice.echoReference, pcAudioRef: voice.ears.pcAudioRef }, facts),
    noiseRow({ noiseSuppression: voice.noiseSuppression, denoise: voice.ears.denoise }, facts),
    turnRow({ vad: voice.ears.vad, classifier: voice.turn.classifier }, facts),
    routeRow("ear", voice, facts),
    routeRow("speaker", voice, facts),
  ];
}

const EAR_ROW_LANG: Partial<Record<ManualRowId, (typeof EAR_PICK_LANGS)[number]>> = {
  "ear-en": "en",
  "ear-hi": "hi",
  "ear-hinglish": "hinglish",
};

/** The voice patch one pick writes. Unknown rows and unknown values write nothing (an empty patch). */
export function manualPatch(
  id: ManualRowId,
  value: string,
  voice: ManualVoice & { cloudVoice?: unknown },
): Partial<VoicePreferences> {
  const earLang = EAR_ROW_LANG[id];
  if (earLang) {
    const next: EarEnginePicks = { ...(voice.earEngines ?? {}) };
    if (value === "auto") delete next[earLang];
    else if (voiceEngineById.has(value)) next[earLang] = value;
    else return {};
    return { earEngines: next };
  }
  switch (id) {
    case "ear-size":
      return { sttSize: value as VoicePreferences["sttSize"] };
    case "stream-ear":
      return (STREAM_ENGINE_PICKS as readonly string[]).includes(value)
        ? { streamEngine: value as VoicePreferences["streamEngine"] }
        : {};
    case "speaking":
      return value === "auto" || (SPEAKING_ENGINE_IDS as readonly string[]).includes(value)
        ? speakingPickPatch(value as "auto" | SpeakingEngineId)
        : {};
    case "wake":
      return (WAKE_PICKS as readonly string[]).includes(value)
        ? wakePatch(value as (typeof WAKE_PICKS)[number])
        : {};
    case "echo":
      return (ECHO_PICKS as readonly string[]).includes(value)
        ? (echoPatch(
            value as (typeof ECHO_PICKS)[number],
            voice.ears,
          ) as unknown as Partial<VoicePreferences>)
        : {};
    case "noise":
      return (NOISE_PICKS as readonly string[]).includes(value)
        ? (noisePatch(value, voice.ears) as unknown as Partial<VoicePreferences>)
        : {};
    case "turn": {
      if (!(TURN_PICKS as readonly string[]).includes(value)) return {};
      const patch = turnPatch(value as (typeof TURN_PICKS)[number]);
      return {
        ears: { ...voice.ears, vad: patch.vad },
        turn: { ...voice.turn, classifier: patch.classifier },
      } as unknown as Partial<VoicePreferences>;
    }
    case "route-ear":
    case "route-speaker":
      return (ENGINE_MODE_PICKS as readonly string[]).includes(value)
        ? routePatch(
            id === "route-ear" ? "ear" : "speaker",
            value as (typeof ENGINE_MODE_PICKS)[number],
            voice.cloudVoice,
          )
        : {};
    default:
      return {};
  }
}

/** Where a row's pick is read, in plain words for the line under a `pending` row. */
export const PENDING_READER_NOTE =
  "Saved. The listening path reads this pick in a later build; today it chooses the ear that fits each turn's language and what is installed.";

/** Every row id, in the order the page draws them. */
export const MANUAL_ROW_IDS: readonly ManualRowId[] = [
  "ear-en",
  "ear-hi",
  "ear-hinglish",
  "ear-size",
  "stream-ear",
  "speaking",
  "wake",
  "echo",
  "noise",
  "turn",
  "route-ear",
  "route-speaker",
];

/**
 * Rows that stand on another tab, where their setting has its place: the Engines tab links there instead of showing a
 * second control for the same value.
 */
export const ROWS_ELSEWHERE: Partial<Record<ManualRowId, { label: string; tab: string }>> = {
  "stream-ear": { label: "Streaming ear", tab: "hearing" },
  echo: { label: "Echo and noise", tab: "microphone" },
  noise: { label: "Echo and noise", tab: "microphone" },
  turn: { label: "Speech detector", tab: "cleanup" },
  "route-ear": { label: "Where speech runs", tab: "overview" },
  "route-speaker": { label: "Where speech runs", tab: "overview" },
};
export const ENGINE_TAB_ROWS: readonly ManualRowId[] = MANUAL_ROW_IDS.filter(
  (id) => !ROWS_ELSEWHERE[id],
);

/** The one voice patch that puts these rows back on Auto (the picks are cleared; nothing else is touched). */
export function manualAutoPatch(
  voice: ManualVoice & { cloudVoice?: unknown },
  ids: readonly ManualRowId[] = MANUAL_ROW_IDS,
): Partial<VoicePreferences> {
  let working = { ...voice };
  const merged: Record<string, unknown> = {};
  for (const id of ids) {
    const patch = manualPatch(id, "auto", working) as Record<string, unknown>;
    Object.assign(merged, patch);
    working = { ...working, ...patch } as typeof working;
  }
  return merged as Partial<VoicePreferences>;
}
