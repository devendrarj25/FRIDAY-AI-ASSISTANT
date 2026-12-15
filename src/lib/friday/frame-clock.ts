/**
 * One animation clock for the voice stage and the companion.
 *
 * Jobs share a single requestAnimationFrame. The clock does not fire while
 * the window is hidden, so a minimised FRIDAY does not keep drawing. Age
 * labels use the one-second clock and write text directly, which keeps the
 * neural graphic from rendering on a timer.
 *
 * A job that only decorates (the character, a glow) may ask for a ceiling: `{ maxHz }` for its own, `decorative` to
 * follow the two shared ones, the hardware profile's cap (a 240 Hz panel is not drawn at 240) and the lower ceiling of
 * a window that is visible but not in use. A job with no option runs on every frame: the samplers that measure the
 * page, and anything that carries voice, never wait on a ceiling.
 */

type Tick = (now: number) => void;

export type FrameJobOptions = {
  /** This job's own ceiling in frames per second; 0 or absent for none. */
  maxHz?: number;
  /** Follow the shared profile cap and the unfocused ceiling. */
  decorative?: boolean;
};

type FrameJob = { options: FrameJobOptions; last: number };

/** A frame may land this much earlier than the gap and still run, so a ceiling at the display's own rate never skips. */
const GAP_TOLERANCE_MS = 1;

const frameJobs = new Map<Tick, FrameJob>();
let profileCapHz = 0;
let ceilingHz = 0;
const secondJobs = new Set<Tick>();
let raf = 0;
let secondTimer = 0;
let listening = false;
let hiddenRead = (): boolean => typeof document !== "undefined" && Boolean(document.hidden);

function hidden(): boolean {
  return hiddenRead();
}

function ensureVisibility(): void {
  if (listening || typeof document === "undefined") return;
  document.addEventListener("visibilitychange", () => {
    if (hidden()) {
      if (raf && typeof cancelAnimationFrame === "function") cancelAnimationFrame(raf);
      raf = 0;
      stopSecond();
      return;
    }
    armFrame();
    armSecond();
  });
  listening = true;
}

const validHz = (hz: number | undefined): number =>
  typeof hz === "number" && Number.isFinite(hz) && hz > 0 ? hz : 0;

/** The lowest ceiling that applies to a job, in frames per second; 0 when nothing limits it. */
function ceilingFor(options: FrameJobOptions): number {
  const limits = [validHz(options.maxHz)];
  if (options.decorative) limits.push(profileCapHz, ceilingHz);
  const active = limits.filter((hz) => hz > 0);
  return active.length ? Math.min(...active) : 0;
}

function runJobs(now: number): void {
  for (const [job, state] of frameJobs) {
    const hz = ceilingFor(state.options);
    if (hz > 0 && state.last > 0 && now - state.last < 1000 / hz - GAP_TOLERANCE_MS) continue;
    state.last = now;
    job(now);
  }
}

function frameLoop(now: number): void {
  raf = 0;
  if (hidden() || frameJobs.size === 0) return;
  runJobs(now);
  if (frameJobs.size && !hidden()) armFrame();
}

function armFrame(): void {
  if (raf || hidden() || frameJobs.size === 0) return;
  if (typeof requestAnimationFrame !== "function") return;
  raf = requestAnimationFrame(frameLoop);
}

function stopSecond(): void {
  if (secondTimer && typeof window !== "undefined") window.clearInterval(secondTimer);
  secondTimer = 0;
}

function armSecond(): void {
  if (secondTimer || hidden() || secondJobs.size === 0) return;
  if (typeof window === "undefined") return;
  secondTimer = window.setInterval(() => {
    if (hidden()) {
      stopSecond();
      return;
    }
    const now = Date.now();
    for (const job of secondJobs) job(now);
  }, 1000);
}

/** Draw callback. Paused while the document is hidden. Without options it runs on every frame. */
export function onVisibleFrame(job: Tick, options: FrameJobOptions = {}): () => void {
  ensureVisibility();
  frameJobs.set(job, { options, last: 0 });
  armFrame();
  return () => {
    frameJobs.delete(job);
    if (!frameJobs.size && raf && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(raf);
      raf = 0;
    }
  };
}

/** One-second callback for text that must move without a React render. */
export function onVisibleSecond(job: Tick): () => void {
  ensureVisibility();
  secondJobs.add(job);
  armSecond();
  return () => {
    secondJobs.delete(job);
    if (!secondJobs.size) stopSecond();
  };
}

/**
 * The hardware profile's frame cap (frames per second, 0 for none) for the jobs that asked to follow it. The page sets
 * it from `gpu:status` and from the profile pushes (display and power changes).
 */
export function setFrameCap(hz: number): void {
  profileCapHz = validHz(hz);
}

/**
 * A lower ceiling for the jobs that follow it, while the window is visible but not the one in use (0 lifts it). Hidden
 * windows need none: the clock does not tick at all.
 */
export function setFrameCeiling(hz: number): void {
  ceilingHz = validHz(hz);
}

/** Tests replace the visibility read. Production uses document.hidden. */
export function setFrameClockHidden(read: () => boolean): void {
  hiddenRead = read;
}

/** Run one visible frame. Returns 0 while hidden or while nobody is drawing. */
export function pumpFrameClock(now: number): number {
  if (hidden() || frameJobs.size === 0) return 0;
  runJobs(now);
  return frameJobs.size;
}

/** Run one visible second. Returns 0 while hidden. */
export function pumpSecondClock(now: number): number {
  if (hidden() || secondJobs.size === 0) return 0;
  for (const job of secondJobs) job(now);
  return secondJobs.size;
}

export function frameClockJobCount(): number {
  return frameJobs.size;
}

export function resetFrameClock(): void {
  if (raf && typeof cancelAnimationFrame === "function") cancelAnimationFrame(raf);
  raf = 0;
  stopSecond();
  frameJobs.clear();
  secondJobs.clear();
  profileCapHz = 0;
  ceilingHz = 0;
  hiddenRead = () => typeof document !== "undefined" && Boolean(document.hidden);
}

/** The FPS chip measures one short window, then lets the frame clock go idle until the next one. */
export const FPS_WINDOW_MS = 1000;
export const FPS_PAUSE_MS = 4000;

/**
 * Measures frames per second in short windows (1 s every 5 s) instead of holding a permanent animation frame
 * request open, so a page with nothing animating lets the compositor sleep. `setTimer` is injectable for tests.
 */
export function startFpsSampler(
  report: (fps: number) => void,
  setTimer: (fn: () => void, ms: number) => unknown = (fn, ms) => setTimeout(fn, ms),
  clearTimer: (handle: unknown) => void = (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
): () => void {
  let stopped = false;
  let timer: unknown = null;
  let off: (() => void) | null = null;

  const measure = () => {
    timer = null;
    if (stopped) return;
    let first = -1;
    let frames = 0;
    off = onVisibleFrame((t) => {
      if (first < 0) {
        first = t;
        return;
      }
      frames += 1;
      if (t - first >= FPS_WINDOW_MS) {
        report(Math.round((frames * 1000) / (t - first)));
        off?.();
        off = null;
        if (!stopped) timer = setTimer(measure, FPS_PAUSE_MS);
      }
    });
  };
  measure();
  return () => {
    stopped = true;
    off?.();
    off = null;
    if (timer !== null) clearTimer(timer);
  };
}
