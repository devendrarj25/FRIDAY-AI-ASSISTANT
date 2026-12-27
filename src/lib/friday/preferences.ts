/**
 * FRIDAY preferences — the single canonical settings store.
 *
 * Everything the Settings page exposes lives here. The store hydrates once
 * from the desktop bridge (`config/friday-preferences.json` inside the
 * workspace, written by the main process) and falls back to localStorage in
 * the browser preview, so FRIDAY never resets after a restart.
 *
 * Writes are merged and debounced: flipping ten toggles costs one disk write.
 */
import { upgradeVoiceDefaults, VOICE_PRESET_VERSION } from "./voice-presets";
import {
  DEFAULT_VOICE_CLOUD_PREFS,
  type VoiceCloudPrefs,
} from "./voice-engine/voice-cloud-settings";
import {
  ENGINE_MODE_DEFAULT,
  engineModeFromCloudPrefs,
  sanitizeEngineMode,
  type EngineMode,
} from "./voice-engine/voice-mode";
import {
  DEFAULT_INTERRUPT_GATE,
  sanitizeInterruptGate,
  type InterruptGatePrefs,
} from "./voice-engine/interruption-controller";
import { normalizePttTailMs, PTT_TAIL_DEFAULT_MS } from "./push-to-talk";
import { PTT_KEY_DEFAULT, sanitizePttKey, type PttKeyId } from "./push-to-talk-key";
import { normalizeWakeGuardConfig, WAKE_GUARD_DEFAULTS, type WakeGuardConfig } from "./wake-guard";
import { registerFlush } from "./persist";
import { collapseEagerTurn, eagerTurnPatch } from "./voice-duplicates";
import { DEFAULT_AUDIO_PINS, sanitizeAudioPins, type AudioPins } from "./voice-engine/audio-pins";
import {
  DEFAULT_AUDIO_TUNING,
  sanitizeAudioTuning,
  type AudioTuning,
} from "./voice-engine/audio-tuning-record";
import {
  cleanMood,
  sanitizeEngineVoices,
  sanitizeLoudnessTrim,
  sanitizeSpeakingPick,
  type EngineVoiceMap,
  type SpeakingPick,
  type VoiceMood,
} from "./voice-engine/identity-prefs";
import { cleanReplyLength, type ReplyLength } from "./voice-engine/spoken-manner";
import {
  CAPTION_SCRIPT_DEFAULT,
  cleanCaptionScript,
  type CaptionScript,
} from "./voice-engine/roman-caption";

/** How the voice task desk behaves while the owner keeps talking. Read by the voice conductor; stored in `voice.tasks`. */
export type VoiceTaskPrefs = {
  /** Tasks that may run at once (1 to 3). The settings page holds it at 1 until parallel lanes exist. */
  maxParallel: number;
  /** How much she says about a running task. */
  narration: "quiet" | "normal" | "chatty";
  /** Most spoken progress lines in one minute (0 to 6). */
  progressLinesPerMinute: number;
  /** Say a short line when a task is done. */
  speakDone: boolean;
  /** After a restart, ask before resuming tasks that were running; "auto" resumes read-only tasks under Full autonomy only. */
  resumeAfterRestart: "ask" | "auto";
  /** A quick question asked while a task runs is answered at once, beside the task. */
  sideQuestionLane: boolean;
};

export const DEFAULT_VOICE_TASK_PREFS: VoiceTaskPrefs = {
  maxParallel: 1,
  narration: "normal",
  progressLinesPerMinute: 3,
  speakDone: true,
  resumeAfterRestart: "ask",
  sideQuestionLane: true,
};

const wholeIn = (value: unknown, min: number, max: number, fallback: number): number =>
  typeof value === "number" && Number.isFinite(value)
    ? Math.min(max, Math.max(min, Math.floor(value)))
    : fallback;

/** How often she asks yes or no before a spoken order: only when it cannot be undone, also when cautious, or every time. */
export const CONFIRM_LEVELS = ["rare", "normal", "always"] as const;
export type VoiceConfirmLevel = (typeof CONFIRM_LEVELS)[number];

/** An unknown or missing word (an old stored shape) reads `rare`. */
export function sanitizeConfirmLevel(value: unknown): VoiceConfirmLevel {
  return (CONFIRM_LEVELS as readonly unknown[]).includes(value)
    ? (value as VoiceConfirmLevel)
    : "rare";
}

/**
 * The local voice styles the speech worker understands: "" and "friday" are FRIDAY's own default voice (sweet and
 * warm), "friday-bright" and "friday-calm" are its two variants, "sister-…" are six other voices of FRIDAY Voice Live, F1 to F5 and M1, M2 are the bundled presets.
 * An id outside this list (an old, odd or hand-edited stored value) is never sent to the engine.
 */
export const LOCAL_VOICE_STYLES = [
  "",
  "friday",
  "friday-bright",
  "friday-calm",
  "sister-a",
  "sister-c",
  "sister-d",
  "sister-e",
  "sister-f",
  "sister-g",
  "F1",
  "F2",
  "F3",
  "F4",
  "F5",
  "M1",
  "M2",
] as const;
export type LocalVoiceStyle = (typeof LOCAL_VOICE_STYLES)[number];

/** A stored value that is not on the list reads "" (the FRIDAY voice); an explicit old F1 to F5 stays as chosen. */
export function sanitizeLocalVoiceStyle(value: unknown): LocalVoiceStyle {
  return (LOCAL_VOICE_STYLES as readonly unknown[]).includes(value)
    ? (value as LocalVoiceStyle)
    : "";
}

/**
 * The engines the owner may pin. `supertonic` and `sapi` are the names `rankTtsProviders` takes as `prefer`;
 * `kokoro` and `hindi-light` are the local engines the raw-sample voice op takes by name (the kernel reports the one
 * that really spoke and why another did when the pinned one could not).
 */
export const TTS_ENGINE_PICKS = ["auto", "supertonic", "sapi", "kokoro", "hindi-light"] as const;
export type TtsEnginePick = (typeof TTS_ENGINE_PICKS)[number];

/** An unknown or missing word (an old stored shape) reads `auto`, today's order. */
export function sanitizeTtsEngine(value: unknown): TtsEnginePick {
  return (TTS_ENGINE_PICKS as readonly unknown[]).includes(value)
    ? (value as TtsEnginePick)
    : "auto";
}

export const STT_SIZE_PICKS = [
  "auto",
  "tiny",
  "base",
  "small",
  "medium",
  "large-v3-turbo",
  "large-v3",
] as const;
export type SttSizePick = (typeof STT_SIZE_PICKS)[number];

/** An unknown or missing size reads `auto`, the size measured for this PC. */
export const HINGLISH_EAR_PICKS = ["off", "trelis"] as const;
export type HinglishEarPick = (typeof HINGLISH_EAR_PICKS)[number];

/** An unknown or missing word reads "off": the large Hinglish ear never runs unless the owner chose it. */
export function sanitizeHinglishEar(value: unknown): HinglishEarPick {
  return (HINGLISH_EAR_PICKS as readonly unknown[]).includes(value)
    ? (value as HinglishEarPick)
    : "off";
}

/** The script of a Hinglish (mixed) line: Devanagari (default, the documented script policy) or Roman letters. */
export const HINGLISH_SCRIPT_PICKS = ["devanagari", "roman"] as const;
export type HinglishScript = (typeof HINGLISH_SCRIPT_PICKS)[number];
export function sanitizeHinglishScript(value: unknown): HinglishScript {
  return value === "roman" ? "roman" : "devanagari";
}

/**
 * The voice brain's own mode (Settings, Voice). Listening and speaking keep their own keys (`earMode`, `speakerMode`);
 * this holds the stage that had none. An install saved before it starts Local only when listening and speaking were
 * both Local, so the Local voice mode keeps the brain on this PC as it said (see brain/cognitive-route.ts).
 */
export type VoiceStageModes = { brain: EngineMode };
export function sanitizeVoiceStageModes(value: unknown): VoiceStageModes {
  const brain =
    value && typeof value === "object" ? (value as { brain?: unknown }).brain : undefined;
  return { brain: sanitizeEngineMode(brain) };
}

/** The owner's cloud voice per provider (`{ gemini: "Kore" }`): short ids only, at most 16 providers. */
export function sanitizeCloudVoiceByProvider(value: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return out;
  for (const [provider, voice] of Object.entries(value as Record<string, unknown>).slice(0, 16)) {
    if (!/^[a-z][a-z0-9-]{0,31}$/.test(provider)) continue;
    if (typeof voice !== "string") continue;
    const id = voice.trim();
    // The same shape the voice lane accepts (voice-engine/voice-mode.ts cloudVoiceFor): a stock voice id.
    if (/^[A-Za-z0-9_.-]{2,64}$/.test(id)) out[provider] = id;
  }
  return out;
}

export function sanitizeSttSize(value: unknown): SttSizePick {
  return (STT_SIZE_PICKS as readonly unknown[]).includes(value) ? (value as SttSizePick) : "auto";
}

/**
 * FRIDAY's own streaming ear. `auto` (the shipped default) lets this PC decide: on only with at least 4 cores
 * and a speed check that passes (electron/stt.cjs createStreamAuto, rule in
 * electron/voice-weights.cjs STREAM_AUTO), otherwise the ordinary listening path with the reason in the status. A
 * named engine is the owner's "on" and `off` is the owner's "off": both always win over the hardware check. The
 * same words are electron/stt.cjs STREAM_ENGINES and kernel/stream_ear.py SETTING_WORDS.
 */
export const STREAM_ENGINE_PICKS = ["off", "auto", "nemotron", "stream-ear-nemotron"] as const;
export type StreamEnginePick = (typeof STREAM_ENGINE_PICKS)[number];

/**
 * Counts the times a shipped voice default went from off to on. Revision 2 (2026-12-26): the instant acknowledgement, the
 * early draft and the live words, after the live ear, the echo guard and the end of a turn were made safe for them.
 */
export const VOICE_DEFAULTS_REV = 2;

/** The shipped default of `voice.streamEngine`. */
export const STREAM_ENGINE_DEFAULT: StreamEnginePick = "auto";

/**
 * An unknown word reads `off` (never a guess that turns listening on). A missing one never reaches here: the merge
 * fills it with the default, so a stored shape from before the setting existed reads `auto`. A stored `off` stays
 * `off`: the old default and an owner's own choice look the same on disk, so it is kept as the owner's.
 */
export function sanitizeStreamEngine(value: unknown): StreamEnginePick {
  return (STREAM_ENGINE_PICKS as readonly unknown[]).includes(value)
    ? (value as StreamEnginePick)
    : "off";
}

/** A device id is a short string; anything else (an old or hand-edited shape) reads the system default. */
export function sanitizeDeviceId(value: unknown): string {
  return typeof value === "string" ? value.trim().slice(0, 400) : "";
}

/** Days a kept utterance clip stays: a whole number from 1 to 90; anything else reads 7. */
export function sanitizeWavDays(value: unknown): number {
  const n = typeof value === "number" ? Math.round(value) : Number.NaN;
  return Number.isFinite(n) ? Math.min(90, Math.max(1, n)) : 7;
}

export const VOICE_TURN_CLASSIFIER_PICKS = ["off", "shadow", "live"] as const;

/** Turn-taking tuning (version 1). The end-of-turn classifier starts in shadow: it scores, it never acts. */
export type VoiceTurnPrefs = {
  v: 1;
  /** Learn the owner's own pause length from past turns. Off until tried on this PC. */
  calibrate: boolean;
  /** Use the sentence-final prior when deciding a turn has ended. */
  eotPrior: boolean;
  /** off: not run; shadow: scored and logged only; live: stored, but it still acts as shadow until its gates are met on this PC. */
  classifier: (typeof VOICE_TURN_CLASSIFIER_PICKS)[number];
  /** The longest wait for more speech before a turn is closed (1200 to 4000 ms). */
  maxWaitMs: number;
};

export const DEFAULT_VOICE_TURN: VoiceTurnPrefs = {
  v: 1,
  calibrate: false,
  eotPrior: true,
  classifier: "shadow",
  maxWaitMs: 2400,
};

/** A missing, partial or hand-edited `voice.turn` reads the defaults key by key; unknown words fall back, numbers clamp. */
export function sanitizeVoiceTurn(input: unknown): VoiceTurnPrefs {
  const src = (input && typeof input === "object" && !Array.isArray(input) ? input : {}) as {
    [K in keyof VoiceTurnPrefs]?: unknown;
  };
  const d = DEFAULT_VOICE_TURN;
  return {
    v: 1,
    calibrate: src.calibrate === true,
    eotPrior: typeof src.eotPrior === "boolean" ? src.eotPrior : d.eotPrior,
    classifier: pick(VOICE_TURN_CLASSIFIER_PICKS, src.classifier, d.classifier),
    maxWaitMs: wholeIn(src.maxWaitMs, 1200, 4000, d.maxWaitMs),
  };
}

export const VOICE_LEXICON_FIX_PICKS = ["off", "hints", "apply"] as const;

/** How well she understands (version 1): self-repair of a restarted phrase, the short command lane, the lexicon fix. */
export type VoiceUnderstandingPrefs = {
  v: 1;
  /** "no, I mean ..." and a restarted phrase keep only the last version. */
  selfRepair: boolean;
  /** A short known command skips the full brain turn. */
  commandLane: boolean;
  /** Lexicon corrections of heard words: off, hints (a hint to the brain) or apply (the words are rewritten). */
  lexiconFix: (typeof VOICE_LEXICON_FIX_PICKS)[number];
};

export const DEFAULT_VOICE_UNDERSTANDING: VoiceUnderstandingPrefs = {
  v: 1,
  selfRepair: true,
  commandLane: true,
  lexiconFix: "hints",
};

/** A missing, partial or hand-edited `voice.understanding` reads the defaults key by key. */
export function sanitizeVoiceUnderstanding(input: unknown): VoiceUnderstandingPrefs {
  const src = (input && typeof input === "object" && !Array.isArray(input) ? input : {}) as {
    [K in keyof VoiceUnderstandingPrefs]?: unknown;
  };
  const d = DEFAULT_VOICE_UNDERSTANDING;
  return {
    v: 1,
    selfRepair: typeof src.selfRepair === "boolean" ? src.selfRepair : d.selfRepair,
    commandLane: typeof src.commandLane === "boolean" ? src.commandLane : d.commandLane,
    lexiconFix: pick(VOICE_LEXICON_FIX_PICKS, src.lexiconFix, d.lexiconFix),
  };
}

/** What Off stores in `addressWindowSec`: the session reads zero or less as its 8 s default, so Off is one millisecond. */
export const FOLLOW_UP_OFF_SEC = 0.001;
/** The longest follow-up window the session honours. */
export const FOLLOW_UP_MAX_SEC = 60;

/** A stored follow-up window: a number from 0.001 to 60 seconds; zero, junk or a missing value reads the 8 s default. */
export function sanitizeFollowUpSec(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return 8;
  return Math.min(FOLLOW_UP_MAX_SEC, Math.max(FOLLOW_UP_OFF_SEC, value));
}

/** Idle seconds before Auto mode ends by itself: 0 (never) or 30 s to 2 h; anything else reads 0. */
export function sanitizeIdleAutoEndSec(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return 0;
  return Math.min(7200, Math.max(30, Math.round(value)));
}

/** The languages a listening ear can be picked for. */
export const EAR_PICK_LANGS = ["hi", "en", "hinglish"] as const;
export type EarEnginePicks = Partial<Record<(typeof EAR_PICK_LANGS)[number], string>>;

/** A stored per-language ear pick: only the three languages, only an id shaped like a registry id; "auto" is not stored. */
export function sanitizeOwnEar(value: unknown): string {
  const name = typeof value === "string" ? value.trim() : "";
  return /^[a-z0-9_][\w.-]{0,79}$/.test(name) ? name : "";
}

export function sanitizeEarEngines(value: unknown): EarEnginePicks {
  const out: EarEnginePicks = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return out;
  for (const lang of EAR_PICK_LANGS) {
    const id = (value as Record<string, unknown>)[lang];
    if (typeof id === "string" && /^[a-z0-9][a-z0-9._-]{0,63}$/.test(id) && id !== "auto")
      out[lang] = id;
  }
  return out;
}

/** Seconds a spoken yes stays valid: a whole number from 10 to 60; anything else reads 30. */
export function sanitizeApprovalTtlSec(value: unknown): number {
  return wholeIn(value, 10, 60, 30);
}

export const EARS_AGC_PICKS = ["browser", "own", "off"] as const;
export const EARS_VAD_PICKS = ["auto", "silero", "energy"] as const;
export const EARS_EAGERNESS_PICKS = ["eager", "normal", "patient"] as const;
/** The clean-up copy engines. RNNoise is not here: nothing ships or runs it, and a stored `rnnoise` is read as `gtcrn` (`sanitizeVoiceEars`). */
export const EARS_DENOISE_PICKS = ["off", "gtcrn", "dpdfnet2"] as const;
export const EARS_SCENE_PICKS = ["off", "score"] as const;
export const EARS_OTHER_VOICE_PICKS = ["off", "score", "hold"] as const;

/**
 * How FRIDAY's own listening front end behaves, stored as `voice.ears` (shape version 1). The ordinary browser
 * microphone filter stays `voice.noiseSuppression`; nothing here replaces it.
 */
export type VoiceEarsPrefs = {
  v: 1;
  /** Cut rumble, hum and handling thumps below 85 Hz before the sound is used. */
  hpf: boolean;
  /** Who levels the volume: the browser (today), FRIDAY's own slow leveller, or nobody. */
  agc: (typeof EARS_AGC_PICKS)[number];
  /** Warn in the diagnostics when the microphone is clipping. A meter only. */
  clipWarn: boolean;
  /** The speech detector: automatic, the small model, or the loudness-only one. */
  vad: (typeof EARS_VAD_PICKS)[number];
  /** Speech probability that starts a phrase (0.2 to 0.9). */
  vadStart: number;
  /** Probability below which the phrase is over (0.05 up to vadStart minus 0.05). */
  vadEnd: number;
  /** Shortest sound that counts as speech, in milliseconds (60 to 400). */
  minSpeechMs: number;
  /** Sound kept from just before speech starts, in milliseconds (200 to 1000). */
  preRollMs: number;
  /** How long she waits after a pause before taking the turn. */
  eagerness: (typeof EARS_EAGERNESS_PICKS)[number];
  /** Start preparing an answer at a likely end of turn; dropped if you keep talking. */
  eagerTurn: boolean;
  /** An optional clean-up copy for the speech model only. */
  denoise: (typeof EARS_DENOISE_PICKS)[number];
  /** Score what the room sounds like (speech, music, TV, noise). A score only. */
  scene: (typeof EARS_SCENE_PICKS)[number];
  /** Score whether a voice is the owner's. It never approves anything. */
  otherVoice: (typeof EARS_OTHER_VOICE_PICKS)[number];
  /** Use the PC's own playback as the echo reference. Off until tried on this PC. */
  pcAudioRef: boolean;
};

export const DEFAULT_VOICE_EARS: VoiceEarsPrefs = {
  v: 1,
  hpf: true,
  agc: "browser",
  clipWarn: true,
  vad: "auto",
  vadStart: 0.5,
  vadEnd: 0.35,
  minSpeechMs: 120,
  preRollMs: 500,
  eagerness: "normal",
  eagerTurn: true,
  denoise: "off",
  scene: "score",
  otherVoice: "score",
  pcAudioRef: false,
};

const pick = <T extends string>(list: readonly T[], value: unknown, fallback: T): T =>
  (list as readonly unknown[]).includes(value) ? (value as T) : fallback;

const rounded = (value: unknown, min: number, max: number, fallback: number): number =>
  typeof value === "number" && Number.isFinite(value)
    ? Math.round(Math.min(max, Math.max(min, value)) * 100) / 100
    : fallback;

/**
 * A missing, partial or hand-edited `voice.ears` (an install from before it existed has none) reads the defaults
 * key by key; unknown words fall back and numbers clamp. The end threshold always sits at least 0.05 below the start.
 */
export function sanitizeVoiceEars(input: unknown): VoiceEarsPrefs {
  const src = (input && typeof input === "object" ? input : {}) as {
    [K in keyof VoiceEarsPrefs]?: unknown;
  };
  const d = DEFAULT_VOICE_EARS;
  const vadStart = rounded(src.vadStart, 0.2, 0.9, d.vadStart);
  const endCeiling = Math.round((vadStart - 0.05) * 100) / 100;
  return {
    v: 1,
    hpf: src.hpf === undefined ? d.hpf : src.hpf !== false,
    agc: pick(EARS_AGC_PICKS, src.agc, d.agc),
    clipWarn: src.clipWarn === undefined ? d.clipWarn : src.clipWarn !== false,
    vad: pick(EARS_VAD_PICKS, src.vad, d.vad),
    vadStart,
    vadEnd: rounded(src.vadEnd, 0.05, endCeiling, Math.min(d.vadEnd, endCeiling)),
    minSpeechMs: wholeIn(src.minSpeechMs, 60, 400, d.minSpeechMs),
    preRollMs: wholeIn(src.preRollMs, 200, 1000, d.preRollMs),
    eagerness: pick(EARS_EAGERNESS_PICKS, src.eagerness, d.eagerness),
    eagerTurn: src.eagerTurn === undefined ? d.eagerTurn : src.eagerTurn === true,
    denoise: pick(EARS_DENOISE_PICKS, src.denoise === "rnnoise" ? "gtcrn" : src.denoise, d.denoise),
    scene: pick(EARS_SCENE_PICKS, src.scene, d.scene),
    otherVoice: pick(EARS_OTHER_VOICE_PICKS, src.otherVoice, d.otherVoice),
    pcAudioRef: src.pcAudioRef === true,
  };
}

/** A stored or edited value is always made safe: unknown words fall back, numbers clamp, an old shape reads the defaults. */
export function sanitizeVoiceTaskPrefs(
  input: Partial<VoiceTaskPrefs> | null | undefined,
): VoiceTaskPrefs {
  const src = input ?? {};
  const d = DEFAULT_VOICE_TASK_PREFS;
  return {
    maxParallel: wholeIn(src.maxParallel, 1, 3, d.maxParallel),
    narration:
      src.narration === "quiet" || src.narration === "chatty" || src.narration === "normal"
        ? src.narration
        : d.narration,
    progressLinesPerMinute: wholeIn(src.progressLinesPerMinute, 0, 6, d.progressLinesPerMinute),
    speakDone: src.speakDone !== false,
    resumeAfterRestart: src.resumeAfterRestart === "auto" ? "auto" : "ask",
    sideQuestionLane: src.sideQuestionLane !== false,
  };
}

/** One selectable, individually tuned FRIDAY voice. */
export type VoiceModel = {
  id: string;
  label: string;
  /**
   * "system" = installed OS/browser voice, "file" = a voice made from the owner's recording (`style`),
   * "neural" = free edge-tts neural voice (natural Hindi / Indian English).
   */
  kind: "system" | "file" | "neural";
  voiceName: string;
  /** `own:<id>`: the voice FRIDAY made from the recording (own-voices.ts). An old entry without it cannot speak. */
  style?: string;
  /** Absolute path of the imported file inside the workspace (file voices). */
  filePath?: string;
  sizeBytes?: number;
  lang: string;
  rate: number;
  pitch: number;
  volume: number;
  addedAt: number;
};

/** What somebody else hears while FRIDAY answers only her owner. */
export type StrangerReply = "silent" | "polite";

export type VoicePreferences = {
  /** Word that wakes FRIDAY up in auto mode. */
  wakeWord: string;
  /** Recognition language (Indian English / Hindi supported). */
  recognitionLang: string;
  /** Preferred Windows audio input device id ("" = system default). */
  inputDeviceId: string;
  /** Preferred speaker (audio output) device id ("" = system default). A missing device falls back to the default. */
  outputDeviceId: string;
  /** The browser's own noise suppression on the microphone. On is how FRIDAY has always opened it. */
  noiseSuppression: boolean;
  /** Which engine speaks: auto keeps today's order; supertonic (FRIDAY Voice) is the local voice only; sapi is the system voice only. */
  ttsEngine: TtsEnginePick;
  /** Spoken reply language. */
  speechLang: string;
  /** Preferred voice name, e.g. Microsoft Swara Online (Natural) - Hindi. */
  voiceName: string;
  rate: number;
  pitch: number;
  volume: number;
  speakReplies: boolean;
  /** Reply in natural Hindi–English mix (Hinglish) the owner speaks in. */
  hinglish: boolean;
  /** Lower other apps while FRIDAY is speaking. Quiet hours do not duck them. */
  duckOthers: boolean;
  /** Quieter speech. It does not change a permission. */
  whisperMode: boolean;
  /** Cloud speech stays off even when a Neural voice is selected. */
  privacyMode: boolean;
  /** Stay quiet while a known call app is open. */
  pauseDuringCalls: boolean;
  /** Opt-in: overlap listening, thinking and speaking tighter (Auto mode only). */
  realtimeExperiment: boolean;
  /** Turn-taking tuning: calibration, end-of-turn prior, classifier mode, longest wait. */
  turn: VoiceTurnPrefs;
  /** Self-repair, the command lane and the lexicon fix. */
  understanding: VoiceUnderstandingPrefs;
  /** Seconds a spoken yes stays valid (10 to 60). */
  approvalTtlSec: number;
  /** On by default: the first spoken clause is cut small (4 to 8 words, at a comma or a dash) so the first sound comes sooner. */
  fastFirstClause: boolean;
  /** On by default: the local voice's clauses are played as raw samples through the gapless scheduler, not as a WAV file; the first failure turns it off for the session and speech goes on through the file path. */
  pcmPlayback: boolean;
  /** Warm the speech, voice, turn and brain engines once when Auto mode opens the microphone. Changes no audio. */
  prewarm: boolean;
  /** When a reply is cut off, the conversation remembers only the part that was heard, marked as cut. */
  trimHistoryToPlayed: boolean;
  /** Tasks that run while the owner keeps talking: narration, progress lines, restart, side questions. */
  tasks: VoiceTaskPrefs;
  /**
   * While she speaks, a nod ("hmm", "haan") or a cough only lowers her volume; she stops for real words, a stop word
   * or an answer to her question. On by default; the three numbers are the thresholds.
   */
  interruptGate: InterruptGatePrefs;
  /** Push-to-talk: how long the segment stays open after the key is released (100 to 800 ms). */
  pttTailMs: number;
  /** Push-to-talk: the hold key (Auto only, with the listen style Push-to-talk). Ctrl+Space is the default. */
  pttKey: PttKeyId;
  /** Hands-free wake gates: cooldown, speech before a wake, follow-up window, room-noise raise. Each value is bounded. */
  wake: WakeGuardConfig;
  /**
   * The shipped defaults this install has taken over (`VOICE_DEFAULTS_REV`): new ones are switched on once, and what the
   * owner chooses after that is his.
   */
  defaultsRev: number;
  /** A short acknowledgement when the answer will take a moment (only then, once a turn, from a clip made in advance). */
  instantAck: boolean;
  /** Start thinking when the ear thinks he is done, before the pause is over: a text-only draft, thrown away if he goes on. */
  eagerTurn: boolean;
  /** Opt-in, experimental: her own voice is cancelled from the microphone. Off until tried on this PC. */
  echoReference: boolean;
  /**
   * Cloud voice limits. Everything starts off: no cloud request, no spend. The numbers are the owner's; a free
   * allowance is never assumed. See `voice-engine/voice-cloud-settings.ts`.
   */
  cloudVoice: VoiceCloudPrefs;
  /** Where speech may be heard and spoken: auto (default), local, cloud or hybrid (see voice-engine/voice-mode.ts). */
  engineMode: EngineMode;
  /** Where listening (speech to text) may run: its own mode. An install saved before the split starts from `engineMode`. */
  earMode: EngineMode;
  /** Where speaking (text to speech) may run: its own mode. An install saved before the split starts from `engineMode`. */
  speakerMode: EngineMode;
  /** The local voice style (see `LOCAL_VOICE_STYLES`). Empty means the FRIDAY voice, her own default. */
  localVoiceStyle: LocalVoiceStyle;
  /** Small changes of pace, pitch and volume per clause (a question rises, an apology softens). */
  expressiveSpeech: boolean;
  /** Speech Prep: English words and Roman Hindi in Hindi replies are written in Devanagari before the voice reads them. */
  speechPrep: boolean;
  /** How often she asks yes or no first: rare (default), normal, always. Dangerous orders always ask in every position. */
  confirmLevel: VoiceConfirmLevel;
  /** The optional light Hindi voice (Models, "Hindi light voice") for Devanagari-only Hindi lines. Off by default. */
  hindiLightVoice: boolean;
  /** Keep the last spoken clips as WAV files for the voice diagnostics. Off by default: no raw audio is saved. */
  keepUtteranceWavs: boolean;
  /** Days a kept clip stays when `keepUtteranceWavs` is on (1 to 90). */
  utteranceWavDays: number;
  /** Clean the words shown for what the owner said (fillers, spoken punctuation, corrections); what the brain gets is unchanged. */
  tidyDictation: boolean;
  /** Show the words while the owner is still speaking: the live ear's own, or short extra readings where this PC is quick. */
  liveWords: boolean;
  /** The streaming ear (partial words while she listens): off, auto (the default: this PC decides), or a named engine. Local only. */
  streamEngine: StreamEnginePick;
  /** FRIDAY's own listening front end: filters, speech detector, turn timing, optional clean-up and scoring. */
  ears: VoiceEarsPrefs;
  /**
   * The manual overrides of the listening front end that a legacy key cannot say (echo pinned to the browser or off,
   * noise pinned to the browser, tuning frozen). Auto is the default for each. See `voice-engine/audio-pins.ts`.
   */
  audioPins: AudioPins;
  /** What FRIDAY decided for this PC by measuring (ear size step, end-of-speech wait step, the room, the plan line). Decisions only. */
  audioTuning: AudioTuning;
  /** Read spoken numbers, times and money in Hinglish as digits in the words shown (runs after the tidy step). */
  itn: boolean;
  /** Score the shared microphone for the wake word as it arrives (needs a wake word model; local only). */
  liveWake: boolean;
  /** A saved voice may block a sensitive command from a voice that does not match it. It never approves anything. */
  recogniseMyVoice: boolean;
  /** Answer only the owner's saved voice; a stop from anybody is always obeyed. Off by default. */
  ownerVoiceOnly: boolean;
  /** What another voice hears while only the owner's is answered: nothing (default), or one polite line a minute. */
  strangerReply: StrangerReply;
  /** Add clearly-his turns to the saved voice (numbers only, no audio). Off by default. */
  learnOwnerVoice: boolean;
  /** How much of an answer is spoken: short (one or two sentences, default), normal or long. */
  replyLength: ReplyLength;
  /** The owner's own "Friday" recordings may wake her when the transcript missed the word. */
  personalWake: boolean;
  /** Names and words FRIDAY should expect to hear (kept on this PC, used as a hint when listening). */
  vocabulary: string;
  /** FRIDAY's own Hindi voice (an online neural voice id). Empty uses the default, Swara. */
  hindiVoice: string;
  /** FRIDAY's own English voice (an online neural voice id). Empty uses the default, Neerja. */
  englishVoice: string;
  /** What the sliders were last set from: a mood, "auto", or "custom" once moved. Display only. */
  voicePreset: string;
  /** Which shipped voice numbers this install was moved to (0 = the first ones). */
  voicePresetVersion: number;
  /** Days to keep finished voice notes and meeting notes; 0 keeps them until deleted. */
  notesRetentionDays: number;
  /** Words the voice should say differently: { written: "said as" }. Wins over the built-in dictionary. */
  pronunciations: Record<string, string>;
  /** FRIDAY Ear size. auto keeps the measured tier. */
  sttSize: SttSizePick;
  /** Listen for the language again on every phrase (FRIDAY Ear multilingual). Off by default; auto language only. */
  sttMultilingual: boolean;
  /** The optional large Hinglish ear for mixed Hindi-English phrases: off (default) or on (stored word trelis). GPU only, opt-in. */
  hinglishEar: HinglishEarPick;
  /** The script of a Hinglish line: Devanagari (default) or Roman letters (the ear never reads Roman Hindi as Devanagari). */
  hinglishScript: HinglishScript;
  /** The letters of her spoken Hindi on the screen: Roman, the way the owner types (default), or Devanagari. Display only. */
  captionScript: CaptionScript;
  /** The voice brain's mode (Local keeps a spoken turn's brain on this PC; the firewalls still run first). */
  stageModes: VoiceStageModes;
  /** The owner's cloud voice per provider; an empty entry uses FRIDAY's fixed default for that provider. */
  cloudVoiceByProvider: Record<string, string>;
  /** Live conversation (speech to speech through an allowed cloud lane, Auto only). Off by default. */
  liveConversation: boolean;
  /** Short name used in status lines. Empty keeps the line unnamed. */
  addressName: string;
  /** When a heard line is a turn. Conversation is the fresh-install default. */
  addressMode: "name-only" | "conversation" | "meant-for-me";
  /** Auto mode only. "always" listens for every utterance; "push-to-talk" waits for the talk key. */
  listenStyle: "always" | "push-to-talk";
  /**
   * Seconds after FRIDAY speaks in which the next line is a follow-up. Off is stored as `FOLLOW_UP_OFF_SEC` (the Auto
   * session reads a value of zero or less as its 8 s default, so Off is a window too short to catch a line).
   */
  addressWindowSec: number;
  /** Minutes of heard lines kept on this PC. Zero turns the log off. */
  heardKeepMin: number;
  /** Heard rows kept on this PC. Zero turns the log off. */
  heardKeepRows: number;
  /** Ambient lines may be added to a cloud prompt only when Privacy mode is off. */
  allowAmbientCloud: boolean;
  /** The voice of each speaking engine and language: `{ [engine]: { hi?: id, en?: id } }`. Empty uses each engine's default. */
  engineVoices: EngineVoiceMap;
  /** How FRIDAY sounds and words her answers: playful, cheerful, gentle, calm or natural. Empty is Auto: it follows the talk. */
  voiceMood: VoiceMood | "";
  /** The owner's loudness trim on top of the shared finishing step, in dB (-6 to +6). */
  loudnessTrimDb: number;
  /** The speaking engine picked by hand: auto (the ladder, default) or one engine. */
  speakingEngine: SpeakingPick;
  /** The listening ear picked by hand for each language (`hi`, `en`, `hinglish`): an ear id of the engine registry. Missing means auto (this PC and the language decide). */
  earEngines: EarEnginePicks;
  /** The owner's own Whisper folder that hears every turn (its folder name under models/imported); "" is FRIDAY's own ears. */
  ownEar: string;
  /** Auto mode ends by itself after this many idle seconds (0 = never, the default). It never opens a microphone. */
  idleAutoEndSec: number;
  /** Pause the media another app plays while FRIDAY speaks. Off; it can only be switched on where the desktop app can do it. */
  pauseMediaWhileSpeaking: boolean;
  /** Voice library — imported and registered voices, each with its tuning. */
  models: VoiceModel[];
  /** Id of the active entry in `models` ("" = use the plain fields above). */
  activeId: string;
};

/** Which chat engine runs the local brain: her own build, the official one, or the one the bench found faster. */
export const ENGINE_PREFER_CHOICES = ["auto", "own", "official"] as const;
export type EnginePrefer = (typeof ENGINE_PREFER_CHOICES)[number];

/** An unknown or missing word (an old stored shape) reads `auto`. */
export function enginePreferOf(value: unknown): EnginePrefer {
  return ENGINE_PREFER_CHOICES.find((choice) => choice === value) ?? "auto";
}

/** What the owner may allow FRIDAY to learn from, one class at a time. Nothing is allowed until he ticks it. */
export const LEARN_DATA_CLASSES = [
  {
    id: "verified-runs",
    label: "Tasks I asked for that finished and were checked",
    hint: "Only my own request and her checked answer, from a task that used no tool, web page or screen.",
  },
  {
    id: "corrected-lines",
    label: "Lines I corrected myself",
    hint: "Only text I wrote when I fixed what she heard or said.",
  },
  {
    id: "memory-recall",
    label: "Memory searches where I marked the right note",
    hint: "Only my own search and my own note, to tune how memory is found. Nothing from a tool, web page or screen.",
  },
] as const;

/** The stored list (`brain.learn.classes`, comma separated) as known class ids, each once. */
export function acceptedLearnClasses(stored: unknown): string[] {
  if (typeof stored !== "string") return [];
  const known: string[] = LEARN_DATA_CLASSES.map((entry) => entry.id);
  const picked = stored.split(",").map((part) => part.trim());
  return known.filter((id) => picked.includes(id));
}

/** The pinned items of one capability page, from its `<kind>Pinned` field: ids of that kind, once each. Pure. */
export function pinnedOf(value: unknown, kind: string): string[] {
  if (typeof value !== "string" || !value) return [];
  const ids = value.split(",").map((part) => part.trim());
  return [...new Set(ids.filter((id) => id.startsWith(`${kind}/`)))];
}

/** The same field with one item pinned or unpinned. Pure. */
export function togglePinned(value: unknown, kind: string, id: string): string {
  const held = pinnedOf(value, kind);
  return (held.includes(id) ? held.filter((other) => other !== id) : [...held, id]).join(",");
}

/** The pinned toolkits of the Tools page. */
export const pinnedToolsOf = (value: unknown): string[] => pinnedOf(value, "tools");
export const togglePinnedTool = (value: unknown, id: string): string =>
  togglePinned(value, "tools", id);

export type FridayPreferences = {
  theme: string;
  toggles: Record<string, boolean>;
  fields: Record<string, string>;
  voice: VoicePreferences;
};

export const DEFAULT_PREFERENCES: FridayPreferences = {
  theme: "",
  toggles: {
    startup: true,
    tray: false,
    background: true,
    autoUpdate: true,
    updateCheck: false,
    confirmExit: true,
    notifications: true,
    sounds: false,
    telemetry: false,
    autoIndex: true,
    repoWatch: true,
    autoBuild: false,
    /** FRIDAY Core (the local llama.cpp brain) starts only when the owner turns it on; off until the A/B gate on this PC. */
    brainCoreEnabled: false,
    /** llama.cpp serves the models it can run; the other runners take the rest. Off starts the order at Ollama. */
    llamaRunnerEnabled: true,
    /** On-device learning (an adapter on top of the base model) is opt-in. Nothing trains until this is on. */
    brainLearnAdapters: false,
    /** Words from lines the owner corrected become hints for the ears. Local and reversible. */
    brainLearnGlossary: true,
    /** Use the tuned memory embedder (`brain.learn.embedder`, read by the kernel). Off until the owner turns it on. */
    brainLearnEmbedder: false,
    circuit: true,
    glow: true,
    scanlines: true,
    gpuRender: true,
    autoLite: true,
    reduceMotion: false,
    animations: true,
    blur: true,
    highContrast: true,
    memOpt: true,
    autoClear: true,
    longTerm: true,
    encryption: true,
    secureComm: true,
    biometric: false,
    safeTools: true,
    workspaceWrites: false,
    execApproval: true,
    installApproval: true,
    pcControlApproval: true,
    lessons: true,
    rememberChats: true,
    /** Off the record: nothing said while this is on is remembered anywhere. */
    memIncognito: false,
    /** Write the Markdown mirror of memory (OWNER.md, MEMORY.md, daily notes) into the memory folder. */
    memMirror: true,
    memorySnapshot: false,
    autoSnapshot: false,
    autoLock: false,
    maskSecrets: false,
    blockUnknownHosts: false,
    auditLog: true,
    speakAlerts: false,
    notifyTaskDone: true,
    notifyTaskFail: true,
    notifyUpdates: true,
    notifyHealth: true,
    throttleFullscreen: false,
    pauseOnBattery: false,
    keepModelsWarm: true,
    unloadIdleModels: true,
    alwaysOnTop: false,
    launchMinimized: false,
    followSystem: false,
    chatTimestamps: false,
    doNotDisturb: false,
    quietHours: false,
    clearWorkingOnQuit: false,
    /** `install.useLocalBuilds`: use models a build on this PC already made before downloading them (hash-verified, nothing overwritten). */
    installUseLocalBuilds: true,
  },
  fields: {
    language: "English",
    timezone: "(UTC+05:30) Asia/Kolkata",
    dateFormat: "DD-MM-YYYY",
    timeFormat: "12 Hour",
    updateChannel: "Stable",
    // Auto Mode follow-up window in seconds (see attention-window.ts).
    attentionWindow: "45",
    landingPage: "Friday (Main Window)",
    importTarget: "Workspace",
    buildOutput: "",
    archiveFormat: "ZIP (all files)",
    githubToken: "",
    font: "Orbitron",
    bodyFont: "Rajdhani",
    colorMode: "dark",
    accent: "cyan",
    density: "Normal",
    sidebarDefault: "Expanded",
    bubbleStyle: "Compact",
    textSize: "Normal",
    // Text settings (appearance.ts): "" means the named text size; the others are named choices.
    textScale: "",
    lineSpacing: "Normal",
    letterSpacing: "Normal",
    textWeight: "Medium",
    headingWeight: "Bold",
    chatTextSize: "Match",
    smallText: "Standard",
    codeFont: "JetBrains Mono",
    panelOpacity: "100",
    graphicIntensity: "70",
    // FRIDAY Glass (appearance.ts): interface style, glass depth, labels.
    uiStyle: "glass",
    glassDepth: "Balanced",
    cornerStyle: "Round",
    ambientLight: "Vivid",
    ambientMotion: "Off",
    buttonLabels: "hover",
    personality:
      "Be direct and short. State the risk before running any exec tool. Prefer local models; use an online model only for research or when local models disagree. After a failure, write one lesson to memory.",
    /** Chat engine: auto (the bench decides), own (FRIDAY Runtime LLM) or official (llama.cpp). */
    brainEnginePrefer: "auto",
    /** Speculative decoding: auto lets the engine decide. */
    brainSpeculative: "auto",
    /** Data classes the owner allowed learning from (comma separated ids of LEARN_DATA_CLASSES). Empty = none. */
    brainLearnClasses: "",
    /** The base model on-device learning starts from (`brain.learn.base`). Empty: nothing is proposed. */
    brainLearnBase: "",
    /** The training backend id (`brain.learn.trainer`). Empty: the default, FRIDAY's own. */
    brainLearnTrainer: "",
    /** Providers the owner allowed to teach (`brain.learn.terms`, comma separated). Empty: none. */
    brainLearnTermsAllowed: "",
    cpuBudget: "50",
    modelIdleMinutes: "10",
    sampleSeconds: "2",
    sessionTimeout: "30",
    quietStart: "22:00",
    quietEnd: "07:00",
    talk: "balanced",
    warmth: "steady",
    /** Tools page favourites: toolkit ids, comma separated (see pinnedToolsOf). Not an enable switch. */
    toolsPinned: "",
    /** The same favourites of the other five capability pages, one field per page. */
    pluginsPinned: "",
    skillsPinned: "",
    agentsPinned: "",
    workflowsPinned: "",
    modulesPinned: "",
  },
  voice: {
    wakeWord: "friday",
    // A fresh install listens in auto: Hindi, English or mixed speech is each heard by the right engine. An install
    // that already stored a choice (hi-IN included) keeps it: a stored value cannot be told from an explicit pick.
    recognitionLang: "auto",
    inputDeviceId: "",
    outputDeviceId: "",
    noiseSuppression: true,
    ttsEngine: "auto",
    engineMode: ENGINE_MODE_DEFAULT,
    earMode: ENGINE_MODE_DEFAULT,
    speakerMode: ENGINE_MODE_DEFAULT,
    speechLang: "hi-IN",
    voiceName: "Microsoft Swara Online (Natural) - Hindi (India)",
    // A soft, warm Indian-girl delivery: slightly slower, slightly brighter.
    // The natural preset (voice-presets.ts): the neural voice's own pitch, a touch slower than its own pace.
    rate: 0.97,
    pitch: 1,
    volume: 1,
    speakReplies: true,
    hinglish: true,
    duckOthers: true,
    whisperMode: false,
    privacyMode: false,
    pauseDuringCalls: true,
    realtimeExperiment: false,
    turn: { ...DEFAULT_VOICE_TURN },
    understanding: { ...DEFAULT_VOICE_UNDERSTANDING },
    approvalTtlSec: 30,
    fastFirstClause: true,
    pcmPlayback: true,
    prewarm: true,
    trimHistoryToPlayed: true,
    tasks: { ...DEFAULT_VOICE_TASK_PREFS },
    interruptGate: { ...DEFAULT_INTERRUPT_GATE },
    pttTailMs: PTT_TAIL_DEFAULT_MS,
    pttKey: PTT_KEY_DEFAULT,
    wake: { ...WAKE_GUARD_DEFAULTS },
    defaultsRev: VOICE_DEFAULTS_REV,
    instantAck: true,
    eagerTurn: true,
    echoReference: false,
    cloudVoice: { ...DEFAULT_VOICE_CLOUD_PREFS },
    pronunciations: {},
    tidyDictation: true,
    liveWords: true,
    streamEngine: STREAM_ENGINE_DEFAULT,
    ears: { ...DEFAULT_VOICE_EARS },
    audioPins: { ...DEFAULT_AUDIO_PINS },
    audioTuning: { ...DEFAULT_AUDIO_TUNING },
    itn: true,
    liveWake: false,
    recogniseMyVoice: true,
    ownerVoiceOnly: false,
    strangerReply: "silent",
    learnOwnerVoice: false,
    replyLength: "short",
    personalWake: true,
    vocabulary: "",
    hindiVoice: "hi-IN-SwaraNeural",
    englishVoice: "en-IN-NeerjaNeural",
    voicePreset: "auto",
    voicePresetVersion: VOICE_PRESET_VERSION,
    notesRetentionDays: 30,
    expressiveSpeech: true,
    speechPrep: true,
    confirmLevel: "rare",
    hindiLightVoice: false,
    keepUtteranceWavs: false,
    utteranceWavDays: 7,
    localVoiceStyle: "",
    sttSize: "auto",
    sttMultilingual: false,
    hinglishEar: "off",
    hinglishScript: "devanagari",
    captionScript: CAPTION_SCRIPT_DEFAULT,
    stageModes: { brain: ENGINE_MODE_DEFAULT },
    cloudVoiceByProvider: {},
    liveConversation: false,
    addressName: "",
    addressMode: "conversation",
    listenStyle: "always",
    addressWindowSec: 8,
    heardKeepMin: 10,
    heardKeepRows: 40,
    allowAmbientCloud: false,
    engineVoices: {},
    voiceMood: "",
    loudnessTrimDb: 0,
    speakingEngine: "auto",
    earEngines: {},
    ownEar: "",
    idleAutoEndSec: 0,
    pauseMediaWhileSpeaking: false,
    models: [],
    activeId: "",
  },
};

const STORAGE_KEY = "friday.preferences";

type Bridge = {
  getPreferences?: () => Promise<Partial<FridayPreferences> | null>;
  setPreferences?: (value: FridayPreferences) => Promise<unknown>;
};

const bridge = (): Bridge | null =>
  typeof window === "undefined"
    ? null
    : ((window as unknown as { friday?: Bridge }).friday ?? null);

/** Only a plain object can patch `ears`; anything else (null, a string, an array) patches nothing. */
const earsPatch = (value: unknown): Partial<VoiceEarsPrefs> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Partial<VoiceEarsPrefs>)
    : {};

/** A text setting must be a string; a stored null or a number reads the value already held. */
const textOr = (value: unknown, fallback: string): string =>
  typeof value === "string" ? value : fallback;

/** Only a plain object can patch a nested setting. */
const objectPatch = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

function merge(
  base: FridayPreferences,
  patch: Partial<FridayPreferences> | null,
): FridayPreferences {
  if (!patch) return base;
  return {
    theme: typeof patch.theme === "string" ? patch.theme : base.theme,
    toggles: { ...base.toggles, ...(patch.toggles ?? {}) },
    fields: { ...base.fields, ...(patch.fields ?? {}) },
    voice: {
      ...base.voice,
      ...(patch.voice ?? {}),
      // A partial voice patch (a single slider) must never wipe the library.
      models: Array.isArray(patch.voice?.models) ? patch.voice.models : base.voice.models,
      // Task settings merge key by key and are made safe; an old shape without them keeps the defaults.
      tasks: sanitizeVoiceTaskPrefs({ ...base.voice.tasks, ...(patch.voice?.tasks ?? {}) }),
      interruptGate: sanitizeInterruptGate({
        ...base.voice.interruptGate,
        ...(patch.voice?.interruptGate ?? {}),
      }),
      wakeWord: textOr(patch.voice?.wakeWord, base.voice.wakeWord),
      recognitionLang: textOr(patch.voice?.recognitionLang, base.voice.recognitionLang),
      speechLang: textOr(patch.voice?.speechLang, base.voice.speechLang),
      voiceName: textOr(patch.voice?.voiceName, base.voice.voiceName),
      addressName: textOr(patch.voice?.addressName, base.voice.addressName),
      turn: sanitizeVoiceTurn({ ...base.voice.turn, ...objectPatch(patch.voice?.turn) }),
      understanding: sanitizeVoiceUnderstanding({
        ...base.voice.understanding,
        ...objectPatch(patch.voice?.understanding),
      }),
      approvalTtlSec: sanitizeApprovalTtlSec(
        patch.voice?.approvalTtlSec ?? base.voice.approvalTtlSec,
      ),
      addressWindowSec: sanitizeFollowUpSec(
        patch.voice?.addressWindowSec ?? base.voice.addressWindowSec,
      ),
      engineVoices: sanitizeEngineVoices(patch.voice?.engineVoices ?? base.voice.engineVoices),
      voiceMood: cleanMood(patch.voice?.voiceMood ?? base.voice.voiceMood),
      replyLength: cleanReplyLength(patch.voice?.replyLength ?? base.voice.replyLength),
      strangerReply:
        (patch.voice?.strangerReply ?? base.voice.strangerReply) === "polite" ? "polite" : "silent",
      learnOwnerVoice: (patch.voice?.learnOwnerVoice ?? base.voice.learnOwnerVoice) === true,
      loudnessTrimDb: sanitizeLoudnessTrim(
        patch.voice?.loudnessTrimDb ?? base.voice.loudnessTrimDb,
      ),
      speakingEngine: sanitizeSpeakingPick(
        patch.voice?.speakingEngine ?? base.voice.speakingEngine,
      ),
      earEngines: sanitizeEarEngines(patch.voice?.earEngines ?? base.voice.earEngines),
      ownEar: sanitizeOwnEar(patch.voice?.ownEar ?? base.voice.ownEar),
      idleAutoEndSec: sanitizeIdleAutoEndSec(
        patch.voice?.idleAutoEndSec ?? base.voice.idleAutoEndSec,
      ),
      pauseMediaWhileSpeaking:
        (patch.voice?.pauseMediaWhileSpeaking ?? base.voice.pauseMediaWhileSpeaking) === true,
      pttTailMs: normalizePttTailMs(patch.voice?.pttTailMs ?? base.voice.pttTailMs),
      pttKey: sanitizePttKey(patch.voice?.pttKey ?? base.voice.pttKey),
      wake: normalizeWakeGuardConfig({ ...base.voice.wake, ...(patch.voice?.wake ?? {}) }),
      defaultsRev: wholeIn(
        patch.voice?.defaultsRev ?? base.voice.defaultsRev,
        0,
        999,
        VOICE_DEFAULTS_REV,
      ),
      instantAck: (patch.voice?.instantAck ?? base.voice.instantAck) === true,
      eagerTurn: (patch.voice?.eagerTurn ?? base.voice.eagerTurn) === true,
      echoReference: (patch.voice?.echoReference ?? base.voice.echoReference) === true,
      hindiLightVoice: (patch.voice?.hindiLightVoice ?? base.voice.hindiLightVoice) === true,
      localVoiceStyle: sanitizeLocalVoiceStyle(
        patch.voice?.localVoiceStyle ?? base.voice.localVoiceStyle,
      ),
      confirmLevel: sanitizeConfirmLevel(patch.voice?.confirmLevel ?? base.voice.confirmLevel),
      // Device, engine and size choices: an old or odd stored shape reads the shipped default.
      inputDeviceId: sanitizeDeviceId(patch.voice?.inputDeviceId ?? base.voice.inputDeviceId),
      outputDeviceId: sanitizeDeviceId(patch.voice?.outputDeviceId ?? base.voice.outputDeviceId),
      noiseSuppression: (patch.voice?.noiseSuppression ?? base.voice.noiseSuppression) !== false,
      ttsEngine: sanitizeTtsEngine(patch.voice?.ttsEngine ?? base.voice.ttsEngine),
      engineMode: sanitizeEngineMode(patch.voice?.engineMode ?? base.voice.engineMode),
      earMode: sanitizeEngineMode(patch.voice?.earMode ?? base.voice.earMode),
      speakerMode: sanitizeEngineMode(patch.voice?.speakerMode ?? base.voice.speakerMode),
      sttSize: sanitizeSttSize(patch.voice?.sttSize ?? base.voice.sttSize),
      hinglishEar: sanitizeHinglishEar(patch.voice?.hinglishEar ?? base.voice.hinglishEar),
      hinglishScript: sanitizeHinglishScript(
        patch.voice?.hinglishScript ?? base.voice.hinglishScript,
      ),
      captionScript: cleanCaptionScript(patch.voice?.captionScript ?? base.voice.captionScript),
      stageModes: sanitizeVoiceStageModes({
        ...base.voice.stageModes,
        ...(patch.voice?.stageModes && typeof patch.voice.stageModes === "object"
          ? patch.voice.stageModes
          : {}),
      }),
      cloudVoiceByProvider: sanitizeCloudVoiceByProvider(
        patch.voice && "cloudVoiceByProvider" in patch.voice
          ? patch.voice.cloudVoiceByProvider
          : base.voice.cloudVoiceByProvider,
      ),
      liveConversation: (patch.voice?.liveConversation ?? base.voice.liveConversation) === true,
      streamEngine: sanitizeStreamEngine(patch.voice?.streamEngine ?? base.voice.streamEngine),
      // A missing or partial `ears` object (an older install) fills from the defaults and clamps.
      ears: sanitizeVoiceEars({ ...base.voice.ears, ...earsPatch(patch.voice?.ears) }),
      audioPins: sanitizeAudioPins({
        ...base.voice.audioPins,
        ...objectPatch(patch.voice?.audioPins),
      }),
      audioTuning: sanitizeAudioTuning(
        patch.voice && "audioTuning" in patch.voice
          ? patch.voice.audioTuning
          : base.voice.audioTuning,
      ),
      itn: (patch.voice?.itn ?? base.voice.itn) !== false,
      keepUtteranceWavs: (patch.voice?.keepUtteranceWavs ?? base.voice.keepUtteranceWavs) === true,
      utteranceWavDays: sanitizeWavDays(
        patch.voice?.utteranceWavDays ?? base.voice.utteranceWavDays,
      ),
    },
  };
}

class PreferencesStore {
  private listeners = new Set<() => void>();
  private loading: Promise<FridayPreferences> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private state: FridayPreferences = DEFAULT_PREFERENCES;
  private snapshot: FridayPreferences = DEFAULT_PREFERENCES;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    void this.hydrate();
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = () => this.snapshot;

  private emit() {
    this.snapshot = this.state;
    this.listeners.forEach((l) => l());
  }

  /** Read persisted preferences once. Safe to call from anywhere. */
  hydrate(): Promise<FridayPreferences> {
    if (typeof window === "undefined") return Promise.resolve(this.state);
    // Every caller waits for the same read: a second call while the first is still loading must not get the
    // defaults back as if they were the saved values.
    this.loading ??= this.load();
    return this.loading;
  }

  private async load(): Promise<FridayPreferences> {
    let stored: Partial<FridayPreferences> | null = null;
    const api = bridge();
    if (api?.getPreferences) {
      try {
        stored = await api.getPreferences();
      } catch {
        stored = null;
      }
    }
    // Desktop: the FRIDAY folder on disk is the ONLY store. The browser cache
    // is read solely in the web preview, where no bridge exists.
    if (!stored && !api?.setPreferences) {
      try {
        const raw = window.localStorage.getItem(STORAGE_KEY);
        stored = raw ? (JSON.parse(raw) as Partial<FridayPreferences>) : null;
      } catch {
        stored = null;
      }
    }
    // An install saved before the voice mode existed starts in the mode its cloud switches already meant.
    const hadMode =
      stored?.voice && (stored.voice as { engineMode?: unknown }).engineMode !== undefined;
    this.state = merge(DEFAULT_PREFERENCES, stored);
    if (stored?.voice && !hadMode) {
      const migrated = engineModeFromCloudPrefs(stored.voice.cloudVoice);
      if (migrated !== this.state.voice.engineMode) {
        this.state = merge(this.state, { voice: { engineMode: migrated } as VoicePreferences });
        this.schedule();
      }
    }
    // An install saved before the ear and the speaker had their own modes starts both from its one mode, once.
    if (stored?.voice) {
      const sv = stored.voice as { earMode?: unknown; speakerMode?: unknown };
      if (sv.earMode === undefined || sv.speakerMode === undefined) {
        const from = this.state.voice.engineMode;
        this.state = merge(this.state, {
          voice: {
            earMode: sv.earMode === undefined ? from : this.state.voice.earMode,
            speakerMode: sv.speakerMode === undefined ? from : this.state.voice.speakerMode,
          } as VoicePreferences,
        });
        this.schedule();
      }
    }
    // An install saved before the voice brain had its own mode: Local when listening and speaking were both Local (the
    // Local voice mode said everything stays on this PC), else Auto. Once.
    if (stored?.voice && (stored.voice as { stageModes?: unknown }).stageModes === undefined) {
      const local =
        this.state.voice.earMode === "local" && this.state.voice.speakerMode === "local";
      this.state = merge(this.state, {
        voice: { stageModes: { brain: local ? "local" : ENGINE_MODE_DEFAULT } } as VoicePreferences,
      });
      this.schedule();
    }
    // An install that still holds the first shipped voice numbers is moved to the natural preset, once.
    if (stored?.voice) {
      const upgraded = upgradeVoiceDefaults({ ...stored.voice });
      if (upgraded.changed) {
        this.state = merge(this.state, { voice: upgraded.voice as VoicePreferences });
        this.schedule();
      }
    }
    // Features that are finished now and were off in this install: switched on once. A later "off" of his is kept.
    const rev = Number((stored?.voice as { defaultsRev?: unknown } | undefined)?.defaultsRev) || 0;
    if (stored?.voice && rev < VOICE_DEFAULTS_REV) {
      // Before revision 2 the brain's Cloud and Hybrid only followed the chat route. Now they send spoken words out, so
      // an update never does that by itself; a Live talk he had already agreed to stays as it was.
      const placed = this.state.voice.stageModes.brain;
      const follows =
        (placed === "cloud" || placed === "hybrid") && !this.state.voice.liveConversation;
      this.state = merge(this.state, {
        voice: {
          ...(follows ? { stageModes: { brain: ENGINE_MODE_DEFAULT } } : {}),
          instantAck: true,
          liveWords: true,
          ...eagerTurnPatch(true, this.state.voice.ears),
          defaultsRev: VOICE_DEFAULTS_REV,
        } as unknown as VoicePreferences,
      });
      this.schedule();
    }
    // The two stored copies of the early-draft switch are made one, keeping the owner's "on".
    const eager = collapseEagerTurn(this.state.voice);
    if (eager.changed) {
      this.state = merge(this.state, {
        voice: eagerTurnPatch(
          eager.eagerTurn,
          this.state.voice.ears,
        ) as unknown as VoicePreferences,
      });
      this.schedule();
    }
    this.emit();
    return this.state;
  }

  update(patch: Partial<FridayPreferences>) {
    this.state = merge(this.state, patch);
    this.emit();
    this.schedule();
  }

  setToggle(key: string, value: boolean) {
    this.update({ toggles: { [key]: value } });
  }

  setField(key: string, value: string) {
    this.update({ fields: { [key]: value } });
  }

  setVoice(patch: Partial<VoicePreferences>) {
    this.update({ voice: patch as VoicePreferences });
  }

  setTheme(theme: string) {
    this.update({ theme });
  }

  /** Restore shipped defaults. Voice library entries are cleared. */
  reset(): void {
    this.state = {
      theme: DEFAULT_PREFERENCES.theme,
      toggles: { ...DEFAULT_PREFERENCES.toggles },
      fields: { ...DEFAULT_PREFERENCES.fields },
      voice: {
        ...DEFAULT_PREFERENCES.voice,
        tasks: { ...DEFAULT_VOICE_TASK_PREFS },
        ears: { ...DEFAULT_VOICE_EARS },
        audioPins: { ...DEFAULT_AUDIO_PINS },
        audioTuning: { ...DEFAULT_AUDIO_TUNING },
        models: [],
        activeId: "",
      },
    };
    this.emit();
    void this.flush();
  }

  exportJson(): string {
    return JSON.stringify(this.state, null, 2);
  }

  importJson(text: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error("That file is not valid JSON");
    }
    if (!parsed || typeof parsed !== "object") {
      throw new Error("That file is not a FRIDAY preferences export");
    }
    const patch = parsed as Partial<FridayPreferences>;
    if (!patch.toggles && !patch.fields && !patch.voice && typeof patch.theme !== "string") {
      throw new Error("That file is not a FRIDAY preferences export");
    }
    this.state = merge(DEFAULT_PREFERENCES, patch);
    this.emit();
    void this.flush();
  }

  private schedule() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, 250);
  }

  /** Sends a change that is still waiting on its debounce now (the window is closing or hidden). */
  flushPending(): void {
    if (!this.timer) return;
    clearTimeout(this.timer);
    this.timer = null;
    void this.flush();
  }

  /** Persist immediately (used by the Save button). */
  async flush(): Promise<void> {
    if (typeof window === "undefined") return;
    const value = this.state;
    const api = bridge();
    if (!api?.setPreferences) {
      // Web preview only: no FRIDAY folder to write to, so the browser copy is
      // all there is. In the desktop app nothing is mirrored to localStorage.
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(value));
      } catch {
        /* storage blocked — nothing else to fall back to in the preview */
      }
      return;
    }
    try {
      await api.setPreferences(value);
    } catch {
      /* main process unavailable — retried on the next change */
    }
  }
}

export const preferences = new PreferencesStore();

// A text or font change made just before the window closes must not die in the 250 ms debounce.
registerFlush(() => preferences.flushPending());
