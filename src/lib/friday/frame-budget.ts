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

export type FrameStats = {
  frames: number;
  medianMs: number;
  p95Ms: number;
  droppedRatio: number;
};

const EMPTY: FrameStats = { frames: 0, medianMs: 0, p95Ms: 0, droppedRatio: 0 };

/** Median, p95 and the dropped-frame ratio of one window of frame gaps. Gaps from a resume are ignored. */
export function frameStats(gaps: readonly number[]): FrameStats {
  const live = gaps.filter((g) => g > 0 && g < RESUME_GAP_MS);
  if (!live.length) return EMPTY;
  const sorted = [...live].sort((a, b) => a - b);
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] ?? 0;
  return {
    frames: sorted.length,
    medianMs: at(0.5),
    p95Ms: at(0.95),
    droppedRatio: sorted.filter((g) => g > SLOW_FRAME_MS).length / sorted.length,
  };
}

/** The verdict of one window: bad when the p95 or the dropped share is over budget, idle when there is too little. */
export function judgeFrames(stats: FrameStats): Verdict {
  if (stats.frames < MIN_FRAMES) return "idle";
  return stats.p95Ms > SLOW_FRAME_MS || stats.droppedRatio > DROPPED_RATIO_BAD ? "bad" : "good";
}

/** The part of `gpu:status` the page needs. `accelerated` is null while the card has not reported. */
export type GpuReport = {
  accelerated?: boolean | null;
  softwareReason?: string;
  guardSoftwareMode?: boolean;
} | null;

export type StartPlan = { tier: PerfTier; floor: PerfTier; reason: string };

/**
 * The tier the page starts in and the best tier it may climb back to.
 * Software drawing (or a driver fault FRIDAY remembered) starts lean and stays lean: the glass blur and the endless
 * loops are what a CPU rasteriser cannot keep up with. A real card starts full. No report (the desktop is not there,
 * or the card has not answered yet) changes nothing: the measured tier decides.
 */
export function startPlanFromGpu(report: GpuReport): StartPlan {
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
