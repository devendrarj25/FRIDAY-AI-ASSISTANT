/**
 * When may a wait for the local AI service stop waiting?
 *
 * A wait that starts before the kernel process has been spawned (the window is up, the folder is being
 * rediscovered, the previous kernel is still being stopped) must keep waiting. It used to give up at once
 * because "no process and not ready" looked the same as "the process died", so a restart reported
 * "kernel did not answer /health" and the first remote call failed with "local AI service is unavailable"
 * although the kernel was about to start. Only a known failure, or a process that was spawned and then died,
 * ends the wait early.
 */

/**
 * @param {{ kernel: unknown, kernelReady: boolean, kernelStartPromise: unknown, kernelFailure: string, bootPending: boolean }} state
 * @returns {boolean} true when waiting is pointless
 */
function shouldStopWaiting(state) {
  const { kernel, kernelReady, kernelStartPromise, kernelFailure, bootPending } = state;
  if (kernelReady) return false;
  // A start is on its way: the process is not there yet, but it will be.
  if (bootPending) return false;
  if (kernel) return false;
  // Spawned earlier, now gone, and nothing is restarting it: waiting cannot help.
  if (kernelStartPromise) return false;
  return true;
}

/** True when a known spawn or configuration failure already explains why there is no kernel. */
function hasKnownFailure(state) {
  return !state.kernelReady && !state.kernel && !state.kernelStartPromise && !state.bootPending
    ? Boolean(state.kernelFailure)
    : false;
}

/**
 * The follower: one per spawned kernel. The 15 to 20 s waits above end on a slow PC while the kernel is still
 * importing, and nothing else asked again, so the window stayed on "not connected" until some page made a call.
 * The follower keeps asking, with a growing pause, for a budget that scales with the PC's tier, so a late kernel
 * connects by itself; it reports honest states (starting, slow, ready, stuck, unresponsive) and the tail of the
 * kernel's own log as the cause. After it was ready, it watches /health: a kernel that is alive but answers nothing
 * for several probes in a row is reported once, so the caller can restart it.
 *
 * Pure: the clock, the pause, the probe and every reaction are injected, so a test can run 150 s in no time.
 */
const START_BUDGET_MS = { T0: 150_000, T1: 90_000, T2: 60_000, T3: 60_000 };
const SLOW_AFTER_MS = 20_000;

function startBudgetMs(tier) {
  return START_BUDGET_MS[String(tier || "")] || START_BUDGET_MS.T1;
}

/**
 * @param {{
 *   probe: () => Promise<boolean>,
 *   watchProbe?: () => Promise<boolean>,
 *   isCurrent: () => boolean,
 *   first?: Promise<boolean> | null,
 *   now?: () => number,
 *   sleep?: (ms: number) => Promise<void>,
 *   budgetMs?: number,
 *   minDelayMs?: number,
 *   maxDelayMs?: number,
 *   watchEveryMs?: number,
 *   unresponsiveAfter?: number,
 *   onStatus?: (s: { state: string, elapsedMs: number }) => void,
 *   onReady?: (s: { elapsedMs: number }) => void,
 *   onStuck?: (s: { elapsedMs: number }) => void,
 *   onUnresponsive?: (s: { elapsedMs: number, readyForMs: number, failures: number }) => void,
 * }} deps
 */
function createKernelFollower(deps) {
  const {
    probe,
    watchProbe = probe,
    isCurrent,
    first = null,
    now = Date.now,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    budgetMs = START_BUDGET_MS.T1,
    minDelayMs = 250,
    maxDelayMs = 2000,
    watchEveryMs = 5000,
    unresponsiveAfter = 6,
    onStatus = () => undefined,
    onReady = () => undefined,
    onStuck = () => undefined,
    onUnresponsive = () => undefined,
  } = deps;
  let stopped = false;
  const safe = (fn, arg) => {
    try {
      fn(arg);
    } catch {
      /* a reaction that throws never ends the follower */
    }
  };

  async function run() {
    const started = now();
    let delay = minDelayMs;
    let up = false;
    if (first) up = Boolean(await first.catch(() => false));
    while (!up) {
      if (stopped || !isCurrent()) return { state: "gone" };
      const elapsedMs = now() - started;
      if (await probe().catch(() => false)) {
        up = true;
        break;
      }
      if (stopped || !isCurrent()) return { state: "gone" };
      const waited = now() - started;
      if (waited >= budgetMs) {
        safe(onStuck, { elapsedMs: waited });
        return { state: "stuck" };
      }
      safe(onStatus, {
        state: elapsedMs >= SLOW_AFTER_MS ? "slow" : "starting",
        elapsedMs: waited,
      });
      await sleep(delay);
      delay = Math.min(maxDelayMs, Math.round(delay * 1.5));
    }
    const readyAt = now();
    safe(onReady, { elapsedMs: readyAt - started });
    let failures = 0;
    while (!stopped && isCurrent()) {
      await sleep(watchEveryMs);
      if (stopped || !isCurrent()) break;
      if (await watchProbe().catch(() => false)) {
        failures = 0;
        continue;
      }
      failures += 1;
      if (failures >= unresponsiveAfter) {
        safe(onUnresponsive, { elapsedMs: now() - started, readyForMs: now() - readyAt, failures });
        return { state: "unresponsive" };
      }
    }
    return { state: "gone" };
  }

  return {
    run,
    stop() {
      stopped = true;
    },
  };
}

module.exports = {
  shouldStopWaiting,
  hasKnownFailure,
  createKernelFollower,
  startBudgetMs,
  START_BUDGET_MS,
  SLOW_AFTER_MS,
};
