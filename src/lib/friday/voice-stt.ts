/**
 * FRIDAY · desktop speech-to-text (renderer side)
 *
 * The browser's Web Speech API needs Chromium's online service, drops long
 * sessions and is unavailable in some packaged builds. When FRIDAY runs on the
 * desktop she transcribes on-device instead: this module records real audio,
 * segments it into utterances with the shared VAD, and sends each utterance to
 * the Electron main process (faster-whisper) for transcription.
 *
 * It degrades honestly: if the desktop engine is not installed, `available()`
 * returns false and the caller keeps using Web Speech.
 */
import { lastSttStatus } from "./stt-last-status";
import { notifications } from "./notifications";
import {
  CONFIRMED_END_MS,
  TURN_CONFIRM_PROBABILITY,
  TURN_SCORE_ASK_MS,
  suggestLargerSpeech,
} from "./voice-session";
import { desktopApi as desktop } from "./desktop";
import {
  admitUtterance,
  allowRestart,
  captureClock,
  durationBucket,
  emptyHistogram,
  encodeWav,
  micWatch,
  PRE_ROLL_MS,
  preRollFrom,
  capturedSince,
  segmentClock,
  utteranceSamples,
  workletCapturing,
  type MicFaultKind,
} from "./pcm-capture";
import { earPickForTurn, earPickLine, type EarPickTurn } from "./ear-ladder";
import { preferences } from "./preferences";
import { stageMode } from "./voice-engine/voice-mode";
import { normalizeListenStyle, pttCapturing, pttHeldForMs } from "./push-to-talk";
import { noteStreamDenoise, noteStreamVad, voiceGate } from "./voice-audio";
import {
  ProvisionalDecoder,
  PROVISIONAL_MIN_SCORE,
  provisionalWanted,
  type ProvisionalHandle,
} from "./voice-engine/provisional-decode";
import type { WakeProbe } from "./wake-engine";
import type { VoiceProsody } from "./voice-tone";
import {
  formatHearingDetail,
  dropLine,
  keepUtteranceWavs,
  noteHearingOutcome,
  transcriptDropDetail,
  type HearingAudio,
} from "./voice-hearing";
import type { HeardQuality } from "./asr-bias";
import type { LiveWordsUpdate } from "./voice-engine/live-words";
import { audioPlan } from "./voice-engine/audio-plan-live";
import { eotHoldFrames, maxWaitFramesFor, type EotLang } from "./voice-engine/endpoint-calibration";
import type { TurnExpect } from "./voice-engine/turn-engine";
import {
  STREAM_MIN_CHUNK_MS,
  STREAM_RATE,
  SttStreamSession,
  streamEarlyRead,
  streamWanted,
  type StreamBridge,
  type StreamPlan,
  type StreamTurn,
} from "./voice-engine/stream-session";
import type { VoiceMatchResult } from "./desktop";

/** The same fault line is logged once. A new class replaces it. */
export function collapseRepeat(previous: string, next: string): string | null {
  const text = String(next || "").trim();
  if (!text || text === previous) return null;
  return text;
}

export function transcriptionFaultLine(result: {
  error?: string;
  sttClass?: string;
  fix?: string;
}): string {
  const error = String(result.error || "").trim();
  const kind = String(result.sttClass || "").trim();
  const fix = String(result.fix || "").trim();
  const head = kind && !error.includes(kind) ? `${kind}: ${error}` : error;
  return fix && !head.includes(fix) ? `${head} ${fix}`.trim() : head;
}

export interface SttStatus {
  available: boolean;
  ready?: boolean;
  engine: string;
  model?: string | undefined;
  reason?: string | null | undefined;
  /** "ok" from a newer main process, "ready" from an older one; "unknown" until the package check answered. */
  dependency?: "ready" | "ok" | "missing" | "unknown";
  worker?: "ready" | "stopped" | "crashed";
  inference?: "verified" | "unverified" | "failed";
  loadCount?: number;
  moonshineReady?: boolean;
  windowsSpeech?: boolean;
  /** FRIDAY's own ears as the speech worker reports them: installed and certified, loaded now, and why one cannot open. */
  ownEars?: ReadonlyArray<{
    id: string;
    label: string;
    ready: boolean;
    loaded: boolean;
    error?: string;
  }>;
  /** The optional Trelis Hinglish ear: its pinned files are on disk and the PC can run it (unset = not reported). */
  hinglishEarTrelisReady?: boolean;
  /** Why the last request for the Trelis ear fell back to the usual one. */
  hinglishEarSkipped?: string;
  /** The engine is still starting after the soft deadline: the stage (engine, model) and the seconds so far. Poll again. */
  loading?: { stage: string; elapsedMs: number; slow?: boolean };
  /** The crash cause code (voice-worker.cjs exitCause) and the CUDA block (stt.cjs cudaBlocked). */
  exitCause?: string;
  cudaBlocked?: string;
  /** A lower rung that could listen while faster-whisper gets ready (never the engine while it loads). */
  fallback?: "windows-speech" | "moonshine";
  device?: "cuda" | "cpu" | "unknown";
  computeType?: string;
  /** The main process's stage of the speech engine; `waiting-slot` time is queue time, not load time. */
  stage?: "starting" | "waiting-slot" | "loading" | "warming" | "ready" | "resting" | "failed";
  stageSeconds?: number;
  /** What the load waits for while `stage` is `waiting-slot` (the holder of the model-load slot). */
  waitingFor?: string;
  cudaBlock?: { at: string; cause: string; kind: string } | null;
  substitute?: { wanted: string; used: string; why: string } | null;
  planned?: { device: "cuda" | "cpu"; size: string };
  /** The worker restarts now for a new plan during live Auto (main's "Speech worker restarting ..." note). */
  restarting?: string;
}

/** The main process reports a stage in which the engine is on its way and not yet listening (resting excluded). */
function stageInFlight(stage: SttStatus["stage"]): boolean {
  return (
    stage === "starting" || stage === "waiting-slot" || stage === "loading" || stage === "warming"
  );
}

/**
 * Why the ear is not ready, in plain words from what the status measured (the reason it gave, else the loading stage and
 * seconds, the dependency, the worker, the model). Never empty, so no caller falls back to a generic "not verified yet".
 */
export function sttNotReadyReason(state: Partial<SttStatus>): string {
  const given = String(state.reason || "").trim();
  if (given) return given;
  if (state.loading) {
    const seconds = Math.round((state.loading.elapsedMs || 0) / 1000);
    if (/moving downloaded models/i.test(state.loading.stage))
      return `The downloaded speech models are being moved into place (${seconds} s).`;
    const part = state.loading.stage === "model" ? "speech model" : "speech engine";
    return state.loading.slow
      ? `The ${part} is still loading (${seconds} s). The first start on this PC can take a few minutes.`
      : `The ${part} is loading (${seconds} s).`;
  }
  if (state.dependency === "missing") return "The speech engine is not installed on this PC.";
  if (state.worker === "crashed") return "The speech worker stopped unexpectedly.";
  if (state.inference === "failed") return "The speech model could not load.";
  if (state.hinglishEarSkipped)
    return `The speech model is not ready (${state.hinglishEarSkipped}).`;
  return "The speech model is not loaded yet; it loads when listening starts.";
}

const OFFLINE: SttStatus = {
  available: false,
  engine: "browser",
  reason: "the desktop transcriber is only available in the FRIDAY app",
};

/**
 * Whisper's `language=` *locks* decoding to one language. A declared English (en, en-IN, en-US) locks `en` and a
 * declared Hindi (hi, hi-IN) locks `hi`: the owner said which language he speaks, and an open decode of a declared
 * English turn is what turned "Friday" lines into other words. The kernel still opens the lock when its first pass is
 * below its floor (kernel/stt.py LOCK_FLOORS). Auto, mixed and the Hinglish modes (hi-Latn, hinglish-roman) stay
 * open: the per-utterance cue and the Hinglish lane decide them. Other ISO codes lock as before.
 */
export function whisperLanguageArg(pref?: string | null): string {
  const raw = String(pref || "")
    .trim()
    .toLowerCase()
    .replace(/_/g, "-");
  if (!raw || raw === "auto" || raw === "mixed") return "";
  if (/latn|roman|hinglish/.test(raw)) return "";
  if (/^en(-|$)/.test(raw)) return "en";
  if (/^hi(-in)?$/.test(raw)) return "hi";
  if (/^hi-/.test(raw)) return "";
  const iso = raw.slice(0, 2);
  return /^[a-z]{2}$/.test(iso) ? iso : "";
}

/** A hold may reach back this far to the key-down; longer waiting before speaking is only silence to decode. */
export const PTT_LEAD_MAX_MS = 3000;

/**
 * The longest one utterance may stay open. It is a safety net: the end of the turn (a pause the turn model confirms, the
 * talk key, the streaming ear) closes a segment long before it. A long monologue is read by the kernel in pieces cut at
 * its silences (`kernel/stt.py` long form), so it is never cut mid-sentence here.
 */
export const LONGFORM_MAX_UTTERANCE_MS = 300_000;
/** Audio held by the shared capture ring, in ms, from which a segment is moved to its own store at the next pause. */
export const LONGFORM_SPILL_AT_MS = 15_000;
/** The same move with no pause at all, before the ring (30 s) would drop the start of the segment. */
export const LONGFORM_SPILL_FORCE_MS = 24_000;
/** A pause this long is a quiet place to move the segment's audio out of the ring. */
export const LONGFORM_SPILL_QUIET_MS = 250;
/** A segment longer than this is not read early at a pause (the early read would decode a long clip again and again). */
export const LONGFORM_EARLY_READ_MAX_MS = 30_000;

/** Whether the ring's part of an open segment should now move to the segment's own store. */
export function spillDue(input: {
  heldMs: number;
  quietMs: number | null;
  speech: boolean;
}): boolean {
  if (input.heldMs >= LONGFORM_SPILL_FORCE_MS) return true;
  if (input.heldMs < LONGFORM_SPILL_AT_MS || input.speech) return false;
  return (input.quietMs ?? 0) >= LONGFORM_SPILL_QUIET_MS;
}

/** The parts of one segment, in order, as one clip. */
export function joinSamples(parts: readonly Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((total, part) => total + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/**
 * Where a segment starts. Speech heard while the talk key is down began at or after the key-down, so the segment
 * starts there (the owner's first syllable as the finger lands is kept), with the one pre-roll before it.
 */
export function pttSegmentStart(
  nowMono: number,
  heldMs: number,
): { startedMono: number; pcmFrom: number } {
  const lead = Number.isFinite(heldMs) ? Math.min(PTT_LEAD_MAX_MS, Math.max(0, heldMs)) : 0;
  const startedMono = nowMono - lead;
  return { startedMono, pcmFrom: startedMono - PRE_ROLL_MS };
}

/**
 * Whether a segment closes now. A segment a hold opened is held open through pauses while the key is down and in
 * the release tail, and is finalised the moment the tail is over; any other segment closes on silence, as before.
 * The segment cap always closes.
 */
export function pttCloseDecision(input: {
  pttSegment: boolean;
  capturing: boolean;
  silenceClose: boolean;
  tooLong: boolean;
}): { close: boolean; reason: string } {
  if (input.tooLong) return { close: true, reason: "segment closed" };
  if (input.pttSegment) {
    return input.capturing
      ? { close: false, reason: "" }
      : { close: true, reason: "push-to-talk released" };
  }
  return input.silenceClose ? { close: true, reason: "silence" } : { close: false, reason: "" };
}

/**
 * The owner's own words as faster-whisper `hotwords`: one short line, no repeats. Empty when there are none, and an
 * empty line is never sent, so listening is exactly as before for an owner without a dictionary.
 */
export function sttHotwords(words: readonly (string | null | undefined)[]): string {
  const seen = new Set<string>();
  const kept: string[] = [];
  for (const raw of words) {
    const word = String(raw ?? "")
      .replace(/[,;\s]+/g, " ")
      .trim();
    if (!word || seen.has(word.toLowerCase())) continue;
    seen.add(word.toLowerCase());
    kept.push(word);
  }
  return kept.join(", ").slice(0, 200);
}

/**
 * Whisper's prompt is read as the text that came before the clip, not as an instruction: instruction sentences ("mixed
 * Hindi and English", "do not translate") were decoded as if spoken and pulled short or quiet clips toward invented
 * words. So the prompt is only a short vocabulary list (FRIDAY, the owner's names and words, app and project names)
 * and the current topic. A declared English turn (Whisper locked to `en`) and a declared Hindi turn (the Hindi ear)
 * get no prompt at all; the owner's words still reach the decoder through `hotwords`.
 */
export function sttInitialPrompt(opts?: {
  preference?: string;
  topic?: string;
  vocab?: readonly string[];
}): string {
  const lock = whisperLanguageArg(opts?.preference);
  if (lock === "en" || lock === "hi") return "";
  const seen = new Set<string>();
  const words: string[] = [];
  for (const raw of ["FRIDAY", ...(opts?.vocab || [])]) {
    const word = String(raw ?? "")
      .replace(/[\s,;]+/g, " ")
      .trim();
    if (!word || word.length > 40 || seen.has(word.toLowerCase())) continue;
    seen.add(word.toLowerCase());
    words.push(word);
    if (words.length >= 24) break;
  }
  const topic = String(opts?.topic || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
  const list = `${words.join(", ")}.`;
  return (topic ? `${list} ${topic}` : list).slice(0, 360);
}

/** Is on-device transcription usable right now? Cached for a minute.
 *  Pass `warm` only when starting Auto Mode / dictation so the worker loads
 *  once — UI polls must not force a model load.
 */
export async function sttStatus(
  force = false,
  localOnly = false,
  warm = false,
): Promise<SttStatus> {
  const entry = localOnly ? lastSttStatus.local : lastSttStatus.any;
  if (entry && !force && !warm && Date.now() - entry.at < 60_000) return entry.value;
  const api = desktop();
  if (!api?.sttStatus) {
    const value = OFFLINE;
    lastSttStatus[localOnly ? "local" : "any"] = { at: Date.now(), value };
    return value;
  }
  try {
    const raw = (await api.sttStatus(force, localOnly, warm)) as SttStatus;
    const value: SttStatus = {
      available: Boolean(raw?.available),
      engine: raw?.engine || "faster-whisper",
      reason: raw?.reason ?? null,
    };
    if (typeof raw?.ready === "boolean") value.ready = raw.ready;
    else value.ready = Boolean(raw?.available);
    if (raw?.model) value.model = raw.model;
    if (
      raw?.dependency === "ready" ||
      raw?.dependency === "ok" ||
      raw?.dependency === "missing" ||
      raw?.dependency === "unknown"
    )
      value.dependency = raw.dependency;
    if (raw?.worker === "ready" || raw?.worker === "stopped" || raw?.worker === "crashed") {
      value.worker = raw.worker;
    }
    if (
      raw?.inference === "verified" ||
      raw?.inference === "unverified" ||
      raw?.inference === "failed"
    ) {
      value.inference = raw.inference;
    }
    if (raw?.loading && typeof raw.loading === "object") {
      value.loading = {
        stage: String(raw.loading.stage || ""),
        elapsedMs: Number(raw.loading.elapsedMs) || 0,
        ...(raw.loading.slow === true ? { slow: true } : {}),
      };
    }
    if (typeof raw?.loadCount === "number") value.loadCount = raw.loadCount;
    // The named engine facts of the main process (stage, device, compute type, plan, CUDA block, substitute).
    const STAGES = ["starting", "waiting-slot", "loading", "warming", "ready", "resting", "failed"];
    if (typeof raw?.stage === "string" && STAGES.includes(raw.stage)) value.stage = raw.stage;
    if (Number.isFinite(Number(raw?.stageSeconds)) && raw?.stageSeconds !== undefined)
      value.stageSeconds = Number(raw.stageSeconds);
    if (typeof raw?.waitingFor === "string" && raw.waitingFor) value.waitingFor = raw.waitingFor;
    if (raw?.device === "cuda" || raw?.device === "cpu" || raw?.device === "unknown")
      value.device = raw.device;
    if (typeof raw?.computeType === "string" && raw.computeType)
      value.computeType = raw.computeType;
    if (raw?.fallback === "windows-speech" || raw?.fallback === "moonshine")
      value.fallback = raw.fallback;
    if (raw?.cudaBlock === null || (raw?.cudaBlock && typeof raw.cudaBlock === "object"))
      value.cudaBlock = raw.cudaBlock;
    if (raw?.substitute === null || (raw?.substitute && typeof raw.substitute === "object"))
      value.substitute = raw.substitute;
    if (raw?.planned && typeof raw.planned === "object") value.planned = raw.planned;
    if (typeof raw?.restarting === "string" && raw.restarting) value.restarting = raw.restarting;
    if (typeof raw?.moonshineReady === "boolean") value.moonshineReady = raw.moonshineReady;
    if (typeof raw?.windowsSpeech === "boolean") value.windowsSpeech = raw.windowsSpeech;
    if (typeof raw?.hinglishEarTrelisReady === "boolean")
      value.hinglishEarTrelisReady = raw.hinglishEarTrelisReady;
    if (typeof raw?.hinglishEarSkipped === "string" && raw.hinglishEarSkipped)
      value.hinglishEarSkipped = raw.hinglishEarSkipped;
    lastSttStatus[localOnly ? "local" : "any"] = { at: Date.now(), value };
    return value;
  } catch (error) {
    const value = { ...OFFLINE, reason: String((error as Error)?.message || error) };
    lastSttStatus[localOnly ? "local" : "any"] = { at: Date.now(), value };
    return value;
  }
}

/** How long a warm-up may keep the caller polling before it counts as failed (the worker's own limits are 90 s + 300 s). */
export const STT_WARM_MAX_MS = 420_000;
export const STT_WARM_POLL_MS = 2_000;
/** A speech model that is being fetched is waited for as long as bytes keep arriving; this long with none is a stall. */
export const STT_STALL_MS = 90_000;

/**
 * A warm status that came back "still loading" is followed by light polls until the engine is ready, fails (the status
 * then carries the cause) or the wait ends, which is reported as a cause too. Never blocks the interface: each wait
 * is a timer. `onTick` sees the stage and the seconds.
 *
 * `progress` reads a marker that moves while bytes arrive (null when nothing is being fetched). While it moves the wait
 * has no end: a slow link is not a failure. It fails only after `stallMs` (90 s) without the marker moving. With no
 * fetch in progress the plain `maxMs` cap counts from the last time anything moved.
 */
export async function awaitSttWarm(
  first: SttStatus,
  options: {
    poll?: () => Promise<SttStatus>;
    sleep?: (ms: number) => Promise<void>;
    now?: () => number;
    maxMs?: number;
    pollMs?: number;
    stallMs?: number;
    progress?: () => number | null;
    onTick?: (loading: { stage: string; elapsedMs: number; slow?: boolean }) => void;
    stillWanted?: () => boolean;
  } = {},
): Promise<SttStatus> {
  const poll = options.poll ?? (() => sttStatus(true, true, false));
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = options.now ?? Date.now;
  const maxMs = options.maxMs ?? STT_WARM_MAX_MS;
  const pollMs = options.pollMs ?? STT_WARM_POLL_MS;
  const stallMs = options.stallMs ?? STT_STALL_MS;
  let lastMoveAt = now();
  let lastMarker: number | null = null;
  let lastStage = "";
  let state = first;
  // A load the main process reports by its stage (starting, waiting for the slot, loading, warming) is waited for
  // like a `loading` object: it is on its way, not failed.
  while ((state.loading || stageInFlight(state.stage)) && !state.ready) {
    if (options.stillWanted && !options.stillWanted()) return state;
    const loading = state.loading ?? {
      stage: state.stage === "waiting-slot" ? "waiting" : "model",
      elapsedMs: Math.max(0, Number(state.stageSeconds) || 0) * 1000,
    };
    options.onTick?.(loading);
    const marker = options.progress ? options.progress() : null;
    if (marker !== null && marker !== lastMarker) lastMoveAt = now();
    lastMarker = marker;
    // A new stage is progress. Time queued for the model-load slot is not load time: it never counts toward the stall.
    const stageKey = `${state.stage ?? ""}:${loading.stage}`;
    if (stageKey !== lastStage || state.stage === "waiting-slot") lastMoveAt = now();
    lastStage = stageKey;
    const quiet = now() - lastMoveAt;
    const fetching = marker !== null;
    if (quiet >= (fetching ? stallMs : maxMs)) {
      const rest: SttStatus = { ...state };
      delete rest.loading;
      return {
        ...rest,
        ready: false,
        ...(rest.stage ? { stage: "failed" as const } : {}),
        reason: fetching
          ? `The speech model download made no progress for ${Math.round(quiet / 1000)} s (${loading.stage || "engine"}). Open Models > Voice to check it, or use Fix voice.`
          : `The speech engine is still starting after ${Math.round(quiet / 1000)} s (${loading.stage || "engine"}). Open Models > Voice to check it, or use Fix voice.`,
      };
    }
    await sleep(pollMs);
    state = await poll();
  }
  return state;
}

/** Install the on-device transcriber (pip install faster-whisper). */
export async function installStt(): Promise<{ ok: boolean; error?: string }> {
  const api = desktop();
  if (!api?.installStt) return { ok: false, error: "not running inside the FRIDAY desktop app" };
  lastSttStatus.any = null;
  lastSttStatus.local = null;
  try {
    return (await api.installStt()) as { ok: boolean; error?: string };
  } catch (error) {
    return { ok: false, error: String((error as Error)?.message || error) };
  }
}

/** The owner's voice score runs beside the transcription; once the words are there it holds the turn no longer than this. */
const VOICE_PROBE_MS = 600;
/** ... and this long when only the owner's voice is answered: there the score decides whether the turn counts. */
const VOICE_PROBE_OWNER_ONLY_MS = 1500;
/** The wake probe is asked before the decode; past this the decode starts and a late match still counts. */
const WAKE_PROBE_MS = 300;
/** A decode refused because the reader is taken is asked again with the same audio, this often and this far apart. */
const BUSY_RETRIES = 4;
const BUSY_RETRY_MS = 400;
/** A restarting speech worker is waited for with the utterance in hand up to this long; later the words would be stale. */
const RESTART_WAIT_MS = 10_000;
/**
 * Over her voice he is noticed late (a higher bar for longer): 0.7 s into "Bharat ki rajdhani kya hai", and the usual
 * half second before that left the first word out, so the question was read as nonsense. The clip begins earlier there.
 */
const OVER_HER_LEAD_MS = 500;
/** A microphone fault that did not go away is tried again this often. */
const FAULT_RETRY_MS = 60_000;
/** The segment clock runs on the judged audio; its timer steps in when none was judged for this long. */
const TICK_FALLBACK_MS = 160;

/**
 * The stream bridge with the owner's `voice.ears` added to stream-open (main clamps it again) and the gate engine of
 * the reply kept for the Doctor. Every other call passes through untouched.
 */
function earsBridge<T extends StreamBridge | null | undefined>(bridge: T): T {
  const open = bridge?.openSttStream;
  if (!bridge || !open) return bridge;
  return {
    ...bridge,
    openSttStream: async (payload: Parameters<typeof open>[0]) => {
      // The stored listening settings with what the plan chose for this PC (clean-up engine, PC reference, wait).
      const withEars = {
        ...payload,
        ears: audioPlan.effectiveEars(preferences.getSnapshot().voice.ears),
      };
      const reply = await open.call(bridge, withEars);
      noteStreamVad((reply as { vad?: unknown } | null | undefined)?.vad);
      noteStreamDenoise((reply as { denoise?: unknown } | null | undefined)?.denoise);
      return reply;
    },
  };
}

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function withTimeout<T>(promise: Promise<T | null>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(null);
      },
    );
  });
}

function pickMime(): string {
  if (typeof MediaRecorder === "undefined") return "";
  for (const type of [
    "audio/webm;codecs=opus",
    "audio/webm",
    "audio/ogg;codecs=opus",
    "audio/mp4",
  ]) {
    try {
      if (MediaRecorder.isTypeSupported(type)) return type;
    } catch {
      /* older runtimes throw instead of returning false */
    }
  }
  return "";
}

export interface DictationOptions {
  /** The owner's recognition language; a function is read again for every turn, so a change applies at once. */
  language?: string | (() => string);
  deviceId?: string | null;
  /**
   * Require faster-whisper; never use a network transcription provider. A function is asked again for every
   * request (`start`: the status check when listening begins; `wakeDetected`: the raw-audio wake probe matched), so
   * the cloud ear is requested per utterance and a mode change applies at once. Early reads are always local.
   */
  localOnly?: boolean | ((ctx: { start?: boolean; wakeDetected?: boolean }) => boolean);
  /** Silence after speech that ends an utterance. */
  silenceMs?: number | (() => number);
  /** Optional faster-whisper initial_prompt (Hinglish + session topic). */
  initialPrompt?: string | (() => string);
  /** The owner's dictionary as faster-whisper `hotwords` (see `sttHotwords`); nothing is sent when empty. */
  hotwords?: string | (() => string);
  /** Safety cap on one utterance (default `LONGFORM_MAX_UTTERANCE_MS`); the end of the turn closes it first. */
  maxUtteranceMs?: number;
  /**
   * A finished transcript. `meta.wake` carries the openWakeWord verdict when
   * the low-latency engine really ran, so the caller knows which detector
   * answered instead of assuming the transcript regex.
   */
  onFinal: (
    text: string,
    meta?: {
      wake?: WakeProbe | null;
      ms?: number;
      /** How long ago his clip was closed: its turn in the line and the reading of it. */
      ageMs?: number;
      prosody?: VoiceProsody | null;
      durationMs?: number | null;
      /** How sure the speech model was about these words and their language. */
      quality?: HeardQuality | null;
      /** How the utterance scored against the owner's saved voice (null when no voice is saved). */
      voice?: VoiceMatchResult | null;
      /** Which engine read the audio, and a cloud ear that was asked for but not used (shown in Voice diagnostics). */
      heardBy?: { engine: string; cloudTried?: { lane: string; why: string } | null };
    },
  ) => void;
  /**
   * Optional low-latency wake scoring, run on the RAW audio before whisper.
   * Returning null means the engine is unavailable → transcript fallback.
   */
  wakeProbe?: (payload: { audioBytes: Uint8Array; mime: string }) => Promise<WakeProbe | null>;
  /**
   * Score the raw audio of each utterance against the owner's saved voice, in parallel with the transcription.
   * Null (no saved voice, or it took too long) leaves the turn exactly as it was.
   */
  voiceProbe?: (payload: {
    audioBytes: Uint8Array;
    mime: string;
  }) => Promise<VoiceMatchResult | null>;
  /** Fired once per utterance when an in-flight wake probe matches. */
  onEarlyWake?: (wake: WakeProbe) => void;
  onSpeechStart?: () => void;
  /**
   * Checked when speech starts. False discards that utterance before any
   * audio is kept or transcribed (push-to-talk with the key up).
   */
  admit?: () => boolean;
  onError?: (message: string) => void;
  onStateChange?: (state: "listening" | "thinking" | "idle") => void;
  /**
   * Every observable step of the capture → transcribe pipeline, so a silent
   * Auto Mode can be diagnosed from the UI instead of guessed at.
   */
  onDiagnostic?: (event: {
    stage: "speech" | "segment" | "dropped" | "transcribing" | "transcript" | "wake" | "error";
    detail: string;
    ms?: number;
    bytes?: number;
  }) => void;
  /** One clear line when the shared capture must be rebuilt. */
  onFault?: (fault: { kind: MicFaultKind; message: string }) => void;
  /**
   * The streaming ear for the next utterance (`voice.streamEngine`), or null for the ordinary decode. Read once per
   * segment; only a segment taken from the PCM ring streams. A refusal falls back to the ordinary decode.
   */
  streamPlan?: () => StreamPlan | null;
  /** A live partial from the streaming ear: display and barge-in data only, never a turn. */
  onStreamPartial?: (update: LiveWordsUpdate) => void;
  /** A turn event of the streaming ear (also reaches every `subscribeStreamTurns` listener). */
  onStreamTurn?: (turn: StreamTurn) => void;
  /** What kind of answer is expected now: dictation and open turns may wait longer for a verdict. */
  turnExpect?: () => TurnExpect | undefined;
  /** The language of the turn, for the unfinished-sentence wait. */
  turnLang?: () => EotLang | undefined;
  /** The words heard so far, when the caller has them (the stream's own partials are used first). */
  turnTail?: () => string;
  /** Whether the words are a whole thing to say: it ends a pause that the end-of-turn model was not sure of. */
  turnWhole?: (text: string) => boolean;
  /** The speech worker is in a crash loop: say so in the voice status, with its retry time. */
  onListeningPaused?: (pause: ListeningPause) => void;
}

/** The worker's crash-loop answer, in the three languages, and when listening may be retried. */
export type ListeningPause = {
  lines: { en: string; hi: string; hinglish: string };
  retryAfterMs: number;
};

/**
 * Continuous on-device dictation. One microphone stream. The PCM ring records
 * when it is capturing. MediaRecorder is only the fallback. One transcription
 * at a time — no timers left running when it stops.
 */
/**
 * One microphone lease for dictation. Auto Mode is the only caller. Chat does
 * not open a microphone. A stale or dead holder is reclaimed; a live holder
 * is told why a second start was refused. voiceGate remains the single capture.
 */
export type DictationHolder = { active: boolean; healthy?: boolean; stop?: () => void };

export type DictationClaim =
  | { ok: true; token: string; reclaimed: boolean }
  | { ok: false; reason: "own-second-capture" | "in-app-session"; detail: string };

export const DICTATION_LEASE_TTL_MS = 20_000;
const DICTATION_START_GRACE_MS = 15_000;
/** The longest a start waits for a model that is still loading: under the grace above, so the lease is never reclaimed. */
const DICTATION_START_WAIT_MS = 12_000;

type DictationLease = {
  token: string;
  holder: DictationHolder;
  expiresAt: number;
  claimedAt: number;
  phase: "starting" | "live";
};

let dictationLease: DictationLease | null = null;
let dictationSeq = 0;
const boundTracks = new WeakSet<MediaStreamTrack>();

function dictationStale(now: number): boolean {
  if (!dictationLease) return false;
  if (dictationLease.holder.healthy === false) return true;
  if (now >= dictationLease.expiresAt) return true;
  if (dictationLease.phase === "live" && !dictationLease.holder.active) return true;
  if (
    dictationLease.phase === "starting" &&
    !dictationLease.holder.active &&
    now >= dictationLease.claimedAt + DICTATION_START_GRACE_MS
  ) {
    return true;
  }
  return false;
}

export function claimDictation(holder: DictationHolder, now: number): DictationClaim {
  if (dictationLease && dictationLease.holder === holder && !dictationStale(now)) {
    return {
      ok: false,
      reason: "own-second-capture",
      detail: "this capture already holds the microphone",
    };
  }
  if (dictationLease && dictationLease.holder !== holder && !dictationStale(now)) {
    return {
      ok: false,
      reason: "in-app-session",
      detail: "voice input is already active elsewhere",
    };
  }
  let reclaimed = false;
  if (dictationLease && dictationStale(now)) {
    const dying = dictationLease;
    dictationLease = null;
    try {
      dying.holder.stop?.();
    } catch {
      /* a dead holder must not block the next start */
    }
    reclaimed = true;
  }
  dictationSeq += 1;
  const token = `dict-${dictationSeq}`;
  dictationLease = {
    token,
    holder,
    expiresAt: now + DICTATION_LEASE_TTL_MS,
    claimedAt: now,
    phase: "starting",
  };
  return { ok: true, token, reclaimed };
}

export function heartbeatDictation(token: string, now: number): boolean {
  if (!dictationLease || dictationLease.token !== token) return false;
  dictationLease.expiresAt = now + DICTATION_LEASE_TTL_MS;
  return true;
}

export function markDictationLive(token: string, now: number): boolean {
  if (!dictationLease || dictationLease.token !== token) return false;
  dictationLease.phase = "live";
  dictationLease.expiresAt = now + DICTATION_LEASE_TTL_MS;
  return true;
}

export function releaseDictation(token: string): void {
  if (dictationLease?.token === token) dictationLease = null;
}

export function resetDictationLease(): void {
  dictationLease = null;
  dictationSeq = 0;
}

/**
 * Auto mode is the only dictation owner. A lease whose holder is no longer
 * the live instance (an error path dropped the reference, a reload left the
 * heartbeat) is stopped and cleared. A live owner is left alone.
 */
export function reclaimUnowned(holder: DictationHolder | null): boolean {
  if (!dictationLease) return false;
  if (holder && dictationLease.holder === holder && holder.active && holder.healthy !== false) {
    return false;
  }
  const dying = dictationLease;
  dictationLease = null;
  try {
    dying.holder.stop?.();
  } catch {
    /* a dead holder must not block the next start */
  }
  return true;
}

/** Skip the turn-score process after the file is known to be missing. */
let turnScoreReady: "unknown" | "absent" | "ready" = "unknown";

export type TurnHold = "idle" | "scoring" | "extend" | "confirmed" | "done";

/**
 * The streaming ear wrote English although nobody chose English: it takes the language from the first sound and puts a
 * Hindi sentence into English words. The Hindi ear on this PC looks at the same audio first (a tenth of a second).
 */
export function streamHeardEnglish(text: string, preference: string): boolean {
  return !/^en/i.test(preference) && /[a-z]/i.test(text) && !/[\u0900-\u097f]/.test(text);
}

/** One quiet frame of the end-of-turn rules (the calibration module counts waits in these). */
const EOT_FRAME_MS = 80;
/** The longest quiet wait when none is given (the default `voice.turn.maxWaitMs`). */
const MAX_WAIT_FRAMES_MS = 2400;

/** What the owner has said so far, for judging a turn the model could not score. */
export type TurnTail = { text: string; expect?: TurnExpect; lang?: EotLang };

/**
 * What the end-of-turn model's answer means for the closing pause. A middling score changes nothing. A missing or busy
 * score changes nothing either, unless the transcript tail is unfinished ("... aur"): then the pause is held.
 */
export function turnHoldAfterScore(probability: unknown, tail?: TurnTail): TurnHold {
  if (typeof probability !== "number" || !Number.isFinite(probability)) {
    return tail && eotHoldFrames(tail.text, tail.expect, tail.lang) > 0 ? "extend" : "done";
  }
  if (probability < 0.5) return "extend";
  return probability >= TURN_CONFIRM_PROBABILITY ? "confirmed" : "done";
}

/**
 * One tick of the closing-pause rule (a pure function, so the clock can be faked in a test).
 *
 * - The model is asked once, after `TURN_SCORE_ASK_MS` of quiet, and never again for the same pause.
 * - A model-confirmed end closes at `CONFIRMED_END_MS`, but never when the text itself asked for a longer wait
 *   (`silenceMs` of a second or more): that wait is the unfinished-sentence rule and stays.
 * - A low score waits up to `capMs`. A score that has not come back is not waited for past `silenceMs`:
 *   a slow model must not hold every turn open to the cap, which is what a fresh process per turn did.
 */
export function turnHoldPlan(input: {
  hold: TurnHold;
  speech: boolean;
  quietMs: number;
  silenceMs: number;
  capMs: number;
  canScore: boolean;
  tooLong?: boolean;
  /** A live streaming ear owns the end of the turn: no score is asked, only its verdict or `maxWaitMs` closes. */
  streamOwns?: boolean;
  maxWaitMs?: number;
}): { ask: boolean; close: boolean } {
  if (input.speech) return { ask: false, close: Boolean(input.tooLong) };
  if (input.streamOwns) {
    const longest = input.maxWaitMs ?? MAX_WAIT_FRAMES_MS;
    return { ask: false, close: Boolean(input.tooLong) || input.quietMs >= longest };
  }
  const askAt = Math.min(TURN_SCORE_ASK_MS, input.silenceMs);
  const ask =
    input.hold === "idle" &&
    input.canScore &&
    !input.tooLong &&
    input.quietMs >= askAt &&
    input.quietMs < input.capMs;
  let budget = input.silenceMs;
  if (input.hold === "extend") budget = input.capMs;
  else if (input.hold === "confirmed" && input.silenceMs < 1000)
    budget = Math.min(input.silenceMs, CONFIRMED_END_MS);
  return { ask, close: Boolean(input.tooLong) || input.quietMs >= budget };
}

type TranscribeRequest = Parameters<
  NonNullable<NonNullable<ReturnType<typeof desktop>>["transcribe"]>
>[0];

/** What a decode returns to the renderer (the early read returns the same fields, marked not final). */
type TranscribeReply = {
  ok: boolean;
  text?: string;
  error?: string;
  reason?: string;
  cancelled?: boolean;
  elapsedMs?: number;
  language?: string;
  noSpeechProb?: number;
  languageProbability?: number | null;
  avgLogprob?: number | null;
  languageNote?: string;
  dropCode?: string;
  sttClass?: string;
  fix?: string;
  notice?: string;
  emptyReason?: string;
  audio?: HearingAudio | null;
  lines?: { en?: string; hi?: string; hinglish?: string };
  retry?: boolean;
  retryAfterMs?: number;
  /** The speech worker's account of the owner's manual ear pick for this turn (absent on Auto). */
  earPick?: { asked?: string; heardBy?: string; honoured?: boolean; note?: string } | null;
  /** The Windows-speech one-shot says it may use the online service; the label is what the owner reads. */
  engineLabel?: string;
  windowsSpeechSkipped?: string;
  /** The engine that read the audio (`cloud:openai`, `faster-whisper`, ...). */
  engine?: string;
  /** A cloud ear was asked for but this PC's ear read the clip: the lane and the plain reason. */
  cloudTried?: { lane: string; why: string };
};
type ProvisionalReply = TranscribeReply;
/**
 * The early read of a sealed pause, or the streaming ear's final, carried with its utterance through the queue.
 * `take` answers null when the ordinary decode must run.
 */
type EarlyRead =
  | ProvisionalHandle<ProvisionalReply>
  | {
      source: "stream";
      take: () => Promise<ProvisionalReply | null>;
      cancel: () => void;
    }
  | null;

export class DesktopDictation {
  private stream: MediaStream | null = null;
  private recorder: MediaRecorder | null = null;
  /** Start of speech that push-to-talk refused, so the log says it once. */
  private refusedSince = 0;
  /** True while this utterance is taken from the PCM ring, not MediaRecorder. */
  private pcmSegment = false;
  private chunks: Blob[] = [];
  private timer: number | null = null;
  private startedAt = 0;
  private speaking = false;
  private running = false;
  private busy = false;
  private recentHearing: { avgLogprob?: number | null; model?: string; text?: string }[] = [];
  private lastSizeHint = 0;

  /** Three doubtful transcripts in a row on one size earn one quiet suggestion an hour at most. */
  private noteHearingForSize(audio: HearingAudio | null | undefined, text = "heard") {
    this.recentHearing = [
      ...this.recentHearing.slice(-4),
      { avgLogprob: audio?.avgLogprob ?? null, model: audio?.model ?? "", text },
    ];
    const hint = suggestLargerSpeech({ recent: this.recentHearing });
    if (!hint.suggest || Date.now() - this.lastSizeHint < 3_600_000) return;
    this.lastSizeHint = Date.now();
    notifications.push({
      id: "voice-size-suggest",
      level: "info",
      title: `A larger speech model may hear you better (${hint.suggest})`,
      detail: `${hint.reason}. Choose it under Settings, Voice, speech size; it downloads once. Nothing was changed.`,
      source: "Voice",
      route: "/settings",
    });
  }

  private lastErrorDetail = "";
  /** Utterances captured while whisper was busy, transcribed in order. */
  private queue: Array<{
    blob: Blob;
    wake: WakeProbe | null;
    provisional: EarlyRead;
    at: number;
  }> = [];
  /** The early read of this pause: started at the model-confirmed end, cancelled when speech resumes. */
  private readonly provisional = new ProvisionalDecoder<ProvisionalReply>({
    now: () => Date.now(),
    transcribe: async ({ utteranceId, samples }) => {
      const gen = this.turnGen;
      const reply = await this.readEarly(utteranceId, samples);
      // The model doubted the end and the words do not: the pause closes as an ordinary one, with these words in hand.
      if (
        gen === this.turnGen &&
        this.turnHold === "extend" &&
        reply?.ok &&
        this.options.turnWhole?.((reply.text ?? "").trim())
      )
        this.turnHold = "done";
      return reply;
    },
    cancel: (utteranceId) => desktop()?.cancelTranscribe?.({ utteranceId }),
  });
  /** The end-of-turn model's probability for the current pause (null until it answers). */
  private turnScore: number | null = null;
  private lastSamples: Float32Array | null = null;
  /** A running average of how long the last final decodes took, for the early-read gate (null until one ran). */
  private decodeMs: number | null = null;
  /** In-utterance wake score (once); reused at send if it already matched. */
  private earlyWake: WakeProbe | null = null;
  private earlyWakeTried = false;
  private earlyWakeGen = 0;
  /** idle → scoring once → extend (probability under 0.5) or done. */
  private turnHold: TurnHold = "idle";
  /** Bumps whenever a segment opens or speech resumes, so a late score for an older pause is ignored. */
  private turnGen = 0;
  /** The words the streaming ear has shown for the open segment (the tail the unfinished-sentence rule reads). */
  private streamTail = "";
  private pause: ListeningPause | null = null;
  private captureHealthy = true;
  private startedMono = 0;
  private pcmFrom = 0;
  /** True while the open segment was started by a push-to-talk hold: the key, not the pause, ends it. */
  private pttSegment = false;
  private segmentSamples = 0;
  /** Audio of this segment already moved out of the shared ring (a long utterance), oldest first. */
  private spill: Float32Array[] = [];
  private spillSamples = 0;
  private delivered = false;
  private watchTimer: number | null = null;
  private droppedCount = 0;
  private speechSince = 0;
  /** When the worklet was first seen delivering frames in this watch (0 while it is not on). */
  private workletSeenAt = 0;
  private bugLogged = false;
  private lastFault = "";
  /** When the watchdog last acted on a fault, so one that stays is tried again (`FAULT_RETRY_MS`). */
  private faultAt = 0;
  /** When the live track went muted (0 while it is not): a short mute is waited out, and its unmute clears it. */
  private mutedAt = 0;
  private histogram = emptyHistogram();
  private readonly restartStamps: number[] = [];

  /** The streaming ear of the open segment (null when it is off, refused or not a PCM segment). */
  private streamSession: SttStreamSession | null = null;
  /** When the judged audio last stepped the open segment (0 while only the timer does). */
  private lastTickAt = 0;
  /** Samples of this segment already handed to the stream. */
  private streamFed = 0;
  private streamSeq = 0;

  private unsubscribe: (() => void) | null = null;
  private leaseToken = "";
  private heartbeatTimer: number | null = null;
  private readonly onPageHide = () => this.stop();

  /** Bumped by stop(): a start() that was still awaiting when stop() ran sees the change and gives everything back. */
  private startGen = 0;

  constructor(private readonly options: DictationOptions) {}

  /** This turn's recognition language: read per turn when the owner passed a function. */
  private lang(): string {
    const value = this.options.language;
    return String((typeof value === "function" ? value() : value) ?? "");
  }

  get active(): boolean {
    return this.running;
  }

  /** A running average of the last finished readings in ms, or null before the first one. */
  get typicalDecodeMs(): number | null {
    return this.decodeMs;
  }

  /** He has said more than what was read just now: a second clip of his waits for the reader. */
  get moreToRead(): boolean {
    return this.queue.length > 0;
  }

  /** False when the live track is producing no audio. A dead holder is reclaimed. */
  get healthy(): boolean {
    return this.captureHealthy;
  }

  /** Counts only. No audio and no transcript text. */
  captureReport(): {
    dropped: number;
    histogram: Record<string, number>;
    queue: number;
    fps: number;
  } {
    return {
      dropped: this.droppedCount,
      histogram: { ...this.histogram },
      queue: this.queue.length,
      fps: captureClock().fps,
    };
  }

  async start(): Promise<boolean> {
    if (this.running) return true;
    const claim = claimDictation(this, Date.now());
    if (!claim.ok) {
      this.options.onError?.(claim.detail);
      return false;
    }
    this.leaseToken = claim.token;
    const gen = this.startGen;
    const abandoned = () => {
      if (gen === this.startGen) return false;
      // stop() ran while start() awaited: nothing is left open and nothing listens.
      voiceGate.release("dictation");
      this.stream = null;
      this.releaseLease();
      return true;
    };
    if (!navigator?.mediaDevices?.getUserMedia) {
      this.releaseLease();
      this.options.onError?.("audio capture is unavailable in this runtime");
      return false;
    }
    // Open the microphone in the click's user-activation window BEFORE any
    // IPC. `sttStatus` used to run first; after that await Chromium treats
    // AudioContext as suspended, VAD reads silence, and the dock still shows
    // listening with no transcripts.
    const opened = await voiceGate.acquire("dictation", this.options.deviceId ?? undefined);
    if (abandoned()) return false;
    this.stream = voiceGate.micStream();
    if (!opened || !this.stream) {
      voiceGate.release("dictation");
      this.stream = null;
      this.releaseLease();
      const captured = voiceGate.lastCaptureFailure();
      this.options.onError?.(captured?.reason || "the microphone could not be opened");
      return false;
    }
    if (!workletCapturing() && typeof MediaRecorder === "undefined") {
      voiceGate.release("dictation");
      this.stream = null;
      this.releaseLease();
      this.options.onError?.("audio capture is unavailable in this runtime");
      return false;
    }
    const localOnly = this.localOnlyFor({ start: true });
    // A model that is still loading is waited for, not refused. The wait stays inside the start grace of the lease
    // (DICTATION_START_GRACE_MS) so another start never reclaims the microphone this one holds.
    const state = await awaitSttWarm(await sttStatus(true, localOnly, true), {
      poll: () => sttStatus(true, localOnly, false),
      maxMs: DICTATION_START_WAIT_MS,
      pollMs: 1_000,
      stillWanted: () => gen === this.startGen,
    });
    if (abandoned()) return false;
    const fasterOk =
      state.engine === "faster-whisper" &&
      state.available &&
      state.ready !== false &&
      state.inference !== "failed";
    const cloudOk =
      !localOnly &&
      Boolean(state.available) &&
      String(state.engine || "").startsWith("cloud:") &&
      state.ready !== false;
    if (localOnly ? !fasterOk : !(fasterOk || cloudOk)) {
      voiceGate.release("dictation");
      this.stream = null;
      this.releaseLease();
      this.options.onError?.(sttNotReadyReason(state));
      return false;
    }
    this.running = true;
    this.captureHealthy = true;
    markDictationLive(this.leaseToken, Date.now());
    this.armLease();
    this.armWatchdog();
    this.bindTrack(voiceGate.micStream());
    this.options.onStateChange?.("listening");
    const offTicks = voiceGate.subscribeTicks?.(() => {
      if (this.running && this.timer) this.segmentTick();
    });
    const offGate = voiceGate.subscribe((snapshot) => {
      if (!this.running) return;
      const live = voiceGate.micStream();
      if (live && live !== this.stream) {
        this.stream = live;
        this.bindTrack(live);
        if (this.recorder) this.finishSegment("microphone stream changed");
      }
      if (snapshot.speech && !this.speaking && this.options.admit && !this.options.admit()) {
        if (!this.refusedSince) {
          this.refusedSince = Date.now();
          this.options.onDiagnostic?.({
            stage: "speech",
            detail: "push-to-talk: talk key is up, speech not recorded",
          });
        }
        return;
      }
      if (!snapshot.speech) this.refusedSince = 0;
      if (snapshot.speech && !this.speaking) {
        this.refusedSince = 0;
        this.options.onDiagnostic?.({ stage: "speech", detail: "speech detected" });
        // `speaking` latches only when a segment really starts. A failed
        // start must not freeze the next utterance.
        this.speaking = this.beginSegment(snapshot.heardAt);
        if (this.speaking) this.options.onSpeechStart?.();
      } else if (!snapshot.speech) {
        this.speechSince = 0;
      }
      if (this.speaking) this.evaluateSegment(snapshot.speech);
    });
    this.unsubscribe = () => {
      offTicks?.();
      offGate();
    };

    return true;
  }

  private reportOnce(detail: string) {
    const next = collapseRepeat(this.lastErrorDetail, detail);
    if (!next) return;
    this.lastErrorDetail = next;
    this.options.onError?.(next);
    this.options.onDiagnostic?.({ stage: "error", detail: next });
  }

  stop() {
    this.startGen += 1;
    this.running = false;
    this.speaking = false;
    this.releaseLease();
    this.unsubscribe?.();
    this.unsubscribe = null;
    if (this.timer) window.clearInterval(this.timer);
    this.timer = null;
    if (this.watchTimer) window.clearInterval(this.watchTimer);
    this.watchTimer = null;
    try {
      if (this.recorder && this.recorder.state !== "inactive") this.recorder.stop();
    } catch {
      /* already stopped */
    }
    this.recorder = null;
    this.pcmSegment = false;
    this.chunks = [];
    this.dropStream("stopped");
    for (const row of this.queue) row.provisional?.cancel();
    this.queue = [];
    this.provisional.invalidate();
    this.earlyWake = null;
    this.earlyWakeTried = false;
    this.earlyWakeGen += 1;
    // Hand the shared stream back instead of stopping tracks other consumers
    // (barge-in, level meters, wake word) may still be using.
    this.stream = null;
    voiceGate.release("dictation");
    this.options.onStateChange?.("idle");
  }

  private releaseLease() {
    if (this.heartbeatTimer != null && typeof window !== "undefined") {
      window.clearInterval(this.heartbeatTimer);
    }
    this.heartbeatTimer = null;
    if (typeof window !== "undefined") window.removeEventListener("pagehide", this.onPageHide);
    if (this.leaseToken) releaseDictation(this.leaseToken);
    this.leaseToken = "";
  }

  private armWatchdog() {
    if (typeof window === "undefined") return;
    this.watchTimer = window.setInterval(() => {
      if (!this.running) return;
      const clock = captureClock();
      const track = voiceGate.micStream()?.getAudioTracks()[0];
      if (voiceGate.getSnapshot().speech) {
        if (!this.speechSince) this.speechSince = performance.now();
      } else this.speechSince = 0;
      if (this.pcmFrom)
        this.segmentSamples = this.spillSamples + capturedSince(this.pcmFrom + PRE_ROLL_MS);
      const speechFor = this.speechSince ? performance.now() - this.speechSince : 0;
      if (!workletCapturing()) this.workletSeenAt = 0;
      else if (!this.workletSeenAt) this.workletSeenAt = performance.now();
      const muted = Boolean(track?.muted);
      if (muted && !this.mutedAt) this.mutedAt = Date.now();
      else if (!muted) this.mutedAt = 0;
      const decision = micWatch({
        live: true,
        lastFrameMono: clock.lastFrameMono,
        nowMono: performance.now(),
        lastWall: clock.lastFrameWall,
        nowWall: Date.now(),
        speechForMs: speechFor,
        capturedSamples: this.segmentSamples,
        segmentWallMs: this.startedAt && this.speaking ? Date.now() - this.startedAt : 0,
        maxUtteranceMs: this.options.maxUtteranceMs ?? LONGFORM_MAX_UTTERANCE_MS,
        trackState: track?.readyState ?? "live",
        muted,
        mutedForMs: this.mutedAt ? Date.now() - this.mutedAt : 0,
        workletOn: workletCapturing(),
        workletLiveForMs: this.workletSeenAt ? performance.now() - this.workletSeenAt : 0,
      });
      if (!decision.restart || !decision.kind) {
        // Frames flow again: the next fault of the same kind is reported again, not swallowed as a repeat.
        if (
          this.lastFault &&
          !muted &&
          clock.lastFrameMono > 0 &&
          performance.now() - clock.lastFrameMono < 1000
        )
          this.lastFault = "";
        return;
      }
      const now = Date.now();
      // The same fault is told once and tried again after a while: giving up for good would leave her deaf.
      if (this.lastFault === decision.message && now - this.faultAt < FAULT_RETRY_MS) return;
      this.faultAt = now;
      if (!allowRestart(this.restartStamps, now)) {
        this.lastFault = decision.message;
        this.options.onDiagnostic?.({
          stage: "error",
          detail: `${decision.message} Press Reset microphone.`,
        });
        return;
      }
      this.restartStamps.push(now);
      this.captureHealthy = false;
      this.lastFault = decision.message;
      this.options.onDiagnostic?.({ stage: "error", detail: decision.message });
      if (decision.kind) this.options.onFault?.({ kind: decision.kind, message: decision.message });
    }, 1000);
  }

  private armLease() {
    if (typeof window === "undefined") return;
    window.addEventListener("pagehide", this.onPageHide);
    this.heartbeatTimer = window.setInterval(() => {
      if (this.leaseToken) heartbeatDictation(this.leaseToken, Date.now());
    }, 5_000);
  }

  private bindTrack(stream: MediaStream | null) {
    const track = stream?.getAudioTracks()[0];
    if (!track || boundTracks.has(track)) return;
    boundTracks.add(track);
    const mark = () => {
      this.captureHealthy = false;
      this.raiseFault(track.readyState === "ended" ? "track-ended" : "track-muted");
    };
    track.addEventListener("ended", mark);
    // A mute is noted, not raised: the watchdog names it only if it outlasts the grace, and an unmute clears it.
    track.addEventListener("mute", () => {
      if (!this.mutedAt) this.mutedAt = Date.now();
    });
    track.addEventListener("unmute", () => {
      this.mutedAt = 0;
      this.lastFault = "";
      this.captureHealthy = true;
    });
  }

  private raiseFault(kind: MicFaultKind) {
    const watched = micWatch({
      live: true,
      lastFrameMono: 0,
      nowMono: 1,
      lastWall: 0,
      nowWall: 0,
      speechForMs: 0,
      capturedSamples: 0,
      segmentWallMs: 0,
      maxUtteranceMs: this.options.maxUtteranceMs ?? LONGFORM_MAX_UTTERANCE_MS,
      trackState: kind === "track-ended" ? "ended" : "live",
      muted: kind === "track-muted",
    });
    const message = watched.message || "The microphone needs a reset.";
    if (this.lastFault === message) return;
    this.lastFault = message;
    this.options.onDiagnostic?.({ stage: "error", detail: message });
    this.options.onFault?.({ kind, message });
  }

  /** An utterance is being recorded now, from the PCM ring or by the recorder. */
  private segmentOpen(): boolean {
    return Boolean(this.recorder || this.pcmSegment);
  }

  /**
   * `heardAt` is when the speech was heard: a page that was busy learns of it later.
   * @returns true only when a segment is really recording now.
   */
  private beginSegment(heardAt?: number): boolean {
    this.stream = voiceGate.micStream();
    if (this.recorder) return this.recorder.stream === this.stream;
    if (this.pcmSegment) return Boolean(this.stream);
    if (!this.stream) {
      this.options.onDiagnostic?.({ stage: "dropped", detail: "no microphone stream" });
      return false;
    }
    // A transcription still in flight no longer blocks capture: recording is
    // independent of whisper, so the next utterance is recorded now and queued
    // (see `enqueue`) instead of being thrown away while FRIDAY is thinking.

    if (workletCapturing()) {
      this.openSegmentClock(heardAt);
      this.pcmSegment = true;
      this.recorder = null;
      this.openStream();
      return true;
    }
    if (typeof MediaRecorder === "undefined") {
      this.options.onDiagnostic?.({ stage: "error", detail: "MediaRecorder refused the stream" });
      return false;
    }
    const mime = pickMime();
    try {
      this.recorder = mime
        ? new MediaRecorder(this.stream, { mimeType: mime })
        : new MediaRecorder(this.stream);
    } catch (error) {
      this.recorder = null;
      this.options.onError?.(String((error as Error)?.message || error));
      this.options.onDiagnostic?.({ stage: "error", detail: "MediaRecorder refused the stream" });
      return false;
    }
    this.openSegmentClock();
    this.recorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) this.chunks.push(event.data);
      this.maybeEarlyWake();
    };
    this.recorder.onerror = () => {
      this.recorder = null;
      this.speaking = false;
      this.options.onDiagnostic?.({ stage: "error", detail: "recorder error — segment abandoned" });
    };
    this.recorder.onstop = () => {
      const chunkCount = this.chunks.length;
      const blob = new Blob(this.chunks, { type: this.chunks[0]?.type || mime || "audio/webm" });
      this.chunks = [];
      this.recorder = null;
      if (this.delivered) return;
      const clock = segmentClock({
        startedMono: this.startedMono,
        nowMono: performance.now(),
        startedWall: this.startedAt,
        nowWall: Date.now(),
        maxUtteranceMs: this.options.maxUtteranceMs ?? LONGFORM_MAX_UTTERANCE_MS,
      });
      if (clock.bug && !this.bugLogged) {
        this.bugLogged = true;
        this.options.onDiagnostic?.({
          stage: "error",
          detail: clock.reason,
          ms: clock.reportMs,
        });
      }
      if (chunkCount === 0 || blob.size < 2000) {
        this.captureHealthy = chunkCount > 0;
        this.options.onDiagnostic?.({
          stage: "dropped",
          detail:
            chunkCount === 0
              ? dropLine("no-frames", "no audio frames in this segment")
              : dropLine("too-short", "utterance too short to transcribe"),
          ms: clock.reportMs,
          bytes: blob.size,
        });
        if (chunkCount === 0) this.raiseFault("vad-without-audio");
        return;
      }
      this.histogram[durationBucket(clock.reportMs)] =
        (this.histogram[durationBucket(clock.reportMs)] ?? 0) + 1;
      this.options.onDiagnostic?.({
        stage: "segment",
        detail: `utterance captured · ${chunkCount} chunks`,
        ms: clock.reportMs,
        bytes: blob.size,
      });
      this.enqueue(blob, this.earlyWake);
    };
    this.recorder.start(250);
    return true;
  }

  /** Shared start of a segment. The ring keeps PRE_ROLL_MS of audio before speech. */
  private openSegmentClock(heardAt?: number): void {
    this.chunks = [];
    this.turnHold = "idle";
    this.turnGen += 1;
    this.turnScore = null;
    this.streamTail = "";
    this.provisional.openSegment();
    const start = pttSegmentStart(
      Math.min(performance.now(), heardAt ?? Number.POSITIVE_INFINITY),
      this.pttLeadMs(),
    );
    this.pttSegment = this.pttFollows() && pttCapturing(Date.now(), this.lang() || "en");
    this.startedMono = start.startedMono;
    this.startedAt = Date.now() - (performance.now() - start.startedMono);
    this.pcmFrom = start.pcmFrom - (voiceGate.getSnapshot().speakingGuard ? OVER_HER_LEAD_MS : 0);
    this.segmentSamples = 0;
    this.spill = [];
    this.spillSamples = 0;
    this.delivered = false;
    this.bugLogged = false;
    this.earlyWake = null;
    this.earlyWakeTried = false;
    this.earlyWakeGen += 1;
  }

  /** The talk key matters only in the push-to-talk style; in Always a pressed key changes nothing here. */
  private pttFollows(): boolean {
    return normalizeListenStyle(preferences.getSnapshot().voice.listenStyle) === "push-to-talk";
  }

  /** How long the talk key has been down (0 when it is not, or the style is Always). */
  private pttLeadMs(): number {
    return this.pttFollows() ? pttHeldForMs(Date.now()) : 0;
  }

  /** Pull the shared ring, including the pre-roll, and prefer that over a late recorder. */
  private takePcm(): Uint8Array | null {
    const samples = this.takeSamples();
    if (!samples) return null;
    return encodeWav(samples);
  }

  /** Open the streaming ear for this PCM segment when the owner asked for it. Never opens a microphone. */
  private openStream(): void {
    this.dropStream("replaced");
    const plan = this.options.streamPlan?.() ?? null;
    if (!plan || !streamWanted(plan.streamEngine)) return;
    this.streamSeq += 1;
    const openedAt = Date.now();
    let firstPartial = false;
    const session: SttStreamSession = new SttStreamSession({
      bridge: earsBridge(desktop()),
      onTurn: (turn) => {
        if (this.streamSession === session) this.options.onStreamTurn?.(turn);
      },
      streamId: `dictation-${Date.now().toString(36)}-${this.streamSeq}`,
      onPartial: (update) => {
        if (this.streamSession !== session) return;
        if (!firstPartial && (update.shown || update.settled)) {
          firstPartial = true;
          audioPlan.noteFirstPartial(Date.now() - openedAt);
        }
        this.streamTail = update.shown || update.settled || this.streamTail;
        this.options.onStreamPartial?.(update);
      },
      onEndpoint: (endpoint) => {
        if (this.streamSession !== session || endpoint.event !== "EndOfTurn") return;
        this.options.onDiagnostic?.({
          stage: "segment",
          detail: `streaming ear: end of turn${endpoint.reason ? ` · ${endpoint.reason}` : ""}`,
          ...(endpoint.silenceMs !== null ? { ms: endpoint.silenceMs } : {}),
        });
      },
      onFallback: (why) => {
        if (this.streamSession !== session) return;
        this.options.onDiagnostic?.({
          stage: "segment",
          detail: `streaming ear unavailable (${why}) — the ordinary decode reads this utterance`,
        });
      },
    });
    this.streamSession = session;
    this.streamFed = 0;
    void session.open(plan);
  }

  /** Hand the stream the audio of this segment it has not had yet (the ring is read only when a chunk is due). */
  private feedStream(): void {
    const session = this.streamSession;
    if (!session?.live || !this.pcmFrom) return;
    const due = capturedSince(this.pcmFrom + PRE_ROLL_MS) - this.streamFed;
    if (due < 0) {
      // The ring moved past the start of this segment: what was fed no longer lines up.
      this.dropStream("ring");
      return;
    }
    if (due < (STREAM_MIN_CHUNK_MS / 1000) * STREAM_RATE) return;
    // Only the new samples are copied, not the whole utterance on every step.
    const fresh = preRollFrom(this.pcmFrom + PRE_ROLL_MS, PRE_ROLL_MS, this.streamFed);
    session.push(fresh);
    this.streamFed += fresh.length;
  }

  /**
   * A long utterance outgrows the shared ring (it keeps about 30 s). Its audio moves to the segment's own store at the
   * next pause (or before the ring would drop its start), so the whole turn reaches the decoder. The stream is handed
   * what it has not had yet first, and counts from the new start afterwards.
   */
  private spillRing(speech: boolean, quietMs: number | null): void {
    if (!this.pcmSegment || !this.pcmFrom) return;
    const heldMs = (capturedSince(this.pcmFrom + PRE_ROLL_MS) / STREAM_RATE) * 1000;
    if (!spillDue({ heldMs, quietMs, speech })) return;
    const held = preRollFrom(this.pcmFrom + PRE_ROLL_MS);
    this.spill.push(held);
    this.spillSamples += held.length;
    const session = this.streamSession;
    if (session?.live && held.length > this.streamFed) session.push(held.subarray(this.streamFed));
    this.streamFed = 0;
    // From the first frame after the ones just taken: on a busy page later frames still wait with an earlier stamp.
    const heardAt = voiceGate.getSnapshot().heardAt;
    this.pcmFrom = heardAt === undefined ? performance.now() : heardAt + 0.001;
  }

  /** The stream's final as this utterance's early read, or null (no stream, refused): the ordinary decode runs. */
  private takeStreamRead(): EarlyRead {
    const session = this.streamSession;
    if (!session?.owns) {
      // Still opening, or silent: the ordinary decode reads this audio now, and nobody waits for the stream.
      if (session?.live)
        this.options.onDiagnostic?.({
          stage: "segment",
          detail:
            session.state === "opening"
              ? "streaming ear not ready yet — the ordinary decode reads this utterance"
              : "streaming ear is not answering — the ordinary decode reads this utterance",
        });
      this.dropStream("closed");
      return null;
    }
    this.feedStream();
    this.streamSession = null;
    this.streamFed = 0;
    // Closed now, not when the queue reaches it: the stream holds the one turn gate until it is closed.
    return streamEarlyRead(session.close(true));
  }

  private dropStream(reason: string): void {
    this.streamSession?.abort(reason);
    this.streamSession = null;
    this.streamFed = 0;
  }

  private finishSegment(reason: string) {
    const wav = this.pcmFrom ? this.takePcm() : null;
    this.spill = [];
    this.spillSamples = 0;
    if (!wav) {
      this.provisional.cancel();
      this.dropStream("dropped");
    }
    const clock = segmentClock({
      startedMono: this.startedMono || performance.now(),
      nowMono: performance.now(),
      startedWall: this.startedAt || Date.now(),
      nowWall: Date.now(),
      maxUtteranceMs: this.options.maxUtteranceMs ?? LONGFORM_MAX_UTTERANCE_MS,
    });
    if (wav) {
      this.delivered = true;
      this.histogram[durationBucket(clock.reportMs)] =
        (this.histogram[durationBucket(clock.reportMs)] ?? 0) + 1;
      this.options.onDiagnostic?.({
        stage: "segment",
        detail: `utterance captured · pcm${reason ? ` · ${reason}` : ""}`,
        ms: clock.reportMs,
        bytes: wav.byteLength,
      });
      const pcm = new ArrayBuffer(wav.byteLength);
      new Uint8Array(pcm).set(wav);
      // The early read stands only if this is the same audio plus the quiet since (otherwise it is cancelled).
      const sealed = this.lastSamples
        ? this.provisional.seal({
            samples: this.lastSamples,
            quietMs: voiceGate.getSnapshot().sinceSpeech ?? 0,
            signature: JSON.stringify(this.decodeFields()),
          })
        : null;
      const streamed = this.takeStreamRead();
      if (streamed) sealed?.cancel();
      this.enqueue(new Blob([pcm], { type: "audio/wav" }), this.earlyWake, streamed ?? sealed);
    } else if (clock.bug && !this.bugLogged) {
      this.bugLogged = true;
      this.options.onDiagnostic?.({ stage: "error", detail: clock.reason, ms: clock.reportMs });
    }
    if (this.timer) window.clearInterval(this.timer);
    this.timer = null;
    this.pcmSegment = false;
    this.speaking = false;
    try {
      if (this.recorder && this.recorder.state !== "inactive") this.recorder.stop();
    } catch {
      /* already stopped */
    }
  }

  /** End the utterance after enough trailing silence, or at the hard cap. */
  private evaluateSegment(speech: boolean) {
    const maxMs = this.options.maxUtteranceMs ?? LONGFORM_MAX_UTTERANCE_MS;
    const clock = segmentClock({
      startedMono: this.startedMono || performance.now(),
      nowMono: performance.now(),
      startedWall: this.startedAt || Date.now(),
      nowWall: Date.now(),
      maxUtteranceMs: maxMs,
    });
    if (clock.close) {
      this.finishSegment(clock.reason);
      return;
    }
    if (this.timer) return;
    this.lastTickAt = 0;
    this.timer = window.setInterval(() => {
      // The judged audio drives the segment (`segmentTick` on the gate's ticks); this is for when none arrives.
      if (this.lastTickAt && performance.now() - this.lastTickAt < TICK_FALLBACK_MS) return;
      this.segmentTick(true);
    }, 80);
    void speech;
  }

  /** One step of the open utterance: feed the stream, ask the turn model, close when the owner is done. */
  private segmentTick(fromTimer = false): void {
    if (!fromTimer) this.lastTickAt = performance.now();
    const maxMs = this.options.maxUtteranceMs ?? LONGFORM_MAX_UTTERANCE_MS;
    if (!this.running || !this.segmentOpen()) {
      if (this.timer) window.clearInterval(this.timer);
      this.timer = null;
      return;
    }
    const late = segmentClock({
      startedMono: this.startedMono,
      nowMono: performance.now(),
      startedWall: this.startedAt,
      nowWall: Date.now(),
      maxUtteranceMs: maxMs,
    });
    if (late.close) {
      this.finishSegment(late.reason);
      return;
    }
    this.feedStream();
    // The streaming ear judged the turn over: the utterance ends now (push-to-talk still waits for the key).
    if (this.streamSession?.endOfTurn && !this.pttSegment) {
      this.finishSegment("stream-endpoint");
      return;
    }
    const snapshot = voiceGate.getSnapshot();
    this.spillRing(snapshot.speech, snapshot.sinceSpeech);
    const quietFor = snapshot.sinceSpeech ?? 0;
    const tooLong = performance.now() - this.startedMono > maxMs;
    const silenceMs = this.silenceBudget();
    const maxWaitMs = this.maxWaitMs();
    const cap = Math.min(maxWaitMs, 1600, silenceMs >= 1000 ? silenceMs : silenceMs + 780);
    if (snapshot.speech && this.turnHold !== "idle") {
      // Speech resumed: whatever the model said about the earlier pause no longer applies.
      this.turnHold = "idle";
      this.turnGen += 1;
      this.turnScore = null;
      // ... and an early read of that pause is for audio that is no longer the whole of what was said.
      this.provisional.invalidate();
    }
    const plan = turnHoldPlan({
      hold: this.turnHold,
      speech: snapshot.speech,
      quietMs: quietFor,
      silenceMs,
      capMs: cap,
      canScore: turnScoreReady !== "absent" && Boolean(desktop()?.scoreTurn),
      tooLong,
      // One owner: the verdict of a streaming ear that really listens ends the turn (above); the renderer never scores
      // beside it. An ear that is still opening, or went silent, owns nothing.
      streamOwns: Boolean(this.streamSession?.owns),
      maxWaitMs,
    });
    if (plan.ask) {
      this.turnHold = "scoring";
      void this.requestTurnScore(this.turnGen);
    }
    const verdict = pttCloseDecision({
      pttSegment: this.pttSegment,
      capturing: pttCapturing(Date.now(), this.lang() || "en"),
      silenceClose: plan.close,
      tooLong,
    });
    if (!verdict.close && !tooLong && !this.pttSegment)
      this.maybeReadEarly({ speech: snapshot.speech, tooLong, quietMs: quietFor });
    if (!verdict.close) return;
    if (this.pcmSegment || !this.recorder) {
      this.finishSegment(verdict.reason);
      return;
    }
    if (this.timer) window.clearInterval(this.timer);
    this.timer = null;
    this.speaking = false;
    try {
      if (this.recorder.state !== "inactive") this.recorder.stop();
    } catch {
      /* already stopped */
    }
  }

  private async requestTurnScore(gen: number): Promise<void> {
    const api = desktop();
    const wav = this.takePcm();
    if (!api?.scoreTurn || !wav || turnScoreReady === "absent") {
      if (gen === this.turnGen) this.turnHold = "done";
      return;
    }
    let next: TurnHold;
    let score: number | null = null;
    try {
      const audioBytes = wav.slice();
      const scored = await api.scoreTurn({ audioBytes, mime: "audio/wav" });
      if (scored?.ready) turnScoreReady = "ready";
      else if (/absent/.test(scored?.reason || "")) turnScoreReady = "absent";
      next = turnHoldAfterScore(scored?.probability, this.turnTail());
      score = typeof scored?.probability === "number" ? scored.probability : null;
    } catch {
      next = turnHoldAfterScore(null, this.turnTail());
    }
    // A score for an older pause (speech resumed, or a new segment opened) is dropped.
    if (gen === this.turnGen) {
      this.turnHold = next;
      this.turnScore = score;
    }
  }

  /** The words so far, with the expected answer and language, for the unfinished-sentence wait. */
  private turnTail(): TurnTail {
    const text = (this.streamTail || this.options.turnTail?.() || "").trim();
    const expect = this.options.turnExpect?.();
    const lang = this.options.turnLang?.();
    return { text, ...(expect ? { expect } : {}), ...(lang ? { lang } : {}) };
  }

  /** The longest quiet wait of this turn: `voice.turn.maxWaitMs`, longer for dictation and open answers. */
  private maxWaitMs(): number {
    const configured = preferences.getSnapshot().voice.turn.maxWaitMs;
    return (
      maxWaitFramesFor(this.options.turnExpect?.(), Math.round(configured / EOT_FRAME_MS)) *
      EOT_FRAME_MS
    );
  }

  /** The worker's last crash-loop answer, or null once a decode went through. */
  get listeningPause(): ListeningPause | null {
    return this.pause;
  }

  /**
   * The owner's manual ear for this turn's language (Settings, Voice, Engines (manual)): Auto sends nothing. The pick is
   * only ever a local ear, so neither firewall can be crossed by it; the speech worker says whether it could listen.
   */
  private earPickTurn(): EarPickTurn {
    const voice = preferences.getSnapshot().voice;
    return earPickForTurn({
      speechPref: this.lang(),
      picks: voice.earEngines,
      privacyMode: voice.privacyMode === true,
      localMode: stageMode(voice, "ear") === "local",
    });
  }

  /** Everything about a decode except the audio, read once per request so an early read and the final one agree. */
  private decodeFields() {
    const speechPref = this.lang();
    const language = whisperLanguageArg(speechPref) || undefined;
    const promptOpt = this.options.initialPrompt;
    const initialPrompt =
      typeof promptOpt === "function"
        ? promptOpt()
        : (promptOpt ?? sttInitialPrompt({ preference: speechPref }));
    const sttSize = preferences.getSnapshot().voice.sttSize;
    // On Auto, a size the measured decode speed stepped to (an installed one); null leaves the size to the speech budget.
    const planned = sttSize && sttSize !== "auto" ? null : audioPlan.earSize();
    const hotOpt = this.options.hotwords;
    const hotwords = (typeof hotOpt === "function" ? hotOpt() : (hotOpt ?? "")).trim();
    const multilingual = preferences.getSnapshot().voice.sttMultilingual === true;
    const hinglishEar = preferences.getSnapshot().voice.hinglishEar;
    // The owner's Hinglish script: Roman keeps a mixed turn on the Hinglish lane, never the Devanagari Hindi ear.
    const script: "roman" | "" =
      preferences.getSnapshot().voice.hinglishScript === "roman" ? "roman" : "";
    const pick = this.earPickTurn();
    // The listening plan's clean-up for this turn; the final reader cleans a copy only when an engine is named here.
    const denoise = audioPlan.denoise();
    // A manual pick of a speech size (a Whisper row in the ear list) is that size for this turn's language.
    const turnSize = pick.size || (sttSize && sttSize !== "auto" ? sttSize : "");
    return {
      language,
      ...(speechPref ? { speechPref } : {}),
      ...(turnSize
        ? { model: turnSize, sttSize: turnSize }
        : planned
          ? { model: planned, sttSize: planned }
          : {}),
      ...(pick.asked ? { earPick: pick.asked } : {}),
      ...(initialPrompt ? { initialPrompt } : {}),
      ...(hotwords ? { hotwords } : {}),
      ...(multilingual ? { multilingual: true } : {}),
      ...(hinglishEar === "trelis" ? { hinglishEar } : {}),
      ...(script ? { script: "roman" as const } : {}),
      ...(denoise ? { denoise } : {}),
    };
  }

  /** Whether this request is local-only: the option as a value, or asked now (a function that throws reads true). */
  private localOnlyFor(ctx: { start?: boolean; wakeDetected?: boolean } = {}): boolean {
    const option = this.options.localOnly;
    try {
      return Boolean(typeof option === "function" ? option(ctx) : option);
    } catch {
      return true;
    }
  }

  /** A turn the owner's per-turn rule lets the cloud ear hear (a plain boolean option never asks for it here). */
  private cloudMayHear(ctx: { wakeDetected?: boolean }): boolean {
    return typeof this.options.localOnly === "function" && !this.localOnlyFor(ctx);
  }

  /** One early (not final, never counted) read of the audio so far. A bridge that cannot do it answers not ok. */
  private async readEarly(utteranceId: string, samples: Float32Array): Promise<ProvisionalReply> {
    const api = desktop();
    if (!api?.transcribe) return { ok: false, reason: "no-bridge" };
    const wav = encodeWav(samples);
    return (await api.transcribe({
      audioBytes: wav,
      mime: "audio/wav",
      ...this.decodeFields(),
      localOnly: true,
      provisional: true,
      utteranceId,
    })) as ProvisionalReply;
  }

  /** The audio of this segment so far from the shared ring, or null when there is too little to read. */
  private takeSamples(): Float32Array | null {
    const held = preRollFrom(this.pcmFrom + PRE_ROLL_MS);
    const samples = this.spill.length ? joinSamples([...this.spill, held]) : held;
    this.segmentSamples = samples.length;
    this.lastSamples = samples;
    return samples.length < 1600 ? null : samples;
  }

  /**
   * At the model-confirmed end of the pause: read what was said now, so the answer is ready when the pause closes. A pause
   * the model doubts is read as well when the words may settle it (`turnWhole`).
   */
  private maybeReadEarly(input: { speech: boolean; tooLong: boolean; quietMs: number }) {
    // The streaming ear already reads this utterance; a second decode would only wait for its turn gate.
    if (this.streamSession?.owns) return;
    // A turn that may go to the cloud ear is not read early: a local guess would stand in for the cloud's words.
    if (this.cloudMayHear({ wakeDetected: this.earlyWake?.detected === true })) return;
    if (this.segmentSamples > (LONGFORM_EARLY_READ_MAX_MS / 1000) * STREAM_RATE) return;
    if (
      !provisionalWanted({
        score:
          this.turnHold === "extend" && this.options.turnWhole
            ? PROVISIONAL_MIN_SCORE
            : this.turnScore,
        speech: input.speech,
        tooLong: input.tooLong,
        busy: this.busy || this.queue.length > 0,
        running: this.provisional.attempted(),
        keepClips: keepUtteranceWavs(),
        pcm: this.pcmSegment && Boolean(desktop()?.cancelTranscribe),
      })
    )
      return;
    if (!this.provisional.worthwhile(this.decodeMs)) return;
    const samples = this.takeSamples();
    if (!samples) return;
    this.provisional.start({
      samples,
      quietMs: input.quietMs,
      signature: JSON.stringify(this.decodeFields()),
    });
  }

  private silenceBudget(): number {
    const value = this.options.silenceMs;
    const ms = typeof value === "function" ? value() : value;
    return typeof ms === "number" && ms > 0 ? ms : 650;
  }

  /**
   * Score the in-progress utterance once (~700ms of speech) with the existing
   * wake engine. This is still one captured window, not a second microphone
   * loop — a true always-on frame scorer would need a persistent Python
   * process and is not introduced here.
   */
  private maybeEarlyWake() {
    if (this.earlyWakeTried || !this.options.wakeProbe || !this.running) return;
    if (Date.now() - this.startedAt < 700) return;
    if (this.chunks.length < 2) return;
    this.earlyWakeTried = true;
    const gen = this.earlyWakeGen;
    void this.runEarlyWake(gen);
  }

  private async runEarlyWake(gen: number) {
    if (!this.options.wakeProbe) return;
    const mime = this.chunks[0]?.type || "audio/webm";
    const blob = new Blob(this.chunks.slice(), { type: mime });
    if (blob.size < 2500) return;
    try {
      const audioBytes = new Uint8Array(await blob.arrayBuffer());
      if (!this.running || gen !== this.earlyWakeGen) return;
      const wake = await this.options.wakeProbe({ audioBytes, mime });
      if (!this.running || gen !== this.earlyWakeGen) return;
      this.earlyWake = wake;
      if (wake?.detected) {
        this.options.onDiagnostic?.({
          stage: "wake",
          detail: `early ${wake.detail}`,
        });
        this.options.onEarlyWake?.(wake);
      }
    } catch {
      /* final send() still probes the finished utterance */
    }
  }

  /**
   * Never lose speech while whisper is busy. Utterances are queued and
   * transcribed in order; only a genuine backlog (more than three waiting)
   * drops the OLDEST one, and even that is reported.
   */
  private enqueue(blob: Blob, wake: WakeProbe | null = null, provisional: EarlyRead = null) {
    const entry = { blob, wake, provisional, at: Date.now() };
    const admitted = admitUtterance(
      this.queue.map((row) => ({ item: row, samples: utteranceSamples(row.blob) })),
      entry,
      utteranceSamples(blob),
    );
    const before = this.queue;
    this.queue = admitted.queue.map((row) => row.item);
    // A dropped utterance is never transcribed: its early read is stopped, not left running for nothing.
    for (const row of before) if (!this.queue.includes(row)) row.provisional?.cancel();
    if (!this.queue.includes(entry)) entry.provisional?.cancel();
    if (admitted.dropped) {
      this.droppedCount += admitted.dropped;
      this.options.onDiagnostic?.({
        stage: "dropped",
        detail: dropLine(
          "stt-fault",
          `transcription backlog — oldest utterance discarded x${this.droppedCount}`,
        ),
        bytes: blob.size,
      });
    } else if (this.busy) {
      this.options.onDiagnostic?.({
        stage: "segment",
        detail: "queued — still transcribing the previous utterance",
        bytes: blob.size,
      });
    }
    void this.pump();
  }

  /** Drain the queue one utterance at a time (whisper is single-flight). */
  private async pump(): Promise<void> {
    if (this.busy) return;
    while (this.queue.length) {
      const next = this.queue.shift();
      if (!next) break;
      await this.send(next.blob, next.wake, next.provisional, next.at);
    }
  }

  /** A crash-loop answer carries the line in three languages and when to retry: keep both for the voice status. */
  private noteCrashLoop(result: TranscribeReply): void {
    if (result.reason !== "crash-loop") return;
    const en = result.lines?.en || result.error || "";
    const pause: ListeningPause = {
      lines: { en, hi: result.lines?.hi || en, hinglish: result.lines?.hinglish || en },
      retryAfterMs: Math.max(1, Math.round(Number(result.retryAfterMs) || 0)),
    };
    this.pause = pause;
    this.options.onListeningPaused?.(pause);
  }

  /**
   * The ordinary decode of one utterance. The audio stays in hand: a reader that is taken, a bridge call that threw and a
   * worker that restarts within a few seconds are asked again with the same clip, so a finished turn is not lost to them.
   */
  private async decode(request: TranscribeRequest): Promise<TranscribeReply> {
    let threw = false;
    let restarted = false;
    for (let attempt = 0; ; attempt += 1) {
      let result: TranscribeReply;
      try {
        result = (await desktop()?.transcribe?.(request)) as TranscribeReply;
      } catch (error) {
        if (threw || !this.running) throw error;
        threw = true;
        this.options.onDiagnostic?.({
          stage: "segment",
          detail: `the speech reader failed (${String((error as Error)?.message || error).slice(0, 120)}) — reading the same audio again`,
        });
        await pause(BUSY_RETRY_MS);
        continue;
      }
      const wait =
        result?.reason === "busy" && attempt < BUSY_RETRIES
          ? BUSY_RETRY_MS
          : result?.reason === "crash-loop" &&
              !restarted &&
              Number(result.retryAfterMs) > 0 &&
              Number(result.retryAfterMs) <= RESTART_WAIT_MS
            ? Number(result.retryAfterMs) + 50
            : 0;
      if (!wait || !this.running) return result;
      if (result.reason === "crash-loop") {
        restarted = true;
        this.noteCrashLoop(result);
      }
      this.options.onDiagnostic?.({
        stage: "segment",
        detail:
          result.reason === "busy"
            ? "the speech reader is taken — this utterance is read as soon as it is free"
            : `the speech worker restarts — this utterance is read in ${Math.ceil(wait / 1000)} s`,
      });
      await pause(wait);
    }
  }

  private async send(
    blob: Blob,
    early: WakeProbe | null = null,
    provisional: EarlyRead = null,
    closedAt = Date.now(),
  ) {
    const api = desktop();
    if (!api?.transcribe) {
      provisional?.cancel();
      if (!this.segmentOpen()) this.speaking = false;
      this.options.onError?.("the desktop transcriber bridge is unavailable");
      this.options.onDiagnostic?.({ stage: "error", detail: "no transcribe bridge" });
      return;
    }
    if (blob.size < 2000) {
      provisional?.cancel();
      // Too short to hold speech — but never silently: a mic that captures
      // nothing looks exactly like this, and the owner deserves to see it.
      if (!this.segmentOpen()) this.speaking = false;
      this.options.onDiagnostic?.({
        stage: "dropped",
        detail: dropLine("too-short", "utterance too short to transcribe"),
        bytes: blob.size,
      });
      return;
    }
    this.busy = true;
    const startedAt = Date.now();
    try {
      const audioBytes = new Uint8Array(await blob.arrayBuffer());
      // Low-latency wake scoring FIRST: openWakeWord answers in milliseconds
      // from the raw audio, so FRIDAY knows whether she was called before the
      // (much slower) transcription even starts. Reuse an in-utterance match
      // instead of scoring the same clip twice. The bytes stay bytes — a
      // base64 string on this thread stalls the interface.
      let wake: WakeProbe | null = early;
      let lateWake: WakeProbe | null = null;
      if (!wake?.detected && this.options.wakeProbe) {
        // A probe that fails or is slow never costs the utterance: the words themselves still carry her name.
        const probe = this.options
          .wakeProbe({ audioBytes, mime: blob.type })
          .then((found) => (lateWake = found))
          .catch(() => null);
        wake = await withTimeout(probe, WAKE_PROBE_MS);
        if (wake)
          this.options.onDiagnostic?.({
            stage: "wake",
            detail: wake.detail,
            ms: Date.now() - startedAt,
          });
      } else if (wake?.detected) {
        this.options.onDiagnostic?.({
          stage: "wake",
          detail: `reused early ${wake.detail}`,
          ms: Date.now() - startedAt,
        });
      }
      const voicePromise = this.options.voiceProbe
        ? this.options.voiceProbe({ audioBytes, mime: blob.type }).catch(() => null)
        : Promise.resolve(null);
      this.options.onStateChange?.("thinking");
      if (!provisional) {
        this.options.onDiagnostic?.({
          stage: "transcribing",
          detail: "sent to faster-whisper",
          bytes: blob.size,
        });
      }
      // A turn the cloud ear may hear (Cloud or Hybrid, FRIDAY addressed) does not adopt a local early read.
      const localOnly = this.localOnlyFor({ wakeDetected: wake?.detected === true });
      const cloudHears = this.cloudMayHear({ wakeDetected: wake?.detected === true });
      if (cloudHears) provisional?.cancel();
      // A read of this very audio, started at the model-confirmed end, stands as the answer when it finished clean.
      const adopted = provisional && !cloudHears ? await provisional.take() : null;
      if (adopted) {
        this.options.onDiagnostic?.({
          stage: "transcribing",
          detail:
            provisional && "source" in provisional && provisional.source === "stream"
              ? "adopted the streaming ear's final (no second decode)"
              : "adopted the early read (same audio, no second decode)",
          bytes: blob.size,
        });
      }
      const read = (more: { streamText?: string } = {}) =>
        this.decode({
          audioBytes,
          mime: blob.type,
          ...this.decodeFields(),
          localOnly,
          ...(keepUtteranceWavs() ? { keepWav: true } : {}),
          ...more,
        });
      let result = adopted;
      if (
        adopted &&
        provisional &&
        "source" in provisional &&
        provisional.source === "stream" &&
        streamHeardEnglish(adopted.text ?? "", this.lang())
      ) {
        const checked = await read({ streamText: (adopted.text ?? "").trim() });
        if (checked?.ok && checked.text?.trim()) result = checked;
      }
      result ??= await read();
      wake ??= lateWake;
      if (result?.ok) {
        this.pause = null;
        this.lastErrorDetail = "";
        if (typeof result.elapsedMs === "number" && result.elapsedMs > 0) {
          audioPlan.noteDecode({
            decodeMs: result.elapsedMs,
            audioMs: typeof result.audio?.durationMs === "number" ? result.audio.durationMs : null,
          });
          this.decodeMs =
            this.decodeMs === null
              ? result.elapsedMs
              : this.decodeMs * 0.6 + result.elapsedMs * 0.4;
        }
        if (result.notice) this.reportOnce(result.notice);
        const text = (result.text || "").trim();
        const heard = transcriptDropDetail(result);
        const levels = formatHearingDetail(result.audio);
        if (levels) {
          this.options.onDiagnostic?.({
            stage: "segment",
            detail: levels,
            ms: Date.now() - startedAt,
          });
        }
        this.options.onDiagnostic?.({
          stage: "transcript",
          detail: text || `(${heard})`,
          ms: Date.now() - startedAt,
        });
        noteHearingOutcome(text ? "" : result.dropCode || "empty");
        if (text) {
          if (result.audio?.noSpeechNote) {
            this.options.onDiagnostic?.({
              stage: "segment",
              detail: result.audio.noSpeechNote,
              ms: Date.now() - startedAt,
            });
          }
          this.noteHearingForSize(result.audio);
          const earLine = earPickLine(this.earPickTurn(), result);
          if (earLine) {
            this.options.onDiagnostic?.({
              stage: "segment",
              detail: earLine,
              ms: Date.now() - startedAt,
            });
          }
          if (result.languageNote) {
            this.options.onDiagnostic?.({
              stage: "segment",
              detail: `language: ${result.languageNote}`,
              ms: Date.now() - startedAt,
            });
          }
          const voice = await withTimeout(
            voicePromise,
            preferences.getSnapshot().voice.ownerVoiceOnly === true
              ? VOICE_PROBE_OWNER_ONLY_MS
              : VOICE_PROBE_MS,
          );
          if (voice?.speaker?.enrolled) {
            this.options.onDiagnostic?.({
              stage: "segment",
              detail: `voice: ${voice.speaker.similarity == null ? "too little speech to tell" : `${Math.round(voice.speaker.similarity * 100)}% like you`}${voice.wake?.matched ? " · your own wake word matched" : ""}`,
              ms: Date.now() - startedAt,
            });
          }
          this.options.onFinal(text, {
            voice,
            wake,
            ms: Date.now() - startedAt,
            ageMs: Date.now() - closedAt,
            prosody: result.audio?.prosody ?? null,
            durationMs: result.audio?.durationMs ?? null,
            heardBy: { engine: String(result.engine || ""), cloudTried: result.cloudTried ?? null },
            quality: {
              avgLogprob: result.avgLogprob ?? null,
              languageProbability: result.languageProbability ?? null,
              language: result.language ?? "",
            },
          });
        } else {
          this.options.onDiagnostic?.({
            stage: "dropped",
            detail: heard,
            ms: Date.now() - startedAt,
          });
        }
      } else if (result?.error) {
        this.noteCrashLoop(result);
        const detail = [transcriptionFaultLine(result), result.windowsSpeechSkipped]
          .filter(Boolean)
          .join(" ");
        this.options.onDiagnostic?.({
          stage: "dropped",
          detail: dropLine("stt-fault", detail),
          ms: Date.now() - startedAt,
        });
        this.reportOnce(detail);
      }
    } catch (error) {
      const message = String((error as Error)?.message || error);
      this.reportOnce(message);
    } finally {
      this.busy = false;
      // The segment is over — never leave capture latched. A recorder that is
      // already running belongs to the NEXT utterance, so its latch stands.
      if (!this.segmentOpen()) this.speaking = false;
      if (this.running) this.options.onStateChange?.("listening");
    }
  }
}
