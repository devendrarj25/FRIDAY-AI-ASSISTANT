/**
 * Keeps FRIDAY smooth on any PC, and quiet while something else has the screen.
 *
 * Two jobs, both small and both off the hot path:
 *
 *  1. While the window is not the one the owner is using (a game, another app, the browser tab inside FRIDAY),
 *     the decorative loops hold still (`html.friday-unfocused`). Chromium's occlusion detection is switched off for
 *     the voice timers (electron/main.cjs), so a covered window would otherwise keep drawing its animated glass at
 *     full rate beside a game. Voice, timers and background work are not touched: only CSS animation is paused.
 *
 *  2. While the window IS in use, a short frame sample every few seconds measures how smooth it really is. If the
 *     page keeps missing frames or blocking the thread, the decoration steps down a tier (`friday-perf-balanced`,
 *     then `friday-perf-lean`) and comes back after it has been smooth for a while. A PC that copes never leaves the
 *     full look; the owner's own settings are never changed, only held back for the moment.
 *
 * The frame numbers (median, p95, dropped share) and the GPU-aware starting tier live in frame-budget.ts; a window
 * drawn in software starts lean and never climbs back, a real card starts full. The title strip shows the reason.
 *
 * The decision logic is pure (`judgeSample`, `createGovernor`) so a test can read it; `installPerfGovernor` is the
 * only part that touches the page.
 */

import {
  MIN_FRAMES,
  SLOW_FRAME_MS,
  frameStats,
  judgeFrames,
  sampleFrameGaps,
  startPlanFromGpu,
  type FrameStats,
  type GpuReport,
  type PerfTier,
  type StartPlan,
  type Verdict,
} from "./frame-budget";

export type { PerfTier, Verdict };
export { MIN_FRAMES, SLOW_FRAME_MS };

export const TIER_CLASS: Record<Exclude<PerfTier, "full">, string> = {
  balanced: "friday-perf-balanced",
  lean: "friday-perf-lean",
};
export const UNFOCUSED_CLASS = "friday-unfocused";

/** A task this long (ms) blocks input and animation. */
export const LONG_TASK_MS = 120;

export type Sample = { frameMs: number[]; longTaskMs: number[] };

/** Turns one sample window into a verdict (frame budget plus blocking tasks). Too few frames says nothing. */
export function judgeSample(sample: Sample): Verdict {
  const frames = judgeFrames(frameStats(sample.frameMs));
  if (frames === "idle") return "idle";
  const blocking = sample.longTaskMs.filter((ms) => ms >= LONG_TASK_MS).length;
  const huge = sample.longTaskMs.some((ms) => ms >= 400);
  return frames === "bad" || blocking >= 3 || huge ? "bad" : "good";
}

const ORDER: PerfTier[] = ["full", "balanced", "lean"];
/** Two bad windows in a row step down; eight good ones in a row step back up (a slow, steady return). */
export const BAD_TO_STEP_DOWN = 2;
export const GOOD_TO_STEP_UP = 8;

export function createGovernor(start: PerfTier = "full", floor: PerfTier = "full") {
  let tier: PerfTier = start;
  let minimum: PerfTier = floor;
  let bad = 0;
  let good = 0;
  const index = (t: PerfTier) => ORDER.indexOf(t);
  const clamp = (t: PerfTier): PerfTier => (index(t) < index(minimum) ? minimum : t);
  tier = clamp(tier);
  return {
    tier: () => tier,
    /** The best tier the page may climb back to (a window drawn in software never returns to the full look). */
    setFloor(next: PerfTier): PerfTier {
      minimum = next;
      tier = clamp(tier);
      return tier;
    },
    /** Jumps to a tier now (the graphics card is not in use), and resets the counters. */
    force(next: PerfTier): PerfTier {
      bad = 0;
      good = 0;
      tier = clamp(next);
      return tier;
    },
    /** Feed one verdict; returns the tier to use now. "idle" changes nothing. */
    push(verdict: Verdict): PerfTier {
      if (verdict === "idle") return tier;
      if (verdict === "bad") {
        good = 0;
        bad += 1;
        if (bad >= BAD_TO_STEP_DOWN) {
          bad = 0;
          tier = ORDER[Math.min(ORDER.length - 1, index(tier) + 1)] ?? tier;
        }
      } else {
        bad = 0;
        good += 1;
        if (good >= GOOD_TO_STEP_UP) {
          good = 0;
          tier = clamp(ORDER[Math.max(0, index(tier) - 1)] ?? tier);
        }
      }
      return tier;
    },
  };
}

/** The reason line the title strip shows beside the FPS: "Visual effects: lean (graphics card not used)". */
export type PerfStatus = { tier: PerfTier; reason: string; text: string };
export const perfStatusText = (tier: PerfTier, reason: string) =>
  `Visual effects: ${tier} (${reason})`;

let status: PerfStatus = {
  tier: "full",
  reason: "measuring",
  text: perfStatusText("full", "measuring"),
};
const statusListeners = new Set<() => void>();
export const getPerfStatus = (): PerfStatus => status;
export function subscribePerfStatus(fn: () => void): () => void {
  statusListeners.add(fn);
  return () => void statusListeners.delete(fn);
}
function publishStatus(tier: PerfTier, reason: string): void {
  if (status.tier === tier && status.reason === reason) return;
  status = { tier, reason, text: perfStatusText(tier, reason) };
  for (const fn of statusListeners) fn();
}

type Env = {
  root: {
    classList: { add(c: string): void; remove(c: string): void };
    dataset: Record<string, string | undefined>;
  };
  focused: () => boolean;
  visible: () => boolean;
  onFocusChange: (fn: () => void) => () => void;
  onLongTask: (fn: (ms: number) => void) => () => void;
  sampleFrames: (ms: number) => Promise<number[]>;
  /** What `gpu:status` says about the card; absent in the browser preview and in tests that do not need it. */
  probeGpu?: () => Promise<GpuReport>;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (h: unknown) => void;
};

function pageEnv(): Env | null {
  if (typeof document === "undefined" || typeof window === "undefined") return null;
  return {
    root: document.documentElement as unknown as Env["root"],
    focused: () => document.hasFocus(),
    visible: () => !document.hidden,
    onFocusChange: (fn) => {
      window.addEventListener("focus", fn);
      window.addEventListener("blur", fn);
      document.addEventListener("visibilitychange", fn);
      return () => {
        window.removeEventListener("focus", fn);
        window.removeEventListener("blur", fn);
        document.removeEventListener("visibilitychange", fn);
      };
    },
    onLongTask: (fn) => {
      try {
        const observer = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) fn(entry.duration);
        });
        observer.observe({ entryTypes: ["longtask"] });
        return () => observer.disconnect();
      } catch {
        return () => undefined;
      }
    },
    sampleFrames: (ms) => sampleFrameGaps(ms),
    probeGpu: async () => {
      const bridge = (window as unknown as { friday?: { gpuStatus?: () => Promise<GpuReport> } })
        .friday;
      return bridge?.gpuStatus ? await bridge.gpuStatus() : null;
    },
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  };
}

const SAMPLE_MS = 2000;
const EVERY_MS = 10_000;
/**
 * The first seconds after the window opens are the heaviest (scripts evaluate, stores hydrate, the shell renders
 * for the first time) and the governor has measured nothing yet. The page therefore opens in the balanced tier
 * (no ambient drift, halo, sweep or spin loops) and returns to the full look once it has settled, unless the
 * governor has already moved it.
 */
export const SETTLE_MS = 6000;

export function installPerfGovernor(env?: Env | null, settleMs?: number): () => void {
  const e = env === undefined ? pageEnv() : env;
  if (!e) return () => undefined;
  const settle = settleMs ?? (env === undefined ? SETTLE_MS : 0);
  const governor = createGovernor();
  let stopped = false;
  let handle: unknown = null;
  let longTasks: number[] = [];
  let applied: PerfTier = "full";
  let settling = false;
  let plan: StartPlan = startPlanFromGpu(null);
  let lastStats: FrameStats | null = null;

  const reasonNow = (): string => {
    if (settling) return "starting up";
    if (plan.floor === "lean" && applied === "lean") return plan.reason;
    if (applied === "full")
      return plan.reason === "measured" ? "frames smooth" : `${plan.reason}, frames smooth`;
    return lastStats
      ? `slow frames measured, p95 ${Math.round(lastStats.p95Ms)} ms`
      : "slow frames measured";
  };
  const applyTier = (tier: PerfTier) => {
    if (tier !== applied) {
      for (const name of Object.values(TIER_CLASS)) e.root.classList.remove(name);
      if (tier !== "full") e.root.classList.add(TIER_CLASS[tier]);
      e.root.dataset["fridayPerf"] = tier;
      applied = tier;
    }
    publishStatus(applied, reasonNow());
  };

  // 1. Not the window in use: the decorative loops hold still.
  const syncFocus = () => {
    if (e.focused() && e.visible()) e.root.classList.remove(UNFOCUSED_CLASS);
    else e.root.classList.add(UNFOCUSED_CLASS);
  };
  syncFocus();
  let settleHandle: unknown = null;
  if (settle > 0) {
    settling = true;
    applyTier("balanced");
    settleHandle = e.setTimer(() => {
      settleHandle = null;
      settling = false;
      if (!stopped) applyTier(governor.tier());
    }, settle);
  }
  const offFocus = e.onFocusChange(syncFocus);
  const offLong = e.onLongTask((ms) => {
    longTasks.push(ms);
    if (longTasks.length > 200) longTasks = longTasks.slice(-100);
  });

  // 1b. The graphics card decides where the page starts: software drawing starts lean and stays there.
  if (e.probeGpu) {
    void e
      .probeGpu()
      .then((report) => {
        if (stopped) return;
        plan = startPlanFromGpu(report ?? null);
        governor.setFloor(plan.floor);
        if (plan.tier === "lean") governor.force("lean");
        if (!settling) applyTier(governor.tier());
        else publishStatus(applied, reasonNow());
      })
      .catch(() => undefined);
  }

  // 2. Window in use: a short frame sample every few seconds, on the shared frame clock.
  const round = async () => {
    handle = null;
    if (stopped) return;
    if (e.focused() && e.visible()) {
      longTasks = [];
      const frameMs = await e.sampleFrames(SAMPLE_MS);
      if (stopped) return;
      lastStats = frameStats(frameMs);
      const verdict = judgeSample({ frameMs, longTaskMs: longTasks });
      const next = governor.push(verdict);
      if (!settling) applyTier(next);
    }
    if (!stopped) handle = e.setTimer(() => void round(), EVERY_MS);
  };
  handle = e.setTimer(() => void round(), EVERY_MS);

  return () => {
    stopped = true;
    if (handle !== null) e.clearTimer(handle);
    if (settleHandle !== null) e.clearTimer(settleHandle);
    offFocus();
    offLong();
    e.root.classList.remove(UNFOCUSED_CLASS);
    applyTier("full");
  };
}
