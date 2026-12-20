/**
 * Everything Chromium must hear before the app is ready, in one small module.
 *
 * The switches that choose how this start draws (software or the card), the Chromium features FRIDAY turns off, and the
 * folders of a portable EXE cannot change after `ready`. They used to sit at the top of `electron/main.cjs`, so the
 * splash waited for the whole main-process graph (about 200 ms here, far more with a virus scanner). The bootstrap entry
 * (`electron/bootstrap.cjs`) runs this module first, shows the splash, and only then loads the main process; `main.cjs`
 * calls the same functions again and gets the same answer (they run once per process).
 */
"use strict";

/** The launch arguments the installer smoke and the build pass; they become the environment the rest of start reads. */
function applyLaunchArgs(argv = process.argv, env = process.env) {
  const value = (arg, name) =>
    arg.startsWith(`--${name}=`)
      ? arg.slice(name.length + 3)
      : arg.startsWith(`${name}=`)
        ? arg.slice(name.length + 1)
        : "";
  const unquote = (text) => text.replace(/^["']|["']$/g, "");
  for (const arg of argv) {
    if (arg === "--friday-boot-selftest" || arg === "friday-boot-selftest") {
      env.FRIDAY_BOOT_SELFTEST = "1";
    }
    if (arg === "--friday-readiness" || arg === "friday-readiness") {
      env.FRIDAY_READINESS = "1";
    }
    const workspaceArg = value(arg, "friday-workspace");
    if (workspaceArg) env.FRIDAY_WORKSPACE_ROOT = unquote(workspaceArg);
    const pythonArg = value(arg, "friday-python");
    if (pythonArg) env.FRIDAY_PYTHON = unquote(pythonArg);
    const progressArg = arg.startsWith("--friday-progress=")
      ? arg.slice("--friday-progress=".length)
      : "";
    if (progressArg) env.FRIDAY_READINESS_PROGRESS = unquote(progressArg);
    const portArg = arg.startsWith("--friday-kernel-port=")
      ? arg.slice("--friday-kernel-port=".length)
      : "";
    if (portArg) env.FRIDAY_KERNEL_PORT = unquote(portArg);
  }
}

/** True for the harness runs (boot self-test, readiness check): they never defer anything or show a splash. */
function isHarness(env = process.env) {
  return Boolean(env.FRIDAY_BOOT_SELFTEST) || env.FRIDAY_READINESS === "1";
}

/**
 * True when another FRIDAY (same data folder) is alive: a second launch leaves at once and shows no splash. The
 * process under the recorded pid must still be that FRIDAY (its image and start time are checked), so a pid that
 * Windows gave to another program after a crash is not another FRIDAY and the splash shows. The record is read and the
 * process table is asked without blocking the thread (no process is spawned synchronously before the splash exists);
 * a dead pid answers before any process table is read. `options` injects the liveness test, the probe and the file
 * reader (tests); a probe that cannot read the table keeps the old, careful answer.
 */
async function anotherInstanceRunning(file, argv = process.argv, options = {}) {
  if (argv.includes("--friday-restart=1")) return false;
  try {
    const read =
      options.readFile || ((target) => require("node:fs").promises.readFile(target, "utf8"));
    const recorded = JSON.parse(await read(file));
    return await require("./app-lifecycle.cjs").ownerRecordLiveAsync(recorded, options);
  } catch {
    return false;
  }
}

/**
 * The hardware tier the splash may know before any probe exists: "T0" is a small PC (it gets no decorative motion).
 * The plan saved by the last start wins when it is still valid for this PC (electron/hardware-plan-store.cjs). Without
 * one, memory below 12 GB or FEW_CORES (four) or fewer logical processors is T0, and everything else stays "T1": an unknown fact
 * never demotes a PC, so no PC is treated slower than it was before this hint existed.
 */
function tierFromFacts({ os = require("node:os"), file = "", fs = require("node:fs") } = {}) {
  try {
    const saved = file ? require("./hardware-plan-store.cjs").load({ fs, file, os }) : null;
    if (saved) return require("./startup-scheduler.cjs").tierFromHardware(saved);
  } catch {
    /* no saved plan: the facts below decide */
  }
  try {
    const ramGb = os.totalmem() / 1024 ** 3;
    const cores = Array.isArray(os.cpus()) ? os.cpus().length : 0;
    const { FEW_CORES } = require("./startup-scheduler.cjs");
    if ((ramGb > 0 && ramGb < 12) || (cores > 0 && cores <= FEW_CORES)) return "T0";
  } catch {
    /* unknown facts */
  }
  return "T1";
}

let applied = null;

/**
 * Portable folders, the graphics-fallback decision and the Chromium switches. Runs once per process; a second call
 * returns the first answer. Returns `{ portableMode, gpuGuard, attachLog }`: `attachLog(fn)` hands the guard's buffered
 * lines to the real logger once it exists.
 */
function apply({
  app,
  env = process.env,
  fs = require("node:fs"),
  path = require("node:path"),
} = {}) {
  if (applied) return applied;
  // Every Python process FRIDAY starts (the kernel, the voice workers, the probes) inherits this: an install folder
  // is never written to with __pycache__ at import time, so it comes out exactly as the build wrote it.
  if (!env.PYTHONDONTWRITEBYTECODE) env.PYTHONDONTWRITEBYTECODE = "1";
  const portableMode = require("./portable-data.cjs").prepare(app, env);
  // The owner's Graphics acceleration choice (Settings > Performance) is read here, before ready: Off draws in software
  // from this start, On ignores the crash marker for this start (electron/gpu-manager.cjs).
  const gpuManager = require("./gpu-manager.cjs");
  const gpuMode = gpuManager.readMode({
    file: gpuManager.modeFile(app.getPath("userData")),
    fsApi: fs,
  });
  if (gpuMode.graphics === "on" && !env.FRIDAY_FORCE_GPU) env.FRIDAY_FORCE_GPU = "1";
  let sink = null;
  const pending = [];
  const gpuGuard = require("./system-health.cjs").createGpuGuard({
    fs,
    file: path.join(app.getPath("userData"), "gpu-fallback.json"),
    log: (message) => (sink ? sink(message) : pending.push(message)),
  });
  // A graphics driver that crashed twice in ten minutes: this start draws in software, which every PC can do. The next
  // start tries the card again (electron/system-health.cjs). FRIDAY_FORCE_GPU=1 ignores the marker.
  const rendering = gpuManager.renderingDecision({
    mode: gpuMode,
    markerSoftware: gpuGuard.softwareMode(),
  });
  if (!isHarness(env) && rendering.software) app.disableHardwareAcceleration();

  // Native spellchecking can block Chromium's UI thread while Windows language services initialise. Keep only the
  // browser spellchecker disabled. Do not disable TSFImeSupport: Chromium needs its Text Services Framework path for
  // reliable keyboard focus, composition and typing across Windows layouts.
  const chromiumSwitches = require("./chromium-switches.cjs");
  app.commandLine.appendSwitch("disable-features", chromiumSwitches.disableFeaturesValue());
  for (const [name, value] of chromiumSwitches.gpuSwitches({
    env,
    softwareMode: rendering.software,
  })) {
    if (value === undefined) app.commandLine.appendSwitch(name);
    else app.commandLine.appendSwitch(name, value);
  }
  // A hybrid laptop whose window the last start measured on the integrated chip draws on the fast card from this start
  // (process-local; no Windows setting is written). The record is the GPU state file main writes (gpu-state.json).
  const highPerformance = chromiumSwitches.highPerformanceSwitch({
    lastWindow: gpuManager.readWindowRecord({
      file: path.join(app.getPath("userData"), "gpu-state.json"),
      fsApi: fs,
    }),
    graphicsMode: gpuMode.graphics,
    softwareMode: rendering.software,
    harness: isHarness(env),
    env,
  });
  for (const [name] of highPerformance) app.commandLine.appendSwitch(name);
  // FRIDAY listens, speaks and works for the owner while her window is hidden, minimized or behind another window, so
  // the renderer is not backgrounded (the page also opts out of throttling). The harness runs keep the defaults.
  if (!isHarness(env)) {
    for (const [name] of chromiumSwitches.backgroundSwitches()) app.commandLine.appendSwitch(name);
  }
  // The page's `friday://` scheme is privileged (a real origin, so modules and dynamic imports work), and Chromium only
  // accepts that declaration before the app is ready (with the V8 code cache on, so the bundle's scripts compile once).
  // main.cjs repeats the call; after ready it is a harmless no-op.
  try {
    require("./renderer.cjs").registerScheme();
  } catch {
    /* the page then fails to load and the interface-recovery path reports it */
  }
  applied = {
    portableMode,
    gpuGuard,
    gpuMode,
    rendering,
    /** True when this start asked Chromium for the high-performance adapter (a hybrid PC, see above). */
    highPerformance: highPerformance.length > 0,
    attachLog(fn) {
      sink = fn;
      while (pending.length) fn(pending.shift());
    },
  };
  return applied;
}

/** Test hook: forget the answer so a test can call `apply` with its own app. */
function reset() {
  applied = null;
}

module.exports = {
  applyLaunchArgs,
  isHarness,
  anotherInstanceRunning,
  tierFromFacts,
  apply,
  reset,
};
