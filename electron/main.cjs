// FRIDAY — Electron main process.
// Locates the existing FRIDAY workspace, scans it, detects runtimes and AI
// providers, spawns the local Python kernel, then loads the React UI and keeps
// watching the workspace for changes.

// Installer smoke passes these on the command line as well as the environment. A GUI process started with redirected
// standard handles does not always see the parent's environment. The arguments still arrive. Apply them before any
// other startup work so a headless failure can see the mode (electron/pre-ready.cjs).
require("./pre-ready.cjs").applyLaunchArgs();

function headlessFatalMode() {
  return (
    process.env.FRIDAY_READINESS === "1" ||
    process.env.FRIDAY_BOOT_SELFTEST === "1" ||
    process.env.CI === "true" ||
    process.env.GITHUB_ACTIONS === "true"
  );
}

function writeFatalArtifacts(kind, err) {
  let fs;
  let path;
  try {
    fs = require("fs");
    path = require("path");
  } catch {
    return;
  }
  const text = String((err && err.stack) || err);
  const message = err && err.message ? err.message : text.split("\n")[0];
  const root = String(process.env.FRIDAY_WORKSPACE_ROOT || "").replace(/^["']|["']$/g, "");
  const explicit = String(process.env.FRIDAY_READINESS_PROGRESS || "").replace(/^["']|["']$/g, "");
  const progress =
    explicit || (root ? path.join(path.resolve(root), "logs", "readiness-progress.jsonl") : "");
  const row = {
    t: new Date().toISOString(),
    milestone: `load-failed:${kind}`,
    message,
    stack: text,
  };
  if (progress) {
    try {
      fs.mkdirSync(path.dirname(progress), { recursive: true });
      fs.appendFileSync(progress, `${JSON.stringify(row)}\n`);
    } catch {
      /* the parent still reports a missing trace */
    }
  }
  if (root) {
    try {
      const file = path.join(path.resolve(root), "logs", "readiness-result.json");
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(
        file,
        JSON.stringify({ ok: false, stages: [], error: message, stack: text }),
      );
    } catch {
      /* the parent reports a missing marker */
    }
  }
  try {
    process.stderr.write(`[FRIDAY] ${kind}: ${text}\n`);
  } catch {
    /* a closed console is not the failure */
  }
}

// Assigned after the lifecycle module exists. Until then a headless failure
// still writes the report and leaves with process.exit.
let exitNow = null;
let fatalUiReady = false;
// True once the real interface has loaded. A later stray error is logged and the
// working window stays; the load-failure page is only for an interface that never came up.
let interfaceLoaded = false;
let fatalHandling = false;

function onFatal(kind, error) {
  if (fatalHandling) return;
  fatalHandling = true;
  const err = error instanceof Error ? error : new Error(String(error));
  const text = String(err.stack || err);
  // A helper process that exits while FRIDAY is still writing to it raises
  // EPIPE on its pipe. That is that helper's death, never the interface's.
  const brokenPipe =
    /^(EPIPE|ERR_STREAM_DESTROYED|ERR_STREAM_WRITE_AFTER_END)$/.test(String(err.code || "")) ||
    /^(write EPIPE|Cannot call write after a stream was destroyed)/.test(String(err.message || ""));
  const ignored =
    brokenPipe ||
    /Object has been destroyed|Render frame was disposed|closed or released|WebContents is not available/i.test(
      text,
    );
  if (ignored) {
    fatalHandling = false;
    if (kind === "uncaughtException") {
      try {
        log(
          `ignored ${brokenPipe ? "broken helper pipe" : "late shutdown exception"}: ${text.split("\n")[0]}`,
        );
      } catch {
        /* telemetry is not ready yet */
      }
    }
    return;
  }
  try {
    log(`${kind}: ${text}`, "error");
    require("./telemetry.cjs").flushLogsSync();
  } catch {
    /* log is not ready during the first requires */
  }
  if (headlessFatalMode()) {
    writeFatalArtifacts(kind, err);
    try {
      if (typeof exitNow === "function") exitNow(1, kind);
    } catch {
      /* process.exit below is the headless leave */
    }
    process.exit(1);
    return;
  }
  if (kind === "unhandledRejection") {
    fatalHandling = false;
    return;
  }
  if (interfaceLoaded && !process.env.FRIDAY_BOOT_SELFTEST && !process.env.FRIDAY_READINESS) {
    try {
      log(`${kind} after the interface loaded — the window stays up: ${text.split("\n")[0]}`);
    } catch {
      /* the log is not writable; the window still stays up */
    }
    fatalHandling = false;
    return;
  }
  try {
    if (fatalUiReady && typeof win !== "undefined" && win && !win.isDestroyed()) {
      showLoadFailure(text);
    } else if (fatalUiReady && app && typeof app.isReady === "function" && app.isReady()) {
      if (process.env.FRIDAY_BOOT_SELFTEST) {
        finishBootSelfTest(1, `FRIDAY_BOOT_SELFTEST_FAIL ${text.split("\n")[0]}`);
      } else if (dialog && typeof dialog.showErrorBox === "function") {
        dialog.showErrorBox("FRIDAY failed to start", text);
      }
    }
  } catch {
    writeFatalArtifacts(kind, err);
  }
  fatalHandling = false;
}

process.on("uncaughtException", (error) => onFatal("uncaughtException", error));
process.on("unhandledRejection", (reason) => onFatal("unhandledRejection", reason));

const {
  app,
  BrowserWindow,
  Menu,
  ipcMain,
  dialog,
  shell,
  screen,
  session,
  systemPreferences,
} = require("electron");

// The portable EXE keeps its own settings, FRIDAY folder, lock, kernel port and updates (electron/portable-data.cjs), so
// it can run beside an installed FRIDAY without touching it. This must run before anything reads `userData`, asks for
// the single-instance lock or registers a window.
const portableData = require("./portable-data.cjs");
const { lazyModule } = require("./lazy-module.cjs");
const loadHooks = require("./lazy-hooks.cjs").createLoadHooks({ log: (line) => log(line) });
const localEngines = lazyModule(() => require("./local-engines.cjs"));
// The portable folders, the graphics fallback and the Chromium switches are decided before the app is ready, in
// electron/pre-ready.cjs (the bootstrap entry runs it first; here it is a no-op the second time).
const preReady = require("./pre-ready.cjs");
const preReadyState = preReady.apply({ app });
const { portableMode, gpuGuard } = preReadyState;
const PORTABLE_RUN = portableMode.portable;

// The shortcut starts FRIDAY with the program folder as its current directory, and every program FRIDAY starts and
// leaves running (Ollama, a runner, a tool service) inherited it. Such a program keeps `<root>\App`, and with it the
// FRIDAY folder, from being deleted after an uninstall or an update ("try again" in Explorer even when every file is
// gone). A packaged FRIDAY stands in the system temp folder instead; nothing in it reads its own current directory.
if (app.isPackaged) {
  try {
    process.chdir(require("node:os").tmpdir());
  } catch {
    /* the folder it started in stays; the uninstaller still releases it */
  }
}

// Everything below loads from V8's code cache after the first start: parsing and compiling the main process and its
// modules was a fixed cost of every double-click. The cache lives in the app's own data folder; a missing or unwritable
// folder just means no cache.
try {
  require("node:module").enableCompileCache?.(
    require("node:path").join(app.getPath("userData"), "compile-cache"),
  );
} catch {
  /* no code cache: the same code, started a little slower */
}

// The first window: a small splash that appears the moment Electron is ready, before the folder, the settings and the
// real window are worked on (electron/early-splash.cjs). The real window replaces it in `reveal`.
const earlySplash = (() => {
  // The bootstrap entry (electron/bootstrap.cjs) already put the splash on screen before this module loaded.
  const early = globalThis.__fridayBootstrap && globalThis.__fridayBootstrap.splash;
  if (early) return early;
  try {
    return require("./early-splash.cjs").create({
      app,
      BrowserWindow,
      env: process.env,
      argv: process.argv,
      loginArg: require("./login-item.cjs").LOGIN_ARG,
    });
  } catch {
    return {
      shown: false,
      status() {},
      progress() {},
      note() {},
      fail() {},
      close() {},
      whenPainted: () => Promise.resolve(),
    };
  }
})();

if (headlessFatalMode() && dialog) {
  dialog.showErrorBox = (title, content) => {
    onFatal("showErrorBox", new Error(`${title}\n${content}`));
  };
}

// Boot self-test (scripts/verify-boot.cjs, scripts/windows-installer-smoke.ps1)
// runs FRIDAY on machines that have no real GPU and no interactive desktop
// session (CI runners, Windows Server images, RDP-detached sessions). Chromium's
// GPU/ANGLE stack faults with an access violation (0xC0000005 / exit -1073741819)
// there long before the window exists, which looks like an application crash but
// is a driver-surface problem. The self-test therefore renders through the
// software compositor: the SAME application, the SAME renderer bundle, only
// without a GPU device that does not exist. Normal launches keep full hardware
// acceleration.
if (process.env.FRIDAY_BOOT_SELFTEST) {
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch("disable-gpu");
  app.commandLine.appendSwitch("disable-gpu-compositing");
  app.commandLine.appendSwitch("no-sandbox");
  // Headless Linux gives the renderer a broken /dev/shm. Windows ignores this.
  app.commandLine.appendSwitch("disable-dev-shm-usage");
  // A separate GPU process on a runner with no GPU never signals ready, so
  // app.whenReady never runs. Keep compositing in this process for the check.
  app.commandLine.appendSwitch("in-process-gpu");
  app.commandLine.appendSwitch("disable-gpu-sandbox");
}

// Readiness is the full app, not the boot check. Release 38777044711 passed
// packaged boot, then the readiness process was still alive at 5 minutes and
// never printed a report. On a runner with no GPU the separate GPU process
// never signals ready, so whenReady never runs. A normal launch keeps the GPU.
if (!process.env.FRIDAY_BOOT_SELFTEST && process.env.FRIDAY_READINESS === "1") {
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch("disable-gpu");
  app.commandLine.appendSwitch("disable-gpu-compositing");
  app.commandLine.appendSwitch("no-sandbox");
  app.commandLine.appendSwitch("disable-dev-shm-usage");
  app.commandLine.appendSwitch("in-process-gpu");
  app.commandLine.appendSwitch("disable-gpu-sandbox");
}

const { spawn, execFile } = require("child_process");
const net = require("node:net");

// WebSocket client for the local kernel bridge. Resolved lazily: newer runtimes
// expose a standards WebSocket globally, older ones need undici. A missing
// implementation must surface as a chat error, never as a start-up crash.
let cachedWebSocket;
function getWebSocket() {
  if (cachedWebSocket !== undefined) return cachedWebSocket;
  if (typeof globalThis.WebSocket === "function") {
    cachedWebSocket = globalThis.WebSocket;
    return cachedWebSocket;
  }
  try {
    cachedWebSocket = require("undici").WebSocket ?? null;
  } catch {
    cachedWebSocket = null;
  }
  return cachedWebSocket;
}
const { Worker } = require("worker_threads");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const systemHealth = require("./system-health.cjs");
const safeWrite = require("./safe-write.cjs");
// The settings files are read and parsed once per change, not once per call; every save through safeWrite drops the entry.
const { settingsCache } = require("./settings-cache.cjs");
const readinessTrace = require("./readiness-trace.cjs");
const appLifecycle = require("./app-lifecycle.cjs");
const loginItem = require("./login-item.cjs");
// The portable EXE is a program you run, not an installation: no start at sign-in, no staying in the tray or the
// background after its window is closed. The installed (Setup) FRIDAY keeps all of these, as its settings say.
const bootPlan = require("./boot-plan.cjs");
const gpuStatus = require("./gpu-status.cjs");
const processPriority = require("./process-priority.cjs");
/** Background inference (the model servers and workers FRIDAY started) drops to the lowest class under pressure. */
const inferenceYield = require("./cpu-topology.cjs").createInferenceYield({
  log: (message) => log(message),
});
/** pid -> role of every helper FRIDAY started and tracks (the EcoQoS opt-out reads the foreground ones). */
const trackedRoles = new Map();
const loopLag = require("./loop-lag.cjs").createLoopLag({
  log: (message) => log(message),
  // The resource governor rides this existing window (no timer of its own): see governorWindow below.
  onWindow: (window) => governorWindow(window),
});
// `app.getAppMetrics()` reports each process's CPU as the average since the previous call, from whoever made it, so every
// reader shares one cache: the pressure monitor reads fresh (it owns the CPU figure), the others reuse a recent answer.
let appMetricsMemo = { at: 0, rows: [] };
function appMetricsCached(maxAgeMs = 10_000) {
  const t = Date.now();
  if (t - appMetricsMemo.at <= maxAgeMs && appMetricsMemo.at > 0) return appMetricsMemo.rows;
  try {
    appMetricsMemo = { at: t, rows: app.getAppMetrics() || [] };
  } catch {
    appMetricsMemo = { at: t, rows: [] };
  }
  return appMetricsMemo.rows;
}
// The window and the games come first: the AI service runs below normal, the window above normal while in use.
const priority = processPriority.createPriorityManager({
  getMetrics: () => appMetricsCached(),
  log: (message) => log(message),
});

// ---- EcoQoS opt-out (electron/qos.cjs): one manager for the run, asked again when the process list changes ----
let qosManager = null;
let qosTimer = null;
/** The processes that serve the owner now: the window, graphics, the audio service, the kernel and the tracked helpers. */
function qosRows() {
  const rows = [{ pid: process.pid, role: "main" }];
  // Only the pids are read here, so the answer of the governor window (10 s) is enough: `app.getAppMetrics()` is a
  // synchronous native call that lists every child process on the thread that owns the window.
  for (const entry of appMetricsCached(10_000)) {
    if (entry?.type === "Tab") rows.push({ pid: entry.pid, role: "renderer" });
    else if (entry?.type === "GPU") rows.push({ pid: entry.pid, role: "gpu" });
    else if (
      entry?.type === "Utility" &&
      /audio/i.test(String(entry.name || entry.serviceName || ""))
    )
      rows.push({ pid: entry.pid, role: "audio" });
  }
  if (kernel?.pid) rows.push({ pid: kernel.pid, role: "kernel" });
  for (const [pid, role] of trackedRoles) rows.push({ pid, role });
  return rows;
}
/** Opt the processes not yet done out of EcoQoS. Windows only, silent on failure, `FRIDAY_QOS=0` turns it off. */
function applyQosNow() {
  const qos = require("./qos.cjs");
  if (process.platform !== "win32" || !qos.enabled()) return Promise.resolve();
  qosManager ??= qos.createQosManager({ log: (line) => log(line) });
  return qosManager
    .apply(qosRows())
    .then((result) => {
      if (result.applied.length)
        log(`EcoQoS opt-out applied to ${result.applied.length} process(es)`);
    })
    .catch(() => undefined);
}
/** One trailing run (a burst of triggers is one call): a process died, Auto mode started listening, the window came back. */
function scheduleQos(delayMs = 2000) {
  if (process.platform !== "win32" || qosTimer || app.__fridayQuitting) return;
  qosTimer = setTimeout(() => {
    qosTimer = null;
    void applyQosNow();
  }, delayMs);
  qosTimer.unref?.();
}
// The staged start (electron/startup-scheduler.cjs): milestones are always recorded, and everything that is not needed
// for the first paint or the first click waits for the first paint and then for a calm PC.
const startupScheduler = require("./startup-scheduler.cjs");
const hardwarePlanStore = require("./hardware-plan-store.cjs");
// Armed by electron/bootstrap.cjs (never in the harness runs); main.cjs only names phases and the log folder.
const stallJournal = require("./stall-journal.cjs");
let lastInputAtMs = Date.now();
// "FRIDAY ready" has been reported (the boot screen leaves then). Idle-only work waits for it, and until it arrives the
// owner's clicks and keys do not hold deferred work back (the boot screen has nothing to be disturbed by).
let fridayReadyFlag = false;
let markFridayReady = () => {};
const fridayReady = new Promise((resolve) => {
  markFridayReady = () => {
    fridayReadyFlag = true;
    resolve(true);
  };
});
const BOOT_INPUT_IGNORE_MAX_MS = 90_000;
// The longest the start counts as "starting" for the IPC wait and the freeze guard. A start that never reaches
// "FRIDAY ready" (a step threw, the kernel never answered) must not keep them gentle for ever: after this long they act
// as they do in a running FRIDAY.
const BOOT_GATE_MAX_MS = 180_000;
/** True while the start is still running: "FRIDAY ready" has not come and the uptime is inside the bound. */
function stillStarting() {
  return !fridayReadyFlag && process.uptime() * 1000 < BOOT_GATE_MAX_MS;
}
/** The PC's tier at the first moment: the last start's saved hardware plan, else the OS facts (never worse than before). */
function initialPcTier() {
  try {
    return preReady.tierFromFacts({
      file: path.join(app.getPath("userData"), "hardware-plan.json"),
    });
  } catch {
    return "T1";
  }
}
const scheduler = startupScheduler.createStartupScheduler({
  startedAt: Date.now() - process.uptime() * 1000,
  // The tier before any hardware probe: the saved plan of the last start, else the facts the OS gives at once (the
  // same answer the boot window got, so the two never disagree). The probe replaces it (adoptHardware).
  tier: initialPcTier(),
  // The tier's holds are on: process spawns and disk scans wait for FRIDAY ready on a small or common PC, and for the
  // kernel's health answer on a strong one (markKernelHealthy, markReady); each hold has a time limit.
  gated: true,
  readLag: () => loopLag.read(),
  lastInputAt: () => lastInputAtMs,
  isBooting: () => !fridayReadyFlag && process.uptime() * 1000 < BOOT_INPUT_IGNORE_MAX_MS,
  isBusy: () => {
    try {
      const snapshot =
        typeof pressureMonitor !== "undefined" && pressureMonitor && pressureMonitor.snapshot();
      return Boolean(snapshot && snapshot.level && snapshot.level !== "ok");
    } catch {
      return false;
    }
  },
  log: (message) => log(message),
  onMilestone: (name) => stallJournal.setPhase(name),
});
// Model residency (electron/model-residency.cjs): which local models stay loaded, for how long and what pins them, by
// class and by this PC's tier. One table (config/capability-ttl.json and config/chat-tiers.json) for the governor, the
// engines and the kernel; nothing here loads a model.
const modelResidency = require("./model-residency.cjs");
const residency = modelResidency.createResidency({
  // The PC's total memory and video memory from the last hardware probe (the tier is set from the same probe).
  getFacts: () => {
    try {
      const card = lastHardware && Array.isArray(lastHardware.gpus) ? lastHardware.gpus[0] : null;
      const ramGb = Number(lastHardware?.memory?.totalGb) || 0;
      return ramGb > 0
        ? {
            ramGb,
            vramGb: card && Number(card.vramTotalMb) > 0 ? Number(card.vramTotalMb) / 1024 : 0,
          }
        : null;
    } catch {
      return null;
    }
  },
  getPower: () => {
    try {
      const snapshot = typeof pressureMonitor !== "undefined" && pressureMonitor?.snapshot();
      return snapshot ? { onBattery: Boolean(snapshot.onBattery), saver: false } : null;
    } catch {
      return null;
    }
  },
  log: (line) => log(line),
});
/** The PC's own limits for the scheduler (few cores, a hard disk): the cores now, the drive from the last probe when it said. */
function applyPcConstraints() {
  try {
    const media = lastHardware ? routingHardwareFacts()?.modelDrive?.media : null;
    scheduler.setConstraints(
      startupScheduler.constraintsFrom({
        cores: require("node:os").cpus().length,
        media: media || null,
      }),
    );
  } catch {
    /* the limits stay as they were */
  }
}
/** Tell the scheduler and the residency policy the PC's tier at the same moment. */
function applyPcTier(tier) {
  scheduler.setTier(tier);
  applyPcConstraints();
  try {
    residency.setTier(tier);
  } catch {
    /* the residency policy reads the tier from the PC's facts instead */
  }
}
// Every helper FRIDAY starts and tracks (speech worker, wake word, sandbox and plugin runs, model servers) runs at
// below-normal priority from its first instruction, so none of them competes with the window while it loads.
appLifecycle.onTrackedSpawn((role, child) => {
  if (processPriority.BACKGROUND_ROLES.has(role) && child && child.pid) {
    const pid = child.pid;
    // The ear follows the voice session: normal while it listens, below normal otherwise (electron/process-priority.cjs).
    const ear = priority.trackEar(pid, role);
    if (!ear) priority.lowerChild(pid, role);
    // Background inference gives way further while memory is tight or the window drops frames (governorWindow); an ear
    // that listens now never does.
    const live = ear && priority.isVoiceLive();
    if (inferenceYield.track(pid, live ? "foreground" : "background") || ear)
      child.once?.("exit", () => {
        inferenceYield.untrack(pid);
        priority.untrackEar(pid);
      });
  }
  if (child && child.pid) trackedRoles.set(child.pid, role);
});
for (const [name, at] of Object.entries(
  (globalThis.__fridayBootstrap && globalThis.__fridayBootstrap.marks) || {},
)) {
  scheduler.milestone(name, undefined, at);
}
scheduler.milestone("process-start");
scheduler.milestone("main-loaded");
let firstPaintResolve = () => {};
/** Resolves when the real window has been shown, or after `maxMs`: the work that waits for the first paint. */
const firstPaint = new Promise((resolve) => {
  firstPaintResolve = resolve;
});
function afterFirstPaint(maxMs = 3000) {
  return Promise.race([
    firstPaint,
    new Promise((resolve) => {
      const timer = setTimeout(resolve, maxMs);
      timer.unref?.();
    }),
  ]);
}
/** A module that was read lazily the first time something used it: recorded so a slow first use shows in the log. */
function noteModuleLoad(name, ms) {
  if (ms >= 25) scheduler.milestone(`module:${name}`, { ms: Math.round(ms) });
}
const lifeSteps = {};
// Workflows a Windows task asked for (`--run-workflow <id>`), waiting for the page to take them.
const launchedWorkflows = require("./workflow-launch.cjs").createLaunchQueue(process.argv);
function restartArgv() {
  // A restart the owner asked for shows the window, so the "started at sign-in" marker is not carried over.
  // A workflow that already ran is not asked for again; one nobody has taken yet goes with the restart.
  const kept = require("./workflow-launch.cjs")
    .stripRunWorkflow(process.argv.slice(1))
    .filter((arg) => arg !== "--friday-restart=1" && arg !== require("./login-item.cjs").LOGIN_ARG);
  kept.push(...launchedWorkflows.argv(), "--friday-restart=1");
  return kept;
}
const life = appLifecycle.createLifecycle({
  app,
  steps: lifeSteps,
  log: (message) => {
    try {
      log(message);
    } catch {
      /* telemetry is not ready on the boot-check failure path */
    }
  },
  relaunchArgs: restartArgv,
  // An exit that is still held up two seconds after app.exit is ended from outside (a detached taskkill of this tree).
  escalateMs: appLifecycle.ESCALATE_MS,
});
// From the first moment of a quit, a child that starts is ended instead of being tracked, and a second launch is
// remembered instead of opening a window inside a closing app.
life.on((event, detail) => {
  if (
    event === "state" &&
    detail &&
    (detail.state === "SHUTTING_DOWN" || detail.state === "EXITED" || detail.state === "RESTARTING")
  ) {
    appLifecycle.setQuitting(true);
    // A quit or a restart ends every background toolkit job (a recording is finalised, a keep-awake hold released).
    stopToolkitJobs("quit");
  }
});
exitNow = (code, reason) => life.exitNow(code, reason);

// A signal is an ordinary way to end FRIDAY (Ctrl+C or closing the console it was started from, a service manager,
// `taskkill` without /F). Without a handler the process was cut off at once and the Python kernel it owns kept
// running, holding its port until the next start recovered it. The first signal shuts down in order; a second one
// while that is still going on ends the process now.
{
  let signalled = 0;
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"]) {
    try {
      process.on(signal, () => {
        signalled += 1;
        if (signalled > 1) {
          life.exitNow(130, `second ${signal}`);
          return;
        }
        void life.requestShutdown(`signal ${signal}`);
      });
    } catch {
      /* this platform does not deliver that signal */
    }
  }
}
function lifecyclePidFile() {
  try {
    return path.join(app.getPath("userData"), "lifecycle.json");
  } catch {
    return path.join(require("os").tmpdir(), "friday-lifecycle.json");
  }
}
let ownedPidRegistry = null;
function ownerPidRegistry() {
  if (!ownedPidRegistry) {
    let file = path.join(require("os").tmpdir(), "friday-owned-pids.json");
    try {
      file = path.join(app.getPath("userData"), "owned-pids.json");
    } catch {
      /* userData is unavailable before the app is ready */
    }
    ownedPidRegistry = appLifecycle.createPidRegistry({ file });
    appLifecycle.usePidRegistry(ownedPidRegistry);
  }
  return ownedPidRegistry;
}
if (process.env.FRIDAY_READINESS === "1") readinessTrace.trace("process-start");

// Windows launches FRIDAY as a GUI subsystem process. Redirected stdout from
// that process is often empty (the bytes go to a console, not the pipe), so
// installer smoke also reads logs/boot-selftest.txt. The line is replaced, not
// appended, and it is written before the single-instance lock so a second copy
// cannot reuse an older OK.
function emitBootSelfTestLine(line) {
  const text = String(line || "").replace(/\r?\n/g, " ");
  const payload = `${text}\n`;
  // The marker file is the only signal. A redirected Windows pipe blocks the
  // main thread on the next write, and changing that handle to non-blocking
  // stopped Chromium from becoming ready (run 38593795698 stayed on BEGIN).
  const root = String(process.env.FRIDAY_WORKSPACE_ROOT || "").replace(/^["']|["']$/g, "");
  if (!root) return;
  try {
    if (!fs.statSync(root).isDirectory()) return;
    const file = path.join(path.resolve(root), "logs", "boot-selftest.txt");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, payload);
  } catch {
    /* smoke reports a missing marker */
  }
}

if (process.env.FRIDAY_BOOT_SELFTEST) {
  emitBootSelfTestLine("FRIDAY_BOOT_SELFTEST_BEGIN");
  // Chromium emits ready only after this file returns to the event loop.
  // The requires below never got there on the Windows pack (run 38726685910
  // stayed on BEGIN, with no main.log). The check mounts one window and exits.
  try {
    require("./boot-selftest.cjs").start();
  } catch (error) {
    emitBootSelfTestLine(
      `FRIDAY_BOOT_SELFTEST_FAIL ${error && error.message ? error.message : error}`,
    );
    life.exitNow(1, "boot-selftest");
  }
  return;
}

const {
  verifyWorkspace,
  repairWorkspace,
  ensureRootFiles,
  scanWorkspace,
  resolveFolder,
} = require("./workspace.cjs");
const paths = require("./friday-paths.cjs");
const stateStore = require("./state-store.cjs");
const fridayVersion = lazyModule(() => require("./friday-version.cjs"));
const productVersion = () => fridayVersion.displayVersion();
const { createStallWatchdog, firstDeltaDeadlineMs } = require("./stream-watchdog.cjs");
const kernelAutoRestart = require("./kernel-auto-restart.cjs");
const rootRegistry = require("./root-registry.cjs");
const projectPaths = require("./project.cjs");
const connectivityGraph = require("./connectivity.cjs");
const modelRouter = lazyModule(() => require("./model-router.cjs"));
const modelAccess = require("./model-access.cjs");
const netStatus = require("./net-status.cjs");
const billingPolicy = require("./billing-policy.cjs");
const billingFirewall = require("./billing-firewall.cjs");
const privacyFirewall = require("./privacy-firewall.cjs");
const toolAuthority = require("./tool-authority.cjs");
const toolGate = require("./tool-gate.cjs");
const kernelMethods = require("./kernel-methods.cjs");
// Release 38882530465 and 38892746988 wrote this milestone and then nothing
// for 5 minutes. The packaged boot check returns before this graph and reaches
// ready. Readiness must finish the same turn, so each module is named in the
// progress log and none of them may read a desktop export that waits for ready.
function traceLoad(name) {
  if (process.env.FRIDAY_READINESS === "1") readinessTrace.trace(`load:${name}`);
}
// Modules that only act on a request or after boot load on first use, so the first window is not held back by the
// require graph (electron/lazy-module.cjs). Every name here is read as a whole object, never destructured. The
// readiness run loads everything in order so its trace still names the module a hang is in.
const LAZY_MODULES = new Set([
  "env-registry",
  "importer",
  "builder",
  "import-factory",
  "sandbox",
  "capability-verify",
  "skill-pack",
  "tool-pack",
  "agent-pack",
  "module-pack",
  "plugin-pack",
  "workflow-pack",
  "mcp-server",
  "mcp-launch",
  "mcp-paths",
  "browser",
  "browser-live",
  "screen-vision",
  "diagram-ocr",
  "camera",
  "finetune",
  "source-access",
  "neural-voice",
  "audio-duck",
  "meeting-watch",
  "voiceprint",
  "voice-enroll",
  "voice-verify",
  "remote-access",
  "library",
  "library-collections",
  "prompt-library",
  "capability-packs",
  "projects",
  "staged-assets",
  "install-inventory",
  "local-sources",
  "voice-pins",
  "stt",
  // The self-change engine (impact analysis, sandbox verify, backup), the model downloader and the connector client act
  // only on an owner request or after the first paint; their first use reads and compiles them (about 30 ms of main
  // file evaluation they no longer cost the first window).
  "self-maintenance",
  "model-download",
  "connectors",
  "models",
  // The capability index lists, watches and installs packs when the Capabilities page, the idle watcher or a request asks.
  "capabilities",
  // Skills, tools, modules and agents load their runner (sandbox, browser, document extractors) on first use, so these
  // four are read only when a skill, tool, module or agent is asked for (electron/lazy-module.cjs).
  "skills",
  "tools",
  "modules",
  "agents",
]);
function loadNamed(name, load) {
  const loadAndHook = () => loadHooks.loaded(name, loadEager(name, load));
  if (LAZY_MODULES.has(name) && process.env.FRIDAY_READINESS !== "1") {
    return lazyModule(loadAndHook, { onLoad: (ms) => noteModuleLoad(name, ms) });
  }
  return loadAndHook();
}
function loadEager(name, load) {
  traceLoad(name);
  try {
    return load();
  } catch (error) {
    const message = error && error.message ? error.message : String(error);
    if (process.env.FRIDAY_READINESS === "1") {
      try {
        readinessTrace.trace(`load-failed:${name}`, {
          message,
          stack: String((error && error.stack) || error),
        });
      } catch {
        /* the fatal handler still writes the stack */
      }
    }
    throw error;
  }
}
if (process.env.FRIDAY_READINESS === "1") readinessTrace.trace("before-subsystems");

/** Live model health/cooldown state (rate limits, quota, bad keys). */
const providerHealth = lazyModule(() => new modelRouter.ProviderHealthManager());
const modelUsage = require("./model-usage.cjs");
let usageSaveTimer = null;
const usageLedger = modelUsage.createUsageLedger({
  onChange: () => {
    send("models:usage-changed", { at: Date.now() });
    if (usageSaveTimer) return;
    usageSaveTimer = setTimeout(() => {
      usageSaveTimer = null;
      try {
        writeSettingsAsync({ ...readSettings(), modelUsage: usageLedger.snapshot() });
      } catch (error) {
        log(`model usage could not be saved: ${error?.message || error}`);
      }
    }, 1500);
    if (usageSaveTimer.unref) usageSaveTimer.unref();
  },
});
// The temp fallback in friday-paths stands until the app is ready. userData
// is applied in the whenReady handler below, never on this turn.
if (process.env.FRIDAY_BOOT_SELFTEST && process.env.FRIDAY_WORKSPACE_ROOT) {
  const raw = String(process.env.FRIDAY_WORKSPACE_ROOT).replace(/^["']|["']$/g, "");
  try {
    if (fs.statSync(raw).isDirectory()) paths.setRoot(path.resolve(raw));
  } catch {
    /* resolveWorkspaceRoot asks when the folder is missing */
  }
}
const { WorkspaceWatcher } = loadNamed("watcher", () => require("./watcher.cjs"));
const { checkAllUpdates } = loadNamed("updater", () => require("./updater.cjs"));
const { detectComponents, detectProviders, listOllamaModels } = loadNamed("providers", () =>
  require("./providers.cjs"),
);
const providerRegistry = loadNamed("provider-registry", () => require("./provider-registry.cjs"));
// The hardware probe is read and compiled on the first hardware question, not when this file is evaluated.
const hardwareModule = lazyModule(() => require("./hardware.cjs"));
const detectHardware = (...args) => hardwareModule.detectHardware(...args);
const hardwareFacts = (...args) => hardwareModule.hardwareFacts(...args);
const systemMonitor = loadNamed("system-monitor", () => require("./system-monitor.cjs"));
const serviceHealth = loadNamed("service-health", () => require("./service-health.cjs"));
const { applyUpdate, rollbackUpdate } = loadNamed("updater-apply", () => require("./updater.cjs"));
const importer = loadNamed("importer", () => require("./importer.cjs"));
const buildRunner = loadNamed("builder", () => require("./builder-run.cjs"));
const importFactory = loadNamed("import-factory", () => require("./import-factory.cjs"));
const sandbox = loadNamed("sandbox", () => require("./sandbox.cjs"));
const capabilityIndex = loadNamed("capabilities", () => require("./capabilities.cjs"));
const capabilityVerify = loadNamed("capability-verify", () => require("./capability-verify.cjs"));
const skillPack = loadNamed("skill-pack", () => require("./skill-pack.cjs"));
const toolPack = loadNamed("tool-pack", () => require("./tool-pack.cjs"));
const capabilityKinds = loadNamed("capability-kinds", () => require("./capability-kinds.cjs"));
const fridayTools = loadNamed("tools", () => require("./tools.cjs"));
// The shared toolkit runtime (programs, Python, PowerShell, folders, fetch, health) and the one owner of the jobs a
// toolkit leaves running (timers, recordings, downloads, keep-awake); both read on first use.
const toolkitRuntime = lazyModule(() => require("./toolkit-runtime.cjs"));
const toolkitJobs = lazyModule(() => require("./toolkit-jobs.cjs"));
// Client tools (the model's safe toolkit actions) and the PC-control action list; read on first use.
const toolModelBridge = lazyModule(() => require("./tool-model-bridge.cjs"));
// The catalogue last pushed to the kernel (wire name → toolkit action) and the push debounce (see pushToolCatalog).
let toolCatalog = { tools: [], byWire: new Map() };
let toolCatalogTimer = null;
// Offers an action again when the pause after its repeated failures ends (one timer, only while one is paused).
let toolCatalogRefreshTimer = null;
// The toolkit health owner (toolpacks:health) sets this to its cached read `{[toolkitId]: {ok}}`; null keeps the
// manifest's own health.
let toolCatalogHealthSource = null;
const fridayModules = loadNamed("modules", () => require("./modules.cjs"));
const connectors = loadNamed("connectors", () => require("./connectors.cjs"));
const mcpServer = loadNamed("mcp-server", () => require("./mcp-server.cjs"));
const mcpLaunch = loadNamed("mcp-launch", () => require("./mcp-launch.cjs"));
const mcpPaths = loadNamed("mcp-paths", () => require("./mcp-paths.cjs"));
const startupFlow = loadNamed("startup", () => require("./startup.cjs"));
const fridayBrowser = loadNamed("browser", () => require("./browser.cjs"));
const liveBrowser = loadNamed("browser-live", () => require("./browser-live.cjs"));
const screenVision = loadNamed("screen-vision", () => require("./screen-vision.cjs"));
const diagramOcr = loadNamed("diagram-ocr", () => require("./diagram-ocr.cjs"));
const camera = loadNamed("camera", () => require("./camera.cjs"));
const fridaySkills = loadNamed("skills", () => require("./skills.cjs"));
const fridayAgents = loadNamed("agents", () => require("./agents.cjs"));
// 2D desktop companion (additive; inert until the user enables it).
const { characterRuntime, CharacterController } = loadNamed("character", () => ({
  characterRuntime: require("./character/runtime.cjs"),
  CharacterController: require("./character/index.cjs").CharacterController,
}));
// One authoritative renderer loader. The privileged scheme must be declared
// before the app is ready, so this runs at module scope.
const renderer = loadNamed("renderer", () => require("./renderer.cjs"));
loadNamed("renderer-scheme", () => {
  renderer.registerScheme();
});

const selfMaintenance = loadNamed("self-maintenance", () => require("./self-maintenance.cjs"));
const finetune = loadNamed("finetune", () => require("./finetune.cjs"));
const sourceAccess = loadNamed("source-access", () => require("./source-access.cjs"));
const reminderStore = loadNamed("reminder-engine", () => require("./reminder-engine.cjs"));
const plugins = loadNamed("plugins", () => require("./plugins.cjs"));
const telemetry = loadNamed("telemetry", () => require("./telemetry.cjs"));
const modelsApi = loadNamed("models", () => require("./models.cjs"));
const modelDownload = loadNamed("model-download", () => require("./model-download.cjs"));
const modelImport = loadNamed("model-import", () => require("./model-import.cjs"));
const { resolvePython, invalidatePython } = loadNamed("python", () => require("./python.cjs"));
const tray = loadNamed("tray", () => require("./tray.cjs"));
const startupTasks = loadNamed("startup-tasks", () =>
  require("./startup-tasks.cjs").createStartupRegistry(),
);
// Work that is not needed for the first paint waits for the real window to show (3 s at most); idle work then waits for
// a calm PC, one task at a time, with the thread handed back to the event loop between two tasks.
startupTasks.setGate("after-first-paint", () => afterFirstPaint(3000));
// Idle-only work runs after FRIDAY is ready (30 s at most), then waits for a calm PC; the whole idle phase has a total
// budget (IDLE_PHASE_BUDGET_MS, see runPhase) after which the rest runs without the gate.
const IDLE_READY_WAIT_MS = 30_000;
const IDLE_PHASE_BUDGET_MS = 90_000;
/** FRIDAY has started, nobody talks and the PC is calm: the moment for work that has no hurry. Each wait has an end. */
async function whenIdleAfterStart() {
  await Promise.race([
    fridayReady,
    new Promise((resolve) => setTimeout(resolve, IDLE_READY_WAIT_MS).unref?.()),
  ]);
  await voiceTurn.whenQuiet({ maxMs: 20_000 });
  return scheduler.whenCalm({ maxMs: 20_000 });
}
startupTasks.setGate("idle", whenIdleAfterStart);
const startupTrace = loadNamed("startup-trace", () => require("./startup-trace.cjs"));
if (process.env.FRIDAY_READINESS === "1") readinessTrace.trace("load:voice");
const neuralVoice = loadNamed("neural-voice", () => require("./neural-voice.cjs"));
const voiceIpc = require("./voice-ipc.cjs");
const audioDuck = loadNamed("audio-duck", () => require("./audio-duck.cjs"));
const meetingWatch = loadNamed("meeting-watch", () => require("./meeting-watch.cjs"));
const voiceprint = loadNamed("voiceprint", () => require("./voiceprint.cjs"));
const voiceEnroll = loadNamed("voice-enroll", () => require("./voice-enroll.cjs"));
const voicePrivacy = loadNamed("voice-privacy", () => require("./voice-privacy.cjs"));
const stt = loadNamed("stt", () => require("./stt.cjs"));
const wakeEngine = loadNamed("wake", () => require("./wake-engine.cjs"));
const voiceVerify = loadNamed("voice-verify", () => require("./voice-verify.cjs"));
const remoteAccess = loadNamed("remote-access", () => require("./remote-access.cjs"));
const fridayLibrary = loadNamed("library", () => require("./library.cjs"));
const fridayProjects = loadNamed("projects", () => require("./project-workspaces.cjs"));

const kernelWait = require("./kernel-wait.cjs");
const { runReadiness } = loadNamed("readiness", () => require("./readiness.cjs"));
// Single owner of "what already exists in this root and what may be deleted".
const storageManager = loadNamed("storage", () => require("./storage-manager.cjs"));
/** The start-time storage report, measured in full by the idle task "storage-measure". */
let pendingStorageReport = null;
const stagedAssets = loadNamed("staged-assets", () => require("./staged-assets.cjs"));
const installInventory = loadNamed("install-inventory", () => require("./install-inventory.cjs"));
const localSources = loadNamed("local-sources", () => require("./local-sources.cjs"));
const voicePins = loadNamed("voice-pins", () => require("./voice-pins.cjs"));
const rootMove = loadNamed("root-move", () => require("./root-move.cjs"));
const dataMigrations = loadNamed("data-migrations", () => require("./data-migrations.cjs"));
const builtinsSync = loadNamed("builtins-sync", () => require("./builtins-sync.cjs"));
// Production EXE vs portable branch test EXE. Resolved and applied to the path
// service before ANY FRIDAY path is read, so a test build isolates its mutable
// state while still sharing the models/runtime/assets already on this PC.
const buildChannel = loadNamed("build-channel", () => require("./build-channel.cjs"));
const BUILD_CHANNEL = buildChannel.init({ app, paths });
// Shared with the setup scripts and the readiness test: ONE environment truth.
// In development it lives in the project; in the packaged app it ships as a
// resource, so both builds load exactly the same implementation.
let envRegistryPath = null;
const envRegistry = loadNamed("env-registry", () => {
  const resourcePaths = require("./resource-paths.cjs");
  try {
    const candidate = resourcePaths.resolveResourceFile("scripts/env-registry.cjs");
    if (candidate) {
      envRegistryPath = candidate;
      return require(candidate);
    }
  } catch (error) {
    console.error(
      `[FRIDAY] environment registry unavailable: ${error && error.message ? error.message : error}`,
    );
  }
  // Never let a missing registry stop FRIDAY from starting.
  const empty = { version: 1, updatedAt: null, ready: false, blocking: [], components: [] };
  return {
    readRegistry: () => empty,
    refreshRegistry: () => empty,
    repairComponent: (id) => ({ ok: false, id, error: "registry unavailable in this build" }),
    repairAll: () => ({ registry: empty, results: [] }),
  };
});
if (process.env.FRIDAY_READINESS === "1") readinessTrace.trace("after-requires");

// Every IPC handler is instrumented once, here, so the Diagnostics page can
// show real call counts, durations and failures without each handler
// repeating the same bookkeeping.
const ipcTimeout = require("./ipc-timeout.cjs");
const ipcBudgetTable = require("./ipc-budget-table.cjs");
const rawHandle = ipcMain.handle.bind(ipcMain);
// Scans and refreshes wait while he and FRIDAY are talking (electron/voice-turn.cjs).
const voiceTurn = require("./voice-turn.cjs").createVoiceTurn();
// While FRIDAY starts, a quick call that runs out is logged (channel and method only, never arguments) and waited on
// again instead of reaching the page as an error toast; after "FRIDAY ready" (or after BOOT_GATE_MAX_MS of uptime, when
// the start never gets there) the 30 s limit is unchanged.
ipcTimeout.setBootGate(
  () => stillStarting(),
  (budget) =>
    log(
      `ipc wait ran out while starting: ${budget.channel}${budget.method ? ` ${budget.method}` : ""} (waiting on)`,
    ),
);
ipcMain.handle = (channel, handler) =>
  rawHandle(channel, async (event, ...args) => {
    const started = Date.now();
    voiceTurn.noteCall(channel);
    try {
      const result = await ipcTimeout.withIpcTimeout(channel, () => handler(event, ...args), {
        args,
      });
      telemetry.recordIpc({
        channel,
        ok: true,
        ms: Date.now() - started,
        bytes: telemetry.sizeOf(result),
      });
      return result;
    } catch (error) {
      // A tool call whose wait ended is still running in the kernel: that is an answer, not a failure.
      const still = ipcBudgetTable.stillRunningReply(error, args);
      telemetry.recordIpc({
        channel,
        ok: Boolean(still),
        ms: Date.now() - started,
        ...(still ? {} : { error: String(error?.message || error) }),
      });
      if (still) return still;
      throw error;
    }
  });

/** The pack reads this file. Windows GUI stdout is not a reliable pipe. */
function writeReadinessResult(report) {
  let root = "";
  try {
    root = paths.root() || "";
  } catch {
    root = "";
  }
  if (!root) {
    root = String(process.env.FRIDAY_WORKSPACE_ROOT || "").replace(/^["']|["']$/g, "");
  }
  if (!root) return;
  try {
    const file = path.join(path.resolve(root), "logs", "readiness-result.json");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(report));
    fs.renameSync(tmp, file);
  } catch {
    /* the parent reports a missing marker */
  }
}

let readinessSettled = false;
function finishReadiness(report) {
  if (readinessSettled) return;
  readinessSettled = true;
  readinessTrace.stop();
  const payload =
    report && typeof report === "object"
      ? report
      : { ok: false, stages: [], error: "readiness failed" };
  readinessTrace.trace("finishReadiness", {
    ok: Boolean(payload.ok),
    error: payload.error || "",
  });
  writeReadinessResult(payload);
  // A Windows GUI pipe blocks the main thread on stdout (Electron issue 4552).
  // The result file is the signal. Other platforms still print the line.
  if (!(process.env.FRIDAY_READINESS === "1" && process.platform === "win32")) {
    console.log(`FRIDAY_READINESS_RESULT ${JSON.stringify(payload)}`);
  }
  const code = payload.ok ? 0 : 1;
  void life.requestShutdown("readiness", { code, graceMs: 8000 }).then((started) => {
    if (!started) life.exitNow(code, "readiness");
  });
}

if (process.env.FRIDAY_READINESS === "1") {
  readinessTrace.onExpire((info) => {
    finishReadiness({
      ok: false,
      stages: [
        {
          name: info.stage || "START",
          ok: false,
          detail: info.detail || info.error || "readiness watchdog",
        },
      ],
      error: info.error || "hung after process-start",
      trace: info.events || [],
    });
  });
}

// One FRIDAY per machine: a second launch focuses the running window instead of
// spawning a duplicate kernel against the same workspace.
let fridayInstanceLockHeld = true;
let singleInstance = true;
if (process.env.FRIDAY_BOOT_SELFTEST || process.env.FRIDAY_READINESS === "1") {
  // Setup already started FRIDAY. The lock waits in ConnectNamedPipe
  // (Electron issue 33736). Smoke stops that process. Do not take it here.
  // Readiness is the same runner class: release 38804855858 stayed alive for
  // 5 minutes with no report after the boot check in that job had passed.
  singleInstance = true;
  if (process.env.FRIDAY_READINESS === "1") {
    readinessTrace.trace("single-instance", { held: true, skipped: true });
  }
} else {
  // A relaunch waits for the previous pid before taking the lock. The lock
  // cannot be requested twice in one process, and a normal second launch
  // still leaves immediately so the running window can focus.
  // The bootstrap entry already waited for the previous FRIDAY (without blocking this thread) and says so only when that
  // FRIDAY was released; a dev start or a wait that ran out is still waited for here.
  const previousAwaited = Boolean(
    globalThis.__fridayBootstrap && globalThis.__fridayBootstrap.previousInstanceAwaited,
  );
  if (process.argv.includes("--friday-restart=1") && !previousAwaited) {
    const waited = appLifecycle.waitForPreviousInstance({ file: lifecyclePidFile() });
    if (waited.waited) {
      try {
        log(
          `restart waited for the previous FRIDAY (${waited.released ? "released" : "still held"})`,
        );
      } catch {
        /* the lock decision does not depend on the log */
      }
    }
  }
  singleInstance = app.requestSingleInstanceLock();
}
if (!singleInstance) {
  fridayInstanceLockHeld = false;
  if (process.env.FRIDAY_BOOT_SELFTEST) {
    // A zero exit would look like a mounted boot. The smoke test needs a
    // failed exit and a line it can read after stdout is dropped.
    emitBootSelfTestLine("FRIDAY_BOOT_SELFTEST_FAIL another FRIDAY already holds this PC");
    life.exitNow(1, "boot-lock");
  } else if (process.env.FRIDAY_READINESS === "1") {
    finishReadiness({
      ok: false,
      stages: [],
      error: "another FRIDAY already holds this PC",
    });
  } else {
    earlySplash.close();
    void resolveHeldLock();
  }
} else if (
  fridayInstanceLockHeld &&
  !process.env.FRIDAY_BOOT_SELFTEST &&
  process.env.FRIDAY_READINESS !== "1"
) {
  try {
    const recorded = JSON.parse(fs.readFileSync(lifecyclePidFile(), "utf8"));
    if (
      recorded &&
      recorded.pid &&
      recorded.pid !== process.pid &&
      !appLifecycle.pidAlive(recorded.pid)
    ) {
      log("cleared a stale instance record");
    }
  } catch {
    /* no earlier record */
  }
  appLifecycle.writeOwnerPid(lifecyclePidFile(), process.pid);
  // The record follows the lifecycle state, so a second launch can tell a healthy FRIDAY (its window is showing) from
  // one that is closing or hidden with no way back, and can offer to end that one.
  life.on((event, detail) => {
    if (event === "state" && detail && detail.state && detail.state !== "EXITED") {
      appLifecycle.writeOwnerPid(lifecyclePidFile(), process.pid, { state: detail.state });
    }
  });
}

/**
 * A second launch found the single-instance lock held. It never leaves silently: it logs, gives the holder about
 * three seconds (a first FRIDAY that is closing, or one told to show its window by this very launch), starts a new
 * FRIDAY when the holder has gone, and when the holder is closing or invisible it asks the owner what to do. The pid
 * of the holder is ended only after its identity (image and start time) is checked.
 */
async function resolveHeldLock() {
  const file = lifecyclePidFile();
  const readRecord = () => {
    try {
      return JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      return null;
    }
  };
  const settle = async (budgetMs) => {
    const started = Date.now();
    for (;;) {
      const record = readRecord();
      if (!record || !appLifecycle.ownerRecordLive(record)) return { gone: true, record };
      if (record.state === "READY") return { gone: false, healthy: true, record };
      if (Date.now() - started >= budgetMs) return { gone: false, healthy: false, record };
      await require("node:timers/promises").setTimeout(200);
    }
  };
  try {
    log("another FRIDAY holds the single-instance lock; waiting for it");
  } catch {
    /* the log is not ready this early */
  }
  let outcome = await settle(3000);
  for (let round = 0; round < 3; round += 1) {
    if (outcome.gone) {
      try {
        log("the other FRIDAY is gone; starting a new one");
      } catch {
        /* nothing to log to */
      }
      void life.requestRestart("lock-released");
      return;
    }
    if (outcome.healthy) {
      try {
        log("the other FRIDAY is running with its window showing; this launch ends");
      } catch {
        /* nothing to log to */
      }
      life.exitNow(0, "second-instance");
      return;
    }
    // The dialog needs the app to be ready; this launch has no window of its own.
    if (!app.isReady()) await new Promise((resolve) => app.once("ready", resolve));
    const { response } = await dialog.showMessageBox({
      type: "question",
      buttons: ["Wait", "End it and open", "Cancel"],
      defaultId: 0,
      cancelId: 2,
      title: "FRIDAY is already running",
      message: "Another FRIDAY is still closing or is running without a window.",
      detail:
        "Wait lets it finish. End it and open stops that FRIDAY and everything it started, then opens a new one.",
    });
    if (response === 2) {
      life.exitNow(0, "second-instance-cancelled");
      return;
    }
    if (response === 1 && outcome.record && appLifecycle.ownerRecordLive(outcome.record)) {
      appLifecycle.stopTreeSync(outcome.record.pid);
      await appLifecycle.waitForProcessGone(outcome.record.pid, { timeoutMs: 4000 });
      try {
        log(`ended the other FRIDAY (pid ${outcome.record.pid}) after the owner asked`);
      } catch {
        /* nothing to log to */
      }
    }
    outcome = await settle(8000);
  }
  life.exitNow(0, "second-instance");
}

// Windows groups the taskbar icon and the installed shortcut by this id — with
// the default id the app is filed under "Electron" instead of FRIDAY.
app.setAppUserModelId(portableData.appUserModelId("dev.friday.desk"));

// ---- Diagnostics -----------------------------------------------------------
// A packaged app that throws before its first window would otherwise exit with
// no window and no message. Everything is written to a log next to the data.
function logFile() {
  try {
    // Canonical: <FRIDAY_ROOT>\logs\main.log. Before a folder is picked the
    // service falls back to userData so first-launch failures are still logged.
    return paths.logFile();
  } catch {
    return path.join(require("os").tmpdir(), "friday-main.log");
  }
}

function logRaw(message) {
  const line = `[${new Date().toISOString()}] ${message}\n`;
  // Readiness must not write the GUI stdout pipe. A blocked write never
  // reaches the result file (Electron issue 4552, run 38804855858).
  if (process.env.FRIDAY_READINESS !== "1") {
    try {
      process.stdout.write(line);
    } catch {
      /* a closed console is not a startup failure */
    }
  }
  try {
    const file = logFile();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, line);
  } catch {
    // Logging must never take the app down.
  }
}

function log(message, level = "info") {
  try {
    telemetry.recordLog(level, "main", message);
  } catch {
    logRaw(message);
  }
}

preReadyState.attachLog((message) => log(message));

const KERNEL_HOST = "127.0.0.1";
const kernelBind = require("./kernel-bind.cjs");
let KERNEL_PORT = kernelBind.initialPort(process.env);
let kernelInstanceId = "";
// Per-launch token: the kernel rejects any bridge client that does not present it.
const BRIDGE_TOKEN = crypto.randomBytes(32).toString("hex");
// Per-launch signing secret for tool authorizations. Only this process and the
// kernel it spawned know it, so nothing else can approve a risky tool call.
const TOOL_AUTHORITY_SECRET = crypto.randomBytes(32).toString("hex");
const REGISTRY_KEY = "HKCU\\Software\\FRIDAY";

let kernel = null;
let win = null;
let backgroundThrottle = null;
fatalUiReady = true;
let powerResumeBound = false;
let watcher = null;
let stayHiddenOnLaunch = false;
let forceVisible = false;
// The interface reported its first frame (`ui:first-frame`, sent once by src/renderer/main.tsx). It is the proof that the
// page is on screen and running its code: the boot window leaves on it, and the freeze guard (electron/watchdog.cjs)
// is not armed before it. A new document in the main frame clears it.
let interfaceMounted = false;
// The reveal of the current window, so the first-frame report can run it.
let revealMainWindow = null;
// The window is made before the update's early recovery question (it can take as long
// as the owner takes to answer). `workspace:get` and `first-run:state` wait for this gate, so the page never decides
// "no folder yet" or "first run" on a folder that is still being settled. It opens once, whatever happens.
let openRootReady = () => {};
const rootReady = new Promise((resolve) => {
  openRootReady = resolve;
});
// The interface did not load and the failure page is showing: the window then quits on close (nothing worth hiding to the
// tray), and opening FRIDAY again tries the load again (electron/interface-recovery.cjs).
let interfaceFailed = false;
let interfaceRecovery = null;
let failureDialogOpen = false;
let failureDialogAbort = null;
let lastScan = null;
let lastProviders = null;
let lastComponents = null;
let lastHardware = null;
// Free memory, FRIDAY's own load and the battery, read every few seconds (electron/system-health.cjs).
// The hardware probe the app starts at launch. The kernel waits for it (up to 5 s) so its first start already has
// the plan; before this, the kernel usually started first and ran with no plan at all.
let hardwareBoot = null;
// The first chat turn after launch waits for the probe once; later turns route with whatever is known.
let hardwareBootWaited = false;
const gpuManagerApi = () => require("./gpu-manager.cjs");
let gpuStateMemo = { at: 0, value: null };
/** What the last graphics report said about the card (true, false, or null when Chromium has not said yet). */
let gpuAccelerated = null;
/** The OS's advertised CPU speed limit in percent (the "speed-limit-change" event); 0 until the OS says. */
let osSpeedLimit = 0;
/** The profile the page was last given, so a push goes out only when the answer changed. */
let sentPerfProfile = null;
let pressureMonitor = null;
/**
 * Speech recognition runs on the graphics card only when it is asked to (FRIDAY_STT_CUDA) and both CUDA 12 libraries
 * are present; nothing ever asked, so even a strong NVIDIA card transcribed on the CPU. A usable NVIDIA card now
 * asks. The speech worker still checks the libraries itself and stays on the CPU when they are missing, and an
 * owner who set FRIDAY_STT_CUDA=0 keeps that choice.
 */
function offerGpuToSpeech(hw) {
  try {
    // The owner's Compute choice (Settings > Performance) wins over the plan: GPU asks, CPU forbids.
    const chosen = preReadyState.gpuMode
      ? gpuManagerApi().sttCudaFor(preReadyState.gpuMode.compute)
      : "";
    if (chosen) {
      process.env.FRIDAY_STT_CUDA = chosen;
      return;
    }
    if (process.env.FRIDAY_STT_CUDA !== undefined && process.env.FRIDAY_STT_CUDA !== "") return;
    if (hw && hw.plan && hw.plan.backend === "gpu") process.env.FRIDAY_STT_CUDA = "1";
  } catch {
    /* the CPU path is always there */
  }
}

/** The worker plan for what is free right now: a kernel started under pressure starts lighter. */
/** `FRIDAY_VOICE_CORES`: the speech stack's share under the one thread rule (electron/cpu-topology.cjs `split`). */
function voiceCoresEnv(hardware) {
  const cpu = hardware?.cpu;
  const physical = Number(cpu?.physicalCores);
  if (!(physical >= 1)) return {};
  // The measured topology (P/E split included) goes through the one thread rule; the training and build budgets are
  // exported with the voice one so the trainers and the build read the same split (never more than 64 GB counted).
  return require("./cpu-topology.cjs").coreEnv(
    {
      physicalCores: physical,
      logicalThreads: Number(cpu?.threads) || Number(cpu?.logicalCores) || null,
      performanceCores: Number(cpu?.performanceCores) || null,
      efficiencyCores: Number.isInteger(cpu?.efficiencyCores) ? cpu.efficiencyCores : null,
    },
    {
      ramGb: require("./setup-thresholds.cjs").planRamGb(hardware?.memory?.totalGb),
      llmOn: chatComputesOn(hardware),
    },
    {},
  );
}
/** Where the last local chat model was really placed ("" until one was): the plan stands in before that. */
let chatPlaced = "";
/** Where the language model computes on this PC: with the card doing it, its cores go to the ear and the voice. */
function chatComputesOn(hardware) {
  if (preReadyState.gpuMode?.compute === "cpu") return "cpu";
  if (chatPlaced) return chatPlaced;
  return hardware?.plan?.backend === "gpu" ? "gpu" : "cpu";
}
/** A chat model that moved between the card and the processor moves the speech threads with it (next worker start). */
function noteChatPlacement(placement) {
  const now = placement?.kind === "gpu" ? "gpu" : placement ? "cpu" : "";
  if (!now || now === chatPlaced) return;
  chatPlaced = now;
  exportCoreBudget(lastHardware);
  stt.noteVoiceCores?.();
}
/** The budget keys this app set itself: only those move with the plan; a figure the owner set is never touched. */
const ownCoreBudget = new Map();
/** The training and build core budgets (the one thread rule) go into this process's environment for the trainers it starts. */
function exportCoreBudget(hardware) {
  for (const [key, value] of Object.entries(voiceCoresEnv(hardware)))
    if (!(Number(process.env[key]) >= 1) || process.env[key] === ownCoreBudget.get(key)) {
      process.env[key] = value;
      ownCoreBudget.set(key, value);
    }
}
/** Where the last hardware probe is kept so the first kernel start has its thread and memory budget (hardware-plan-store.cjs). */
function hardwarePlanFile() {
  return path.join(app.getPath("userData"), "hardware-plan.json");
}
/** A new probe result: it becomes the plan, is saved for the next start and sets the scheduler's tier. */
function adoptHardware(hw) {
  lastHardware = hw;
  hardwareAt = Date.now();
  exportCoreBudget(hw);
  offerGpuToSpeech(hw);
  try {
    applyPcTier(startupScheduler.tierFromHardware(hw));
  } catch {
    /* the tier stays */
  }
  void hardwarePlanStore.save({ fs, file: hardwarePlanFile(), os: require("node:os"), hw });
}
/** Before the first kernel start: the saved plan stands in until the probe answers (it is replaced, never trusted for long). */
function seedHardwareFromDisk() {
  if (lastHardware) return;
  const saved = hardwarePlanStore.load({ fs, file: hardwarePlanFile(), os: require("node:os") });
  if (!saved) return;
  lastHardware = saved;
  hardwareAt = 0;
  exportCoreBudget(saved);
  try {
    applyPcTier(startupScheduler.tierFromHardware(saved));
  } catch {
    /* the tier stays */
  }
  log(`hardware plan from the last start: ${saved.plan.backend}, ${saved.plan.threads} threads`);
}
function currentPlan({ spawn = false } = {}) {
  if (!lastHardware) return null;
  return systemHealth.adaptPlan(
    lastHardware.plan,
    pressureMonitor ? pressureMonitor.snapshot() : null,
    { spawn },
  );
}
// The live thread budget file the kernel re-reads when it builds a speech session (kernel/voice_budget.py): written at
// the kernel's start and whenever the pressure reading changes (battery, speed limit, memory), so a session built after
// the PC is plugged in again gets its full count even though the kernel's start-time threads cannot change.
const runtimeBudgetFile = () => path.join(app.getPath("userData"), "runtime-budget.json");
let runtimeBudgetWriter = null;
function publishRuntimeBudget() {
  try {
    if (!lastHardware?.plan) return;
    const budget = systemHealth.runtimeBudget(
      lastHardware.plan,
      pressureMonitor ? pressureMonitor.snapshot() : null,
    );
    runtimeBudgetWriter ??= systemHealth.createBudgetWriter({ fs, file: runtimeBudgetFile() });
    void runtimeBudgetWriter.write(budget);
  } catch {
    /* the kernel then applies no ceiling */
  }
}
/**
 * What the model router may know about this PC: the last hardware probe plus the free memory right now, and
 * Electron's own GPU list once it has answered. Before the first probe finishes the memory, CPU-class and GPU fields
 * are null (no live number stands in for a probe, see hardwareFacts), so routing keeps its normal order.
 */
let electronGpuInfo = null;
function routingHardwareFacts() {
  if (!electronGpuInfo && app && typeof app.getGPUInfo === "function") {
    electronGpuInfo = {};
    app
      .getGPUInfo("basic")
      .then((info) => {
        electronGpuInfo = info || {};
      })
      .catch(() => {});
  }
  const facts = hardwareFacts(lastHardware, {
    freeRamGb: require("node:os").freemem() / 1024 ** 3,
    gpuInfo: electronGpuInfo,
    power: livePowerState(),
  });
  return withGpuBudget(facts);
}
/**
 * The router's video-memory number follows the GPU manager: the live free memory (re-read by the manager, not the
 * start-up figure), under the owner's FRIDAY_MAX_VRAM_GB ceiling, and none at all when Compute is CPU
 * (electron/gpu-manager.cjs). Facts with no measured card stay as they are.
 */
function withGpuBudget(facts) {
  try {
    const state = gpuStateMemo.value;
    if (!facts || !state) return facts;
    let free = state.vram?.freeMb != null ? state.vram.freeMb / 1024 : null;
    if (state.compute?.mode === "cpu") free = 0;
    else if (free !== null && state.maxVramGb > 0) free = Math.min(free, state.maxVramGb);
    return free === null ? facts : { ...facts, vramFreeGb: Math.round(free * 10) / 10 };
  } catch {
    return facts;
  }
}

/**
 * Electron's powerMonitor is the better word on "unplugged" than a battery status code. Its thermal state exists on
 * macOS only, so on Windows it is null and the facts say "not measured" (never a made-up "nominal").
 */
function livePowerState() {
  try {
    const monitor = require("electron").powerMonitor;
    if (!monitor || typeof monitor.isOnBatteryPower !== "function") return null;
    return {
      onBatteryPower: monitor.isOnBatteryPower() === true,
      thermalState:
        process.platform === "darwin" && typeof monitor.getCurrentThermalState === "function"
          ? monitor.getCurrentThermalState()
          : null,
    };
  } catch {
    return null;
  }
}

/**
 * What the hardware probe needs beyond the folder: where the model cache is, and whether the network round trip may be
 * measured. A latency probe touches the network, so it runs only when the owner already allows it (neither privacy
 * mode nor a local-only route, and the PC is online); otherwise latency stays "not measured".
 */
function hardwareProbeOptions() {
  const root = getWorkspaceRoot();
  let allowNetwork = false;
  try {
    allowNetwork = !egressLocalOnly() && !netStatus.isOffline();
  } catch {
    allowNetwork = false;
  }
  return { root, modelCacheRoot: root ? path.join(root, "models") : null, allowNetwork };
}
const bootSteps = [];
const activeChats = new Map();
// Turns the owner stopped before their kernel socket existed (electron/chat-abort.cjs).
const { createChatAbortRegistry, legOf } = require("./chat-abort.cjs");
const chatAborts = createChatAbortRegistry();
let kernelReady = false;
// True while an update's health record failed only for a slow AI service start: the kernel-ready hook re-judges it.
let lateHealthWatch = false;
let kernelStartPromise = null;
// Why the kernel is unavailable, so chat can say something actionable.
let kernelFailure = "";
/** True from app start (and from the start of every restart) until the kernel process is spawned or has failed to. */
let kernelBootPending = true;
/** When the AI service last stopped answering (ms since the epoch), 0 while it answers or has not been started yet. */
let kernelDownSince = 0;
let kernelStderr = "";
let shutdownStarted = false;
/** Filled in after restartKernel() exists so the exit handler can recover. */
let kernelAuto = null;

// ---- Primary folder (chosen by the installer, persisted here) --------------
/** Packaged builds read the icon from resources/, dev reads it from the repo. */
function appIconPath() {
  const candidates = [
    path.join(process.resourcesPath || "", "icons", "friday.ico"),
    path.join(process.resourcesPath || "", "resources", "icons", "friday.ico"),
    path.join(__dirname, "..", "resources", "icons", "friday.ico"),
  ];
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch {
      // Unreadable path — try the next candidate.
    }
  }
  return undefined;
}

// Two settings files, one meaning. The copy in userData is only a bootstrap
// pointer (it is how we find the chosen folder at all); once a folder exists
// the authoritative copy lives in <workspace>/config, next to
// friday-preferences.json, so it survives reinstalls with the rest of the data.
const bootstrapSettingsFile = () => {
  try {
    // userData waits for ready, and this file has not returned to the event
    // loop yet. The ready handler reads the pointer.
    if (typeof app.isReady === "function" && !app.isReady()) return "";
    return path.join(app.getPath("userData"), "friday-settings.json");
  } catch {
    return "";
  }
};

/** The settings of this profile: FRIDAY Test keeps its own in profiles/test and never writes the installed FRIDAY's. */
const workspaceSettingsFile = (root) =>
  root ? path.join(paths.layoutBase(root, "config"), "config", "friday-settings.json") : null;

/** The first start of FRIDAY Test in a folder begins with the settings the installed FRIDAY has there. */
const seededRoots = new Set();
function seededSettingsFile(root) {
  const own = workspaceSettingsFile(root);
  if (!own || seededRoots.has(root)) return own;
  seededRoots.add(root);
  const shared = path.join(root, "config", "friday-settings.json");
  if (own === shared || fs.existsSync(own) || !fs.existsSync(shared)) return own;
  try {
    fs.mkdirSync(path.dirname(own), { recursive: true });
    fs.copyFileSync(shared, own, fs.constants.COPYFILE_EXCL);
    settingsCache.invalidate(own);
  } catch (error) {
    log(`the settings of FRIDAY Test start empty: ${error?.message || error}`);
  }
  return own;
}

/**
 * Read a FRIDAY config file. A file that is present but unreadable (truncated
 * by a crash, edited by hand) is quarantined next to itself instead of being
 * silently ignored: the owner keeps the old bytes, FRIDAY starts from a valid
 * record, and the same repair never has to run twice. Nothing here ever opens
 * a file with the OS shell — config is only ever read and written in-process.
 */
function readJsonFile(file, { repair = false } = {}) {
  // One read and parse per change of the file, not one per call (electron/settings-cache.cjs): the cache is dropped by
  // every save and by any change of the file's size or time. A file that is not JSON is never cached, so the repair
  // below runs for it every time.
  const read = settingsCache.read(file);
  if (read.ok) return read.value && typeof read.value === "object" ? read.value : {};
  if (read.reason !== "invalid") return {}; // absent (or not readable) is normal, not a fault
  if (repair) {
    try {
      const backup = `${file}.corrupt-${Date.now()}`;
      fs.writeFileSync(backup, read.raw);
      fs.rmSync(file, { force: true });
      settingsCache.invalidate(file);
      log(`config repaired: ${file} was not valid JSON — kept a copy at ${backup}`);
    } catch (writeError) {
      log(`config repair failed for ${file}: ${writeError?.message || writeError}`);
    }
  } else {
    log(`config unreadable: ${file} (${read.error?.message || read.error})`);
  }
  // The safe writer keeps the previous good body beside the file: use it before giving up on the settings.
  try {
    const earlier = JSON.parse(fs.readFileSync(`${file}.bak`, "utf8"));
    if (earlier && typeof earlier === "object") {
      log(`config ${file} was damaged; the last good copy was used`);
      return earlier;
    }
  } catch {
    /* no usable backup either */
  }
  return {};
}

// Settings and state are saved without stopping the thread that owns the window: a synchronous write (flush, backup,
// rename with retries) on a busy disk was long enough for Windows to mark the window "Not Responding" while the owner
// moved a settings slider. A burst of changes writes only the newest body (electron/write-queue.cjs).
const persistQueue = require("./write-queue.cjs").createWriteQueue();

// Runtime saves of the desktop settings go through the queue with the asynchronous writer, and a read answers the body
// on its way (electron/settings-store.cjs). Start-up and the folder choice keep the synchronous writeSettings.
const settingsStore = require("./settings-store.cjs").createSettingsStore({
  readJson: (file) => readJsonFile(file),
  bootstrapFile: () => bootstrapSettingsFile(),
  workspaceFile: (root) => seededSettingsFile(root),
  queue: persistQueue,
  safeWrite,
  log: (line) => log(line),
});

function readSettings() {
  return settingsStore.read();
}

/**
 * Validate the ONE canonical config location (<FRIDAY_ROOT>/config) before any
 * subsystem reads it. Idempotent: a healthy config is left untouched, a corrupt
 * one is quarantined and rewritten from the values FRIDAY already knows, and no
 * user data is lost. Returns the repairs that were actually made.
 */
function ensureCanonicalConfig(root) {
  if (!root) return { root: null, repaired: [] };
  const repaired = [];
  const file = seededSettingsFile(root);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
  } catch (error) {
    log(`config folder could not be created in ${root}: ${error?.message || error}`);
    return { root, repaired };
  }
  const bootstrap = readJsonFile(bootstrapSettingsFile(), { repair: true });
  if (fs.existsSync(file)) {
    const before = fs.existsSync(file);
    const value = readJsonFile(file, { repair: true });
    if (before && !fs.existsSync(file)) {
      repaired.push("friday-settings.json");
      try {
        fs.writeFileSync(file, JSON.stringify({ ...bootstrap, workspaceRoot: root }, null, 2));
        settingsCache.invalidate(file);
      } catch (error) {
        log(`config could not be rewritten: ${error?.message || error}`);
      }
    } else if (value.workspaceRoot && path.resolve(value.workspaceRoot) !== path.resolve(root)) {
      // A folder that was copied or renamed still points at its old location.
      // Rewriting the pointer keeps ONE root instead of resurrecting a second.
      try {
        fs.writeFileSync(file, JSON.stringify({ ...value, workspaceRoot: root }, null, 2));
        settingsCache.invalidate(file);
        repaired.push("workspaceRoot");
      } catch (error) {
        log(`config pointer could not be updated: ${error?.message || error}`);
      }
    }
  } else {
    try {
      fs.writeFileSync(file, JSON.stringify({ ...bootstrap, workspaceRoot: root }, null, 2));
      settingsCache.invalidate(file);
      repaired.push("friday-settings.json");
    } catch (error) {
      log(`config could not be created: ${error?.message || error}`);
    }
  }
  return { root, repaired };
}

// The persisted pointer is the earliest moment the real root is known, so the
// path service is primed here — before any subsystem asks for a folder.
try {
  paths.setRoot(readJsonFile(bootstrapSettingsFile()).workspaceRoot || null);
} catch {
  /* no pointer yet: the fallback root stays in effect until setup runs */
}
try {
  telemetry.hydrate();
} catch {
  /* empty or unreadable log file is fine */
}

/** Kept for diagnostics/back-compat: the path settings are read from today. */
const settingsFile = () =>
  workspaceSettingsFile(readSettings().workspaceRoot) || bootstrapSettingsFile();

/**
 * Start-up and the folder choice only: on disk before this returns (the pointer must be readable before any folder is
 * known). Every other save is writeSettingsAsync.
 */
function writeSettings(next) {
  const root = next.workspaceRoot;
  // A folder the pointer did not name until now (installed again, another PC, another folder) brings its own settings:
  // they stay as they are. What was read before that belongs to the folder before, or is empty.
  if (root && !paths.sameFolder(readJsonFile(bootstrapSettingsFile()).workspaceRoot, root)) {
    const kept = readJsonFile(seededSettingsFile(root));
    if (Object.keys(kept).length) {
      settingsStore.writeSync({ ...kept, workspaceRoot: root });
      return;
    }
  }
  settingsStore.writeSync(next);
}

/** A runtime save: off the thread that owns the window; readSettings answers the new body at once. */
function writeSettingsAsync(next) {
  stallJournal.mark("settings-save");
  return settingsStore.writeAsync(next);
}

// The installer writes the chosen workspace to HKCU\Software\FRIDAY.
function readRegistryWorkspace() {
  // The pointer belongs to the installed FRIDAY; the portable EXE has its own folder and never reads it.
  if (PORTABLE_RUN) return Promise.resolve(null);
  if (process.platform !== "win32") return null;
  // `reg` has hung a boot on CI, so every attempt is bounded. reg.exe prints in the OEM code page, which
  // turns a Hindi or accented user name into "?": friday-paths reads it through a UTF-8 console, then
  // PowerShell Base64, then the plain query (windowsHide keeps the black console window off the screen).
  return paths.readRegistryWorkspace({ execFile });
}

/** What Setup recorded when its Python repair could not finish (empty when nothing is pending). */
let setupPendingReason = "";

/**
 * Once the AI service answers, Setup's "Python runtime pending" mark is stale: it is cleared. Until then its reason is
 * logged and offered through app:paths, so it does not vanish with Setup's window.
 */
async function settleSetupPending() {
  if (PORTABLE_RUN || process.platform !== "win32") return;
  try {
    const reason = await paths.readSetupPending({ execFile, profile: paths.profile() });
    if (!reason) {
      setupPendingReason = "";
      return;
    }
    if (kernelReady) {
      await paths.clearSetupPending({ execFile, profile: paths.profile() });
      log(`setup: the Python runtime is working now; cleared the pending mark (${reason})`);
      setupPendingReason = "";
    } else {
      setupPendingReason = reason;
      log(
        `setup: Python runtime setup did not finish (${reason}); Setup & Doctor can finish it`,
        "warn",
      );
    }
  } catch {
    /* the registry is a bonus signal */
  }
}

function writeRegistryWorkspace(root) {
  // ...and never overwrites it: that would move the installed FRIDAY onto the portable one's data.
  if (PORTABLE_RUN) return;
  if (process.platform !== "win32") return;
  execFile(
    "reg",
    ["add", REGISTRY_KEY, "/v", "WorkspacePath", "/t", "REG_SZ", "/d", root, "/f"],
    { windowsHide: true },
    () => {},
  );
}

/** Same sandboxes as scripts/friday-root.cjs THROWAWAY_ROOT (pinned by a test). */
const THROWAWAY_ROOT =
  /[\\/]_?(?:temp|tmp)[\\/](?:friday-installer-smoke-[0-9a-f]{32}|friday-readiness-[A-Za-z0-9]{6})(?:[\\/]|$)/i;

/**
 * The recorded FRIDAY folder that was not reachable at the last resolve (null when it was found or none was recorded).
 * The folder page offers it back as Retry, which is workspace:set on that same path.
 */
let staleWorkspaceRoot = null;

/**
 * Setup's registry pointer, read after the program's own folder was published as the root: a pointer that names another
 * folder, or none, is rewritten to the own folder (and the old name is logged; its data is never moved or deleted).
 * `settled` is the resolver's reader of a recorded folder (a test sandbox or an unreachable folder reads as none).
 */
async function repairWorkspacePointer(own, recorded, settled) {
  try {
    const fromRegistry = settled(await readRegistryWorkspace());
    if (paths.sameFolder(own, fromRegistry)) return;
    const old = fromRegistry || (recorded ? String(recorded) : "");
    if (old && !paths.sameFolder(own, old)) {
      log(
        `this FRIDAY runs from ${own}; the recorded folder ${old} is left as it is (its data is not moved or deleted) and the pointer now names ${own}`,
      );
    }
    writeRegistryWorkspace(own);
  } catch (error) {
    log(`the folder pointer could not be repaired: ${error?.message || error}`, "warn");
  }
}

/**
 * Whether the pointer file and the workspace copy of the settings both already name `root` and both read as valid JSON:
 * a write of that same folder would only run two fsync writes on the thread that starts the window, so it is skipped.
 * A missing, damaged or different file reads as "no", and the write (which repairs it) runs as before.
 */
function settingsAlreadyName(root) {
  try {
    const copy = workspaceSettingsFile(root);
    if (!root || !copy) return false;
    return [bootstrapSettingsFile(), copy].every((file) => {
      const read = settingsCache.read(file);
      return read.ok && Boolean(read.value) && paths.sameFolder(read.value.workspaceRoot, root);
    });
  } catch {
    return false;
  }
}

async function resolveWorkspaceRoot() {
  staleWorkspaceRoot = null;
  const publish = (value) => {
    paths.setRoot(value || null);
    if (value) staleWorkspaceRoot = null;
    return value || null;
  };
  // A pointer to a folder that no longer exists (the user moved or deleted it)
  // must never be published: FRIDAY stops and asks for a folder again instead
  // of quietly recreating a second home at the stale path.
  const usable = (value) => {
    if (!value) return null;
    try {
      if (fs.statSync(value).isDirectory()) return path.resolve(value);
    } catch {
      /* not on disk any more */
    }
    log(`the recorded FRIDAY folder is not available: ${value} — asking for a folder`);
    // Remembered for the folder page: the owner is told his folder is only unreachable (a disk not connected), and
    // the recorded pointer stays as it is until he chooses another folder himself.
    if (!staleWorkspaceRoot) staleWorkspaceRoot = String(value);
    return null;
  };
  // A recorded folder inside a test sandbox under %TEMP% (installer smoke,
  // readiness) is never this owner's FRIDAY home: an interrupted test can
  // leave that pointer behind. Only an explicit FRIDAY_WORKSPACE_ROOT (which
  // those tests set for their own launch) may select one. The readiness run
  // itself restarts without that variable to prove FRIDAY rediscovers its own
  // sandbox, so the filter is off for that harness launch only.
  const settled = (value) => {
    if (value && process.env.FRIDAY_READINESS !== "1" && THROWAWAY_ROOT.test(String(value))) {
      log(`ignoring a FRIDAY folder left by a test run: ${value}`);
      return null;
    }
    return usable(value);
  };
  const fromEnv = usable(process.env.FRIDAY_WORKSPACE_ROOT);
  if (fromEnv) {
    // An explicitly selected folder is recorded like any other selection, so
    // the next launch rediscovers exactly the same root on its own.
    writeSettings({ ...readSettings(), workspaceRoot: fromEnv });
    return publish(fromEnv);
  }

  // The folder the program itself lives in (<root>\App\FRIDAY.exe with its data beside it) is its own root. It is
  // published at once: the registry is a process start that can take seconds, and nothing it says can move the app away
  // from its own folder. A pointer that names another folder (an older install, a stale record) is rewritten to the app's
  // folder, and the other folder's data is left exactly where it is. The rewrite waits for the registry read, which now
  // runs behind the window (the pointer is only repaired, never needed to find the folder).
  // He may have chosen another folder in Settings for the app that lies here (electron/root-move.cjs): then that one is
  // the root. When it cannot be reached now, FRIDAY asks and never opens the older data in silence.
  const beside = PORTABLE_RUN ? "" : usable(paths.ownRoot({ execPath: process.execPath }));
  const own = beside ? usable(rootMove.follow(beside)) : "";
  if (beside && !own) return publish(null);
  if (own) {
    const recorded = readSettings().workspaceRoot;
    // The same folder is recorded in both files on every normal start: nothing is written then (the pointer repair
    // below still runs, and any difference or damage is written as before).
    if (!settingsAlreadyName(own)) writeSettings({ ...readSettings(), workspaceRoot: own });
    void repairWorkspacePointer(own, recorded, settled);
    return publish(own);
  }
  // Setup is the authoritative workspace selector. This must be checked before
  // the cached renderer setting so reinstall/repair can intentionally select a
  // different existing FRIDAY folder without deleting any user data.
  // A pointer that names the program's own files (<root>\App\resources, which an older FRIDAY recorded, or the program
  // folder itself when it holds no data) means the folder that holds App: that folder is used and the pointer is
  // rewritten to name it. Only the pointer changes; nothing is moved or deleted. A portable run's program files under
  // %TEMP% name no FRIDAY folder. Any other folder inside App is left to the uninstaller's own guard.
  const healed = (value, where) => {
    const mapped = value ? paths.programPointerRoot(value) : null;
    if (!mapped) return value;
    const home = mapped.root ? usable(mapped.root) : null;
    if (!home) {
      log(`ignoring a recorded FRIDAY folder that names program files: ${value} (${where})`);
      return null;
    }
    log(
      `the recorded FRIDAY folder ${value} (${where}) is inside the program folder; FRIDAY's folder is ${home} and the pointer now names it (nothing was moved)`,
    );
    if (where === "registry") writeRegistryWorkspace(home);
    else writeSettings({ ...readSettings(), workspaceRoot: home });
    return home;
  };
  const fromRegistry = healed(settled(await readRegistryWorkspace()), "registry");
  if (fromRegistry) {
    writeSettings({ ...readSettings(), workspaceRoot: fromRegistry });
    return publish(fromRegistry);
  }
  const stored = healed(settled(readSettings().workspaceRoot), "settings");
  if (stored) return publish(stored);
  // The portable EXE has its own FRIDAY folder beside its settings, so it never has to ask.
  if (PORTABLE_RUN && portableMode.root) {
    const own = usable(portableMode.root);
    if (own) {
      writeSettings({ ...readSettings(), workspaceRoot: own });
      return publish(own);
    }
  }
  // No invented default: first run must ask for a folder.
  return publish(null);
}

/**
 * Local builds: folders on this PC that hold a `friday-bundle.json` (a CMD build placed next to the install, the
 * folder Setup ran from, a recorded build root). On by default; `install.useLocalBuilds` and FRIDAY_LOCAL_BUNDLES=0 turn
 * it off. Only hash-verified files are ever used and nothing is overwritten.
 */
const localBuildsMemo = { key: "", at: 0, entries: [] };
const LOCAL_BUILDS_MEMO_MS = 30_000;

function localBuildsOn() {
  return (
    ownerPrefToggle("installUseLocalBuilds", true) &&
    String(process.env.FRIDAY_LOCAL_BUNDLES ?? "1").trim() !== "0"
  );
}

/** The local builds found for the FRIDAY folder, remembered for a short while (the registry read is a process spawn). */
function discoverLocalBuilds(root = getWorkspaceRoot()) {
  if (!root) return [];
  const useLocalBuilds = ownerPrefToggle("installUseLocalBuilds", true);
  const key = `${root}|${useLocalBuilds}|${productVersion()}`;
  if (localBuildsMemo.key === key && Date.now() - localBuildsMemo.at < LOCAL_BUILDS_MEMO_MS) {
    return localBuildsMemo.entries;
  }
  const entries = localSources.discoverLocalBundles(root, {
    useLocalBuilds,
    appVersion: productVersion(),
  });
  localBuildsMemo.key = key;
  localBuildsMemo.at = Date.now();
  localBuildsMemo.entries = entries;
  return entries;
}

/**
 * The same list with the registry read awaited first, so the first answer already holds the install-source folder and
 * the main loop never waits on `reg query`. The memo is filled, so the sync reader above answers from it afterwards.
 */
async function discoverLocalBuildsAsync(root = getWorkspaceRoot()) {
  if (!root) return [];
  const useLocalBuilds = ownerPrefToggle("installUseLocalBuilds", true);
  const key = `${root}|${useLocalBuilds}|${productVersion()}`;
  if (localBuildsMemo.key === key && Date.now() - localBuildsMemo.at < LOCAL_BUILDS_MEMO_MS) {
    return localBuildsMemo.entries;
  }
  const entries = await localSources.discoverLocalBundlesAsync(root, {
    useLocalBuilds,
    appVersion: productVersion(),
  });
  localBuildsMemo.key = key;
  localBuildsMemo.at = Date.now();
  localBuildsMemo.entries = entries;
  return entries;
}

/**
 * Catalog rows gain `localSource: { origin, dir }` when a local build holds that model with its files on this PC.
 * The matching itself is install-inventory's one matcher (the same one the inventory rows use). Only the voice-model
 * rows hold a pinned model a build can carry (the upstream pins of the voice registry); a chat-model row is an engine
 * tag and a runtime row is a tool, neither has a pin, so those rows stay as they are.
 */
function catalogWithLocalSources(catalog, entries = discoverLocalBuilds()) {
  if (!catalog || !Array.isArray(catalog.rows) || !Array.isArray(entries) || !entries.length) {
    return catalog;
  }
  const root = getWorkspaceRoot();
  const rows = catalog.rows.map((row) => {
    if (row?.kind !== "voice-model") return row;
    const found = installInventory.localSourceFor(row.id, entries, { root });
    return found ? { ...row, localSource: found } : row;
  });
  return { ...catalog, rows };
}

/**
 * What setup could not finish (<root>/runtime/setup-notices.json) rides the catalogue as `setupNotices`, each with the row
 * that finishes it; an item that is installed now is cleared. The reader is scripts/setup-notices.cjs, loaded from
 * resources/ like the other setup scripts; without it the list is empty.
 */
let setupNoticesReader;
function setupNotices() {
  if (setupNoticesReader !== undefined) return setupNoticesReader;
  setupNoticesReader = loadNamed("setup-notices", () => {
    try {
      const file = require("./resource-paths.cjs").resolveResourceFile("scripts/setup-notices.cjs");
      return file ? require(file) : null;
    } catch (error) {
      console.error(`[FRIDAY] setup notices unavailable: ${error?.message || error}`);
      return null;
    }
  });
  return setupNoticesReader;
}
function catalogWithSetupNotices(catalog) {
  return require("./installer-catalog.cjs").withSetupNotices(catalog, {
    root: getWorkspaceRoot(),
    notices: setupNotices(),
  });
}

/**
 * Move what setup and the build staged in `.friday-dev` into the chosen root, and copy verified items from a build
 * root on this PC into free places. Every item is logged by its result. Never throws.
 */
async function adoptStagedDownloads(root) {
  try {
    // Build roots are one of the local builds: the owner's setting turns them off for this call too.
    const options = localBuildsOn() ? {} : { env: { ...process.env, FRIDAY_LOCAL_BUNDLES: "0" } };
    const report = await stagedAssets.adopt(root, options);
    for (const row of report.items || []) {
      if (String(row.reason || "").startsWith("failed:")) continue;
      const how = row.result === "in-place" ? "already in place" : row.result;
      log(
        `local download ${row.id}: ${how}${row.reason ? ` (${row.reason})` : ""}, from ${row.origin}`,
      );
    }
    for (const row of report.failed) {
      log(
        `staged download ${row.item} could not be moved (${row.error}); it is fetched again on use`,
      );
    }
    if (Array.isArray(report.swept) && report.swept.length) {
      log(
        `local download: swept ${report.swept.length} stale partial copies (${report.swept.join(", ")})`,
      );
    }
    return report;
  } catch (error) {
    log(`staged downloads were not adopted: ${String(error?.message || error)}`);
    return null;
  }
}

function getWorkspaceRoot() {
  return readSettings().workspaceRoot || null;
}

/**
 * Where FRIDAY's own runtime data lives. Workspace first — the folder the user
 * picked owns the database, memory, conversations and state — with userData as
 * the fallback only before setup has chosen a folder.
 */
function dataDir() {
  return paths.dir("data");
}

/**
 * Storage root for encrypted provider keys: the selected FRIDAY folder and
 * nothing else. Before setup there is no credential store — keys are never
 * parked in userData or a temp folder where they would outlive an uninstall.
 */
function keyStoreRoot() {
  return paths.root();
}

/**
 * Open the stored provider keys and tokens once, after Electron is ready, so every synchronous
 * reader sees them (electron/secret-box.cjs). Bounded: a slow OS keystore can never hold startup,
 * and a key that is not open yet reads as "not set" until it is.
 */
async function primeSecretStores(root = keyStoreRoot()) {
  if (!root) return;
  const work = Promise.allSettled([
    require("./models.cjs").primeKeys(root),
    require("./credentials.cjs").prime(root),
  ]);
  let timer;
  const limit = new Promise((resolve) => {
    timer = setTimeout(resolve, 5000);
  });
  try {
    await Promise.race([work, limit]);
  } finally {
    clearTimeout(timer);
  }
}

function setWorkspaceRoot(root) {
  // Every subsystem reads its folders from the path service, so the root must
  // be published here before anything else touches disk.
  paths.setRoot(root);
  writeSettings({ ...readSettings(), workspaceRoot: root });
  writeRegistryWorkspace(root);
  // Legacy credential files (root-level, or the pre-setup bootstrap folder)
  // are folded into <root>/config exactly once, then the canonical store is
  // the only authority. Nothing about the key values is logged.
  try {
    const bootstrap = [];
    try {
      bootstrap.push(app.getPath("userData"));
    } catch {
      /* not available in tests */
    }
    require("./models.cjs").migrateCredentials(root, bootstrap);
  } catch (error) {
    log(`credential migration skipped: ${error?.message || error}`);
  }
  try {
    telemetry.hydrate();
  } catch {
    /* new folder may not have a log yet */
  }
  return root;
}

// ---- Startup sequence ------------------------------------------------------
function sendNow(channel, payload) {
  try {
    if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return;
    win.webContents.send(channel, payload);
  } catch (error) {
    logRaw(`renderer event dropped (${channel}): ${error?.message || error}`);
  }
}

// Words of one reply that arrive within a frame go out as one message (electron/chat-delta-merge.cjs); every other
// chat event flushes the held words first, so the order the window sees is the order they happened.
const chatDeltas = require("./chat-delta-merge.cjs").createDeltaMerger((delta) =>
  sendNow("chat:delta", delta),
);

/** Chat turns the main process asked for itself (the voice test): their events go to it and never to the window. */
const chatWatchers = new Map();

function send(channel, payload) {
  if (chatWatchers.size && chatWatchers.has(payload?.requestId)) {
    chatWatchers.get(payload.requestId)(channel, payload);
    return;
  }
  if (channel === "chat:delta" && payload && !payload.replace && typeof payload.text === "string") {
    chatDeltas.push(payload);
    return;
  }
  if (typeof channel === "string" && channel.startsWith("chat:")) chatDeltas.flush();
  if (channel === "capabilities:changed" || channel === "installer:catalog-changed")
    scheduleToolCatalogPush();
  // Which plugins hear what is read again after any switch, install or update.
  if (channel === "capabilities:changed") plugins.forgetSubscriptions();
  // An install, an update or a scan changed what is on this PC: every toolkit's health is read again.
  if (channel === "installer:catalog-changed") clearToolkitHealth();
  if (channel === "capabilities:changed" || channel === "toolpacks:health-changed")
    noteMcpCatalogChanged();
  sendNow(channel, payload);
}

/** A switch, a tool or its health changed: a client that follows friday://catalog is told. Loads nothing by itself. */
function noteMcpCatalogChanged() {
  if (loadHooks.isLoaded("mcp-server")) mcpServer.notifyDesk("friday://catalog");
}

// Whether the window is shown and the PC awake and unlocked (electron/app-visibility.cjs). The page pauses only what is
// for the eye while it is false; the services never listen to it.
const appVisibility = require("./app-visibility.cjs");
const visibility = appVisibility.createAppVisibility({
  send: (channel, payload) => send(channel, payload),
  log: (message) => log(message),
});
ipcMain.handle("app:visibility", () => visibility.get());
// The live sampler (PowerShell counters, nvidia-smi, IPC) runs only while the window is on screen; it samples once at once
// when the window comes back, and reads the network counters less often on the page's lower tiers.
visibility.onChange((payload) => {
  systemMonitor.setActive(payload.active);
  if (payload.active) scheduleQos();
});
systemMonitor.setActive(visibility.isActive());

// One canonical live telemetry sampler for the whole app (CPU/RAM/GPU/disk).
systemMonitor.init(send);
telemetry.init(send);
// The Logs page asks to be fed rows (ref-counted per page); nobody listening means nothing is sent to the page.
{
  // sender id -> how many listeners that page has; a page counts once toward telemetry.watch however many it has.
  const watching = new Map();
  const hooked = new Set();
  const release = (id) => {
    if (watching.delete(id)) telemetry.watch(-1);
  };
  ipcMain.on("telemetry:watch", (event, delta) => {
    const sender = event.sender;
    const id = sender.id;
    const before = watching.get(id) || 0;
    const next = Math.max(0, before + (delta < 0 ? -1 : 1));
    if (next === 0) return release(id);
    watching.set(id, next);
    if (before > 0) return undefined;
    telemetry.watch(1);
    if (!hooked.has(id)) {
      hooked.add(id);
      sender.once("destroyed", () => {
        hooked.delete(id);
        release(id);
      });
      // A page that reloads or navigates drops its listeners without saying so: its count starts again from zero.
      sender.on("did-start-navigation", (details, _url, isInPlace, isMainFrame) => {
        const main = details?.isMainFrame ?? isMainFrame;
        const inPlace = details?.isSameDocument ?? isInPlace;
        if (main && !inPlace) release(id);
      });
    }
    return undefined;
  });
}
// One canonical live prober for FRIDAY's own services (kernel/db/engines).
serviceHealth.init(send, {
  kernelUrl: `http://${KERNEL_HOST}:${KERNEL_PORT}`,
  userData: keyStoreRoot,
});

/** The boot clock: process start, so the boot screen counts the owner's whole wait, not the renderer's. */
const bootTracker = bootPlan.createTracker({ startedAt: Date.now() - process.uptime() * 1000 });
let bootSeq = 0;

const SPLASH_BLOCKER_STEPS = new Set(["Verifying kernel", "FRIDAY ready", "Background start-up"]);

/** One report to the boot screen and the first window: the step itself and the weighted `boot:progress` event. */
function bootEmit(step, progress) {
  bootSteps.push(step);
  send("boot:step", step);
  send("boot:progress", progress);
  if (earlySplash.shown) {
    const percent = Math.min(99, Math.round((progress.weightDone / progress.weightTotal) * 100));
    earlySplash.progress(percent, progress.detail || progress.label);
    // A step that cannot go on is named on the splash with its cause, and the line clears when it passes. Only these
    // three: "missing" also means "nothing to restore yet" on a first start, which is not a problem.
    if (step && SPLASH_BLOCKER_STEPS.has(step.label)) {
      if (step.status === "missing" && step.detail) earlySplash.fail(step.detail);
      else if (step.status === "ok" || step.status === "warn") earlySplash.note("", "");
    }
  }
}

/** A stage starts: the boot screen shows it working (with a live clock) before it has anything to report. */
function bootBegin(label, detail = "") {
  const started = bootTracker.begin(label, detail);
  if (!started) return null;
  const step = {
    label,
    status: "running",
    detail: started.text,
    at: started.at,
    stage: started.id,
    seq: (bootSeq += 1),
  };
  bootEmit(step, started.event);
  return step;
}

/**
 * A running stage shows a new live line (the kernel's "Importing the AI service 12 s"): the same report again with its
 * detail, so the stage keeps its start, its place in the order and its clock, and the list of steps does not grow. A stage
 * that is not running (not begun, or already finished) is left alone.
 */
function bootDetail(label, detail) {
  const stage = bootPlan.stageFor(label);
  if (!stage) return null;
  for (let index = bootSteps.length - 1; index >= 0; index -= 1) {
    const step = bootSteps[index];
    if (step.stage !== stage) continue;
    if (step.status !== "running" || step.detail === detail) return null;
    const next = { ...step, detail };
    bootSteps[index] = next;
    send("boot:step", next);
    if (earlySplash.shown) earlySplash.status(detail);
    return next;
  }
  return null;
}

/**
 * Boot progress: buffered so the UI gets the full sequence once it loads. `status` is "ok", "warn", "missing" or
 * "skipped" (not needed now or on demand, with the reason as the detail): a stage ends in one of these four, and "ok" is
 * only reported after the thing it names has answered.
 */
function boot(label, status = "ok", detail = "") {
  // `stage` ties the step to a stage of the boot plan (electron/boot-plan.cjs); a detail line has none.
  const done = bootTracker.finish(label, status, detail);
  if (label === "FRIDAY ready") {
    markFridayReady();
    // The work a tier held back until FRIDAY is ready (process spawns, disk scans, the self-index) may start.
    scheduler.markReady();
    noteStartup("friday-ready");
    commitBootTimeline();
  }
  const step = {
    label,
    status,
    detail,
    at: done.at,
    stage: bootPlan.stageFor(label),
    seq: (bootSeq += 1),
    ms: done.ms,
  };
  bootEmit(step, done.event);
  return step;
}
boot.begin = bootBegin;

// A full scan walks the whole workspace, so it is never run twice for the same
// question: the UI gets the cached result unless it explicitly asks to refresh.
let rescanTimer = null;
let scanGeneration = 0;

function rescan(root) {
  if (!root) return null;
  const generation = ++scanGeneration;
  return new Promise((resolve, reject) => {
    const worker = new Worker(path.join(__dirname, "scan-worker.cjs"), { workerData: { root } });
    let settled = false;
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      if (error) reject(error);
      else resolve(result);
    };
    worker.once("message", (message) => {
      if (!message?.ok) {
        finish(new Error(message?.error || "Workspace scan failed"));
        return;
      }
      if (generation === scanGeneration) {
        lastScan = message.result;
        send("workspace:scanned", lastScan);
      }
      finish(null, message.result);
    });
    worker.once("error", (error) => finish(error));
    worker.once("exit", (code) => {
      if (code !== 0) finish(new Error(`Workspace scan worker stopped (${code})`));
    });
  });
}

let connectivityTimer = null;

/** Debounced connectivity recompute + broadcast (watcher and imports use it). */
function scheduleConnectivityRefresh(delay = 2000) {
  if (connectivityTimer) return;
  connectivityTimer = setTimeout(() => {
    connectivityTimer = null;
    // The scan reads the whole source tree: it runs in a worker thread, never on the message loop.
    voiceTurn
      .whenQuiet()
      .then(() =>
        connectivityGraph.connectivityAsync(
          projectPaths.resolveProjectRoot({ appPath: app.getAppPath() }),
          { refresh: true },
        ),
      )
      .then((graph) => {
        send("connectivity:changed", { at: graph.at, ok: graph.ok, summary: graph.summary });
      })
      .catch((error) => log(`connectivity refresh failed: ${error.message}`));
  }, delay);
}

/** Coalesced rescan used by the watcher — bursts of edits cost one scan. */
function scheduleRescan(root, delay = 1200) {
  if (rescanTimer) return;
  if (ownerPrefToggle("autoIndex", true) === false) return;
  rescanTimer = setTimeout(() => {
    rescanTimer = null;
    void voiceTurn
      .whenQuiet()
      .then(() => rescan(root || getWorkspaceRoot()))
      .catch((error) => log(`workspace rescan failed: ${error.message}`));
  }, delay);
}

const fileChangeBatcher = require("./change-batcher.cjs").createChangeBatcher({
  dispatch: (payload) => {
    void readCapabilitiesFirst()
      .then(() =>
        plugins.dispatch(capabilityRoots(), "on-file-change", payload, {
          services: pluginServices,
        }),
      )
      .catch((error) => log(`plugin on-file-change failed: ${error?.message || error}`));
  },
});

function startWatching(root, approvedFolders) {
  if (ownerPrefToggle("repoWatch", true) === false) {
    if (watcher) {
      watcher.stop();
      watcher = null;
    }
    return;
  }
  watcher ??= new WorkspaceWatcher((change) => {
    // Classify with the same rules the importer uses so hot-reloadable areas
    // are reported exactly like an applied import.
    const { area, hot } = importer.classify(`${change.component}/${change.file || ""}`);
    // Tell the UI immediately; the expensive rescan is coalesced behind it.
    // A change only requires a restart when the file is genuinely read once at
    // process start (watcher.RESTART_FILES). Hot areas reload in place, and
    // FRIDAY's own runtime writes never ask the user to restart.
    const restartRequired = Boolean(change.restartRequired);
    if (restartRequired) noteRestartRequired(change.relative || change.component);
    send("workspace:changed", { ...change, area, hot, restartRequired });
    if (change.dataOnly) {
      send("senses:event", {
        sense: "folder",
        at: change.at || Date.now(),
        text: String(change.file || "changed").slice(0, 120),
        path: String(change.relative || ""),
        hour: new Date().getHours(),
      });
    }
    // One plugin dispatch per window for a burst of changes, never one per file (electron/change-batcher.cjs).
    fileChangeBatcher.push({
      component: change.component,
      file: change.file || "",
      relative: change.relative || `${change.component}/${change.file || ""}`,
      at: change.at || Date.now(),
    });
    // Feed the same event into self-maintenance: it updates the architecture
    // index and publishes an impact verdict for this change.
    selfMaintenance.noteChange({
      path: `${change.component}/${change.file || ""}`,
      component: change.component,
      file: change.file,
    });
    scheduleRescan(getWorkspaceRoot());
    // The connection graph is derived from files, so a change can invalidate
    // it. Recomputing is cheap and debounced by the same burst timer, which is
    // what keeps every section's list connected after a future upgrade.
    scheduleConnectivityRefresh();
  });
  const folders = Array.isArray(approvedFolders) ? approvedFolders : [];
  watcher.start(root, { approvedFolders: folders });
}

/**
 * The kernel's canonical config folder: <FRIDAY root>/config. The seed files
 * that ship with the build (models.yaml, kernel.yaml) are copied in so the
 * installed EXE never reads them from a development checkout; the owner can edit
 * their own copy and an update never overwrites an edited one (config-seed.cjs).
 */
function ensureKernelConfigDir() {
  let configDir = null;
  try {
    configDir = paths.dir("config");
  } catch {
    return null;
  }
  if (!configDir) return null;
  try {
    fs.mkdirSync(configDir, { recursive: true });
    const resourcePaths = require("./resource-paths.cjs");
    // Copied once, and brought forward on an update unless the owner edited it
    // (then the new shipped file is saved beside it as <name>.new).
    const synced = require("./config-seed.cjs").syncSeedConfig({
      dir: configDir,
      names: ["models.yaml", "kernel.yaml"],
      resolve: (name) => resourcePaths.resolveConfigFile(name),
    });
    for (const row of synced) {
      if (row.action !== "current") log(`config ${row.name}: ${row.action}`);
    }
  } catch (error) {
    log(`kernel config seed failed: ${error?.message || error}`);
  }
  return configDir;
}

let eventLoopLag = null;

function startupLogFile() {
  try {
    return path.join(app.getPath("userData"), "logs", "startup-progress.jsonl");
  } catch {
    return "";
  }
}

function noteStartup(milestone) {
  scheduler.milestone(milestone);
  if (milestone === "window-shown" || milestone === "renderer-loaded") firstPaintResolve();
  if (milestone === "interactive") {
    // One compact line for every launch, so a slow start on the owner's PC can be read back from the log.
    log(`startup: ${scheduler.summaryLine()}`);
  }
  startupTrace.note(milestone, null, startupLogFile());
}

/**
 * The boot timeline (electron/startup-trace.cjs): once per start, when FRIDAY is ready and the window is interactive, one
 * row (the milestones, how long each boot step and each kernel start step took, the five worst stalls and the cold
 * flags) joins <FRIDAY folder>/logs/boot-timeline.json, the last ten starts. The Doctor's Start-up row reads it. Only
 * names and durations are kept; the write is asynchronous and a failure is silent.
 */
let bootTimelineCold = Promise.resolve({});
let bootTimelineCommitted = false;

/**
 * What was cold at this start, read before the window opens and only where main can really see it: a first start, an
 * empty code cache and a missing architecture index. A flag that cannot be read is left out, never guessed.
 */
async function readColdFlags(root, mode) {
  const cold = { firstRun: mode === "first-run" };
  try {
    const cached = await fs.promises.readdir(
      path.join(app.getPath("userData"), "Code Cache", "js"),
    );
    cold.noCodeCache = cached.length === 0;
  } catch (error) {
    if (error?.code === "ENOENT") cold.noCodeCache = true;
  }
  if (root) {
    cold.noIndex = await fs.promises
      .access(path.join(root, "database", "architecture-index.json"))
      .then(() => false)
      .catch((error) => error?.code === "ENOENT");
  }
  return cold;
}

/** The boot steps as the timeline keeps them: a step that was announced and then finished is one row, the finished one. */
function timelineSteps() {
  const own = bootSteps.filter(
    (step, index) =>
      step.status !== "running" ||
      !bootSteps.some((later, at) => at > index && later.label === step.label),
  );
  const kernel = (kernelStartSteps ? kernelStartSteps.snapshot() : [])
    .filter((row) => row.state === "done")
    .map((row) => ({ label: `Services ${row.id}`, status: "ok", ms: row.ms }));
  return [...own, ...kernel];
}

function commitBootTimeline() {
  if (bootTimelineCommitted || !fridayReadyFlag) return;
  if (!scheduler.timeline().some((row) => row.name === "interactive")) return;
  // A readiness or boot self-test run is not a start the owner made.
  if (process.env.FRIDAY_READINESS === "1" || process.env.FRIDAY_BOOT_SELFTEST) return;
  bootTimelineCommitted = true;
  const base = getWorkspaceRoot() || app.getPath("userData");
  void bootTimelineCold.then((cold) =>
    startupTrace
      .createTimelineWriter({
        file: path.join(base, "logs", startupTrace.TIMELINE_FILE),
        collect: () => ({
          startedAt: bootTracker.startedAt,
          version: productVersion(),
          tier: scheduler.tier(),
          milestones: scheduler.timeline(),
          steps: timelineSteps(),
          stalls: stallJournal.shared.worstRows(),
          cold,
        }),
      })
      .commit(),
  );
}

/** True when this launch came from the sign-in entry: `--friday-login` on Windows, the OS flag on macOS. */
function loginLaunchHidden() {
  // A portable FRIDAY never starts at sign-in, so a leftover marker never keeps its window hidden.
  if (PORTABLE_RUN) return false;
  let settings = null;
  try {
    settings = app.getLoginItemSettings();
  } catch {
    settings = null;
  }
  return loginItem.startedAtLogin(process.argv, settings);
}

/** A previous crash may have left a kernel FRIDAY started. Anything else on the port stays up. */
async function recoverStaleOwned() {
  const registry = ownerPidRegistry();
  let recovered = false;
  // Nothing recorded by an earlier run: no process table to read, no waiting. (A port held by another program is
  // reported below as before.)
  if (!registry.list().length) {
    if (await portBusy(KERNEL_PORT)) {
      log("kernel port is in use by a process FRIDAY did not start; leaving it alone");
    }
    return;
  }
  for (const row of registry.list()) {
    if (!appLifecycle.shouldStop(row)) registry.forget(row.pid);
    else if (appLifecycle.pidAlive(row.pid)) {
      log(`recovering a leftover FRIDAY ${row.role} (pid ${row.pid})`);
      recovered = true;
    }
  }
  // Rows survive a crash or a reboot, so a pid may now belong to an unrelated program. The registry stops a row only
  // while the live process still has the image and start time that were recorded, and drops every other row.
  await registry.stopAllAsync();
  if (recovered) {
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline && (await portBusy(KERNEL_PORT))) {
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
  }
  if (await portBusy(KERNEL_PORT)) {
    log("kernel port is in use by a process FRIDAY did not start; leaving it alone");
  }
}

function healStaleBootState(root) {
  if (!root || process.env.FRIDAY_READINESS === "1") return;
  const marker = path.join(root, "logs", "readiness-result.json");
  try {
    JSON.parse(fs.readFileSync(marker, "utf8"));
  } catch (error) {
    if (error && error.code === "ENOENT") return;
    try {
      fs.rmSync(marker, { force: true });
      log("cleared a corrupt readiness marker");
    } catch {
      /* the next launch reports the same line if it is still unreadable */
    }
  }
}

/** First start of the portable EXE: install the kernel's packages into its own Python, with progress. Never throws. */
const PORTABLE_PYTHON_BUDGET_MS = 10 * 60_000;
async function preparePortablePython(root, python, resourcePaths) {
  const label = PORTABLE_RUN
    ? "Preparing the portable Python environment"
    : "Completing FRIDAY's Python environment";
  try {
    const kernelDeps = require("./kernel-deps.cjs");
    const file = resourcePaths.resolveResourceFile("kernel/requirements.txt");
    if (!file) return;
    if (await kernelDeps.canImportCore(python)) return;
    boot(
      label,
      "ok",
      PORTABLE_RUN
        ? "first start: installing FRIDAY's Python packages (needs the internet)"
        : "an earlier install was cut: adding the missing Python packages (needs the internet)",
    );
    // Bounded, and ended by a quit (the pip child is tracked): the window and the boot list never wait on it for ever.
    const out = await Promise.race([
      kernelDeps.ensureCoreImportable({ root, file, python, log }),
      new Promise((resolve) =>
        setTimeout(
          () =>
            resolve({
              ready: false,
              error: "the package install is still running in the background",
            }),
          PORTABLE_PYTHON_BUDGET_MS,
        ).unref?.(),
      ),
    ]);
    if (out.ready) boot(label, "ok", "FRIDAY's Python packages are installed");
    else boot(label, "warn", out.error ? String(out.error).split("\n").pop() : "not finished");
  } catch (error) {
    log(`portable Python preparation: ${error?.message || error}`);
  }
}

// The resolved FRIDAY folder, as stt.cjs and neural-voice.cjs already pass it to their workers: the kernel's own
// speech calls (stt.transcribe_file, voice_runtime.speak_wav_bytes) look for the weights setup wrote under
// <FRIDAY_ROOT> and otherwise fell back to ~/.friday/models. Semantic memory reads its embedding model from the
// folder setup fetched it into (kernel/memory.py applies CHROMA_CACHE_DIR to Chroma).
function kernelRootEnv() {
  const root = paths.root();
  if (!root) return {};
  // The browser, the models of Ollama and of Hugging Face: one place each, for the kernel and everything started from here.
  require("./tool-places.cjs").applyToolPlaces({ root });
  return {
    // With the profile: FRIDAY Test keeps its database, memory and settings in <root>/profiles/test, in the kernel too.
    ...paths.rootEnv(),
    CHROMA_CACHE_DIR: process.env.CHROMA_CACHE_DIR || path.join(root, "cache", "chroma"),
  };
}

/** The most the first spawn of a PC with no saved plan waits for the hardware probe (it runs beside the other waits). */
const HARDWARE_SPAWN_WAIT_MS = 1500;

async function startKernel(root) {
  kernelBootPending = true;
  try {
    await startKernelNow(root);
  } finally {
    kernelBootPending = false;
  }
}

async function startKernelNow(root) {
  // Single-root rule: the kernel owns SQLite, memory and state, so it must
  // never run before a FRIDAY folder exists — starting it early would create a
  // second FRIDAY-owned data store under AppData. First run asks for a folder
  // and restartKernel() brings the service up the moment one is selected.
  if (!root) {
    kernelReady = false;
    kernelFailure = "No FRIDAY folder has been selected yet.";
    boot("Starting services", "warn", kernelFailure);
    return;
  }
  // Never run two kernels against one SQLite file / port.
  if (kernel) await stopKernel();
  kernelInstanceId = "";
  // The sub-steps of this start (finding Python, the process, the imports, the wait for /health): the boot screen shows
  // the running one as a live line, and the boot timeline keeps how long each took.
  const kernelSteps = kernelWait.createKernelStartSteps();
  kernelStartSteps = kernelSteps;
  kernelSteps.begin();
  // The recovery of a leftover kernel and the first hardware probe run beside the interpreter lookup below and are
  // awaited just before the spawn, so neither adds its own time to the path to a running kernel.
  const staleRecovery = recoverStaleOwned();
  // The saved plan of the last start gives the first spawn its thread and memory budget (the probe answers later).
  seedHardwareFromDisk();
  let hardwareWait = Promise.resolve();
  if (!lastHardware && hardwareBoot) {
    hardwareWait = Promise.race([
      hardwareBoot,
      new Promise((resolve) => setTimeout(resolve, HARDWARE_SPAWN_WAIT_MS)),
    ]);
  }
  await staleRecovery;
  if (process.env.FRIDAY_READINESS === "1") {
    KERNEL_PORT = kernelBind.initialPort(process.env);
  } else if (await portBusy(KERNEL_PORT)) {
    // The portable EXE never adopts a kernel that is already running: it would be another FRIDAY's, with another
    // database. It takes a free port instead.
    const own = PORTABLE_RUN ? false : await kernelBind.probeFriday(KERNEL_PORT);
    if (!own) {
      const next = await kernelBind.pickFreePort();
      log(`kernel port ${KERNEL_PORT} is held by another program; using ${next}`);
      KERNEL_PORT = next;
    } else {
      log("kernel port is in use by FRIDAY; leaving that process alone");
    }
  }
  const checkout = paths.checkoutGuard(root);
  if (checkout.checkout) log(`the FRIDAY folder is the source folder too: ${root}`);

  // A packaged app must resolve its interpreter from the installed runtime and
  // the selected FRIDAY folder — never from a source checkout that only exists
  // on a development machine.
  readinessTrace.trace("kernel-spawn");
  const resolvedPython = await resolvePython(app.isPackaged ? null : path.join(__dirname, ".."));
  const python = resolvedPython?.exe;
  const pythonPrefix = resolvedPython?.prefix || [];

  const resourcePaths = require("./resource-paths.cjs");
  const entry = resourcePaths.resolveResourceFile("kernel/main.py") || "";
  // The portable EXE starts with an empty folder of its own, so its Python has no packages yet: they are installed now,
  // before the kernel starts and with a line on the boot screen, not minutes later in the background.
  // The same for an environment whose install was cut: it starts but lacks the kernel's packages (`ready` false).
  if (
    (PORTABLE_RUN || resolvedPython?.ready === false) &&
    resolvedPython?.managed !== false &&
    resolvedPython &&
    app.isPackaged &&
    !app.__fridayQuitting
  ) {
    await preparePortablePython(root, resolvedPython, resourcePaths);
  }
  // A quit that arrived during the waits above: no kernel is started inside a closing app.
  if (app.__fridayQuitting) {
    log("the kernel was not started: FRIDAY is closing");
    return;
  }
  await hardwareWait;
  const kernelConfigDir = ensureKernelConfigDir();

  kernelReady = false;
  kernelFailure = "";

  if (!fs.existsSync(entry)) {
    kernelFailure = `The local AI service is missing from this installation (${entry}).`;
    boot("Starting services", "warn", kernelFailure);
    return;
  }

  if (!python) {
    kernelFailure = "FRIDAY's isolated Python runtime was not found. Run Setup again to repair it.";
    boot("Starting services", "warn", kernelFailure);
    return;
  }

  kernelInstanceId = crypto.randomUUID();
  // The live thread budget the new kernel re-reads is current before it exists (an older file never caps this start).
  publishRuntimeBudget();
  // The router keeps its model list in memory only: a new kernel starts empty, so the next sync must really send.
  lastKernelSyncHash = "";
  // What is installed on this PC joins PATH before the kernel starts, as after an install: the registry's Machine and
  // User PATH and the allow-listed variables (CUDA_PATH, JAVA_HOME ...), App Paths, and the Program Files and winget
  // folders (electron/windows-path.cjs). The start waits 1.5 s at most; a slower read still lands in
  // runtime\managed-path.json, which the running kernel re-reads on its next spawn.
  try {
    await toolchain.refreshProcessPathWithin(root, 1500);
  } catch {
    /* the kernel then starts with the PATH it already has */
  }
  // Everything the kernel prints, and how it ended, goes to <root>/logs/kernel-output.log (one file per start), so a
  // kernel that never listens can be read back: the readiness run prints no kernel text on its console.
  kernelBind.startKernelOutput(
    root,
    `[launcher] ${new Date().toISOString()} start: ${python} ${[...pythonPrefix, entry].join(" ")} (port ${KERNEL_PORT}, app pid ${process.pid}, ${process.platform} ${process.arch}, packaged ${app.isPackaged})`,
  );
  // A packaged kernel never stands in the program folder (or a Portable extraction): that would refuse to be
  // replaced or deleted while any helper of hers is still closing.
  const kernelCwd = app.isPackaged ? { cwd: require("os").tmpdir() } : {};
  try {
    kernel = spawn(python, [...pythonPrefix, entry], {
      ...kernelCwd,
      env: {
        ...require("./python-places.cjs").isolatedPythonEnv(process.env),
        FRIDAY_BRIDGE_TOKEN: BRIDGE_TOKEN,
        FRIDAY_INSTANCE_ID: kernelInstanceId,
        // The kernel ends itself when this process is gone (kernel/parent_watch.py): its stdin is a pipe that
        // closes with us, and the pid is polled as a second guard.
        FRIDAY_PARENT_PID: String(process.pid),
        FRIDAY_TOOL_AUTHORITY_SECRET: TOOL_AUTHORITY_SECRET,
        FRIDAY_HOST: KERNEL_HOST,
        FRIDAY_PORT: String(KERNEL_PORT),
        // Workspace first: everything the user owns stays in the folder they
        // picked. userData is used only before setup has chosen one.
        FRIDAY_DATA_DIR: dataDir(),
        // The one config folder the kernel reads models.yaml/kernel.yaml from.
        ...(kernelConfigDir ? { FRIDAY_CONFIG_DIR: kernelConfigDir } : {}),
        // A read-only install folder must never be written to at import time.
        PYTHONDONTWRITEBYTECODE: "1",
        // A kernel that hangs or dies shows why in <root>/logs/kernel-output.log: output reaches the pipe line by
        // line, a native crash prints its stack, and a readiness run asks for every thread's stack when the kernel
        // has not started listening after 40 s.
        PYTHONUNBUFFERED: "1",
        PYTHONFAULTHANDLER: "1",
        ...(process.env.FRIDAY_READINESS === "1" ? { FRIDAY_KERNEL_HANG_DUMP: "40" } : {}),
        // The kernel re-scans this root on every launch and then watches it.
        FRIDAY_WORKSPACE_ROOT: root || "",
        // The resolved FRIDAY folder and the Chroma model cache setup filled (see kernelRootEnv).
        ...kernelRootEnv(),
        // Packaged builds never read a source checkout; only a dev run may.
        FRIDAY_PACKAGED: app.isPackaged ? "1" : "",
        // Phone companion: the kernel only listens on the LAN when the user
        // turned this on in Settings. Off means loopback only.
        FRIDAY_LAN: readSettings().companionEnabled ? "1" : "",
        // Hardware auto-tuning: the kernel and its providers size themselves
        // from the profile the app already detected instead of guessing.
        ...(lastHardware
          ? {
              FRIDAY_BACKEND: currentPlan().backend,
              FRIDAY_THREADS: String(currentPlan({ spawn: true }).threads),
              FRIDAY_RUNTIME_BUDGET: runtimeBudgetFile(),
              FRIDAY_MAX_RAM_GB: String(currentPlan().maxRamGb),
              FRIDAY_MAX_VRAM_GB: String(currentPlan().maxVramGb),
              FRIDAY_GPU_FALLBACK: currentPlan().fallback,
              // The owner's Compute choice and the live GPU state file the kernel re-reads before each model load.
              ...gpuManagerApi().kernelEnv({
                state: gpuStateMemo.value,
                mode: gpuManagerApi().readMode({
                  file: gpuManagerApi().modeFile(app.getPath("userData")),
                }),
                maxVramGb: currentPlan().maxVramGb,
                stateFile: gpuStateFile(),
              }),
              // The libraries the kernel really uses read these, not the FRIDAY_ ones above.
              ...systemHealth.threadEnv(currentPlan({ spawn: true }).threads),
              // ONE thread rule for the speech stack: its share of the cores the interface leaves free.
              ...voiceCoresEnv(lastHardware),
            }
          : {}),
      },
      // The stdin pipe is the kernel's parent-death signal on macOS and Linux. On Windows the kernel watches the pid
      // alone (kernel/parent_watch.py) and its own children must not inherit an open pipe, so stdin is the null device.
      stdio: [process.platform === "win32" ? "ignore" : "pipe", "pipe", "pipe"],
      // Without this Windows opens a console window for the Python kernel on
      // every launch and restart — the "popup" the owner sees at boot.
      windowsHide: true,
    });
    ownerPidRegistry().track("kernel", kernel, python);
    // The AI service steps aside for the window from its first instruction, not after it answers: its imports are the
    // heaviest part of the boot, and on a two-core PC they would otherwise take a core from the window while it paints.
    if (kernel.pid) priority.lowerKernel(kernel.pid);
    kernelBind.appendKernelOutput(root, `[launcher] spawned pid ${kernel.pid || "none"}\n`);
    kernelSteps.spawned();
  } catch (error) {
    kernelBind.appendKernelOutput(root, `[launcher] spawn failed: ${error?.stack || error}\n`);
    kernel = null;
    kernelFailure = `Python could not be started (${python}). Install Python 3 and reopen FRIDAY.`;
    log(`kernel spawn failed: ${error?.stack || error}`);
    boot("Starting services", "warn", kernelFailure);
    return;
  }

  // The last lines of kernel output make an unavailable kernel diagnosable.
  const { kernelLogLevel } = require("./diagnostics.cjs");
  // Kernel text is collected and handled on one timer (see kernel-bind.cjs): a boot sends hundreds of one-line chunks,
  // and a synchronous file append, IPC message, telemetry call and console write for each would stall the thread that
  // pumps the window's messages (the "Not Responding" ghost window).
  const kernelOut = kernelBind.createKernelOutputBuffer({
    root,
    onFlush(groups) {
      for (const { level, text } of groups) {
        if (level === "launcher") continue;
        // The kernel's own text tells when its imports are over.
        kernelSteps.output(text);
        send("kernel:log", { level, text });
        for (const line of String(text).split(/\r?\n/)) {
          // uvicorn writes INFO lines to stderr; each line keeps its own level.
          const lineLevel = kernelLogLevel(line, level === "error" ? "stderr" : "stdout");
          if (line.trim()) telemetry.recordLog(lineLevel, "kernel", line);
        }
        // Readiness owns one result file, and a packaged app has no console: kernel text on a pipe is synchronous on
        // Windows and can block the main thread.
        if (process.env.FRIDAY_READINESS !== "1" && !app.isPackaged) {
          process.stdout.write(`[kernel:${level}] ${text}`);
        }
      }
    },
  });
  const noteLauncher = (text) => {
    kernelOut.push("launcher", text);
    void kernelOut.flush();
  };
  const forward = (level) => (chunk) => {
    const text = chunk.toString();
    if (level === "error") kernelStderr = `${kernelStderr}${text}`.slice(-2000);
    kernelOut.push(level, text);
  };

  kernel.stdout.on("data", forward("info"));
  kernel.stderr.on("data", forward("error"));
  // An event from an older kernel that arrives after a newer one started must not mark the new one as down.
  const thisKernel = kernel;
  kernel.on("error", (err) => {
    noteLauncher(`[launcher] process error: ${err?.stack || err}\n`);
    if (kernel === thisKernel) {
      kernelReady = false;
      kernel = null;
      kernelDownSince ||= Date.now();
    }
    kernelFailure =
      err?.code === "ENOENT"
        ? `Python was not found (tried "${python}"). Install Python 3 and reopen FRIDAY.`
        : `The local AI service could not start: ${err.message}`;
    send("kernel:log", { level: "error", text: String(err) });
    telemetry.recordLog("error", "kernel", String(err));
    boot("Starting services", "warn", kernelFailure);
    serviceHealth.invalidate();
  });
  thisKernel.on("exit", (code, signal) => {
    noteLauncher(
      `[launcher] ${new Date().toISOString()} kernel exited: code ${code ?? "none"}, signal ${signal || "none"}\n`,
    );
    if (kernel === thisKernel) {
      kernelReady = false;
      kernel = null;
      kernelDownSince ||= Date.now();
    }
    if (code !== 0 && code !== null) {
      const tail = kernelStderr.trim().split("\n").slice(-2).join(" ").slice(0, 300);
      kernelFailure = `The local AI service stopped (exit ${code}).${tail ? ` ${tail}` : ""}`;
    }
    if (code !== 0 && code !== null && !shutdownStarted) {
      require("./watchdog.cjs").note({ kind: "kernel", detail: `exit ${code}` });
    }
    send("kernel:exit", { code });
    // Drop the last health snapshot so the UI cannot keep showing kernel
    // "online" for the rest of the 5s probe window after a real crash.
    serviceHealth.invalidate();
    // Unexpected mid-session crash: try restartKernel() with backoff. A
    // deliberate stop (apply-fix, folder change, quit) is ignored here.
    kernelAuto?.onProcessExit(code, { shutdownStarted, signal });
  });

  // The process now exists, so a wait can tell a dead kernel from a starting one.
  kernelBootPending = false;
  kernelStartPromise = waitForKernel().finally(() => {
    kernelStartPromise = null;
  });
  followKernel(thisKernel, kernelStartPromise, root, kernelOut, kernelSteps);
}

/**
 * The follower for one spawned kernel (electron/kernel-wait.cjs): keeps asking /health after the first wait gave up, so a
 * slow PC connects by itself; reports starting, slow, ready, stuck and unresponsive with the cause from the kernel's own
 * log (event kernel:starting and the Doctor row); restarts a stuck or unresponsive kernel once, then stops and says why.
 * It never blocks: every wait is asynchronous.
 */
let kernelFollowerRestarts = 0;
let kernelHealthPhase = "";
let kernelStartState = { state: "idle", elapsedMs: 0, phase: "", cause: "", detail: "" };
/** The sub-steps of the kernel start in progress or last finished (electron/kernel-wait.cjs). */
let kernelStartSteps = null;

function followKernel(thisKernel, firstWait, root, kernelOut, kernelSteps) {
  const report = (state, extra = {}) => {
    const tail = kernelBind.tailKernelOutput(root, 3);
    kernelStartState = {
      state,
      elapsedMs: extra.elapsedMs || 0,
      phase: kernelHealthPhase,
      cause: state === "stuck" || state === "unresponsive" ? tail.join(" ").slice(-300) : "",
      detail: state === "starting" || state === "slow" ? extra.detail || "" : "",
    };
    send("kernel:starting", { ...kernelStartState, tail });
    return tail;
  };
  const restartOnce = async (why, state, extra) => {
    // The log is flushed first, so the cause the owner reads is the kernel's last words, not the 250 ms before.
    await kernelOut.drain().catch(() => undefined);
    const tail = report(state, extra);
    const cause = tail.join(" ").slice(-300);
    log(`kernel ${why} (${Math.round((extra.elapsedMs || 0) / 1000)} s): ${cause || "no output"}`);
    if (kernelFollowerRestarts < 1 && !shutdownStarted && !app.__fridayQuitting) {
      kernelFollowerRestarts += 1;
      kernelBind.appendKernelOutput(root, `[launcher] ${why}: restarting once\n`);
      await restartKernel({ reason: "auto" }).catch((error) =>
        log(`kernel restart failed: ${error?.message || error}`),
      );
      return;
    }
    kernelFailure = `The local AI service ${why}.${cause ? ` ${cause}` : ""}`;
    boot("Starting services", "warn", kernelFailure);
    send("kernel:recover", {
      phase: "failed",
      attempts: kernelFollowerRestarts,
      maxAttempts: 1,
      code: null,
      message: kernelFailure,
      steps: require("./diagnostics.cjs").kernelOwnerSteps(),
    });
    serviceHealth.invalidate();
  };
  const follower = kernelWait.createKernelFollower({
    probe: () => waitForKernel(900),
    // A ready kernel that is busy (a first scan, a model load on one core) answers slowly, not never: the watch waits
    // 3 s for each answer, so only a kernel that stays silent for about a minute is restarted.
    watchProbe: () => waitForKernel(3300, { fetchMs: 3000 }),
    isCurrent: () => kernel === thisKernel && !app.__fridayQuitting,
    first: firstWait,
    budgetMs: kernelWait.startBudgetMs(scheduler.tier()),
    steps: kernelSteps,
    onStatus: ({ state, elapsedMs, detail }) => {
      report(state, { elapsedMs, detail });
      // The boot screen's "Starting services" row shows the step that is running, with its seconds.
      if (detail) bootDetail("Starting services", detail);
    },
    onReady: ({ elapsedMs }) => void report("ready", { elapsedMs }),
    onStuck: ({ elapsedMs }) => void restartOnce("did not answer in time", "stuck", { elapsedMs }),
    onUnresponsive: ({ elapsedMs, readyForMs }) => {
      // A kernel that ran well for a minute earns a fresh restart allowance.
      if (readyForMs > 60_000) kernelFollowerRestarts = 0;
      void restartOnce("stopped answering", "unresponsive", { elapsedMs });
    },
  });
  void follower.run();
  thisKernel.once("exit", () => follower.stop());
}

/* ------------------------------------------------- shared session listener */
/**
 * ONE conversation across devices.
 *
 * The kernel broadcasts every turn that arrives from the paired phone. This
 * long-lived socket mirrors those turns into the desktop UI in real time, so
 * the owner sees one continuous conversation no matter which device they used.
 * It reconnects with backoff and never blocks chat, which has its own socket.
 */
let sessionSocket = null;
let sessionRetry = null;
let sessionBackoff = 1000;

function connectSessionStream() {
  const WebSocketImpl = getWebSocket();
  if (!WebSocketImpl || sessionSocket || app.__fridayQuitting) return;
  let socket;
  try {
    socket = new WebSocketImpl(`ws://${KERNEL_HOST}:${KERNEL_PORT}/bridge`);
  } catch {
    return scheduleSessionReconnect();
  }
  sessionSocket = socket;
  socket.addEventListener("open", () => {
    sessionBackoff = 1000;
    socket.send(JSON.stringify({ token: BRIDGE_TOKEN }));
  });
  socket.addEventListener("message", (event) => {
    let message;
    try {
      message = JSON.parse(String(event.data));
    } catch {
      return;
    }
    // Only unsolicited broadcasts: request/response traffic has an id.
    if (message.id !== undefined) return;
    if (message.type === "session.message") send("session:message", message.data || {});
    else if (message.type === "companion.cognize") send("companion:cognize", message.data || {});
    else if (message.type === "chat.delta" && message.data?.origin === "phone")
      send("session:delta", message.data);
    else if (message.type === "privacy.ask") void handleCompanionPrivacyAsk(message.data || {});
    else if (message.type === "governor.lease.ask") void handleKernelLeaseAsk(message.data || {});
    // llama.cpp gave no answer inside a turn, or a search needs the memory model (electron/main-runner.cjs).
    else if (message.type === "runner.ask") void mainRunner.answerAsk(message.data || {});
    else if (message.type === "desktop.tool_call") void answerDesktopToolCall(message.data || {});
    else if (message.type === "governor.lease.release") kernelLeaseRelease(message.data?.id);
    else if (message.type === "billing.used") void collectKernelUses();
    else if (message.type === "billing.spent") {
      // The kernel spent a one-shot unlock at its own provider boundary. The
      // desktop owns the persisted record, so mirror the spend here too.
      const spent = billingPolicy.normaliseBilling(message.data?.billing || {});
      if (spent.grantScope !== billingState().grantScope) {
        writeSettingsAsync({ ...readSettings(), billing: spent });
        publishBilling(spent);
      }
    }
  });
  const drop = () => {
    if (sessionSocket === socket) sessionSocket = null;
    scheduleSessionReconnect();
  };
  socket.addEventListener("close", drop);
  socket.addEventListener("error", drop);
}

function sendSessionKernel(method, params) {
  const sock = sessionSocket;
  if (!sock) return false;
  try {
    sock.send(JSON.stringify({ id: Date.now(), method, params: params || {} }));
    return true;
  } catch {
    return false;
  }
}

/**
 * Companion/phone SENSITIVE turns fail closed unless this desktop window
 * answers. The kernel already classified; forceAsk so a truncated payload
 * cannot auto-send.
 */
async function handleCompanionPrivacyAsk(data) {
  const model = {
    id: data.modelId,
    type: "cloud",
    meta: { providerId: String(data.modelId || "").split(":")[0] },
  };
  const verdict = await confirmEgress({
    model,
    content: String(data.content || ""),
    label: data.label || "companion chat",
    forceAsk: true,
  });
  const sock = sessionSocket;
  if (!sock) return;
  try {
    sock.send(
      JSON.stringify({
        id: Date.now(),
        method: "privacy.decide",
        params: { askId: data.id, allowed: Boolean(verdict.allowed) },
      }),
    );
  } catch {
    /* session socket dropped */
  }
}

// The kernel asks before it embeds (kernel/embedder.py). The slot is the governor's one-at-a-time model-load lane at
// background priority, taken only for the admission: the answer is given inside the slot and the slot is freed at
// once, so an embed never holds the lane against a chat or voice model that is about to load. The kernel's release
// message is accepted and has nothing left to free.
const KERNEL_LEASE_DEADLINE_MS = 10_000;
function kernelLeaseRelease() {
  /* the admission already freed the slot */
}
async function handleKernelLeaseAsk(data) {
  const id = String(data.id || "");
  if (!id) return;
  const answer = (granted, reason) => {
    try {
      sessionSocket?.send(
        JSON.stringify({
          id: Date.now(),
          method: "governor.lease.decide",
          params: { askId: id, granted, reason },
        }),
      );
    } catch {
      /* the kernel's own wait ends */
    }
  };
  try {
    // A stop-everything that was stored before this launch holds the embed too.
    syncGovernorHalt();
    if (governor?.status?.().halted) {
      answer(false, "halted");
      return;
    }
    const waitMs = Math.min(10_000, Math.max(0, Number(data.waitMs) || 5000));
    // A typed chat turn asks in the chat lane; the embedder and the rest ask in the background lane.
    const lane = data.owner === "chat" ? "chat" : "background";
    const slot = await loadLeases.runLoad(lane, async () => answer(true), {
      waitMs,
      deadlineMs: KERNEL_LEASE_DEADLINE_MS,
    });
    if (!slot.ran) answer(false, slot.reason);
  } catch {
    answer(false, "error");
  }
}

function scheduleSessionReconnect() {
  if (sessionRetry || app.__fridayQuitting) return;
  sessionRetry = setTimeout(() => {
    sessionRetry = null;
    sessionBackoff = Math.min(sessionBackoff * 2, 30_000);
    if (kernelReady) connectSessionStream();
  }, sessionBackoff);
}

const KERNEL_HEALTH_REUSE_MS = 5000;
let kernelHealthyAt = 0;
/** The kernel instance whose ready side effects already ran (so a repeat caller does not run them again). */
let kernelReadyEffects = "";

/** `fetchMs` is how long one /health answer is waited for (the start wait polls fast; the watch of a ready kernel is patient). */
async function waitForKernel(timeoutMs = 20000, { fetchMs = 800 } = {}) {
  // A known spawn/configuration failure cannot heal by polling an unopened
  // port. Return immediately so chat and diagnostics stay responsive.
  const waitState = () => ({
    kernel,
    kernelReady,
    kernelStartPromise,
    kernelFailure,
    bootPending: kernelBootPending,
  });
  if (kernelWait.hasKnownFailure(waitState())) return false;
  // Eight callers ask this; one that finds the same kernel instance answered a moment ago does not poll again.
  if (
    kernelReady &&
    kernel &&
    kernelInstanceId &&
    kernelReadyEffects === kernelInstanceId &&
    Date.now() - kernelHealthyAt < KERNEL_HEALTH_REUSE_MS
  ) {
    return true;
  }
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    // The child died (crash or deliberate stop). Stop polling so auto-restart
    // can take over instead of burning the rest of the timeout against a dead port.
    // A kernel that is still being started is not dead: keep waiting for it.
    if (kernelWait.shouldStopWaiting(waitState())) return false;
    if (!kernel) {
      await new Promise((resolve) => setTimeout(resolve, 150));
      continue;
    }
    try {
      const response = await fetch(`http://${KERNEL_HOST}:${KERNEL_PORT}/health`, {
        signal: AbortSignal.timeout(fetchMs),
      });
      if (response.ok) {
        const body = await response.json().catch(() => null);
        const identity = require("./readiness.cjs").kernelIdentityOk(body, kernelInstanceId);
        kernelHealthPhase = String(body?.phase || "");
        if (identity) {
          kernelReady = true;
          if (lateHealthWatch) {
            lateHealthWatch = false;
            setTimeout(() => checkUpdateHealth(UPDATE_HEALTH_RETRIES + 1), 1000);
          }
          kernelDownSince = 0;
          kernelHealthyAt = Date.now();
          kernelFailure = "";
          // The ready side effects run once per kernel instance, however many callers ask and however often.
          if (kernelReadyEffects !== kernelInstanceId) {
            kernelReadyEffects = kernelInstanceId;
            void settleSetupPending();
            readinessTrace.trace("kernel-ready");
            noteStartup("kernel-ready");
            // "Starting services" is done only now: /health answered with this kernel's own identity.
            boot("Starting services", "ok", `AI service answered on ${KERNEL_HOST}:${KERNEL_PORT}`);
            // Every sub-step of the start ends at the answer (the follower does the same, whichever comes first).
            kernelStartSteps?.finish();
            // A strong PC held its process spawns and disk scans for this answer: they may start now.
            scheduler.markKernelHealthy();
            // The AI service already stepped aside from its spawn (startKernelNow); this is the same, idempotent call
            // for a kernel adopted rather than spawned here.
            if (kernel && kernel.pid) priority.lowerKernel(kernel.pid);
            if (process.env.FRIDAY_READINESS !== "1") connectSessionStream();
            coreWiring.onKernelReady();
            // Before the models: the first turn then finds llama.cpp where the desktop started it.
            void mainRunner.onKernelReady();
            // The kernel starts locked down; hand it the owner's real policy.
            publishBudget();
            // The router of this instance starts with no models; the first turn after a restart finds them there.
            void syncKernelModels(true);
            // The desktop's enabled-module set becomes the kernel's: nothing is imported there until a module is called.
            void syncKernelModules();
            // The owner's Tools switches become the kernel's: the planner and model schemas follow them.
            void refreshKernelToolRisk().finally(() => syncKernelToolState());
            serviceHealth.invalidate();
            // A GPU onnxruntime that setup proved and a later pip road replaced with the CPU wheel is put back once,
            // in the background (electron/kernel-deps.cjs). Best effort: it never holds the boot.
            healOnnxRuntimeOnce();
            // A start that gave up before the kernel answered ("kernel is not responding") is made true: the same flow
            // runs once more now. Only that case; a normal start is never run twice.
            if (!startupJob && lastStartup && lastStartup.kernelAlive === false) void runStartup();
          }
          return true;
        }
      }
    } catch {
      // Kernel process is still importing or binding the local port.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return false;
}

/**
 * The kernel's tool switches, derived from the one enable store by tools.cjs `kernelToolStates`: every toolkit action
 * names its kernel tool (`kernelTool`) and the kernel tools it mirrors (`mirrors`). A kernel name is off when the owner
 * turned off any action that maps to it, on when an action that maps to it is on, and left to the kernel's own default
 * (null) when it is only off by default, so a fresh install keeps today's kernel behaviour.
 */
/**
 * Reads the capability trees again in short slices when they changed, so the synchronous readers that follow find a
 * ready list. Without it the first of them reads every tree in one go, and a start or a copied folder does that often.
 */
const readCapabilitiesFirst = () =>
  capabilityIndex.listAsync(capabilityRoots()).catch(() => undefined);

async function syncKernelToolState() {
  if (!kernelReady || typeof fridayTools.kernelToolStates !== "function") return null;
  try {
    await readCapabilitiesFirst();
    const states = fridayTools.kernelToolStates(capabilityRoots());
    const synced = await kernelRequest("tool.sync_state", { states }, 8000);
    toolSync.states = false;
    // The client-tool catalogue follows the same switches, right after them.
    void pushToolCatalog();
    return synced;
  } catch (error) {
    log(`tool.sync_state failed: ${error?.message || error}`);
    toolSync.states = true;
    return null;
  }
}

/**
 * What the kernel still has to hear about the owner's tools. A push that failed is sent again when the kernel next
 * answers any other call (no timer), at most `TOOL_SYNC_RETRIES` times in a row, and `online` is the connection the
 * last catalogue was built with: going online or offline changes which actions the model may see.
 */
const TOOL_SYNC_RETRIES = 5;
const toolSync = { states: false, catalog: false, tries: 0, online: null };

function retryToolSync(method) {
  if (!toolSync.states && !toolSync.catalog) return;
  if (method === "tool.sync_state" || method === "tool.sync_catalog") return;
  if (toolSync.tries >= TOOL_SYNC_RETRIES) return;
  toolSync.tries += 1;
  const states = toolSync.states;
  toolSync.states = false;
  toolSync.catalog = false;
  if (states) scheduleKernelToolSync();
  else scheduleToolCatalogPush();
}

/** The connection changed since the last push: the model's catalogue gains or loses the actions that need it. */
function followOnlineForToolCatalog() {
  if (toolSync.online === null || toolSync.online === isPcOnline()) return;
  toolSync.tries = 0;
  scheduleToolCatalogPush();
}

let kernelToolSyncTimer = null;
/** Many switches in a row become one kernel sync, 500 ms after the last. */
function scheduleKernelToolSync() {
  if (kernelToolSyncTimer) clearTimeout(kernelToolSyncTimer);
  kernelToolSyncTimer = setTimeout(() => {
    kernelToolSyncTimer = null;
    void syncKernelToolState();
    if (kernelReady) void syncKernelModules();
  }, 500);
  if (kernelToolSyncTimer.unref) kernelToolSyncTimer.unref();
}

/**
 * Send the kernel the list of modules (every module of this PC with its switch), which is what a phone is shown. The
 * modules themselves run here, never in the kernel. A failure only means the kernel keeps the shipped list until the
 * next change or start.
 */
async function syncKernelModules() {
  try {
    const roots = capabilityRoots();
    // Built in short slices (the start path); the list the modules runtime reads is then a cache hit.
    await capabilityIndex.listAsync(roots);
    const rows = fridayModules.kernelRows(roots);
    const names = rows.filter((row) => row.enabled).map((row) => row.name);
    return await kernelRequest("module.sync", { enabled: names, modules: rows }, 8000);
  } catch (error) {
    log(`module.sync failed: ${error?.message || error}`);
    return null;
  }
}

/**
 * FRIDAY Core wiring (the owner's `brainCoreEnabled` setting, off by default). The kernel call is bound once; every
 * later kernel-ready (a restart) pushes the Core row again. Core starts only while the setting is on and stops when it
 * turns off; quitting stops it through `stopManagedEngines`. A failure never reaches the caller.
 */
function createCoreWiring({ api, request, isEnabled, prefer, facts, log: say = () => undefined }) {
  let bound = false;
  let desired = null;
  const guard = (promise) => Promise.resolve(promise).catch((e) => say(`core: ${e?.message || e}`));
  const reconcile = () => {
    const enabled = isEnabled() === true;
    desired = enabled;
    return guard(
      enabled
        ? api.startCore?.({
            isEnabled: () => isEnabled() === true,
            ...(prefer ? { prefer: prefer() } : {}),
            // The PC facts: thread, batch, battery and adapter choices of the launch (llama-runtime launchTuning).
            ...(facts ? { engine: { facts: facts() } } : {}),
          })
        : api.stopCore?.(),
    );
  };
  return {
    onKernelReady() {
      if (!bound) {
        bound = true;
        api.bindCoreKernel?.(request);
      }
      // First ready and every restart: the kernel router learns where Core is (or that it is down).
      void guard(api.pushCoreToKernel?.());
      if (isEnabled() === true) void reconcile();
    },
    apply(enabled) {
      if (typeof enabled !== "boolean" || enabled === desired) return undefined;
      if (enabled !== true && desired === null) {
        desired = false;
        return undefined;
      }
      return reconcile();
    },
  };
}
const coreWiring = createCoreWiring({
  api: modelsApi,
  request: (method, params, timeoutMs) => kernelRequest(method, params, timeoutMs),
  isEnabled: () => ownerPrefToggle("brainCoreEnabled", false),
  // The owner's `brain.engine.prefer` (auto, own or official) picks which llama.cpp build runs Core.
  prefer: () => ownerPrefField("brainEnginePrefer", "auto"),
  facts: () => routingHardwareFacts(),
  log: (m) => log(m),
});

// CORE-STATUS-BEGIN
/**
 * What the Brain settings may show about FRIDAY Core: the variant and her name, whether a model is installed, whether
 * it is running and ready. Only these five fields leave the main process: never the launch key, the port or the URL.
 */
function buildCoreStatus({ endpoint, plan }) {
  const running = Boolean(endpoint);
  const source = running ? endpoint : plan && plan.ok ? plan : null;
  return {
    variant: source ? String(source.variant || "") : "",
    fridayName: source ? String(source.fridayName || "") : "",
    installed: running || Boolean(plan && plan.ok),
    running,
    ready: running,
  };
}
// CORE-STATUS-END

/** True while something still holds the kernel's local port. */
function portBusy(port) {
  return new Promise((resolve) => {
    const probe = net.createConnection({ host: KERNEL_HOST, port }, () => {
      probe.destroy();
      resolve(true);
    });
    probe.on("error", () => resolve(false));
    probe.setTimeout(500, () => {
      probe.destroy();
      resolve(false);
    });
  });
}

/**
 * Stop the running kernel and WAIT for it to be gone.
 *
 * Restarting used to kill the old process and immediately spawn a new one; on
 * Windows the old process still held port 8765 for a moment, so the new kernel
 * died with "address in use" and chat went silent until the next restart. Now
 * the exit is awaited, the port is polled until it is free, and only then does
 * the caller start a new kernel.
 */
async function stopKernel({ timeoutMs = 10_000 } = {}) {
  kernelAuto?.beginExpectedStop();
  const child = kernel;
  kernel = null;
  kernelReady = false;
  const deadline = Date.now() + timeoutMs;
  // The exit and the port are watched at the same time, so the stop costs the slower of the two, not their sum.
  const exitWork = (async () => {
    if (!child || child.killed) return;
    const exited = new Promise((resolve) => {
      child.once("exit", () => resolve(true));
      setTimeout(() => resolve(false), timeoutMs).unref?.();
    });
    try {
      // Windows: kill() ends only the launcher of a virtual environment, not the interpreter under it that holds the port.
      if (process.platform === "win32" && child.pid) appLifecycle.killProcessTree(child.pid);
      else child.kill();
    } catch {
      // Already gone.
    }
    const clean = await exited;
    if (!clean && child.pid) {
      await appLifecycle.waitForProcessGone(child.pid, {
        timeoutMs: Math.max(200, deadline - Date.now()),
      });
    }
  })();
  const portWork = (async () => {
    while (Date.now() < deadline) {
      if (!(await portBusy(KERNEL_PORT))) return true;
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    return false;
  })();
  const [, free] = await Promise.all([exitWork, portWork]);
  kernelAuto?.endExpectedStop();
  return free;
}

/** Shown when an update, backup or rollback finds the kernel still alive after the stop window. */
const KERNEL_NOT_STOPPED =
  "The AI service did not stop in time, so nothing was changed. Close any running work and try again.";

let kernelRestart = Promise.resolve();

/**
 * Restart the kernel and put the model list back before the caller goes on. A new kernel's router starts empty
 * and the first turn would otherwise find no model there (the ready effect syncs too, a moment later).
 */
async function restartKernelAndResync(options) {
  await restartKernel(options);
  lastKernelSyncHash = "";
  await syncKernelModels(true).catch((error) =>
    log(`model sync after the restart failed: ${error && error.message}`),
  );
}

/** Serialised restart: stop -> port free -> start. Never overlaps itself. */
function restartKernel({ reason = "manual" } = {}) {
  // Diagnostics / folder change: reset the crash-storm counter so a later
  // unexpected exit can auto-recover again. Auto-recovery must not reset
  // itself or a tight crash loop would never hit the cap.
  if (reason !== "auto") kernelAuto?.noteManualRestart();
  // A re-selected FRIDAY folder can bring its own runtime/.venv with it.
  invalidatePython();
  // Anyone waiting on the kernel while it is stopped and started again keeps waiting for the new one.
  kernelBootPending = true;
  kernelRestart = kernelRestart
    .catch(() => {})
    .then(async () => {
      try {
        const free = await stopKernel();
        if (!free) log("kernel port still busy after stop — starting anyway");
      } catch (error) {
        kernelBootPending = false;
        throw error;
      }
      await startKernel(getWorkspaceRoot());
    });
  return kernelRestart;
}

kernelAuto = kernelAutoRestart.createKernelAutoRestart({
  restartKernel: () => restartKernel({ reason: "auto" }),
  waitUntilReady: () => waitForKernel(),
  onAttempt({ attempt, maxAttempts, delayMs, code }) {
    log(`kernel auto-restart ${attempt}/${maxAttempts} in ${delayMs}ms (exit ${code})`);
    send("kernel:recover", {
      phase: "trying",
      attempt,
      maxAttempts,
      delayMs,
      code,
      message: `The local AI service stopped. Restarting (${attempt}/${maxAttempts})…`,
    });
  },
  onRecovered({ attempts }) {
    kernelFailure = "";
    log(`kernel auto-restart recovered after ${attempts} attempt(s)`);
    send("kernel:recover", {
      phase: "recovered",
      attempts,
      message: "The local AI service recovered.",
    });
  },
  onGaveUp({ attempts, maxAttempts, code }) {
    log(`kernel auto-restart gave up after ${attempts}/${maxAttempts} (exit ${code})`);
    send("kernel:recover", {
      phase: "failed",
      attempts,
      maxAttempts,
      code,
      message: kernelFailure || `The local AI service stopped (exit ${code}).`,
      steps: require("./diagnostics.cjs").kernelOwnerSteps(),
    });
  },
});

/** Bring the kernel back after an update step that had to stop it for file locks. */
function resumeKernel(reason) {
  return restartKernel().catch((error) => {
    log(`${reason || "kernel resume"}: ${error?.message || error}`);
  });
}

let ownedStopped = false;
function stopOwnedProcesses() {
  if (ownedStopped) return;
  ownedStopped = true;
  shutdownStarted = true;
  kernelAuto?.cancelAll();
  activeChats.forEach((_socket, requestId) => stopChat(requestId));
  if (watcher) {
    watcher.stop();
    watcher = null;
  }
  if (kernel) {
    try {
      if (process.platform === "win32" && kernel.pid) appLifecycle.killProcessTree(kernel.pid);
      else kernel.kill();
    } catch {
      // The kernel may already have exited.
    }
    kernel = null;
  }
  try {
    if (loadHooks.isLoaded("stt")) stt.shutdown();
  } catch {
    /* worker may already be gone */
  }
  try {
    wakeEngine.shutdown();
    // llama.cpp is started by FRIDAY, so it ends with her.
    void modelsApi.stopManagedEngines?.().catch(() => undefined);
  } catch {
    /* worker may already be gone */
  }
  try {
    toolServices.stopOwned();
  } catch {
    /* nothing of ours is running */
  }
}

function stopChat(requestId) {
  // A turn that runs more than one model at once (hedge, race, ensemble, collaboration) has one socket per leg,
  // named `<requestId>-h<n>` or `<requestId>-multi-<n>`: Stop reaches all of them, and a turn that has no socket
  // yet is remembered so it never opens one (electron/chat-abort.cjs).
  chatAborts.abort(requestId);
  for (const id of [...activeChats.keys()]) {
    if (!legOf(requestId, id)) continue;
    const socket = activeChats.get(id);
    if (!socket) continue;
    socket.__fridayCancelled = true;
    activeChats.delete(id);
    try {
      socket.close(1000, "cancelled");
    } catch {
      // The socket may already be closing.
    }
  }
}

// --------------------------------------------- routable models → AI kernel
// The Models page detects what this machine can actually run. Those models are
// pushed into the Python router so chat can use them; nothing is invented and
// a cloud model only appears when its key answered a real API call.
const ROUTABLE_TTL_MS = 30000;
// A local engine (Ollama, LM Studio) needs a few seconds after boot before it
// answers. An empty catalogue is therefore treated as "not settled yet" and is
// only cached briefly — otherwise the first boot probe would pin "no models"
// for a full TTL and the owner would see an empty selector after every restart.
const EMPTY_ROUTABLE_TTL_MS = 4000;
let routableCache = { at: 0, models: [] };
// True once a live detection of this run filled the cache. The catalogue read back from disk at boot is not it.
let routableLive = false;
let routableInFlight = null;
let kernelSyncInFlight = null;
/** At most one live detection per minute for failed turns (refreshRoutable "after-failure"). */
const AFTER_FAILURE_REFRESH_MS = 60 * 1000;
let lastAfterFailureRefreshAt = 0;

async function refreshRoutable(force = false, trigger = "") {
  const ttl = routableCache.models.length ? ROUTABLE_TTL_MS : EMPTY_ROUTABLE_TTL_MS;
  const age = routableCache.at ? Date.now() - routableCache.at : Number.POSITIVE_INFINITY;
  const named = trigger || (force ? "foreground" : "before-routing");
  const plan = modelRouter.planRefresh(named, {
    catalogueAgeMs: age,
    catalogueTtlMs: ttl,
    jitterMs: Date.now() % 1000,
  });
  if (!force && !plan.refresh) return routableCache;
  if (routableInFlight) return routableInFlight;
  // Every failed turn asked for a full live detection (disk scans, every provider, the catalogue save). Once a minute is
  // enough: a turn that failed again within it routes on the catalogue that detection just made.
  const now = Date.now();
  if (
    named === "after-failure" &&
    routableLive &&
    routableCache.models.length &&
    now - lastAfterFailureRefreshAt < AFTER_FAILURE_REFRESH_MS
  ) {
    return routableCache;
  }
  if (named === "after-failure") lastAfterFailureRefreshAt = now;
  stallJournal.mark("model-refresh");
  routableInFlight = modelsApi
    .routable(modelsContext())
    .then((result) => {
      routableCache = result;
      routableLive = true;
      if (
        named === "foreground" ||
        named === "manual" ||
        named === "after-failure" ||
        named === "catalogue"
      ) {
        // Not awaited: the answer does not wait for the disk.
        void persistCatalogueSnapshot(result);
      }
      return result;
    })
    .catch((error) => {
      log(`model detection failed: ${error?.message || error}`);
      return routableCache;
    })
    .finally(() => {
      routableInFlight = null;
    });
  return routableInFlight;
}

let lastKernelSyncHash = "";
let modelRefreshTimer = null;
/**
 * Stamp a lifecycle kind onto the existing models:* broadcasts.
 * Brain already listens to registry-changed / health-changed; this is the
 * same snapshot, with a reason, not a second event bus.
 */
function emitModelLifecycle(kind, extra = {}) {
  const payload = { kind, at: Date.now(), ...extra };
  if (kind === "ROUTE_CHANGED") return payload;
  if (
    kind === "MODEL_FAILED" ||
    kind === "MODEL_RATE_LIMITED" ||
    kind === "MODEL_EXHAUSTED" ||
    kind === "MODEL_RETIRED" ||
    kind === "MODEL_VERIFIED"
  ) {
    send("models:health-changed", payload);
    return payload;
  }
  send("models:registry-changed", payload);
  return payload;
}

// Router health changes once per model leg of a turn; a trailing two-second timer saves it once per turn, off the
// thread that owns the window.
const routerHealthSave = require("./write-queue.cjs").createTrailingRun(() => {
  try {
    writeSettingsAsync({ ...readSettings(), routerHealth: providerHealth.exportState() });
  } catch (error) {
    log(`router health could not be saved: ${error?.message || error}`);
  }
}, 2000);

function persistRouterHealth() {
  routerHealthSave.ask();
}

/** The stored voice preferences (Settings, Voice), or null when they cannot be read. */
function voicePreferences() {
  try {
    return settingsCache.get(paths.preferencesFile(), null)?.voice || null;
  } catch {
    return null;
  }
}

function voicePrivacyOn() {
  return voicePreferences()?.privacyMode === true;
}

let catalogueTimer = null;
let catalogueArmed = false;
const HEALTH_TICK_MS = 60 * 1000;

function catalogueDir() {
  return path.join(paths.dir("cache"), "model-catalogue");
}

// The catalogue is saved off the thread that owns the window: the read of the previous file is answered from the
// verified-document memo when the file did not change, a provider whose records did not change is not rewritten, and
// the write is asynchronous (electron/model-catalogue-store.cjs).
let catalogueSaving = Promise.resolve();
function persistCatalogueSnapshot(result) {
  const run = catalogueSaving.then(() => persistCatalogueSnapshotNow(result));
  catalogueSaving = run.catch((error) =>
    log(`catalogue persist failed: ${error?.message || error}`),
  );
  return catalogueSaving;
}

async function persistCatalogueSnapshotNow(result) {
  stallJournal.mark("catalogue");
  const store = require("./model-catalogue-store.cjs");
  const dir = catalogueDir();
  const models = Array.isArray(result?.models) ? result.models : [];
  const grouped = store.groupByProvider(models);
  const fetchedAt = Date.now();
  for (const [providerId, rows] of Object.entries(grouped)) {
    const records = rows
      .map((row) => store.canonicalFromRoutable(row))
      .filter((row) => row && row.providerId && row.nativeId);
    const file = store.fileFor(dir, providerId);
    const previous = await store.readEnvelopeAsync(file);
    const diff = store.diffCatalogues(previous.ok ? previous.doc.records : [], records);
    if (!store.needsWrite(previous, diff, fetchedAt)) continue;
    const next = store.envelope(providerId, records, fetchedAt, rows, store.changeLines(diff));
    const committed = store.commitRecords(previous.ok ? previous.doc : null, next);
    if (committed.ok && committed.doc) await store.atomicWriteAsync(file, committed.doc);
    // One provider's JSON and hash per turn of the loop, so input and the HUD get the thread between them.
    await new Promise((resolve) => setImmediate(resolve));
  }
}

function seedFrom(loaded) {
  if (!routableCache.models.length && loaded.docs.length) {
    const models = [];
    for (const doc of loaded.docs) {
      // Copies: the documents are the store's verified memo and stay as they were read.
      if (Array.isArray(doc.routable)) models.push(...doc.routable.map((row) => ({ ...row })));
    }
    if (models.length) routableCache = { at: Number(loaded.oldestFetchedAt) || 0, models };
  }
  return loaded;
}

function seedCatalogueFromDisk() {
  const store = require("./model-catalogue-store.cjs");
  return seedFrom(store.inspectDir(catalogueDir(), Date.now()));
}

/** seedCatalogueFromDisk for the interval and resume passes: no synchronous read on the thread that owns the window. */
async function seedCatalogueFromDiskAsync() {
  const store = require("./model-catalogue-store.cjs");
  return seedFrom(await store.inspectDirAsync(catalogueDir(), Date.now()));
}

async function refreshPricingKnowledge() {
  const privacy = cloudClosed();
  let online = true;
  try {
    const net = await checkNetwork(false);
    online = net?.online !== false;
  } catch {
    online = true;
  }
  const { fetchCompat } = require("./net-fetch.cjs");
  return modelAccess.refreshDueKnowledge({
    now: Date.now(),
    privacy,
    online,
    async fetchPage(url) {
      const response = await fetchCompat(url, {
        method: "GET",
        headers: { Accept: "text/html,application/json;q=0.9,*/*;q=0.8" },
        signal: AbortSignal.timeout(20000),
      });
      const text = typeof response?.text === "function" ? await response.text() : "";
      // The longest page (OpenAI) is about 650 KB; the cap only stops something that is not a price page.
      return String(text || "").slice(0, 3_000_000);
    },
  });
}

async function runCatalogueRefresh(trigger) {
  // The Install Manager's version feeds ride this same daily pass (no timer of their own; jittered, privacy aware).
  // Reading the vendor tables takes the thread for a while, so it waits until FRIDAY has started and nobody talks.
  if (trigger !== "foreground") {
    void whenIdleAfterStart()
      .then(() =>
        getInstallerCatalog().refresh({ trigger, jitterMs: Math.floor(Math.random() * 60_000) }),
      )
      .catch(() => {});
  }
  const store = require("./model-catalogue-store.cjs");
  const loaded = await seedCatalogueFromDiskAsync();
  const ageMs = loaded.oldestFetchedAt
    ? Date.now() - Number(loaded.oldestFetchedAt)
    : Number.POSITIVE_INFINITY;
  const privacy = cloudClosed();
  let knowledgeRefresh = null;
  if (
    !privacy &&
    (trigger === "startup" ||
      trigger === "manual" ||
      trigger === "foreground" ||
      trigger === "interval" ||
      trigger === "sleep-resume")
  ) {
    knowledgeRefresh = refreshPricingKnowledge().catch((error) => {
      log(`pricing refresh failed: ${error?.message || error}`);
      return {
        skipped: "failed",
        applied: [],
        kept: [{ reason: String(error?.message || error) }],
      };
    });
  }
  const plan = store.planCatalogueRefresh({
    trigger,
    ageMs,
    privacy,
    jitterMs: Math.floor(Math.random() * 60_000),
  });
  const manual = trigger === "manual" || trigger === "foreground";
  if (!plan.refresh) {
    return {
      refreshed: false,
      plan,
      sendsPrompt: false,
      ...(manual && knowledgeRefresh ? { knowledge: await knowledgeRefresh } : {}),
    };
  }
  if (plan.delayMs > 0 && trigger !== "manual" && trigger !== "foreground") {
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, plan.delayMs);
      if (timer.unref) timer.unref();
    });
  }
  const named = trigger === "manual" || trigger === "foreground" ? "manual" : "catalogue";
  const result = await refreshRoutable(true, named);
  await probeRoutableModels(result?.models || []);
  return {
    refreshed: true,
    plan,
    sendsPrompt: false,
    count: Array.isArray(result?.models) ? result.models.length : 0,
    ...(manual && knowledgeRefresh ? { knowledge: await knowledgeRefresh } : {}),
  };
}

function armCatalogueSchedule() {
  if (catalogueTimer) return;
  const store = require("./model-catalogue-store.cjs");
  catalogueTimer = setInterval(() => {
    void voiceTurn.whenQuiet().then(() => runCatalogueRefresh("interval"));
  }, store.FRESH_MS);
  if (catalogueTimer.unref) catalogueTimer.unref();
}

function startModelRegistryRefresh() {
  if (modelRefreshTimer) return;
  try {
    providerHealth.importState(readSettings().routerHealth);
    usageLedger.load(readSettings().modelUsage);
  } catch {
    /* a missing settings file is a fresh install */
  }
  modelRefreshTimer = setInterval(() => {
    const tick = providerHealth.tickCooldowns(Date.now());
    if (!tick || tick.fetched !== false) return;
    if (tick.expired > 0) {
      emitModelLifecycle("MODEL_UPDATED", {
        reason: "cooldown-expired",
        count: tick.expired,
      });
    }
  }, HEALTH_TICK_MS);
  if (modelRefreshTimer.unref) modelRefreshTimer.unref();
}

/** Zero-spend GET probes. The plan carries no key. Headers are not logged. */
async function probeRoutableModels(models) {
  // A model FRIDAY's own servers hold is not asked for at Ollama's address: a closed Ollama says nothing about it.
  const list = (Array.isArray(models) ? models : []).filter(
    (model) =>
      model.meta?.providerId !== "onnx" && !modelsApi.mainRunnerServes(ollamaTagOfRow(model) || ""),
  );
  let keys = {};
  try {
    keys = modelsApi.readKeys(keyStoreRoot()) || {};
  } catch {
    keys = {};
  }
  const privacy = voicePrivacyOn();
  const annotated = list.map((model) => {
    const provider = String(
      model.provider || model.providerId || model.meta?.providerId || "",
    ).toLowerCase();
    const cloud = modelsApi.CLOUD ? modelsApi.CLOUD[provider] : null;
    const row = providerHealth.get(model.id);
    return {
      ...model,
      provider,
      listUrl: model.listUrl || (cloud && cloud.url) || "",
      hasKey: Boolean(keys[provider]),
      lastProbeAt: (row && row.lastProbeAt) || model.lastProbeAt || 0,
    };
  });
  const plan = modelRouter.planModelProbes({
    models: annotated,
    privacy,
    now: Date.now(),
    jitterMs: Math.floor(Math.random() * 60_000),
  });
  await modelRouter.runZeroSpendProbes(plan, {
    health: providerHealth,
    now: Date.now(),
    headersFor(probe) {
      if (!probe.network) return {};
      const cloud = modelsApi.CLOUD ? modelsApi.CLOUD[probe.provider] : null;
      const key = keys[probe.provider];
      if (!cloud || !key || typeof cloud.headers !== "function") return {};
      return cloud.headers(key);
    },
    fetchImpl: async (url, init) => {
      const { boundedInit } = require("./net-fetch.cjs");
      const bounded = boundedInit({ method: "GET", headers: init && init.headers }, 15_000);
      try {
        return await fetch(url, bounded.init);
      } finally {
        bounded.clear();
      }
    },
  });
}

function stopModelRegistryRefresh() {
  if (modelRefreshTimer) clearInterval(modelRefreshTimer);
  modelRefreshTimer = null;
  if (catalogueTimer) clearInterval(catalogueTimer);
  catalogueTimer = null;
}

/** The owner's own switch: privacy mode or a local-only route keeps every request on this PC. */
function egressLocalOnly() {
  return cloudClosed();
}

/**
 * True when nothing may leave this PC for a model: privacy mode, or chat and voice both kept local. With only one of the
 * two local, that one stays here by its own route mode on every turn (resolveChatModels, the kernel's `routeMode`).
 */
function cloudClosed() {
  return (
    voicePrivacyOn() ||
    (modelRouteMode() === "local-only" && routeChoice("voice").mode === "local-only")
  );
}

require("./net-fetch.cjs").setEgressPolicy(() => ({ localOnly: egressLocalOnly() }));

/** Register everything reachable with the kernel router — idempotent. */
async function syncKernelModels(force = false) {
  if (kernelSyncInFlight) return kernelSyncInFlight;
  kernelSyncInFlight = (async () => {
    const { models } = await refreshRoutable(force);
    if (!kernelReady) return { ok: false, error: "kernel not ready", registered: 0 };
    // The kernel must see the SAME classification and capability record the
    // desktop routed on, so a kernel-side path cannot re-guess them.
    const specs = models.map(({ meta, ...spec }) => ({
      ...spec,
      type: meta?.kind || spec.type || null,
      access: modelRouter.classifyAccess({ ...spec, meta }),
      accessRecord: modelAccess.accessOf({ ...spec, meta }),
      usdPerMillion: modelAccess.usdPerMillion({ ...spec, meta }),
      capabilities: modelRouter.capabilitiesOf({ ...spec, meta }),
    }));

    // Measured first words and reliability, for the kernel's own ranking. Its hash holds them coarsely (doubling steps),
    // so a turn that measured about the same does not send the list again.
    for (const spec of specs) {
      const signals = modelRouter.kernelSignalsFor(spec.id, providerHealth);
      if (Object.keys(signals).length) spec.options = { ...(spec.options || {}), ...signals };
    }
    const step = (ms) => (Number(ms) > 0 ? Math.round(Math.log2(Number(ms))) : 0);
    const currentHash = `${specs.length}:${specs.map((s) => `${s.id}:${s.accessRecord?.verification}:${s.status}:${s.usdPerMillion ? `${s.usdPerMillion.input}/${s.usdPerMillion.output}` : ""}:${step(s.options?.ttft_ms)}:${step(s.options?.chat_ttft_ms)}`).join(",")}`;
    if (!force && lastKernelSyncHash === currentHash) {
      return { ok: true, registered: specs.length, cached: true };
    }

    try {
      await pushBillingToKernel();
      const result = await kernelRequest("model.sync", { models: specs }, 20000);
      lastKernelSyncHash = currentHash;
      send("models:kernel-sync", { at: Date.now(), ...result });
      return { ok: true, ...result };
    } catch (error) {
      const message = String(error?.message || error);
      log(`model sync failed: ${message}`);
      return { ok: false, error: message, registered: 0 };
    }
  })().finally(() => {
    kernelSyncInFlight = null;
  });
  return kernelSyncInFlight;
}

/** The models with what is loaded this second: the catalogue's own flag is as old as its last read. */
function withLiveResidents(models) {
  let loaded;
  try {
    if (!governor) return models;
    loaded = new Set(governor.status().resident.map((row) => modelResidency.normalizeTag(row.id)));
  } catch {
    return models;
  }
  return models.map((m) => {
    const tag = ollamaTagOfRow(m);
    if (!tag) return m;
    // One that llama.cpp serves counts as loaded only when it is loaded there: another runner may still hold a copy.
    const resident =
      loaded.has(modelResidency.normalizeTag(tag)) &&
      (!modelsApi.mainRunnerServes(tag) ||
        mainRunner.service.residents().some((held) => modelRouter.isTaggedAs(tag, held.id)));
    return m.meta.resident === resident ? m : { ...m, meta: { ...m.meta, resident } };
  });
}

/**
 * Auto mode. Turns the renderer's request (explicit ids, or nothing at all)
 * into the ordered list of real model ids the kernel should try.
 */
async function resolveChatModels(
  requested = [],
  task = "chat",
  routeModeOverride = null,
  extraOptions = {},
) {
  // A spoken turn never waits for a catalogue that is merely old: the last live one is used as it is and refreshed
  // behind the turn (a stale-while-revalidate read), so a long-idle turn does not pay a full model detection before its
  // first word. A catalogue that was invalidated (`at` is 0: a stricter policy, an access tier or a billing change) or
  // that was only read back from disk at boot is awaited, so the billing classification of this turn is current.
  const spoken = extraOptions.surface === "voice";
  const warmCatalogue =
    spoken && routableLive && routableCache.at > 0 && routableCache.models.length > 0;
  if (warmCatalogue) void refreshRoutable().catch(() => undefined);
  const { models } = warmCatalogue ? routableCache : await refreshRoutable();
  if (!models.length) return [];
  // The first turn right after launch waits a moment for the hardware probe so a local choice sees real facts.
  // Once per app run, and never for the voice surface (a spoken turn has no room for a wait).
  if (!lastHardware && hardwareBoot && !hardwareBootWaited && extraOptions.surface !== "voice") {
    hardwareBootWaited = true;
    let waitTimer = null;
    try {
      await Promise.race([
        hardwareBoot,
        new Promise((resolve) => {
          waitTimer = setTimeout(resolve, 1500);
        }),
      ]);
    } finally {
      clearTimeout(waitTimer);
    }
  }
  // The owner's choice for this surface: voice has its own once he gives it one (settings.voiceRoute).
  const choice = routeChoice(extraOptions.surface);
  const preferred = requested.filter(Boolean).length ? requested.filter(Boolean) : choice.ids;
  // A paid model may only be used when the OWNER picked it for this request.
  const explicitPaid = preferred.some((id) => {
    const spec = models.find((m) => m.id === id || m.meta?.modelName === id);
    return spec ? modelRouter.classifyAccess(spec) === "paid" : false;
  });
  // Real reachability, not navigator.onLine: with no route to the internet
  // every cloud candidate would just time out, so routing goes local-only.
  const network = await checkNetwork();
  const policy = extraOptions.costPolicy
    ? modelRouter.policyForCostMode(extraOptions.costPolicy)
    : effectiveUsagePolicy({ explicitPaid });
  const resolvedMode = routeModeOverride || choice.mode;
  const requirements = extraOptions.requirements || {};
  const selectedProviderIds = extraOptions.selectedProviderIds || [];
  const limit = extraOptions.limit || 4;

  const routeOptions = {
    task,
    preferred,
    policy,
    mode: resolvedMode,
    offline: !network.online,
    health: providerHealth,
    limit,
    requirements,
    selectedProviderIds,
    qualityTarget: extraOptions.qualityTarget || modelQualityTarget(),
    strategy: extraOptions.strategy || choice.strategy,
    manualFallback: extraOptions.manualFallback || choice.manualFallback,
    now: Date.now(),
    // Who speaks and who writes on this PC (runtime/chat-ctx.json): the planned model wins its surface.
    plan: modelsApi.chatPlanNow?.() || null,
    // Measured facts only: a local model that does not fit this PC is demoted, never hidden.
    hardware: routingHardwareFacts(),
    ...(extraOptions.surface === "voice" || extraOptions.surface === "chat"
      ? { surface: extraOptions.surface }
      : {}),
    // The voice lane of this turn (a quick spoken line or the real answer): only the voice scorer reads it.
    ...(extraOptions.lane === "quick" || extraOptions.lane === "full"
      ? { lane: extraOptions.lane }
      : {}),
  };
  if (routeOptions.surface === "voice") {
    const hedge = modelRouter.hedgeFree(models, routeOptions);
    if (hedge.candidates.length) log(`voice free ladder: ${hedge.candidates.join(", ")}`);
  }
  if (spoken) {
    // A live probe of an unverified free-class cloud model can take seconds: a spoken turn goes on with what is
    // verified now (an unverified model stays unroutable, both firewalls unchanged) and the evidence lands for the
    // next turn. The kernel mirror is synced again when the probe settles, so its own billing firewall holds the same
    // record, and a model verified in the background is not refused there on the next turn.
    void modelsApi
      .lazyVerifyForRoute(models, routeOptions)
      .then(async () => {
        await syncKernelModels();
      })
      .catch((error) => log(`voice background verify failed: ${error?.message || error}`));
  } else {
    await modelsApi.lazyVerifyForRoute(models, routeOptions);
  }
  // The live probe may have promoted a free-class candidate to VERIFIED.
  // Mirror that exact record into the kernel before its independent billing
  // firewall sees the request; otherwise the kernel would still hold the
  // earlier UNVERIFIED catalogue snapshot and correctly block it.
  await syncKernelModels();
  const settings = readSettings();
  const allowlist = modelRouter.normaliseAllowlist(settings.modelAllowlist);
  const billing = billingState();
  const unlocked = billingPolicy.paidUnlocked(billing);
  const budget = modelRouter.budgetDecision(settings.modelBudget);
  const legacyPaid =
    allowlist == null && unlocked.allowed === true && billing.autoPaidUsage === true;
  const plan = modelRouter.routeRequest(withLiveResidents(models), {
    ...routeOptions,
    allowlist,
    paidEnabled: allowlist ? allowlist.paidEnabled === true : legacyPaid,
    firewallAllowsPaid: unlocked.allowed === true,
    budgetAllows: budget.allows,
  });
  log(
    `route plan (${plan.planType}) lane ${plan.lane}: ${plan.why}${plan.whyThisModel ? ` — ${plan.whyThisModel}` : ""}`,
  );
  const tooBig = Object.entries(plan.hardwareHints || {})
    .filter(([, hint]) => hint.fit === "too-large" || hint.fit === "tight")
    .map(([id, hint]) => `${id} (${hint.fit})`);
  if (tooBig.length) log(`route hardware: demoted for this PC's memory: ${tooBig.join(", ")}`);
  // Where the plan says each local model runs on this PC ("gpu" | "gpu-if-supported" | "cpu"), kept on the request
  // that asked (a Map the caller owns), never shared between turns. A hint for a model already chosen, not a choice.
  const hardwareOffload =
    extraOptions.hardwareOffload instanceof Map ? extraOptions.hardwareOffload : null;
  for (const planned of plan.models) {
    const offload = plan.hardwareHints?.[planned.id]?.offload;
    if (typeof offload === "string") hardwareOffload?.set(planned.id, offload);
    else hardwareOffload?.delete(planned.id);
  }
  if (plan.selected) {
    providerHealth.noteDecision({
      modelId: plan.selected,
      why: `${plan.lane}: ${plan.reason}`,
      outcome: "planned",
    });
  }
  return plan.models;
}

/**
 * Network detection for the router, with change broadcast so the UI (and the
 * offline banner) reflects the same truth the router used.
 */
async function checkNetwork(force = false) {
  const before = netStatus.snapshot().online;
  const result = await netStatus.check(force);
  if (result.online !== before) {
    log(`network ${result.online ? "online" : "offline"} — ${result.detail}`);
    send("system:network", result);
    // Connectivity is back: a failed update check is retried now, not at the next interval.
    if (result.online && githubRetryStep) void runGithubCheck();
  }
  followOnlineForToolCatalog();
  return result;
}

/** Where inference may run — authoritative in the main process. */
function modelRouteMode() {
  return modelRouter.normaliseRouteMode(readSettings().modelRouteMode);
}

function modelQualityTarget() {
  return modelRouter.normaliseQualityTarget(readSettings().modelQualityTarget);
}

function setModelQualityTarget(value) {
  const qualityTarget = modelRouter.normaliseQualityTarget(value);
  writeSettingsAsync({ ...readSettings(), modelQualityTarget: qualityTarget });
  log(`model quality target set to ${qualityTarget}`);
  return { qualityTarget };
}

function modelRouteStrategy() {
  return modelRouter.normaliseStrategy(readSettings().modelRouteStrategy);
}

function setModelRouteStrategy(value) {
  const strategy = modelRouter.normaliseStrategy(value);
  writeSettingsAsync({ ...readSettings(), modelRouteStrategy: strategy });
  log(`model route strategy set to ${strategy}`);
  return { strategy };
}

/** What a Manual pin may fall back to (fail-closed, a model on this PC, or any allowed model). Default: this PC. */
function modelManualFallback() {
  return modelRouter.normaliseManualFallback(readSettings().modelManualFallback);
}

function setModelManualFallback(value) {
  const manualFallback = modelRouter.normaliseManualFallback(value);
  writeSettingsAsync({ ...readSettings(), modelManualFallback: manualFallback });
  routableCache = { ...routableCache, at: 0 };
  log(`model manual fallback set to ${manualFallback}`);
  return { manualFallback };
}

function setModelRouteMode(value) {
  const mode = modelRouter.normaliseRouteMode(value);
  writeSettingsAsync({ ...readSettings(), modelRouteMode: mode });
  routableCache = { ...routableCache, at: 0 };
  log(`model route mode set to ${mode}`);
  emitModelLifecycle("ROUTE_CHANGED", { mode });
  send("models:route-mode", { mode, kind: "ROUTE_CHANGED" });
  return { mode };
}

/** The stored choice for spoken turns: it follows chat until the owner gives voice its own (model-router routeChoiceFor). */
function modelVoiceRoute() {
  return modelRouter.normaliseVoiceRoute(readSettings().voiceRoute);
}

/**
 * Who speaks, who writes and who takes the hard work on this PC, for the Models page: the planned model of each role, the installed one that does
 * the work now, and (`offer`) the better voice brain an install could still fetch. Nothing here downloads anything.
 */
async function pcModelPlan() {
  const plan =
    (await modelsApi.refreshChatPlan().catch(() => null)) || modelsApi.chatPlanNow?.() || null;
  if (!plan) return { ok: false, reason: "this PC was not measured yet" };
  const { models } = await refreshRoutable();
  const local = models.filter((m) => m?.type === "local");
  const roles = modelRouter.planRoles(local, plan);
  const brain = plan.voiceBrain || null;
  const has = (tag) => local.some((m) => modelRouter.isTaggedAs(m.meta?.modelName, tag));
  const inUse = (id) => ollamaTagOfRow(local.find((m) => m.id === id)) || id || null;
  const speaking = roles.voiceRow || null;
  const writes = plan.chatOrder?.[0] || plan.tag;
  const sizeOf = (tag) =>
    [brain, brain?.offer].find((row) => row?.tag === tag && row.sizeGb > 0)?.sizeGb ?? null;
  const offerOf = (tag) => (has(tag) ? null : { tag, sizeGb: sizeOf(tag) });
  return {
    ok: true,
    voice: brain
      ? {
          planned: brain.offer?.tag || brain.tag,
          inUse: inUse(roles.voice),
          device: speaking?.device ?? null,
          tokPerS: speaking?.tokPerS ?? null,
          firstWordMs: speaking?.firstWordMs ?? null,
          estimated: true,
          offer: brain.offer
            ? { tag: brain.offer.tag, sizeGb: brain.offer.sizeGb ?? null }
            : has(brain.tag)
              ? null
              : { tag: brain.tag, sizeGb: brain.sizeGb ?? null },
        }
      : null,
    chat: {
      planned: writes,
      inUse: inUse(roles.best),
      offer: offerOf(writes),
    },
    // Only where another model than the everyday writer takes reasoning, code, research, pictures and long texts.
    hard:
      plan.tag !== writes
        ? { planned: plan.tag, inUse: inUse(roles.hard), offer: offerOf(plan.tag) }
        : null,
  };
}

/** The effective choice of one surface ("chat" or "voice"): mode, picks, strategy and fallback. */
function routeChoice(surface) {
  return modelRouter.routeChoiceFor(surface === "voice" ? "voice" : "chat", {
    chat: {
      mode: modelRouteMode(),
      ids: modelSelection(),
      strategy: modelRouteStrategy(),
      manualFallback: modelManualFallback(),
    },
    voiceRoute: readSettings().voiceRoute,
    voice: voicePreferences(),
  });
}

function setModelVoiceRoute(value) {
  const before = modelVoiceRoute();
  const next = modelRouter.normaliseVoiceRoute(value);
  writeSettingsAsync({ ...readSettings(), voiceRoute: next });
  routableCache = { ...routableCache, at: 0 };
  log(`voice model choice: ${next.follow ? "same as chat" : next.mode}`);
  send("models:voice-route", next);

  emitModelLifecycle("ROUTE_CHANGED", { mode: routeChoice("voice").mode, surface: "voice" });
  if (!next.follow && next.ids.length && next.ids[0] !== before.ids[0])
    prewarmModelFor("model-switch", next.ids);
  return next;
}

/** Owner-picked model ids — same pool chat, voice and companion read. */
function modelSelection() {
  const raw = readSettings().modelSelection;
  return Array.isArray(raw) ? raw.map((id) => String(id || "").trim()).filter(Boolean) : [];
}

function setModelSelection(ids) {
  const next = Array.isArray(ids) ? ids.map((id) => String(id || "").trim()).filter(Boolean) : [];
  writeSettingsAsync({ ...readSettings(), modelSelection: next });
  send("models:selection", { ids: next });
  // Picking another model is the surest sign it is needed next: it loads ahead of the first turn (tier permitting).
  prewarmModelFor("model-switch", next);
  return { ids: next };
}

/** The Ollama tag of a routable local model (by its id or its tag); null for a cloud model or one not listed. */
function ollamaTagOfModel(id) {
  // A model the catalogue does not list carries its engine and tag in its id (src/lib/friday/model-catalog.ts).
  const want = String(id || "")
    .trim()
    .replace(/^own:(?=ollama:)/, "")
    .replace(/^own:.*$/, "");
  if (!want) return null;
  const row = (routableCache.models || []).find(
    (m) => m && (m.id === want || m.meta?.modelName === want),
  );
  if (row && row.type === "local" && row.meta?.providerId === "ollama")
    return row.meta.modelName || null;
  return row ? null : want.includes(":") && !want.includes("/") ? want : null;
}

/**
 * Ask the prewarm to load the first selected local model for a trigger. Never throws, never blocks. In Auto nothing is
 * selected: the chat box then warms the model this PC writes with (setup-plan.cjs chatOrder). While a voice session is
 * live on a PC that holds one model at a time, the chat box never pushes the voice brain out.
 */
function prewarmModelFor(trigger, ids, idleForMs = Infinity) {
  try {
    if (!modelPrewarm) return { status: "skipped", reason: "no-local-model" };
    const picked = (Array.isArray(ids) ? ids : []).map(ollamaTagOfModel).find(Boolean);
    const crowded = (tag) =>
      trigger === "chat-focus" && voiceHoldsTheMemory() && tag !== voiceBrainTag();
    if (picked) {
      if (crowded(picked)) return { status: "skipped", reason: "voice" };
      return modelPrewarm.request({ trigger, tag: picked, role: "best", idleForMs });
    }
    if (trigger !== "chat-focus" || ids?.length || routeChoice("chat").mode === "cloud-only")
      return { status: "skipped", reason: "no-local-model" };
    void localChatTag("chat")
      .then((tag) => {
        if (tag && !crowded(tag)) modelPrewarm.request({ trigger, tag, role: "best", idleForMs });
      })
      .catch(() => undefined);
    return { status: "scheduled" };
  } catch {
    return { status: "skipped", reason: "error" };
  }
}

/** The Ollama tag of a routable row, or null when another engine or the cloud serves it. */
function ollamaTagOfRow(model) {
  return model?.meta?.providerId === "ollama" && model.meta.modelName ? model.meta.modelName : null;
}

/** The row with the runner that serves it this moment: Ollama may have taken over inside the turn. */
function servedNow(model) {
  const tag = ollamaTagOfRow(model);
  if (!tag) return model;
  const runner = modelsApi.mainRunnerServes(tag) ? "llamacpp" : "ollama";
  return { ...model, meta: { ...model.meta, runner } };
}

/** The Ollama model a spoken turn is answered with: the owner's own pick for voice, else this PC's planned voice brain. */
function voiceBrainTag() {
  try {
    const choice = routeChoice("voice");
    if (choice.mode === "cloud-only") return null;
    const picked = choice.ids.map(ollamaTagOfModel).find(Boolean);
    if (picked) return picked;
    const rows = (routableCache.models || []).filter((m) => m?.type === "local");
    const { voice } = modelRouter.planRoles(rows, modelsApi.chatPlanNow?.());
    return ollamaTagOfRow(rows.find((m) => m.id === voice));
  } catch {
    return null;
  }
}

/**
 * A live voice session on a PC that holds one chat model at a time: no card, a card of up to 8 GB (config/chat-tiers.json
 * `smallGpuGb`), or a best model that is split between a card and RAM.
 */
function voiceHoldsTheMemory() {
  if (!residency.voiceSessionLive()) return false;
  const vramGb = Number(routingHardwareFacts()?.vramGb) || 0;
  const kind = modelsApi.chatPlanNow?.()?.placement?.kind;
  return vramGb <= 8 || kind === "hybrid" || kind === "cpu";
}

/** The governor's spec of an Ollama chat model by its tag, for one question: is it held, and how long may it stay? */
function residencySpecOf(tag) {
  residency.setVoiceBrain(voiceBrainTag());
  return { id: tag, role: modelRouter.isTaggedAs(tag, voiceBrainTag()) ? "fast" : "best" };
}

/** What every spoken prompt begins with (model-prewarm.cjs spokenHead), kept for the next warm-up. True when it is new. */
function noteSpokenPrompt(system) {
  const head = require("./model-prewarm.cjs").spokenHead(system);
  if (!head || head === readSettings().spokenPromptHead) return false;
  writeSettingsAsync({ ...readSettings(), spokenPromptHead: head });
  return true;
}

/**
 * The loaded voice brain reads the head of the spoken prompt now. It goes through the kernel, which lays a real spoken
 * turn out the same way (kernel/spoken_turn.py), so what was read is what the first sentence begins with.
 */
async function primeSpokenHead(tag) {
  const head = readSettings().spokenPromptHead;
  if (!head || !kernelReady || chatsInFlight.size) return;
  const row = (routableCache.models || []).find((m) =>
    modelRouter.isTaggedAs(ollamaTagOfRow(m) || "", tag),
  );
  if (!row) return;
  await syncKernelModels();
  await kernelRequest("chat.prime", { modelId: row.id, system: head }, 60000);
}

/**
 * Load a model ahead of its turn. For a talk the voice brain also reads the fixed head of the spoken prompt now, so the
 * owner's first sentence waits only for its own words; a typed line never waits behind that reading.
 */
async function warmAndPrime(tag, trigger = "voice-mode") {
  const keepAlive = residency.keepAliveFor(residencySpecOf(tag));
  const loaded = await modelsApi.ollamaWarm(tag, keepAlive);
  if (loaded.ok && trigger === "voice-mode" && modelRouter.isTaggedAs(tag, voiceBrainTag() || ""))
    void primeSpokenHead(tag).catch(() => undefined);
  return loaded;
}

/**
 * Ollama keeps a pinned model for ever (-1), also after FRIDAY has closed. When the reason ends (Auto mode left, "keep
 * loaded" switched off, FRIDAY quits) one empty request gives it the time of its class again. Nothing is ever loaded by it.
 */
async function refreshOllamaHold(tags) {
  for (const tag of new Set((tags || []).filter(Boolean))) {
    // llama.cpp ends with FRIDAY and holds a model by her own sweep: nothing to give back, and nothing to start again.
    if (!residentModelTag(tag) || modelsApi.mainRunnerServes(tag)) continue;
    await modelsApi
      .ollamaWarm(tag, residency.keepAliveFor(residencySpecOf(tag)))
      .catch(() => undefined);
  }
}

/** FRIDAY closes: every model she pinned in Ollama gets the time of its class again. */
async function releaseOllamaHolds() {
  const held = [voiceBrainTag(), ...ownerKeepLoaded().map(ollamaTagOfModel)];
  residency.setVoiceMode("chat");
  residency.setOwnerPins([]);
  await refreshOllamaHold(held);
}

/** The models the owner asked to keep loaded (the per-model "keep loaded" toggle); nothing is pinned by default. */
function ownerKeepLoaded() {
  const raw = readSettings().modelKeepLoaded;
  return Array.isArray(raw) ? raw.map((id) => String(id || "").trim()).filter(Boolean) : [];
}
/** The owner's "release after idle" minutes (1..60, Normal 10). Scales every idle time of the residency table. */
function ownerIdleMinutes() {
  const n = Number(readSettings().modelIdleMinutes);
  return Number.isFinite(n) ? Math.min(60, Math.max(1, Math.round(n))) : 10;
}
function setOwnerIdleMinutes(minutes) {
  const next = residency.setIdleMinutes(minutes);
  writeSettingsAsync({ ...readSettings(), modelIdleMinutes: next });
  return { minutes: next };
}
function applyKeepLoaded() {
  residency.setIdleMinutes(ownerIdleMinutes());
  const ids = ownerKeepLoaded();
  residency.setOwnerPins([...ids, ...ids.map(ollamaTagOfModel).filter(Boolean)]);
  return ids;
}
function setKeepLoaded(ids) {
  const next = [
    ...new Set(
      (Array.isArray(ids) ? ids : []).map((id) => String(id || "").trim()).filter(Boolean),
    ),
  ].slice(0, 16);
  const before = ownerKeepLoaded().map(ollamaTagOfModel);
  writeSettingsAsync({ ...readSettings(), modelKeepLoaded: next });
  applyKeepLoaded();
  void refreshOllamaHold([...before, ...next.map(ollamaTagOfModel)]);
  return { ids: next };
}

/** Cloud allowlist. Absent until the owner saves one. Keys are not stored here. */
function modelAllowlist() {
  return modelRouter.normaliseAllowlist(readSettings().modelAllowlist);
}

function setModelAllowlist(value) {
  const next = modelRouter.normaliseAllowlist(value);
  // An empty list would silently block every cloud model, which nobody means by
  // "save". Nothing selected removes the restriction; local-only mode is how to
  // keep a turn off the cloud.
  if (!next || next.ids.length === 0) {
    const { modelAllowlist: _removed, ...rest } = readSettings();
    writeSettingsAsync(rest);
    return { ids: [], paidEnabled: false, cleared: true };
  }
  writeSettingsAsync({
    ...readSettings(),
    modelAllowlist: { ids: next.ids, paidEnabled: next.paidEnabled },
  });
  return { ids: next.ids, paidEnabled: next.paidEnabled };
}

// ---- The owner's spending cap: one count, fed by every call that may bill, judged before the next one ----
/** What calls on their way may still cost, by call: two of them side by side can not pass a cap together. */
const spendHolds = new Map();
let spendHoldSeq = 0;
let budgetResetTimer = null;

function modelBudget() {
  return modelRouter.budgetDecision(readSettings().modelBudget);
}

/** The verdict for one more call that may cost `estimateUsd`, with the calls still on their way counted in. */
function budgetVerdict(estimateUsd = 0) {
  const held = [...spendHolds.values()].reduce((sum, usd) => sum + usd, 0);
  return modelRouter.budgetDecision(readSettings().modelBudget, estimateUsd + held);
}

/** What the kernel is told of the cap: the verdict, and how many dollars are left under the tighter one. */
function kernelBudget() {
  const budget = modelBudget();
  const left = [
    [budget.perDayUsd, budget.spentDayUsd],
    [budget.perMonthUsd, budget.spentMonthUsd],
  ]
    .filter(([cap]) => cap != null)
    .map(([cap, spent]) => cap - spent);
  return {
    configured: budget.configured,
    allows: budget.allows,
    reason: budget.reason,
    leftUsd: left.length ? Math.min(...left) : null,
  };
}

function publishBudget() {
  const budget = modelBudget();
  send("models:budget-changed", budget);
  void pushBillingToKernel();
  // A reached cap ends with its day: the kernel holds this verdict, so it hears of the new day once, at its start.
  clearTimeout(budgetResetTimer);
  budgetResetTimer = null;
  if (!budget.allows) {
    const next = new Date();
    next.setHours(24, 0, 5, 0);
    budgetResetTimer = setTimeout(publishBudget, next.getTime() - Date.now());
    budgetResetTimer.unref?.();
  }
  return budget;
}

/** Count one call that may have billed. `usd: null` means its price is not known: counted as such, never as 0. */
function recordModelSpend({ modelId, usd, at = Date.now() }) {
  const settings = readSettings();
  const result = modelRouter.recordSpend(settings.modelBudget, {
    usd,
    at,
    modelId,
    log: settings.modelSpendLog,
  });
  if (!result.ok) return { ok: false, reason: result.reason };
  writeSettingsAsync({
    ...readSettings(),
    modelBudget: result.budget,
    modelSpendLog: result.log,
  });
  return { ok: true, allows: result.allows, reason: result.reason, budget: publishBudget() };
}

const usdPriceOf = (modelId) =>
  modelAccess.usdPerMillion(
    (routableCache.models || []).find((row) => row.id === modelId) || { id: modelId },
  );

/**
 * Fetch the billable calls the kernel made and count them. It is the one place every paid answer passes (chat, phone,
 * planner, agents), with the tokens the provider reported; a row stays there until it is acknowledged here.
 */
const kernelUseAck = { run: "", ack: 0 };
let kernelUseRead = null;
function collectKernelUses() {
  if (!kernelReady) return Promise.resolve();
  kernelUseRead ||= (async () => {
    try {
      const got = await kernelRequest("billing.uses", { ...kernelUseAck }, 8000);
      if (got?.run !== kernelUseAck.run)
        Object.assign(kernelUseAck, { run: got?.run || "", ack: 0 });
      for (const row of Array.isArray(got?.uses) ? got.uses : []) {
        if (!(row?.seq > kernelUseAck.ack)) continue;
        kernelUseAck.ack = row.seq;
        const usd = modelUsage.costUsd(usdPriceOf(row.modelId), row);
        const kept = recordModelSpend({ modelId: row.modelId, usd, at: row.at });
        if (!kept.ok) log(`spend was not counted: ${kept.reason}`);
      }
    } catch (error) {
      log(`spend could not be read from the AI service: ${error?.message || error}`);
    } finally {
      kernelUseRead = null;
    }
  })();
  return kernelUseRead;
}

/** A small provider call made here, not in the kernel (a health check, a picture): counted when it may have billed. */
function countDirectCall(auth, modelId, usage = null) {
  auth.release?.();
  if (auth.verdict?.billingClass === "free") return;
  recordModelSpend({ modelId, usd: usage ? modelUsage.costUsd(usdPriceOf(modelId), usage) : null });
}
/** A health check asks for one word and takes at most eight tokens back. */
const PROBE_USAGE = { promptTokens: 16, completionTokens: 8 };

/** Paid access for a voice or a live talk. No official table prices those by the token, so a cap closes them. */
function paidSpeechUnlocked() {
  const unlocked = billingPolicy.paidUnlocked(billingState());
  const capped = unlocked.allowed && billingFirewall.budgetBlock(modelBudget(), null);
  return capped ? { ...unlocked, allowed: false, reason: capped } : unlocked;
}

function setModelBudget(value) {
  const source = value && typeof value === "object" ? value : {};
  const current = readSettings().modelBudget || {};
  const cap = (raw) => {
    if (raw == null || raw === "") return null;
    const amount = Number(raw);
    if (!Number.isFinite(amount) || amount < 0) {
      throw new Error("a cap is an amount in dollars, 0 or more");
    }
    return amount;
  };
  // Only the caps change here: what was spent stays spent, or a new cap would start the day again.
  const stored = {
    ...current,
    perRequestUsd: cap(source.perRequestUsd),
    perDayUsd: cap(source.perDayUsd),
    perMonthUsd: cap(source.perMonthUsd),
  };
  writeSettingsAsync({ ...readSettings(), modelBudget: stored });
  routableCache = { ...routableCache, at: 0 };
  return publishBudget();
}

/**
 * Billing safety — authoritative in the main process. A stored paid API key
 * is NOT permission to spend: paid inference stays locked until the owner
 * enables it (or grants it for this request/session), and the kill switch
 * overrides everything. The UI can only ask; this is what actually blocks.
 */
function billingState() {
  return billingPolicy.normaliseBilling(readSettings().billing);
}

/** The policy the router must enforce right now. */
function effectiveUsagePolicy(options = {}) {
  return billingPolicy.effectivePolicy(billingState(), {
    requested: modelRouter.normalisePolicy(readSettings().modelUsagePolicy),
    explicitPaid: Boolean(options.explicitPaid),
    now: Date.now(),
  });
}

function modelUsagePolicy() {
  return effectiveUsagePolicy();
}

/**
 * Mirror the owner's billing decision into the Python kernel. The kernel is
 * not a second authority: it enforces THIS record at its own provider
 * boundary, so a kernel-side path (planner, agent, companion, background
 * work) can never spend money the desktop has not authorised.
 */
async function pushBillingToKernel() {
  if (!kernelReady) return { ok: false, error: "kernel not ready" };
  try {
    const result = await kernelRequest(
      "billing.set",
      { billing: billingState(), policy: modelUsagePolicy(), budget: kernelBudget() },
      8000,
    );
    return { ok: true, ...result };
  } catch (error) {
    log(`billing sync to kernel failed: ${String(error?.message || error)}`);
    return { ok: false, error: String(error?.message || error) };
  }
}

function publishBilling(state) {
  routableCache = { ...routableCache, at: 0 };
  const payload = {
    billing: state,
    policy: modelUsagePolicy(),
    summary: billingPolicy.describeBilling(state),
  };
  log(`billing: ${payload.summary}`);
  send("models:billing", payload);
  void pushBillingToKernel();
  return payload;
}

function setBillingState(patch = {}) {
  const next = billingPolicy.normaliseBilling({ ...billingState(), ...patch });
  writeSettingsAsync({ ...readSettings(), billing: next });
  return publishBilling(next);
}

function grantPaidUsage(scope) {
  const next = billingPolicy.applyGrant(billingState(), scope);
  writeSettingsAsync({ ...readSettings(), billing: next });
  return publishBilling(next);
}

function setPaidKillSwitch(on) {
  const next = billingPolicy.setKillSwitch(billingState(), Boolean(on));
  writeSettingsAsync({ ...readSettings(), billing: next });
  return publishBilling(next);
}

function setModelUsagePolicy(value) {
  const policy = modelRouter.normalisePolicy(value);
  writeSettingsAsync({ ...readSettings(), modelUsagePolicy: policy });
  // A stricter policy must take effect immediately, not after the next TTL.
  routableCache = { ...routableCache, at: 0 };
  log(`model usage policy set to ${policy} (effective: ${modelUsagePolicy()})`);
  send("models:policy", { policy: modelUsagePolicy(), requested: policy });
  // Companion / planner spendable() reads the kernel's copy of this policy.
  // Without this push, the phone kept the previous cost mode until the next
  // billing grant or kernel restart.
  void pushBillingToKernel();
  return { policy: modelUsagePolicy(), requested: policy };
}

/**
 * One-shot request/response call into the Python kernel. Used by plugins and
 * by the renderer (through the `kernel:rpc` channel) for everything that is
 * not streaming chat, so there is a single place that knows the bridge
 * protocol, the token and the timeout policy.
 */
async function kernelRequest(method, params = {}, timeoutMs = 30000, onEvent = null) {
  const WebSocketImpl = getWebSocket();
  if (!WebSocketImpl) throw new Error("No WebSocket client is available in this build.");
  if (!kernelReady) {
    if (
      kernelWait.hasKnownFailure({
        kernel,
        kernelReady,
        kernelStartPromise,
        kernelFailure,
        bootPending: kernelBootPending,
      })
    )
      throw new Error(kernelFailure);
    const ready = await (kernelStartPromise || waitForKernel(8000));
    if (!ready) throw new Error(kernelFailure || "FRIDAY's local AI service is unavailable.");
  }
  const budget = ipcTimeout.budgetFor("kernel:rpc", [method, params]);
  const quickMs = Number(timeoutMs) > 0 ? Number(timeoutMs) : ipcTimeout.QUICK_MS;
  const idleMs =
    budget.class === "stream"
      ? ipcTimeout.STREAM_IDLE_MS
      : budget.class === "long-job"
        ? 0
        : quickMs;
  return new Promise((resolve, reject) => {
    const socket = new WebSocketImpl(`ws://${KERNEL_HOST}:${KERNEL_PORT}/bridge`);
    const id = `rpc-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    let settled = false;
    let timer = null;
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try {
        socket.close();
      } catch {
        /* already closing */
      }
      if (error) reject(error);
      else resolve(result);
    };
    const arm = () => {
      if (!idleMs) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => finish(ipcTimeout.budgetError(budget)), idleMs);
      if (timer.unref) timer.unref();
    };
    arm();
    socket.addEventListener("open", () => {
      socket.send(JSON.stringify({ token: BRIDGE_TOKEN }));
      socket.send(JSON.stringify({ id, method, params }));
    });
    socket.addEventListener("message", (event) => {
      if (budget.class === "stream") {
        arm();
        ipcTimeout.noteActivity();
      }
      let message;
      try {
        message = JSON.parse(String(event.data));
      } catch {
        return;
      }
      // A task's progress frames carry the request that started them, never its `id`.
      if (onEvent && message.type === "task.event" && message.requestId === id) {
        try {
          onEvent(message.data);
        } catch {
          /* a listener never ends the call */
        }
        return;
      }
      if (message.id !== id) return; // ignore the ready frame and stream events
      if (message.type === "error") finish(new Error(message.error || `${method} failed`));
      else if (method === "chat.stream" && message.data?.done === false)
        finish(new Error(message.data?.error || "chat produced no answer"));
      else {
        finish(null, message.data);
        retryToolSync(method);
      }
    });
    socket.addEventListener("error", () =>
      finish(new Error(`${method} could not reach the kernel`)),
    );
    socket.addEventListener("close", () => finish(new Error(`${method} connection closed`)));
  });
}

/**
 * Serialises billing-grant consumption. Two chat requests that start in the
 * same tick must not both spend the same one-shot ("this request") unlock, and
 * the kernel must have the spent record before the second request opens its
 * socket — otherwise its own guard would still see the unused grant.
 */
let billingGate = Promise.resolve();
function withBillingGate(fn) {
  const run = billingGate.then(fn, fn);
  billingGate = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

/**
 * Authorise one provider request against the owner's billing record and spend
 * a one-shot grant when the request is billable. Shared by every Electron path
 * that can reach a provider (chat dispatch, model health probes).
 */
/**
 * PRIVACY FIREWALL — two tiers, in manual and auto mode alike:
 *
 *  • SENSITIVE content (credentials, secrets, financial/identity numbers)
 *    always asks the owner, fresh, every single time. No cached answer, no
 *    standing permission, no bypass.
 *  • Everything else going to a provider the owner has ALREADY connected is
 *    sent automatically, with no prompt and no click, so ordinary chat (the
 *    core function) is never blocked and unattended work never stalls.
 *  • A destination that is not a connected provider still asks.
 */
/**
 * Is this destination a provider the owner has really connected (a stored key)?
 *
 * The routable model shape carries the upstream provider in `meta.providerId`
 * ("openrouter", "gemini", …). The top-level `provider` field is the *wire*
 * the kernel router speaks ("online", "ollama"), and `id` may be the raw
 * upstream slug ("thinkingmachines/inkling:free") for an auto-routed model —
 * neither of those contains the provider name, which is exactly why an
 * already-connected OpenRouter model used to be reported as unconnected.
 * So the resolved routing provider is checked first, and the id is only ever
 * used through its `<provider>:<model>` prefix, never as a free-text guess.
 */
function providerIsConnected(model, destination) {
  try {
    const stored = Object.keys(modelsApi.readKeys(keyStoreRoot())).map((id) =>
      String(id).toLowerCase(),
    );
    if (!stored.length) return false;
    const id = String(model?.id || "");
    const candidates = [
      model?.meta?.providerId,
      model?.providerId,
      model?.meta?.providerName,
      // "<provider>:<model>" — the id shape routable() emits.
      id.includes(":") ? id.slice(0, id.indexOf(":")) : "",
      model?.provider,
      destination,
    ]
      .map((value) => String(value || "").toLowerCase())
      .filter(Boolean);
    return candidates.some((candidate) =>
      stored.some((key) => candidate === key || candidate.includes(key)),
    );
  } catch {
    return false;
  }
}

async function confirmEgress({
  model,
  content,
  destination = null,
  label = "request",
  forceAsk = false,
}) {
  const connected = providerIsConnected(model, destination);
  const decision = privacyFirewall.guardEgress({ model, content, destination, connected });
  if (forceAsk && !decision.hardStop) {
    decision.requiresConfirmation = true;
    decision.autoAllowed = false;
  }
  if (decision.hardStop) {
    const message = privacyFirewall.describeEgress(decision, model, destination);
    send("privacy:egress-decided", {
      label,
      modelId: model?.id || null,
      destination: destination || model?.label || model?.id || null,
      classification: decision.classification.level,
      reasons: decision.classification.reasons,
      allowed: false,
      hardStop: true,
      at: Date.now(),
    });
    log(`privacy firewall: ${label} · sensitive · blocked`);
    return { allowed: false, decision, message };
  }
  if (decision.requiresConfirmation && !connected && ownerPrefToggle("blockUnknownHosts", false)) {
    const where = destination || model?.label || model?.id || "an external service";
    return {
      allowed: false,
      decision,
      message: `Blocked: ${where} is not a connected provider (Settings → Security).`,
    };
  }
  if (!decision.requiresConfirmation) return { allowed: true, decision, message: null };

  const detail = privacyFirewall.describeEgress(decision, model, destination);
  send("privacy:egress-pending", {
    label,
    modelId: model?.id || null,
    destination: destination || model?.label || model?.id || null,
    classification: decision.classification.level,
    reasons: decision.classification.reasons,
    at: Date.now(),
  });

  const target = liveWin();
  let granted = false;
  if (target) {
    const where = destination || model?.label || model?.id || "an external service";
    const buttons = ["Send this once", "Keep it on this PC"];
    const cancelId = buttons.length - 1;
    const { response } = await dialog.showMessageBox(target, {
      type: "warning",
      buttons,
      defaultId: cancelId,
      cancelId,
      noLink: true,
      title: "FRIDAY is about to send your data off this PC",
      message: `Send this ${decision.classification.level} content to ${where}?`,
      detail,
    });
    granted = response === 0;
  }

  const verdict = {
    allowed: granted,
    decision,
    message: granted
      ? null
      : target
        ? "You kept this on your PC — the external request was not sent."
        : "No window was available to confirm the data leaving this PC, so the request was not sent.",
  };
  send("privacy:egress-decided", {
    label,
    modelId: model?.id || null,
    destination: destination || model?.label || model?.id || null,
    classification: decision.classification.level,
    reasons: decision.classification.reasons,
    allowed: granted,
    at: Date.now(),
  });
  lastEgress = {
    at: Date.now(),
    label,
    modelId: model?.id || null,
    destination: destination || model?.label || model?.id || null,
    classification: decision.classification.level,
    reasons: decision.classification.reasons,
    allowed: granted,
  };
  log(
    `privacy firewall: ${label} · ${decision.classification.level} · ${granted ? "owner allowed once" : "blocked"}`,
  );
  return verdict;
}

/** The most recent egress decision, for the renderer status surface. */
let lastEgress = null;

function kernelChatContent(payload) {
  if (typeof payload?.prompt === "string" && payload.prompt) return payload.prompt;
  const messages = payload?.messages;
  if (!Array.isArray(messages)) return "";
  return messages
    .filter((row) => String(row?.role || "") !== "system")
    .map((row) => String(row?.content || ""))
    .join("\n");
}

function kernelChatModel(payload) {
  const first = String((payload?.modelIds || [])[0] || "");
  const keys = Object.keys(modelsApi.readKeys(keyStoreRoot()) || {});
  const prefix = (first.includes(":") ? first.slice(0, first.indexOf(":")) : first).toLowerCase();
  if (localEngines.isLocalKind(prefix) || localEngines.isLocalKind(first.toLowerCase())) {
    return { id: first || "local", type: "ollama" };
  }
  if (keys.length) {
    const providerId =
      keys.find((id) => id.toLowerCase() === prefix || prefix.includes(id.toLowerCase())) ||
      keys[0];
    return { id: first || `${providerId}:chat`, type: "cloud", meta: { providerId } };
  }
  return { id: first || "local", type: "ollama" };
}

async function confirmKernelChat(payload, label) {
  return confirmEgress({
    model: kernelChatModel(payload),
    content: kernelChatContent(payload),
    label,
  });
}

async function authoriseProviderRequest({
  model,
  explicitPaid = false,
  label = "request",
  content = "",
}) {
  // Nothing may leave this PC without a fresh, explicit yes — checked before
  // the billing gate, because privacy outranks cost.
  const privacy = await confirmEgress({ model, content, label });
  if (!privacy.allowed) {
    return {
      allowed: false,
      privacyBlocked: true,
      privacy: privacy.decision,
      verdict: {
        billingClass: billingFirewall.billingClass(model),
        reason: privacy.message,
      },
      message: privacy.message,
    };
  }
  return withBillingGate(async () => {
    // The owner's spending cap is judged on a count that holds every call made so far, plus what this one may cost.
    const costs = billingFirewall.billingClass(model) !== "free" && modelBudget().configured;
    if (costs) await collectKernelUses();
    const guess = costs
      ? modelUsage.costUsd(modelAccess.usdPerMillion(model), {
          promptTokens: modelUsage.estimateTokens(content),
          completionTokens: modelUsage.ANSWER_TOKENS_GUESS,
        }) || 0
      : 0;
    const verdict = billingFirewall.guardProviderRequest({
      model,
      billing: billingState(),
      explicitPaid,
      policy: modelUsagePolicy(),
      budget: costs ? budgetVerdict(guess) : null,
    });
    if (!verdict.allowed) {
      const message = billingFirewall.describeBlock(verdict, model);
      log(`${label}: ${message}`);
      return { allowed: false, verdict, message };
    }
    if (verdict.billingClass !== "free") {
      // A one-shot ("this request") unlock is spent the moment it authorises a
      // billable request, so it can never pay for a second one.
      const spent = billingPolicy.consumeGrant(billingState());
      if (spent.grantScope !== billingState().grantScope) {
        // The spent grant is in memory at once (readSettings answers it) and on disk before the request runs.
        await writeSettingsAsync({ ...readSettings(), billing: spent });
        publishBilling(spent);
        // Wait for the kernel to hold the spent record BEFORE the request runs.
        await pushBillingToKernel();
      }
    }
    if (!guess) return { allowed: true, verdict, message: null };
    const hold = ++spendHoldSeq;
    spendHolds.set(hold, guess);
    return { allowed: true, verdict, message: null, release: () => spendHolds.delete(hold) };
  });
}

/**
 * One attempt against exactly one model. Resolves instead of throwing so the
 * broker above can decide whether to fall back to the next candidate.
 *
 * `collect` keeps the stream out of the chat UI and returns the full text
 * instead — that is what the Brain's multi-model collaboration path uses so
 * two or three concurrent candidates do not interleave into one bubble.
 */
/** Every provider request goes through here once, so the usage ledger sees all of them. */
/**
 * A turn that routes to a local engine FRIDAY stopped for being idle brings it
 * back first, and a running one counts the turn as use so it stays up.
 */
const LOCAL_SERVICE = {
  ollama: "Ollama",
  lmstudio: "LM Studio",
  transformers: "Hugging Face runner",
};
async function ensureLocalService(model) {
  if (model?.type !== "local") return;
  // An own ONNX model has a small server of its own, started for it.
  if (model.meta?.providerId === "onnx") {
    const slug = String(model.meta.modelName || "").replace(/^imported-/, "");
    await onnxRunner().open(slug);
    return;
  }
  // llama.cpp serves it and starts with the load itself: Ollama stays closed until it is needed.
  if (modelsApi.mainRunnerServes(ollamaTagOfRow(model) || "")) return;
  const id = LOCAL_SERVICE[model?.meta?.providerId || model?.providerId];
  if (!id) return;
  try {
    await toolServices.start(id);
  } catch {
    /* the engine stays down; the turn falls back like any failed candidate */
  }
}

/**
 * A rate limit whose own message says "try again in 1.2s" is waited out on the
 * same model, once, instead of cooling a good free model and switching away.
 * Longer waits go to the next candidate as before.
 */
function shortRateWaitMs(result) {
  if (!result || result.ok || result.cancelled || result.blocked || result.received) return 0;
  const message = String(result.error || "");
  if (!/http 429|rate limit|too many requests/i.test(message)) return 0;
  const verdict = modelRouter.classifyError({ message, status: 429 });
  return verdict.category === "rate_limited" && verdict.exact && verdict.cooldownMs <= 3000
    ? verdict.cooldownMs + 150
    : 0;
}

/**
 * The resource governor's say before a local model loads (electron/load-lease.cjs). Sized from this PC's own facts
 * (model-router hardwareFit); a model whose size or fit is unknown, or one already resident, loads as it always did.
 * The Auto-mode turn asks as voice, foreground chat as chat. A smaller option that fits (the same model on the CPU)
 * is passed to the kernel as the offload hint; a refusal is one plain line and the turn moves to its next model.
 */
async function leaseLocalModel({ model, request, hardwareOffload, requestId }) {
  // `cold`: the model may still have to load during this turn (a spoken turn then waits longer for its first words).
  // A local model whose state is not known counts as cold; one the governor sees resident does not.
  const nothing = { lease: null, refused: null, cold: model?.type === "local" };
  try {
    if (!governor || model?.type !== "local") return nothing;
    const fit = modelRouter.hardwareFit(model, routingHardwareFacts());
    if (!fit || !(fit.needGb > 0) || fit.fit === "unknown" || fit.fit === "resident") {
      return fit?.fit === "resident" ? { ...nothing, cold: false } : nothing;
    }
    const { placement, option } = loadLeases.placementOf(fit);
    noteChatPlacement(placement);
    const priority = request?.routingSurface === "voice" ? "voice" : "chat";
    const ollamaTag = model.meta?.providerId === "ollama" ? model.meta?.modelName : null;
    // A real turn needs this model: a prewarm of it was a hit, and prewarms of other models no longer matter.
    if (ollamaTag) modelPrewarm?.noteUse(ollamaTag);
    const taken = await loadLeases.acquire({
      // `chat:<Ollama tag>` for an Ollama model: the idle unload compares it with the tag Ollama reports.
      owner: `chat:${model.meta?.providerId === "ollama" && model.meta?.modelName ? model.meta.modelName : model.id}`,
      kind: "llm",
      priority,
      label: model.displayName || model.label || model.id,
      // Held for the turn, never longer: the finally in streamOnce releases it.
      ttlMs: 15 * 60 * 1000,
      // The planned size and placement are kept: the governor plans from this PC's total memory (the model load
      // manager) and free memory only holds or refuses; the model is never moved to the CPU to squeeze in.
      fixed: true,
      // The planned row of this model (its real weights, cache and window, matched by tag) when the setup plan has
      // one, else this PC's fit; pinned only while a voice session is live or the owner asked to keep it loaded.
      spec: residency.specForChat({
        tag: ollamaTag || model.id,
        role: "chat",
        fit,
        placement,
        rows: plannedSpecRows(),
        engine: ollamaTag ? "ollama" : model.meta?.providerId,
      }),
      // Every local engine keeps its model after the turn (Ollama by keep_alive, Core and LM Studio until they stop or
      // sleep), so the governor books it and can evict it for a higher priority.
      resident: true,
      options: [option],
    });
    if (taken.state === "refused") return { lease: null, refused: taken.line };
    if (taken.state !== "granted") return nothing;
    // Ollama loads a model on its first request; loading it here, inside the governor's one-at-a-time model-load
    // slot, keeps two big loads from landing on the PC together. A shrunk plan loads through the turn itself, since
    // a different placement would only make the engine load it twice.
    const tag = model.meta?.providerId === "ollama" ? model.meta?.modelName : null;
    if (tag && !taken.shrunk) {
      const loadStartedAt = Date.now();
      const warmed = await loadLeases.runLoad(priority, () =>
        modelsApi.ollamaWarm(tag, residency.keepAliveFor(residencySpecOf(tag))),
      );
      // The measured seconds of a cold load (a rolling median per model): the next turn's progressive answer and the
      // prewarm read it, never an invented number.
      if (warmed.ran) coldLoadStats.record(tag, Date.now() - loadStartedAt);
      if (!warmed.ran) {
        taken.lease?.release();
        const line = `${model.displayName || model.label || model.id} was not loaded: other models are still loading.`;
        send("governor:notice", { line });
        return { lease: null, refused: line };
      }
    }
    taken.lease?.loaded?.();
    // Loaded just now through the Ollama warm-up above: ready. A smaller plan, or an engine this cannot warm, loads
    // through the turn itself.
    return { lease: taken.lease, refused: null, cold: Boolean(taken.shrunk) || !tag };
  } catch (error) {
    log(`chat ${requestId}: the load lease failed (${error?.message || error}); loading as before`);
    return nothing;
  }
}

/** The ModelSpec rows the setup plan recorded for this PC (empty when none, or the file cannot be read). */
function plannedSpecRows() {
  try {
    const rows = require("./ollama-env.cjs").recordedSpecs(paths.root());
    return Array.isArray(rows) ? rows : [];
  } catch {
    return [];
  }
}

/** What of the owner's own text goes to the kernel for its privacy check (this process has already screened all of it). */
const KERNEL_OWNER_TEXT_MAX = 800_000;

const STOPPED_BEFORE_SOCKET = { ok: false, received: false, cancelled: true };

async function streamOnce(args) {
  if (chatAborts.isAborted(args.requestId)) return { ...STOPPED_BEFORE_SOCKET };
  await ensureLocalService(args.model);
  if (chatAborts.isAborted(args.requestId)) return { ...STOPPED_BEFORE_SOCKET };
  const held = await leaseLocalModel(args);
  if (held.refused) {
    return { ok: false, received: false, resourceRefused: true, error: held.refused };
  }
  try {
    if (chatAborts.isAborted(args.requestId)) return { ...STOPPED_BEFORE_SOCKET };
    return await streamOnceLeased({ ...args, coldLoad: held.cold === true });
  } finally {
    held.lease?.release();
  }
}

async function streamOnceLeased(args) {
  let result = await streamOnceRaw(args);
  const pause = shortRateWaitMs(result);
  if (pause) {
    log(
      `${args.model?.id || "model"}: rate limited for ${pause} ms, waiting then trying once more`,
    );
    await new Promise((resolve) => setTimeout(resolve, pause));
    result = await streamOnceRaw(args);
  }
  try {
    usageLedger.record({
      modelId: args.model?.id,
      providerId: args.model?.meta?.providerId || args.model?.providerId,
      type: args.model?.type,
      prompt: args.prompt,
      text: result?.text,
      ok: Boolean(result?.ok),
      cancelled: Boolean(result?.cancelled),
      blocked: Boolean(result?.blocked),
      ...(result?.usage ? { usage: result.usage } : {}),
    });
  } catch (error) {
    log(`model usage was not recorded: ${error?.message || error}`);
  }
  return result;
}

async function streamOnceRaw({
  requestId,
  request,
  prompt,
  model,
  explicitPaid = false,
  collect = false,
  hardwareOffload = null,
  coldLoad = false,
  // A leg of a planned route (electron/route-executor.cjs): its words and tool notices go to the executor, which
  // decides when they reach the owner. Without one the pieces are sent to the window as before.
  sink = null,
}) {
  // Stopped before the socket exists: nothing is sent to the kernel, so nothing is billed or stored.
  if (chatAborts.isAborted(requestId)) return { ...STOPPED_BEFORE_SOCKET };
  // BILLING FIREWALL — the last gate before a CHAT request leaves this
  // machine. Every caller of a chat turn (chat, agents, tools, workflows,
  // schedulers, remote clients) reaches a provider through here, so nothing can
  // route around it. The one other request that leaves for a provider is the
  // verification probe of a free-class candidate (`lazyVerifyForRoute` in
  // models.cjs): a fixed, non-sensitive prompt, never for a private turn or a
  // paid-only policy. It cannot go through this gate on purpose, because the
  // gate holds an unverified model back and the probe is what verifies it.
  // What the owner brought into the turn (an attachment's text, recalled memory, screen text) is part of what is
  // screened before anything leaves: the page sends it apart as `ownerText` so FRIDAY's own persona and tool lists
  // in the system text are not classified. The kernel reads the same text for its own check.
  const ownerText = privacyFirewall.turnOwnerText(request);
  const auth = await authoriseProviderRequest({
    model,
    explicitPaid,
    label: `chat ${requestId}`,
    content: privacyFirewall.egressContent(prompt, ownerText),
  });
  if (!auth.allowed) {
    send("models:billing-blocked", {
      requestId,
      modelId: model?.id || null,
      label: model?.label || null,
      billingClass: auth.verdict.billingClass,
      reason: auth.verdict.reason,
    });
    return { ok: false, received: false, blocked: true, error: auth.message };
  }
  const WebSocketImpl = getWebSocket();

  return new Promise((resolve) => {
    let settled = false;
    let ready = false;
    let received = false;
    let collected = "";
    // What the provider itself reported for this request, summed over any tool rounds.
    let reportedUsage = null;
    // When the first word of the answer arrived (a tool notice or a blank line is none).
    let firstWordsAt = 0;

    const startedAt = Date.now();
    let socket;
    try {
      socket = new WebSocketImpl(`ws://${KERNEL_HOST}:${KERNEL_PORT}/bridge`);
    } catch (error) {
      auth.release?.();
      resolve({
        ok: false,
        received: false,
        error: `connection failed: ${error?.message || error}`,
      });
      return;
    }
    activeChats.set(requestId, socket);

    // Defensive second layer: the kernel's HTTP client has its own finite idle
    // read timeout, but a hang inside the kernel process would never reach it.
    // This watchdog guarantees the turn always ends with a real, spoken error
    // instead of leaving the UI (and Auto Mode) waiting forever.
    // A spoken turn also has a short first-words deadline for this one candidate: a model that is too slow to start
    // is let go (done() closes its socket) and the next candidate answers.
    const watchdog = createStallWatchdog(
      (stall) => {
        done({
          ok: false,
          received,
          timedOut: true,
          ...(stall.kind === "first-delta" ? { firstDeltaMiss: true } : {}),
          error: stall.message,
        });
      },
      {
        firstDeltaMs: firstDeltaDeadlineMs({
          surface: request?.routingSurface,
          model,
          coldLoad,
        }),
      },
    );

    function done(result) {
      if (settled) return;
      settled = true;
      watchdog.stop();
      activeChats.delete(requestId);
      try {
        socket.close();
      } catch {
        /* already closed */
      }
      // The kernel hands over what this call really used; the guess held for it goes with that.
      if (auth.release) void collectKernelUses().then(auth.release);
      resolve({
        latencyMs: Date.now() - startedAt,
        ...(firstWordsAt ? { ttftMs: firstWordsAt - startedAt } : {}),
        text: collected,
        ...(reportedUsage ? { usage: reportedUsage } : {}),
        ...result,
      });
    }

    socket.addEventListener("open", () => {
      socket.send(JSON.stringify({ token: BRIDGE_TOKEN }));
    });
    socket.addEventListener("message", (event) => {
      // Any frame is proof of life. The "ready" frame is not the first words: a spoken turn's first-words deadline
      // keeps running past it (stream-watchdog.cjs).
      watchdog.beat();
      try {
        const message = JSON.parse(String(event.data));
        if (message.type === "ready") {
          ready = true;
          socket.send(
            JSON.stringify({
              id: 1,
              method: "chat.stream",
              params: {
                prompt,
                sessionId: request.sessionId || "main",
                modelIds: [model.id],
                // The desktop router owns fallback: it enforces the free-only
                // policy and the cooldowns the kernel cannot know about.
                allowFallback: false,
                // Kernel re-checks the owner-selected route mode so a local-only
                // turn cannot fall through to a cloud model, and vice versa.
                routeMode: request.routeMode || routeChoice(request.routingSurface).mode,
                // A voice session that is live or a model the owner keeps loaded stays in Ollama between turns; any other
                // one leaves after the time of its class. Every turn says it, because every turn sets the clock again.
                ...(ollamaTagOfRow(model)
                  ? { keepAlive: residency.keepAliveFor(residencySpecOf(ollamaTagOfRow(model))) }
                  : {}),
                // Only an owner-picked paid model may bill; the kernel
                // firewall re-checks this against its own policy copy.
                explicitPaid: Boolean(explicitPaid),
                system: request.system,
                // What the owner brought in, for the kernel's own privacy check only (it is never added to the prompt).
                ...(ownerText ? { ownerText: ownerText.slice(0, KERNEL_OWNER_TEXT_MAX) } : {}),
                // The reply cap, so "try a smaller reply" really is one: the kernel gives it to the model.
                ...(modelRouter.cleanReplyCap(request.maxTokens)
                  ? { maxTokens: modelRouter.cleanReplyCap(request.maxTokens) }
                  : {}),
                // The recent turns of the one shared thread, so the model answers inside the
                // conversation instead of treating every message as a first one.
                history: require("./chat-history.cjs").sanitiseHistory(request.history, prompt),
                // The one retry after this model refused the turn as too long: the kernel fits it into half the window.
                ...(request.compacted === true ? { compact: true } : {}),
                // The page shows a change the model asks for as a button; without this the kernel proposes none.
                ...(request.toolProposals === true && request.draft !== true
                  ? { toolProposals: true }
                  : {}),
                ...(Array.isArray(request.toolHints)
                  ? {
                      toolHints: request.toolHints
                        .filter((hint) => typeof hint === "string")
                        .slice(0, 8)
                        .map((hint) => hint.slice(0, 200)),
                    }
                  : {}),
                // Desktop already ran confirmEgress for this exact model.
                privacyConfirmed: true,
                // A Brain draft (a speculative text-only guess) is stored nowhere and runs no tool.
                // Strict boolean: anything but `true` is a normal turn.
                ephemeral: request.draft === true,
                // Asked for a guest of a channel: nothing of the owner's goes with it.
                ...(request.guest === true ? { guest: true } : {}),
                // Private is a hard local filter. The kernel must not widen it.
                privacy:
                  request.requirements?.privacy || request.routingContract?.requirements?.privacy,
                ...(request.routingSurface === "voice" || request.routingSurface === "chat"
                  ? { routingSurface: request.routingSurface }
                  : {}),
                // Which voice lane this turn is on (a quick spoken line or the real answer); anything else is dropped.
                ...(request.lane === "quick" || request.lane === "full"
                  ? { lane: request.lane }
                  : {}),
                // How hard a steerable model should think. The kernel sends a thinking field only
                // to a model whose record declares a control, and ignores anything else.
                // "none" (a spoken reply) turns thinking off where the model can, and is the lowest effort where it cannot.
                ...(["none", "low", "medium", "high"].includes(request.reasoningEffort)
                  ? { reasoningEffort: request.reasoningEffort }
                  : {}),
                ...(typeof request.runId === "string" && /^[\w.-]{1,64}$/.test(request.runId)
                  ? { runId: request.runId }
                  : {}),
                // Where this PC's facts say the chosen local model runs. The kernel applies it only to
                // that model, only where the engine takes it, and ignores any other value.
                ...(hardwareOffload?.has(model.id)
                  ? {
                      hardwareHints: { [model.id]: { offload: hardwareOffload.get(model.id) } },
                    }
                  : {}),
              },
            }),
          );
          return;
        }
        if (message.type === "chat.delta") {
          if (message.data?.error) {
            done({ ok: false, received, error: message.data.error });
            return;
          }
          if (message.data?.usage) {
            const prompt = Number(message.data.usage.promptTokens) || 0;
            const completion = Number(message.data.usage.completionTokens) || 0;
            if (prompt > 0 || completion > 0) {
              reportedUsage = {
                promptTokens: (reportedUsage?.promptTokens || 0) + prompt,
                completionTokens: (reportedUsage?.completionTokens || 0) + completion,
              };
            }
          }
          if (message.data?.tool) watchdog.progress();
          if (message.data?.tool && (sink || !collect)) {
            const name = String(message.data.tool).slice(0, 120);
            if (name) {
              if (sink) {
                sink.tool(name);
              } else {
                send("chat:tool", {
                  requestId,
                  modelId: message.data.modelId || model.id,
                  name,
                });
              }
            }
          }
          const proposal = message.data?.proposal;
          if (proposal && typeof proposal === "object") {
            watchdog.progress();
            if (sink) {
              sink.proposal(proposal);
            } else if (!collect) {
              send("chat:tool-proposal", {
                requestId,
                modelId: message.data.modelId || model.id,
                proposal,
              });
            }
          }
          if (message.data?.delta) {
            const text = String(message.data.delta);
            // A missed fold must not land in the transcript as answer text.
            if (text.startsWith("\u001etool:")) {
              /* tool notice: the model is working, but it is not an answer */
              watchdog.progress();
            } else {
              // Only words count as an answer: a stream of blank lines is not one (the next model is tried).
              if (text.trim()) {
                received = true;
                firstWordsAt ||= Date.now();
                watchdog.progress();
              }
              if (sink) {
                collected += text;
                sink.delta(text, { modelId: message.data.modelId || model.id });
              } else if (collect) {
                collected += text;
              } else {
                send("chat:delta", {
                  requestId,
                  modelId: message.data.modelId || model.id,
                  text,
                });
              }
            }
          }

          return;
        }
        if (message.id === 1 && message.type === "error") {
          done({ ok: false, received, error: message.error || "chat request failed" });
          return;
        }
        if (message.id === 1 && message.type === "result") {
          // A finished stream with nothing in it is not "no output" — say which
          // model went quiet, so the failure is traceable instead of generic.
          const label = model.label || model.id;
          done(
            received
              ? { ok: true, received: true }
              : {
                  ok: false,
                  received: false,
                  error: `${label} accepted the request but streamed no content and reported no error`,
                },
          );
        }
      } catch (error) {
        done({ ok: false, received, error: `invalid kernel response: ${error.message}` });
      }
    });
    socket.addEventListener("error", () => {
      done({ ok: false, received, error: "connection failed to the local AI service" });
    });
    socket.addEventListener("close", () => {
      if (socket.__fridayCancelled) {
        done({ ok: false, cancelled: true, received });
        return;
      }
      done({ ok: false, received, error: "the local AI service disconnected" });
    });
  });
}

/**
 * Record one failed leg of a chat turn: the model's health and cooldown, its access record, the catalogue when it was
 * removed, and the owner-facing failure row. Shared by the one-after-another walk and the planned route (hedge, race,
 * cascade, ensemble), so a failure is judged the same way however the turn was run. Returns the health verdict.
 */
function noteChatLegFailure({ requestId, model, result, candidates, failures }) {
  const noted = providerHealth.noteFailure(model.id, {
    message: result.error,
    modelId: model.id,
    provider: model.providerId || model.meta?.providerId || "",
    kind: model.type === "local" ? "local" : "cloud",
    elapsedMs: result.latencyMs,
    path: "/chat",
  });
  providerHealth.noteDecision({
    modelId: model.id,
    why: noted.nextStep || noted.category,
    outcome: noted.category,
    latencyMs: result.latencyMs,
  });
  // OpenRouter's free-model daily cap belongs to the account, not to one
  // model: the others on it would fail the same way, so they rest too and the
  // turn goes to another provider at once instead of trying each in turn.
  if (noted.category === "daily_limit" && /free-models-per-day/i.test(String(result.error))) {
    for (const sibling of candidates) {
      if (
        sibling.id !== model.id &&
        sibling.providerId === model.providerId &&
        sibling.access === "free"
      ) {
        providerHealth.noteFailure(sibling.id, {
          message: result.error,
          modelId: sibling.id,
          provider: sibling.providerId || "",
          kind: "cloud",
          path: "/chat",
        });
      }
    }
  }
  if (noted.delist) {
    model.status = "unavailable";
    if (model.meta) model.meta.loaded = false;
    routableCache = {
      ...routableCache,
      models: (routableCache.models || []).map((row) =>
        row.id === model.id
          ? { ...row, status: "unavailable", meta: { ...(row.meta || {}), loaded: false } }
          : row,
      ),
    };
  }
  persistRouterHealth();
  const failed = modelAccess.applyProbe(model.accessRecord || model.meta?.accessRecord, {
    ok: false,
    status: Number(noted.status || /http (\d{3})/i.exec(String(result.error || ""))?.[1] || 0),
    error: result.error,
    headers: {},
  });
  if (model.meta) model.meta.accessRecord = failed;
  if (model.options) model.options.accessRecord = failed;
  model.accessRecord = failed;
  failures.push({
    modelId: model.id,
    label: model.label,
    display: model.displayName || model.label,
    category: noted.category,
    nextStep: noted.nextStep,
    facts: noted.facts || null,
  });
  const removed = require("./provider-federation.cjs").noteRemovedId(
    noted.category,
    model.meta?.modelName || model.id,
  );
  if (removed.line) log(`chat ${requestId}: ${removed.line}`);
  log(
    `chat ${requestId}: ${model.id} failed (${noted.category}) — cooldown ${Math.round(
      noted.cooldownMs / 1000,
    )}s`,
  );
  send("models:health-changed", {
    modelId: model.id,
    status: noted.category,
    cooldownUntil: noted.cooldownUntil,
    kind: modelRouter.lifecycleKindFromHealth(noted.category),
  });
  return noted;
}

/** Record one answered leg: health, the access record the answer verified, and the log line. Shared by every route shape. */
function noteChatLegSuccess({ requestId, model, result, surface = null }) {
  providerHealth.noteSuccess(model.id, result.latencyMs);
  // The plain walk measures first words here (the route executor measures its own legs): without it a spoken turn's
  // usual path never taught the router which lane is fast.
  if (surface && Number.isFinite(result.ttftMs)) {
    const words = Number(result.usage?.completionTokens) || 0;
    const seconds = (Number(result.latencyMs) - result.ttftMs) / 1000;
    providerHealth.noteTtft(
      model.id,
      surface,
      result.ttftMs,
      words >= 8 && seconds > 0.2 ? words / seconds : null,
    );
  }
  const loadedTag = ollamaTagOfRow(model);
  if (loadedTag) swapMemory.loaded(loadedTag);
  providerHealth.noteDecision({
    modelId: model.id,
    why: "answered",
    outcome: "ok",
    latencyMs: result.latencyMs,
  });
  persistRouterHealth();
  const verified = modelAccess.applyProbe(model.accessRecord || model.meta?.accessRecord, {
    ok: true,
    response: result.text || "ok",
    status: 200,
    headers: {},
  });
  if (model.meta) model.meta.accessRecord = verified;
  if (model.options) model.options.accessRecord = verified;
  model.accessRecord = verified;
  log(`chat ${requestId}: answered by ${model.id} in ${result.latencyMs}ms`);
  send("models:health-changed", {
    modelId: model.id,
    status: "available",
    kind: "MODEL_VERIFIED",
  });
}

/**
 * Progressive answering (electron/model-prewarm.cjs chooseProgressive): when the model the route chose is not loaded and
 * a faster local model is, a quick typed turn or a spoken one starts on the loaded model instead of waiting for the cold
 * load, and a model the owner picked by hand is never replaced. A hard task keeps its model. When the turn does wait for
 * a load the window gets `chat:model-loading` and says so. Never throws.
 */
function settleColdStart({ candidates, request, task, wanted, prompt }) {
  try {
    const first = candidates[0];
    const tag = first?.meta?.providerId === "ollama" ? first.meta.modelName : null;
    if (!tag || residentModelTag(tag)) return candidates;
    const loaded = candidates.filter(
      (m) =>
        m !== first &&
        m.type === "local" &&
        m.meta?.providerId === "ollama" &&
        residentModelTag(m.meta.modelName),
    );
    const manual = wanted.length > 0 || routeChoice(request?.routingSurface).ids.length > 0;
    const hard =
      ["coding", "reasoning", "research", "vision", "tools"].includes(String(task)) ||
      String(prompt || "").length > 1500;
    const voice = request?.routingSurface === "voice";
    // On a PC that holds one model at a time a live voice session keeps its brain: it answers the typed turns too, also a
    // hard one, because loading the bigger model would leave him talking to nobody. A model he picked himself still loads.
    if (!voice && !manual && voiceHoldsTheMemory()) {
      const speaker = candidates.find((m) =>
        modelRouter.isTaggedAs(m.meta.modelName, voiceBrainTag() || ""),
      );
      if (speaker) return [speaker, ...candidates.filter((m) => m !== speaker)];
    }
    const choice = require("./model-prewarm.cjs").chooseProgressive({
      selected: {
        id: first.id,
        resident: false,
        coldLoadMs: coldLoadStats.median(tag),
        role: "best",
      },
      resident: loaded.map((m) => ({ id: m.id, role: "fast" })),
      mode: manual ? "manual" : "auto",
      hard,
      voice,
      coldLoadMsOfResident: coldLoadStats.median(loaded[0]?.meta?.modelName),
    });
    // The loaded model answers now and the right one loads behind it (warmAfterSwap). Twice in a row at most for typed
    // turns: after that the turn waits for the load, or the better model would never be used. A spoken turn never waits.
    if (
      choice.model &&
      choice.model !== first.id &&
      (voice || (!hard && swapMemory.allowed(tag)))
    ) {
      const swap = candidates.find((m) => m.id === choice.model);
      if (swap) {
        if (request?.draft !== true) swapMemory.swapped(tag, voice ? "fast" : "best");
        return [swap, ...candidates.filter((m) => m !== swap)];
      }
    }
    if (choice.loading) {
      send("chat:model-loading", {
        requestId: request.requestId,
        ...choice.loading,
        model: first.displayName || first.label || tag,
      });
    }
  } catch {
    /* the route's own order stands */
  }
  return candidates;
}

/** The shapes that run more than one model, or a model and its escalation, and so need the route executor. */
const EXECUTOR_SHAPES = new Set(["cascade-up", "cascade-down", "hedge", "race", "ensemble"]);

/** The route record the window shows beside the answer when only the one-after-another walk ran. */
function walkRoute({ shape = "fallback", routingOptions, model, failures, result, offline }) {
  const legs = [
    ...failures.map((f) => ({
      modelId: f.modelId,
      label: f.display || f.label,
      role: "answer",
      outcome: "failed",
      ttftMs: null,
    })),
    {
      modelId: model.id,
      label: model.displayName || model.label || model.id,
      role: "answer",
      outcome: "won",
      ttftMs: Number.isFinite(result?.ttftMs) ? result.ttftMs : null,
    },
  ];
  return modelRouter.publicRoute({
    shape,
    lane: routingOptions?.lane || null,
    legs,
    offline,
    latencyMs: result?.latencyMs,
  });
}

/**
 * The plan for one turn: which shape and which legs (electron/model-router.cjs executionPlan). The candidates already
 * passed both firewalls; the plan only removes legs, and removes every cloud leg for a SENSITIVE or private turn, an
 * offline PC and local-only mode, in every shape. Never throws: a plan that cannot be built means the plain walk.
 */
function planChatRoute({ request, prompt, candidates, wanted, routeMode, routingOptions, task }) {
  try {
    const ownerText = privacyFirewall.turnOwnerText(request);
    const sensitive =
      privacyFirewall.classify(privacyFirewall.egressContent(prompt, ownerText)).level ===
      "sensitive";
    const settings = readSettings();
    const allowlist = modelRouter.normaliseAllowlist(settings.modelAllowlist);
    const billing = billingState();
    const unlocked = billingPolicy.paidUnlocked(billing);
    const legacyPaid =
      allowlist == null && unlocked.allowed === true && billing.autoPaidUsage === true;
    return modelRouter.executionPlan({
      models: candidates,
      mode: routeMode,
      strategy: routingOptions.strategy,
      surface: request.routingSurface === "voice" ? "voice" : "chat",
      task,
      lane: routingOptions.lane,
      sensitive,
      offline: netStatus.isOffline(),
      requirements: routingOptions.requirements,
      qualityTarget: routingOptions.qualityTarget,
      cloudFirst: request.cloudFirst === true || settings.modelCloudFirst === true,
      pinned: wanted,
      taskShapes: settings.modelTaskShapes,
      isResident: (model) =>
        model?.meta?.providerId === "ollama" && model?.meta?.modelName
          ? residentModelTag(model.meta.modelName)
          : model?.meta?.resident === true || residentInRunner(model),
      health: providerHealth,
      hardware: routingHardwareFacts(),
      paid: {
        policy: effectiveUsagePolicy(),
        costPolicy: routingOptions.costPolicy,
        paidEnabled: allowlist ? allowlist.paidEnabled === true : legacyPaid,
        firewallAllowsPaid: unlocked.allowed === true,
        budgetAllows: modelBudget().allows,
      },
    });
  } catch (error) {
    log(`route plan failed (${error?.message || error}); the models are tried one after another`);
    return null;
  }
}

/**
 * Run a planned turn (a hedge, race, cascade or ensemble) through the route executor (electron/route-executor.cjs).
 * Every leg is one `streamOnce`, so the privacy gate, the billing gate, the load lease and the stall watchdog apply to
 * each leg exactly as to a single turn, and every leg has its own request id so a loser is closed alone. The failure
 * and success bookkeeping is the same as the walk's. Resolves `{ done: true }` when the window was already answered
 * (an answer, a Stop, an error) and `{ done: false, failures, candidates }` when no model could answer.
 */
async function runPlannedChat(ctx) {
  const { request, requestId, prompt, task, routeMode, routingOptions, wanted, hardwareOffload } =
    ctx;
  const ownerPicked = (model) =>
    wanted.includes(model?.id) || wanted.includes(model?.meta?.modelName);
  const failures = ctx.failures;
  let candidates = ctx.candidates;
  let plan = ctx.plan;
  let kernelHealTried = false;
  for (let pass = 0; pass < 2; pass += 1) {
    failures.length = 0;
    log(`chat ${requestId}: route ${plan.shape}: ${plan.reason}`);
    const result = await modelRouter.executeRoute({
      plan,
      requestId,
      health: providerHealth,
      halted: () => Boolean(governor?.status?.().halted),
      cancelLeg: (legId) => stopChat(legId),
      budgetAllows: () => modelBudget().allows !== false,
      isResident: (model) =>
        model?.meta?.providerId === "ollama" && model?.meta?.modelName
          ? residentModelTag(model.meta.modelName)
          : false,
      waitForLane: () => new Promise((resolve) => setTimeout(resolve, 400)),
      emit: (event) => {
        if (event.type === "tool") {
          send("chat:tool", { requestId, modelId: event.modelId, name: event.name });
        } else if (event.type === "proposal") {
          send("chat:tool-proposal", {
            requestId,
            modelId: event.modelId,
            proposal: event.proposal,
          });
        } else {
          send("chat:delta", {
            requestId,
            modelId: event.modelId,
            text: event.text,
            ...(event.replace ? { replace: true } : {}),
          });
        }
      },
      runLeg: async ({ model, legId, sink, collect }) => {
        // A call to a cloud model is interactive traffic: bulk downloads are paced while it streams.
        const chatNet = model.type === "local" ? null : governor?.netBegin("chat");
        try {
          return await streamOnce({
            requestId: legId,
            request,
            prompt,
            model,
            explicitPaid: ownerPicked(model),
            hardwareOffload,
            collect,
            sink,
          });
        } finally {
          chatNet?.end();
        }
      },
      onSuccess: ({ leg, result: leg_result }) =>
        noteChatLegSuccess({ requestId, model: leg.model, result: leg_result }),
      onFailure: async ({ leg, result: leg_result, midStream }) => {
        const model = leg.model;
        if (
          leg_result.code === "IPC_BUDGET" ||
          /ipc budget expired/i.test(String(leg_result.error || ""))
        ) {
          return {
            action: "abort",
            error: String(leg_result.error || "ipc budget expired"),
            code: "IPC_BUDGET",
          };
        }
        const noted = noteChatLegFailure({
          requestId,
          model,
          result: leg_result,
          candidates,
          failures,
        });
        if (midStream || leg_result.received) {
          const streamPlan = modelRouter.midStreamFallback(noted.category);
          if (!streamPlan.resume) {
            return {
              action: "abort",
              error: `${model.label} stopped mid-answer.`,
              code: "MID_STREAM",
            };
          }
        }
        const blip = modelRouter.blipRetry({
          category: noted.category,
          status: noted.status,
          online: !netStatus.isOffline() && (await netStatus.check(true)).online !== false,
          alreadyRetried: model.blipRetried === true,
          received: Boolean(leg_result.received),
        });
        if (blip.retry) {
          model.blipRetried = true;
          log(
            `chat ${requestId}: ${model.id} dropped (${noted.category}), one retry in ${blip.waitMs}ms`,
          );
          return { action: "retry", waitMs: blip.waitMs };
        }
        if (
          noted.category === "timeout" &&
          modelRouter.timeoutRetry({
            firstDeltaMiss: leg_result.firstDeltaMiss === true,
            alreadyRetried: model.timeoutRetried === true,
          }).retrySmaller
        ) {
          model.timeoutRetried = true;
          request.maxTokens = modelRouter.smallerReplyCap(request.maxTokens);
          return { action: "retry", waitMs: 0 };
        }
        if (noted.category === "kernel_down" && !kernelHealTried) {
          kernelHealTried = true;
          log(`chat ${requestId}: restarting the local AI service once`);
          try {
            await restartKernelAndResync({ reason: "chat" });
          } catch (error) {
            log(`chat ${requestId}: kernel restart failed: ${error && error.message}`);
          }
          return { action: "retry", waitMs: 0 };
        }
        // Too long for this model's window: one retry of the same model, compacted, before any other model.
        const squeeze = modelRouter.compactRetry({
          category: noted.category,
          compacted: model.compactTried === true,
          history: request.history,
          error: leg_result.error,
        });
        if (squeeze.retry) {
          model.compactTried = true;
          if (request.compacted !== true) request.fullHistory = request.history;
          request.compacted = true;
          request.history = squeeze.history;
          log(`chat ${requestId}: ${model.id} said the turn is too long, one compacted retry`);
          return { action: "retry", waitMs: 0 };
        }
        if (noted.category === "context_overflow") model.compactTried = true;
        if (
          !modelRouter.fallbackAdvances(noted.category, { compacted: model.compactTried === true })
        ) {
          return { action: "abort", error: String(leg_result.error || "request failed") };
        }
        // The next model gets the whole turn again: only the model that refused it was squeezed.
        modelRouter.restoreCompacted(request);
        return { action: "next" };
      },
    });
    if (result.cancelled || result.halted) {
      lastChatRoute = result.route || null;
      send("chat:done", { requestId, cancelled: true });
      return { done: true };
    }
    if (result.ok) {
      lastChatRoute = result.route || null;
      const answeredBy = modelRouter.formatAnsweredBy({
        winner: servedNow(result.model),
        failures,
        auto: wanted.length === 0 && routeChoice(request.routingSurface).ids.length === 0,
      });
      log(
        `chat ${requestId}: trace ${JSON.stringify(
          modelRouter.modelExecutionTrace({
            task,
            mode: routeMode,
            candidates: candidates.map((row) => row.id),
            rejected: failures.map((row) => ({ id: row.modelId, reason: row.category })),
            selected: result.modelId,
            planType: plan.shape,
            startedAt: ctx.chatStarted,
            endedAt: Date.now(),
            ttftMs: result.ttftMs ?? result.latencyMs,
            fallbacks: failures.length,
            validation: "passed",
          }),
        )}`,
      );
      send("chat:done", {
        requestId,
        modelId: result.modelId,
        answeredBy,
        route: result.route,
      });
      return { done: true };
    }
    if (result.code === "IPC_BUDGET" || result.code === "MID_STREAM") {
      send("chat:error", { requestId, error: String(result.error || "the answer stopped") });
      return { done: true };
    }
    const rotated =
      !candidates.length ||
      failures.every((f) => f.category === "model_unavailable" || f.category === "unknown");
    if (pass === 0 && rotated) {
      log(`chat ${requestId}: refreshing the live model catalogue before giving up`);
      await refreshRoutable(true, "after-failure");
      await syncKernelModels();
      candidates = await resolveChatModels(wanted, task, ctx.requestedMode, routingOptions);
      ctx.candidates = candidates;
      plan = planChatRoute({ ...ctx, candidates });
      if (plan && plan.legs.length) continue;
    }
    break;
  }
  return { done: false, failures, candidates };
}

/** Nothing could answer: the plain reason (what was checked, what failed, what to do), once, to the window. */
function reportNoModel({
  requestId,
  task,
  routeMode,
  policy,
  wanted,
  selectedProviderIds,
  candidates,
  failures,
  routingOptions,
  chatStarted,
}) {
  const checked = candidates.length
    ? [
        ...new Set(
          candidates.map((m) => (m.type === "local" ? "Local models" : "Connected cloud models")),
        ),
      ]
    : ["Local models", "Connected free cloud models"];
  const preferred = wanted.length ? wanted : routeChoice(routingOptions.surface).ids;
  const unlocked = billingPolicy.paidUnlocked(billingState()).allowed;
  const detail = modelRouter.explainUnavailable({
    mode: routeMode,
    policy,
    preferred,
    providers: selectedProviderIds,
    unlocked,
    checked,
    failures: failures.length
      ? failures
      : providerHealth
          .snapshot()
          .filter((entry) => entry.coolingDown)
          .map((entry) => ({ modelId: entry.modelId, category: entry.category })),
    offline: netStatus.isOffline(),
  });
  log(`chat ${requestId}: no model could answer (policy=${policy})`);
  log(
    `chat ${requestId}: trace ${JSON.stringify(
      modelRouter.modelExecutionTrace({
        task,
        mode: routeMode,
        candidates: candidates.map((row) => row.id),
        rejected: failures.map((row) => ({ id: row.modelId, reason: row.category })),
        planType: routingOptions.strategy || "auto",
        startedAt: chatStarted,
        endedAt: Date.now(),
        fallbacks: failures.length,
        category: failures[failures.length - 1]?.category || null,
        validation: "failed",
      }),
    )}`,
  );
  const reason = modelRouter.blockedSummary({
    detail,
    failures,
    offline: netStatus.isOffline(),
    checked,
  });
  send("chat:error", { requestId, error: honestHandoff(detail, reason) });
}

/**
 * Main-process chat broker.
 *
 * Resolves the eligible models (free first, paid blocked unless the owner
 * allowed it, cooling-down models skipped), then tries them one at a time.
 * A 429/quota failure is never shown as a chat failure while another eligible
 * model can still answer.
 */
/** The route record of the last chat turn (governor:status shows it; no prompt, no key). */
let lastChatRoute = null;
/** When the last chat turn started (the chat-focus prewarm waits for a quiet spell after it). */
let lastChatTurnAt = 0;

const chatsInFlight = new Set();

async function startChat(request) {
  const requestId = request?.requestId;
  const prompt = typeof request?.prompt === "string" ? request.prompt.trim() : "";
  if (!requestId || !prompt) {
    send("chat:error", { requestId, error: "Enter a message before sending." });
    return;
  }

  chatAborts.forget(requestId);
  // The update gate counts a turn from here, not only once its socket is open (waiting for the service, syncing and
  // choosing models all happen before that).
  chatsInFlight.add(requestId);
  try {
    await startChatTurn(request, requestId, prompt);
  } finally {
    chatsInFlight.delete(requestId);
    chatAborts.forget(requestId);
    warmAfterSwap();
    voiceBrainBack();
  }
}

/** The models a loaded one stood in for (electron/model-prewarm.cjs createSwapMemory). */
const swapMemory = require("./model-prewarm.cjs").createSwapMemory();

/** The answer has ended: the model it should have come from loads now, unless a live voice session needs the card. */
function warmAfterSwap() {
  if (chatsInFlight.size) return;
  const next = swapMemory.take();
  if (!next || !modelPrewarm) return;
  if (voiceHoldsTheMemory() && !modelRouter.isTaggedAs(next.tag, voiceBrainTag() || "")) return;
  modelPrewarm.request({ trigger: "after-swap", tag: next.tag, role: next.role });
}

/**
 * A model he picked himself for a typed turn took the place of the voice brain on a PC that holds one at a time. While
 * the talk goes on the brain comes back as soon as that answer has ended, so his next sentence does not wait for a load.
 */
function voiceBrainBack() {
  if (chatsInFlight.size || !voiceHoldsTheMemory()) return;
  const brain = voiceBrainTag();
  if (!brain || !modelsApi.mainRunnerServes(brain) || !mainRunner.service.isRunning()) return;
  const held = mainRunner.service.residents();
  if (!held.length || held.some((m) => modelRouter.isTaggedAs(m.id, brain))) return;
  void loadLeases
    .runLoad("prefetch", () => warmAndPrime(brain), {
      cancel: () => modelsApi.ollamaUnload(brain),
      label: `${brain} warm`,
    })
    .catch(() => undefined);
}

async function startChatTurn(request, requestId, prompt) {
  const WebSocketImpl = getWebSocket();
  if (!WebSocketImpl) {
    send("chat:error", {
      requestId,
      error:
        "This build has no WebSocket client available, so chat cannot reach the local AI service.",
    });
    return;
  }

  if (!kernelReady) {
    // A kernel start may already be in flight; wait for it instead of racing it.
    if (!kernel && !kernelStartPromise && kernelFailure) {
      send("chat:error", { requestId, error: kernelFailure });
      return;
    }
    const ready = await (kernelStartPromise || waitForKernel(8000));
    // Stop already ended this turn in the window; it must not start late.
    if (chatAborts.isAborted(requestId)) return;
    if (!ready) {
      send("chat:error", {
        requestId,
        error:
          kernelFailure ||
          "FRIDAY's local AI service is unavailable. Check Logs for the Python kernel error.",
      });
      return;
    }
  }

  // Auto mode: make sure the kernel knows every model this machine can reach,
  // then compute the ordered, policy-approved candidate list.
  await syncKernelModels();
  if (chatAborts.isAborted(requestId)) return;
  const task = typeof request.task === "string" ? request.task : "chat";
  const chatStarted = Date.now();
  const policy = modelUsagePolicy();
  const wanted = Array.isArray(request.modelIds) ? request.modelIds.filter(Boolean) : [];
  const contract =
    request.routingContract && typeof request.routingContract === "object"
      ? modelRouter.createRoutingContract(request.routingContract)
      : null;
  // The chat picker can override the stored routing mode for this turn.
  // The shared routing contract is authoritative when the caller sent one.
  const requestedMode =
    typeof request.routeMode === "string"
      ? request.routeMode
      : contract
        ? contract.routeMode
        : null;
  const routeMode = requestedMode || routeChoice(request.routingSurface).mode;
  request.routeMode = routeMode;
  if (request.routingSurface === "voice" && request.lane !== "quick" && request.draft !== true)
    noteSpokenPrompt(request.system);
  const requirements =
    (request.requirements && typeof request.requirements === "object" && request.requirements) ||
    contract?.requirements ||
    {};
  const selectedProviderIds = Array.isArray(request.selectedProviderIds)
    ? request.selectedProviderIds
    : contract?.selectedProviderIds || [];
  // This request's own placement hints: filled by the plan that resolves the models, read by the stream below.
  const hardwareOffload = new Map();
  const routingOptions = {
    hardwareOffload,
    requirements,
    selectedProviderIds,
    costPolicy: request.costPolicy || contract?.costPolicy,
    qualityTarget: request.qualityTarget || contract?.qualityTarget || modelQualityTarget(),
    strategy:
      request.strategy || contract?.strategy || routeChoice(request.routingSurface).strategy,
    ...(request.routingSurface === "voice" || request.routingSurface === "chat"
      ? { surface: request.routingSurface }
      : {}),
    ...(request.lane === "quick" || request.lane === "full" ? { lane: request.lane } : {}),
  };
  let candidates = await resolveChatModels(wanted, task, requestedMode, routingOptions);
  if (chatAborts.isAborted(requestId)) return;
  lastChatTurnAt = Date.now();
  lastChatRoute = null;
  candidates = settleColdStart({ candidates, request, task, wanted, prompt });

  // Only the exact model the OWNER named for this turn counts as an explicit
  // paid choice; a fallback candidate the router picked never does.
  const ownerPicked = (model) =>
    wanted.includes(model?.id) || wanted.includes(model?.meta?.modelName);
  let failures = [];
  let kernelHealTried = false;

  // The plan says HOW the turn is answered. A hedge, race, cascade or ensemble runs through the route executor; the
  // default shapes (single, fallback) keep the one-after-another walk below, exactly as before.
  let routeShape = "fallback";
  let walkCandidates = true;
  const plan = candidates.length
    ? planChatRoute({ request, prompt, candidates, wanted, routeMode, routingOptions, task })
    : null;
  if (plan) {
    routeShape = plan.shape;
    if (EXECUTOR_SHAPES.has(plan.shape) && plan.legs.length >= 2) {
      const planned = await runPlannedChat({
        request,
        requestId,
        prompt,
        task,
        routeMode,
        requestedMode,
        routingOptions,
        wanted,
        hardwareOffload,
        failures,
        candidates,
        plan,
        chatStarted,
      });
      if (planned.done) return;
      candidates = planned.candidates;
      walkCandidates = false;
    }
  }

  // Two passes at most: free-tier catalogues (OpenRouter especially) rotate
  // their available models often, so a stale list is re-fetched live once
  // before FRIDAY gives up.
  for (let pass = 0; pass < (walkCandidates ? 2 : 0); pass += 1) {
    failures = [];
    let index = 0;
    while (index < candidates.length) {
      const model = candidates[index];
      // A model that rested during this very turn (an account-wide limit hit
      // through a sibling) is not asked again; the next provider answers.
      if (index > 0 && providerHealth.isCoolingDown(model.id)) {
        index += 1;
        continue;
      }
      log(
        `chat ${requestId}: trying ${model.id} (${model.type}/${model.access}, score-ordered, policy=${policy})`,
      );
      // A call to a cloud model is interactive traffic: bulk downloads are paced while it streams.
      const chatNet = model.type === "local" ? null : governor?.netBegin("chat");
      let result;
      try {
        result = await streamOnce({
          requestId,
          request,
          prompt,
          model,
          explicitPaid: ownerPicked(model),
          hardwareOffload,
        });
      } finally {
        chatNet?.end();
      }
      if (result.cancelled) {
        send("chat:done", { requestId, cancelled: true });
        return;
      }
      if (result.ok) {
        noteChatLegSuccess({
          requestId,
          model,
          result,
          surface: request.routingSurface === "voice" ? "voice" : "chat",
        });
        const answeredBy = modelRouter.formatAnsweredBy({
          winner: servedNow(model),
          failures,
          auto: wanted.length === 0 && routeChoice(request.routingSurface).ids.length === 0,
        });
        log(
          `chat ${requestId}: trace ${JSON.stringify(
            modelRouter.modelExecutionTrace({
              task,
              mode: routeMode,
              candidates: candidates.map((row) => row.id),
              rejected: failures.map((row) => ({ id: row.modelId, reason: row.category })),
              selected: model.id,
              planType: routingOptions.strategy || "auto",
              startedAt: chatStarted,
              endedAt: Date.now(),
              ttftMs: result.ttftMs ?? result.latencyMs,
              fallbacks: failures.length,
              validation: "passed",
            }),
          )}`,
        );
        const route = walkRoute({
          shape: routeShape,
          routingOptions,
          model,
          failures,
          result,
          offline: netStatus.isOffline(),
        });
        lastChatRoute = route;
        send("chat:done", { requestId, modelId: model.id, answeredBy, route });
        return;
      }
      // The governor held this model back for lack of memory: nothing is wrong with the model, so it is not marked
      // unhealthy; the turn goes on to the next candidate (the owner already has the one-line reason).
      if (result.resourceRefused) {
        log(`chat ${requestId}: ${model.id} skipped for now (${result.error})`);
        index += 1;
        continue;
      }
      if (result.code === "IPC_BUDGET" || /ipc budget expired/i.test(String(result.error || ""))) {
        send("chat:error", {
          requestId,
          error: String(result.error || "ipc budget expired"),
        });
        return;
      }
      const noted = noteChatLegFailure({ requestId, model, result, candidates, failures });
      if (result.received) {
        const streamPlan = modelRouter.midStreamFallback(noted.category);
        if (!streamPlan.resume) {
          send("chat:error", { requestId, error: `${model.label} stopped mid-answer.` });
          return;
        }
        send("chat:delta", { requestId, modelId: model.id, text: "", replace: true });
      }
      {
        const blip = modelRouter.blipRetry({
          category: noted.category,
          status: noted.status,
          online: !netStatus.isOffline() && (await netStatus.check(true)).online !== false,
          alreadyRetried: model.blipRetried === true,
          received: Boolean(result.received),
        });
        if (blip.retry) {
          model.blipRetried = true;
          log(
            `chat ${requestId}: ${model.id} dropped (${noted.category}) — one retry in ${blip.waitMs}ms`,
          );
          await new Promise((resolve) => setTimeout(resolve, blip.waitMs));
          continue;
        }
      }
      if (
        noted.category === "timeout" &&
        modelRouter.timeoutRetry({
          firstDeltaMiss: result.firstDeltaMiss === true,
          alreadyRetried: model.timeoutRetried === true,
        }).retrySmaller
      ) {
        model.timeoutRetried = true;
        // The kernel gets this cap with the retry (chat.stream `maxTokens`), so the reply really is shorter.
        request.maxTokens = modelRouter.smallerReplyCap(request.maxTokens);
        continue;
      }
      if (result.firstDeltaMiss) {
        log(`chat ${requestId}: ${model.id} was too slow to start speaking, trying the next model`);
      }
      if (noted.category === "kernel_down" && !kernelHealTried) {
        kernelHealTried = true;
        log(`chat ${requestId}: restarting the local AI service once`);
        try {
          await restartKernelAndResync({ reason: "chat" });
        } catch (error) {
          log(`chat ${requestId}: kernel restart failed — ${error && error.message}`);
        }
        continue;
      }
      {
        // Too long for this model's window: one retry of the same model, compacted, before any other model.
        const squeeze = modelRouter.compactRetry({
          category: noted.category,
          compacted: model.compactTried === true,
          history: request.history,
          error: result.error,
        });
        if (squeeze.retry) {
          model.compactTried = true;
          if (request.compacted !== true) request.fullHistory = request.history;
          request.compacted = true;
          request.history = squeeze.history;
          log(`chat ${requestId}: ${model.id} said the turn is too long, one compacted retry`);
          continue;
        }
      }
      if (noted.category === "context_overflow") model.compactTried = true;
      const compacted = model.compactTried === true;
      if (!modelRouter.fallbackAdvances(noted.category, { compacted })) {
        log(`chat ${requestId}: ${noted.category} stays on this request`);
        break;
      }
      // The next model gets the whole turn again: only the model that refused it was squeezed.
      modelRouter.restoreCompacted(request);
      const rest = modelRouter.orderFallbacks(candidates.slice(index), model, noted.category, {
        compacted,
      });
      candidates = candidates.slice(0, index + 1).concat(rest);
      index += 1;
    }

    const rotated =
      !candidates.length ||
      failures.every((f) => f.category === "model_unavailable" || f.category === "unknown");
    if (pass === 0 && rotated) {
      log(`chat ${requestId}: refreshing the live model catalogue before giving up`);
      const fresh = await refreshRoutable(true, "after-failure");
      await syncKernelModels();
      candidates = await resolveChatModels(wanted, task, requestedMode, routingOptions);
      log(
        `chat ${requestId}: catalogue refreshed — ${fresh.models.length} routable, ${candidates.length} eligible`,
      );
      continue;
    }
    break;
  }

  reportNoModel({
    requestId,
    task,
    routeMode,
    policy,
    wanted,
    selectedProviderIds,
    candidates,
    failures,
    routingOptions,
    chatStarted,
  });
}

/**
 * Multi-model collaboration (rare, deliberate, never the default path).
 *
 * The Brain asks for this when its own capability matrix says the task is
 * genuinely hard, or when the owner explicitly asks for a second opinion. It
 * reuses `selectParallel()` for the candidate set and `streamOnce()` for every
 * call, so each model still passes the SAME privacy (data-egress) confirmation
 * and billing/free-vs-paid firewall, once per model actually used.
 */
async function runParallelChat(request = {}) {
  const prompt = typeof request.prompt === "string" ? request.prompt.trim() : "";
  if (!prompt) return { ok: false, error: "Enter a message before sending.", results: [] };

  if (!kernelReady) {
    const ready = await (kernelStartPromise || waitForKernel(8000));
    if (!ready) {
      return {
        ok: false,
        error: kernelFailure || "FRIDAY's local AI service is unavailable.",
        results: [],
      };
    }
  }
  await syncKernelModels();
  if (chatAborts.isAborted(request.requestId)) return { ok: false, cancelled: true, results: [] };

  const { models } = await refreshRoutable();
  if (!models.length) return { ok: false, error: "No routable model is configured.", results: [] };

  const choice = routeChoice(request.routingSurface);
  const wanted = Array.isArray(request.modelIds) ? request.modelIds.filter(Boolean) : choice.ids;
  const explicitPaid = wanted.some((id) => {
    const spec = models.find((m) => m.id === id || m.meta?.modelName === id);
    return spec ? modelRouter.classifyAccess(spec) === "paid" : false;
  });
  const network = await checkNetwork();
  const count = Math.max(2, Math.min(Number(request.count) || 2, 3));
  // Owner-selected route mode stays authoritative. Multi-model fan-out is
  // parallel execution of the selected pool, not a silent switch to "multi"
  // that would reopen cloud/local boundaries.
  const routeMode = request.routeMode || choice.mode;
  const policy = effectiveUsagePolicy({ explicitPaid });
  const qualityTarget = request.qualityTarget || modelQualityTarget();
  const requirements =
    request.requirements && typeof request.requirements === "object" ? request.requirements : {};
  await modelsApi.lazyVerifyForRoute(models, {
    task: typeof request.task === "string" ? request.task : "chat",
    preferred: wanted,
    policy,
    mode: routeMode,
    exclusive: wanted.length > 0,
    offline: !network.online,
    health: providerHealth,
    limit: count,
    requirements,
    qualityTarget,
  });
  await syncKernelModels();
  const candidates = modelRouter.selectParallel(models, {
    task: typeof request.task === "string" ? request.task : "chat",
    preferred: wanted,
    policy,
    mode: routeMode,
    exclusive: wanted.length > 0,
    offline: !network.online,
    health: providerHealth,
    count,
    requirements,
    qualityTarget,
    strategy: request.strategy || choice.strategy,
  });

  if (candidates.length < 2) {
    const unlocked = billingPolicy.paidUnlocked(billingState()).allowed;
    const combo = modelRouter.explainUnavailable({
      mode: routeMode,
      policy,
      preferred: wanted,
      unlocked,
    });
    return {
      ok: false,
      error:
        candidates.length === 0
          ? combo
          : "Only one model is eligible right now, so I can't compare two independent answers. Connect another model (or start a local one) and ask again.",
      results: [],
      reason: request.reason || null,
    };
  }

  const baseId = request.requestId || `multi-${Date.now()}`;
  const storedStrategy = modelRouter.normaliseStrategy(request.strategy || choice.strategy);
  const strategy = storedStrategy === "auto" ? "parallel" : storedStrategy;
  const steps = modelRouter.assignSteps(candidates, strategy);
  log(
    `parallel chat ${baseId}: ${strategy} — ${steps
      .map((step) => `${step.role}:${step.modelEndpointId}`)
      .join(", ")}`,
  );
  const ownerPicked = (model) =>
    wanted.includes(model?.id) || wanted.includes(model?.meta?.modelName);

  async function runRole(model, index, promptText, role) {
    const result = await streamOnce({
      requestId: `${baseId}-${index}`,
      request,
      prompt: promptText,
      model,
      explicitPaid: ownerPicked(model),
      collect: true,
    });
    if (result.ok) providerHealth.noteSuccess(model.id, result.latencyMs);
    else if (!result.cancelled && !result.resourceRefused) {
      providerHealth.noteFailure(model.id, result.error);
    }
    persistRouterHealth();
    return {
      modelId: model.id,
      label: model.label || model.id,
      access: modelRouter.classifyAccess(model),
      type: model.type || null,
      role,
      ok: Boolean(result.ok && String(result.text || "").trim()),
      text: String(result.text || "").trim(),
      ms: result.latencyMs ?? 0,
      error: result.ok ? null : result.error || null,
    };
  }

  let results;
  if (strategy === "parallel" || strategy === "race") {
    // Cloud models start together; local models queue one by one when they do not fit memory together.
    const lanes = modelRouter.fanoutLanes(candidates, routingHardwareFacts());
    if (lanes.sequential.length)
      log(`parallel chat ${baseId}: local models one at a time (${lanes.fanout.reason})`);
    const role = strategy === "race" ? "racer" : "peer";
    const rows = new Array(candidates.length);
    await Promise.all([
      ...lanes.parallel.map(async (model) => {
        const index = candidates.indexOf(model);
        rows[index] = await runRole(model, index, prompt, role);
      }),
      (async () => {
        for (const model of lanes.sequential) {
          const index = candidates.indexOf(model);
          rows[index] = await runRole(model, index, prompt, role);
        }
      })(),
    ]);
    if (strategy === "race") {
      const first = rows.find((row) => row && row.ok);
      results = first ? [first, ...rows.filter((row) => row !== first)] : rows;
    } else {
      results = rows;
    }
  } else if (strategy === "candidate-judge") {
    const judgeStep = steps.find((step) => step.role === "judge");
    const peers = steps.filter((step) => step.role !== "judge");
    const drafts = await Promise.all(
      peers.map((step, index) => {
        const model = candidates.find((item) => item.id === step.modelEndpointId);
        return model ? runRole(model, index, prompt, step.role) : null;
      }),
    );
    const ready = drafts.filter(Boolean);
    const judge = candidates.find((item) => item.id === judgeStep?.modelEndpointId);
    if (judge) {
      const judged = await runRole(
        judge,
        ready.length,
        modelRouter.compileRoleTurn({
          strategy,
          role: "judge",
          prompt,
          drafts: ready.filter((row) => row.ok),
        }),
        "judge",
      );
      results = [...ready, judged];
    } else {
      results = ready;
    }
  } else {
    results = [];
    const drafts = [];
    for (let index = 0; index < steps.length; index += 1) {
      const step = steps[index];
      const model = candidates.find((item) => item.id === step.modelEndpointId);
      if (!model) continue;
      const row = await runRole(
        model,
        index,
        modelRouter.compileRoleTurn({ strategy, role: step.role, prompt, drafts }),
        step.role,
      );
      results.push(row);
      if (row.ok) drafts.push(row);
      if (strategy === "fallback" && row.ok) break;
      if (
        strategy === "cascade" &&
        row.ok &&
        step.role === "cheap" &&
        modelRouter.cascadeAccepts(row.text)
      ) {
        break;
      }
    }
  }

  const usable = results.filter((entry) => entry.ok);
  log(`parallel chat ${baseId}: ${usable.length}/${results.length} answered`);
  send("chat:parallel-done", {
    requestId: baseId,
    at: Date.now(),
    reason: request.reason || null,
    models: results.map(({ modelId, label, access, ok, ms }) => ({
      modelId,
      label,
      access,
      ok,
      ms,
    })),
  });
  return {
    ok: usable.length > 0,
    results,
    reason: request.reason || null,
    ...(usable.length ? {} : { error: results[0]?.error || "No model answered." }),
  };
}

/**
 * What the owner sees when nothing could answer. FRIDAY says plainly that this
 * particular request needs a model, what she can still do without one, and the
 * next step — never a bare failure block, and never a pretended answer.
 */
function honestHandoff(detail, reason) {
  return [
    reason || "No model is connected or running right now.",
    "",
    detail,
    "",
    "I can still do plenty without one: maths and conversions, date and time, anything already in my memory, and running your tools directly (open, close or focus an app, list open windows, check connected phones and Bluetooth devices).",
    "Want me to help you connect a model in Models, or start a local one with Ollama?",
  ].join("\n");
}

/**
 * Window placement obeys Windows rules: restore the last bounds when they are
 * still on a connected display, otherwise fall back to the primary work area.
 */
function readWindowState() {
  const saved = readSettings().windowState;
  const area = screen.getPrimaryDisplay().workArea;
  const fallback = {
    x: area.x,
    y: area.y,
    width: area.width,
    height: area.height,
    maximized: true,
  };
  if (!saved || typeof saved !== "object") return fallback;
  const { x, y, width, height } = saved;
  if ([x, y, width, height].some((n) => typeof n !== "number" || !Number.isFinite(n))) {
    return { ...fallback, maximized: saved.maximized !== false };
  }
  // Clamp onto the display that actually contains the saved position so the
  // window can never open off-screen after a monitor change.
  // The size is held between the smallest this display can show (1080x680 where it fits, less on a small screen) and
  // its work area, and moved so the whole window lies inside it.
  const fitted = appVisibility.fitBoundsToWorkArea(
    { x, y, width, height },
    screen.getDisplayMatching({ x, y, width, height }).workArea,
  );
  return { ...fitted, maximized: saved.maximized === true };
}

/** The window state last written, so a save that would write the same bytes writes nothing. */
let lastSavedWindowState = "";

function saveWindowState() {
  const target = liveWin();
  if (!target) return;
  try {
    const maximized = target.isMaximized();
    const bounds = target.isNormal() ? target.getBounds() : target.getNormalBounds();
    const next = {
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      maximized,
    };
    const key = JSON.stringify(next);
    if (key === lastSavedWindowState) return;
    const settings = readSettings();
    const stored = settings.windowState ? JSON.stringify(settings.windowState) : "";
    lastSavedWindowState = key;
    if (stored === key) return;
    writeSettingsAsync({ ...settings, windowState: { ...bounds, maximized } });
  } catch {
    /* window went away mid-save — nothing to persist */
  }
}

/** Push maximize/focus state to the renderer so the strip can stay in sync. */
function pushWindowState() {
  const target = liveWin();
  if (!target) return;
  send("window:state", {
    maximized: target.isMaximized(),
    minimized: target.isMinimized(),
    focused: target.isFocused(),
    fullScreen: target.isFullScreen(),
  });
}

let bootSelfTestFinished = false;
let bootSelfTestScheduled = false;
let bootSelfTestWatchdogArmed = false;

function finishBootSelfTest(code, line) {
  if (bootSelfTestFinished) return;
  bootSelfTestFinished = true;
  const text = String(line || "");
  emitBootSelfTestLine(text);
  try {
    log(text);
  } catch {
    /* the stdout line and boot-selftest.txt are the smoke signals */
  }
  // Closing the last window would otherwise leave with code 0 and hide a
  // failed probe. The explicit exit below is the smoke result.
  app.__fridayQuitting = true;
  // Leaving immediately tears the process down while the renderer is still
  // live; on Windows that teardown can fault and hide a successful boot.
  // Close the windows first, let the marker flush, then exit.
  try {
    for (const open of BrowserWindow.getAllWindows()) {
      if (!open.isDestroyed()) open.destroy();
    }
  } catch {
    /* teardown must never change the self-test result */
  }
  setTimeout(() => life.exitNow(code, "boot-selftest"), 400);
}

function armBootSelfTestWatchdog() {
  if (!process.env.FRIDAY_BOOT_SELFTEST || bootSelfTestWatchdogArmed) return;
  bootSelfTestWatchdogArmed = true;
  emitBootSelfTestLine("FRIDAY_BOOT_SELFTEST_BEGIN");
  setTimeout(() => {
    finishBootSelfTest(1, "FRIDAY_BOOT_SELFTEST_FAIL interface did not mount before the deadline");
  }, 70000);
}

const BOOT_SELFTEST_PROBE = `(() => {
  const root = document.querySelector('#root');
  if (!root || !root.childElementCount) return { mounted: false, reason: 'app root is empty' };
  const text = (document.body.innerText || '').trim();
  const painted = root.querySelectorAll('*').length;
  if (painted < 5 || text.length < 3)
    return { mounted: false, reason: 'interface rendered no content' };
  return { mounted: true, painted, chars: text.length };
})()`;

function scheduleBootSelfTest(target) {
  if (!process.env.FRIDAY_BOOT_SELFTEST || bootSelfTestScheduled) return;
  bootSelfTestScheduled = true;
  const deadline = Date.now() + 55000;
  const tick = () => {
    if (bootSelfTestFinished) return;
    if (Date.now() >= deadline) {
      finishBootSelfTest(
        1,
        "FRIDAY_BOOT_SELFTEST_FAIL interface did not mount before the deadline",
      );
      return;
    }
    const open = target && !target.isDestroyed() ? target : null;
    if (!open || open.webContents.isDestroyed()) {
      setTimeout(tick, 400);
      return;
    }
    let settled = false;
    const slow = setTimeout(() => {
      if (settled || bootSelfTestFinished) return;
      settled = true;
      setTimeout(tick, 400);
    }, 2500);
    open.webContents
      .executeJavaScript(BOOT_SELFTEST_PROBE)
      .then((result) => {
        if (settled || bootSelfTestFinished) return;
        settled = true;
        clearTimeout(slow);
        if (result && result.mounted) {
          finishBootSelfTest(
            0,
            `FRIDAY_BOOT_SELFTEST_OK interface mounted (${result.painted} nodes, ${result.chars} chars)`,
          );
          return;
        }
        setTimeout(tick, 400);
      })
      .catch((err) => {
        if (settled || bootSelfTestFinished) return;
        settled = true;
        clearTimeout(slow);
        if (Date.now() >= deadline) {
          finishBootSelfTest(
            1,
            `FRIDAY_BOOT_SELFTEST_FAIL ${(err && err.message) || "interface did not mount"}`,
          );
          return;
        }
        setTimeout(tick, 400);
      });
  };
  tick();
}

function createWindow() {
  const state = readWindowState();
  // 1080x680 where the display has room, less on a small one (the layout still draws), never below the floor.
  const minimum = appVisibility.minimumSizeFor(screen.getDisplayMatching(state).workArea);

  win = new BrowserWindow({
    x: state.x,
    y: state.y,
    width: state.width,
    height: state.height,
    minWidth: minimum.width,
    minHeight: minimum.height,
    // The colour of the boot window and of the page's own first paint (src/renderer/index.html), so the hand-over
    // between the three is never a flash of another colour.
    backgroundColor: require("./splash-assets.cjs").SPLASH_BACKGROUND,
    title: "FRIDAY",
    icon: appIconPath(),
    show: false,
    // Windows-sanctioned hidden caption: the OS keeps owning the frame (Aero
    // Snap, snap layouts, edge resize, system menu, shadows, animations) while
    // no native title bar is drawn — the custom FRIDAY strip is the only chrome.
    titleBarStyle: "hidden",
    frame: process.platform === "win32" ? undefined : false,
    maximizable: true,
    fullscreenable: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      // Keep IPC and timers alive when the window is occluded so background
      // work never appears frozen to Windows.
      backgroundThrottling: false,
      // The FRIDAY Browser section hosts real Chromium <webview> tabs.
      webviewTag: true,
    },
  });

  win.__fridayStartMaximized = state.maximized;
  // The window in use gets the CPU first; one that is not (a game has the screen) goes back to normal.
  // A click on the taskbar button fires focus, show, restore (and blur on the way out) within a few milliseconds. Each
  // used to read the process list, set priorities and push the window state to the page on its own; they are now one
  // trailing call (appVisibility.createTrailingCall) that reads the window as it is when the burst is over.
  const settleWindow = appVisibility.createTrailingCall(() => {
    if (!win || win.isDestroyed()) return;
    let active = false;
    try {
      active = win.isVisible() && !win.isMinimized() && win.isFocused();
    } catch {
      /* the window is going away */
    }
    priority.setUiFocus(active);
    pushWindowState();
    followShown();
  });
  win.on("focus", () => settleWindow.call());
  // Coming back from the taskbar or the tray: the page is told it is visible at once, so the first frame after a
  // restore is not waiting for a throttled renderer (a cheap call, never coalesced). The window process is raised by
  // the settled call above. Input also marks the PC as in use for the staged start (electron/startup-scheduler.cjs).
  const wake = () => {
    lastInputAtMs = Date.now();
    settleWindow.call();
    try {
      if (win && !win.isDestroyed()) win.webContents.setBackgroundThrottling(false);
    } catch {
      /* the window is going away */
    }
  };
  win.on("restore", wake);
  win.on("show", wake);
  // Another monitor is another refresh rate and scale: the page gets its frame budget again.
  const panel = require("./perf-profile.cjs").createPanelWatch({
    displayId: () => {
      try {
        return win && !win.isDestroyed() ? screen.getDisplayMatching(win.getBounds()).id : null;
      } catch {
        return null;
      }
    },
    trailing: (run) => appVisibility.createTrailingCall(run, { ms: 400 }),
    onPanel: () => {
      refitWindowMinimum();
      pushPerfProfile("a move to another panel");
    },
  });
  win.on("move", panel.moved);
  win.on("closed", panel.stop);
  // The page follows `app:visibility`: it pauses what is for the eye while the window is hidden and resumes the instant
  // the window is back, with one repaint so the first frame after a restore is not a stale one.
  visibility.attachWindow(win, { onVisible: () => repaintWindow("shown") });
  // A hidden window with no voice session stops costing CPU; anything that needs the page awake lifts it at once.
  backgroundThrottle = require("./background-throttle.cjs").createBackgroundThrottle({
    apply: (on) => {
      if (win && !win.isDestroyed()) win.webContents.setBackgroundThrottling(on);
    },
    log: (message) => log(message),
  });
  const followShown = () => {
    try {
      backgroundThrottle.setShown(
        Boolean(win && !win.isDestroyed() && win.isVisible() && !win.isMinimized()),
      );
    } catch {
      /* the window is going away */
    }
  };
  // Hide and minimize are rare and cheap; show and restore are part of the settled call above.
  for (const event of ["hide", "minimize"]) win.on(event, followShown);
  const noteInput = () => {
    lastInputAtMs = Date.now();
  };
  win.webContents.on("before-input-event", noteInput);
  // Mouse, touch and wheel input (newer Electron): the same marker.
  win.webContents.on("input-event", noteInput);
  win.on("blur", () => settleWindow.call());
  const windowWatch = require("./watchdog.cjs");
  // While FRIDAY starts, the freeze guard waits for the interface to report it is mounted, reloads at most once, and
  // tells the owner by the log and the boot window instead of a dialog; after "FRIDAY ready" it is as it always was.
  const startUpFacts = { mounted: () => interfaceMounted, ready: () => !stillStarting() };
  const reloadWhileStarting = (source) => {
    log(`${source} recovery while starting: reloading the window once, without a dialog`);
    earlySplash.note("Reloading the window", "slow");
  };
  windowWatch.watchWindow(win, {
    ...startUpFacts,
    longWork: () => ipcTimeout.longWorkActive(),
    recover: (plan) => {
      const starting = plan.modal === false;
      windowWatch.note({
        kind: "window",
        detail: starting
          ? "FRIDAY's window stopped responding while starting. Reloading the window once."
          : "FRIDAY's window stopped responding. Reloading the window.",
      });
      if (starting) reloadWhileStarting("window");
      else {
        try {
          if (win && !win.isDestroyed()) {
            void dialog.showMessageBox(win, {
              type: "warning",
              message: "FRIDAY's window stopped responding.",
              detail: "Reloading the window. The local AI service and downloads keep running.",
              buttons: ["OK"],
            });
          }
        } catch {
          /* a missing dialog still leaves the Doctor row */
        }
      }
      life.reloadRenderer();
      log(`window recovery ${plan.action}`);
    },
  });
  windowWatch.start({
    ...startUpFacts,
    longWork: () => ipcTimeout.longWorkActive(),
    recover: (plan) => {
      if (plan.modal === false) reloadWhileStarting("heartbeat");
      life.reloadRenderer();
      log(`heartbeat recovery ${plan.action}`);
    },
  });
  stayHiddenOnLaunch = false;
  if (loginLaunchHidden()) {
    stayHiddenOnLaunch = true;
    life.hideToBackground();
  }
  forceVisible = false;
  try {
    if (ownerPrefToggle("alwaysOnTop", false)) win.setAlwaysOnTop(true);
  } catch {
    /* display may reject always-on-top */
  }

  // Persist placement without thrashing the disk during a drag or resize.
  let saveTimer = null;
  const scheduleSave = () => {
    clearTimeout(saveTimer);
    // Off the event's own turn, and only when the bounds really changed (see saveWindowState).
    saveTimer = setTimeout(() => setImmediate(saveWindowState), 400);
  };
  for (const event of ["resize", "move", "maximize", "unmaximize", "restore"]) {
    win.on(event, scheduleSave);
  }
  // The strip's maximize button follows at once; minimize, restore, focus and blur are the settled call.
  for (const event of ["maximize", "unmaximize", "minimize"]) {
    win.on(event, pushWindowState);
  }
  win.on("close", (event) => {
    clearTimeout(saveTimer);
    saveWindowState();
    // Close = full quit, unless the owner turned "Minimize to system tray" on (default off); then it hides to the
    // tray. "Quit FRIDAY" (tray menu / Advanced) is the explicit full exit either way.
    if (!app.__fridayQuitting) {
      event.preventDefault();
      // A window that only shows the failure page has nothing to keep alive: closing it ends FRIDAY, so the next
      // start is a clean one and not the same failed window shown again from the tray.
      const closeToTray = !PORTABLE_RUN && !interfaceFailed && ownerPrefToggle("tray", false);
      const confirm =
        !interfaceFailed && ownerPrefToggle("confirmExit", true) && Boolean(app.__fridayBusy);
      const finish = () => {
        if (closeToTray) life.hideToBackground();
        else void life.requestShutdown("window-close");
      };
      // A full quit waits for (or first cancels) a running folder update; hiding to the tray never asks.
      const leave = () => (closeToTray ? finish() : void rootQuitGate("window-close", finish));
      if (!confirm) {
        leave();
        return;
      }
      void dialog
        .showMessageBox(win, {
          type: "question",
          buttons: closeToTray
            ? ["Hide to tray", "Quit FRIDAY", "Cancel"]
            : ["Quit FRIDAY", "Cancel"],
          defaultId: 0,
          cancelId: closeToTray ? 2 : 1,
          title: "FRIDAY is still working",
          message: closeToTray
            ? "Tasks are still running. Hide FRIDAY to the tray, or quit completely?"
            : "Tasks are still running. Quit FRIDAY completely?",
        })
        .then(({ response }) => {
          if (closeToTray) {
            if (response === 0) life.hideToBackground();
            else if (response === 1) {
              void rootQuitGate("window-close", () => life.requestShutdown("window-close"));
            }
          } else if (response === 0) leave();
        });
    }
  });

  // The window is never allowed to stay invisible: if the renderer fails to
  // load, FRIDAY shows the window with a readable error instead of exiting
  // silently with no visible sign that anything happened.
  //
  // The boot window (the early splash) hands over in two steps. This window is shown when its first paint is ready
  // (ready-to-show) or the interface says it drew a frame (ui:first-frame); the boot window leaves only when this one is
  // on screen AND that first frame was reported, so there is never an empty frame between the two. Starts with no boot
  // window (the harness runs, a window made later) show the window on the page's load, as before.
  let pageLoaded = false;
  const reveal = () => {
    if (!win || win.isDestroyed()) return;
    if (forceVisible) {
      if (!win.isVisible()) win.show();
      earlySplash.close();
      return;
    }
    if (stayHiddenOnLaunch) {
      earlySplash.close();
      return;
    }
    if (!win.isVisible()) {
      if (state.maximized) {
        try {
          win.maximize();
        } catch {
          // Maximize can fail on odd display configurations — show anyway.
        }
      }
      if (
        !PORTABLE_RUN &&
        ownerPrefToggle("launchMinimized", false) &&
        ownerPrefToggle("tray", false)
      ) {
        stayHiddenOnLaunch = true;
        earlySplash.close();
        life.hideToBackground();
        return;
      }
      win.show();
      life.markReady();
      noteStartup("window-shown");
      win.focus();
      pushWindowState();
    }
    if (win.isVisible() && interfaceMounted) earlySplash.close();
  };
  revealMainWindow = reveal;
  win.once("closed", () => {
    if (revealMainWindow === reveal) revealMainWindow = null;
  });

  // Renderer bundle produced by `npm run build:desktop` (vite.electron.config.ts)
  // and packaged inside app.asar. It is served over the privileged friday://
  // scheme because Chromium blocks ES modules / dynamic imports over file://.
  // The harnesses (boot self-test, readiness) fail at once and never retry: a retry would only hide the fault from
  // the check that exists to find it. A normal launch retries a failed or aborted load before telling the owner.
  const harness = Boolean(process.env.FRIDAY_BOOT_SELFTEST) || process.env.FRIDAY_READINESS === "1";
  if (interfaceRecovery) interfaceRecovery.dispose();
  const recovery = require("./interface-recovery.cjs").createInterfaceRecovery({
    loadInterface: () => loadInterface(),
    isLoading: () => Boolean(win && !win.isDestroyed() && win.webContents.isLoading()),
    onGiveUp: (detail, info) => failInterface(detail, info),
    log,
  });
  interfaceRecovery = recovery;
  const loadInterface = () => {
    if (!win || win.isDestroyed()) return;
    renderer.load(win, {
      devUrl: process.env.FRIDAY_DEV_URL,
      log,
      onFailure: (message, info = {}) => {
        if (harness) showLoadFailure(message);
        else if (info.missing) recovery.missing(message);
        else if (info.aborted)
          log("interface load was replaced by a newer load (ERR_ABORTED); not an error");
        else recovery.failed({ code: -2, description: message, isMainFrame: true });
      },
    });
    if (!harness) recovery.started();
  };
  loadInterface();

  win.once("ready-to-show", () => {
    scheduler.milestone("ready-to-show");
    reveal();
  });
  // Windows announces a changed environment (WM_SETTINGCHANGE) after an installer, setup or the owner's own winget
  // changed PATH or CUDA_PATH: one debounced re-read (no polling) makes this process and the kernel's next spawn
  // (runtime\managed-path.json) see it at once, and only a real change re-reads the Install Manager catalogue and the
  // inventory (a wallpaper or locale change costs one PowerShell read). Windows only.
  require("./windows-path.cjs").watchEnvironmentChanges(win, async () => {
    const root = getWorkspaceRoot();
    if (!root) return;
    if (await toolchain.refreshProcessPath(root, { force: true }))
      await resyncToolCatalogue("environment");
  });
  // Fail-safe: some GPU/driver combinations never emit ready-to-show. With a boot window up, a page that has loaded is
  // shown after a short wait (its first frame follows), and a page that has not loaded yet is not shown as an empty
  // window: the boot window stays and says so, until the page loads or the interface recovery takes over.
  const LOADED_PAGE_GRACE_MS = 3000;
  const REVEAL_FAILSAFE_MS = 20_000;
  const revealLoadedPage = () => {
    if (win && !win.isDestroyed() && !win.isVisible() && pageLoaded) reveal();
  };
  setTimeout(() => {
    if (!win || win.isDestroyed() || win.isVisible()) return;
    if (!earlySplash.shown || pageLoaded) {
      reveal();
      return;
    }
    log("the interface has not loaded after 20 s: the boot window stays up until it does");
    earlySplash.note("Still opening the FRIDAY window", "slow");
  }, REVEAL_FAILSAFE_MS);

  // Every load, first or later, is watched until it finishes; the failure page itself is not one to watch.
  // A load that failed still ends in `did-finish-load` (for Chromium's own error page, with the failed URL as the
  // address), so that event alone does not mean the interface is up. Only a navigation that committed does: it fires
  // `did-navigate` before `did-finish-load`, and a failed load never does.
  let committed = false;
  win.webContents.on("did-start-navigation", (details) => {
    // Only a new document in the main frame: a sub frame or an in-page route change does not start a load of the
    // interface and must not start the stall guard.
    if (!details || !details.isMainFrame || details.isSameDocument) return;
    committed = false;
    interfaceMounted = false;
    if (!harness && !isFailurePage(details.url)) recovery.started();
  });
  win.webContents.on("did-navigate", (_e, url) => {
    committed = !isFailurePage(url);
  });

  win.webContents.on("did-fail-load", (_e, code, description, url, isMainFrame) => {
    if (!isMainFrame) return;
    log(`renderer failed to load [${code}] ${description} ${url}`);
    if (process.env.FRIDAY_BOOT_SELFTEST) {
      finishBootSelfTest(
        1,
        `FRIDAY_BOOT_SELFTEST_FAIL renderer failed to load [${code}] ${description}`,
      );
      return;
    }
    if (harness) {
      showLoadFailure(`${description} (${code})\n${url}`);
      return;
    }
    if (isFailurePage(url)) return;
    recovery.failed({ code, description, url, isMainFrame });
  });

  win.webContents.on("render-process-gone", (_e, details) => {
    rendererRecovery.noteGone();
    log(`render process gone: ${details.reason}`);
    governor?.note("render-process-gone", details.reason);
    if (process.env.FRIDAY_BOOT_SELFTEST) {
      // Reloading here starts another renderer that crashes the same way, and
      // the process never reaches app.exit. The smoke test then waits 240s.
      finishBootSelfTest(1, `FRIDAY_BOOT_SELFTEST_FAIL render process gone: ${details.reason}`);
      return;
    }
    // A renderer that was shut down on purpose (the app is quitting, the window was closed) is not a fault.
    if (app.__fridayQuitting || details.reason === "clean-exit") return;
    if (harness) {
      showLoadFailure(`The FRIDAY interface stopped unexpectedly (${details.reason}).`);
      return;
    }
    recovery.rendererGone(details.reason);
  });

  // A window that stops answering is no longer a silent white frame: after a few seconds the owner is asked
  // to wait or to reload the interface (electron/window-hang.cjs). Not in the boot self-test, which has no one
  // to answer.
  if (!process.env.FRIDAY_BOOT_SELFTEST) {
    require("./window-hang.cjs").watchWindowHang(win, {
      dialog,
      log: (message) => {
        log(message);
        governor?.note("window", message);
      },
      // A native notice (the stuck page cannot draw one), then one automatic reload if it never recovers.
      onPersist: (autoMs) => notifyWindowStuck(autoMs),
      autoReloadMs: 90_000,
    });
  }

  // Windows: a shutdown, restart or log-off ends the session without `will-quit` (Electron's app docs say so)
  // and `powerMonitor` has no "shutdown" event there. `session-end` is the window event Windows sends, and
  // once it fires the session cannot be stopped, so the same clean stop runs now.
  win.on("session-end", () => {
    void life.onSessionEnd("os-session-end");
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: "deny" };
  });

  // FRIDAY Browser tabs: force the shared, persistent browser session and keep
  // Node out of every guest page. Popups are routed back into a FRIDAY tab.
  win.webContents.on("will-attach-webview", (_event, webPreferences, params) => {
    delete webPreferences.preload;
    webPreferences.nodeIntegration = false;
    webPreferences.contextIsolation = true;
    webPreferences.sandbox = true;
    // Guest pages never hold window focus (the FRIDAY chrome does), so
    // Chromium would throttle timers if this stayed true. Hidden tabs are
    // throttled later via setActiveGuest.
    webPreferences.backgroundThrottling = false;
    webPreferences.partition = liveBrowser.PARTITION;
    params.partition = liveBrowser.PARTITION;
  });
  win.webContents.on("did-attach-webview", (_event, guest) => {
    try {
      guest.setBackgroundThrottling(false);
    } catch {
      /* older Electron */
    }
    guest.setWindowOpenHandler(({ url, disposition }) => {
      send("browser:popup", { url, disposition });
      return { action: "deny" };
    });
    guest.on("context-menu", (_e, props) => {
      send("browser:context-menu", {
        x: props.x,
        y: props.y,
        linkURL: props.linkURL,
        srcURL: props.srcURL,
        selectionText: props.selectionText,
        isEditable: props.isEditable,
        mediaType: props.mediaType,
      });
    });
    const gone = (_e, details) => {
      send("browser:guest-gone", {
        reason: (details && details.reason) || "gone",
        url: guest.getURL ? guest.getURL() : "",
      });
    };
    guest.on("render-process-gone", gone);
    guest.on("unresponsive", () => gone(null, { reason: "unresponsive" }));
  });

  // Replay the boot log and push the first full scan once the UI is ready.
  win.webContents.on("did-finish-load", () => {
    rendererRecovery.noteLoaded();
    interfaceLoaded = committed && !isFailurePage(win.webContents.getURL());
    if (interfaceLoaded) {
      // The real interface is up: whatever failed before is over, and the next trouble gets its own retries.
      interfaceFailed = false;
      recovery.finished();
      if (failureDialogAbort) failureDialogAbort.abort();
    }
    readinessTrace.trace("did-finish-load");
    noteStartup("renderer-loaded");
    pageLoaded = true;
    // The failure page and a start with no boot window are shown at once; with a boot window up, the paint signal
    // (ready-to-show) or the first frame shows the window, and a short wait covers a driver that never signals.
    if (forceVisible || !earlySplash.shown) reveal();
    else setTimeout(revealLoadedPage, LOADED_PAGE_GRACE_MS);
    // Shared boot self-test (scripts/verify-boot.cjs). Only active when the
    // verifier asks for it; normal launches are completely unaffected.
    // It waits for the REAL FRIDAY interface to mount (app root with rendered
    // content), not merely for the document to finish loading. The deadline
    // lives outside executeJavaScript, so a wedged renderer still exits.
    if (process.env.FRIDAY_BOOT_SELFTEST) scheduleBootSelfTest(win);

    // Full post-install readiness run (scripts/readiness-test.cjs). Exercises
    // the real kernel, database, chat, voice, model and task paths inside this
    // process, prints one JSON line and shuts FRIDAY down cleanly.
    if (process.env.FRIDAY_READINESS) {
      void runReadiness({
        win,
        waitForKernel,
        kernelUrl: `http://${KERNEL_HOST}:${KERNEL_PORT}`,
        kernelRequest,
        getWorkspaceRoot,
        kernelInstanceId: () => kernelInstanceId,
        kernelFailure: () => kernelFailure,
        kernelOutput: () => kernelBind.tailKernelOutput(paths.root(), 6),
        kernelFacts: () => ({
          pid: kernel && kernel.pid ? kernel.pid : null,
          port: KERNEL_PORT,
          instanceId: kernelInstanceId || "",
        }),
        trace: (milestone, extra) => readinessTrace.trace(milestone, extra),
      })
        .then((report) => {
          finishReadiness(report);
        })
        .catch((error) => {
          finishReadiness({
            ok: false,
            stages: [],
            error: String(error.message || error),
          });
        });
    }

    bootSteps.forEach((step) => send("boot:step", step));
    if (lastScan) send("workspace:scanned", lastScan);
    if (lastProviders) send("providers:detected", lastProviders);
    if (lastStartup) send("startup:state", lastStartup);
  });
}

/** The main window, or null when it is gone — never a destroyed handle. */
function liveWin() {
  return win && !win.isDestroyed() ? win : null;
}

/**
 * A page that is not the interface: FRIDAY's own failure page (a data: URL) and the page Chromium puts up after a
 * failed load (chrome-error://). Neither counts as the interface having loaded, and neither is retried.
 */
function isFailurePage(url) {
  return /^(data|chrome-error):/i.test(String(url || ""));
}

/**
 * The interface did not load and its retries are used up (electron/interface-recovery.cjs). A graphics card that
 * cannot draw the window is a common cause, so the first time FRIDAY restarts once drawing in software (the same marker
 * a crashed graphics driver writes; the next start tries the card again, a strike expires after a day and `FRIDAY_FORCE_GPU=1` turns this off). Only when that
 * is not possible or already tried does the owner see the failure page with its buttons.
 */
function failInterface(detail, info = {}) {
  if (app.__fridayQuitting) return;
  const harness = Boolean(process.env.FRIDAY_BOOT_SELFTEST) || process.env.FRIDAY_READINESS === "1";
  const reason = String(detail).split(/\r?\n/)[0].slice(0, 120);
  if (
    !harness &&
    info.kind !== "missing" &&
    gpuGuard.requestSoftware(`interface did not load: ${reason}`)
  ) {
    log(
      "the interface did not load on the graphics card: restarting once and drawing in software (FRIDAY_FORCE_GPU=1 turns this off)",
    );
    Promise.resolve(life.requestRestart("interface-load-failed"))
      .then((started) => {
        if (started === false) showLoadFailure(detail);
      })
      .catch(() => showLoadFailure(detail));
    return;
  }
  showLoadFailure(detail);
}

/** Renders a plain, readable failure screen inside the FRIDAY window, and offers what to do about it. */
function showLoadFailure(detail) {
  if (!win || win.isDestroyed()) return;
  interfaceLoaded = false;
  interfaceFailed = true;
  forceVisible = true;
  stayHiddenOnLaunch = false;
  const escape = (text) => String(text).replace(/[<&]/g, (c) => (c === "<" ? "&lt;" : "&amp;"));
  const html = `<!doctype html><meta charset="utf-8"><body style="margin:0;background:#141821;color:#e6ecff;font:14px/1.6 Segoe UI,system-ui,sans-serif;padding:48px">
<h1 style="font-size:20px;letter-spacing:.12em">FRIDAY could not start the interface</h1>
<pre style="white-space:pre-wrap;color:#9fb0d0">${escape(detail)}</pre>
<p style="color:#7f8ea8">Log file: ${escape(logFile())}</p>
<p style="color:#7f8ea8">A message with Try again, Restart FRIDAY and Quit FRIDAY is open on this window. Alt+F4 also closes FRIDAY from this screen, and opening FRIDAY again tries the interface again.</p></body>`;
  win.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html)).catch(() => {});
  if (win.isMinimized()) win.restore();
  if (!win.isVisible()) win.show();
  void offerRecovery(detail);
}

/**
 * The failure page has no buttons of its own (the window has no title bar), so the way out is a native message that
 * does not depend on the page or its scripts: Try again, Restart FRIDAY, Quit FRIDAY, Open log folder. One message at a
 * time; "Not now" leaves the page as it is, and Alt+F4, the tray's Quit and a second start of FRIDAY still work.
 */
async function offerRecovery(detail) {
  if (failureDialogOpen || app.__fridayQuitting) return;
  if (process.env.FRIDAY_BOOT_SELFTEST || process.env.FRIDAY_READINESS === "1") return;
  const target = liveWin();
  if (!target) return;
  failureDialogOpen = true;
  // When the interface comes up while the message is open (a retry, a second start) the message closes itself.
  failureDialogAbort = new AbortController();
  try {
    for (;;) {
      const { response } = await dialog.showMessageBox(target, {
        signal: failureDialogAbort.signal,
        type: "error",
        title: "FRIDAY could not start the interface",
        message: "FRIDAY is running, but its window could not load.",
        detail: `${String(detail).split(/\r?\n/).slice(0, 3).join("\n")}\n\nLog file: ${logFile()}`,
        buttons: ["Try again", "Restart FRIDAY", "Quit FRIDAY", "Open log folder", "Not now"],
        defaultId: 0,
        cancelId: 4,
        noLink: true,
      });
      if (response === 3) {
        try {
          shell.showItemInFolder(logFile());
        } catch {
          /* the folder may not open; the path is in the message */
        }
        continue;
      }
      if (response === 0) interfaceRecovery?.manualRetry("owner asked");
      else if (response === 1) void life.requestRestart("interface-failed");
      else if (response === 2) void life.requestShutdown("interface-failed");
      break;
    }
  } catch (error) {
    log(`recovery message failed: ${error && error.message ? error.message : error}`);
  } finally {
    failureDialogOpen = false;
    failureDialogAbort = null;
  }
}

// ---- IPC -------------------------------------------------------------------
ipcMain.on("window:minimize", () => {
  const target = liveWin();
  if (target) target.minimize();
});

// Windows convention: double-clicking the caption toggles maximize / restore.
ipcMain.on("window:toggle-maximize", () => {
  const target = liveWin();
  if (!target) return;
  if (target.isMaximized()) target.unmaximize();
  else target.maximize();
});

// Right-click on the caption must open the native system menu (Move, Size,
// Minimize, Maximize, Close) exactly like a standard Windows window.
ipcMain.on("window:system-menu", () => {
  const target = liveWin();
  if (!target) return;
  const maximized = target.isMaximized();
  Menu.buildFromTemplate([
    { label: "Restore", enabled: maximized, click: () => liveWin()?.unmaximize() },
    { label: "Minimize", click: () => liveWin()?.minimize() },
    { label: "Maximize", enabled: !maximized, click: () => liveWin()?.maximize() },
    { type: "separator" },
    { label: "Close\tAlt+F4", click: () => liveWin()?.close() },
  ]).popup({ window: target });
});

// The interface drew its first frame (src/renderer/main.tsx, once per document). Only the main window's page counts.
// The window is shown if it was not yet, and the boot window leaves (reveal); the freeze guard is armed from here.
ipcMain.on("ui:first-frame", (event) => {
  const target = liveWin();
  if (!target || event.sender !== target.webContents || interfaceMounted) return;
  interfaceMounted = true;
  noteStartup("first-frame");
  if (revealMainWindow) revealMainWindow();
});

ipcMain.handle("window:state", () => {
  const target = liveWin();
  if (!target) return { maximized: false, minimized: false, focused: false, fullScreen: false };
  return {
    maximized: target.isMaximized(),
    minimized: target.isMinimized(),
    focused: target.isFocused(),
    fullScreen: target.isFullScreen(),
  };
});

// Windows convention for an assistant that must stay reachable: the X button
// hides FRIDAY into the tray, it does NOT end her. Only "Quit FRIDAY" (tray
// menu or Settings) really stops the process — see quitFriday() below.
ipcMain.on("window:close", () => {
  // The strip's X takes the same road as Alt+F4 and the taskbar: the window's own close handler owns the policy
  // (tray setting, the "still working" question, the portable EXE, a failed interface), so every path agrees.
  const target = liveWin();
  if (target) target.close();
  else void rootQuitGate("window-close", () => life.requestShutdown("window-close"));
});

/** Show + focus the one FRIDAY window (tray click, wake word, second instance). */
function showFridayWindow() {
  const target = liveWin();
  if (!target) {
    // Never a new window inside an app that is closing.
    if (app.__fridayQuitting) return false;
    createWindow();
    return true;
  }
  try {
    if (target.isMinimized()) target.restore();
    if (!target.isVisible()) target.show();
    life.noteVisible();
    target.focus();
    pushWindowState();
    // Opening FRIDAY again (the shortcut, the tray, a second start) while the failure page shows is the owner asking
    // for another go: the interface loads again instead of the same failed page being shown over and over.
    if (interfaceFailed && interfaceRecovery && !target.webContents.isLoading()) {
      interfaceRecovery.manualRetry("FRIDAY was opened again");
    }
  } catch {
    /* window went away between the check and the call */
  }
  return true;
}

/** Ask the compositor for a fresh frame (after a restore, a wake from sleep or a display change). Never throws. */
function repaintWindow(reason) {
  try {
    const target = liveWin();
    if (target && !target.webContents.isDestroyed() && !target.webContents.isLoading()) {
      target.webContents.invalidate();
    }
  } catch (error) {
    log(`repaint after ${reason} skipped: ${error?.message || error}`);
  }
}

/** A window left on a display that is gone (unplugged, new resolution) is brought back to the middle of the screen. */
/** The window's smallest size follows the display that now holds it (a smaller screen, another scale, a moved window). */
function refitWindowMinimum() {
  try {
    const target = liveWin();
    if (!target || target.isFullScreen()) return;
    const minimum = appVisibility.minimumSizeFor(
      screen.getDisplayMatching(target.getBounds()).workArea,
    );
    target.setMinimumSize(minimum.width, minimum.height);
  } catch {
    /* a window that went away between the check and the call */
  }
}

function keepWindowOnScreen() {
  try {
    const target = liveWin();
    if (!target || target.isMinimized() || target.isMaximized() || target.isFullScreen()) return;
    if (!appVisibility.boundsVisibleOn(screen.getAllDisplays(), target.getBounds())) {
      target.center();
      log("the window was off every screen after a display change: centred");
    }
  } catch {
    /* a window that went away between the check and the call */
  }
}

/** After sleep or a screen unlock the GPU process may have lost its context: repaint, and reload a page that died. */
function recoverAfterWake(reason) {
  setTimeout(() => {
    try {
      const target = liveWin();
      if (!target || app.__fridayQuitting) return;
      if (target.webContents.isCrashed()) {
        log(`the page was gone after ${reason}: recovering`);
        interfaceRecovery?.rendererGone?.("crashed-after-sleep");
        return;
      }
      repaintWindow(reason);
    } catch (error) {
      log(`wake recovery skipped: ${error?.message || error}`);
    }
  }, 1200).unref?.();
}

/** Close-to-tray: the renderer keeps running (wake word, timers, background). */
function hideToTray() {
  const target = liveWin();
  if (!target) return false;
  saveWindowState();
  // With no tray icon (the shell is not up yet at sign-in, or the desktop has none) a hidden window could not be
  // found again, so it is minimized to the taskbar instead.
  const hasTray = typeof tray.isAvailable === "function" && tray.isAvailable();
  try {
    if (hasTray) target.hide();
    else target.minimize();
  } catch {
    /* already hidden */
  }
  tray.noticeBackground();
  tray.refresh();
  return true;
}

/** Active work the confirm dialog lists. Shutdown does not change start-at-login. */
function lifecyclePreview() {
  let listening = false;
  let auto = false;
  try {
    const voice = tray.getState() || {};
    listening = Boolean(voice.listening) && !voice.paused;
    auto = voice.mode === "auto";
  } catch {
    listening = false;
  }
  let terminalRuns = [];
  let agentRuns = [];
  try {
    terminalRuns = require("./terminal.cjs").listRuns();
  } catch {
    terminalRuns = [];
  }
  try {
    agentRuns = require("./sandbox-lab.cjs").activeRuns();
  } catch {
    agentRuns = [];
  }
  return {
    tasks: Math.max(activeChats.size, chatsInFlight.size) + terminalRuns.length,
    downloads: modelJobs.size,
    listening,
    auto,
    agents: agentRuns.length,
  };
}

function pauseOwnedWork() {
  send("voice:pause", { paused: true });
  try {
    stt.onMute(true);
  } catch {
    /* microphone worker may already be gone */
  }
  for (const [, controller] of modelJobs) {
    try {
      controller.abort("pause");
    } catch {
      try {
        controller.abort();
      } catch {
        /* the download already ended */
      }
    }
  }
  try {
    const terminal = require("./terminal.cjs");
    for (const run of terminal.listRuns()) {
      if (appLifecycle.shouldStop({ role: "terminal", command: run.command })) {
        terminal.cancelRun(run.runId);
      }
    }
  } catch {
    /* no terminal session */
  }
  try {
    const lab = require("./sandbox-lab.cjs");
    for (const id of lab.activeRuns()) lab.cancelRun(id);
  } catch {
    /* no sandbox run */
  }
}

function destroyOwnedWindows() {
  try {
    character.dispose();
  } catch {
    /* overlay already gone */
  }
  for (const open of BrowserWindow.getAllWindows()) {
    try {
      if (!open.isDestroyed()) open.destroy();
    } catch {
      /* already closed */
    }
  }
}

lifeSteps.microphone = () => {
  shutdownStarted = true;
  kernelAuto?.cancelAll();
  send("voice:pause", { paused: true });
  try {
    stt.onMute(true);
  } catch {
    /* microphone worker may already be gone */
  }
  try {
    wakeEngine.shutdown();
    // llama.cpp is started by FRIDAY, so it ends with her.
    void modelsApi.stopManagedEngines?.().catch(() => undefined);
  } catch {
    /* wake worker may already be gone */
  }
};
// Ask every page to send what still waits on its save delay (the same call the PC going to sleep makes), then give
// those writes a moment to arrive. They go through the main process's own write handlers, so a settings change
// made in the last quarter second is on disk before the window is destroyed.
lifeSteps.flush = async () => {
  for (const open of BrowserWindow.getAllWindows()) {
    try {
      if (!open.isDestroyed()) open.webContents.send("system:suspend");
    } catch {
      /* a window that is already gone has nothing left to save */
    }
  }
  await new Promise((resolve) => setTimeout(resolve, 400));
  // What those pages just sent is written before the window is destroyed: waiting saves go out now, in order.
  try {
    routerHealthSave.flush();
    persistQueue.flushSync();
    await Promise.race([persistQueue.drain(), new Promise((resolve) => setTimeout(resolve, 900))]);
  } catch {
    /* a failed save is logged by its own handler */
  }
};

lifeSteps.downloads = () => {
  for (const [id, controller] of modelJobs) {
    const pump = modelPumps.get(id);
    if (pump) pump.paused = true;
    try {
      controller.abort("pause");
    } catch {
      try {
        controller.abort();
      } catch {
        /* the download already ended */
      }
    }
  }
};
lifeSteps.tasks = async () => {
  activeChats.forEach((_socket, requestId) => stopChat(requestId));
  pauseOwnedWork();
  // An exit that could not ask first (a signal, a Windows sign-out): a running folder update is cancelled and given a
  // moment, so a running npm and its tree stop with FRIDAY and nothing builds on with no app behind it.
  if (rootQuitGuard) await rootQuitGuard.stop(2000);
};
lifeSteps.runner = () => {
  try {
    systemMonitor.stop();
  } catch {
    /* sampler already stopped */
  }
  try {
    serviceHealth.stop();
  } catch {
    /* prober already stopped */
  }
  stopModelRegistryRefresh();
};
lifeSteps.plugins = () => {
  // Plugins hear that the app is quitting first; then every plugin worker and MCP child ends and any waiting prewarm is
  // cancelled (the kill switch does the same). Quit waits for that, bounded, so a plugin worker (which runs the
  // FRIDAY program file itself) is gone before the folder is released; the final sweep ends any left.
  const stopCapabilities = () =>
    capabilityWiringNow()
      .stopAll("quit")
      .catch(() => undefined);
  let work;
  try {
    work = Promise.resolve(
      plugins.dispatch(
        capabilityRoots(),
        "on-app-quit",
        { at: Date.now() },
        { services: pluginServices },
      ),
    ).then(stopCapabilities, stopCapabilities);
  } catch {
    /* quitting must not wait on a plugin */
    work = stopCapabilities();
  }
  return Promise.race([work, new Promise((resolve) => setTimeout(resolve, 900))]);
};
lifeSteps.browser = async () => {
  try {
    await liveBrowser.shutdown();
  } catch {
    /* the embedded browser may never have started */
  }
};
lifeSteps.kernel = async () => {
  // Ollama stays on after FRIDAY on purpose; a model she pinned must not stay in its memory for ever with it.
  await Promise.race([
    releaseOllamaHolds(),
    new Promise((resolve) => setTimeout(resolve, 800)),
  ]).catch(() => undefined);
  const plan = appLifecycle.shutdownPlan();
  await stopKernel({ timeoutMs: plan.kernelWaitMs });
  stopOwnedProcesses();
};
lifeSteps.stt = () => {
  try {
    if (loadHooks.isLoaded("stt")) stt.shutdown();
  } catch {
    /* worker may already be gone */
  }
};
lifeSteps.tts = () => {
  try {
    neuralVoice.shutdown();
  } catch {
    /* worker may already be gone */
  }
};
lifeSteps.wake = () => {
  try {
    wakeEngine.shutdown();
    // llama.cpp is started by FRIDAY, so it ends with her.
    // The engine stop is awaited (bounded) so llama-server no longer holds model files when the folder is released.
    return Promise.race([
      Promise.resolve(modelsApi.stopManagedEngines?.()).catch(() => undefined),
      new Promise((resolve) => setTimeout(resolve, 1200)),
    ]);
  } catch {
    /* worker may already be gone */
  }
};
lifeSteps.sandbox = () => {
  try {
    ownerPidRegistry().stopRole("sandbox");
  } catch {
    /* registry is best-effort */
  }
};
lifeSteps.terminal = () => {
  try {
    ownerPidRegistry().stopRole("terminal");
  } catch {
    /* registry is best-effort */
  }
};
lifeSteps.tray = () => {
  try {
    tray.destroy();
  } catch {
    /* nothing to destroy */
  }
};
lifeSteps.windows = () => destroyOwnedWindows();
const rendererRecovery = require("./renderer-recovery.cjs").createRendererRecovery({
  log: (line) => log(line),
});
lifeSteps.reload = () => {
  if (!win || win.isDestroyed() || !win.webContents || win.webContents.isDestroyed()) return false;
  // Two watchdogs can ask for a reload within seconds of each other (after sleep, on a busy PC). A page that is
  // already loading is left to finish: a second reload would abort it (ERR_ABORTED) and start over. A window that
  // shows no interface (the failure page, or a load that never started) gets a fresh load, not a reload of the
  // failure page itself. A reload that is still not loaded 10 s later means the renderer is stuck, and reloading
  // cannot stop it: the renderer process is ended and the render-process-gone recovery brings the page back.
  rendererRecovery.request(win.webContents, () => {
    if (interfaceFailed || !interfaceLoaded) {
      if (interfaceRecovery) interfaceRecovery.manualRetry("window recovery");
      else win.webContents.reload();
    } else {
      win.webContents.reload();
    }
  });
  return true;
};
lifeSteps.lock = () => {
  try {
    ownerPidRegistry().stopAll(appLifecycle.stopTreeSync);
  } catch {
    /* registry is best-effort */
  }
};
lifeSteps.hide = () => hideToTray();
// The synchronous last sweep (electron/app-lifecycle.cjs exitOnce): runs on every exit path, including a quit cut
// short by its deadline, so no process FRIDAY started outlives it and holds the FRIDAY folder.
lifeSteps.final = () => {
  try {
    // The synchronous whole-tree stop: it has finished before app.exit runs, so nothing races the end of this process.
    ownerPidRegistry().stopAll(appLifecycle.stopTreeSync);
  } catch {
    /* registry is best-effort */
  }
  // A normal exit leaves no instance record behind, so the next start never mistakes a reused pid for FRIDAY.
  appLifecycle.clearOwnerPid(lifecyclePidFile());
};
// The first thing a quit does: every window and the tray icon vanish at once, so the taskbar button is gone before the
// slower steps run and nothing keeps running out of sight behind a visible, frozen window.
lifeSteps.concealAll = () => {
  try {
    tray.destroy();
  } catch {
    /* nothing to destroy */
  }
  for (const open of BrowserWindow.getAllWindows()) {
    try {
      if (!open.isDestroyed()) {
        open.setSkipTaskbar?.(true);
        open.hide();
      }
    } catch {
      /* already closed */
    }
  }
};

/**
 * A quit or a restart while a folder update changes the folder (Settings > Updates) asks the owner first: Wait, and
 * FRIDAY closes when the update ends, or Quit anyway, and the update is cancelled at its next safe point before the
 * exit (electron/root-update.cjs createQuitGuard). Set once the folder updater exists; until then nothing can run.
 */
let rootQuitGuard = null;

/** Runs `go` (a quit or a restart) once no folder update is left to ask about. */
function rootQuitGate(reason, go) {
  return rootQuitGuard ? rootQuitGuard.gate(reason, go) : go();
}

async function shutdownFriday(reason) {
  const why = reason || "requested by the owner";
  return rootQuitGate(why, () => life.requestShutdown(why));
}

async function restartFriday(reason) {
  restartReasons.clear();
  const why = reason || "requested by the owner";
  return rootQuitGate(why, () => life.requestRestart(why));
}

function quitFriday() {
  void shutdownFriday("quit");
}

ipcMain.on("window:show", () => showFridayWindow());
ipcMain.on("window:hide", () => {
  if (PORTABLE_RUN) liveWin()?.minimize();
  else life.hideToBackground();
});
ipcMain.handle("app:quit", () => {
  quitFriday();
  return true;
});

// The renderer owns the microphone, so it is the only honest source of the
// listening state the tray shows. Pausing from the tray is forwarded back and
// really stops recognition there (assistant-mode.ts).
let trayResumeRequested = false;
let autoWasListening = false;
let autoListeningSince = 0;
ipcMain.on("voice:state", (_e, state) => {
  voiceTurn.noteState(state);
  backgroundThrottle?.setKeepAwake(require("./background-throttle.cjs").voiceNeedsAwake(state));
  // Auto mode starting to listen is the moment the audio service and the speech path matter: cover them (EcoQoS).
  const autoListening = state?.mode === "auto" && Boolean(state?.listening);
  if (autoListening && !autoWasListening) scheduleQos();
  if (autoListening !== autoWasListening) {
    const at = Date.now();
    if (autoListening) autoListeningSince = at;
    plugins.emitEvent(
      autoListening ? "on-voice-start" : "on-voice-end",
      autoListening ? { at } : { at, ms: at - autoListeningSince },
    );
  }
  autoWasListening = autoListening;
  // While Auto has the microphone the ear is live work: it is lifted out of the background and never lowered under load.
  const earLive = state?.mode === "auto" && !state?.paused && !state?.muted;
  if (earLive !== priority.isVoiceLive()) {
    if (earLive)
      for (const [pid, role] of trackedRoles)
        if (processPriority.EAR_ROLES.has(role)) inferenceYield.setRole(pid, "foreground");
    const moved = priority.setVoiceLive(earLive);
    if (!earLive) for (const pid of moved) inferenceYield.setRole(pid, "background");
  }
  if (state?.paused || state?.muted) stt.onMute(true);
  else if (trayResumeRequested) {
    // The renderer accepted the tray's Resume: only now does the speech worker listen again.
    trayResumeRequested = false;
    stt.onMute(false);
  }
  // Auto mode with the microphone on is the one live voice session: it pins the fast model and the speech worker
  // (electron/model-residency.cjs).
  const wasLive = residency.voiceSessionLive();
  residency.setVoiceMode(state?.mode);
  // Auto began or ended: the brain that is already loaded is held, or gets the time of its class back.
  if (wasLive !== residency.voiceSessionLive()) {
    const brain = voiceBrainTag();
    residency.setVoiceBrain(brain);
    void refreshOllamaHold([brain]);
  }
  residency.setMuted(Boolean(state?.paused || state?.muted));
  // Leaving Auto ends a realtime voice session (Auto is the only microphone session) and forgets its resumption handle.
  if (state && state.mode !== "auto") closeRealtimeVoice();
  // The live session holds the ear: the worker's own idle unload is off while it lasts (electron/stt.cjs setVoiceHold).
  void stt.setVoiceHold?.(residency.voiceEnginesWanted());
  // The fast model warms ahead of the first spoken turn, after the speech ear: entering Auto asks the ear for its status
  // (warm), and that call warms the model once the ear is loaded, so the two never load side by side.
  // The tray tooltip is the one status line the renderer computed (listeningStatus), so it agrees with the Auto bar.
  tray.setState({
    mode: state?.mode === "auto" ? "auto" : "manual",
    listening: Boolean(state?.listening),
    paused: Boolean(state?.paused),
    muted: Boolean(state?.muted),
    speaking: Boolean(state?.speaking),
    tooltip: typeof state?.tooltip === "string" ? state.tooltip : "",
  });
});
ipcMain.handle("voice:tray-state", () => tray.getState());

// ------------------------------------------------ 2D desktop companion --
// Additive feature: the transparent character overlay. It never talks to a
// model itself — everything it asks for is forwarded to the main window and
// runs through the existing brain, permission and billing pipeline.
const character = new CharacterController({
  log,
  devUrl: process.env.FRIDAY_DEV_URL,
  sendToMain: (channel, payload) => {
    if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
  },
});

ipcMain.handle("character:get", () => character.get());
ipcMain.handle("character:set", (_e, patch) => character.set(patch || {}));
ipcMain.handle("character:start", () => character.start());
ipcMain.handle("character:stop", () => {
  character.settings.enabled = false;
  character.save();
  return character.stop();
});
ipcMain.handle("character:restart", () => character.restart());
ipcMain.handle("character:reset-position", () => character.resetPosition());
ipcMain.handle("character:model", () => characterRuntime.modelPayload());
ipcMain.handle("character:texture", () => characterRuntime.textureData());
ipcMain.handle("character:health", () => characterRuntime.health());
ipcMain.handle("character:install", () => characterRuntime.install());
ipcMain.handle("character:repair", () => characterRuntime.repair());
ipcMain.handle("character:update", () => characterRuntime.update());
ipcMain.handle("character:remove", () => {
  const result = characterRuntime.remove();
  character.stop();
  return result;
});
ipcMain.handle("character:probe", (_e, probe) => characterRuntime.recordProbe(probe || {}));
// From the main window: real live FRIDAY state (action, emotion, lip-sync).
ipcMain.handle("character:publish", (_e, state) => character.publish(state || {}));
// From the overlay: user intent that must run through the real pipeline.
ipcMain.handle("character:ask", (_e, payload) =>
  character.forwardToMain("character:ask", payload || {}),
);
ipcMain.handle("character:command", (_e, payload) =>
  character.forwardToMain("character:command", payload || {}),
);
ipcMain.handle("character:drag", (_e, delta) => character.drag(delta || {}));
ipcMain.handle("character:interactive", (_e, on) => character.setInteractive(Boolean(on)));
ipcMain.handle("character:show-app", () => {
  showFridayWindow();
  return { ok: true };
});

// Bring the companion back after a restart, but only if the user turned it on.
// It is deliberately late and non-blocking: the main window and the kernel
// always come first.
app.whenReady().then(() => {
  if (!readinessTrace.backgroundWorkAllowed()) return;
  startupTasks.register({
    id: "voice-privacy-prune",
    phase: "idle",
    timeoutMs: 1000,
    readiness: false,
    run() {
      // Kept utterance clips older than the owner's retention (or all of them when it is off) go at every start.
      setTimeout(() => {
        try {
          voicePrivacy.pruneWavs();
        } catch (error) {
          log(`voice privacy: prune failed — ${String(error?.message || error)}`);
        }
      }, 7000);
    },
  });
  startupTasks.register({
    id: "character-autostart",
    phase: "idle",
    timeoutMs: 1000,
    readiness: false,
    run() {
      setTimeout(() => {
        try {
          if (character.load().enabled) character.apply();
        } catch (error) {
          log(`character: autostart failed — ${String(error?.message || error)}`);
        }
      }, 5000);
    },
  });
  // The fast chat model loads in the background once the PC has been calm for this tier's quiet time, and only for an
  // owner who has used a chat model before or picked one (electron/model-prewarm.cjs bootWarmDecision). A T0 PC never.
  startupTasks.register({
    id: "warm-chat-model",
    phase: "idle",
    timeoutMs: 1000,
    readiness: false,
    run() {
      const attempt = (left) => {
        try {
          const used = Object.keys(readSettings().modelUsage || {}).length > 0;
          const decision = require("./model-prewarm.cjs").bootWarmDecision({
            tier: scheduler.tier(),
            idleMs: Date.now() - lastInputAtMs,
            hasIntent: used || modelSelection().length > 0 || voiceComesFirst(),
          });
          if (decision.warm) warmFastChatModel();
          else if (decision.reason === "not-quiet" && left > 0) {
            const timer = setTimeout(
              () => attempt(left - 1),
              Math.min(decision.waitMs + 500, 60_000),
            );
            timer.unref?.();
          }
        } catch (error) {
          log(`warm chat model: ${String(error?.message || error)}`);
        }
      };
      attempt(3);
    },
  });
  void startupTasks.runPhase("idle", { budgetMs: IDLE_PHASE_BUDGET_MS });
});

// ------------------------------------------------------ neural voice (TTS) --
/** How much of one streamed line the owner check hears of her own voice: about 6 s at 24 kHz. */
const OWN_VOICE_KEEP_BYTES = 288000;
ipcMain.handle("voice:neural-status", () => neuralVoice.status(true));
ipcMain.handle("voice:neural-install", () => neuralVoice.install());
ipcMain.handle("voice:neural-voices", () => neuralVoice.voices());
ipcMain.handle("voice:neural-speak", (_e, payload) => neuralVoice.speak(payload || {}));
ipcMain.handle("voice:neural-speak-pcm", async (_e, payload) => {
  const spoken = await neuralVoice.speakPcm(payload || {});
  // What she just said teaches the owner check how she sounds, so her echo is never taken for him.
  if (spoken?.ok) voiceEnroll.noteOwnVoice({ ...spoken, voice: spoken.voiceId || spoken.voice });
  return spoken;
});
// The same voice heard while it is made: the frames go to the page that asked, the answer ends the stream.
ipcMain.handle("voice:neural-speak-stream", async (event, payload) => {
  const page = event.sender;
  const heard = [];
  let bytes = 0;
  let rate = 0;
  const done = await neuralVoice.speakPcmStream(payload || {}, (frame) => {
    if (page.isDestroyed()) {
      // The page is gone: nobody hears the rest.
      if (payload?.utt) void neuralVoice.cancelPcm({ utt: payload.utt });
      return;
    }
    page.send("voice:pcm-frame", frame);
    rate = frame.sampleRate || rate;
    if (bytes < OWN_VOICE_KEEP_BYTES) heard.push(frame.pcm);
    bytes += frame.pcm.length;
  });
  if (done?.ok && heard.length)
    voiceEnroll.noteOwnVoice({
      ...done,
      pcm: Buffer.concat(heard),
      sampleRate: rate,
      voice: done.voiceId,
    });
  return done;
});
ipcMain.handle("voice:neural-cancel-pcm", (_e, payload) => neuralVoice.cancelPcm(payload || {}));
ipcMain.handle("voice:echo-shadow", (_e, payload) => neuralVoice.echoShadow(payload || {}));
ipcMain.handle("voice:restart-tts", () =>
  voiceIpc.restartTts({ neuralVoice, scrubPaths: stt.scrubPaths }),
);
ipcMain.handle("voice:mic-access", () => voiceIpc.micAccessStatus({ systemPreferences }));

// ---- Permissions guide: reads Windows states, opens the exact Settings page, remembers "Not now". Never grants. ----
let permissionGuideShared = null;
function permissionGuide() {
  if (permissionGuideShared) return permissionGuideShared;
  const guideApi = require("./permission-guide.cjs");
  permissionGuideShared = guideApi.createGuide({
    file: path.join(app.getPath("userData"), guideApi.FILE_NAME),
    shell,
    systemPreferences,
    app,
    startupEnabled: () => loginItem.isEnabled(app),
    portable: PORTABLE_RUN,
    notificationSupported: require("electron").Notification?.isSupported?.(),
    speechReady: guideApi.createSpeechProbe({
      read: () => stt.status(false, { localOnly: true }),
    }),
    // With one graphics chip there is nothing to choose, so "no preference" is not a problem there (the Doctor row says the same).
    // The merged GPU state (electron/gpu-manager.cjs): the row is off only for a real problem, never for "Let Windows decide".
    gpuState: () => gpuStateNow(),
  });
  return permissionGuideShared;
}
let windowsPermissionReport = null;
function windowsPermissions() {
  const api = require("./windows-permissions.cjs");
  windowsPermissionReport ||= api.createReport({
    execFile: require("node:child_process").execFile,
    exe: PORTABLE_RUN ? "" : process.execPath,
    root: app.getPath("userData"),
  });
  return { api, report: windowsPermissionReport };
}
ipcMain.handle("permissions:report", async (_e, options) => {
  const { api, report } = windowsPermissions();
  const rows = await report.get({ refresh: Boolean(options?.refresh) });
  return {
    rows: rows.map((row) => ({ ...row, canOpen: Boolean(api.settingsPage(row.settingsId)) })),
  };
});
// Opens one Windows Settings page by catalog id; a renderer string is never handed to the shell.
ipcMain.handle("permissions:open-page", async (_e, id) => {
  if (process.platform !== "win32") return { ok: false, error: "not-windows" };
  const page = windowsPermissions().api.settingsPage(String(id || ""));
  if (!page) return { ok: false, error: "unknown-page" };
  try {
    await shell.openExternal(page);
    return { ok: true, page };
  } catch {
    return { ok: false, error: "open-failed", page };
  }
});
ipcMain.handle("permissions:list", () => permissionGuide().list());
ipcMain.handle("permissions:needs", (_e, id) => permissionGuide().needs(String(id || "")));
ipcMain.handle("permissions:open", (_e, id) => permissionGuide().open(String(id || "")));
ipcMain.handle("permissions:not-now", (_e, id) => permissionGuide().notNow(String(id || "")));
ipcMain.handle("permissions:first-run-done", () => permissionGuide().firstRunDone());
ipcMain.handle("permissions:clear-not-now", (_e, id) =>
  permissionGuide().clearNotNow(String(id || "")),
);
ipcMain.handle("voice:open-mic-privacy", (_e, url) =>
  voiceIpc.openMicPrivacySettings({ shell }, url),
);
// Push-to-talk toggle. A global shortcut reports a press and no release, so it
// toggles; hold-to-talk is the picked key inside the window. Registered only while
// the owner picked push-to-talk in Auto mode, released again when not, when the key
// changes, and on quit (electron/ptt-shortcut.cjs holds the one registration).
const pttShortcut = require("./ptt-shortcut.cjs").createPttShortcut({
  register: (accelerator, handler) =>
    require("electron").globalShortcut.register(accelerator, handler),
  unregister: (accelerator) => require("electron").globalShortcut.unregister(accelerator),
  onToggle: () => send("voice:ptt-toggle", {}),
});
function setPttShortcut(on, accelerator) {
  return pttShortcut.set(on === true, accelerator);
}
ipcMain.handle("voice:ptt-shortcut", (_e, on, accelerator) => setPttShortcut(on, accelerator));
app.on("will-quit", () => {
  setPttShortcut(false);
  telemetry.flushLogsSync();
});
ipcMain.handle("voice:duck", (_e, payload) => {
  const on = Boolean(payload && payload.on);
  return audioDuck.apply(on);
});
ipcMain.handle("voice:meeting", () => meetingWatch.status());
ipcMain.handle("voice:voiceprint-clear", () => voicePrivacy.deleteVoiceData());

// ------------------------------------------- the owner's own voice (Settings -> Voice) --
// Samples recorded in Settings become a voiceprint and a personal "Friday" template (electron/voice-enroll.cjs).
// Local only; "Forget my voice" removes everything; a match never approves an action.
ipcMain.handle("voice-enroll:status", () => voiceEnroll.statusFresh());
ipcMain.handle("voice-enroll:save-sample", (_e, payload) => voiceEnroll.saveSample(payload || {}));
ipcMain.handle("voice-enroll:delete-sample", (_e, id) => voiceEnroll.deleteSample(id));
ipcMain.handle("voice-enroll:read-sample", (_e, id) => voiceEnroll.readSample(id));
ipcMain.handle("voice-enroll:build", () => voiceEnroll.build());
ipcMain.handle("voice-enroll:score", (_e, payload) => voiceEnroll.score(payload || {}));
ipcMain.handle("voice-enroll:clear-recordings", () => voiceEnroll.clearRecordings());
ipcMain.handle("voice-enroll:forget", () => voiceEnroll.forget());
// Consent before a voice sample is stored, the retention of kept utterance clips, and "Delete my voice data"
// (electron/voice-privacy.cjs). No raw audio is kept unless the owner turns retention on.
ipcMain.handle("voice-privacy:status", () => voicePrivacy.status());
ipcMain.handle("voice-privacy:consent", () => voicePrivacy.grantConsent());
ipcMain.handle("voice-privacy:set-retention", (_e, payload) =>
  voicePrivacy.setRetention(payload || {}),
);
ipcMain.handle("voice-privacy:delete-all", () => voicePrivacy.deleteAll());

// ------------------------------------------- desktop speech-to-text (STT) --
// Real on-device transcription. Auto Mode sets localOnly so neither status
// discovery nor transcription can select a cloud provider.
/** Auto mode and dictation are starting: load the light chat model too, so the first answer is not a cold start. */
function warmFastChatModel() {
  // A speed-up, never worth memory: the prewarm policy of this PC's tier decides whether it runs at all, debounces it
  // (10 minutes per model), and skips it under pressure, on battery, while the app is lagging or after Stop everything.
  // It goes after the speech ear's own warm, so the ear is not slowed by a second model loading beside it.
  void stt
    .afterEarWarm(() => localChatTag())
    .then((tag) => {
      if (tag) modelPrewarm.request({ trigger: "voice-mode", tag, role: "fast" });
    })
    .catch(() => {
      /* warming is a speed-up, never a requirement */
    });
}
/**
 * The video memory the ear really takes: the card before its load and after it, with no chat model beside it. The plan
 * of the voice brain counts with this figure instead of its estimate from then on (setup-plan.cjs voiceBrainFor).
 */
async function measureEarLoad(warm) {
  const freeMb = async () => {
    const reading = await systemMonitor.refreshVram().catch(() => null);
    return Number(reading?.freeMb) || null;
  };
  const chatLoaded = () =>
    Boolean(
      governor?.status().resident.some((row) => row.role !== "speech" && row.role !== "embed"),
    );
  const before = chatLoaded() ? null : await freeMb();
  const answer = await warm();
  if (before !== null)
    void stt
      .afterEarWarm(async () => {
        const ear = await stt.status(false, { localOnly: true });
        if (ear?.ready !== true || ear.device !== "cuda" || chatLoaded()) return;
        const after = await freeMb();
        const gb = after === null ? 0 : (before - after) / 1024;
        if (!modelsApi.setEarVramGb?.(gb)) return;
        log(`the ear takes ${gb.toFixed(1)} GB of video memory`);
        writeSettingsAsync({ ...readSettings(), earVramGb: Math.round(gb * 10) / 10 });
        warmChatPlan(true);
      })
      .catch(() => undefined);
  return answer;
}

/**
 * The two warm-ups that start beside the kernel (electron/boot-warm.cjs): the speech ear and the fast chat model, each a
 * stage of the boot plan. Built on first use. Loading is not listening: the ear is the existing status warm (local only,
 * no microphone), the model goes through the same prewarm policy as every other warm.
 */
let bootWarmShared = null;
function bootWarmNow() {
  bootWarmShared ||= require("./boot-warm.cjs").createBootWarm({
    policy: () => scheduler.policy(),
    begin: bootBegin,
    report: boot,
    detail: bootDetail,
    milestone: (name) => scheduler.milestone(name),
    whenReady: fridayReady,
    halted: () => Boolean(governor?.status().halted),
    log: (line) => log(line),
    // What setup installed reaches the index the pages and the brain read: one background scan when the index is
    // missing or older than setup's ledger (runtime/setup-ledger.json), never forced, never while busy.
    inventory: {
      read: () => {
        const root = getWorkspaceRoot();
        return root ? installInventory.readInventory(root) : null;
      },
      setupAt: () => {
        const root = getWorkspaceRoot();
        try {
          return root ? fs.statSync(path.join(root, "runtime", "setup-ledger.json")).mtimeMs : null;
        } catch {
          return null;
        }
      },
      adoptedAt: () => Number(readSettings().inventoryAdoptedAt) || 0,
      markAdopted: (at) => writeSettingsAsync({ ...readSettings(), inventoryAdoptedAt: at }),
      allowed: () =>
        readinessTrace.backgroundWorkAllowed() && (!governor || governor.allowsPrefetch()),
      detect: async () => {
        const scan = await toolchain.detectTools({ force: false });
        await discoverLocalBuildsAsync().catch(() => []);
        await recordInventory(scan);
      },
      // A scan like the page's: the Install Manager, the Models page and the brain read the index again.
      announce: () => send("installer:catalog-changed", { reason: "scan", at: Date.now() }),
    },
    speech: {
      mode: () => voiceModeApi.mode(),
      // A warm never downloads a model: it runs only when a speech size is on disk (setup or the voice repair put it there).
      installed: () =>
        require("./voice-weights.cjs").installedSizes(paths.root() || "", fs.existsSync).length > 0,
      // The plan of this PC (size, card) reaches the worker before it starts, as the idle voice-plan task does later.
      plan: () => readVoiceBudget(),
      warm: () => {
        // The ear warmed at boot is not swept as idle before the window's first voice report (loading only).
        residency.setBootVoiceIntent?.(storedVoiceIntent());
        return measureEarLoad(() => stt.status(false, { localOnly: true, warm: true }));
      },
      peek: () => stt.status(false, { localOnly: true }),
      // The chat warm goes after the ear only when voice comes first (Auto, or hands-free); Chat mode warms the chat model.
      afterEarWarm: (fn) => stt.afterEarWarm(fn),
      earFirst: () => voiceComesFirst(),
    },
    // The same warm-up the window asks for when Auto starts (once a run), done while the owner waits anyway.
    speaker: {
      wanted: () => voiceComesFirst() && voiceModeApi.speakerMode() !== "cloud",
      installed: () =>
        require("./voice-weights.cjs")
          .voiceModelsOnDisk(paths.root() || "", fs.existsSync)
          .some((row) => row.kind === "tts"),
      warm: () => {
        // The privacy check of a spoken line builds its rules at the first one: that is not the first answer's turn.
        require("./privacy-firewall.cjs").classify("ready");
        return neuralVoice.speakPcm({ warm: true });
      },
    },
    model: {
      hasIntent: () =>
        Object.keys(readSettings().modelUsage || {}).length > 0 ||
        modelSelection().length > 0 ||
        // Auto was the last mode: the brain is needed with the first sentence, also on the first day.
        voiceComesFirst(),
      warm: () =>
        localChatTag()
          .then(
            (tag) =>
              new Promise((resolve) => {
                if (!tag) return resolve({ status: "skipped", reason: "no-local-model" });
                const asked = modelPrewarm.request({
                  trigger: "voice-mode",
                  tag,
                  role: "fast",
                  onSettled: resolve,
                });
                if (asked.status === "skipped") resolve(asked);
              }),
          )
          .catch(() => ({ status: "failed" })),
    },
  });
  return bootWarmShared;
}
/**
 * The Ollama chat model to warm for a surface: the owner's own pick for it, else what Ollama holds, ranked by the setup
 * plan of this PC (local-library): its voice brain for "voice" (the default), its best model for "chat". Null when that
 * surface is answered in the cloud only.
 */
async function localChatTag(surface = "voice") {
  const choice = routeChoice(surface);
  if (choice.mode === "cloud-only") return null;
  const picked = choice.ids.map(ollamaTagOfModel).find(Boolean);
  if (picked) return picked;
  const library = require("./local-library.cjs");
  let held = [];
  try {
    held = ((await modelsApi.ollamaModels()).models || []).map((m) => ({
      name: m.name,
      size: m.catalogue?.size,
    }));
  } catch {
    /* Ollama is not answering: the default row below is tried, as before */
  }
  let facts = null;
  try {
    facts = await currentHardwareFacts();
  } catch {
    /* no facts: every installed chat model counts */
  }
  return library.installedChatModel(held, { facts, surface })?.tag || null;
}

/**
 * The voice mode the window last stored (`friday.assistant.mode`) and its hands-free switch, read from the state store
 * before the window reports. Nothing stored reads as not Auto.
 */
function storedVoiceIntent() {
  const read = (name) => {
    try {
      return stateStore.readState(stateFile(name));
    } catch {
      return null;
    }
  };
  const mode = read("friday.assistant.mode");
  return {
    mode: typeof mode === "string" && mode ? mode.toLowerCase() : "auto",
    handsFree: read("friday.assistant.handsfree") === true,
  };
}
/**
 * Voice comes first at boot (the stored mode is Auto, or hands-free is on): the chat warm then waits for the ear. The
 * first start has no stored mode and opens in Auto.
 */
function voiceComesFirst() {
  const intent = storedVoiceIntent();
  return intent.mode === "auto" || intent.handsFree;
}
// Every speech download (first install, a size fetched while another listens, the engine package) reports
// through one sink, so the Auto window draws one bar from one event shape.
loadHooks.afterLoad("stt", (engine) =>
  engine.setProgressSink((payload) => {
    send("voice:stt-progress", {
      stage: String(payload?.stage || "download").slice(0, 16),
      model: String(payload?.model || "").slice(0, 32),
      status: String(payload?.status || "").slice(0, 120),
      progress: typeof payload?.progress === "number" ? payload.progress : null,
      gbDone: typeof payload?.gbDone === "number" ? payload.gbDone : null,
      gbTotal: typeof payload?.gbTotal === "number" ? payload.gbTotal : null,
      speedMbps: typeof payload?.speedMbps === "number" ? payload.speedMbps : null,
      etaSeconds: typeof payload?.etaSeconds === "number" ? payload.etaSeconds : null,
      host: String(payload?.host || "").slice(0, 80),
      error: String(payload?.error || "").slice(0, 200),
      updateAvailable: Boolean(payload?.updateAvailable),
      latest: String(payload?.latest || "").slice(0, 24),
    });
  }),
);
/** The speech ear's last status answer (stage, device, plan): the Auto cloud fill reads it without asking again. */
let lastEarStatus = null;
ipcMain.handle("voice:stt-status", (_e, request) => {
  const options = request && typeof request === "object" ? request : { force: Boolean(request) };
  const answer = stt.status(Boolean(options.force), {
    localOnly: options.localOnly,
    warm: Boolean(options.warm),
  });
  Promise.resolve(answer)
    .then((value) => {
      if (value && typeof value === "object") lastEarStatus = value;
    })
    .catch(() => {});
  // After the status call, so the speech warm it starts is already running and the chat model waits for it.
  if (options.warm) warmFastChatModel();
  return answer;
});
// The ear's named facts now (electron/stt.cjs earFactsNow): no probe, no ping, no load. The Auto strip polls it.
ipcMain.handle("voice:ear-facts", () => stt.earFactsNow());
ipcMain.handle("voice:stt-install", (_e, request) =>
  stt.install({ upgrade: Boolean(request?.upgrade) }),
);
ipcMain.handle("voice:transcribe", (e, payload) =>
  stt.transcribe(payload || {}, (partial) => {
    ipcTimeout.noteActivity();
    try {
      e.sender.send("voice:partial", partial);
    } catch {
      /* the window is already gone */
    }
  }),
);
ipcMain.handle("voice:score-turn", (_e, payload) => stt.scoreTurn(payload || {}));
ipcMain.handle("voice:cancel-transcribe", (_e, payload) => stt.cancelTranscribe(payload || {}));
// FRIDAY's own streaming ear (voice.streamEngine, off by default): local only, one stream, holds the turn gate.
ipcMain.handle("voice:stt-stream-open", (_e, payload) => stt.streamOpen(payload || {}));
ipcMain.handle("voice:stt-stream-warm", (_e, payload) => stt.streamWarm(payload || {}));
ipcMain.handle("voice:stt-stream-feed", (_e, payload) => stt.streamFeed(payload || {}));
ipcMain.handle("voice:stt-stream-close", (_e, payload) => stt.streamClose(payload || {}));

// ------------------------------------------ low-latency wake word (openWW) --
// The REAL detector when openWakeWord is installed with a model for the
// configured wake word; otherwise the renderer keeps the documented
// transcript-matching fallback and both are visible in Voice Diagnostics.
ipcMain.handle("voice:wake-status", (_e, payload) =>
  wakeEngine.status(payload?.wakeWord || "friday", Boolean(payload?.force)),
);
ipcMain.handle("voice:wake-install", () => wakeEngine.install());
ipcMain.handle("voice:wake-detect", (_e, payload) => wakeEngine.detect(payload || {}));
ipcMain.handle("voice:wake-frames", (_e, payload) => wakeEngine.scoreFrames(payload || {}));

// Real post-install verification of the voice runtime (imports + model load +
// a real neural voice), used by first-run and Voice Diagnostics.
async function runVoiceVerify(payload) {
  // Setup and the build stage weights outside the root; they move in first, so the first probe looks at the real folder.
  await adoptStagedDownloads(paths.root() || getWorkspaceRoot() || "");
  const facts = await currentHardwareFacts();
  // The speech kernel's own CUDA verdict (cuBLAS 12 and cuDNN 9 found); the driver alone never picks a GPU size.
  const cudaRuntimeReady = await stt.cudaRuntimeVerdict();
  const weights = require("./voice-weights.cjs");
  // The driver's card list is read asynchronously and remembered for a minute: never a blocking nvidia-smi here.
  await weights.refreshNvidiaSmi();
  // A check is read-only: `download` is never taken from the window, only the repair downloads.
  const { download: _ignored, loading: _asked, ...options } = payload || {};
  // While the live ear is loading, the check loads no second copy and spawns no test process beside it: its speech
  // rows read "skipped: speech model loading (stage, s)" (electron/voice-verify.cjs).
  let loading = null;
  if (stt.loadingNow?.()) {
    const now = await stt.status(false, { localOnly: true }).catch(() => null);
    loading = { stage: String(now?.stage || "loading"), seconds: Number(now?.stageSeconds) || 0 };
  }
  return voiceVerify.verifyVoiceRuntime({
    ...options,
    hardwareFacts: () => facts,
    nvidiaSmi: weights.cachedNvidiaSmi,
    cudaRuntimeReady,
    // The check tests the engine the app listens with: same device, and through the loaded worker when there is one.
    gpuEnv: stt.speechGpuEnv(),
    ...(loading ? { loadModel: false, loading } : {}),
    cudaBlocked: Boolean(stt.cudaBlocked?.()),
    cudaBlock: stt.cudaBlockInfo?.() || null,
    live: {
      resident: stt.residentEar,
      speakPcm: (request) => neuralVoice.speakPcm(request),
      transcribe: (request) => stt.transcribe(request),
    },
  });
}
ipcMain.handle("voice:verify", (_e, payload) => runVoiceVerify(payload));

// The one voice repair: it installs the speech engine and the voice engine, fetches the speech weights, awaits each
// step, streams real progress, and ends with the read-only check (see electron/voice-repair.cjs).
ipcMain.handle("voice:repair", (_e, request) =>
  require("./voice-repair.cjs").repairVoice(
    {
      steps: Array.isArray(request?.steps) ? request.steps.slice(0, 8) : [],
      size: typeof request?.size === "string" ? request.size.slice(0, 24) : "",
      upgrade: Boolean(request?.upgrade),
    },
    {
      stt,
      neuralVoice,
      // A CUDA load that ended the speech worker: the Install Manager row of the CUDA runtime libraries is repaired
      // first, through the same gate as the Install Manager's own button.
      cudaLibs: async () => {
        const id = "CUDA runtime libraries";
        const gated = await gatedToolJob({ id, action: "repair" });
        if (!gated.gate) return { ok: false, error: gated.error || "the install was not allowed" };
        return toolchain.runJob(
          { id, action: "repair", root: paths.root() || getWorkspaceRoot() },
          (event) => send("tools:progress", event),
        );
      },
      progress: (payload) => stt.reportProgress(payload),
      verify: () => runVoiceVerify({ loadModel: true }),
    },
  ),
);

// Cancel the running repair: the file in flight stops, the steps after it are skipped, and the read-only check still runs.
ipcMain.handle("voice:repair-cancel", () => require("./voice-repair.cjs").cancelVoiceRepair());

// What this PC can carry for speech (profile, speech size, resident cap), from Electron's own GPU answer plus Node's
// memory reading, and the Doctor repair that puts a previous verified voice model revision back.
async function readVoiceBudget() {
  const weights = require("./voice-weights.cjs");
  let gpuInfo = null;
  try {
    gpuInfo = await app.getGPUInfo("basic");
  } catch {
    /* no GPU answer: the budget is the CPU one */
  }
  const facts = await currentHardwareFacts();
  // The kernel's verdict when it answers (true or false); null when it could not answer in time, and then setup's fresh
  // GPU proof of this PC decides (voice-weights probeHardware). A CUDA load that ended the worker keeps it on the CPU.
  const cudaRuntimeReady = await stt.cudaRuntimeVerdict({ unknown: null });
  await weights.refreshNvidiaSmi();
  const probe = weights.probeHardware({
    gpuInfo,
    hardwareFacts: () => facts,
    nvidiaSmi: weights.cachedNvidiaSmi,
    cudaRuntimeReady,
    cudaBlocked: stt.cudaBlocked(),
  });
  const budget = weights.budgetForProbe(probe);
  // The profile's idle unload reaches both workers (the speech ear and the speaker).
  void stt.setSpeechProfile(budget, {
    cardVramGb: probe.gpu?.vramGb,
    computeCap: probe.gpu?.computeCap,
  });
  neuralVoice.setIdleUnloadMs(budget.idleUnloadMs);
  return { ok: true, ...budget };
}
// The first speech worker start waits a moment (3 s) for this plan, so it starts on the device the plan chose.
loadHooks.afterLoad("stt", (engine) => engine.setPlanSource(() => readVoiceBudget()));
// A GPU speech proof of setup or Doctor that passed after the speech card block was set clears that block, once.
loadHooks.afterLoad("stt", (engine) => {
  try {
    const proof = require("./voice-weights.cjs").readGpuSmoke(
      paths.root() || getWorkspaceRoot() || "",
    )?.proof;
    if (proof) engine.noteGpuProof?.({ ok: proof.ok === true, at: proof.at });
  } catch {
    /* no proof record: the block stands until it ends or the owner retries the card */
  }
});
ipcMain.handle("voice:budget", () => readVoiceBudget());
// Retry on GPU (the Auto strip and Voice diagnostics, shown only while the speech card block is set): the block is
// cleared and the live ear is warmed again on the card. Loading only: no microphone opens here.
ipcMain.handle("voice:retry-gpu", async () => {
  stt.clearCudaBlock();
  return { ok: true, status: await stt.status(true, { localOnly: true, warm: true }) };
});
ipcMain.handle("voice:restore", (_e, id) => {
  if (typeof id !== "string" || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(id)) {
    return { ok: false, revision: "", error: "unknown voice model id" };
  }
  try {
    return voiceVerify.restoreVoiceModel(id);
  } catch (error) {
    return { ok: false, revision: "", error: String(error?.message || error).slice(0, 200) };
  }
});

ipcMain.on("chat:send", (_event, request) => void startChat(request));
// Explicit multi-model collaboration. Never automatic: the renderer's Brain
// only asks for it on a real capability gap or an owner "second opinion".
ipcMain.handle("chat:parallel", async (_event, request) => {
  try {
    return await runParallelChat(request || {});
  } catch (error) {
    return { ok: false, error: String(error?.message || error), results: [] };
  }
});

ipcMain.on("chat:abort", (_event, requestId) => {
  stopChat(requestId);
  send("chat:done", { requestId, cancelled: true });
});

// -------------------------------------------------------------- plugins ---
// The plugin host only ever sees the workspace folder the user selected.
const pluginServices = {
  workspaceRoot: () => getWorkspaceRoot(),
  log: (message) => {
    telemetry.recordLog("info", "plugin", message);
  },
  emit: (event, payload) => send("plugin:event", { event, payload }),
  on: (event, handler) => {
    const channel = `plugin:host:${event}`;
    ipcMain.on(channel, handler);
    return () => ipcMain.removeListener(channel, handler);
  },
  kernel: (method, params) => kernelRequest(method, params),
  isHalted: () => ownerAutonomyState().halted === true,
  /** Is the owner's switch of a sense on? A plugin hears nothing of one that is off. */
  senseOn: (toggle) => ownerPrefToggle(toggle, false) === true,
  recordRun: (row) => recordCatalogRun(row),
  // What a plugin may ask of FRIDAY (electron/plugin-broker.cjs decides, from its permissions and the owner's yes).
  broker: {
    // Through the page's own notice queue, so its spacing, its per-minute cap and the bell apply.
    notify: ({ title, body, plugin }) => toolkitNotify(title, body, { caller: plugin }),
    desk: (service, op, args) => ownerDesk.request(service, op, args),
    kernel: (method, params) =>
      kernelReady
        ? kernelRequest(method, params, 15_000)
        : { ok: false, needsKernel: true, error: "FRIDAY's memory is not connected." },
    runTool: (id, args, { via, background, granted }) =>
      background
        ? unwatchedCall.run({ granted: granted ? id : "", by: via }, () =>
            invokeCatalogTool(id, args, { via }),
          )
        : invokeCatalogTool(id, args, { via }),
    quiet: () => pluginQuietReason(),
  },
  // Plugins run sandboxed by default. Electron main-process trust is granted
  // ONLY when the manifest asks for it and the owner approves it here — the
  // same explicit gate every other risky action goes through.
  approveHostAccess: async ({ id, name, permissions, path: dir }) => {
    const target = liveWin();
    if (!target) return false;
    const { response } = await dialog.showMessageBox(target, {
      type: "warning",
      buttons: ["Run sandboxed", "Grant full access"],
      defaultId: 0,
      cancelId: 0,
      title: "Plugin asks for full system access",
      message: `Give the plugin \u201c${name || id}\u201d Electron main-process access?`,
      detail:
        `Permissions requested: ${(permissions || []).join(", ") || "electron"}\n` +
        `Folder: ${dir}\n\n` +
        "Full access lets this plugin do anything FRIDAY can do on this PC. " +
        "Choosing \u201cRun sandboxed\u201d keeps it isolated in its own process.",
    });
    return response === 1;
  },
};

/** Why a plugin's notice waits now: a call or meeting is on, or the owner's quiet hours. */
function pluginQuietReason() {
  if (senseFeed?.inMeeting?.()) return "a meeting is on";
  if (ownerPrefToggle("quietHours", false) !== true) return null;
  const minutes = (value, fallback) => {
    const read = /^(\d{1,2}):(\d{2})$/.exec(String(value || ""));
    return read ? Number(read[1]) * 60 + Number(read[2]) : fallback;
  };
  const from = minutes(ownerPrefField("quietStart", "22:00"), 22 * 60);
  const to = minutes(ownerPrefField("quietEnd", "07:00"), 7 * 60);
  const at = new Date().getHours() * 60 + new Date().getMinutes();
  const quiet = from <= to ? at >= from && at < to : at >= from || at < to;
  return quiet ? "quiet hours" : null;
}

/**
 * Before a plugin is switched on the owner reads what it asks for, in plain words, and says yes or no once; the yes holds
 * for exactly that (electron/plugin-store.cjs). A plugin that asks for nothing special needs no question.
 * @returns {Promise<{ok: true} | {ok: false, declined: true, error: string}>}
 */
async function confirmPluginGrant(id) {
  const roots = capabilityRoots();
  const wanted = plugins.grantRequest(roots, id);
  if (!wanted) return { ok: true };
  const target = liveWin();
  const declined = {
    ok: false,
    declined: true,
    error: `You did not allow what “${wanted.name}” asks for, so it stays off.`,
  };
  if (!target) return declined;
  const answer = await toolGate.askWithTimeout(async (signal) => {
    const { response } = await dialog.showMessageBox(target, {
      type: wanted.risk === "exec" ? "warning" : "question",
      buttons: ["Allow and turn on", "Cancel"],
      defaultId: 1,
      cancelId: 1,
      title: "Turn on this plugin?",
      message: `“${wanted.name}” asks for your permission`,
      detail: [
        ...wanted.permissions.map((entry) => `- ${entry.label}: it ${entry.meaning}.`),
        ...(wanted.uses.length
          ? [
              `- It uses these tools: ${wanted.uses.join(", ")}. By itself it may run the ones that read, and the ones ` +
                "in this list that change a file or a setting. Anything stronger still asks you.",
            ]
          : []),
        ...(wanted.events.length ? ["", `It works when: ${wanted.events.join("; ")}.`] : []),
        "",
        "You can turn it off at any time. If it asks for more later, FRIDAY asks you again.",
      ].join("\n"),
      signal,
    });
    return { granted: response === 0 };
  });
  if (answer.granted !== true) return declined;
  if (ownerAutonomyState().halted === true)
    return {
      ok: false,
      halted: true,
      error: "Stop everything is on. Resume FRIDAY to turn it on.",
    };
  const saved = plugins.setGrant(roots, wanted.id, true);
  return saved.ok ? { ok: true } : { ok: false, error: saved.error };
}

ipcMain.handle("plugins:list", () => plugins.list(capabilityRoots(), pluginServices));
/** The one table of permissions and the one table of events, for the page and for whoever writes a plugin. */
ipcMain.handle("plugins:facts", () => {
  const { PERMISSIONS, describe } = require("./plugin-permissions.cjs");
  return {
    ok: true,
    permissions: describe(Object.keys(PERMISSIONS)),
    events: require("./plugin-events.cjs")
      .describeEvents()
      .map((event) => ({
        ...event,
        // What the owner's Test sends when he changes nothing.
        sample: require("./plugin-events.cjs").samplePayload(event.hook),
        senseOn: event.sense ? ownerPrefToggle(event.sense, false) === true : null,
      })),
  };
});
/** Takes back, or asks again for, what the owner allowed a plugin. Only FRIDAY's own window. */
ipcMain.handle("plugins:grant", async (e, id, allowed) => {
  if (!fromMainWindow(e)) return { ok: false, error: "Only FRIDAY's own window may do that." };
  const done =
    allowed === true
      ? await confirmPluginGrant(String(id || ""))
      : plugins.setGrant(capabilityRoots(), String(id || ""), false);
  if (done.ok) send("capabilities:changed", { id: String(id || "") });
  return done;
});
ipcMain.handle("plugins:check-updates", (_e) => plugins.checkUpdates(capabilityRoots()));
ipcMain.handle("plugins:insights", () => plugins.insights(capabilityRoots()));
ipcMain.handle("plugins:load", (_e, id) => plugins.load(capabilityRoots(), id, pluginServices));
ipcMain.handle("plugins:reload", (_e, id) => plugins.load(capabilityRoots(), id, pluginServices));
ipcMain.handle("plugins:unload", (_e, id) => plugins.unload(id));
ipcMain.handle("plugins:set-enabled", async (_e, id, enabled) => {
  if (enabled) {
    const allowed = await confirmPluginGrant(String(id || ""));
    if (!allowed.ok) return allowed;
  }
  const done = plugins.setEnabled(capabilityRoots(), id, enabled);
  if (done.ok) send("capabilities:changed", { id: done.id, enabled: Boolean(enabled) });
  return done;
});
// A command of a plugin goes the way of every tool call: the one gate, Stop everything and the run log.
ipcMain.handle("plugins:invoke", async (_e, id, command, args) => {
  const done = await invokeCatalogTool(`${String(id || "")}#${String(command || "")}`, args);
  return done.ok ? { ok: true, result: done.value ?? null, untrusted: true } : done;
});
ipcMain.handle("plugins:tools", () => plugins.toolCatalog(capabilityRoots()));
/** The owner runs one event of one plugin himself: what it was not allowed yet is asked like any tool call. */
const authorizePluginHook = async ({ id, name, hook, risk, payload }) => {
  const verdict = await gateToolCall(`plugin:${id}:${hook}`, risk, payload || {}, {
    policyKeys: [id],
    prompt: `Let the plugin “${name || id}” run for “${hook}” once?`,
  });
  return { ok: verdict.allowed, granted: verdict.allowed };
};
ipcMain.handle("plugins:dispatch", (_e, hook, payload, options) => {
  const pluginId =
    options && (options.pluginId || options.id) ? String(options.pluginId || options.id) : "";
  // A run is told from the run log, once, after it ended and with how it ended; the page's own word of it is not needed.
  if (!pluginId && require("./plugin-events.cjs").FROM_RUN_LOG.has(String(hook)))
    return { ok: true, hook: String(hook), fired: [], logged: true };
  return plugins.dispatch(
    capabilityRoots(),
    hook,
    payload && typeof payload === "object" ? payload : {},
    {
      // A plugin that is off runs only when the owner names it (its Test); an event never wakes one.
      allowDisabled: Boolean(pluginId && options.allowDisabled),
      test: Boolean(pluginId && options.test),
      pluginId,
      services: pluginServices,
      ...(pluginId ? { authorizeHook: authorizePluginHook } : {}),
    },
  );
});

// ---- Tool permission gate ---------------------------------------------------
// A renderer call may NOT approve itself. Every `tool.exec` reaching the kernel
// is stripped of any caller-supplied approval, checked against the owner's
// stored policy (and an approval prompt when the policy says "ask") and only
// then carries a signed, single-use authorization the kernel can verify.
let toolRiskCache = { at: 0, risk: new Map() };

/** Re-reads the kernel's tool tiers (at most once a minute); the toolkit actions' effective tiers follow them. */
async function refreshKernelToolRisk() {
  if (Date.now() - toolRiskCache.at <= 60_000) return;
  try {
    const listed = await kernelRequest("tool.list", {}, 8000);
    toolRiskCache = {
      at: Date.now(),
      risk: new Map((listed?.tools || []).map((t) => [t.name, t.risk])),
    };
    const before = capabilityIndex.kernelRiskVersion?.();
    capabilityIndex.setKernelRisk?.(listed?.tools || []);
    // The Tools page, the router and the voice path re-read the effective tiers once the kernel has named them.
    if (before !== capabilityIndex.kernelRiskVersion?.())
      send("capabilities:changed", { kernelRisk: true });
  } catch {
    /* keep the previous map; unknown tools stay at the strictest tier */
  }
}

async function toolRisk(name) {
  await refreshKernelToolRisk();
  return toolRiskCache.risk.get(name) || "exec";
}

function toolPolicy() {
  const stored = readSettings().toolPolicy;
  return stored && typeof stored === "object" ? stored : {};
}

function persistToolDecision(name, risk, granted, remember) {
  if (!remember) return;
  // Owner rules cannot be turned off: never persist allow for write/exec.
  if (granted && risk !== "safe") return;
  writeSettingsAsync({
    ...readSettings(),
    toolPolicy: { ...toolPolicy(), [name]: granted ? "allow" : "deny" },
  });
}

/**
 * A permission question needs the owner, so when the window is hidden or in the background it is brought to their
 * attention: shown without taking focus, the taskbar button flashes, and a native notice says what is waiting.
 */
function routeToolAskNotice(target, name) {
  try {
    if (!target.isVisible()) target.showInactive();
    if (target.isFocused()) return;
    target.flashFrame(true);
    const { Notification } = require("electron");
    if (!Notification.isSupported()) return;
    const note = new Notification({
      title: "FRIDAY needs your permission",
      body: `Allow “${String(name).slice(0, 80)}”? Open FRIDAY to answer. No answer counts as no.`,
    });
    note.on("click", () => {
      try {
        target.show();
        target.focus();
      } catch {
        /* the window is gone; the question already ended */
      }
    });
    note.show();
  } catch {
    /* the question itself still shows */
  }
}

/**
 * A toolkit action's own approval question with its `{key}` placeholders filled from the call's arguments. The values
 * are the caller's data: shown as plain text, one line, cut short, never read as anything else. No prompt gives "".
 */
function fillApprovalPrompt(prompt, args) {
  const text = typeof prompt === "string" ? prompt.trim() : "";
  if (!text) return "";
  const values = args && typeof args === "object" ? args : {};
  return text
    .replace(/\{([A-Za-z_][\w]*)\}/g, (_match, key) => {
      const value = values[key];
      // A list of files is named, not hidden: the owner approves what he can read.
      if (Array.isArray(value) && value.length && value.every((item) => typeof item !== "object")) {
        const names = value.slice(0, 5).map((item) =>
          String(item)
            .replace(/[\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, "")
            .replace(/[\u0000-\u001f\u007f]+/g, " ")
            .trim()
            .slice(0, 80),
        );
        return names.join(", ") + (value.length > 5 ? ` and ${value.length - 5} more` : "");
      }
      if (value === undefined || value === null || typeof value === "object") return "…";
      const plain = String(value)
        .replace(/[\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, "")
        .replace(/[\u0000-\u001f\u007f]+/g, " ")
        .trim();
      return plain.length > 120 ? `${plain.slice(0, 119)}…` : plain || "…";
    })
    .slice(0, 600);
}

async function askOwnerForTool(name, risk, args, prompt = "") {
  const target = liveWin();
  if (!target) return { granted: false, remember: false };
  routeToolAskNotice(target, name);
  plugins.emitEvent("on-approval", { id: name, risk, stage: "asked", at: Date.now() });
  // No answer is no: the question ends by itself (and closes) after the deadline.
  const answer = await toolGate.askWithTimeout(async (signal) => {
    const { response, checkboxChecked } = await dialog.showMessageBox(target, {
      type: "warning",
      buttons: ["Allow once", "Deny"],
      defaultId: 1,
      cancelId: 1,
      title: "FRIDAY needs your permission",
      message: (typeof prompt === "string" && prompt) || `Allow FRIDAY to run “${name}”?`,
      detail: toolAuthority.describe(name, risk, args),
      checkboxLabel: "Remember this choice for this tool",
      checkboxChecked: false,
      signal,
    });
    return { granted: response === 0, remember: Boolean(checkboxChecked) };
  });
  plugins.emitEvent("on-approval", {
    id: name,
    risk,
    stage: "answered",
    granted: answer.granted === true,
    at: Date.now(),
  });
  return answer;
}

const RISK_RANK = { safe: 0, write: 1, exec: 2 };

/** The stricter of two risk tiers; an unknown tier counts as exec, and a missing one is ignored. */
function strongerRisk(a, b) {
  const tier = (value) => (value in RISK_RANK ? value : "exec");
  if (b === undefined || b === null || b === "") return tier(a);
  return RISK_RANK[tier(a)] >= RISK_RANK[tier(b)] ? tier(a) : tier(b);
}

/**
 * The owner's stored choice across every name one call goes by (a toolkit action `T#a`, its toolkit `T`, its legacy
 * ids, a kernel tool name): a deny anywhere wins, then an ask, then an allow. Nothing stored gives "".
 */
function strictestStoredChoice(keys, policy) {
  const stored = keys.map((key) => policy[key]).filter(Boolean);
  if (stored.includes("deny")) return "deny";
  if (stored.includes("ask")) return "ask";
  if (stored.includes("allow")) return "allow";
  return "";
}

/**
 * A "never" or "ask me" the owner gave to an item that a bigger one took over since: the bigger one does more than he
 * said no to, so it asks. A rule on what ships today says more and wins. "" when there is none.
 */
function ruleOfOldName(keys, policy) {
  const roots = capabilityRoots();
  const old = Object.keys(policy).filter((id) => policy[id] !== "allow" && !keys.includes(id));
  return old.some((id) =>
    // Skills were asked about by their short id.
    (id.includes("/") ? [id] : [`skills/custom/${id}`, `skills/core/${id}`]).some((full) => {
      const now = capabilityIndex.currentId(roots, full);
      return now !== full && keys.includes(now);
    }),
  )
    ? "ask"
    : "";
}

/** Set around a call nobody is watching: `granted` is the one action the owner allowed it, or "", `by` who makes it. */
const unwatchedCall = new (require("node:async_hooks").AsyncLocalStorage)();

/**
 * The other name a rule may have for an item ("plugin:<id>:<event>" too), or "": the one of up to 1.3.5.7 for a shipped item
 * that moved, and for his own copy of a shipped one what he said about that one, but never its Allow.
 */
function otherRuleName(key, policy) {
  const [, head, id, tail] = /^(plugin:|)([^:]*)(.*)$/s.exec(String(key || ""));
  const other = require("./legacy-items.cjs").otherKey(getWorkspaceRoot(), id);
  const name = other ? `${head}${other}${tail}` : "";
  const isCopy = Boolean(require("./friday-contract.cjs").shippedIdOf(id));
  return isCopy && policy[name] === "allow" ? "" : name;
}

/** What the owner's rules, his autonomy dial and Stop everything say about one call, before any question. */
function weighToolCall(name, risk, policyKeys = []) {
  const tier = strongerRisk(risk);
  const policy = toolPolicy();
  const today = [name, ...(Array.isArray(policyKeys) ? policyKeys : [])].map(String);
  // A rule he set for the id an item had before holds for it until he sets one for the id of today.
  const before = today.filter((key) => !policy[key]).map((key) => otherRuleName(key, policy));
  const keys = [...new Set([...today, ...before])].filter(Boolean);
  const stored = strictestStoredChoice(keys, policy) || ruleOfOldName(keys, policy);
  let owned = toolAuthority.decide(name, tier, stored ? { [name]: stored } : {});
  for (const key of keys) owned = applyOwnerPermissionOverlay(key, tier, owned);
  const state = ownerAutonomyState();
  const gated = toolGate.gateDecision({
    risk: tier,
    decision: owned,
    dial: state.dial,
    halted: state.halted,
    stored,
  });
  return { tier, keys, stored, gated };
}

// The owner's one yes for the listed changes of a workflow (workflow-plan.cjs): each stands for one exact call.
const workflowPlans = require("./workflow-plan.cjs").createWorkflowPlans();

/**
 * The one gate every tool call passes, whatever runs it (a kernel tool, a catalog toolkit action, a skill, a module).
 * The owner's stored rules and permission toggles decide first; the autonomy dial then applies
 * (electron/tool-gate.cjs): at Full a write or exec call runs without a prompt, a stopped FRIDAY refuses it, anything
 * else asks, and a question nobody answers is no. A late Allow after Stop everything no longer runs it. A stored allow
 * never covers write or exec (tool-authority.cjs). `policyKeys` are the other names the same call goes by.
 */
async function gateToolCall(name, risk, args, { policyKeys = [], prompt = "", planArgs } = {}) {
  const { tier, keys, stored, gated } = weighToolCall(name, risk, policyKeys);
  const haltedReason = `Stop everything is on, so “${name}” was not run. Resume FRIDAY to run it.`;
  if (gated.decision === "deny") {
    return {
      allowed: false,
      risk: tier,
      halted: gated.reason === "halted",
      reason:
        gated.reason === "halted"
          ? haltedReason
          : `“${name}” is blocked by your permission settings.`,
    };
  }
  const alone = unwatchedCall.getStore();
  if (gated.decision === "ask" && alone) {
    // Work nobody is watching (a plugin that heard an event) opens no question. What the owner allowed for exactly this
    // action when he switched the plugin on covers a change of a file or a setting; never a program, never a control of
    // the PC, never an action he set to ask, never under "Ask every time", and never another action that this one starts.
    const covered =
      Boolean(alone.granted) &&
      ownerAutonomyState().dial !== "ask" &&
      keys.includes(alone.granted) &&
      tier === "write" &&
      stored !== "ask" &&
      !keys.some((key) => toolModelBridge.isPcControl(key));
    return covered
      ? { allowed: true, risk: tier, asked: true }
      : {
          allowed: false,
          risk: tier,
          needsOwner: true,
          reason: `“${name}” needs your yes, so it was not run by itself.`,
        };
  }
  if (gated.decision === "ask" && stored !== "ask" && workflowPlans.take(keys, planArgs || args))
    return { allowed: true, risk: tier, asked: true };
  if (gated.decision === "ask") {
    const answer = await askOwnerForTool(name, tier, args || {}, prompt);
    persistToolDecision(name, tier, answer.granted, answer.remember);
    // Stop everything may have been pressed while the question was open: a late "allow" no longer runs it.
    if (answer.granted && ownerAutonomyState().halted === true) {
      return { allowed: false, risk: tier, halted: true, reason: haltedReason };
    }
    if (!answer.granted) {
      return {
        allowed: false,
        risk: tier,
        timedOut: answer.timedOut === true,
        reason: answer.timedOut
          ? `No answer in time, so “${name}” was not run.`
          : `You denied “${name}”.`,
      };
    }
    return { allowed: true, risk: tier, asked: true };
  }
  if (gated.reason === "full-autonomy") {
    log(`tool ${name} (${tier}) allowed without a prompt: autonomy is Full`);
  }
  return { allowed: true, risk: tier, asked: false };
}

/**
 * The gate every kernel tool call passes before the kernel sees it: `gateToolCall`, then a signed authorization.
 * What the dial never covers stays: the app's own shutdown and restart always ask, and an allowed call still carries
 * a signed authorization bound to its exact arguments, so the kernel's argument policy and its secret and credential
 * refusals apply at every dial. `minRisk` raises the tier (a toolkit action may be stricter than its kernel tool);
 * `policyKeys` adds the toolkit names the owner may have set a rule on.
 */
async function authorizeToolCall(name, args, options = {}) {
  if (appLifecycle.alwaysAsk(name)) {
    if (unwatchedCall.getStore())
      return {
        allowed: false,
        risk: "exec",
        needsOwner: true,
        reason: `“${name}” needs your yes, so it was not run by itself.`,
      };
    // Stop everything holds here too, before the question and after it (a late Allow no longer runs it).
    const halted = {
      allowed: false,
      risk: "exec",
      reason: `Stop everything is on, so “${name}” was not run. Resume FRIDAY to run it.`,
    };
    if (ownerAutonomyState().halted === true) return halted;
    const answer = await askOwnerForTool(name, "exec", args || {});
    if (!answer.granted) {
      return { allowed: false, risk: "exec", reason: `You denied “${name}”.` };
    }
    if (ownerAutonomyState().halted === true) return halted;
    return { allowed: true, risk: "exec", authorization: null, desktop: true };
  }
  const risk = strongerRisk(await toolRisk(name), options.minRisk);
  const verdict = await gateToolCall(name, risk, args, {
    policyKeys: options.policyKeys,
    prompt: options.prompt,
    planArgs: options.planArgs,
  });
  if (!verdict.allowed) return verdict;
  if (risk === "safe" && !verdict.asked) return { allowed: true, authorization: null, risk };
  return {
    allowed: true,
    risk,
    authorization: toolAuthority.issue(TOOL_AUTHORITY_SECRET, {
      tool: name,
      args: args || {},
      risk,
      requester: "desktop",
    }),
  };
}

// Kernel call for non-streaming features (history, memory, runner).
//
// The renderer may only reach an explicitly allowlisted method, and it can
// never supply its own approval: the authorization is minted here, by the
// owner-backed policy, or not at all.
/** The voice self-heal never restarts the AI service in the first three minutes after the app started. */
const VOICE_HEAL_KERNEL_QUIET_MS = 3 * 60_000;
ipcMain.handle("kernel:restart", async (_e, reason) => {
  const heal = reason === "voice-heal";
  if (heal) {
    // A heal that finds the service answering its health probe has nothing to repair: it must not restart a working service.
    if (process.uptime() * 1000 < VOICE_HEAL_KERNEL_QUIET_MS) {
      return { ok: true, skipped: "starting" };
    }
    try {
      const response = await fetch(`http://${KERNEL_HOST}:${KERNEL_PORT}/health`, {
        signal: AbortSignal.timeout(1500),
      });
      if (response.ok) return { ok: true, skipped: "healthy" };
    } catch {
      /* it does not answer: the restart is what the heal asked for */
    }
  }
  await restartKernel({ reason: heal ? "voice-heal" : "manual" });
  return { ok: true };
});

/**
 * The FRIDAY Core row (its loopback endpoint and this launch's key) is written by the main process alone, through
 * `coreKernelRequest` in models.cjs. A renderer call that adds or syncs a model with that id is refused.
 */
function touchesCoreRow(name, payload) {
  const isCore = (row) =>
    String((row && row.id) || "")
      .trim()
      .toLowerCase() === "friday-core";
  if (name === "model.add" || name === "model.remove") return isCore(payload);
  if (name === "model.sync")
    return Array.isArray(payload && payload.models) && payload.models.some(isCore);
  return false;
}

ipcMain.handle("kernel:rpc", async (_e, method, params) => {
  const name = String(method || "");
  if (!kernelMethods.isAllowedKernelMethod(name))
    return { ok: false, error: `kernel method not allowed: ${name}`, denied: true };
  const payload = params && typeof params === "object" ? { ...params } : {};
  for (const field of kernelMethods.CALLER_FORBIDDEN_FIELDS) delete payload[field];
  // The page never decides that a paid model may be used: only the main process says `explicitPaid`.
  if (name === "model.route_generation") delete payload.explicitPaid;
  if (touchesCoreRow(name, payload))
    return { ok: false, error: "the FRIDAY Core model is managed by the desktop", denied: true };
  if (name === "chat.complete" || name === "chat.stream") {
    const privacy = await confirmKernelChat(payload, name);
    if (!privacy.allowed)
      return { ok: false, error: privacy.message, privacyBlocked: true, denied: true };
    // Only mark confirmed when the firewall treated this as an external send
    // (the owner was asked, or connected+non-sensitive auto-sent). A local
    // guess must not stamp confirmation onto a later cloud fallback.
    payload.privacyConfirmed = Boolean(privacy.decision?.external);
    if (!payload.routeMode && !payload.route_mode) {
      payload.routeMode = modelRouteMode();
    }
  }
  if (name === "tool.exec" && appLifecycle.isAppControl(payload.name)) {
    const verdict = await authorizeToolCall(String(payload.name || ""), payload.args || {});
    if (!verdict.allowed) {
      return { ok: false, error: verdict.reason, risk: "exec", denied: true };
    }
    if (String(payload.name) === appLifecycle.APP_SHUTDOWN) {
      void shutdownFriday("approved-tool");
    } else {
      void restartFriday("approved-tool");
    }
    return { ok: true, accepted: true, desktop: true };
  }
  if (name === "tool.exec") {
    const verdict = await authorizeToolCall(String(payload.name || ""), payload.args || {});
    if (!verdict.allowed)
      return { ok: false, error: verdict.reason, risk: verdict.risk, denied: true };
    if (verdict.authorization) payload.authorization = verdict.authorization;
  }
  // Before the first-run folder choice there is no kernel to ask: answer with a typed envelope instead of a thrown
  // error (a stack trace in the log and a rejected promise in the page on every first start).
  if (!paths.root() && !kernelReady && !kernel) {
    return { ok: false, reason: "no-root", error: "No FRIDAY folder has been selected yet." };
  }
  return kernelRequest(name, payload);
});

ipcMain.handle("permissions:tool-policy", () => ({
  policy: toolPolicy(),
  defaults: toolAuthority.RISK_DEFAULT,
}));
ipcMain.handle("permissions:set-tool-policy", (_e, name, decision) => {
  const next = { ...toolPolicy() };
  // One rule for one item: a moved one keeps the name it has in the record, so an older version still reads it.
  const older = String(name).includes("/core/") && !next[name] ? otherRuleName(name, next) : "";
  const key = next[older] ? older : name;
  if (!toolAuthority.DECISIONS.includes(decision)) delete next[key];
  else next[key] = decision;
  writeSettingsAsync({ ...readSettings(), toolPolicy: next });
  return { policy: next };
});

// ---- Phone companion (local network only) ----------------------------------
// The kernel binds to the LAN only while this is on, so flipping it needs a
// restart of the local service; the existing restart notice carries that.
ipcMain.handle("companion:get", () => ({
  enabled: Boolean(readSettings().companionEnabled),
}));
ipcMain.handle("companion:cognize-ack", (_e, sessionId) => ({
  ok: sendSessionKernel("companion.cognize_ack", { sessionId: String(sessionId || "") }),
}));
ipcMain.handle("companion:cognize-done", (_e, payload) => {
  const data = payload && typeof payload === "object" ? payload : {};
  return {
    ok: sendSessionKernel("companion.cognize_done", {
      sessionId: String(data.sessionId || ""),
      text: data.text ? String(data.text) : "",
      error: data.error ? String(data.error) : "",
    }),
  };
});
ipcMain.handle("companion:set", (_e, enabled) => {
  const next = Boolean(enabled);
  const current = Boolean(readSettings().companionEnabled);
  if (next !== current) {
    writeSettingsAsync({ ...readSettings(), companionEnabled: next });
    noteRestartRequired(next ? "phone companion enabled" : "phone companion disabled");
  }
  return { enabled: next };
});

// The renderer owns ONE navigation/feature registry (src/lib/friday/navigation.ts).
// It is published here so the phone companion builds its menu from the same
// list instead of hardcoding sections. New feature → new phone entry, free.
ipcMain.handle("companion:publish-features", (_e, payload) => {
  const list = Array.isArray(payload)
    ? payload
    : Array.isArray(payload?.features)
      ? payload.features
      : [];
  const caps = Array.isArray(payload?.capabilities) ? payload.capabilities : [];
  const live =
    payload && typeof payload === "object" && payload.live && typeof payload.live === "object"
      ? payload.live
      : undefined;
  try {
    const target = path.join(paths.ensureDir("config"), "companion-features.json");
    // The renderer republishes on every capability-registry notification, and
    // most of those carry the SAME list. Writing regardless — with a fresh
    // `at` timestamp — changed the file every time, so the workspace watcher
    // fired and the "config reloaded" toast reappeared forever. The file is
    // now written ONLY when its meaningful content really differs, and the
    // volatile timestamp is gone so identical content stays byte-identical.
    // Coarse live state (voice / doctor / connectors) rides in this same file
    // so the phone reads one source of truth; the watcher ignores this path.
    const body = JSON.stringify(
      { features: list, capabilities: caps, ...(live ? { live } : {}) },
      null,
      2,
    );
    const wrote = paths.writeIfChanged(target, body);
    return { ok: true, count: list.length, capabilities: caps.length, unchanged: !wrote };
  } catch (error) {
    return { ok: false, error: error.message };
  }
});

/**
 * FIRST-RUN BOOTSTRAP STATE.
 *
 * Backed by <root>/config/first-run.json, so the flag survives restarts and
 * upgrades and the real setup pass never runs twice.
 */
function firstRunFile() {
  // Never create <userData>/config/first-run.json before the Setup-written
  // root is known — that would make a later real root look like a first run,
  // or worse, mark bootstrap complete in the fallback store.
  if (!paths.root() && !getWorkspaceRoot()) return null;
  return path.join(paths.ensureDir("config"), "first-run.json");
}

ipcMain.handle("first-run:state", async () => {
  await rootReady;
  const file = firstRunFile();
  if (!file) return { completed: false, completedAt: null, version: null, steps: [] };
  try {
    const raw = fs.readFileSync(file, "utf8");
    const saved = JSON.parse(raw);
    return {
      completed: Boolean(saved?.completed),
      completedAt: saved?.completedAt ?? null,
      version: saved?.version ?? null,
      steps: Array.isArray(saved?.steps) ? saved.steps : [],
    };
  } catch {
    return { completed: false, completedAt: null, version: null, steps: [] };
  }
});

ipcMain.handle("first-run:complete", (_e, payload) => {
  const file = firstRunFile();
  if (!file) return { ok: false, error: "No FRIDAY folder has been selected yet." };
  const next = {
    completed: true,
    completedAt: Date.now(),
    version: productVersion(),
    steps: Array.isArray(payload?.steps) ? payload.steps : [],
  };
  try {
    fs.writeFileSync(file, JSON.stringify(next, null, 2), "utf8");
    return { ok: true, state: next };
  } catch (error) {
    return { ok: false, error: error.message };
  }
});

// Off-LAN access. Off by default; private device network only (see
// electron/remote-access.cjs for the exact exposure this creates).
ipcMain.handle("companion:remote-get", async () => {
  let phones = 0;
  try {
    const status = await kernelRequest("companion.status", {}, 6000);
    phones = (status?.phones || []).length;
  } catch {
    phones = 0;
  }
  return remoteAccess.state({
    enabled: Boolean(readSettings().companionRemoteEnabled),
    port: KERNEL_PORT,
    pairedPhones: phones,
  });
});
ipcMain.handle("companion:remote-set", async (_e, enabled) => {
  const next = Boolean(enabled);
  if (next !== Boolean(readSettings().companionRemoteEnabled)) {
    writeSettingsAsync({ ...readSettings(), companionRemoteEnabled: next });
  }
  let phones = 0;
  try {
    const status = await kernelRequest("companion.status", {}, 6000);
    phones = (status?.phones || []).length;
  } catch {
    phones = 0;
  }
  return remoteAccess.state({ enabled: next, port: KERNEL_PORT, pairedPhones: phones });
});

ipcMain.handle("telemetry:snapshot", () => telemetry.snapshot());
ipcMain.handle("telemetry:clear", () => telemetry.clearLogs());
ipcMain.handle("telemetry:files", () => telemetry.listFiles());
ipcMain.handle("telemetry:read-file", (_e, rel) => telemetry.readLogFile(rel));

ipcMain.handle("app:version", () => productVersion());

ipcMain.handle("app:paths", () => ({
  install: path.dirname(app.getPath("exe")),
  userData: app.getPath("userData"),
  workspace: getWorkspaceRoot(),
  // The recorded FRIDAY folder that could not be reached (drive not connected, folder moved), when there is one.
  staleWorkspace: getWorkspaceRoot() ? null : staleWorkspaceRoot,
  // Setup could not finish the Python runtime (the reason it recorded), until the AI service runs.
  setupPending: setupPendingReason,
  canonical: paths.describe(),
  checkout: paths.checkoutGuard(getWorkspaceRoot()),
  kernelPort: KERNEL_PORT,
  portable: PORTABLE_RUN,
  portableHome: portableMode.home || "",
}));
ipcMain.handle("boot:steps", () => bootSteps);
// Plan, every step so far and the process start in one call, so the first paint already has all three.
ipcMain.handle("boot:snapshot", () => ({
  plan: currentBootPlan(),
  steps: bootSteps,
  startedAt: bootTracker.startedAt,
  now: Date.now(),
}));
// Why this launch is a launch and which stages the boot screen waits for (fixed before the window exists).
let bootPlanState = null;
// It carries the PC's tier (T0 to T3, as the start-up scheduler has it now): a small PC gets no decorative motion.
const currentBootPlan = () => ({
  ...(bootPlanState || bootPlan.planFor("start", { startedAt: bootTracker.startedAt })),
  tier: scheduler.tier(),
});
ipcMain.handle("boot:plan", currentBootPlan);
// The boot screen's "Open logs": the start-up log folder only, opened in Explorer.
ipcMain.handle("boot:open-logs", async () => {
  const file = startupLogFile();
  if (!file) return { ok: false };
  const error = await shell.openPath(path.dirname(file));
  return { ok: !error };
});

// The desktop declares the open conversation so a phone turn joins it.
ipcMain.handle("session:set-active", async (_e, sessionId) => {
  try {
    return await kernelRequest("session.active", { sessionId: String(sessionId || "main") }, 8000);
  } catch (error) {
    return { sessionId: null, error: error.message };
  }
});

ipcMain.handle("bridge:config", () => ({
  url: `ws://${KERNEL_HOST}:${KERNEL_PORT}/bridge`,
  token: BRIDGE_TOKEN,
}));

ipcMain.handle("workspace:get", async () => {
  await rootReady;
  return getWorkspaceRoot();
});

// ------------------------------------------------------------ preferences --
// Canonical settings file. Stored inside the workspace so a reinstall or an
// update keeps every knob the user set; userData is the fallback when no
// workspace has been picked yet.
function preferencesFile() {
  return paths.preferencesFile();
}

// The newest settings the page sent. A save reaches the disk a moment later (it no longer blocks the window), so a
// check made right after a change reads this copy, not a file that may still hold the previous body.
let latestPreferences = null;
// The edge-tts privacy gate in neural-voice.cjs reads this same newest copy (the file may still hold the old body).
loadHooks.afterLoad("neural-voice", (engine) =>
  engine.setPreferencesReader(() => latestPreferences),
);
function ownerPrefToggle(key, fallback) {
  try {
    const raw = latestPreferences || settingsCache.get(preferencesFile(), null);
    const value = raw && raw.toggles ? raw.toggles[key] : undefined;
    return typeof value === "boolean" ? value : fallback;
  } catch {
    return fallback;
  }
}

function ownerPrefField(key, fallback) {
  try {
    const raw = latestPreferences || settingsCache.get(preferencesFile(), null);
    const value = raw && raw.fields ? raw.fields[key] : undefined;
    return typeof value === "string" ? value : fallback;
  } catch {
    return fallback;
  }
}

let senseFeed = null;

function ensureSenses() {
  if (senseFeed) return senseFeed;
  const { createSenseFeed, readForegroundTitleAsync } = require("./sense-feed.cjs");
  const clips = require("./clipboard-history.cjs");
  let power = null;
  try {
    power = require("electron").powerMonitor || null;
  } catch {
    power = null;
  }
  senseFeed = createSenseFeed({
    powerMonitor: power,
    now: () => Date.now(),
    foregroundTitle: () => readForegroundTitleAsync(),
    readClipboard: () => {
      try {
        const { clipboard } = require("electron");
        return clipboard && typeof clipboard.readText === "function" ? clipboard.readText() : "";
      } catch {
        return "";
      }
    },
    online: () => {
      try {
        const { net } = require("electron");
        if (net && typeof net.isOnline === "function") return Boolean(net.isOnline());
        return Boolean(net && net.online);
      } catch {
        return false;
      }
    },
    idle: () => {
      try {
        const monitor = require("electron").powerMonitor;
        const idleFn = monitor && monitor.getSystemIdleTime;
        return typeof idleFn === "function" && idleFn() >= 60;
      } catch {
        return false;
      }
    },
    calendarTitles: () => {
      try {
        const root = getWorkspaceRoot();
        if (!root) return [];
        const file = path.join(root, "memory", "calendar-cache.txt");
        if (!fs.existsSync(file)) return [];
        return String(fs.readFileSync(file, "utf8"))
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean)
          .slice(0, 5);
      } catch {
        return [];
      }
    },
    noteClip: (text, at) => {
      try {
        const root = getWorkspaceRoot();
        if (!root) return;
        clips.note(root, text, at);
      } catch (error) {
        log(`clipboard sense: ${error?.message || error}`);
      }
    },
    watchFolders: (folders) => {
      try {
        const root = getWorkspaceRoot();
        if (!root) return;
        if (ownerPrefToggle("repoWatch", true) === false) return;
        if (!watcher && (!folders || folders.length === 0)) return;
        startWatching(root, folders);
      } catch (error) {
        log(`sense folders: ${error?.message || error}`);
      }
    },
    emit: (raw) => {
      try {
        send("senses:event", { ...raw, hour: new Date().getHours() });
      } catch (error) {
        log(`sense emit: ${error?.message || error}`);
      }
      plugins.noteSense(raw);
    },
    event: (hook, payload) => plugins.emitEvent(hook, payload),
    downloadsDir: () => {
      try {
        return app.getPath("downloads");
      } catch {
        return "";
      }
    },
    meeting: () => meetingWatch.status(),
  });
  return senseFeed;
}

let appliedStartupChoice;
function applyOwnerPreferenceEffects(value) {
  try {
    const toggles =
      value && value.toggles && typeof value.toggles === "object" ? value.toggles : {};
    const fields = value && value.fields && typeof value.fields === "object" ? value.fields : {};
    // The sign-in entry is written to the registry: only when the choice changed, not on every settings save.
    if (
      !PORTABLE_RUN &&
      typeof toggles.startup === "boolean" &&
      toggles.startup !== appliedStartupChoice
    ) {
      appliedStartupChoice = toggles.startup;
      loginItem.setEnabled(app, Boolean(toggles.startup));
    }
    const target = liveWin();
    if (target && typeof toggles.alwaysOnTop === "boolean") {
      target.setAlwaysOnTop(Boolean(toggles.alwaysOnTop));
    }
    if (toggles.repoWatch === false) {
      if (watcher) {
        watcher.stop();
        watcher = null;
      }
    } else if (toggles.repoWatch === true && !watcher) {
      startWatching(getWorkspaceRoot());
    }
    if (fields.sampleSeconds != null && fields.sampleSeconds !== "") {
      systemMonitor.setSampleMs(Number(fields.sampleSeconds) * 1000);
    }
    ensureSenses().apply(toggles, fields);
    void coreWiring.apply(toggles.brainCoreEnabled);
    if (toggles.llamaRunnerEnabled !== appliedLlamaRunner) {
      appliedLlamaRunner = toggles.llamaRunnerEnabled;
      void mainRunner.settle();
    }
  } catch (error) {
    log(`preference side effects: ${error?.message || error}`);
  }
}

function applyOwnerPermissionOverlay(name, risk, decision) {
  if (risk === "safe" && ownerPrefToggle("safeTools", true) === false && decision === "allow") {
    return "ask";
  }
  if (
    ownerPrefToggle("installApproval", true) &&
    /(^|[:.])(install|download)/i.test(String(name || "")) &&
    decision === "allow"
  ) {
    return "ask";
  }
  if (
    ownerPrefToggle("pcControlApproval", true) &&
    toolModelBridge.isPcControl(name) &&
    decision === "allow"
  ) {
    return "ask";
  }
  return decision;
}

ipcMain.handle("prefs:get", () => {
  // A damaged settings file (a write cut off by a power loss or a crash) falls back to the last good copy
  // instead of silently resetting every setting.
  const { value, source } = safeWrite.readJsonSafe(preferencesFile(), null);
  if (source === "backup") log("settings file was damaged; the last good copy was used");
  return value;
});

// persistQueue (declared beside readSettings) carries these saves too.
ipcMain.handle("prefs:set", async (_e, value) => {
  if (!value || typeof value !== "object") throw new Error("Invalid preferences payload.");
  const file = preferencesFile();
  latestPreferences = value;
  applyOwnerPreferenceEffects(value);
  // Keep speech on this PC turned on: a realtime voice session closes at once and its resumption handle is dropped.
  if (value?.voice?.privacyMode === true) closeRealtimeVoice();
  return persistQueue.submit("prefs", value, {
    write: async (body, { shouldCommit }) =>
      safeWrite.writeJsonSafeAsync(file, body, 2, { shouldCommit }),
    writeSync: (body) => {
      safeWrite.writeJsonSafe(file, body);
      return true;
    },
    onError: (error) => log(`settings were not saved: ${error?.message || error}`),
  });
});

ipcMain.on("window:busy", (_e, busy) => {
  app.__fridayBusy = Boolean(busy);
});

ipcMain.handle("security:encryption", async () => {
  try {
    const credentials = require("./credentials.cjs");
    return { available: Boolean(await credentials.encryptionAvailableAsync()) };
  } catch {
    return { available: false };
  }
});

ipcMain.handle("window:open-devtools", () => {
  const target = liveWin();
  if (!target) return false;
  target.webContents.openDevTools({ mode: "detach" });
  return true;
});

ipcMain.handle("window:set-always-on-top", (_e, enabled) => {
  const target = liveWin();
  if (!target) return false;
  const on = Boolean(enabled);
  target.setAlwaysOnTop(on);
  return on;
});

// ------------------------------------------------------- voice model files --
// Imported voice models live beside the other workspace resources so a
// reinstall or an update keeps them. Only the file name is trusted from the
// renderer; the destination directory is always FRIDAY's own resources folder.
function voicesDir() {
  return paths.ensureDir("voices");
}

function insideVoicesDir(candidate) {
  const dir = voicesDir();
  const resolved = path.resolve(String(candidate || ""));
  return resolved.startsWith(path.resolve(dir) + path.sep) ? resolved : null;
}

const VOICE_FILE_MAX_BASE64 = 80 * 1024 * 1024;
ipcMain.handle("voice:import", (_e, payload) => {
  const name = String(payload?.name || "").trim();
  const data = String(payload?.dataBase64 || "");
  if (!name || !data) throw new Error("Voice import needs a file name and its contents.");
  const safe = path
    .basename(name)
    .replace(/[^a-zA-Z0-9._-]/g, "_")
    .slice(0, 120);
  if (!safe) throw new Error("Unsupported voice file name.");
  if (data.length > VOICE_FILE_MAX_BASE64)
    throw new Error("The voice file is too big (60 MB at most).");
  // His file of the same name is never written over: the new one gets a number.
  const { name: stem, ext } = path.parse(safe);
  let target = path.join(voicesDir(), safe);
  for (let n = 2; fs.existsSync(target); n += 1)
    target = path.join(voicesDir(), `${stem}-${n}${ext}`);
  fs.writeFileSync(target, Buffer.from(data, "base64"), { flag: "wx" });
  return { path: target, name: path.basename(target), size: fs.statSync(target).size };
});

// His own voices for FRIDAY: checked and made on this PC (electron/own-voices.cjs).
const ownVoices = require("./own-voices.cjs").createOwnVoices({
  dir: () => path.join(voicesDir(), "library"),
  temp: () => paths.ensureDir("cache"),
  ask: (payload, timeoutMs) => neuralVoice.askWorker(payload, timeoutMs),
});
ipcMain.handle("voice:own-list", () => ownVoices.list());
ipcMain.handle("voice:own-check", (_e, payload) => ownVoices.check(payload || {}));
ipcMain.handle("voice:own-make", (_e, payload) => ownVoices.make(payload || {}));
ipcMain.handle("voice:own-rename", (_e, payload) => ownVoices.rename(payload?.id, payload?.label));
ipcMain.handle("voice:own-remove", (_e, id) => ownVoices.remove(id));
ipcMain.handle("voice:own-sample", (_e, id) => ownVoices.sample(id));
ipcMain.handle("voice:own-export", async (_e, id) => {
  const found = ownVoices.exportable(id);
  if (!found.ok) return found;
  const picked = await dialog.showSaveDialog(liveWin(), {
    title: "Save this voice",
    defaultPath: found.name,
    filters: [{ name: "Sound", extensions: ["wav"] }],
  });
  if (picked.canceled || !picked.filePath) return { ok: false, code: "cancelled", reason: "" };
  await fs.promises.copyFile(found.file, picked.filePath);
  return { ok: true, name: path.basename(picked.filePath) };
});

/** A file of the kernel folder: the packed copy, else the one of this checkout. */
function kernelFile(...parts) {
  const packed = path.join(process.resourcesPath || "", "kernel", ...parts);
  return fs.existsSync(packed) ? packed : path.join(__dirname, "..", "kernel", ...parts);
}

// Make a voice from words: the optional kit of electron/voice-designer.cjs, built on first use.
let voiceDesignerShared = null;
function voiceDesigner() {
  if (voiceDesignerShared) return voiceDesignerShared;
  const designer = require("./voice-designer.cjs");
  voiceDesignerShared = designer.createVoiceDesigner({
    root: () => paths.root(),
    temp: () => paths.ensureDir("cache"),
    script: () => kernelFile("voice_designer.py"),
    governor,
    halted: () => Boolean(governor?.status?.().halted),
    vramGb: () => Number(routingHardwareFacts()?.vramGb) || 0,
    // Half of the real cores: the window, her voice and his work go on beside it.
    threads: () => Number(routingHardwareFacts()?.cpu?.physicalCores) / 2,
    started: (child) => {
      appLifecycle.trackOwned("voice designer", child, "python voice_designer.py");
      try {
        const osApi = require("node:os");
        osApi.setPriority(child.pid, osApi.constants.priority.PRIORITY_BELOW_NORMAL);
      } catch {
        /* it ended already, or the system refused: it runs at the usual priority */
      }
    },
    stopChild: (child) => appLifecycle.stopChild(child),
    emit: (event) => send("voice:designer-progress", event),
    keep: (made) => ownVoices.makeDesigned(made),
    log: (line) => log(line),
  });
  return voiceDesignerShared;
}
ipcMain.handle("voice:designer-status", () => voiceDesigner().status());
ipcMain.handle("voice:designer-design", (_e, payload) => voiceDesigner().design(payload || {}));
ipcMain.handle("voice:designer-cancel", () => voiceDesigner().cancel());
ipcMain.handle("voice:designer-save", (_e, payload) => voiceDesigner().save(payload || {}));
ipcMain.handle("voice:designer-drop", () => voiceDesigner().drop());

ipcMain.handle("voice:remove", (_e, filePath) => {
  const resolved = insideVoicesDir(filePath);
  if (!resolved) return false;
  try {
    fs.rmSync(resolved, { force: true });
    return true;
  } catch {
    return false;
  }
});

ipcMain.handle("voice:list", () => {
  try {
    return fs
      .readdirSync(voicesDir(), { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => {
        const full = path.join(voicesDir(), entry.name);
        return { path: full, name: entry.name, size: fs.statSync(full).size };
      });
  } catch {
    return [];
  }
});

// ----------------------------------------------------------- durable state --
// Chat history, memory, brain state, model choices and the task ledger are
// mirrored to real files so they survive cache clears, reinstalls and updates.
function stateFile(namespace) {
  const safe = String(namespace || "")
    .replace(/[^a-zA-Z0-9._-]/g, "_")
    .slice(0, 120);
  if (!safe) throw new Error("Invalid state namespace.");
  return paths.stateFile(safe);
}

// Identity of the store the renderer may cache. Answered synchronously so the
// renderer can compare it before any engine reads its browser copy; a mismatch
// means that copy belongs to a different (or deleted) FRIDAY folder.
/** Counts the changes of the FRIDAY folder, and which count each page was loaded under. */
let folderEpoch = 0;
const pageEpochs = new Map();
/** A page loaded for the folder before still holds that folder's chats: what it saves must not reach the new one. */
const isPageOfOldFolder = (sender) => (pageEpochs.get(sender?.id) ?? folderEpoch) !== folderEpoch;

/** The id of the store in the FRIDAY folder, or null while there is no folder: then the page keeps what it has. */
function storeIdentity() {
  try {
    const record = paths.hasRoot() ? paths.storageIdentity({ create: true }) : null;
    return record ? { id: record.id, root: record.root || null } : null;
  } catch {
    return null;
  }
}

ipcMain.on("state:identity", (event) => {
  if (event.sender?.id !== undefined) pageEpochs.set(event.sender.id, folderEpoch);
  event.returnValue = storeIdentity();
});

ipcMain.handle("state:identity", () => storeIdentity());

async function readStateNamespace(namespace) {
  try {
    const file = stateFile(namespace);
    // A save of this file that is still on its way lands first, so a read never sees an older body.
    await persistQueue.idle(file);
    return stateStore.readState(file);
  } catch {
    return null;
  }
}

ipcMain.handle("state:get", (_e, namespace) => readStateNamespace(namespace));

/**
 * Every stored body of the folder at once: `{ [namespace]: body }`. The page asks for it while it loads, and only when its
 * browser copy belongs to another folder or could not hold everything (src/lib/friday/persist.ts alignWithRoot).
 */
function readAllStates() {
  const out = {};
  try {
    const dir = path.dirname(paths.stateFile("x"));
    for (const name of fs.readdirSync(dir)) {
      if (!name.startsWith("friday.") || !name.endsWith(".json")) continue;
      const body = stateStore.readState(path.join(dir, name));
      if (body !== null) out[name.slice(0, -".json".length)] = body;
    }
  } catch {
    /* no folder yet: there is nothing to take */
  }
  return out;
}
ipcMain.on("state:all", (event) => {
  event.returnValue = paths.hasRoot() && !isPageOfOldFolder(event.sender) ? readAllStates() : {};
});

/**
 * Several namespaces in one round trip: the page used to ask for each one on its own at start-up, one IPC call (and one
 * wait on the main process) per store. Answers `{ [namespace]: body | null }`; a bad name or an unreadable file reads
 * as null, exactly like `state:get`. At most 32 names.
 */
ipcMain.handle("state:getMany", async (_e, namespaces) => {
  const names = (Array.isArray(namespaces) ? namespaces : [])
    .map((name) => String(name))
    .slice(0, 32);
  const bodies = await Promise.all(names.map((name) => readStateNamespace(name)));
  const out = {};
  names.forEach((name, index) => {
    out[name] = bodies[index];
  });
  return out;
});

ipcMain.handle("state:set", async (event, namespace, value) => {
  if (isPageOfOldFolder(event.sender)) return false;
  const file = stateFile(namespace);
  await fs.promises.mkdir(path.dirname(file), { recursive: true });
  const result = await persistQueue.submit(file, value, {
    write: (body, { shouldCommit }) =>
      stateStore.commitStateAsync(file, body, { now: Date.now(), shouldCommit }),
    writeSync: (body) => stateStore.commitState(file, body, { now: Date.now() }),
    onError: (error) =>
      log(`state ${path.basename(file)} was not saved: ${error?.message || error}`),
  });
  return Boolean(result && (result === true || result.ok));
});

/**
 * Forget what the owner forgot in the saved copies too: the state file, its `.bak` and its set-aside `.corrupt-*` copies lose
 * every row with one of `ids` or exactly one of `texts` (case and spacing folded). Nothing else in the file changes.
 */
ipcMain.handle("state:scrub", async (_e, namespace, spec) => {
  const ids = new Set(
    (Array.isArray(spec?.ids) ? spec.ids : []).filter((id) => typeof id === "string").slice(0, 500),
  );
  const fold = (text) =>
    String(text || "")
      .toLowerCase()
      .replace(/\s+/g, " ")
      .trim();
  const texts = new Set(
    (Array.isArray(spec?.texts) ? spec.texts : [])
      .filter((text) => typeof text === "string")
      .map(fold)
      .filter((text) => text.length >= 8)
      .slice(0, 500),
  );
  if (!ids.size && !texts.size) return { dropped: 0, files: 0 };
  try {
    mcpServer.forgetMatching(mcpServer.deskServer(), { ids: [...ids], texts: [...texts] });
  } catch (error) {
    log(`MCP memory was not scrubbed: ${error?.message || error}`);
  }
  const file = stateFile(namespace);
  const needles = [...ids, ...[...texts].map((text) => JSON.stringify(text).slice(1, -1))];
  return stateStore.scrubState(
    file,
    (row) => (typeof row.id === "string" && ids.has(row.id)) || texts.has(fold(row.text)),
    { rawNeedles: needles },
  );
});

/**
 * The memory vault: the words of a personal-sensitive memory row, sealed with the OS keystore
 * (electron/memory-vault.cjs). The renderer's row is a stub; only these three calls and `status` touch the words.
 */
const memoryVault = require("./memory-vault.cjs");
const memoryVaultFile = () => paths.file("memory", "sensitive.vault.json");
ipcMain.handle("memory-vault:status", () => memoryVault.status());
/**
 * The nightly memory consolidator's files: the "before" copy of every row a run touched (memory/consolidations) and
 * the day's summary (memory/summaries). One atomic write per call; names and kinds are checked in the module.
 */
const memoryConsolidationFiles = require("./memory-consolidation-files.cjs");
const consolidationFolder = (kind) => paths.file("memory", kind);
ipcMain.handle("memory-consolidation:write", (_e, kind, name, body) =>
  memoryConsolidationFiles.write(consolidationFolder, kind, name, body),
);
ipcMain.handle("memory-consolidation:read", (_e, kind, name) =>
  memoryConsolidationFiles.read(consolidationFolder, kind, name),
);
ipcMain.handle("memory-consolidation:list", (_e, kind) =>
  memoryConsolidationFiles.list(consolidationFolder, kind),
);

ipcMain.handle("memory-vault:get", (_e, ids) => memoryVault.get(memoryVaultFile(), ids));
ipcMain.handle("memory-vault:set", (_e, id, entry) =>
  memoryVault.set(memoryVaultFile(), id, entry),
);
ipcMain.handle("memory-vault:delete", (_e, ids) => memoryVault.remove(memoryVaultFile(), ids));

ipcMain.handle("workspace:pick", async () => {
  const result = await dialog.showOpenDialog(liveWin(), {
    title: "Select your FRIDAY workspace folder",
    properties: ["openDirectory", "createDirectory"],
    defaultPath: getWorkspaceRoot() || app.getPath("home"),
  });
  if (result.canceled || !result.filePaths[0]) return null;
  return result.filePaths[0];
});

/**
 * Whether two paths name one folder: both go through realpath, and on Windows the case is folded, so `c:\friday` and
 * `C:\FRIDAY` are the same folder and picking it again is not a move onto itself. A path that cannot be read
 * compares as written. `platform` and `realpath` are injectable.
 */
function sameWorkspaceFolder(
  a,
  b,
  { platform = process.platform, realpath = fs.realpathSync.native } = {},
) {
  const real = (value) => {
    const resolved = path.resolve(String(value));
    try {
      return path.resolve(realpath(resolved));
    } catch {
      return resolved;
    }
  };
  const [left, right] = [real(a), real(b)];
  return platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;
}

/**
 * Real copy (not a reference) of his data into the new folder, compared file by file (electron/root-move.cjs). The
 * old folder is only read. The AI service holds the open database there, so it stops first; when the copy did not work it
 * starts again on the old folder, which is still the one in use.
 */
async function migrateWorkspaceData(from, to) {
  paths.ensureStructure(to);
  send("workspace:migrate", { phase: "start", from, to });
  const stopped = await stopKernel();
  const report = stopped
    ? await rootMove.copyOwn(from, to, {
        idle: () => persistQueue.drain(),
        onProgress: (step) =>
          send("workspace:migrate", { phase: "copy", folder: step.folder, from, to }),
      })
    : { ok: false, from, to, copied: [], failed: [{ folder: "*", error: KERNEL_NOT_STOPPED }] };
  if (report.ok) {
    const more = [
      report.setAside ? `what lay there under the same names is in ${report.setAside}` : "",
      report.stays?.length ? `not copied, only in the old folder: ${report.stays.join(", ")}` : "",
      ...(report.notes || []),
    ].filter(Boolean);
    log(
      `the FRIDAY data was copied to ${to} (${report.files} files, compared). The folder before, ${from}, was left in place` +
        (more.length ? `; ${more.join("; ")}` : ""),
    );
    return report;
  }
  log(
    `the FRIDAY folder was not changed: the data could not be fully copied to ${to} ` +
      `(${report.failed.map((row) => `${row.folder}: ${row.error}`).join("; ")}). ${from} is intact and still in use.`,
  );
  send("workspace:migrate", { phase: "failed", ...report });
  void restartKernel();
  return report;
}

/** The pages load again for another folder: their copies of chats and settings belong to the folder before. */
function reloadPages(done) {
  for (const page of BrowserWindow.getAllWindows()) {
    const contents = page.webContents;
    if (contents.isDestroyed() || !pageEpochs.has(contents.id)) continue;
    // The page listens once its shell is up, which is after the document has loaded.
    if (done && page === win)
      contents.once("did-finish-load", () =>
        setTimeout(() => send("workspace:migrate", done), 2500),
      );
    contents.reload();
  }
}

let changingFolder = false;

/**
 * Makes `resolvedRoot` the FRIDAY folder. With "copy" his data goes there first and everything else happens only after
 * it arrived whole; otherwise the folder stays as it was. Answers the folder in use.
 */
async function changeFridayFolder(resolvedRoot, { previousRoot = null, decision = "fresh" } = {}) {
  if (changingFolder) throw new Error("The FRIDAY folder is being changed already.");
  changingFolder = true;
  try {
    const moving = decision !== "fresh";
    let copied = null;
    if (decision === "copy") {
      copied = await migrateWorkspaceData(previousRoot, resolvedRoot);
      if (!copied.ok) return previousRoot;
    }
    if (moving) folderEpoch += 1;
    setWorkspaceRoot(resolvedRoot);
    // The app lies in a folder of its own: it is told where his data is now, or that it is back.
    const beside = PORTABLE_RUN ? "" : paths.ownRoot({ execPath: process.execPath });
    for (const old of [previousRoot, beside, resolvedRoot])
      if (old) rootMove.settle(old, resolvedRoot, { copied: Boolean(copied) });
    await primeSecretStores(resolvedRoot);
    screenVision.setRoot(resolvedRoot);
    camera.setRoot(resolvedRoot);
    // Answer the first-run screen straight away. Creating the layout, starting
    // the watcher and restarting the kernel all touch the disk, so they run
    // after the reply instead of blocking the UI thread while the user waits.
    setImmediate(async () => {
      try {
        // One canonical layout, created through the path service.
        paths.ensureStructure(resolvedRoot);
        ensureCanonicalConfig(resolvedRoot);
        ensureRootFiles(resolvedRoot, { version: productVersion() });
        // The new root gets the same data steps as a first boot, before the kernel restarts. They never throw.
        await runDataBootSteps(resolvedRoot);
        modelCheckState.last = null;
        modelCheckState.settled = false;
        await adoptStagedDownloads(resolvedRoot);
        // A different root means different models, keys and endpoints: never
        // serve the previous folder's cached catalogue.
        routableCache = { at: 0, models: [] };
        providerHealth.clear();
        void rebuildRootIndexes(resolvedRoot);
        startWatching(resolvedRoot);
        initSelfMaintenance(resolvedRoot);
        restartKernel();
        if (moving) reloadPages(copied && { phase: "done", ...copied });
      } catch (error) {
        log(`workspace setup failed: ${error?.stack || error}`);
        send("workspace:migrate", {
          phase: "failed",
          from: previousRoot,
          to: resolvedRoot,
          failed: [{ folder: "*", error: error?.message || String(error) }],
        });
      }
    });
    return resolvedRoot;
  } finally {
    changingFolder = false;
  }
}

ipcMain.handle("workspace:set", async (_e, root) => {
  if (typeof root !== "string" || !root.trim() || !path.isAbsolute(root)) {
    throw new Error("Choose a valid absolute folder path.");
  }
  const resolvedRoot = path.resolve(root.trim());
  const stat = await fs.promises.stat(resolvedRoot).catch(() => null);
  if (!stat || !stat.isDirectory()) {
    throw new Error("The selected folder does not exist or cannot be opened.");
  }
  const previousRoot = getWorkspaceRoot();
  const moving = Boolean(previousRoot) && !sameWorkspaceFolder(previousRoot, resolvedRoot);
  // Copying is never silent: the user decides between copying the previous
  // folder's data, using the new folder as it is, or staying where they are.
  let decision = moving ? "reuse" : "fresh";
  const held = moving ? paths.describeExisting(previousRoot) : [];
  if (held.length) {
    const { response } = await dialog.showMessageBox(liveWin(), {
      type: "question",
      buttons: ["Copy my data", "Use the new folder as-is", "Cancel"],
      defaultId: 0,
      cancelId: 2,
      title: "Change FRIDAY folder",
      message: `Copy your existing FRIDAY data to ${resolvedRoot}?`,
      detail:
        `${previousRoot} contains: ${held.join(", ")}.\n` +
        "Nothing is deleted from the old folder either way.",
    });
    if (response === 2) return previousRoot;
    if (response === 0) decision = "copy";
  }
  return changeFridayFolder(resolvedRoot, { previousRoot, decision });
});

/** A copy to another folder that was cut (a power cut, a full disk): the old folder is still in use, and he is asked once a start. */
async function offerUnfinishedMove(root) {
  const cut = rootMove.unfinished(root);
  if (!cut || process.env.FRIDAY_READINESS || process.env.FRIDAY_BOOT_SELFTEST) return;
  const { response } = await dialog.showMessageBox(liveWin(), {
    type: "question",
    buttons: ["Copy the rest", "Not now", "Stay in this folder"],
    defaultId: 0,
    cancelId: 1,
    title: "Change FRIDAY folder",
    message: `The copy of your FRIDAY data to ${cut.to} did not finish. Go on with it?`,
    detail: `FRIDAY still uses ${root}, and nothing in it was changed. What already arrived is not copied again.`,
  });
  if (response === 2) rootMove.forget(root);
  if (response !== 0) return;
  if (!fs.existsSync(cut.to)) {
    send("workspace:migrate", {
      phase: "failed",
      from: root,
      to: cut.to,
      failed: [{ folder: "*", error: "The new folder cannot be reached now." }],
    });
    return;
  }
  await changeFridayFolder(cut.to, { previousRoot: root, decision: "copy" });
}

ipcMain.handle("workspace:verify", (_e, root) => verifyWorkspace(root || getWorkspaceRoot()));
ipcMain.handle("workspace:repair", (_e, root) =>
  repairWorkspace(root || getWorkspaceRoot(), { version: productVersion() }),
);
ipcMain.handle("workspace:scan", (_e, force) => {
  const root = getWorkspaceRoot();
  if (!root) return null;
  if (!force && lastScan && lastScan.root === root) return lastScan;
  return rescan(root);
});
ipcMain.handle("workspace:reveal", async (_e, relative) => {
  const root = getWorkspaceRoot();
  if (!root) return false;
  const target = relative ? resolveFolder(root, relative) || path.join(root, relative) : root;
  const inside = path.relative(path.resolve(root), path.resolve(target));
  if (inside.startsWith("..") || path.isAbsolute(inside)) return false;
  // Only a folder is opened, and the answer says whether it was: openPath gives the reason as text.
  if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) return false;
  return !(await shell.openPath(target));
});

// Detection only — the Install Manager never installs behind the user's back.
ipcMain.handle("providers:detect", async () => {
  lastProviders = await detectProviders({ keyStore: keyStoreRoot() });
  send("providers:detected", lastProviders);
  return lastProviders;
});
ipcMain.handle("providers:ollama-models", () => listOllamaModels());

// ------------------------------------------------------------ models manager
// Real inventory, real pulls, real health checks. Nothing here is simulated.
const modelJobs = new Map(); // jobId -> AbortController
const modelPumps = new Map(); // jobId -> { paused }

const modelsContext = () => ({
  // Provider keys are read from the same place they are written.
  userData: keyStoreRoot(),
  workspace: getWorkspaceRoot(),
  // The speech worker and the kernel read voice weights from the FRIDAY root.
  voiceRoot: paths.root(),
});

ipcMain.handle("models:inventory", () => modelsApi.inventory(modelsContext()));
ipcMain.handle("models:search", (_e, query, options) =>
  modelsApi.searchOnlineModels(query || "", { ...modelsContext(), ...(options || {}) }),
);
/** The cloud chat models both firewalls allow now, free ones first. None in privacy mode or while chat is kept on this PC. */
async function askableCloudModels() {
  if (voicePrivacyOn() || modelRouteMode() === "local-only" || modelQualityTarget() === "private")
    return [];
  const { models } = await refreshRoutable(false);
  const policy = modelUsagePolicy();
  const now = Date.now();
  return (models || [])
    .filter(
      (model) =>
        model.type === "cloud" &&
        modelRouter.modelAvailability(model, policy, now, "chat").visibility === "show",
    )
    .sort((a, b) => Number(b.access === "free") - Number(a.access === "free"))
    .map((model) => ({
      providerId: model.meta?.providerId || model.providerId,
      modelId: model.providerModelId || model.meta?.modelName,
    }));
}
ipcMain.handle("models:ai-suggest", async (_e, payload) =>
  modelsApi.aiModelSuggestions({
    query: payload?.query,
    system: payload?.system,
    ...modelsContext(),
    candidates: await askableCloudModels(),
  }),
);
ipcMain.handle("models:test-provider", (_e, id, apiKey, options) => {
  if (options && options.chat) {
    return modelsApi.testProviderChat(id, {
      ...modelsContext(),
      apiKey: apiKey || null,
      policy: modelUsagePolicy(),
      modelId: options.modelId || null,
    });
  }
  return modelsApi.testProvider(id, { ...modelsContext(), apiKey: apiKey || null });
});
ipcMain.handle("models:sync-catalog", async () => {
  const refresh = await refreshPricingKnowledge();
  const due = modelAccess.planKnowledgeRefresh(Date.now());
  const schedule = modelAccess.scheduleFreeRefresh(false);
  return {
    schedule,
    refresh,
    due: due.map((row) => ({
      id: row.id,
      source: row.source,
      expired: Boolean(row.expired),
      checkedAt: row.checkedAt,
    })),
  };
});
ipcMain.handle("models:heal", (_e, request = {}) => {
  const kind =
    request && typeof request === "object" && request.kind
      ? String(request.kind)
      : "stale-endpoint";
  const gate = modelRouter.repairModelIssue(kind);
  if (!gate.allowed) return { ok: false, applied: false, reason: gate.reason };
  const federation = require("./provider-federation.cjs");
  const healed = federation.healSnapshot({ ids: [], disabled: [] }, { dead: [], recovered: [] });
  return {
    ok: true,
    applied: true,
    disabled: healed.disabled || [],
    note: "No dead models are recorded.",
  };
});
ipcMain.handle("models:preview-route", async (_e, prompt, intentHint) => {
  const text = String(prompt || "").slice(0, 4000);
  let models = routableCache.models;
  if (!Array.isArray(models) || models.length === 0) {
    const fresh = await refreshRoutable(false);
    models = fresh?.models || [];
  }
  const preview = modelRouter.previewRoute(models, text, {
    intentHint: typeof intentHint === "string" ? intentHint.slice(0, 24) : "",
  });
  const plan = preview.plan || {};
  return {
    task: preview.judged?.task || "unknown",
    source: preview.judged?.source || "rules",
    preset: preview.judged?.preset || null,
    strategy: plan.strategy || null,
    candidates: Array.isArray(plan.candidates) ? plan.candidates.slice(0, 8) : [],
    why: typeof plan.why === "string" ? plan.why : "unknown",
  };
});
ipcMain.handle("models:set-key", async (_e, id, apiKey) => {
  const result = await modelsApi.writeKey(keyStoreRoot(), id, apiKey || null);
  // A new or removed key changes what is routable: rediscover now and let the
  // selector refresh itself instead of waiting for the cache to expire.
  if (modelsApi.invalidateProviderCache) modelsApi.invalidateProviderCache(id);
  providerHealth.clear();
  await refreshRoutable(true);
  void syncKernelModels(true);
  emitModelLifecycle("API_KEY_CHANGED", { provider: id });
  // The AI provider panel reads the same key store, so refresh it immediately
  // instead of showing "not configured" until the next detection sweep.
  try {
    lastProviders = await detectProviders({ keyStore: keyStoreRoot() });
    send("providers:detected", lastProviders);
  } catch {
    /* detection is best-effort; the key is already stored */
  }
  return result;
});
// Custom provider base URL. Stored next to the keys and used by discovery,
// key validation and the chat surface handed to the router.
ipcMain.handle("models:set-endpoint", async (_e, id, endpoint) => {
  const result = modelsApi.writeEndpoint(keyStoreRoot(), id, endpoint || null);
  if (!result.ok) return result;
  if (modelsApi.invalidateProviderCache) modelsApi.invalidateProviderCache(id);
  providerHealth.clear();
  await refreshRoutable(true);
  void syncKernelModels(true);
  emitModelLifecycle("PROVIDER_CONNECTED", { provider: id });
  return result;
});
ipcMain.handle("models:endpoints", () => modelsApi.readEndpoints(keyStoreRoot()));

ipcMain.handle("models:keys", () =>
  Object.keys(modelsApi.readKeys(keyStoreRoot())).reduce((acc, id) => ({ ...acc, [id]: true }), {}),
);
ipcMain.handle("models:show", (_e, model) => modelsApi.ollamaShow(model));
ipcMain.handle("models:running", () => modelsApi.ollamaRunning());
ipcMain.handle("models:remove", async (_e, model, opts) => {
  // The model folders change: the next inventory scans them again (models.cjs memo).
  modelsApi.forgetLocalFolders();
  // A row with no engine tag was registered under its catalog id by the download:
  // remove that registration, its folder under <root>\models and its runner link.
  if (opts?.downloadedId) {
    const repos = Array.isArray(opts.repos)
      ? opts.repos.filter((r) => typeof r === "string" && /^[\w.-]+\/[\w.-]+$/.test(r))
      : [];
    const hf = require("./hf-runner.cjs");
    const result = await modelDownload.removeDownloaded(String(opts.downloadedId), {
      modelsRoot: paths.dir("models"),
      ollamaDelete: modelsApi.ollamaDelete,
      repos,
      hf: { listRegistered: hf.listRegistered, unregister: hf.unregister, root: paths.root() },
    });
    if (result.removed.length) announceModelInstalled("local");
    return result;
  }
  const result = await modelsApi.ollamaDelete(model);
  if (result?.ok) announceModelInstalled("ollama");
  return result;
});
/**
 * Models page Unload: through the governor (`governor.evict`, the same evictor as the planner and the idle sweep), so
 * any engine unloads its own way and the booked residents update at once. A model a turn is using is refused; one the
 * governor never booked is asked of Ollama directly. Resolves `{ ok, id, freedMb, error? }`.
 */
async function unloadModelGoverned(model) {
  const id = String(model || "").trim();
  if (!id) return { ok: false, id, freedMb: 0, error: "no model named" };
  if (governor) {
    const r = await governor.evict(id, { why: "owner" });
    if (r.ok) return { ok: true, id: r.id, freedMb: r.freedMb };
    if (r.reason === "in-use")
      return { ok: false, id: r.id, freedMb: 0, error: "a turn is using it right now" };
    if (r.reason !== "not-resident")
      return { ok: false, id: r.id, freedMb: 0, error: r.error || "the engine did not unload it" };
  }
  const direct = await modelsApi.ollamaUnload(id).catch((error) => ({
    ok: false,
    error: String(error?.message || error),
  }));
  void reconcileResidents({ force: true });
  return direct?.ok
    ? { ok: true, id, freedMb: 0 }
    : { ok: false, id, freedMb: 0, error: direct?.error || "the engine did not unload it" };
}

/**
 * Models page Load (one short generation through Ollama): it asks the governor first like a chat turn (a lease with the
 * planned spec, so a lower priority model is evicted to make room and nothing lands on a full card), then runs in the
 * one-at-a-time model-load slot. The model stays booked as a resident after the probe.
 */
async function probeModelGoverned(model, prompt) {
  const tag = String(model || "").trim();
  if (!tag) return { ok: false, error: "no model named" };
  if (governor?.status?.().halted)
    return { ok: false, error: "Stop everything is on: nothing loads until you resume." };
  const spec = residency.specForChat({
    tag,
    role: "chat",
    rows: plannedSpecRows(),
    engine: "ollama",
  });
  const foot = require("./model-load-manager.cjs").footprintOf(spec);
  const GB = 1024 ** 3;
  const taken = await loadLeases.acquire({
    owner: `chat:${tag}`,
    kind: "llm",
    priority: "chat",
    label: tag,
    ttlMs: 5 * 60 * 1000,
    fixed: true,
    spec,
    resident: true,
    options: [{ vramGb: foot.gpu / GB, ramGb: foot.cpu / GB }],
  });
  if (taken.state === "refused") return { ok: false, error: taken.line };
  try {
    const slot = await loadLeases.runLoad("chat", () => modelsApi.ollamaProbeRun(tag, prompt));
    if (!slot.ran)
      return { ok: false, error: `${tag} was not loaded: other models are still loading.` };
    if (slot.value?.ok) {
      taken.lease?.loaded?.();
      // the owner pressed Test: measured again, so a new card or driver is seen
      await measureOwnDraft(tag, { force: true });
    }
    return slot.value || { ok: false, error: "the load did not answer" };
  } finally {
    taken.lease?.release();
    void reconcileResidents({ force: true });
  }
}
ipcMain.handle("models:unload", (_e, model) => unloadModelGoverned(model));
ipcMain.handle("models:run-probe", (_e, model, prompt) => probeModelGoverned(model, prompt));

// Routable catalogue, kernel registration, auto selection and engine control.
ipcMain.handle("models:routable", async (_e, force) => refreshRoutable(Boolean(force)));
ipcMain.handle("models:catalogue-status", () => {
  const store = require("./model-catalogue-store.cjs");
  return store.status(path.join(paths.dir("cache"), "model-catalogue"), Date.now(), {
    privacy: cloudClosed(),
  });
});
ipcMain.handle("models:catalogue-refresh", () => runCatalogueRefresh("manual"));
ipcMain.handle("models:knowledge-status", () => modelAccess.knowledgeStatus(Date.now()));
ipcMain.handle("models:verify-capabilities", async (_e, modelId) => {
  const id = String(modelId || "");
  if (!id) {
    return {
      ok: false,
      refused: true,
      reason: "Pick a free-verified model before checking capabilities.",
    };
  }
  const { models } = await refreshRoutable(false);
  const spec = (models || []).find((row) => row.id === id || row.meta?.modelName === id);
  if (!spec) return { ok: false, refused: true, reason: "That model is not in the catalogue." };
  const access = spec.access || modelRouter.classifyAccess(spec);
  if (access !== "free") {
    return {
      ok: false,
      refused: true,
      reason: "Capability checks run only on a free-verified model.",
    };
  }
  const auth = await authoriseProviderRequest({
    model: spec,
    label: `capability check ${spec.id}`,
    content: "FRIDAY capability check",
  });
  if (!auth.allowed) {
    return { ok: false, refused: true, reason: auth.message, modelId: spec.id };
  }
  const probe = await modelsApi.probeModel(spec);
  countDirectCall(auth, spec.id, PROBE_USAGE);
  return { ...probe, modelId: spec.id };
});
ipcMain.handle("models:sync-kernel", (_e, force) => syncKernelModels(Boolean(force)));
ipcMain.handle("models:select", async (_e, task, preferred) => {
  const resolvedTask = task || "chat";
  const ordered = await resolveChatModels(Array.isArray(preferred) ? preferred : [], resolvedTask);
  return {
    task: resolvedTask,
    candidates: ordered.map(({ meta = {}, api_key: _key, ...model }) => {
      const { api_key: _metaKey, ...publicMeta } = meta;
      return { ...model, ...publicMeta };
    }),
  };
});
ipcMain.handle("privacy:last", () => lastEgress);
ipcMain.handle("privacy:classify", (_e, text) => privacyFirewall.classify(String(text || "")));
ipcMain.handle("models:health", async (_e, modelId) => {
  const { models } = await refreshRoutable();
  const spec = models.find((m) => m.id === modelId || m.meta.modelName === modelId);
  if (!spec) return { ok: false, error: `"${modelId}" is not reachable on this machine` };
  // A health probe is a real provider request, so it passes the same billing
  // firewall as chat — testing a paid model must never spend unauthorised money.
  const auth = await authoriseProviderRequest({
    model: spec,
    label: `health probe ${spec.id}`,
    content: "FRIDAY health probe",
  });
  if (!auth.allowed) {
    send("models:billing-blocked", {
      requestId: null,
      modelId: spec.id,
      label: spec.label || null,
      billingClass: auth.verdict.billingClass,
      reason: auth.verdict.reason,
    });
    return {
      ok: false,
      blocked: true,
      error: auth.message,
      modelId: spec.id,
      provider: spec.meta.providerId,
    };
  }
  const probe = await modelsApi.probeModel(spec);
  // A key or an address that was refused did no work, so nothing was billed.
  if (probe.ok || !(probe.status >= 400 && probe.status < 500))
    countDirectCall(auth, spec.id, PROBE_USAGE);
  else auth.release?.();
  return { ...probe, modelId: spec.id, provider: spec.meta.providerId };
});

ipcMain.handle("models:policy", () => ({ policy: modelUsagePolicy() }));
ipcMain.handle("models:route-mode", () => ({ mode: modelRouteMode() }));
ipcMain.handle("models:quality-target", () => ({ qualityTarget: modelQualityTarget() }));
ipcMain.handle("models:route-strategy", () => ({ strategy: modelRouteStrategy() }));
ipcMain.handle("models:manual-fallback", () => ({ manualFallback: modelManualFallback() }));
ipcMain.handle("models:voice-route", () => modelVoiceRoute());
ipcMain.handle("models:set-voice-route", (_e, value) => setModelVoiceRoute(value));
// Who speaks and who writes on this PC: the plan's record, what is used now, and the better voice brain it could have.
ipcMain.handle("models:pc-plan", () => pcModelPlan());
ipcMain.handle("models:selection", () => ({ ids: modelSelection() }));
ipcMain.handle("models:allowlist", () => modelAllowlist());
ipcMain.handle("models:budget", () => modelBudget());
ipcMain.handle("system:network", (_e, force) => checkNetwork(Boolean(force)));

ipcMain.handle("models:set-route-mode", (_e, mode) => setModelRouteMode(mode));
ipcMain.handle("models:set-quality-target", (_e, value) => setModelQualityTarget(value));
ipcMain.handle("models:set-route-strategy", (_e, value) => setModelRouteStrategy(value));
ipcMain.handle("models:set-manual-fallback", (_e, value) => setModelManualFallback(value));
ipcMain.handle("models:set-selection", (_e, ids) => setModelSelection(ids));
// The owner's per-model "keep loaded" choice (pins the model, never a default) and the chat box asking for a warm-up.
ipcMain.handle("models:keep-loaded", () => ({ ids: ownerKeepLoaded() }));
ipcMain.handle("models:set-keep-loaded", (_e, ids) => setKeepLoaded(ids));
ipcMain.handle("models:idle-minutes", () => ({ minutes: ownerIdleMinutes() }));
ipcMain.handle("models:set-idle-minutes", (_e, minutes) => setOwnerIdleMinutes(minutes));
// The owner's model switches (Settings, System) and the conversation model reach the one idle owner, the governor's
// residency policy: "Unload idle models" off never idle-unloads a chat model, "Keep local models loaded" off lets it go
// after its turn, and the conversation model stays while the window is on screen. Memory pressure still frees any.
ipcMain.handle("models:set-idle-policy", (_e, payload) => {
  const p = payload && typeof payload === "object" ? payload : {};
  return residency.setIdlePolicy({
    ...(typeof p.unloadIdle === "boolean" ? { unloadIdle: p.unloadIdle } : {}),
    ...(typeof p.keepWarm === "boolean" ? { keepWarm: p.keepWarm } : {}),
    ...(Number.isFinite(Number(p.idleMs)) ? { idleMs: Number(p.idleMs) } : {}),
    ...(p.activeChat !== undefined
      ? {
          activeChat: (Array.isArray(p.activeChat) ? p.activeChat : [p.activeChat])
            .map((id) => String(id || "").slice(0, 200))
            .filter(Boolean),
        }
      : {}),
  });
});
residency.setForeground(() => visibility.isActive());
// FRIDAY Core sleeps (its model and cache leave memory) after the chat class idle time of this PC with the owner's
// switches; a pinned or never-idle model gets no sleep flag. Read at each Core start.
require("./llama-runtime.cjs").setSleepIdleSource(() => {
  const spec = residency.specForChat({ tag: "friday-core", role: "chat", engine: "llamacpp" });
  const ms = Number(residency.ttlMsFor(spec));
  return Number.isFinite(ms) && ms > 0 ? ms / 1000 : 0;
});
ipcMain.handle("models:prewarm", (_e, payload) => {
  if (payload?.trigger === "voice-mode") {
    // Auto mode starts: the head of the spoken prompt as his settings are now. A brain that is loaded reads it at once,
    // one that still loads reads it after its load (warmAndPrime).
    // Read again it costs nothing: the engine still knows it.
    if (typeof payload.head === "string")
      noteSpokenPrompt(`${payload.head}\n${require("./model-prewarm.cjs").SPOKEN_NOTES}`);
    const tag = voiceBrainTag();
    if (!tag || !residentModelTag(tag)) return { status: "skipped", reason: "cold" };
    void primeSpokenHead(tag).catch(() => undefined);
    return { status: "scheduled" };
  }
  const trigger = payload?.trigger === "chat-focus" ? "chat-focus" : "model-switch";
  const ids = Array.isArray(payload?.ids) && payload.ids.length ? payload.ids : modelSelection();
  return prewarmModelFor(trigger, ids, Math.max(0, Date.now() - lastChatTurnAt));
});
ipcMain.handle("models:set-allowlist", (_e, value) => setModelAllowlist(value));
ipcMain.handle("models:set-budget", (_e, value) => setModelBudget(value));
ipcMain.handle("models:record-spend", (_e, event) =>
  recordModelSpend({
    modelId: event?.modelId,
    usd: event?.usd === undefined ? NaN : event.usd,
    at: event?.at || "",
  }),
);
ipcMain.handle("models:set-policy", (_e, value) => setModelUsagePolicy(value));
// ------------------------------------------------------------ billing safety
// Paid AI usage is off by default and can only be unlocked here. Every answer
// carries the effective policy so the UI can never claim more than is allowed.
ipcMain.handle("billing:get", () => ({
  billing: billingState(),
  policy: modelUsagePolicy(),
  requestedPolicy: modelRouter.normalisePolicy(readSettings().modelUsagePolicy),
  summary: billingPolicy.describeBilling(billingState()),
}));
ipcMain.handle("billing:set", (_e, patch) => setBillingState(patch || {}));
ipcMain.handle("billing:grant", (_e, scope) => grantPaidUsage(scope));
ipcMain.handle("billing:kill-switch", (_e, on) => setPaidKillSwitch(on));
// Per-provider cost tier: auto | free (only free models) | paid (only paid).
ipcMain.handle("providers:access", () => modelsApi.readAccessTiers(keyStoreRoot()));
ipcMain.handle("providers:set-access", (_e, id, tier, declaration) => {
  const result = modelsApi.writeAccessTier(keyStoreRoot(), String(id), tier);
  let declarations = null;
  if (declaration && typeof declaration === "object") {
    declarations = modelsApi.writeOwnerDeclaration(keyStoreRoot(), {
      providerId: String(id),
      ...declaration,
    });
  }
  routableCache = { ...routableCache, at: 0 };
  emitModelLifecycle("MODEL_UPDATED", { provider: String(id), reason: "access-tier" });
  return declarations ? { ...result, declarations } : result;
});
/** The dynamic registry the chat model selector renders, free/paid classified. */
ipcMain.handle("models:registry", async (_e, force) => {
  const { models, at } = await refreshRoutable(Boolean(force));
  const policy = modelUsagePolicy();
  const now = Date.now();
  const view = modelRouter.usableModels(models, {
    policy,
    health: providerHealth,
    now,
    task: "chat",
  });
  return {
    at,
    policy,
    hint: view.hint,
    hiddenPaid: view.hiddenPaid,
    hiddenUnknown: view.hiddenUnknown,
    providersWithoutFree: view.providersWithoutFree,
    billing: billingState(),
    billingSummary: billingPolicy.describeBilling(billingState()),
    freeBoard: modelRouter.freeNowBoard(models, {
      policy,
      health: providerHealth,
      now,
    }),
    knowledgeKept: modelAccess.refreshFreeKnowledge({ models: [] }, { ok: false }).kept,
    models: view.rows.map((row) => {
      const described = row.model;
      // The renderer never receives credentials: the key stays in the main
      // process and only the provider adapter ever sees it.
      const { meta, api_key: _key, ...rest } = described;
      return {
        ...rest,
        providerId: meta?.providerId || described.providerId,
        providerName: row.providerName,
        endpoint: meta?.endpoint || null,
        customEndpoint: Boolean(meta?.customEndpoint),
        modelName: meta?.modelName || described.providerModelId,
        resident: meta?.resident,
        sizeGb: meta?.sizeGb,
        label: row.choiceLabel,
        choiceLabel: row.choiceLabel,
        badge: row.badge,
        visibility: row.visibility,
        disabledReason: row.disabledReason,
        marks: row.marks,
        reason: row.reason,
        eligible: row.visibility === "show",
        priority: modelRouter.scoreModel(described, { task: "chat", policy, now }),
      };
    }),
  };
});
ipcMain.handle("models:health-state", () => providerHealth.snapshot());
// One live record per model: usage so far, plus the router's own health for it.
ipcMain.handle("models:live-status", () => {
  const now = Date.now();
  const usage = usageLedger.snapshot();
  const health = new Map(providerHealth.snapshot(now).map((row) => [row.modelId, row]));
  const ids = new Set([...usage.models.map((row) => row.modelId), ...health.keys()]);
  const used = new Map(usage.models.map((row) => [row.modelId, row]));
  return {
    at: now,
    totals: usage.totals,
    models: [...ids].map((modelId) => {
      const u = used.get(modelId) || null;
      const h = health.get(modelId) || null;
      return {
        modelId,
        providerId: u?.providerId || null,
        requests: u?.requests || 0,
        answered: u?.answered || 0,
        failed: u?.failed || 0,
        blocked: u?.blocked || 0,
        promptTokens: u?.promptTokens || 0,
        completionTokens: u?.completionTokens || 0,
        todayTokens: u?.todayTokens || 0,
        estimated: Boolean(u?.estimated),
        lastAt: u?.lastAt || 0,
        lastOutcome: u?.lastOutcome || null,
        status: h?.status || "available",
        category: h?.category || null,
        coolingDown: Boolean(h?.coolingDown),
        cooldownUntil: h?.cooldownUntil || 0,
        quarantined: Boolean(h?.quarantined),
        breaker: h?.breaker || "CLOSED",
        failures: h?.failures || 0,
        lastError: h?.lastError || null,
        nextStep: h?.nextStep || "",
        latencyMs: h?.latencyMs ?? null,
        lastOkAt: h?.lastOkAt || 0,
      };
    }),
    decisions: Array.isArray(providerHealth.decisions) ? providerHealth.decisions.slice(-8) : [],
  };
});
ipcMain.handle("models:usage-reset", (_e, modelId) => {
  usageLedger.reset(modelId || undefined);
  return { ok: true };
});

// The authoritative provider registry — System Status, Models, Diagnostics and
// routing all read this one record so no screen can drift from another.
async function providerRegistrySnapshot() {
  const inventory = await modelsApi.inventory(modelsContext());
  return providerRegistry.buildRegistry({
    inventory,
    cloudSpecs: modelsApi.CLOUD,
    storedKeyIds: Object.keys(modelsApi.readKeys(keyStoreRoot())),
    env: process.env,
    health: providerHealth.snapshot(),
  });
}
ipcMain.handle("providers:registry", () => providerRegistrySnapshot());
ipcMain.handle("providers:mode-readiness", async (_e, mode) =>
  providerRegistry.modeReadiness(await providerRegistrySnapshot(), mode),
);
ipcMain.handle("models:engines", () => modelsApi.engineStatus());
const ENGINE_SERVICE = { transformers: "Hugging Face runner" };
ipcMain.handle("models:engine-start", async (_e, id, selectedModel = null) => {
  // Stop everything holds every start, from the page and from chat alike.
  if (governor?.status?.().halted)
    return {
      ok: false,
      id: String(id || ""),
      error: "Stop everything is on: nothing starts until you resume.",
    };
  const selected =
    selectedModel ||
    modelSelection().find((modelId) => {
      const value = String(modelId);
      return (
        value.startsWith(`${String(id)}:`) ||
        value.startsWith("file:") ||
        /\.(gguf|safetensors)$/i.test(value)
      );
    }) ||
    null;
  // An engine FRIDAY installed herself is started through the shared service
  // layer, so it is owned, kept alive while used and stopped when idle.
  const result = ENGINE_SERVICE[id]
    ? { ...(await toolServices.start(ENGINE_SERVICE[id])), id }
    : await modelsApi.startEngine(id, { selectedModel: selected });
  if (result.ok) {
    announceModelInstalled(id);
    // Auto-use: a runner that just came up is routable on the next turn.
    try {
      await refreshRoutable(true, "runner-started");
      await syncKernelModels();
    } catch (error) {
      log(`engine ${id} started, catalogue refresh failed — ${error && error.message}`);
    }
  }
  return result;
});
/**
 * Draw a picture with a connected cloud provider. The kernel router picks the
 * model after its billing and privacy checks, then the same two gates as a chat
 * turn run (privacy, then billing), so a picture request cannot leave this
 * PC or spend money any more easily than a message can.
 */
/** The checkpoint the owner gave the Image job, drawn by ComfyUI on this PC: no cloud, no key and no spending. */
async function generateImageInComfy(prompt, checkpoint) {
  const comfy = require("./comfyui-client.cjs");
  const known = await comfy.checkpoints();
  if (!known.includes(checkpoint)) {
    const status = await comfy.status();
    return {
      ok: false,
      error: status.online
        ? `ComfyUI does not list ${checkpoint} any more. Choose another one in Models, Jobs`
        : status.reason,
    };
  }
  const workflow = await comfy.workflowFor({ checkpoint, prompt });
  if (!workflow) return { ok: false, error: `ComfyUI does not list every file of ${checkpoint}` };
  const drawn = await comfy.run(workflow, {
    outDir: path.join(paths.ensureDir("assets"), "comfyui"),
  });
  if (!drawn.ok) return { ok: false, error: drawn.reason };
  const file = drawn.files[0];
  const type = path.extname(file).slice(1).toLowerCase().replace("jpg", "jpeg") || "png";
  const bytes = await fs.promises.readFile(file);
  return {
    ok: true,
    file,
    dataUrl: `data:image/${type};base64,${bytes.toString("base64")}`,
    model: `ComfyUI (${checkpoint})`,
    access: "local",
  };
}

async function generateImageRouted(payload) {
  const prompt = String(payload?.prompt || "").trim();
  if (!prompt) return { ok: false, error: "describe the picture you want" };
  const own = String(payload?.modelId || "");
  if (own.startsWith("comfyui:")) return generateImageInComfy(prompt, own.slice("comfyui:".length));
  const images = require("./image-generation.cjs");
  const { models } = await refreshRoutable(false);
  const policy = modelUsagePolicy();
  const now = Date.now();
  const list = images.candidates(
    models,
    (model) => modelRouter.modelAvailability(model, policy, now, "image").visibility === "show",
  );
  if (!list.length) {
    // No cloud model may draw: ComfyUI does, when it runs here and has something to draw with.
    const [first] = await require("./comfyui-client.cjs").checkpoints();
    if (first) return generateImageInComfy(prompt, first);
    return {
      ok: false,
      error:
        "no connected provider has an image model I may use. Connect Cloudflare (free every day), OpenAI, Together AI, xAI, Gemini, DeepInfra or Hugging Face in Models, or turn paid access on.",
    };
  }
  // The router alone chooses the model, after the billing and privacy guards. A kernel that cannot answer
  // draws nothing. The model id a caller supplies is never used to choose; it can only confirm the pick.
  let route = null;
  try {
    await syncKernelModels();
    route = await kernelRequest(
      "model.route_generation",
      {
        kind: "image",
        content: prompt,
        explicitPaid: false,
        // An image job belongs to chat: its own route keeps it here also while voice may use the cloud.
        privacyMode: voicePrivacyOn() || modelRouteMode() === "local-only" ? "private" : "",
      },
      15000,
    );
  } catch (error) {
    return {
      ok: false,
      error: `the router could not choose a drawing model: ${String(error?.message || error)}`,
    };
  }
  if (!route?.ok || !route.modelId) {
    return { ok: false, error: String(route?.reason || "the router allowed no drawing model") };
  }
  // Only ids the router named, in its order (up to three); a model the caller supplies is never added.
  const picked = (
    Array.isArray(route.candidates) && route.candidates.length ? route.candidates : [route.modelId]
  )
    .slice(0, 3)
    .map((id) => list.find((entry) => entry.id === id))
    .filter(Boolean);
  if (!picked.length)
    return { ok: false, error: "the router picked a model that cannot draw from here" };
  const asked = payload?.modelId ? String(payload.modelId) : "";
  if (asked && !picked.some((m) => asked === m.id || asked === m.providerModelId)) {
    return { ok: false, error: "the router chooses the drawing model; that one was not picked" };
  }
  const problems = [];
  for (const model of picked) {
    const auth = await authoriseProviderRequest({
      model,
      explicitPaid: false,
      label: "image",
      content: prompt,
    });
    if (!auth.allowed) {
      problems.push(`${model.displayName || model.id}: ${auth.message}`);
      continue;
    }
    const picture = await images.draw({
      providerId: model.providerId,
      model: model.providerModelId,
      prompt,
      key: model.api_key,
      endpoint: model.endpoint || model.meta?.endpoint,
      size: payload?.size ? String(payload.size) : undefined,
    });
    if (picture.ok) countDirectCall(auth, model.id);
    else auth.release?.();
    if (!picture.ok) {
      problems.push(`${model.displayName || model.id}: ${picture.error}`);
      continue;
    }
    const file = images.save(path.join(paths.ensureDir("assets"), "images"), prompt, picture);
    return {
      ok: true,
      file,
      dataUrl: `data:${picture.type};base64,${picture.buffer.toString("base64")}`,
      model: model.displayName || model.id,
      access: model.access,
    };
  }
  return { ok: false, error: problems.join(" · ") || "no picture was made" };
}
// Picture, video and music jobs run in the governor's generation lane (one at a time, with a deadline). A ComfyUI
// workflow is heavy GPU work, so it also waits while the page drops frames.
ipcMain.handle("image:generate", (_e, payload) =>
  cappedJob("generation", () => generateImageRouted(payload), null, null),
);
// The reranking model of memory search: its own small server, started by the first search that needs it.
let memoryReranker = null;
ipcMain.handle("memory:rerank-texts", (_e, payload) => rerankTexts(payload));
function rerankTexts(payload) {
  if (governor?.status?.().halted) return { ok: false, reason: "Stop everything is on" };
  // An own reranking model in the ONNX format has its own runner.
  const slug = onnxSlugOf(payload?.model);
  if (slug) return onnxRunner().rank(slug, payload);
  memoryReranker ||= require("./rerank-server.cjs").createReranker({
    root: () => paths.root() || paths.base(),
    modelsDir: () => paths.dir("models"),
    // One the owner added himself is known by its tag (electron/chat-files.cjs).
    fileOf: (tag) => mainRunner.service.fileOf(tag)?.model || "",
    admit: async (run) => {
      const slot = await loadLeases.runLoad("background", run, {
        waitMs: 3000,
        deadlineMs: 25_000,
      });
      return slot.ran ? slot.value : null;
    },
  });
  return memoryReranker.rank(payload || {});
}
/** The folder name of an own ONNX model (`imported-<slug>`, models/imported/<slug>), or "" for any other model. */
function onnxSlugOf(model) {
  const slug = /^(?:onnx:)?imported-([\w.-]+)$/.exec(String(model || ""))?.[1] || "";
  return slug && require("./onnx-runner.cjs").modelAt(paths.root(), slug) ? slug : "";
}
/** Models in the ONNX format the owner added (electron/onnx-runner.cjs): a small server of their own, on demand. */
function onnxRunner() {
  onnxServer ||= require("./onnx-runner.cjs").createOnnxRunner({
    root: () => paths.root() || "",
    admit: async (run) => {
      const slot = await loadLeases.runLoad("background", run, {
        waitMs: 3000,
        deadlineMs: 60_000,
      });
      return slot.ran ? slot.value : null;
    },
  });
  return onnxServer;
}
ipcMain.handle("comfyui:status", async () => {
  const comfy = require("./comfyui-client.cjs");
  const status = await comfy.status();
  return {
    ...status,
    checkpoints: status.online ? await comfy.checkpoints() : [],
    folderConfig: comfy.folderConfig(paths.dir("models")),
  };
});
ipcMain.handle("comfyui:run", (_e, workflow) =>
  cappedJob(
    "generation",
    () =>
      require("./comfyui-client.cjs").run(workflow, {
        outDir: path.join(paths.ensureDir("assets"), "comfyui"),
      }),
    null,
    null,
    { gpu: true },
  ),
);
ipcMain.handle("brain:core-status", () => {
  const endpoint = modelsApi.coreEndpoint();
  let plan = null;
  if (!endpoint) {
    try {
      plan = require("./llama-runtime.cjs").corePlan(paths.root() || paths.base());
    } catch {
      plan = null;
    }
  }
  return buildCoreStatus({ endpoint, plan });
});
// The dual chat engine: the read of both engines and the owner-started bench (electron/llm-engine-ipc.cjs). The stored
// `brain.engine.prefer` goes into the engine choice; a voice lease in the governor means a turn is running.
let llmEngineIpc = null;
function llmEngine() {
  if (llmEngineIpc) return llmEngineIpc;
  llmEngineIpc = require("./llm-engine-ipc.cjs").createLlmEngineIpc({
    runtime: require("./llama-runtime.cjs"),
    finetune,
    core: require("./friday-core.cjs"),
    root: () => paths.root() || paths.base(),
    readPrefer: () => ownerPrefField("brainEnginePrefer", "auto"),
    governor,
    brainRows: () => finetune.capabilityRows(finetune.readSelftestRecord()),
    coreLoaded: () => Boolean(modelsApi.coreEndpoint()),
    stopCore: () => modelsApi.stopCore(),
    resumeCore: () =>
      ownerPrefToggle("brainCoreEnabled", false)
        ? modelsApi.startCore({
            isEnabled: () => ownerPrefToggle("brainCoreEnabled", false),
            prefer: ownerPrefField("brainEnginePrefer", "auto"),
            engine: { facts: routingHardwareFacts() },
          })
        : undefined,
    voiceBusy: () => Boolean(governor?.status().leases.some((lease) => lease.priority === "voice")),
  });
  return llmEngineIpc;
}
ipcMain.handle("llm-engine:state", (_e, payload) => llmEngine().state(payload));
ipcMain.handle("llm-engine:bench", (_e, payload) => llmEngine().bench(payload));
ipcMain.handle("models:local-status", async () =>
  require("./local-model-status.cjs").describeLocal({
    inventory: await modelsApi.inventory(modelsContext()),
    engines: await modelsApi.engineStatus(),
  }),
);
ipcMain.handle("runners:state", () => mainRunner.state());
ipcMain.handle("runners:retry", async (_e, payload) => {
  const tag = String(payload?.tag || payload || "").trim();
  if (!tag) return { ok: false, error: "no model named" };
  if (governor?.status?.().halted)
    return { ok: false, error: "Stop everything is on: nothing loads until you resume." };
  // Like every load it waits its turn, so two models never land on the PC together.
  const slot = await loadLeases.runLoad("chat", () => mainRunner.retry(tag));
  void reconcileResidents({ force: true });
  return slot.ran ? slot.value : { ok: false, error: "other models are still loading" };
});
ipcMain.handle("runners:choose", async (_e, payload) => {
  const tag = require("./chat-files.cjs").tagKey(payload?.tag);
  const runner = String(payload?.runner || "");
  if (!tag || !["", "llamacpp", "ollama"].includes(runner))
    return { ok: false, error: "this runner cannot take the model" };
  const { [tag]: _before, ...picks } = readSettings().modelRunnerPicks || {};
  writeSettingsAsync({
    ...readSettings(),
    modelRunnerPicks: runner ? { ...picks, [tag]: runner } : picks,
  });
  // The one that held it lets go, so the next turn does not find the model twice in memory.
  await modelsApi.ollamaUnload(tag).catch(() => undefined);
  await mainRunner.settle();
  void syncKernelModels(true);
  return { ok: true };
});
ipcMain.handle("models:engine-stop", async (_e, id) => {
  const result = ENGINE_SERVICE[id]
    ? { ...(await toolServices.stop(ENGINE_SERVICE[id])), id }
    : await modelsApi.stopEngine(id);
  if (result.ok) announceModelInstalled(id);
  return result;
});

/** A model that brings its own draft head is asked once with and once without it: it stays on only where it is faster here. */
async function measureOwnDraft(tag, { force = false } = {}) {
  const seen = await modelsApi.measureDraft(tag, { force });
  if (seen.measured)
    log(
      `${tag}: ${seen.base} tokens a second alone, ${seen.spec} with its own draft head; the head is ${seen.enabled ? "on" : "off"}`,
    );
}

/**
 * A model is only "Ready" when it actually answers.
 *
 * Presence in `ollama list` proves bytes landed, not that they are usable: a
 * truncated download, a bad quantization for this GPU or a broken Modelfile
 * all still show up as installed. So every freshly installed local model gets
 * one real, tiny prompt; only a real response earns the ready state.
 */
async function verifyLocalModel(name, jobId, model) {
  send("models:pull-progress", {
    jobId,
    model,
    status: "verifying — sending a test prompt",
    progress: 99,
  });
  try {
    const probe = await modelsApi.ollamaProbeRun(name);
    if (probe.ok && String(probe.response || "").trim()) {
      await measureOwnDraft(name);
      return {
        verified: true,
        state: "ready",
        latencyMs: probe.latencyMs ?? null,
        tokensPerSec: probe.tokensPerSec ?? null,
      };
    }
    return {
      verified: false,
      state: "installed-not-responding",
      error: probe.error || "the model returned an empty response to the test prompt",
    };
  } catch (err) {
    return {
      verified: false,
      state: "installed-not-responding",
      error: String(err?.message || err),
    };
  }
}

/** Everything that must happen once a model really lands on this machine. */
function announceModelInstalled(provider) {
  // A new model is on disk: the remembered folder scan is dropped first (models.cjs localFoldersAsync).
  modelsApi.forgetLocalFolders();
  void mainRunner.filesChanged().catch(() => undefined);
  // The speaker model may just have come: a saved voice on the basic check is built again with it, by itself.
  voiceEnroll.upgradeProfile();
  void refreshRoutable(true).then(() => {
    void syncKernelModels(true);
    emitModelLifecycle("MODEL_DISCOVERED", { provider });
  });
}

ipcMain.handle("models:pull", async (_e, model, jobId) => {
  const id = jobId || `pull-${Date.now()}`;
  if (modelJobs.has(id)) return { ok: false, error: "job already running" };
  const controller = new AbortController();
  modelJobs.set(id, controller);
  send("models:pull-progress", { jobId: id, model, status: "starting", progress: 0 });
  try {
    const result = await cappedJob(
      "download",
      () =>
        modelsApi.ollamaPull(
          model,
          (event) => send("models:pull-progress", { jobId: id, model, ...event }),
          controller.signal,
        ),
      controller.signal,
      (line) => send("models:pull-progress", { jobId: id, model, status: line, progress: 0 }),
    );
    const verification = result.ok ? await verifyLocalModel(model, id, model) : null;
    const payload = { ...result, ...(verification || {}) };
    send("models:pull-done", { jobId: id, model, ...payload });
    // The chat model list, the kernel router and the models page all read the
    // same registry, so one refresh keeps every surface live instead of stale
    // until the next navigation.
    if (result.ok) announceModelInstalled("ollama");
    return { jobId: id, ...payload };
  } catch (err) {
    const error = String(err?.message || err);
    send("models:pull-done", { jobId: id, model, ok: false, error });
    return { jobId: id, ok: false, error };
  } finally {
    modelJobs.delete(id);
  }
});

/**
 * A pinned model whose files are already in its folder with the pinned size, and whose folder was certified for the
 * pinned revision, needs no download. This asks the download module's one folder audit: a fresh record on the folder
 * certifies it by size alone (nothing is hashed); only a missing, stale or future-dated record makes it hash the files,
 * and a folder with no record for the pinned revision is left to the source chain, which audits and certifies it once.
 * `deps` is the audit's own (`now`, `hashFile`). Null otherwise. Never throws, never writes.
 */
async function pinnedModelInPlace(modelId, folderId, dir, sources, deps = {}) {
  try {
    for (const source of Array.isArray(sources) ? sources : []) {
      if (source?.kind !== "hf-repo" || !source.repo) continue;
      const pin = voicePins.pinForRepo(source.repo);
      if (!pin?.files) continue;
      const folder = path.join(dir, folderId);
      // The commit the resolver stored for this repository (no network); none yet means the source chain resolves it.
      const resolvedRevision = voicePins.resolvedPin(source.repo)?.revision;
      if (!resolvedRevision || voicePins.readMarker(folder)?.revision !== resolvedRevision)
        return null;
      const audit = await modelDownload.auditPinnedFolder(folder, pin, deps);
      if (!audit.ok) return null;
      return { ok: true, via: "in-place", path: folder, skipped: true, modelId };
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Multi-source download: the renderer passes the ordered sources from the
 * catalog and FRIDAY keeps the first one that really delivers the bytes.
 */
ipcMain.handle("models:download", async (_e, payload) => {
  const { modelId, jobId } = payload || {};
  if (!modelId) return { ok: false, error: "modelId is required" };
  // The id becomes a folder under the models root: only a plain id passes, never a path.
  if (!modelDownload.isSafeModelId(modelId)) return { ok: false, error: "model id is not valid" };
  const id = jobId || `dl-${Date.now()}`;
  if (modelJobs.has(id)) return { ok: false, error: "job already running" };
  // The renderer may ask for fewer parallel downloads, never more than the governor's cap for this class.
  const cap = Math.max(1, Math.min(Number(payload?.concurrency) || 2, DOWNLOAD_CONCURRENCY_MAX));
  const gate = modelDownload.safety.admitJobs(
    [
      ...[...modelJobs.keys()].map((runningId) => ({ id: runningId, status: "downloading" })),
      { id: "__next__", status: "queued" },
    ],
    cap,
  );
  if (!gate.starting.includes("__next__")) {
    return { ok: false, error: "concurrency limit reached" };
  }
  const controller = new AbortController();
  modelJobs.set(id, controller);
  // The tag it goes by here, when it has one: its official GGUF is asked first while llama.cpp serves the models.
  const { pinOf } = require("./chat-files.cjs");
  const tag = typeof payload.tag === "string" ? payload.tag.trim().slice(0, 200) : "";
  const mainServes = mainRunner.service.state().enabled && mainRunner.service.state().installed;
  const sources = modelDownload.withOfficialGguf(
    payload.sources || [],
    tag && mainServes ? pinOf(tag) : null,
  );
  const ctx = modelsContext();
  // A speech size goes where the speech worker opens it (<root>\cache\stt\<size>);
  // every other model lands in <root>\models\<id>.
  const target = require("./voice-weights.cjs").downloadTarget(modelId, paths.root());
  const dir = target ? target.dir : paths.ensureDir("models");
  const folderId = target ? target.folderId : modelId;
  send("models:pull-progress", { jobId: id, model: modelId, status: "starting", progress: 0 });
  try {
    const pump = { paused: false };
    modelPumps.set(id, pump);
    const inPlace = await pinnedModelInPlace(modelId, folderId, dir, sources);
    if (inPlace) {
      send("models:pull-progress", {
        jobId: id,
        model: modelId,
        status: "already on this PC",
        progress: 100,
      });
      send("models:pull-done", { jobId: id, model: modelId, ...inPlace });
      return { jobId: id, ...inPlace };
    }
    const result = await modelDownload.downloadModel(
      { modelId: folderId, sources, dir, control: pump, transferId: id, ...(tag ? { tag } : {}) },
      (event) => send("models:pull-progress", { jobId: id, model: modelId, ...event }),
      controller.signal,
      {
        ollamaPull: modelsApi.ollamaPull,
        adopt: (tag, file, parts) => mainRunner.adopt(tag, file, parts),
        // Gated and private repositories open with the owner's own account.
        hfToken: modelsApi.readKeys(keyStoreRoot())?.huggingface || null,
      },
    );
    // A finished GGUF that the engine could not take because it was not running
    // is not left as a loose file: the engine is started and the model registered.
    if (
      result.ok &&
      result.via !== "ollama" &&
      !result.registered &&
      /\.gguf$/i.test(String(result.path || ""))
    ) {
      send("models:pull-progress", {
        jobId: id,
        model: modelId,
        status: "starting the local engine to register it",
        progress: 98,
      });
      const started = await modelsApi.startEngine("ollama", {}).catch(() => null);
      if (started?.ok) {
        const registered = await modelDownload.registerGgufWithFamily(
          tag || modelId,
          result.path,
          () => {},
        );
        result.registered = Boolean(registered?.ok);
      }
    }
    // A Hugging Face repo snapshot is served by the Hugging Face runner: it is linked
    // into the runner's offline cache under its repo id, and the runner is brought
    // up when it is installed. A missing runner is reported so it can be installed.
    if (result.ok && result.via === "hf-repo" && paths.root()) {
      const repo = sources.find((entry) => entry?.kind === "hf-repo")?.repo;
      const runner = require("./hf-runner.cjs");
      const linked = repo ? runner.registerSnapshot(paths.root(), repo, result.path) : null;
      if (linked?.ok) {
        result.registered = true;
        result.registeredAs = linked.id;
        result.engine = "transformers";
        if (!runner.detect(paths.root()).installed) result.needsRunner = runner.TOOL_ID;
        else void toolServices.start(runner.TOOL_ID).catch(() => null);
      } else if (linked) {
        result.registered = false;
        result.registerError = linked.error;
      }
    }
    // Only a model Ollama can actually serve can be test-prompted; a raw file
    // download that was not registered is reported exactly as what it is.
    const runnable =
      result.ok &&
      (result.via === "ollama"
        ? result.ref || modelId
        : result.registered
          ? (result.via === "hf-gguf" && tag) || modelId
          : null);
    const verification = runnable ? await verifyLocalModel(runnable, id, modelId) : null;
    const finalResult = { ...result, ...(verification || {}) };
    send("models:pull-done", { jobId: id, model: modelId, ...finalResult });
    if (result.ok) announceModelInstalled(result.via === "ollama" ? "ollama" : "local");
    return { jobId: id, ...finalResult };
  } catch (err) {
    const error = String(err?.message || err);
    send("models:pull-done", { jobId: id, model: modelId, ok: false, error });
    return { jobId: id, ok: false, error };
  } finally {
    modelJobs.delete(id);
    modelPumps.delete(id);
  }
});

/** Pick model files (or a model folder) to import. A file picker, not the workspace folder picker. */
ipcMain.handle("models:pick-files", async (_e, mode) => {
  const folder = mode === "folder";
  const result = await dialog.showOpenDialog(liveWin(), {
    title: folder ? "Select a model folder" : "Select model files",
    properties: folder ? ["openDirectory"] : ["openFile", "multiSelections"],
    ...(folder ? {} : { filters: modelImport.PICK_FILTERS }),
    defaultPath: app.getPath("downloads"),
  });
  if (result.canceled || !result.filePaths.length) return { ok: false, cancelled: true, paths: [] };
  return { ok: true, paths: result.filePaths };
});

/** Is a runner of config/model-runners.json on this PC? ComfyUI is the owner's own program: FRIDAY never says it is there. */
function modelRunnerInstalled(id) {
  try {
    if (id === "ollama") return Boolean(require("./local-library.cjs").findInstalledOllama()?.exe);
    if (id === "llamacpp")
      return Boolean(require("./llama-runtime.cjs").findServer(paths.root() || paths.base()));
    if (id === "transformers") return require("./hf-runner.cjs").detect(paths.root()).installed;
    if (id === "onnx") return require("./onnx-runner.cjs").detect().installed;
    // Part of FRIDAY herself: setup brings it, and the hearing test says so when it cannot start.
    if (id === "speech") return true;
  } catch {
    /* a probe that fails reads as not installed */
  }
  return false;
}

/** What the picked files are, how big, and which program runs them. Nothing is copied or started. */
ipcMain.handle("models:inspect-import", async (_e, picked) => {
  try {
    return await modelImport.inspectImport(Array.isArray(picked) ? picked : [picked], {
      installed: modelRunnerInstalled,
    });
  } catch (error) {
    return { ok: false, items: [], error: String(error?.message || error) };
  }
});

/** Take an imported model off FRIDAY; the copy she made goes only when the owner asked for that too. */
ipcMain.handle("models:remove-import", async (_e, payload) => {
  modelsApi.forgetLocalFolders();
  const result = await modelImport.removeImport(payload || {}, {
    root: getWorkspaceRoot(),
    unregister: async (engine, id) => {
      // Her speech engine keeps no list: the page takes the pick back, and the folder goes with his yes.
      if (engine === "speech") return { ok: true };
      if (engine === "transformers")
        return require("./hf-runner.cjs").unregister(paths.root(), id)
          ? { ok: true }
          : { ok: false, error: "the Hugging Face runner did not let it go" };
      const gone = await modelsApi.ollamaDelete(id);
      // Gone already is what was asked for.
      return gone.ok || /404|not found/i.test(String(gone.error || "")) ? { ok: true } : gone;
    },
  });
  if (result.removed.length) announceModelInstalled("local");
  return result;
});

/**
 * Import one model the owner already has. The file is checked and stored under the FRIDAY folder, given to the program
 * that runs its kind, and must answer a test before it is called ready. Pause, resume and cancel are the ones of a
 * download (`models:transfer`, `models:cancel`).
 */
ipcMain.handle("models:import", async (_e, payload) => {
  const id = String(payload?.id || `import-${Date.now()}`);
  if (modelJobs.has(id)) return { id, ok: false, state: "failed", error: "job already running" };
  const emit = (event) => send("models:import-progress", { id, ...event });
  const controller = new AbortController();
  const pump = { paused: false };
  modelJobs.set(id, controller);
  modelPumps.set(id, pump);
  // The model folders change: the next inventory scans them again.
  modelsApi.forgetLocalFolders();
  const result = await modelImport
    .importModel(
      {
        path: payload?.path,
        name: payload?.name,
        choice: payload?.choice,
        projector: payload?.projector,
        runner: payload?.runner,
        acceptCode: payload?.acceptCode === true,
      },
      {
        root: getWorkspaceRoot(),
        emit,
        signal: controller.signal,
        pump,
        ensureEngine: async () => {
          const started = await modelsApi.startEngine("ollama", {});
          return Boolean(started?.ok);
        },
        serve: {
          repoId: (slug) => require("./hf-runner.cjs").importedRepoId(slug),
          register: (repoId, dir) =>
            require("./hf-runner.cjs").registerSnapshot(paths.root(), repoId, dir),
          installed: () => require("./hf-runner.cjs").detect(paths.root()).installed,
          ensure: async () => Boolean((await toolServices.start("Hugging Face runner"))?.ok),
          verify: (repoId, kind) =>
            modelsApi.engineProbeRun("transformers", repoId, undefined, { kind }),
        },
        llama: {
          installed: () => modelRunnerInstalled("llamacpp"),
          record: async (tag, dir, record) => {
            const row = require("./chat-files.cjs").writeRecord(getWorkspaceRoot(), tag, record, {
              dir,
            });
            await mainRunner.filesChanged();
            return Boolean(row);
          },
          test: async (tag, kind) => {
            if (governor?.status?.().halted)
              return { ok: false, error: "Stop everything is on: nothing starts until you resume" };
            if (kind === "embedding") return modelsApi.ollamaEmbedProbe(tag);
            if (kind === "rerank") {
              const ranked = await rerankTexts({ model: tag, query: "tea", texts: ["tea", "car"] });
              return ranked.ok ? { ok: true } : { ok: false, error: ranked.reason };
            }
            const slot = await loadLeases.runLoad("chat", () => mainRunner.service.test(tag));
            return slot.ran ? slot.value : { ok: false, error: "other models are still loading" };
          },
        },
        onnx: {
          ready: (kind) => require("./onnx-runner.cjs").ready(kind),
          test: (slug, kind) => onnxRunner().test(slug, kind),
        },
        speech: { test: (slug) => stt.testOwnEar(slug, ownEarTestClip()) },
        register: async (name, file, extra) => {
          // The same bytes under a second name when the drive allows it; Ollama then has nothing to copy.
          await require("./chat-files.cjs")
            .linkIntoOllama(getWorkspaceRoot(), name)
            .catch(() => undefined);
          return modelDownload.registerGgufWithFamily(name, file, emit, controller.signal, extra);
        },
        verify: async (name, kind) => {
          if (kind === "embedding") return modelsApi.ollamaEmbedProbe(name);
          const probe = await modelsApi.ollamaProbeRun(name);
          return probe.ok && String(probe.response || "").trim()
            ? { ok: true }
            : { ok: false, error: probe.error || "the model returned an empty response" };
        },
      },
    )
    .finally(() => {
      modelJobs.delete(id);
      modelPumps.delete(id);
      modelsApi.forgetLocalFolders();
    });
  // He named the runner himself: it stays the one that serves this model.
  if (result.ok && result.registeredAs && result.engine === "ollama" && payload?.runner)
    writeSettingsAsync({
      ...readSettings(),
      modelRunnerPicks: {
        ...(readSettings().modelRunnerPicks || {}),
        [result.registeredAs]: String(payload.runner),
      },
    });
  emit({ status: result.ok ? "done" : "failed", progress: 100, done: true, result });
  if (result.ok && result.registered) announceModelInstalled("ollama");
  return { id, ...result };
});

ipcMain.handle("models:check-launcher", (_e, id) => {
  return require("./local-library.cjs").checkRunnerRelease(String(id || ""));
});

ipcMain.handle("models:transfers", () => {
  const dir = paths.ensureDir("models");
  const file = path.join(dir, "transfers.json");
  return { ok: true, jobs: modelDownload.safety.recoverTransfers(file) };
});

ipcMain.handle("models:transfer", (_e, jobId, action) => {
  const pump = modelPumps.get(jobId);
  if (!pump) return { ok: false, error: "no such job" };
  if (action === "pause") {
    pump.paused = true;
    return { ok: true, status: "paused" };
  }
  if (action === "resume") {
    pump.paused = false;
    return { ok: true, status: "downloading" };
  }
  if (action === "cancel") {
    modelJobs.get(jobId)?.abort();
    return { ok: true, status: "cancelled" };
  }
  return { ok: false, error: "unknown action" };
});

ipcMain.handle("models:cancel", (_e, jobId) => {
  const controller = modelJobs.get(jobId);
  if (!controller) return { ok: false, error: "no such job" };
  controller.abort();
  modelJobs.delete(jobId);
  return { ok: true };
});

ipcMain.handle("components:detect", async () => {
  lastComponents = { detectedAt: Date.now(), components: await detectComponents() };
  return lastComponents;
});
// Static hardware description changes only when hardware changes, and every
// probe spawns a process — so it is cached and never re-run per UI tick.
let hardwareAt = 0;
let hardwareJob = null;
// While the wider capability probes (OS build, CPU flags, drives, network, power) are still running, the answer holds
// nothing for them; the next ask a few seconds later finds them cached, so a probe-less answer is not kept for 30 s.
const HARDWARE_FRESH_MS = 30000;
const HARDWARE_PENDING_RETRY_MS = 3000;
// The chat plan (model, context window) the kernel reads from <FRIDAY_ROOT>/runtime/chat-ctx.json, rebuilt from the
// current hardware facts. Best effort and never awaited by the caller: it must not delay the window or the kernel.
function warmChatPlan(force = false) {
  try {
    modelsApi.setEarVramGb?.(readSettings().earVramGb);
    void Promise.resolve(modelsApi.refreshChatPlan?.(force ? { force: true } : {})).catch(() => {});
  } catch {
    /* the kernel keeps its RAM ladder until the next warm */
  }
}
function detectHardwareCached(force = false) {
  const freshMs = lastHardware?.capabilities ? HARDWARE_FRESH_MS : HARDWARE_PENDING_RETRY_MS;
  if (!force && lastHardware && Date.now() - hardwareAt < freshMs)
    return Promise.resolve(lastHardware);
  hardwareJob ??= detectHardware(hardwareProbeOptions())
    .then((hw) => {
      adoptHardware(hw);
      // A forced probe means the hardware may have changed: the chat plan follows it.
      if (force) warmChatPlan(true);
      return hw;
    })
    .finally(() => {
      hardwareJob = null;
    });
  return hardwareJob;
}
ipcMain.handle("hardware:detect", (_e, force = false) => detectHardwareCached(force));

/** The last graphics report (gpuReport): the window's adapter for the GPU state, without asking Chromium again. */
let lastGpuReport = null;
/** Windows' graphics preference for FRIDAY as inspect() last read it, kept a minute (it changes only on a button). */
let gpuPreferenceMemo = { at: 0, value: null };
/** What Chromium does with the graphics card: the adapter, the ANGLE backend, what is on the card and what is not. */
async function gpuReport() {
  try {
    const info = await app.getGPUInfo("basic").catch(() => null);
    const report = gpuStatus.describeGpu(app.getGPUFeatureStatus(), info, {
      softwareMode: gpuGuard.softwareMode(),
      preference: process.platform === "win32" ? gpuPreferenceNote() : "",
      fallback: gpuGuard.status(),
    });
    // The record the command-line Doctor reads for its graphics row (<FRIDAY_ROOT>/runtime/gpu-status.json): rewritten only
    // when the answer changed, and a read-only folder is a quiet no-op.
    gpuStatus.writeStatus(paths.root(), report);
    gpuAccelerated = typeof report.accelerated === "boolean" ? report.accelerated : null;
    lastGpuReport = report;
    return report;
  } catch (error) {
    return {
      accelerated: null,
      text: `Graphics: status not available (${error?.message || error})`,
    };
  }
}
/** Windows' graphics preference for FRIDAY (inspect), from the minute-long memo unless `fresh`. Never throws. */
async function gpuPreferenceFound({ fresh = false } = {}) {
  if (!fresh && gpuPreferenceMemo.value && Date.now() - gpuPreferenceMemo.at < 60_000)
    return gpuPreferenceMemo.value;
  const value = await require("./gpu-preference.cjs").inspect(gpuPreferenceArgs());
  gpuPreferenceMemo = { at: Date.now(), value };
  return value;
}
/** What Windows really has for FRIDAY (electron/gpu-preference.cjs preferenceNote): a note for the report, never a wish. */
function gpuPreferenceNote() {
  return require("./gpu-preference.cjs").preferenceNote(gpuPreferenceMemo.value);
}
// ---- The hardware profile (electron/perf-profile.cjs): how much decoration this PC may carry right now. ----
// The page starts from it instead of painting the full glass look for a minute on a PC that cannot carry it, and takes
// it again (the existing "system:pressure" push) when the display or the power source changes.
/** The profile for this PC now. The facts are the saved plan's until a probe replaces them; an unknown stays unknown. */
function perfProfileNow() {
  const os = require("node:os");
  const state = gpuStateMemo.value;
  let drawing = "unknown";
  try {
    drawing = gpuStatus.compositingState(app.getGPUFeatureStatus(), {
      softwareMode: gpuGuard.softwareMode(),
    }).drawing;
  } catch {
    /* Chromium has not reported its compositing yet */
  }
  // Software drawing counts from the first profile (Chromium's own answer, read at once), not from the page's first sample.
  const base = state?.rendering || preReadyState.rendering || null;
  const software = base?.software === true || drawing === "software";
  let discrete;
  if (state?.compute) discrete = state.compute.discrete === true;
  else if (lastHardware) {
    try {
      const picked = require("./engine-fit.cjs").selectComputeGpu(routingHardwareFacts());
      discrete = Boolean(picked.gpu) && picked.gpu.integrated !== true;
    } catch {
      /* the card stays unknown */
    }
  }
  let display = null;
  try {
    const target = liveWin();
    display = target ? screen.getDisplayMatching(target.getBounds()) : screen.getPrimaryDisplay();
  } catch {
    /* no display answer yet */
  }
  let saver = false;
  try {
    saver = routingHardwareFacts()?.power?.batterySaver === true;
  } catch {
    /* the last probe's word is a bonus */
  }
  return require("./perf-profile.cjs").profileFor({
    tier: scheduler.tier(),
    gpu: {
      accelerated:
        gpuAccelerated ?? (drawing === "hardware" ? true : drawing === "software" ? false : null),
      discrete,
      guardSoftwareMode: gpuGuard.softwareMode() === true,
    },
    rendering: base || software ? { ...(base || {}), software } : null,
    display,
    power: {
      onBattery: livePowerState()?.onBatteryPower === true,
      saver,
      speedLimit: osSpeedLimit,
    },
    cores: os.cpus().length,
    ramGb: os.totalmem() / 1024 ** 3,
    env: process.env,
  });
}

// What the page says about its own frames (the heartbeat carries it): the dropped-frame share the resource governor holds
// heavy GPU work by, and the visual tier the live readers pace themselves by (electron/perf-profile.cjs).
const pageFrames = require("./perf-profile.cjs").createFrameReports();
/** The cadence of the page's current visual tier; before its first report, the hardware profile's tier. */
const perfCadenceNow = () =>
  require("./perf-profile.cjs").cadenceFor(pageFrames.cadenceTier(sentPerfProfile?.tier));
systemMonitor.setNetCadence(() => perfCadenceNow().netMs);

/** The pressure snapshot with the profile the page should draw by, which is remembered as sent. */
function pressureWithProfile(snapshot) {
  if (!snapshot) return snapshot;
  sentPerfProfile = perfProfileNow();
  return { ...snapshot, profile: sentPerfProfile };
}

/** A display or power-source change: the page gets the profile again, only when it is no longer the one it has. */
function pushPerfProfile(why) {
  try {
    if (!pressureMonitor) return;
    const next = perfProfileNow();
    if (require("./perf-profile.cjs").sameProfile(sentPerfProfile, next)) return;
    log(`hardware profile after ${why}: ${next.id} (${next.tier}), ${next.reason}`);
    const snapshot = pressureWithProfile(pressureMonitor.snapshot());
    for (const open of BrowserWindow.getAllWindows()) {
      if (!open.isDestroyed()) open.webContents.send("system:pressure", snapshot);
    }
  } catch (error) {
    log(`hardware profile not pushed: ${error?.message || error}`);
  }
}

ipcMain.handle("gpu:status", async () => {
  const report = await gpuReport();
  sentPerfProfile = perfProfileNow();
  return { ...report, profile: sentPerfProfile };
});
// "Try the graphics card again": the remembered strikes are forgotten at once. A start that draws in software restarts
// (Chromium picks software or the card before the app is ready); a start that already uses the card changes nothing.
function retryGpuNow() {
  const before = gpuGuard.status();
  const cleared = gpuGuard.reset();
  const restarting = before.mode === "software" && !app.__fridayQuitting;
  log(`graphics: strikes cleared by the owner (${before.mode}${restarting ? ", restarting" : ""})`);
  if (restarting) {
    setTimeout(() => void rootQuitGate("gpu-retry", () => life.requestRestart("gpu-retry")), 600);
  }
  return {
    ok: true,
    cleared,
    restarting,
    was: before.mode,
    log: [
      restarting
        ? "Graphics strikes cleared; FRIDAY restarts to try the card"
        : "Graphics strikes cleared",
    ],
  };
}
ipcMain.handle("gpu:retry", () => retryGpuNow());
// ---- GPU manager: one state for the permission row, the Doctor rows, the voice page and the status bar. ----
const gpuModePath = () => gpuManagerApi().modeFile(app.getPath("userData"));
const gpuStateFile = () => path.join(app.getPath("userData"), "gpu-state.json");
/** The kernel's GPU state file, rewritten when the answer changes and at least once a minute (gpu-manager). */
let gpuStateWriter = null;
/** The window record the last start left (gpu-state.json), kept until this start's first graphics report replaces it. */
let gpuPriorWindow;
/** The merged GPU state (electron/gpu-manager.cjs). Memoised 5 s; `fresh` re-reads the card's video memory. Never throws. */
async function gpuStateNow({ fresh = false } = {}) {
  if (!fresh && gpuStateMemo.value && Date.now() - gpuStateMemo.at < 5000)
    return gpuStateMemo.value;
  const gm = gpuManagerApi();
  try {
    const facts = routingHardwareFacts();
    const compute = require("./engine-fit.cjs").selectComputeGpu(facts);
    // Video memory from the one shared GPU reader (electron/system-monitor.cjs): its cache when it is recent, else one
    // read through it. There is no second nvidia-smi in the app, and AMD and Intel cards get their figure too.
    const vram = compute.gpu
      ? await gm.readVram({
          retries: 0,
          probe: async () => {
            const cached = systemMonitor.cachedVram();
            const reading =
              cached && Date.now() - cached.at < 120_000
                ? cached
                : await systemMonitor.refreshVram();
            return reading
              ? [{ vramTotalMb: reading.totalMb, vramUsedMb: reading.totalMb - reading.freeMb }]
              : [];
          },
        })
      : null;
    const preference = await gpuPreferenceFound();
    const value = gm.buildState({
      facts,
      compute,
      vram,
      chromium: app.getGPUFeatureStatus(),
      preference,
      mode: gm.readMode({ file: gpuModePath() }),
      marker: { software: gpuGuard.softwareMode() },
      rendering: preReadyState.rendering,
      portable: PORTABLE_RUN,
      maxVramGb: Number(process.env.FRIDAY_MAX_VRAM_GB) || 0,
      // How the window draws on a hybrid PC (electron/gpu-status.cjs hybridVerdict), and whether this start already asked
      // Chromium for the fast card (pre-ready): recorded in the state file for the next start's switch.
      // Before this start's first graphics report the last start's record stays, so an early write never erases it.
      window: lastGpuReport
        ? {
            integratedActive: lastGpuReport.integratedActive === true,
            discrete: lastGpuReport.discreteAvailable || "",
            forced: preReadyState.highPerformance === true,
          }
        : {
            ...(gpuPriorWindow === undefined
              ? (gpuPriorWindow = gm.readWindowRecord({ file: gpuStateFile() }))
              : gpuPriorWindow),
            forced: preReadyState.highPerformance === true,
          },
    });
    gpuStateWriter ||= gm.createStateFileWriter({ file: gpuStateFile() });
    gpuStateWriter.write(value);
    gpuStateMemo = { at: Date.now(), value };
    return value;
  } catch (error) {
    log(`gpu state not read: ${error?.message || error}`);
    return gpuStateMemo.value;
  }
}
ipcMain.handle("gpu:state", async (_e, options) => {
  const gm = gpuManagerApi();
  const file = gpuModePath();
  return {
    state: await gpuStateNow({ fresh: Boolean(options?.fresh) }),
    saved: require("node:fs").existsSync(file),
    mode: gm.readMode({ file }),
    // What this start really did (the saved choice applies from the next start).
    appliedGraphics: preReadyState.gpuMode?.graphics || "auto",
  };
});
ipcMain.handle("gpu:set-mode", (_e, change) => {
  const gm = gpuManagerApi();
  const wanted = {};
  if (change && gm.GRAPHICS_MODES.includes(String(change.graphics)))
    wanted.graphics = String(change.graphics);
  if (change && gm.COMPUTE_MODES.includes(String(change.compute)))
    wanted.compute = String(change.compute);
  const out = gm.writeMode({ file: gpuModePath(), change: wanted });
  if (out.ok && wanted.compute) {
    // Compute applies at once to speech (the kernel env refreshes on its next start).
    const cuda = gm.sttCudaFor(out.mode.compute);
    if (cuda) process.env.FRIDAY_STT_CUDA = cuda;
    else if (lastHardware) {
      delete process.env.FRIDAY_STT_CUDA;
      offerGpuToSpeech(lastHardware);
    } else delete process.env.FRIDAY_STT_CUDA;
  }
  gpuStateMemo = { at: 0, value: null };
  log(`gpu mode saved by the owner: graphics ${out.mode.graphics}, compute ${out.mode.compute}`);
  return {
    ok: out.ok,
    mode: out.mode,
    restartNeeded: out.mode.graphics !== (preReadyState.gpuMode?.graphics || "auto"),
  };
});
// Windows' per-program graphics choice is written only here, when the owner presses the button.
ipcMain.handle("gpu:use-fast-card", async () => {
  gpuStateMemo = { at: 0, value: null };
  gpuPreferenceMemo = { at: 0, value: null };
  return applyGpuPreference();
});

// The Doctor row for the window's graphics: the one gpu:status line, with "Try the graphics card again" as its fix.
async function graphicsDoctorRow() {
  const report = await gpuReport();
  const fb = report.fallback || null;
  const onCard = report.accelerated === true;
  const faulted = Boolean(fb && (fb.mode === "software" || fb.held || (fb.strikes || 0) > 0));
  return {
    id: "graphics",
    label: "Window graphics",
    group: "Hardware",
    status:
      onCard && !faulted ? "Ready" : report.accelerated === null && !faulted ? "Ready" : "Warning",
    detail: report.text,
    cause: faulted
      ? "The graphics driver faulted earlier, so FRIDAY drew in software to stay stable."
      : null,
    fix: faulted
      ? "Try the graphics card again: FRIDAY forgets the fault and re-tests the card."
      : null,
    fixable: faulted,
  };
}
// A start that drew on the card for a few minutes without a graphics crash clears the strike an earlier crash left.
{
  const clean = setTimeout(() => {
    if (gpuGuard.markHealthy())
      log("graphics: a clean session on the card, the earlier strike is cleared");
  }, systemHealth.GPU_CLEAN_MS);
  clean.unref?.();
}
// The staged start's milestones and what is still waiting (diagnostics and the boot screen's details).
ipcMain.handle("startup:timeline", () => ({
  timeline: scheduler.timeline(),
  stage: scheduler.status(),
}));
app.on("gpu-info-update", () => {
  void gpuReport().then((report) => {
    log(report.text);
    pushPerfProfile("a graphics report");
  });
});

// The shared hardware facts (electron/hardware.cjs hardwareFacts) once the probe has answered: the one object the
// voice budget, the Doctor "This PC" rows and the model router all read. Never throws; a probe that failed gives the
// all-unknown facts (cudaReady false), never a guess.
async function currentHardwareFacts(force = false) {
  try {
    await detectHardwareCached(force);
  } catch {
    /* the facts below describe an unknown PC */
  }
  try {
    if (!electronGpuInfo?.gpuDevice && app && typeof app.getGPUInfo === "function") {
      electronGpuInfo = (await app.getGPUInfo("basic")) || {};
    }
  } catch {
    /* no GPU answer from Electron */
  }
  return routingHardwareFacts();
}
ipcMain.handle("hardware:facts", async (_e, force) => {
  try {
    return { ok: true, facts: await currentHardwareFacts(force === true) };
  } catch (error) {
    return { ok: false, error: String(error?.message || error).slice(0, 200) };
  }
});

// ------------------------------------------------ resource governor ---
// One scheduler for video memory, RAM and heavy jobs (electron/resource-governor.cjs). It owns no timer: pressure
// is read on the loop-lag window that already runs, and the pieces it acts on (Ollama, the speech worker, queued
// downloads) are the ones that exist. A governor that failed to build leaves FRIDAY running without it.
const DOWNLOAD_CONCURRENCY_MAX = 4;
const governorApi = require("./resource-governor.cjs");
const idleLocalModels = governorApi.createIdleTracker({ minIdleMs: 45_000 });
// Everything that lives beside the governor and stops with it (plugin workers, MCP children, prewarm timers): built on
// first use further down (electron/capability-wiring.cjs), reached through these late bindings so Stop everything
// always finds it, whenever it was built.
let capabilityWiring = null;
let modelPrewarm = null;
const governorHalt = { hook: null, resume: null };
/** The governor's pressure level now; "ok" before it exists (its own actions may ask while it is being built). */
function governorLevelNow() {
  try {
    return governor?.level?.() || "ok";
  } catch {
    return "ok";
  }
}
const governor = (() => {
  try {
    const osApi = require("node:os");
    const MB = 1024 * 1024;
    return governorApi.createResourceGovernor({
      log: (line) => log(line),
      getStalls: () => stallJournal.shared.topLabels(3),
      getRecentLagMax: () => loopLag.recentMaxMs(),
      readMemory: () => ({ freeMb: osApi.freemem() / MB, totalMb: osApi.totalmem() / MB }),
      readVram: () => {
        const reading = systemMonitor.cachedVram();
        return reading && Date.now() - reading.at < 120_000 ? reading : null;
      },
      refreshVram: () => systemMonitor.refreshVram(),
      // A metered line holds background and prefetch downloads (the facts' own network read, never a new probe).
      getNetwork: () => ({ metered: routingHardwareFacts()?.network?.metered === true }),
      // The planned ModelSpec rows (weights, cache, window, placement) the setup plan recorded for this PC.
      getPlannedSpecs: () => require("./ollama-env.cjs").recordedSpecs(paths.root()),
      // Idle times by class and tier, the pin rule and the tier's memory margin and resident chat cap.
      ...residency.governorOptions(),
      // Stop everything also ends the capability workers, the MCP children and the waiting prewarms.
      onHalt: [(reason) => governorHalt.hook?.(reason)],
      onResume: [() => governorHalt.resume?.()],
      getFacts: () => {
        try {
          return routingHardwareFacts();
        } catch {
          return null;
        }
      },
      getPower: () => {
        const snapshot = pressureMonitor ? pressureMonitor.snapshot() : null;
        return {
          onBattery: Boolean(snapshot?.onBattery),
          speedLimit: Number(snapshot?.speedLimit) || 100,
          saver: false,
        };
      },
      actions: {
        // Ollama keeps a model resident; one that nothing has used since the last look is unloaded for real.
        unloadIdleModels: ({ busyOwners = [] } = {}) =>
          governorApi.unloadIdleOllama({
            ollamaRunning: () => modelsApi.ollamaRunning(),
            ollamaUnload: (id) => modelsApi.ollamaUnload(id),
            tracker: idleLocalModels,
            busyOwners,
          }),
        // The speech worker holds its lease for as long as it lives, so a held lease says nothing about a turn: the
        // worker itself knows (nothing in flight, not asked anything for a minute) and closes only then. The ear a live
        // Auto session holds (electron/model-residency.cjs voiceEngineIdleMs: never idle) stays until critical pressure.
        unloadSpeech: async () =>
          Number.isFinite(residency.voiceEngineIdleMs("stt", { level: governorLevelNow() }))
            ? stt.releaseIdle(60_000)
            : false,
        // The least recently used resident the load manager chose to make room for a bigger model, or one whose idle
        // time is over: each kind leaves memory its own way (a tag through Ollama, the speech worker by closing).
        evictModel: modelResidency.createEvictor({
          ollamaUnload: (id) => modelsApi.ollamaUnload(id),
          releaseSpeech: () => stt.releaseIdle(0),
          stopCore: () => modelsApi.stopCore?.(),
          // LM Studio, llama.cpp and the other runners: the runner manager's unload, else a stop of an engine FRIDAY
          // started (an engine the owner started is left alone).
          unloadEngineModel: modelResidency.createEngineUnload({
            unloadModel: (engine, id) => runnersNow().unloadModel(engine, id),
            isManaged: (engine) => modelsApi.engineLifecycle?.has?.(engine) === true,
            stopEngine: (engine) => modelsApi.stopEngine(engine),
          }),
          // The recall embedder is an Ollama model when the plan placed one; the kernel's tuned embedder drops itself
          // after its own idle time.
          unloadEmbed: async (spec) =>
            String(spec?.engine || "ollama") === "ollama" && spec?.id
              ? Boolean((await modelsApi.ollamaUnload(String(spec.id)))?.ok)
              : false,
        }),
        // Models Ollama holds that no lease booked leave after their class's idle time, whatever the pressure.
        unloadIdleByClass: modelResidency.createClassUnload({
          residency,
          ollamaRunning: () => modelsApi.ollamaRunning(),
          ollamaUnload: (id) => modelsApi.ollamaUnload(id),
          tracker: idleLocalModels,
          getRows: () => require("./ollama-env.cjs").recordedSpecs(paths.root()),
        }),
        // The wake and speech workers close outside Auto mode or while muted, and after their idle time inside it; an
        // engine FRIDAY started (not Ollama) stops after the chat class time.
        idleSweep: modelResidency.createIdleSweep({
          residency,
          releaseWake: (ms) => wakeEngine.releaseIdle(ms),
          releaseSpeech: (ms) => stt.releaseIdle(ms),
          engineSweep: (extra) => modelsApi.engineLifecycle.sweep(extra),
        }),
      },
      notify: (line) => send("governor:notice", { line }),
    });
  } catch (error) {
    log(`resource governor not started: ${String(error?.message || error)}`);
    return null;
  }
})();

// ---- The one live GPU reader (electron/system-monitor.cjs) gets what it needs to name and attribute, and feeds the
// kernel: every fresh reading rebuilds the merged GPU state and the state file the kernel reads before each model load
// (rewritten when the answer changes, at least once a minute), so the kernel's view is live while FRIDAY runs.
const COMPUTE_GPU_ROLES = new Set(["kernel", "stt", "core", "ollama", "runner", "engine"]);
let gpuFactsMemo = { at: 0, value: [] };
systemMonitor.setGpuContext({
  roles: () => qosRows(),
  facts: () => {
    if (Date.now() - gpuFactsMemo.at < 60_000) return gpuFactsMemo.value;
    const listed = routingHardwareFacts()?.gpus;
    const gpus = Array.isArray(listed) ? listed : [];
    gpuFactsMemo = {
      at: Date.now(),
      value: gpus.map((g) => ({
        name: g.name,
        vramMb: Number(g.vramGb) > 0 ? Math.round(Number(g.vramGb) * 1024) : null,
        integrated: g.integrated === true,
      })),
    };
    return gpuFactsMemo.value;
  },
  // On battery on a hybrid laptop with no FRIDAY work on the card, nvidia-smi would wake the sleeping card: skipped.
  nvidiaAllowed: () => {
    if (pressureMonitor?.snapshot()?.onBattery !== true) return true;
    const adapters = (lastGpuReport?.adapters || []).filter((a) => a.vendor !== "Microsoft");
    if (!(lastGpuReport?.hybrid === true || adapters.length >= 2)) return true;
    const processes = systemMonitor.cachedGpu()?.processes || [];
    return processes.some((p) => COMPUTE_GPU_ROLES.has(p.role) && p.dedicatedMb > 0);
  },
  resident: () => (governor?.status().resident.length || 0) > 0,
});
systemMonitor.onGpuSample(() => void gpuStateNow({ fresh: true }));

// Every heavy model load asks the governor first (electron/load-lease.cjs): the local chat model here, the speech
// worker in electron/stt.cjs. With no governor the loads run exactly as before.
const loadLeases = require("./load-lease.cjs").createLoadLeases({
  governor,
  log: (line) => log(line),
  notify: (line) => send("governor:notice", { line }),
});
loadHooks.afterLoad("stt", (engine) => engine.setLoadLeases(loadLeases));
// A plan-restart re-warm of the speech worker never runs while Stop everything is on.
loadHooks.afterLoad("stt", (engine) => engine.setRewarmGate?.(() => !governor?.status?.().halted));
// Core's start and the Ollama server's start take their turn in the same one-at-a-time model-load slot. While stop
// everything is on nothing starts.
modelsApi.setLoadLane?.(async (run, options) => {
  syncGovernorHalt();
  const halted = () => Boolean(governor?.status?.().halted);
  if (halted()) return { ran: false, reason: "halted" };
  const slot = await loadLeases.runLoad("chat", run, options);
  // A load cancelled by stop everything while it waited is not started late.
  return !slot.ran && halted() ? { ran: false, reason: "halted" } : slot;
});

/**
 * llama.cpp, her main runner (electron/main-runner.cjs): on unless the owner switched it off. Every local model goes there
 * first; Ollama and the others take what it cannot run. It starts with the services at boot, or with the first model.
 */
let appliedLlamaRunner;
let onnxServer = null;
const mainRunner = require("./main-runner.cjs").createMainRunner({
  models: modelsApi,
  residency,
  leases: loadLeases,
  root: () => paths.root() || "",
  enabled: () => ownerPrefToggle("llamaRunnerEnabled", true) !== false,
  picks: () => readSettings().modelRunnerPicks || {},
  governorStatus: () => governor?.status() || null,
  facts: () => {
    try {
      return routingHardwareFacts();
    } catch {
      return null;
    }
  },
  freeVramMb: () => systemMonitor.cachedVram()?.freeMb,
  specOf: residencySpecOf,
  kernelRequest: (method, params, timeoutMs) =>
    kernelReady ? kernelRequest(method, params, timeoutMs) : Promise.reject(new Error("not ready")),
  answerKernel: (params) => sendSessionKernel("runner.decide", params),
  send,
  rewarm: (tag) => loadLeases.runLoad("voice", () => warmAndPrime(tag)),
  catalogueChanged: () => {
    if (kernelReady) void syncKernelModels(true).catch(() => undefined);
  },
  // A memory model in the ONNX format answers from its own runner.
  openOther: async (tag) => {
    const slug = onnxSlugOf(tag);
    return slug ? onnxRunner().open(slug) : null;
  },
  installed: modelRunnerInstalled,
  isRunning: (id) => localRunnerSeen(id),
  log: (line) => log(line),
});
modelsApi.setOnnxRunner(onnxRunner());
/** Did this runner answer when the catalogue was last read? */
function localRunnerSeen(id) {
  return (routableCache.models || []).some(
    (m) =>
      m?.meta?.kind === "local" && (m.meta.runner || m.meta.providerId) === id && m.meta.loaded,
  );
}

// The speech worker books its own spec (and the planned size) with the governor, so it is a resident the idle sweep sees.
loadHooks.afterLoad("stt", (engine) => engine.setResidency?.(residency));

// ------------------------------------------------ capability manager ---
// Prewarm (electron/model-prewarm.cjs): one model is loaded ahead of the turn that is about to need it, through the
// governor's prefetch rate, never under pressure or on battery, never on a PC tier that does not run that trigger.
const coldLoadStats = require("./model-prewarm.cjs").createColdLoadStats({
  read: () => {
    try {
      return readSettings().modelColdLoadMs || {};
    } catch {
      return {};
    }
  },
  write: (table) => writeSettingsAsync({ ...readSettings(), modelColdLoadMs: table }),
});
modelPrewarm = require("./model-prewarm.cjs").createPrewarm({
  tier: () => scheduler.tier(),
  warm: ({ tag, trigger }) => {
    const startedAt = Date.now();
    return loadLeases
      .runLoad("prefetch", () => warmAndPrime(tag, trigger), {
        // A voice load pre-empts a warm-up: the warm is unloaded (keep_alive 0) so the speech model gets the card.
        cancel: () => modelsApi.ollamaUnload(tag),
        label: `${tag} warm`,
      })
      .then((slot) => {
        if (slot?.ran) coldLoadStats.record(tag, Date.now() - startedAt);
        return { ok: Boolean(slot?.ran) };
      });
  },
  allowed: () => !governor || (governor.allowsPrefetch() && !governor.status().halted),
  isResident: (tag) => residentModelTag(tag),
  log: (line) => log(line),
});
/** True when the governor sees this Ollama tag resident (loaded now, or held by a lease). */
function residentModelTag(tag) {
  try {
    const want = modelResidency.normalizeTag(tag);
    return Boolean(
      want &&
      governor?.status().resident.some((row) => modelResidency.normalizeTag(row.id) === want),
    );
  } catch {
    return false;
  }
}
/** The capability host, the plugin and MCP bindings and the idle sweep: built on first use, never at boot. */
function capabilityWiringNow() {
  capabilityWiring ||= require("./capability-wiring.cjs").createCapabilityWiring({
    plugins,
    connectors,
    getRoot: () => paths.root() || getWorkspaceRoot(),
    getRoots: () => capabilityRoots(),
    services: pluginServices,
    governor,
    tier: () => scheduler.tier(),
    battery: () => {
      try {
        return Boolean(pressureMonitor?.snapshot()?.onBattery);
      } catch {
        return false;
      }
    },
    prewarm: modelPrewarm,
    runners: () => runnerManager,
    log: (line) => log(line),
  });
  return capabilityWiring;
}

/**
 * The model runner manager (electron/runner-manager.cjs): the one registry and lifecycle of Ollama, LM Studio, llama.cpp,
 * FRIDAY Core, the Hugging Face runner, the kernel libraries and the other servers, built on first use (the idle task
 * below, a Doctor scan). It rides the governor tick for its idle sweep and Stop everything for its halt through the
 * capability wiring; its status joins `governor:status` as `runners`, its rows join the Doctor.
 */
let runnerManager = null;

/** A local model another runner (LM Studio, llama.cpp, ...) reports as loaded, from the runner manager's last read. */
function residentInRunner(model) {
  try {
    const runner = model?.meta?.providerId;
    const id = model?.meta?.modelName;
    if (!runner || !id || !runnerManager) return false;
    return runnerManager
      .status()
      .resident.some((row) => row.runner === runner && row.id === id && row.state === "ready");
  } catch {
    return false;
  }
}
function runnersNow() {
  if (runnerManager) return runnerManager;
  const { createRunnerManager } = require("./runner-manager.cjs");
  const { createRunnerAdapters } = require("./runner-adapters.cjs");
  runnerManager = createRunnerManager({
    adapters: createRunnerAdapters({
      models: modelsApi,
      keepAliveFor: (role) => residency.keepAliveFor(role),
      kernel: { ready: () => kernelReady },
      speech: stt,
      userData: () => keyStoreRoot(),
    }),
    governor,
    facts: () => routingHardwareFacts(),
    tier: () => scheduler.tier(),
    battery: () => {
      try {
        return Boolean(pressureMonitor?.snapshot()?.onBattery);
      } catch {
        return false;
      }
    },
    log: (line) => log(line),
    emit: (event) => {
      // Breaker and halt changes are worth a line; every runner-state and runner-load change is in governor:status.
      if (event?.type === "runner-breaker" || event?.type === "runner-halt") {
        log(`runner ${event.type}: ${JSON.stringify(event).slice(0, 200)}`);
      }
    },
  });
  // A halt that came before the manager existed (Stop everything is on) holds it too.
  try {
    if (governor?.status().halted) void runnerManager.halt("stop-everything");
  } catch {
    /* the governor tick halts it on the next stop */
  }
  return runnerManager;
}
// Stop everything and the app quit reach the workers and MCP children even when nothing had started them.
governorHalt.hook = (reason) => {
  // The governor says "halted" only after its hooks: the stop itself is asked for here.
  void mainRunner.halt();
  onnxRunner().stop();
  memoryReranker?.stop();
  return capabilityWiringNow().stopAll(reason || "stop-everything");
};
governorHalt.resume = () => {
  void mainRunner.settle();
  return capabilityWiringNow().resume();
};

// Every download loop yields the line to interactive traffic through the governor's one share rule.
require("./download-safety.cjs").setBulkPacer((bytes) => (governor ? governor.netPace(bytes) : 0));
// The line speed those downloads taught the governor decides how many connections the next segmented download opens.
require("./download-safety.cjs").setLineSpeedReader(() => (governor ? governor.lineBps() : 0));

/**
 * Book what the engines measured (Ollama's /api/ps, the runner manager's loaded models, a running FRIDAY Core) with the
 * governor: rate limited, one at a time, never while everything is stopped, and the runner manager is only read when
 * something already built it. An engine that does not answer only means its old booking stays.
 */
const RECONCILE_EVERY_MS = 20_000;
let reconcileAt = 0;
let reconciling = false;
async function reconcileResidents({ force = false } = {}) {
  if (!governor || reconciling) return null;
  if (!force && Date.now() - reconcileAt < RECONCILE_EVERY_MS) return null;
  if (governor.status().halted) return null;
  reconciling = true;
  reconcileAt = Date.now();
  try {
    // Ollama's /api/ps read has its own short timeout; an Ollama that is not running answers at once.
    const ollama = await Promise.resolve(modelsApi.ollamaRunning()).catch(() => null);
    const runners = runnerManager ? runnerManager.status() : null;
    const measured = modelResidency.measuredResidents({
      ollama,
      runners,
      plannedRows: plannedSpecRows(),
      residency,
    });
    return governor.reconcile(measured.rows, { engines: measured.engines });
  } catch (error) {
    log(`resident reconcile failed: ${String(error?.message || error)}`);
    return null;
  } finally {
    reconciling = false;
  }
}

/** One window of the main event loop (electron/loop-lag.cjs): feed the lag rule, then take a pressure reading. */
function governorWindow(window) {
  if (!governor) return;
  stallJournal.mark("governor");
  void governor
    .onLag(window)
    .then(() => governor.tick())
    // The capability host stops what has been idle past its class time (one sweep on the governor's own tick).
    .then(() => capabilityWiring?.sweep())
    // The GPU load and the page's own fresh dropped-frame share (its heartbeat, else 0) hold heavy GPU work.
    .then(() =>
      governor.onFrames({
        gpuPct: systemMonitor.cachedGpuLoad()?.percent ?? 0,
        droppedPct: visibility.isActive() ? pageFrames.droppedPct() : 0,
      }),
    )
    .then(() => {
      // One reading for the yield rule: the governor's pressure level and its dropped-frame hold (no timer of its own).
      const state = governor.status();
      inferenceYield.update({
        pressure: state.level || "ok",
        frameDrop: Boolean(state.frames?.held),
      });
    })
    // What the engines really hold is booked (a model loaded outside a lease), so the plan matches the PC.
    .then(() => reconcileResidents())
    // The Install Manager services (databases, Docker) FRIDAY started stop after their idle time, on this same tick.
    .then(() => toolServices.sweep({ everyMs: require("./tool-services.cjs").SWEEP_MS }))
    .then(() => learnScheduleTick())
    .catch((error) => log(`resource governor tick failed: ${String(error?.message || error)}`));
}

/** Run `fn` inside the governor's cap for `cls`; tells the caller once when it has to wait. */
function cappedJob(cls, fn, signal, onWaiting, options = {}) {
  if (!governor) return fn();
  const lane = governor.status().jobs[cls];
  if (lane && lane.running >= lane.cap && typeof onWaiting === "function") {
    onWaiting(`waiting for a free ${cls} slot (${lane.queued + 1} in line)`);
  }
  return governor.run(cls, () => fn(), { priority: "chat", signal, ...options });
}

/** The page is stuck: a native notice (the page itself cannot draw one). */
function notifyWindowStuck(autoMs) {
  try {
    const { Notification } = require("electron");
    if (!Notification.isSupported()) return;
    const body = autoMs
      ? "FRIDAY is busy and not answering. It will offer to reload, and reload by itself if it stays stuck."
      : "FRIDAY is busy and not answering. It will offer to reload.";
    new Notification({ title: "FRIDAY is not responding", body, silent: true }).show();
  } catch {
    /* the reload prompt still follows */
  }
}

/** The governor's own status plus what the capability manager keeps loaded and how the last turn was routed. */
function governorStatusNow() {
  if (!governor) return { ok: false, error: "resource governor is not running" };
  const base = governor.status();
  let capabilities = null;
  try {
    capabilities = capabilityWiring ? capabilityWiring.status() : { built: false };
  } catch {
    capabilities = null;
  }
  let mcp = null;
  try {
    mcp = capabilityWiring?.host?.status()?.byKind?.mcp || null;
  } catch {
    mcp = null;
  }
  return {
    ...base,
    capabilities: capabilities ? { ...capabilities, mcp } : null,
    runners: capabilities?.runners ?? null,
    residency: residency.status(),
    prewarm: modelPrewarm ? modelPrewarm.status() : null,
    route: lastChatRoute,
  };
}
ipcMain.handle("governor:status", () => governorStatusNow());

/**
 * Chat and voice runtime control ("qwen unload karo", "GPU free karo"; the renderer gates both behind the autonomy dial
 * first). Unload goes through the governor's evict, so every engine leaves memory its own way; a model only a runner
 * reports (LM Studio, llama.cpp, ...) goes to that runner's unload, and an Ollama tag nothing booked to Ollama's own.
 * Free memory is the governor's relieve, repeated until nothing idle is left: a pinned, leased or in-use model is never
 * touched, and nothing runs while Stop everything is on. Unloading only frees memory, so it is allowed while halted.
 */
ipcMain.handle("governor:evict", async (_e, id, runner) => {
  const want = String(id || "")
    .trim()
    .slice(0, 300);
  if (!want) return { ok: false, id: want, freedMb: 0, reason: "no-id" };
  try {
    if (governor) {
      const out = await governor.evict(want, { why: "owner-chat" });
      if (out.ok || out.reason !== "not-resident") return out;
    }
    const row = (runnerManager ? runnerManager.status().resident : []).find(
      (r) => r.id === want && r.state === "ready" && (!runner || r.runner === runner),
    );
    if (row) {
      const out = await runnersNow().unloadModel(row.runner, row.id);
      return out.ok
        ? { ok: true, id: row.id, freedMb: Number(row.sizeMb) || 0, runner: row.runner }
        : {
            ok: false,
            id: row.id,
            freedMb: 0,
            reason: out.unsupported ? "unsupported" : "engine-refused",
            runner: row.runner,
            error: out.error ? String(out.error) : undefined,
          };
    }
    if (want.includes(":") && !want.includes("/")) {
      const out = await modelsApi.ollamaUnload(want);
      if (out?.ok) return { ok: true, id: want, freedMb: 0, runner: "ollama" };
    }
    return { ok: false, id: want, freedMb: 0, reason: "not-resident" };
  } catch (error) {
    return {
      ok: false,
      id: want,
      freedMb: 0,
      reason: "error",
      error: String(error?.message || error),
    };
  }
});
ipcMain.handle("governor:relieve", async (_e, options) => {
  if (!governor) return { ok: false, freed: [], freedMb: 0, reason: "no-governor" };
  if (governor.status().halted) return { ok: false, freed: [], freedMb: 0, reason: "halted" };
  const freed = [];
  let last = null;
  try {
    for (let i = 0; i < 16; i += 1) {
      last = await governor.relieve({ gpuOnly: Boolean(options?.gpuOnly), why: "owner-chat" });
      if (!last?.ok) break;
      freed.push({ id: last.id, freedMb: Number(last.freedMb) || 0 });
    }
  } catch (error) {
    last = { ok: false, reason: "error", error: String(error?.message || error) };
  }
  if (freed.length) {
    const names = freed.map((f) => f.id).join(", ");
    send("governor:notice", { line: `Freed ${names}.` });
  }
  return {
    ok: freed.length > 0,
    freed,
    freedMb: freed.reduce((sum, f) => sum + f.freedMb, 0),
    reason: freed.length ? null : String(last?.reason || "nothing-to-free"),
  };
});

/**
 * Owner Start and Stop on a plugin or MCP server row. Start loads it through the capability host (the same lane,
 * caps and backoff as a real use) and lets it idle out by its class time; Stop ends it now. Never throws.
 */
ipcMain.handle("capabilities:start", async (_e, id) => {
  const text = String(id || "");
  if (!text) return { ok: false, error: "no item named" };
  try {
    const host = capabilityWiringNow().ensureHost();
    host.retry(text);
    const lease = await host.ensure(text, { reason: "owner-start", priority: "app" });
    host.release(lease);
    return { ok: true };
  } catch (error) {
    return { ok: false, error: String(error?.message || error) };
  }
});
ipcMain.handle("capabilities:stop", async (_e, id) => {
  const text = String(id || "");
  if (!text) return { ok: false, error: "no item named" };
  try {
    await capabilityWiringNow().ensureHost().forget(text, "owner-stop");
    return { ok: true };
  } catch (error) {
    return { ok: false, error: String(error?.message || error) };
  }
});

// Live measured telemetry. The renderer subscribes once; the main process
// samples on a single interval and broadcasts to every screen.
ipcMain.handle("system:metrics", () => systemMonitor.snapshot());
ipcMain.handle("system:metrics-subscribe", () => systemMonitor.subscribe());
ipcMain.handle("system:metrics-unsubscribe", () => {
  systemMonitor.unsubscribe();
  return true;
});

// Live FRIDAY service health (kernel, workspace, database, local engines).
ipcMain.handle("system:health", () => serviceHealth.snapshot());
ipcMain.handle("system:health-subscribe", () => serviceHealth.subscribe());
ipcMain.handle("system:health-unsubscribe", () => {
  serviceHealth.unsubscribe();
  return true;
});

let sensorsCache = { at: 0, value: null };
let sensorsJob = null;
ipcMain.handle("system:sensors", async () => {
  const { detectSensors } = require("./hardware.cjs");
  if (sensorsCache.value && Date.now() - sensorsCache.at < 15000) return sensorsCache.value;
  sensorsJob ??= detectSensors()
    .then((value) => {
      sensorsCache = { at: Date.now(), value };
      return value;
    })
    .finally(() => {
      sensorsJob = null;
    });
  return sensorsJob;
});
// Windows Security posture. PowerShell probes are slow, so one shared job is
// cached for a minute — the panel never spawns a process per render.
let securityCache = { at: 0, value: null };
let securityJob = null;
ipcMain.handle("system:security", async () => {
  const { detectSecurity } = require("./hardware.cjs");
  if (securityCache.value && Date.now() - securityCache.at < 60000) return securityCache.value;
  securityJob ??= detectSecurity()
    .then((value) => {
      securityCache = { at: Date.now(), value };
      return value;
    })
    .catch(() => securityCache.value)
    .finally(() => {
      securityJob = null;
    });
  return securityJob;
});
// Self Atlas: where FRIDAY is, what she is and what state she is in, read from real probes.
// One shared job, cached for 10 seconds, so a page that polls never stacks probes.
let atlasCache = { at: 0, value: null };
let atlasJob = null;
ipcMain.handle("self:atlas", async () => {
  if (atlasCache.value && Date.now() - atlasCache.at < 10000) return atlasCache.value;
  atlasJob ??= (async () => {
    const root = getWorkspaceRoot() || paths.root() || "";
    const resourcePaths = require("./resource-paths.cjs");
    const value = await require("./self-atlas.cjs").buildAtlas({
      root,
      appDir: root ? paths.programDir() : "",
      exePath: app.getPath("exe"),
      isPackaged: app.isPackaged,
      portableDir: process.env.PORTABLE_EXECUTABLE_DIR || "",
      channel: BUILD_CHANNEL.isTest ? "test" : "production",
      version: productVersion(),
      epoch: fridayVersion.identity().epoch,
      runtime: {
        electron: process.versions.electron,
        node: process.versions.node,
        chrome: process.versions.chrome,
      },
      pid: process.pid,
      kernel: async () => {
        try {
          const response = await fetch(`http://${KERNEL_HOST}:${KERNEL_PORT}/health`, {
            signal: AbortSignal.timeout(1500),
          });
          if (!response.ok) return { reachable: false, error: `HTTP ${response.status}` };
          return {
            reachable: true,
            health: await response.json().catch(() => ({})),
            port: KERNEL_PORT,
            pid: kernel && kernel.pid ? kernel.pid : null,
          };
        } catch (error) {
          return { reachable: false, error: error.message };
        }
      },
      services: async () => ((await serviceHealth.snapshot()) || {}).services || [],
      shippedConfig: (name) => resourcePaths.resolveConfigFile(name),
      databaseFile: root ? paths.databaseFile() : "",
      // The root index, written from the disk and setup's record when none exists for this folder yet.
      inventory: () => (root ? installInventory.readIndex(root).inventory : null),
      folder: () => rootRegistry.lastFolderReport(root),
    });
    atlasCache = { at: Date.now(), value };
    return value;
  })().finally(() => {
    atlasJob = null;
  });
  return atlasJob;
});
// What lies in the FRIDAY folder, whose it is, and FRIDAY's own files (electron/folder-report.cjs). Looking runs in the scan
// worker; a repair and a tidying are started by the owner's yes (src/lib/friday/folder-health.ts) and take turns.
const folderRoots = () => ({
  root: getWorkspaceRoot() || "",
  appRoot: packagedCapabilityRoot(),
  version: productVersion(),
});
let folderWork = Promise.resolve();
/**
 * Looks in the background after the start; the answer is kept in integrity.json for Doctor, the Atlas and the chat. What was
 * not there at the last look is told once: nothing is moved or repaired before his yes.
 */
function lookAtFolder(root) {
  rootRegistry
    .folderReport({ ...folderRoots(), root })
    .then((seen) => {
      if (!seen?.counts) return;
      const folder = require("./folder-report.cjs");
      log(`own files: ${folder.doctorRow(seen).detail}`);
      const notice = folder.noticeOf(seen.news);
      if (notice) send("toolpacks:notice", { ...notice, caller: "folder", at: Date.now() });
    })
    .catch((error) => log(`own files: ${error?.message || error}`, "warn"));
}
/** The switches of an item of his follow it to its new place, as they are. */
function carrySwitches(root, from, to) {
  capabilityIndex.editState(root, (record) => {
    let moved = false;
    for (const key of Object.keys(record))
      if ((key === from || key.startsWith(`${from}#`)) && typeof record[key] === "boolean") {
        record[to + key.slice(from.length)] = record[key];
        delete record[key];
        moved = true;
      }
    return moved;
  });
}
ipcMain.handle("self:folder", async (_e, op, value) => {
  const roots = folderRoots();
  if (!roots.root) return { ok: false, error: "No FRIDAY folder is selected." };
  const folder = require("./folder-report.cjs");
  if (op === "last") return rootRegistry.lastFolderReport(roots.root);
  if (op === "map") return { ok: true, root: roots.root, rows: folder.mapOf(roots.root) };
  if (op === "whose") return folder.whoseIs(roots, String(value || "").slice(0, 1000));
  if (op === "look") return rootRegistry.folderReport({ ...roots, deep: value === true });
  if (!["repair", "tidy", "undo"].includes(op)) return { ok: false, error: "unknown request" };
  const work = folderWork.then(async () => {
    const onItem = (from, to) => carrySwitches(roots.root, from, to);
    const done =
      op === "repair"
        ? await require("./architecture-index.cjs").runScanJob({ ...roots, job: "folder", op })
        : op === "tidy"
          ? folder.tidy({
              ...roots,
              // Only what stood in the question he said yes to.
              paths: Array.isArray(value) ? value.map(String) : [],
              onItem,
            })
          : folder.undoTidy({ root: roots.root, id: String(value || ""), onItem });
    capabilityIndex.invalidate();
    send("capabilities:changed", { folder: op });
    const report = await rootRegistry.folderReport(roots);
    return { ...done, report };
  });
  folderWork = work.catch(() => undefined);
  return work;
});
// PC reliability: crashes, WER reports, restart pending, startup, services, updates, processes.
// Read-only PowerShell probes are slow, so one shared job is cached for two minutes.
let reliabilityCache = { at: 0, value: null };
let reliabilityJob = null;
ipcMain.handle("system:reliability", async () => {
  const { detectReliability } = require("./hardware.cjs");
  if (reliabilityCache.value && Date.now() - reliabilityCache.at < 120000) {
    return reliabilityCache.value;
  }
  reliabilityJob ??= detectReliability()
    .then((value) => {
      reliabilityCache = { at: Date.now(), value };
      return value;
    })
    .catch(() => reliabilityCache.value)
    .finally(() => {
      reliabilityJob = null;
    });
  return reliabilityJob;
});
// PC inventory (electron/pc-inventory.cjs): installed software, running apps with listening ports, and peripherals.
// Read-only, names and counts only, cached inside the module. `force` re-reads once; it never starts a timer.
let pcInventoryOwner = null;
const pcInventory = () => (pcInventoryOwner ??= require("./pc-inventory.cjs").createPcInventory());
ipcMain.handle("system:software", (_event, force) =>
  pcInventory().software({ force: force === true }),
);
ipcMain.handle("system:apps", (_event, force) => pcInventory().apps({ force: force === true }));
ipcMain.handle("system:peripherals", (_event, force) =>
  pcInventory().peripherals({ force: force === true }),
);
ipcMain.handle("system:open-security", () => {
  const { openWindowsSecurity } = require("./hardware.cjs");
  return { ok: openWindowsSecurity() };
});
ipcMain.handle("components:open-source", (_e, url) => {
  if (typeof url === "string" && /^https:\/\//.test(url)) shell.openExternal(url);
  return true;
});

// The application entry in the Updates panel comes from the SAME verified
// GitHub release channel the Settings → Updates screen uses (TEST prereleases
// from test-build.yml, OFFICIAL releases from release.yml). There is no second
// update feed: one detect → download → owner approval → install → restart path.
async function releaseChannelAppUpdate(currentVersion) {
  const root = getWorkspaceRoot();
  if (!root) return null;
  const check = await githubSync.checkUpdate(root, {
    channel: "release",
    // A TEST build asks the test channel, exactly as Settings does.
    ...(BUILD_CHANNEL.isTest ? { updateChannel: "test" } : {}),
    currentVersion,
  });
  if (!check?.ok) {
    return {
      error: check?.error || "The update check failed.",
      status: check?.status,
      resetAt: check?.resetAt,
    };
  }
  if (!check.updateAvailable) return null;
  return {
    available: check.version,
    channel: check.updateChannel,
    testBuild: Boolean(check.testBuild),
    notes: check.title ? `${check.title}\n\n${check.notes || ""}`.trim() : check.notes || "",
  };
}

ipcMain.handle("updates:check", async () => {
  const found = await checkAllUpdates({
    version: productVersion(),
    scan: lastScan,
    appUpdate: releaseChannelAppUpdate,
  });
  // A failed check is shown in the place that already shows it (the stored last failure), not hidden as "no update".
  const root = getWorkspaceRoot();
  if (root) {
    try {
      if (found.checkError) {
        const reason = String(found.checkError.message).slice(0, 300);
        githubSync.writeStoredConfig(root, {
          lastCheckError: reason,
          lastFailedAt: Date.now(),
          lastCheckRateLimited: /(api|rate) limit/i.test(reason),
        });
      } else if (githubSync.readConfig(root).lastCheckError) {
        githubSync.writeStoredConfig(root, { lastCheckError: "", lastFailedAt: 0, nextRetryAt: 0 });
      }
    } catch {
      /* the list is still returned */
    }
  }
  return found;
});

ipcMain.handle("updates:apply", (_e, update) =>
  applyUpdate({
    root: getWorkspaceRoot(),
    update,
    onProgress: (progress) => send("updates:progress", progress),
    // Downloading is the checksum-verified release download; installing stays
    // behind the explicit owner approval in github:install-update.
    installApp: async (info) => {
      const root = getWorkspaceRoot();
      const wantTest = info?.testBuild === true;
      const check = await githubSync.checkUpdate(root, {
        channel: "release",
        updateChannel: wantTest ? "test" : "stable",
        currentVersion: productVersion(),
      });
      if (!check?.ok) {
        return { ok: false, error: check?.error || "The release could not be read." };
      }
      const progress = (p) => {
        send("updates:progress", p);
        send("github:download-progress", p);
      };
      // The same staging as the Download button, so FRIDAY's record of this download exists when the page asks
      // github:install-update to run it.
      const result = await stageInstaller({ root, check, onProgress: progress });
      return { ...result, requiresApproval: true, testBuild: Boolean(check?.testBuild) };
    },
  }),
);
ipcMain.handle("updates:rollback", (_e, entry) => rollbackUpdate(entry || {}));

// ---- Restart coordination --------------------------------------------------
// One authoritative set of reasons a restart is pending. It is deduplicated,
// survives navigation and is cleared by an actual restart, so the UI can show
// a single persistent notice instead of a prompt per file event.
const restartReasons = new Map();

function noteRestartRequired(reason) {
  const key = String(reason || "configuration change");
  if (restartReasons.has(key)) return restartState();
  restartReasons.set(key, Date.now());
  const state = restartState();
  send("app:restart-required", state);
  return state;
}

function restartState() {
  return {
    required: restartReasons.size > 0,
    reasons: [...restartReasons.entries()].map(([reason, at]) => ({ reason, at })),
  };
}

ipcMain.handle("app:restart-state", () => restartState());

/** Real relaunch. Owned processes exit before the new instance starts. */
ipcMain.handle("app:restart", (_e, reason) => {
  void restartFriday(reason || "requested by the user");
  return true;
});

ipcMain.handle("app:lifecycle-preview", () => lifecyclePreview());

// Repair and remove (Settings -> Updates): what the in-app uninstall entry can do on this install, and the entry itself. The
// real uninstaller runs after FRIDAY exits; electron/app-uninstall.cjs holds the rules and the native confirmation.
function uninstallDeps() {
  return {
    platform: process.platform,
    packaged: app.isPackaged,
    portable: PORTABLE_RUN,
    portableData: portableMode.home || "",
    execPath: process.execPath,
    readRegistry: (key, name) => require("./installer-catalog.cjs").readRegistryString(key, name),
    exists: (file) => require("node:fs").existsSync(file),
  };
}
ipcMain.handle("app:uninstall-info", () => {
  const { describe } = require("./app-uninstall.cjs");
  const info = describe(uninstallDeps());
  return { ...info, uninstaller: undefined };
});
ipcMain.handle("app:uninstall", async (_e, payload) => {
  const mode = payload && typeof payload === "object" ? payload.mode : "";
  return require("./app-uninstall.cjs").run(mode, {
    ...uninstallDeps(),
    pid: process.pid,
    confirm: async ({ message, detail, buttons }) => {
      const { response } = await dialog.showMessageBox(liveWin(), {
        type: "warning",
        buttons,
        defaultId: 1,
        cancelId: 1,
        title: "Uninstall FRIDAY",
        message,
        detail,
      });
      return response === 0;
    },
    spawn: (command, args, options) => require("node:child_process").spawn(command, args, options),
    shutdown: () => void life.requestShutdown("uninstall", { delayMs: 1200 }),
  });
});

ipcMain.handle("app:shutdown", (_e, reason) => {
  void shutdownFriday(reason || "requested by the user");
  return true;
});

// Restarts are always confirmed first.
ipcMain.handle("app:confirm-restart", async (_e, reason) => {
  const { response } = await dialog.showMessageBox(liveWin(), {
    type: "question",
    buttons: ["Restart now", "Later"],
    defaultId: 0,
    cancelId: 1,
    title: "Restart FRIDAY",
    message: "A restart is required to finish applying changes.",
    detail: reason || "",
  });
  if (response !== 0) return false;
  void restartFriday(reason || "restart required");
  return true;
});

ipcMain.handle("startup:get", () => (PORTABLE_RUN ? false : loginItem.isEnabled(app)));
ipcMain.handle("startup:set", (_e, enabled) =>
  PORTABLE_RUN ? false : loginItem.setEnabled(app, Boolean(enabled)),
);

// ---- Install Manager & Doctor ---------------------------------------------
// All of this runs asynchronously in the main process; the renderer only ever
// receives compact results and stream events, so the UI never blocks.
const toolchain = lazyModule(() => {
  const loaded = require("./toolchain.cjs");
  // Engine installs (llama.cpp build by facts, CUDA libraries, ONNX Runtime variants) read the same facts and run their
  // heavy steps in the governor's download and install lanes; wired when the toolchain is first read.
  loaded.setFactsProvider(() => routingHardwareFacts());
  loaded.setJobRunner((kind, fn, signal) => cappedJob(kind, fn, signal));
  return loaded;
});
const diagnostics = lazyModule(() => require("./diagnostics.cjs"));

/**
 * What the Doctor's "Python kernel bridge" row needs to tell a service that is still starting from one that is really
 * down (electron/diagnostics.cjs kernelBridgeCheck): the owner is told only after the start is over, the service has been
 * down for 45 s with nothing in flight, and the automatic restart failed or Setup's Python mark is still set.
 */
function kernelStateNow() {
  let auto = null;
  try {
    auto = kernelAuto?.getState?.() || null;
  } catch {
    auto = null;
  }
  const since = kernelDownSince || (kernelReady ? 0 : Date.now() - process.uptime() * 1000);
  return {
    bootDone: scheduler.timeline().some((row) => row.name === "interactive"),
    bootPending: kernelBootPending,
    recovering: Boolean(auto?.running),
    downForMs: kernelReady ? 0 : Math.max(0, Math.round(Date.now() - since)),
    autoRestartFailed: Boolean(auto?.givenUp),
    setupPending: Boolean(setupPendingReason),
    // The follower's last word (electron/kernel-wait.cjs): starting, slow, ready, stuck or unresponsive, with the cause.
    start: kernelStartState,
  };
}

const diagnosticsContext = () => ({
  root: getWorkspaceRoot(),
  databaseFile: getWorkspaceRoot() ? paths.databaseFile() : null,
  userData: app.getPath("userData"),
  install: app.isPackaged ? process.resourcesPath : app.getAppPath(),
  // Real locations the project root can be resolved from (see project.cjs).
  appPath: app.getAppPath(),
  resourcesPath: process.resourcesPath,
  exePath: app.getPath("exe"),
  appVersion: productVersion(),
  isPackaged: app.isPackaged,
  kernelPort: KERNEL_PORT,
  routerHealth: providerHealth.debugReport(),
  kernelRunning: Boolean(kernel && !kernel.killed),
  kernelState: kernelStateNow(),
  eventLoop: eventLoopLag ? eventLoopLag.snapshot() : null,
  logPath: logFile(),
  packaged: app.isPackaged,
});

let diagnosticsInflight = null;

ipcMain.handle("watchdog:beat", (_e, frames) => {
  require("./watchdog.cjs").beat();
  // The heartbeat carries the page's last frame sample as one short string (strictly parsed, clamped, dated).
  pageFrames.accept(frames);
  return { ok: true };
});

ipcMain.handle("doctor:run", async (_e, options) => {
  const deep = Boolean(options && options.deep);
  Reflect.has(toolchain, "run"); // wires the facts provider and the governor lanes before the first scan
  // De-duplicate concurrent scans triggered by impatient clicking.
  if (diagnosticsInflight) return diagnosticsInflight;
  diagnosticsInflight = diagnostics
    .runDiagnostics(diagnosticsContext(), { deep })
    .then(async (result) => {
      const checks = Array.isArray(result?.checks) ? result.checks.slice() : [];
      checks.push(require("./csp.cjs").doctorCheck());
      checks.push(require("./watchdog.cjs").doctorCheck());
      checks.push(stallJournal.doctorRow(stallJournal.shared.summary()));
      try {
        checks.push(require("./permission-guide.cjs").doctorRow(await permissionGuide().list()));
      } catch (error) {
        log(`doctor: permissions row skipped: ${error?.message || error}`, "warn");
      }
      try {
        const { api, report } = windowsPermissions();
        checks.push(...api.appRows(await report.get()));
      } catch (error) {
        log(`doctor: windows permission rows skipped: ${error?.message || error}`, "warn");
      }
      checks.push(
        require("./model-catalogue-store.cjs").doctorCheck(
          path.join(paths.dir("cache"), "model-catalogue"),
        ),
      );
      try {
        checks.push(...(await runnersNow().doctorRows()));
      } catch (error) {
        log(`doctor: runner rows skipped: ${error?.message || error}`, "warn");
      }
      try {
        checks.push(await graphicsDoctorRow());
      } catch (error) {
        log(`doctor: graphics row skipped: ${error?.message || error}`, "warn");
      }
      try {
        const preferenceRow = await gpuPreferenceDoctorRow();
        if (preferenceRow) checks.push(preferenceRow);
      } catch (error) {
        log(`doctor: graphics preference row skipped: ${error?.message || error}`, "warn");
      }
      try {
        const service = kernelReady
          ? await kernelRequest("kernel.status", {}, 8000).catch(() => null)
          : null;
        checks.push(
          ...diagnostics.dataRows({ migration: bootMigration, database: service?.database }),
        );
      } catch (error) {
        log(`doctor: data rows skipped: ${error?.message || error}`, "warn");
      }
      try {
        const modelRow = modelCheckDoctorRow();
        if (modelRow) checks.push(modelRow);
        const ownFiles = require("./folder-report.cjs").doctorRow(
          rootRegistry.lastFolderReport(getWorkspaceRoot()),
        );
        checks.push({
          ...ownFiles,
          group: "FRIDAY",
          status: ownFiles.ok ? "Ready" : "Warning",
          fixable: false,
        });
        const builtinsRow = builtinsSync.doctorRow(builtinsBoot.last);
        checks.push({
          ...builtinsRow,
          group: "FRIDAY",
          status: builtinsRow.ok ? "Ready" : "Warning",
          fixable: false,
        });
      } catch (error) {
        log(`doctor: install rows skipped: ${error?.message || error}`, "warn");
      }
      return { ...(result || {}), checks };
    })
    .finally(() => {
      diagnosticsInflight = null;
    });
  return diagnosticsInflight;
});

ipcMain.handle("doctor:csp-report", (_e, entry) => require("./csp.cjs").noteViolation(entry || {}));
ipcMain.handle("doctor:csp", () => ({
  mode: require("./csp.cjs").enforcing() ? "enforce" : "report-only",
  policy: require("./csp.cjs").reportOnlyHeader(),
  violations: require("./csp.cjs").listViolations(),
}));

// Windows' per-app graphics preference for FRIDAY.exe: reported read-only, written only by the owner's own Fix press.
/** How many graphics chips Chromium reports (0 when it cannot say). */
async function graphicsAdapterCount() {
  try {
    const info = await app.getGPUInfo("basic");
    return Array.isArray(info?.gpuDevice) ? info.gpuDevice.length : 0;
  } catch {
    return 0;
  }
}
function gpuPreferenceArgs() {
  return { exe: app.getPath("exe"), execFile, portable: PORTABLE_RUN, log };
}
async function gpuPreferenceDoctorRow() {
  if (!app.isPackaged) return null;
  const preference = require("./gpu-preference.cjs");
  const found = await gpuPreferenceFound({ fresh: true });
  const report = await gpuReport();
  const state = await gpuStateNow();
  return preference.doctorRow(found, {
    adapters: state?.adapters?.length || (await graphicsAdapterCount()),
    discrete: state?.compute?.discrete === true,
    // A hybrid laptop whose window Chromium reports on the integrated chip: the row warns and offers the owner's button.
    integratedActive: report?.integratedActive === true,
    names: (report?.adapters || [])
      .filter((a) => a.vendor !== "Microsoft")
      .map((a) => `${a.vendor} ${a.device}`.trim()),
  });
}
async function applyGpuPreference() {
  const out = await require("./gpu-preference.cjs").ensureHighPerformance({
    ...gpuPreferenceArgs(),
    replace: true,
  });
  log(`graphics preference: ${out.reason} (the owner pressed the fix)`);
  return {
    ok: out.changed || /already has/.test(out.reason),
    message: out.changed
      ? "Windows will list the fast graphics card for FRIDAY from the next start."
      : out.reason,
  };
}

ipcMain.handle("doctor:fix", async (_e, id) => {
  send("doctor:fix-progress", { id, phase: "Repairing" });
  const result =
    String(id) === "graphics"
      ? retryGpuNow()
      : String(id) === "gpu-preference"
        ? await applyGpuPreference()
        : await diagnostics.applyFix(diagnosticsContext(), String(id), { restartKernel });
  send("doctor:fix-progress", { id, phase: result.ok ? "Done" : "Failed", ...result });
  return result;
});

ipcMain.handle("doctor:rollback", (_e, entries) =>
  diagnostics.rollbackFix(Array.isArray(entries) ? entries : []),
);

ipcMain.handle("doctor:export", async (_e, payload) => {
  const root = getWorkspaceRoot() || app.getPath("documents");
  const dir = path.join(root, "debug", "reports");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `friday-diagnostics-${Date.now()}.md`);
  fs.writeFileSync(file, String(payload || ""), "utf8");
  shell.showItemInFolder(file);
  return file;
});

// Background services of installed tools (Ollama, LM Studio, Docker, databases):
// started when work needs them, stopped when idle or when FRIDAY quits, and
// only the ones FRIDAY started herself.
/** The engine of an Install Manager model-server row, and the governor's booked residents of it. */
const SERVICE_ENGINE = {
  Ollama: "ollama",
  "LM Studio": "lmstudio",
  "Hugging Face runner": "transformers",
};
function serviceModels(id) {
  const engine = SERVICE_ENGINE[id];
  if (!engine || !governor) return [];
  try {
    return (governor.status().resident || []).filter((row) => row.engine === engine);
  } catch {
    return [];
  }
}
const toolServices = require("./tool-services.cjs").createServices({
  run: (cmd, args, timeout) => toolchain.run(cmd, args, timeout),
  ping: (url) => toolchain.ping(url, 1500),
  tcp: (port) =>
    new Promise((resolve) => {
      const socket = require("node:net").connect({ host: "127.0.0.1", port });
      const done = (ok) => {
        socket.destroy();
        resolve(ok);
      };
      socket.setTimeout(1200, () => done(false));
      socket.once("connect", () => done(true));
      socket.once("error", () => done(false));
    }),
  // A tool service (Ollama, a runner) starts through a hidden console so its own children open no windows.
  spawnDetached: async (cmd, args, env) => {
    try {
      const started = await require("./hidden-process.cjs").spawnService(cmd, args, {
        ...(env ? { env } : {}),
      });
      return started.ok ? { pid: started.pid } : null;
    } catch {
      return null;
    }
  },
  killTree: (pid) => appLifecycle.killProcessTree(pid),
  killImages: (names) => {
    for (const name of names) appLifecycle.killImage(name);
  },

  exeFor: (id) =>
    id === "Ollama"
      ? require("./local-library.cjs").findInstalledOllama()?.exe
      : id === "Hugging Face runner" && paths.root()
        ? (require("./hf-runner.cjs").detect(paths.root()).path ?? null)
        : null,
  envFor: (id) =>
    id === "Hugging Face runner" && paths.root()
      ? require("./hf-runner.cjs").serveEnv(paths.root())
      : id === "Ollama"
        ? require("./ollama-env.cjs").ollamaServeEnv({ root: paths.root() })
        : undefined,
  installed: (id) =>
    Boolean(toolchain.lastDetected().tools.find((t) => t.id === id && t.installed)),
  elevated: (cmd, args) => toolchain.runElevated(cmd, args),
  winServices: async () => {
    if (process.platform !== "win32") return [];
    const text = await toolchain.run("sc", ["query", "state=", "all"], 15000);
    return [...String(text || "").matchAll(/SERVICE_NAME:\s*(\S+)/g)].map((m) => m[1]);
  },
  // A model server whose model a lease holds now is in use: the idle sweep leaves it running.
  isBusy: (id) => serviceModels(id).some((row) => row.inUse),
  // The memory the server's loaded models hold, from the governor's booked residents of that engine.
  usage: (id) => {
    const rows = serviceModels(id);
    if (!rows.length) return null;
    return {
      models: rows.length,
      ramMb: rows.reduce((sum, row) => sum + (Number(row.ramMb) || 0), 0),
      vramMb: rows.reduce((sum, row) => sum + (Number(row.vramMb) || 0), 0),
    };
  },
  // A local model that answered recently keeps its server alive.
  lastUsed: (id) => {
    const provider =
      id === "Ollama"
        ? "ollama"
        : id === "LM Studio"
          ? "lmstudio"
          : id === "Hugging Face runner"
            ? "transformers"
            : null;
    if (!provider) return 0;
    return Math.max(
      0,
      ...usageLedger
        .snapshot()
        .models.filter((row) => row.providerId === provider)
        .map((row) => row.lastAt || 0),
    );
  },
});
try {
  const saved = Number(readSettings().toolServiceIdleMinutes);
  if (Number.isFinite(saved)) toolServices.setIdleMinutes(saved);
} catch {
  /* settings are not readable yet; the default stands */
}
const serviceSnapshot = async () => ({
  at: Date.now(),
  idleMinutes: toolServices.getIdleMinutes(),
  services: await toolServices.statusAll(),
});
ipcMain.handle("tools:services", () => serviceSnapshot());
ipcMain.handle("tools:service", async (_e, id, op) => {
  const name = String(id || "");
  if (!toolServices.has(name)) return { ok: false, id: name, error: `no service called "${name}"` };
  // Stop everything holds every start; stopping a service is always allowed (it only frees the PC).
  if (op !== "stop" && governor?.status?.().halted)
    return {
      ok: false,
      id: name,
      halted: true,
      error: "Stop everything is on: nothing starts until you resume.",
    };
  const run =
    op === "start" ? toolServices.start : op === "stop" ? toolServices.stop : toolServices.restart;
  const result = await run(name);
  send("tools:services-changed", { id: name, op, ok: result.ok });
  return result;
});
ipcMain.handle("tools:service-idle", (_e, minutes) => {
  const value = toolServices.setIdleMinutes(minutes);
  writeSettingsAsync({ ...readSettings(), toolServiceIdleMinutes: value });
  return { idleMinutes: value };
});

// <root>/inventory.json writes down what Install Manager found: which home each
// tool is in, its version and whether a newer one exists. Written only when it
// changed, from the scan that already ran.
let latestSeen = null;
function recordInventory(scan) {
  const root = getWorkspaceRoot();
  if (!root || !scan) return;
  // A scan with no tool rows still rewrites the folders, engines, kits and setup's records; the tool rows of the last
  // index are kept (install-inventory writeInventory). The folders are read in a worker, never on the window's thread.
  const written = installInventory.writeInventoryAsync(root, scan, {
    latest: latestSeen,
    version: productVersion(),
    // Models a local build on this PC holds get a `localSource` row in inventory.json.
    localSources: () => discoverLocalBuilds(root),
    // One row per toolkit (kind "toolkit"), so the kernel's friday.inventory knows which toolkits are ready.
    toolkits: () => toolkitInventoryItems(),
    toolkitHealth: () => toolkitRuntime.healthSnapshot(),
  });
  // The model check notes its result in the same file, so it follows the write.
  return written
    .catch((error) => log(`the root index was not written: ${error?.message || error}`))
    .then(() => {
      if (readinessTrace.backgroundWorkAllowed()) void runPostUpdateModelCheck();
    });
}
// The one live read of the root index (inventory.json, schema 2): every tool, model, engine, kit, the venv, Ollama's
// models and the OCR data, with setup's record of each. An index of another folder or an older schema is rebuilt from
// this root first. Paths leave the main process relative to the root (or scrubbed), never as this PC's absolute path.
// The disk is read again at most every 30 s, so chat and the pages can ask freely without a scan per question.
let inventoryReadMemo = null;
let inventoryReading = null;
ipcMain.handle("inventory:read", (_e, force) => {
  if (!force && inventoryReading) return inventoryReading;
  const reading = readInventoryForPages(force).finally(() => {
    if (inventoryReading === reading) inventoryReading = null;
  });
  inventoryReading = reading;
  return reading;
});
async function readInventoryForPages(force) {
  const root = getWorkspaceRoot();
  if (!root) return { ok: false, error: "no FRIDAY folder is set", inventory: null, notice: "" };
  const now = Date.now();
  if (!force && inventoryReadMemo?.root === root && now - inventoryReadMemo.at < 30_000)
    return inventoryReadMemo.value;
  try {
    await discoverLocalBuildsAsync(root).catch(() => []);
    const read = await installInventory.readIndexAsync(root, {
      scan: null,
      rebuild: true,
      latest: latestSeen,
      version: productVersion(),
      localSources: () => discoverLocalBuilds(root),
    });
    const value = {
      ok: Boolean(read.inventory),
      inventory: installInventory.scrubbedIndex(read.inventory, root),
      notice: read.notice,
      fresh: read.fresh,
    };
    inventoryReadMemo = { root, at: now, value };
    return value;
  } catch (error) {
    return { ok: false, error: String(error?.message || error), inventory: null, notice: "" };
  }
}
ipcMain.handle("tools:detect", async (_e, force) => {
  const scan = await toolchain.detectTools({ force: Boolean(force) });
  await discoverLocalBuildsAsync().catch(() => []);
  await recordInventory(scan);
  // A forced scan (Scan All, the re-scan after a job) changed what the catalogue reads: its list asks again.
  if (force) send("installer:catalog-changed", { reason: "scan", at: Date.now() });
  return scan;
});
// When the scan's newest answers were read: the Install Manager catalogue takes them as its own newest (one truth).
let latestSeenAt = null;
ipcMain.handle("tools:latest", async (_e, force) => {
  latestSeen = await toolchain.latestVersions({ force: Boolean(force) });
  latestSeenAt = Date.now();
  recordInventory(toolchain.lastDetected());
  // Scan All also asks the catalogue's own source chains again (engines, packs), rate limited and in the background.
  if (force) {
    try {
      getInstallerCatalog().requestRefresh("manual");
    } catch (error) {
      log(`installer catalogue refresh after scan: ${String(error?.message || error)}`);
    }
    // The catalogue snapshot reads these newest answers at once: the Software list and "Downloads for this PC" ask
    // again, so both name the same newest version.
    send("installer:catalog-changed", { reason: "latest", at: Date.now() });
  }
  return latestSeen;
});
// After an update the catalogue's two inputs are read again: the machine (a forced scan) and the newest answers (the
// quiet read, where only the tool the job dropped asks its sources again), then the page's lists are told. One read
// runs at a time and calls that arrive meanwhile share one more read after it, so a queue of updates costs at most two
// reads and no timer is started.
let catalogueResync = null;
let catalogueResyncAgain = false;
function resyncToolCatalogue(reason) {
  if (catalogueResync) {
    catalogueResyncAgain = true;
    return catalogueResync;
  }
  catalogueResyncAgain = false;
  catalogueResync = (async () => {
    // Yield once first, so even a read that fails at once ends after this slot was taken, never before.
    await null;
    for (;;) {
      try {
        const scan = await toolchain.detectTools({ force: true });
        latestSeen = await toolchain.latestVersions({ force: false });
        latestSeenAt = Date.now();
        recordInventory(scan);
      } catch (error) {
        log(`installer catalogue re-read after ${reason}: ${String(error?.message || error)}`);
      }
      if (!catalogueResyncAgain) break;
      catalogueResyncAgain = false;
    }
    // The slot frees in the same step as the last check, so a call that arrives later starts its own read and is
    // never folded into a read that has already ended.
    catalogueResync = null;
    send("installer:catalog-changed", { reason, at: Date.now() });
  })();
  return catalogueResync;
}

// ---- Install Manager catalogue (electron/installer-catalog.cjs) -----------------------------------------------
// Every row with its fit for this PC, installed and latest version, update status and the official source that
// answered. The read is quick (memory and the feed cache only); a stale cache starts a background refresh.
let installerCatalogMemo = null;
function getInstallerCatalog() {
  if (installerCatalogMemo) return installerCatalogMemo;
  const api = require("./installer-catalog.cjs");
  installerCatalogMemo = api.createInstallerCatalog({
    root: () => getWorkspaceRoot(),
    facts: () => routingHardwareFacts(),
    // The Doctor and Install Manager row (`engine:friday-runtime-llm`) names the engine the owner's choice picks.
    enginePrefer: () => ownerPrefField("brainEnginePrefer", "auto"),
    tools: () => toolchain.TOOLS,
    detected: () => toolchain.lastDetected(),
    // The scan's newest answers (tools:latest): the gate, both lists and this catalogue name one newest version.
    toolLatest: () => (latestSeen ? { at: latestSeenAt, versions: latestSeen } : null),
    packs: () => require("./toolchain-pack.cjs").readManifest().packs || [],
    runners: () =>
      require("./resource-paths.cjs").readConfigJson("local-runners.json", {}).value?.runners || [],
    privacy: () => cloudClosed(),
    online: () => routingHardwareFacts()?.network?.online ?? null,
    // The Ollama daemon's own tag list (what models:inventory reads), so the chat-model rows know installed or not.
    ollamaTags: () => modelsApi.ollamaModels(),
    // gpus[].computeCap of the facts (nvidia-smi compute_cap, driver 510+): CUDA builds are ruled out below 7.5 before
    // any install. Null (an older driver) never rules CUDA out; the health check after the install decides.
    computeCap: () => require("./hardware.cjs").computeCapOf(routingHardwareFacts()),
    run: (kind, fn) => cappedJob(kind, fn, null),
    // One-shot, unref'd delay for the jitter, like the model catalogue's: not a timer that keeps running.
    sleep: (ms) =>
      new Promise((resolve) => {
        const timer = setTimeout(resolve, ms);
        if (timer.unref) timer.unref();
      }),
    log: (line) => log(line),
  });
  return installerCatalogMemo;
}
ipcMain.handle("installer:catalog", async () => {
  await getInstallerCatalog().probeModels();
  const builds = await discoverLocalBuildsAsync().catch(() => []);
  return catalogWithSetupNotices(catalogWithLocalSources(getInstallerCatalog().catalog(), builds));
});
ipcMain.handle("installer:refresh", () => getInstallerCatalog().requestRefresh("manual"));
// "Use local builds": bring verified models from a build on this PC into the FRIDAY folder, into free places only.
// Items come back one by one as { id, origin, result: adopted | in-place | skipped, reason }.
ipcMain.handle("installer:adopt-local", async () => {
  const root = getWorkspaceRoot();
  if (!root) return { ok: false, error: "Choose the FRIDAY folder first.", items: [], sources: [] };
  if (!localBuildsOn()) return { ok: true, off: true, items: [], sources: [] };
  const report = await adoptStagedDownloads(root);
  localBuildsMemo.at = 0;
  if (!report)
    return { ok: false, error: "The local builds could not be read.", items: [], sources: [] };
  return {
    ok: report.failed.length === 0,
    off: false,
    items: report.items || [],
    sources: report.sources || [],
    swept: report.swept || [],
    failed: report.failed,
  };
});
const autonomyReader = toolGate.createAutonomyReader(() =>
  toolGate.readAutonomyFile(stateStore, stateFile("friday.autonomy.v1")),
);
// "Stop everything" reaches main here, synchronously, before the renderer's own fan-out finishes. The stored copy is
// written on a 400 ms delay; in that window this flag is what a shell command, a tool call or a late Allow sees.
ipcMain.on("autonomy:halt-sync", (event, halted) => {
  // Only the FRIDAY window's own page may move the flag; a sub-frame or another window is answered and ignored.
  if (!toolGate.fromMainFrame(event, win && !win.isDestroyed() ? win.webContents : null)) {
    event.returnValue = false;
    return;
  }
  event.returnValue = autonomyReader.signalHalted(halted);
  // Stop everything ends every background toolkit job (timers, alarms, recordings, downloads, keep-awake) at once.
  if (halted === true) stopToolkitJobs("halted");
  // And the sandbox runs going on now: an added tool in the middle of its work does not finish it.
  if (halted === true) stopSandboxRuns();
  if (halted === true) stopAgents();
  haltChannels(halted === true);
  if (halted === true) workflowPlans.clear();
  // And a command or a file job the kernel is running for an approved call.
  if (halted === true && kernelReady)
    void kernelRequest("tool.stop_running", {}, 5000).catch(() => {});
  // Stop everything closes a realtime voice session too, and drops its resumption handle (a fresh talk next time).
  if (halted === true) closeRealtimeVoice();
  // Stop everything halts every lane of the resource governor; turning it off lets them move again.
  if (governor) {
    if (halted === true) void governor.haltAll("stop-everything").catch(() => {});
    else void governor.resumeAll();
  }
});
// ---- install and update gate (main-side) ---------------------------------------------------------------------------
// The renderer's word is never the authority: the autonomy dial is read here from the owner's stored state, the data
// root is the paths module's one root, and every update passes `planUpdate` first. Windows' own permission prompt
// (UAC) is never answered by FRIDAY. A bundled runtime (notify-only row) is refused under every dial.
function ownerAutonomyState() {
  return autonomyReader.read();
}
// The governor starts running; a stop-everything stored before this launch must halt it too, not only the renderer's
// sync message. Called at start and before a lane admits work.
function syncGovernorHalt() {
  try {
    if (governor && ownerAutonomyState().halted === true && !governor.status().halted) {
      void governor.haltAll("stop-everything-restored").catch(() => {});
    }
  } catch {
    /* the renderer's sync message still halts it */
  }
}
syncGovernorHalt();
function ownerAutonomyDial() {
  const { dial, halted } = ownerAutonomyState();
  return halted ? "ask" : dial;
}
/**
 * The owner's OK as the page sends it: `{ granted: true }`, or `true` from a click the owner confirmed (the Models
 * page's second Install click, a confirmed "Update all"). Anything else is no OK. Pure.
 */
function ownerConsentOf(consent) {
  if (consent === true) return { granted: true };
  if (consent && typeof consent === "object" && consent.granted === true) return { granted: true };
  return undefined;
}
/**
 * The catalogue row of a tool id. A catalogue name ("Transformers", "Redis (server)", "Tesseract OCR engine") answers
 * for its real tool through toolchain's alias map, so the gate finds the real row; the job keeps the page's id, which
 * its progress events are keyed by.
 */
function gateRowOf(catalogApi, id) {
  const realId = toolchain.toolById(id)?.id || id;
  const rows = catalogApi.snapshot().rows || [];
  return rows.find((item) => item.id === realId) || rows.find((item) => item.id === id) || null;
}
/** A refusal the page can show as it is: the reason is also the error text, never a generic failure. */
function gateRefusal(decision) {
  return {
    ok: false,
    allowed: false,
    ...decision,
    ...(decision.reason ? { error: decision.reason } : {}),
  };
}
async function gatedToolJob({ id, action, consent }) {
  const catalogApi = getInstallerCatalog();
  const row = gateRowOf(catalogApi, id);
  const dial = ownerAutonomyDial();
  const granted = ownerConsentOf(consent);
  if (action === "update") {
    // The installer decides whether anything is newer (an installed newest downloads nothing); the gate decides
    // whether this update may run: notify-only, unsupported, then consent or Full autonomy.
    const decision = catalogApi.planUpdate({
      row,
      autonomy: dial,
      consent: granted,
      installerDecides: true,
    });
    if (!decision.allowed) return gateRefusal(decision);
    log(`tool update ${id} allowed (${decision.via})`);
    return { gate: decision };
  }
  // A rollback swaps the installed copy for an older one: the same consent as an update (Full autonomy runs).
  if (action === "rollback") {
    const decision = catalogApi.planRollback({ row, autonomy: dial, consent: granted });
    if (!decision.allowed) return gateRefusal(decision);
    log(`tool rollback ${id} allowed (${decision.via})`);
    return { gate: decision };
  }
  // A fresh install of a machine-wide tool writes into Windows' folders: it needs the owner's yes or Full autonomy.
  if (action === "install" && row?.home === "machine" && row.installed !== true) {
    if (granted?.granted !== true && dial !== "full") {
      return gateRefusal({
        needsConsent: true,
        home: "machine",
        dial,
        reason: "this install changes the whole PC: it needs your OK",
      });
    }
  }
  return { gate: { allowed: true } };
}
ipcMain.handle("installer:update", async (_e, request) => {
  const id = String(request?.id || "");
  if (!toolchain.toolById(id)) {
    return gateRefusal({ reason: "this row updates through its own installer" });
  }
  const catalogApi = getInstallerCatalog();
  const row = gateRowOf(catalogApi, id);
  const decision = catalogApi.planUpdate({
    row,
    autonomy: ownerAutonomyDial(),
    consent: ownerConsentOf(request?.consent),
    installerDecides: true,
  });
  if (!decision.allowed) return gateRefusal(decision);
  log(`installer update ${id} allowed (${decision.via})`);
  const result = await runToolJob(id, "update");
  // The answer goes back once the scan and the newest answers were read again, so the row it updated no longer says
  // "update" in either list.
  await resyncToolCatalogue("update").catch(() => {});
  return { ...result, allowed: true, via: decision.via };
});
/**
 * One job of the Install Manager. llama.cpp is in use while FRIDAY runs: before it is removed or changed back its server
 * ends (Windows keeps the files of a running program), and after every job the main runner looks which build is there.
 */
async function runToolJob(id, action) {
  const isMain = (toolchain.toolById(id)?.id || id) === "llama.cpp";
  if (isMain && ["uninstall", "rollback", "repair"].includes(action))
    await mainRunner.service.stop();
  const result = await toolchain.runJob(
    { id, action, root: paths.root() || getWorkspaceRoot() },
    (event) => send("tools:progress", event),
  );
  if (isMain) await mainRunner.filesChanged().catch(() => undefined);
  return result;
}
// Tools the owner adds by data (config/install-extensions.user.json). Nothing here runs a command: an entry is
// checked by electron/install-extensions.cjs and installs through the same winget, npm or pip paths as the rest.
ipcMain.handle("tools:extensions", () => toolchain.listExtensions(getWorkspaceRoot()));
ipcMain.handle("tools:extension-add", (_e, entry) =>
  toolchain.addExtension(getWorkspaceRoot(), entry),
);
ipcMain.handle("tools:extension-remove", (_e, id) =>
  toolchain.removeExtension(getWorkspaceRoot(), String(id || "")),
);
ipcMain.handle("tools:active-jobs", () => toolchain.activeJobs());
// `{ cancelled, stillRunning, reason? }`: an installer that runs with administrator rights cannot be stopped from here,
// and the queue keeps its place until it exits, so two Windows installers never overlap.
ipcMain.handle("tools:cancel", (_e, job) => toolchain.cancelJobDetailed(job || {}));
// "Open folder" on a catalog row: the folder the last scan found for it, never a path the page sends, and only inside
// a known home (the FRIDAY folder, the user's own folders, Program Files).
ipcMain.handle("tools:reveal", async (_e, pkg) => {
  const id = String(pkg || "");
  const scan = toolchain.lastDetected();
  const rows = Array.isArray(scan?.tools) ? scan.tools : [];
  if (!rows.length) return { ok: false, error: "scan this PC first" };
  const realId = toolchain.toolById(id)?.id || id;
  const probe = rows.find((row) => row?.id === id) || rows.find((row) => row?.id === realId);
  if (!probe) return { ok: false, error: "the last scan did not list it" };
  const env = process.env;
  const homes = [
    paths.root(),
    getWorkspaceRoot(),
    require("node:os").homedir(),
    env.LOCALAPPDATA,
    env.APPDATA,
    env.ProgramFiles,
    env["ProgramFiles(x86)"],
    env.ProgramW6432,
  ];
  const answer = require("./installer-catalog.cjs").revealTargetOf(probe, { homes });
  if (!answer.ok) return answer;
  if (answer.kind === "file") {
    shell.showItemInFolder(answer.target);
  } else {
    const failed = await shell.openPath(answer.target);
    if (failed) return { ok: false, error: failed };
  }
  return { ok: true, path: answer.target };
});
ipcMain.handle("tools:run", async (_e, job) => {
  const id = String(job?.id || "");
  const action = String(job?.action || "install");
  const gated = await gatedToolJob({ id, action, consent: job?.consent });
  if (!gated.gate) return gated;
  return runToolJob(id, action);
});

// ---- Import & in-app build -------------------------------------------------
// A FRIDAY ZIP (or folder) is staged, classified and diffed first; nothing is
// written into the workspace until the renderer confirms the apply step.
const importScans = new Map();
const rememberImportScan = (scan) => {
  if (!scan?.ok || !scan.id) return scan;
  const root = getWorkspaceRoot();
  importer.saveScan(root, scan);
  importScans.set(scan.id, { ...scan, workspaceRoot: path.resolve(root) });
  while (importScans.size > 20) importScans.delete(importScans.keys().next().value);
  return scan;
};
const importScan = (value) => {
  const id = typeof value === "string" ? value : value?.id;
  const root = getWorkspaceRoot();
  if (!id || !root) return null;
  const cached = importScans.get(id);
  if (cached?.workspaceRoot === path.resolve(root) && fs.existsSync(cached.contentRoot))
    return cached;
  const restored = importer.loadScans(root).find((scan) => scan.id === id) || null;
  if (restored) importScans.set(id, restored);
  return restored;
};

ipcMain.handle("import:pick-zip", async () => {
  const result = await dialog.showOpenDialog(liveWin(), {
    title: "Select a zip to import",
    properties: ["openFile"],
    filters: [{ name: "FRIDAY package", extensions: ["zip"] }],
  });
  if (result.canceled || !result.filePaths[0]) return { ok: false, cancelled: true };
  return { ok: true, file: result.filePaths[0] };
});

ipcMain.handle("import:pick-folder", async () => {
  const result = await dialog.showOpenDialog(liveWin(), {
    title: "Select a folder to import",
    properties: ["openDirectory"],
  });
  if (result.canceled || !result.filePaths[0]) return { ok: false, cancelled: true };
  return { ok: true, folder: result.filePaths[0] };
});

ipcMain.handle("import:stage-bytes", (_e, name, bytes) => {
  try {
    return importer.stageBytes({ root: getWorkspaceRoot(), name, bytes });
  } catch (error) {
    return { ok: false, error: String(error.message || error) };
  }
});

// One file of a multi-file / folder upload. The renderer reuses `id` per batch
// so every file of one drop lands in the same staging folder.
ipcMain.handle("import:stage-file", (_e, id, relative, bytes) => {
  try {
    return importer.stageFile({ root: getWorkspaceRoot(), id, relative, bytes });
  } catch (error) {
    return { ok: false, error: String(error.message || error) };
  }
});

ipcMain.handle("import:download", async (_e, url, name, token) =>
  importer.downloadArchive({
    root: getWorkspaceRoot(),
    url: String(url || ""),
    name,
    token: token ? String(token) : undefined,
  }),
);

// Optional sandbox pass: copy the project, typecheck and test before applying.
ipcMain.handle("import:verify", async (_e, scanOrId) => {
  const scan = importScan(scanOrId);
  if (!scan) return { ok: false, error: "This import is no longer staged — scan it again." };
  const root = buildRunner.sourceRoot(buildContext());
  if (!root) {
    return {
      ok: false,
      skipped: true,
      error: "Sandbox verification needs the FRIDAY source project.",
    };
  }
  // Her own checks are run with the import in place. Content (packs, documents, models) is no part of what they test.
  const code = importer.stagedPlacements(scan).filter((file) => !file.hot);
  if (!code.length) {
    return {
      ok: true,
      skipped: true,
      error: "It changes no code of FRIDAY herself, so her own checks have nothing new to test.",
    };
  }
  const result = await sandbox.verify({
    root,
    areas: (scan.areas || []).map((a) => a.area || a),
    overlay: code,
    onProgress: (progress) => send("import:progress", { id: scan.id, ...progress }),
  });
  return {
    ...result,
    steps: (result.checks || []).map(({ label, ok, detail }) => ({ name: label, ok, detail })),
  };
});

// The faults of a staged import and the repairs that need no guess. Both touch the staged copy only.
const importUpgrade = lazyModule(() => require("./import-upgrade.cjs"));
ipcMain.handle("import:inspect", async (_e, scanOrId) => {
  const scan = importScan(scanOrId);
  const files = scan ? importer.stagedPlacements(scan) : [];
  if (!files.length)
    return { ok: false, error: "This import is no longer staged — scan it again." };
  const found = await require("./python.cjs")
    .resolvePython(null)
    .catch(() => null);
  const result = await importUpgrade.inspectStaged({ files, python: found?.executable || null });
  return {
    ...result,
    files: files.map(({ path: from, size, dest, area, hot }) => ({
      path: from,
      size,
      dest,
      area,
      hot,
    })),
  };
});
ipcMain.handle("import:repair", (_e, scanOrId, wanted) => {
  const scan = importScan(scanOrId);
  if (!scan?.contentRoot || !fs.existsSync(scan.contentRoot))
    return {
      ok: false,
      error: "This import is no longer staged — scan it again.",
      fixed: [],
      failed: [],
    };
  const done = importUpgrade.repairStaged({ dir: scan.contentRoot, wanted });
  rememberImportScan(importer.refreshScan(scan));
  return done;
});

ipcMain.handle("import:reveal", (_e, target) => {
  const root = getWorkspaceRoot();
  const full =
    typeof target === "string" && path.isAbsolute(target)
      ? target
      : path.join(root || "", String(target || ""));
  if (!full || !fs.existsSync(full)) return false;
  shell.showItemInFolder(full);
  return true;
});

ipcMain.handle("import:scan", async (_e, source) => {
  const scan = await importer.scanImport({
    root: getWorkspaceRoot(),
    source: String(source || ""),
    onProgress: (progress) => send("import:progress", progress),
  });
  return rememberImportScan(scan);
});

ipcMain.handle("import:apply", async (_e, scanOrId, options) => {
  const scan = importScan(scanOrId);
  if (!scan) return { ok: false, error: "This import is no longer staged — scan it again." };
  let areas = Array.isArray(options?.areas) ? options.areas : null;
  // A GitHub scan applied by an installed app may only touch content packs.
  if (app.isPackaged && scan.githubRef) {
    areas = (areas || githubSync.CONTENT_AREAS).filter((area) =>
      githubSync.CONTENT_AREAS.includes(String(area)),
    );
    // An empty list means "everything" to the importer, so nothing left to
    // merge must stop here instead of widening to the whole package.
    if (!areas.length) {
      return {
        ok: false,
        error:
          "An installed FRIDAY merges only skills, agents, plugins, modules, workflows, resources and docs from GitHub. Pick one of those areas.",
      };
    }
  }
  const result = await importer.applyImport({
    root: getWorkspaceRoot(),
    scan,
    areas,
    keepBackup: options?.keepBackup !== false,
    onProgress: (progress) => send("import:progress", progress),
  });
  if (result.ok) {
    // Picked up by the existing watcher/rescan path — no second scanner.
    scheduleRescan(getWorkspaceRoot(), 300);
    // What it placed is off until it passed its check, like an import on its own page.
    if (path.resolve(packagedCapabilityRoot()) !== path.resolve(getWorkspaceRoot()))
      result.verification = await verifyInstalledCapabilities(
        (result.capabilities || []).slice(0, 50),
      );
  }
  return result;
});

ipcMain.handle("import:verify-packs", async (_e, scanOrId) => {
  const scan = importScan(scanOrId);
  if (!scan)
    return { ok: false, error: "This import is no longer staged — scan it again.", packs: [] };
  return importer.verifyStagedPacks({ root: getWorkspaceRoot(), roots: capabilityRoots(), scan });
});

ipcMain.handle("import:rollback", (_e, backup) =>
  importer.rollbackImport({
    root: getWorkspaceRoot(),
    backup: String(backup || ""),
    keepCurrent: true,
  }),
);

// ---- GitHub update source --------------------------------------------------
// FRIDAY's own repository (public or private) as an update feed. Downloads go
// through the importer above, so every GitHub update is backed up, diffed and
// rollback-able exactly like a manually uploaded ZIP.
const githubSync = lazyModule(() => require("./github-sync.cjs"));
let githubTimer = null;

ipcMain.handle("github:config", () =>
  githubSync.publicConfig(githubSync.readConfig(getWorkspaceRoot())),
);

ipcMain.handle("github:set-config", async (_e, patch) => {
  const next = { ...(patch || {}) };
  // An empty token string means "keep the stored token"; null clears it. The
  // update token is the read-only one Settings → Updates uses; the plain token
  // belongs to Friday Hub's write-side work.
  for (const key of ["token", "updateToken"]) {
    if (next[key] === "" || next[key] === undefined) delete next[key];
    else if (next[key] === null) next[key] = "";
  }
  const root = getWorkspaceRoot();
  const before = root ? githubSync.readConfig(root) : {};
  const result = await githubSync.writeConfig(root, next);
  scheduleGithubChecks();
  // Await the live session so the renderer reads CONNECTED (or the real error)
  // after save, not a stale snapshot from before reconnectGithub finished. Only a change of what the session tested
  // (repository, branch, a token) asks GitHub again: a blur or a toggle costs none of the anonymous request budget.
  const changed = result.ok && githubSync.sourceChanged(before, githubSync.readConfig(root), next);
  // A used-up limit is not asked again before it comes back; once its reset time passed, a save tests again.
  const now = githubSync.connection();
  const stale = !(
    now.state === "connected" ||
    (now.state === "rate-limited" && (!now.rateLimitedUntil || now.rateLimitedUntil > Date.now()))
  );
  if (result.ok && (changed || stale)) await reconnectGithub();
  return { ...result, ...(result.ok ? { reconnected: Boolean(changed || stale) } : {}) };
});

ipcMain.handle("github:test", async (_e, override) => {
  // Read-only: what can FRIDAY see, and with which kind of token. A test of the saved settings is also the session's
  // truth (the chip and the access pill read the same answer), so no second test runs after it.
  const root = getWorkspaceRoot();
  const test = await githubSync.testUpdateSource(root, override || {});
  const typed = override && Object.keys(override).some((key) => override[key] !== undefined);
  if (root && !typed) {
    try {
      send("github:connection", await githubSync.sessionFromTest(root, test));
    } catch {
      /* the test answer below still reaches the page */
    }
  }
  return test;
});

ipcMain.handle("github:check", async (_e, override) => {
  // A TEST build may look for updates too — that is the only way it can leave
  // the test channel. It is still never polled in the background (see
  // scheduleGithubChecks) and never installs anything by itself: every install
  // stays an explicit, confirmed action in Settings → Updates.
  // The running version decides whether a published release is an upgrade,
  // so FRIDAY never offers to install what she already runs (or older).
  // An INSTALLED FRIDAY only ever looks at published releases — raw source is a
  // development channel and can never update the packaged app.
  const result = await githubSync.checkUpdate(getWorkspaceRoot(), {
    currentVersion: productVersion(),
    ...(BUILD_CHANNEL.isTest ? { updateChannel: "test" } : {}),
    ...(override || {}),
    ...(app.isPackaged ? { channel: "release" } : {}),
    ...(BUILD_CHANNEL.isTest ? { channel: "release" } : {}),
  });
  // A check that worked ends the retry cycle of an earlier failure: no stale timer fires after it.
  if (result?.ok) {
    githubRetryStep = 0;
    clearTimeout(githubRetryTimer);
  }
  // An installed app reads only releases, so new commits on GitHub without a release are seen through the owner's
  // FRIDAY source folder: a folder without .git updated by `npm run update:root` is compared by its recorded commit
  // and the running build's id (githubSync.checkFolder; it reads the github.com feed when the API limit is used up).
  const folder =
    result && result.channel !== "branch" && !rootUpdater.running()
      ? await githubSync.checkFolder(getWorkspaceRoot(), {
          resourcesDir: process.resourcesPath || "",
        })
      : null;
  // The renderer hides the source "Download & apply" action for a packaged app.
  return { ...(result || {}), packaged: app.isPackaged, ...(folder ? { folder } : {}) };
});

ipcMain.handle("github:pull", async (_e, ref, options = {}) => {
  // Source ZIPs are a DEVELOPER channel (Import & Build). An installed,
  // packaged FRIDAY replaces its program only through a verified release
  // installer (github:download-installer -> github:install-update). It may still
  // merge a release's content packs (skills, agents, plugins, modules,
  // workflows, docs): import:apply restricts such a scan to those areas.
  if (app.isPackaged && options?.contentOnly !== true) {
    return {
      ok: false,
      sourceUpdateBlocked: true,
      error:
        "An installed FRIDAY installs new versions from the release installer. Use Update content to merge new skills, agents, plugins, modules and workflows, or Import & Build for source packages.",
    };
  }
  const gitBlock = sourceUpdate.gitCheckoutBlock(getWorkspaceRoot());
  if (gitBlock && options?.contentOnly !== true) return gitBlock;
  const scan = await githubSync.pullUpdate({
    root: getWorkspaceRoot(),
    importer,
    ref: ref ? String(ref) : null,
    onProgress: (progress) => {
      send("import:progress", progress);
      // The Updates panel draws the same bar, size, speed and time left for the
      // source zip as for the installer.
      send("github:download-progress", progress);
    },
  });
  return rememberImportScan(scan);
});

ipcMain.handle("github:record", (_e, payload) =>
  githubSync.recordApplied(getWorkspaceRoot(), payload || {}),
);

// ---- Release control (GitHub Actions) ---------------------------------------
// FRIDAY never builds a release locally: "Build & Release" starts the same
// .github/workflows/release.yml a human runs from the Actions tab, so version,
// changelog, EXE and cleanup are produced by one system only.
const githubRelease = lazyModule(() => require("./github-release.cjs"));

ipcMain.handle("github:releases", (_e, override) =>
  githubRelease.listReleases(getWorkspaceRoot(), override || {}),
);

ipcMain.handle("github:installer-bundles", (_e, override) =>
  githubRelease.listInstallerBundles(getWorkspaceRoot(), override || {}, {
    portable: PORTABLE_RUN,
  }),
);

ipcMain.handle("github:analyze", (_e, override) =>
  githubRelease.analyzeChanges(getWorkspaceRoot(), override || {}),
);

ipcMain.handle("github:dispatch-release", (_e, input) => {
  // A test EXE must never create a GitHub Release or a version tag.
  if (BUILD_CHANNEL.isTest) return buildChannel.blocked("Creating a release");
  // Nor may a FRIDAY sitting on the TEST update channel promote anything: test
  // artifacts never become official releases, and never automatically.
  const cfg = githubSync.readConfig(getWorkspaceRoot());
  if (githubSync.normalizeUpdateChannel(cfg.updateChannel) === "test") {
    return {
      ok: false,
      testChannel: true,
      error:
        "FRIDAY is on the TEST update channel. Switch Settings → Updates back to Stable before publishing an official release.",
    };
  }
  return githubRelease.dispatchRelease(getWorkspaceRoot(), input || {});
});

// Which release stage is legitimate right now: prepare the PR, or publish the
// merged main commit. FRIDAY reads this, it never merges anything itself.
ipcMain.handle("github:release-status", (_e, override) =>
  githubRelease.releaseStatus(getWorkspaceRoot(), override || {}),
);

// A branch/PR TEST EXE. Allowed on the test channel — it creates no official
// version, tag or stable release.
ipcMain.handle("github:dispatch-test-build", (_e, input) =>
  githubRelease.dispatchTestBuild(getWorkspaceRoot(), input || {}),
);

ipcMain.handle("github:release-runs", (_e, override) =>
  githubRelease.releaseRuns(getWorkspaceRoot(), override || {}),
);

// ---- Release installer channel ---------------------------------------------
// An installed FRIDAY updates from VERIFIED GitHub RELEASES only — never from
// raw repository source. The artifact is checksum-checked against the release
// manifest, the FRIDAY data is backed up, and the pending update is recorded so
// the next launch can health-check it and roll back if it did not come up.
const updateSafety = require("./update-safety.cjs");
const githubPush = lazyModule(() => require("./github-push.cjs"));

let installerDownload = null;

/**
 * FRIDAY and FRIDAY Test share one root, but each updates its own product: the official folder is the root itself and
 * Test's is <root>/profiles/test, with its own updates/ and backup/releases/. Every update-safety call, the installer
 * download and the rollback use this folder; the root itself still serves the GitHub settings and Setup's /D=.
 */
const updateProduct = () => paths.profile();
const updateHome = (root) => (root ? updateSafety.productRoot(root, updateProduct()) : root);

/** The native question for an update confirmation; with no window (readiness, self-test, headless) there is no way to ask. */
function nativeUpdateAsk() {
  const target = liveWin();
  if (!target || process.env.FRIDAY_READINESS || process.env.FRIDAY_BOOT_SELFTEST) return null;
  return async (options) => (await dialog.showMessageBox(target, options)).response;
}

/** The owner's yes when a fine-tune, a model download or an Install Manager job would be cut short by this update. */
async function confirmUpdateWorkLoss() {
  let finetune = false;
  try {
    finetune = require("./finetune.cjs").snapshot().busy === true;
  } catch {
    finetune = false;
  }
  let installJobs = 0;
  try {
    installJobs = toolchain.activeJobs().length;
  } catch {
    installJobs = 0;
  }
  let live = {};
  try {
    live = lifecyclePreview();
  } catch {
    live = {};
  }
  const work = updateSafety.runningWork({
    finetune,
    downloads: modelJobs.size,
    installJobs,
    assetDownloads: assetDownloads.size,
    agents: live.agents || 0,
    // chats and terminal runs are counted by the preview; downloads are already named above
    tasks: live.tasks || 0,
    auto: Boolean(live.auto && live.listening),
    listening: Boolean(live.listening),
  });
  if (await updateSafety.confirmWorkLoss({ work, ask: nativeUpdateAsk() })) return null;
  return {
    ok: false,
    jobsRunning: work,
    error: `FRIDAY is busy with ${work.join(" and ")}, so the update was not started. Nothing was changed.`,
  };
}

/** Certificate thumbprints pinned for updates in config/security/update-signer.json; none while the file is absent. */
function pinnedUpdateSigners() {
  try {
    const file = require("./resource-paths.cjs").resolveResourceFile(
      "config/security/update-signer.json",
    );
    const list = file ? JSON.parse(fs.readFileSync(file, "utf8"))?.thumbprints : [];
    return Array.isArray(list) ? list.map(String) : [];
  } catch {
    return [];
  }
}

/** The publisher an update's signature must name, from the one identity file; empty when it is not in this build. */
function updatePublisher() {
  try {
    const file = require("./resource-paths.cjs").resolveResourceFile("scripts/identity.cjs");
    return file ? String(require(file).PUBLISHER || "") : "";
  } catch {
    return "";
  }
}

/**
 * FRIDAY's own record of the installer she downloaded last: file, digest, whether a published checksum backed it, the
 * release version and its channel. The install handler trusts this and nothing the renderer sends about the file.
 */
let stagedInstallerRecord = null;

/**
 * Pick the installer of a checked release, take its checksum from the manifest
 * of the SAME release, and download it (resumable, verified). Used by the
 * button and by the background download, so there is one path.
 */
async function stageInstaller({ root, check, payload = {}, onProgress, signal }) {
  if (check && check.ok === false) {
    return { ok: false, error: check.error || "The release could not be read." };
  }
  const pool = [...(check?.assets || []), ...(check?.otherChannel?.assets || [])];
  const listed = githubSync.installerAsset(check?.assets || [], { portable: PORTABLE_RUN });
  // The portable EXE only ever takes a Portable file and the installed FRIDAY only a Setup installer: the other kind
  // named by the page is ignored, never run.
  const wanted = (a) =>
    PORTABLE_RUN ? portableData.isPortableAsset(a.name) : !portableData.isPortableAsset(a.name);
  // The page may only NAME one of the assets of the release list read here; its url, id and size are never used.
  const wantedName = String(payload?.name || "");
  const matched = wantedName
    ? pool.find((a) => wanted(a) && a.name === wantedName) || (PORTABLE_RUN ? listed : null)
    : listed;
  if (wantedName && !matched) {
    return {
      ok: false,
      error: "This release does not list that installer. Check for updates again.",
    };
  }
  const asset = matched;
  if (asset && !/\.exe$/i.test(String(asset.name || ""))) {
    return { ok: false, error: "That release file is not a Windows installer." };
  }
  if (!asset?.url && !asset?.apiUrl) {
    return {
      ok: false,
      error:
        check && check.ok === false
          ? check.error || "The release could not be read."
          : "This release does not publish a Windows installer.",
    };
  }
  // The release this asset belongs to decides the checksum, the version, the channel and the source.
  const release = (check?.assets || []).some((a) => a.name === asset.name)
    ? check
    : check?.otherChannel;
  // A checksum list that exists but could not be read (a network blip) is a retry, never "unverified".
  if (release?.manifestStatus === "unreadable") {
    return {
      ok: false,
      manifestUnreadable: true,
      error: "Could not read the release checksum list. Check the connection and try again.",
    };
  }
  if (release?.manifestStatus === "denied" || release?.manifestStatus === "rate-limited") {
    return {
      ok: false,
      manifestUnreadable: true,
      error:
        release.manifestStatus === "denied"
          ? "GitHub did not let this token read the release files. Check that the token is still valid and can read this repository (Contents: Read-only), then try again."
          : "GitHub's rate limit is used up for now, so the release checksum list could not be read. Try again in a little while.",
    };
  }
  const checksum = githubSync.checksumInfo(release?.manifest, asset.name, asset);
  const expected = checksum.sha256;
  // electron-builder publishes <installer>.blockmap next to the installer.
  const blockmap = pool.find((a) => a.name === `${asset.name}.blockmap`) || null;
  const staged = await githubSync.downloadInstaller({
    root,
    url: asset.url,
    apiUrl: asset.apiUrl,
    assetId: asset.id,
    name: asset.name,
    bytes: asset.bytes,
    sha256: expected,
    blockmap,
    onProgress,
    signal,
    updatesRoot: updateHome(root),
  });
  if (staged?.ok) {
    // The digest is the one just computed, and `verified` is true only when the manifest published a hash for it.
    stagedInstallerRecord = {
      file: staged.file,
      sha256: staged.sha256,
      verified: staged.verified === true,
      version: String(release?.version || ""),
      testBuild: release?.testBuild === true,
      source: String(release?.ref || ""),
      at: Date.now(),
    };
  }
  return staged?.ok
    ? { ...staged, digestSource: checksum.source, checksumConflict: checksum.conflict }
    : staged;
}

ipcMain.handle("github:download-installer", async (_e, payload) => {
  // A TEST build downloads updates too (TEST → newer TEST, TEST → Stable).
  // Verification, backup, channel confirmation and rollback are enforced by
  // github:install-update exactly as they are for a Stable build.
  const root = getWorkspaceRoot();
  // The checksum must come from the manifest of the SAME release the asset
  // belongs to. A Stable ⇄ Test download therefore re-reads the release on the
  // channel it is crossing to, never the currently selected one.
  const wantTest = payload?.testBuild === true;
  const check = await githubSync.checkUpdate(root, {
    channel: "release",
    updateChannel: wantTest ? "test" : "stable",
    currentVersion: productVersion(),
  });
  const progress = (info) => {
    send("import:progress", info);
    send("github:download-progress", info);
  };
  // One installer download at a time; "Cancel" aborts it and keeps the part so
  // the next try continues from where it stopped. A background download in
  // progress is stopped the same way and the button's download continues it.
  installerDownload?.abort();
  const controller = new AbortController();
  installerDownload = controller;
  try {
    return await stageInstaller({
      root,
      check,
      payload,
      onProgress: progress,
      signal: controller.signal,
    });
  } finally {
    if (installerDownload === controller) installerDownload = null;
  }
});

// Downloads started from the release list (any file of any release), one controller per download id.
const assetDownloads = new Map();

ipcMain.handle("github:cancel-download", () => {
  const running = installerDownload !== null || assetDownloads.size > 0;
  installerDownload?.abort();
  for (const controller of assetDownloads.values()) controller.abort();
  return { ok: true, cancelled: running };
});

const githubAssets = lazyModule(() => require("./github-assets.cjs"));
const sourceUpdate = lazyModule(() => require("./source-update.cjs"));
const releaseTagOk = (tag) => /^[\w.+-]{1,100}$/.test(String(tag || ""));

// Every published release with every file, paged and conditional (a 304 costs no request budget).
ipcMain.handle("github:list-releases", async () => {
  const root = getWorkspaceRoot();
  if (!root) return { ok: false, releases: [], error: "No FRIDAY workspace is selected." };
  return githubAssets.listReleases({
    root,
    home: updateHome(root),
    githubSync,
    compareBuilds: require("./release-engine-loader.cjs").releaseEngine().compareBuilds,
  });
});

// One file of a release, verified. The Setup/Portable this FRIDAY would install goes through the staged-installer path.
ipcMain.handle("github:download-asset", async (_e, payload = {}) => {
  const root = getWorkspaceRoot();
  const tag = String(payload?.tag || "");
  const name = String(payload?.name || "");
  if (!root) return { ok: false, error: "No FRIDAY workspace is selected." };
  if (!releaseTagOk(tag) || !name || /[\\/]/.test(name)) {
    return { ok: false, error: "Choose a release file from the list." };
  }
  const id = require("crypto").randomBytes(4).toString("hex");
  const controller = new AbortController();
  assetDownloads.set(id, controller);
  const progress = (info) => send("github:download-progress", info);
  try {
    const result = await githubAssets.downloadAsset({
      root,
      home: updateHome(root),
      tag,
      name,
      githubSync,
      downloadToFile: require("./resilient-download.cjs").downloadToFile,
      onProgress: progress,
      signal: controller.signal,
      id,
      installer: async ({ release, asset, assets, kind, emit }) => {
        const mine = PORTABLE_RUN
          ? kind === "portable" || kind === "test-portable"
          : kind === "setup" || kind === "test-setup";
        if (!mine) return null;
        const cfg = githubSync.updateCfg(githubSync.readConfig(root));
        const { manifest, status } = await githubSync.readReleaseManifest(cfg, assets);
        const staged = await stageInstaller({
          root,
          check: {
            ok: true,
            assets,
            manifest,
            manifestStatus: status,
            version: String(release.tag_name || "").replace(/^v/i, ""),
            testBuild: githubSync.isTestRelease(release),
            ref: release.tag_name,
            otherChannel: null,
          },
          payload: { name: asset.name },
          onProgress: emit,
          signal: controller.signal,
        });
        if (!staged?.ok) return { ok: false, ...staged };
        return {
          ok: true,
          path: staged.file,
          bytes: staged.bytes,
          sha256: staged.sha256,
          sha256Verified: staged.verified === true,
          staged: true,
        };
      },
    });
    if (
      result?.ok &&
      payload?.then === "open-folder" &&
      result.path &&
      fs.existsSync(result.path)
    ) {
      shell.showItemInFolder(result.path);
    }
    return result;
  } catch (error) {
    return { ok: false, error: String(error?.message || error) };
  } finally {
    assetDownloads.delete(id);
  }
});

// The tag's source archive: downloaded, checked, extracted safely, backed up and applied with a crash journal.
ipcMain.handle("github:apply-source-zip", async (_e, payload = {}) => {
  const root = getWorkspaceRoot();
  const tag = String(payload?.tag || "");
  if (!root)
    return {
      ok: false,
      applied: false,
      needsSetup: false,
      error: "No FRIDAY workspace is selected.",
    };
  if (!releaseTagOk(tag)) {
    return {
      ok: false,
      applied: false,
      needsSetup: false,
      error: "Choose a release from the list.",
    };
  }
  // An installed FRIDAY replaces its program only through a verified installer; the archive itself can still be downloaded.
  if (app.isPackaged) {
    return {
      ok: false,
      applied: false,
      needsSetup: false,
      sourceUpdateBlocked: true,
      error:
        "An installed FRIDAY installs new versions from the release installer. Download the source archive to keep it, or use Import & Build for a source checkout.",
    };
  }
  const id = require("crypto").randomBytes(4).toString("hex");
  const controller = new AbortController();
  assetDownloads.set(id, controller);
  try {
    const result = await githubAssets.applySourceZip({
      root,
      home: updateHome(root),
      tag,
      githubSync,
      downloadToFile: require("./resilient-download.cjs").downloadToFile,
      importer,
      sourceUpdate,
      onProgress: (info) => send("github:download-progress", info),
      signal: controller.signal,
      id,
    });
    if (result?.ok && result.applied) scheduleRescan(root, 300);
    return result;
  } catch (error) {
    return { ok: false, applied: false, needsSetup: false, error: String(error?.message || error) };
  } finally {
    assetDownloads.delete(id);
  }
});

/**
 * Install a downloaded release: verify → backup → record → run installer.
 * Any failed step stops here and leaves the installed FRIDAY untouched.
 */
ipcMain.handle("github:install-update", async (_e, payload = {}) => {
  const root = getWorkspaceRoot();
  if (!root) return { ok: false, error: "No FRIDAY workspace is selected." };
  // One update at a time on the folder, whichever way it runs (electron/update-record.cjs). The lock of a hand-over to
  // Setup stays on disk: this process quits right after it and a dead process's lock is taken over.
  const outcome = await require("./update-record.cjs").withUpdateLock(
    root,
    "in-app",
    () => installDownloadedUpdate(root, payload),
    {
      keepWhen: (result) => Boolean(result && result.ok && result.launched),
      // The lock now belongs to the launcher that runs Setup, so no second updater starts while Setup replaces the program.
      handoffOf: (result) =>
        result && Number.isInteger(result.handoffPid)
          ? { pid: result.handoffPid, file: String(result.launched || "") }
          : null,
    },
  );
  if (outcome && outcome.busy) return { ok: false, error: outcome.message };
  if (outcome && "handoffPid" in outcome) {
    const { handoffPid: _pid, ...rest } = outcome;
    return rest;
  }
  return outcome;
});

/** The shared update record (electron/update-record.cjs) gets one entry for an update this app handed over. */
function noteInAppUpdate(root, patch) {
  require("./update-record.cjs").recordUpdate(root, { updatedBy: "in-app", ...patch });
}

async function installDownloadedUpdate(root, payload = {}) {
  // The file, its digest and its version come from FRIDAY's own record of the last download, never from the request:
  // a digest the renderer hands back is only the file's own hash, not a published one.
  const home = updateHome(root);
  const product = updateProduct();
  const staged = updateSafety.resolveStagedInstaller({
    root: home,
    record: stagedInstallerRecord,
    payloadFile: payload.file,
  });
  if (!staged.ok) return staged;
  const file = staged.file;
  // The installed FRIDAY runs Setup only: the Portable file is no installer, so nothing would be installed.
  if (!PORTABLE_RUN && portableData.isPortableAsset(path.basename(file))) {
    return {
      ok: false,
      error:
        "This is the Portable file. The installed FRIDAY updates with the Setup installer; download that one instead.",
    };
  }
  // Setup replaces the installed program. A source checkout started with `npm start` is not that program: it updates
  // as a whole folder from GitHub (Settings > Updates > Update the whole folder).
  if (!app.isPackaged && process.env.FRIDAY_ALLOW_UNPACKAGED_INSTALL !== "1") {
    return {
      ok: false,
      unpackaged: true,
      error:
        "This FRIDAY runs from a source folder, not from an installed program, so Setup would not replace it. Use Settings > Updates > Update the whole folder instead.",
    };
  }
  // The record is spent only when the hand-over starts (below). A "Wait", a declined confirmation or a kernel or backup
  // failure leaves the file and its record, so the next Install does not download and hash it all again.

  // Channel gate. A test build is installable ONLY from the TEST channel and
  // only when the owner said so explicitly — it can never arrive on stable by
  // itself. Crossing channels (Stable → TEST, TEST → Stable) is allowed, but
  // only as a deliberate act: the request must carry acceptChannelSwitch.
  const channel = githubSync.normalizeUpdateChannel(githubSync.readConfig(root).updateChannel);
  const wantsTest = staged.testBuild;
  const targetChannel = wantsTest ? "test" : "stable";
  const crossing = targetChannel !== channel;
  if (crossing && payload.acceptChannelSwitch !== true) {
    return {
      ok: false,
      channelMismatch: true,
      requiresChannelSwitch: true,
      fromChannel: channel,
      toChannel: targetChannel,
      error: wantsTest
        ? "This is a TEST build. Confirm the switch to the Test channel to install it."
        : "This is an official Stable release. Confirm the switch back to the Stable channel to install it.",
    };
  }
  if (wantsTest && payload.acceptTest !== true) {
    return {
      ok: false,
      requiresTestConfirmation: true,
      error: "Confirm that you want to install a TEST build over this FRIDAY.",
    };
  }
  // The flags above only say the page showed its own confirmation. A page that is not trusted could forge them, so
  // main asks the owner itself, once, for this one download; with no window the answer is no.
  if (crossing || wantsTest) {
    const approved = await updateSafety.approveInstall({
      kind: crossing ? "channel" : "test",
      staged,
      fromChannel: channel,
      toChannel: targetChannel,
      ask: nativeUpdateAsk(),
    });
    if (!approved) {
      return {
        ok: false,
        declined: true,
        error: "The update was not confirmed, so nothing was changed.",
      };
    }
  }

  // An older version over data a newer one changed is the owner's decision, asked by main itself: a flag the page sends
  // is not a yes (the Setup guard against downgrades is switched off for this silent run).
  const { compareBuilds: compareVersions } = require("./release-engine-loader.cjs").releaseEngine();
  const isDowngrade =
    !crossing &&
    payload.acceptDowngrade === true &&
    compareVersions(staged.version, productVersion()) <= 0;
  if (isDowngrade) {
    const approved = await updateSafety.approveInstall({
      kind: "downgrade",
      staged: { ...staged, currentVersion: productVersion() },
      fromChannel: channel,
      toChannel: targetChannel,
      ask: nativeUpdateAsk(),
    });
    if (!approved) {
      return {
        ok: false,
        declined: true,
        error: "The older version was not confirmed, so nothing was changed.",
      };
    }
  }
  sendApplyStep(1, "Verifying the installer", staged.version);
  const verified = await updateSafety.verifyArtifactAsync({
    file,
    expected: staged.sha256,
    published: staged.verified,
    version: staged.version,
    currentVersion: productVersion(),
    // A deliberate channel switch may install a build that is not strictly
    // newer (TEST 1.3.2-test.1 → Stable 1.3.2, or back); every other path
    // still refuses a downgrade.
    // The owner's explicit "Install this version" on an older release (acceptDowngrade) is the same deliberate act.
    channelSwitch: crossing || isDowngrade,
  });
  if (!verified.ok) {
    stagedInstallerRecord = null; // a file that failed its checks is never offered again without a new download
    return verified;
  }
  // An unsigned/unmanifested release may only proceed when the owner accepted it.
  if (!verified.verified && payload.acceptUnverified !== true) {
    return {
      ok: false,
      unverified: true,
      error: "This release publishes no checksum manifest. Confirm before installing.",
    };
  }
  if (!verified.verified) {
    const approved = await updateSafety.approveInstall({
      kind: "unverified",
      staged,
      fromChannel: channel,
      toChannel: targetChannel,
      ask: nativeUpdateAsk(),
    });
    if (!approved) {
      return {
        ok: false,
        unverified: true,
        declined: true,
        error:
          "The release has no checksum and the install was not confirmed, so nothing was changed.",
      };
    }
  }
  // FRIDAY's builds are unsigned today, so the checksum is the proof; a signature that is present must be FRIDAY's.
  const signature = await updateSafety.checkSignature({
    file,
    publisher: updatePublisher(),
    pinned: pinnedUpdateSigners(),
  });
  if (!signature.ok) {
    stagedInstallerRecord = null;
    return { ok: false, error: signature.error };
  }
  if (signature.signed === false)
    log("update: the installer is not code-signed; the checksum is the only proof");

  // The portable EXE is replaced by the new Portable file, never by running the Setup installer (which would install a
  // second FRIDAY on this PC and leave the portable one behind).
  if (PORTABLE_RUN) {
    return installPortableUpdate({
      root,
      file,
      sha256: staged.sha256,
      version: staged.version,
      verified,
      crossing,
      targetChannel,
    });
  }

  // Release sqlite/python handles before copying `database/` and before NSIS
  // replaces files. A live kernel on Windows locks friday.sqlite3.
  const busy = await confirmUpdateWorkLoss();
  if (busy) return busy;
  if (!(await stopKernel())) {
    await resumeKernel("kernel resume after kernel did not stop");
    return { ok: false, error: KERNEL_NOT_STOPPED };
  }
  sendApplyStep(2, "Backing up your data", staged.version);
  const backup = await updateSafety.backupStateAsync({
    root: home,
    version: staged.version,
    product,
    extraBytes: (() => {
      try {
        return fs.statSync(file).size;
      } catch {
        return 0;
      }
    })(),
  });
  if (!backup.ok) {
    await resumeKernel("kernel resume after failed update backup");
    return backup;
  }
  const pending = updateSafety.beginInstall({
    root: home,
    product,
    version: staged.version,
    currentVersion: productVersion(),
    installer: file,
    backup: backup.backup,
    sha256: verified.sha256,
    signed: signature.signed,
    // A Stable/Test switch is recorded here and applied by the health check once the new version really came up: a
    // Setup that is refused must leave the stored channel as it was.
    channel: crossing ? targetChannel : null,
  });
  if (!pending.ok) {
    await resumeKernel("kernel resume after failed update record");
    return pending;
  }

  if (process.platform !== "win32") {
    await resumeKernel("kernel resume after staged installer");
    return { ok: true, staged: true, backup: backup.backup, message: "Installer staged." };
  }
  // The backup took a while: confirm the file is still the one that was checked, immediately before it runs.
  const unchanged = await updateSafety
    .sha256Async(file)
    .then((digest) => digest.toLowerCase() === staged.sha256.toLowerCase())
    .catch(() => false);
  if (!unchanged) {
    stagedInstallerRecord = null;
    updateSafety.cancelInstall({ root: home });
    await resumeKernel("kernel resume after the installer changed");
    return { ok: false, error: "The installer changed after it was checked, so it was not run." };
  }
  let handoffChild = null;
  try {
    // Silent in-place update: no wizard, the data folder is reused, FRIDAY
    // reopens on the new version, and a failed install reopens the old one.
    const launch = updateSafety.installerLaunch({
      file,
      appExe: process.env.PORTABLE_EXECUTABLE_FILE || process.execPath,
      // /D= only when the workspace root really holds the running program; otherwise Setup uses its registered folder.
      root: updateSafety.installFolderFor({ execPath: process.execPath, root }),
      scriptDir: path.join(home, "updates"),
    });
    // Setup is never started directly: a refused Setup would then leave FRIDAY closed. No launcher, no update.
    if (!launch) {
      updateSafety.cancelInstall({ root: home });
      await resumeKernel("kernel resume after the update launcher could not be built");
      return {
        ok: false,
        error:
          "FRIDAY could not prepare the update launcher for this folder, so Setup was not started and nothing was changed.",
      };
    }
    stagedInstallerRecord = null; // the hand-over starts: this download's one install attempt is spent
    sendApplyStep(3, "Handing over to Setup", staged.version);
    const child = require("child_process").spawn(launch.command, launch.args, launch.options);
    // A launcher that cannot start (blocked, access denied) reports it after spawn() returned: FRIDAY stays open then.
    const started = await require("./portable-update.cjs").confirmStarted(child);
    if (!started.ok) {
      updateSafety.cancelInstall({ root: home });
      await resumeKernel("kernel resume after the update launcher did not start");
      return {
        ok: false,
        error: `The update could not be started (${started.error}). FRIDAY stays open and nothing was changed.`,
      };
    }
    handoffChild = child;
    child.unref();
  } catch (error) {
    updateSafety.cancelInstall({ root: home });
    await resumeKernel("kernel resume after installer launch failure");
    return { ok: false, error: String(error.message || error) };
  }
  noteInAppUpdate(root, {
    pendingVersion: String(staged.version || ""),
    installerPath: file,
    installerSha256: String(verified.sha256 || ""),
  });
  sendApplyStep(4, "Closing FRIDAY to install the update", staged.version);
  void life.requestShutdown("installer", { delayMs: 1200 });
  return {
    ok: true,
    launched: file,
    backup: backup.backup,
    verified: verified.verified,
    handoffPid: handoffChild?.pid,
  };
}

/**
 * Portable update: the verified Portable file is copied next to the running one (never over it), the data is backed up
 * as for an installed update, the new file is started, and this one ends. The old file stays so the owner can go back
 * to it. Nothing here runs an installer, writes the registry or touches an installed FRIDAY.
 */
async function installPortableUpdate({
  root,
  file,
  sha256,
  version,
  verified,
  crossing,
  targetChannel,
}) {
  if (!portableData.isPortableAsset(path.basename(file))) {
    return {
      ok: false,
      error:
        "This is the Setup installer. The portable FRIDAY updates with the Portable file; download that one instead.",
    };
  }
  const target = portableData.updateTarget({
    file,
    env: process.env,
    fallbackDir: path.dirname(file),
  });
  if (!target) {
    return {
      ok: false,
      error:
        "This is the Portable file that is running now, or its folder cannot be written. Run the downloaded file from its own folder.",
    };
  }
  const busy = await confirmUpdateWorkLoss();
  if (busy) return busy;
  if (!(await stopKernel())) {
    await resumeKernel("kernel resume after kernel did not stop");
    return { ok: false, error: KERNEL_NOT_STOPPED };
  }
  sendApplyStep(2, "Backing up your data", version);
  const backup = await updateSafety.backupStateAsync({
    root: updateHome(root),
    version,
    product: updateProduct(),
  });
  if (!backup.ok) {
    await resumeKernel("kernel resume after failed portable update backup");
    return backup;
  }
  const portableUpdate = require("./portable-update.cjs");
  const home = updateHome(root);
  try {
    // The file is checked again before it is copied; the copy goes to <new>.part, is checked again, and only then
    // takes its name. A record says "pending" before the new file starts, so the next start can settle or undo it.
    const matches = async (candidate) =>
      (await updateSafety.sha256Async(candidate)).toLowerCase() === sha256.toLowerCase();
    if (!(await matches(file))) {
      throw new Error("The Portable file changed after it was checked, so it was not started.");
    }
    if (path.resolve(target).toLowerCase() !== path.resolve(file).toLowerCase()) {
      const staged = await portableUpdate.stageCopy({
        file,
        target,
        sha256,
        hash: (candidate) => updateSafety.sha256Async(candidate),
        freeSpace: (dir) => require("./resilient-download.cjs").freeBytes(dir),
      });
      if (!staged.ok) throw new Error(staged.error);
    }
    // The file that is about to be started is checked once more, after it took its name.
    if (!(await matches(target))) {
      throw new Error(
        "The copied Portable file does not match the download, so it was not started.",
      );
    }
    // The same health record a Setup update leaves: the new file counts as updated only when its AI service came up and
    // its data migrations ran clean; a channel switch is applied by that check, not here.
    const pendingRecord = updateSafety.beginInstall({
      root: home,
      product: updateProduct(),
      version,
      currentVersion: productVersion(),
      installer: target,
      backup: backup.backup,
      sha256,
      signed: verified?.signed ?? null,
      channel: crossing ? targetChannel : null,
    });
    if (!pendingRecord.ok) throw new Error(pendingRecord.error);
    portableUpdate.beginUpdate({
      home,
      from: process.env.PORTABLE_EXECUTABLE_FILE || process.execPath,
      to: target,
      version,
      fromVersion: productVersion(),
      sha256,
      backup: backup.backup,
    });
    stagedInstallerRecord = null; // the hand-over starts: this download's one install attempt is spent
    sendApplyStep(3, "Handing over to the new file", version);
    const child = require("child_process").spawn(target, ["--friday-restart=1"], {
      detached: true,
      stdio: "ignore",
      windowsHide: false,
    });
    // The old FRIDAY closes only after the new file really started; a blocked or refused start leaves this one open.
    const started = await portableUpdate.confirmStarted(child);
    if (!started.ok) throw new Error(`The new file could not be started (${started.error}).`);
    child.unref();
  } catch (error) {
    updateSafety.cancelInstall({ root: home });
    portableUpdate.failUpdate({ home, reason: String(error?.message || error) });
    await resumeKernel("kernel resume after portable update launch failure");
    return { ok: false, error: String(error?.message || error) };
  }
  noteInAppUpdate(root, {
    pendingVersion: String(version || ""),
    installerPath: target,
    installerSha256: String(sha256 || ""),
  });
  sendApplyStep(4, "Closing FRIDAY to start the new file", version);
  void life.requestShutdown("portable-update", { delayMs: 1200 });
  return {
    ok: true,
    launched: target,
    portable: true,
    backup: backup.backup,
    verified: verified.verified,
  };
}

/** Pending/stable update state and the rollback the owner can trigger. */
/**
 * One step of an installed update, on the same channel as the download so the global "Updating FRIDAY" dialog and the
 * Updates page read one stream. `step` of 4 gives the dialog a true bar for the part after the download.
 */
function sendApplyStep(step, phase, version) {
  send("github:download-progress", {
    phase,
    state: "APPLYING",
    step,
    steps: 4,
    percent: Math.round((step / 4) * 100),
    ...(version ? { version: String(version) } : {}),
  });
}

ipcMain.handle("github:update-state", (_e, ack) => updateStateSnapshot(ack));

// The update state plus why and when the background check last failed and when it tries again.
ipcMain.handle("github:check-state", (_e, ack) => {
  const root = getWorkspaceRoot();
  const stored = root ? githubSync.readConfig(root) : {};
  return {
    ...updateStateSnapshot(ack),
    lastCheck: Number(stored.lastCheck) || 0,
    lastCheckError: String(stored.lastCheckError || ""),
    lastFailedAt: Number(stored.lastFailedAt) || 0,
    nextRetryAt: Number(stored.nextRetryAt) || 0,
    ...(PORTABLE_RUN && root
      ? {
          portablePrevious:
            require("./portable-update.cjs").previous({
              home: updateHome(root),
              running: process.env.PORTABLE_EXECUTABLE_FILE || process.execPath,
            }) || null,
        }
      : {}),
  };
});

/**
 * Older Portable copies (F7). Offered only after the running Portable file came up healthy, listed for the owner, and
 * removed only after a native yes that names every file. Nothing here runs by itself.
 */
function portableCopyScope() {
  const root = getWorkspaceRoot();
  const running = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
  if (!PORTABLE_RUN || !root) return null;
  const home = updateHome(root);
  return { home, running, dirs: [path.dirname(running), path.join(home, "updates", "installers")] };
}

ipcMain.handle("github:portable-copies", () => {
  const scope = portableCopyScope();
  if (!scope) return { ok: true, portable: PORTABLE_RUN, copies: [] };
  return { ok: true, portable: true, copies: require("./portable-update.cjs").olderCopies(scope) };
});

ipcMain.handle("github:portable-prune", async (_e, payload = {}) => {
  const scope = portableCopyScope();
  if (!scope) return { ok: false, error: "This is not the Portable FRIDAY." };
  const portableUpdate = require("./portable-update.cjs");
  const wanted = Array.isArray(payload.files) ? payload.files.map(String) : [];
  const shown = portableUpdate
    .olderCopies(scope)
    .filter((c) =>
      wanted.some((w) => path.resolve(w).toLowerCase() === path.resolve(c.file).toLowerCase()),
    );
  if (!shown.length) return { ok: false, error: "There are no older Portable copies to remove." };
  const yes = await askOwner({
    message: `Remove ${shown.length} older Portable cop${shown.length === 1 ? "y" : "ies"}?`,
    detail: `${shown.map((c) => `${c.file} (${Math.ceil(c.bytes / 1048576)} MB)`).join("\n")}\n\nThe running file, the file that is kept to go back to, and your data are not touched.`,
    yes: "Remove",
  });
  if (!yes) return { ok: false, declined: true, error: "Nothing was removed." };
  return portableUpdate.pruneCopies({ ...scope, files: shown.map((c) => c.file) });
});

function updateStateSnapshot(ack) {
  const root = getWorkspaceRoot();
  const home = updateHome(root);
  const product = updateProduct();
  // The page says the rollback offer reached the owner: only now may the next start clear a failed record. A page that
  // never says so leaves the record, and the offer comes again at every start.
  // It counts only from the visible main window (not a start hidden in the tray), and once it counts the saved state
  // stops showing the offer; the next start clears the record.
  if (ack === true && home) updateSafety.acknowledgeOffer({ root: home, product, win: liveWin() });
  // The finished-update notice is read here, not pushed only: it survives a window that was not up when health ran.
  const justUpdated = home
    ? updateSafety.updateResult(home, product, { ack: ack === "result" })
    : null;
  const pending = updateSafety.offerPending(home, product);
  return {
    ok: true,
    pending: pending || null,
    justUpdated: justUpdated
      ? {
          from: justUpdated.from,
          to: justUpdated.to,
          at: justUpdated.at,
          backup: justUpdated.backup,
        }
      : null,
    stable: root ? updateSafety.stable(home, product) : null,
    version: productVersion(),
    // The sentence for a failed update, so the page shows main's own words.
    ...(pending?.state === "failed"
      ? { message: updateSafety.failedMessage(pending, productVersion()) }
      : {}),
  };
}

/* ------------------------------------------------------------------ whole-folder update (root-update) --
 * Settings > Updates > "Update the whole folder": the engine of `npm run update:root` run in a worker thread
 * (electron/root-update.cjs). The owner's saved update token goes to that worker only, never to the renderer.
 * Channels: root-update:status | check | apply | cancel | undo | retry-setup | snapshots | remove-snapshot |
 * trust-folder, and the event stream root-update:progress. */
const rootUpdater = require("./root-update.cjs").create({
  getRoot: () => getWorkspaceRoot(),
  getToken: (root) => githubSync.updateCfg(githubSync.readConfig(root)).token || "",
  send: (channel, payload) => send(channel, payload),
  resourcesDir: process.resourcesPath || "",
});

/** The owner's own yes, asked by main (a flag the page sends is not a yes). With no window the answer is no. */
async function askOwner({ message, detail, yes }) {
  const ask = nativeUpdateAsk();
  if (!ask) return false;
  try {
    return (
      (await ask({
        type: "warning",
        buttons: [yes, "Cancel"],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
        title: "FRIDAY update",
        message,
        detail,
      })) === 0
    );
  } catch {
    return false;
  }
}

/**
 * Wait for the folder update, or quit anyway (it is cancelled first). A tray Quit comes while the window is hidden, and a
 * dialog owned by a hidden window may never be seen (the quit would then wait on it for good), so the question is a
 * window of its own unless the window is on screen. Null only in a readiness or self-test run, which asks nothing.
 */
async function askRootUpdateQuit(job) {
  if (process.env.FRIDAY_READINESS || process.env.FRIDAY_BOOT_SELFTEST) return null;
  const target = liveWin();
  const onScreen = Boolean(target && target.isVisible() && !target.isMinimized());
  const ask = async (options) =>
    (onScreen ? await dialog.showMessageBox(target, options) : await dialog.showMessageBox(options))
      .response;
  const response = await ask({
    type: "warning",
    buttons: ["Wait", "Quit anyway"],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
    title: "FRIDAY update",
    message: "A folder update is running. Quit after it finishes?",
    detail: `Wait: FRIDAY closes by itself when the ${job.op === "build" ? "build" : "update"} ends. Quit anyway: the update is cancelled first; a change already made stays, and Undo or Check shows where the folder is.`,
  });
  return response === 1 ? "quit" : "wait";
}
rootQuitGuard = require("./root-update.cjs").createQuitGuard({
  updater: rootUpdater,
  ask: (job) => askRootUpdateQuit(job),
  log: (line) => log(line),
});

ipcMain.handle("root-update:status", async () => {
  // The read-only route: it answers while a job runs (running then says which), and overlapping reads share one answer.
  const status = await rootUpdater.readStatus();
  const cfg = getWorkspaceRoot() ? githubSync.readConfig(getWorkspaceRoot()) : {};
  const job = rootUpdater.running();
  return {
    ...status,
    running: Boolean(job),
    runningOp: job ? job.op : "",
    packaged: app.isPackaged,
    connected: { repo: String(cfg.repo || ""), branch: String(cfg.branch || "main") },
  };
});
/**
 * The repository and branch a folder update follows: the ones connected in Settings (a fork works the same), or the
 * branch the owner picked. A remote the folder really has but that is not the connected one needs the owner's own yes.
 */
async function rootUpdateTarget(payload = {}) {
  const root = getWorkspaceRoot();
  const cfg = root ? githubSync.readConfig(root) : {};
  const target = {
    branch: String(payload.branch || "") || String(cfg.branch || "") || undefined,
    remote: cfg.repo ? `https://github.com/${cfg.repo}` : undefined,
  };
  const other = String(payload.remote || "").trim();
  if (other) {
    const yes = await askOwner({
      message: "Update from a different repository?",
      detail: `This folder's origin is ${other}, not the repository connected in Settings (${cfg.repo || "none"}). Update from ${other}?`,
      yes: "Use this repository",
    });
    if (!yes) return { declined: true };
    target.remote = other;
  }
  return target;
}

/** The zip picked in the native dialog (the page only ever holds its opaque id, never a path). */
const rootZip = require("./root-update.cjs").createZipPicker({
  showOpenDialog: () =>
    dialog.showOpenDialog(liveWin(), {
      title: "Choose the FRIDAY source zip you downloaded",
      properties: ["openFile"],
      filters: [{ name: "Zip archive", extensions: ["zip"] }],
    }),
});
ipcMain.handle("root-update:pick-zip", () => rootZip.pick());

/**
 * What the engine needs to know about this app: installed or not, and whether it runs from what a build replaces
 * (release/ or dist-desktop/). The installed program in <root>\App is inside the folder but never touched by a build,
 * so it does not refuse one (runningFromRoot says it apart).
 */
function rootUpdateContext() {
  const { runningInside, runningFromRoot } = require("./root-update.cjs").runningContext({
    root: getWorkspaceRoot(),
    execPath: process.execPath || "",
    packaged: app.isPackaged,
  });
  return { packaged: app.isPackaged, runningInside, runningFromRoot };
}

/**
 * A job that changes the folder runs with the kernel stopped, as a rollback does: the kernel holds the SQLite files
 * (the snapshot copy of a live database and its -wal is torn, and the data check then reads SQLite's own checkpoint as
 * a loss) and the build re-prepares the Python runtime it runs from. One hold per job; the kernel comes back when the
 * last one ends, and not while FRIDAY is quitting. A job refused as busy never touches the kernel of the running one.
 */
let rootKernelHolds = 0;
async function withKernelStopped(label, work) {
  if (rootUpdater.running()) return work();
  rootKernelHolds += 1;
  try {
    if (!(await stopKernel())) return { ok: false, error: KERNEL_NOT_STOPPED };
    return await work();
  } finally {
    rootKernelHolds -= 1;
    if (rootKernelHolds === 0 && !app.__fridayQuitting && !rootQuitGuard?.closing()) {
      await resumeKernel(`kernel resume after ${label}`);
    }
  }
}

/** The source of a folder update: GitHub (the default), or the zip picked by id. Anything else is ignored. */
function rootUpdateSource(payload = {}) {
  if (payload.source === "local") {
    const zip = rootZip.resolve(String(payload.zipId || ""));
    return zip ? { source: "local", zip } : { missingZip: true };
  }
  if (payload.source === "github") return { source: "github" };
  return {};
}

/** "merge" or "rebase" when the owner chose how to join a diverged checkout; anything else means no choice. */
const rootJoinOf = (payload = {}) =>
  payload.join === "merge" || payload.join === "rebase" ? payload.join : "";

ipcMain.handle("root-update:check", async (_e, payload = {}) => {
  const target = await rootUpdateTarget(payload);
  if (target.declined) return { ok: false, declined: true, error: "Nothing was changed." };
  const source = rootUpdateSource(payload);
  if (source.missingZip) {
    return {
      ok: false,
      code: 2,
      error: "Choose the zip again (press Choose a zip). Nothing was changed.",
    };
  }
  return rootUpdater.check({
    ...target,
    ...source,
    ...rootUpdateContext(),
    keepLocal: payload.keepLocal === true,
    discardLocal: payload.discardLocal === true && payload.keepLocal !== true,
    join: rootJoinOf(payload),
  });
});
ipcMain.handle("root-update:apply", async (_e, payload = {}) => {
  const target = await rootUpdateTarget(payload);
  if (target.declined) return { ok: false, declined: true, error: "Nothing was changed." };
  const source = rootUpdateSource(payload);
  if (source.missingZip) {
    return {
      ok: false,
      code: 2,
      error: "Choose the zip again (press Choose a zip). Nothing was changed.",
    };
  }
  if (payload.switchBranch === true) {
    const yes = await askOwner({
      message: "Switch this folder to another branch?",
      detail: `This folder is on ${String(payload.currentBranch || "another branch")}. Switch it to ${target.branch || "the connected branch"} and update? Your own edits are kept or saved first.`,
      yes: "Switch and update",
    });
    if (!yes) return { ok: false, declined: true, error: "Nothing was changed." };
  }
  const join = rootJoinOf(payload);
  if (join) {
    const yes = await askOwner({
      message:
        join === "merge" ? "Merge GitHub into this branch?" : "Rebase your commits on GitHub?",
      detail:
        join === "merge"
          ? "Your commits and GitHub's both moved. Git merges GitHub into this branch (a merge commit); your commits stay as they are. A copy of them is kept under refs/friday/. A conflict is aborted by Git and leaves the folder as it was."
          : "Your commits and GitHub's both moved. Git replays your commits on top of GitHub. A copy of the originals is kept under refs/friday/. A conflict is aborted by Git and leaves the folder as it was.",
      yes: join === "merge" ? "Merge" : "Rebase",
    });
    if (!yes) return { ok: false, declined: true, error: "Nothing was changed." };
  }
  if (payload.build === true) {
    const yes = await askOwner({
      message: "Update the folder and then build the EXE?",
      detail:
        "After the update FRIDAY runs npm run build:win in the FRIDAY folder. It takes several minutes and uses a lot of the CPU. Your data is not touched.",
      yes: "Update and build",
    });
    if (!yes)
      return {
        ok: false,
        declined: true,
        error: "The build was not confirmed, so nothing was changed.",
      };
  }
  const result = await withKernelStopped("folder update", () =>
    rootUpdater.apply({
      ...target,
      ...source,
      ...rootUpdateContext(),
      keepLocal: payload.keepLocal === true,
      discardLocal: payload.discardLocal === true && payload.keepLocal !== true,
      switchBranch: payload.switchBranch === true,
      join,
      build: payload.build === true,
    }),
  );
  if (source.zip && result && result.code === 0) rootZip.forget();
  if (result && result.code === 0 && !result.upToDate) scheduleRescan(getWorkspaceRoot(), 300);
  return result;
});
ipcMain.handle("root-update:build", async () => {
  const yes = await askOwner({
    message: "Build the EXE of this folder?",
    detail:
      "FRIDAY runs npm run build:win in the FRIDAY folder. It takes several minutes and uses a lot of the CPU, and it replaces files in release/. Your data is not touched.",
    yes: "Build the EXE",
  });
  if (!yes) return { ok: false, declined: true, error: "Nothing was changed." };
  return withKernelStopped("build", () => rootUpdater.build({ ...rootUpdateContext() }));
});
ipcMain.handle("root-update:cancel", () => rootUpdater.cancel());
ipcMain.handle("root-update:undo", async (_e, payload = {}) => {
  const yes = await askOwner({
    message: "Take the last folder update back?",
    detail:
      "The sources go back to the commit they were at before the update. Your own files are kept: Git refuses to overwrite a changed file, and a data file that went missing is restored from the snapshot.",
    yes: "Take it back",
  });
  if (!yes) return { ok: false, declined: true, error: "Nothing was changed." };
  return withKernelStopped("undo", () =>
    rootUpdater.undo({ snapshot: String(payload.snapshot || "") }),
  );
});
ipcMain.handle("root-update:retry-setup", () =>
  withKernelStopped("setup", () => rootUpdater.retrySetup()),
);
ipcMain.handle("root-update:snapshots", () => rootUpdater.snapshots());
ipcMain.handle("root-update:remove-snapshot", (_e, payload = {}) =>
  rootUpdater.removeSnapshot(String(payload.name || "")),
);
ipcMain.handle("root-update:trust-folder", async () => {
  const root = getWorkspaceRoot();
  const yes = await askOwner({
    message: "Let Git trust the FRIDAY folder?",
    detail: `This runs git config --global --add safe.directory for this one folder:\n${root}\n\nIt changes your global Git settings (one line).`,
    yes: "Trust this folder",
  });
  if (!yes) return { ok: false, declined: true, error: "Nothing was changed." };
  return rootUpdater.trustFolder();
});

/** The token the owner saved for updates, judged by GitHub (scopes, expiry, requests left); never returns the token. */
ipcMain.handle("github:token-test", (_e, override) =>
  githubSync.checkToken(getWorkspaceRoot(), override || {}),
);

ipcMain.handle("github:rollback", async (_e, backup) => {
  // The kernel holds database/friday.sqlite3; restoring PROTECTED folders
  // while it is alive fails on Windows (EBUSY) and can copy a torn sqlite.
  if (!(await stopKernel())) {
    await resumeKernel("kernel resume after kernel did not stop");
    return { ok: false, error: KERNEL_NOT_STOPPED };
  }
  // A source update's backup (backups/import-<stamp>) puts back only the files that update replaced.
  const importBackup = typeof backup === "string" && /[\\/]backups[\\/]import-\d+$/.test(backup);
  const result = importBackup
    ? importer.rollbackImport({ root: getWorkspaceRoot(), backup, keepCurrent: true })
    : await updateSafety.rollbackAsync({
        root: updateHome(getWorkspaceRoot()),
        product: updateProduct(),
        backup: backup || null,
      });
  await resumeKernel("kernel resume after rollback");
  return result;
});

/**
 * After a rollback: start the installer of the version that ran before the update, in one step. It is the installer
 * FRIDAY kept (verified against the checksum recorded when that version was installed), started with its wizard so the
 * downgrade question is asked, never silently. A file that is missing or changed is not run and the answer names it.
 */
ipcMain.handle("github:run-previous-installer", async () => {
  const home = updateHome(getWorkspaceRoot());
  if (PORTABLE_RUN) {
    // The older Portable file stayed next to the new one: start it again.
    const older = require("./portable-update.cjs").previous({
      home,
      running: process.env.PORTABLE_EXECUTABLE_FILE || process.execPath,
    });
    if (!older) {
      return {
        ok: false,
        error: "The earlier Portable file is no longer here, so there is nothing to go back to.",
      };
    }
    if (!(await stopKernel())) {
      await resumeKernel("kernel resume after kernel did not stop");
      return { ok: false, error: KERNEL_NOT_STOPPED };
    }
    try {
      const child = require("child_process").spawn(older.file, ["--friday-restart=1"], {
        detached: true,
        stdio: "ignore",
        windowsHide: false, // the restarted FRIDAY is a GUI program: it must show its window
      });
      const started = await require("./portable-update.cjs").confirmStarted(child);
      if (!started.ok) throw new Error(started.error);
      child.unref();
    } catch (error) {
      await resumeKernel("kernel resume after the earlier Portable file could not start");
      return { ok: false, error: String(error.message || error) };
    }
    void life.requestShutdown("portable-update", { delayMs: 1200 });
    return { ok: true, launched: older.file, version: older.version, portable: true };
  }
  const found = await updateSafety.previousInstaller({ root: home, product: updateProduct() });
  if (!found.ok) return found;
  if (process.platform !== "win32") return { ok: true, staged: true, file: found.file };
  if (!(await stopKernel())) {
    await resumeKernel("kernel resume after kernel did not stop");
    return { ok: false, error: KERNEL_NOT_STOPPED };
  }
  try {
    const child = require("child_process").spawn(found.file, [], {
      detached: true,
      stdio: "ignore",
      windowsHide: false, // the restarted FRIDAY is a GUI program: it must show its window
    });
    const started = await require("./portable-update.cjs").confirmStarted(child);
    if (!started.ok) throw new Error(started.error);
    child.unref();
  } catch (error) {
    await resumeKernel("kernel resume after the previous installer could not start");
    return { ok: false, error: String(error.message || error) };
  }
  void life.requestShutdown("installer", { delayMs: 1200 });
  return { ok: true, launched: found.file, version: found.version };
});

// ---- Source push (explicit, never automatic) -------------------------------
ipcMain.handle("github:source-status", () => githubPush.sourceStatus(getWorkspaceRoot()));
ipcMain.handle("github:source-sync", () => githubPush.syncState(getWorkspaceRoot()));
ipcMain.handle("github:push-source", (_e, input = {}) =>
  githubPush.pushSource(getWorkspaceRoot(), { ...input, confirm: input.confirm === true }),
);
// Commit + push, then wait until GitHub really reports the new commit — used
// before a release so CI never builds stale source.
ipcMain.handle("github:push-and-sync", (_e, input = {}) =>
  githubPush.pushAndWait(getWorkspaceRoot(), { ...input, confirm: input.confirm === true }),
);

/**
 * Fetch and verify the new installer ahead of time (the way electron-updater's
 * autoDownload does), so "Install" is instant and a flaky connection is dealt
 * with before the owner is waiting. It only downloads: nothing is installed or
 * touched, a TEST build is never fetched without being asked, and a download
 * the owner started is never interrupted.
 */
async function stageInBackground(root, result) {
  try {
    const live = githubSync.readConfig(root);
    if (live.autoDownload === false) return;
    // A metered or roaming line holds the big background download: the owner is told, and Download stays a button.
    if (live.respectMetered !== false && routingHardwareFacts()?.network?.metered === true) return;
    if (result.testBuild || githubSync.normalizeUpdateChannel(live.updateChannel) === "test")
      return;
    if (installerDownload) return;
    const controller = new AbortController();
    installerDownload = controller;
    let staged;
    try {
      staged = await stageInstaller({ root, check: result, signal: controller.signal });
    } finally {
      if (installerDownload === controller) installerDownload = null;
    }
    if (staged?.ok && staged.verified) {
      send("github:update-available", { ...result, staged: true, stagedFile: staged.file });
    }
  } catch {
    /* the button downloads it, with the full error, when the owner asks */
  }
}

/** One background look at the repository: notify, and (source checkout only) apply when allowed. */
// A failed background check is retried soon (1, 2, 5, 15 minutes, then every 15), not only at the next interval.
const GITHUB_RETRY_MIN = [1, 2, 5, 15];
let githubRetryStep = 0;
let githubRetryTimer = null;
function noteGithubCheckFailure(root, result) {
  const reason = String(result?.error || "GitHub could not be reached.").slice(0, 300);
  try {
    githubSync.writeStoredConfig(root, {
      lastCheckError: reason,
      lastFailedAt: Date.now(),
      lastCheckRateLimited: Boolean(result?.rateLimited || result?.rateLimitedUntil),
    });
  } catch {
    /* the retry below still runs */
  }
  // A refused token or a repository that answers 404 does not heal by itself: wait the normal interval
  // (saving a token reschedules at once) instead of asking again every 15 minutes.
  const permanent = !result?.rateLimited && [401, 403, 404].includes(Number(result?.status));
  let minutes = GITHUB_RETRY_MIN[Math.min(githubRetryStep, GITHUB_RETRY_MIN.length - 1)];
  if (permanent) {
    githubRetryStep = 0;
    const hours = Number(githubSync.readConfig(root).intervalHours);
    minutes = Math.max(1, Number.isFinite(hours) && hours > 0 ? hours : 6) * 60;
  } else {
    githubRetryStep += 1;
  }
  const wait =
    result?.resetAt > Date.now()
      ? Math.min(result.resetAt - Date.now(), 3600_000)
      : minutes * 60_000;
  clearTimeout(githubRetryTimer);
  githubRetryTimer = setTimeout(() => void runGithubCheck(), wait);
  githubRetryTimer.unref?.();
  try {
    githubSync.writeStoredConfig(root, { nextRetryAt: Date.now() + wait });
  } catch {
    /* the timer above still runs */
  }
}

async function runGithubCheck() {
  try {
    const root = getWorkspaceRoot();
    if (!root) return;
    const result = await githubSync.checkUpdate(root, {
      currentVersion: productVersion(),
      ...(app.isPackaged ? { channel: "release" } : {}),
    });
    if (!result?.ok) {
      noteGithubCheckFailure(root, result);
      return;
    }
    if (githubRetryStep) {
      githubRetryStep = 0;
      clearTimeout(githubRetryTimer);
      githubSync.writeStoredConfig(root, { lastCheckError: "", lastFailedAt: 0, nextRetryAt: 0 });
    }
    if (!result.updateAvailable) return;
    send("github:update-available", result);
    // A packaged FRIDAY is only ever replaced by a verified release the owner
    // approves — background polling notifies, it never installs.
    if (app.isPackaged || result.channel === "release") {
      await stageInBackground(root, result);
      return;
    }
    const live = githubSync.readConfig(root);
    // The TEST channel is never silent: a test build is only ever installed
    // by an explicit action in Settings → Updates.
    if (githubSync.normalizeUpdateChannel(live.updateChannel) === "test") return;
    // A Git checkout is updated by `npm run update:root`, never by a source archive laid over it.
    if (sourceUpdate.gitCheckoutBlock(root)) return;
    // Development source channel: FRIDAY may apply it herself, with a backup.
    if (live.autoApply) {
      const scan = await githubSync.pullUpdate({ root, importer, ref: result.ref });
      if (!scan?.ok) return;
      rememberImportScan(scan);
      // Journaled, and never automatic when the packages (package.json, the lock file, the kernel requirements) change.
      const applied = await sourceUpdate.applyStaged({
        root,
        importer,
        scan,
        tag: result.ref,
        repo: live.repo,
        blockOnDependencies: true,
        record: (done) =>
          githubSync.recordApplied(root, {
            ref: result.ref,
            applied: done.applied,
            areas: done.areas,
            backup: done.backup,
            notes: result.title,
          }),
      });
      if (applied?.blocked) {
        send("github:update-available", {
          ...result,
          needsSetup: true,
          dependencyChanges: applied.dependencyChanges,
          autoApplyBlocked: true,
        });
        return;
      }
      if (applied?.ok) {
        scheduleRescan(root, 300);
        send("github:update-available", {
          ...result,
          applied: applied.count,
          autoApplied: true,
          needsSetup: applied.needsSetup,
        });
      }
    }
  } catch {
    const root = getWorkspaceRoot();
    if (root) noteGithubCheckFailure(root, { error: "The update check did not finish." });
  } finally {
    // An installed FRIDAY reads only releases above; its own source folder, when it has one, is looked at beside them.
    if (app.isPackaged) void noteFolderState(getWorkspaceRoot());
  }
}

/**
 * The owner's FRIDAY folder, seen from an installed app in the background (githubSync.checkFolder): one
 * root-update:stale event when the installed build is older than the folder or the folder is behind GitHub. The
 * renderer turns it into one notice per commit routed to Settings > Updates; nothing runs by itself. A data folder of a
 * Setup-only install says nothing, and a folder update that is running is left alone.
 */
async function noteFolderState(root) {
  try {
    // No root, a folder update running, or GitHub just failed to answer (the retry comes back here): nothing to ask.
    // A used-up API limit is no reason to stay silent: the folder check reads the github.com feed instead.
    if (
      !root ||
      rootUpdater.running() ||
      !githubSync.folderCheckAllowed(githubSync.readConfig(root))
    )
      return;
    const state = await githubSync.checkFolder(root, { resourcesDir: process.resourcesPath || "" });
    if (state) send("root-update:stale", state);
  } catch {
    /* the Update the folder tab still shows the same facts when opened */
  }
}

/**
 * Background watching of the connected repository (on unless switched off). It
 * looks once shortly after start — a launch is when an update is most useful to
 * hear about — unless a check already ran in the last half hour, then every
 * `intervalHours`. One timer, replaced on every change of settings.
 */
let githubStartupCheck = null;
function scheduleGithubChecks() {
  if (githubTimer) {
    clearInterval(githubTimer);
    githubTimer = null;
  }
  if (githubStartupCheck) {
    clearTimeout(githubStartupCheck);
    githubStartupCheck = null;
  }
  const root = getWorkspaceRoot();
  if (!root) return;
  // Portable test builds are outside the stable channel — no background polling.
  if (BUILD_CHANNEL.isTest) return;
  const cfg = githubSync.readConfig(root);
  // No connected repository still watches the official one (githubSync.updateRepo), unless the owner removed it.
  if (!cfg.autoCheck || !githubSync.updateRepo(cfg)) return;
  const every = Math.max(1, Number(cfg.intervalHours) || 6) * 3600_000;
  const sinceLast = Date.now() - (Number(cfg.lastCheck) || 0);
  if (sinceLast >= 30 * 60_000) {
    githubStartupCheck = setTimeout(() => void runGithubCheck(), 15_000);
    githubStartupCheck.unref?.();
  }
  githubTimer = setInterval(() => void runGithubCheck(), every);
  if (githubTimer.unref) githubTimer.unref();
}

/**
 * Startup reconnect. The owner enters the GitHub token once; on every launch
 * FRIDAY loads it from the encrypted credential store and re-establishes the
 * session herself. A failure never clears the credential.
 */
async function reconnectGithub() {
  const root = getWorkspaceRoot();
  if (!root) return githubSync.connection();
  const state = await githubSync.connect(root);
  send("github:connection", state);
  return state;
}

ipcMain.handle("github:connection", (_e, refresh) =>
  refresh ? reconnectGithub() : githubSync.connection(),
);

/** Early recovery: shown before the window when the version an update installed keeps failing to come up. */
async function offerBootRecovery(root) {
  try {
    const home = updateHome(root);
    const product = updateProduct();
    const boot = updateSafety.noteBoot({ root: home, product, version: productVersion() });
    if (!boot.stuck || !boot.backup) return;
    const installerNote = boot.previousInstaller
      ? `\n\nThe previous program is kept at:\n${boot.previousInstaller}\nRun it to go back to the older version.`
      : "";
    const answer = await dialog.showMessageBox({
      type: "warning",
      buttons: ["Restore my data from before the update", "Keep trying"],
      defaultId: 0,
      cancelId: 1,
      title: "FRIDAY update",
      message: `FRIDAY v${productVersion()} did not finish starting last time.`,
      detail: `You can put back the data FRIDAY saved just before the update. What you made since then is kept in the backup folder, not deleted.${installerNote}`,
    });
    if (answer.response !== 0) return;
    const result = updateSafety.rollback({ root: home, product, backup: boot.backup });
    log(
      result.ok
        ? `boot recovery: data restored from ${boot.backup}; newer data kept in ${result.keptCurrent || "backup/rolled-back"}`
        : `boot recovery failed: ${result.error}`,
      result.ok ? "info" : "warn",
    );
    if (!result.ok)
      await dialog.showMessageBox({
        type: "error",
        buttons: ["OK"],
        title: "FRIDAY update",
        message: result.error,
      });
  } catch (error) {
    log(`boot recovery skipped: ${error?.message || error}`, "warn");
  }
}

// The budget follows the AI service's own start budget plus a first-boot margin (runtime unpack, antivirus scan).
const UPDATE_HEALTH_RETRIES = 12;
const UPDATE_HEALTH_RETRY_MS = 15_000;
let bootMigrationError = null;
let bootMigration = null;

/**
 * Post-update health check. If a release was installed, this launch proves it
 * came up; if the running version is not the one that was installed, the
 * pending record is marked failed and the renderer is offered the rollback.
 */
function checkUpdateHealth(attempt = 0) {
  const root = getWorkspaceRoot();
  if (!root) return null;
  if (attempt === 0) {
    // One log line, no UI: which build this is and whether the FRIDAY folder moved on since (electron/update-record.cjs).
    void require("./update-record.cjs")
      .startupNote({ root, resourcesDir: process.resourcesPath })
      .then((note) => note && log(note))
      .catch(() => {});
  }
  try {
    const home = updateHome(root);
    const product = updateProduct();
    // The installer that was run is recorded as the new stable build's installer: the next update's rollback target.
    const pending = updateSafety.pendingUpdate(home, product);
    const health = updateSafety.healthCheck({
      root: home,
      product,
      version: productVersion(),
      // The exit code the update launcher left (read once, deleted), so a refused Setup can say why.
      setupExit: updateSafety.takeSetupExit({ root: home }),
      ...(pending?.installer ? { installer: pending.installer } : {}),
      // "Healthy" needs the AI service up and the data migrations clean, not only a process that is still alive.
      proof: { kernelReady, migrationError: bootMigrationError },
      final: attempt >= UPDATE_HEALTH_RETRIES,
    });
    if (health.state === "waiting") {
      log(`update health: waiting, ${health.reason}`, "warn");
      setTimeout(() => checkUpdateHealth(attempt + 1), UPDATE_HEALTH_RETRY_MS);
      return health;
    }
    // The hand-over of the update lock ends here: the new version came up, or Setup was refused, or it failed.
    if (["updated", "failed", "setup-not-run", "stable"].includes(health.state)) {
      const sharedRecord = require("./update-record.cjs");
      sharedRecord.clearHandoff(root);
      // The handed-over version is settled in the shared record, so the CLI, this app and the EXE read one truth.
      sharedRecord.settlePending(root, {
        installed: health.state === "updated" ? true : health.state === "stable" ? "auto" : false,
        version: productVersion(),
      });
    }
    // A failure caused only by a slow start is re-judged when the AI service comes up later (see the kernel-ready hook).
    lateHealthWatch =
      health.state === "failed" && /AI service did not start/i.test(health.message || "");
    if (health.state === "updated" && health.targetChannel) {
      // The channel the owner switched to is applied only now that the new version proved itself.
      githubSync.writeStoredConfig(root, { updateChannel: health.targetChannel });
    }
    if (health.legacy) log(health.message);
    if (PORTABLE_RUN && ["updated", "stable"].includes(health.state)) {
      try {
        require("./portable-update.cjs").markHealthy({
          home,
          running: process.env.PORTABLE_EXECUTABLE_FILE || process.execPath,
        });
      } catch {
        /* the offer simply stays hidden */
      }
    }
    if (health.state === "updated") {
      updateSafety.pruneInstallers({ root: home, product, keep: 2 });
      updateSafety.pruneBackups({ root: home, product, keep: 2 });
      // Staged source trees, old archives and import backups beyond the last two; user data is never touched.
      sourceUpdate.pruneUpdates({ root, home, keep: 2 });
    }
    if (health.state === "updated" || health.state === "failed" || health.state === "setup-not-run")
      send("github:update-health", health);
    // A failed update stays on record, and its rollback offer is repeated at every start, until the page says it
    // showed the offer (github:update-state with ack). Nothing here marks it as shown.
    if (health.state === "setup-not-run") {
      log(health.message);
      // A refused Setup changed nothing; the owner is told even when no window is up to show a notice. The record is
      // already cleared, so this happens once.
      const target = liveWin();
      if (!target || !target.isVisible() || target.isMinimized()) {
        void dialog
          .showMessageBox({
            type: "info",
            buttons: ["OK"],
            title: "FRIDAY update",
            message: health.message,
          })
          .catch(() => {});
      }
    }
    return health;
  } catch {
    return null;
  }
}

/**
 * The boot self-heal of the GPU onnxruntime build (electron/kernel-deps.cjs healOnnxRuntimeIfReplaced): it runs only
 * when setup proved onnxruntime-gpu on this PC and the venv now holds the CPU wheel with no CUDA or DirectML provider.
 * Once per app run; never throws.
 */
let ortHealAsked = false;
function healOnnxRuntimeOnce() {
  if (ortHealAsked) return;
  ortHealAsked = true;
  const root = getWorkspaceRoot();
  if (!root) return;
  resolvePython(null)
    .then((python) =>
      python
        ? require("./kernel-deps.cjs").healOnnxRuntimeIfReplaced({
            root,
            python,
            log: (line) => log(`[ort-heal] ${line}`),
          })
        : { healed: false },
    )
    .then((result) => {
      if (!result?.healed) return;
      log("[ort-heal] GPU onnxruntime restored");
      toolchain.loadPipFreeze?.(true)?.catch?.(() => {});
    })
    .catch(() => {});
}

/** Packages a newer version added to kernel/requirements.txt, installed once in the background. */
async function syncKernelDepsNow() {
  try {
    const root = getWorkspaceRoot();
    if (!root) return;
    const kernelDeps = require("./kernel-deps.cjs");
    const file = require("./resource-paths.cjs").resolveResourceFile("kernel/requirements.txt");
    if (!file || !kernelDeps.status({ root, file }).needed) return;
    const python = await resolvePython(null);
    const out = await kernelDeps.syncKernelDeps({ root, file, python, log });
    if (out.installed) noteRestartRequired("New Python packages were installed for this version");
  } catch (error) {
    log(`kernel packages: ${error?.message || error}`);
  }
}

app.whenReady().then(() => {
  if (!readinessTrace.backgroundWorkAllowed()) return;
  // The runner manager reads which runners are installed and answering once, after the window has settled; its status
  // then rides governor:status. Nothing is started: a runner starts when a task needs it.
  // The toolchain module is read when first needed; its facts provider and governor lanes are wired at that moment. This
  // reads it once at idle so every direct user of it (sandbox, wake engine, Doctor) finds both in place.
  startupTasks.register({
    id: "toolchain-wiring",
    phase: "idle",
    timeoutMs: 1000,
    readiness: false,
    run() {
      const timer = setTimeout(() => void Reflect.has(toolchain, "run"), 4000);
      timer.unref?.();
    },
  });
  startupTasks.register({
    id: "runner-registry",
    phase: "idle",
    timeoutMs: 1000,
    readiness: false,
    run() {
      const timer = setTimeout(() => {
        void runnersNow()
          .refresh()
          .catch((error) => log(`runner registry: ${error?.message || error}`));
      }, 12_000);
      timer.unref?.();
    },
  });
  // Windows may put FRIDAY's window, graphics and AI-service processes into EcoQoS (efficiency cores, low clock): one
  // PowerShell call, at idle, opts them out (electron/qos.cjs). Silent on any failure; FRIDAY_QOS=0 turns it off.
  startupTasks.register({
    id: "ecoqos-opt-out",
    phase: "idle",
    timeoutMs: 1000,
    readiness: false,
    run() {
      const qos = require("./qos.cjs");
      if (process.platform !== "win32" || !qos.enabled()) return { armed: false };
      const timer = setTimeout(() => void applyQosNow(), 20_000);
      timer.unref?.();
      return { armed: true };
    },
  });
  startupTasks.register({
    id: "github-checks",
    phase: "idle",
    timeoutMs: 1000,
    readiness: false,
    run() {
      setTimeout(scheduleGithubChecks, 8000);
    },
  });
  // A source update that a crash or a power cut cut short is rolled back (or its record finished) from its journal.
  startupTasks.register({
    id: "portable-update-settle",
    phase: "idle",
    timeoutMs: 2000,
    readiness: false,
    run() {
      try {
        const root = getWorkspaceRoot();
        if (!root || !PORTABLE_RUN) return;
        const settled = require("./portable-update.cjs").settle({
          home: updateHome(root),
          running: process.env.PORTABLE_EXECUTABLE_FILE || process.execPath,
        });
        if (settled.settled !== "none") {
          log(`portable update: ${settled.settled}`);
          // The owner hears how it ended, exactly as after a Setup update: "Update complete", or a failed offer.
          const done = settled.settled === "done";
          const home = updateHome(root);
          // A pending health record means the health check decides "updated" (AI service up, migrations clean): the
          // portable settle then only decides which file runs. Without one (an older record) it reports as before.
          const healthDecides =
            done && updateSafety.pendingUpdate(home, updateProduct())?.state === "installing";
          if (!healthDecides) {
            updateSafety.recordPortableOutcome({
              root: home,
              product: updateProduct(),
              ok: done,
              from: settled.fromVersion,
              to: settled.version,
              backup: settled.backup,
            });
          }
          if (done && !healthDecides) {
            send("github:update-health", {
              ok: true,
              state: "updated",
              version: settled.version,
              from: settled.fromVersion || null,
            });
          }
        }
      } catch (error) {
        log(`portable update: ${error?.message || error}`);
      }
    },
  });
  startupTasks.register({
    id: "source-update-recovery",
    phase: "idle",
    timeoutMs: 5000,
    readiness: false,
    run() {
      try {
        const root = getWorkspaceRoot();
        if (!root) return;
        const recovered = sourceUpdate.recoverSourceApply({
          root,
          importer,
          record: ({ ref, backup }) =>
            githubSync.recordApplied(root, { ref, backup, notes: "Recovered after restart" }),
        });
        if (recovered.recovered && recovered.recovered !== "none") {
          log(
            `source update recovery: ${recovered.recovered}${recovered.error ? ` (${recovered.error})` : ""}`,
          );
        }
        // Half-finished downloads of cancelled or failed release files older than a day do not pile up on disk.
        sourceUpdate.pruneUpdates({ root, home: updateHome(root), partsOnly: true });
      } catch (error) {
        log(`source update recovery: ${error?.message || error}`);
      }
    },
  });
  startupTasks.register({
    id: "github-reconnect",
    phase: "idle",
    timeoutMs: 1000,
    readiness: false,
    run() {
      setTimeout(() => void reconnectGithub(), 9000);
    },
  });
  startupTasks.register({
    id: "storage-measure",
    phase: "idle",
    timeoutMs: 1000,
    readiness: false,
    run() {
      const report = pendingStorageReport;
      pendingStorageReport = null;
      if (report) void storageManager.measureReport(report).catch(() => undefined);
    },
  });
  startupTasks.register({
    id: "kernel-deps",
    phase: "idle",
    timeoutMs: 1000,
    readiness: false,
    run() {
      // Only an installed app: a source checkout refreshes its packages with
      // `npm run setup:python`, which the Updates panel names after a merge.
      if (app.isPackaged) setTimeout(() => void syncKernelDepsNow(), 60_000);
    },
  });
  startupTasks.register({
    id: "update-health",
    phase: "idle",
    timeoutMs: 1000,
    readiness: false,
    run() {
      setTimeout(checkUpdateHealth, 10000);
    },
  });
  void startupTasks.runPhase("idle", { budgetMs: IDLE_PHASE_BUDGET_MS });
});

// ---- Friday Hub workbench --------------------------------------------------
// Everything the Hub inspects stays in its staged copy until the owner picks
// which capabilities to adopt. The staged copy can be listed, previewed,
// edited and tested first — the live FRIDAY tree is only touched by
// hub:extract, which backs up exactly like a full import.
const hubLab = lazyModule(() => require("./hub-lab.cjs"));

// ------------------------------------------------------- Friday Hub · dev flow
// Repo control only: inspect, validate, branch, push, pull request. Nothing
// here releases or installs — that stays with github-release/github-sync.
const devFlow = lazyModule(() => require("./dev-workflow.cjs"));

const devDir = () => buildRunner.sourceRoot(buildContext()) || getWorkspaceRoot();

/** Selected Hub repo checkout. FRIDAY herself still uses `devDir()` for source-push. */
function hubDir() {
  const target = githubSync.hubTarget(getWorkspaceRoot());
  if (target.role === "linked" && target.dir) return target.dir;
  return devDir();
}

function hubOverride() {
  return githubSync.hubTarget(getWorkspaceRoot()).cfg || {};
}

async function afterHubSelect() {
  const listed = githubSync.listConnections(getWorkspaceRoot());
  const checkout = await devFlow.ensureCheckout(getWorkspaceRoot());
  return { ...listed, checkout };
}

ipcMain.handle("dev:workspace", () => devFlow.workspace(getWorkspaceRoot(), hubDir()));
ipcMain.handle("dev:diff", (_e, file) =>
  devFlow.diff(getWorkspaceRoot(), { dir: hubDir(), file: file ? String(file) : null }),
);
ipcMain.handle("dev:validate", async (_e, payload = {}) => {
  const target = BrowserWindow.getAllWindows()[0];
  return devFlow.validate(getWorkspaceRoot(), {
    dir: hubDir(),
    steps: Array.isArray(payload.steps) ? payload.steps : null,
    onProgress: (step) => target?.webContents.send("dev:validate-progress", step),
  });
});
ipcMain.handle("dev:branch", (_e, payload = {}) =>
  devFlow.createBranch(getWorkspaceRoot(), { ...payload, dir: hubDir() }),
);
ipcMain.handle("dev:checkout-branch", (_e, payload = {}) =>
  devFlow.checkoutBranch(getWorkspaceRoot(), { ...payload, dir: hubDir() }),
);
ipcMain.handle("dev:publish", (_e, payload = {}) =>
  devFlow.publishBranch(getWorkspaceRoot(), { ...payload, dir: hubDir() }),
);
ipcMain.handle("dev:open-pr", (_e, payload = {}) =>
  devFlow.openPullRequest(getWorkspaceRoot(), payload || {}),
);
ipcMain.handle("dev:pull-requests", () => devFlow.pullRequests(getWorkspaceRoot()));
ipcMain.handle("dev:change-sets", () => ({
  ok: true,
  changeSets: devFlow.changeSets(getWorkspaceRoot()),
}));
ipcMain.handle("dev:queue-change-set", (_e, entry = {}) =>
  devFlow.queueChangeSet(getWorkspaceRoot(), entry || {}),
);
ipcMain.handle("dev:update-change-set", (_e, id, patch = {}) =>
  devFlow.updateChangeSet(getWorkspaceRoot(), String(id || ""), patch || {}),
);
ipcMain.handle("dev:remove-change-set", (_e, id) =>
  devFlow.removeChangeSet(getWorkspaceRoot(), String(id || "")),
);
ipcMain.handle("dev:list-files", () =>
  devFlow.listWorkingFiles(getWorkspaceRoot(), { dir: hubDir() }),
);
ipcMain.handle("dev:read-file", (_e, file) =>
  devFlow.readWorkingFile(getWorkspaceRoot(), { dir: hubDir(), file }),
);
ipcMain.handle("dev:write-file", (_e, payload = {}) =>
  devFlow.writeWorkingFile(getWorkspaceRoot(), { ...payload, dir: hubDir() }),
);
ipcMain.handle("dev:commit-files", (_e, payload = {}) =>
  devFlow.commitWorkingTree(getWorkspaceRoot(), { ...payload, dir: hubDir() }),
);

// Manual Revert Center — two independent safety actions. Neither depends on a
// recovery branch; neither merges, resets or force-pushes.
ipcMain.handle("dev:history", (_e, payload = {}) =>
  devFlow.history(getWorkspaceRoot(), { ...payload, dir: hubDir() }),
);
ipcMain.handle("dev:merged-prs", () => devFlow.mergedPullRequests(getWorkspaceRoot()));
ipcMain.handle("dev:commit", (_e, sha) =>
  devFlow.commitDetail(getWorkspaceRoot(), { dir: hubDir(), sha }),
);
ipcMain.handle("dev:restore-preview", (_e, sha) =>
  devFlow.restorePreview(getWorkspaceRoot(), { dir: hubDir(), sha }),
);
ipcMain.handle("dev:revert-commit", (_e, payload = {}) =>
  devFlow.revertCommit(getWorkspaceRoot(), { ...payload, dir: hubDir() }),
);
ipcMain.handle("dev:restore-commit", (_e, payload = {}) =>
  devFlow.restoreToCommit(getWorkspaceRoot(), { ...payload, dir: hubDir() }),
);

// Hub multi-repo list — separate from Settings → Updates (`github:check`).
ipcMain.handle("github:hub-connections", () => githubSync.listConnections(getWorkspaceRoot()));
ipcMain.handle("github:hub-add-connection", async (_e, payload = {}) => {
  const added = await githubSync.addConnection(getWorkspaceRoot(), payload || {});
  if (!added.ok) return added;
  const checkout = await devFlow.ensureCheckout(getWorkspaceRoot());
  return { ...added, checkout };
});
ipcMain.handle("github:hub-remove-connection", (_e, id) =>
  githubSync.removeConnection(getWorkspaceRoot(), String(id || "")),
);
ipcMain.handle("github:hub-select-connection", async (_e, id) => {
  const selected = githubSync.selectConnection(getWorkspaceRoot(), String(id || ""));
  if (!selected.ok) return selected;
  return afterHubSelect();
});
ipcMain.handle("github:hub-test-connection", (_e, id) =>
  githubSync.testHubConnection(getWorkspaceRoot(), String(id || "")),
);
ipcMain.handle("github:hub-workflows", () =>
  githubRelease.listWorkflows(getWorkspaceRoot(), hubOverride()),
);
ipcMain.handle("github:hub-dispatch-workflow", (_e, payload = {}) =>
  githubRelease.dispatchWorkflow(getWorkspaceRoot(), payload || {}, hubOverride()),
);
ipcMain.handle("github:hub-releases", () =>
  githubRelease.listReleases(getWorkspaceRoot(), hubOverride()),
);
ipcMain.handle("github:create-repo", async (_e, payload = {}) => {
  const created = await githubRelease.createRepository(getWorkspaceRoot(), payload || {});
  if (!created.ok) return created;
  const token = githubSync.readConfig(getWorkspaceRoot()).token || "";
  const added = await githubSync.addConnection(getWorkspaceRoot(), {
    repo: created.repo,
    token,
    label: created.repo,
  });
  if (!added.ok) return { ...created, connected: false, connectError: added.error };
  const checkout = await devFlow.ensureCheckout(getWorkspaceRoot());
  return { ...created, connected: true, ...added, checkout };
});
ipcMain.handle("github:package-push", (_e, payload = {}) =>
  devFlow.bootstrapFromSource(getWorkspaceRoot(), { ...payload, dir: hubDir() }),
);

const stagedDir = (scanId) => {
  const scan = importScan(String(scanId || ""));
  return scan && scan.contentRoot && fs.existsSync(scan.contentRoot) ? scan.contentRoot : null;
};

ipcMain.handle("hub:files", (_e, scanId) => {
  const dir = stagedDir(scanId);
  if (!dir) return { ok: false, error: "This import is no longer staged — bring it in again." };
  return hubLab.listStaged({ dir });
});

ipcMain.handle("hub:read", (_e, scanId, file) => {
  const dir = stagedDir(scanId);
  if (!dir) return { ok: false, error: "This import is no longer staged — bring it in again." };
  return hubLab.readStaged({ dir, file: String(file || "") });
});

ipcMain.handle("hub:write", (_e, scanId, file, content) => {
  const dir = stagedDir(scanId);
  if (!dir) return { ok: false, error: "This import is no longer staged — bring it in again." };
  const done = hubLab.writeStaged({ dir, file: String(file || ""), content });
  // An edited manifest can make it another kind of package: installing it follows what it is now.
  if (done.ok) rememberImportScan(importer.refreshScan(importScan(String(scanId))));
  return done;
});

ipcMain.handle("hub:analyze", (_e, scanId) => {
  const dir = stagedDir(scanId);
  if (!dir) return { ok: false, error: "This import is no longer staged — bring it in again." };
  return hubLab.analyze({ root: getWorkspaceRoot(), dir });
});

ipcMain.handle("hub:extract", async (_e, scanId, groups) => {
  const dir = stagedDir(scanId);
  if (!dir) return { ok: false, error: "This import is no longer staged — bring it in again." };
  const result = hubLab.extract({
    root: getWorkspaceRoot(),
    dir,
    groups: Array.isArray(groups) ? groups : [],
  });
  if (result.ok && result.applied) {
    scheduleRescan(getWorkspaceRoot(), 300);
    // Off until it passed its check, the same as an import on its own page.
    if (path.resolve(packagedCapabilityRoot()) !== path.resolve(getWorkspaceRoot()))
      result.verification = await verifyInstalledCapabilities(
        (result.capabilities || []).slice(0, 50),
      );
  }
  return result;
});

// Open the staged import as a real isolated sandbox project so it can be run,
// tested and previewed with the runtime FRIDAY already ships.
ipcMain.handle("hub:workbench", (_e, scanId, name) => {
  const dir = stagedDir(scanId);
  if (!dir) return { ok: false, error: "This import is no longer staged — bring it in again." };
  const created = sandboxLab.createProject(labRoot(), {
    name: `hub-${String(name || "import")}`,
    template: "blank",
  });
  if (!created.ok) return created;
  const imported = sandboxLab.importFolder(labRoot(), { id: created.project.id, folder: dir });
  if (!imported.ok) return imported;
  return { ok: true, project: created.project, files: imported.files };
});

// ---- Builds ----------------------------------------------------------------
// Building a new FRIDAY version needs the FRIDAY *source* project. When FRIDAY
// runs from an installed EXE the owner points at it once and it is remembered.
const buildRootFile = () => {
  const root = getWorkspaceRoot();
  return root ? path.join(root, "config", "build-root.json") : null;
};

function savedBuildRoot() {
  try {
    const file = buildRootFile();
    if (!file || !fs.existsSync(file)) return null;
    const saved = JSON.parse(fs.readFileSync(file, "utf8")).root;
    return typeof saved === "string" && fs.existsSync(saved) ? saved : null;
  } catch {
    return null;
  }
}

function rememberBuildRoot(dir) {
  try {
    const file = buildRootFile();
    if (!file) return false;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ root: dir, at: Date.now() }, null, 2));
    return true;
  } catch {
    return false;
  }
}

const buildContext = () => ({
  appPath: app.getAppPath(),
  projectRoot: savedBuildRoot() || getWorkspaceRoot(),
});

ipcMain.handle("build:start", (_e, kind, options) => {
  const opts =
    kind && typeof kind === "object"
      ? kind
      : {
          kind: String(kind || "exe"),
          ...(options && typeof options === "object" ? options : {}),
        };
  const clientId = opts.clientId ? String(opts.clientId) : "";
  const onProgress = (progress) =>
    send("build:progress", clientId ? { ...progress, clientId } : progress);
  if (String(opts.identity || "friday") === "other") {
    return importFactory.startBuild({
      kind: String(opts.kind || "zip"),
      name: opts.name,
      version: opts.version,
      sourceDir: opts.sourceDir,
      scanId: opts.scanId,
      clientId,
      workspaceRoot: getWorkspaceRoot(),
      resolveScan: importScan,
      onProgress,
    });
  }
  return buildRunner.startBuild({
    kind: String(opts.kind || kind || "exe"),
    context: buildContext(),
    onProgress,
  });
});
ipcMain.handle("build:cancel", (_e, id) => {
  const key = String(id || "");
  if (key.startsWith("factory-")) return importFactory.cancelBuild(key);
  return buildRunner.cancelBuild(key);
});
ipcMain.handle("build:active", () => [
  ...buildRunner.activeBuilds(),
  ...importFactory.activeBuilds(),
]);
ipcMain.handle("build:artifacts", () => {
  const root = buildRunner.sourceRoot(buildContext());
  const official = root ? buildRunner.artifacts(root) : [];
  const kept = importFactory.listKept(getWorkspaceRoot());
  return [...kept, ...official].sort((a, b) => (b.at || 0) - (a.at || 0));
});
ipcMain.handle("build:reveal", (_e, file) => {
  if (typeof file === "string" && fs.existsSync(file)) shell.showItemInFolder(file);
  return true;
});
ipcMain.handle("factory:inspect", (_e, dir) => importFactory.inspectSource(dir));
ipcMain.handle("factory:pick-source", async () => {
  const result = await dialog.showOpenDialog(liveWin(), {
    title: "Select a project folder to package (not FRIDAY's GitHub repo)",
    properties: ["openDirectory"],
  });
  if (result.canceled || !result.filePaths[0]) return { ok: false, cancelled: true };
  return importFactory.inspectSource(result.filePaths[0]);
});
ipcMain.handle("factory:keep", (_e, file) =>
  importFactory.keepArtifact({ workspaceRoot: getWorkspaceRoot(), file: String(file || "") }),
);
ipcMain.handle("factory:save-as", async (_e, file) => {
  const from = String(file || "");
  if (!from || !fs.existsSync(from))
    return { ok: false, error: "That artifact is no longer on disk." };
  const result = await dialog.showSaveDialog(liveWin(), {
    title: "Keep a copy of this artifact",
    defaultPath: path.basename(from),
  });
  if (result.canceled || !result.filePath) return { ok: false, cancelled: true };
  fs.copyFileSync(from, result.filePath);
  return { ok: true, path: result.filePath };
});
ipcMain.handle("factory:install-exe", async (_e, file) => {
  const verdict = importFactory.installArtifact(String(file || ""));
  if (!verdict.ok) return verdict;
  const err = await shell.openPath(verdict.file);
  if (err) return { ok: false, error: err };
  return { ok: true, file: verdict.file };
});
ipcMain.handle("factory:list-kept", () => importFactory.listKept(getWorkspaceRoot()));
// Where builds will run from, and whether that folder really is buildable.
ipcMain.handle("build:root", () => {
  const root = buildRunner.sourceRoot(buildContext());
  return {
    ok: Boolean(root),
    root,
    saved: savedBuildRoot(),
    ...(root ? buildRunner.preflight(root) : {}),
  };
});
ipcMain.handle("build:pick-root", async () => {
  const result = await dialog.showOpenDialog(liveWin(), {
    title: "Select your FRIDAY source project folder",
    properties: ["openDirectory"],
  });
  if (result.canceled || !result.filePaths[0]) return { ok: false, cancelled: true };
  const picked = result.filePaths[0];
  const root = buildRunner.sourceRoot({ projectRoot: picked });
  if (!root) {
    return {
      ok: false,
      error:
        "That folder is not a FRIDAY source project (package.json + scripts\\build-windows.cmd were not found).",
    };
  }
  rememberBuildRoot(root);
  return { ok: true, root, ...buildRunner.preflight(root) };
});

// ---- Self-maintenance ------------------------------------------------------
// FRIDAY watches her own project, works out the impact of every change,
// verifies it in a sandbox and only then adopts it — with a rollback ready.

/** The real post-change health probe: kernel reachable + workspace intact. */
async function selfHealthCheck() {
  const details = [];
  const kernelOk = await waitForKernel(8000);
  details.push(kernelOk ? "kernel responding" : "kernel not responding");
  const root = getWorkspaceRoot();
  const workspace = root ? verifyWorkspace(root) : null;
  const workspaceOk = workspace ? workspace.ok !== false : false;
  details.push(workspaceOk ? "workspace layout intact" : "workspace layout incomplete");
  const windowOk = Boolean(win && !win.isDestroyed());
  details.push(windowOk ? "window alive" : "window lost");
  return { ok: kernelOk && workspaceOk && windowOk, detail: details.join(" · ") };
}

/**
 * What the fine-tune service reads from the OWNER's stored settings and the running Core (never from a page payload):
 * the opt-in, the accepted data classes, `brain.learn.trainer`, the providers the owner allowed to train on (none
 * unless he listed them), the base model hash, and the evaluator that runs scripts/brain-selftest.cjs against the
 * running FRIDAY Runtime LLM (a candidate adapter goes through a short-lived second server; see finetune.cjs).
 */
function coreBaseSha256() {
  try {
    const runtime = require("./llama-runtime.cjs");
    const root = paths.root() || paths.base();
    const plan = runtime.corePlan(root);
    if (!plan.ok) return null;
    const planned = require("./friday-core.cjs").planAssets(root, plan.variant);
    const model = planned.ok ? planned.assets.find((a) => a.kind === "model" && a.present) : null;
    return model ? model.sha256 : null;
  } catch {
    return null;
  }
}

function finetuneOwnerWiring() {
  const list = (value) =>
    String(value || "")
      .split(",")
      .map((v) => v.trim())
      .filter(Boolean);
  const runtime = () => require("./llama-runtime.cjs");
  const evaluator = finetune.createEvaluator({
    // Packaged: resources/scripts (a real folder, child_process cannot run a file inside app.asar); checkout: scripts/.
    script: require("./resource-paths.cjs").resolveResourceFile("scripts/brain-selftest.cjs") || "",
    endpoint: () => modelsApi.coreEndpoint(),
    coreHasAdapters: () => runtime().loraStatus().loaded.length > 0,
    launch: (adapterFile) =>
      finetune.startCandidateServer({
        runtime: runtime(),
        root: paths.root() || paths.base(),
        adapterFile,
        track: (kind, child, bin) => appLifecycle.trackOwned(kind, child, bin),
      }),
    writeRecord: (record) => finetune.writeSelftestRecord(record),
  });
  return {
    adaptersEnabled: () => ownerPrefToggle("brainLearnAdapters", false) === true,
    classesAccepted: () => list(ownerPrefField("brainLearnClasses", "")),
    trainerSetting: () => ownerPrefField("brainLearnTrainer", "") || undefined,
    providerTerms: () =>
      Object.fromEntries(
        list(ownerPrefField("brainLearnTermsAllowed", "")).map((p) => [p, { mayTrain: true }]),
      ),
    baseSha256: coreBaseSha256,
    evaluate: evaluator.evaluate,
    extract: evaluator.extract,
    evalDone: evaluator.release,
  };
}

/** The night schedule: looked at from the governor's own window (no new timer), at most every 15 minutes. */
function learnScheduleTick() {
  try {
    // Off (as it ships) costs nothing: the training engine is not even loaded. A talk is no time to look either.
    if (!governor || voiceTurn.open() || ownerPrefToggle("brainLearnAdapters", false) !== true)
      return;
    const status = governor.status();
    const hour = (value, fallback) => {
      const n = Number(String(value || "").split(":")[0]);
      return Number.isInteger(n) && n >= 0 && n <= 23 ? n : fallback;
    };
    const { dial, halted } = ownerAutonomyState();
    readyFinetune().scheduleTick({
      now: new Date(),
      enabled: true,
      onAc: status.power?.stress === "none",
      chatOrVoiceLease: status.leases.some((l) => l.priority === "voice" || l.priority === "chat"),
      governorOk: status.level === "ok" && !status.lag?.paused && (status.holds || []).length === 0,
      quietHours: {
        startHour: hour(ownerPrefField("quietStart", "22:00"), 22),
        endHour: hour(ownerPrefField("quietEnd", "07:00"), 7),
      },
      halted: halted === true,
      autonomy: dial,
    });
  } catch (error) {
    log(`learn schedule: ${String(error?.message || error)}`);
  }
}

let startFinetune = null;
/** The training engine, wired once before its first use. */
function readyFinetune() {
  const start = startFinetune;
  startFinetune = null;
  start?.();
  return finetune;
}

function initSelfMaintenance(root) {
  if (!root) return;
  // Local LoRA/QLoRA training lives beside self-maintenance: same workspace
  // root, same logging, and it never runs without the owner's approval. Nothing needs it at a start, so it loads on a
  // calm PC, or with the first call of its page.
  startFinetune = () =>
    finetune.init({
      send,
      log,
      // A training run takes a background lease from the resource governor and gives it back when it ends.
      governor,
      projectRoot: app.isPackaged ? null : path.join(__dirname, ".."),
      // The one privacy classifier (kernel/privacy.py): rows the kernel cannot classify never train.
      classify: (text) => kernelRequest("privacy.classify", { text: String(text || "") }),
      ...finetuneOwnerWiring(),
    });
  void whenIdleAfterStart()
    .then(readyFinetune)
    .catch((error) => log(`training was not prepared: ${error?.message || error}`));
  selfMaintenance.init({
    root,
    send,
    log,
    health: selfHealthCheck,
    buildContext,
  });
  queueSelfIndex(root);
}

// The index and the offline-change check are not needed for the first paint: they are one scheduler task of the
// "self-index" cost class, which every tier holds until FRIDAY is ready and then starts on a calm PC. The work itself
// happens in the scan worker, never on this thread. A folder switched after the start has nothing to wait for.
let selfIndexRoot = null;
let selfIndexQueued = false;
function startSelfIndex(root) {
  // Starts the build and returns at once; the finished index is pushed on the "self:index" event.
  selfMaintenance.requestIndex({ root });
  lookAtFolder(root);
  // Offline edits surface as soon as the index is ready.
  selfMaintenance
    .ensureIndex({ root })
    .then(() => selfMaintenance.detectOfflineChanges(root))
    .then((changes) => (changes?.length ? selfMaintenance.assessBatch(changes) : null))
    .catch((error) => log(`self-maintenance index failed: ${error.message}`));
}
function queueSelfIndex(root) {
  if (!readinessTrace.backgroundWorkAllowed()) return;
  if (fridayReadyFlag) {
    startSelfIndex(root);
    return;
  }
  // A folder chosen again before the task started is the one indexed; one task is enough.
  selfIndexRoot = root;
  if (selfIndexQueued) return;
  selfIndexQueued = true;
  scheduler.define({
    id: "self-index",
    label: "Indexing FRIDAY's own source",
    cost: "self-index",
    run: () => {
      selfIndexQueued = false;
      startSelfIndex(selfIndexRoot);
    },
  });
}

ipcMain.handle("self:state", () => selfMaintenance.snapshot());
// Answers in milliseconds: the summary, or `building: true` with empty totals while the index is built in the
// background. The finished index arrives on the "self:index" event.
ipcMain.handle("self:index", (_e, rebuild) =>
  selfMaintenance.requestIndex({ root: getWorkspaceRoot(), rebuild: Boolean(rebuild) }),
);
ipcMain.handle("self:scan", async () => {
  const changes = await selfMaintenance.detectOfflineChanges(getWorkspaceRoot());
  const assessment = changes.length ? await selfMaintenance.assessBatch(changes) : null;
  return { changes: changes.length, assessment };
});
ipcMain.handle("self:apply", (_e, payload) =>
  selfMaintenance.apply({
    id: String(payload?.id || ""),
    mode: payload?.mode === "auto" ? "auto" : "manual",
    onProgress: (progress) => send("self:progress", progress),
  }),
);
ipcMain.handle("self:rollback", (_e, backup) => selfMaintenance.rollback({ backup }));
// Verify-only: the same sandbox checks as an apply, with nothing written, so a
// self-improvement candidate can be compared against the current baseline
// BEFORE the owner is asked to approve it.
ipcMain.handle("self:verify", (_e, payload) =>
  selfMaintenance.verifyOnly({ areas: Array.isArray(payload?.areas) ? payload.areas : [] }),
);
ipcMain.handle("self:health", () => selfHealthCheck());

// ---------------------------------------------------------------- fine-tuning
// Entirely local: FRIDAY's own verified experience data trains a LoRA/QLoRA
// adapter on this PC. `finetune:start` is only ever reached after the renderer
// has taken the owner through the governance approval gate.
// A changed adapter is applied to the running Core with POST /lora-adapters, so no restart is needed. A failure
// never reaches the owner's click: the Brain status shows the reason.
async function switchAdaptersLive() {
  try {
    if (modelsApi.coreEndpoint())
      await require("./llama-runtime.cjs").refreshAdapters(paths.root() || paths.base());
  } catch (e) {
    log(`adapters: ${e?.message || e}`);
  }
}
ipcMain.handle("finetune:state", () => readyFinetune().snapshot());
ipcMain.handle("finetune:probe", () => readyFinetune().probe());
ipcMain.handle("finetune:start", (_e, payload) => readyFinetune().start(payload || {}));
ipcMain.handle("finetune:startEmbed", (_e, payload) => readyFinetune().startEmbed(payload || {}));
ipcMain.handle("finetune:cancel", () => readyFinetune().cancel());
ipcMain.handle("finetune:adapters", () => readyFinetune().listAdapters());
ipcMain.handle("finetune:activate", async (_e, id) => {
  const result = readyFinetune().activate(id ? String(id) : null);
  if (result.ok) await switchAdaptersLive();
  return result;
});
ipcMain.handle("finetune:remove", async (_e, id) => {
  const result = readyFinetune().remove(String(id || ""));
  await switchAdaptersLive();
  return result;
});

// Read-only access to FRIDAY's own project source, so self-diagnosis and an
// approved fix can be based on the real file instead of a guess. There is no
// matching write channel on purpose: source writes stay behind self:apply and
// the governance approval gate.
ipcMain.handle("self:read-source", (_e, relative) =>
  sourceAccess.readSource(getWorkspaceRoot(), relative),
);
// Reminders an agent tool wrote to the workspace file, handed once to the personal desk that fires them.
ipcMain.handle("reminders:pull", () => reminderStore.pull(getWorkspaceRoot()));
// A reminder the owner finished or moved on the to-do list is finished or moved here too.
ipcMain.handle("reminders:settle", (e, id, change) =>
  fromMainWindow(e)
    ? reminderStore.settle(
        getWorkspaceRoot(),
        id,
        change && typeof change === "object" ? change : {},
      )
    : { ok: false, error: "Only FRIDAY's own window may do that." },
);
ipcMain.handle("self:list-source", (_e, relative) =>
  sourceAccess.listSources(getWorkspaceRoot(), relative || ""),
);
ipcMain.handle("self:search-source", (_e, query, options) =>
  sourceAccess.searchSource(getWorkspaceRoot(), query, options || {}),
);

// ---- Connectivity graph -----------------------------------------------------
// One derived answer to "is every feature still wired to FRIDAY?": IPC channels
// ↔ preload bridge, kernel bridge methods ↔ callers, routes ↔ navigation and
// capability trees ↔ discovery. Recomputed whenever the project changes, so a
// feature added later shows up without anyone maintaining a list.
ipcMain.handle("connectivity:graph", () =>
  connectivityGraph.connectivityAsync(
    projectPaths.resolveProjectRoot({ appPath: app.getAppPath() }),
  ),
);
ipcMain.handle("connectivity:refresh", async () => {
  const graph = await connectivityGraph.connectivityAsync(
    projectPaths.resolveProjectRoot({ appPath: app.getAppPath() }),
    { refresh: true },
  );
  send("connectivity:changed", { at: graph.at, ok: graph.ok, summary: graph.summary });
  return graph;
});

// ---- FRIDAY's own browser ---------------------------------------------------
// Search, read, download and screenshot the web from the main process, so the
// renderer never fights CORS and every visit is logged in one place.
ipcMain.handle("browser:search", (_e, query, limit) =>
  fridayBrowser.search(query, { limit: Number(limit) || 8 }),
);
ipcMain.handle("browser:open", (_e, url, options) => fridayBrowser.open(url, options || {}));
ipcMain.handle("browser:download", (_e, url, name) =>
  fridayBrowser.download(url, { root: getWorkspaceRoot(), name: name || null }),
);
ipcMain.handle("browser:screenshot", (_e, url) => fridayBrowser.screenshot(url));
ipcMain.handle("browser:history", (_e, limit) => fridayBrowser.recent(Number(limit) || 40));
ipcMain.handle("browser:interact", (_e, payload) => fridayBrowser.interact(payload || {}));
ipcMain.handle("documents:extract", (_e, payload) => {
  const documents = require("./document-extract.cjs");
  return documents.extractAsync(payload || {});
});
ipcMain.handle("library:list", () => fridayLibrary.list());
// A PDF may wait on OCR for up to a minute, an archive may hold PDFs and a large sheet takes seconds: ingestAsync reads
// those in a worker thread first, so the main process never waits on them.
ipcMain.handle("library:ingest", (_e, payload) => fridayLibrary.ingestAsync(payload || {}));
ipcMain.handle("library:get", (_e, id) => fridayLibrary.get(id));
ipcMain.handle("library:delete", (_e, id) => fridayLibrary.remove(id));
ipcMain.handle("library:reveal", (_e, id) => fridayLibrary.reveal(id));
ipcMain.handle("library:zip", (_e, ids) => fridayLibrary.zipSelected(ids || []));
ipcMain.handle("library:scan", () => fridayLibrary.scan());
ipcMain.handle("library:write", (_e, payload) => fridayLibrary.writeText(payload || {}));
ipcMain.handle("library:pin", (_e, payload) =>
  fridayLibrary.pin(payload?.id, Boolean(payload?.pinned)),
);
ipcMain.handle("library:patch", (_e, payload) => fridayLibrary.patch(payload?.id, payload || {}));
// Collections of the Library: named sets given to a chat, an agent, a skill, a workflow or a project.
const fridayCollections = loadNamed("library-collections", () =>
  require("./library-collections.cjs").collections({
    root: getWorkspaceRoot,
    halted: () => ownerAutonomyState().halted === true,
  }),
);
const COLLECTION_FILES = [{ name: "FRIDAY collections", extensions: ["json"] }];
ipcMain.handle("collections:list", () => fridayCollections.list());
ipcMain.handle("collections:change", (_e, op, input) =>
  fridayCollections.change(String(op || ""), input || {}),
);
ipcMain.handle("collections:refresh", (_e, options) => fridayCollections.refresh(options || {}));
ipcMain.handle("collections:search", (_e, question, options) =>
  fridayCollections.search(String(question || "").slice(0, 4000), options || {}),
);
ipcMain.handle("collections:suggest", (_e, options) => fridayCollections.suggest(options || {}));
ipcMain.handle("collections:pick", async (_e, what) => {
  const folder = what === "folder";
  const picked = await dialog.showOpenDialog(liveWin(), {
    title: folder ? "Choose a folder for this collection" : "Choose files for this collection",
    properties: folder ? ["openDirectory"] : ["openFile", "multiSelections"],
    defaultPath: app.getPath("documents"),
  });
  return picked.canceled ? [] : picked.filePaths;
});
ipcMain.handle("collections:open", async (_e, ref) => fridayCollections.open(ref, shell));
ipcMain.handle("collections:save-file", async (e, ids) => {
  if (!fromMainWindow(e))
    return { ok: false, error: "Only the Library page can save collections." };
  const { data } = fridayCollections.exportAll({ ids: Array.isArray(ids) ? ids : [] });
  if (!data.items.length) return { ok: false, error: "There is no collection of yours to save." };
  const picked = await dialog.showSaveDialog(liveWin(), {
    title: "Save collections",
    defaultPath: path.join(app.getPath("documents"), "friday-collections.json"),
    filters: COLLECTION_FILES,
  });
  if (picked.canceled || !picked.filePath) return { ok: false, error: "cancelled" };
  try {
    require("./safe-write.cjs").writeFileSafe(
      picked.filePath,
      `${JSON.stringify(data, null, 2)}\n`,
    );
    return { ok: true, path: picked.filePath, count: data.items.length };
  } catch (error) {
    return { ok: false, error: String(error?.message || error) };
  }
});
ipcMain.handle("collections:load-file", async (e) => {
  if (!fromMainWindow(e))
    return { ok: false, error: "Only the Library page can load collections." };
  const picked = await dialog.showOpenDialog(liveWin(), {
    title: "Load collections",
    properties: ["openFile"],
    filters: COLLECTION_FILES,
  });
  if (picked.canceled || !picked.filePaths?.[0]) return { ok: false, error: "cancelled" };
  try {
    if (fs.statSync(picked.filePaths[0]).size > 8 * 1024 * 1024)
      return { ok: false, error: "That file is too big to be a list of collections." };
    // A file can come from anybody: its sets come in, and the owner gives them to a chat or an agent himself.
    return await fridayCollections.importAll(
      JSON.parse(fs.readFileSync(picked.filePaths[0], "utf8")),
      { given: false },
    );
  } catch {
    return { ok: false, error: "That file could not be read as a list of collections." };
  }
});
/** The sets as plain data, for the one backup file of Settings, and back from it. */
ipcMain.handle("collections:export", () => fridayCollections.exportAll().data);
ipcMain.handle("collections:import", (_e, data) => fridayCollections.importAll(data));
ipcMain.handle("projects:pick-folder", async () => {
  const result = await dialog.showOpenDialog(liveWin(), {
    title: "Select a project folder (does not change Folders / FRIDAY_ROOT)",
    properties: ["openDirectory", "createDirectory"],
    defaultPath: getWorkspaceRoot() || app.getPath("home"),
  });
  if (result.canceled || !result.filePaths[0]) return null;
  return result.filePaths[0];
});
ipcMain.handle("projects:list", () => fridayProjects.list());
ipcMain.handle("projects:save", (_e, payload) => fridayProjects.save(payload || {}));
ipcMain.handle("projects:get", (_e, id) => fridayProjects.get(id));
ipcMain.handle("projects:set-active", async (_e, id) => {
  const done = await fridayProjects.setActive(id ?? null);
  if (id && done?.ok !== false)
    plugins.emitEvent("on-project-switch", {
      id: String(id),
      name: String(done?.items?.find?.((item) => item.id === String(id))?.name || ""),
      at: Date.now(),
    });
  return done;
});
ipcMain.handle("projects:duplicate", (_e, id) => fridayProjects.duplicate(id));
ipcMain.handle("projects:archive", (_e, payload) =>
  fridayProjects.archive(payload?.id, Boolean(payload?.archived)),
);
ipcMain.handle("projects:delete", (_e, id) => fridayProjects.discard(id));
ipcMain.handle("projects:reveal", (_e, id) => fridayProjects.reveal(id));
ipcMain.handle("projects:write-file", (_e, payload) =>
  fridayProjects.writeFileInProject(payload || {}),
);
ipcMain.handle("projects:list-files", (_e, id) => fridayProjects.listFiles(id));
ipcMain.handle("projects:read-file", (_e, payload) =>
  fridayProjects.readFileInProject(payload || {}),
);

// ---- Screen awareness (permission-gated, real desktopCapturer) --------------
ipcMain.handle("screen:state", () => screenVision.getState());
ipcMain.handle("screen:set-state", (_e, patch) => screenVision.setState(patch || {}));
ipcMain.handle("screen:sources", () => screenVision.sources());
ipcMain.handle("screen:capture", (_e, options) => screenVision.capture(options || {}));
ipcMain.handle("diagram:ocr", (_e, dataUrl) => diagramOcr.recognizeDataUrl(dataUrl));
ipcMain.handle("camera:state", () => camera.getState());
ipcMain.handle("camera:set-state", (_e, patch) => camera.setState(patch || {}));
ipcMain.handle("camera:capture", (_e, options) => camera.capture(options || {}));
ipcMain.handle("camera:ingest", (_e, payload) => camera.ingest(payload || {}));
ipcMain.handle("camera:clip", (_e, options) => camera.clip(options || {}));

// ---- FRIDAY Browser (live Chromium tabs, same session as above) -------------
ipcMain.handle("browser:settings-get", () => liveBrowser.getSettings());
ipcMain.handle("browser:settings-set", (_e, patch) => liveBrowser.setSettings(patch || {}));
ipcMain.handle("browser:visits", (_e, limit) => liveBrowser.getHistory(Number(limit) || 200));
ipcMain.handle("browser:visit-add", (_e, entry) => liveBrowser.addHistory(entry || {}));
ipcMain.handle("browser:visits-clear", () => liveBrowser.clearHistory());
ipcMain.handle("browser:bookmarks", () => liveBrowser.getBookmarks());
ipcMain.handle("browser:bookmark-add", (_e, entry) => liveBrowser.addBookmark(entry || {}));
ipcMain.handle("browser:bookmark-remove", (_e, url) =>
  liveBrowser.removeBookmark(String(url || "")),
);
ipcMain.handle("browser:tabs-get", () => liveBrowser.getTabs());
ipcMain.handle("browser:tabs-set", (_e, state) => liveBrowser.setTabs(state || {}));
ipcMain.handle("browser:live-publish", (_e, state) => liveBrowser.publishLive(state || {}));
ipcMain.handle("browser:live-get", () => liveBrowser.getLive());
ipcMain.handle("browser:live-command", (_e, payload) => liveBrowser.command(payload || {}));
ipcMain.handle("browser:command-result", (_e, id, result) =>
  liveBrowser.resolveCommand(id, result),
);
ipcMain.handle("browser:downloads", () => liveBrowser.listDownloads());
ipcMain.handle("browser:downloads-clear", () => liveBrowser.clearDownloads());
ipcMain.handle("browser:clear-data", (_e, kinds) => liveBrowser.clearData(kinds));
ipcMain.handle("browser:cookie-count", () => liveBrowser.cookieCount());
ipcMain.handle("browser:clear-origin-cookies", (_e, url) => liveBrowser.clearOriginCookies(url));
ipcMain.handle("browser:active-guest", (_e, id) => liveBrowser.setActiveGuest(id));
ipcMain.handle("browser:reveal-download", (_e, file) => {
  try {
    shell.showItemInFolder(String(file || ""));
    return { ok: true };
  } catch (error) {
    return { ok: false, error: String(error?.message || error) };
  }
});
ipcMain.handle("browser:open-external", (_e, url) => {
  const target = String(url || "");
  // A Windows Settings page opens only when it is one of the pages in the permission guide's catalog.
  const settingsPage = require("./permission-guide.cjs").isAllowedPage(target);
  if (!settingsPage && !/^https?:\/\//i.test(target))
    return { ok: false, error: "Only http(s) URLs can be opened." };
  void shell.openExternal(target);
  return { ok: true };
});

// ---- Capability discovery (manifest-driven auto-registration) --------------
// extraResources (skills/tools/agents/modules/plugins/workflows) land in
// process.resourcesPath next to app.asar — not inside app.getAppPath().
const packagedCapabilityRoot = () =>
  app.isPackaged && process.resourcesPath ? process.resourcesPath : app.getAppPath();
const capabilityRoots = () => ({
  appRoot: packagedCapabilityRoot(),
  workspaceRoot: getWorkspaceRoot(),
});
let stopCapabilityWatch = null;

// Boot: data migrations first, then the built-ins sync. A throwing step is logged and the next one still runs.
const builtinsBoot = { last: null };
async function runDataBootSteps(root, state = builtinsBoot) {
  const migrationsAt = Date.now();
  try {
    const migrated = dataMigrations.run(root, productVersion());
    bootMigration = migrated;
    if (migrated.applied.length) log(`data migrations applied: ${migrated.applied.join(", ")}`);
    if (migrated.waiting)
      log(
        `data migrations wait for the next start (a file is in use or the disk is full): ${migrated.waiting.join(", ")}`,
        "warn",
      );
    if (migrated.error) log(`data migrations: ${migrated.error}`, "warn");
    bootMigrationError = migrated.error ? String(migrated.error) : null;
  } catch (error) {
    log(`data migrations skipped: ${error?.message || error}`, "warn");
    bootMigrationError = String(error?.message || error);
  }
  try {
    // Private copies an older FRIDAY made of what ships go to the backup, before anything reads the workspace.
    const tidied = capabilityIndex.migrateWorkspace({
      appRoot: packagedCapabilityRoot(),
      workspaceRoot: root,
    });
    if (tidied.moved.length)
      log(`old copies of built-ins moved to backup: ${tidied.moved.join(", ")}`);
    for (const row of tidied.problems) log(`old copy ${row.id} was left: ${row.error}`, "warn");
    // And the empty workflows and agents its starter kit wrote and switched on.
    const seeds = require("./workflow-seeds.cjs").retireSeeds(root, (id) =>
      capabilityIndex.editState(root, (record) => {
        // An "on" was the starter kit's own; an "off" is his word, and the shipped one that took over reads it.
        if (record[id] !== true) return false;
        delete record[id];
        return true;
      }),
    );
    if (seeds.moved.length) log(`empty starter items moved to backup: ${seeds.moved.join(", ")}`);
    // Stop everything also refuses what has not started yet, of every kind that runs in the sandbox.
    toolLifecycle.setHalted(
      () => Boolean(governor?.status?.().halted) || ownerAutonomyState().halted === true,
    );
  } catch (error) {
    log(`old copies of built-ins were not tidied: ${error?.message || error}`, "warn");
  }
  const syncAt = Date.now();
  try {
    // The listing the sync needs is built in short slices first, so a large tree never holds the window's thread.
    state.last = await builtinsSync.runAsync({
      appRoot: packagedCapabilityRoot(),
      workspaceRoot: root,
    });
    if (state.last.skipped) log(`built-ins sync skipped: ${state.last.skipped}`);
  } catch (error) {
    log(`built-ins sync skipped: ${error?.message || error}`, "warn");
  }
  log(
    `data steps: migrations ${syncAt - migrationsAt} ms, built-ins sync ${Date.now() - syncAt} ms`,
  );
}

// After an update the downloaded models are size-checked once per app version. The result feeds the Doctor row.
const modelCheckState = { last: null, settled: false, running: false };
async function runPostUpdateModelCheck(state = modelCheckState) {
  const root = getWorkspaceRoot();
  if (!root || state.settled || state.running) return null;
  state.running = true;
  try {
    const outcome = await installInventory.postUpdateCheck(root, { version: productVersion() });
    if (outcome?.ran) state.last = outcome.result;
    // Without inventory.json nothing is recorded, so the check asks again after the first inventory write.
    if (!outcome?.ran || outcome.persisted) state.settled = true;
    return outcome;
  } catch (error) {
    log(`post-update model check skipped: ${error?.message || error}`, "warn");
    return null;
  } finally {
    state.running = false;
  }
}

/** Doctor row for the models after an update: this session's check, else the one saved in inventory.json. */
function modelCheckDoctorRow(state = modelCheckState) {
  let result = state.last;
  if (!result) {
    const saved = installInventory.readInventory(getWorkspaceRoot())?.modelCheck;
    if (!saved) return null;
    result = {
      ok: saved.ok === true,
      hashed: saved.hashed === true,
      checked: saved.checked,
      bad: (saved.bad || []).map((id) => ({ id, detail: "flagged at the last check" })),
      errors: [],
    };
  }
  const row = installInventory.modelCheckRow(result);
  return { ...row, group: "Storage", status: row.ok ? "Ready" : "Warning", fixable: false };
}

/**
 * Rebuild the root's own indexes from what is really on disk: registry.json
 * (validated components), integrity.json (structure + digests) and boot.json
 * (this boot's outcome). Runs off the first paint; a failure is logged, never
 * fatal — FRIDAY still starts with a stale registry.
 */
async function rebuildRootIndexes(root, { ms = 0 } = {}) {
  if (!root) return null;
  const version = productVersion();
  // One time budget for the whole rebuild: each step hands the thread back to the window when it has used its slice.
  const slicer = require("./slice.cjs").createSlicer();
  try {
    await rootRegistry.ensureRootDescriptorsAsync(root, { version });
    const scan = await capabilityIndex.listAsync(
      { appRoot: packagedCapabilityRoot(), workspaceRoot: root },
      { slicer },
    );
    const registry = await rootRegistry.rebuildRegistryAsync(root, scan, { version, slicer });
    const integrity = await rootRegistry.writeIntegrityAsync(root, paths.madeFolders(), {
      version,
    });
    await rootRegistry.writeBootRecordAsync(root, {
      version,
      ms,
      ok: integrity?.ok !== false && registry.totals.invalid === 0,
      components: registry.totals.components,
      invalid: registry.totals.invalid,
      notes: integrity?.folders?.missing?.length
        ? [`missing folders: ${integrity.folders.missing.join(", ")}`]
        : [],
    });
    recordInventory(toolchain.lastDetected());
    return { registry, integrity };
  } catch (error) {
    log(`root registry rebuild failed: ${error?.message || error}`);
    return null;
  }
}
ipcMain.handle("root:registry", () => rebuildRootIndexes(getWorkspaceRoot()));

// Sliced (electron/capabilities.cjs listAsync): a large tree is scanned or validated in short steps, so the window keeps
// its answers while the list is built, and calls made while one runs share it.
const listCapabilitiesWithRuns = async () => {
  const roots = capabilityRoots();
  // What the pages read beside the list itself: how often each item ran, when, and how it went (the one run log).
  return capabilityIndex.withRuns(await capabilityIndex.listAsync(roots), roots.workspaceRoot);
};
const capabilityFeed = require("./capability-feed.cjs").createCapabilityFeed({
  read: listCapabilitiesWithRuns,
});
// `{since}` asks for the cards that changed after that revision; without a question the whole list travels.
ipcMain.handle("capabilities:list", (_e, ask) =>
  ask && typeof ask === "object" ? capabilityFeed.list(ask.since) : listCapabilitiesWithRuns(),
);
// The full items of some cards, one short answer at a time.
ipcMain.handle("capabilities:detail", (_e, ids) => capabilityFeed.detail(ids));
ipcMain.handle("capabilities:reset-builtin", (_e, id) => {
  const result = capabilityIndex.resetBuiltin(capabilityRoots(), String(id || ""));
  if (result.ok) send("capabilities:changed", { reset: result.id });
  return result;
});
/** What turning one capability on or off also does outside the index: plugins and modules tell their own runtimes. */
async function applyCapabilityToggle(key, enabled) {
  if (key.startsWith("plugins/")) {
    plugins.setEnabled(capabilityRoots(), key, enabled);
  }
  if (key.startsWith("modules/")) {
    try {
      await fridayModules.setEnabled(capabilityRoots(), key, enabled, {
        kernelToggle: (name, on) => kernelRequest("module.toggle", { name, enabled: on }, 8000),
      });
    } catch (error) {
      log(`module.toggle after Enable failed: ${error?.message || error}`);
    }
  }
}

ipcMain.handle("capabilities:set-enabled", async (_e, id, enabled) => {
  // An old id is the item that took it over: the question, the switch and the notice are about that one.
  const key = capabilityIndex.currentId(capabilityRoots(), String(id || ""));
  if (enabled && key.startsWith("plugins/")) {
    const allowed = await confirmPluginGrant(key);
    if (!allowed.ok) return { id: key, enabled: false, ...allowed };
  }
  const result = capabilityIndex.setEnabled(capabilityRoots(), key, enabled);
  if (result.ok) {
    await applyCapabilityToggle(key, enabled);
    // Every page and the brain re-read from the one store; the kernel's tool switches follow.
    send("capabilities:changed", { id: key, enabled: Boolean(enabled) });
    scheduleKernelToolSync();
  }
  return result;
});

/** At most this many switches in one bulk change (the Tools page's "Select all shown" stays far below it). */
const BULK_ENABLE_LIMIT = 2000;

/**
 * Many switches in one write (`capabilities.setEnabledMany`), one `capabilities:changed` broadcast and one kernel sync.
 * `explicit` (turning on an action whose default is off) is honoured only from FRIDAY's own window, where it follows the
 * owner's confirmation in the per-action switch.
 */
ipcMain.handle("capabilities:set-enabled-many", async (e, changes) => {
  if (!Array.isArray(changes))
    return { ok: false, error: "Expected a list of changes.", applied: [], refused: [] };
  if (changes.length > BULK_ENABLE_LIMIT)
    return {
      ok: false,
      error: `At most ${BULK_ENABLE_LIMIT} changes at once.`,
      applied: [],
      refused: [],
    };
  const trusted = fromMainWindow(e);
  const list = changes
    .filter((change) => change && typeof change === "object" && typeof change.id === "string")
    .map((change) => {
      // `enabled: null` or `reset: true` removes the switch (a toolkit's reset clears its action switches too), so
      // the item follows its defaults again: the safe direction, open to any caller.
      const reset = change.reset === true || change.enabled === null;
      const entry = {
        id: capabilityIndex.currentId(capabilityRoots(), change.id),
        enabled: reset ? null : change.enabled === true,
      };
      if (change.reset === true) entry.reset = true;
      if (!reset && trusted && change.explicit === true) entry.explicit = true;
      return entry;
    });
  if (typeof capabilityIndex.setEnabledMany !== "function")
    return {
      ok: false,
      error: "Bulk changes are not available in this build.",
      applied: [],
      refused: [],
    };
  // The switch of one plugin asks what the plugin wants, as its own channel does. A bulk switch does not ask: such a plugin
  // stays silent until the owner allows it on its page.
  // Several old ids of one plugin are that one plugin.
  const only = list.at(-1);
  if (
    new Set(list.map((change) => change.id)).size === 1 &&
    only.enabled === true &&
    only.id.startsWith("plugins/")
  ) {
    const allowed = await confirmPluginGrant(only.id);
    if (!allowed.ok) return { ...allowed, applied: [], refused: [] };
  }
  return switchMany(list);
});

/** Many switches in one write, then what follows each of them, one notice and one kernel sync. */
async function switchMany(list) {
  const result = capabilityIndex.setEnabledMany(capabilityRoots(), list);
  const applied = Array.isArray(result?.applied) ? result.applied : [];
  const resets = [];
  for (const done of applied) {
    const key = String(typeof done === "string" ? done : done?.id || "");
    if (!key.startsWith("plugins/") && !key.startsWith("modules/")) continue;
    const said =
      typeof done === "object" && done && typeof done.enabled === "boolean"
        ? done.enabled
        : list.find((change) => change.id === key)?.enabled;
    if (typeof said === "boolean") {
      await applyCapabilityToggle(key, said);
      continue;
    }
    // Back to how it ships, on or off: the plugin and module runtimes follow that, and they write a switch of their own.
    await applyCapabilityToggle(
      key,
      capabilityIndex.getById(capabilityRoots(), key)?.enabled === true,
    );
    resets.push({ id: key, enabled: null });
  }
  if (resets.length) capabilityIndex.setEnabledMany(capabilityRoots(), resets);
  if (applied.length > 0) {
    send("capabilities:changed", { bulk: applied.length });
    scheduleKernelToolSync();
  }
  return result;
}

// ---- Prompts and packs: the owner's prompt library, and sets of capabilities behind one switch ----
const promptLibrary = loadNamed("prompt-library", () =>
  require("./prompt-library.cjs").createPromptLibrary({
    root: getWorkspaceRoot,
    appRoot: () => capabilityRoots().appRoot,
    clipboard: () => require("electron").clipboard,
    changed: () => send("prompts:changed", { at: Date.now() }),
  }),
);
ipcMain.handle("prompts:list", (e) =>
  fromMainWindow(e) ? promptLibrary.list() : { ok: false, error: ONLY_TOOLS_PAGE },
);
ipcMain.handle("prompts:run", (e, op, input) =>
  fromMainWindow(e)
    ? promptLibrary.run(String(op || ""), input && typeof input === "object" ? input : {})
    : { ok: false, error: ONLY_TOOLS_PAGE },
);
const capabilityPacks = loadNamed("capability-packs", () =>
  require("./capability-packs.cjs").createPacks({
    root: getWorkspaceRoot,
    halted: () => ownerAutonomyState().halted === true,
    items: () => capabilityIndex.list(capabilityRoots()).items,
    record: () => capabilityIndex.readStateFile(getWorkspaceRoot()).value,
    plugins: () => new Map(plugins.list(capabilityRoots()).map((plugin) => [plugin.id, plugin])),
    switchMany,
    prompts: {
      library: () => promptLibrary.library().library(),
      exportText: (input) => promptLibrary.run("exportText", input),
      importText: (input) => promptLibrary.run("importText", input),
    },
    exportItem: (id, file) => toolLifecycle.exportPack(id, file, toolLifeContext()),
    importItem: (file, tree) => installClassifiedSource(file, tree, { source: { type: "zip" } }),
    archive: (folder, file) =>
      require("./importer.cjs").createArchive(folder, file, { overwrite: true }),
    extract: (file, folder) => require("./importer.cjs").extractZipDetailed(file, folder),
  }),
);
const PACK_FILES = [{ name: "FRIDAY pack", extensions: ["zip"] }];
const PACK_OPS = {
  find: (input) => capabilityPacks.find(input.id),
  on: (input) => capabilityPacks.turnOn(input.id),
  off: (input) => capabilityPacks.turnOff(input.id),
  save: (input) => capabilityPacks.save(input),
  remove: (input) => capabilityPacks.remove(input.id),
  bringBack: (input) => capabilityPacks.bringBack(input),
  backup: () => capabilityPacks.backup(),
  restore: (input) => capabilityPacks.restore(input),
  export: async (input) => {
    const found = capabilityPacks.find(input.id);
    if (!found.ok) return found;
    const name = found.pack.name.replace(/[\\/:*?"<>|]+/g, " ").trim() || "pack";
    const picked = await dialog.showSaveDialog(liveWin(), {
      title: "Save this pack",
      defaultPath: path.join(app.getPath("documents"), `${name}.zip`),
      filters: PACK_FILES,
    });
    if (picked.canceled || !picked.filePath) return { ok: false, cancelled: true };
    const file = /\.zip$/i.test(picked.filePath) ? picked.filePath : `${picked.filePath}.zip`;
    return capabilityPacks.exportPack(found.pack.id, file);
  },
  import: async () => {
    const picked = await dialog.showOpenDialog(liveWin(), {
      title: "Bring in a pack",
      properties: ["openFile"],
      filters: PACK_FILES,
    });
    if (picked.canceled || !picked.filePaths?.[0]) return { ok: false, cancelled: true };
    return capabilityPacks.importPack(picked.filePaths[0]);
  },
};
/** Changes of a pack one after another: two at once would each write down the other's switches. */
let packLine = Promise.resolve();
ipcMain.handle("packs:list", (e) => {
  if (!fromMainWindow(e)) return { ok: false, error: ONLY_TOOLS_PAGE };
  try {
    return capabilityPacks.list();
  } catch (error) {
    return { ok: false, error: String(error?.message || error) };
  }
});
ipcMain.handle("packs:run", async (e, op, input) => {
  if (!fromMainWindow(e)) return { ok: false, error: ONLY_TOOLS_PAGE };
  const run = Object.hasOwn(PACK_OPS, String(op)) ? PACK_OPS[op] : null;
  if (!run) return { ok: false, error: "Unknown request." };
  const work = packLine.then(() => run(input && typeof input === "object" ? input : {}));
  packLine = work.catch(() => undefined);
  try {
    const done = await work;
    if (done?.ok && !["find", "backup", "export"].includes(op))
      send("packs:changed", { at: Date.now() });
    return done;
  } catch (error) {
    return { ok: false, error: String(error?.message || error) };
  }
});
ipcMain.handle("capabilities:reload", () => {
  stopCapabilityWatch?.();
  stopCapabilityWatch = capabilityIndex.watch(capabilityRoots(), (info) =>
    send("capabilities:changed", info),
  );
  return capabilityIndex.list(capabilityRoots());
});

// Test-before-enable. A pack is written disabled; it is only enabled after it
// really ran inside sandbox.runIsolated(), with any missing dependency
// installed through the Install Manager's own jobs first.
async function verifyInstalledCapability(id) {
  const roots = capabilityRoots();
  const dir = capabilityIndex.packPath(roots.workspaceRoot, id);
  const tree = String(id).split("/")[0];
  const tested = await capabilityVerify.verifyCapability(
    { root: roots.workspaceRoot, roots },
    { id, tree, dir },
    { emit: (event) => send("capabilities:verifying", { id, ...event }) },
  );
  const marked = capabilityIndex.markVerified(roots, id, tested);
  const result = toolCheckAnswer(id, tested, marked);
  send("capabilities:verified", { id, ...result });
  send("capabilities:changed", { verified: id, enabled: result.enabled });
  scheduleKernelToolSync();
  return result;
}

/**
 * What the owner reads after a check: the test itself, whether it is on now (`enabled`) or passed and waits for him
 * (`waiting`, `reason`), for a tool which actions are on and which wait, and, when a new version failed and the previous
 * one was put back, that version (`restored`). A check whose files changed under it, or
 * that could not be recorded, is not a pass.
 */
function toolCheckAnswer(id, tested, marked) {
  const answer = { ...tested, id, enabled: marked?.ok === true && marked.enabled === true };
  if (!marked || marked.ok !== true) {
    answer.ok = false;
    answer.error = String(marked?.error || answer.error || "The result of the test was not saved.");
    return answer;
  }
  if (Array.isArray(marked.enabledActions)) answer.enabledActions = marked.enabledActions;
  if (Array.isArray(marked.waitingActions)) answer.waitingActions = marked.waitingActions;
  if (marked.waiting) {
    answer.waiting = true;
    answer.reason = marked.reason;
  }
  if (marked.warning) answer.warning = marked.warning;
  if (marked.restored) {
    answer.ok = false;
    answer.restored = marked.restored;
  }
  return answer;
}

/** One change of a tool at a time: a save, a check, a restore or an update of the same tool waits for the one before. */
const toolWork = new Map();
function oneToolChange(id, fn) {
  const key = String(id || "").toLowerCase();
  const before = toolWork.get(key) || Promise.resolve();
  const run = before.then(fn, fn);
  const settled = run.then(
    () => undefined,
    () => undefined,
  );
  toolWork.set(key, settled);
  void settled.then(() => {
    if (toolWork.get(key) === settled) toolWork.delete(key);
  });
  return run;
}

async function verifyInstalledCapabilities(ids) {
  const verification = [];
  for (const id of ids)
    verification.push(await oneToolChange(id, () => verifyInstalledCapability(id)));
  return verification;
}

// Marketplace installs — real folders written into the selected workspace.
ipcMain.handle("capabilities:install", async (_e, pack) => {
  const result = await installOnePack(pack, undefined, { source: { type: "marketplace" } });
  if (!result.ok) return result;
  // A shipped toolkit (or one of its actions) is already installed: nothing was written, so there is nothing to
  // check in the sandbox, and its switch is the Tools page's.
  if (result.builtin) return result;
  send("capabilities:changed", { tree: result.tree, installed: result.id });
  const [verification] = await verifyInstalledCapabilities([result.id]);
  return { ...result, enabled: verification.enabled === true, verification };
});
// Owner-driven retry after they followed a manual guide or fixed the pack.
ipcMain.handle("capabilities:verify", async (_e, id) => {
  const target = String(id || "");
  if (!capabilityIndex.packPath(capabilityRoots().workspaceRoot, target))
    return { ok: false, error: "That capability is not installed in this workspace." };
  return oneToolChange(target, () => verifyInstalledCapability(target));
});
// Removes an added item. `options.data` is "keep" or "remove" for what it saved for the owner; `undo` in the answer brings
// it back (capabilities:undo-uninstall).
ipcMain.handle("capabilities:uninstall", (_e, id, options) =>
  oneToolChange(id, async () => {
    // A running plugin holds its files open.
    if (String(id || "").startsWith("plugins/")) await plugins.unload(String(id));
    // The keys given to a removed item lie in the key store, which is not always inside the workspace.
    const result = capabilityIndex.uninstallPack(
      { ...capabilityRoots(), keyRoot: keyStoreRoot() },
      id,
      ["keep", "remove"].includes(options?.data) ? { data: options.data } : {},
    );
    if (result.ok) {
      send("capabilities:changed", { removed: result.id });
      scheduleKernelToolSync();
    }
    return result;
  }),
);
ipcMain.handle(
  "capabilities:undo-uninstall",
  toolLifeHandler((undo) =>
    oneToolChange(undo?.id, () => {
      const back = capabilityIndex.undoUninstall(capabilityRoots(), undo);
      if (back.ok) {
        send("capabilities:changed", { installed: [back.id] });
        scheduleKernelToolSync();
      }
      return back;
    }),
  ),
);
ipcMain.handle("capabilities:install-url", async (_e, url, tree) => {
  // From an address it goes the way every import goes, and FRIDAY remembers the address for an update.
  const kind = capabilityKinds.treeOf(String(tree || "").toLowerCase());
  if (kind) {
    const target = String(url || "").trim();
    const found = await toolSources().readUrl(target, { tree: kind });
    if (!found.ok) return found;
    return installToolPacks(
      found,
      { type: "url", url: target },
      { provenance: "marketplace" },
      kind,
    );
  }
  const result = await capabilityIndex.installFromUrl(capabilityRoots(), url);
  if (!result.ok) return result;
  send("capabilities:changed", { installed: result.installed });
  const verification = await verifyInstalledCapabilities(result.installed || []);
  return { ...result, verification, enabled: verification.every((v) => v.enabled === true) };
});
// `tree` is the page the owner imported from (skills, tools, modules,
// workflows, plugins, agents). A pack file that omits `tree` inherits it, so
// one import flow serves every capability page instead of plugins only.
// ONE install path for every import source. A manifest file and a GitHub repo
// both end up here, so validation and folder writing never fork.
// `sourceFor(pack)` says where each came from, `prepared` that they were healed already, `skipped` what the reader left
// out. A page takes only its own kind (each *-pack.cjs, capability-kinds.cjs readersOf); without a page every pack goes to
// the tree it says or shows itself to be (capabilities.cjs resolveTree).
async function installCapabilityPayload(payload, hint, options = {}) {
  let packs = Array.isArray(payload)
    ? payload
    : Array.isArray(payload?.packs)
      ? payload.packs
      : [payload];
  const tree = capabilityKinds.treeOf(
    String(hint || "")
      .trim()
      .toLowerCase(),
  );
  if (tree && !options.prepared) {
    const prepared = capabilityKinds.readersOf(tree).prepare(packs);
    if (!prepared.ok) return prepared;
    packs = prepared.packs;
  }
  return installToolList(packs, options, tree || hint);
}

/**
 * Writes one pack of any kind. One that is already there is never replaced silently: the owner sees which one it is, what the new
 * version adds, and picks Replace, Keep both or Cancel. A replaced version is kept, so he can go back.
 */
async function installOnePack(pack, hint, options = {}) {
  const roots = capabilityRoots();
  const one = capabilityIndex.installPack(roots, pack, hint, options);
  if (one.ok || !one.exists) return one;
  const choice = await askToolReplace(one, pack);
  if (choice === "replace")
    return capabilityIndex.installPack(roots, pack, hint, { ...options, replace: true });
  if (choice === "copy")
    return capabilityIndex.installPack(
      roots,
      {
        ...pack,
        id: String(one.suggestedId || "")
          .split("/")
          .pop(),
        slug: undefined,
        name: `${pack.name || one.name} (copy)`,
      },
      hint,
      options,
    );
  return { ok: false, exists: true, id: one.id, error: `${one.name} was kept as it is.` };
}

/** Replace, keep both, or keep what is there. No window or no answer keeps it. */
async function askToolReplace(existing, pack) {
  const target = liveWin();
  if (!target) return "keep";
  const lines = require("./tool-desk.cjs").describeDiff(existing.diff);
  const { noun } = capabilityKinds.kindOf(existing.id) || { noun: "item" };
  const { response } = await dialog.showMessageBox(target, {
    type: "question",
    buttons: ["Replace", "Keep both", "Cancel"],
    defaultId: 2,
    cancelId: 2,
    title: `You already have this ${noun}`,
    message: `Replace ${existing.name} ${existing.version || ""} with ${pack.version || "the new version"}?`,
    detail: [
      ...lines,
      "The version you have is kept, so you can go back. The new one is tested first; if the test fails, yours stays.",
    ].join("\n"),
  });
  return response === 0 ? "replace" : response === 1 ? "copy" : "keep";
}

/** Several packs from one source: each is written, tested and reported by itself; one that fails never hides another. */
async function installToolList(packs, options = {}, hint = undefined) {
  const installed = [];
  const verification = [];
  const drafts = [];
  const skipped = [...(options.skipped || [])];
  for (const pack of packs) {
    const one = await installOnePack(pack, hint, {
      ...(options.provenance ? { provenance: options.provenance } : {}),
      source: options.sourceFor ? options.sourceFor(pack) : { type: "file" },
    });
    if (!one.ok) {
      skipped.push({ file: String(pack.name || pack.id || "a pack"), reason: String(one.error) });
      continue;
    }
    installed.push(one.id);
    if (one.draft) drafts.push(one.id);
    if (Array.isArray(one.skippedFiles))
      skipped.push(...one.skippedFiles.map((row) => ({ ...row, file: `${one.slug}/${row.file}` })));
    if (one.renamedFrom)
      skipped.push({
        file: one.renamedFrom,
        reason: `that id ships with FRIDAY, so yours is ${one.id}`,
      });
    send("capabilities:changed", { installed: [one.id] });
    // Nothing is enabled until it has really run in the sandbox.
    verification.push(
      await oneToolChange(one.id, () => verifyInstalledCapability(one.id)).catch((error) => ({
        ok: false,
        id: one.id,
        error: String(error?.message || error),
      })),
    );
  }
  const base = { installed, verification, skipped, drafts };
  if (!installed.length)
    return {
      ...base,
      ok: false,
      error: skipped.at(-1)?.reason || "No capability packs were found.",
    };
  return { ...base, ok: true, enabled: verification.every((row) => row.enabled === true) };
}

/** What `toolSources` read, through the one import path, each pack with the source main saw (never the pack's word). */
function installToolPacks(found, source, options = {}, tree = "tools") {
  return installCapabilityPayload(found.packs, tree, {
    ...options,
    prepared: true,
    skipped: found.skipped,
    sourceFor: (pack) => toolSources().sourceOf(source, pack),
  });
}

/** Where an item can come from again: a folder or zip, a git address, a pack address (electron/tool-desk.cjs). */
let toolSourcesApi = null;
function toolSources() {
  if (toolSourcesApi) return toolSourcesApi;
  const desk = require("./tool-desk.cjs");
  toolSourcesApi = desk.createToolSources({
    root: getWorkspaceRoot,
    stageGit: (url) => skillPack.stageGitClone(getWorkspaceRoot(), url, importer.downloadArchive),
    // A repository git cannot reach (a private one) is read with the owner's own GitHub connector.
    stageRemote: (url, place) => {
      const root = getWorkspaceRoot();
      if (!/^https:\/\/github\.com\//i.test(url)) return null;
      const github = (action, file) =>
        connectors.callConnector(root, "github", action, { repo: url, path: file, ref: place.ref });
      return desk.stageFromListing({
        root,
        start: place.subfolder,
        list: async (folder) => {
          const answer = await github("list-contents", folder);
          return answer.ok ? { ok: true, entries: answer.data?.entries || [] } : answer;
        },
        read: async (file) => {
          const answer = await github("read-file", file);
          return answer.ok ? { ok: true, content: answer.data?.content } : answer;
        },
      });
    },
    scan: (source) => importer.scanImport({ root: getWorkspaceRoot(), source }),
    collect: (dir, options, tree = "tools") =>
      capabilityKinds.readersOf(tree).collect(dir, options),
    prepare: (packs, extra, tree = "tools") =>
      capabilityKinds.readersOf(tree).prepare(packs, extra),
    fetchJson: async (url) => {
      if (!/^https?:\/\//i.test(url)) return { ok: false, error: "Enter an http(s) URL." };
      const got = await toolkitRuntime.fetchText(url, {
        timeoutMs: 30_000,
        maxBytes: desk.MAX_PACK_JSON_BYTES,
      });
      if (!got.ok) return { ok: false, error: got.error || "Download failed." };
      try {
        return { ok: true, value: JSON.parse(String(got.text || "").replace(/^\uFEFF/, "")) };
      } catch {
        return { ok: false, error: "That address did not answer with a pack (JSON)." };
      }
    },
    fileSet: (pack, tree = "tools") =>
      toolPack.packFileSet(pack, tree === "tools" ? {} : { entry: String(pack.entry || "-") }),
    hash: (manifest, files, tree) => toolPack.packHash(manifest, files, { tree }),
  });
  return toolSourcesApi;
}

/** A folder or repository from a git or GitHub address: every file of it arrives, and the address is remembered. */
async function installToolRepository(url, tree = "tools") {
  const target = String(url || "").trim();
  if (!getWorkspaceRoot()) return { ok: false, error: "No FRIDAY workspace is selected." };
  const found = await toolSources().readGit(target, { tree });
  if (!found.ok) return found;
  const parsed = skillPack.parseGitUrl(target);
  return installToolPacks(
    found,
    {
      type: parsed?.owner ? "github" : "git",
      url: parsed?.owner ? parsed.https : target,
      ref: found.ref,
      subfolder: found.subfolder,
    },
    {},
    tree,
  );
}

/** Zip / folder / git clone — classify, keep one tree, same writer. */
async function installClassifiedSource(sourcePath, hint, options = {}) {
  const root = getWorkspaceRoot();
  if (!root) return { ok: false, error: "No FRIDAY workspace is selected." };
  if (!sourcePath || !fs.existsSync(sourcePath)) {
    return { ok: false, error: "The selected import could not be found." };
  }
  const kind = String(hint || "skills").trim();
  const tree = capabilityKinds.treeOf(kind.toLowerCase()) || "skills";
  const found = await toolSources().read(sourcePath, { tree });
  return found.ok ? installToolPacks(found, options.source || { type: "folder" }, {}, tree) : found;
}

/** Zip / folder / git clone on the Skills page — classify, keep skills, same writer. */
async function installSkillSource(sourcePath, hint) {
  return await installClassifiedSource(sourcePath, hint || "skills");
}

ipcMain.handle("capabilities:install-file", async (_e, tree) => {
  const hint = String(tree || "").trim();
  const result = await dialog.showOpenDialog({
    title: hint
      ? `Import a ${hint} pack (manifest .json)`
      : "Import a capability pack (manifest .json)",
    properties: ["openFile"],
    filters: [{ name: "Capability pack", extensions: ["json"] }],
  });
  if (result.canceled || !result.filePaths[0]) return { ok: false, error: "cancelled" };
  let payload = null;
  try {
    payload = JSON.parse(fs.readFileSync(result.filePaths[0], "utf8"));
  } catch (error) {
    return { ok: false, error: String(error?.message || error) };
  }
  return await installCapabilityPayload(payload, hint);
});

// Import the same kind of manifest straight out of a GitHub repository. The
// fetch goes through the GitHub connector's own read-only actions (so it uses
// the owner's already-verified token, proxy and TLS settings), and the install
// is the exact same installCapabilityPayload() call the file import uses.
ipcMain.handle("capabilities:install-github", async (_e, tree, url) => {
  const hint = String(tree || "").trim();
  const target = String(url || "").trim();
  if (!target) return { ok: false, error: "Paste a GitHub repository URL." };
  // An item is a folder: its helper and data files come with it, so it takes the same way as Clone repo. Only one named
  // .json file is read by itself.
  const kind = capabilityKinds.treeOf(hint.toLowerCase());
  if (kind && (kind === "tools" || !/\.json(?:$|\?)/i.test(target)))
    return installToolRepository(target, kind);
  const root = getWorkspaceRoot();
  const ref = /\/(?:tree|blob)\/([^/]+)/.exec(target)?.[1] || "";
  const inner = /\/(?:tree|blob)\/[^/]+\/(.+)$/.exec(target)?.[1] || "";

  const read = async (filePath) =>
    connectors.callConnector(root, "github", "read-file", {
      repo: target,
      path: filePath,
      ref,
    });

  let payload = null;
  if (/\.json($|\?)/i.test(inner)) {
    const file = await read(inner);
    if (!file.ok) return file;
    payload = safeJson(file.data?.content);
    if (!payload) return { ok: false, error: `${inner} is not valid JSON.` };
  } else {
    const listing = await connectors.callConnector(root, "github", "list-contents", {
      repo: target,
      path: inner,
      ref,
    });
    if (!listing.ok) return listing;
    const files = (listing.data?.entries || []).filter(
      (entry) => entry.type === "file" && /\.json$/i.test(entry.name),
    );
    const preferred = files.filter((entry) =>
      /^(friday\.pack|pack|manifest|capabilities|skill|tool|module|plugin|agent|workflow)\.json$/i.test(
        entry.name,
      ),
    );
    const chosen = (preferred.length ? preferred : files).slice(0, 25);
    if (!chosen.length)
      return { ok: false, error: "That repository folder has no capability manifest (.json)." };
    const packs = [];
    for (const entry of chosen) {
      const file = await read(entry.path);
      if (!file.ok) return file;
      const parsed = safeJson(file.data?.content);
      if (!parsed) continue;
      // A repo file called skill.json / agent.json / tool.json already says
      // which tree it is; keep that name so resolveTree can use it when the
      // manifest itself never declares one.
      const manifestName = String(entry.name).replace(/\.json$/i, "");
      const tag = (pack) =>
        pack && typeof pack === "object" && !pack.tree ? { ...pack, manifestName } : pack;
      if (Array.isArray(parsed)) packs.push(...parsed.map(tag));
      else if (Array.isArray(parsed.packs)) packs.push(...parsed.packs.map(tag));
      else packs.push(tag(parsed));
    }

    // Skills page: pull sibling skill.mjs so a folder-shaped GitHub skill
    // is not healed down to a stub when the code file is right next to it.
    if (hint === "skills") {
      const siblings = [];
      for (const entry of chosen) {
        if (!/skill\.json$/i.test(entry.name)) continue;
        const mjsPath = String(entry.path || entry.name).replace(/skill\.json$/i, "skill.mjs");
        const codeFile = await read(mjsPath);
        const code = codeFile?.ok ? String(codeFile.data?.content || "") : "";
        if (!code) continue;
        siblings.push({ path: String(entry.path || entry.name), code });
      }
      skillPack.attachSiblingSkillCode(packs, siblings);
    }

    payload = packs;
  }
  return await installCapabilityPayload(payload, hint);
});

ipcMain.handle("capabilities:install-skill-zip", async () => {
  const hint = "skills";
  const result = await dialog.showOpenDialog({
    title: "Import skill zip (skill.json / skill.mjs only)",
    properties: ["openFile"],
    filters: [{ name: "Skill zip", extensions: ["zip"] }],
  });
  if (result.canceled || !result.filePaths[0]) return { ok: false, error: "cancelled" };
  return await installSkillSource(result.filePaths[0], hint);
});

ipcMain.handle("capabilities:install-skill-folder", async () => {
  const hint = "skills";
  const result = await dialog.showOpenDialog({
    title: "Import skill folder (skill.json / skill.mjs only)",
    properties: ["openDirectory"],
  });
  if (result.canceled || !result.filePaths[0]) return { ok: false, error: "cancelled" };
  return await installSkillSource(result.filePaths[0], hint);
});

ipcMain.handle("capabilities:install-skill-git", (_e, url) => installToolRepository(url, "skills"));

ipcMain.handle("capabilities:install-tool-zip", async () => {
  const hint = "tools";
  const result = await dialog.showOpenDialog({
    title: "Import tool zip (tool.json / index.cjs only)",
    properties: ["openFile"],
    filters: [{ name: "Tool zip", extensions: ["zip"] }],
  });
  if (result.canceled || !result.filePaths[0]) return { ok: false, error: "cancelled" };
  return await installClassifiedSource(result.filePaths[0], hint, { source: { type: "zip" } });
});

ipcMain.handle("capabilities:install-tool-folder", async () => {
  const hint = "tools";
  const result = await dialog.showOpenDialog({
    title: "Import tool folder (tool.json / index.cjs only)",
    properties: ["openDirectory"],
  });
  if (result.canceled || !result.filePaths[0]) return { ok: false, error: "cancelled" };
  return await installClassifiedSource(result.filePaths[0], hint);
});

ipcMain.handle("capabilities:install-tool-git", async (_e, url) => installToolRepository(url));

ipcMain.handle("capabilities:install-agent-zip", async () => {
  const hint = "agents";
  const result = await dialog.showOpenDialog({
    title: "Import agent zip (manifest.json / agent.json only)",
    properties: ["openFile"],
    filters: [{ name: "Agent zip", extensions: ["zip"] }],
  });
  if (result.canceled || !result.filePaths[0]) return { ok: false, error: "cancelled" };
  return await installClassifiedSource(result.filePaths[0], hint);
});

ipcMain.handle("capabilities:install-agent-folder", async () => {
  const hint = "agents";
  const result = await dialog.showOpenDialog({
    title: "Import agent folder (manifest.json / agent.json only)",
    properties: ["openDirectory"],
  });
  if (result.canceled || !result.filePaths[0]) return { ok: false, error: "cancelled" };
  return await installClassifiedSource(result.filePaths[0], hint);
});

ipcMain.handle("capabilities:install-agent-git", (_e, url) => installToolRepository(url, "agents"));

ipcMain.handle("capabilities:install-module-zip", async () => {
  const hint = "modules";
  const result = await dialog.showOpenDialog({
    title: "Import module zip (manifest.json / module.json / main.py)",
    properties: ["openFile"],
    filters: [{ name: "Module zip", extensions: ["zip"] }],
  });
  if (result.canceled || !result.filePaths[0]) return { ok: false, error: "cancelled" };
  return await installClassifiedSource(result.filePaths[0], hint);
});

ipcMain.handle("capabilities:install-module-folder", async () => {
  const hint = "modules";
  const result = await dialog.showOpenDialog({
    title: "Import module folder (manifest.json / module.json / main.py)",
    properties: ["openDirectory"],
  });
  if (result.canceled || !result.filePaths[0]) return { ok: false, error: "cancelled" };
  return await installClassifiedSource(result.filePaths[0], hint);
});

ipcMain.handle("capabilities:install-module-git", (_e, url) =>
  installToolRepository(url, "modules"),
);

ipcMain.handle("capabilities:install-plugin-zip", async () => {
  const hint = "plugins";
  const result = await dialog.showOpenDialog({
    title: "Import plugin zip (plugin.json / hooks + index.cjs)",
    properties: ["openFile"],
    filters: [{ name: "Plugin zip", extensions: ["zip"] }],
  });
  if (result.canceled || !result.filePaths[0]) return { ok: false, error: "cancelled" };
  return await installClassifiedSource(result.filePaths[0], hint);
});

ipcMain.handle("capabilities:install-plugin-folder", async () => {
  const hint = "plugins";
  const result = await dialog.showOpenDialog({
    title: "Import plugin folder (plugin.json / hooks + index.cjs)",
    properties: ["openDirectory"],
  });
  if (result.canceled || !result.filePaths[0]) return { ok: false, error: "cancelled" };
  return await installClassifiedSource(result.filePaths[0], hint);
});

ipcMain.handle("capabilities:install-plugin-git", (_e, url) =>
  installToolRepository(url, "plugins"),
);

ipcMain.handle("capabilities:install-workflow-zip", async () => {
  const hint = "workflows";
  const result = await dialog.showOpenDialog({
    title: "Import workflow zip (workflow.json / steps + schedule)",
    properties: ["openFile"],
    filters: [{ name: "Workflow zip", extensions: ["zip"] }],
  });
  if (result.canceled || !result.filePaths[0]) return { ok: false, error: "cancelled" };
  return await installClassifiedSource(result.filePaths[0], hint);
});

ipcMain.handle("capabilities:install-workflow-folder", async () => {
  const hint = "workflows";
  const result = await dialog.showOpenDialog({
    title: "Import workflow folder (workflow.json / steps + schedule)",
    properties: ["openDirectory"],
  });
  if (result.canceled || !result.filePaths[0]) return { ok: false, error: "cancelled" };
  return await installClassifiedSource(result.filePaths[0], hint);
});

ipcMain.handle("capabilities:install-workflow-git", (_e, url) =>
  installToolRepository(url, "workflows"),
);

function safeJson(raw) {
  try {
    const value = JSON.parse(String(raw || ""));
    return value && typeof value === "object" ? value : null;
  } catch {
    return null;
  }
}

// ---- External service connectors -----------------------------------------
// Same contract as the cloud model providers: credentials stay in the main
// process, and "connected" is only written after a real authenticated call.
ipcMain.handle("connectors:list", () => connectors.listConnectors(getWorkspaceRoot()));
ipcMain.handle("connectors:connect", async (_e, id, values) => {
  const result = await connectors.connect(getWorkspaceRoot(), String(id || ""), values || {});
  if (result.ok) send("connectors:changed", { id: String(id || ""), connected: true });
  channelEngine?.sync();
  return result;
});
ipcMain.handle("connectors:disconnect", async (_e, id) => {
  const result = await connectors.disconnect(getWorkspaceRoot(), String(id || ""));
  if (result.ok) send("connectors:changed", { id: String(id || ""), connected: false });
  channelEngine?.sync();
  return result;
});
ipcMain.handle("connectors:verify", async (_e, id) => {
  const result = await connectors.verifyConnector(getWorkspaceRoot(), String(id || ""));
  send("connectors:changed", { id: String(id || ""), connected: Boolean(result.ok) });
  return result;
});
connectors.onConnectorCall((row) => recordCatalogRun(row));
ipcMain.handle("connectors:call", async (_e, id, action, params, by) => {
  const asker = by && typeof by === "object" ? by : {};
  return connectors.callConnector(
    getWorkspaceRoot(),
    String(id || ""),
    String(action || ""),
    params || {},
    undefined,
    {
      by: {
        kind: String(asker.kind || "chat"),
        id: String(asker.id || ""),
        name: String(asker.name || ""),
        unattended: asker.unattended === true,
      },
    },
  );
});
ipcMain.handle(
  "connectors:unattended",
  toolLifeHandler((id, value) => {
    const result = connectors.setUnattended(getWorkspaceRoot(), String(id || ""), value || {});
    if (result.ok) send("connectors:changed", { id: String(id || "") });
    return result;
  }),
);

// ---- Channels: talking with FRIDAY from Telegram, Slack or Discord ---------
// The engine (electron/channels.cjs) is built on first use and starts when FRIDAY's window says it can answer. Every
// connection goes out from this PC; nothing listens.
let channelEngine = null;
function channelsNow() {
  channelEngine ??= require("./channels.cjs").createChannels({
    root: () => getWorkspaceRoot(),
    connectors,
    emit: (event) => send("connectors:channel-event", event),
    changed: () => send("connectors:changed", { channels: true }),
    record: (row) => recordCatalogRun(row),
    halted: () => ownerAutonomyState().halted === true,
  });
  return channelEngine;
}
/** Stop everything ends every channel at once; Resume opens the ones that are on. Never throws. */
function haltChannels(halted) {
  try {
    if (!channelEngine) return;
    if (halted) channelEngine.stopAll();
    else channelEngine.sync();
  } catch (error) {
    log(`channels: ${error?.message || error}`);
  }
}
ipcMain.handle(
  "connectors:channels",
  toolLifeHandler((payload) => {
    if (payload?.action === "start") {
      channelsNow().sync();
      return channelsNow().status();
    }
    return channelsNow().handle(payload || {});
  }),
);
ipcMain.handle("connectors:oauth-start", async (_e, id, values) => {
  const result = await connectors.startOAuth(getWorkspaceRoot(), String(id || ""), values || {});
  if (result.ok) send("connectors:changed", { id: String(id || ""), connected: true });
  return result;
});
ipcMain.handle("connectors:phone-send", async (_e, id, values) => {
  const result = await connectors.startPhoneVerify(
    getWorkspaceRoot(),
    String(id || ""),
    values || {},
  );
  send("connectors:changed", { id: String(id || ""), connected: false });
  return result;
});
ipcMain.handle("connectors:phone-confirm", async (_e, id, values) => {
  const result = await connectors.confirmPhone(getWorkspaceRoot(), String(id || ""), values || {});
  send("connectors:changed", { id: String(id || ""), connected: Boolean(result.ok) });
  return result;
});

// The outside MCP servers FRIDAY uses. Only FRIDAY's own window may ask (toolLifeHandler); no model tool, MCP client or
// kernel call reaches these, and an approval names the exact definition the owner was shown.
const mcpServersChanged = (id) => send("connectors:changed", { id: String(id || ""), mcp: true });
ipcMain.handle(
  "connectors:mcp-servers",
  toolLifeHandler(() => {
    // A list the server changed by itself reaches the open page as well.
    connectors.onMcpCatalog(mcpServersChanged);
    return connectors.listMcpServers(getWorkspaceRoot());
  }),
);
ipcMain.handle(
  "connectors:mcp-pending",
  toolLifeHandler(() => connectors.pendingMcpTools(getWorkspaceRoot())),
);
ipcMain.handle(
  "connectors:mcp-approve",
  toolLifeHandler((id, tool, seen) => {
    const result = connectors.approveMcpTool(getWorkspaceRoot(), id, tool, seen);
    mcpServersChanged(id);
    return result;
  }),
);
ipcMain.handle(
  "connectors:mcp-refresh",
  toolLifeHandler(async (id) => {
    const { ok, error } = await connectors.refreshMcpCatalog(getWorkspaceRoot(), id);
    mcpServersChanged(id);
    return ok ? { ok } : { ok: false, error: String(error || "The server did not answer.") };
  }),
);
ipcMain.handle(
  "connectors:mcp-save",
  toolLifeHandler(async (server, secrets) => {
    const result = await connectors.saveMcpServer(getWorkspaceRoot(), server, secrets || {});
    if (result.ok) mcpServersChanged(result.server.id);
    return result;
  }),
);
ipcMain.handle(
  "connectors:mcp-remove",
  toolLifeHandler(async (id) => {
    const result = await connectors.removeMcpServer(getWorkspaceRoot(), id);
    if (result.ok) mcpServersChanged(id);
    return result;
  }),
);
ipcMain.handle(
  "connectors:mcp-tools",
  toolLifeHandler((id) => connectors.mcpServerTools(getWorkspaceRoot(), id)),
);
ipcMain.handle(
  "connectors:mcp-tools-set",
  toolLifeHandler((id, names, on) => {
    const result = connectors.setMcpTools(getWorkspaceRoot(), id, names, on === true);
    if (result.ok) mcpServersChanged(id);
    return result;
  }),
);
ipcMain.handle(
  "connectors:mcp-extras",
  toolLifeHandler((id) => connectors.mcpServerExtras(getWorkspaceRoot(), id)),
);
ipcMain.handle(
  "connectors:mcp-extra-read",
  toolLifeHandler((id, wanted) => connectors.readMcpExtra(getWorkspaceRoot(), id, wanted || {})),
);
ipcMain.handle(
  "connectors:mcp-exposure",
  toolLifeHandler((options) => connectors.mcpToolExposure(getWorkspaceRoot(), options || {})),
);

/**
 * What the MCP desk server is built from: the desktop's own owners, passed in, never a second copy. Every dep is read-only
 * or goes through the same gate as an in-app call (authorizeToolCall). The server stays off until the owner turns it on,
 * and then listens on the loopback only (electron/mcp-server.cjs handleDesk).
 */
function mcpDeskDeps() {
  const trimRows = (rows) => (Array.isArray(rows) ? rows.slice(0, 200) : []);
  return {
    invokeKernel: async (kernelName, args) => {
      const inner = args && typeof args.arguments === "object" ? args.arguments : args || {};
      const verdict = await authorizeToolCall(String(kernelName), inner);
      if (!verdict.allowed) return { ok: false, error: verdict.reason, denied: true };
      return kernelRequest("tool.exec", {
        name: String(kernelName),
        args: inner,
        ...(verdict.authorization ? { authorization: verdict.authorization } : {}),
      });
    },
    doctor: async () => {
      Reflect.has(toolchain, "run");
      const result = await diagnostics.runDiagnostics(diagnosticsContext(), { deep: false });
      return {
        rows: trimRows(result?.checks).map((row) => ({
          id: String(row.id || ""),
          label: String(row.label || ""),
          state: String(row.status || ""),
          detail: String(row.detail || "").slice(0, 200),
        })),
      };
    },
    // The Tools section: the live list, the one resolver and the one gated runner (its run log says "mcp").
    toolkits: {
      items: toolkitInventoryItems,
      health: () => toolkitRuntime.healthSnapshot(),
      online: isPcOnline,
      resolve: (id, args) => resolveCatalogAction(capabilityRoots(), id, args),
      invoke: (id, args) => invokeCatalogTool(id, args, { via: "mcp" }),
    },
    // friday.run_task is the kernel's own planner: every step passes its gates and waits for the owner where it must.
    runTask: async ({ goal, key }, onEvent) => {
      if (ownerAutonomyState().halted === true)
        return { state: "failed", error: "Stop everything is on, so nothing was started." };
      return kernelRequest(
        "task.run",
        { goal: String(goal || ""), idempotency_key: String(key || "") },
        30_000,
        onEvent,
      );
    },
    taskState: mcpTaskState,
    cancelTask: (taskId) => kernelRequest("task.cancel", { taskId: String(taskId || "") }),
    search: (query) => fridayBrowser.search(String(query || ""), { limit: 8 }),
    browserRead: (args) =>
      fridayBrowser.open(String(args?.url || ""), {
        maxChars: 20000,
        checkUrl: toolkitRuntime.checkUrl,
      }),
    sandbox: async ({ language, source }) => {
      const root = getWorkspaceRoot();
      const outcome = await sandbox.runIsolated({
        root,
        code: source,
        language: language === "python" ? "python" : "node",
        allowNetwork: false,
      });
      return { ok: outcome.ok === true, stdout: String(outcome.output || "").slice(0, 20000) };
    },
    models: async ({ paidAccess } = {}) => {
      const rows = trimRows((await refreshRoutable(false)).models).map((row) => ({
        id: String(row.canonicalModelId || row.id),
        local: row.kind === "local",
        access: modelAccess.coarseAccess(row.accessRecord),
        vision: row.supportsVision === true,
        tools: row.supportsTools === true,
        contextK: row.contextK ?? null,
        ready: row.status === "ready",
      }));
      // The billing firewall: paid and unknown-cost models stay hidden until the owner turned paid access on.
      return {
        models: paidAccess ? rows : rows.filter((row) => row.local || row.access === "free"),
      };
    },
    awareness: {
      self: async () => {
        const structure = readJsonSafe(path.join(mcpAppRoot(), "config", "project-structure.json"));
        let kernelUp = false;
        try {
          kernelUp = Boolean(kernelReady);
        } catch {
          kernelUp = false;
        }
        return {
          product: "FRIDAY",
          version: productVersion(),
          packaged: app.isPackaged,
          portable: Boolean(PORTABLE_RUN),
          root: "<FRIDAY root>",
          kernelReady: kernelUp,
          folders: structure?.trees ?? null,
          note: "Pages and the rulebook are read by the in-app brain; this is the desktop's view.",
        };
      },
      capabilities: async () => {
        const status = capabilityWiring ? capabilityWiring.status() : { built: false };
        return { loaded: status };
      },
      pc: async () => {
        const facts = routingHardwareFacts() || {};
        const inv = pcInventory();
        const [software, apps] = await Promise.all([inv.software({}), inv.apps({})]);
        const os = require("node:os");
        return {
          os: { platform: process.platform, release: os.release(), arch: process.arch },
          hardware: {
            cpuClass: facts.cpuClass ?? null,
            gpus: (facts.gpus || []).map((gpu) => ({
              name: gpu.name,
              vendor: gpu.vendor,
              vramGb: gpu.vramGb,
            })),
            ramGb: facts.ramGb ?? null,
            ramFreeGb: facts.ramFreeGb ?? null,
            diskFreeGb: facts.diskFreeGb ?? null,
            npu: facts.npu === true,
          },
          // Counts only: the names of installed and running programs are not sent to a client.
          installedPrograms: software?.supported ? (software.apps || []).length : null,
          runningPrograms: apps?.supported ? (apps.apps || []).length : null,
          measured: Boolean(software?.supported),
        };
      },
      models: async ({ paidAccess } = {}) => mcpDeskDeps().models({ paidAccess }),
      // The tools are the live list (shipped and added, with their switches and the last health check); the other
      // folders are names.
      catalog: async () => ({
        ...require("./mcp-awareness.cjs").listCatalog(mcpAppRoot()),
        tools: require("./mcp-toolkits.cjs").catalogTools(
          toolkitInventoryItems(),
          toolkitRuntime.healthSnapshot(),
        ),
      }),
      // The root index (what setup and the app installed, where, and its state), paths relative to the root. The
      // stored index is read as is; it is rebuilt only when missing or written for another folder.
      inventory: async () => {
        const root = getWorkspaceRoot();
        if (!root) return null;
        const read = await installInventory.readIndexAsync(root, {
          latest: latestSeen,
          version: productVersion(),
        });
        const inventory = installInventory.scrubbedIndex(read.inventory, root);
        return inventory ? { inventory, notice: read.notice } : null;
      },
    },
  };
}

/** What the kernel knows about one task now: an open checkpoint first (planning, waiting, running), else its row. */
async function mcpTaskState(taskId) {
  const wanted = String(taskId || "");
  const [pending, listed, steps] = await Promise.all([
    kernelRequest("task.pending", {}, 8000),
    kernelRequest("task.list", { limit: 200 }, 8000),
    kernelRequest("task.steps", { taskId: wanted }, 8000),
  ]);
  const open = (pending?.tasks || []).find((row) => row.taskId === wanted);
  const row = (listed?.tasks || []).find((entry) => entry.id === wanted);
  if (!open && !row)
    return { state: "unknown", error: "FRIDAY's kernel has no record of this task" };
  const ran = Array.isArray(steps?.steps) ? steps.steps : [];
  const state = String(open?.state || row.state);
  return {
    state,
    steps: ran.filter((step) => step.ok).length,
    ...(row?.error ? { error: row.error } : {}),
    ...(state === "done"
      ? { results: ran.filter((step) => step.ok).map((s) => ({ tool: s.tool, result: s.result })) }
      : {}),
  };
}

/** Where agents, skills, tools, modules and workflows live: resources when packaged, the checkout in development. */
function mcpAppRoot() {
  return app.isPackaged ? process.resourcesPath : app.getAppPath();
}

function readJsonSafe(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

app.on("will-quit", () => mcpServer.stopDesk());

function mcpLauncherSpec() {
  const launched = mcpPaths.resolveLauncher({
    packaged: app.isPackaged,
    appPath: app.getAppPath(),
    execPath: process.execPath,
    portable: PORTABLE_RUN,
  });
  return {
    command: launched.command,
    args: [launched.script],
    // The port and install secret exist only while the owner has the server on (the launcher stays idle without them).
    env: {
      ...launched.env,
      ...mcpServer.deskLauncherEnv(),
      FRIDAY_MCP_TOKEN: "<paste the token FRIDAY shows once>",
    },
    launcher: launched,
  };
}

ipcMain.handle("mcp:desk", async (_e, payload) => {
  const body = payload && typeof payload === "object" ? payload : {};
  const action = String(body.action || "status");
  if (action === "snippet") {
    const spec = mcpLauncherSpec();
    // The portable EXE runs from a temporary folder that is removed when it exits, so the launcher path a client
    // would keep is only good while this portable FRIDAY is open. Say so on every client.
    const portableNote = PORTABLE_RUN
      ? "This is the portable FRIDAY: the launcher path below exists only while it is open. For a client you keep, use the installed FRIDAY, or paste this again each time."
      : "";
    const clients = mcpLaunch.clients(spec).map((row) => ({
      ...row,
      ...(portableNote ? { note: [row.note, portableNote].filter(Boolean).join(" ") } : {}),
      text: typeof row.body === "string" ? row.body : JSON.stringify(row.body, null, 2),
    }));
    return { ok: true, clients, presets: mcpLaunch.PRESETS, launcher: spec.launcher };
  }
  if (action === "write-config") {
    const spec = mcpLauncherSpec();
    return mcpLaunch.writeClientConfig({
      id: String(body.id || ""),
      spec,
      workspace: getWorkspaceRoot(),
    });
  }
  return mcpServer.handleDesk(body, {
    workspace: getWorkspaceRoot(),
    deps: mcpDeskDeps(),
    paidAccess: billingPolicy.paidUnlocked(billingState()).allowed === true,
    fetchImpl: (url, init) => fetch(url, { signal: AbortSignal.timeout(15_000), ...init }),
  });
});

// ---- Startup orchestration (scan → services → verify → readiness) ----------
// One canonical flow, run at boot and re-runnable from the UI. `lastStartup`
// is the single source of truth every screen reads, so a rerun keeps the whole
// app synchronized.
let lastStartup = null;
let startupJob = null;

/** Resolves when the plugins have registered their capabilities: the background part of the startup flow waits for it. */
let startupGate = Promise.resolve();

/** The folder the two early stages ("Detecting workspace", "Loading persistent state") already reported, or undefined. */
let earlyWorkspaceReport;

/** True once for the folder that was already reported before the kernel started, so the startup flow does not say it twice. */
function takeEarlyWorkspaceReport(root) {
  const reported = earlyWorkspaceReport !== undefined && earlyWorkspaceReport === (root || null);
  earlyWorkspaceReport = undefined;
  return reported;
}

function startupContext() {
  return {
    workspaceRoot: getWorkspaceRoot(),
    workspaceReported: takeEarlyWorkspaceReport(getWorkspaceRoot()),
    backgroundGate: startupGate,
    // "FRIDAY ready" does not wait for the plugins or the engines: the essential report goes out as soon as it is known.
    onEssential: (report) => {
      lastStartup = report;
      send("startup:state", report);
    },
    autoStartEngines: scheduler.policy().autoStartEngines,
    boot,
    log,
    listCapabilities: () => capabilityIndex.list(capabilityRoots()),
    engineStatus: () => modelsApi.engineStatus(),
    startEngine: (id) => modelsApi.startEngine(id),
    // The same wait as the kernel follower (a small PC gets longer): a slow import is waited for, not reported as a
    // blocker after 15 s. A kernel that is known to have failed or died answers false at once.
    kernelAlive: () => waitForKernel(kernelWait.startBudgetMs(scheduler.tier())),
    routableModels: async () => (await refreshRoutable(true)).models.length,
  };
}

function runStartup() {
  // Never two passes at once — a second caller joins the running one.
  if (startupJob) return startupJob;
  startupJob = startupFlow
    .runStartupFlow(startupContext())
    .then((report) => {
      lastStartup = report;
      send("startup:state", report);
      // Models the flow just brought online must reach the kernel too.
      if (report.modelsAvailable) void syncKernelModels(true);
      return report;
    })
    .catch((error) => {
      const failed = {
        at: Date.now(),
        ready: false,
        state: "blocked",
        blockers: [String(error?.message || error)],
        warnings: [],
        services: [],
      };
      lastStartup = failed;
      send("startup:state", failed);
      return failed;
    })
    .finally(() => {
      startupJob = null;
    });
  return startupJob;
}

// ---- Realtime speech engine on this PC (the pipe only; the renderer decides whether a session may start) ----
const realtimeSessions = require("./realtime-session.cjs").createRealtimeSessions();
/** Live models that just refused for a used-up limit or are gone: the next start takes the next one. */
const liveModelRest = require("./realtime-session.cjs").createModelRest();
/** A reloaded page has lost its session: the connection it left behind would refuse every later start. */
const realtimePages = new WeakSet();
function closeWithPage(sender) {
  if (realtimePages.has(sender)) return;
  realtimePages.add(sender);
  for (const gone of ["did-navigate", "render-process-gone"])
    sender.on(gone, () => {
      realtimeSessions.closeAll();
      geminiEar.closeAll();
    });
}
/**
 * Close every realtime voice session and the streaming ear, and drop the resumption handles (privacy on, Stop
 * everything, leaving Auto).
 */
/** Counts the closes, so a start that was still reading the model list opens nothing after a stop. */
let realtimeCloses = 0;
function closeRealtimeVoice() {
  realtimeCloses += 1;
  try {
    geminiEar.closeAll();
    if (realtimeSessions.count() > 0) realtimeSessions.closeAll({ forget: true });
    else realtimeSessions.forgetResume();
  } catch {
    /* no session open */
  }
}
ipcMain.handle("realtime:open", (e, id, url) =>
  realtimeSessions.start(String(id || ""), String(url || ""), {
    onOpen: () => e.sender.send("realtime:opened", { id }),
    onEvent: (event) => e.sender.send("realtime:event", { id, event }),
    onClose: (reason, info) =>
      e.sender.send("realtime:closed", {
        id,
        reason,
        code: info?.code || 0,
        detail: info?.reason || "",
      }),
  }),
);
// A cloud session sends microphone audio off this PC. The renderer gate decides first; these conditions are checked
// again here (electron/realtime-session.cjs cloudOpenGate: consent, Keep speech on this PC, the billing firewall per
// model), and the key is read here, so the renderer never holds it. A Gemini Live model the billing record proves free
// passes without the paid unlock; an empty model is the newest free-proven Live model the provider lists today.
ipcMain.handle("realtime:open-cloud", async (e, id, providerId, model, consent) => {
  const provider = String(providerId || "");
  if (consent !== true)
    return { ok: false, error: "you have not said yes to sending audio for this session" };
  if (voicePrivacyOn())
    return { ok: false, code: "privacy", error: "Keep speech on this PC is on" };
  const key = modelsApi.readKeys(keyStoreRoot())?.[provider] || null;
  if (!key) return { ok: false, code: "no-key", error: "no provider key is saved" };
  const isFree = (p, m) => require("./model-access.cjs").modelFreeOnEvidence(p, m);
  let wanted = String(model || "").trim();
  if (!wanted && provider === "gemini") {
    const since = realtimeCloses;
    const found = await geminiLiveModels(key, isFree);
    if (since !== realtimeCloses) return { ok: false, error: "stopped" };
    if (found.error) return { ok: false, code: found.code, error: found.error };
    wanted = found.models.find((id) => !liveModelRest.resting(id)) || "";
    if (!wanted && found.models.length)
      return {
        ok: false,
        code: "quota-provider",
        error: "the free limit of every live model is used up for now",
      };
    if (!wanted) return { ok: false, code: "no-free-model", error: "no free live model is listed" };
  }
  const gate = require("./realtime-session.cjs").cloudOpenGate({
    consent,
    privacyOn: voicePrivacyOn(),
    paid: paidSpeechUnlocked(),
    provider,
    model: wanted,
    isFree,
  });
  if (!gate.ok) return { ok: false, error: gate.error };
  if (gate.free === false) recordModelSpend({ modelId: `${provider}:${wanted}`, usd: null });
  closeWithPage(e.sender);
  return realtimeSessions.startCloud(String(id || ""), provider, wanted, key, {
    onOpen: () => e.sender.send("realtime:opened", { id }),
    onEvent: (event) => {
      if (event?.type === "response.done") liveModelRest.worked(wanted);
      e.sender.send("realtime:event", { id, event });
    },
    onClose: (reason, info) => {
      liveModelRest.note(wanted, require("./realtime-session.cjs").closedForModel(info));
      e.sender.send("realtime:closed", {
        id,
        reason,
        code: info?.code || 0,
        detail: info?.reason || "",
      });
    },
  });
});
/** The list a Live start picks from, kept for ten minutes so a reconnect does not wait for it. */
let geminiLiveList = { key: "", rows: null, at: 0 };
/**
 * The Gemini Live models the provider lists today that the billing record proves free, best first (realtime-session.cjs
 * pickLiveModels), read with the key in a header, never in the address. A list that cannot be read says why, so a refused
 * key or a used-up limit is never shown as "no model".
 * @returns {Promise<{ models: string[], error?: string, code?: string }>}
 */
async function geminiLiveModels(key, isFree) {
  const pick = (rows) =>
    require("./realtime-session.cjs").pickLiveModels(rows, (m) => isFree("gemini", m));
  if (geminiLiveList.key === key && Date.now() - geminiLiveList.at < 10 * 60_000)
    return { models: pick(geminiLiveList.rows) };
  try {
    const res = await fetch(
      "https://generativelanguage.googleapis.com/v1beta/models?pageSize=200",
      {
        headers: { "x-goog-api-key": key },
        signal: AbortSignal.timeout(4_000),
      },
    );
    if (res.status === 400 || res.status === 401 || res.status === 403)
      return { models: [], code: "key-refused", error: "the provider refused the saved key" };
    if (res.status === 429)
      return { models: [], code: "quota-provider", error: "the provider's limit is used up" };
    if (!res.ok)
      return { models: [], code: "dropped", error: `the provider answered ${res.status}` };
    const json = await res.json();
    const rows = json?.models || json?.data;
    if (!Array.isArray(rows))
      return { models: [], code: "dropped", error: "the provider's model list could not be read" };
    if (geminiLiveList.key !== key) liveModelRest.clear(); // another key has limits of its own
    geminiLiveList = { key, rows, at: Date.now() };
    return { models: pick(rows) };
  } catch (error) {
    return error?.name === "TimeoutError"
      ? { models: [], code: "timeout", error: "the provider did not answer in time" }
      : { models: [], code: "offline", error: "the provider could not be reached" };
  }
}
ipcMain.handle("realtime:send", (_e, id, event) => realtimeSessions.send(String(id || ""), event));
ipcMain.handle("realtime:close", (_e, id) => realtimeSessions.close(String(id || "")));

// ---- Cloud speech (Sarvam, Azure Speech): requests are made here so a key never reaches the renderer ----
const voiceCloud = require("./voice-cloud.cjs");
// Uploads the speech engine makes (OpenAI and Groq ears, which use the Models key) are counted here against the
// owner's daily, monthly and audio-minute limits; the count survives a restart.
const earUsageFile = () => paths.file("config", "voice-ear-usage.json");
const earUsage = require("./voice-ear-usage.cjs").createEarUsage({
  load: () => JSON.parse(fs.readFileSync(earUsageFile(), "utf8")),
  save: (rows) => {
    fs.promises.writeFile(earUsageFile(), JSON.stringify(rows)).catch(() => {});
  },
});
const voiceCloudApi = voiceCloud.createVoiceCloud({
  paidUnlocked: () => paidSpeechUnlocked().allowed === true,
  paidReason: () => paidSpeechUnlocked().reason,
  getSecret: (id) => require("./credentials.cjs").getSecret(keyStoreRoot(), id),
  hasModelKey: (id) => Boolean(modelsApi.readKeys(keyStoreRoot())?.[String(id || "")]),
  // The Gemini speaker uses the Models key, read here in main only; the billing firewall is asked per model.
  getModelKey: (id) => modelsApi.readKeys(keyStoreRoot())?.[String(id || "")] || "",
  modelIsFree: (provider, model) =>
    require("./model-access.cjs").modelFreeOnEvidence(String(provider || ""), String(model || "")),
  earUsage,
  prefs: () => settingsCache.get(paths.preferencesFile(), null)?.voice || {},
});
loadHooks.afterLoad("stt", (engine) =>
  engine.setOwnEar(() => settingsCache.get(paths.preferencesFile(), null)?.voice?.ownEar || ""),
);
/** Her own voice says a fixed Hinglish line: what an own ear is tested with. */
const ownEarTestClip = () => fs.readFileSync(kernelFile("voices", "friday.wav"));
ipcMain.handle("voice:own-ear", async (_e, name) => {
  if (!name) return { ok: true, ...stt.ownEarStatus() };
  if (governor?.status?.().halted) return { ok: false, error: "Stop everything is on" };
  try {
    return await stt.testOwnEar(String(name), ownEarTestClip());
  } catch (error) {
    return { ok: false, error: String(error?.message || error) };
  }
});
loadHooks.afterLoad("stt", (engine) =>
  engine.setCloudGate((provider, facts) => {
    const answer = voiceCloudApi.gate(String(provider || ""), "ear", facts);
    return { ok: answer.ok === true, reason: answer.ok === true ? "" : String(answer.error || "") };
  }),
);
// The voice engine mode (Local, Cloud, Hybrid, Auto): read from the saved voice preferences, only ever narrowing the
// gate above. The speech engine takes the route and the one cloud ear the gate knows (Sarvam); the status row set
// for Settings > Voice is answered below.
const voiceModeApi = require("./voice-mode.cjs").createVoiceMode({
  prefs: () => settingsCache.get(paths.preferencesFile(), null)?.voice || {},
  // Auto lets a cloud ear fill in only while this PC's ear is loading, failed or slow: read from its last status.
  localEar: () =>
    loadHooks.isLoaded("stt") && lastEarStatus
      ? require("./voice-mode.cjs").localEarState(lastEarStatus)
      : null,
  paidUnlocked: () => paidSpeechUnlocked().allowed === true,
  paidReason: () => paidSpeechUnlocked().reason,
  costsMoney: (id) => voiceCloud.PAID_PROVIDERS.has(String(id || "")),
  // A lane is Ready only when the gate the speech engine itself asks says yes (the same quota, approval and key checks).
  realGate: (id, stage) => voiceCloudApi.gate(String(id || ""), stage),
  laneHealth: () => (loadHooks.isLoaded("stt") ? stt.cloudEarLanes() : {}),
  hasCloudKey: (id) => {
    const secretId = voiceCloud.SECRET_IDS[String(id || "")];
    try {
      if (secretId) return require("./credentials.cjs").hasSecret(keyStoreRoot(), secretId);
      return Boolean(modelsApi.readKeys(keyStoreRoot())?.[String(id || "")]);
    } catch {
      return false;
    }
  },
  localState: async () => {
    const [ear, voice] = await Promise.all([
      stt.status(false, { localOnly: true }).catch(() => null),
      neuralVoice.chainStatus().catch(() => null),
    ]);
    return {
      stt: ear
        ? {
            engine: String(ear.engine || ""),
            ready: ear.ready === true,
            available: ear.available === true,
            model: String(ear.model || ""),
            moonshine: ear.moonshineReady === true,
            windowsSpeech: ear.windowsSpeech === true,
            hinglishEar: ear.hinglishEarTrelisReady === true,
            ownEars: ear.ownEars && typeof ear.ownEars === "object" ? ear.ownEars : null,
            streamAuto:
              ear.streamAuto && typeof ear.streamAuto === "object" ? ear.streamAuto : null,
          }
        : null,
      tts: voice,
    };
  },
});
loadHooks.afterLoad("stt", (engine) => {
  engine.setRoute(() => voiceModeApi.mode());
  engine.setSarvamLane(voiceCloudApi);
  // No route to the internet skips a cloud ear at once; every upload is counted against the owner's limits.
  engine.setCloudSupport({
    offline: () => netStatus.isOffline(),
    record: (provider, minutes) => earUsage.record(String(provider || ""), minutes),
  });
});
ipcMain.handle("voice:mode-status", () => voiceModeApi.status());

// The voice test: her voice into memory, that sound to the ear in use, one short question to the voice brain, each with
// its real time (electron/voice-turn-test.cjs). No microphone, nothing played, nothing stored.
const voiceTurnTest = require("./voice-turn-test.cjs").createVoiceTurnTest({
  halted: () => Boolean(governor?.status?.().halted),
  private: () => settingsCache.get(paths.preferencesFile(), null)?.voice?.privacyMode === true,
  speakLocal: (request, onFrame) => neuralVoice.speakPcmStream(request, onFrame),
  speakCloud: (provider, request, onAudio) => voiceCloudApi.speak(provider, request, onAudio),
  speakEdge: async (line) => {
    const out = await neuralVoice.speak({ text: line, voice: "hi-IN-SwaraNeural" });
    return { ...out, ok: Boolean(out?.audioBase64), engine: "edge" };
  },
  transcribe: (request) => stt.transcribe(request),
  spareClip: () => {
    try {
      const wav = fs.readFileSync(kernelFile("voices", "friday.wav"));
      return { pcm: wav.subarray(44), sampleRate: 24000 };
    } catch {
      return null;
    }
  },
  think: (question, onText) => askForTest(question, onText),
  thinker: async ({ routeMode }) => {
    const [first] = await resolveChatModels([], "chat", routeMode || null, {
      surface: "voice",
      lane: "full",
    });
    return {
      cloud: Boolean(first) && !modelAccess.isLocalModel(first),
      model: first?.label || first?.meta?.modelName || first?.id || "",
    };
  },
});

/** One spoken question through the real chat road of a voice turn; kept nowhere, no tools. */
function askForTest({ prompt, system, routeMode, limitMs }, onText) {
  const requestId = `voice-test-${require("node:crypto").randomUUID()}`;
  return new Promise((resolve) => {
    let by = null;
    const end = (answer) => {
      clearTimeout(limit);
      chatWatchers.delete(requestId);
      resolve(answer);
    };
    const limit = setTimeout(() => {
      stopChat(requestId);
      end({ ok: false, error: "the model did not answer in time" });
    }, limitMs);
    chatWatchers.set(requestId, (channel, event) => {
      if (channel === "chat:delta" && event.text) {
        by = event.modelId || by;
        onText(event.text);
      } else if (channel === "chat:done") {
        const id = event.modelId || by || "";
        end({
          ok: event.cancelled !== true,
          model: event.answeredBy?.display || id,
          local: event.answeredBy ? event.answeredBy.badge === "LOCAL" : true,
        });
      } else if (channel === "chat:error") end({ ok: false, error: event.error });
    });
    void startChat({
      requestId,
      sessionId: requestId,
      prompt,
      // The fixed head of her real spoken prompt when there is one, laid out as in a real turn, so the time is the real one.
      system: readSettings().spokenPromptHead
        ? `${readSettings().spokenPromptHead}\n\n${require("./model-prewarm.cjs").SPOKEN_NOTES}`
        : system,
      draft: true,
      routingSurface: "voice",
      lane: "full",
      ...(routeMode ? { routeMode } : {}),
    }).then(
      () => setTimeout(() => end({ ok: false, error: "no model answered" }), 500),
      (error) => end({ ok: false, error: String(error?.message || error) }),
    );
  });
}
ipcMain.handle("voice:turn-test", (_e, payload) =>
  payload?.preview === true
    ? voiceTurnTest.preview(payload)
    : voiceTurnTest.run(payload || {}, (stage) => send("voice:turn-test-stage", { stage })),
);
ipcMain.handle("voice-cloud:speak", (e, provider, request) => {
  const stream = String(request?.stream || "");
  if (!/^[A-Za-z0-9-]{1,40}$/.test(stream))
    return voiceCloudApi.speak(String(provider || ""), request);
  // The same frames the local voice sends while it speaks (voice:neural-speak-stream): one player hears both.
  let n = 0;
  return voiceCloudApi.speak(String(provider || ""), request, ({ pcm, sampleRate }) => {
    if (e.sender.isDestroyed()) return false;
    e.sender.send("voice:pcm-frame", { stream, n, pcm, sampleRate, engine: String(provider) });
    n += 1;
    return true;
  });
});
// Voice names a keyed provider offers (read at run time through the same gate as speaking; no text or audio is sent).
ipcMain.handle("voice-cloud:list-voices", (_e, provider) =>
  voiceCloudApi.listVoices(String(provider || "")),
);
ipcMain.handle("voice-cloud:transcribe", (_e, provider, request) =>
  voiceCloudApi.transcribe(String(provider || ""), request),
);
// Streaming speech (Sarvam realtime speech-to-text and text-to-speech). The address is built in sarvam-stream.cjs
// from a kind and a validated option set; the key is read here by the voice-cloud gate and never leaves this process.
const sarvamStreams = require("./sarvam-stream.cjs").createSarvamStreams({
  gate: (provider, stage) => voiceCloudApi.gate(provider, stage),
});
// The streaming ear of the Gemini key (electron/gemini-ear.cjs): the same calls and events, asked for by
// `options.provider`. The newest live ear the provider lists that is proven free is taken at each opening.
const geminiEar = require("./gemini-ear.cjs").createGeminiEar({
  gate: (facts) => voiceCloudApi.gate("gemini", "ear", facts),
  model: async (key) =>
    require("./realtime-session.cjs").pickLiveEar(await voiceCloudApi.geminiRows(key), (id) =>
      require("./model-access.cjs").modelFreeOnEvidence("gemini", id),
    ),
});
// The answer is sent when the socket has really opened (or failed to), so "ok" means "a connection exists", not
// "the request was accepted": a renderer that sent text on an accepted-but-still-connecting socket lost it.
// A live speech stream is interactive traffic: bulk downloads are paced from open to close.
const voiceStreamNet = new Map();
const endVoiceStreamNet = (streamId) => {
  voiceStreamNet.get(streamId)?.end();
  voiceStreamNet.delete(streamId);
};
ipcMain.handle("voice-stream:open", async (e, id, kind, options) => {
  const streamId = String(id || "");
  const asked = options && typeof options === "object" ? options : {};
  const handlers = {
    onOpen: () => e.sender.send("voice-stream:opened", { id }),
    onEvent: (event) => {
      voiceStreamNet.get(streamId)?.touch();
      e.sender.send("voice-stream:event", { id, event });
    },
    onClose: (info) => {
      endVoiceStreamNet(streamId);
      e.sender.send("voice-stream:closed", { id, ...info });
    },
  };
  if (asked.provider === "gemini") {
    if (kind !== "stt") return { ok: false, error: "that provider has no speech stream here" };
    closeWithPage(e.sender);
    const heard = await geminiEar.open(streamId, asked, handlers);
    if (!heard.ok) return heard;
    if (governor) voiceStreamNet.set(streamId, governor.netBegin("voice"));
    return { ...heard, opened: true };
  }
  const started = sarvamStreams.open(streamId, String(kind || ""), asked, handlers);
  if (!started.ok) return started;
  endVoiceStreamNet(streamId);
  if (governor) voiceStreamNet.set(streamId, governor.netBegin("voice"));
  const opened = await sarvamStreams.whenOpen(streamId);
  return opened.ok ? { ...started, opened: true } : { ok: false, error: opened.error };
});
// Every clause is classified here, in the main process, before it reaches the socket (a sensitive one stays local).
const sendStream = voiceCloud.guardedStreamSend(voiceCloudApi, sarvamStreams);
ipcMain.handle("voice-stream:send", (_e, id, message) =>
  geminiEar.has(String(id || ""))
    ? geminiEar.send(String(id || ""), message)
    : sendStream(String(id || ""), message),
);
ipcMain.handle("voice-stream:close", (_e, id) => {
  endVoiceStreamNet(String(id || ""));
  if (geminiEar.has(String(id || ""))) return geminiEar.close(String(id || ""));
  return sarvamStreams.close(String(id || ""));
});
ipcMain.handle("voice-cloud:key-status", () => {
  const credentials = require("./credentials.cjs");
  const saved = Object.fromEntries(
    Object.entries(voiceCloud.SECRET_IDS).map(([provider, id]) => [
      provider,
      credentials.hasSecret(keyStoreRoot(), id),
    ]),
  );
  // Gemini speaks and hears with the key of the Models page: only whether it is there is said.
  let models = {};
  try {
    models = modelsApi.readKeys(keyStoreRoot()) || {};
  } catch {
    models = {};
  }
  for (const provider of voiceCloud.MODEL_KEY_SPEAKERS) saved[provider] = Boolean(models[provider]);
  return saved;
});
ipcMain.handle("voice-cloud:save-key", async (_e, provider, key) => {
  const id = voiceCloud.SECRET_IDS[String(provider || "")];
  if (!id) return { ok: false, error: "that provider has no speech connection here" };
  const value = String(key ?? "").trim();
  if (value.length > 512) return { ok: false, error: "that key is too long" };
  const saved = await require("./credentials.cjs").setSecret(keyStoreRoot(), id, value);
  return saved?.ok === false
    ? { ok: false, error: saved.error }
    : { ok: true, stored: value.length > 0 };
});

ipcMain.handle("startup:state", () => lastStartup);
ipcMain.handle("startup:run", () => runStartup());

// ---- FRIDAY's own skills ----------------------------------------------------
ipcMain.handle("skills:list", () => fridaySkills.list(capabilityRoots()));
ipcMain.handle("skills:read", (_e, id) => fridaySkills.read(capabilityRoots(), id));
// The skills' own names for what the life cycle of every kind does (toolpacks:*): the same window check, one change at a
// time, and a changed skill is on again only after its check.
ipcMain.handle(
  "skills:write",
  toolLifeHandler((skill, options) =>
    oneToolChange(`skills/custom/${skill?.id || skill?.name || ""}`, async () => {
      const written = fridaySkills.write(capabilityRoots(), skill || {}, {
        replace: options?.replace === true,
      });
      return written.ok ? checkChangedTool(written.id, written) : written;
    }),
  ),
);
ipcMain.handle(
  "skills:remove",
  toolLifeHandler((id) =>
    oneToolChange(id, () => {
      const removed = fridaySkills.remove(capabilityRoots(), id);
      if (removed.ok) send("capabilities:changed", { id: removed.id });
      return removed;
    }),
  ),
);
ipcMain.handle(
  "skills:rollback",
  toolLifeHandler((id) =>
    oneToolChange(id, async () => {
      const put = fridaySkills.rollback(capabilityRoots(), id);
      return put.ok ? checkChangedTool(put.id, put) : put;
    }),
  ),
);
ipcMain.handle(
  "skills:set-enabled",
  toolLifeHandler((id, enabled) => {
    const done = fridaySkills.setEnabled(capabilityRoots(), id, enabled);
    if (done.ok) send("capabilities:changed", { id: done.skill?.capabilityId || String(id || "") });
    return done;
  }),
);
ipcMain.handle(
  "skills:verify",
  toolLifeHandler((candidate) => fridaySkills.verifyCandidate(getWorkspaceRoot(), candidate || {})),
);
/**
 * An added item of any kind that asked for the internet owes the question every added tool owes (tools.cjs
 * firstRunPending): FRIDAY cannot tell what it sends, so its first run asks once although its code only reads. `online`:
 * this very action goes online, whatever the item's own list of permissions says.
 */
function firstRunRisk(id, risk, online = false) {
  const item = capabilityIndex.getById(capabilityRoots(), id);
  const asks = online && item ? { ...item, permissions: ["network"] } : item;
  return fridayTools.firstRunPending(getWorkspaceRoot(), asks)
    ? capabilityIndex.maxRisk(risk, "write")
    : risk;
}
ipcMain.handle("skills:invoke", async (event, id, input, options) => {
  const roots = capabilityRoots();
  const args = input && typeof input === "object" && !Array.isArray(input) ? input : {};
  const skill = fridaySkills.find(roots, id);
  // The tier of exactly this call: a script of an instruction skill has its own.
  const risk = firstRunRisk(skill?.capabilityId, fridaySkills.riskOf(roots, id, args));
  const trigger = ["chat", "voice", "page", "schedule", "event", "agent", "workflow"].includes(
    options?.trigger,
  )
    ? options.trigger
    : "page";
  // Only FRIDAY's own window may try a skill that is off; any other call to one ends here, before any question.
  const allowDisabled =
    (Boolean(options && options.allowDisabled) && fromMainWindow(event)) ||
    workflowCovers(options, "skill", skill?.capabilityId || id);
  if (skill && !skill.enabled && !allowDisabled)
    return { ok: false, id: skill.id, disabled: true, error: "Skill is disabled." };
  // The one gate: the owner's rules, the autonomy dial and Stop everything apply here as to every tool call.
  const verdict = await gateToolCall(skill?.id || String(id || ""), risk, args, {
    policyKeys: skill ? [skill.capabilityId, String(id)] : [],
  });
  if (!verdict.allowed) {
    const refused = { ok: false, error: verdict.reason, denied: true, risk: verdict.risk };
    if (verdict.halted) refused.halted = true;
    if (verdict.timedOut) refused.timedOut = true;
    if (skill)
      recordCatalogRun({
        at: Date.now(),
        id: skill.capabilityId,
        risk,
        trigger,
        decision: "deny",
        ok: false,
        error: verdict.reason,
      });
    return refused;
  }
  return fridaySkills.invoke(roots, id, args, {
    allowDisabled,
    // The owner's own Test may try one that was never checked (in the sandbox, as every run).
    test: options?.test === true && fromMainWindow(event),
    trigger,
    decision: verdict.asked ? "asked" : "allow",
    onRun: recordCatalogRun,
  });
});

ipcMain.handle("toolpacks:list", () => fridayTools.list(capabilityRoots()));
// Tests a draft in a throwaway folder: `{ tree, pack }` of any kind by its runtime's own check, or a tool's code once.
ipcMain.handle("toolpacks:verify", (_e, candidate) =>
  candidate && typeof candidate === "object" && capabilityKinds.treeOf(candidate.tree)
    ? capabilityVerify.verifyCandidate(
        { root: getWorkspaceRoot(), roots: capabilityRoots() },
        { tree: candidate.tree, pack: candidate.pack },
      )
    : fridayTools.verifyCandidate(getWorkspaceRoot(), candidate || {}),
);
/** True only for a call from FRIDAY's own main window (not the Browser, a pop-out or any other page). */
function fromMainWindow(event) {
  const target = liveWin();
  return Boolean(target && event && event.sender === target.webContents);
}

// ------------------------------------------------------- the life of a tool the owner added (tool-lifecycle.cjs) --
// Read, save, versions, a copy, a zip, an update from where it came from, its own settings and keys. Only FRIDAY's own
// window may ask, one change per tool runs at a time, and a changed tool is on again only after its sandbox check.
const toolLifecycle = lazyModule(() => require("./tool-lifecycle.cjs"));
const toolLifeContext = () => ({ ...capabilityRoots(), keyRoot: keyStoreRoot() });
const ONLY_TOOLS_PAGE = "Only FRIDAY's own window can do this.";

/** One lifecycle channel: the sender check, and every failure as a plain `{ ok: false, error }`. */
function toolLifeHandler(run) {
  return async (event, ...args) => {
    if (!fromMainWindow(event)) return { ok: false, error: ONLY_TOOLS_PAGE };
    try {
      return await run(...args);
    } catch (error) {
      return { ok: false, error: String(error?.message || error) };
    }
  };
}

/** The answer of a change that wrote a tool: its sandbox check decides, and a version that was put back is named. */
async function checkChangedTool(id, answer) {
  send("capabilities:changed", { id });
  const verification = await verifyInstalledCapability(id);
  if (verification.ok) return { ...answer, ok: true, verification };
  const back = verification.restored;
  return {
    ...answer,
    ok: false,
    verification,
    ...(back ? { restored: true, version: back.version } : {}),
    error: `${verification.error || "The sandbox test failed."}${
      back ? ` Version ${back.version} is back in its place.` : " It stays off."
    }`,
  };
}

// Writes the files with every switch off. The caller then runs capabilities:verify, which turns the safe actions on or
// puts the previous version back.
ipcMain.handle(
  "toolpacks:write",
  toolLifeHandler((pack, options) => {
    const body = pack && typeof pack === "object" ? pack : {};
    const tree = capabilityKinds.treeOf(body.tree) || "tools";
    const place = body.segment || body.category || "custom";
    return oneToolChange(`${tree}/${place}/${body.id || body.name || ""}`, () => {
      const how = {
        replace: options?.replace === true,
        ...(typeof options?.reason === "string" ? { reason: options.reason.slice(0, 200) } : {}),
      };
      const written =
        tree === "tools"
          ? fridayTools.write(capabilityRoots(), body, how)
          : capabilityIndex.installPack(capabilityRoots(), body, tree, {
              ...how,
              bump: true,
              fallbackSource: { type: body.provenance === "forge" ? "forge" : "dialog" },
            });
      if (written.ok) send("capabilities:changed", { id: written.id });
      return written;
    });
  }),
);
ipcMain.handle(
  "toolpacks:read",
  toolLifeHandler((id) => toolLifecycle.readPack(String(id || ""), toolLifeContext())),
);
ipcMain.handle(
  "toolpacks:versions",
  toolLifeHandler((id) => toolLifecycle.listVersions(String(id || ""), toolLifeContext())),
);
ipcMain.handle(
  "toolpacks:restore",
  toolLifeHandler((id, stamp) =>
    oneToolChange(id, async () => {
      const put = toolLifecycle.restoreVersion(
        String(id || ""),
        String(stamp || ""),
        toolLifeContext(),
      );
      if (!put.ok) return put;
      // A removed item that came back as it was needs no new check.
      if (put.needsVerification === false) {
        send("capabilities:changed", { id: put.id });
        return put;
      }
      return checkChangedTool(put.id, { id: put.id, version: put.version });
    }),
  ),
);
ipcMain.handle(
  "toolpacks:duplicate",
  toolLifeHandler(async (id, name) => {
    const copy = toolLifecycle.duplicatePack(
      String(id || ""),
      String(name || ""),
      toolLifeContext(),
    );
    if (!copy.ok) return copy;
    const checked = await oneToolChange(copy.id, () => checkChangedTool(copy.id, copy));
    // The copy is there either way; a failed check is told beside it, as for an import.
    return { ok: true, id: copy.id, name: copy.name, verification: checked.verification };
  }),
);
ipcMain.handle(
  "toolpacks:export",
  toolLifeHandler(async (id) => {
    const tool = toolLifecycle.readPack(String(id || ""), toolLifeContext());
    if (!tool.ok) return tool;
    if (!tool.editable)
      return { ok: false, error: "This one ships with FRIDAY. Duplicate it first." };
    const picked = await dialog.showSaveDialog(liveWin(), {
      title: `Export ${capabilityKinds.kindOf(tool.id).noun}`,
      defaultPath: path.join(app.getPath("documents"), `${tool.id.split("/").pop()}.zip`),
      filters: [{ name: "Zip", extensions: ["zip"] }],
    });
    if (picked.canceled || !picked.filePath) return { ok: false, cancelled: true };
    const file = /\.zip$/i.test(picked.filePath) ? picked.filePath : `${picked.filePath}.zip`;
    return toolLifecycle.exportPack(tool.id, file, toolLifeContext());
  }),
);
ipcMain.handle(
  "toolpacks:template",
  toolLifeHandler(async (kind, language) => {
    const { noun } = capabilityKinds.kindOf(kind) || capabilityKinds.KINDS.tools;
    const picked = await dialog.showOpenDialog(liveWin(), {
      title: `Save a sample ${noun} in this folder`,
      properties: ["openDirectory", "createDirectory"],
    });
    if (picked.canceled || !picked.filePaths?.[0]) return { ok: false, cancelled: true };
    return toolLifecycle.writeTemplate(String(kind || "js"), picked.filePaths[0], language);
  }),
);
ipcMain.handle(
  "toolpacks:open-folder",
  toolLifeHandler(async (id) => {
    const added = toolLifecycle.addedDir(toolLifeContext(), String(id || "").split("#")[0]);
    if (!added) return { ok: false, error: "Only something you added has a folder to open." };
    const problem = await shell.openPath(added);
    return problem ? { ok: false, error: problem } : { ok: true };
  }),
);

/** The installed tool and what its source has now: `{ ok, tool, latest, diff }`, or why it cannot be looked up. */
async function toolAtItsSource(id) {
  const tool = toolLifecycle.readPack(String(id || ""), toolLifeContext());
  if (!tool.ok) return tool;
  if (!tool.editable) return { ok: false, error: "This one is updated with FRIDAY itself." };
  const latest = await toolSources().latest(tool.id, tool.source?.url ? tool.source : tool.home, {
    version: tool.version,
  });
  if (!latest.ok) return latest;
  return { ok: true, tool, latest, diff: toolPack.diffPacks(tool.manifest, latest.pack) };
}
ipcMain.handle(
  "toolpacks:check-update",
  toolLifeHandler(async (id) => {
    const found = await toolAtItsSource(id);
    if (!found.ok) return found;
    const { tool, latest, diff } = found;
    return {
      ok: true,
      available: latest.changed,
      current: tool.version,
      latest: String(latest.pack.version || ""),
      diff,
      source: tool.source,
    };
  }),
);
ipcMain.handle(
  "toolpacks:update-from-source",
  toolLifeHandler((id) =>
    oneToolChange(id, async () => {
      const found = await toolAtItsSource(id);
      if (!found.ok) return found;
      const { tool, latest, diff } = found;
      if (!latest.changed) return { ok: true, version: tool.version, diff, unchanged: true };
      const [tree, segment, slug] = tool.id.split("/");
      const written = capabilityIndex.installPack(
        capabilityRoots(),
        {
          ...latest.pack,
          tree,
          id: slug,
          slug,
          segment,
          ...(tree === "tools" ? { category: segment } : {}),
        },
        tree,
        {
          replace: true,
          source: latest.source,
          reason: "Before an update from its source",
          provenance: tool.manifest.provenance,
        },
      );
      if (!written.ok) return written;
      return checkChangedTool(written.id, { id: written.id, version: written.version, diff });
    }),
  ),
);
ipcMain.handle(
  "toolpacks:import-paths",
  toolLifeHandler((paths, kind) => {
    const tree = capabilityKinds.treeOf(kind) || "tools";
    return require("./tool-desk.cjs").importPaths(paths, {
      workspaceRoot: getWorkspaceRoot(),
      tree,
      install: (file, source) => installClassifiedSource(file, tree, { source }),
    });
  }),
);
// Try runs a safe action on its own example: the sample files that example names are put in <workspace>/samples first.
ipcMain.handle(
  "toolpacks:example",
  toolLifeHandler((example) =>
    require("./tool-samples.cjs").prepareExample(example, { root: getWorkspaceRoot() }),
  ),
);
// The page takes the desk calls of a running toolkit, each once, and answers from the owner's own tasks and books.
ipcMain.handle(
  "desk:take",
  toolLifeHandler(() => ownerDesk.take()),
);
ipcMain.handle(
  "desk:answer",
  toolLifeHandler((id, answer) => ownerDesk.answer(id, answer)),
);
ipcMain.handle(
  "toolpacks:reliability-reset",
  toolLifeHandler((id) => {
    const done = fridayTools.resetReliability(getWorkspaceRoot(), String(id || ""));
    if (done.ok) {
      send("toolpacks:runs-changed", { at: Date.now() });
      scheduleToolCatalogPush();
    }
    return done;
  }),
);
ipcMain.handle(
  "toolpacks:warnings-clear",
  toolLifeHandler((id) => {
    const done = toolLifecycle.clearToolWarnings(String(id || ""), toolLifeContext());
    if (done.ok) send("capabilities:changed", { id: done.id });
    return done;
  }),
);
ipcMain.handle(
  "toolpacks:pack-settings",
  toolLifeHandler((id) => toolLifecycle.toolSettings(String(id || ""), toolLifeContext())),
);
ipcMain.handle(
  "toolpacks:pack-settings-set",
  toolLifeHandler((id, patch) =>
    toolLifecycle.setToolSettings(String(id || ""), patch, toolLifeContext()),
  ),
);
// A key goes in and never comes out: the answer says only whether the tool has it.
ipcMain.handle(
  "toolpacks:secret-grant",
  toolLifeHandler((id, secretId, value) =>
    toolLifecycle.grantToolSecret(
      String(id || ""),
      String(secretId || ""),
      typeof value === "string" ? value : "",
      toolLifeContext(),
    ),
  ),
);

/**
 * Which toolkit and action one catalog call means. tools.cjs `resolveAction` is the one resolver (an exact id, `T#a`,
 * a legacy id with its preset or its input-picked action, a short id), so the action the gate weighs is the action that
 * runs: the call then goes to tools.cjs pinned as `T#a` with the resolved arguments. The risk is the action's effective
 * tier (an unknown one is exec); `policyKeys` are every name the owner may have set a rule on (`T#a`, `T`, legacy ids).
 */
function resolveCatalogAction(roots, toolId, input = {}) {
  const wanted = String(toolId || "").trim();
  if (!wanted || typeof fridayTools.resolveAction !== "function") return null;
  // A tool or command of a plugin is one more action of the same gate.
  const found = wanted.startsWith("plugins/")
    ? plugins.resolveTool(roots, wanted, input)
    : fridayTools.resolveAction(roots, wanted, input);
  if (!found || found.ok !== true) {
    const error = String(found?.error || "Tool not found.");
    return error === "Tool not found." ? null : { error };
  }
  const spec = found.action && typeof found.action === "object" ? found.action : {};
  const declared = spec.risk || found.item?.risk;
  return {
    toolkitId: found.toolkitId,
    action: found.actionName,
    risk: strongerRisk(found.effectiveRisk || declared, declared),
    // The manifest's own tier: a kernel-backed action adds its kernel tool's tier at the gate (authorizeToolCall).
    declaredRisk: strongerRisk(declared),
    kernelTool: typeof found.kernelTool === "string" && found.kernelTool ? found.kernelTool : null,
    sensitive: found.sensitive === true,
    // Its output is the owner's alone (never a model, the voice or the journal's error text).
    private: found.private === true,
    // Parameters that carry a secret the owner typed (a PDF password): masked in the question, never logged.
    secretParams: Array.isArray(found.secretParams) ? found.secretParams.map(String) : [],
    enabled: found.enabled === true,
    // An added tool whose files changed since its check, or that has no code yet, says why it does not run.
    blocked: typeof found.blocked === "string" ? found.blocked : "",
    policyKeys: Array.isArray(found.policyKeys) ? found.policyKeys.map(String) : [],
    via: found.via || null,
    args: found.args && typeof found.args === "object" ? found.args : {},
    // The action's own approval question (its `{key}` placeholders are filled from the arguments when it is asked).
    approvalPrompt: typeof found.approvalPrompt === "string" ? found.approvalPrompt : "",
  };
}

/** The arguments as the approval question shows them: a parameter the action marks secret is masked. */
function maskSecretParams(args, names) {
  const out = args && typeof args === "object" ? { ...args } : {};
  for (const name of Array.isArray(names) ? names : [])
    if (Object.prototype.hasOwnProperty.call(out, name) && out[name] != null && out[name] !== "")
      out[name] = "••••••";
  return out;
}

/** Appends one catalog run to the workspace journal (tools.cjs owns the file); a journal failure never fails the run. */
function recordCatalogRun(entry) {
  try {
    if (typeof fridayTools.recordRun === "function")
      fridayTools.recordRun(getWorkspaceRoot(), entry);
    plugins.noteRun(entry);
    // The Tools page's Recent runs, Used and Runs today follow runs from chat, voice and MCP live (no poll).
    send("toolpacks:runs-changed", { at: Date.now() });
    // A failure may have paused the action, so the model's list is read again.
    if (entry && entry.ok === false) scheduleToolCatalogPush();
  } catch (error) {
    log(`tool run journal: ${error?.message || error}`);
  }
}

/**
 * One catalog toolkit call, through the one gate. A kernel-backed action is authorized by `authorizeToolCall` for its
 * own kernel tool and exact kernel arguments, then runs through kernel `tool.exec` with that signed token, so the
 * kernel's argument policy, token check, backups and the owner's Tools switch apply. Any other action passes
 * `gateToolCall` first and then runs in tools.cjs (shipped code in-process, workspace and custom code in the sandbox).
 * A disabled action is refused before any question; `allowDisabled` (the Tools page's Test) still passes the gate.
 */
async function invokeCatalogTool(id, input, { allowDisabled = false, via = null, depth = 0 } = {}) {
  const toolId = String(id || "");
  const args = input && typeof input === "object" && !Array.isArray(input) ? { ...input } : {};
  const roots = capabilityRoots();
  const started = Date.now();
  const call = resolveCatalogAction(roots, toolId, args);
  if (!call) return { ok: false, id: toolId, error: "Tool not found." };
  if (call.error) return { ok: false, id: toolId, error: call.error };
  const shown = {
    id: toolId,
    toolkit: call.toolkitId,
    action: call.action,
    sensitive: call.sensitive,
  };
  const journal = (decision, result) =>
    recordCatalogRun({
      at: new Date(started).toISOString(),
      id: call.toolkitId,
      action: call.action,
      risk: call.risk,
      decision,
      ok: Boolean(result && result.ok),
      ms: Date.now() - started,
      error: result && result.ok === false ? String(result.error || "").slice(0, 300) : undefined,
      sensitive: call.sensitive,
      private: call.private,
      via: via || call.via || undefined,
    });
  if (call.blocked)
    return { ok: false, ...shown, risk: call.risk, disabled: true, error: call.blocked };
  if (!call.enabled && !allowDisabled) {
    return {
      ok: false,
      ...shown,
      risk: call.risk,
      disabled: true,
      error: "This tool is turned off in Tools.",
    };
  }
  let decision = "allow";
  // What the question shows: the arguments with any secret parameter (a password the owner typed) masked.
  const asked = maskSecretParams(call.args, call.secretParams);
  if (!call.kernelTool) {
    const verdict = await gateToolCall(`${call.toolkitId}#${call.action}`, call.risk, asked, {
      policyKeys: call.policyKeys,
      prompt: fillApprovalPrompt(call.approvalPrompt, asked),
    });
    if (!verdict.allowed) {
      const refused = {
        ok: false,
        ...shown,
        error: verdict.reason,
        denied: true,
        risk: verdict.risk,
      };
      if (verdict.halted) refused.halted = true;
      if (verdict.timedOut) refused.timedOut = true;
      if (verdict.needsOwner) refused.needsOwner = true;
      journal("deny", refused);
      return refused;
    }
    if (verdict.asked) decision = "asked";
  }
  // A plugin the owner put on guard may still stop a change (electron/plugins.cjs guardTool); it can never allow one.
  if (call.risk !== "safe") {
    const guard = await plugins.guardTool({
      id: call.toolkitId,
      action: call.action,
      risk: call.risk,
      args: asked,
    });
    if (!guard.ok) {
      const stopped = { ok: false, ...shown, risk: call.risk, denied: true, error: guard.error };
      journal("deny", stopped);
      return stopped;
    }
  }
  if (call.toolkitId.startsWith("plugins/")) {
    const ran = await plugins.invokeTool(
      roots,
      `${call.toolkitId}#${call.action}`,
      call.args,
      pluginServices,
      { allowDisabled },
    );
    journal(decision, ran);
    return { ...ran, ...shown, risk: call.risk };
  }
  // Only the action's own kernel tool, with the arguments the toolkit built, under a token minted for exactly those.
  const kernel = async (name, kernelArgs) => {
    if (!call.kernelTool || String(name) !== call.kernelTool) {
      decision = "deny";
      return {
        ok: false,
        denied: true,
        error: `“${call.toolkitId}#${call.action}” may not run “${name}”.`,
      };
    }
    const exact = kernelArgs && typeof kernelArgs === "object" ? kernelArgs : {};
    // The question shows the action's own prompt, filled from the arguments the caller gave (the kernel's may differ).
    const verdict = await authorizeToolCall(call.kernelTool, exact, {
      minRisk: call.declaredRisk,
      policyKeys: call.policyKeys,
      prompt: fillApprovalPrompt(call.approvalPrompt, asked),
      planArgs: asked,
    });
    if (!verdict.allowed) {
      decision = "deny";
      return {
        ok: false,
        error: verdict.reason,
        denied: true,
        risk: verdict.risk,
        ...(verdict.needsOwner ? { needsOwner: true } : {}),
      };
    }
    return kernelRequest(
      "tool.exec",
      { name: call.kernelTool, args: exact, authorization: verdict.authorization || undefined },
      120_000,
    );
  };
  let result;
  try {
    // tools.cjs reports how the run ended; the journal adds what the gate decided (read when the run ends).
    // Pinned to the action the gate weighed, with the arguments it saw (the preset is already in them).
    result = await fridayTools.invoke(roots, `${call.toolkitId}#${call.action}`, call.args, {
      allowDisabled,
      kernel,
      // What a shipped toolkit may reach (tools.cjs narrows it to this one action), how deep the call is, and whether
      // this PC is online (an action that needs the internet then answers "offline" honestly).
      services: await toolkitServices(),
      depth,
      online: isPcOnline,
      onRun: (entry) =>
        recordCatalogRun({ ...entry, decision, via: via || entry?.via || call.via }),
    });
  } catch (error) {
    result = { ok: false, error: String(error?.message || error) };
    journal(decision, result);
  }
  return {
    ...(result && typeof result === "object" ? result : { ok: false }),
    ...shown,
    risk: call.risk,
  };
}

// ------------------------------------------------------------ client tools (the kernel model's toolkit actions) --
// The kernel's model and planner may call the toolkit actions that are on, safe, not sensitive, not private, healthy
// and online (electron/tool-model-bridge.cjs). Main pushes that catalogue as `tool.sync_catalog` after the kernel's
// switches (tool.sync_state), again when a capability or the Install Manager catalogue changes; the kernel's
// `desktop.tool_call` is answered through the one gate (invokeCatalogTool, run log via "model").
function currentToolCatalog() {
  const listed = fridayTools.list(capabilityRoots());
  const items = [
    ...(Array.isArray(listed?.tools) ? listed.tools : []),
    // What the plugins that are on offer, under the same rules: safe and not private, or proposed to the owner.
    ...plugins.toolCatalog(capabilityRoots()).filter((row) => row.enabled && row.granted),
  ];
  const online = isPcOnline();
  // The toolkit health map, when the health owner offers a cached read (a missing one keeps the manifest's health).
  let health = null;
  try {
    health = typeof toolCatalogHealthSource === "function" ? toolCatalogHealthSource() : null;
  } catch {
    health = null;
  }
  // The run journal: an action that keeps failing is paused, and what works best comes first.
  let usage = null;
  try {
    usage = fridayTools.usage(getWorkspaceRoot());
  } catch {
    usage = null;
  }
  return toolModelBridge.buildToolCatalog(items, { online, health, usage });
}

async function pushToolCatalog() {
  if (!kernelReady) return null;
  try {
    await readCapabilitiesFirst();
    toolSync.online = isPcOnline();
    toolCatalog = currentToolCatalog();
    const pushed = await kernelRequest(
      "tool.sync_catalog",
      toolModelBridge.catalogPayload(toolCatalog),
      8000,
    );
    if (toolCatalogRefreshTimer) clearTimeout(toolCatalogRefreshTimer);
    toolCatalogRefreshTimer = null;
    const refreshMs = toolModelBridge.catalogRefreshMs(toolCatalog, Date.now());
    if (refreshMs !== null) {
      toolCatalogRefreshTimer = setTimeout(() => {
        toolCatalogRefreshTimer = null;
        scheduleToolCatalogPush();
      }, refreshMs);
      if (toolCatalogRefreshTimer.unref) toolCatalogRefreshTimer.unref();
    }
    toolSync.catalog = false;
    toolSync.tries = 0;
    return pushed;
  } catch (error) {
    log(`tool.sync_catalog failed: ${error?.message || error}`);
    toolSync.catalog = true;
    return null;
  }
}

/** The toolkits as the inventory index lists them (install-inventory toolkitRows reads id, name, category, actions). */
function toolkitInventoryItems() {
  const listed = fridayTools.list(capabilityRoots());
  return Array.isArray(listed?.tools) ? listed.tools : [];
}

/**
 * Many changes in a row become one catalogue push, 800 ms after the last. While FRIDAY starts the changes come in for
 * seconds and the kernel already has the first catalogue, so the pushes wait longer and are one instead of five.
 */
function scheduleToolCatalogPush() {
  if (toolCatalogTimer) clearTimeout(toolCatalogTimer);
  const waitMs = fridayReadyFlag ? 800 : 3000;
  toolCatalogTimer = setTimeout(() => {
    toolCatalogTimer = null;
    void pushToolCatalog();
  }, waitMs);
  if (toolCatalogTimer.unref) toolCatalogTimer.unref();
}

/** The kernel's model asked for one catalogue action: run it through the gate and answer on the session socket. */
async function desktopToolCall(request, { cloud = false } = {}) {
  return toolModelBridge.desktopToolCall(request, {
    cloud,
    catalog: () => toolCatalog,
    resolve: (id, args) => resolveCatalogAction(capabilityRoots(), id, args),
    invoke: (id, args, options) => invokeCatalogTool(id, args, { via: options?.via || "model" }),
  });
}

async function answerDesktopToolCall(data) {
  const callId = String(data?.callId || "");
  if (!callId) return;
  let result;
  try {
    result = await desktopToolCall(data);
  } catch (error) {
    result = { ok: false, error: String(error?.message || error) };
  }
  sendSessionKernel("desktop.tool_result", { callId, result });
}

// The Live conversation (Gemini Live, off by default) is offered the same catalogue the kernel's model sees, and a call
// it sends goes through the same `desktopToolCall`: only a safe, on, non-sensitive action runs, through the one gate
// (Stop everything, the run log); anything else answers "needs the owner". Only FRIDAY's own window may ask.
ipcMain.handle("live:tools", (e) => {
  if (!fromMainWindow(e)) return { ok: false, tools: [] };
  try {
    if (!toolCatalog?.tools?.length) toolCatalog = currentToolCatalog();
    return { ok: true, tools: toolModelBridge.liveToolDeclarations(toolCatalog.tools) };
  } catch (error) {
    return { ok: false, tools: [], error: String(error?.message || error) };
  }
});
ipcMain.handle("live:tool-call", async (e, wire, args) => {
  if (!fromMainWindow(e)) return { ok: false, error: "Only FRIDAY's own window may run a tool." };
  try {
    // Live answers go to a cloud provider, so a private result is held back from it.
    return await desktopToolCall({ wire: String(wire || ""), args }, { cloud: true });
  } catch (error) {
    return { ok: false, error: String(error?.message || error) };
  }
});

ipcMain.handle("toolpacks:invoke", (e, id, input, options) =>
  invokeCatalogTool(id, input, {
    // Running a tool that is turned off is the Tools page's Test, so only FRIDAY's own window may ask for it.
    allowDisabled: Boolean(options && options.allowDisabled) && fromMainWindow(e),
  }),
);
ipcMain.handle("toolpacks:runs", (_e, id, limit) => {
  const wanted = Math.min(100, Math.max(1, Number(limit) || 10));
  try {
    if (typeof fridayTools.runs !== "function") return { ok: true, runs: [] };
    const runs = fridayTools.runs(getWorkspaceRoot(), String(id || ""), wanted);
    return Array.isArray(runs) ? { ok: true, runs } : runs;
  } catch (error) {
    return { ok: false, runs: [], error: String(error?.message || error) };
  }
});

// ------------------------------------------------- toolkit runtime: services, health, usage, jobs, settings --
// A shipped toolkit gets `ctx.services` from here (tools.cjs narrows each door to the one action that runs), its
// health is read by electron/toolkit-runtime.cjs, and the work it leaves running lives in electron/toolkit-jobs.cjs:
// Stop everything and quitting end all of it.
// The same keys as tools.cjs TOOLKIT_SETTINGS (a test keeps them in step); a literal so tools.cjs stays lazy.
const TOOLKIT_SETTING_KEYS = new Set([
  "homeCity",
  "units",
  "language",
  "timeZone",
  "httpAllowLocal",
]);
const TOOLKIT_POWER_SAVE = new Set(["prevent-app-suspension", "prevent-display-sleep"]);
const SECRET_HEADER = /^[A-Za-z][A-Za-z0-9-]{0,39}$/;
const SECRET_PREFIXES = new Set(["", "Bearer", "Token", "Key", "ApiKey", "Api-Key"]);
const TOOL_SETTINGS_MAX_BYTES = 1024 * 1024;
let toolFoldersCache = null;
let toolkitJobsWired = false;
let lastToolHealthSignature = "";

/** Whether this PC has a network connection (Electron's view); unknown reads as online. */
function isPcOnline() {
  try {
    const { net } = require("electron");
    return net && typeof net.isOnline === "function" ? Boolean(net.isOnline()) : true;
  } catch {
    return true;
  }
}

/** The job owner, wired once: Stop everything refuses a new job, and every change reaches the Tools page. */
function wireToolkitJobs() {
  if (toolkitJobsWired) return;
  toolkitJobsWired = true;
  require("./toolkit-jobs.cjs").configure({
    isHalted: () => ownerAutonomyState().halted === true,
    onChange: (jobs) => send("toolpacks:jobs-changed", { jobs }),
  });
}

/** Ends every background toolkit job ("halted" from Stop everything, "quit" when FRIDAY closes). Never throws. */
function stopToolkitJobs(reason) {
  try {
    const stopped = require("./toolkit-jobs.cjs").stopAll(reason);
    if (stopped) log(`toolkit jobs: ${stopped} stopped (${reason})`);
    return stopped;
  } catch (error) {
    try {
      log(`toolkit jobs could not be stopped (${reason}): ${error?.message || error}`);
    } catch {
      /* logging is not ready this early */
    }
    return 0;
  }
}

/** Ends every agent of the app that is at work (Stop everything): it stops before its next file. Never throws. */
function stopAgents() {
  try {
    const stopped = fridayAgents.stopAll();
    if (stopped) log(`agents: ${stopped} stopped (halted)`);
  } catch {
    /* no agent was ever loaded */
  }
}

/** Ends every sandbox process of this run of FRIDAY (Stop everything). Never throws. */
function stopSandboxRuns() {
  const mine = `${process.pid}-`;
  const kill = () => {
    for (const row of ownerPidRegistry().list())
      if (row.role === "sandbox" && String(row.session || "").startsWith(mine))
        appLifecycle.killProcessTree(row.pid, { command: row.command });
  };
  try {
    kill();
    const stopped = toolLifecycle.stopRuns(kill);
    if (stopped) log(`added tools: ${stopped} stopped (halted)`);
  } catch (error) {
    try {
      log(`sandbox runs could not be stopped: ${error?.message || error}`);
    } catch {
      /* logging is not ready this early */
    }
  }
}

/** An install, an update or a scan changed the PC: the next health read asks again, and the page is told. */
function clearToolkitHealth() {
  toolFoldersCache = null;
  try {
    toolkitRuntime.clearCaches();
  } catch (error) {
    log(`toolkit health cache: ${error?.message || error}`);
  }
  send("toolpacks:health-changed", { at: Date.now() });
}

/** The folders a toolkit may read and write: the same lists the kernel's file tools honour (cached 30 s). */
async function toolFolders() {
  if (toolFoldersCache && Date.now() - toolFoldersCache.at < 30_000) return toolFoldersCache.value;
  const workspace = getWorkspaceRoot();
  let settings = {};
  if (kernelReady) {
    try {
      const answer = await kernelRequest("settings.get", {}, 5000);
      settings =
        answer && typeof answer.settings === "object" && answer.settings ? answer.settings : {};
    } catch {
      settings = {};
    }
  }
  const list = (value) => (Array.isArray(value) ? value.map(String).filter(Boolean) : []);
  const value = {
    workspace: workspace || null,
    read: [
      ...(typeof settings.workspace_root === "string" && settings.workspace_root
        ? [settings.workspace_root]
        : []),
      ...list(settings.read_roots),
    ],
    write: list(settings.write_roots),
    readOnly: list(settings.read_only_roots),
  };
  toolFoldersCache = { at: Date.now(), value };
  return value;
}

/**
 * Asks the page to queue an Install Manager row (`installer:enqueue-request`). Nothing is installed here: the page
 * queues it without the owner's consent flag, so the row waits for his OK in the Install Manager.
 */
function requestToolInstall(catalogId, caller = "") {
  const row = toolkitRuntime.catalogRow(catalogId);
  if (!row) return { ok: false, error: "Unknown package." };
  send("installer:enqueue-request", {
    catalogId: row.id,
    pkg: row.pkg,
    name: row.name,
    action: "install",
    caller: String(caller || ""),
    at: Date.now(),
  });
  return {
    ok: true,
    asked: true,
    name: row.name,
    message: `${row.name} is waiting for your OK in the Install Manager.`,
  };
}

/** A toolkit's notice: to the page's own notification queue, and a native one when FRIDAY is not in front. */
function toolkitNotify(title, body, { caller = "" } = {}) {
  send("toolpacks:notice", { title, body, caller, at: Date.now() });
  try {
    const target = liveWin();
    if (target && target.isVisible() && target.isFocused()) return true;
    const { Notification } = require("electron");
    if (!Notification.isSupported()) return true;
    new Notification({ title: title || "FRIDAY", body, silent: false }).show();
  } catch {
    /* the page's notice is enough */
  }
  return true;
}

const PRINT_DUPLEX = new Set(["simplex", "shortEdge", "longEdge"]);
/** Prints one file the toolkit may read, from a hidden window that runs no script; the system dialog unless silent. */
async function toolkitPrintFile(file, options = {}) {
  const checked = toolkitRuntime.resolveRead({ folders: await toolFolders() }, file);
  if (!checked.ok) return checked;
  if (!fs.existsSync(checked.path)) return { ok: false, error: "That file is not there." };
  const printer = new BrowserWindow({
    show: false,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      javascript: false,
      plugins: true,
    },
  });
  try {
    await printer.loadFile(checked.path);
    return await new Promise((resolve) => {
      printer.webContents.print(
        {
          silent: options.silent === true,
          deviceName: typeof options.deviceName === "string" ? options.deviceName : undefined,
          copies: Math.min(Math.max(Number(options.copies) || 1, 1), 99),
          // The printers toolkit's duplex and colour choices, each only from its known values.
          ...(PRINT_DUPLEX.has(options.duplexMode) ? { duplexMode: options.duplexMode } : {}),
          ...(typeof options.color === "boolean" ? { color: options.color } : {}),
          ...(typeof options.printBackground === "boolean"
            ? { printBackground: options.printBackground }
            : {}),
        },
        (success, failureReason) =>
          resolve(
            success ? { ok: true } : { ok: false, error: String(failureReason || "Not printed.") },
          ),
      );
    });
  } catch (error) {
    return { ok: false, error: String(error?.message || error) };
  } finally {
    if (!printer.isDestroyed()) printer.destroy();
  }
}

/** A request with one stored secret in one header; the value never returns to the toolkit and is cut from the answer. */
async function toolkitSecretFetch(id, url, options = {}) {
  const credentials = require("./credentials.cjs");
  const value = credentials.getSecret(keyStoreRoot(), id);
  if (!value)
    return {
      ok: false,
      needsSecret: true,
      error: `Save "${id}" in the Secrets Vault first, then try again.`,
    };
  const header = SECRET_HEADER.test(String(options.header || ""))
    ? String(options.header)
    : "authorization";
  const prefix = SECRET_PREFIXES.has(String(options.prefix ?? "Bearer"))
    ? String(options.prefix ?? "Bearer")
    : "Bearer";
  let secure = false;
  try {
    secure = new URL(String(url)).protocol === "https:";
  } catch {
    secure = false;
  }
  // A stored secret travels only over https, and never to a site a redirect leads to (sensitiveHeaders).
  if (!secure) return { ok: false, error: "A secret is only sent to an https address." };
  const {
    header: _h,
    prefix: _p,
    cacheKey: _c,
    allowLocal: _l,
    sensitiveHeaders: _s,
    headers,
    ...rest
  } = options;
  const result = await toolkitRuntime.fetchText(url, {
    ...rest,
    sensitiveHeaders: [header],
    headers: {
      ...(headers && typeof headers === "object" ? headers : {}),
      [header]: prefix ? `${prefix} ${value}` : value,
    },
  });
  const scrub = (text) => (typeof text === "string" ? text.split(value).join("[secret]") : text);
  return { ...result, text: scrub(result.text), error: scrub(result.error) };
}

/** The owner's tasks and books, which live in the page (electron/desk-bridge.cjs). */
const ownerDesk = require("./desk-bridge.cjs").createDeskBridge({
  wake: () => send("desk:request", { at: Date.now() }),
  hasWindow: () => Boolean(liveWin()),
  isHalted: () => ownerAutonomyState().halted === true,
});

/** The raw services main offers a shipped toolkit; tools.cjs buildServices narrows them per action. */
async function toolkitServices() {
  wireToolkitJobs();
  return {
    kernelMethod: (name, args) =>
      kernelReady
        ? kernelRequest(name, args, 120_000)
        : { ok: false, needsKernel: true, error: "FRIDAY's kernel is not connected." },
    invoke: (id, args, meta = {}) =>
      invokeCatalogTool(id, args, { depth: Number(meta.depth) || 1, via: meta.caller || null }),
    notify: toolkitNotify,
    desk: ownerDesk.request,
    // A spoken line goes to the page; Auto mode says it under its own rules, Chat and Manual stay silent.
    speak: (text, { caller = "" } = {}) => {
      send("toolpacks:speak", { text: String(text || "").slice(0, 300), caller, at: Date.now() });
      return true;
    },
    folders: await toolFolders(),
    jobs: require("./toolkit-jobs.cjs"),
    powerSave: {
      start: (type = "prevent-app-suspension") => {
        const { powerSaveBlocker } = require("electron");
        return powerSaveBlocker.start(
          TOOLKIT_POWER_SAVE.has(type) ? type : "prevent-app-suspension",
        );
      },
      stop: (id) => {
        const { powerSaveBlocker } = require("electron");
        if (powerSaveBlocker.isStarted(id)) powerSaveBlocker.stop(id);
        return true;
      },
      isStarted: (id) => require("electron").powerSaveBlocker.isStarted(id),
    },
    connectors: {
      // A call nobody watches (a plugin's schedule or event) is held to what the owner allowed for this service.
      call: (id, action, params) =>
        connectors.callConnector(getWorkspaceRoot(), id, action, params, undefined, {
          by: {
            kind: unwatchedCall.getStore() ? "plugin" : "chat",
            id: String(unwatchedCall.getStore()?.by || ""),
            name: String(unwatchedCall.getStore()?.by || "")
              .split("/")
              .pop(),
            unattended: Boolean(unwatchedCall.getStore()),
          },
        }),
      risk: (id, action) => connectors.actionRisk(getWorkspaceRoot(), id, action),
    },
    printers: async () => {
      const target = liveWin();
      if (!target) return [];
      const list = await target.webContents.getPrintersAsync();
      return (Array.isArray(list) ? list : []).map((p) => ({
        name: p.name,
        displayName: p.displayName || p.name,
        description: p.description || "",
        isDefault: Boolean(p.isDefault || p.options?.["printer-is-default"] === "true"),
      }));
    },
    printFile: toolkitPrintFile,
    settings: {
      get: (key) => {
        if (!TOOLKIT_SETTING_KEYS.has(key)) return null;
        const stored = readSettings().toolkitSettings;
        const value = stored && typeof stored === "object" ? stored[key] : undefined;
        // A security switch is on only when the owner set exactly true on the Tools page.
        if (key === "httpAllowLocal") return value === true;
        if (value != null && value !== "") return value;
        if (key === "language") return app.getLocale();
        if (key === "units") return "metric";
        if (key === "timeZone") return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
        return null;
      },
    },
    secrets: {
      has: (id) => require("./credentials.cjs").hasSecret(keyStoreRoot(), id),
      fetch: toolkitSecretFetch,
    },
    requestInstall: requestToolInstall,
    online: isPcOnline,
  };
}

/** Every toolkit's health (`{[id]: {ok, missing, python, platformOk, network, actions}}`), cached 5 minutes. */
async function readToolkitHealth(force = false) {
  const listed = fridayTools.list(capabilityRoots());
  const items = Array.isArray(listed?.tools) ? listed.tools : [];
  const health = await toolkitRuntime.healthOf(items, { force: Boolean(force) });
  // The model's tool catalogue follows health: a toolkit that became ready (or lost a program) is pushed again.
  // Per action, as the catalogue reads it: one action gaining or losing its program changes what the model may call.
  const signature = Object.entries(health)
    .map(
      ([id, entry]) =>
        `${id}:${Object.entries(entry.actions || {})
          .map(([name, state]) => `${name}=${state && state.ok ? 1 : 0}`)
          .join("|")}`,
    )
    .sort()
    .join(",");
  if (signature !== lastToolHealthSignature) {
    lastToolHealthSignature = signature;
    if (typeof scheduleToolCatalogPush === "function") scheduleToolCatalogPush();
  }
  return health;
}
// The model's catalogue (tool.sync_catalog) reads the last health check, never computes one.
toolCatalogHealthSource = () => toolkitRuntime.healthSnapshot();
// One quiet health read after start, so the router and the model's catalogue know what is ready without the Tools
// page being opened first. One `which` per program and one Python process; never a download.
app.whenReady().then(() => {
  if (!readinessTrace.backgroundWorkAllowed()) return;
  startupTasks.register({
    id: "toolkit-health",
    phase: "idle",
    timeoutMs: 1000,
    readiness: false,
    run() {
      const timer = setTimeout(() => {
        readToolkitHealth(false).catch((error) =>
          log(`toolkit health: ${error?.message || error}`),
        );
      }, 45_000);
      if (timer.unref) timer.unref();
    },
  });
});

ipcMain.handle("toolpacks:health", async (_e, force) => {
  try {
    return {
      ok: true,
      health: await readToolkitHealth(force === true),
      online: isPcOnline(),
      at: Date.now(),
    };
  } catch (error) {
    return { ok: false, health: {}, error: String(error?.message || error) };
  }
});
ipcMain.handle("toolpacks:usage", () => {
  try {
    return fridayTools.usage(getWorkspaceRoot());
  } catch (error) {
    return { ok: false, toolkits: {}, today: 0, error: String(error?.message || error) };
  }
});
ipcMain.handle("toolpacks:runs-clear", (e) => {
  // Only FRIDAY's own window (after its confirmation) may clear the journal.
  if (!fromMainWindow(e))
    return { ok: false, error: "Only the Tools page can clear the run history." };
  const cleared = fridayTools.clearRuns(getWorkspaceRoot());
  // The kept runs of the workflows are history too; one that still runs or waits stays.
  return cleared.ok
    ? { ...cleared, workflowRuns: workflowRuns.clear(getWorkspaceRoot()) }
    : cleared;
});
ipcMain.handle("toolpacks:jobs", () => {
  wireToolkitJobs();
  return { ok: true, jobs: require("./toolkit-jobs.cjs").list() };
});
ipcMain.handle("toolpacks:jobs-stop", (_e, id) => {
  const stopped = require("./toolkit-jobs.cjs").stop(String(id || ""), "owner");
  return stopped ? { ok: true } : { ok: false, error: "That job is no longer running." };
});
// The toolkit settings (home city, units, language, time zone, local addresses for the HTTP client).
ipcMain.handle("toolpacks:toolkit-settings", () => {
  const checked = fridayTools.sanitizeToolkitSettings({}, readSettings().toolkitSettings);
  return { ok: true, settings: checked.ok ? checked.settings : {} };
});
ipcMain.handle("toolpacks:toolkit-settings-set", async (e, patch) => {
  // Only FRIDAY's own window may change them: one of them opens local addresses to the HTTP client.
  if (!fromMainWindow(e))
    return { ok: false, error: "Only the Tools page can change toolkit settings." };
  const current = readSettings();
  const checked = fridayTools.sanitizeToolkitSettings(patch, current.toolkitSettings);
  if (!checked.ok) return checked;
  await writeSettingsAsync({ ...current, toolkitSettings: checked.settings });
  return { ok: true, settings: checked.settings };
});
ipcMain.handle("toolpacks:settings-export", async (e, file) => {
  if (!fromMainWindow(e))
    return { ok: false, error: "Only the Tools page can export tool settings." };
  const checked = fridayTools.sanitizeToolSettings(file);
  if (!checked.ok) return checked;
  const day = new Date().toISOString().slice(0, 10);
  const picked = await dialog.showSaveDialog(liveWin(), {
    title: "Export tool settings",
    defaultPath: path.join(app.getPath("documents"), `friday-tool-settings-${day}.json`),
    filters: [{ name: "FRIDAY tool settings", extensions: ["json"] }],
  });
  if (picked.canceled || !picked.filePath) return { ok: false, error: "cancelled" };
  try {
    require("./safe-write.cjs").writeFileSafe(
      picked.filePath,
      `${JSON.stringify(checked.file, null, 2)}\n`,
    );
    return { ok: true, path: picked.filePath };
  } catch (error) {
    return { ok: false, error: String(error?.message || error) };
  }
});
ipcMain.handle("toolpacks:settings-import", async (e) => {
  if (!fromMainWindow(e))
    return { ok: false, error: "Only the Tools page can import tool settings." };
  const picked = await dialog.showOpenDialog(liveWin(), {
    title: "Import tool settings",
    properties: ["openFile"],
    filters: [{ name: "FRIDAY tool settings", extensions: ["json"] }],
  });
  if (picked.canceled || !picked.filePaths?.[0]) return { ok: false, error: "cancelled" };
  try {
    const stat = fs.statSync(picked.filePaths[0]);
    if (stat.size > TOOL_SETTINGS_MAX_BYTES)
      return { ok: false, error: "That file is too large to be tool settings." };
    const checked = fridayTools.sanitizeToolSettings(
      JSON.parse(fs.readFileSync(picked.filePaths[0], "utf8").replace(/^\uFEFF/, "")),
    );
    if (!checked.ok) return checked;
    // The page plans the change from this, shows the diff and applies it only after the owner's OK.
    return { ok: true, data: checked.file, text: JSON.stringify(checked.file) };
  } catch (error) {
    return { ok: false, error: `The file could not be read: ${String(error?.message || error)}` };
  }
});

// ---- workflows: the check, the one yes for a listed plan, and the kept runs (the run itself is workflow-engine.ts) ----
const workflowRuntime = lazyModule(() => require("./workflows.cjs"));
const workflowRuns = lazyModule(() => require("./workflow-runs.cjs"));

/** Is this call a shipped reading step of a workflow the owner switched on? His yes to it covers the step. */
function workflowCovers(options, kind, ref) {
  if (typeof options?.workflow !== "string" || !options.workflow) return false;
  try {
    const { items } = capabilityIndex.list(capabilityRoots());
    return workflowRuntime.coversStep(items, options.workflow, kind, String(ref || ""));
  } catch {
    return false;
  }
}

ipcMain.handle(
  "workflows:check",
  toolLifeHandler((pack) =>
    workflowRuntime.checkPack(
      { manifest: pack && typeof pack === "object" ? pack : {} },
      { roots: capabilityRoots(), id: String(pack?.id || "") },
    ),
  ),
);

ipcMain.handle(
  "workflows:from-n8n",
  toolLifeHandler((source) => require("./workflow-n8n.cjs").fromN8n(source)),
);

/** One change of a plan as main itself reads it: its name at the gate, its tier, its values and its own question. */
function plannedChange(roots, items, change) {
  const kind = String(change?.kind || "");
  const id = String(change?.id || "");
  const action = typeof change?.action === "string" ? change.action : "";
  const args =
    change?.args && typeof change.args === "object" && !Array.isArray(change.args)
      ? change.args
      : {};
  const step = { kind, ref: id, ...(action ? { action } : {}) };
  if (kind === "tool") {
    const call = resolveCatalogAction(roots, action ? `${id}#${action}` : id, args);
    if (!call || call.error) return { error: call?.error || `${id} is not installed.` };
    const shown = maskSecretParams(call.args, call.secretParams);
    return {
      name: `${call.toolkitId}#${call.action}`,
      risk: call.risk,
      keys: call.policyKeys,
      args: shown,
      what: fillApprovalPrompt(call.approvalPrompt, shown) || `${call.toolkitId} · ${call.action}`,
    };
  }
  const found = workflowRuntime.riskOf(items, step);
  if (!found) return { error: `${id} is not installed.` };
  const name = kind === "connector" ? `connector.${id}.${action}` : action ? `${id}#${action}` : id;
  return { name, risk: found.risk, keys: [id], args, what: `${name}` };
}

ipcMain.handle(
  "workflows:approve-plan",
  toolLifeHandler(async (plan) => {
    const { MAX_CHANGES, planQuestion } = require("./workflow-plan.cjs");
    const changes = Array.isArray(plan?.changes) ? plan.changes.slice(0, MAX_CHANGES) : [];
    if (!changes.length) return { ok: false, error: "There is nothing to approve." };
    const roots = capabilityRoots();
    const { items } = await capabilityIndex.listAsync(roots);
    const rows = [];
    for (const change of changes) {
      const row = plannedChange(roots, items, change);
      if (row.error) return { ok: false, error: row.error };
      const weighed = weighToolCall(row.name, row.risk, row.keys);
      if (weighed.gated.decision === "deny")
        return {
          ok: false,
          halted: weighed.gated.reason === "halted",
          error:
            weighed.gated.reason === "halted"
              ? "Stop everything is on. Resume FRIDAY to run it."
              : `“${row.name}” is blocked by your permission settings.`,
        };
      rows.push({
        ...row,
        title: String(change.label || row.name),
        ask: weighed.gated.decision === "ask",
      });
    }
    const asked = rows.filter((row) => row.ask);
    if (!asked.length) return { ok: true, granted: true, direct: true };
    const target = liveWin();
    if (!target) return { ok: false, error: "FRIDAY's window is not open." };
    const question = planQuestion(String(plan.name || "This workflow"), asked);
    routeToolAskNotice(target, String(plan.name || "a workflow"));
    const answer = await toolGate.askWithTimeout(async (signal) => {
      const { response } = await dialog.showMessageBox(target, {
        type: "warning",
        buttons: ["Go ahead", "Cancel"],
        defaultId: 1,
        cancelId: 1,
        title: "FRIDAY needs your permission",
        ...question,
        signal,
      });
      return { granted: response === 0 };
    });
    if (ownerAutonomyState().halted === true)
      return { ok: false, halted: true, error: "Stop everything is on. Resume FRIDAY to run it." };
    if (answer.granted !== true)
      return { ok: true, granted: false, ...(answer.timedOut ? { timedOut: true } : {}) };
    workflowPlans.grant(asked, plan?.runId);
    return { ok: true, granted: true };
  }),
);

ipcMain.handle(
  "workflows:run-save",
  toolLifeHandler((run) => {
    const saved = workflowRuns.save(getWorkspaceRoot(), run);
    if (run?.endedAt) workflowPlans.forget(run.runId);
    const row = saved.ended ? workflowRuns.logRow(run) : null;
    if (row) recordCatalogRun(row);
    return saved;
  }),
);
ipcMain.handle(
  "workflows:runs",
  toolLifeHandler((id, limit, onlyOpen) =>
    workflowRuns.list(getWorkspaceRoot(), {
      id: String(id || ""),
      limit,
      onlyOpen: onlyOpen === true,
      ships: (one) => Boolean(capabilityIndex.getById(capabilityRoots(), one)),
    }),
  ),
);
ipcMain.handle(
  "workflows:run-read",
  toolLifeHandler((runId) => workflowRuns.read(getWorkspaceRoot(), String(runId || ""))),
);

// The workflows a Windows task started FRIDAY for, handed to FRIDAY's own window once. Main only checks that each is
// installed and on and that nothing is stopped; the page runs it through the workflow gate (self/workflow-launch.ts).
ipcMain.handle("workflows:launch-take", async (e) => {
  if (!fromMainWindow(e)) return { ok: false, workflows: [] };
  const ids = launchedWorkflows.take();
  if (!ids.length) return { ok: true, workflows: [] };
  const { findWorkflow } = require("./workflow-launch.cjs");
  let items = [];
  try {
    items = (await capabilityIndex.listAsync(capabilityRoots())).items || [];
  } catch (error) {
    log(`workflow launch: ${error?.message || error}`);
  }
  const halted = ownerAutonomyState().halted === true;
  const workflows = ids.map((id) => {
    const found = findWorkflow(items, id);
    if (found.ok && halted)
      return { ...found, ok: false, error: `Stop everything is on, so ${found.name} was not run.` };
    return found;
  });
  for (const row of workflows)
    log(`workflow launch: ${row.id} ${row.ok ? "handed to the page" : row.error}`);
  return { ok: true, workflows };
});

ipcMain.handle("agents:list", () => fridayAgents.list(capabilityRoots()));
// An agent looks (agents:plan) through the gate as a read. One that changes something looks first, and the question
// shows its exact list (agents.cjs apply): neither the page's word nor a flag stands for the owner's yes.
const AGENT_LIST_SHOWN = 12;
const agentTrigger = (options) =>
  ["chat", "voice", "page", "schedule", "event", "workflow", "agent"].includes(options?.trigger)
    ? options.trigger
    : "page";

/** The owner's yes for what an agent found: its question, then the items by name. */
function approveAgentChange({ item, plan, targets, risk }) {
  const facts = {
    count: targets.length || Number(plan?.count) || 0,
    size: plan?.reclaim || plan?.size || "",
    folder: plan?.folder || "",
    olderThanDays: plan?.olderThanDays ?? "",
  };
  const question =
    fillApprovalPrompt(item.approvalPrompt, facts) || `Allow the agent “${item.name}” to do this?`;
  const lines = targets
    .slice(0, AGENT_LIST_SHOWN)
    .map(
      (row) =>
        `• ${row.path}${row.dest ? ` → ${row.dest}` : ""}${row.size ? ` (${row.size})` : ""}`,
    );
  if (targets.length > AGENT_LIST_SHOWN)
    lines.push(`… and ${targets.length - AGENT_LIST_SHOWN} more, listed on the Agents page`);
  return gateToolCall(item.id, risk, facts, {
    prompt: [question, ...lines].join("\n"),
  });
}

async function callAgent(event, method, id, input, options) {
  const agentId = String(id || "");
  const started = Date.now();
  const args = input && typeof input === "object" ? input : {};
  const changes = method === "run" && args.dryRun === false;
  const row = (result, risk) => {
    // A look that is one part of a larger run has its row in that run.
    if (!options?.partOf)
      recordCatalogRun({
        at: started,
        id: result.agentId || agentId,
        action: changes ? "run" : "plan",
        risk,
        trigger: agentTrigger(options),
        decision: result.denied ? "deny" : "allow",
        ok: result.ok === true && result.partial !== true,
        ms: Date.now() - started,
        ...(result.ok && !result.partial ? {} : { error: result.error }),
        failure: result.partial ? "tool" : require("./capability-runs.cjs").failureClass(result),
      });
    return result;
  };
  if (!changes) {
    const item = fridayAgents.find(capabilityRoots(), agentId);
    const verdict = await gateToolCall(agentId, firstRunRisk(item?.id, "safe"), args);
    if (!verdict.allowed)
      return row(
        {
          ok: false,
          error: verdict.reason,
          denied: true,
          ...(verdict.halted ? { halted: true } : {}),
        },
        "safe",
      );
  }
  const result = await fridayAgents[method](capabilityRoots(), agentId, args, {
    allowDisabled:
      (Boolean(options && options.allowDisabled) && fromMainWindow(event)) ||
      (!changes && workflowCovers(options, "agent", agentId)),
    halted: () => ownerAutonomyState().halted === true,
    ...(changes && fromMainWindow(event) ? { approve: approveAgentChange } : {}),
    ...(typeof options?.planHash === "string" ? { planHash: options.planHash } : {}),
    ...(Array.isArray(options?.only) ? { only: options.only.map(String) } : {}),
  });
  return row(result, changes ? "write" : "safe");
}

ipcMain.handle("agents:plan", (e, id, input, options) => callAgent(e, "plan", id, input, options));
ipcMain.handle("agents:run", (e, id, input, options) => callAgent(e, "run", id, input, options));
/** One row in the run log for a whole agent run, which lives on the page's task graph. */
ipcMain.handle("agents:record", (e, row) => {
  const agent = fromMainWindow(e) ? fridayAgents.find(capabilityRoots(), row?.id) : null;
  if (!agent) return { ok: false, error: "That is no agent." };
  workflowPlans.forget(row.runId);
  recordCatalogRun({
    at: Date.now() - (Number(row.ms) || 0),
    id: agent.id,
    action: "run",
    risk: agent.risk,
    trigger: agentTrigger(row),
    ok: row.ok === true,
    ms: Number(row.ms) || 0,
    private: row.private === true,
    ...(row.ok === true ? {} : { error: String(row.error || "It did not finish.") }),
    ...(typeof row.failure === "string" ? { failure: row.failure } : {}),
    ...(typeof row.summary === "string" ? { summary: row.summary } : {}),
  });
  return { ok: true };
});
/** Puts back what an agent moved in one run. */
ipcMain.handle("agents:undo", async (e, undoId) => {
  if (!fromMainWindow(e)) return { ok: false, error: ONLY_TOOLS_PAGE };
  const verdict = await gateToolCall(
    "agents:undo",
    "write",
    { undo: String(undoId || "") },
    {
      prompt: "Put back the files this agent moved?",
    },
  );
  if (!verdict.allowed) return { ok: false, denied: true, error: verdict.reason };
  return require("./agent-files.cjs").undo(getWorkspaceRoot(), String(undoId || ""));
});
ipcMain.handle("modules:list", () => fridayModules.list(capabilityRoots()));
/** Files and folders the owner picked for a module in the system's own dialog: his click lets it read them until FRIDAY closes. */
const modulePicked = { read: new Set(), write: new Set() };
async function moduleFolders() {
  const allowed = await toolFolders();
  return {
    ...allowed,
    read: [...allowed.read, ...modulePicked.read],
    write: [...allowed.write, ...modulePicked.write],
  };
}
ipcMain.handle("modules:pick", async (e, kind) => {
  if (!fromMainWindow(e)) return { ok: false, error: ONLY_TOOLS_PAGE };
  const file = kind === "file";
  const result = await dialog.showOpenDialog(liveWin(), {
    title: file ? "Choose a file" : "Choose a folder",
    properties: [
      file ? "openFile" : "openDirectory",
      ...(kind === "save" ? ["createDirectory"] : []),
    ],
  });
  const picked = result.canceled ? "" : result.filePaths[0];
  if (!picked) return { ok: false, cancelled: true };
  modulePicked[kind === "save" ? "write" : "read"].add(picked);
  return { ok: true, path: picked };
});
/** Who started a module's run, as the caller says; anything else is the page. */
const moduleTrigger = (options) =>
  ["chat", "voice", "page", "schedule", "event", "agent", "workflow"].includes(options?.trigger)
    ? options.trigger
    : "page";
const moduleTools = lazyModule(() => require("./module-tools.cjs"));
/**
 * The run of a module with what it may ask of FRIDAY's own tools (electron/module-tools.cjs): each call it names in its
 * manifest goes through the same gate as any other, on its own tier. A plugin that ships off and was never touched still
 * opens its own book for a module the owner uses; one he switched off stays off.
 */
function moduleRunner(id) {
  const roots = capabilityRoots();
  const item = fridayModules.find(roots, String(id || ""));
  const switches = capabilityIndex.readStateFile(roots.workspaceRoot);
  const { formerIdOf } = require("./friday-contract.cjs");
  return moduleTools.withTools({
    runPack: require("./tool-lifecycle.cjs").runPack,
    added: item?.origin === "workspace",
    describe: (tool, args) => {
      const call = resolveCatalogAction(roots, tool, args);
      return call && !call.error ? call : null;
    },
    call: (tool, args) =>
      invokeCatalogTool(tool, args, {
        via: item?.id || null,
        allowDisabled:
          item?.origin === "app" &&
          tool.startsWith("plugins/core/") &&
          switches.readable !== false &&
          ![tool.split("#")[0], formerIdOf(tool.split("#")[0])].some(
            (one) => switches.value[one] === false || switches.value.prunedToggles?.[one] === false,
          ),
      }),
  });
}
ipcMain.handle("modules:invoke", async (e, id, input, options) =>
  fridayModules.invoke(
    capabilityRoots(),
    String(id || ""),
    // A module that was merged into another still answers to its old id, with its old parameters.
    moduleTools.oldInput(
      fridayModules.find(capabilityRoots(), String(id || "")),
      id,
      input && typeof input === "object" ? input : {},
    ),
    {
      allowDisabled:
        Boolean(options && options.allowDisabled) || workflowCovers(options, "module", id),
      test: options?.test === true && fromMainWindow(e),
      trigger: moduleTrigger(options),
      folders: await moduleFolders(),
      record: recordCatalogRun,
      // The one gate: the owner's rules, the autonomy dial and Stop everything apply here as to every tool call.
      // An action that changes nothing by itself and only asks FRIDAY's tools to is asked about once, by the tool, with
      // exactly what the tool will do.
      approve: ({ item, action, args }) =>
        gateToolCall(
          `${item.id}#${action.name}`,
          moduleTools.onlyAsksTools(item, action)
            ? "safe"
            : firstRunRisk(item.id, action.risk, action.network),
          args,
          {
            policyKeys: [item.id],
            prompt: `Let the module “${item.title}” do “${action.title}”?`,
          },
        ),
      runPack: moduleRunner(id),
    },
  ),
);
/** A module as the small app it is: its forms, its saved records and the views over them, before anything runs. */
ipcMain.handle("modules:report", (_e, id) =>
  fridayModules.report(capabilityRoots(), String(id || "")),
);
/** The owner's own change of a record a module saved. */
ipcMain.handle("modules:data", (e, id, change) =>
  fromMainWindow(e)
    ? fridayModules.dataChange(capabilityRoots(), String(id || ""), change)
    : { ok: false, error: ONLY_TOOLS_PAGE },
);

// ---- Sandbox ----------------------------------------------------------------
ipcMain.handle("sandbox:run", (_e, options) =>
  sandbox.runIsolated({ ...(options || {}), root: getWorkspaceRoot() }),
);

// ---- Sandbox Lab -------------------------------------------------------------
// A real isolated dev/test runtime under <workspace>/sandbox. Nothing here can
// touch the production FRIDAY source without an explicit approved apply.
const sandboxLab = lazyModule(() => require("./sandbox-lab.cjs"));

const labRoot = () => getWorkspaceRoot();
const labSource = () => buildRunner.sourceRoot(buildContext());

ipcMain.handle("sandbox-lab:summary", () => sandboxLab.summary(labRoot(), labSource()));
ipcMain.handle("sandbox-lab:detect", () => sandboxLab.detectRuntime());
ipcMain.handle("sandbox-lab:install-runtime", (_e, id) =>
  sandboxLab.installRuntime(String(id || ""), (event) => send("sandbox-lab:runtime", event)),
);
ipcMain.handle("sandbox-lab:create", (_e, options) =>
  sandboxLab.createProject(labRoot(), { ...(options || {}), sourceRoot: labSource() }),
);
ipcMain.handle("sandbox-lab:remove", (_e, id, keepFiles) =>
  sandboxLab.removeProject(labRoot(), String(id || ""), { keepFiles: Boolean(keepFiles) }),
);
ipcMain.handle("sandbox-lab:files", (_e, id) => sandboxLab.listFiles(labRoot(), String(id || "")));
ipcMain.handle("sandbox-lab:plan-checks", (_e, id) =>
  sandboxLab.planProjectChecks(labRoot(), String(id || "")),
);
ipcMain.handle("sandbox-lab:read", (_e, id, file) =>
  sandboxLab.readFile(labRoot(), String(id || ""), String(file || "")),
);
ipcMain.handle("sandbox-lab:write", (_e, id, file, content) =>
  sandboxLab.writeFile(labRoot(), String(id || ""), String(file || ""), content),
);
ipcMain.handle("sandbox-lab:delete", (_e, id, file) =>
  sandboxLab.deleteFile(labRoot(), String(id || ""), String(file || "")),
);
ipcMain.handle("sandbox-lab:import-folder", async (_e, id) => {
  const result = await dialog.showOpenDialog(liveWin(), {
    title: "Import a folder into the sandbox project",
    properties: ["openDirectory"],
  });
  if (result.canceled || !result.filePaths[0]) return { ok: false, cancelled: true };
  return sandboxLab.importFolder(labRoot(), { id: String(id || ""), folder: result.filePaths[0] });
});
ipcMain.handle("sandbox-lab:exec", (_e, options) =>
  sandboxLab.runCommand(labRoot(), options || {}, (event) => send("sandbox-lab:output", event)),
);
// Sandbox isolation engines — detect, install from open-source sources and
// choose which one a project runs under.
ipcMain.handle("sandbox-lab:engines", () => sandboxLab.detectEngines());
ipcMain.handle("sandbox-lab:install-engine", async (_e, id) => {
  const engineId = String(id || "");
  const result = await sandboxLab.installEngine(engineId, (event) =>
    send("sandbox-lab:runtime", event),
  );
  // A Windows-feature engine (WSL, Windows Sandbox) only finishes after a
  // Windows restart. Route that through the one authoritative restart notice
  // so it survives navigation, exactly like the phone-companion toggle does.
  if (result?.ok && result.restartRequired)
    noteRestartRequired(`${engineId} installed - restart Windows to finish enabling it`);
  return result;
});

// "Installed but not running" is repairable: really start the daemon
// (Docker Desktop, the Podman machine) and wait for its own ready probe. A sandbox engine is a child app: its start
// waits in the governor's app lane, with a deadline.
ipcMain.handle("sandbox-lab:start-engine", (_e, id) =>
  cappedJob("app", () =>
    sandboxLab.startEngineService(String(id || ""), (event) => send("sandbox-lab:runtime", event)),
  ),
);

ipcMain.handle("sandbox-lab:set-engine", (_e, id, engine) =>
  sandboxLab.setProjectEngine(labRoot(), String(id || ""), String(engine || "process")),
);
ipcMain.handle("sandbox-lab:launch-engine", (_e, id, dir) =>
  sandboxLab.launchEngine(String(id || ""), { dir: dir ? String(dir) : undefined }),
);
ipcMain.handle("sandbox-lab:cancel", (_e, runId) => sandboxLab.cancelRun(String(runId || "")));

// ---- real workspace terminal (replaces the old simulated shell) ----------
const terminal = lazyModule(() => require("./terminal.cjs"));
/** The FRIDAY venv interpreter, so `python` runs in FRIDAY's own environment. */
async function terminalPython() {
  try {
    const found = await require("./python.cjs").resolvePython(null);
    return found?.executable || null;
  } catch {
    return null;
  }
}
ipcMain.handle("terminal:exec", async (_e, options) => {
  const { origin, ...request } = options || {};
  const command = String(request.command || "");
  // Gated by default: only the explicit owner mark, which the Terminal page's own runner sets for what the owner types,
  // skips the gate. A call with no origin, an unknown one or "agent" is FRIDAY's own (the renderer cannot be trusted
  // to remember a flag), so it follows the same rules as every other tool call.
  const ownerTyped = origin === "owner";
  const startedAt = Date.now();
  // Stop everything also stops FRIDAY's own shell commands: none starts while it is halted.
  if (!ownerTyped && ownerAutonomyState().halted === true) {
    return { ok: false, error: "Stop everything is on, so the command was not run." };
  }
  // A command that is not a plain read/check goes through the same permission gate as every other write/exec tool.
  // A folder with its own repository or project can run its own hooks and scripts: there only cmd built-ins pass.
  const root = getWorkspaceRoot();
  if (
    !ownerTyped &&
    terminal.classifyCommand(command, {
      untrusted: terminal.isUntrustedFolder(root, request.cwd),
    }) === "exec"
  ) {
    const verdict = await authorizeToolCall("terminal.exec", { command });
    if (!verdict.allowed) {
      return { ok: false, error: verdict.reason || "The command was not allowed." };
    }
    // The invoke ended with a budget error while the question was open: a late Allow does not run it.
    if (ipcBudgetTable.waitExpired("terminal:exec", [options], startedAt)) {
      return { ok: false, error: "The wait for your answer ended, so the command was not run." };
    }
  }
  return terminal.runCommand(root, { ...request, python: await terminalPython() }, (event) =>
    send("terminal:output", event),
  );
});
ipcMain.handle("terminal:cancel", (_e, runId) => terminal.cancelRun(String(runId || "")));
ipcMain.handle("terminal:write", (_e, runId, data) =>
  terminal.writeStdin(String(runId || ""), String(data ?? "")),
);
ipcMain.handle("terminal:runs", () => terminal.listRuns());
ipcMain.handle("terminal:shells", async () =>
  terminal.listShells({ root: getWorkspaceRoot(), python: await terminalPython() }),
);
ipcMain.handle("terminal:cd", (_e, cwd, target) =>
  terminal.resolveCd(getWorkspaceRoot(), String(cwd || ""), String(target || "")),
);
ipcMain.handle("terminal:cwd", () => ({ root: getWorkspaceRoot() }));

ipcMain.handle("sandbox-lab:log", (_e, id) => sandboxLab.readLog(labRoot(), String(id || "")));
ipcMain.handle("sandbox-lab:diff", (_e, id) =>
  sandboxLab.diffToSource(labRoot(), String(id || ""), labSource()),
);
ipcMain.handle("sandbox-lab:apply", (_e, options) =>
  sandboxLab.applyAndVerify(
    labRoot(),
    { ...(options || {}), sourceRoot: labSource() },
    (progress) => send("sandbox-lab:apply-progress", progress),
  ),
);
ipcMain.handle("sandbox-lab:rollback", (_e, applyId) =>
  sandboxLab.rollbackApply(labRoot(), String(applyId || "")),
);
ipcMain.handle("sandbox-lab:reveal", (_e, target) => {
  const base = sandboxLab.paths(labRoot() || app.getPath("documents")).base;
  const full =
    target && path.isAbsolute(String(target))
      ? String(target)
      : path.join(base, String(target || ""));
  shell.showItemInFolder(full);
  return { ok: true, path: full };
});
ipcMain.handle("sandbox-lab:config", (_e, patch) =>
  patch ? sandboxLab.setConfig(labRoot(), patch) : sandboxLab.config(labRoot()),
);

// ---- Identity ---------------------------------------------------------------
// The compiled persona + rule book is mirrored to disk so the Python kernel
// injects the exact same identity as the renderer, for every model.
ipcMain.handle("identity:write", (_e, prompt) => {
  const root = getWorkspaceRoot();
  if (!root) return { ok: false, error: "No FRIDAY workspace is selected." };
  try {
    const dir = path.join(root, "brain-data", "personality");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "identity.txt"), String(prompt || ""), "utf8");
    return { ok: true, file: path.join(dir, "identity.txt") };
  } catch (error) {
    return { ok: false, error: String(error.message || error) };
  }
});

// ---- Environment / dependency registry -------------------------------------
// Same module the setup scripts and the readiness test use, so the desktop app
// and the browser build always report identical component health.
ipcMain.handle("env:registry", () => envRegistry.readRegistry());
/**
 * The registry probes are synchronous child processes (npm, Python, pip).
 * They run in the scan worker so the window keeps painting; on the main thread
 * they held it long enough for Windows to mark FRIDAY "Not Responding".
 */
function envRegistryJob(job, id) {
  // Reading a member loads the registry, which is also what learns where it lives (envRegistryPath).
  void envRegistry.readRegistry;
  const fallback = () =>
    job === "env-refresh"
      ? envRegistry.refreshRegistry()
      : id
        ? envRegistry.repairComponent(String(id))
        : envRegistry.repairAll();
  if (!envRegistryPath) return Promise.resolve().then(fallback);
  const { Worker } = require("node:worker_threads");
  return new Promise((resolve) => {
    let worker;
    try {
      worker = new Worker(path.join(__dirname, "scan-worker.cjs"), {
        workerData: {
          job,
          id: id || null,
          registryPath: envRegistryPath,
          resourcesPath: process.resourcesPath || "",
          packaged: app.isPackaged
            ? { exe: process.execPath, appPath: app.getAppPath(), version: app.getVersion() }
            : null,
        },
      });
    } catch {
      resolve(fallback());
      return;
    }
    worker.once("message", (message) =>
      resolve(message && message.ok ? message.result : fallback()),
    );
    worker.once("error", () => resolve(fallback()));
  });
}

ipcMain.handle("env:refresh", () => envRegistryJob("env-refresh"));
ipcMain.handle("env:repair", async (_e, id) => {
  const result = await envRegistryJob("env-repair", id);
  send("env:repaired", result);
  return result;
});
ipcMain.handle("env:readiness", () =>
  runReadiness({
    win: liveWin(),
    waitForKernel,
    kernelUrl: `http://${KERNEL_HOST}:${KERNEL_PORT}`,
    kernelRequest,
    getWorkspaceRoot,
    kernelInstanceId: () => kernelInstanceId,
    kernelFailure: () => kernelFailure,
    kernelOutput: () => kernelBind.tailKernelOutput(paths.root(), 6),
    kernelFacts: () => ({
      pid: kernel && kernel.pid ? kernel.pid : null,
      port: KERNEL_PORT,
      instanceId: kernelInstanceId || "",
    }),
    trace: (milestone, extra) => readinessTrace.trace(milestone, extra),
  }),
);

/** One turn of the message loop: the window's own messages and the splash's facts are served between two chunks. */
const yieldToLoop = () => new Promise((resolve) => setImmediate(resolve));

/** The most the kernel start waits for the secret stores to open (they carry on in the background after this). */
const SECRETS_PRIME_CAP_MS = 1000;

/**
 * The folder work that used to run before the window existed. It now runs right after the window is created, in chunks
 * with a turn of the message loop between them, and each chunk names itself on the splash: the first window, the splash
 * and the tray are on screen first, and the kernel starts as soon as the last chunk is done (it reads the folder, the
 * canonical config and the migrated data, so it still comes after them). Never throws.
 */
async function prepareRootAfterWindow(root) {
  const stage = (text) => {
    if (earlySplash.shown) earlySplash.status(text);
  };
  try {
    if (root) {
      stage("Checking your storage");
      // Only a bounded look at each folder here (does it hold a file?): the full count of up to 20000 files in each
      // of ten folders runs after the first window, off the message loop (the "storage-measure" idle task below).
      const storage = storageManager.prepare(root, { version: productVersion(), measure: false });
      pendingStorageReport = storage;
      if (storage) {
        boot(
          "Checking storage",
          "ok",
          `${storage.reusable.length} resources reused` +
            (storage.cleaned.removed.length
              ? `, ${storage.cleaned.removed.length} temporary items cleaned`
              : ""),
        );
      }
      // Speech, voice and chat models that setup and the build already downloaded
      // before a folder was chosen move into this root instead of being fetched
      // again. The speech worker waits for this (stt.cjs prepareWeights).
      void adoptStagedDownloads(root);
      await yieldToLoop();
      stage("Checking your FRIDAY folder");
      // Deterministic order: canonical paths → config → root descriptors, all
      // validated in-process BEFORE the kernel or any other subsystem reads them.
      const config = ensureCanonicalConfig(root);
      ensureRootFiles(root, { version: productVersion() });
      const folder = systemHealth.rootHealth({ fs, root });
      boot(
        "Checking folder",
        folder.ok ? "ok" : "warn",
        folder.ok
          ? folder.freeGb === null
            ? root
            : `${folder.freeGb} GB free`
          : folder.problems.join(" "),
      );
      if (!folder.ok) log(`FRIDAY folder problem: ${folder.problems.join(" ")}`, "warn");
      boot(
        "Loading configuration",
        "ok",
        config.repaired.length
          ? `repaired ${config.repaired.join(", ")}`
          : path.join(root, "config"),
      );
      await yieldToLoop();
      stage("Bringing your stored data up to date");
      // Stored data is brought to this build's shape, then the built-in capabilities are reconciled
      // with the owner's record, both before the kernel reads anything. Neither step can stop boot.
      scheduler.milestone("folder-ready");
      await runDataBootSteps(root);
      scheduler.milestone("data-steps-done");
      await yieldToLoop();
    }
    scheduler.milestone("boot-sync-done");
    // The folder and its saved state are known now, before the kernel is spawned: the boot screen shows those two stages
    // done during the AI service's start, not after it (the startup flow does not report them again).
    startupFlow.reportWorkspace(boot, startupFlow.describeWorkspace(root));
    earlyWorkspaceReport = root || null;
    healStaleBootState(root);
    try {
      // An entry written by an older build had no sign-in marker (and, in a portable build, a dead path).
      if (PORTABLE_RUN) {
        if (loginItem.release(app, { env: process.env, execPath: process.execPath })) {
          log("portable: removed a start-at-sign-in entry an earlier build wrote for this file");
        }
      } else if (loginItem.migrate(app)) {
        log("start at sign-in: rewrote the entry in its current form");
      }
    } catch (error) {
      log(`start at sign-in migration skipped: ${error?.message || error}`);
    }
    await yieldToLoop();
  } catch (error) {
    log(`folder preparation after the window failed: ${error?.stack || error}`);
  }
}

// ---- Lifecycle -------------------------------------------------------------
app
  .whenReady()
  .then(async () => {
    // The splash (created by the first ready callback) is on its way to the screen: let it load, a few hundred
    // milliseconds at most, before the main thread goes into the folder, settings and window work.
    await earlySplash.whenPainted(350);
    try {
      paths.setFallbackRoot(app.getPath("userData"));
    } catch {
      /* userData is unavailable in some test harnesses; the tmp fallback stands */
    }
    if (process.env.FRIDAY_READINESS === "1") readinessTrace.trace("user-data");
    if (!fridayInstanceLockHeld && process.env.FRIDAY_READINESS === "1") {
      finishReadiness({
        ok: false,
        stages: [],
        error: "another FRIDAY already holds this PC",
      });
    }
    if (!fridayInstanceLockHeld) return;
    // The interface bundle is listed in the background while the window is built, so the first friday:// request finds
    // the list ready (the handler installs once; the window's load asks again and gets the same one).
    renderer.registerHandler(log);
    // This code has loaded: the first stage of the boot plan is done (the boot window shows it working until now).
    boot("Loading program", "ok");
    readinessTrace.trace("app-ready");
    // The bootstrap entry noted both (the real ready, the splash) before this module was loaded.
    const noted = (globalThis.__fridayBootstrap && globalThis.__fridayBootstrap.marks) || {};
    if (!noted["app-ready"]) scheduler.milestone("app-ready");
    seedHardwareFromDisk();
    if (earlySplash.shown && !noted["splash-shown"]) scheduler.milestone("splash-shown");
    if (process.env.FRIDAY_BOOT_SELFTEST) armBootSelfTestWatchdog();
    ownerPidRegistry();
    // Secrets are opened now that the app is ready (never earlier: see lazy-electron.cjs).
    // Opening the stored keys asks the OS keystore, which can take a moment: it starts right after the window is
    // created (the page loads in its own process meanwhile) and is awaited before the kernel starts, so the window no
    // longer waits for it.
    let secretsPrimed = Promise.resolve();
    log(`FRIDAY ${productVersion()} starting · packaged=${app.isPackaged}`);
    // Voice needs the microphone. Electron denies every permission request by
    // default when no handler is installed, which is what made the renderer's
    // getUserMedia report "Microphone unavailable" even with Windows itself
    // allowing it. Only "media" is granted here — screen capture runs in the
    // main process through desktopCapturer and never asks the session, so
    // "display-capture" deliberately stays denied. FRIDAY's embedded browser
    // keeps its own stricter handler on its own session (browser-live.cjs).
    try {
      // Only FRIDAY's own pages may use them (voice-ipc.cjs mediaPermissionDecision); anything else a session ever
      // loads gets nothing.
      session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => {
        let url = details?.requestingUrl || "";
        if (!url) {
          try {
            url = wc?.getURL?.() || "";
          } catch {
            url = "";
          }
        }
        callback(
          voiceIpc.mediaPermissionDecision({ permission, url, devUrl: process.env.FRIDAY_DEV_URL }),
        );
      });
      session.defaultSession.setPermissionCheckHandler(
        (wc, permission, requestingOrigin, details) =>
          voiceIpc.mediaPermissionDecision({
            permission,
            url: details?.requestingUrl || requestingOrigin || wc?.getURL?.() || "",
            devUrl: process.env.FRIDAY_DEV_URL,
          }),
      );
      log("session permissions: microphone/camera allowed, everything else denied");
      const { powerMonitor } = require("electron");
      if (powerMonitor && !powerResumeBound) {
        powerResumeBound = true;
        const wakeSession = () => {
          // A PC that woke may have a different graphics card awake (a laptop, a dock): ask nvidia-smi again.
          try {
            require("./voice-weights.cjs").resetNvidiaSmiCache();
          } catch {
            /* the next voice check reads it anyway */
          }
          for (const open of BrowserWindow.getAllWindows()) {
            if (!open.isDestroyed()) open.webContents.send("system:resume");
          }
          if (catalogueArmed) void runCatalogueRefresh("sleep-resume");
          if (!kernel && !kernelReady && !app.__fridayQuitting) {
            void startKernel(getWorkspaceRoot()).catch((error) => {
              log(`resume kernel: ${error?.message || error}`);
            });
          }
        };
        powerMonitor.on("resume", wakeSession);
        powerMonitor.on("unlock-screen", wakeSession);
        visibility.attachPower(powerMonitor);
        powerMonitor.on("resume", () => recoverAfterWake("sleep"));
        powerMonitor.on("unlock-screen", () => recoverAfterWake("unlock"));
        startPressureMonitor(powerMonitor);
        // Going to sleep: send what is still waiting on a save delay now, because nothing says the page
        // is hiding when the lid closes. The pressure timer stops while the PC sleeps.
        const tellPagesSuspend = () => {
          for (const open of BrowserWindow.getAllWindows()) {
            if (!open.isDestroyed()) open.webContents.send("system:suspend");
          }
        };
        powerMonitor.on("suspend", () => {
          if (pressureMonitor) pressureMonitor.stop();
          tellPagesSuspend();
        });
        // A locked PC is not listening: Auto closes the microphone at the lock, as it does at sleep, and the unlock
        // (wakeSession above) opens it again. A lock without sleep used to leave the microphone live behind it.
        powerMonitor.on("lock-screen", tellPagesSuspend);
        powerMonitor.on("resume", () => {
          if (pressureMonitor) pressureMonitor.start();
        });
        powerMonitor.on("shutdown", () => {
          void life.onSessionEnd("os-shutdown");
        });
        // A display plugged in or out, or a new resolution or scale: the window state is sent again, a window left off
        // every screen is centred and the page repaints at the new scale.
        const displayChanged = () => {
          refitWindowMinimum();
          pushWindowState();
          keepWindowOnScreen();
          repaintWindow("display change");
          // A new refresh rate, scale or panel changes what the page may draw: it gets the profile again if it moved.
          pushPerfProfile("display change");
        };
        screen.on("display-added", displayChanged);
        screen.on("display-removed", displayChanged);
        screen.on("display-metrics-changed", displayChanged);
      }
    } catch (err) {
      log(`permission handler install failed: ${String(err?.message || err)}`);
    }

    scheduler.milestone("session-ready");
    const bootStartedAt = Date.now();
    loopLag.start();
    systemMonitor.setLoopLagReader(() => loopLag.read());
    priority.setUiFocus(false);
    // Before the window exists, so the first window-state save cannot turn a first start into a normal one.
    bootPlanState = bootPlan.planFor(
      bootPlan.bootModeFor({
        argv: process.argv,
        firstRun: !readSettings().windowState,
        loginArg: loginItem.LOGIN_ARG,
      }),
      { startedAt: bootTracker.startedAt },
    );
    boot("Detecting installation", "ok", path.dirname(app.getPath("exe")));
    // The root is settled BEFORE the window exists so the first workspace:get / first-run:state IPC sees the real
    // root — otherwise a fresh install races into the folder-picker while the lookup is still in flight, and
    // first-run.json can land in the userData fallback. The installed program's own folder is published at once; Setup's
    // HKCU WorkspacePath is awaited here only for a start that is not in its own folder, and is otherwise only repaired
    // in the background (repairWorkspacePointer).
    const root = await resolveWorkspaceRoot();
    scheduler.milestone("root-resolved");
    if (root) stallJournal.shared.useDir(path.join(root, "logs"));
    bootTimelineCold = readColdFlags(root, bootPlanState && bootPlanState.mode).catch(() => ({}));
    readinessTrace.trace("root-selected", { selected: Boolean(root) });
    // The folder work (storage, config, data steps, stale-state heal, sign-in entry) runs right after the window is
    // created, in chunks (prepareRootAfterWindow). Screen-vision state only follows the chosen folder here.
    screenVision.setRoot(root);
    camera.setRoot(root);
    if (loginLaunchHidden()) {
      log("started at login; waiting for Windows sign-in to settle");
      await new Promise((resolve) => setTimeout(resolve, 2500));
    }

    // A FRIDAY Test profile an update set aside comes back FIRST: this is cheap and synchronous, and it runs before the
    // window exists, so no early call of the page can write under the root and make the restore see a profile with data
    // in it. It is before anything creates the folder layout or runs a data step on an empty profile.
    if (root) paths.restoreTestProfile(root, { log: (m) => log(m) });

    try {
      createWindow();
    } catch (err) {
      openRootReady();
      earlySplash.close();
      log(`window creation failed: ${err?.stack || err}`);
      if (process.env.FRIDAY_BOOT_SELFTEST) {
        finishBootSelfTest(1, `FRIDAY_BOOT_SELFTEST_FAIL ${err?.message || err}`);
      } else if (process.env.FRIDAY_READINESS === "1") {
        finishReadiness({ ok: false, stages: [], error: String(err?.message || err) });
      } else dialog.showErrorBox("FRIDAY failed to start", String(err?.stack || err));
      return;
    }
    readinessTrace.trace("window-created");
    scheduler.milestone("window-created");
    // The interpreter probe (one `python -c` per candidate) is the longest wait the kernel start still has behind the
    // folder work, and it needs nothing from it: it starts here, beside the window, and `startKernelNow` joins this same
    // probe (electron/python.cjs shares a probe in flight). The harness runs resolve their own interpreter.
    if (!process.env.FRIDAY_BOOT_SELFTEST && process.env.FRIDAY_READINESS !== "1") {
      void resolvePython(app.isPackaged ? null : path.join(__dirname, "..")).catch(() => null);
    }
    secretsPrimed = primeSecretStores().then(() => scheduler.milestone("secrets-ready"));

    // The window is up (the boot screen shows the start), so the early recovery question no longer keeps it waiting
    // (the Test profile restore already ran above, before the window). It still runs before any folder work or data
    // step below, and the page's questions about the folder wait for it (rootReady).
    try {
      // A new version that crashes before its health check ever runs would leave no rollback anywhere: the second launch
      // on the same update record asks whether to put the pre-update data back.
      if (root) await offerBootRecovery(root);
      void settleSetupPending();
      // The layout repair, the storage manager and the stale-temporary cleanup run in prepareRootAfterWindow.
    } finally {
      openRootReady();
    }

    // The smoke test only needs a mounted window. Python extraction and the
    // kernel spawn used to run first and block this process until the 240s
    // kill. A normal launch still starts the kernel below.
    if (process.env.FRIDAY_BOOT_SELFTEST) {
      await prepareRootAfterWindow(root);
      scheduleBootSelfTest(win);
      boot("Starting services", "ok", "boot self-test checks the window only");
      return;
    }

    // Readiness checks the window, kernel, database, model, chat, voice and
    // one task. Tray, plugins, catalogues and provider probes are not part of
    // that contract, and on a runner they wait on the network or on devices.
    if (readinessTrace.backgroundWorkAllowed()) {
      startupTasks.register({
        id: "tray",
        // Critical: the tray is made right after the window (before the folder work and the kernel), so the taskbar
        // and the tray answer from the first second, and a close-to-tray always has an icon to come back from.
        phase: "critical",
        timeoutMs: 4000,
        readiness: false,
        run() {
          // The tray icon is on screen while FRIDAY runs (open, pause the microphone, quit). Closing the window hides
          // it only when the owner turned Minimize to system tray on; otherwise the X quits and the icon goes first.
          tray.init({
            iconPath: appIconPath(),
            log,
            onOpen: () => showFridayWindow(),
            onQuit: () => quitFriday(),
            // Mute, Stop speaking and Open voice settings are requests: the renderer owns the voice session, does it, and
            // reports the resulting state back (voice:state), which is what the tray then shows.
            onMuteToggle: (muted) =>
              send("voice:tray-command", { command: "mute", muted: muted === true }),
            onStopSpeaking: () => send("voice:tray-command", { command: "stop-speaking" }),
            onOpenVoiceSettings: () => {
              showFridayWindow();
              send("voice:tray-command", { command: "open-voice-settings" });
            },
            onPauseToggle: (paused) => {
              // The renderer's own line is stale the moment the tray flips pause: show the plain state until it reports.
              tray.setState({ paused, tooltip: "" });
              // Pausing fails safe and mutes the speech worker at once. Resuming is only a request: the renderer
              // may refuse (Stop everything is on), so the worker is unmuted from its voice:state report.
              if (paused) stt.onMute(true);
              else trayResumeRequested = true;
              // The renderer owns the microphone; it really stops/starts it and then
              // reports the resulting state back through voice:state.
              send("voice:pause", { paused });
            },
          });
        },
      });
      startupTasks.register({
        id: "capability-watch",
        phase: "after-first-paint",
        timeoutMs: 4000,
        readiness: false,
        run() {
          liveBrowser.init({ send, workspaceRoot: getWorkspaceRoot });
          // Watch every capability tree so a newly dropped agent/skill/tool/plugin
          // manifest appears in the UI without a restart.
          stopCapabilityWatch?.();
          stopCapabilityWatch = capabilityIndex.watch(capabilityRoots(), (info) =>
            send("capabilities:changed", info),
          );
        },
      });
      startupTasks.register({
        id: "catalogue-refresh",
        phase: "after-first-paint",
        timeoutMs: 4000,
        readiness: false,
        run() {
          catalogueArmed = true;
          seedCatalogueFromDisk();
          armCatalogueSchedule();
          void runCatalogueRefresh("startup");
          return { armed: true, policy: "catalogue-24h" };
        },
      });
      // Runtime files an older build left stale are refreshed in the background, after the window is up; the task
      // starts the work and returns, so neither boot nor the phase waits for it, and it never throws. A pack in use
      // is left for the next start (see bundled-runtime.cjs).
      startupTasks.register({
        id: "bundled-runtime-refresh",
        phase: "after-first-paint",
        timeoutMs: 4000,
        readiness: false,
        run() {
          try {
            void Promise.resolve(require("./bundled-runtime.cjs").refreshStale?.({ root })).catch(
              () => {},
            );
          } catch {
            /* optional */
          }
        },
      });
      // The tray first (critical), then the after-first-paint tasks: both start now and neither is waited for, so
      // the folder work and the kernel below are never held behind a first-paint gate.
      void startupTasks.runPhase("critical");
      void startupTasks.runPhase("after-first-paint");
    }
    // The window and the tray get one turn of the message loop, then the folder work runs in chunks.
    await yieldToLoop();
    await prepareRootAfterWindow(root);

    // Start the kernel before scans and runtime detection. Those jobs may take
    // seconds on a large workspace, but chat and navigation must be ready now.
    // A PC with no saved plan (the first start) learns its hardware before the kernel is spawned, so even that first
    // spawn has its thread and memory budget; a saved plan makes this a no-op and the probe runs later.
    if (!lastHardware && !hardwareBoot) hardwareBoot = detectHardwareCached().catch(() => null);
    // The secret stores open beside the folder work; the kernel waits for them for a second at most (they carry on).
    await Promise.race([
      secretsPrimed,
      new Promise((resolve) => setTimeout(resolve, SECRETS_PRIME_CAP_MS).unref?.()),
    ]);
    await startKernel(root);
    // The process exists now, but "Starting services" is only done when its /health answers (waitForKernel reports
    // it). A spawn or configuration failure was already recorded as a warn by startKernel: it is never overwritten.
    if (kernel) {
      bootBegin("Starting services", `waiting for the AI service on ${KERNEL_HOST}:${KERNEL_PORT}`);
    }
    if (readinessTrace.backgroundWorkAllowed()) {
      startupTasks.register({
        id: "model-registry",
        phase: "idle",
        timeoutMs: 4000,
        readiness: false,
        run() {
          startModelRegistryRefresh();
        },
      });
      startupTasks.register({
        id: "post-update-model-check",
        phase: "idle",
        timeoutMs: 8000,
        readiness: false,
        run() {
          void runPostUpdateModelCheck();
          return { armed: true, policy: "once-per-version" };
        },
      });
      // The compile cache of the modules this start loaded is written now, once, instead of only at a clean exit: a start
      // that is killed, crashes or ends in the installer smoke would otherwise leave nothing for the next start.
      startupTasks.register({
        id: "compile-cache-flush",
        phase: "idle",
        timeoutMs: 2000,
        readiness: false,
        run() {
          if (process.env.FRIDAY_BOOT_SELFTEST) return { armed: false, reason: "self-test" };
          try {
            const flushed = require("node:module").flushCompileCache;
            if (typeof flushed !== "function") return { armed: false, reason: "not supported" };
            flushed();
            return { armed: true, once: true };
          } catch (error) {
            log(`compile cache flush: ${String(error?.message || error)}`);
            return { armed: false, reason: "failed" };
          }
        },
      });
      startupTasks.register({
        id: "voice-heal",
        phase: "idle",
        timeoutMs: 1000,
        readiness: false,
        run() {
          // Auto mode ticks the one policy in src/lib/friday/voice-heal.ts.
          // This task does not start a second timer.
          return { armed: true, policy: "voice-heal" };
        },
      });
      startupTasks.register({
        id: "voice-plan",
        phase: "idle",
        timeoutMs: 20000,
        readiness: false,
        async run() {
          // The plan of this PC reaches the speech worker at start, not only when Settings or Voice Diagnostics is opened:
          // Auto listens with the size the plan chose (voice-install bootModel).
          const budget = await readVoiceBudget();
          return { armed: true, sttSize: budget.sttSize, device: budget.sttDevice };
        },
      });
      startupTasks.register({
        id: "voice-health",
        phase: "idle",
        timeoutMs: 1000,
        readiness: false,
        run() {
          const health = require("./voice-health.cjs");
          health.startVoiceHealthProbe((plan) => {
            if (!plan.local) return;
            void stt.status(false, { localOnly: !plan.network });
          }, voicePrivacyOn);
          return { armed: true, policy: "voice-heal", probe: "voice-health" };
        },
      });
      // The startup flow is critical, not idle: it verifies the kernel and reports "FRIDAY ready" (the boot screen
      // leaves on it), so it starts the moment the kernel is spawned and never waits for a calm PC. Everything above
      // it is idle-only work and runs after FRIDAY is ready (see the idle gate).
      startupTasks.register({
        id: "startup-flow",
        phase: "critical",
        timeoutMs: 8000,
        readiness: false,
        run() {
          startAfterKernel(root, bootStartedAt);
        },
      });
      void startupTasks.runPhase("critical");
      void startupTasks.runPhase("idle", { budgetMs: IDLE_PHASE_BUDGET_MS });
    }
    noteStartup("interactive");
    commitBootTimeline();
    if (process.env.FRIDAY_DEBUG === "1" && process.env.FRIDAY_READINESS !== "1") {
      eventLoopLag = require("./event-loop-lag.cjs").startEventLoopLag({
        file: path.join(app.getPath("userData"), "logs", "event-loop.jsonl"),
      });
    }

    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
      else showFridayWindow();
    });
  })
  .catch((err) => {
    // The failure is reported on the window when one exists, in an error box when none was created, and in the log;
    // the process is never left running with nothing on screen.
    log(`startup sequence failed: ${err?.stack || err}`);
    boot("Starting services", "warn", String(err?.message || err));
    // A start that failed leaves the gentle start-up mode: the IPC wait, the freeze guard and the held work behave as in
    // a running FRIDAY instead of waiting for a "FRIDAY ready" that will not come.
    try {
      markFridayReady();
      scheduler.markReady();
      openRootReady();
      if (liveWin()) {
        earlySplash.fail(String(err?.message || err));
      } else {
        // No window was ever created: say so instead of leaving a live process with nothing on screen.
        earlySplash.close();
        if (process.env.FRIDAY_BOOT_SELFTEST) {
          finishBootSelfTest(1, `FRIDAY_BOOT_SELFTEST_FAIL ${err?.message || err}`);
        } else if (process.env.FRIDAY_READINESS === "1") {
          finishReadiness({ ok: false, stages: [], error: String(err?.message || err) });
        } else dialog.showErrorBox("FRIDAY failed to start", String(err?.stack || err));
      }
    } catch {
      /* the log line above stands */
    }
  });

function startAfterKernel(root, bootStartedAt) {
  // Stage 3 of the staged start (electron/startup-scheduler.cjs): each piece is a task with a cost class. A task starts
  // only when the PC is calm and its class has room (per tier), so the scans, probes and plugin processes no longer
  // run on top of each other and of the owner's first clicks. The order is the order of importance.
  // The owner's "keep loaded" models are known before any model is touched.
  try {
    applyKeepLoaded();
  } catch {
    /* nothing is pinned by default */
  }
  let pluginsDone = () => {};
  const pluginsLoaded = new Promise((resolve) => {
    pluginsDone = resolve;
  });

  // The hardware plan first: it sizes everything after it (and the next kernel start).
  scheduler.define({
    id: "hardware",
    label: "Checking acceleration",
    cost: "spawn",
    run: () => {
      // The boot screen shows this stage working (with its clock) from the moment it really starts.
      bootBegin("Checking acceleration");
      warmChatPlan();
      // A probe that already answered this start (the first start probes before the kernel) is not repeated.
      const answered = Boolean(lastHardware && hardwareAt > 0);
      hardwareBoot = (
        answered ? Promise.resolve(lastHardware) : detectHardware(hardwareProbeOptions())
      )
        .then(async (hw) => {
          if (!answered) adoptHardware(hw);
          const graphics = (await gpuReport()).text;
          boot(
            "Checking acceleration",
            "ok",
            `${hw.plan.backend.toUpperCase()} · ${hw.cpu.physicalCores ?? hw.cpu.cores} cores · ${hw.plan.reason}${graphics ? ` · ${graphics}` : ""}`,
          );
          if (graphics) log(graphics);
        })
        .catch(() => boot("Checking acceleration", "warn"));

      return hardwareBoot;
    },
  });

  // The speech ear, her voice and the fast chat model load beside the kernel's import: right after the spawn on a strong PC, once
  // FRIDAY is ready on a common or small one (TIER_POLICY warmAt). Three background stages of the boot plan; none holds
  // the boot screen, and loading a model never opens the microphone. A start that runs no background work skips them.
  if (!process.env.FRIDAY_BOOT_SELFTEST) {
    scheduler.define({
      id: "voice-warm",
      label: "Preparing speech recognition",
      cost: "cpu",
      run: () => {
        void bootWarmNow().warmSpeech();
      },
    });
    scheduler.define({
      id: "speaker-warm",
      label: "Preparing FRIDAY Voice",
      cost: "cpu",
      run: () => {
        void bootWarmNow().warmSpeaker();
      },
    });
    scheduler.define({
      id: "model-warm",
      label: "Warming the chat model",
      cost: "cpu",
      run: () => {
        void bootWarmNow().warmModel();
      },
    });
    // What setup installed outside the app joins the install index once (electron/boot-warm.cjs adoptInventory).
    scheduler.define({
      id: "inventory-adopt",
      label: "Reading what setup installed",
      cost: "disk",
      run: () => {
        void bootWarmNow().adoptInventory();
      },
    });
  }

  // The workspace: registry, scan, watcher, self-maintenance (disk).
  scheduler.define({
    id: "workspace",
    label: "Scanning folders",
    cost: "disk",
    run: () => {
      // The boot screen shows this stage working (with its clock) from the moment it really starts.
      if (root) bootBegin("Scanning folders");
      if (root) {
        // "Detecting workspace" is an essential stage and is reported by the startup flow (electron/startup.cjs), not
        // here: this task waits for a calm PC and would have left the stage open until after "FRIDAY ready".
        const verified = verifyWorkspace(root);
        if (verified.exists) {
          ensureRootFiles(root, { version: productVersion() });
          log("workspace.json read");
          // Rebuild the root's own indexes: every component is re-validated
          // against disk, so nothing counts as installed just because a folder
          // exists. Off the first paint — never blocks the window.
          setImmediate(() => {
            const bootMs = Date.now() - bootStartedAt;
            void voiceTurn
              .whenQuiet()
              .then(() => rebuildRootIndexes(root, { ms: bootMs }))
              .then((result) => {
                if (!result) return boot("Rebuilding registry", "warn", "registry not written");
                const { totals } = result.registry;
                boot(
                  "Rebuilding registry",
                  totals.invalid ? "warn" : "ok",
                  `${totals.registered}/${totals.components} components validated`,
                );
              });
          });
          // "Scanning folders" is done when the scan is: it is reported from the scan's own result below.
          void rescan(root)
            .then((scan) => {
              const found = ["plugins", "modules", "agents", "skills", "workflows"].reduce(
                (sum, key) => sum + (scan?.[key]?.length ?? 0),
                0,
              );
              boot("Scanning folders", "ok", `${found} capabilities found`);
              // The canonical config was already validated before the kernel
              // started; this step only reports the extra files the scan found.
              boot(
                "Reading workspace config files",
                scan?.settingsFiles?.length ? "ok" : "warn",
                `${scan?.settingsFiles?.length ?? 0} file(s)`,
              );
              boot("Loading plugins", "ok", `${scan?.plugins?.length ?? 0} found`);
              boot("Loading modules", "ok", `${scan?.modules?.length ?? 0} found`);
              boot("Loading agents", "ok", `${scan?.agents?.length ?? 0} found`);
              boot("Loading skills", "ok", `${scan?.skills?.length ?? 0} found`);
              boot("Loading workflows", "ok", `${scan?.workflows?.length ?? 0} found`);
            })
            .catch((error) => boot("Scanning folders", "warn", error.message));
          startWatching(root);
          try {
            const saved = settingsCache.get(preferencesFile(), null);
            if (saved) applyOwnerPreferenceEffects(saved);
          } catch {
            /* no saved preferences — senses stay off */
          }
          initSelfMaintenance(root);
          boot("Watching for changes", "ok");
          offerUnfinishedMove(root).catch((error) =>
            log(`the cut copy of the folder was not offered: ${error?.message || error}`),
          );
        }
      } else {
        boot("Scanning folders", "skipped", "no FRIDAY folder chosen yet");
      }
    },
  });

  scheduler.define({
    id: "runtimes",
    label: "Detecting runtimes",
    cost: "spawn",
    run: () => {
      // The boot screen shows this stage working (with its clock) from the moment it really starts.
      bootBegin("Detecting runtimes");
      return detectComponents()
        .then((components) => {
          lastComponents = { detectedAt: Date.now(), components };
          const missing = components.filter((c) => c.required && !c.installed).map((c) => c.name);
          boot("Detecting runtimes", missing.length ? "warn" : "ok", missing.join(", "));
        })
        .catch(() => boot("Detecting runtimes", "warn"));
    },
  });

  scheduler.define({
    id: "providers",
    label: "Detecting AI providers",
    cost: "net",
    run: () => {
      // The boot screen shows this stage working (with its clock) from the moment it really starts.
      bootBegin("Detecting AI providers");
      return detectProviders({ keyStore: keyStoreRoot() })
        .then((result) => {
          lastProviders = result;
          send("providers:detected", result);
          const online = result.providers.filter((p) => p.status === "online").map((p) => p.name);
          boot(
            "Detecting AI providers",
            online.length ? "ok" : "warn",
            online.join(", ") || "none online",
          );
        })
        .catch(() => boot("Detecting AI providers", "warn"));
    },
  });

  // Workspace plugins activate last of the probes (one process per plugin), never on the first paint, and a failing
  // plugin is reported by name instead of silently degrading FRIDAY.
  scheduler.define({
    id: "plugins",
    label: "Activating plugins",
    cost: "spawn",
    run: () => {
      // The boot screen shows this stage working (with its clock) from the moment it really starts.
      if (root) bootBegin("Activating plugins");
      // Registration reads manifests only; a plugin starts on its first use (or at boot only when it declared
      // onStartupFinished, within this tier's spawn cap), and the capability host owns its idle stop.
      if (root) capabilityWiringNow().ensureHost();
      const loading = root
        ? plugins
            .loadEnabled(capabilityRoots(), pluginServices, plugins.bootOptions(scheduler.policy()))
            .then((results) => {
              const failed = results.filter((r) => !r.ok);
              boot(
                "Activating plugins",
                !results.length ? "ok" : failed.length ? "warn" : "ok",
                results.length
                  ? `${results.length - failed.length}/${results.length} loaded${
                      failed.length ? ` · failed: ${failed.map((f) => f.id).join(", ")}` : ""
                    }`
                  : "none enabled",
              );
              return results;
            })
            .catch((error) => {
              boot("Activating plugins", "warn", String(error?.message || error));
              return [];
            })
            .then((results) => {
              void plugins
                .dispatch(
                  capabilityRoots(),
                  "on-app-start",
                  { at: Date.now() },
                  { services: pluginServices },
                )
                .catch((error) => log(`plugin on-app-start failed: ${error?.message || error}`));
              return results;
            })
        : Promise.resolve([]);
      if (!root) boot("Activating plugins", "skipped", "no FRIDAY folder chosen yet");

      loading.then(pluginsDone, pluginsDone);
      return loading;
    },
  });
  scheduler.startDeferred();

  // The startup flow runs in two parts (electron/startup.cjs): the essential part (saved state, a kernel that answers)
  // reports "FRIDAY ready" at once; the background part (capability scan, local engines, models) waits for the plugins
  // to register theirs and never holds the window. Both results are broadcast to every screen.
  startupGate = pluginsLoaded;
  void runStartup();
}

function startPressureMonitor(powerMonitor) {
  if (pressureMonitor) return;
  const os = require("node:os");
  pressureMonitor = systemHealth.createPressureMonitor({
    os,
    getMetrics: () => appMetricsCached(0),
    isOnBattery: () => {
      try {
        return Boolean(powerMonitor && powerMonitor.isOnBatteryPower());
      } catch {
        return false;
      }
    },
  });
  pressureMonitor.onChange((snapshot) => {
    log(
      `system pressure ${snapshot.level}${snapshot.onBattery ? " on battery" : ""}: ${snapshot.freeGb} GB free, FRIDAY ${snapshot.appMemMb} MB`,
    );
    publishRuntimeBudget();
    const withProfile = pressureWithProfile(snapshot);
    for (const open of BrowserWindow.getAllWindows()) {
      if (!open.isDestroyed()) open.webContents.send("system:pressure", withProfile);
    }
  });
  // A change of power source or of the OS speed limit is read at once, not at the next tick, and the profile follows it.
  for (const event of ["on-battery", "on-ac", "speed-limit-change"]) {
    try {
      powerMonitor.on(event, (details) => {
        if (event === "speed-limit-change") osSpeedLimit = Number(details?.limit) || 0;
        if (pressureMonitor) pressureMonitor.sample();
        pushPerfProfile(event);
      });
    } catch {
      /* an event this platform does not have */
    }
  }
  pressureMonitor.start();
}

ipcMain.handle("system:pressure", () =>
  pressureMonitor ? pressureWithProfile(pressureMonitor.snapshot()) : null,
);

// A graphics process that crashed twice in ten minutes means the driver cannot be trusted this week: tell the
// owner, restart FRIDAY once, and draw in software (the marker is read at the next start).
app.on("child-process-gone", (_event, details) => {
  // The window's process list (kept by the priority manager) changed: it is read again at the next focus change.
  priority.refresh();
  // A restarted graphics, renderer or audio process has a new pid and no EcoQoS opt-out yet.
  scheduleQos(4000);
  governor?.note(
    "child-process-gone",
    `${details?.type || "process"}: ${details?.reason || "gone"}`,
  );
  const verdict = gpuGuard.recordChildGone(details);
  if (verdict.action !== "fallback" || app.__fridayQuitting) return;
  const owner = win && !win.isDestroyed() ? win : null;
  const ask = dialog.showMessageBox(owner, {
    type: "warning",
    title: "FRIDAY graphics",
    message: "The graphics driver stopped working twice.",
    detail:
      "FRIDAY will restart now and draw in software mode so it stays stable. Your files, memory and settings are not touched. FRIDAY tries the graphics card again at the next start.",
    buttons: ["Restart now"],
    defaultId: 0,
    noLink: true,
  });
  const wait = new Promise((resolve) => setTimeout(resolve, 15000));
  void Promise.race([ask, wait])
    .catch(() => undefined)
    .finally(() => void rootQuitGate("gpu-fallback", () => life.requestRestart("gpu-fallback")));
});

// A second start (the shortcut, the taskbar entry of a hidden window) restores and focuses the window first, before
// any other work: nothing is awaited here.
app.on("second-instance", (_event, argv) => {
  const asked = launchedWorkflows.add(argv);
  // A launch that arrives while this FRIDAY is closing is not lost and never opens a window inside a closing app:
  // it is remembered and FRIDAY starts again as soon as this process has exited.
  if (
    app.__fridayQuitting ||
    life.getState() === "SHUTTING_DOWN" ||
    life.getState() === "EXITED" ||
    life.getState() === "RESTARTING"
  ) {
    life.relaunchAfterExit();
    log("a second launch arrived while closing; FRIDAY will start again after the exit");
    return;
  }
  showFridayWindow();
  priority.setUiFocus(true);
  // A Windows task asked for a workflow: the page takes it and runs it through the normal gate.
  if (asked) send("workflows:launch", { at: Date.now() });
});

app.on("window-all-closed", () => {
  // The window is hidden, not destroyed, in normal use — this only fires when
  // FRIDAY is really shutting down. Cleanup is the same path as Shutdown.
  if (app.__fridayQuitting || process.platform === "darwin") return;
  void life.requestShutdown("window-all-closed");
});

app.on("before-quit", (event) => {
  stopToolkitJobs("quit");
  if (
    life.getState() === "SHUTTING_DOWN" ||
    life.getState() === "EXITED" ||
    life.getState() === "RESTARTING"
  ) {
    return;
  }
  event.preventDefault();
  void rootQuitGate("before-quit", () => void life.requestShutdown("before-quit"));
});
