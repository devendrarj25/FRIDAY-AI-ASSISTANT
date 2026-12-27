/**
 * Who gets the CPU first when the PC is busy.
 *
 * FRIDAY's own window must never wait behind her own AI work: a model that uses every core can starve the thread that
 * draws the window, and the whole app then feels frozen while the PC is nowhere near its limit. The fix is the
 * scheduler's priority, not a smaller workload:
 *
 *  - the local AI service (the Python kernel and what it starts) runs at BELOW_NORMAL. It still uses every core that
 *    nothing else wants, so a model is as fast as before on an idle PC, and it steps aside for the window, for a game
 *    and for everything else the owner is doing.
 *  - the live ear and the wake listener (the speech worker) are normal while a voice session listens and step aside like
 *    the rest outside it: FRIDAY must hear the owner exactly while the brain computes. Her voice is always normal, or a
 *    reply would break up between two sentences. Neither ever goes to the lowest class under load.
 *  - FRIDAY's window processes (main, renderer, GPU) run at ABOVE_NORMAL while the window is the one in use and go
 *    back to NORMAL when it is not, so FRIDAY never competes with a game that has the screen.
 *
 * On Windows `os.setPriority` maps to the six priority classes and raising to ABOVE_NORMAL or lowering to BELOW_NORMAL
 * needs no administrator rights (only HIGHEST does). Every call is best effort: a refused call is logged and FRIDAY
 * runs as before. FRIDAY_PRIORITY=0 turns the whole thing off.
 */
"use strict";

const os = require("node:os");

function levels(osModule = os) {
  const p = (osModule.constants && osModule.constants.priority) || {};
  return {
    below: p.PRIORITY_BELOW_NORMAL ?? 10,
    normal: p.PRIORITY_NORMAL ?? 0,
    above: p.PRIORITY_ABOVE_NORMAL ?? -7,
  };
}

function enabled(env = process.env) {
  // The CI harnesses (readiness, boot self-test) run on small hosted machines with no graphics card: nothing there
  // may change how fast the AI service starts, so the gate stays deterministic.
  if (env.FRIDAY_READINESS === "1" || env.FRIDAY_BOOT_SELFTEST) return false;
  return String(env.FRIDAY_PRIORITY ?? "1") !== "0";
}

/** Sets one process; never throws. Returns true when the call was accepted. */
function setOne(pid, level, { osModule = os, log = () => {} } = {}) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    osModule.setPriority(pid, level);
    return true;
  } catch (error) {
    log(`priority of ${pid} not changed: ${String((error && error.message) || error)}`);
    return false;
  }
}

/**
 * The roles whose processes step aside for the window from the moment they start. Not the kernel (it needs every bit of
 * CPU while it starts and the boot screen waits for it: it is lowered once it answers), not speech output and not the
 * owner's own terminal.
 */
const BACKGROUND_ROLES = new Set([
  "stt",
  "wake",
  "sandbox",
  "plugin",
  "plugin-worker",
  "installer",
  "mcp",
  "runner",
  "engine",
  "worker",
]);

/** The workers of the ear: they serve the owner live while a voice session listens, and are background work otherwise. */
const EAR_ROLES = new Set(["stt", "wake"]);

/** The processes that draw FRIDAY's window: the main process, the GPU process and the renderers. */
function uiPids(metrics, ownPid = process.pid) {
  const pids = new Set([ownPid]);
  for (const entry of Array.isArray(metrics) ? metrics : []) {
    if (entry && ["Browser", "GPU", "Tab"].includes(entry.type) && Number.isInteger(entry.pid)) {
      pids.add(entry.pid);
    }
  }
  return [...pids];
}

/**
 * The window's process list (main, GPU, renderers) is read from Electron's metrics, which asks every process: it is kept
 * this long, and a focus change that finds the same state and a fresh list does no work at all. A process that appears
 * or goes (a crashed renderer, a new window) calls `refresh()` to drop the list.
 */
const PID_TTL_MS = 10_000;

function createPriorityManager({
  getMetrics = () => [],
  osModule = os,
  env = process.env,
  log = () => {},
  platform = process.platform,
  schedule = (fn) => setImmediate(fn),
  now = Date.now,
  pidTtlMs = PID_TTL_MS,
} = {}) {
  const on = enabled(env) && platform === "win32";
  const level = levels(osModule);
  let focused = false;
  let pending = false;
  let pids = null;
  let pidsAt = 0;
  /** What was last applied to `pids` (true raised, false normal), or null when nothing has been. */
  let applied = null;
  /** The ear workers FRIDAY started (pid to role), and whether a voice session listens now. */
  const ears = new Map();
  let voiceLive = false;
  return {
    enabled: on,
    /**
     * An ear worker started: normal while a voice session listens, below normal otherwise. Returns true when it is one
     * of the ears (the caller then keeps it out of the background yield while `voiceLive`).
     */
    trackEar(pid, role) {
      if (!EAR_ROLES.has(role) || !Number.isInteger(pid) || pid <= 0) return false;
      ears.set(pid, role);
      if (on) setOne(pid, voiceLive ? level.normal : level.below, { osModule, log });
      return true;
    },
    untrackEar(pid) {
      ears.delete(pid);
    },
    /** A voice session starts or stops listening: every ear worker moves with it. Returns the pids that were moved. */
    setVoiceLive(live) {
      const next = Boolean(live);
      if (next === voiceLive) return [];
      voiceLive = next;
      const moved = [...ears.keys()];
      if (on)
        for (const pid of moved)
          setOne(pid, voiceLive ? level.normal : level.below, { osModule, log });
      if (moved.length) log(`the ear runs at ${voiceLive ? "normal" : "below-normal"} priority`);
      return moved;
    },
    isVoiceLive: () => voiceLive,
    /** The local AI service steps aside for the window and for everything else. */
    lowerKernel(pid) {
      return this.lowerChild(pid, "AI service");
    },
    /** Any worker FRIDAY starts (language model server, Ollama, a speech worker) steps aside the same way. Never the window. */
    lowerChild(pid, label = "worker") {
      if (!on || pid === process.pid) return false;
      const ok = setOne(pid, level.below, { osModule, log });
      if (ok)
        log(`${label} ${pid} runs at below-normal priority (the window and games come first)`);
      return ok;
    },
    /**
     * The window is in use (true) or something else is (false). The process list is read and applied after the caller
     * returns (a taskbar restore or a focus event never waits for it), and only the last state is applied.
     */
    setUiFocus(isFocused) {
      if (!on) return false;
      focused = Boolean(isFocused);
      // Same state as the last one applied, with a list that is still fresh: nothing to read, nothing to set.
      if (!pending && applied === focused && pids && now() - pidsAt < pidTtlMs) return true;
      if (pending) return true;
      pending = true;
      let any = false;
      let ranNow = false;
      let inline = true;
      schedule(() => {
        pending = false;
        const target = focused ? level.above : level.normal;
        if (!pids || now() - pidsAt >= pidTtlMs) {
          pids = uiPids(getMetrics());
          pidsAt = now();
        }
        for (const pid of pids) {
          if (setOne(pid, target, { osModule, log })) any = true;
        }
        applied = focused;
        if (inline) ranNow = true;
      });
      inline = false;
      // Applied at once only under a synchronous scheduler (a test); otherwise it is queued and the answer is "yes".
      return ranNow ? any : true;
    },
    /** The window's process list changed (a renderer crashed or a window opened): read it again at the next change. */
    refresh() {
      pids = null;
      applied = null;
    },
    isFocused: () => focused,
  };
}

module.exports = {
  BACKGROUND_ROLES,
  EAR_ROLES,
  PID_TTL_MS,
  createPriorityManager,
  uiPids,
  levels,
  enabled,
  setOne,
};
