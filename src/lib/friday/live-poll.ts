/**
 * One shared, visibility-aware poller.
 *
 * Panels that need a periodic refresh subscribe here instead of owning a
 * setInterval. Jobs with the same key share one fetch. A single timer wakes
 * for the earliest due job, nothing runs while the window is hidden, a job
 * that throws backs off (up to 8x its interval) and the timer is cleared as
 * soon as the last subscriber leaves. Nothing here touches `window` until a
 * subscription is made, so rendering on the server is safe.
 *
 * "Hidden" is the window's real visibility (visibility-store.ts: minimised, tray, covered, asleep), not only
 * `document.hidden`, because the window runs without background throttling. These are UI refreshes: services never
 * ride this poller.
 *
 * Start-up burst: many panels subscribe in the first seconds. Their first runs are staggered (about 150 ms apart,
 * capped), and a tick starts at most two due jobs, so the window never takes a dozen requests in one frame. The
 * kernel status job is the one exception: it answers the "is FRIDAY up" question and runs at once.
 *
 * Cadence follows the visual tier: after a run, the next one is due `every` times the tier's scale away (1 on the full
 * tier, 1.5 balanced, 2 lean, frame-budget.ts), so a PC that sheds decoration also reads less often. The first run, a
 * Refresh and the kernel status job are never slowed.
 */

import { pollScale } from "./frame-budget";
import { isUiVisible, visibilityStore } from "./visibility-store";

export type PollJob = () => void | Promise<void>;

/** Called on every run of a shared job: `error` is null on success. */
export type PollResult = (error: unknown) => void;

export type PollerEnv = {
  now: () => number;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
  hidden: () => boolean;
  onVisible: (fn: () => void) => () => void;
  /** Multiplies the pause after a run (clamped 1 to 3); absent means 1. */
  scale?: () => number;
};

type Entry = {
  key: string;
  job: PollJob;
  every: number;
  due: number;
  fails: number;
  running: boolean;
  listeners: Set<PollResult>;
};

const MAX_BACKOFF = 8;

/** First runs of jobs that subscribe in one burst are spread by this much each, up to STAGGER_CAP_MS. */
export const STAGGER_STEP_MS = 150;
export const STAGGER_CAP_MS = 1500;
/** Subscriptions closer together than this belong to one burst. */
const BURST_GAP_MS = 400;
/** At most this many due jobs start in one tick; the rest follow after TICK_GAP_MS. */
export const MAX_RUNS_PER_TICK = 2;
const TICK_GAP_MS = 50;
/** Jobs that answer "is FRIDAY up" run at once and do not count toward a burst. */
const IMMEDIATE_KEYS = new Set(["kernel.status"]);

export function backoffMs(every: number, fails: number): number {
  return every * Math.min(MAX_BACKOFF, 2 ** Math.max(0, fails));
}

const MAX_SCALE = 3;
/** The tier scale as a safe factor: a missing, NaN or sub-1 answer is 1. */
export function clampScale(value: number | undefined): number {
  return Number.isFinite(value) ? Math.min(MAX_SCALE, Math.max(1, value as number)) : 1;
}

export function createPoller(env: PollerEnv) {
  const entries = new Map<string, Entry>();
  let handle: unknown = null;
  let offVisible: (() => void) | null = null;
  let holdUntil = 0;
  let burstCount = 0;
  let lastSubscribeAt = Number.NEGATIVE_INFINITY;

  const stopTimer = () => {
    if (handle !== null) env.clearTimer(handle);
    handle = null;
  };

  const arm = () => {
    stopTimer();
    if (entries.size === 0 || env.hidden()) return;
    const next = Math.max(holdUntil, Math.min(...[...entries.values()].map((e) => e.due)));
    handle = env.setTimer(tick, Math.max(0, next - env.now()));
  };

  const run = async (e: Entry) => {
    if (e.running) return;
    e.running = true;
    let failure: unknown = null;
    try {
      await e.job();
      e.fails = 0;
    } catch (err) {
      e.fails += 1;
      failure = err ?? new Error("poll failed");
    } finally {
      for (const l of [...e.listeners]) l(failure);
      e.running = false;
      if (entries.get(e.key) === e) {
        const factor = IMMEDIATE_KEYS.has(e.key) ? 1 : clampScale(env.scale?.());
        e.due = env.now() + backoffMs(e.every, e.fails) * factor;
      }
      arm();
    }
  };

  /** Starts the due jobs, at most MAX_RUNS_PER_TICK of them, earliest first; the rest wait one short gap. */
  const runDue = () => {
    const now = env.now();
    const due = [...entries.values()].filter((e) => e.due <= now && !e.running);
    due.sort((a, b) => a.due - b.due);
    for (const e of due.slice(0, MAX_RUNS_PER_TICK)) void run(e);
    holdUntil = due.length > MAX_RUNS_PER_TICK ? now + TICK_GAP_MS : 0;
  };

  function tick() {
    handle = null;
    if (env.hidden()) return;
    runDue();
    arm();
  }

  const ensureVisibility = () => {
    if (offVisible) return;
    offVisible = env.onVisible(() => {
      if (env.hidden()) {
        stopTimer();
        return;
      }
      // Back on screen: refresh what went stale while hidden, then resume.
      runDue();
      arm();
    });
  };

  return {
    /**
     * Subscribe; the job first runs after `every` ms unless `immediate`. An immediate first run is staggered when
     * several jobs subscribe in one burst (see the file header).
     */
    subscribe(
      key: string,
      job: PollJob,
      every: number,
      onResult?: PollResult,
      immediate = true,
    ): () => void {
      let e = entries.get(key);
      if (!e) {
        const now = env.now();
        let first = every;
        if (immediate) {
          if (now - lastSubscribeAt > BURST_GAP_MS) burstCount = 0;
          lastSubscribeAt = now;
          first = IMMEDIATE_KEYS.has(key)
            ? 0
            : Math.min(STAGGER_CAP_MS, burstCount * STAGGER_STEP_MS);
          if (!IMMEDIATE_KEYS.has(key)) burstCount += 1;
        }
        e = {
          key,
          job,
          every,
          due: now + first,
          fails: 0,
          running: false,
          listeners: new Set(),
        };
        entries.set(key, e);
      } else {
        e.every = Math.min(e.every, every);
      }
      const listener: PollResult = onResult ?? (() => undefined);
      e.listeners.add(listener);
      ensureVisibility();
      arm();
      let left = true;
      return () => {
        if (!left) return;
        left = false;
        const cur = entries.get(key);
        if (!cur) return;
        cur.listeners.delete(listener);
        if (cur.listeners.size === 0) entries.delete(key);
        if (entries.size === 0) {
          stopTimer();
          offVisible?.();
          offVisible = null;
        } else arm();
      };
    },
    /** Run one job now (Refresh button), keeping its schedule. */
    async refresh(key: string): Promise<void> {
      const e = entries.get(key);
      if (e) await run(e);
    },
    size: () => entries.size,
    timers: () => (handle === null ? 0 : 1),
  };
}

const browserEnv = (): PollerEnv => ({
  now: () => Date.now(),
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  hidden: () => typeof document !== "undefined" && !isUiVisible(),
  scale: pollScale,
  onVisible: (fn) => {
    const off = visibilityStore.subscribe(fn);
    window.addEventListener("focus", fn);
    return () => {
      off();
      window.removeEventListener("focus", fn);
    };
  },
});

let shared: ReturnType<typeof createPoller> | null = null;

/** The app's one poller, created on first use in the browser. */
export function livePoller(): ReturnType<typeof createPoller> {
  shared ??= createPoller(browserEnv());
  return shared;
}
