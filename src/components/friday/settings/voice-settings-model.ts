/**
 * FRIDAY · Settings, Voice: what the page says about a few actions (pure).
 *
 * `VoiceSettings.tsx` only draws these answers. `deleteVoiceDataOutcome` reads the answer of the desktop's
 * "Delete voice data" (`electron/voice-privacy.cjs` deleteVoiceData: ok, removed, bytes, failed, enrolled, left) and
 * says what really happened; nothing here touches a file, a store or the clock.
 */

import type { ListeningStatus } from "@/lib/friday/voice-health";

/** The hint of a switch whose stored default is on (`DEFAULT_PREFERENCES.voice`). Hands-free is off by default and never uses it. */
export const ON_BY_DEFAULT_HINT = "On by default. Reversible.";

export type DeleteVoiceDataOutcome = {
  kind: "deleted" | "empty" | "failed";
  /** One short plain sentence for the toast. */
  message: string;
  /** The toast carries a Retry button. */
  retry: boolean;
};

const count = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : null;

const files = (n: number) => `${n} voice file${n === 1 ? "" : "s"}`;

/** The answer of the desktop's voice-data delete, as a toast. A missing, refused or partial answer is a failure with Retry. */
export function deleteVoiceDataOutcome(result: unknown): DeleteVoiceDataOutcome {
  const failedOutcome = (message: string): DeleteVoiceDataOutcome => ({
    kind: "failed",
    message,
    retry: true,
  });
  if (!result || typeof result !== "object") {
    return failedOutcome("Voice data could not be deleted: no answer from the desktop");
  }
  const answer = result as { ok?: unknown; removed?: unknown; failed?: unknown; left?: unknown };
  const left = Array.isArray(answer.left) ? answer.left.map(String) : [];
  if (left.length)
    return failedOutcome(`Not everything could be deleted. Still there: ${left.join(", ")}`);
  if (answer.ok !== true) return failedOutcome("Voice data could not be deleted");
  const failed = count(answer.failed) ?? 0;
  const removed = count(answer.removed);
  if (failed > 0) {
    const gone = removed ? `Deleted ${files(removed)}, but ` : "";
    return failedOutcome(`${gone}${failed} could not be removed`);
  }
  if (removed === 0) return { kind: "empty", message: "Nothing to delete", retry: false };
  return {
    kind: "deleted",
    message: removed === null ? "Deleted voice data" : `Deleted ${files(removed)}`,
    retry: false,
  };
}

/** A rejected delete (the bridge threw): a failure with Retry that keeps the reason. */
export function deleteVoiceDataFailure(error: unknown): DeleteVoiceDataOutcome {
  const reason = String((error as Error)?.message ?? error);
  return { kind: "failed", message: `Could not delete voice data: ${reason}`, retry: true };
}

/* ----------------------------------------------------------------------- the health row at the top of the page */

export type HealthTone = "ok" | "working" | "problem" | "idle";

export type HealthRow = {
  id: "ear" | "voice" | "mic" | "wake";
  label: string;
  tone: HealthTone;
  /** One short plain line; the cause when the tone is a problem. */
  line: string;
};

export type HealthInput = {
  /** `useListening()`: the one listening status every surface shares. */
  listening: Pick<ListeningStatus, "key" | "intent" | "hearing" | "coming">;
  /** The microphone's verified state (`state.mic`). */
  mic: { available: boolean; reason: string | null; deviceLabel: string | null };
  /** The engine that spoke last (`speakingNowWith().line`) and the last speech error, if any. */
  voice: { line: string; spokenYet: boolean; lastError: string | null };
  /** The wake engine and whether the wake word is needed at all (hands-free off). */
  wake: {
    ready: boolean;
    engine: string;
    reason: string | null;
    wakeWord: string;
    needed: boolean;
  };
};

/** Four rows (ear, voice, mic, wake) in the order the owner checks them. Never opens anything; only reads facts. */
export function healthRows(input: HealthInput): HealthRow[] {
  const { listening, mic, voice, wake } = input;
  const idle = ["off", "stopped", "paused", "muted"].includes(listening.key);
  const earTone: HealthTone =
    listening.key === "listening" || (listening.hearing && !idle)
      ? "ok"
      : listening.coming
        ? "working"
        : idle
          ? "idle"
          : "problem";
  const micTone: HealthTone = mic.available ? "ok" : listening.key === "off" ? "idle" : "problem";
  const wakeTone: HealthTone = !wake.needed ? "idle" : wake.ready ? "ok" : "working";
  return [
    { id: "ear", label: "Ear", tone: earTone, line: listening.intent },
    {
      id: "voice",
      label: "Voice",
      tone: voice.lastError ? "problem" : voice.spokenYet ? "ok" : "idle",
      line: voice.lastError ? `Last speech failed: ${voice.lastError}` : voice.line,
    },
    {
      id: "mic",
      label: "Microphone",
      tone: micTone,
      line: mic.available
        ? `Open: ${mic.deviceLabel || "the default microphone"}`
        : mic.reason || "Not open yet. Auto mode opens it.",
    },
    {
      id: "wake",
      label: "Wake word",
      tone: wakeTone,
      line: !wake.needed
        ? "Hands-free is on, so no wake word is needed."
        : wake.ready
          ? `"${wake.wakeWord}" is matched by ${wake.engine || "the transcript matcher"}.`
          : wake.reason || `"${wake.wakeWord}" is matched on the words she hears.`,
    },
  ];
}

export type FixEverythingState = { label: string; disabled: boolean; hint: string };

/** The one "Fix everything" button: the single repair path (`assistantMode.fixVoice()`), only in Auto and only one at a time. */
export function fixEverythingState(input: {
  auto: boolean;
  running: boolean;
  step: string;
  problems: number;
}): FixEverythingState {
  if (input.running) {
    return {
      label: "Fixing…",
      disabled: true,
      hint: input.step
        ? `Working on ${input.step}.`
        : "Checking the ear, the voice, the microphone and the wake word.",
    };
  }
  if (!input.auto) {
    return {
      label: "Fix everything",
      disabled: true,
      hint: "Fixing runs in Auto mode only. Switch to Auto in the title bar.",
    };
  }
  return {
    label: "Fix everything",
    disabled: false,
    hint:
      input.problems > 0
        ? `${input.problems} thing${input.problems === 1 ? "" : "s"} to look at. One tap checks them all.`
        : "Nothing looks wrong. One tap checks everything again.",
  };
}

/* ------------------------------------------------------------------------------------------- reset voice defaults */

/** What "Reset voice defaults" puts back: the choices that shape how FRIDAY sounds and listens. Nothing about privacy. */
export const RESET_VOICE_RESETS = [
  "wake word, language and reply language",
  "every engine back on Auto",
  "the voice of each engine, mood, spoken answer length and loudness trim",
  "timing: follow-up window, spoken-yes window, push-to-talk tail, idle end",
  "other-audio lowering",
] as const;

/** What it never touches: privacy, the library and anything that identifies the owner. */
export const RESET_VOICE_KEEPS = [
  "your voice library and imported voices",
  "pronunciations and vocabulary",
  "Keep speech on this PC and cloud voice permissions",
  "your saved voice and who she answers",
] as const;

/** The confirm text: names what is reset and what is kept, so the owner decides with the facts. */
export function resetVoiceConfirmText(): string {
  return `Reset voice defaults? This puts back: ${RESET_VOICE_RESETS.join("; ")}. It keeps: ${RESET_VOICE_KEEPS.join("; ")}. Hands-free stays off and nothing is muted.`;
}

type ResetDefaults = {
  wake: unknown;
  approvalTtlSec: number;
  pttTailMs: number;
  addressWindowSec: number;
};

/**
 * The patch of "Reset voice defaults": the earlier fields plus the new ones, taken from the stored defaults so there is
 * one source. Privacy, the library, cloud permissions and the voiceprint choices are never in it, so a reset cannot
 * loosen them. `defaults` is `DEFAULT_PREFERENCES.voice`.
 */
export function resetVoicePatch(defaults: ResetDefaults): Record<string, unknown> {
  return {
    wakeWord: "friday",
    recognitionLang: "auto",
    speechLang: "hi-IN",
    voiceName: "",
    speakReplies: true,
    hinglish: true,
    ttsEngine: "auto",
    speakingEngine: "auto",
    sttSize: "auto",
    engineVoices: {},
    voiceMood: "",
    replyLength: "short",
    loudnessTrimDb: 0,
    earEngines: {},
    ownEar: "",
    idleAutoEndSec: 0,
    pauseMediaWhileSpeaking: false,
    duckOthers: true,
    approvalTtlSec: defaults.approvalTtlSec,
    pttTailMs: defaults.pttTailMs,
    addressWindowSec: defaults.addressWindowSec,
    wake: defaults.wake,
  };
}

/* ------------------------------------------------------- every voice setting has a visible writer (or says why not) */

/** One visible writer: the files that hold its key (the page and, where a pure model builds the patch, the model) and the label the owner sees. */
export type KeyWriter = { files: readonly string[]; label: string } | { internal: string };

const SETTINGS = "src/components/friday/settings/";
/** The tabs of the page; a switch stands in one of them. */
const PAGE = [
  "Overview",
  "Hearing",
  "Speaking",
  "Library",
  "Microphone",
  "Turns",
  "Engines",
  "Privacy",
]
  .map((tab) => `${SETTINGS}voice/Voice${tab}Tab.tsx`)
  .concat(
    ["LocalVoicePicker", "VoiceLibraryPanel", "VoiceTasksCard"].map(
      (part) => `${SETTINGS}voice/${part}.tsx`,
    ),
  );
const TIMING = [`${SETTINGS}VoiceTimingCard.tsx`, `${SETTINGS}voice-timing-model.ts`] as const;
const IDENTITY = [
  `${SETTINGS}VoiceIdentityCard.tsx`,
  `${SETTINGS}voice-identity-model.ts`,
] as const;
/** Where voice runs: one control and one row for each part, the same in Settings and in Models. */
const MODE = [
  "src/components/friday/models/voice/StageModeControl.tsx",
  "src/lib/friday/voice-engine/voice-setup.ts",
] as const;
const MANUAL = [`${SETTINGS}VoiceEnginesManual.tsx`, `${SETTINGS}voice-engines-model.ts`] as const;

/**
 * Every key of `DEFAULT_PREFERENCES.voice` names the files and the visible label that write it, or says why it is
 * internal. `core/__tests__/voice-key-writers.test.ts` checks the table against the real defaults and the real files,
 * so a new key cannot ship without a place to change it.
 */
export const VOICE_KEY_WRITERS: Record<string, KeyWriter> = {
  wakeWord: { files: PAGE, label: "Wake word" },
  recognitionLang: { files: PAGE, label: "Recognition language" },
  inputDeviceId: { files: [`${SETTINGS}VoiceAudioPickers.tsx`], label: "Microphone" },
  outputDeviceId: { files: [`${SETTINGS}VoiceAudioPickers.tsx`], label: "Speaker" },
  noiseSuppression: {
    files: [`${SETTINGS}VoiceAudioPickers.tsx`],
    label: "Noise suppression on the microphone",
  },
  ttsEngine: { files: [`${SETTINGS}VoiceAudioPickers.tsx`], label: "Voice engine" },
  defaultsRev: {
    internal:
      "counts the shipped defaults this install took over; every switch it sets has its own row",
  },
  engineMode: {
    internal: "the fallback of the ear and speaker modes, which have their own pickers",
  },
  earMode: { files: MODE, label: "Listening mode" },
  speakerMode: { files: MODE, label: "Speaking mode" },
  speechLang: {
    files: [...IDENTITY.slice(0, 1), `${SETTINGS}voice-timing-model.ts`],
    label: "Reply language",
  },
  voiceName: { files: PAGE, label: "Voice" },
  rate: { files: [`${SETTINGS}FridayVoice.tsx`], label: "Speaking rate" },
  pitch: { files: [`${SETTINGS}FridayVoice.tsx`], label: "Pitch" },
  volume: { files: [`${SETTINGS}FridayVoice.tsx`], label: "Volume" },
  speakReplies: { files: PAGE, label: "Speak FRIDAY's replies out loud in auto mode" },
  hinglish: { files: PAGE, label: "Reply in natural Hindi–English mix (Hinglish)" },
  duckOthers: { files: TIMING, label: "Lower other audio while FRIDAY speaks" },
  whisperMode: { files: PAGE, label: "Quiet voice" },
  privacyMode: { files: PAGE, label: "Keep speech on this PC" },
  pauseDuringCalls: { files: PAGE, label: "Pause listening during calls" },
  realtimeExperiment: { files: PAGE, label: "Realtime voice (experimental)" },
  turn: { files: TIMING, label: "How long she waits after you stop" },
  understanding: { files: TIMING, label: "Fix a restarted phrase" },
  approvalTtlSec: { files: TIMING, label: "Spoken yes lasts" },
  fastFirstClause: { files: PAGE, label: "Fast first clause (experimental)" },
  pcmPlayback: { files: PAGE, label: "Play the local voice as raw samples (experimental)" },
  prewarm: { files: PAGE, label: "Warm up the voice when Auto mode starts" },
  trimHistoryToPlayed: { files: PAGE, label: "Remember only what I heard when I cut her off" },
  tasks: { files: PAGE, label: "How much she says about a task" },
  interruptGate: { files: PAGE, label: "Ignore nods while she talks" },
  pttTailMs: { files: TIMING, label: "Push-to-talk tail" },
  pttKey: { files: ["src/components/friday/VoiceQuickControls.tsx"], label: "Push-to-talk key" },
  wake: { files: TIMING, label: "Wake sensitivity" },
  instantAck: { files: PAGE, label: "Say a short acknowledgement while I work" },
  eagerTurn: { files: PAGE, label: "Start thinking before I finish speaking (experimental)" },
  echoReference: {
    files: PAGE,
    label: "Cancel her own voice from the microphone (experimental)",
  },
  cloudVoice: { files: [`${SETTINGS}VoiceEngineSettings.tsx`], label: "Enable cloud AI" },
  pronunciations: { files: [`${SETTINGS}VoiceEngineSettings.tsx`], label: "said as" },
  tidyDictation: { files: PAGE, label: "Tidy the words shown for what I say" },
  liveWords: { files: PAGE, label: "Show words while I speak (experimental)" },
  streamEngine: { files: PAGE, label: "FRIDAY's own streaming ear (experimental)" },
  ears: { files: [`${SETTINGS}VoiceEarsSettings.tsx`], label: "Speech detector" },
  itn: { files: PAGE, label: "Write spoken numbers, times and money as digits" },
  liveWake: { files: PAGE, label: "Listen for the wake word live (needs a wake model)" },
  recogniseMyVoice: { files: [`${SETTINGS}VoiceEnrollment.tsx`], label: "Recognise my voice" },
  ownerVoiceOnly: { files: [`${SETTINGS}VoiceEnrollment.tsx`], label: "Only answer my voice" },
  strangerReply: { files: [`${SETTINGS}VoiceEnrollment.tsx`], label: "When somebody else talks" },
  learnOwnerVoice: {
    files: [`${SETTINGS}VoiceEnrollment.tsx`],
    label: "Learn my voice from our talks",
  },
  replyLength: { files: [`${SETTINGS}FridayVoice.tsx`], label: "Spoken answers" },
  personalWake: {
    files: [`${SETTINGS}VoiceEnrollment.tsx`],
    label: "Wake on my own recordings of the wake word",
  },
  vocabulary: {
    files: [`${SETTINGS}VoiceEnrollment.tsx`],
    label: "Words and names FRIDAY should expect (comma separated)",
  },
  hindiVoice: { files: [`${SETTINGS}voice/OnlineVoices.tsx`], label: "Hindi voice" },
  englishVoice: { files: [`${SETTINGS}voice/OnlineVoices.tsx`], label: "English voice" },
  voicePreset: {
    files: [`${SETTINGS}FridayVoice.tsx`, "src/lib/friday/voice-presets.ts"],
    label: "Speaking rate",
  },
  voicePresetVersion: {
    internal: "the version stamp of the stored preset, written with the preset",
  },
  notesRetentionDays: {
    files: ["src/components/friday/VoiceNotesPanel.tsx"],
    label: "Voice notes and meeting notes",
  },
  expressiveSpeech: { files: PAGE, label: "Expressive speech" },
  speechPrep: { files: PAGE, label: "Speech Prep for Hindi and Hinglish" },
  confirmLevel: { files: PAGE, label: "How often she asks yes or no" },
  hindiLightVoice: { files: PAGE, label: "Use FRIDAY Voice Lite for Hindi (optional download)" },
  keepUtteranceWavs: {
    files: [`${SETTINGS}VoicePrivacy.tsx`],
    label: "Keep my spoken clips for diagnostics",
  },
  utteranceWavDays: { files: [`${SETTINGS}VoicePrivacy.tsx`], label: "Keep clips for" },
  localVoiceStyle: {
    files: [`${SETTINGS}FridayVoice.tsx`, "src/lib/friday/her-voice.ts"],
    label: "Local voice",
  },
  sttSize: { files: [`${SETTINGS}VoiceAudioPickers.tsx`], label: "Speech model size" },
  sttMultilingual: { files: PAGE, label: "Check the language on every phrase (experimental)" },
  hinglishEar: {
    files: [`${SETTINGS}VoiceEnginesManual.tsx`],
    label: "Use the large Hinglish ear",
  },
  hinglishScript: { files: PAGE, label: "Hinglish script" },
  captionScript: { files: PAGE, label: "Caption letters" },
  stageModes: { files: MODE, label: "Brain for voice mode" },
  cloudVoiceByProvider: {
    files: [`${SETTINGS}VoiceModePicker.tsx`],
    label: "Cloud voice (Gemini speech)",
  },
  liveConversation: { files: [`${SETTINGS}VoiceModePicker.tsx`], label: "Live conversation" },
  addressName: { files: PAGE, label: "Address name" },
  addressMode: { files: PAGE, label: "When FRIDAY answers" },
  listenStyle: { files: PAGE, label: "How Auto mode listens" },
  addressWindowSec: { files: TIMING, label: "Follow-up window after she answers" },
  heardKeepMin: { files: PAGE, label: "Heard lines kept on this PC" },
  heardKeepRows: { files: PAGE, label: "Heard rows kept on this PC" },
  allowAmbientCloud: {
    files: TIMING,
    label: "Let her use what she overheard in a cloud prompt",
  },
  engineVoices: { files: IDENTITY, label: "Voice of each engine" },
  voiceMood: {
    files: [`${SETTINGS}FridayVoice.tsx`, "src/lib/friday/voice-presets.ts"],
    label: "How she sounds (mood)",
  },
  loudnessTrimDb: { files: IDENTITY, label: "Loudness trim" },
  speakingEngine: { files: MANUAL, label: "Engines (manual)" },
  earEngines: { files: MANUAL, label: "Engines (manual)" },
  ownEar: { files: ["src/components/friday/models/voice/OwnEar.tsx"], label: "Use as ear" },
  idleAutoEndSec: { files: TIMING, label: "End Auto mode when nothing happens" },
  pauseMediaWhileSpeaking: { files: TIMING, label: "Lower other audio while FRIDAY speaks" },
  audioPins: {
    files: [`${SETTINGS}VoiceAudioPlanCard.tsx`, `${SETTINGS}voice-audio-plan-model.ts`],
    label: "Echo handling",
  },
  audioTuning: {
    internal:
      "the measured-latency record the tuner writes (shown, and cleared, on the Measured tuning card); the owner pins values through audioPins",
  },
  models: { files: PAGE, label: "Voice Library" },
  activeId: {
    files: [`${SETTINGS}voice/VoiceLibraryPanel.tsx`, "src/lib/friday/her-voice.ts"],
    label: "Voice Library",
  },
};
