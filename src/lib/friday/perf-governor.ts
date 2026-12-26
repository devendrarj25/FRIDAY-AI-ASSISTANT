/**
 * Keeps FRIDAY smooth on any PC, and quiet while something else has the screen.
 *
 * Two jobs, both small and both off the hot path:
 *
 *  1. While the window is not the one the owner is using (a game, another app, the browser tab inside FRIDAY),
 *     the decorative loops hold still (`html.friday-unfocused`), and the HUD, which he may still be looking at, is
 *     drawn 30 times a second instead of at the panel's rate (`data-hud-rate`). Chromium's occlusion detection is
 *     switched off for the voice timers (electron/main.cjs), so a covered window would otherwise keep drawing its
 *     animated glass at full rate beside a game. Voice, timers and background work are not touched.
 *
 *  2. While the window IS in use, a short frame sample every few seconds measures how smooth it really is. If the
 *     page keeps missing frames or blocking the thread, the decoration steps down a tier (`friday-perf-balanced`,
 *     then `friday-perf-lean`) and comes back after it has been smooth for a while. A PC that copes never leaves the
 *     full look; the owner's own settings are never changed, only held back for the moment. What a tier sheds is what a
 *     slow graphics side pays for (the glass blur, the ambient drift, canvas pixels). The HUD's loops are never shed:
 *     the compositor draws them without the page, so they cost a busy page nothing. Slow frames that a busy page
 *     explains (a long task lies over them), and any window during a run, change no tier.
 *
 * The frame numbers (median, p95, dropped share) and the GPU-aware starting tier live in frame-budget.ts; a window
 * drawn in software starts lean and never climbs back, a real card starts full. The title strip shows the reason.
 *
 * The main process also knows the PC (cores, memory, display, power) and sends a hardware profile with `gpu:status` and
 * again when the display or the power source changes. When it carries a tier the page starts there and follows the
 * profile while it changes; without one (an older shell, the browser preview) the measured tier decides as before. The
 * full tier is never changed by any of this: a PC that copes keeps the full look.
 *
 * The decision logic is pure (`judgeSample`, `createGovernor`) so a test can read it; `installPerfGovernor` is the
 * only part that touches the page.
 */

import { setSoftwareRendering } from "./appearance";
import { whenBootDone } from "./desktop";
import { setFrameCeiling } from "./frame-clock";
import {
  MIN_FRAMES,
  SLOW_FRAME_MS,
  STALL_MS,
  fpsReading,
  frameStats,
  gapsWithoutTasks,
  getHardwareProfile,
  hudRate,
  isOnBattery,
  judgeFrames,
  profileDisplayHz,
  profileFrameCapHz,
  publishFrameReading,
  sampleFrameGaps,
  setHardwareProfile,
  setLiveTier,
  startPlanFromGpu,
  subscribeHardwareProfile,
  subscribePower,
  type FrameStats,
  type GpuReport,
  type HardwareHint,
  type HudRate,
  type LongTask,
  type PerfTier,
  type StartPlan,
  type Verdict,
} from "./frame-budget";
import { easeStairs, sweepStairs } from "./hud-motion";

export type { PerfTier, Verdict };
export { MIN_FRAMES, SLOW_FRAME_MS, STALL_MS };

export const TIER_CLASS: Record<Exclude<PerfTier, "full">, string> = {
  balanced: "friday-perf-balanced",
  lean: "friday-perf-lean",
};
export const UNFOCUSED_CLASS = "friday-unfocused";
/**
 * The decorative frame jobs (the character) draw at most this often while the window is visible but not the one in use.
 * Jobs that carry voice or measure the page ask for no ceiling and never wait on it.
 */
export const UNFOCUSED_CEILING_HZ = 20;

/** A task this long (ms) blocks input and animation. */
export const LONG_TASK_MS = 120;

/** A single task this long (ms) steps the tier down at once, without waiting for a second bad window. */
export const SEVERE_TASK_MS = 250;

/** A freeze steps the tier down the moment it happens (not at the next sample) at most this often. */
export const SEVERE_REACT_EVERY_MS = 5000;

/**
 * The page's last frame sample as the one short string the main process reads from the heartbeat
 * (`droppedPct|tier|atMs`, electron/perf-profile.cjs `parseFrameReport`). Null when the sample says nothing about the
 * page: a window that was not steady, held a screen change, or had too few frames.
 */
export function frameReportText(
  stats: Pick<FrameStats, "frames" | "droppedRatio">,
  tier: PerfTier,
  atMs: number,
  steady: boolean,
): string | null {
  if (!steady || stats.frames < MIN_FRAMES || !Number.isFinite(atMs) || atMs <= 0) return null;
  const pct = Math.max(0, Math.min(100, Math.round(stats.droppedRatio * 100)));
  return `${pct}|${tier}|${Math.round(atMs)}`;
}

export type Sample = {
  frameMs: number[];
  longTaskMs: number[];
  /** The window stayed visible and focused from start to end (no wake from hidden inside it). */
  steady?: boolean;
  windowMs?: number;
  /** The best median frame gap this page has shown: the display's own rate. */
  refMedianMs?: number | undefined;
};

const statsOf = (sample: Sample) => frameStats(sample.frameMs, { steady: sample.steady });

/**
 * Turns one sample window into a verdict (frame budget plus blocking tasks). A window that was not steady and has
 * too few frames says nothing; a steady one with too few frames is a slow page, and a freeze is kept, not dropped.
 */
export function judgeSample(sample: Sample): Verdict {
  const frames = judgeFrames(statsOf(sample), {
    steady: sample.steady,
    windowMs: sample.windowMs,
    refMedianMs: sample.refMedianMs,
  });
  const blocking = sample.longTaskMs.filter((ms) => ms >= LONG_TASK_MS).length;
  const huge = sample.longTaskMs.some((ms) => ms >= 400);
  if (frames === "idle") return huge && sample.steady ? "bad" : "idle";
  return frames === "bad" || blocking >= 3 || huge ? "bad" : "good";
}

/**
 * A bad window whose slow frames a busy page explains says nothing about how the window is drawn: with those frames out,
 * the rest must be slow too. Only blocking tasks, with every frame on time, says nothing either.
 */
export function judgeDrawing(
  sample: Sample,
  ends: readonly number[],
  tasks: readonly LongTask[],
): Verdict {
  const verdict = judgeSample(sample);
  if (verdict !== "bad" || !tasks.length || ends.length !== sample.frameMs.length) return verdict;
  const frameMs = gapsWithoutTasks(sample.frameMs, ends, tasks);
  const busy = tasks.reduce((sum, task) => sum + task.ms, 0);
  const rest = judgeSample({
    ...sample,
    frameMs,
    longTaskMs: [],
    ...(sample.windowMs ? { windowMs: Math.max(0, sample.windowMs - busy) } : {}),
  });
  return rest === "bad" ? "bad" : "idle";
}

/** The eased loops of the HUD at a stepped rate: the treads of half a period (styles.css, the periods beside them). */
export function hudEasing(rate: Exclude<HudRate, 0>): Record<string, string> {
  return {
    "--hud-ease-breathe": easeStairs(Math.round((64 / 15 / 2) * rate)),
    "--hud-ease-glow": easeStairs(Math.round(1.4 * rate)),
    "--hud-ease-dot": easeStairs(rate),
    "--hud-ease-sweep": sweepStairs(Math.round(3.4 * rate)),
  };
}

/** A freeze: one long task of SEVERE_TASK_MS or a kept stall of STALL_MS. The governor steps down at once. */
export function isSevereSample(sample: Sample): boolean {
  if (sample.longTaskMs.some((ms) => ms >= SEVERE_TASK_MS)) return true;
  return Boolean(sample.steady) && statsOf(sample).stalls > 0;
}

const ORDER: PerfTier[] = ["full", "balanced", "lean"];
/** Two bad windows in a row step down; eight good ones in a row step back up (a slow, steady return). */
export const BAD_TO_STEP_DOWN = 2;
export const GOOD_TO_STEP_UP = 8;
/**
 * A step down that a single freeze caused (one long task, not a run of slow windows) comes back after this many good
 * windows instead of GOOD_TO_STEP_UP: a freeze is a moment, and the full look should not stay held for 80 s after it.
 */
export const GOOD_TO_STEP_UP_AFTER_FREEZE = 3;

export function createGovernor(start: PerfTier = "full", floor: PerfTier = "full") {
  let tier: PerfTier = start;
  let minimum: PerfTier = floor;
  let bad = 0;
  let good = 0;
  // The last step down came from one freeze alone: the way back is short.
  let quickReturn = false;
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
      quickReturn = false;
      tier = clamp(next);
      return tier;
    },
    /**
     * Feed one verdict; returns the tier to use now. "idle" changes nothing. A severe bad window (a freeze) steps down
     * one tier at once instead of waiting for a second one.
     */
    push(verdict: Verdict, severe = false): PerfTier {
      if (verdict === "idle") return tier;
      if (verdict === "bad") {
        good = 0;
        bad += 1;
        if (bad >= BAD_TO_STEP_DOWN || severe) {
          quickReturn = severe && bad < BAD_TO_STEP_DOWN;
          bad = 0;
          tier = ORDER[Math.min(ORDER.length - 1, index(tier) + 1)] ?? tier;
        }
      } else {
        bad = 0;
        good += 1;
        if (good >= (quickReturn ? GOOD_TO_STEP_UP_AFTER_FREEZE : GOOD_TO_STEP_UP)) {
          good = 0;
          quickReturn = false;
          tier = clamp(ORDER[Math.max(0, index(tier) - 1)] ?? tier);
        }
      }
      return tier;
    },
  };
}

/**
 * Whether FRIDAY is doing a run right now (use-friday-live.ts sets it from the brain's active run). A long task during a
 * run is the work itself (a streaming commit, a model list re-sync), not the look failing: neither it nor the slow
 * frames of a window measured meanwhile step the tier down.
 */
let workInFlight = false;
export function setWorkInFlight(on: boolean): void {
  workInFlight = on;
}
export const isWorkInFlight = (): boolean => workInFlight;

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
    style?: {
      setProperty(name: string, value: string): void;
      removeProperty(name: string): unknown;
    };
  };
  focused: () => boolean;
  visible: () => boolean;
  onFocusChange: (fn: () => void) => () => void;
  /** `start` is the task's beginning on the frame clock's time, when it is known. */
  onLongTask: (fn: (ms: number, start?: number) => void) => () => void;
  /** `ends` takes the time each gap ended at. */
  sampleFrames: (ms: number, ends: number[]) => Promise<number[]>;
  /** What `gpu:status` says about the card; absent in the browser preview and in tests that do not need it. */
  probeGpu?: () => Promise<GpuReport>;
  /** Cores, memory and the data-saver flag of this PC; absent in tests that do not need it. */
  hardware?: () => HardwareHint;
  /** Calls the function once the boot screen has gone (at once when it has); absent means there is no boot screen. */
  whenBootDone?: (fn: () => void) => () => void;
  /**
   * Whether FRIDAY is loading a model right now (the main process's one-at-a-time model-load slot). A load competes with
   * the compositor on the same card for a moment: slow frames then hold the tier instead of stepping the look down, and
   * the settle that follows brings nothing back because nothing was taken. Absent in the preview and in tests that do
   * not need it.
   */
  heavyWork?: () => Promise<boolean>;
  /** Whether a run is in flight now (synchronous; absent means none). A freeze during a run does not react at once. */
  working?: () => boolean;
  /** The page moved to another screen: mounting it is work, not a measurement of the page. */
  onRouteChange?: (fn: () => void) => () => void;
  now?: () => number;
  /** Wall-clock milliseconds for the frame report the main process dates; absent means `Date.now`. */
  epoch?: () => number;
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
          for (const entry of list.getEntries()) fn(entry.duration, entry.startTime);
        });
        observer.observe({ entryTypes: ["longtask"] });
        return () => observer.disconnect();
      } catch {
        return () => undefined;
      }
    },
    sampleFrames: (ms, ends) => sampleFrameGaps(ms, { ends }),
    working: isWorkInFlight,
    now: () => performance.now(),
    whenBootDone,
    onRouteChange: (fn) => {
      // Chromium's Navigation API sees every in-page route change; popstate covers back and forward without it.
      const navigation = (
        window as unknown as {
          navigation?: {
            addEventListener(type: string, fn: () => void): void;
            removeEventListener(type: string, fn: () => void): void;
          };
        }
      ).navigation;
      navigation?.addEventListener("navigate", fn);
      window.addEventListener("popstate", fn);
      return () => {
        navigation?.removeEventListener("navigate", fn);
        window.removeEventListener("popstate", fn);
      };
    },
    hardware: () => {
      const nav = navigator as Navigator & {
        deviceMemory?: number;
        connection?: { saveData?: boolean };
      };
      return {
        cores: nav.hardwareConcurrency,
        memoryGb: nav.deviceMemory,
        saveData: nav.connection?.saveData,
      };
    },
    probeGpu: async () => {
      const bridge = (window as unknown as { friday?: { gpuStatus?: () => Promise<GpuReport> } })
        .friday;
      return bridge?.gpuStatus ? await bridge.gpuStatus() : null;
    },
    heavyWork: async () => {
      const bridge = (
        window as unknown as {
          friday?: {
            governorStatus?: () => Promise<{ jobs?: Record<string, { running?: number }> }>;
          };
        }
      ).friday;
      if (!bridge?.governorStatus) return false;
      return modelLoadRunning(await bridge.governorStatus());
    },
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  };
}

/** True while the main process runs a model load (`governor:status` jobs.modelLoad.running). */
export function modelLoadRunning(status: unknown): boolean {
  const jobs = (status as { jobs?: Record<string, { running?: unknown } | undefined> } | null)
    ?.jobs;
  return Number(jobs?.["modelLoad"]?.running) > 0;
}

const SAMPLE_MS = 2000;
const EVERY_MS = 10_000;
/**
 * The first minute after the boot screen goes is sampled with a longer pause than later: that is when the lazy
 * screens load and the stores fill, the page is busiest, and the hardware profile has already chosen the starting tier,
 * so a sample of its own would only add to the load it is measuring.
 */
export const EARLY_EVERY_MS = 12_000;
export const EARLY_WINDOW_MS = 60_000;
/**
 * The first seconds after the window opens are the heaviest (scripts evaluate, stores hydrate, the shell renders
 * for the first time) and the governor has measured nothing yet. The page therefore opens in the balanced tier
 * (no ambient drift; the HUD moves from the first frame) and returns to the full look once it has settled, unless the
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
  let placedTasks: LongTask[] = [];
  let rate: HudRate = 0;
  let applied: PerfTier = "full";
  let settling = false;
  let lastStats: FrameStats | null = null;
  let disturbed = false;
  let refMedianMs = 0;
  // The page is only measured once the boot screen has gone, and a window that held a screen change says nothing.
  let booted = !e.whenBootDone;
  let routeChanged = false;
  let bootedAt = e.now ? e.now() : 0;
  // A freeze reacts at once (see `reactToFreeze`); the sample that follows must not count the same freeze twice.
  let reactedAt = Number.NEGATIVE_INFINITY;
  let reactedThisWindow = false;
  const hint: HardwareHint = e.hardware ? e.hardware() : {};
  let lastReport: GpuReport = getHardwareProfile() ? { profile: getHardwareProfile() } : null;
  let plan: StartPlan = startPlanFromGpu(lastReport, hint);
  setSoftwareRendering(Boolean(plan.software));
  if (plan.tier !== "full") governor.force(plan.tier);
  const offBoot = e.whenBootDone?.(() => {
    booted = true;
    routeChanged = true;
    bootedAt = e.now ? e.now() : 0;
  });
  const offRoute = e.onRouteChange?.(() => {
    routeChanged = true;
  });

  const reasonNow = (): string => {
    if (settling) return "starting up";
    if (plan.floor === "lean" && applied === "lean") return plan.reason;
    if (applied === plan.tier && applied !== "full" && plan.reason !== "measured")
      return plan.reason;
    if (applied === "full")
      return plan.reason === "measured" ? "frames smooth" : `${plan.reason}, frames smooth`;
    return lastStats
      ? `slow frames measured, p95 ${Math.round(lastStats.p95Ms)} ms`
      : "slow frames measured";
  };
  // The one place that says how often the HUD is drawn.
  const syncRate = () => {
    const next = hudRate({
      software: Boolean(plan.software),
      focused: e.focused() && e.visible(),
      onBattery: isOnBattery(),
      tier: settling ? governor.tier() : applied,
    });
    if (next === rate) return;
    rate = next;
    if (next === 0) {
      delete e.root.dataset["hudRate"];
      return;
    }
    for (const [name, value] of Object.entries(hudEasing(next)))
      e.root.style?.setProperty(name, value);
    e.root.dataset["hudRate"] = String(next);
  };
  const applyTier = (tier: PerfTier) => {
    if (tier !== applied) {
      for (const name of Object.values(TIER_CLASS)) e.root.classList.remove(name);
      if (tier !== "full") e.root.classList.add(TIER_CLASS[tier]);
      e.root.dataset["fridayPerf"] = tier;
      applied = tier;
    }
    // The opening seconds draw balanced on purpose; the readers pace by the tier the governor holds, not by that.
    setLiveTier(settling ? governor.tier() : applied);
    publishStatus(applied, reasonNow());
    syncRate();
  };

  // 1. Not the window in use: the decorative loops hold still and the HUD is stepped.
  const syncFocus = () => {
    disturbed = true;
    if (e.focused() && e.visible()) {
      e.root.classList.remove(UNFOCUSED_CLASS);
      setFrameCeiling(0);
    } else {
      e.root.classList.add(UNFOCUSED_CLASS);
      setFrameCeiling(UNFOCUSED_CEILING_HZ);
    }
    syncRate();
  };
  const offPower = subscribePower(syncRate);
  syncFocus();
  let settleHandle: unknown = null;
  if (settle > 0) {
    settling = true;
    // The ambient light holds still for the first seconds, but the glass keeps its blur: it must not jump after them.
    e.root.dataset["fridaySettling"] = "on";
    applyTier("balanced");
    settleHandle = e.setTimer(() => {
      settleHandle = null;
      settling = false;
      delete e.root.dataset["fridaySettling"];
      if (!stopped) applyTier(governor.tier());
    }, settle);
  } else if (governor.tier() !== "full") applyTier(governor.tier());
  const offFocus = e.onFocusChange(syncFocus);
  // A freeze (one task of SEVERE_TASK_MS or more) steps the tier down when it happens, not up to a round later. Only
  // while the page is in use and settled: a screen mounting, the boot burst, a focus change or the first seconds are not
  // the page failing. Debounced, and the governor never goes below lean. No timer is added.
  const reactToFreeze = (ms: number): boolean => {
    if (ms < SEVERE_TASK_MS || stopped || settling || !booted || routeChanged || disturbed)
      return false;
    if (!e.focused() || !e.visible()) return false;
    // A run in flight: the long task is the work. The sampled window still counts it (judgeSample).
    if (e.working?.()) return false;
    const at = e.now ? e.now() : 0;
    if (at - reactedAt < SEVERE_REACT_EVERY_MS) return false;
    reactedAt = at;
    reactedThisWindow = true;
    applyTier(governor.push("bad", true));
    return true;
  };
  const offLong = e.onLongTask((ms, start) => {
    if (start !== undefined) placedTasks.push({ start, ms });
    if (placedTasks.length > 200) placedTasks = placedTasks.slice(-100);
    if (reactToFreeze(ms)) return;
    longTasks.push(ms);
    if (longTasks.length > 200) longTasks = longTasks.slice(-100);
  });

  // 1b. The graphics card and the hardware profile decide where the page starts: software drawing starts lean and stays
  // there. A later profile (the display changed, the PC went on or off battery) moves the plan the same way, and a
  // plan that got better releases the tier the earlier one was holding.
  const applyReport = (report: GpuReport) => {
    const before = plan;
    plan = startPlanFromGpu(report, hint);
    setSoftwareRendering(Boolean(plan.software));
    governor.setFloor(plan.floor);
    if (plan.tier === "lean" || (plan.tier === "balanced" && governor.tier() === "full"))
      governor.force(plan.tier);
    else if (index(plan.tier) < index(before.tier) && governor.tier() === before.tier)
      governor.force(plan.tier);
    if (!settling) applyTier(governor.tier());
    else publishStatus(applied, reasonNow());
    syncRate();
  };
  const index = (t: PerfTier) => ORDER.indexOf(t);
  const offProfile = subscribeHardwareProfile(() => {
    if (stopped) return;
    // A new profile follows a display or power change: the window may now be on a panel with another refresh rate, so
    // the best median learned on the old one is no reference any more (a 240 Hz median would judge every 60 Hz window
    // slow). The next good window learns it again.
    refMedianMs = 0;
    applyReport({ ...lastReport, profile: getHardwareProfile() });
  });
  if (e.probeGpu) {
    void e
      .probeGpu()
      .then((report) => {
        if (stopped) return;
        lastReport = report ?? null;
        if (report?.profile) setHardwareProfile(report.profile);
        applyReport(lastReport);
      })
      .catch(() => undefined);
  }

  // 2. Window in use: a short frame sample every few seconds, on the shared frame clock.
  const round = async () => {
    handle = null;
    if (stopped) return;
    if (booted && e.focused() && e.visible()) {
      longTasks = [];
      placedTasks = [];
      disturbed = false;
      routeChanged = false;
      reactedThisWindow = false;
      const ends: number[] = [];
      const frameMs = await e.sampleFrames(SAMPLE_MS, ends);
      if (stopped) return;
      const steady = !disturbed && e.focused() && e.visible();
      const sample: Sample = {
        frameMs,
        longTaskMs: longTasks,
        steady,
        windowMs: SAMPLE_MS,
        refMedianMs: refMedianMs || undefined,
      };
      lastStats = frameStats(frameMs, { steady });
      // A window that held a screen change measured the mounting, not the page: it counts as neither good nor bad.
      let verdict = routeChanged ? "idle" : judgeDrawing(sample, ends, placedTasks);
      if (verdict === "good" && lastStats.frames >= MIN_FRAMES && lastStats.medianMs > 0)
        refMedianMs = refMedianMs ? Math.min(refMedianMs, lastStats.medianMs) : lastStats.medianMs;
      // The FPS chip shows this same window (one sampler for the page): the frames really drawn, judged against this
      // display. A window that held a screen change or a focus change keeps the last reading.
      if (steady && !routeChanged)
        publishFrameReading(
          fpsReading(
            lastStats,
            refMedianMs,
            (e.epoch ?? Date.now)(),
            profileFrameCapHz(getHardwareProfile()),
            profileDisplayHz(getHardwareProfile()),
          ),
        );
      // A run in flight: the page is busy with its work, and the look must not change under it.
      if (verdict === "bad" && !reactedThisWindow && e.working?.()) verdict = "idle";
      // Slow frames while a model loads are the card being shared for a moment, not this page failing: the tier holds.
      if (verdict === "bad" && !reactedThisWindow && e.heavyWork) {
        const loading = await e.heavyWork().catch(() => false);
        if (stopped) return;
        if (loading) verdict = "idle";
      }
      // A freeze that already stepped the tier down inside this window is one bad window, not a second step.
      const next = governor.push(
        verdict,
        verdict === "bad" && !reactedThisWindow && isSevereSample(sample),
      );
      if (!settling) applyTier(next);
      // The main process reads the sample (resource governor, poll cadence); none while it says nothing.
      const report = routeChanged
        ? null
        : frameReportText(lastStats, applied, (e.epoch ?? Date.now)(), steady);
      if (report && !settling) e.root.dataset["fridayFrames"] = report;
      else delete e.root.dataset["fridayFrames"];
    } else delete e.root.dataset["fridayFrames"];
    if (!stopped) handle = e.setTimer(() => void round(), nextDelay());
  };
  const nextDelay = () =>
    e.now && e.now() - bootedAt < EARLY_WINDOW_MS ? EARLY_EVERY_MS : EVERY_MS;
  handle = e.setTimer(() => void round(), nextDelay());

  return () => {
    stopped = true;
    if (handle !== null) e.clearTimer(handle);
    if (settleHandle !== null) e.clearTimer(settleHandle);
    offFocus();
    offLong();
    offProfile();
    offPower();
    offBoot?.();
    offRoute?.();
    setFrameCeiling(0);
    setSoftwareRendering(false);
    delete e.root.dataset["fridaySettling"];
    delete e.root.dataset["fridayFrames"];
    e.root.classList.remove(UNFOCUSED_CLASS);
    applyTier("full");
    rate = 0;
    delete e.root.dataset["hudRate"];
  };
}
