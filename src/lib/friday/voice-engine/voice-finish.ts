/**
 * FRIDAY · the shared finishing step, renderer side.
 *
 * FRIDAY Voice, Kokoro and the light Hindi voice are finished in the kernel (`voice_fx.Finisher`). The online voices
 * that return a WAV (Sarvam, Azure) and the Windows voice's file have no kernel step, so this module does the same
 * three things to their samples: measure the level the way the kernel does (a gated, high-passed mean square read as
 * LUFS), move the clip toward the shared target by a bounded gain plus the owner's trim, and soft-limit the peaks.
 * A clip that is silence or hiss is left alone. mp3 (the online Neural voice) cannot be finished here, since no
 * decoder is shipped for it; its level moves through the engine's own volume instead (`finish.kind` says which).
 *
 * The numbers are the kernel's (`FINISH_*` in `kernel/voice_fx.py`); this is an estimate of loudness, not a
 * calibrated meter, and the match by ear is unverified. Pure: samples in, samples out. The WAV wrapper
 * (`finishWavBase64`) sits with the other WAV helpers in `pcm-clip-player.ts`.
 */
export const FINISH_TARGET_LUFS = -19;
export const FINISH_CEILING = 0.84;
export const FINISH_MAX_GAIN_DB = 12;
export const FINISH_MIN_GAIN_DB = -18;
export const FINISH_TRIM_RANGE_DB = 6;
const SILENCE_LUFS = -55;
const SILENT_PEAK = 0.0056;
const BLOCK_MS = 400;

export type FinishRequest = { targetLufs?: number; trimDb?: number };
export type FinishResult = {
  samples: Int16Array;
  applied: boolean;
  gainDb: number;
  /** The measured level of the clip before it was finished, null for silence. */
  lufs: number | null;
  reason: string;
};

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, Number.isFinite(value) ? value : 0));

/** The gated loudness of a clip in LUFS (an estimate), or null for silence or too short a clip. */
export function measureLoudness(samples: Int16Array, rate: number): number | null {
  if (!(rate > 0) || samples.length < rate * 0.12) return null;
  // A one-pole high-pass near 100 Hz stands in for the K-weighting's low cut.
  const a = Math.exp((-2 * Math.PI * 100) / rate);
  const filtered = new Float32Array(samples.length);
  let prevIn = 0;
  let prevOut = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const x = (samples[i] ?? 0) / 32768;
    prevOut = a * (prevOut + x - prevIn);
    prevIn = x;
    filtered[i] = prevOut;
  }
  const size = Math.max(1, Math.round((rate * BLOCK_MS) / 1000));
  const blocks: number[] = [];
  for (let at = 0; at + size <= filtered.length; at += Math.max(1, Math.floor(size / 4))) {
    let sum = 0;
    for (let i = at; i < at + size; i += 1) sum += (filtered[i] ?? 0) ** 2;
    blocks.push(sum / size);
  }
  if (!blocks.length) {
    let sum = 0;
    for (const v of filtered) sum += v * v;
    blocks.push(sum / filtered.length);
  }
  const lufs = (ms: number) => -0.691 + 10 * Math.log10(Math.max(ms, 1e-12));
  const loud = blocks.filter((ms) => lufs(ms) > SILENCE_LUFS);
  if (!loud.length) return null;
  const meanAll = loud.reduce((s, v) => s + v, 0) / loud.length;
  const gated = loud.filter((ms) => lufs(ms) > lufs(meanAll) - 10);
  const mean =
    (gated.length ? gated : loud).reduce((s, v) => s + v, 0) / (gated.length || loud.length);
  return Math.round(lufs(mean) * 10) / 10;
}

/** Soft limiter: untouched below the knee, a smooth curve into the ceiling above it. Input and output are 0..1. */
export function softLimit(x: number, ceiling = FINISH_CEILING): number {
  const knee = ceiling * 0.75;
  const a = Math.abs(x);
  if (a <= knee) return x;
  const over = (a - knee) / (ceiling - knee);
  const y = knee + (ceiling - knee) * Math.tanh(over);
  return x < 0 ? -y : y;
}

/** Move a clip to the shared target loudness plus the owner's trim, then soft-limit it. Never throws. */
export function finishSamples(
  samples: Int16Array,
  rate: number,
  request: FinishRequest = {},
): FinishResult {
  const unchanged = (reason: string, lufs: number | null = null): FinishResult => ({
    samples,
    applied: false,
    gainDb: 0,
    lufs,
    reason,
  });
  try {
    if (!samples.length || !(rate > 0)) return unchanged("empty clip");
    let peak = 0;
    for (const v of samples) peak = Math.max(peak, Math.abs(v) / 32768);
    if (peak < SILENT_PEAK) return unchanged("silence");
    const lufs = measureLoudness(samples, rate);
    if (lufs === null) return unchanged("too short or too quiet to measure");
    const target = clamp(request.targetLufs ?? FINISH_TARGET_LUFS, -40, -10);
    const trim = clamp(request.trimDb ?? 0, -FINISH_TRIM_RANGE_DB, FINISH_TRIM_RANGE_DB);
    const gainDb =
      Math.round(clamp(target + trim - lufs, FINISH_MIN_GAIN_DB, FINISH_MAX_GAIN_DB) * 10) / 10;
    const gain = 10 ** (gainDb / 20);
    const out = new Int16Array(samples.length);
    for (let i = 0; i < samples.length; i += 1) {
      const y = softLimit(((samples[i] ?? 0) / 32768) * gain);
      out[i] = Math.max(-32768, Math.min(32767, Math.round(y * 32768)));
    }
    return { samples: out, applied: true, gainDb, lufs, reason: "" };
  } catch (error) {
    return unchanged(String((error as Error)?.message || error));
  }
}
