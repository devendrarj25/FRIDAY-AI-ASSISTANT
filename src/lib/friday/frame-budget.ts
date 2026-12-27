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
import { onVisibleFrame, setFrameCap } from "./frame-clock";

export type PerfTier = "full" | "balanced" | "lean";
export type Verdict = "good" | "bad" | "idle";

/**
 * How much slower the UI refreshes poll on each tier (the shared poller multiplies an interval by it). The full tier
 * keeps today's cadence; a PC that already sheds decoration also reads less often. Same numbers as the main process
 * uses for its own readers (electron/perf-profile.cjs `CADENCE`).
 */
export const POLL_SCALE: Readonly<Record<PerfTier, number>> = { full: 1, balanced: 1.5, lean: 2 };
let liveTier: PerfTier = "full";
/** The governor tells the page which tier it draws in now (its hysteresis already keeps this from flapping). */
export function setLiveTier(tier: PerfTier): void {
  liveTier = tier;
}
export const pollScale = (): number => POLL_SCALE[liveTier];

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
  /** The tenth-percentile gap (ms): the display's own frame time, since even a page that drops frames lands many on vsync. */
  fastMs: number;
  /** Gaps of STALL_MS or more that were kept as stalls (only when the window did not resume from hidden). */
  stalls: number;
};

const EMPTY: FrameStats = {
  frames: 0,
  medianMs: 0,
  p95Ms: 0,
  droppedRatio: 0,
  maxMs: 0,
  fastMs: 0,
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
    fastMs: at(0.1),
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

/**
 * What the FPS chip shows: the frames the page really drew, from the frame times of the governor's own sample (one
 * sampler for the whole page), not a count of animation callbacks. `fps` is the median frame rate, `displayHz` the
 * display's own rate (the fastest steady gap seen), `droppedPct` the share of hitches, and `tone` how smooth that is
 * relative to this display: 120 fps on a 240 Hz panel is not "good", 60 fps on a 60 Hz panel is.
 */
export type FpsTone = "good" | "warn" | "bad";
export type FrameReading = {
  fps: number;
  displayHz: number;
  droppedPct: number;
  tone: FpsTone;
  /** The decorative frame cap of this PC (0 for none): the character and glass loops draw at most this often. */
  capHz: number;
  at: number;
};

/** A median this much slower than the display is still smooth (scheduling jitter, a 1-in-5 late frame). */
export const SMOOTH_RATIO = 1.25;
/** Under this many frames a second the page is slow on any display. */
export const FPS_FLOOR_BAD = 20;

/**
 * Turns one window's stats into the chip's reading. `displayHz` is the panel's own refresh rate from the hardware
 * profile (the main process reads it from the display): when it is known the page is judged against it, so a page held
 * at 40 frames on a 240 Hz panel reads "40 of 240 Hz" and bad, not good. Without it (the browser preview, an older shell)
 * `refMedianMs`, the best median this page has shown, and the window's own fast gap (p10) stand in for the display; a
 * page that is steadily slow then never shows a faster frame, which is why the measured rate is only the fallback.
 * Null for a window that says nothing (too few frames).
 */
export function fpsReading(
  stats: FrameStats,
  refMedianMs = 0,
  at = 0,
  capHz = 0,
  displayHz = 0,
): FrameReading | null {
  if (stats.frames < MIN_FRAMES || !(stats.medianMs > 0)) return null;
  const refs = [refMedianMs, stats.fastMs].filter((ms) => Number.isFinite(ms) && ms > 0);
  const ref =
    Number.isFinite(displayHz) && displayHz > 0
      ? 1000 / displayHz
      : refs.length
        ? Math.min(...refs)
        : stats.medianMs;
  const fps = Math.round(1000 / stats.medianMs);
  const ratio = stats.medianMs / ref;
  const tone: FpsTone =
    fps < FPS_FLOOR_BAD || stats.stalls > 0 || ratio > RELATIVE_SLOW
      ? "bad"
      : stats.droppedRatio <= DROPPED_RATIO_BAD && ratio <= SMOOTH_RATIO
        ? "good"
        : "warn";
  return {
    fps,
    displayHz: Math.round(1000 / ref),
    droppedPct: Math.max(0, Math.min(100, Math.round(stats.droppedRatio * 100))),
    tone,
    capHz: Number.isFinite(capHz) && capHz > 0 ? capHz : 0,
    at,
  };
}

let frameReading: FrameReading | null = null;
const readingListeners = new Set<() => void>();
/** The last reading (null until the page has been measured once). */
export const getFrameReading = (): FrameReading | null => frameReading;
/** The FPS chip subscribes here; the governor's sample is the only writer, so nothing else holds a frame open. */
export function subscribeFrameReading(fn: () => void): () => void {
  readingListeners.add(fn);
  return () => void readingListeners.delete(fn);
}
export function publishFrameReading(next: FrameReading | null): void {
  if (!next) return;
  frameReading = next;
  for (const fn of readingListeners) fn();
}
/** Tests start from no reading. */
export function resetFrameReading(): void {
  frameReading = null;
}

/**
 * The hardware profile the main process works out (electron/perf-profile.cjs) and sends with `gpu:status` and again on
 * a display or power change. Every field is optional: a missing or malformed one is an honest unknown and the page
 * falls back to what it measures itself. `blur` is the glass blur level that goes with the tier (styles.css reads the
 * tier class); `character` is the rig quality in the rig's own words.
 */
export type HardwareProfile = {
  id?: string | undefined;
  tier?: PerfTier | undefined;
  floor?: PerfTier | undefined;
  /** A ceiling for the decorative frame jobs, 0 for none. */
  frameCapHz?: number | undefined;
  blur?: "full" | "reduced" | "off" | undefined;
  /** A ceiling for the canvas pixel ratio, 0 for none. */
  dprCap?: number | undefined;
  character?: "high" | "balanced" | "battery" | undefined;
  reason?: string | undefined;
  /** The panel's own refresh rate (Hz, rounded), 0 or absent when unknown: the FPS chip's reference. */
  displayHz?: number | undefined;
} | null;

/** The part of `gpu:status` the page needs. `accelerated` is null while the card has not reported. */
export type GpuReport = {
  accelerated?: boolean | null;
  softwareReason?: string;
  guardSoftwareMode?: boolean;
  /** How the window is composited: "hardware", "software" or "unknown" (not reported yet, never read as software). */
  drawing?: string;
  profile?: HardwareProfile | undefined;
} | null;

export type StartPlan = {
  tier: PerfTier;
  floor: PerfTier;
  reason: string;
  /** The window is drawn by the processor, not the card (styles.css `no-gpu` follows it). */
  software?: boolean;
};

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
  const fromProfile = planFromProfile(report);
  if (fromProfile) return fromProfile;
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

const TIER_ORDER: readonly PerfTier[] = ["full", "balanced", "lean"];
const isTier = (value: unknown): value is PerfTier =>
  typeof value === "string" && (TIER_ORDER as readonly string[]).includes(value);
/** Profile ids that mean the window is drawn by the processor. */
const SOFTWARE_PROFILES = new Set(["software", "driver-fault", "graphics-off"]);

/** The profile's own answer, or null when the report carries none (or one the page cannot read): today's logic then decides. */
function planFromProfile(report: GpuReport): StartPlan | null {
  const profile = report?.profile;
  if (!profile || typeof profile !== "object" || !isTier(profile.tier)) return null;
  // "measured" at the full tier means the main process knew nothing about this PC: the page's own hint still decides.
  if (profile.id === "measured" && profile.tier === "full") return null;
  const fallback = gpuPlan(report);
  const floor = isTier(profile.floor) ? profile.floor : fallback.floor;
  const reason =
    typeof profile.reason === "string" && profile.reason ? profile.reason : fallback.reason;
  return {
    tier: profile.tier,
    floor,
    reason,
    software: SOFTWARE_PROFILES.has(String(profile.id)) || isSoftware(report),
  };
}

const isSoftware = (report: GpuReport): boolean =>
  Boolean(report && (report.accelerated === false || report.drawing === "software"));

function gpuPlan(report: GpuReport): StartPlan {
  if (isSoftware(report)) {
    // The first words are what the title strip always said; the compositing note is added only when the window is
    // drawn in software while the card still reports itself as in use.
    const reason = report?.guardSoftwareMode
      ? "software graphics after a driver fault"
      : report?.accelerated === false
        ? "graphics card not used"
        : "graphics card not used (window drawn in software)";
    return { tier: "lean", floor: "lean", reason, software: true };
  }
  if (report && report.accelerated === true) {
    return { tier: "full", floor: "full", reason: "graphics card in use" };
  }
  return { tier: "full", floor: "full", reason: "measured" };
}

/**
 * How often the HUD is drawn: 0 for every frame of the panel, 30 while the PC must save (the window is not the one in
 * use, battery, a page that measured itself slow), 15 where the processor draws the window. It is never stopped here.
 */
export type HudRate = 0 | 15 | 30;
export function hudRate(now: {
  software: boolean;
  focused: boolean;
  onBattery: boolean;
  tier: PerfTier;
}): HudRate {
  if (now.software) return 15;
  return !now.focused || now.onBattery || now.tier === "lean" ? 30 : 0;
}

let onBattery = false;
const powerListeners = new Set<() => void>();
export const isOnBattery = (): boolean => onBattery;
/** The main process says it (system-pressure.ts); the governor steps the HUD by it. */
export function setOnBattery(on: boolean): void {
  if (on === onBattery) return;
  onBattery = on;
  for (const fn of powerListeners) fn();
}
export function subscribePower(fn: () => void): () => void {
  powerListeners.add(fn);
  return () => void powerListeners.delete(fn);
}

/** A task that blocked the page: when it began (the frame clock's time) and how long it took. */
export type LongTask = { start: number; ms: number };
/**
 * The frame gaps of a window without those a blocking task explains (it covers half the gap or more). What is left is
 * how fast the window is drawn; what is taken out is the page being busy, which no lighter look would cure. `ends` are
 * the frame times the gaps end at.
 */
export function gapsWithoutTasks(
  gaps: readonly number[],
  ends: readonly number[],
  tasks: readonly LongTask[],
): number[] {
  if (!tasks.length || ends.length !== gaps.length) return [...gaps];
  return gaps.filter((gap, i) => {
    const end = ends[i] as number;
    const start = end - gap;
    const covered = tasks.reduce(
      (sum, task) =>
        sum + Math.max(0, Math.min(end, task.start + task.ms) - Math.max(start, task.start)),
      0,
    );
    return covered < gap / 2;
  });
}

/** The panel's refresh rate the profile carries, 0 when it is unknown or malformed. */
export function profileDisplayHz(profile: HardwareProfile | undefined): number {
  const hz = Number(profile?.displayHz);
  return Number.isFinite(hz) && hz > 0 && hz <= 1000 ? Math.round(hz) : 0;
}

/** A ceiling in frames per second from a profile; 0 (none) for an absent or malformed value. */
export function profileFrameCapHz(profile: HardwareProfile | undefined): number {
  const hz = Number(profile?.frameCapHz);
  return Number.isFinite(hz) && hz > 0 ? hz : 0;
}

/** The pixel ratio a canvas may use: the display's own, never above 2, and never above the profile's ceiling. */
export function canvasPixelRatio(
  deviceRatio: number,
  profile: HardwareProfile | undefined,
): number {
  const device = Number.isFinite(deviceRatio) && deviceRatio > 0 ? deviceRatio : 1;
  const cap = Number(profile?.dprCap);
  const limit = Number.isFinite(cap) && cap > 0 ? Math.min(2, cap) : 2;
  return Math.min(device, limit);
}

const QUALITY_ORDER = ["high", "balanced", "battery"] as const;
export type CharacterQuality = (typeof QUALITY_ORDER)[number];

/** The character quality: the lower of the owner's choice and the profile's (a profile without one changes nothing). */
export function lowerQuality(
  owner: CharacterQuality,
  profile: HardwareProfile | undefined,
): CharacterQuality {
  const wanted = profile?.character;
  if (!wanted || !QUALITY_ORDER.includes(wanted)) return owner;
  return QUALITY_ORDER[
    Math.max(QUALITY_ORDER.indexOf(owner), QUALITY_ORDER.indexOf(wanted))
  ] as CharacterQuality;
}

let hardwareProfile: HardwareProfile = null;
const profileListeners = new Set<() => void>();

export const getHardwareProfile = (): HardwareProfile => hardwareProfile;
export function subscribeHardwareProfile(fn: () => void): () => void {
  profileListeners.add(fn);
  return () => void profileListeners.delete(fn);
}

const PROFILE_KEYS = [
  "id",
  "tier",
  "floor",
  "frameCapHz",
  "blur",
  "dprCap",
  "character",
  "reason",
  "displayHz",
] as const;

/**
 * Takes the profile of this PC now (from `gpu:status` or a later push) and applies its frame cap to the shared clock.
 * The same answer again changes nothing and wakes nobody; an absent or malformed profile is ignored, so a missing
 * fact never takes a cap away or adds one.
 */
export function setHardwareProfile(next: HardwareProfile | undefined): void {
  if (!next || typeof next !== "object") return;
  const same =
    hardwareProfile !== null && PROFILE_KEYS.every((key) => hardwareProfile?.[key] === next[key]);
  if (same) return;
  hardwareProfile = next;
  const cap = profileFrameCapHz(next);
  setFrameCap(cap);
  markFrameCap(cap);
  for (const fn of profileListeners) fn();
}

/**
 * The page root carries `data-friday-frame-cap` while the profile caps the decoration (a 144 or 240 Hz panel, a weaker
 * tier), so the CSS loops under the glass blur (the ambient drift) step at a low rate there instead of re-blurring
 * every glass panel at the panel's rate. A 60 Hz full-tier PC has no cap and no attribute: nothing changes there.
 */
function markFrameCap(cap: number): void {
  if (typeof document === "undefined" || !document.documentElement) return;
  // A root without a dataset (a stub document, an embedder's bare element) has nothing to mark: the cap still holds.
  const data = document.documentElement.dataset as DOMStringMap | undefined;
  if (!data) return;
  if (cap > 0) data["fridayFrameCap"] = String(cap);
  else delete data["fridayFrameCap"];
}

/** Tests start from no profile and no cap. */
export function resetHardwareProfile(): void {
  hardwareProfile = null;
  setFrameCap(0);
  markFrameCap(0);
}

/**
 * One window of frame gaps on the shared frame clock. Resolves with what it collected after `ms` even if the window
 * went hidden meanwhile (a hidden window produces no frames, so the verdict is "idle"). `ends` takes the frame time
 * each gap ended at, for gapsWithoutTasks.
 */
export function sampleFrameGaps(
  ms: number,
  deps: {
    onFrame?: (job: (now: number) => void) => () => void;
    setTimer?: (fn: () => void, ms: number) => unknown;
    ends?: number[];
  } = {},
): Promise<number[]> {
  const onFrame = deps.onFrame ?? onVisibleFrame;
  const setTimer = deps.setTimer ?? ((fn, t) => setTimeout(fn, t));
  return new Promise((resolve) => {
    const gaps: number[] = [];
    let last = 0;
    let done = false;
    const off = onFrame((now) => {
      if (last) {
        gaps.push(now - last);
        deps.ends?.push(now);
      }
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
