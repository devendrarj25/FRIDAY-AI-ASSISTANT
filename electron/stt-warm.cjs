/**
 * The speech warm-up (start the Python worker, import the engine, load the model) as one shared run with a soft
 * deadline. A caller that asked for a warm status used to wait for the whole run: a cold Python, an antivirus scan and
 * a model load can take minutes on a small PC, and the voice line stayed on "preparing" with no stage and no end. Now
 * the first caller waits a bounded time, gets the status with a `loading` view (stage and seconds), and polls the light
 * status; the run goes on, a second caller joins it instead of starting another, and a failure still lands in the layers
 * where the poll reads it as a cause.
 *
 * Pure: the clock is injected.
 */
"use strict";

const SOFT_MS = 20_000;

function createWarmTracker({ now = Date.now, softMs = SOFT_MS } = {}) {
  let inflight = null;
  let stage = "";
  let since = 0;
  let stageSince = 0;
  let slow = false;

  /** The stage of the run ("engine", "waiting-slot", "model", ...); a new stage starts its own clock (stageElapsedMs). */
  function setStage(next) {
    if (!inflight) return;
    const value = String(next || "");
    if (value !== stage) stageSince = now();
    stage = value;
  }

  /** A step of the run missed its soft deadline: it is still going (slow, not dead), and the view says so. */
  function noteSlow() {
    if (inflight) slow = true;
  }

  /**
   * @param {() => Promise<unknown>} start  never rejects (it records its own failure)
   * @returns {Promise<{ settled: boolean }>}
   */
  async function run(start) {
    if (!inflight) {
      since = now();
      stageSince = since;
      stage = "engine";
      slow = false;
      inflight = Promise.resolve()
        .then(start)
        .catch(() => undefined)
        .finally(() => {
          inflight = null;
          stage = "";
        });
    }
    const current = inflight;
    let timer = null;
    const soft = new Promise((resolve) => {
      timer = setTimeout(() => resolve(false), softMs);
      timer.unref?.();
    });
    try {
      const settled = await Promise.race([current.then(() => true), soft]);
      return { settled };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** What a status carries while the run goes on; null when nothing is loading. */
  function view() {
    return inflight
      ? {
          stage,
          elapsedMs: Math.max(0, now() - since),
          stageElapsedMs: Math.max(0, now() - (stageSince || since)),
          ...(slow ? { slow: true } : {}),
        }
      : null;
  }

  /** Resolves when no warm is running (at once when none is): a caller that must go after the ear waits on this. */
  function idle() {
    return inflight ? inflight.then(() => undefined) : Promise.resolve();
  }

  return { run, view, setStage, noteSlow, idle, active: () => Boolean(inflight) };
}

module.exports = { createWarmTracker, SOFT_MS };
