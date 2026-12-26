/**
 * FRIDAY · the speech-to-text and text-to-speech pickers of Settings > Voice (pure).
 *
 * The rows come from the registries that already exist, never from a list typed into the screen: the speech sizes
 * and their memory from `STT_SIZE_MODEL` and `voiceModelFacts` (model-catalog.ts), what this PC can carry from the
 * speech budget (`residentNeedGb` in hardware-profile.ts, the same table setup and Doctor use), and the voices from
 * `TTS_INFO` (tts-provider.ts). The labels say what is true: the memory a size needs, whether it fits, whether it
 * is downloaded, and whether a voice stays on this PC.
 */

import { STT_SIZE_MODEL, voiceModelFacts } from "../model-catalog";
import { STT_SIZE_PICKS, type SttSizePick, type TtsEnginePick } from "../preferences";
import { residentNeedGb } from "./hardware-profile";
import { modeGates, type EngineMode } from "./voice-mode";
import { TTS_INFO } from "./tts-provider";

/** What the desktop reports about this PC's speech budget (desktop.ts `VoiceBudget`), or null when it is not known. */
export type SpeechBudgetView = { sttSize: string; speechBudgetGb: number } | null;

export type SttChoice = {
  value: SttSizePick;
  label: string;
  /** Memory this size needs with the voice and helpers loaded beside it, in GB; null for Auto. */
  needGb: number | null;
  /** True when it fits the speech budget; null when the budget or the size is not known. */
  fits: boolean | null;
  /** True when the model is on disk; null when the model store has not been read. */
  installed: boolean | null;
};

const SIZE_NAME: Record<string, string> = {
  tiny: "Tiny",
  base: "Base",
  small: "Small",
  medium: "Medium",
  "large-v3-turbo": "Large turbo",
  "large-v3": "Large",
};

const gb = (value: number) => `${(Math.round(value * 10) / 10).toFixed(1)} GB`;

/**
 * Auto first, then every size voice mode can load. The label carries the memory, the fit and the download state.
 * A size that needs a GPU says so; a size over the budget says it may load slowly or not at all.
 */
export function sttChoices(input: {
  budget: SpeechBudgetView;
  installed: Readonly<Record<string, string | null | undefined>> | null;
}): SttChoice[] {
  const { budget, installed } = input;
  const rows: SttChoice[] = [
    {
      value: "auto",
      label: budget
        ? `Auto (${SIZE_NAME[budget.sttSize] ?? budget.sttSize} for this PC, ${gb(budget.speechBudgetGb)} for speech)`
        : "Auto (the size measured for this PC)",
      needGb: null,
      fits: null,
      installed: null,
    },
  ];
  for (const value of STT_SIZE_PICKS) {
    if (value === "auto") continue;
    const modelId = STT_SIZE_MODEL[value];
    if (!modelId) continue;
    const facts = voiceModelFacts[modelId];
    const needGb = facts ? residentNeedGb(value) : null;
    const fits = needGb !== null && budget ? needGb <= budget.speechBudgetGb : null;
    const have = installed ? Boolean(installed[modelId]) : null;
    const parts: string[] = [];
    if (needGb !== null) parts.push(`about ${gb(needGb)} memory`);
    if (facts && !facts.cpuOk) parts.push("needs a verified GPU");
    else if (fits === false) parts.push("over this PC's speech budget, may be slow or not load");
    else if (fits === true) parts.push("fits this PC");
    if (have === true) parts.push("downloaded");
    else if (have === false) parts.push("not downloaded");
    rows.push({
      value,
      label: `${SIZE_NAME[value] ?? value}${parts.length ? ` (${parts.join(", ")})` : ""}`,
      needGb,
      fits,
      installed: have,
    });
  }
  return rows;
}

export type TtsChoice = {
  value: TtsEnginePick;
  label: string;
  /** True when it is on this PC and ready; null when that cannot be known here (Auto). */
  installed: boolean | null;
  privacy: "on-device" | "cloud" | "mixed";
};

/**
 * FRIDAY voice (the automatic row), then the voices a person can pin, in the ranking's own words. `localReady` is whether the standard
 * local voice is downloaded; `systemVoices` is how many Windows voices the system lists; `kokoroReady` and
 * `hindiLightReady` are what the speech runtime and the model store say about those two (null when not read yet).
 * Pinning a voice means the other kinds are not tried for a line, so the rows say which stay on this PC.
 */
export function ttsChoices(input: {
  localReady: boolean | null;
  systemVoices: number | null;
  kokoroReady?: boolean | null;
  hindiLightReady?: boolean | null;
}): TtsChoice[] {
  const state = (value: boolean | null) =>
    value === null ? "" : value ? ", installed" : ", not installed";
  const local = TTS_INFO.supertonic;
  const system = TTS_INFO.sapi;
  const light = TTS_INFO["hindi-light"];
  const kokoroReady = input.kokoroReady ?? null;
  const hindiLightReady = input.hindiLightReady ?? null;
  return [
    {
      value: "auto",
      label: `FRIDAY voice (default)${state(input.localReady)}; an allowed online voice only if it is missing, then the system voice`,
      installed: null,
      privacy: "mixed",
    },
    {
      value: "supertonic",
      label: `Local only: ${local.label}, stays on this PC${state(input.localReady)}`,
      installed: input.localReady,
      privacy: local.privacy,
    },
    {
      value: "sapi",
      label: `System only: ${system.label}, stays on this PC${state(
        input.systemVoices === null ? null : input.systemVoices > 0,
      )}`,
      installed: input.systemVoices === null ? null : input.systemVoices > 0,
      privacy: system.privacy,
    },
    {
      value: "kokoro",
      label: `Local only: the Kokoro voice, stays on this PC${
        kokoroReady === null ? "" : kokoroReady ? ", ready" : ", not ready on this PC"
      }`,
      installed: kokoroReady,
      privacy: "on-device",
    },
    {
      value: "hindi-light",
      label: `Local only: ${light.label}, stays on this PC${state(hindiLightReady)}`,
      installed: hindiLightReady,
      privacy: light.privacy,
    },
  ];
}

/**
 * What a pinned engine allows when a line is spoken. `auto` is the order FRIDAY always had; `supertonic`, `kokoro`
 * and `hindi-light` never ask an online or provider voice and name the local engine for the raw-sample voice op;
 * `sapi` goes to the system voice and skips the neural paths. Voice mode Local also closes every online voice, and
 * privacy mode does too (the caller passes it): neither widens anything.
 */
export function ttsEnginePlan(
  pick: TtsEnginePick | string | undefined,
  mode: EngineMode | string | undefined = "auto",
): {
  cloud: boolean;
  neural: boolean;
  /** The local engine word the voice op is asked for; absent lets the chain choose. */
  engine?: "kokoro" | "hindi-light";
} {
  const cloudAllowed = modeGates(mode).cloudAllowed;
  if (pick === "sapi") return { cloud: false, neural: false };
  if (pick === "supertonic") return { cloud: false, neural: true };
  if (pick === "kokoro") return { cloud: false, neural: true, engine: "kokoro" };
  if (pick === "hindi-light") return { cloud: false, neural: true, engine: "hindi-light" };
  return { cloud: cloudAllowed, neural: true };
}

/** One live row of the voice mode page. */
export type ModeRow = {
  id: string;
  label: string;
  group: "ear" | "voice" | "cloud";
  /** `loading`: installed and getting ready (a load is not a block, and it is never shown as one). */
  state: "ready" | "in-use" | "missing" | "blocked" | "loading";
  detail: string;
};

const CHAIN_LABEL: Record<string, string> = {
  "friday-live-voice": "FRIDAY voice (live)",
  "supertonic-3": "FRIDAY voice (Supertonic)",
  kokoro: "Kokoro voice",
  "windows-sapi": "System voice (Windows)",
};

/** The word of a ttsEngine pick for the chain link it names. */
const PICK_LINK: Record<string, readonly string[]> = {
  // FRIDAY's own voice on this PC: the live one, and the one that takes over for it.
  supertonic: ["friday-live-voice", "supertonic-3"],
  kokoro: ["kokoro"],
  sapi: ["windows-sapi"],
};

/**
 * The rows of the voice mode page, from what the main process reports (desktop.ts `VoiceModeStatus`): a row is
 * "in use" only when it is ready and is the one the owner's pick (or Auto's first ready link) would speak or hear
 * with right now; "missing" means a file or package is not there; "blocked" carries the plain reason a gate or the
 * runtime gave. Nothing here invents a state: no report means no rows.
 */
export function modeRows(
  status: VoiceModeStatusLike | null,
  pick: { ttsEngine: string },
): ModeRow[] {
  if (!status) return [];
  const rows: ModeRow[] = [];
  const ear = status.local?.stt;
  if (ear) {
    const where = ear.engine ? ` (${ear.engine}${ear.model ? `, ${ear.model}` : ""})` : "";
    rows.push({
      id: "ear",
      label: "Listening ear",
      group: "ear",
      state: ear.ready ? "in-use" : ear.available ? "loading" : "missing",
      detail: ear.ready
        ? `Ready on this PC${where}`
        : ear.available
          ? `Loading or not verified yet${where}`
          : "Not installed yet; Models can download it",
    });
    rows.push({
      id: "hinglish-ear",
      label: "Hinglish ear (optional)",
      group: "ear",
      state: ear.hinglishEar ? "ready" : "missing",
      detail: ear.hinglishEar ? "Downloaded" : "Optional; not downloaded",
    });
  }
  const tts = status.local?.tts;
  if (tts?.chain?.length) {
    const wanted = PICK_LINK[pick.ttsEngine];
    const firstReady =
      tts.chain.find((link) => link.state === "ready" && (!wanted || wanted.includes(link.id)))
        ?.id || "";
    for (const link of tts.chain) {
      const ready = link.state === "ready";
      const using = ready && firstReady === link.id;
      rows.push({
        id: link.id,
        label: CHAIN_LABEL[link.id] || link.id,
        group: "voice",
        state: using
          ? "in-use"
          : ready
            ? "ready"
            : /missing|absent|not-installed/.test(link.state)
              ? "missing"
              : "blocked",
        detail: ready ? "Ready on this PC" : link.state.replace(/-/g, " "),
      });
    }
  }
  if (tts?.hindiLight) {
    rows.push({
      id: "hindi-light",
      label: "Light Hindi voice (optional)",
      group: "voice",
      state: tts.hindiLight.ready
        ? pick.ttsEngine === "hindi-light"
          ? "in-use"
          : "ready"
        : "missing",
      detail: tts.hindiLight.ready ? "Installed" : "Optional; not installed",
    });
  }
  for (const lane of status.lanes || []) {
    // A lane that failed lately rests (60 s, doubling): it is shown as such, and this PC listens meanwhile.
    const resting = lane.health?.state === "cooling";
    const detail = resting
      ? `Resting for ${Math.max(1, Math.round(lane.health?.retryInS ?? 0))} s after a failure${lane.health?.lastError ? ` (${lane.health.lastError})` : ""}; this PC listens meanwhile`
      : lane.state === "ready"
        ? "Allowed and a key is saved"
        : lane.why || "Blocked";
    rows.push({
      id: `cloud-${lane.id}${lane.stage ? `-${lane.stage}` : ""}`,
      label: `${lane.label} (cloud)`,
      group: "cloud",
      state: lane.state === "ready" && !resting ? "ready" : "blocked",
      detail:
        lane.unverified === true && !/unverified/.test(detail) ? `${detail} (unverified)` : detail,
    });
  }
  return rows;
}

/** The slice of `VoiceModeStatus` the rows read (kept structural so this file stays free of the desktop bridge). */
export type VoiceModeStatusLike = {
  local?: {
    stt?: {
      engine: string;
      ready: boolean;
      available: boolean;
      model: string;
      hinglishEar: boolean;
    } | null;
    tts?: {
      chain: Array<{ id: string; state: string; role: string }>;
      hindiLight: { ready: boolean } | null;
      frontend?: string;
    } | null;
  };
  lanes?: Array<{
    id: string;
    label: string;
    state: "ready" | "blocked";
    why: string;
    stage?: "ear" | "speaker";
    unverified?: boolean;
    health?: { state: string; retryInS?: number; lastError?: string };
  }>;
};
