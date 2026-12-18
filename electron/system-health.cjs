/**
 * How FRIDAY keeps working on the PC it is on: three small parts, each plain data in and out so each is tested
 * without Electron.
 *
 *  1. createGpuGuard      The graphics process of an Electron app can crash on a driver that Chromium does not
 *                         like. Chromium restarts it, but a driver that keeps failing leaves a flickering or
 *                         dead window. After two crashes in ten minutes the guard writes a strike, and the
 *                         restart FRIDAY does at once draws in software, once. The next start tries the card
 *                         again (a re-probe on every start); a clean session clears the strike, a third strike
 *                         inside a day holds software drawing for that day, and "Try the graphics card again"
 *                         clears it at once.
 *  2. createPressureMonitor  Free memory, FRIDAY's own memory and CPU, battery and the OS speed limit, read
 *                         every few seconds. It reports one level (ok, high, critical) with a margin so it does
 *                         not flip back and forth, and a "lite" flag the interface uses to stop decoration.
 *  3. adaptPlan           The worker plan from hardware.cjs is made once at start; this scales its threads and
 *                         memory budget to what is free right now, so a restart under pressure starts lighter.
 */

const nodePath = require("node:path");

const BAD_GPU_REASONS = new Set([
  "crashed",
  "abnormal-exit",
  "launch-failed",
  "integrity-failure",
  "oom",
]);

const GPU_LIMIT = 2;
const GPU_WINDOW_MS = 10 * 60 * 1000;
/** A strike (and a held software mode) is forgotten after a day: the driver or the PC changed since. */
const GPU_TTL_MS = 24 * 60 * 60 * 1000;
/** Strikes inside the TTL after which software drawing is held for every start until the owner retries. */
const GPU_STRIKE_LIMIT = 3;
/** A session whose graphics process stayed up this long counts as clean: the strike is cleared. */
const GPU_CLEAN_MS = 3 * 60 * 1000;

function createGpuGuard({
  fs,
  file,
  now = () => Date.now(),
  env = process.env,
  limit = GPU_LIMIT,
  windowMs = GPU_WINDOW_MS,
  ttlMs = GPU_TTL_MS,
  strikeLimit = GPU_STRIKE_LIMIT,
  log = () => {},
}) {
  let crashes = [];
  /** Decided once per process: Chromium reads the choice before the app is ready, so it cannot change mid-run. */
  let startMode = null;
  /** A strike written during this run (a crash or an interface that did not load) is never cleared by the same run. */
  let struck = false;

  const read = () => {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  };

  const remove = () => {
    try {
      fs.rmSync(file, { force: true });
      return true;
    } catch {
      /* a marker that cannot be removed expires on its own */
      return false;
    }
  };

  const write = (value) => {
    try {
      fs.writeFileSync(file, JSON.stringify(value));
      return true;
    } catch (error) {
      log(
        `could not save the software-drawing marker: ${error && error.message ? error.message : error}`,
      );
      return false;
    }
  };

  /** What this start does: "hardware", "probing" (the card again after a strike) or "software" with the reason. */
  function decide() {
    if (env.FRIDAY_FORCE_GPU === "1") return { mode: "hardware", forced: true };
    const saved = read();
    if (!saved.softwareSince) return { mode: "hardware" };
    if (now() - Number(saved.softwareSince) > ttlMs) {
      remove();
      return { mode: "hardware" };
    }
    const strikes = Math.max(1, Number(saved.strikes) || 1);
    const info = { reason: saved.reason || "", since: Number(saved.softwareSince), strikes };
    if (strikes >= strikeLimit) return { mode: "software", held: true, ...info };
    if (!saved.applied) {
      // The restart right after the fallback draws in software once, so a bad driver never loops; the next start probes.
      write({ ...saved, applied: true, strikes });
      return { mode: "software", ...info };
    }
    return { mode: "probing", ...info };
  }

  /** True when this start should draw in software. Call before the app is ready; the answer never changes in a run. */
  function softwareMode() {
    if (!startMode) startMode = decide();
    return startMode.mode === "software";
  }

  /** The state the Doctor and `gpu:status` show: mode, why, how many strikes, and whether it is held. */
  function status() {
    softwareMode();
    const { mode, reason = "", since = 0, strikes = 0, held = false, forced = false } = startMode;
    return { mode, reason, since, strikes, held, forced, strikeLimit };
  }

  /** Feed every `child-process-gone` detail here. Returns what to do about it. */
  function recordChildGone(details) {
    if (!details || details.type !== "GPU" || !BAD_GPU_REASONS.has(details.reason)) {
      return { action: "ignore" };
    }
    const at = now();
    crashes = crashes.filter((t) => at - t <= windowMs);
    crashes.push(at);
    log(
      `GPU process gone (${details.reason}, exit ${details.exitCode ?? "?"}), ${crashes.length} recent`,
    );
    if (crashes.length < limit) return { action: "noted", count: crashes.length };
    // The crashes of this window are spent: the next strike needs two fresh ones.
    crashes = [];
    save(at, details.reason, details.exitCode ?? null);
    return { action: "fallback", count: limit };
  }

  function save(at, reason, exitCode) {
    struck = true;
    const saved = read();
    const fresh = saved.softwareSince && at - Number(saved.softwareSince) <= ttlMs;
    const strikes = (fresh ? Math.max(1, Number(saved.strikes) || 1) : 0) + 1;
    return write({ softwareSince: at, reason, exitCode, strikes, applied: false });
  }

  /**
   * The interface would not load on the graphics card even after retries: the next start draws in software too.
   * Returns true when the marker was written (so a restart is worth it), false when this start already draws in
   * software, FRIDAY_FORCE_GPU=1 forbids it, or the marker could not be saved (a restart would change nothing).
   */
  function requestSoftware(reason) {
    if (env.FRIDAY_FORCE_GPU === "1" || softwareMode()) return false;
    return save(now(), String(reason || "interface did not load").slice(0, 160), null);
  }

  /** The window stayed healthy on the card for a while: the strike is forgotten. Returns true when one was cleared. */
  function markHealthy() {
    softwareMode();
    return startMode.mode === "probing" && !struck ? remove() : false;
  }

  /** "Try the graphics card again": forget every strike. The next start (the caller restarts) uses the card. */
  function reset() {
    return remove();
  }

  return { softwareMode, status, recordChildGone, requestSoftware, markHealthy, reset, file };
}

const MB = 1024 * 1024;
const GB = 1024 * MB;

/** Level from free memory alone, with the thresholds that apply when going up. */
function memoryLevel(freeBytes, totalBytes) {
  const ratio = totalBytes > 0 ? freeBytes / totalBytes : 1;
  // A small share of a big machine is still a lot of memory (64 GB at 4 percent is 2.5 GB), so the share
  // counts only while the absolute amount is also small.
  if (freeBytes < 0.6 * GB || (ratio < 0.04 && freeBytes < 1 * GB)) return "critical";
  if (freeBytes < 1.5 * GB || (ratio < 0.1 && freeBytes < 3 * GB)) return "high";
  return "ok";
}

const ORDER = { ok: 0, high: 1, critical: 2 };

function createPressureMonitor({
  os,
  getMetrics = () => [],
  isOnBattery = () => false,
  speedLimit = () => 100,
  now = () => Date.now(),
  intervalMs = 15000,
  setTimer = setInterval,
  clearTimer = clearInterval,
  calmSamples = 2,
}) {
  const listeners = new Set();
  let timer = null;
  let level = "ok";
  let calm = 0;
  let snapshot = {
    level: "ok",
    lite: false,
    freeGb: 0,
    freePercent: 100,
    appMemMb: 0,
    appCpuPercent: 0,
    onBattery: false,
    speedLimit: 100,
    at: 0,
  };

  const round1 = (n) => Math.round(n * 10) / 10;

  function sample() {
    const total = os.totalmem();
    const free = os.freemem();
    const wanted = memoryLevel(free, total);
    // Going up is at once. Coming back down takes `calmSamples` calm readings in a row.
    if (ORDER[wanted] > ORDER[level]) {
      level = wanted;
      calm = 0;
    } else if (ORDER[wanted] < ORDER[level]) {
      calm += 1;
      if (calm >= calmSamples) {
        level = wanted;
        calm = 0;
      }
    } else {
      calm = 0;
    }
    let appMem = 0;
    let appCpu = 0;
    try {
      for (const row of getMetrics() || []) {
        appMem += Number(row?.memory?.workingSetSize || 0); // kilobytes
        appCpu += Number(row?.cpu?.percentCPUUsage || 0);
      }
    } catch {
      /* metrics are a bonus; the level never depends on them */
    }
    const onBattery = Boolean(isOnBattery());
    const limit = Number(speedLimit());
    const next = {
      level,
      lite: level !== "ok" || onBattery || (Number.isFinite(limit) && limit < 100),
      freeGb: round1(free / GB),
      freePercent: total > 0 ? Math.round((free / total) * 100) : 100,
      appMemMb: Math.round(appMem / 1024),
      appCpuPercent: round1(appCpu),
      onBattery,
      speedLimit: Number.isFinite(limit) ? limit : 100,
      at: now(),
    };
    const changed =
      next.level !== snapshot.level ||
      next.lite !== snapshot.lite ||
      next.onBattery !== snapshot.onBattery;
    snapshot = next;
    if (changed) {
      for (const listener of listeners) {
        try {
          listener(snapshot);
        } catch {
          /* one bad listener must not stop the others */
        }
      }
    }
    return snapshot;
  }

  return {
    sample,
    snapshot: () => snapshot,
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    start() {
      if (timer) return;
      sample();
      timer = setTimer(sample, intervalMs);
      if (timer && typeof timer.unref === "function") timer.unref();
    },
    stop() {
      if (timer) clearTimer(timer);
      timer = null;
    },
  };
}

/**
 * Scale a worker plan to the memory that is free now. Threads halve under pressure (never below one), the memory
 * budget never exceeds 60 percent of what is free, and the GPU choice is left as it is.
 */
function adaptPlan(plan, snap, { spawn = false } = {}) {
  if (!plan || !snap) return plan;
  // A kernel keeps the threads it was started with for the whole session. At its start only a lasting reason halves them
  // (battery, an OS speed limit, critical memory); a passing "high" memory level does not, the live budget (below) lowers
  // what is built later while it lasts.
  const memoryStress = spawn ? snap.level === "critical" : snap.level !== "ok";
  const stressed = memoryStress || snap.onBattery || snap.speedLimit < 100;
  const threads = stressed ? Math.max(1, Math.floor(plan.threads / 2)) : plan.threads;
  const freeBudget =
    snap.freeGb > 0 ? Math.max(1, Math.round(snap.freeGb * 0.6 * 10) / 10) : plan.maxRamGb;
  return {
    ...plan,
    threads,
    maxRamGb: Math.min(plan.maxRamGb, freeBudget),
    adapted: stressed || freeBudget < plan.maxRamGb,
  };
}

/**
 * Can the FRIDAY folder be used right now? A folder on a drive that went read-only, a OneDrive folder that is
 * locked, or a drive that is nearly full all start fine and then lose a chat or a memory a day later. This says so
 * at start, with the reason, so it shows in the boot list and the log before anything is lost.
 */
function rootHealth({ fs, root, minFreeGb = 2 }) {
  const out = { ok: true, writable: true, freeGb: null, problems: [] };
  if (!root) return out;
  try {
    const probe = nodePath.join(root, ".friday-boot-probe");
    fs.writeFileSync(probe, "ok");
    fs.rmSync(probe, { force: true });
  } catch (error) {
    out.writable = false;
    out.ok = false;
    const code = error && error.code ? error.code : "write failed";
    out.problems.push(
      `The FRIDAY folder cannot be written to (${code}). Chats, memory and settings cannot be saved until it can.`,
    );
  }
  try {
    const stat = fs.statfsSync(root);
    out.freeGb = Math.round(((Number(stat.bavail) * Number(stat.bsize)) / GB) * 10) / 10;
    if (out.freeGb < minFreeGb) {
      out.ok = false;
      out.problems.push(
        `Only ${out.freeGb} GB is free on the drive of the FRIDAY folder. Free some space so saving and downloads keep working.`,
      );
    }
  } catch {
    /* a drive that cannot report its free space is not a reason to warn */
  }
  return out;
}

/**
 * The live budget the kernel re-reads whenever it builds a speech session (kernel/voice_budget.py): `stressed` while the
 * PC is on battery, speed limited or short of memory, with the thread count the plan then allows. Calm says
 * `stressed: false`, and the kernel then applies no ceiling. Null without a plan or a pressure reading.
 */
function runtimeBudget(plan, snap) {
  if (!plan || !snap) return null;
  const stressed = snap.level !== "ok" || Boolean(snap.onBattery) || snap.speedLimit < 100;
  return { threads: adaptPlan(plan, snap).threads, stressed };
}

/**
 * Keeps the budget file current without ever blocking the main thread: writes are atomic (temp file, rename), one at a
 * time, and a newer budget replaces one that is still waiting. Never rejects.
 */
function createBudgetWriter({ fs, file, now = () => Date.now() }) {
  let writing = false;
  let pending = null;
  async function flush() {
    if (writing) return;
    writing = true;
    try {
      while (pending) {
        const budget = pending;
        pending = null;
        try {
          await fs.promises.mkdir(nodePath.dirname(file), { recursive: true });
          const temp = `${file}.tmp`;
          await fs.promises.writeFile(temp, JSON.stringify({ at: now(), ...budget }), "utf8");
          await fs.promises.rename(temp, file);
        } catch {
          /* a budget that cannot be written leaves the kernel with no ceiling */
        }
      }
    } finally {
      writing = false;
    }
  }
  return {
    write(budget) {
      if (!budget) return Promise.resolve();
      pending = budget;
      return flush();
    },
  };
}

/**
 * The thread count of the plan, in the variables that numpy's BLAS, ONNX Runtime and CTranslate2 (the speech and
 * embedding libraries of the kernel) actually read. Before this the plan was exported as FRIDAY_THREADS and
 * nothing read it. A variable the owner already set is left alone.
 */
function threadEnv(threads, env = process.env) {
  const n = Math.max(1, Math.floor(Number(threads) || 0));
  if (!(n >= 1) || !Number.isFinite(Number(threads))) return {};
  const out = {};
  for (const key of [
    "OMP_NUM_THREADS",
    "OPENBLAS_NUM_THREADS",
    "MKL_NUM_THREADS",
    "NUMEXPR_NUM_THREADS",
  ]) {
    if (!env[key]) out[key] = String(n);
  }
  return out;
}

module.exports = {
  threadEnv,
  rootHealth,
  createGpuGuard,
  createPressureMonitor,
  adaptPlan,
  runtimeBudget,
  createBudgetWriter,
  memoryLevel,
  BAD_GPU_REASONS,
  GPU_LIMIT,
  GPU_WINDOW_MS,
  GPU_TTL_MS,
  GPU_STRIKE_LIMIT,
  GPU_CLEAN_MS,
};
