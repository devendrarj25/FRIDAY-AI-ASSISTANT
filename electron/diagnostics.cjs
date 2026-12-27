/**
 * FRIDAY diagnostics (main process only).
 *
 * Every check below inspects the real machine or the real project — nothing is
 * assumed healthy. Checks are grouped so the Doctor UI can render them without
 * knowing anything about the underlying probes.
 *
 * Statuses: Ready | Running | Missing | Outdated | Error | Warning | Repairing | Starting
 */
const fs = require("fs");
const os = require("os");
const net = require("net");
const path = require("path");
const { execFile } = require("child_process");

// The toolchain probes are read and compiled on the first scan, not when this file is loaded (about 14 ms of start-up).
const toolchain = require("./lazy-module.cjs").lazyModule(() => require("./toolchain.cjs"));
const detectTools = (...args) => toolchain.detectTools(...args);
const run = (...args) => toolchain.run(...args);
const which = (...args) => toolchain.which(...args);
const anyReachable = (...args) => toolchain.anyReachable(...args);
const project = require("./project.cjs");
const { resolvePython } = require("./python.cjs");
const resourcePaths = require("./resource-paths.cjs");
const startupTrace = require("./startup-trace.cjs");

const WIN = process.platform === "win32";

/**
 * Numbered owner steps after the kernel auto-restart (0 / 2s / 8s, cap 3)
 * has given up. Same list the Doctor panel shows for the kernel check.
 */
function kernelOwnerSteps() {
  return [
    "FRIDAY already tried to restart the local AI service three times (immediately, then after 2 seconds, then after 8 seconds) and it still did not come back.",
    "Open Setup & Doctor and use Repair on “Python kernel bridge”. That reinstalls missing kernel Python packages, then starts the service again.",
    "If Repair still fails, open Logs and read the Python error. Typical causes: Python is missing, kernel requirements could not install, or port 8765 is blocked.",
    "If this is a packaged install, run the FRIDAY Setup EXE again over the same folder (Repair) — that restores kernel files without touching your data.",
    "When the kernel is listening again, FRIDAY recovers on her own. She does not keep restarting in a tight loop after three failures.",
  ];
}

/** The kernel must be down this long, continuously, before the owner is told (ms). */
const KERNEL_NOTICE_GRACE_MS = 45_000;

/**
 * The "Python kernel bridge" row, and whether it may raise a notice. Pure: the main process passes what it knows in
 * `ctx.kernelState` ({ bootDone, bootPending, recovering, downForMs, autoRestartFailed, setupPending }).
 *
 *  - answering: Running.
 *  - starting (boot or a restart in flight, or down for less than the grace period with no failed restart):
 *    `Starting`, which is information only and never raises anything.
 *  - down: Missing (Warning when the process is alive but not listening), as before. It becomes a notice
 *    (`meta.notice`) only when the boot is over, it has been down more than 45 s, no recovery is in flight, and the
 *    automatic restart already failed or the Setup "Python pending" mark is still set.
 *
 * Without `kernelState` (an old caller) the row keeps its previous statuses and raises no notice.
 */
function kernelBridgeCheck({ port, portOpen, running, state }) {
  const base = {
    id: "kernel",
    label: "Python kernel bridge",
    group: "Services",
    command: "python kernel/main.py",
  };
  if (portOpen) {
    return check({
      ...base,
      status: "Running",
      detail: `127.0.0.1:${port} · accepting connections`,
      meta: { notice: false },
    });
  }
  const known = state && typeof state === "object" ? state : null;
  // What the kernel follower last saw (electron/kernel-wait.cjs): how long the start has run, and the kernel's own last
  // words when it did not answer in time.
  const start = known && known.start && typeof known.start === "object" ? known.start : null;
  const startNote =
    start && start.elapsedMs > 0 && (start.state === "starting" || start.state === "slow")
      ? ` · ${Math.round(start.elapsedMs / 1000)} s${start.phase ? `, ${start.phase}` : ""}`
      : "";
  const startCause =
    start && (start.state === "stuck" || start.state === "unresponsive") && start.cause
      ? `The kernel did not answer (${start.state}). Its last output: ${start.cause}`
      : null;
  const down = known && Number.isFinite(known.downForMs) ? known.downForMs : null;
  const inFlight = Boolean(known && (known.bootPending || known.recovering));
  const failed = Boolean(known && known.autoRestartFailed);
  if (
    known &&
    (inFlight || (down !== null && down < KERNEL_NOTICE_GRACE_MS && !failed) || !known.bootDone)
  ) {
    return check({
      ...base,
      status: "Starting",
      detail: `127.0.0.1:${port} · starting${startNote}`,
      cause: null,
      fix: null,
      fixable: false,
      meta: { notice: false },
    });
  }
  const notice = Boolean(
    known &&
    known.bootDone &&
    down !== null &&
    down > KERNEL_NOTICE_GRACE_MS &&
    !inFlight &&
    (failed || known.setupPending),
  );
  return check({
    ...base,
    status: running ? "Warning" : "Missing",
    detail: `127.0.0.1:${port} · closed`,
    cause: startCause || "The kernel process is not listening.",
    fix: "Restart the kernel (safe fix) or start it manually.",
    fixable: true,
    steps: kernelOwnerSteps(),
    meta: { notice },
  });
}

const check = (o) => ({
  fixable: false,
  group: "System",
  cause: null,
  fix: null,
  command: null,
  docs: null,
  ...o,
});

/**
 * Doctor's rows for the owner's own data, only when there is something to say:
 *   migration  what data-migrations.cjs run() answered at the last start ({ waiting, error })
 *   database   the service's word on friday.sqlite3 (kernel/db.py health())
 */
function dataRows({ migration = null, database = null } = {}) {
  const rows = [];
  const waiting = Array.isArray(migration?.waiting) ? migration.waiting : [];
  if (waiting.length || migration?.error)
    rows.push(
      check({
        id: "data-steps",
        label: "Data steps of this version",
        group: "Storage",
        status: "Warning",
        detail: waiting.length ? `waiting: ${waiting.join(", ")}` : String(migration.error),
        cause: waiting.length
          ? "A file was in use or the disk was full, so it was not copied to its new place. FRIDAY reads it from the old one."
          : "The list of finished steps could not be read or a step failed. Nothing was removed.",
        fix: "Free some disk space, close other programs that use the FRIDAY folder, then start FRIDAY again.",
      }),
    );
  const words = {
    restored: [
      `restored from its copy ${database?.restoredFrom || ""}`.trim(),
      "The database file was damaged. FRIDAY put back the newest good copy.",
      "Check your last chats. What came after that copy is only in the damaged file, which was kept.",
    ],
    recreated: [
      "made new",
      "The database file was damaged and no good copy of it was found.",
      "The damaged file was kept. Restore a backup of the FRIDAY folder if you have one.",
    ],
    unavailable: [
      "not usable now",
      "The database file is damaged and cannot be moved, so FRIDAY keeps this session's work in memory only.",
      "Close programs that use the file, then start FRIDAY again.",
    ],
    "newer-schema": [
      "written by a newer FRIDAY",
      "This version is older than the one that last used the database. It reads what it knows.",
      "Update FRIDAY to the newest version.",
    ],
  }[database?.state];
  if (words)
    rows.push(
      check({
        id: "database-health",
        label: "Database of the service",
        group: "Storage",
        status: database.state === "unavailable" ? "Error" : "Warning",
        detail: [words[0], database.corruptPath && `damaged file: ${database.corruptPath}`]
          .filter(Boolean)
          .join(" · "),
        cause: words[1],
        fix: words[2],
      }),
    );
  return rows;
}

/** A paid/cloud key the provider refused — FRIDAY must not rotate or invent one. */
const REJECTED_KEY = /rejected|401|403|invalid.?key|incorrect api key|unauthorized/i;

/** The last `bytes` of a log, without reading a large file into memory on the main thread. */
function readLogTail(file, bytes) {
  const size = fs.statSync(file).size;
  const length = Math.min(size, bytes);
  const fd = fs.openSync(file, "r");
  try {
    const buffer = Buffer.alloc(length);
    fs.readSync(fd, buffer, 0, length, size - length);
    const text = buffer.toString("utf8");
    // Drop a first line that the cut started in the middle of.
    return size > length ? text.slice(text.indexOf("\n") + 1) : text;
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Python logging and uvicorn write every level to stderr. The line's own
 * level decides: "INFO:     connection open" is information, not an error.
 */
function kernelLogLevel(line, stream = "stderr") {
  const text = String(line || "").trimStart();
  const tagged = /^(DEBUG|INFO|WARNING|WARN|ERROR|CRITICAL)\b[:\s]/i.exec(text);
  if (tagged) {
    const level = tagged[1].toUpperCase();
    if (level === "DEBUG" || level === "INFO") return "info";
    if (level === "WARNING" || level === "WARN") return "warn";
    return "error";
  }
  // A download's progress bar ("onnx.tar.gz: 31%|###   | 24M/79M") goes to stderr too; it reports no fault.
  if (/\b\d{1,3}%\|[^|]*\|/.test(text) && !/\b(?:error|exception|failed)\b/i.test(text))
    return "info";
  return stream === "stdout" ? "info" : "error";
}

/** A logged line that is a real error, not a kernel INFO line written to stderr. */
function isErrorLogLine(line) {
  const text = String(line || "");
  if (!/error|exception|traceback|failed/i.test(text)) return false;
  if (
    /Object has been destroyed|Render frame was disposed|closed or released|WebContents is not available|ignored late shutdown callback/i.test(
      text,
    )
  ) {
    return false;
  }
  // A line written at [info] or [debug] that only mentions the word ("16 used the cache or failed") reports no error.
  if (/^\[[^\]]+\] \[(?:info|debug)\] /i.test(text))
    return /\btraceback\b|\buncaught\b|\b\w*(?:error|exception):/i.test(text);
  // Older logs stored kernel stderr at [error] whatever its level.
  const kernel = /\[error\]\s+kernel\s+([\s\S]*)$/i.exec(text);
  if (kernel && kernelLogLevel(kernel[1]) !== "error") return false;
  return true;
}

/** Provider ids whose model answered a routed chat ("openrouter:openrouter/free" -> openrouter). */
function answeredProviders(routerHealth) {
  const decisions = Array.isArray(routerHealth?.decisions) ? routerHealth.decisions : [];
  const out = new Set();
  for (const row of decisions) {
    if (!/^ok\b/i.test(String(row?.outcome || ""))) continue;
    const id = String(row?.modelId || "").split(":")[0];
    if (id) out.add(id);
  }
  return out;
}

function keyRejected(error) {
  return REJECTED_KEY.test(String(error || ""));
}

const exists = (p) => {
  try {
    return fs.existsSync(p);
  } catch {
    return false;
  }
};

const readJson = (p) => {
  try {
    return { ok: true, value: JSON.parse(fs.readFileSync(p, "utf8")) };
  } catch (err) {
    return { ok: false, error: String(err.message) };
  }
};

function portOpen(port, host = "127.0.0.1", timeout = 700) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(v);
    };
    socket.setTimeout(timeout);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
    socket.connect(port, host);
  });
}

async function processCount(namePattern) {
  if (WIN) {
    const out = await run("tasklist", ["/fo", "csv", "/nh"], 8000);
    if (!out) return null;
    return out.split(/\r?\n/).filter((l) => namePattern.test(l)).length;
  }
  const out = await run("ps", ["-eo", "comm"], 6000);
  if (!out) return null;
  return out.split(/\r?\n/).filter((l) => namePattern.test(l)).length;
}

/* ------------------------------------------------------------------ checks */

/** Reachability targets for the Internet check. Any one answering is online. */
const NETWORK_PROBES = [
  "https://registry.npmjs.org/-/ping",
  "https://www.gstatic.com/generate_204",
  "https://cloudflare.com/cdn-cgi/trace",
];

const formatDuration = (ms) =>
  ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(Number(ms) || 0)} ms`;

/**
 * The Doctor "Start-up" row: informational, it never turns the Doctor red. `starts` are the rows of
 * `<FRIDAY folder>/logs/boot-timeline.json` (electron/startup-trace.cjs), oldest first; `file` says where it is.
 */
function startupRow(starts, file) {
  const where = file || `<FRIDAY folder>\\logs\\${startupTrace.TIMELINE_FILE}`;
  const rows = Array.isArray(starts) ? starts.filter((row) => row && typeof row === "object") : [];
  let detail;
  if (!rows.length) {
    detail = `Info: no start-up timeline is recorded yet. It is written once FRIDAY is ready, to ${where}.`;
  } else {
    const last = rows[rows.length - 1];
    const slowest = (Array.isArray(last.steps) ? last.steps : []).reduce(
      (most, step) => (Number(step?.ms) > (most ? most.ms : 0) ? step : most),
      null,
    );
    const stall = Array.isArray(last.stalls) && last.stalls.length ? last.stalls[0] : null;
    const cold = Object.keys(last.cold || {}).filter((key) => last.cold[key] === true);
    const parts = [`last start took ${formatDuration(last.spanMs)}`];
    if (slowest) parts.push(`slowest step ${slowest.label}, ${formatDuration(slowest.ms)}`);
    if (stall) {
      parts.push(
        `worst stall ${stall.label || stall.phase || stall.kind}, ${formatDuration(stall.ms)}`,
      );
    }
    if (cold.length) parts.push(`cold: ${cold.join(", ")}`);
    const spans = rows
      .map((row) => Number(row.spanMs) || 0)
      .filter((ms) => ms > 0)
      .sort((a, b) => a - b);
    const history =
      spans.length > 1
        ? ` Last ${spans.length} starts: typical ${formatDuration(spans[Math.floor(spans.length / 2)])}, slowest ${formatDuration(spans[spans.length - 1])}.`
        : "";
    detail = `Info: ${parts.join("; ")}.${history} The timeline is ${where}.`;
  }
  return {
    id: "startup-timeline",
    label: "Start-up",
    group: "FRIDAY",
    status: "Ready",
    detail,
    fixable: false,
  };
}

/** The recorded starts: the caller's own list, else the FRIDAY folder's file, else the user-data one. */
async function readStartups(ctx) {
  if (Array.isArray(ctx.bootTimeline)) return { starts: ctx.bootTimeline, file: "" };
  for (const base of [ctx.root, ctx.userData]) {
    if (!base) continue;
    const file = path.join(base, "logs", startupTrace.TIMELINE_FILE);
    const starts = await startupTrace.readTimeline(file);
    if (starts.length) return { starts, file };
  }
  return { starts: [], file: "" };
}

async function runDiagnostics(ctx = {}, { deep = false } = {}) {
  const {
    root = null,
    userData = os.tmpdir(),
    install = process.cwd(),
    appVersion = "0.0.0",
    kernelPort = 8765,
    kernelRunning = false,
    logPath = null,
    packaged = false,
  } = ctx;

  // The manifest, node_modules and the component registries live in the real
  // project root, which is NOT `resources/` in a packaged build.
  const projectRoot = project.resolveProjectRoot({ ...ctx, install });

  const checks = [];
  const started = Date.now();

  // --- FRIDAY core / runtime ------------------------------------------------
  checks.push(
    check({
      id: "friday-core",
      label: "FRIDAY core runtime",
      group: "FRIDAY",
      status: "Running",
      detail: `v${appVersion} · ${process.platform} ${os.release()} · pid ${process.pid}`,
    }),
    check({
      id: "electron",
      label: "Electron / Node.js / Chromium",
      group: "FRIDAY",
      status: "Ready",
      detail: `Electron ${process.versions.electron || "n/a"} · Node ${process.versions.node} · Chromium ${process.versions.chrome || "n/a"}`,
    }),
  );
  if (ctx.eventLoop && typeof ctx.eventLoop === "object") {
    const stalls = Number(ctx.eventLoop.stalls) || 0;
    checks.push(
      check({
        id: "event-loop",
        label: "Main process event loop",
        group: "FRIDAY",
        status: stalls > 0 ? "Warning" : "Ready",
        detail: `stalls over 100ms: ${stalls}; longest ${Number(ctx.eventLoop.max) || 0}ms`,
      }),
    );
  }

  const startups = await readStartups(ctx);
  checks.push(check(startupRow(startups.starts, startups.file)));

  // --- packaged app files ---------------------------------------------------
  // Each file is searched across the project root, resources/ and the
  // workspace, so a packaged layout does not look like a broken install.
  const appFiles = [
    "package.json",
    "kernel/main.py",
    "config/kernel.yaml",
    "config/models.yaml",
  ].map((rel) => [rel, project.locate(rel.split("/").join(path.sep), { ...ctx, install })]);
  const missingFiles = appFiles.filter(([, p]) => !p).map(([n]) => n);

  checks.push(
    check({
      id: "app-files",
      label: "Application files",
      group: "FRIDAY",
      status: missingFiles.length ? "Warning" : "Ready",
      detail: missingFiles.length
        ? `missing: ${missingFiles.join(", ")}`
        : `${appFiles.length} core files present · project root ${projectRoot}`,
      cause: missingFiles.length ? "Files were not copied by the installer or were deleted." : null,
      fix: missingFiles.length ? "Reinstall FRIDAY with the latest Setup executable." : null,
    }),
  );

  let configRows = [];
  try {
    configRows = resourcePaths.configHealth();
  } catch (error) {
    configRows = [
      {
        name: "config",
        degraded: true,
        error: error && error.message ? error.message : String(error),
      },
    ];
  }
  const degradedConfig = configRows.filter((row) => row.degraded);
  checks.push(
    check({
      id: "packaged-config",
      label: "Packaged configuration",
      group: "FRIDAY",
      status: degradedConfig.length ? "Warning" : "Ready",
      detail: degradedConfig.length
        ? degradedConfig.map((row) => `${row.name}: ${row.error || "missing"}`).join("; ")
        : `${configRows.length} config files readable`,
      cause: degradedConfig.length
        ? "A config file was not in the install resources or could not be read. FRIDAY is using a built-in fallback where one exists."
        : null,
      fix: degradedConfig.length ? "Reinstall FRIDAY. Setup copies config next to the app." : null,
    }),
  );

  // --- toolchain / dependency versions -------------------------------------
  const { tools } = await detectTools({ force: deep });
  const byId = new Map(tools.map((t) => [t.id, t]));
  const need = ["Node.js LTS", "npm", "Python", "pip", "Git", "SQLite", "PowerShell 7", "Ollama"];
  checks.push(ocrDoctorRow(byId.get("Tesseract OCR") || null));

  try {
    const bundled = require("./bundled-runtime.cjs");
    const runtimeLayout = require("./runtime-layout.cjs");
    const fridayPaths = require("./friday-paths.cjs");
    const runtimeRoot = fridayPaths.hasRoot()
      ? fridayPaths.dir("runtime")
      : path.join(userData, "runtime");
    const report = bundled.inspect({
      runtimeRoot,
      resourcesRoots: runtimeLayout.resourceRoots({
        resourcesPath: process.resourcesPath,
        devRoot: install,
        execPath: process.execPath,
      }),
    });
    for (const row of bundled.doctorRows(report.tools)) checks.push(check(row));
  } catch (error) {
    checks.push(
      check({
        id: "bundled-runtime",
        label: "Bundled runtime",
        group: "Bundled runtime",
        status: "Error",
        detail: String(error.message || error),
      }),
    );
  }

  need.forEach((id) => {
    const t = byId.get(id);
    if (!t) return;
    checks.push(
      check({
        id: `tool-${id}`,
        label: id,
        group: "Runtimes",
        status:
          t.status === "Running"
            ? "Running"
            : t.installed
              ? "Ready"
              : t.required
                ? "Missing"
                : "Warning",
        detail: t.installed ? `${t.version || "installed"} · ${t.path || ""}` : "not found on PATH",
        cause: t.installed ? null : `${id} is not installed or not on PATH.`,
        fix: t.installed ? null : `Install ${id} from Install Manager (source: ${t.source}).`,
        docs: t.url,
      }),
    );
  });

  // TypeScript / React / Vite come from the project manifest, not guesses.
  const manifestPath = project.locate("package.json", { ...ctx, install });
  const pkg = manifestPath
    ? readJson(manifestPath)
    : { ok: false, error: "package.json not found" };
  // In a packaged build the dependencies are bundled into the application
  // archive, so an absent node_modules/ is normal and must not read as broken.
  const bundled =
    packaged ||
    /app\.asar(?:$|[\\/])/.test(projectRoot) ||
    !exists(path.join(projectRoot, "node_modules"));
  if (pkg.ok) {
    const deps = { ...(pkg.value.dependencies || {}), ...(pkg.value.devDependencies || {}) };
    ["react", "vite", "typescript", "electron"].forEach((name) => {
      const declared = deps[name];
      const installedPkg = readJson(path.join(projectRoot, "node_modules", name, "package.json"));
      const present = installedPkg.ok;
      // Packaging rewrites package.json without devDependencies, so vite,
      // typescript and electron legitimately disappear from the shipped
      // manifest — that is normal, not a broken installation.
      const ok = declared ? present || bundled : bundled;
      checks.push(
        check({
          id: `dep-${name}`,
          label: `${name} dependency`,
          group: "Dependencies",
          status: ok ? "Ready" : declared ? "Missing" : "Warning",
          detail: present
            ? `${installedPkg.value.version} installed${declared ? ` · requires ${declared}` : ""}`
            : bundled
              ? "bundled in the application package"
              : declared
                ? `declared ${declared} — not found in node_modules`
                : "not declared in package.json",
          cause: ok ? null : "Dependencies were never installed or were pruned.",
          fix: ok ? null : "Run a dependency install in the project folder.",
          command: ok ? null : "npm install",
        }),
      );
    });
  } else {
    checks.push(
      check({
        id: "dep-manifest",
        label: "package.json",
        group: "Dependencies",
        status: "Error",
        detail: `${pkg.error} · searched: ${project
          .projectRootCandidates({ ...ctx, install })
          .join(", ")}`,
        cause: "The project manifest could not be found in the project root.",
        fix: "Reinstall FRIDAY, or set FRIDAY_PROJECT_ROOT to the folder that contains package.json.",
      }),
    );
  }

  // --- hardware -------------------------------------------------------------
  const { detectHardware } = require("./hardware.cjs");
  let fridayRoot = null;
  try {
    fridayRoot = require("./friday-paths.cjs").root() || null;
  } catch {
    /* no folder chosen yet: the first drive stands in for it */
  }
  const hw = await detectHardware({ root: fridayRoot });
  // The floor of FRIDAY (config/setup-thresholds.json): an 8 GB PC reports about 7.7 GB and is at the floor, not below it.
  const floorRam = require("./setup-thresholds.cjs").load();
  // The one floor rule (setup-thresholds floorCheck): the RAM installed counts, so an APU's graphics reserve does not warn.
  const ramWarn = require("./setup-thresholds.cjs")
    .floorCheck({ ramGb: hw.memory.totalGb, ramInstalledGb: hw.capabilities?.ramInstalledGb })
    .reasons.some((r) => r.kind === "ram");
  checks.push(
    check({
      id: "cpu",
      label: "CPU",
      group: "Hardware",
      status: hw.cpu.cores >= 4 ? "Ready" : "Warning",
      detail: hw.cpu.physicalCores
        ? `${hw.cpu.model} · ${hw.cpu.physicalCores} cores, ${hw.cpu.cores} threads`
        : `${hw.cpu.model} · ${hw.cpu.cores} threads`,
      cause: hw.cpu.cores >= 4 ? null : "Fewer than 4 threads — local models will be slow.",
      fix:
        hw.cpu.cores >= 4
          ? null
          : "Use smaller local models, or a cloud provider, on this machine.",
      steps:
        hw.cpu.cores >= 4
          ? undefined
          : [
              "FRIDAY cannot add CPU cores. This PC will stay slow for large local models.",
              "In Models, pick a small local model (about 3B or less) or a cloud provider whose key already answers.",
              "Close other heavy apps while a local model is loaded.",
              "Re-run Setup & Doctor. The CPU warning is information, not a driver FRIDAY can install.",
            ],
    }),
    check({
      id: "ram",
      label: "System memory",
      group: "Hardware",
      status: ramWarn ? "Warning" : "Ready",
      detail: `${hw.memory.totalGb} GB total · ${hw.memory.freeGb} GB free`,
      cause: ramWarn
        ? `Less than ${floorRam.ramFloorGb} GB RAM, the floor FRIDAY needs — only small models will load.`
        : null,
      fix: ramWarn ? "Close other apps, or use a cloud model instead of a large local one." : null,
      steps: ramWarn
        ? [
            `FRIDAY cannot install RAM. This machine is below ${floorRam.ramFloorGb} GB, so large local models will fail or thrash.`,
            "Close browsers, games and other memory-heavy apps, then rescan.",
            "In Models, use a small local model or a connected cloud provider.",
            "Adding physical RAM is a hardware step only you can do.",
          ]
        : undefined,
    }),
    check({
      id: "gpu",
      label: "GPU / VRAM",
      group: "Hardware",
      status: hw.plan.backend === "gpu" ? "Ready" : hw.gpus.length ? "Warning" : "Missing",
      // A PC without a card is a PC she fully works on, not one with something broken.
      optional: !hw.gpus.length,
      detail: hw.gpus.length
        ? hw.gpus
            .map((gpu, index) => {
              const memory = gpu.vramTotalMb
                ? `${gpu.vramKnown === false ? "at least " : ""}${gpu.vramTotalMb} MB VRAM`
                : "VRAM unknown";
              const live = [
                gpu.utilizationPercent != null ? `${gpu.utilizationPercent}% load` : null,
                gpu.temperatureC != null ? `${gpu.temperatureC} °C` : null,
              ].filter(Boolean);
              return `${gpu.name} · ${memory}${live.length ? ` · ${live.join(", ")}` : ""}${index === 0 ? ` · plan ${hw.plan.backend.toUpperCase()}` : ""}`;
            })
            .join(" | ")
        : "no discrete GPU detected — CPU inference",
      cause: hw.plan.backend === "gpu" ? null : hw.plan.reason,
      fix:
        hw.plan.backend === "gpu"
          ? null
          : hw.gpus[0] && hw.gpus[0].vendor !== "nvidia"
            ? "Install the latest driver for this card from its maker. Ollama uses AMD and Intel cards where it supports them; FRIDAY cannot confirm that from here."
            : "Install the latest GPU driver and the CUDA Toolkit, then rescan.",
      command: "nvidia-smi",
      steps:
        hw.plan.backend === "gpu"
          ? undefined
          : [
              "FRIDAY cannot install a GPU driver or grant herself hardware access — that is a Windows / vendor step.",
              "If this PC has an NVIDIA GPU: download the current Game Ready or Studio driver from NVIDIA, install it, then reboot Windows.",
              "For CUDA local models, install the CUDA Toolkit that matches that driver from developer.nvidia.com/cuda-downloads, then reboot again.",
              "Open a new terminal and run nvidia-smi — it must print the driver version, CUDA version and VRAM. If it is not recognised, the driver is not actually installed.",
              "Open Setup & Doctor and run a scan. FRIDAY re-reads nvidia-smi; she will never claim a GPU she cannot see.",
            ],
    }),
  );

  // Every fixed drive, with the one that holds the FRIDAY folder marked: models, memory and downloads all
  // write there, and a full drive stops them without any other warning.
  if (Array.isArray(hw.drives) && hw.drives.length) {
    const home = hw.drives.find((drive) => drive.holdsFridayFolder) || hw.drives[0];
    const low = home.freeGb < 5;
    checks.push(
      check({
        id: "drives",
        label: "Drives",
        group: "Hardware",
        status: low ? "Warning" : "Ready",
        detail: hw.drives
          .map(
            (drive) =>
              `${drive.letter}${drive.label ? ` ${drive.label}` : ""} ${drive.freeGb} of ${drive.totalGb} GB free${drive.holdsFridayFolder ? " (FRIDAY)" : ""}`,
          )
          .join(" · "),
        cause: low
          ? `Only ${home.freeGb} GB is free on the drive that holds the FRIDAY folder.`
          : null,
        fix: low
          ? "Free some space on that drive, or move models to a drive with more room."
          : null,
      }),
    );
  }

  // --- AI providers & models -----------------------------------------------
  const { detectProviders } = require("./providers.cjs");
  const { engineStatus } = require("./models.cjs");
  const providers = await detectProviders({ keyStore: require("./friday-paths.cjs").base() });
  const list = Array.isArray(providers) ? providers : providers?.providers || [];
  const engines = await engineStatus();
  const runningEngines = engines.filter((e) => e.running);
  const startableEngines = engines.filter((e) => e.canStart && !e.running);
  const blockedEngines = engines.filter((e) => !e.running && !e.canStart);
  const models = list.reduce((n, p) => n + (p.models?.length || 0), 0);
  const providerDetail = runningEngines.length
    ? `${runningEngines.map((p) => p.name).join(", ")} online`
    : startableEngines.length
      ? `installed but not serving: ${startableEngines.map((e) => e.name).join(", ")}`
      : blockedEngines.length
        ? blockedEngines.map((e) => `${e.name}: ${e.hint}`).join(" · ")
        : "no local provider is currently serving";
  checks.push(
    check({
      id: "providers",
      label: "AI providers",
      group: "AI",
      status: runningEngines.length ? "Running" : startableEngines.length ? "Warning" : "Missing",
      detail: providerDetail,
      cause: runningEngines.length ? null : "No local AI runtime is running.",
      fix: runningEngines.length
        ? null
        : startableEngines.length
          ? `Start ${startableEngines.map((e) => e.name).join(", ")} from Doctor (same startEngine path as boot).`
          : blockedEngines[0]?.hint || "Install a local engine from Install Manager.",
      command: startableEngines[0] ? String(startableEngines[0].id) : null,
      fixable: startableEngines.length > 0,
    }),
    check({
      id: "models",
      label: "Local models",
      group: "AI",
      status: models > 0 ? "Ready" : "Missing",
      detail: models > 0 ? `${models} model(s) detected` : "no local models pulled",
      cause: models > 0 ? null : "FRIDAY has no local model to answer with.",
      fix: models > 0 ? null : "Pull a model from the Models page.",
      command: "ollama pull qwen2.5:7b",
      steps:
        models > 0
          ? undefined
          : [
              "FRIDAY will not invent a local model. One has to be pulled on this PC.",
              runningEngines.length
                ? `${runningEngines.map((e) => e.name).join(", ")} is already running, so only the model is missing.`
                : "Install a local engine from Install Manager if it is missing, then start it from Doctor.",
              "Open Models and pull a small local model (for example qwen2.5:7b), or run: ollama pull qwen2.5:7b",
              "Alternatively paste a working cloud provider key in Models → Providers — FRIDAY only marks it connected when that provider answers.",
              "Run a Doctor scan (or say “what's wrong”) after the pull or key save.",
            ],
    }),
  );

  // --- cloud provider integrations -----------------------------------------
  // A connected key is not the same as a working integration: a provider can
  // move an endpoint or change its auth at any time. This check makes that
  // real state visible, and `applyFix("cloud-providers")` repairs it with the
  // provider's own documented endpoints — never by touching the owner's keys.
  const cloud = await inspectCloudProviders();
  // A provider that answered a real chat in this session is reachable; a
  // failed probe is then a probe problem, not an outage.
  const answered = answeredProviders(ctx.routerHealth);
  const answeredBroken = cloud.broken.filter((p) => answered.has(p.id));
  const rejected = cloud.broken.filter((p) => keyRejected(p.error));
  const retryableBroken = cloud.broken.filter((p) => !keyRejected(p.error));
  const cloudSteps = [];
  if (retryableBroken.length) {
    cloudSteps.push(
      "FRIDAY will re-probe failing providers and switch to that provider's own alternate official endpoint when one answers. She never rotates or overwrites your API keys.",
    );
  }
  for (const provider of rejected) {
    cloudSteps.push(
      `${provider.name} rejected the stored API key (${provider.error || "401/403"}). Open Models → Providers, paste a current ${provider.name} key from that provider's billing/API dashboard (not an expired or project-restricted key), and save. FRIDAY marks it connected only when the provider actually answers.`,
    );
  }
  if (cloud.broken.length && !rejected.length) {
    cloudSteps.push(
      "If Repair does not clear this, check the provider's status page or set a working base URL in Models → Providers.",
    );
  }
  if (cloud.broken.length) {
    cloudSteps.push(
      "After you change a key or URL, run a Doctor scan (or say “what's wrong”) so FRIDAY re-checks for real.",
    );
  }
  checks.push(
    check({
      id: "cloud-providers",
      label: "Cloud AI providers",
      group: "AI",
      status: !cloud.configured.length
        ? "Ready"
        : cloud.broken.length
          ? cloud.broken.length === cloud.configured.length &&
            answeredBroken.length < cloud.broken.length
            ? "Error"
            : "Warning"
          : "Ready",
      detail: !cloud.configured.length
        ? "no cloud provider key connected"
        : cloud.broken.length
          ? `${cloud.working.length}/${cloud.configured.length} connected provider(s) answering · failing: ${cloud.broken
              .map(
                (p) =>
                  `${p.name} (${p.error})${answered.has(p.id) ? " — but it answered a chat in this session" : ""}`,
              )
              .join(", ")}`
          : `${cloud.working.length} connected provider(s) answering · ${cloud.models} model(s)`,
      cause: cloud.broken.length
        ? rejected.length && !retryableBroken.length
          ? "The provider rejected the stored API key. FRIDAY cannot invent or rotate a paid key."
          : "A connected provider did not answer its documented model-list endpoint."
        : null,
      fix: cloud.broken.length
        ? retryableBroken.length
          ? "Repair re-probes each failing provider and switches it to that provider's alternate official endpoint when one answers. A rejected API key must be replaced in Models → Providers."
          : "Replace the rejected API key in Models → Providers. FRIDAY never changes keys automatically."
        : null,
      fixable: retryableBroken.length > 0,
      steps: cloud.broken.length ? cloudSteps : undefined,
      meta: { providers: cloud.results, rejected: rejected.map((p) => p.id) },
    }),
  );

  // --- kernel, ports, services ---------------------------------------------
  const kernelPortOpen = await portOpen(kernelPort);
  checks.push(
    kernelBridgeCheck({
      port: kernelPort,
      portOpen: kernelPortOpen,
      running: kernelRunning,
      state: ctx.kernelState,
    }),
  );
  const ollamaPort = await portOpen(11434);
  checks.push(
    check({
      id: "port-ollama",
      label: "Ollama service port",
      group: "Services",
      status: ollamaPort ? "Running" : "Warning",
      detail: `127.0.0.1:11434 · ${ollamaPort ? "listening" : "closed"}`,
      cause: ollamaPort ? null : "Ollama is installed but not serving, or not installed.",
      fix: ollamaPort ? null : "Start the Ollama service.",
      command: "ollama serve",
    }),
  );

  // --- duplicate processes --------------------------------------------------
  const dupPattern = WIN ? /FRIDAY\.exe/i : /friday/i;
  const fridayProcs = await processCount(dupPattern);
  const ollamaProcs = await processCount(/ollama/i);
  checks.push(
    check({
      id: "duplicates",
      label: "Duplicate processes",
      group: "Services",
      status: fridayProcs && fridayProcs > 12 ? "Warning" : "Ready",
      detail:
        fridayProcs === null
          ? "process list unavailable"
          : `${fridayProcs} FRIDAY process(es), ${ollamaProcs ?? 0} Ollama process(es)`,
      cause:
        fridayProcs && fridayProcs > 12
          ? "More FRIDAY processes than expected — a previous instance may still be running."
          : null,
      fix: fridayProcs && fridayProcs > 12 ? "Close other FRIDAY windows and restart." : null,
    }),
  );

  // --- database -------------------------------------------------------------
  // A first run legitimately has no database yet: that is "Pending", not a
  // failure. It only becomes an error when a file exists and is not SQLite.
  const dbCandidates = project.databaseCandidates(userData, root, ctx.databaseFile);
  const db = dbCandidates.find((p) => exists(p)) || null;
  let dbStatus = "Warning";
  let dbDetail = `not created yet — will be initialised at ${dbCandidates[0]}`;
  let dbCause = "First run: the database is created when the kernel or a repair initialises it.";
  if (db) {
    try {
      const size = fs.statSync(db).size;
      const valid = project.isSqliteFile(db);
      dbStatus = valid ? "Ready" : "Error";
      dbDetail = valid
        ? `${db} · ${(size / 1024).toFixed(0)} KB`
        : `${db} · header is not a SQLite database (corrupted)`;
      dbCause = valid ? null : "The database file exists but is not readable as SQLite.";
    } catch (err) {
      dbStatus = "Error";
      dbDetail = String(err.message);
      dbCause = "The database file could not be read.";
    }
  }
  checks.push(
    check({
      id: "database",
      label: "SQLite database",
      group: "Storage",
      status: dbStatus,
      detail: dbDetail,
      cause: dbCause,
      fix:
        dbStatus === "Error"
          ? "Back up and recreate the database (safe fix backs the old file up first)."
          : dbStatus === "Ready"
            ? null
            : "Initialise the database now — the schema is applied and verified.",
      fixable: dbStatus !== "Ready",
    }),
  );

  // --- paths, configuration, permissions -----------------------------------
  checks.push(
    check({
      id: "workspace",
      label: "Primary folder",
      group: "Storage",
      status: root ? (exists(root) ? "Ready" : "Error") : "Missing",
      detail: root ? `${root}${exists(root) ? "" : " — folder no longer exists"}` : "not selected",
      cause: root
        ? exists(root)
          ? null
          : "The selected folder was moved or deleted."
        : "FRIDAY has no root folder to index or write into.",
      fix: root && exists(root) ? null : "Open Folders and choose a primary folder.",
    }),
  );

  const configFiles = [
    path.join(userData, "friday-settings.json"),
    root ? path.join(root, "config", "friday-settings.json") : null,
    root ? path.join(root, "workspace.json") : null,
  ].filter(Boolean);
  const badConfig = configFiles
    .filter((p) => exists(p))
    .map((p) => ({ p, parsed: readJson(p) }))
    .filter((x) => !x.parsed.ok);
  checks.push(
    check({
      id: "config",
      label: "Configuration files",
      group: "Storage",
      status: badConfig.length ? "Error" : "Ready",
      detail: badConfig.length
        ? badConfig.map((b) => `${path.basename(b.p)}: ${b.parsed.error}`).join(" · ")
        : `${configFiles.filter(exists).length} config file(s) valid`,
      cause: badConfig.length ? "A configuration file contains invalid JSON." : null,
      fix: badConfig.length ? "Back up and reset the corrupted file to defaults." : null,
      fixable: badConfig.length > 0,
      meta: { files: badConfig.map((b) => b.p) },
    }),
  );

  // write permission probes
  const writeProbe = (dir) => {
    if (!dir || !exists(dir)) return "missing";
    const probe = path.join(dir, `.friday-write-${process.pid}.tmp`);
    try {
      fs.writeFileSync(probe, "ok");
      fs.unlinkSync(probe);
      return "ok";
    } catch (err) {
      return String(err.code || err.message);
    }
  };
  const permUser = writeProbe(userData);
  const permRoot = root ? writeProbe(root) : "missing";
  checks.push(
    check({
      id: "folder-permissions",
      label: "Write permissions",
      group: "Security",
      status:
        permUser === "ok" && (permRoot === "ok" || permRoot === "missing") ? "Ready" : "Error",
      detail: `user data: ${permUser} · workspace: ${permRoot}`,
      cause:
        permUser === "ok" && (permRoot === "ok" || permRoot === "missing")
          ? null
          : "FRIDAY cannot write to one of its folders.",
      fix: "Pick a writable workspace outside Program Files and protected folders. Elevate only an explicit machine-level repair.",
      steps:
        permUser === "ok" && (permRoot === "ok" || permRoot === "missing")
          ? undefined
          : [
              "FRIDAY cannot grant herself a Windows ACL or take ownership of a protected folder.",
              "If the workspace is under Program Files, a Controlled Folder Access path, or a OneDrive-locked folder, pick a writable folder in Folders (for example a folder you created in your user profile).",
              "Windows Settings → Privacy & security → Controlled folder access: allow FRIDAY.exe if that feature is on.",
              "Re-run Setup & Doctor. A remaining Access Denied is a Windows permission only you can change.",
            ],
    }),
  );

  // --- FRIDAY components ----------------------------------------------------
  const componentDirs = [
    ["agents", "agents"],
    ["skills", "skills"],
    ["tools", "tools"],
    ["plugins", "plugins"],
    ["modules", "modules"],
    ["workflows", "workflows"],
  ];
  componentDirs.forEach(([id, dir]) => {
    // Look in the workspace first (user-installed components), then in the
    // project root. An empty registry means "nothing installed yet" — Ready.
    const workspaceDir = root ? path.join(root, dir) : null;
    const projectDir = path.join(projectRoot, dir);
    const full = workspaceDir && exists(workspaceDir) ? workspaceDir : projectDir;
    let count = 0;
    let present = exists(full);
    if (present) {
      try {
        count = fs
          .readdirSync(full)
          .filter((n) => !n.startsWith(".") && !/^readme/i.test(n)).length;
      } catch {
        present = false;
      }
    }
    checks.push(
      check({
        id: `components-${id}`,
        label: `${id[0].toUpperCase()}${id.slice(1)} registry`,
        group: "Components",
        status: present ? "Ready" : "Missing",
        detail: present
          ? count > 0
            ? `${count} installed — Ready · ${dir}/`
            : `0 installed — Ready · ${dir}/`
          : `${dir}/ not found`,
        cause: present ? null : "The registry folder is missing.",
        fix: present ? null : "Recreate the folder (safe fix) or reinstall FRIDAY.",
        fixable: !present,
        meta: { dir: full },
      }),
    );
  });

  // --- network --------------------------------------------------------------
  // Three independent hosts, the same network stack provider calls use.
  const online = await anyReachable(NETWORK_PROBES, 6000);
  checks.push(
    check({
      id: "network",
      label: "Internet connectivity",
      group: "Network",
      status: online ? "Ready" : "Warning",
      detail: online
        ? "outbound HTTPS reachable"
        : `no outbound connection (${NETWORK_PROBES.map((url) => new URL(url).hostname).join(", ")} did not answer in 6 s)`,
      cause: online ? null : "Downloads, updates and cloud providers will fail.",
      fix: online ? null : "Check your connection, proxy or firewall rules.",
      steps: online
        ? undefined
        : [
            "FRIDAY cannot change your Wi-Fi, proxy, or Windows firewall from here.",
            "Check that this PC is online (a browser should load any site).",
            "If you use a proxy or VPN, allow https://registry.npmjs.org and your cloud provider hosts.",
            "Windows Defender Firewall: allow FRIDAY.exe outbound on private networks.",
            "Re-run Setup & Doctor. If this check is still red, the remaining block is outside FRIDAY.",
          ],
    }),
  );

  // --- crashes / errors -----------------------------------------------------
  if (logPath && exists(logPath)) {
    try {
      const text = readLogTail(logPath, 512 * 1024)
        .split(/\r?\n/)
        .slice(-400);
      const errors = text.filter(isErrorLogLine);
      checks.push(
        check({
          id: "crashes",
          label: "Recent errors in log",
          group: "FRIDAY",
          status: errors.length > 20 ? "Warning" : errors.length ? "Warning" : "Ready",
          detail: errors.length
            ? `${errors.length} error line(s) in the last 400 · newest: ${errors[errors.length - 1].slice(0, 140)}`
            : "no errors in the recent log",
          cause: errors.length ? "FRIDAY recorded errors during recent runs." : null,
          fix: errors.length ? "Open Logs and read the newest error." : null,
          meta: { lines: errors.slice(-25) },
        }),
      );
    } catch {
      /* log unreadable — skip */
    }
  }

  // --- deep-only checks -----------------------------------------------------
  if (deep) {
    const outdated = tools.filter(
      (t) => t.installed && t.latestKnown && t.version && t.version !== t.latestKnown,
    );
    checks.push(
      check({
        id: "deep-tools",
        label: "Full toolchain sweep",
        group: "Runtimes",
        status: outdated.length ? "Outdated" : "Ready",
        detail: `${tools.filter((t) => t.installed).length}/${tools.length} catalog tools installed`,
        cause: outdated.length ? `${outdated.length} tool(s) behind the published version.` : null,
        fix: outdated.length ? "Open Install Manager and run the pending updates." : null,
      }),
    );
    const python = await resolvePython(projectRoot);
    const pyCheck = python
      ? await run(
          python.exe,
          [...python.prefix, "-c", "import sqlite3,json,yaml;print('ok')"],
          12000,
        )
      : null;
    checks.push(
      check({
        id: "deep-python",
        label: "Kernel Python imports",
        group: "Dependencies",
        status: pyCheck && /ok/.test(pyCheck) ? "Ready" : "Error",
        detail: pyCheck
          ? pyCheck.split(/\r?\n/).slice(-1)[0]
          : "python could not import sqlite3/json/yaml",
        cause:
          pyCheck && /ok/.test(pyCheck)
            ? null
            : "Kernel dependencies are missing from this Python.",
        fix: "Install the kernel requirements.",
        command: "python -m pip install -r kernel/requirements.txt",
      }),
    );
  }

  const routerHealth = ctx.routerHealth;
  if (routerHealth && typeof routerHealth === "object") {
    const decisions = Array.isArray(routerHealth.decisions) ? routerHealth.decisions : [];
    const models = Array.isArray(routerHealth.models) ? routerHealth.models : [];
    const open = models.filter((row) => row.breaker === "OPEN").length;
    const detail = decisions.length
      ? decisions
          .slice(-5)
          .map((row) => `${row.modelId}: ${row.outcome || "routed"} ${row.why || ""}`.trim())
          .join(" · ")
      : "no routing decision yet";
    checks.push(
      check({
        id: "router",
        label: "Model router",
        group: "AI",
        status: open ? "Warning" : "Ready",
        detail,
        cause: open ? `${open} model${open === 1 ? "" : "s"} cooling` : null,
        fix: open ? "Wait for the cooldown, or pick another free model in Models." : null,
      }),
    );
  }

  return { at: Date.now(), durationMs: Date.now() - started, deep, checks };
}

/* ------------------------------------------------ cloud provider integrity */

/** The one place provider keys live — the same store models.cjs writes to. */
const providerStore = () => require("./friday-paths.cjs").base();

/**
 * Real state of every cloud provider the owner has connected: each one is
 * probed through its own documented model-list endpoint with the stored key.
 * No key material is returned — only whether the integration answered.
 */
async function inspectCloudProviders() {
  const modelsApi = require("./models.cjs");
  const store = providerStore();
  let keys = {};
  try {
    keys = modelsApi.readKeys(store) || {};
  } catch {
    keys = {};
  }
  const configured = Object.keys(modelsApi.CLOUD).filter(
    (id) => keys[id] || (modelsApi.CLOUD[id].env && process.env[modelsApi.CLOUD[id].env]),
  );
  const probeOne = async (id) => {
    const probe = await modelsApi.testProvider(id, { userData: store });
    return {
      id,
      name: modelsApi.CLOUD[id].name || id,
      online: Boolean(probe.online),
      models: probe.models || 0,
      latencyMs: probe.latencyMs ?? null,
      error: probe.error || null,
    };
  };
  const results = await Promise.all(configured.map(probeOne));
  // A network failure during a busy scan is re-probed once, alone. A rejected
  // key is not: asking again cannot change the answer.
  for (let i = 0; i < results.length; i += 1) {
    const row = results[i];
    if (row.online || keyRejected(row.error)) continue;
    const again = await probeOne(row.id);
    results[i] = again.online ? again : { ...again, error: again.error || row.error };
  }
  return {
    configured,
    results,
    working: results.filter((r) => r.online),
    broken: results.filter((r) => !r.online),
    models: results.reduce((n, r) => n + (r.models || 0), 0),
  };
}

/**
 * Self-healing for a broken provider integration.
 *
 * Only two non-destructive moves are made, in this order:
 *   1. re-probe (transient outages clear themselves), and
 *   2. switch the provider to one of ITS OWN alternate official endpoints
 *      declared in the canonical CLOUD table, but only when that endpoint
 *      really answers with the owner's key.
 * A rejected key is reported, never rotated or deleted.
 */
async function healCloudProviders(say) {
  const modelsApi = require("./models.cjs");
  const { fetchCompat } = require("./net-fetch.cjs");
  const store = providerStore();
  const report = await inspectCloudProviders();

  if (!report.configured.length) {
    say("no cloud provider key is connected — nothing to repair");
    return { ok: true, repaired: [], failed: [] };
  }
  if (!report.broken.length) {
    say(`all ${report.configured.length} connected provider(s) answered`);
    return { ok: true, repaired: [], failed: [] };
  }

  const keys = modelsApi.readKeys(store) || {};
  const repaired = [];
  const failed = [];

  for (const provider of report.broken) {
    const spec = modelsApi.CLOUD[provider.id];
    const key = keys[provider.id] || (spec.env ? process.env[spec.env] : null);

    // 1. transient failure?
    const retry = await modelsApi.testProvider(provider.id, { userData: store });
    if (retry.online) {
      say(`${provider.name}: recovered on retry (${retry.models} model(s))`);
      repaired.push(provider.id);
      continue;
    }

    if (/rejected|401|403/i.test(String(provider.error || ""))) {
      say(
        `${provider.name}: the provider rejected the stored API key — replace it in Models → Providers (keys are never changed automatically)`,
      );
      failed.push(provider.id);
      continue;
    }

    // 2. the provider's own alternate official endpoint.
    let healed = false;
    for (const base of spec.alternates || []) {
      if (!key) break;
      let ok = false;
      try {
        const res = await fetchCompat(`${base.replace(/\/+$/, "")}/models`, {
          headers: spec.headers(key),
          signal: AbortSignal.timeout(10_000),
        });
        ok = res.ok;
      } catch {
        ok = false;
      }
      if (!ok) continue;
      const written = modelsApi.writeEndpoint(store, provider.id, base);
      if (!written.ok) continue;
      const verify = await modelsApi.testProvider(provider.id, { userData: store });
      if (verify.online) {
        say(`${provider.name}: switched to its alternate official endpoint ${base} and verified`);
        repaired.push(provider.id);
        healed = true;
        break;
      }
      // Do not leave an endpoint behind that did not verify.
      modelsApi.writeEndpoint(store, provider.id, null);
    }
    if (healed) continue;

    say(
      `${provider.name}: still failing (${provider.error || "no response"}) — check the provider's status page or set a working base URL in Models → Providers`,
    );
    failed.push(provider.id);
  }

  return { ok: failed.length === 0, repaired, failed };
}

/* --------------------------------------------------------------- safe fixes */

function backupFile(root, file) {
  try {
    if (!exists(file)) return null;
    const dir = path.join(root || os.tmpdir(), "backup", "config");
    fs.mkdirSync(dir, { recursive: true });
    const dest = path.join(dir, `${path.basename(file)}.${Date.now()}.bak`);
    fs.copyFileSync(file, dest);
    return dest;
  } catch {
    return null;
  }
}

/**
 * Apply a safe repair. Risky repairs back the affected file up first and the
 * backup path is returned so the UI can roll back.
 */
async function applyFix(ctx, id, helpers = {}) {
  const { root = null, userData = os.tmpdir(), install = process.cwd() } = ctx;
  const log = [];
  const say = (line) => log.push(line);

  try {
    if (String(id).startsWith("toolchain:")) {
      const tool = String(id).slice("toolchain:".length);
      const bundled = require("./bundled-runtime.cjs");
      const runtimeLayout = require("./runtime-layout.cjs");
      const fridayPaths = require("./friday-paths.cjs");
      const runtimeRoot = fridayPaths.hasRoot()
        ? fridayPaths.dir("runtime")
        : path.join(userData, "runtime");
      const landed = bundled.materialise({
        resourcesRoots: runtimeLayout.resourceRoots({
          resourcesPath: process.resourcesPath,
          devRoot: install,
          execPath: process.execPath,
        }),
        runtimeRoot,
        ids: tool === "python-embed" || tool === "get-pip" ? ["python-embed", "get-pip"] : [tool],
        force: true,
        prove: process.platform === "win32",
      });
      const row = landed.tools && landed.tools[tool];
      return {
        ok: Boolean(row && row.ok),
        log: landed.log || [row ? row.message : "the bundled pack did not extract"],
      };
    }

    if (id === "cloud-providers") {
      const result = await healCloudProviders(say);
      return { ok: result.ok, log, repaired: result.repaired, failed: result.failed };
    }

    if (id === "kernel") {
      if (typeof helpers.restartKernel !== "function")
        throw new Error("kernel control unavailable");

      // A restart alone cannot fix the common cause: the kernel's Python
      // packages are not installed, so the process exits before it binds the
      // port. Verify the imports first and install the requirements when they
      // are missing — that is the actual repair.
      const python = await resolvePython(project.resolveProjectRoot(ctx), true);
      if (!python)
        return {
          ok: false,
          log: ["FRIDAY's isolated Python runtime was not found. Run Setup again, then retry."],
        };
      const imports = await run(
        python.exe,
        [...python.prefix, "-c", "import fastapi,uvicorn,httpx,pydantic,yaml;print('ok')"],
        20000,
      );
      if (!imports || !/ok/.test(imports)) {
        const req = [
          path.join(process.resourcesPath || "", "kernel", "requirements.txt"),
          path.join(install, "kernel", "requirements.txt"),
          root && path.join(root, "kernel", "requirements.txt"),
        ]
          .filter(Boolean)
          .find(exists);
        if (!req) {
          return {
            ok: false,
            log: [
              ...log,
              `kernel requirements.txt not found — reinstall FRIDAY or run: "${python.executable}" -m pip install fastapi uvicorn httpx pydantic pyyaml`,
            ],
          };
        }
        say(
          `installing kernel dependencies with ${python.executable} (this can take a few minutes)`,
        );
        // faster-whisper, rapidocr, chromadb and magika declare the CPU onnxruntime wheel: with a GPU build of ONNX
        // Runtime installed it is kept out, and put back if it lands anyway (electron/kernel-deps.cjs, shared guard).
        const installRequirements = (extra) =>
          require("./kernel-deps.cjs").withGpuOnnxRuntimeKept({
            python,
            args: [...extra, "--prefer-binary", "-r", req],
            install: (args) =>
              run(python.exe, [...python.prefix, "-m", "pip", "install", ...args], 600000),
            root,
            log: say,
            what: "the kernel packages",
          });
        const out = await installRequirements([]);
        if (out === null) {
          const user = await installRequirements(["--user"]);
          if (user === null) {
            return {
              ok: false,
              log: [
                ...log,
                `pip could not install the kernel requirements. Run manually: "${python.executable}" -m pip install -r "${req}"`,
              ],
            };
          }
        }
        const recheck = await run(
          python.exe,
          [...python.prefix, "-c", "import fastapi,uvicorn,httpx,pydantic,yaml;print('ok')"],
          20000,
        );
        if (!recheck || !/ok/.test(recheck)) {
          return {
            ok: false,
            log: [
              ...log,
              "dependencies installed but still not importable — check that FRIDAY uses this Python (set FRIDAY_PYTHON)",
            ],
          };
        }
        say("kernel dependencies installed");
      }

      helpers.restartKernel();
      say("kernel restart requested");
      // Importing FastAPI/uvicorn on a cold cache takes longer than 2.5s.
      let ok = false;
      for (let i = 0; i < 12 && !ok; i += 1) {
        await new Promise((r) => setTimeout(r, 2000));
        ok = await portOpen(ctx.kernelPort || 8765);
      }
      return {
        ok,
        log: [
          ...log,
          ok
            ? "kernel is listening again"
            : "kernel still not listening — open Logs for the Python error",
        ],
      };
    }

    if (id === "providers") {
      const { engineStatus, startEngine } = require("./models.cjs");
      const engines = await engineStatus();
      const startable = engines.filter((e) => e.canStart && !e.running);
      if (!startable.length) {
        const hints = engines
          .filter((e) => !e.running)
          .map((e) => `${e.name}: ${e.hint || "must be started manually"}`);
        return {
          ok: false,
          log: hints.length ? hints : ["no local engine can be started automatically"],
        };
      }
      for (const engine of startable) {
        const result = await startEngine(engine.id);
        if (result?.ok) say(`${engine.name}: ${result.detail || "endpoint verified"}`);
        else say(`${engine.name}: ${result?.error || "start failed"}`);
      }
      const after = await engineStatus();
      const up = after.filter((e) => e.running);
      return {
        ok: up.length > 0,
        log: [
          ...log,
          up.length
            ? `${up.map((e) => e.name).join(", ")} answering`
            : "no local engine answered after start",
        ],
      };
    }

    if (id === "database") {
      const existing =
        project.databaseCandidates(userData, root, ctx.databaseFile).find(exists) || null;

      // Corrupted file: back it up, remove it, then rebuild from the schema.
      if (existing && !project.isSqliteFile(existing)) {
        const backup = backupFile(root, existing);
        say(`backed up to ${backup || "(backup failed)"}`);
        if (!backup)
          return {
            ok: false,
            log: [...log, "aborted — refusing to touch the file without a backup"],
          };
        // The journals first: one that stayed would be played into the file that comes next.
        for (const journal of [`${existing}-wal`, `${existing}-shm`].filter(exists)) {
          if (!backupFile(root, journal))
            return { ok: false, log: [...log, `aborted: ${journal} could not be backed up`] };
          fs.unlinkSync(journal);
        }
        fs.unlinkSync(existing);
        say("corrupted database removed");
        const rebuilt = await project.ensureDatabase({
          userData,
          root,
          install,
          databaseFile: ctx.databaseFile,
        });
        if (typeof helpers.restartKernel === "function") helpers.restartKernel();
        return {
          ok: rebuilt.ok,
          log: [...log, ...rebuilt.log],
          backup,
          rollback: [{ file: existing, backup }],
        };
      }

      // Missing or incomplete: create the directory, apply the schema, verify.
      const result = await project.ensureDatabase({
        userData,
        root,
        install,
        databaseFile: ctx.databaseFile,
      });
      return { ok: result.ok, log: [...log, ...result.log] };
    }

    if (id === "config") {
      const files = [
        path.join(userData, "friday-settings.json"),
        root && path.join(root, "config", "friday-settings.json"),
        root && path.join(root, "workspace.json"),
      ]
        .filter(Boolean)
        .filter(exists)
        .filter((p) => !readJson(p).ok);
      if (!files.length) return { ok: true, log: ["configuration is already valid"] };
      const rollback = [];
      files.forEach((file) => {
        const backup = backupFile(root, file);
        if (!backup) {
          say(`skipped ${path.basename(file)} — backup failed`);
          return;
        }
        fs.writeFileSync(file, "{}\n");
        rollback.push({ file, backup });
        say(`${path.basename(file)} reset to defaults (backup: ${backup})`);
      });
      return { ok: rollback.length > 0, log, rollback };
    }

    if (id.startsWith("components-")) {
      const name = id.replace("components-", "");
      // Recreate in the workspace when there is one, otherwise the project root.
      const base = root && exists(root) ? root : project.resolveProjectRoot({ ...ctx, install });
      const dir = path.join(base, name);
      fs.mkdirSync(dir, { recursive: true });
      say(`recreated ${dir}`);
      return { ok: exists(dir), log };
    }

    return { ok: false, log: [`no automated repair is available for "${id}"`] };
  } catch (err) {
    return { ok: false, log: [...log, `repair failed: ${String(err.message)}`] };
  }
}

/** Restore files saved by a previous repair. */
function rollbackFix(entries = []) {
  const log = [];
  let ok = true;
  entries.forEach(({ file, backup }) => {
    try {
      fs.copyFileSync(backup, file);
      log.push(`restored ${path.basename(file)}`);
    } catch (err) {
      ok = false;
      log.push(`rollback failed for ${file}: ${String(err.message)}`);
    }
  });
  return { ok, log };
}

/**
 * In-app Doctor row for Tesseract. Missing is honest when the binary is absent.
 * Setup does not fail on this row.
 */
function ocrDoctorRow(tool) {
  const installed = Boolean(tool && tool.installed);
  return check({
    id: "ocr-tesseract",
    label: "Tesseract OCR",
    group: "Computer Vision",
    status: installed ? "Ready" : "Missing",
    detail: installed
      ? `${tool.version || "installed"} · ${tool.path || ""}`.trim()
      : "Tesseract OCR is not installed",
    cause: installed ? null : "Tesseract OCR is not installed or not on PATH.",
    fix: installed
      ? null
      : "Install Tesseract OCR from Install Manager (winget UB-Mannheim.TesseractOCR).",
    docs: "https://github.com/UB-Mannheim/tesseract/wiki",
    fixable: false,
  });
}

module.exports = {
  kernelBridgeCheck,
  KERNEL_NOTICE_GRACE_MS,
  runDiagnostics,
  startupRow,
  dataRows,
  applyFix,
  rollbackFix,
  ocrDoctorRow,
  portOpen,
  inspectCloudProviders,
  healCloudProviders,
  keyRejected,
  kernelOwnerSteps,
  kernelLogLevel,
  isErrorLogLine,
  answeredProviders,
  NETWORK_PROBES,
  readLogTail,
};
