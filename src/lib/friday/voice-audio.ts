/**
 * FRIDAY · real audio input layer.
 *
 * Everything the voice pipeline needs to know about the machine's actual audio
 * hardware, plus a real (signal based) voice-activity detector. Nothing here
 * guesses: microphone state comes from `enumerateDevices` + a live
 * `getUserMedia` track, and speech detection comes from the audio signal via an
 * AnalyserNode with an adaptive noise floor.
 *
 * There is exactly one gate instance for the whole app (`voiceGate`) so the
 * microphone is opened once and shared by every consumer. Capture stays in
 * this renderer graph. A second kernel capture path is not added.
 */

import { captureRate, captureRateChanged, type CaptureRates } from "./mic-session";
import { preferences } from "./preferences";
import { audioPlan } from "./voice-engine/audio-plan-live";
import { echoDiagnostics } from "./voice-engine/echo-live";
import { echoReferenceRunning } from "./voice-engine/interruption-controller";
import { streamRunning } from "./voice-engine/stream-session";
import { watchdogDecision, type CapturePath } from "./capture-watchdog";
import {
  captureCounters,
  captureStamp,
  cleanedLevel,
  markWorklet,
  MUTE_GRACE_MS,
  noteCaptureFrame,
  resetCaptureRing,
  setCaptureLatency,
  workletCapturing,
} from "./pcm-capture";
import { CAPTURE_BATCH_MS, configureFrontEnd, frontEndStats } from "./voice-engine/front-end-dsp";
import type { DiagnosticsRow, EarsStats } from "./voice-diagnostics-rows";
import {
  bluetoothNotice,
  reacquireDelay,
  silentStreamFault,
  type MicAccess,
  type SilentStreamKind,
} from "./mic-faults";
import { captureMayRetry } from "./voice-session";
import { classifyMicHold, relaxedCapture } from "./mic-truth";
import { WakeGuard } from "./wake-guard";

/** Process names from the existing meeting watch. Empty off Windows. */
let namedHolders: string[] = [];

export function noteMicHolders(names: readonly string[]): void {
  namedHolders = names
    .map((name) => String(name || "").trim())
    .filter(Boolean)
    .slice(0, 80);
}

export type MicState =
  | "available"
  | "permission-required"
  | "permission-denied"
  | "no-microphone"
  | "device-offline"
  | "device-error";

export interface AudioDeviceInfo {
  id: string;
  label: string;
  kind: "audioinput" | "audiooutput";
  isDefault: boolean;
}

export interface MicStatus {
  state: MicState;
  /** True only when a live audio track was actually obtained. */
  available: boolean;
  deviceId: string | null;
  deviceLabel: string | null;
  channels: number | null;
  sampleRate: number | null;
  inputs: AudioDeviceInfo[];
  outputs: AudioDeviceInfo[];
  reason: string | null;
}

export const EMPTY_MIC_STATUS: MicStatus = {
  state: "no-microphone",
  available: false,
  deviceId: null,
  deviceLabel: null,
  channels: null,
  sampleRate: null,
  inputs: [],
  outputs: [],
  reason: null,
};

const media = () => (typeof navigator !== "undefined" ? (navigator.mediaDevices ?? null) : null);

function classify(
  err: unknown,
  ownTracks = 0,
  holders: string[] = [],
): { state: MicState; reason: string } {
  const e = err as { name?: string; message?: string } | undefined;
  const name = e?.name ?? "";
  const message = e?.message ?? String(err ?? "unknown error");
  const hold = classifyMicHold({
    name,
    ownTracks,
    holders,
    exclusiveHint: name === "NotReadableError" || name === "TrackStartError",
  });
  if (hold.cause === "permission") return { state: "permission-denied", reason: hold.reason };
  if (hold.cause === "no-device") return { state: "no-microphone", reason: hold.reason };
  if (hold.cause === "own-capture" || hold.cause === "other-app" || hold.cause === "exclusive") {
    return { state: "device-offline", reason: `${hold.reason} ${hold.next}` };
  }
  if (!name) return { state: "device-error", reason: message };
  return { state: "device-error", reason: hold.reason || message };
}

/** The error names a permission refusal raises; trying another device or step cannot change the answer. */
function isPermissionError(name: string): boolean {
  return name === "NotAllowedError" || name === "PermissionDeniedError" || name === "SecurityError";
}

/** Real device list. Labels only appear once permission has been granted. */
export async function listAudioDevices(): Promise<{
  inputs: AudioDeviceInfo[];
  outputs: AudioDeviceInfo[];
  /** False when the list could not be read: an empty list then means "unknown", never "unplugged". */
  enumerated: boolean;
  /** False until the owner has allowed the microphone (labels stay blank before that). */
  permitted: boolean;
}> {
  const md = media();
  if (!md?.enumerateDevices) {
    return { inputs: [], outputs: [], enumerated: false, permitted: false };
  }
  let devices: MediaDeviceInfo[] = [];
  try {
    devices = await md.enumerateDevices();
  } catch {
    return { inputs: [], outputs: [], enumerated: false, permitted: false };
  }
  const permitted = devices.some((d) => d.kind === "audioinput" && Boolean(d.label));
  const map = (kind: "audioinput" | "audiooutput") =>
    devices
      .filter((d) => d.kind === kind)
      .map((d, index) => ({
        id: d.deviceId,
        label:
          d.label || (kind === "audioinput" ? `Microphone ${index + 1}` : `Speaker ${index + 1}`),
        kind,
        isDefault: d.deviceId === "default" || (index === 0 && d.deviceId !== "communications"),
      }));
  return { inputs: map("audioinput"), outputs: map("audiooutput"), enumerated: true, permitted };
}

/**
 * The honest microphone answer. Tries the preferred device, then falls back to
 * the Windows default input before reporting anything as unavailable.
 */
export async function probeMicrophone(
  preferredId?: string | null,
  existing?: MediaStream | null,
): Promise<MicStatus> {
  const live = existing?.getAudioTracks().find((track) => track.readyState === "live");
  if (live && existing) {
    const listed = await listAudioDevices();
    return finish(
      { ok: true, track: live, stream: existing, state: "available", reason: null },
      listed,
      false,
    );
  }
  const md = media();
  if (!md?.getUserMedia) {
    return {
      ...EMPTY_MIC_STATUS,
      state: "device-error",
      reason: "audio capture is unavailable in this runtime",
    };
  }

  const { inputs, outputs } = await listAudioDevices();
  if (!inputs.length) {
    // No device *and* no labels can also mean permission was never granted, so
    // still attempt a capture before declaring "no microphone".
    const attempted = await tryCapture(md, undefined);
    if (attempted.ok) return finish(attempted, await listAudioDevices());
    if (attempted.state === "permission-denied" || attempted.state === "permission-required")
      return {
        ...EMPTY_MIC_STATUS,
        inputs,
        outputs,
        state: attempted.state,
        reason: attempted.reason,
      };
    return {
      ...EMPTY_MIC_STATUS,
      inputs,
      outputs,
      state: "no-microphone",
      reason: attempted.reason,
    };
  }

  const order = [preferredId, "default", inputs[0]?.id].filter(
    (id, i, arr): id is string => Boolean(id) && arr.indexOf(id) === i,
  );
  let last: Awaited<ReturnType<typeof tryCapture>> | null = null;
  for (const id of order) {
    const attempt = await tryCapture(md, id);
    if (attempt.ok) return finish(attempt, { inputs, outputs });
    last = attempt;
    if (attempt.state === "permission-denied") break;
  }
  return {
    ...EMPTY_MIC_STATUS,
    inputs,
    outputs,
    state: last?.state ?? "device-error",
    reason: last?.reason ?? "the microphone could not be opened",
  };
}

type CaptureAttempt =
  | { ok: true; track: MediaStreamTrack; stream: MediaStream; state: MicState; reason: null }
  | { ok: false; state: MicState; reason: string };

async function tryCapture(md: MediaDevices, deviceId?: string): Promise<CaptureAttempt> {
  let last: unknown = null;
  for (let step = 0; step < 3; step += 1) {
    const plan = capturePlan(step, deviceId);
    if (!plan) break;
    try {
      const stream = await md.getUserMedia({ audio: plan.audio });
      const track = stream.getAudioTracks()[0];
      if (!track) {
        stream.getTracks().forEach((t) => t.stop());
        return { ok: false, state: "device-error", reason: "the device produced no audio track" };
      }
      return { ok: true, track, stream, state: "available", reason: null };
    } catch (err) {
      last = err;
      const name = (err as { name?: string }).name ?? "";
      if (!openMayRelax(name, step)) break;
    }
  }
  return { ok: false, ...classify(last, ownLiveTracks(), namedHolders) };
}

function ownLiveTracks(): number {
  const stream = voiceGate.micStream();
  return stream?.getAudioTracks().filter((track) => track.readyState === "live").length ?? 0;
}

function finish(
  attempt: Extract<CaptureAttempt, { ok: true }>,
  devices: { inputs: AudioDeviceInfo[]; outputs: AudioDeviceInfo[] },
  stop = true,
): MicStatus {
  const settings = attempt.track.getSettings?.() ?? {};
  const status: MicStatus = {
    state: "available",
    available: true,
    deviceId: settings.deviceId ?? null,
    deviceLabel: attempt.track.label || devices.inputs[0]?.label || "Default microphone",
    channels: (settings as { channelCount?: number }).channelCount ?? null,
    sampleRate: (settings as { sampleRate?: number }).sampleRate ?? null,
    inputs: devices.inputs,
    outputs: devices.outputs,
    reason: null,
  };
  if (stop) attempt.stream.getTracks().forEach((t) => t.stop());
  return status;
}

/**
 * Windows-friendly capture constraints. Echo cancellation, noise suppression
 * and AGC are handled by the platform audio stack — this is what keeps fans,
 * keyboards and FRIDAY's own speaker output out of the recogniser.
 */
/**
 * Level ticks are for the meter. Speech edges always publish, including while
 * the window is hidden, because VAD still has to end the utterance.
 * A hidden window does not publish level-only ticks.
 */
export function shouldPublishVad(input: {
  speechChanged: boolean;
  hidden: boolean;
  elapsedMs: number;
  levelDelta: number;
}): boolean {
  if (input.speechChanged) return true;
  if (input.hidden) return false;
  return input.elapsedMs >= 200 && input.levelDelta > 0.01;
}

/** Level ticks do not change this key, so a meter can paint them outside React. */
export function gateSpeechKey(snapshot: {
  running: boolean;
  speech: boolean;
  speakingGuard: boolean;
  noiseFloor: number;
}): string {
  return `${snapshot.running ? 1 : 0}|${snapshot.speech ? 1 : 0}|${snapshot.speakingGuard ? 1 : 0}|${snapshot.noiseFloor.toFixed(3)}`;
}

/**
 * The browser noise filter to ask for: the owner's pick (Settings > Voice) or, on Auto, the plan for this PC
 * (`voice-engine/audio-plan.ts`). Until this PC has been read it is the stored switch, which is how the microphone has
 * always been opened.
 */
export function noiseSuppressionWanted(): boolean {
  try {
    return audioPlan.frontEnd().browserNoise;
  } catch {
    return true;
  }
}

/** The browser echo control to ask for: on, unless the owner switched echo control off. */
export function echoCancellationWanted(): boolean {
  try {
    return audioPlan.frontEnd().browserEcho;
  } catch {
    return true;
  }
}

/**
 * The echo cancellation mode the first (strict) open asks for: `"all"` (Chromium 141 and later cancel every sound the PC
 * plays, not only the remote side of a call; this app's Electron 45 carries Chromium 156) when echo control is wanted,
 * else `false`. The relaxed steps ask for plain `true`, so a browser that rejects the word still gets echo control. The
 * DOM typings only know a boolean here, so the one cast is in `audioConstraints`.
 */
export type EchoAsk = "all" | false;

export function echoCancellationAsk(): EchoAsk {
  return echoCancellationWanted() ? "all" : false;
}

/** Whether a failed open on this step may be tried again on the next, more relaxed one (a browser that rejects the word `"all"` throws a TypeError on step 0 only). */
export function openMayRelax(errorName: string, step: number): boolean {
  return (
    errorName === "NotReadableError" ||
    errorName === "TrackStartError" ||
    errorName === "OverconstrainedError" ||
    (step === 0 && errorName === "TypeError")
  );
}

/** The owner's listening front-end choices (Settings > Voice), always the sanitized stored shape. */
function earsPrefs() {
  return preferences.getSnapshot().voice.ears;
}

let appliedEars = "";
let earsWatching = false;

/** Hand the stored hpf, agc and clipWarn to the front end. A no-op when nothing changed since the last call. */
export function applyEarsToFrontEnd(): void {
  const { hpf, agc, clipWarn } = earsPrefs();
  const key = `${hpf}|${agc}|${clipWarn}`;
  if (key === appliedEars) return;
  appliedEars = key;
  configureFrontEnd({ hpf, agc, clipWarn });
}

/** Apply at capture start and again on every later change of the stored setting. */
function watchEars(): void {
  applyEarsToFrontEnd();
  if (earsWatching) return;
  earsWatching = true;
  preferences.subscribe(applyEarsToFrontEnd);
}

let streamVad: "silero" | "energy" | null = null;

/** The voice gate engine the stream ear reported on its last open; anything else reads as not measured. */
export function noteStreamVad(engine: unknown): void {
  streamVad = engine === "silero" || engine === "energy" ? engine : null;
}

let streamDenoise: NonNullable<EarsStats["denoise"]> | null = null;

/** The clean-up copy the stream ear reported on its last open; anything that is not a named engine reads as not measured. */
export function noteStreamDenoise(report: unknown): void {
  const r =
    report && typeof report === "object"
      ? (report as {
          engine?: unknown;
          active?: unknown;
          rtf?: unknown;
          latencyMs?: unknown;
          reason?: unknown;
        })
      : null;
  const engine = typeof r?.engine === "string" ? r.engine.slice(0, 32) : "";
  if (!r || !engine) {
    streamDenoise = null;
    return;
  }
  try {
    audioPlan.noteCleanup(r);
  } catch {
    /* the plan is advice */
  }
  const num = (v: unknown): number | null =>
    typeof v === "number" && Number.isFinite(v) ? v : null;
  const reason = typeof r.reason === "string" ? r.reason.slice(0, 120) : "";
  streamDenoise = {
    engine,
    keepRatio: null,
    active: r.active === true,
    rtf: num(r.rtf),
    latencyMs: num(r.latencyMs),
    ...(reason ? { reason } : {}),
  };
}

let earsTurn: NonNullable<EarsStats["turn"]> | null = null;
let earsScene: NonNullable<EarsStats["scene"]> | null = null;

/**
 * What the stream turn path has counted so far, from the conductor's turn tracker: the early endpoints and how many
 * the owner spoke past, the speech length at the last end, and the newest room tag. Counts and a tag only.
 */
export function noteEarsTurn(report: {
  lastEndMs: number | null;
  eager: number;
  resumed: number;
  scene?: { kind: "speech" | "music" | "tv" | "noise"; score: number } | null;
}): void {
  const count = (v: number): number => (Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);
  earsTurn = {
    lastEndMs:
      typeof report.lastEndMs === "number" && Number.isFinite(report.lastEndMs)
        ? report.lastEndMs
        : null,
    eager: count(report.eager),
    resumed: count(report.resumed),
  };
  earsScene =
    report.scene && Number.isFinite(report.scene.score)
      ? { kind: report.scene.kind, score: report.scene.score }
      : earsScene;
}

/** What the Doctor and Settings can show as measured: the live front end while the microphone runs, the last stream gate. */
export function earsStatsNow(): EarsStats | null {
  const live = workletCapturing();
  // Only while the barge-in ladder is on: whether it has an echo-clean voice signal to act on (see BargeLadder).
  const bargeSource = preferences.getSnapshot().voice.interruptGate.ladder === true;
  if (!live && !streamVad && !streamDenoise && !earsTurn && !earsScene && !bargeSource) return null;
  const fe = frontEndStats();
  return {
    ...(bargeSource
      ? {
          bargeSource: {
            streaming: streamRunning(),
            echoReference: echoReferenceRunning(echoDiagnostics()),
          },
        }
      : {}),
    ...(earsTurn ? { turn: earsTurn } : {}),
    ...(earsScene ? { scene: earsScene } : {}),
    ...(streamVad ? { vad: { engine: streamVad, p: null, speechMs: null } } : {}),
    ...(streamDenoise ? { denoise: streamDenoise } : {}),
    ...(live
      ? {
          frontEnd: {
            clipRate: fe.clipRate,
            peakDbfs: fe.peakDbfs,
            rmsDbfs: fe.rmsDbfs,
            agcGainDb: fe.agcGainDb,
            hpf: fe.hpf,
            decimator: fe.decimator,
          },
        }
      : {}),
  };
}

export const readEarsStats = async (): Promise<EarsStats | null> => earsStatsNow();

/**
 * One step of opening the microphone: strict constraints first, then the relaxed ones. The owner's echo, noise and
 * gain choices apply to every step that names processing; the bare last step asks the browser for nothing.
 */
export function capturePlan(
  step: number,
  deviceId?: string | null,
  noiseSuppression: boolean = noiseSuppressionWanted(),
): { deviceId?: string; audio: true | MediaTrackConstraints } | null {
  const id = deviceId ?? undefined;
  if (step === 0) {
    watchEars();
    return {
      ...(id && id !== "default" ? { deviceId: id } : {}),
      audio: audioConstraints(id, noiseSuppression),
    };
  }
  // The fallback steps keep the owner's echo, noise and gain choices; they only drop the exact device and the rate.
  return relaxedCapture(step, id, {
    echoCancellation: echoCancellationWanted(),
    noiseSuppression,
    autoGainControl: earsPrefs().agc === "browser",
  });
}

export function audioConstraints(
  deviceId?: string,
  noiseSuppression: boolean = noiseSuppressionWanted(),
): MediaTrackConstraints {
  return {
    ...(deviceId && deviceId !== "default" ? { deviceId: { exact: deviceId } } : {}),
    // The strict open asks for the whole-PC mode ("all"); the relaxed steps in `capturePlan` ask for plain `true`.
    echoCancellation: echoCancellationAsk() as unknown as boolean,
    noiseSuppression,
    // "browser" keeps the browser's own gain control; "own" and "off" leave the level to FRIDAY's front end.
    autoGainControl: earsPrefs().agc === "browser",
    channelCount: 1,
    sampleRate: captureRate(),
  };
}

/** The three processing flags a live track reports through `getSettings()`; `null` is "the browser did not say". */
export type TrackProcessing = {
  /** True for `true`, `"all"` and `"remote-only"`: the browser cancels echo in some mode. */
  echoCancellation: boolean | null;
  noiseSuppression: boolean | null;
  autoGainControl: boolean | null;
  /** The mode word the track reported (Chromium 141 and later answer `"all"` or `"remote-only"`); absent when it reported a boolean or nothing. */
  echoMode?: "all" | "remote-only";
};

const flag = (value: unknown): boolean | null =>
  typeof value === "boolean" ? value : value === "all" || value === "remote-only" ? true : null;

const echoModeOf = (value: unknown): "all" | "remote-only" | undefined =>
  value === "all" || value === "remote-only" ? value : undefined;

/** What the browser really applied to a track, or null when there is no track settings object at all. */
export function trackProcessing(settings: object | null | undefined): TrackProcessing | null {
  if (!settings) return null;
  const got = settings as Partial<Record<keyof TrackProcessing, unknown>>;
  const echoMode = echoModeOf(got.echoCancellation);
  return {
    echoCancellation: flag(got.echoCancellation),
    noiseSuppression: flag(got.noiseSuppression),
    autoGainControl: flag(got.autoGainControl),
    ...(echoMode ? { echoMode } : {}),
  };
}

/**
 * The diagnostics rows for the live track: what the capture asked for, next to what the track reports. A flag the
 * track dropped (asked on, live off) is marked bad, because a Bluetooth headset or a driver can refuse it and then
 * the browser's own echo defence is not there. A missing report is "not reported", never a guess.
 */
export function trackProcessingRows(
  live: TrackProcessing | null,
  asked: {
    echoCancellation: boolean;
    noiseSuppression: boolean;
    autoGainControl: boolean;
    /** The echo mode word the strict open asked for (`"all"`); with none the echo row says on or off as before. */
    echoAsk?: EchoAsk;
    /** The owner picked the PC's own playback as the echo reference (the `pc` or `both` pick, or its switch). */
    pcReference?: boolean;
  },
): DiagnosticsRow[] {
  const names: Array<[Exclude<keyof TrackProcessing, "echoMode">, string]> = [
    ["echoCancellation", "microphone echo cancellation"],
    ["noiseSuppression", "microphone noise suppression"],
    ["autoGainControl", "microphone auto gain"],
  ];
  const rows = names.map(([key, label]) => {
    const wanted = asked[key];
    const askedWord =
      key === "echoCancellation" && asked.echoAsk === "all" ? "all" : wanted ? "on" : "off";
    const side = `${askedWord} · live `;
    const got = live ? live[key] : undefined;
    const liveWord =
      key === "echoCancellation" && live?.echoMode ? live.echoMode : got ? "on" : "off";
    const text = !live ? "no live microphone" : got === null ? "not reported" : liveWord;
    // Asked for the whole-PC mode and only plain cancellation came back: say so, it is not the same protection.
    const plainOnly =
      key === "echoCancellation" && askedWord === "all" && live && got === true && !live.echoMode;
    return {
      label: `${label} (asked · live track)`,
      value: `${side}${text}${plainOnly ? " (this browser did not report the whole-PC mode, so plain echo cancellation is what is known)" : ""}`,
      ...(live && got === false && wanted ? { bad: true } : {}),
    };
  });
  if (asked.pcReference) {
    // The PC's own playback as the reference is Chromium's `"all"` mode (there is no separate capture path): it counts only when the track says so.
    const accepted = live?.echoMode === "all";
    rows.splice(1, 0, {
      label: "PC playback as echo reference (asked · live track)",
      value: !live
        ? "asked · no live microphone"
        : accepted
          ? "asked · live all"
          : "asked · not accepted by this browser (the track did not report the all mode)",
      ...(live && !accepted ? { bad: true } : {}),
    });
  }
  return rows;
}

/* ----------------------------------------------------------------- the VAD */

export interface VadSnapshot {
  /** Live input level, 0..1 (RMS). */
  level: number;
  /** Adaptive noise floor learned from the room, 0..1. */
  noiseFloor: number;
  /** True while the signal is convincingly above the room noise. */
  speech: boolean;
  /** ms of audio since the last frame classified as speech, or null if never. */
  sinceSpeech: number | null;
  /** When the audio of this judgement was heard (`performance.now()` clock); a busy page reads it later. */
  heardAt?: number;
  running: boolean;
  /** True while TTS is playing — VAD uses a higher bar so echo is not speech. */
  speakingGuard: boolean;
  /** Software gain applied when the hardware floor stays too low. */
  softwareGain?: number;
  quietNotice?: string;
}

/**
 * One VAD step. Steady noise lifts the floor and is rejected. A voice is a
 * short run of frames above that floor. While FRIDAY is speaking the bar is
 * higher so echo is not a barge-in, and a close talker still clears it.
 */
function voiceDot(left: number[], right: number[]): number | null {
  if (left.length === 0 || left.length !== right.length) return null;
  let dot = 0;
  let leftSq = 0;
  let rightSq = 0;
  for (let index = 0; index < left.length; index += 1) {
    const x = left[index] ?? 0;
    const y = right[index] ?? 0;
    dot += x * y;
    leftSq += x * x;
    rightSq += y * y;
  }
  if (leftSq === 0 || rightSq === 0) return null;
  return dot / Math.sqrt(leftSq * rightSq);
}

/**
 * While FRIDAY is speaking, a frame that matches the playback is her own voice
 * and is dropped. A different frame can still barge in.
 */
export function suppressSelfVoice(input: {
  mic: number[];
  playback: number[];
  speaking: boolean;
}): { keep: boolean; reason: "quiet" | "self-voice" | "owner" } {
  if (!input.speaking) return { keep: true, reason: "quiet" };
  const sim = voiceDot(input.mic, input.playback);
  if (sim != null && sim >= 0.9) return { keep: false, reason: "self-voice" };
  return { keep: true, reason: "owner" };
}

/** What the VAD remembers between frames, in milliseconds: how long speech has gone on, and how long it has been over. */
export type VadMemory = {
  speechMs: number;
  sinceSpeechMs: number;
  /** A run went past the cap: the floor keeps learning it until the level falls below the floor. */
  absorbing?: boolean;
  /** The loudness of his voice in this run, slowly forgotten, and how long the sound has stayed far below it. */
  top?: number;
  underMs?: number;
  underSoundMs?: number;
  /** The level without its single loud moments. */
  even?: number;
  /** The bar over what goes on behind him (a television), found when he stopped, and how long it still holds. */
  behind?: number;
  behindMs?: number;
  behindAge?: number;
  stillMs?: number;
};

/**
 * Somebody behind him (a television, another room) holds the line open after his last word: it is speech too, so the
 * silence that ends his turn never came and she did not answer at all. Sound that stays this far below his own voice
 * for this long is not him. His own soft last syllable is over sooner, and a quiet room falls to its floor.
 */
const BEHIND_RATIO = 0.25;
const BEHIND_MS = 600;
/** ... and at least this share of it has to be sound, not the silence of his own pause. */
const BEHIND_SOUND_SHARE = 0.5;
/**
 * The bar over it stands higher than that: its loud syllables rise over its own level, and every one of them became a
 * clip of half a second, a few made-up words and a turn nobody took. He is heard over it, three times as soft as well.
 */
const BEHIND_BAR = 0.4;
/** The bar stays while the background goes on under it, and this long after; after a minute it is found anew. */
const BEHIND_HOLD_MS = 12_000;
const BEHIND_MOST_MS = 60_000;
const BEHIND_GONE_MS = 1_000;
/** His voice of a while ago counts half after this long, so a run that grows quiet slowly stays his. */
const TOP_HALF_MS = 3_000;
/** A knock on the desk is loud and over: a sound counts half towards his loudness after this long. */
const TOP_RISE_MS = 80;
/** A silence this long is the end of what he said: the next sound is measured by itself. */
const SAME_TURN_MS = 1_500;

/** A capture worklet that has posted no frame by now is treated as silent. */
export const WORKLET_LIVENESS_MS = 1000;

/**
 * The analyser is read at most this often (about 83 times a second). Its 2048-sample window is about 43 ms at 48 kHz,
 * so reading it on every frame of a 144 or 240 Hz panel re-reads the same samples three to five times over. A 60 or
 * 75 Hz display still reads on every frame, as before. A fixed floor for the ear only: voice never waits on the
 * decorative frame caps or the unfocused ceiling.
 */
export const ANALYSER_MIN_GAP_MS = 12;

/** Whether the analyser loop reads this frame: the first frame always, then once ANALYSER_MIN_GAP_MS has passed. */
export function analyserReadDue(lastReadAt: number, now: number): boolean {
  return !(lastReadAt > 0) || now - lastReadAt >= ANALYSER_MIN_GAP_MS || now < lastReadAt;
}

/** The dictation is told about this often (in audio time) that more was judged. */
export const VAD_TICK_MS = 80;
/** One analyser read hears about this much sound (its 1024 samples at 48 kHz), however long ago the last read was. */
const ANALYSER_HEARD_MS = 22;
/** The unit the detector counts voice in: one read of a 60 Hz display, which the bars were tuned on. */
const VAD_UNIT_MS = 1000 / 60;
/** The voice counts on for about 100 ms after the last loud moment (the count falls twice as fast as it rises). */
const VAD_HANG_UNITS = 12;
/**
 * How fast the count falls between two loud moments: twice as fast as it rises, but slower than it rises while she
 * speaks. A word is made of syllables of 80 to 140 ms with a stop between them: at the usual pace "ruko", "stop" and
 * even "bas, chup ho jao" never reached the bar over her voice, and she talked on.
 */
const VAD_FALL = 2;
/**
 * The bar over her voice. Her own sound out of the loudspeaker, with no echo control at all, reads 0.01 to 0.035 at the
 * microphone and a man at a desk 0.05 to 0.15, so it stands between the two: shorter words count now, soft ones do not.
 */
const GUARDED_MIN_ABS = 0.026;
const VAD_FALL_GUARDED = 0.6;
/** While he speaks over her the room is learned this much slower: his own first word raised the bar over the second. */
const GUARDED_LOUD_LEARN = 0.2;
/** The worklet judges its own frames. With none for this long the analyser loop judges, so a dead worklet is not deaf. */
const WORKLET_QUIET_MS = 250;

/** The floor does not climb while speech is on, or for this long after it. */
export const VAD_FLOOR_HOLD_MS = 500;
/** A room floor below this is quiet hardware (the level the capture reads in a silent room). */
export const QUIET_FLOOR = 0.003;
/** The absolute speech bar on quiet hardware (about -49 dBFS), in place of 0.006 (about -44 dBFS). */
export const QUIET_MIN_ABS = 0.0035;
/** Unbroken "speech" this long is a fan or a TV, not a person: the floor may learn it again. */
export const VAD_SPEECH_CAP_MS = 15_000;

export function advanceVad(input: {
  level: number;
  noiseFloor: number;
  /** Voice heard in a row, counted in 60 Hz reads (`VAD_UNIT_MS`) but fed by time: a 20 ms frame adds 1.2. */
  voiceFrames: number;
  speakingGuard: boolean;
  ducked: boolean;
  /**
   * The echo fallback policy (`echoPosture`): 1 is the usual bar while she speaks, 1.35 a little higher, 1.8 only a
   * close, loud voice. Ignored when she is not speaking.
   */
  guardBoost?: number;
  /** Milliseconds since the previous frame (default one 60 Hz frame). */
  dtMs?: number;
  /** Milliseconds of sound this level was measured on; a page that skipped frames has not heard the time between. */
  heardMs?: number;
  memory?: VadMemory;
}): {
  noiseFloor: number;
  voiceFrames: number;
  speech: boolean;
  threshold: number;
  suggestGain: number;
  quietHardware: boolean;
  memory: VadMemory;
  /** Set on the one read that found him gone behind a background: he stopped this many milliseconds ago. */
  endedMsAgo?: number;
} {
  const dtMs = Math.min(Math.max(input.dtMs ?? 1000 / 60, 0), 250);
  const was = input.memory ?? { speechMs: 0, sinceSpeechMs: Number.POSITIVE_INFINITY };
  const boost = input.speakingGuard ? Math.min(3, Math.max(1, input.guardBoost ?? 1)) : 1;
  // A spoken "stop" has 140 ms of loud sound, "ruko" 160: over her voice that has to be enough. A higher bar asks for a
  // louder voice more than for a longer one.
  const baseFrames = input.speakingGuard ? 6 : 3;
  const neededFrames = boost > 1 ? Math.round(baseFrames * (1 + (boost - 1) / 3)) : baseFrames;
  // The floor is the room, not the voice: while speech is on (and for a moment after) it may only fall, never
  // rise, or steady speech would pull the floor up to its own level and drop out mid-sentence. After the cap the
  // run is treated as the room (a fan, a TV) and may be learned again.
  // Time, not reads: a 240 Hz display, a 60 Hz one and the 20 ms audio frames all need the same length of voice. The
  // small slack takes the jitter of a frame that came a moment early.
  const credit = Math.min(dtMs, input.heardMs ?? ANALYSER_HEARD_MS) / VAD_UNIT_MS;
  const needed = neededFrames * 0.96;
  const speaking = input.voiceFrames >= needed || was.speechMs > 0;
  const absorbing = was.absorbing === true || (speaking && was.speechMs >= VAD_SPEECH_CAP_MS);
  const frozen =
    !absorbing &&
    ((speaking && was.speechMs < VAD_SPEECH_CAP_MS) || was.sinceSpeechMs < VAD_FLOOR_HOLD_MS);
  const floor =
    input.noiseFloor === 0
      ? input.level
      : input.level > input.noiseFloor
        ? frozen
          ? input.noiseFloor
          : input.level +
            (input.noiseFloor - input.level) *
              0.995 **
                (input.speakingGuard && input.voiceFrames > 0
                  ? credit * GUARDED_LOUD_LEARN
                  : credit)
        : input.level + (input.noiseFloor - input.level) * 0.9 ** credit;
  const floorMul = input.speakingGuard ? 4.2 * boost : 2.4;
  const extra = input.speakingGuard ? 0.024 * boost : floor < 0.01 ? 0 : 0.006;
  // A quiet microphone (a room floor under 0.003, as many laptop arrays read after the 48 to 16 kHz resample) gets a
  // lower absolute bar, so a soft voice a little over its room is heard instead of cut at 0.006; the relative bar
  // (2.4 times the floor, three frames in a row) still keeps its room out. While she speaks the echo guard is unchanged.
  const quietRoom = input.noiseFloor > 0 && floor > 0 && floor < QUIET_FLOOR;
  const minAbs = input.speakingGuard ? GUARDED_MIN_ABS * boost : quietRoom ? QUIET_MIN_ABS : 0.006;
  const bare = Math.max(floor * floorMul, floor + extra, minAbs);
  // The television is off (its own gaps are shorter): the bar goes with it, and a soft voice counts again.
  // While she speaks nothing is learned of it: her bar is higher, so a television under it looked like silence, and it
  // was a voice again the moment she had answered.
  const hers = input.speakingGuard;
  const stillMs = hers
    ? (was.stillMs ?? 0)
    : was.behindMs && input.level <= bare
      ? (was.stillMs ?? 0) + dtMs
      : 0;
  const behindAge = (was.behindAge ?? 0) + dtMs;
  const goesOn =
    Boolean(was.behindMs) &&
    behindAge < BEHIND_MOST_MS &&
    input.level > bare &&
    input.level <= (was.behind ?? 0);
  const behindMs =
    stillMs >= BEHIND_GONE_MS
      ? 0
      : goesOn
        ? BEHIND_HOLD_MS
        : Math.max(0, (was.behindMs ?? 0) - (hers ? 0 : dtMs));
  const behind = behindMs > 0 ? (was.behind ?? 0) : 0;
  const threshold = Math.max(bare, behind);
  const loud = !input.ducked && input.level > threshold;
  // How far below his own voice the sound is, and for how long. A loud moment of the television takes a little back.
  // The gaps between the words of a television do not end the run they stand in: his loudness is known over them.
  const sameTurn = was.speechMs > 0 || was.sinceSpeechMs < SAME_TURN_MS;
  const kept = (sameTurn ? (was.top ?? 0) : 0) * 0.5 ** (dtMs / TOP_HALF_MS);
  const top =
    input.level > kept ? input.level + (kept - input.level) * 0.5 ** (dtMs / TOP_RISE_MS) : kept;
  const even =
    sameTurn && was.even !== undefined
      ? input.level + (was.even - input.level) * 0.5 ** (dtMs / TOP_RISE_MS)
      : input.level;
  const under = even < top * BEHIND_RATIO;
  const underMs = sameTurn ? Math.max(0, (was.underMs ?? 0) + (under ? dtMs : -2 * dtMs)) : 0;
  // Silence is under him as well: only sound that would have counted as speech says that somebody else goes on.
  const soundMs = underMs > 0 ? (was.underSoundMs ?? 0) + (under && loud ? dtMs : 0) : 0;
  if (
    speaking &&
    !input.speakingGuard &&
    underMs >= BEHIND_MS &&
    soundMs >= BEHIND_MS * BEHIND_SOUND_SHARE
  )
    return {
      noiseFloor: floor,
      voiceFrames: 0,
      speech: false,
      threshold,
      suggestGain: 1,
      quietHardware: false,
      memory: {
        speechMs: 0,
        sinceSpeechMs: BEHIND_MS,
        behind: top * BEHIND_BAR,
        behindMs: BEHIND_HOLD_MS,
      },
      endedMsAgo: underMs,
    };
  // The count stops a little above the bar: without a ceiling a ten second sentence had to be "unheard" for seconds
  // before the quiet after it counted, and the answer came late by as much.
  const voiceFrames = loud
    ? Math.min(neededFrames + VAD_HANG_UNITS, input.voiceFrames + credit)
    : Math.max(0, input.voiceFrames - (input.speakingGuard ? VAD_FALL_GUARDED : VAD_FALL) * credit);
  const quietHardware = floor > 0 && floor < QUIET_FLOOR && !loud;
  const speech = voiceFrames >= needed;
  const stillAbsorbing = absorbing && !(input.noiseFloor !== 0 && input.level <= input.noiseFloor);
  const memory: VadMemory = speech
    ? {
        speechMs: was.speechMs + dtMs,
        sinceSpeechMs: 0,
        absorbing: stillAbsorbing,
        top,
        underMs,
        even,
        underSoundMs: soundMs,
        ...(behind ? { behind, behindMs, behindAge, stillMs } : {}),
      }
    : {
        speechMs: 0,
        sinceSpeechMs: Math.min(was.sinceSpeechMs + dtMs, VAD_FLOOR_HOLD_MS * 4),
        absorbing: stillAbsorbing,
        ...(sameTurn ? { top, underMs, underSoundMs: soundMs, even } : {}),
        ...(behind ? { behind, behindMs, behindAge, stillMs } : {}),
      };
  return {
    noiseFloor: floor,
    voiceFrames,
    speech,
    memory,
    threshold,
    suggestGain: quietHardware ? 2 : 1,
    quietHardware,
  };
}

/** This much sound over the room but under the speech bar is somebody whom a low microphone level hides. */
const SOFT_VOICE_MS = 400;

/** One notice when the input stays under a usable floor and no speech arrives. */
export function quietInputPlan(input: {
  floor: number;
  segments: number;
  quietMs: number;
  told: boolean;
  /**
   * Milliseconds of sound that rose over the room and still stayed under the speech bar. A room where nobody has said
   * anything is only quiet: no level is too low before something was too soft to be heard.
   */
  softMs?: number;
}): { gain: number; tellOwner: boolean; line: string } {
  const quiet =
    input.floor > 0 &&
    input.floor < 0.003 &&
    input.segments === 0 &&
    input.quietMs >= 8000 &&
    (input.softMs ?? Number.POSITIVE_INFINITY) >= SOFT_VOICE_MS;
  if (!quiet || input.told) return { gain: 1, tellOwner: false, line: "" };
  return {
    gain: 2,
    tellOwner: true,
    line: "The microphone level is very low. Raise the Windows input level.",
  };
}

/** The input is digital silence below this RMS (about a third of one 16-bit step): a real room never sits there. */
const DIGITAL_ZERO = 1e-5;
/** A live, running track that delivers only digital silence this long, with nobody speaking, sends no sound. */
export const SILENT_STREAM_MS = 2500;

/** True when one analyser read is digital silence: no RMS and no peak. */
export function isDigitalSilence(level: number, peak: number): boolean {
  return level < DIGITAL_ZERO && peak < DIGITAL_ZERO;
}

/**
 * Whether a microphone that is open has stopped delivering sound. A track that stays muted past the grace is "muted";
 * a live, running, enabled track that has delivered only digital silence for `SILENT_STREAM_MS` while FRIDAY is not
 * speaking (her own echo control can null the input then) is "silent", but only when it has never delivered a sound
 * since this open: a noise-gated or noise-removing input sends exact zeros between words by design, and that is a
 * healthy microphone. Anything else, including a quiet but non-zero input, is "": that case belongs to the
 * quiet-microphone path. The result only names a fault; nothing is reopened.
 */
export function silentStreamPlan(input: {
  /** How long the input has been digital silence (0 when it is not now). */
  zeroMs: number;
  /** How long the track has reported muted (0 when it is not). */
  mutedMs: number;
  /** True once this open has delivered any non-zero sound: a gate that zeroes the pauses is then not a fault. */
  heardSound: boolean;
  live: boolean;
  /** `track.enabled`; a track the owner's own switch disabled is not a fault. */
  enabled: boolean;
  /** The audio context runs: a suspended one reads zeros by itself. */
  running: boolean;
  speakingGuard: boolean;
}): SilentStreamKind | "" {
  if (!input.live || !input.running || !input.enabled) return "";
  if (input.mutedMs >= MUTE_GRACE_MS) return "muted";
  if (!input.speakingGuard && !input.heardSound && input.zeroMs >= SILENT_STREAM_MS)
    return "silent";
  return "";
}

/** The quiet-microphone gain reaches the audio the ear hears: scaled in place and held inside the legal range. */
export function applyInputGain(frame: Float32Array, gain: number): Float32Array {
  if (!(gain > 1)) return frame;
  for (let i = 0; i < frame.length; i += 1) {
    const v = (frame[i] ?? 0) * gain;
    frame[i] = v > 1 ? 1 : v < -1 ? -1 : v;
  }
  return frame;
}

/** The floor that ends the quiet notice, a little above the 0.003 that starts it, so a borderline room does not flap. */
export const QUIET_RECOVER_FLOOR = 0.006;
export const QUIET_RECOVER_MS = 3000;

/** True once the floor has stayed above the recovery level long enough that the quiet notice and the gain end. */
export function quietRecovered(input: {
  floor: number;
  aboveMs: number;
  active: boolean;
}): boolean {
  return input.active && input.floor >= QUIET_RECOVER_FLOOR && input.aboveMs >= QUIET_RECOVER_MS;
}

const SILENT: VadSnapshot = {
  level: 0,
  noiseFloor: 0,
  speech: false,
  sinceSpeech: null,
  running: false,
  speakingGuard: false,
};

/**
 * What a change of the audio context's state asks for. A suspended (or Safari "interrupted") context resumes; a closed
 * one is rebuilt from the holders, because nothing can be heard through it; a running one needs nothing.
 */
export function contextHealAction(state: string): "resume" | "reopen" | "none" {
  if (state === "suspended" || state === "interrupted") return "resume";
  if (state === "closed") return "reopen";
  return "none";
}

/**
 * Adaptive energy VAD. It learns the room's noise floor continuously while no
 * speech is present, and only reports speech when the signal clears the floor
 * by a margin for about 50 ms in a row (time, not display frames). Steady noise (fan, AC, traffic)
 * raises the floor and is therefore rejected; a voice is transient and clears it.
 */
export class VoiceGate {
  private ctx: AudioContext | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private analyser: AnalyserNode | null = null;
  private stream: MediaStream | null = null;
  private raf = 0;
  private buffer: Float32Array = new Float32Array(0);
  private snapshot: VadSnapshot = SILENT;
  private listeners = new Set<(s: VadSnapshot) => void>();
  private voiceFrames = 0;
  private vadMemory: VadMemory | undefined;
  private lastVadAt = 0;
  private lastAnalyserAt = 0;
  private lastSpeechAt = 0;
  /** The same moment on the audio clock (`performance.now()` of the frame), for the quiet since. */
  private lastSpeechMono = 0;
  /** When the worklet last delivered a frame (0 = never in this open). */
  private workletAt = 0;
  private tickListeners = new Set<(s: VadSnapshot) => void>();
  private tickMs = 0;
  /** Hard mute — leftover API. Auto Mode uses speakingGuard during TTS instead. */
  private ducked = false;
  /**
   * Raised VAD bar while FRIDAY's TTS is in the room. Full duck would block
   * barge-in; an unguarded live VAD treats speaker echo as the owner talking.
   */
  private speakingGuard = false;
  /**
   * The hands-free gates (cooldown, speech-before-wake, her own voice, TV and room noise). It reads every VAD frame
   * from this one loop; the conductor asks it before accepting a wake and calls `forceAsleep` on Mute, pause and
   * Stop everything. It never opens or closes the microphone.
   */
  readonly wake = new WakeGuard();
  /** Everyone currently relying on this one microphone stream. */
  private holders = new Set<string>();
  /** The device the live stream was opened with, so it can be reopened. */
  private deviceId: string | null = null;
  private lastFailure: { state: MicState; reason: string } | null = null;
  private reopening = false;
  /**
   * The one open in flight, with the generation it started under. A second start joins it while it is current, so
   * two getUserMedia calls never race for the device; one that a stop or teardown made stale is waited for, never joined.
   */
  private opening: { run: Promise<boolean>; generation: number } | null = null;
  /** Raised by every teardown: an open that finishes after one is stale and lets its stream go. */
  private generation = 0;
  private openedRates: CaptureRates = { ctx: null, track: null };
  private lastRateCheck = 0;
  private rateTimer: ReturnType<typeof setTimeout> | null = null;
  private deviceWatch: (() => void) | null = null;
  /** Last time UI subscribers were notified (speech edges always emit). */
  private lastEmitAt = 0;
  /** Last five capture failures. No audio and no transcript. */
  private captureErrors: string[] = [];
  private worklet: AudioWorkletNode | null = null;
  private workletWatch: ReturnType<typeof setTimeout> | null = null;
  private softwareGain = 1;
  private quietSince = 0;
  private quietTold = false;
  private quietLine = "";
  /** Sound over the room and under the speech bar since the microphone opened (`quietInputPlan`). */
  private softMs = 0;
  /** The Bluetooth call-profile warning for the open microphone, and the label it was already told for. */
  private btLine = "";
  private btTold = "";
  /** The capture watchdog (capture-watchdog.ts): frames seen, rebuilds done, and whether the worklet was given up. */
  private workletOff = false;
  private processorErrors = 0;
  private rebuilds = 0;
  private fellBack = false;
  private frameCount = 0;
  private frameAt = 0;
  private flowingSince = 0;
  private lastWatchdog = 0;
  private stallReport = "";
  /** When the input first read as digital silence in this run, and when the track last reported muted (0 = not now). */
  private zeroSince = 0;
  private mutedAt = 0;
  /** True once this open has delivered a non-zero frame (a noise gate's later zeros are then healthy, not a fault). */
  private heardSound = false;
  /** When the floor first stood above the quiet-recovery level (0 = it does not). */
  private loudSince = 0;
  /** Loop frames since the open, and how many in a row had exactly the same level: the Doctor's stuck-track counters. */
  private loopFrames = 0;
  private sameRun = 0;
  private lastLevel = -1;
  /** A microphone that is open but delivers no sound: its kind, the view shown, and whether Windows was asked yet. */
  private liveFault: { kind: SilentStreamKind; state: MicState; reason: string } | null = null;
  private faultAsked = false;
  private accessProbe: (() => Promise<MicAccess | string | null | undefined>) | null = null;
  /** The track whose mute and unmute are watched, so the listeners come off with the graph. */
  private watched: MediaStreamTrack | null = null;
  /** The reopen loop ran out of tries with a holder still waiting; cleared by the next open or a stop. */
  private gaveUp = false;
  private openedAt = 0;
  /** The saved microphone could not open and another input did: the choice is kept, and the owner is told. */
  private usedFallback = false;

  /**
   * The single live microphone stream. Dictation and any other consumer share
   * it instead of opening a second capture, which on Windows would fight the
   * first one for the device and stall input.
   */
  contextState(): string {
    return this.ctx?.state || "missing";
  }

  quietNotice(): string {
    return this.quietLine;
  }

  /** Non-empty while the open microphone is a Bluetooth headset in its call profile. */
  bluetoothNotice(): string {
    return this.btLine;
  }

  /** What the capture watchdog did: the path in use, how often the graph was rebuilt, and the report when it gave up. */
  captureHealth(): {
    path: CapturePath;
    rebuilds: number;
    fellBack: boolean;
    processorErrors: number;
    report: string;
  } {
    return {
      path: this.workletOff || !this.worklet ? "analyser" : "worklet",
      rebuilds: this.rebuilds,
      fellBack: this.fellBack,
      processorErrors: this.processorErrors,
      report: this.stallReport,
    };
  }

  /**
   * Frames stopped while the track is live, or the capture node errored: rebuild the graph once, then read the analyser
   * path instead of the worklet, then say the ear is not ready and why. Checked about once a second from the frame
   * loop (no timer of its own); the decisions are in `capture-watchdog.ts`.
   */
  private watchFrames(force = false) {
    if (!this.ctx || !this.holders.size || !this.stream) return;
    const now = Date.now();
    if (!force && now - this.lastWatchdog < 1000) return;
    this.lastWatchdog = now;
    const frames = captureCounters().frames;
    if (frames !== this.frameCount) {
      this.frameCount = frames;
      this.frameAt = now;
      if (!this.flowingSince) this.flowingSince = now;
      // A graph that has delivered for half a minute is healthy again: the next stall starts a new episode.
      if (
        now - this.flowingSince > 30_000 &&
        (this.rebuilds || this.fellBack || this.stallReport)
      ) {
        this.rebuilds = 0;
        this.fellBack = false;
        this.processorErrors = 0;
        this.stallReport = "";
      }
      if (!force && !this.processorErrors) return;
    } else if (!this.frameAt) {
      this.frameAt = now;
    }
    const decision = watchdogDecision({
      live: this.liveTracks() > 0,
      path: this.workletOff || !this.worklet ? "analyser" : "worklet",
      silentMs: now - this.frameAt,
      processorErrors: this.processorErrors,
      rebuilds: this.rebuilds,
      fellBack: this.fellBack,
    });
    if (decision.action === "ok") return;
    this.flowingSince = 0;
    this.rememberError(decision.line);
    if (decision.action === "report") {
      this.stallReport = decision.line;
      this.frameAt = now;
      this.emit();
      return;
    }
    this.frameAt = now;
    this.processorErrors = 0;
    if (decision.action === "rebuild") this.rebuilds += 1;
    else {
      this.workletOff = true;
      this.fellBack = true;
    }
    void this.restart(this.deviceId);
  }

  setSoftwareGain(value: number): void {
    this.softwareGain = value > 1 ? 2 : 1;
  }

  /**
   * Learn the room again. A floor of quiet hardware is right as it is, and a voice that is on is never dropped: the
   * floor is read from the next frame, and when that frame was the first word, the whole sentence counted as the room.
   */
  recalibrate(): void {
    const { noiseFloor, speech } = this.snapshot;
    this.resetQuiet();
    const kept = speech || this.voiceFrames > 0 || noiseFloor < QUIET_FLOOR;
    if (!kept) this.voiceFrames = 0;
    this.snapshot = { ...this.snapshot, noiseFloor: kept ? noiseFloor : 0, quietNotice: "" };
    this.emit();
  }

  /** The quiet-microphone state belongs to one open: its notice, its one-shot flag, its gain and its timers all start over. */
  private resetQuiet(): void {
    this.softwareGain = 1;
    this.quietSince = 0;
    this.quietTold = false;
    this.quietLine = "";
    this.loudSince = 0;
    this.softMs = 0;
  }

  async resumeAudio(): Promise<void> {
    await this.resumeContext();
  }

  recentErrors(): string[] {
    return this.captureErrors.slice();
  }

  /** What the live track reports. A missing field means the open asked for it. */
  echoCancellation(): boolean | null {
    const track = this.stream?.getAudioTracks()[0];
    if (!track) return null;
    const settings = track.getSettings?.() as { echoCancellation?: unknown } | undefined;
    const reported = flag(settings?.echoCancellation);
    if (reported !== null) return reported;
    return true;
  }

  /** The live track's own report of the three processing flags (rows for the Voice diagnostics list). */
  trackProcessingRows(): DiagnosticsRow[] {
    const track = this.stream?.getAudioTracks()[0];
    const live = track ? trackProcessing(track.getSettings?.()) : null;
    const asked = audioConstraints();
    const echoAsk = echoCancellationAsk();
    let pcReference: boolean;
    try {
      pcReference = audioPlan.frontEnd().pcAudioRef;
    } catch {
      pcReference = false;
    }
    return trackProcessingRows(live, {
      echoCancellation: echoAsk !== false,
      echoAsk,
      pcReference,
      noiseSuppression: asked.noiseSuppression === true,
      autoGainControl: asked.autoGainControl === true,
    });
  }

  /**
   * Close the graph and open again. Holders stay, so dictation is not dropped
   * on the floor while the default device is selected.
   */
  async restart(deviceId?: string | null): Promise<boolean> {
    const same = (deviceId ?? null) === this.deviceId;
    // The same open already in flight is joined; a different one waits for it, then replaces it.
    if (this.opening && same && this.opening.generation === this.generation)
      return this.opening.run;
    if (this.opening) await this.opening.run.catch(() => false);
    const holders = new Set(this.holders);
    // A different microphone has its own level: the quiet notice and the gain of the last one do not carry over.
    if (!same) this.resetQuiet();
    this.teardown(true);
    this.holders = holders;
    return this.start(deviceId);
  }

  /** Live capture tracks held right now (0 or 1 when the gate is healthy). */
  liveTracks(): number {
    return this.stream?.getAudioTracks().filter((t) => t.readyState === "live").length ?? 0;
  }

  micStream(): MediaStream | null {
    return this.stream;
  }

  /** AudioContext rate before the 16 kHz ring. Null when the graph is closed. */
  inputRate(): number | null {
    const rate = this.ctx?.sampleRate;
    return typeof rate === "number" && rate > 0 ? rate : null;
  }

  /** The newest fault: a failed open, or a microphone that opened but sends no sound (muted, silent). */
  lastCaptureFailure(): { state: MicState; reason: string } | null {
    if (this.lastFailure) return this.lastFailure;
    return this.liveFault ? { state: this.liveFault.state, reason: this.liveFault.reason } : null;
  }

  /** "muted" or "silent" while the open microphone delivers no sound, else "". */
  silentKind(): SilentStreamKind | "" {
    return this.liveFault?.kind ?? "";
  }

  /** True after the bounded reopen tries ran out while a holder still needed the microphone. */
  gaveUpReopening(): boolean {
    return this.gaveUp;
  }

  /** True when the saved microphone did not open and another input (the default) carries the capture. */
  openedWithFallback(): boolean {
    return this.usedFallback;
  }

  /**
   * True when a live graph for the same requested input opened within `withinMs`, so a second recovery event for the
   * same device change does not open the microphone again. The device is compared as requested, not as opened; a
   * request for the system default also matches a graph that is already on the default because the saved one is gone.
   */
  openedRecently(deviceId: string | null | undefined, withinMs: number): boolean {
    return (
      Boolean(this.ctx) &&
      this.liveTracks() > 0 &&
      (deviceId == null
        ? this.usedFallback || this.deviceId == null
        : !this.usedFallback && deviceId === this.deviceId) &&
      this.openedAt > 0 &&
      Date.now() - this.openedAt <= withinMs
    );
  }

  /** Whether sound has really arrived on this open: "silent" for a muted or zero stream, "heard" once the floor moved. */
  signalState(): "heard" | "silent" | "unknown" {
    if (!this.snapshot.running) return "unknown";
    if (this.liveFault) return "silent";
    return this.snapshot.noiseFloor > 0 || this.snapshot.level > 0 ? "heard" : "unknown";
  }

  /** Counters for the Doctor's stuck-track watch: loop frames since the open, and frames in a row with the same level. */
  watchCounters(): { frames: number; sameEnergy: number } {
    return { frames: this.loopFrames, sameEnergy: this.sameRun };
  }

  /** Windows' own privacy answer, asked once per silent episode; set by the app (this module reads no system API). */
  setAccessProbe(probe: (() => Promise<MicAccess | string | null | undefined>) | null): void {
    this.accessProbe = probe;
  }

  /** Opens (or joins) the shared stream on behalf of one named owner. */
  async acquire(holder: string, deviceId?: string | null): Promise<boolean> {
    const ok = await this.start(deviceId ?? undefined);
    if (ok) this.holders.add(holder);
    return ok;
  }

  /** Releases one owner; the stream closes only when the last one lets go. */
  release(holder: string) {
    this.holders.delete(holder);
    if (!this.holders.size) this.stop(true);
  }

  getSnapshot(): VadSnapshot {
    return this.snapshot;
  }

  subscribe(listener: (s: VadSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Called every `VAD_TICK_MS` of judged audio, also while the window draws nothing and once for each step of audio that
   * waited behind a busy page: the dictation closes its segments on this, not on a timer.
   */
  subscribeTicks(listener: (s: VadSnapshot) => void): () => void {
    this.tickListeners.add(listener);
    return () => void this.tickListeners.delete(listener);
  }

  /** True when speech was detected within the given window. */
  heardSpeechWithin(ms: number): boolean {
    if (!this.snapshot.running) return true; // no gate → never block the recogniser
    if (this.snapshot.speech) return true;
    return this.lastSpeechAt > 0 && Date.now() - this.lastSpeechAt <= ms;
  }

  /** The same for a decision that waits for him: with no gate nothing is known of him, and nobody waits. */
  spokeWithin(ms: number): boolean {
    return this.snapshot.running && this.heardSpeechWithin(ms);
  }

  duck(on: boolean) {
    this.ducked = on;
    if (on) this.voiceFrames = 0;
  }

  /**
   * While FRIDAY is speaking, require a louder, longer burst before VAD
   * reports speech so keyboard/fan/echo do not barge-in, but a close talker
   * still can. Does not open a second microphone.
   */
  setSpeakingGuard(on: boolean) {
    if (this.speakingGuard === on) return;
    this.speakingGuard = on;
    if (on) this.voiceFrames = 0;
    if (this.snapshot.running) {
      this.snapshot = {
        ...this.snapshot,
        speakingGuard: on,
        speech: on ? false : this.snapshot.speech,
      };
      this.emit();
    }
  }

  isSpeakingGuarded(): boolean {
    return this.speakingGuard;
  }

  async start(deviceId?: string | null): Promise<boolean> {
    // An open that a stop or teardown made stale releases its own stream and answers false; it is waited for, then
    // this call opens fresh, so a quick mute and unmute (or Auto, Chat, Auto) never reports a fault that did not happen.
    while (this.opening && this.opening.generation !== this.generation) {
      await this.opening.run.catch(() => false);
    }
    if (this.opening) return this.opening.run;
    if (this.ctx) {
      return this.ensureRunning().then(() => this.ctx?.state !== "closed" && Boolean(this.ctx));
    }
    const slot: { run: Promise<boolean>; generation: number } = {
      generation: this.generation,
      run: this.open(deviceId).finally(() => {
        if (this.opening === slot) this.opening = null;
      }),
    };
    this.opening = slot;
    return slot.run;
  }

  private async open(deviceId?: string | null): Promise<boolean> {
    const generation = this.generation;
    const md = media();
    const Ctx =
      typeof window !== "undefined"
        ? (window.AudioContext ??
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext)
        : undefined;
    if (!md?.getUserMedia || !Ctx) return false;
    this.deviceId = deviceId ?? null;
    let ctx: AudioContext | null = null;
    try {
      // Resume during the click's user-activation window. Awaiting getUserMedia
      // or IPC first leaves AudioContext "suspended": AnalyserNode then reads
      // zeros, VAD never fires, and the UI can still say listening.
      ctx = new Ctx();
      await this.resumeContext(ctx);
      const stream = await this.openStream(md, deviceId);
      if (generation !== this.generation) {
        // Stopped or torn down while the device was opening: nobody is waiting for this stream.
        stream.getTracks().forEach((t) => t.stop());
        void ctx.close().catch(() => undefined);
        return false;
      }
      await this.resumeContext(ctx);
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      analyser.smoothingTimeConstant = 0.2;
      source.connect(analyser);
      void this.attachWorklet(ctx, source);
      // Never leave an earlier stream live under the new one (the device would stay held).
      if (this.stream && this.stream !== stream) this.stream.getTracks().forEach((t) => t.stop());
      this.stream = stream;
      this.ctx = ctx;
      const opened = ctx;
      opened.addEventListener?.("statechange", () => this.onContextState(opened));
      this.source = source;
      this.analyser = analyser;
      this.buffer = new Float32Array(new ArrayBuffer(analyser.fftSize * 4));
      this.snapshot = { ...SILENT, running: true };
      // A microphone that is unplugged (or grabbed by another app) ends its
      // track. Without this the gate kept reporting "running" forever and the
      // whole voice pipeline waited for speech that could never arrive.
      const track = stream.getAudioTracks()[0];
      if (track) {
        track.addEventListener("ended", this.onTrackEnded);
        // A mute is waited out for a moment and cleared by its unmute; the loop names it when it lasts.
        track.addEventListener("mute", this.onTrackMute);
        track.addEventListener("unmute", this.onTrackUnmute);
        this.watched = track;
        this.mutedAt = track.muted === true ? Date.now() : 0;
      }
      this.openedAt = Date.now();
      this.gaveUp = false;
      this.zeroSince = 0;
      this.heardSound = false;
      this.loopFrames = 0;
      this.sameRun = 0;
      this.lastLevel = -1;
      this.openedRates = this.readRates();
      this.frameAt = Date.now();
      this.frameCount = captureCounters().frames;
      this.stallReport = "";
      this.noteBluetooth(track?.label ?? "");
      this.noteTrackForPlan(track);
      this.watchDevices();
      this.loop();
      this.lastFailure = null;
      return true;
    } catch (err) {
      const own =
        this.stream?.getAudioTracks().filter((track) => track.readyState === "live").length ?? 0;
      if (generation !== this.generation) {
        // A stale open that fails must not tear down, or clear the holders of, the open that replaced it.
        if (!this.ctx) void ctx?.close().catch(() => undefined);
        return false;
      }
      this.lastFailure = classify(err, own, namedHolders);
      this.rememberError(this.lastFailure.reason);
      if (!this.ctx) void ctx?.close().catch(() => undefined);
      if (this.holders.size) this.teardown();
      else this.stop();
      return false;
    }
  }

  /** Strict constraints, then a relaxed open, then the system default. One stream. */
  private async openStream(md: MediaDevices, deviceId?: string | null): Promise<MediaStream> {
    const ids: Array<string | undefined> = [];
    const requested = Boolean(deviceId && deviceId !== "default");
    this.usedFallback = false;
    if (requested) ids.push(deviceId as string);
    ids.push(undefined);
    let last: unknown = null;
    for (const id of ids) {
      for (let step = 0; step < 3; step += 1) {
        const plan = capturePlan(step, id);
        if (!plan) break;
        try {
          const opened = await md.getUserMedia({ audio: plan.audio });
          // The relaxed steps carry no exact device, so a saved microphone that only opened on step 1 or 2 (or on the
          // second pass) is really the default: the saved choice is kept and the owner is told.
          this.usedFallback = requested && (id === undefined || step >= 1);
          return opened;
        } catch (err) {
          last = err;
          const name = (err as { name?: string }).name ?? "";
          // A refused permission is the same for every device and every step: no further open is tried.
          if (isPermissionError(name)) throw err;
          if (!openMayRelax(name, step)) break;
        }
      }
    }
    throw last ?? new Error("the microphone did not open");
  }

  stop(force = false) {
    // A shared stream is never torn down under a holder that still needs it.
    if (!force && this.holders.size) return;
    this.holders.clear();
    this.gaveUp = false;
    this.deviceWatch?.();
    this.deviceWatch = null;
    this.teardown();
  }

  /**
   * Closes the audio graph but keeps the holders, so it can be reopened. The capture ring is emptied too (a pause,
   * a mute or a leave must not leave the last half minute of audio in memory); a reopen in place (`keepRing`)
   * keeps it so the pre-roll of a speech in progress survives the device change.
   */
  private teardown(keepRing = false) {
    this.generation += 1;
    if (this.rateTimer) clearTimeout(this.rateTimer);
    this.rateTimer = null;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.clearWorkletWatch();
    this.worklet?.port.close();
    this.worklet?.disconnect();
    this.worklet = null;
    markWorklet(false);
    this.source?.disconnect();
    this.analyser?.disconnect();
    this.watched?.removeEventListener?.("mute", this.onTrackMute);
    this.watched?.removeEventListener?.("unmute", this.onTrackUnmute);
    this.watched = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    void this.ctx?.close().catch(() => undefined);
    // A listening session that really ends (not a reopen in place) leaves the room's noise floor and the measured figures.
    if (!keepRing && this.snapshot.running) {
      try {
        audioPlan.noteSessionEnd(this.snapshot.noiseFloor);
      } catch {
        /* the record is advice */
      }
    }
    this.ctx = null;
    this.source = null;
    this.analyser = null;
    this.stream = null;
    this.btLine = "";
    this.usedFallback = false;
    this.zeroSince = 0;
    this.heardSound = false;
    this.mutedAt = 0;
    this.liveFault = null;
    this.faultAsked = false;
    this.loopFrames = 0;
    this.sameRun = 0;
    this.lastLevel = -1;
    // A listening session that really ends starts the next one with a clean quiet notice and gain.
    if (!keepRing) this.resetQuiet();
    this.voiceFrames = 0;
    this.vadMemory = undefined;
    this.lastVadAt = 0;
    this.lastSpeechMono = 0;
    this.workletAt = 0;
    this.tickMs = 0;
    this.lastAnalyserAt = 0;
    this.speakingGuard = false;
    this.ducked = false;
    this.wake.resetAudio();
    if (!keepRing) resetCaptureRing();
    this.snapshot = SILENT;
    this.emit();
  }

  /**
   * The live microphone disappeared. Consumers still hold the gate, so the
   * graph is closed and reopened (default device) with a short backoff until
   * the device comes back or the last holder lets go.
   */
  private onTrackEnded = () => {
    if (!this.holders.size) return this.stop(true);
    this.teardown();
    void this.reopen();
  };

  /** The track reports muted (a profile switch, a headset button, Windows): noted now, named only if it lasts. */
  private onTrackMute = () => {
    if (!this.mutedAt) this.mutedAt = Date.now();
  };

  /** The mute ended on its own: the fault it may have raised goes away at the next frame. */
  private onTrackUnmute = () => {
    this.mutedAt = 0;
    this.zeroSince = 0;
    this.noteSilent("");
  };

  private async reopen(attempt = 0): Promise<void> {
    if (this.reopening || !this.holders.size) return;
    this.reopening = true;
    try {
      const ok = await this.start(this.deviceId);
      if (!ok && this.holders.size) {
        // A refused permission is not a device that may come back: waiting does not change it, so there is no loop.
        const blocked =
          this.lastFailure?.state === "permission-denied" ||
          this.lastFailure?.state === "permission-required";
        if (captureMayRetry(attempt) && !blocked) {
          await new Promise((resolve) => setTimeout(resolve, reacquireDelay(attempt)));
          this.reopening = false;
          return this.reopen(attempt + 1);
        }
        if (this.lastFailure) {
          this.gaveUp = true;
          this.emit();
        }
      }
    } finally {
      this.reopening = false;
    }
  }

  /** What the open track says about itself goes to the plan, and this PC is read once the microphone is open. */
  private noteTrackForPlan(track: MediaStreamTrack | undefined) {
    try {
      const settings = (track?.getSettings?.() ?? {}) as {
        sampleRate?: number;
        echoCancellation?: boolean | string;
      };
      audioPlan.noteLiveTrack({
        label: track?.label ?? "",
        sampleRate: typeof settings.sampleRate === "number" ? settings.sampleRate : null,
        // Chromium 141 and later report the mode word ("all", "remote-only"): that is echo cancellation on, not "did not say".
        echoCancellation: trackProcessing(settings)?.echoCancellation ?? null,
      });
      void audioPlan.probe();
    } catch {
      /* the plan is advice; a failed note never stops the microphone */
    }
  }

  /** One warning per headset: a Bluetooth microphone in call mode thins every sound that plays through it. */
  private noteBluetooth(label: string) {
    this.btLine = bluetoothNotice(label, this.readRates().track ?? this.readRates().ctx);
    if (this.btLine && this.btTold !== label) {
      this.btTold = label;
      this.rememberError(this.btLine);
    }
  }

  /** Reconnect when the owner plugs a microphone back in. */
  private watchDevices() {
    const md = media();
    if (this.deviceWatch || !md?.addEventListener) return;
    const handler = () => {
      audioPlan.noteDevicesChanged();
      if (this.holders.size && !this.ctx) void this.reopen();
      else this.watchRates(true);
    };
    md.addEventListener("devicechange", handler);
    this.deviceWatch = () => md.removeEventListener?.("devicechange", handler);
  }

  private readRates(): CaptureRates {
    const track = this.stream?.getAudioTracks()[0];
    const trackRate = (track?.getSettings?.() as { sampleRate?: number } | undefined)?.sampleRate;
    return {
      ctx: typeof this.ctx?.sampleRate === "number" ? this.ctx.sampleRate : null,
      track: typeof trackRate === "number" ? trackRate : null,
    };
  }

  /**
   * A headset that moves between its call and media profiles changes the sample rate under a running graph.
   * Checked on devicechange and about once a second from the frame loop (no timer of its own); one change
   * rebuilds the graph once, after a short debounce.
   */
  private watchRates(force = false) {
    if (!this.ctx || !this.holders.size || this.rateTimer) return;
    const now = Date.now();
    if (!force && now - this.lastRateCheck < 1000) return;
    this.lastRateCheck = now;
    if (!captureRateChanged(this.openedRates, this.readRates())) return;
    this.rateTimer = setTimeout(() => {
      this.rateTimer = null;
      if (this.holders.size && this.ctx && captureRateChanged(this.openedRates, this.readRates())) {
        this.rememberError("The microphone changed its sample rate. Reopening it once.");
        void this.restart(this.deviceId);
      }
    }, 400);
  }

  /**
   * The context changed state on its own (the OS took the device, the PC slept, another app grabbed it). Only the live
   * context counts: the one a teardown closes on purpose also reports "closed", and must not start a second session.
   */
  private onContextState = (ctx: AudioContext) => {
    if (ctx !== this.ctx || !this.holders.size) return;
    const action = contextHealAction(ctx.state);
    if (action === "resume") void this.resumeContext(ctx);
    else if (action === "reopen") {
      this.teardown(true);
      void this.reopen();
    }
  };

  private async resumeContext(ctx: AudioContext | null = this.ctx): Promise<void> {
    if (!ctx || (ctx.state !== "suspended" && (ctx.state as string) !== "interrupted")) return;
    try {
      await ctx.resume();
    } catch {
      /* Chromium may still resume on the next gesture */
    }
  }

  private async ensureRunning(): Promise<void> {
    await this.resumeContext();
  }

  /**
   * The audio thread keeps a PCM ring while Auto listening is open.
   * The analyser loop feeds the same ring only when the worklet did not start.
   */
  private async attachWorklet(ctx: AudioContext, source: MediaStreamAudioSourceNode) {
    if (!ctx.audioWorklet || this.workletOff) {
      markWorklet(false);
      return;
    }
    // Batch CAPTURE_BATCH_MS of audio per message (one every 20 ms, not one per 128-sample quantum).
    const code = [
      "class FridayCapture extends AudioWorkletProcessor {",
      `constructor(){ super(); this.n=Math.max(128,Math.round(sampleRate*${CAPTURE_BATCH_MS}/1000)); this.b=new Float32Array(this.n); this.i=0; }`,
      "process(inputs){ const ch=inputs[0]&&inputs[0][0]; if(!ch) return true; let o=0;",
      "while(o<ch.length){ const t=Math.min(ch.length-o,this.n-this.i); this.b.set(ch.subarray(o,o+t),this.i); this.i+=t; o+=t;",
      "if(this.i>=this.n){ this.port.postMessage(this.b); this.i=0; } } return true; }",
      "}",
      "registerProcessor('friday-capture', FridayCapture);",
    ].join("");
    const url = URL.createObjectURL(new Blob([code], { type: "application/javascript" }));
    try {
      await ctx.audioWorklet.addModule(url);
      if (this.ctx !== ctx) return;
      // No output: nothing for the graph to play, and the node is pulled through its input like the analyser.
      const node = new AudioWorkletNode(ctx, "friday-capture", {
        numberOfInputs: 1,
        numberOfOutputs: 0,
      });
      node.port.onmessage = (event) => {
        // The worklet is trusted only once it has really delivered a frame.
        if (!workletCapturing()) {
          markWorklet(true);
          this.clearWorkletWatch();
        }
        // The quiet-microphone gain is applied here too, so the ring (and the ear behind it) hears what the meter sees.
        const frame = applyInputGain(event.data as Float32Array, this.softwareGain);
        const rate = ctx.sampleRate || 48000;
        const arrived = performance.now();
        const heardAt = captureStamp(frame.length, rate, arrived);
        noteCaptureFrame(frame, heardAt, rate, Date.now(), arrived);
        if (this.ctx === ctx) this.judgeWorkletFrame(frame, rate, heardAt, arrived);
      };
      // A node that errors (the processor threw, or the audio thread dropped it) goes to the watchdog at once.
      node.onprocessorerror = () => {
        this.processorErrors += 1;
        this.watchFrames(true);
      };
      source.connect(node);
      this.worklet = node;
      // A worklet that stays silent (the audio thread never pulled it) must not leave the capture deaf: after about a
      // second the analyser path (and the recorder behind it) carries the audio again, and Doctor says why.
      this.clearWorkletWatch();
      this.workletWatch = setTimeout(() => {
        this.workletWatch = null;
        if (this.worklet !== node || workletCapturing()) return;
        this.rememberError("capture worklet silent: using the analyser path");
      }, WORKLET_LIVENESS_MS);
      // The echo reference places each frame on the clock with this latency; a missing value is 0.
      const trackLatency = Number(
        (this.stream?.getAudioTracks()[0]?.getSettings?.() as { latency?: number } | undefined)
          ?.latency,
      );
      setCaptureLatency(Math.max(trackLatency || 0, Number(ctx.baseLatency) || 0));
    } catch {
      markWorklet(false);
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  private clearWorkletWatch() {
    if (this.workletWatch) clearTimeout(this.workletWatch);
    this.workletWatch = null;
  }

  /**
   * One analyser read: count the frames for the Doctor's stuck-track watch, and name a microphone that is open but
   * delivers no sound (a muted track, or digital silence for a while with nobody speaking). It only describes the
   * fault; the owner's Retry, the mute switch or Windows privacy fixes it, and sound returning clears it.
   */
  private watchSignal(level: number, peak: number) {
    const now = Date.now();
    this.loopFrames += 1;
    const running = this.ctx?.state === "running";
    this.sameRun = running && level === this.lastLevel ? this.sameRun + 1 : 0;
    this.lastLevel = level;
    // Her own echo control can null the input while she speaks, so the dwell counts only zeros heard after she stops.
    const silence = isDigitalSilence(level, peak);
    if (running && !silence) this.heardSound = true;
    if (running && !this.speakingGuard && silence) {
      if (!this.zeroSince) this.zeroSince = now;
    } else this.zeroSince = 0;
    const track = this.stream?.getAudioTracks()[0];
    if (track?.muted === true && !this.mutedAt) this.mutedAt = now;
    if (track?.muted === false && this.mutedAt) this.mutedAt = 0;
    this.noteSilent(
      silentStreamPlan({
        zeroMs: this.zeroSince ? now - this.zeroSince : 0,
        mutedMs: this.mutedAt ? now - this.mutedAt : 0,
        heardSound: this.heardSound,
        live: track?.readyState === "live",
        enabled: track?.enabled !== false,
        running,
        speakingGuard: this.speakingGuard,
      }),
    );
  }

  /** Raise or clear the "open but no sound" fault. Windows' privacy answer is asked once per episode, never per frame. */
  private noteSilent(kind: SilentStreamKind | "") {
    if ((this.liveFault?.kind ?? "") === kind) return;
    if (!kind) {
      this.liveFault = null;
      this.faultAsked = false;
      this.emit();
      return;
    }
    const view = silentStreamFault(kind);
    this.liveFault = { kind, state: view.state, reason: view.line };
    this.rememberError(view.line);
    this.emit();
    const probe = this.accessProbe;
    if (!probe || this.faultAsked) return;
    this.faultAsked = true;
    void probe()
      .then((status) => {
        const now = this.liveFault;
        if (!now || now.kind !== kind) return;
        const refined = silentStreamFault(kind, status);
        if (refined.line === now.reason) return;
        this.liveFault = { kind, state: refined.state, reason: refined.line };
        this.emit();
      })
      .catch(() => undefined);
  }

  /** Loudness and peak of one stretch of the capture. */
  private measure(samples: Float32Array): { level: number; peak: number } {
    let sum = 0;
    let peak = 0;
    for (let i = 0; i < samples.length; i += 1) {
      const v = samples[i] ?? 0;
      sum += v * v;
      const magnitude = v < 0 ? -v : v;
      if (magnitude > peak) peak = magnitude;
    }
    return { level: Math.sqrt(sum / Math.max(1, samples.length)), peak };
  }

  /**
   * The speech detector runs on the audio itself: every 20 ms frame of the worklet is judged once, in order, also the
   * ones that waited behind a busy page. It never depends on the window drawing anything.
   */
  private judgeWorkletFrame(frame: Float32Array, rate: number, heardAt: number, arrived: number) {
    if (!frame.length) return;
    this.workletAt = arrived;
    const frameMs = (frame.length / rate) * 1000;
    const raw = this.measure(frame);
    this.watchSignal(raw.level, raw.peak);
    const cleaned = cleanedLevel(heardAt, 120, Math.round(frameMs * 16));
    this.judge(cleaned === null ? raw.level : cleaned, heardAt, frameMs, frameMs);
  }

  /** The analyser loop's one frame request (every path of the loop goes through here). */
  private nextFrame = () => {
    this.raf = requestAnimationFrame(this.loop);
  };

  private loop = (vsyncAt?: number) => {
    const analyser = this.analyser;
    if (!analyser) return;
    if (this.ctx?.state === "suspended" || (this.ctx?.state as string) === "interrupted")
      void this.resumeContext();
    this.watchRates();
    this.watchFrames();
    // A high-refresh panel calls this 144 or 240 times a second: the analyser is read at most every
    // ANALYSER_MIN_GAP_MS, and the watchdogs above still run on every frame. The frame's own (vsync) time is used, so the
    // jitter of when the callback runs never skips a read on a 60 or 75 Hz display.
    const readAt = typeof vsyncAt === "number" && vsyncAt > 0 ? vsyncAt : performance.now();
    if (!analyserReadDue(this.lastAnalyserAt, readAt)) {
      this.nextFrame();
      return;
    }
    this.lastAnalyserAt = readAt;
    // The worklet judges its own frames (`judgeWorkletFrame`); this loop then only keeps the watchdogs above.
    if (this.workletAt > 0 && performance.now() - this.workletAt < WORKLET_QUIET_MS) {
      this.nextFrame();
      return;
    }
    try {
      analyser.getFloatTimeDomainData(this.buffer as Float32Array<ArrayBuffer>);
    } catch {
      this.buffer = new Float32Array(new ArrayBuffer(analyser.fftSize * 4));
      try {
        analyser.getFloatTimeDomainData(this.buffer as Float32Array<ArrayBuffer>);
      } catch {
        this.nextFrame();
        return;
      }
    }
    applyInputGain(this.buffer, this.softwareGain);
    const { level: analyserLevel, peak } = this.measure(this.buffer);
    this.watchSignal(analyserLevel, peak);
    // While the live echo reference cleans the frames, the level is the cleaned one, so her own voice does not
    // count as speech; otherwise (setting off, nothing played, any error) it is the analyser's, as before. The
    // cleaned frames already carry the quiet-microphone gain.
    const cleaned = cleanedLevel(performance.now());
    const level = cleaned === null ? analyserLevel : cleaned;
    if (!workletCapturing()) {
      noteCaptureFrame(this.buffer, performance.now(), this.ctx?.sampleRate || 48000, Date.now());
    }
    const frameAt = performance.now();
    this.judge(
      level,
      frameAt,
      this.lastVadAt ? frameAt - this.lastVadAt : undefined,
      Math.min(ANALYSER_HEARD_MS, (this.buffer.length / (this.ctx?.sampleRate || 48000)) * 1000),
    );
    this.nextFrame();
  };

  /** One step of the detector for a stretch of audio heard at `heardAt` (`performance.now()` clock). */
  private judge(level: number, heardAt: number, frameGap: number | undefined, heardMs: number) {
    const prev = this.snapshot;
    this.lastVadAt = heardAt;
    const step = advanceVad({
      level,
      noiseFloor: prev.noiseFloor,
      voiceFrames: this.voiceFrames,
      speakingGuard: this.speakingGuard,
      ducked: this.ducked,
      guardBoost: audioPlan.guardBoost(),
      heardMs,
      ...(frameGap !== undefined ? { dtMs: frameGap } : {}),
      ...(this.vadMemory ? { memory: this.vadMemory } : {}),
    });
    this.vadMemory = step.memory;
    this.voiceFrames = step.voiceFrames;
    const speech = step.speech;
    this.wake.observe({
      nowMs: heardAt,
      level,
      speech,
      speaking: this.speakingGuard,
    });
    // The wall-clock moment the frame was heard: a frame that waited is as old as it is.
    const now = Date.now() - Math.max(0, Math.round(performance.now() - heardAt));
    if (step.endedMsAgo) {
      this.lastSpeechAt = now - Math.round(step.endedMsAgo);
      this.lastSpeechMono = heardAt - step.endedMsAgo;
    }
    if (speech) {
      this.lastSpeechAt = now;
      this.lastSpeechMono = heardAt;
      this.quietSince = 0;
    }
    if (!speech && step.noiseFloor > 0 && step.noiseFloor < 0.003) {
      if (!this.quietSince) this.quietSince = now;
    } else if (speech) {
      this.quietSince = 0;
    }
    if (!speech && level > step.noiseFloor * 2.4 && level <= step.threshold)
      this.softMs += frameGap ?? heardMs;
    const quiet = quietInputPlan({
      softMs: this.softMs,
      floor: step.noiseFloor,
      segments: this.lastSpeechAt ? 1 : 0,
      quietMs: this.quietSince ? now - this.quietSince : 0,
      told: this.quietTold,
    });
    if (quiet.gain > 1) this.softwareGain = quiet.gain;
    if (quiet.tellOwner && quiet.line) {
      this.quietTold = true;
      this.quietLine = quiet.line;
    }
    // The room (or the Windows level) came back up: the notice and the gain end instead of staying for the whole run.
    if (this.quietLine || this.softwareGain > 1) {
      // The floor is measured after the gain, so the room's own floor is read back before the gain to keep the margin.
      const roomFloor = step.noiseFloor / Math.max(1, this.softwareGain);
      if (roomFloor >= QUIET_RECOVER_FLOOR) {
        if (!this.loudSince) this.loudSince = now;
      } else this.loudSince = 0;
      if (
        quietRecovered({
          floor: roomFloor,
          aboveMs: this.loudSince ? now - this.loudSince : 0,
          active: true,
        })
      )
        this.resetQuiet();
    }
    this.snapshot = {
      level,
      noiseFloor: step.noiseFloor,
      speech,
      sinceSpeech: this.lastSpeechAt
        ? this.lastSpeechMono
          ? Math.max(0, heardAt - this.lastSpeechMono)
          : now - this.lastSpeechAt
        : null,
      heardAt,
      running: true,
      speakingGuard: this.speakingGuard,
      softwareGain: this.softwareGain,
      quietNotice: this.quietLine,
    };
    const speechChanged = speech !== prev.speech;
    const hidden = typeof document !== "undefined" && document.hidden;
    if (
      shouldPublishVad({
        speechChanged,
        hidden,
        elapsedMs: now - this.lastEmitAt,
        levelDelta: Math.abs(level - prev.level),
      })
    ) {
      this.lastEmitAt = now;
      this.emit();
    }
    this.tickMs += frameGap ?? heardMs;
    if (this.tickMs >= VAD_TICK_MS) {
      this.tickMs = 0;
      this.tell(this.tickListeners);
    }
  }

  private emit() {
    // One listener that throws must not stop the others, and above all must not stop the loop that calls this:
    // the analyser loop schedules its next frame after publishing, so a throwing listener used to end speech
    // detection for good (hands-free went deaf with nothing shown).
    this.tell(this.listeners);
  }

  private tell(listeners: ReadonlySet<(s: VadSnapshot) => void>) {
    for (const fn of [...listeners]) {
      try {
        fn(this.snapshot);
      } catch (error) {
        this.rememberError(
          `a microphone listener failed: ${String((error as Error)?.message || error)}`,
        );
      }
    }
  }

  private rememberError(message: string) {
    const text = String(message || "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 160);
    if (!text) return;
    this.captureErrors = [...this.captureErrors.filter((row) => row !== text), text].slice(-5);
  }
}

export const voiceGate = new VoiceGate();
