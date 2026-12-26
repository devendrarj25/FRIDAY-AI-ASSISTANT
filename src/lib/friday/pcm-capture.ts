/**
 * FRIDAY · one PCM capture clock for the shared microphone.
 *
 * The VAD and the recorder read this ring. A segment keeps 500 ms of audio
 * from before speech was marked, so the first syllable is not cut off. The
 * segment is read from the ring when it closes, so the ring holds a whole
 * utterance up to the hard cap. A ring of 600 ms sent only the trailing
 * silence to the recogniser, and every utterance came back empty.
 * Durations use a monotonic clock. A wall-clock jump past the hard cap is a
 * stuck segment and is reported once at the cap.
 * While the audio worklet captures, each frame first goes through the front end
 * (clip meter, high-pass, Kaiser FIR decimator, optional own AGC; see
 * `voice-engine/front-end-dsp.ts`); the analyser fallback re-reads overlapping
 * windows, which a stateful filter cannot follow, so it keeps the box filter.
 */

import { boxcarDecimate, processFrontEnd, resetFrontEnd } from "./voice-engine/front-end-dsp";

export const PRE_ROLL_MS = 500;
export const TARGET_RATE = 16_000;
/** Default utterance cap in voice-stt plus its 1.5 s grace and the pre-roll, rounded up. */
export const RING_MS = 30_000;
/** No ring is ever larger than this, whatever a caller asks for (16 kHz mono float: about 3.8 MB). */
export const MAX_RING_MS = 60_000;

export type SegmentClock = {
  close: boolean;
  reportMs: number;
  bug: boolean;
  reason: string;
};

/** Close a segment that outlived its cap, including one frozen across sleep. */
export function segmentClock(input: {
  startedMono: number;
  nowMono: number;
  startedWall: number;
  nowWall: number;
  maxUtteranceMs: number;
}): SegmentClock {
  const maxMs = Math.max(1000, input.maxUtteranceMs);
  const cap = maxMs + 1500;
  const mono = Math.max(0, input.nowMono - input.startedMono);
  const wall = Math.max(0, input.nowWall - input.startedWall);
  const bug = wall > cap && wall > mono + 1000;
  if (mono > maxMs || wall > cap) {
    return {
      close: true,
      reportMs: Math.min(bug ? maxMs : mono || wall, cap),
      bug,
      reason: bug ? "segment duration exceeded the hard cap" : "segment closed",
    };
  }
  return { close: false, reportMs: Math.round(mono), bug: false, reason: "" };
}

export type MicFaultKind =
  | "track-ended"
  | "track-muted"
  | "no-frames"
  | "vad-without-audio"
  | "segment-over-cap"
  | "sleep-resume"
  | "device-change"
  | "permission";

/** A track muted for less than this is waited out, not reopened. */
export const MUTE_GRACE_MS = 1500;

export function micWatch(input: {
  live: boolean;
  lastFrameMono: number;
  nowMono: number;
  lastWall: number;
  nowWall: number;
  speechForMs: number;
  capturedSamples: number;
  segmentWallMs: number;
  maxUtteranceMs: number;
  trackState?: string;
  muted?: boolean;
  /**
   * How long the track has reported muted. Given, a mute shorter than `MUTE_GRACE_MS` is a blip (a profile switch, a
   * headset button) that its own unmute ends, so it is waited out; left out, a muted track counts at once.
   */
  mutedForMs?: number;
  /** The worklet was trusted (it posted a frame) and has been on for this long; no frame at all is a fault. */
  workletOn?: boolean;
  workletLiveForMs?: number;
}): { restart: boolean; kind: MicFaultKind | ""; message: string } {
  if (!input.live) return { restart: false, kind: "", message: "" };
  if (input.trackState === "ended") {
    return {
      restart: true,
      kind: "track-ended",
      message: "The microphone track ended. Reopening it.",
    };
  }
  if (input.muted && (input.mutedForMs === undefined || input.mutedForMs >= MUTE_GRACE_MS)) {
    return {
      restart: true,
      kind: "track-muted",
      message: "The microphone track is muted. Reopening it.",
    };
  }
  const frameAge = input.lastFrameMono > 0 ? input.nowMono - input.lastFrameMono : 0;
  const wallGap = input.lastWall > 0 ? input.nowWall - input.lastWall : 0;
  if (wallGap > frameAge + 2000 && wallGap > 2000) {
    return {
      restart: true,
      kind: "sleep-resume",
      message: "The PC woke up. Reopening the microphone.",
    };
  }
  const workletDead =
    input.workletOn === true && input.lastFrameMono === 0 && (input.workletLiveForMs ?? 0) > 2000;
  if ((input.lastFrameMono > 0 && frameAge > 2000) || workletDead) {
    return {
      restart: true,
      kind: "no-frames",
      message: "No audio frames arrived. Reopening the microphone.",
    };
  }
  if (input.speechForMs > 1500 && input.capturedSamples < 160) {
    return {
      restart: true,
      kind: "vad-without-audio",
      message: "Speech was heard but no audio was captured. Reopening the microphone.",
    };
  }
  if (input.segmentWallMs > input.maxUtteranceMs + 1500) {
    return {
      restart: true,
      kind: "segment-over-cap",
      message: "A caption segment stayed open past its cap. Reopening the microphone.",
    };
  }
  return { restart: false, kind: "", message: "" };
}

/** At most `limit` restarts in a rolling minute. */
export function allowRestart(stamps: readonly number[], now: number, limit = 4): boolean {
  return stamps.filter((stamp) => now - stamp < 60_000).length < limit;
}

export function collapseVoiceLog<T extends { stage: string; detail: string }>(
  entries: readonly T[],
): Array<T & { count: number }> {
  const out: Array<T & { count: number }> = [];
  for (const entry of entries) {
    const last = out[out.length - 1];
    if (last && last.stage === entry.stage && last.detail === entry.detail) {
      last.count += 1;
      continue;
    }
    out.push({ ...entry, count: 1 });
  }
  return out;
}

type Queued<T> = { item: T; samples: number };

/**
 * Keep utterance order. When the queue is past the cap, drop the oldest
 * short clip first. A long clip is kept over a short one.
 */
export function admitUtterance<T>(
  queue: Queued<T>[],
  item: T,
  samples: number,
  cap = 3,
): {
  queue: Queued<T>[];
  dropped: number;
} {
  const next = queue.concat([{ item, samples }]);
  let dropped = 0;
  while (next.length > cap) {
    const oldestShort = next.findIndex(
      (row, index) => index < next.length - 1 && row.samples < 8000,
    );
    next.splice(oldestShort >= 0 ? oldestShort : 0, 1);
    dropped += 1;
  }
  return { queue: next, dropped };
}

const buckets = [500, 2000, 8000, 20_000];

export function durationBucket(ms: number): string {
  const safe = Math.max(0, ms);
  for (const edge of buckets) if (safe <= edge) return `<=${edge}`;
  return "over";
}

export function emptyHistogram(): Record<string, number> {
  return { "<=500": 0, "<=2000": 0, "<=8000": 0, "<=20000": 0, over: 0 };
}

/** The audio clock may trail the page's clock by this much (a queued message) before a lasting gap is looked for. */
const STAMP_LAG_MS = 40;
/** A lag that never went away for this long is a gap in the audio (the context paused), not a busy page. */
const STAMP_SETTLE_MS = 1000;

/**
 * When a frame was really heard. The page may be busy while the audio thread goes on: the frames then wait and arrive
 * together, and stamping them with their arrival would squeeze a word into one moment. So a frame is stamped with
 * the length of the audio before it, anchored to the page's clock; a frame can never be from the future, and after a
 * real gap (the context paused) the clock catches up.
 */
export class CaptureStamper {
  private anchor = Number.NaN;
  private heardMs = 0;
  private last = 0;
  private lagSince = 0;
  private lagMin = 0;

  stamp(frameMs: number, arrived: number): number {
    this.heardMs += Math.max(0, frameMs);
    if (!(this.anchor + this.heardMs <= arrived)) this.anchor = arrived - this.heardMs;
    const lag = arrived - (this.anchor + this.heardMs);
    if (lag <= STAMP_LAG_MS) this.lagSince = 0;
    else if (!this.lagSince) {
      this.lagSince = arrived;
      this.lagMin = lag;
    } else {
      this.lagMin = Math.min(this.lagMin, lag);
      if (arrived - this.lagSince >= STAMP_SETTLE_MS) {
        this.anchor += this.lagMin;
        this.lagSince = 0;
      }
    }
    this.last = Math.max(this.last, this.anchor + this.heardMs);
    return this.last;
  }

  /** A new graph: the next frame anchors again. Stamps still only go up, so the ring stays in order. */
  restart(): void {
    this.anchor = Number.NaN;
    this.heardMs = 0;
    this.lagSince = 0;
  }
}

/** Rolling 16 kHz mono audio. The ring holds the pre-roll and a whole utterance. */
export class PcmRing {
  private readonly data: Float32Array;
  private readonly stampAt: Float64Array;
  private write = 0;
  private filled = 0;
  private readonly stamps: number[] = [];

  constructor(preRollMs = PRE_ROLL_MS, ringMs = RING_MS) {
    const span = Math.min(MAX_RING_MS, Math.max(preRollMs, ringMs));
    const samples = Math.round((TARGET_RATE * (Number.isFinite(span) ? span : RING_MS)) / 1000);
    this.data = new Float32Array(samples);
    this.stampAt = new Float64Array(samples);
  }

  get capacity(): number {
    return this.data.length;
  }

  /**
   * Downsample by averaging each group of input samples (a box filter) so
   * energy above 8 kHz does not fold back into the speech band. The worklet
   * path decimates with the FIR in `front-end-dsp.ts` and arrives here at 16 kHz.
   */
  push(samples: ArrayLike<number>, atMono: number, fromRate = TARGET_RATE): void {
    const mono = fromRate > TARGET_RATE ? boxcarDecimate(samples, fromRate, TARGET_RATE) : samples;
    for (let i = 0; i < mono.length; i += 1) {
      this.data[this.write] = mono[i] ?? 0;
      this.stampAt[this.write] = atMono;
      this.write = (this.write + 1) % this.data.length;
      this.filled = Math.min(this.data.length, this.filled + 1);
    }
    this.stamps.push(atMono);
    if (this.stamps.length > 80) this.stamps.shift();
  }

  framesPerSecond(nowMono: number): number {
    const recent = this.stamps.filter((stamp) => nowMono - stamp < 1000);
    return recent.length;
  }

  /** Oldest-first offset of the first sample stamped at or after `fromMono`. */
  private firstSince(fromMono: number): number {
    const start = (this.write - this.filled + this.data.length) % this.data.length;
    let lo = 0;
    let hi = this.filled;
    // Stamps only grow in write order, so a binary search finds the cut.
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((this.stampAt[(start + mid) % this.data.length] ?? 0) >= fromMono) hi = mid;
      else lo = mid + 1;
    }
    return lo;
  }

  /** How many samples `takeSince` would return, without copying them. */
  countSince(fromMono: number): number {
    return this.filled ? this.filled - this.firstSince(fromMono) : 0;
  }

  /** RMS of the newest `count` samples (fewer when the ring holds fewer), 0 when empty. No copy. */
  recentRms(count: number): number {
    const n = Math.min(this.filled, Math.max(1, Math.floor(count)));
    if (!this.filled) return 0;
    let sum = 0;
    for (let i = 1; i <= n; i += 1) {
      const v = this.data[(this.write - i + this.data.length) % this.data.length] ?? 0;
      sum += v * v;
    }
    return Math.sqrt(sum / n);
  }

  /** Samples from `fromMono` to now, including audio already in the ring; the first `after` of them are left out. */
  takeSince(fromMono: number, after = 0): Float32Array {
    if (!this.filled) return new Float32Array(0);
    const start = (this.write - this.filled + this.data.length) % this.data.length;
    const skip = Math.min(this.filled, this.firstSince(fromMono) + Math.max(0, Math.floor(after)));
    const out = new Float32Array(this.filled - skip);
    for (let n = 0; n < out.length; n += 1) {
      out[n] = this.data[(start + skip + n) % this.data.length] ?? 0;
    }
    return out;
  }
}

let ring = new PcmRing();
let stamper = new CaptureStamper();
let lastFrameMono = 0;
let lastFrameWall = 0;
let workletOn = false;
let frameSequence = 0;
let sampleClock = 0;
let tapsDropped = 0;
let cleanedAtMono = 0;
let captureLatency = 0;
let processor: CaptureProcessor | null = null;
let processorFailures = 0;

/**
 * Takes the frames of the one microphone capture before the VAD level and the STT ring read them (the live echo
 * canceller is the one user). `process` gets the raw frame and returns that frame cleaned as 16 kHz samples, or null
 * for "leave this frame exactly as it is" (off, nothing played, anything wrong). `clear` forgets everything it
 * holds when the microphone closes. It runs only while the audio worklet captures (the analyser fallback re-reads
 * overlapping windows, which cannot be cancelled in order). Listeners added with `subscribeCaptureFrames` always get
 * the raw frame.
 */
export type CaptureProcessor = {
  process: (samples: ArrayLike<number>, fromRate: number, atMono: number) => Float32Array | null;
  clear: () => void;
};

/** Consecutive failures after which the processor is removed for good: the frames then pass through untouched. */
const MAX_PROCESSOR_FAILURES = 5;

export function setCaptureProcessor(next: CaptureProcessor | null): void {
  if (processor && processor !== next) {
    try {
      processor.clear();
    } catch {
      /* nothing to forget */
    }
  }
  processor = next;
  processorFailures = 0;
  cleanedAtMono = 0;
}

export function captureProcessorInstalled(): boolean {
  return processor !== null;
}

/** The latency of the microphone path in seconds (track and context), set where the capture graph is built. */
export function setCaptureLatency(seconds: number): void {
  captureLatency = Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 1) : 0;
}

export function captureLatencySeconds(): number {
  return captureLatency;
}

/**
 * The loudness (RMS, 0..1) of the newest cleaned stretch of the capture, or null when the last frame was not
 * cleaned (off, nothing played, no worklet): the caller then keeps its own level. `maxAgeMs` on the capture clock.
 */
export function cleanedLevel(nowMono: number, maxAgeMs = 120, windowSamples = 341): number | null {
  if (!processor || cleanedAtMono <= 0 || nowMono - cleanedAtMono > maxAgeMs) return null;
  return ring.recentRms(windowSamples);
}

/** Counters of the one capture: frames and samples seen, and listeners removed because they threw. */
export function captureCounters(): { frames: number; samples: number; tapsDropped: number } {
  return { frames: frameSequence, samples: sampleClock, tapsDropped };
}

export function resetCaptureRing(): void {
  frameSequence = 0;
  sampleClock = 0;
  tapsDropped = 0;
  ring = new PcmRing();
  stamper = new CaptureStamper();
  lastFrameMono = 0;
  lastFrameWall = 0;
  workletOn = false;
  cleanedAtMono = 0;
  resetFrontEnd();
}

/** Where a frame sits in the capture: a number that only goes up, and the sample index it starts at. */
export type CaptureFrameMeta = { sequence: number; sampleStart: number };

export type CaptureTap = (
  samples: ArrayLike<number>,
  fromRate: number,
  atMono: number,
  meta: CaptureFrameMeta,
) => void;

const MAX_TAPS = 6;
const taps = new Set<CaptureTap>();

/**
 * Listen to the frames of the one microphone capture (no second stream is opened). A listener must be quick
 * and must not keep or change the frame; one that throws is dropped so it can never stop the audio path.
 * Returns the function that removes it. At most four listeners at a time.
 */
export function subscribeCaptureFrames(tap: CaptureTap): () => void {
  if (taps.size >= MAX_TAPS) throw new Error("too many capture listeners");
  taps.add(tap);
  return () => void taps.delete(tap);
}

export function captureTapCount(): number {
  return taps.size;
}

/** The moment a frame of the capture worklet was heard, from the audio's own length (see `CaptureStamper`). */
export function captureStamp(samples: number, rate: number, arrivedMono: number): number {
  return stamper.stamp((samples / Math.max(1, rate)) * 1000, arrivedMono);
}

/** `atMono` is when the frame was heard; `arrivedMono` when it reached the page (the watchdogs read that one). */
export function noteCaptureFrame(
  samples: ArrayLike<number>,
  atMono: number,
  fromRate: number,
  wall = 0,
  arrivedMono = atMono,
): void {
  if (!samples || samples.length === 0) return;
  let fed = false;
  if (workletOn) {
    try {
      let aecDone = false;
      const active = processor;
      const aec = active
        ? (filtered: ArrayLike<number>): Float32Array | null => {
            try {
              const cleaned = active.process(filtered, fromRate, atMono);
              aecDone = !!cleaned && cleaned.length > 0;
              processorFailures = 0;
              return cleaned;
            } catch {
              // Fail closed: this frame goes on without the canceller, and one that keeps failing is removed.
              processorFailures += 1;
              if (processorFailures >= MAX_PROCESSOR_FAILURES) processor = null;
              return null;
            }
          }
        : undefined;
      const out = processFrontEnd(samples, fromRate, atMono, aec);
      if (out.length > 0) {
        ring.push(out, atMono, TARGET_RATE);
        if (aecDone) cleanedAtMono = atMono;
        fed = true;
      }
    } catch {
      // The front end never throws; if it ever did, the frame still reaches the ring as it came in.
    }
  }
  if (!fed) ring.push(samples, atMono, fromRate);
  lastFrameMono = arrivedMono;
  if (wall) lastFrameWall = wall;
  const meta: CaptureFrameMeta = { sequence: (frameSequence += 1), sampleStart: sampleClock };
  sampleClock += samples.length;
  for (const tap of taps) {
    try {
      tap(samples, fromRate, atMono, meta);
    } catch {
      taps.delete(tap);
      tapsDropped += 1;
    }
  }
}

export function markWorklet(on: boolean): void {
  workletOn = on;
  if (!on && processor) {
    // The microphone closed (leave Auto, a reopen, a stop): nothing the processor remembers may outlive it.
    cleanedAtMono = 0;
    try {
      processor.clear();
    } catch {
      /* nothing to forget */
    }
  }
  if (!on) {
    stamper.restart();
    resetFrontEnd();
  }
}

export function workletCapturing(): boolean {
  return workletOn;
}

export function captureClock(): { lastFrameMono: number; lastFrameWall: number; fps: number } {
  return {
    lastFrameMono,
    lastFrameWall,
    fps: ring.framesPerSecond(lastFrameMono || 0),
  };
}

/** The capture since the speech mark, pre-roll included; `after` leaves out that many samples already taken. */
export function preRollFrom(
  speechAtMono: number,
  preRollMs = PRE_ROLL_MS,
  after = 0,
): Float32Array {
  return ring.takeSince(speechAtMono - preRollMs, after);
}

/** Captured sample count since the speech mark, for the watchdog (no copy). */
export function capturedSince(speechAtMono: number, preRollMs = PRE_ROLL_MS): number {
  return ring.countSince(speechAtMono - preRollMs);
}

/**
 * How many 16-bit samples a queued clip holds: a WAV minus its 44-byte header, anything else by its size. The
 * queue's "short clip" test counts samples, so it must never be handed bytes.
 */
export function utteranceSamples(blob: { size: number; type?: string }): number {
  const header = /wav/i.test(blob.type ?? "") ? 44 : 0;
  return Math.max(0, Math.floor((blob.size - header) / 2));
}

export function encodeWav(samples: Float32Array, rate = TARGET_RATE): Uint8Array {
  const bytes = new Uint8Array(44 + samples.length * 2);
  const view = new DataView(bytes.buffer);
  const write = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i));
  };
  write(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  write(8, "WAVE");
  write(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  write(36, "data");
  view.setUint32(40, samples.length * 2, true);
  let offset = 44;
  for (let i = 0; i < samples.length; i += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[i] ?? 0));
    view.setInt16(offset, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
    offset += 2;
  }
  return bytes;
}
