/**
 * The frame budget: how many frames the page really delivers, measured on the shared frame clock.
 *
 * The page gets 16.7 ms a frame at 60 Hz. This module turns a window of frame gaps into numbers (median, p95, the
 * share of dropped frames) and gives the quality governor (perf-governor.ts) one verdict per window. It also picks the
 * tier the page starts in from what the graphics card is doing (`gpu:status`): a window drawn in software cannot
 * afford the glass blur and the endless loops, a real card can.
 *
 * Everything here is pure except `sampleFrameGaps`, which listens on `onVisibleFrame`: that clock does not fire while
 * the window is hidden or minimised, so a window nobody sees is never measured and never keeps the compositor awake.
 */
import { onVisibleFrame } from "./frame-clock";

export type PerfTier = "full" | "balanced" | "lean";
export type Verdict = "good" | "bad" | "idle";

/** A frame later than this (ms) is a visible hitch (about 25 fps). */
export const SLOW_FRAME_MS = 40;
/** More than this share of slow frames in one window is a bad window even when the p95 looks fine. */
export const DROPPED_RATIO_BAD = 0.12;
/** Fewer frames than this in a window says nothing (a throttled or barely animated page). */
export const MIN_FRAMES = 30;
/** A gap this long is the page waking from hidden or sleep, not a frame: it is left out of the window. */
export const RESUME_GAP_MS = 1000;

/** A stall this long on a window that stayed visible and focused is a frozen page, not a resume. */
export const STALL_MS = 500;
/** The smallest hitch line: a 240 Hz page that drops to 30 fps is already slow. */
export const MIN_HITCH_MS = 33;
/** A median frame gap over this (under 45 fps) is slow on any display. */
export const LOW_FPS_MEDIAN_MS = 22;
/** ...and it is slow relative to the display when it is this many times the best gap this page has shown. */
export const RELATIVE_SLOW = 2.5;

export type FrameStats = {
  frames: number;
  medianMs: number;
  p95Ms: number;
  droppedRatio: number;
  /** The longest gap kept (ms). */
  maxMs: number;
  /** Gaps of STALL_MS or more that were kept as stalls (only when the window did not resume from hidden). */
  stalls: number;
};

const EMPTY: FrameStats = {
  frames: 0,
  medianMs: 0,
  p95Ms: 0,
  droppedRatio: 0,
  maxMs: 0,
  stalls: 0,
};

/**
 * The hitch line for a window: 2.5 times its median gap, held between 33 ms and 40 ms. On a 60 Hz display that is
 * the old 40 ms; on a 144 or 240 Hz display a 30 fps frame already counts as a hitch.
 */
export function hitchLineMs(medianMs: number): number {
  return Math.min(SLOW_FRAME_MS, Math.max(MIN_HITCH_MS, medianMs * RELATIVE_SLOW));
}

/**
 * Median, p95 and the dropped-frame ratio of one window of frame gaps.
 * A gap of RESUME_GAP_MS or more is a wake from hidden or sleep and is left out, unless the caller says the window
 * stayed visible and focused (`steady`): then it is a real freeze, and it is kept and counted as a stall.
 */
export function frameStats(
  gaps: readonly number[],
  opts: { steady?: boolean | undefined } = {},
): FrameStats {
  const stalls = opts.steady ? gaps.filter((g) => g >= STALL_MS).length : 0;
  const live = gaps.filter((g) => g > 0 && (opts.steady || g < RESUME_GAP_MS));
  if (!live.length) return EMPTY;
  const sorted = [...live].sort((a, b) => a - b);
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] ?? 0;
  const medianMs = at(0.5);
  const line = opts.steady ? hitchLineMs(medianMs) : SLOW_FRAME_MS;
  return {
    frames: sorted.length,
    medianMs,
    p95Ms: at(0.95),
    droppedRatio: sorted.filter((g) => g > line).length / sorted.length,
    maxMs: sorted[sorted.length - 1] ?? 0,
    stalls,
  };
}

/**
 * The verdict of one window. Bad when the p95 or the dropped share is over budget, when the page froze, or when its
 * rate fell far below what this display has shown (`refMedianMs`, the best median seen). Too few frames is "idle"
 * for a window that may have been hidden, and "bad" for one that stayed visible for its whole length (`steady` with
 * `windowMs`): 29 frames in 2 s is 14 fps, which is a slow page, not a quiet one.
 */
export function judgeFrames(
  stats: FrameStats,
  ctx: {
    steady?: boolean | undefined;
    windowMs?: number | undefined;
    refMedianMs?: number | undefined;
  } = {},
): Verdict {
  if (stats.frames < MIN_FRAMES) {
    if (ctx.steady && (ctx.windowMs ?? 0) >= 2000 && (stats.frames > 0 || stats.stalls > 0))
      return "bad";
    return "idle";
  }
  if (stats.stalls > 0) return "bad";
  const line = ctx.steady ? hitchLineMs(stats.medianMs) : SLOW_FRAME_MS;
  if (stats.p95Ms > line || stats.droppedRatio > DROPPED_RATIO_BAD) return "bad";
  if (
    ctx.steady &&
    ctx.refMedianMs &&
    stats.medianMs > LOW_FPS_MEDIAN_MS &&
    stats.medianMs > ctx.refMedianMs * RELATIVE_SLOW * 1.2
  )
    return "bad";
  return "good";
}

/** The part of `gpu:status` the page needs. `accelerated` is null while the card has not reported. */
export type GpuReport = {
  accelerated?: boolean | null;
  softwareReason?: string;
  guardSoftwareMode?: boolean;
} | null;

export type StartPlan = { tier: PerfTier; floor: PerfTier; reason: string };

/** What the page knows about this PC before the card reports: cores, memory, power and the display. */
export type HardwareHint = {
  cores?: number | undefined;
  memoryGb?: number | undefined;
  saveData?: boolean | undefined;
  /** Battery saver or a battery at a low level (from the main process power facts when present). */
  powerSaver?: boolean | undefined;
};

/**
 * The tier the page starts in and the best tier it may climb back to.
 * Software drawing (or a driver fault FRIDAY remembered) starts lean and stays lean: the glass blur and the endless
 * loops are what a CPU rasteriser cannot keep up with. A real card starts full. No report (the desktop is not there,
 * or the card has not answered yet) changes nothing: the measured tier decides.
 */
export function startPlanFromGpu(report: GpuReport, hint: HardwareHint = {}): StartPlan {
  const plan = gpuPlan(report);
  if (plan.tier === "lean") return plan;
  // A weak PC (few cores, little memory, battery saver) starts without the endless decoration loops; the measured
  // tier may still climb to full when the page proves smooth. Two cores or fewer starts lean.
  if (hint.cores !== undefined && hint.cores > 0 && hint.cores <= 2)
    return { tier: "lean", floor: plan.floor, reason: `${hint.cores} processor cores` };
  if (hint.cores !== undefined && hint.cores > 0 && hint.cores <= 4)
    return { tier: "balanced", floor: plan.floor, reason: `${hint.cores} processor cores` };
  if (hint.memoryGb !== undefined && hint.memoryGb > 0 && hint.memoryGb <= 4)
    return { tier: "balanced", floor: plan.floor, reason: "little memory" };
  if (hint.powerSaver) return { tier: "balanced", floor: plan.floor, reason: "battery saver" };
  return plan;
}

function gpuPlan(report: GpuReport): StartPlan {
  if (report && report.accelerated === false) {
    return {
      tier: "lean",
      floor: "lean",
      reason: report.guardSoftwareMode
        ? "software graphics after a driver fault"
        : "graphics card not used",
    };
  }
  if (report && report.accelerated === true) {
    return { tier: "full", floor: "full", reason: "graphics card in use" };
  }
  return { tier: "full", floor: "full", reason: "measured" };
}

/**
 * One window of frame gaps on the shared frame clock. Resolves with what it collected after `ms` even if the window
 * went hidden meanwhile (a hidden window produces no frames, so the verdict is "idle").
 */
export function sampleFrameGaps(
  ms: number,
  deps: {
    onFrame?: (job: (now: number) => void) => () => void;
    setTimer?: (fn: () => void, ms: number) => unknown;
  } = {},
): Promise<number[]> {
  const onFrame = deps.onFrame ?? onVisibleFrame;
  const setTimer = deps.setTimer ?? ((fn, t) => setTimeout(fn, t));
  return new Promise((resolve) => {
    const gaps: number[] = [];
    let last = 0;
    let done = false;
    const off = onFrame((now) => {
      if (last) gaps.push(now - last);
      last = now;
    });
    setTimer(() => {
      if (done) return;
      done = true;
      off();
      resolve(gaps);
    }, ms);
  });
}
