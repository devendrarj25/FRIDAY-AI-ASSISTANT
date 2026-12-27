/**
 * FRIDAY · one spoken clause as raw PCM through the gapless scheduler.
 *
 * The local voice can hand back 16-bit samples with no file and no container (`speak-pcm`). This player puts
 * such a clause on the audio clock through `PcmPlayback`: resampled to the context rate, scaled to the clause's
 * volume, scheduled back to back with the clause before it, and stopped at once by `stop()`, which flushes the
 * scheduler (the queue is cut and every audible source is stopped). It cannot pause, so a hold for a possible
 * interruption is a stop, and the caller keeps the unspoken text, exactly as the page audio element path does.
 *
 * The context and the timers are injected, so the logic is tested without a speaker.
 */
import {
  floatToPcm16,
  pcm16ToFloat,
  REALTIME_RATE,
  samplesToMs,
  StreamResampler,
  StreamSincResampler,
} from "./audio-format";
import { finishSamples, type FinishRequest } from "./voice-finish";
import {
  DEFAULT_EDGE_FADE_MS,
  DEFAULT_JOIN_MS,
  PcmPlayback,
  type ContextLike,
  type PlaybackStats,
  type ScheduledListener,
} from "./playback-scheduler";

export type PcmContext = ContextLike & {
  sampleRate: number;
  /** What the browser reports for the speaker path; the echo reference adds it to the audio-clock stamp. */
  outputLatency?: number;
  baseLatency?: number;
  state?: string;
  resume?: () => Promise<void>;
};

export type PcmTimers = {
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (id: unknown) => void;
  setInterval: (fn: () => void, ms: number) => unknown;
  clearInterval: (id: unknown) => void;
};

const realTimers: PcmTimers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (id) => clearInterval(id as ReturnType<typeof setInterval>),
};

/**
 * The one place a playback rate is assumed. Every clip is resampled to the audio context's own rate, whatever rate
 * the voice engine made it at (22.05, 24, 44.1 or 48 kHz); only a context that reports no usable rate falls back to
 * this one, so nothing downstream ever divides by zero.
 */
export const PCM_FALLBACK_RATE = REALTIME_RATE;

/** The rate the player runs at: the context's own, or `PCM_FALLBACK_RATE` when it reports none. */
export const playRate = (context: { sampleRate?: number }): number =>
  Number.isFinite(context.sampleRate) && (context.sampleRate ?? 0) > 0
    ? (context.sampleRate as number)
    : PCM_FALLBACK_RATE;

/** A clause is at most about 35 seconds of speech (500 characters); a queue longer than this is a runaway. */
export const PCM_MAX_QUEUED_MS = 60_000;
/** The loudness of the clause is published this often, for the companion's mouth. */
export const PCM_LEVEL_EVERY_MS = 50;

export type PcmClip = {
  /** Resolves when the last sample was played, or when the clip was stopped. */
  ended: Promise<void>;
  /** Length of the clip after resampling. */
  durationMs: number;
  /** Milliseconds the clip starts before the end of the clip before it (an equal-power join); 0 when butt-joined. */
  overlapMs: number;
  /** Stop everything this player is playing now. Returns the milliseconds that were really played. */
  stop: () => number;
  /** Milliseconds of this clip that the speaker has played so far (0 before it starts, its length at the end). */
  playedMs: () => number;
  /** Where the clip sits on the answer clock (`PcmClipPlayer.playedMs()` reads the same clock), or null when unknown. */
  span: { startMs: number; endMs: number } | null;
  /**
   * Milliseconds from the moment `start` returned until the first sample of this clip reaches the speaker: the wait
   * behind the queue plus the output latency the audio context reports. The real first sound, not "clip in hand".
   */
  firstSampleInMs: number;
};

/** How much sound of a stream is in hand before it starts, and again after it ran dry. */
export const STREAM_HOLD_MS = 160;

/**
 * A clip that is still being made: `push` its samples as they arrive, `end` when the last one is in. It is heard while
 * it arrives. `durationMs` grows until the end; `playedMs` is the clip's own time, whatever happened on the way (a
 * speaker that ran dry is a pause, not speech), so word times on the clip's clock can be read against it.
 */
export type PcmStream = Omit<PcmClip, "firstSampleInMs" | "span" | "overlapMs"> & {
  push: (pcm: Int16Array) => void;
  end: () => void;
  /** Everything has been handed over (`end` was called). */
  readonly closed: boolean;
  /** Milliseconds until the last sample handed over so far has played. */
  remainingMs: () => number;
  /** Times the speaker ran dry in the middle of the clip. */
  readonly dry: number;
};

export type PcmStreamOptions = {
  /** Silence wanted before the clip (the pause after the clause before it). */
  gapMs?: number;
  /** Sound in hand before it starts (`STREAM_HOLD_MS`). */
  holdMs?: number;
  /** The first sample was scheduled: it is audible in this many milliseconds. */
  onFirst?: (inMs: number) => void;
};

export class PcmClipPlayer {
  private readonly playback: PcmPlayback;
  private readonly timers: PcmTimers;
  private readonly settle = new Set<() => void>();
  private readonly stopListeners = new Set<(atSeconds: number) => void>();

  constructor(
    private readonly context: PcmContext,
    private readonly options: {
      maxQueuedMs?: number;
      timers?: PcmTimers;
      /** The measured loudness (RMS, 0 to 1) of the part of the clip that is playing now. */
      onLevel?: (rms: number) => void;
      /**
       * Click-free seams: clips of one answer with no gap overlap by `DEFAULT_JOIN_MS` with an equal-power fade, and
       * an answer starts and stops with a `DEFAULT_EDGE_FADE_MS` fade. Off (the plain butt joint) when absent.
       */
      join?: boolean;
      /** `underrunRisk` turns true below this backlog (ms). */
      underrunFloorMs?: number;
    } = {},
  ) {
    this.timers = options.timers ?? realTimers;
    this.playback = new PcmPlayback(context, {
      rate: playRate(context),
      maxQueuedMs: options.maxQueuedMs ?? PCM_MAX_QUEUED_MS,
      ...(options.join ? { joinMs: DEFAULT_JOIN_MS, edgeFadeMs: DEFAULT_EDGE_FADE_MS } : {}),
      ...(options.underrunFloorMs !== undefined
        ? { underrunFloorMs: options.underrunFloorMs }
        : {}),
    });
  }

  get rate(): number {
    return playRate(this.context);
  }

  /** Scheduled audio not yet played (ms): what the speaker still has before it runs dry. */
  backlogMs(): number {
    return this.playback.backlogMs();
  }

  /** True when the backlog is below the floor: the next clause should be a short one. Audio is never stretched. */
  get underrunRisk(): boolean {
    return this.playback.underrunRisk();
  }

  stats(): PlaybackStats {
    return this.playback.stats();
  }

  /** Milliseconds of the current answer the speaker has really played (output latency taken off). */
  playedMs(): number {
    return this.playback.playedMs();
  }

  /** Lower (level < 1) or restore (1) the voice without stopping it. False when the context has no gain stage. */
  setDuck(level: number): boolean {
    return this.playback.setDuck(level);
  }

  /** The audio context the clauses are played on (its clock and latency), for the echo reference. */
  get clock(): PcmContext {
    return this.context;
  }

  /**
   * Hear every chunk the moment it is scheduled (audio-clock start time and samples at `rate`). More than one
   * listener may be added; returns the function that removes it.
   */
  addScheduledListener(listener: ScheduledListener): () => void {
    return this.playback.addScheduledListener(listener);
  }

  /** Hear every stop or dispose with the audio-clock time it happened: what was queued after it was never heard. */
  addStopListener(listener: (atSeconds: number) => void): () => void {
    this.stopListeners.add(listener);
    return () => void this.stopListeners.delete(listener);
  }

  private notifyStop(atSeconds: number): void {
    for (const listener of [...this.stopListeners]) {
      try {
        listener(atSeconds);
      } catch {
        /* a listener never stops the stop */
      }
    }
  }

  /**
   * The audio context must be running, or nothing would come out of the speaker: a suspended one is resumed, and a
   * context that does not start within `timeoutMs` (no user gesture allowed) is refused, never waited on.
   */
  async ready(timeoutMs = 500): Promise<void> {
    if (this.context.state === "suspended") {
      await new Promise<void>((resolve, reject) => {
        const timer = this.timers.setTimeout(
          () => reject(new Error("the audio context did not start")),
          timeoutMs,
        );
        Promise.resolve(this.context.resume?.()).then(
          () => {
            this.timers.clearTimeout(timer);
            resolve();
          },
          (error: unknown) => {
            this.timers.clearTimeout(timer);
            reject(error instanceof Error ? error : new Error(String(error)));
          },
        );
      });
    }
    if (this.context.state !== undefined && this.context.state !== "running")
      throw new Error(`the audio context is ${this.context.state}`);
  }

  /**
   * Schedule one clause. Throws when the clip cannot be scheduled (the caller falls back to another path).
   * `gapMs` is the pause wanted before the clause: kept as silence, never crossfaded.
   */
  start(
    pcm: Int16Array,
    sourceRate: number,
    volume = 1,
    options: { gapMs?: number; finish?: FinishRequest } = {},
  ): PcmClip {
    if (!(sourceRate > 0)) throw new Error("the clip has no sample rate");
    if (pcm.length === 0) throw new Error("the clip is empty");
    // The shared finishing step for a clip no kernel finished (a voice that came from elsewhere); never fails a clip.
    if (options.finish) pcm = finishSamples(pcm, sourceRate, options.finish).samples;
    const gain = Math.min(1, Math.max(0, Number.isFinite(volume) ? volume : 1));
    let samples = pcm16ToFloat(pcm);
    const rate = this.rate;
    if (sourceRate !== rate) samples = new StreamResampler(sourceRate, rate).push(samples);
    if (gain !== 1)
      for (let i = 0; i < samples.length; i += 1) samples[i] = (samples[i] ?? 0) * gain;
    const out = floatToPcm16(samples);
    if (out.length === 0) throw new Error("the clip is empty after resampling");
    const waitMs = this.playback.queuedMs();
    if (!this.playback.enqueue(out, this.playback.currentGeneration, options)) {
      throw new Error("the playback queue refused the clip");
    }
    const overlapMs = this.playback.lastOverlapMs();
    const durationMs = samplesToMs(out.length, rate);
    const endsInMs = this.playback.queuedMs();
    // A pause before the clause or an overlap with the one before moves its start off the old queue end.
    const startWaitMs = overlapMs > 0 || Number(options.gapMs) > 0 ? endsInMs - durationMs : waitMs;
    const startsAt = this.context.currentTime + startWaitMs / 1000;
    let done = false;
    let endTimer: unknown = null;
    let levelTimer: unknown = null;
    let release: () => void = () => undefined;
    const ended = new Promise<void>((resolve) => {
      release = resolve;
    });
    const finish = () => {
      if (done) return;
      done = true;
      this.settle.delete(finish);
      if (endTimer !== null) this.timers.clearTimeout(endTimer);
      if (levelTimer !== null) this.timers.clearInterval(levelTimer);
      this.options.onLevel?.(0);
      release();
    };
    this.settle.add(finish);
    endTimer = this.timers.setTimeout(finish, Math.max(0, endsInMs));
    if (this.options.onLevel) {
      const rms = windowLevels(out, rate, PCM_LEVEL_EVERY_MS);
      let tick = -Math.round(startWaitMs / PCM_LEVEL_EVERY_MS);
      levelTimer = this.timers.setInterval(() => {
        const level = tick >= 0 ? rms[tick] : undefined;
        tick += 1;
        if (level !== undefined) this.options.onLevel?.(level);
      }, PCM_LEVEL_EVERY_MS);
    }
    const latencyMs = (): number => {
      const out = Number(this.context.outputLatency);
      if (Number.isFinite(out) && out > 0) return out * 1000;
      const base = Number(this.context.baseLatency);
      return Number.isFinite(base) && base > 0 ? base * 1000 : 0;
    };
    const playedMs = () =>
      Math.min(durationMs, Math.max(0, (this.context.currentTime - startsAt) * 1000 - latencyMs()));
    const span = this.playback.lastSpan();
    return {
      ended,
      durationMs,
      overlapMs,
      stop: () => this.stop(),
      playedMs,
      span: span ? { startMs: span.startMs, endMs: span.endMs } : null,
      firstSampleInMs: Math.max(0, Math.round(startWaitMs + latencyMs())),
    };
  }

  /** Seconds the speaker is behind the audio clock, as the browser reports it. */
  private latencySeconds(): number {
    const out = Number(this.context.outputLatency);
    if (Number.isFinite(out) && out > 0) return out;
    const base = Number(this.context.baseLatency);
    return Number.isFinite(base) && base > 0 ? base : 0;
  }

  /**
   * Open a clip that is heard while it is made. One band-limited resampler runs through the whole clip and its pieces
   * are laid edge to edge, so no seam is heard. Throws like `start` for a rate that is none.
   */
  openStream(sourceRate: number, volume = 1, options: PcmStreamOptions = {}): PcmStream {
    if (!(sourceRate > 0)) throw new Error("the clip has no sample rate");
    const rate = this.rate;
    const gain = Math.min(1, Math.max(0, Number.isFinite(volume) ? volume : 1));
    const resampler = sourceRate === rate ? null : new StreamSincResampler(sourceRate, rate);
    const holdMs = Math.max(0, options.holdMs ?? STREAM_HOLD_MS);
    const generation = this.playback.currentGeneration;
    const latency = () => this.latencySeconds();
    /** Where each scheduled piece sits: its place in the clip, and on the audio clock. */
    const pieces: Array<{ clipMs: number; at: number; ms: number }> = [];
    const levels: number[] = [];
    let waiting: Int16Array[] = [];
    let waitingMs = 0;
    let holding = true;
    let laidMs = 0;
    let closed = false;
    let done = false;
    let dry = 0;
    let endTimer: unknown = null;
    let levelTimer: unknown = null;
    let release: () => void = () => undefined;
    const ended = new Promise<void>((resolve) => {
      release = resolve;
    });
    const finish = () => {
      if (done) return;
      done = true;
      waiting = [];
      this.settle.delete(finish);
      if (endTimer !== null) this.timers.clearTimeout(endTimer);
      if (levelTimer !== null) this.timers.clearInterval(levelTimer);
      this.options.onLevel?.(0);
      release();
    };
    this.settle.add(finish);
    const playedMs = (): number => {
      const now = this.context.currentTime - latency();
      for (let i = pieces.length - 1; i >= 0; i -= 1) {
        const piece = pieces[i]!;
        if (piece.at <= now) return piece.clipMs + Math.min(piece.ms, (now - piece.at) * 1000);
      }
      return 0;
    };
    const lay = (out: Int16Array): void => {
      const first = pieces.length === 0;
      const gapMs = first ? Math.max(0, Number(options.gapMs) || 0) : 0;
      const taken = this.playback.enqueue(
        out,
        generation,
        first ? (gapMs > 0 ? { gapMs } : {}) : { continues: true },
      );
      if (!taken) throw new Error("the playback queue refused the clip");
      const ms = samplesToMs(out.length, rate);
      pieces.push({ clipMs: laidMs, at: this.playback.lastStartsAt(), ms });
      if (this.options.onLevel) levels.push(...windowLevels(out, rate, PCM_LEVEL_EVERY_MS));
      laidMs += ms;
      if (first) {
        const inMs = (this.playback.lastStartsAt() - this.context.currentTime + latency()) * 1000;
        options.onFirst?.(Math.max(0, Math.round(inMs)));
        if (this.options.onLevel)
          levelTimer = this.timers.setInterval(() => {
            const level = levels[Math.floor(playedMs() / PCM_LEVEL_EVERY_MS)];
            if (level !== undefined && playedMs() > 0) this.options.onLevel?.(level);
          }, PCM_LEVEL_EVERY_MS);
      }
    };
    const settleEnd = () => {
      if (!closed || done) return;
      if (endTimer !== null) this.timers.clearTimeout(endTimer);
      endTimer = this.timers.setTimeout(finish, pieces.length ? this.playback.queuedMs() : 0);
    };
    const drain = () => {
      if (!holding && pieces.length > 0 && this.playback.queuedMs() <= 0 && !closed) {
        // The speaker ran dry before this piece came: gather a little again, so it does not stutter on.
        dry += 1;
        holding = true;
      }
      if (holding && waitingMs < holdMs && !closed) return;
      holding = false;
      const ready = waiting;
      waiting = [];
      waitingMs = 0;
      for (const piece of ready) lay(piece);
    };
    const take = (samples: Float32Array) => {
      if (samples.length === 0) return;
      if (gain !== 1)
        for (let i = 0; i < samples.length; i += 1) samples[i] = (samples[i] ?? 0) * gain;
      const out = floatToPcm16(samples);
      waiting.push(out);
      waitingMs += samplesToMs(out.length, rate);
    };
    return {
      ended,
      get durationMs() {
        return laidMs + waitingMs;
      },
      get closed() {
        return closed;
      },
      get dry() {
        return dry;
      },
      push: (pcm) => {
        if (done || closed || pcm.length === 0) return;
        const samples = pcm16ToFloat(pcm);
        take(resampler ? resampler.push(samples) : samples);
        drain();
      },
      end: () => {
        if (done || closed) return;
        if (resampler) take(resampler.flush());
        closed = true;
        drain();
        settleEnd();
      },
      playedMs,
      remainingMs: () => (done ? 0 : this.playback.queuedMs() + waitingMs),
      stop: () => this.stop(),
    };
  }

  /** Stop at once: flush the scheduler and end every clip that was waiting for its audio to finish. */
  stop(): number {
    const at = this.context.currentTime;
    const played = this.playback.flush();
    for (const finish of [...this.settle]) finish();
    this.notifyStop(at);
    return played;
  }

  /** End of use: stop everything and refuse every later clip. */
  dispose(): number {
    const at = this.context.currentTime;
    const played = this.playback.dispose();
    for (const finish of [...this.settle]) finish();
    this.notifyStop(at);
    this.stopListeners.clear();
    return played;
  }
}

/** RMS of each `windowMs` of the clip: the real envelope of what is about to be heard. */
export function windowLevels(pcm: Int16Array, rate: number, windowMs: number): number[] {
  const size = Math.max(1, Math.round((rate * windowMs) / 1000));
  const out: number[] = [];
  for (let at = 0; at < pcm.length; at += size) {
    let sum = 0;
    const end = Math.min(pcm.length, at + size);
    for (let i = at; i < end; i += 1) {
      const v = (pcm[i] ?? 0) / 32768;
      sum += v * v;
    }
    out.push(Math.sqrt(sum / (end - at)));
  }
  return out;
}

/** A little-endian Int16 byte stream (as the worker sends it) as samples. Copies, so the alignment never matters. */
export function bytesToPcm16(bytes: ArrayLike<number> & { length: number }): Int16Array {
  const even = bytes.length - (bytes.length % 2);
  const out = new Int16Array(even / 2);
  for (let i = 0; i < out.length; i += 1) {
    const lo = Number(bytes[i * 2]) & 0xff;
    const hi = Number(bytes[i * 2 + 1]) & 0xff;
    const value = (hi << 8) | lo;
    out[i] = value >= 0x8000 ? value - 0x10000 : value;
  }
  return out;
}

/** A mono 16-bit WAV file of the samples, as base64: the clause can still be played by the page audio element. */
export function pcm16ToWavBase64(pcm: Int16Array, sampleRate: number): string {
  const dataBytes = pcm.length * 2;
  const bytes = new Uint8Array(44 + dataBytes);
  const view = new DataView(bytes.buffer);
  const tag = (at: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) view.setUint8(at + i, text.charCodeAt(i));
  };
  tag(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  tag(8, "WAVE");
  tag(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  tag(36, "data");
  view.setUint32(40, dataBytes, true);
  for (let i = 0; i < pcm.length; i += 1) view.setInt16(44 + i * 2, pcm[i] ?? 0, true);
  let binary = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

/** A 16-bit PCM WAV (base64) as mono samples, or null for any other container, depth or channel count. */
export function decodeWav16(base64: string): { samples: Int16Array; rate: number } | null {
  try {
    const bin = atob(base64);
    if (bin.length < 44 || bin.slice(0, 4) !== "RIFF" || bin.slice(8, 12) !== "WAVE") return null;
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    const view = new DataView(bytes.buffer);
    let at = 12;
    let rate = 0;
    let channels = 0;
    let bits = 0;
    let format = 0;
    while (at + 8 <= bytes.length) {
      const id = bin.slice(at, at + 4);
      const size = view.getUint32(at + 4, true);
      const body = at + 8;
      if (id === "fmt ") {
        format = view.getUint16(body, true);
        channels = view.getUint16(body + 2, true);
        rate = view.getUint32(body + 4, true);
        bits = view.getUint16(body + 14, true);
      } else if (id === "data") {
        if (format !== 1 || channels !== 1 || bits !== 16 || !(rate > 0)) return null;
        const end = Math.min(bytes.length, body + size);
        const count = Math.floor((end - body) / 2);
        const samples = new Int16Array(count);
        for (let i = 0; i < count; i += 1) samples[i] = view.getInt16(body + i * 2, true);
        return { samples, rate };
      }
      at = body + size + (size % 2);
    }
    return null;
  } catch {
    return null;
  }
}

export type FinishedWav = { audioBase64: string; applied: boolean; gainDb: number; reason: string };

/** Finish a WAV a voice returned. A container this cannot read (mp3, stereo, 24-bit) is returned unchanged. */
export function finishWavBase64(base64: string, request: FinishRequest = {}): FinishedWav {
  const wav = decodeWav16(base64);
  if (!wav)
    return { audioBase64: base64, applied: false, gainDb: 0, reason: "not a 16-bit mono WAV" };
  const done = finishSamples(wav.samples, wav.rate, request);
  if (!done.applied) return { audioBase64: base64, applied: false, gainDb: 0, reason: done.reason };
  return {
    audioBase64: pcm16ToWavBase64(done.samples, wav.rate),
    applied: true,
    gainDb: done.gainDb,
    reason: "",
  };
}
