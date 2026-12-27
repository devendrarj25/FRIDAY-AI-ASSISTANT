/**
 * FRIDAY · recording one enrollment sample.
 *
 * The owner presses Record in Settings → Voice. This joins the ONE shared microphone capture (voiceGate, the only
 * file that opens an audio stream) as its own named holder, listens to the frames it already produces, and gives
 * the sample back as a 16 kHz mono WAV. It records only between Record and Stop (or the hard cap, or the pause after
 * his sentence when the guided recorder asks for that), shows a level, and lets go of the microphone at once: when Auto mode holds it, Auto mode carries on; when nothing else does,
 * the microphone closes.
 */
import { encodeWav, preRollFrom, subscribeCaptureFrames } from "./pcm-capture";
import { autonomy } from "./self/autonomy";
import { voiceGate } from "./voice-audio";
import { readVoiceSurface } from "./voice-session";

const HOLDER = "voice-enrollment";
/** Longest sample. The kernel refuses longer ones, and a sentence is never this long. */
export const MAX_SAMPLE_MS = 12_000;
/** The guided recorder ends a sentence after this much quiet, and gives up when nobody spoke for this long. */
export const END_SILENCE_MS = 1200;
export const NOBODY_SPOKE_MS = 7000;
/** A level (0..1, four times the RMS) that is a voice: over a small floor and well over the room's own level. */
const VOICE_LEVEL = 0.05;
const OVER_ROOM = 3;
const MIN_SPOKEN_MS = 250;

/**
 * When did he finish? Fed the level of each piece of sound with its time; answers "done" once, after a sentence and a
 * pause, "nobody" once when no voice came at all, else null. Pure, so it is tested without a microphone.
 */
export function createSentenceEnd(startedAt: number) {
  let room = Number.POSITIVE_INFINITY;
  let spokenMs = 0;
  let lastVoiceAt = 0;
  let lastAt = startedAt;
  let over = false;
  return (level: number, at: number): "done" | "nobody" | null => {
    if (over) return null;
    const step = Math.max(0, at - lastAt);
    lastAt = at;
    const voice = level >= Math.max(VOICE_LEVEL, Number.isFinite(room) ? room * OVER_ROOM : 0);
    if (voice) {
      spokenMs += step;
      lastVoiceAt = at;
    } else room = Math.min(room, Math.max(level, 0.002)) * 0.95 + level * 0.05;
    if (spokenMs >= MIN_SPOKEN_MS && at - lastVoiceAt >= END_SILENCE_MS) {
      over = true;
      return "done";
    }
    if (spokenMs < MIN_SPOKEN_MS && at - startedAt >= NOBODY_SPOKE_MS) {
      over = true;
      return "nobody";
    }
    return null;
  };
}

export type EnrollRecording = {
  wavBytes: Uint8Array;
  durationMs: number;
  /** Loudest short-term level seen, 0..1. */
  peakLevel: number;
};

export type EnrollRecorder = {
  /** Stop and return what was recorded. Safe to call twice. */
  stop: () => Promise<EnrollRecording>;
  /** Stop and throw the audio away. */
  cancel: () => void;
};

export type StartResult = { ok: true; recorder: EnrollRecorder } | { ok: false; error: string };

/** Why the microphone is closed on purpose right now (Mute, the tray pause, Stop everything), or null. */
export function enrollMicClosedReason(): string | null {
  const surface = readVoiceSurface();
  const closed =
    autonomy.getSnapshot().halted === true ||
    (surface.mode === "auto" && (surface.muted || surface.paused === true));
  return closed ? "Unmute or Resume first; the microphone is closed on purpose." : null;
}

export async function startEnrollRecording(options: {
  deviceId?: string | null;
  /** Called about ten times a second with the current level (0..1). */
  onLevel?: (level: number) => void;
  /** Called when the recording stopped by itself (the hard cap, or the pause after the sentence), with the sample. */
  onAutoStop?: (recording: EnrollRecording) => void;
  /** Stop by itself when the sentence is over. */
  endOnSilence?: boolean;
  /** With `endOnSilence`: nobody spoke, and the microphone was let go. */
  onNobody?: () => void;
  now?: () => number;
}): Promise<StartResult> {
  const now = options.now ?? (() => performance.now());
  const closedOnPurpose = enrollMicClosedReason();
  if (closedOnPurpose) return { ok: false, error: closedOnPurpose };
  const opened = await voiceGate.acquire(HOLDER, options.deviceId ?? undefined);
  if (!opened) {
    const failure = voiceGate.lastCaptureFailure();
    return {
      ok: false,
      error:
        failure?.reason ||
        "The microphone could not be opened. Check the device and its permission.",
    };
  }
  const startedAt = now();
  const ended = options.endOnSilence ? createSentenceEnd(startedAt) : null;
  let peak = 0;
  let lastReport = 0;
  let finished: EnrollRecording | null = null;
  let released = false;
  const unsubscribe = subscribeCaptureFrames((samples) => {
    let sum = 0;
    for (let i = 0; i < samples.length; i += 1) {
      const v = samples[i] ?? 0;
      sum += v * v;
    }
    const level = Math.min(1, Math.sqrt(sum / Math.max(1, samples.length)) * 4);
    if (level > peak) peak = level;
    const t = now();
    const over = ended?.(level, t) ?? null;
    // Outside this callback: stopping lets go of the capture that is calling it.
    if (over) queueMicrotask(() => endedByItself(over));
    if (t - lastReport >= 100) {
      lastReport = t;
      options.onLevel?.(level);
    }
  });
  let timer: ReturnType<typeof setTimeout> | null = null;

  const release = () => {
    if (released) return;
    released = true;
    unsubscribe();
    if (timer) clearTimeout(timer);
    voiceGate.release(HOLDER);
  };

  const finish = (): EnrollRecording => {
    if (finished) return finished;
    const pcm = preRollFrom(startedAt, 0);
    release();
    finished = {
      wavBytes: encodeWav(pcm),
      durationMs: Math.round((pcm.length / 16_000) * 1000),
      peakLevel: peak,
    };
    return finished;
  };

  const endedByItself = (how: "done" | "nobody") => {
    if (finished) return;
    const recording = finish();
    if (how === "nobody") options.onNobody?.();
    else options.onAutoStop?.(recording);
  };

  timer = setTimeout(() => {
    if (!finished) options.onAutoStop?.(finish());
  }, MAX_SAMPLE_MS);

  return {
    ok: true,
    recorder: {
      stop: async () => finish(),
      cancel: () => {
        finished = finished ?? { wavBytes: new Uint8Array(0), durationMs: 0, peakLevel: 0 };
        release();
      },
    },
  };
}
