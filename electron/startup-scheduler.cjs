/**
 * The staged start of FRIDAY: what runs when, on which kind of PC, and never on top of the owner's first clicks.
 *
 * Everything the main process starts after the window exists used to run in one burst on the one thread that also
 * serves the window's messages, so the window looked frozen for tens of seconds. The start is now four stages:
 *
 *   0  first paint        the first window (the preload popup) and the real window, nothing else
 *   1  interactive        the folder, settings and the handlers the first screen needs
 *   2  essential          the local AI service (kernel), its health check; the boot screen ends here
 *   3  deferred           scans, probes, plugins, watchers, catalogue and update checks, local engines, warm-ups
 *
 * Stage 3 starts behind an idle gate: the owner has not touched the window for a moment, the event loop is not
 * lagging (three quiet samples in a row), and the PC is not busy (battery saver, a game on screen, memory pressure).
 * While the PC is busy the next task waits with an exponential delay (1 s, 2 s, 4 s ... 60 s). Each task declares a
 * cost class (spawn, disk, gpu, net, cpu); a class never runs more tasks at once than its cap, and the caps and delays
 * come from the PC's tier (8 GB and CPU only up to 32 to 64 GB with a big card): every tier keeps the same order, only
 * the delays and the caps change. Pure: the clock, timers, the lag reader and the busy check are injected.
 *
 * A tier also holds some cost classes back until a gate opens (`holdUntilReady`, `holdUntilKernel`): a small PC keeps
 * process spawns and disk scans out of the owner's first minute until FRIDAY is ready, a strong one starts them once the
 * kernel answers (or after a short wait), and the background self-index waits for ready on every tier. A gate never holds
 * for ever: each has a time limit measured from the start of stage 3. The gates are off unless the caller creates the
 * scheduler with `gated: true` and reports `markKernelHealthy()` and `markReady()`.
 */
"use strict";

const GIB = 1024 ** 3;

/** The tier a PC belongs to: T0 small or CPU only, T1 the common 16 GB PC with a modest card, T2 strong, T3 workstation. */
function tierFor({ ramBytes = 0, ramGb = ramBytes / GIB, vramGb = 0, gpu = vramGb > 0 } = {}) {
  const ram = Number(ramGb) || 0;
  const vram = Number(vramGb) || 0;
  if (ram > 0 && ram < 12) return "T0";
  if (!gpu && ram < 16) return "T0";
  if (ram >= 32 && vram >= 12) return "T3";
  if (ram >= 16 && vram >= 8) return "T2";
  return "T1";
}

/** The tier from a hardware probe result (electron/hardware.cjs): memory, the best card's video memory, the backend. */
function tierFromHardware(hw) {
  const ramGb = Number(hw && hw.memory && hw.memory.totalGb) || 0;
  const card = hw && Array.isArray(hw.gpus) ? hw.gpus[0] : null;
  const vramGb = card && Number(card.vramTotalMb) > 0 ? Number(card.vramTotalMb) / 1024 : 0;
  const gpu = Boolean(hw && hw.plan && hw.plan.backend === "gpu") || vramGb >= 2;
  return tierFor({ ramGb, vramGb, gpu });
}

/**
 * Logical processors at or under this are a "few cores" PC. The one number for both answers to "how strong is this PC":
 * the first-launch hint before any probe (electron/pre-ready.cjs, which starts such a PC in T0) and the scheduler's own
 * limits after it (`constraintsFrom`), so a PC never counts as few-core in one place and not in the other.
 */
const FEW_CORES = 4;

/**
 * Limits that depend on facts a tier does not carry, read by the scheduler only (a tier keeps its meaning for model
 * residency and the chat tiers): `fewCores` keeps one CPU task at a time, `hdd` keeps process spawns and disk scans to
 * one at a time and out of the first minute (they wait for FRIDAY ready like a common PC's). An unknown fact limits
 * nothing: `media` is "ssd", "hdd", "scm" or null when Windows did not say.
 */
function constraintsFrom({ cores = 0, media = null } = {}) {
  const logical = Number(cores) || 0;
  return { fewCores: logical > 0 && logical <= FEW_CORES, hdd: media === "hdd" };
}

/**
 * What each tier allows. `idleMs` is how long the owner has been quiet before stage 3 starts. `holdUntilReady` lists the
 * cost classes that wait for FRIDAY ready, `holdUntilKernel` those that wait for the kernel's health answer (ready
 * implies it). "self-index" is the background index of FRIDAY's own source: low priority, after ready on every tier.
 * `warmAt` is when the speech and chat-model warm-ups start (electron/boot-warm.cjs): "spawn" is right after the kernel
 * process is spawned, so they load beside its import; "ready" is once FRIDAY is ready, so a small or common PC never
 * shares its memory and disk between the kernel import and a model load. `warmBudgetMs` is how long a warm-up stage may
 * stay "working" before it is reported as still loading in the background (0: that warm-up never runs on this tier).
 */
const TIER_POLICY = {
  T0: {
    idleMs: 5000,
    caps: { spawn: 1, disk: 1, gpu: 1, net: 1, cpu: 1, "self-index": 1 },
    holdUntilReady: ["spawn", "disk", "self-index"],
    holdUntilKernel: [],
    autoStartEngines: false,
    warmModels: false,
    pluginsLazy: true,
    modelWarmIdleMs: Infinity,
    warmAt: "ready",
    warmBudgetMs: { voice: 120_000, model: 0 },
  },
  T1: {
    idleMs: 2500,
    caps: { spawn: 2, disk: 1, gpu: 1, net: 2, cpu: 2, "self-index": 1 },
    holdUntilReady: ["spawn", "disk", "self-index"],
    holdUntilKernel: [],
    autoStartEngines: true,
    warmModels: true,
    pluginsLazy: false,
    modelWarmIdleMs: 10_000,
    warmAt: "ready",
    warmBudgetMs: { voice: 90_000, model: 45_000 },
  },
  T2: {
    idleMs: 1500,
    caps: { spawn: 3, disk: 2, gpu: 1, net: 2, cpu: 3, "self-index": 1 },
    holdUntilReady: ["self-index"],
    holdUntilKernel: ["spawn", "disk"],
    autoStartEngines: true,
    warmModels: true,
    pluginsLazy: false,
    modelWarmIdleMs: 6000,
    warmAt: "spawn",
    warmBudgetMs: { voice: 60_000, model: 30_000 },
  },
  T3: {
    idleMs: 1000,
    caps: { spawn: 4, disk: 2, gpu: 2, net: 3, cpu: 4, "self-index": 1 },
    holdUntilReady: ["self-index"],
    holdUntilKernel: ["spawn", "disk"],
    autoStartEngines: true,
    warmModels: true,
    pluginsLazy: false,
    modelWarmIdleMs: 3000,
    warmAt: "spawn",
    warmBudgetMs: { voice: 60_000, model: 30_000 },
  },
};

/** The milestones every start records, in the order they happen (the owner's slow start can be read back later). */
const MILESTONES = [
  "bootstrap",
  "splash-created",
  "process-start",
  "main-loaded",
  "app-ready",
  "secrets-ready",
  "session-ready",
  "root-resolved",
  "folder-ready",
  "data-steps-done",
  "boot-sync-done",
  "splash-shown",
  "window-created",
  "ready-to-show",
  "window-shown",
  "renderer-loaded",
  "kernel-ready",
  "voice-warm-start",
  "voice-warm-done",
  "speaker-warm-start",
  "speaker-warm-done",
  "model-warm-start",
  "model-warm-done",
  "interactive",
  "deferred-start",
  "deferred-done",
];

/** The longest a class waits for FRIDAY ready or for the kernel, from the start of stage 3. Never starves the work. */
const READY_HOLD_MAX_MS = 90_000;
const KERNEL_HOLD_MAX_MS = 20_000;

const BACKOFF_FIRST_MS = 1000;
const BACKOFF_MAX_MS = 60_000;
const QUIET_SAMPLES = 3;

function createStartupScheduler({
  now = Date.now,
  setTimer = setTimeout,
  readLag = () => ({ p99Ms: 0, maxMs: 0 }),
  isBusy = () => false,
  lastInputAt = () => 0,
  // True while the boot screen is up: the owner's clicks and keys then do not hold the deferred work back (there is
  // nothing for them to be disturbed by yet, and the boot screen leaves when FRIDAY is ready, not when the owner is idle).
  isBooting = () => false,
  tier = "T1",
  // Off until the caller reports the kernel and FRIDAY ready (markKernelHealthy, markReady): a gate with nobody to open
  // it would only wait for its time limit. On, the tier's hold lists apply.
  gated = false,
  lagBudgetMs = 50,
  log = () => {},
  startedAt = now(),
  onMilestone = null,
} = {}) {
  let currentTier = TIER_POLICY[tier] ? tier : "T1";
  let constraints = constraintsFrom();
  const timeline = [];
  const tasks = [];
  const running = new Map();
  const finished = new Set();
  let quiet = 0;
  let deferredStarted = false;
  let pumping = false;
  let backoffMs = 0;
  let ready = false;
  let kernelHealthy = false;
  let deferredAt = 0;

  const policy = () => TIER_POLICY[currentTier];

  // The gate reads the loop's lag from the scheduler's own timers: a timer armed for N ms that fires late by D ms says
  // the loop was blocked for about D ms just now, which a 10 s histogram (electron/loop-lag.cjs) cannot say.
  let driftMs = 0;
  function arm(fn, ms) {
    const expectedAt = now() + ms;
    const timer = setTimer(() => {
      driftMs = Math.max(0, now() - expectedAt);
      fn();
    }, ms);
    if (timer && timer.unref) timer.unref();
    return timer;
  }

  /** Records a milestone now, or at `at` (ms since the epoch) for one the bootstrap entry noted before this module ran. */
  function milestone(name, extra, at) {
    const when = Number.isFinite(at) ? at : now();
    const row = { name: String(name), ms: Math.max(0, Math.round(when - startedAt)) };
    if (extra && typeof extra === "object") row.extra = extra;
    timeline.push(row);
    if (Number.isFinite(at)) timeline.sort((a, b) => a.ms - b.ms);
    // The stall journal names the phase a stall happened in by the last milestone.
    if (typeof onMilestone === "function") {
      try {
        onMilestone(row.name);
      } catch {
        /* a hook never stops a milestone */
      }
    }
    return row;
  }

  /** One compact line for the log: `app-ready 312 · window-shown 1408 · ...`. */
  function summaryLine() {
    return timeline.map((row) => `${row.name} ${row.ms}`).join(" · ");
  }

  function setTier(next) {
    if (TIER_POLICY[next]) currentTier = next;
    return currentTier;
  }

  /** The PC's own limits (`constraintsFrom`): a new probe replaces them; anything but the two flags is ignored. */
  function setConstraints(next) {
    constraints = constraintsFrom();
    if (next && typeof next === "object") {
      constraints = { fewCores: next.fewCores === true, hdd: next.hdd === true };
    }
    return constraints;
  }

  /** How many tasks of a class may run at once: the tier's cap, lowered by the PC's limits. */
  function capFor(cost) {
    const cap = policy().caps[cost];
    if (constraints.hdd && (cost === "disk" || cost === "spawn")) return Math.min(cap, 1);
    if (constraints.fewCores && cost === "cpu") return Math.min(cap, 1);
    return cap;
  }

  /** Whether the PC is calm enough for the next deferred task right now. */
  function calm() {
    if (isBusy()) return { ok: false, reason: "busy" };
    const idleFor = now() - Number(lastInputAt() || 0);
    if (!isBooting() && idleFor < policy().idleMs) return { ok: false, reason: "input" };
    if (driftMs > lagBudgetMs) {
      driftMs = 0;
      quiet = 0;
      return { ok: false, reason: "lag" };
    }
    quiet += 1;
    if (quiet < QUIET_SAMPLES) return { ok: false, reason: "sampling" };
    return { ok: true, reason: "" };
  }

  /**
   * Declares a deferred task: `{ id, label, cost, minTier, run }`. `cost` is one of spawn, disk, gpu, net, cpu.
   * A task whose `minTier` is above this PC's tier is skipped (counted as done, never started).
   */
  function define(task) {
    if (!task || !task.id || typeof task.run !== "function") {
      throw new Error("a scheduled task needs an id and a run function");
    }
    tasks.push({
      id: String(task.id),
      label: String(task.label || task.id),
      cost: policy().caps[task.cost] ? task.cost : "cpu",
      minTier: TIER_POLICY[task.minTier] ? task.minTier : "T0",
      run: task.run,
      state: "queued",
    });
    // A task defined after the deferred start (a folder switch during a slow start) must not wait for a pump that has
    // already finished: the finished mark is cleared and the pump re-armed.
    if (deferredStarted) {
      finished.delete("all");
      arm(pump, 0);
    }
    return task.id;
  }

  const tierRank = (name) => Number(String(name).slice(1));

  /** Whether a gate of this tier still holds the class back. Both gates fall open after their time limit. */
  function held(cost) {
    if (!gated) return false;
    const waited = deferredStarted ? now() - deferredAt : 0;
    const waitsForReady =
      policy().holdUntilReady.includes(cost) ||
      (constraints.hdd && (cost === "disk" || cost === "spawn"));
    if (waitsForReady && !ready && waited < READY_HOLD_MAX_MS) return true;
    return (
      policy().holdUntilKernel.includes(cost) &&
      !kernelHealthy &&
      !ready &&
      waited < KERNEL_HOLD_MAX_MS
    );
  }

  function runningOfClass(cost) {
    let n = 0;
    for (const task of running.values()) if (task.cost === cost) n += 1;
    return n;
  }

  function status() {
    const done = tasks.filter((task) => task.state === "done" || task.state === "skipped").length;
    const current = [...running.values()][0];
    return {
      stage: deferredStarted ? 3 : 2,
      tier: currentTier,
      constraints: { ...constraints },
      doneTasks: done,
      totalTasks: tasks.length,
      currentTask: current ? current.label : "",
      held: tasks.filter((task) => task.state === "queued" && held(task.cost)).length,
      ready,
      backoffMs,
      driftMs,
      loopP99Ms: Number((readLag() || {}).p99Ms) || 0,
    };
  }

  function pump() {
    if (pumping) return;
    pumping = true;
    try {
      step();
    } finally {
      pumping = false;
    }
  }

  function wait(ms) {
    return new Promise((resolve) => arm(resolve, ms));
  }

  /** Starts as many queued tasks as the calm check and the class caps allow, then re-arms itself. */
  function step() {
    const queued = tasks.filter((task) => task.state === "queued");
    if (!queued.length && !running.size) {
      if (deferredStarted && !finished.has("all")) {
        finished.add("all");
        milestone("deferred-done");
        log(`startup: ${summaryLine()}`);
      }
      return;
    }
    if (!queued.length) return;
    const gate = calm();
    if (!gate.ok) {
      // Quiet-sample counting and a recent keystroke are short waits; a lagging loop or a busy PC backs off.
      const short = gate.reason === "sampling" || gate.reason === "input";
      backoffMs = short ? 250 : Math.min(BACKOFF_MAX_MS, Math.max(BACKOFF_FIRST_MS, backoffMs * 2));
      arm(pump, backoffMs);
      return;
    }
    backoffMs = 0;
    for (const task of queued) {
      if (tierRank(currentTier) < tierRank(task.minTier)) {
        task.state = "skipped";
        continue;
      }
      if (held(task.cost)) continue;
      if (runningOfClass(task.cost) >= capFor(task.cost)) continue;
      task.state = "running";
      running.set(task.id, task);
      Promise.resolve()
        .then(() => task.run())
        .catch((error) =>
          log(`startup task ${task.id} failed: ${(error && error.message) || error}`),
        )
        .finally(() => {
          task.state = "done";
          running.delete(task.id);
          // One task at a time starts per calm sample, so the next one is judged on a fresh look at the loop.
          quiet = 0;
          arm(pump, 0);
        });
      // Only one task is started per sample: the next waits for the loop to prove it is still quiet.
      quiet = 0;
      break;
    }
    if (tasks.some((task) => task.state === "queued")) {
      arm(pump, 250);
    }
  }

  /** Stage 3 starts. Call once the window is interactive and the kernel is up. */
  function startDeferred() {
    if (deferredStarted) return;
    deferredStarted = true;
    deferredAt = now();
    milestone("deferred-start");
    arm(pump, 0);
  }

  /** The kernel answered its health check: the classes a strong PC held for it may start. */
  function markKernelHealthy() {
    if (kernelHealthy) return;
    kernelHealthy = true;
    if (deferredStarted) arm(pump, 0);
  }

  /** FRIDAY is ready (the boot screen has ended): every held class may start. Implies a healthy kernel. */
  function markReady() {
    if (ready) return;
    ready = true;
    kernelHealthy = true;
    if (deferredStarted) arm(pump, 0);
  }

  /**
   * Resolves when the PC is calm (the same gate as a deferred task), or after `maxMs`. For work that is not a declared
   * task (a fixed delay that used to be a setTimeout) and for the phase runner in electron/startup-tasks.cjs.
   */
  async function whenCalm({ maxMs = 30_000 } = {}) {
    const deadline = now() + maxMs;
    let delay = 250;
    for (;;) {
      if (calm().ok) {
        // The next task needs one more calm sample, not three: the first look already proved the PC quiet.
        quiet = QUIET_SAMPLES - 1;
        return true;
      }
      if (now() >= deadline) return false;
      await wait(delay);
      delay = Math.min(BACKOFF_MAX_MS, delay * 2);
    }
  }

  return {
    milestone,
    timeline: () => timeline.slice(),
    summaryLine,
    define,
    startDeferred,
    markKernelHealthy,
    markReady,
    whenCalm,
    status,
    setTier,
    setConstraints,
    tier: () => currentTier,
    policy,
  };
}

module.exports = {
  createStartupScheduler,
  tierFor,
  tierFromHardware,
  constraintsFrom,
  FEW_CORES,
  TIER_POLICY,
  READY_HOLD_MAX_MS,
  KERNEL_HOLD_MAX_MS,
  MILESTONES,
  BACKOFF_FIRST_MS,
  BACKOFF_MAX_MS,
  QUIET_SAMPLES,
};
