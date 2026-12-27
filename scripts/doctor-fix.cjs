#!/usr/bin/env node
"use strict";

/**
 * The doctor fix engine: ONE catalogue of repairs (in the order setup does its work), ONE ledger per run, each fix at most
 * once per run. For every broken environment row (scripts/check-environment.cjs --json) it picks the repair setup itself
 * uses, runs it once with a time limit, re-checks only those rows and records one of
 *
 *   FIXED  STILL BROKEN (why + the exact next action)  NOTICE  NEEDS YOU (only the owner can finish it)
 *
 * in <FRIDAY_ROOT>/runtime/doctor-run.json, which the Doctor table and the build read. Nothing here repairs by itself:
 * every repair is a call of a script that already owns it (setup-python.cjs --phase, ensure-electron.cjs, ...), and every
 * process goes through `deps.spawn`, so a test never starts one.
 *
 * Exports: CATALOGUE, UNFIXABLE, planFixes, runFixes, readLedger, writeLedger, alreadyRan, closingTable, blockersLeft.
 */

const fs = require("node:fs");
const path = require("node:path");
const net = require("node:net");
const childProcess = require("node:child_process");
const { PREFIX, countText } = require("./console-table.cjs");

const REPO = path.resolve(__dirname, "..");
const LEDGER_FILE = "doctor-run.json";
const MIN = 60_000;
const DEFAULT_MAX_MINUTES = 120;
const LOCK_RETRY_MS = 15_000;
const OLLAMA_PORT = 11434;
const OLLAMA_WAIT_MS = 30_000;
const WHERE = "FRIDAY > Install Manager / Models";

/** What a child that Ctrl+C stopped reports: 130 (POSIX), or STATUS_CONTROL_C_EXIT 0xC000013A as unsigned or signed. */
const CTRL_C_STATUSES = Object.freeze([130, 3221225786, -1073741510]);
const isCtrlC = (result) =>
  !!result && (CTRL_C_STATUSES.includes(result.status) || result.signal === "SIGINT");

const STATES = Object.freeze(["STILL BROKEN", "NEEDS YOU", "SKIPPED", "FIXED"]);

/* ------------------------------------------------------------------------------------------------ small helpers */

const text = (value) => (value === null || value === undefined ? "" : String(value).trim());

const { firstCause } = require("./step-reason.cjs");

const isoOf = (ms) => new Date(ms).toISOString();

function defaultRoot() {
  try {
    return require("./friday-root.cjs").workspaceRootOrDev({ record: false }).root || "";
  } catch {
    return "";
  }
}

/** A number of GB written as `12.3 GB` (or a bare number) -> 12.3; NaN when there is none. */
function gbOf(value) {
  const match = /(\d+(?:[.,]\d+)?)/.exec(text(value));
  return match ? Number(match[1].replace(",", ".")) : Number.NaN;
}

const gbText = (n) => `${Math.round(n * 10) / 10}`;

/** A command as the owner types it: the interpreter, then the repo-relative script and its flags. */
function display(command, repo) {
  const rel = (arg) => {
    if (!path.isAbsolute(arg)) return arg;
    const inside = path.relative(repo, arg);
    return inside && !inside.startsWith("..") && !path.isAbsolute(inside)
      ? inside.split(path.sep).join("/")
      : arg;
  };
  const isNode = command.cmd === process.execPath || command.cmd === "node";
  const line = [
    isNode ? "node" : path.basename(command.cmd, ".exe"),
    ...command.args.map(rel),
  ].join(" ");
  return /^powershell\b/.test(line)
    ? line.replace(/scripts\/setup-windows\.ps1/, "scripts\\setup-windows.ps1")
    : line;
}

/** The bare "run the doctor again" line is the circular guidance this engine exists to replace. */
const isBareDoctor = (line) => /^npm run doctor$/i.test(text(line));

/**
 * A line that sends the owner back to setup or Doctor (`npm run doctor`, `npm run setup:python`, `node scripts/doctor.cjs`,
 * `setup-windows.ps1`). After Doctor attempted an item such a line is circular; the ONE test the engine, the probes and the
 * build share.
 */
const isCircular = (line) =>
  /^\s*(?:npm run (?:doctor|setup)(?::[\w-]+)?|node\s+(?:\S*[\\/])?scripts[\\/](?:doctor|setup-[\w-]+)\.cjs|powershell\b.*setup-windows\.ps1)\b/i.test(
    text(line),
  );

/* ----------------------------------------------------------------------------------------------------- rows */

const GROUP_PHASE = Object.freeze({
  "node-deps": "deps",
  "electron-binary": "electron",
  toolchain: "toolchain",
  "python-runtime": "runtimes",
  "python-packages": "runtimes",
  "agent-toolkit": "toolkit",
  "local-models": "local-models",
  training: "training",
});

const phaseOf = (row) => text(row && row.phase) || GROUP_PHASE[text(row && row.group)] || "";

/** A row that needs a repair: not ok, not a planned skip, not switched off. */
const isBroken = (row) => !!row && row.ok !== true && row.intentional !== true && !row.skipped;

const rowBlocks = (row) => row && row.blocker === true;

/* -------------------------------------------------------------------------------------------- unfixable table */

const idIs = (row, pattern) => pattern.test(text(row && row.id));

/**
 * What no program can finish, with the words the owner sees (pinned by tests). `test(row)` says a row is one of these;
 * `why(row, ctx)` and `next(row, ctx)` are the two cells of the closing table.
 */
const UNFIXABLE = Object.freeze([
  {
    id: "winget",
    test: (row) => idIs(row, /^winget$/i) || /^winget\b/i.test(text(row && row.name)),
    why: () => "winget (App Installer) is missing or broken",
    next: () => "Install App Installer: https://aka.ms/getwinget",
  },
  {
    id: "uac-declined",
    test: (row) => idIs(row, /^(uac|uac-declined)$/i),
    why: () => "the Windows permission prompt was declined",
    next: () => "accept the Windows prompt when it appears, then run the repair again",
  },
  {
    id: "gpu-driver",
    // An NVIDIA card that is not an OEM laptop has its own entry (gpu-driver: scripts/ensure-gpu-driver.cjs).
    test: (row) =>
      idIs(row, /^(gpu-driver|nvidia-driver|video-driver|vulkan-driver)$/i) &&
      phaseOf(row) !== "gpu-driver",
    // The plan's driver row (electron/plan-platform.cjs driverRow) names the floor and the vendor page; setup never
    // installs a display driver, so this is the manual step.
    why: (row) =>
      text(row.found) || text(row.reason) || "the graphics driver is missing or too old",
    next: (row) =>
      text(row.advice)
        ? `install or update the driver from ${text(row.advice)}, restart Windows, then run the repair again`
        : "install the driver from the GPU maker, restart Windows, then run the repair again",
  },
  {
    id: "restart-pending",
    test: (row) => idIs(row, /^(restart-pending|pending-restart)$/i),
    why: (row, ctx) =>
      Array.isArray(ctx?.restartReasons) && ctx.restartReasons.length
        ? `Windows is waiting for a restart: ${ctx.restartReasons.join(" and ")}`
        : "Windows is waiting for a restart",
    next: () => "restart Windows, then run the repair again",
  },
  {
    id: "disk-low",
    test: (row) => idIs(row, /^disk(:[\w-]+)?$/i) && phaseOf(row) !== "cleanup",
    why: (row, ctx) => diskWords(diskOf(ctx, [row])) || "the FRIDAY drive is almost full",
    next: () => "free space or move FRIDAY to a larger drive, then run the repair again",
  },
  {
    id: "long-paths",
    test: (row) => idIs(row, /^long-?paths?$/i),
    why: () => "Windows long paths are off",
    next: () =>
      "turn on Windows long paths (an admin change FRIDAY does not make for you) and restart Windows",
  },
  {
    id: "port-busy",
    test: (row) => idIs(row, /^port-/i),
    why: (row) => {
      const named = /^port-(\w+)$/i.exec(text(row.id));
      const port = /^\d+$/.test(text(row.want))
        ? text(row.want)
        : { kernel: "8765", ui: "8080" }[(named && named[1] ? named[1] : "").toLowerCase()] || "";
      return `port ${port || "?"} is used by ${text(row.found) || "another program"}`;
    },
    next: (row) => `close ${text(row.found) || "that program"}, then run the repair again`,
  },
  {
    id: "installer-busy",
    test: (row) => idIs(row, /^(installer-busy|msi-busy)$/i),
    why: () => "another Windows installation is running (Windows Installer exit code 1618)",
    next: () => "wait for the other installation or Windows Update to finish, then start the build",
  },
  {
    id: "git-index-lock",
    test: (row) => idIs(row, /^git-index-lock$/i),
    why: (row) => text(row.found) || "a stale git lock",
    next: (row) => text(row.fix) || "delete the stale .git/index.lock (no git program is running)",
  },
  {
    id: "antivirus-lock",
    test: (row) => idIs(row, /^(antivirus|av-lock|antivirus-lock)$/i),
    why: () => "a security program holds a file FRIDAY needs",
    next: (row, ctx) =>
      `exclude ${text(row.found) || ctx.root || ctx.repo} in Windows Security, then run the repair again`,
  },
]);

const unfixableRule = (row) => UNFIXABLE.find((rule) => rule.test(row)) || null;

/** Why a row stays with the owner and what he does: the table rule, else the row's own words. */
function ownerWords(row, ctx) {
  const rule = unfixableRule(row);
  if (rule) return { why: rule.why(row, ctx), next: rule.next(row, ctx) };
  return {
    why: foundWant(row.found, row.want, row) || "only you can finish this",
    next: text(row.fix) && !isBareDoctor(row.fix) ? text(row.fix) : `see ${WHERE}`,
  };
}

/* --------------------------------------------------------------------------------------------- pre-checks */

/** `{ free, need }` in GB when the FRIDAY drive is below what the plan needs, else null. */
function diskOf(ctx, rows) {
  const free = Number(ctx.freeGb);
  const need = Number(ctx.needGb);
  if (Number.isFinite(free) && Number.isFinite(need) && free < need) return { free, need };
  const pool = [
    ...(Array.isArray(rows) ? rows : []),
    ...(Array.isArray(ctx.broken) ? ctx.broken : []),
  ];
  const row = pool.find((r) => idIs(r, /^disk(:[\w-]+)?$/i) && isBroken(r));
  if (!row) return null;
  const a = gbOf(row.found);
  const b = gbOf(row.want);
  return { free: Number.isFinite(a) ? a : null, need: Number.isFinite(b) ? b : null };
}

function diskWords(info) {
  if (!info) return "";
  const free = info.free === null ? "?" : gbText(info.free);
  const need = info.need === null ? "?" : gbText(info.need);
  return `${free} GB free, need ${need} GB`;
}

function continueLaterLine() {
  try {
    const line = require("./doctor-probes.cjs").continueLaterLine();
    if (typeof line === "string" && line) return line;
  } catch {
    /* the words below say the same */
  }
  return `${PREFIX} continue later: pip stopped after 30 min at step 4; run npm run setup again, it continues at step 4`;
}

/** Why an entry waits before it starts, or null: platform, pip's stop notice, a low disk, no network. */
function commonSkip(def, ctx, rows) {
  if (def.platforms && !def.platforms.includes(ctx.platform)) {
    return {
      why: `this repair only runs on Windows (this PC is ${ctx.platform})`,
      next: "run it on the Windows PC",
      planned: true,
    };
  }
  if (def.usesPip && ctx.pipStopOpen) {
    return {
      why: continueLaterLine()
        .replace(/^\[FRIDAY\]\s*/, "")
        .replace(/^continue later:\s*/i, "continue later: "),
      next: "npm run setup",
    };
  }
  if (def.needsNetwork) {
    const disk = diskOf(ctx, rows);
    if (disk) {
      return {
        why: `the drive is low (${diskWords(disk)}), so nothing is downloaded`,
        next: "free space or move FRIDAY to a larger drive, then run the repair again",
      };
    }
    if (ctx.offline) {
      const missing = rows.some(
        (row) =>
          rowBlocks(row) || /missing|not (installed|found|built)|none/i.test(text(row.found)),
      );
      // What made the run offline is named when it is known: no answer from the hosts, or the FRIDAY_OFFLINE switch.
      const by =
        ctx.offlineBy === "reach"
          ? ` (no answer from ${REACH_HOSTS.slice(0, -1).join(", ")} or ${REACH_HOSTS[REACH_HOSTS.length - 1]}${ctx.offlineCause ? `: ${ctx.offlineCause}` : ""})`
          : ctx.offlineBy === "switch"
            ? " (FRIDAY_OFFLINE=1)"
            : "";
      return {
        why: missing
          ? `offline${by}: nothing was downloaded; this item is still missing`
          : `offline${by}: nothing was downloaded; the installed copy stays`,
        next: "connect to the internet, then run the repair again",
        planned: !missing,
      };
    }
  }
  return null;
}

/**
 * The toolkit entry ids of the open rows, comma-joined, for `FRIDAY_PREFETCH_TOOLKIT_ONLY` (a toolkit row's name is its entry
 * id; the notice id is the same). Empty when a row is not a toolkit entry: the whole toolkit is looked at then, as before.
 */
function toolkitScope(rows) {
  let ids = [];
  try {
    ids = require(path.join(REPO, "config", "agent-toolkit.json")).prefetch.map((item) => item.id);
  } catch {
    return "";
  }
  const byLower = new Map(ids.map((id) => [text(id).toLowerCase(), id]));
  const picked = [];
  for (const row of rows || []) {
    const hit = [row && row.noticeId, row && row.name]
      .map((name) => byLower.get(text(name).toLowerCase()))
      .find(Boolean);
    if (!hit) return "";
    if (!picked.includes(hit)) picked.push(hit);
  }
  return picked.join(",");
}

/* --------------------------------------------------------------------------------------------- the catalogue */

const script = (ctx, name) => path.join(ctx.repo || REPO, "scripts", name);
const node = (ctx, name, ...args) => ({
  cmd: process.execPath,
  args: [script(ctx, name), ...args],
});

/** The phases of `rows` that belong to `allowed`, in the order of `allowed` (all of them when no row names one). */
function phasesOf(rows, allowed) {
  const seen = new Set((rows || []).map(phaseOf).filter((phase) => allowed.includes(phase)));
  return seen.size ? allowed.filter((phase) => seen.has(phase)) : allowed.slice();
}

/** The model phases of `rows`; a damaged model file may be a chat file, so the chat phase, which fetches those, runs too. */
function chatPhasesOf(rows) {
  const phases = ["ollama-models", "local-models"];
  return (rows || []).some((row) => text(row?.id) === "model-files")
    ? phases
    : phasesOf(rows || [], phases);
}

/** Builds one entry with the defaults every entry shares. */
function entry(def) {
  const full = {
    blocker: false,
    needsNetwork: false,
    needsAdmin: false,
    usesPip: false,
    stamps: [],
    unfixable: () => null,
    command: () => null,
    ...def,
  };
  const own = def.skip;
  full.skip = (ctx, rows) => commonSkip(full, ctx, rows) || (own ? own(ctx, rows) : null);
  full.skipWhen = (ctx, rows) => {
    const skip = full.skip(ctx, rows);
    return skip ? skip.why : null;
  };
  full.ownsNext = !!def.next;
  const asList = (value) => (Array.isArray(value) ? value : value ? [value] : []);
  full.steps = (ctx, rows) => asList(full.command(ctx, rows));
  // The ways to repair it, in order: `{ label, steps | run, env }`. An entry without its own ladder has one way.
  full.rungs = (ctx, rows) => {
    const own = def.rungs ? def.rungs(ctx, rows) : null;
    if (own && own.length) return own;
    return [
      {
        label: def.firstLabel || "first way",
        ...(def.run ? { run: def.run } : { steps: full.steps(ctx, rows) }),
      },
    ];
  };
  if (!full.next) {
    full.next = (ctx, rows) =>
      full
        .steps(ctx, rows)
        .map((step) => display(step, ctx.repo || REPO))
        .join(" && ");
  }
  return Object.freeze(full);
}

/**
 * The ways to repair a pip phase of setup-python.cjs: (1) as setup runs it (uv for the pinned wheels, pip next); (2) pip only
 * with pip's cache switched off (a damaged cached wheel cannot be reused); (3) every pin re-verified, no cache, a long wait.
 */
function pipLadder(ctx, phase, roads = {}) {
  const steps = () => [node(ctx, "setup-python.cjs", "--phase", phase)];
  return [
    { label: `setup-python.cjs --phase ${phase}`, steps: steps() },
    {
      label: `pip only, without pip's download cache${roads.second ? ", the PEP 691 index alone, one wheel at a time" : ""}`,
      steps: steps(),
      // The same phase again with other switches: worth it only after a failure or a change (see runFixes), and only for rows pip installs.
      repeat: true,
      pipOnly: true,
      env: { FRIDAY_PIP_ONLY: "1", PIP_NO_CACHE_DIR: "1", ...(roads.second || {}) },
    },
    {
      label: `every pin re-verified, no cache, a 20 s wait between source passes${roads.third ? ", PyPI's JSON page alone, one wheel at a time" : ""}`,
      steps: [node(ctx, "setup-python.cjs", "--phase", phase, "--force")],
      repeat: true,
      env: {
        FRIDAY_FORCE: "1",
        FRIDAY_PIP_ONLY: "1",
        PIP_NO_CACHE_DIR: "1",
        FRIDAY_RETRY_PAUSE_MS: "20000",
        ...(roads.third || {}),
      },
    },
  ];
}

/** The `pip check` rows (`pip-check`, `pip-check-optional`). */
const isPipCheckRow = (row) => /^pip-check(?:-optional)?$/.test(text(row && row.id));

/**
 * The ways to settle a `pip check` row. Re-running the package installs cannot: the packages are installed, one of them
 * declares something that is not. (1) exactly what pip check names is resolved against the official index (newest final wheel
 * that meets the specifier, its own dependencies, SHA-256 from PyPI) and installed hashed; (2) the declared set that owns
 * the package (its Install Manager bundle, else kernel/requirements*.txt) is installed again. A way that has nothing it can
 * install for what was reported ends with status 3, and the ladder stops there (the other way would find the same).
 */
function pipCheckLadder(ctx) {
  const stop = (...args) => ({
    ...node(ctx, "setup-python.cjs", "--pip-check", ...args),
    stopStatus: 3,
  });
  return [
    {
      label:
        "install exactly what pip check names from the official index, SHA-256 from PyPI, then pip check again",
      steps: [stop()],
    },
    {
      label:
        "install the declared set that owns the package (its engine bundle or kernel/requirements), then pip check again",
      steps: [stop("--method", "declared")],
    },
  ];
}

/**
 * The index roads of the GPU wheel read (electron/engine-install.cjs resolveBundleWheels): way 1 asks PyPI's JSON page and
 * the PEP 691 index with the parts in parallel; way 2 reads only the PEP 691 index (a smaller document), one part at a time,
 * 40 s a request; way 3 reads only PyPI's JSON page, one part at a time, 60 s a request. The hash still comes from the index.
 */
const GPU_READ_ROADS = Object.freeze({
  second: Object.freeze({
    FRIDAY_RESOLVE_READER: "simple",
    FRIDAY_RESOLVE_SERIAL: "1",
    FRIDAY_RESOLVE_TIMEOUT_MS: "40000",
  }),
  third: Object.freeze({
    FRIDAY_RESOLVE_READER: "json",
    FRIDAY_RESOLVE_SERIAL: "1",
    FRIDAY_RESOLVE_TIMEOUT_MS: "60000",
  }),
});

/** `npm <args>` as a node command (npm is npm.cmd on Windows: scripts/win-spawn.cjs starts it the way the build does). */
const npmStep = (ctx, args) => ({
  cmd: process.execPath,
  args: [
    "-e",
    "const r = require(process.argv[1]).spawnNpm(JSON.parse(process.argv[2]), { stdio: 'inherit' }); process.exit(r && r.status ? r.status : 0)",
    script(ctx, "win-spawn.cjs"),
    JSON.stringify(args),
  ],
});

/** Moves node_modules aside (renamed, never deleted: a locked folder fails the step, the files stay) before a fresh install. */
const asideStep = () => ({
  cmd: process.execPath,
  args: [
    "-e",
    "const fs = require('node:fs'); if (fs.existsSync('node_modules')) fs.renameSync('node_modules', 'node_modules.old-' + Date.now())",
  ],
});

/** The winget ids of the toolchain rows a second, different install route can install (electron/toolchain.cjs TOOLS). */
const WINGET_IDS = Object.freeze({
  node: "OpenJS.NodeJS.LTS",
  git: "Git.Git",
  powershell: "Microsoft.PowerShell",
  "vc-redist": "Microsoft.VCRedist.2015+.x64",
  ffmpeg: "Gyan.FFmpeg",
  tesseract: "tesseract-ocr.tesseract",
});
/** A second winget package of a tool, tried as its own way after the first one did not settle the row. */
const WINGET_SECOND_IDS = Object.freeze({
  tesseract: "UB-Mannheim.TesseractOCR",
});

const wingetSteps = (rows, ids = WINGET_IDS) =>
  (rows || [])
    .map((row) => ids[text(row.id).replace(/^tool:/, "")])
    .filter(Boolean)
    .map((id) => ({
      cmd: "winget",
      args: [
        "install",
        "--id",
        id,
        "-e",
        "--silent",
        "--accept-package-agreements",
        "--accept-source-agreements",
      ],
    }));

/** The last lines of a log file (the cause of a server that did not come up), or "". */
function logTail(file, lines = 4) {
  try {
    return fs
      .readFileSync(file, "utf8")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(-lines)
      .join(" | ")
      .slice(0, 300);
  } catch {
    return "";
  }
}

const serviceLog = (ctx) =>
  ctx.root ? path.join(ctx.root, "runtime", "logs", "ollama-serve.log") : "";

async function startOllama(ctx, deps, mode) {
  const local = text(ctx.env && ctx.env.LOCALAPPDATA);
  const win = ctx.platform === "win32" && local;
  const list =
    mode === "app"
      ? win
        ? [{ exe: path.join(local, "Programs", "Ollama", "ollama app.exe"), args: [] }]
        : []
      : [
          { exe: "ollama", args: ["serve"] },
          ...(win
            ? [{ exe: path.join(local, "Programs", "Ollama", "ollama.exe"), args: ["serve"] }]
            : []),
        ];
  if (!list.length) return { ok: false, reason: "the Ollama app exists only on Windows" };
  if (mode === "app")
    deps.log(
      `${PREFIX} INFO     the Ollama desktop app can open a window by itself (Ollama issue 18415); using it only because ollama serve did not start`,
    );
  const logFile = serviceLog(ctx);
  let started = false;
  let reason = mode === "app" ? "the Ollama app was not found" : "ollama was not found on this PC";
  for (const item of list) {
    const result = await deps.spawn(item.exe, item.args, {
      cwd: ctx.repo,
      // The plan's OLLAMA_* settings for the server Doctor starts; the owner's own variables win.
      env: require("./electron-module.cjs")
        .load("ollama-env.cjs")
        .ollamaServeEnv({
          root: text(ctx.env && ctx.env.FRIDAY_ROOT) || ctx.root,
          env: ctx.env || {},
        }),
      detached: true,
      stdio: "ignore",
      ...(logFile ? { logFile } : {}),
    });
    const missing =
      !!result && (result.notFound === true || (result.error && result.error.code === "ENOENT"));
    if (missing) continue;
    started = !result || result.status === 0 || result.status === undefined;
    if (!started)
      reason = firstCause(result.stderrTail) || `ollama serve exited with code ${result.status}`;
    else if (result && result.hidden === true && mode === "serve")
      deps.log(
        `${PREFIX} INFO     ollama serve started in a hidden console (no windows will open)`,
      );
    break;
  }
  if (!started) return { ok: false, reason: `could not start ollama: ${reason}` };
  const up = await deps.poll({ host: "127.0.0.1", port: OLLAMA_PORT, timeoutMs: OLLAMA_WAIT_MS });
  if (up) return { ok: true, reason: "" };
  const said = logTail(logFile);
  return {
    ok: false,
    reason: `ollama did not answer on 127.0.0.1:${OLLAMA_PORT} within 30 s${said ? `: ${said}` : ""}`,
  };
}

async function reportPortHolder(ctx, deps) {
  let holder = "";
  try {
    holder =
      typeof deps.portHolder === "function"
        ? deps.portHolder(OLLAMA_PORT)
        : require("./doctor-probes.cjs").portHolderSync(OLLAMA_PORT, { platform: ctx.platform });
  } catch {
    holder = "";
  }
  if (!holder) {
    const up = await deps.poll({ host: "127.0.0.1", port: OLLAMA_PORT, timeoutMs: 10_000 });
    return up
      ? { ok: true, reason: "" }
      : {
          ok: false,
          reason: `nothing listens on 127.0.0.1:${OLLAMA_PORT} and ollama did not start`,
        };
  }
  return {
    ok: false,
    reason: `port ${OLLAMA_PORT} is held by ${holder}, and it does not answer as Ollama`,
  };
}

/** The signature of a rung: its commands and environment. No two rungs of one entry may share it (tests pin this). */
function rungSignature(rung) {
  return JSON.stringify([
    (rung.steps || []).map((step) => [step.cmd, step.args, step.env || null]),
    rung.run ? text(rung.label) : null,
    rung.env || null,
  ]);
}

const CATALOGUE = Object.freeze([
  entry({
    id: "precheck",
    order: 1,
    title: "Checks that only you can finish",
    phase: "owner",
    timeoutMs: 10 * MIN,
    matches: (row) =>
      !!row &&
      !["cleanup", "gpu-driver", "places"].includes(phaseOf(row)) &&
      (row.owner === true || phaseOf(row) === "owner" || !!unfixableRule(row)),
    unfixable: (ctx, rows) => (rows && rows[0] ? ownerWords(rows[0], ctx) : null),
    next: () => "do the step named in the NEXT column",
  }),
  entry({
    id: "cleanup",
    order: 2,
    title: "Clean what FRIDAY itself left behind",
    phase: "cleanup",
    timeoutMs: 10 * MIN,
    matches: (row) => phaseOf(row) === "cleanup",
    next: () => "delete the .venv.old-* folders and the old .part files under the FRIDAY folder",
    // The size is shown first; only FRIDAY's own leftovers (set-aside Python folders, abandoned .part files) are removed.
    run: async (ctx, rows, deps) => {
      const scan = deps.scanLeftovers(ctx.root);
      const mb = Math.round(scan.bytes / 1024 ** 2);
      if (!scan.venvs.length && !scan.parts.length) return { ok: true, reason: "" };
      deps.log(
        `${PREFIX} cleaning what FRIDAY left: ${scan.venvs.length} set-aside Python folder(s), ${scan.parts.length} old .part file(s), ${mb} MB`,
      );
      const done = deps.cleanLeftovers(scan);
      return done.removed > 0 || !scan.bytes
        ? { ok: true, reason: "" }
        : { ok: false, reason: "the leftovers are in use and could not be removed" };
    },
  }),
  entry({
    id: "deps",
    order: 3,
    title: "Node dependencies (npm ci)",
    phase: "deps",
    blocker: true,
    timeoutMs: 20 * MIN,
    needsNetwork: true,
    stamps: ["node-deps"],
    matches: (row) => phaseOf(row) === "deps",
    // build-pipeline.npmCi is npmCiAttempt, then npmCiFallbacks (cache verify, npmjs, npmmirror); a failure exits 1.
    command: (ctx) => ({
      cmd: process.execPath,
      args: [
        "-e",
        "require(process.argv[1]).npmCi(process.cwd(), true)",
        script(ctx, "build-pipeline.cjs"),
      ],
    }),
    next: () => "npm ci",
    // Three different roads: (1) npm ci with the pipeline's own sources (npmjs, then npmmirror); (2) the npm cache cleaned and
    // the registry asked again (a damaged cache entry cannot be reused); (3) node_modules moved aside (never deleted) and a
    // fresh install into an empty folder.
    rungs: (ctx) => {
      const ci = CATALOGUE_BY_ID.deps.steps(ctx, []);
      return [
        { label: "npm ci (npmjs, then npmmirror)", steps: ci },
        {
          label: "npm cache clean, then npm ci asking the registry again (--prefer-online)",
          steps: [npmStep(ctx, ["cache", "clean", "--force"]), ...ci],
          env: { npm_config_prefer_online: "true" },
        },
        {
          label: "node_modules moved aside, then a fresh npm ci",
          steps: [asideStep(), ...ci],
          env: { npm_config_prefer_online: "true", npm_config_fetch_retries: "5" },
        },
      ];
    },
  }),
  entry({
    id: "toolchain",
    order: 4,
    title: "Toolchain (Git, PowerShell, FFmpeg, Tesseract, VC++)",
    phase: "toolchain",
    timeoutMs: 30 * MIN,
    needsNetwork: true,
    needsGitHub: true,
    needsAdmin: true,
    platforms: ["win32"],
    stamps: ["toolchain"],
    firstLabel: "setup-windows.ps1 -ToolchainOnly",
    rungs: (ctx, rows) => [
      {
        label: "setup-windows.ps1 -ToolchainOnly",
        steps: CATALOGUE_BY_ID.toolchain.steps(ctx, rows),
      },
      // A different method: winget installs each missing tool itself (the setup script mostly downloads installers directly).
      ...(wingetSteps(rows).length
        ? [
            {
              label:
                "winget install of each missing tool (a different method from the setup script)",
              steps: wingetSteps(rows),
            },
          ]
        : []),
      ...(wingetSteps(rows, WINGET_SECOND_IDS).length
        ? [
            {
              label: "winget install of the second package of each missing tool",
              steps: wingetSteps(rows, WINGET_SECOND_IDS),
            },
          ]
        : []),
      {
        label:
          "setup-windows.ps1 -ToolchainOnly again with a fresh PATH (what winget installed is seen), every pin re-verified and a longer wait between sources",
        steps: CATALOGUE_BY_ID.toolchain.steps(ctx, rows),
        repeat: true,
        env: { FRIDAY_FORCE: "1", FRIDAY_RETRY_PAUSE_MS: "20000" },
      },
    ],
    matches: (row) => phaseOf(row) === "toolchain",
    command: (ctx) => ({
      cmd: "powershell",
      args: [
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        script(ctx, "setup-windows.ps1"),
        "-ToolchainOnly",
      ],
    }),
  }),
  entry({
    id: "electron",
    order: 5,
    title: "Electron binary",
    phase: "electron",
    blocker: true,
    timeoutMs: 10 * MIN,
    needsNetwork: true,
    stamps: ["node-deps"],
    matches: (row) => phaseOf(row) === "electron",
    command: (ctx) => node(ctx, "ensure-electron.cjs"),
    firstLabel: "ensure-electron.cjs",
    rungs: (ctx) => [
      { label: "ensure-electron.cjs", steps: [node(ctx, "ensure-electron.cjs")] },
      {
        label: "ensure-electron.cjs with a fresh Electron download cache",
        steps: [node(ctx, "ensure-electron.cjs")],
        env: {
          ELECTRON_CACHE: path.join(
            ctx.root || require("node:os").tmpdir(),
            ".cache",
            "electron-retry",
          ),
        },
      },
    ],
  }),
  entry({
    id: "runtimes",
    order: 6,
    title: "Python environment and packages",
    phase: "runtimes",
    blocker: true,
    timeoutMs: 10 * MIN,
    needsNetwork: true,
    usesPip: true,
    stamps: ["runtimes"],
    matches: (row) => phaseOf(row) === "runtimes",
    command: (ctx) => node(ctx, "setup-python.cjs", "--phase", "runtimes"),
    // A `pip check` row is not cured by installing the kernel packages again: it has its own ways (pipCheckLadder).
    rungs: (ctx, rows) => {
      const pip = (rows || []).filter(isPipCheckRow);
      if (pip.length && pip.length === (rows || []).length) return pipCheckLadder(ctx);
      return pip.length
        ? [...pipLadder(ctx, "runtimes"), ...pipCheckLadder(ctx)]
        : pipLadder(ctx, "runtimes");
    },
  }),
  entry({
    id: "places",
    order: 7,
    title: "Install places (items at their recorded home)",
    phase: "places",
    timeoutMs: 10 * MIN,
    needsNetwork: true,
    usesPip: true,
    stamps: ["runtimes"],
    matches: (row) => phaseOf(row) === "places",
    command: (ctx) => node(ctx, "setup-python.cjs", "--phase", "runtimes,engines"),
    rungs: (ctx) => [
      {
        label: "setup-python.cjs --phase runtimes,engines",
        steps: [node(ctx, "setup-python.cjs", "--phase", "runtimes,engines")],
      },
      {
        label:
          "setup-python.cjs --phase runtimes,engines --force, every item re-placed and re-verified",
        steps: [node(ctx, "setup-python.cjs", "--phase", "runtimes,engines", "--force")],
        repeat: true,
        env: { FRIDAY_FORCE: "1", PIP_NO_CACHE_DIR: "1" },
      },
    ],
  }),
  entry({
    id: "gpu-driver",
    order: 8,
    title: "NVIDIA display driver",
    phase: "gpu-driver",
    timeoutMs: 30 * MIN,
    needsNetwork: true,
    needsAdmin: true,
    platforms: ["win32"],
    matches: (row) => phaseOf(row) === "gpu-driver",
    next: () => "node scripts/ensure-gpu-driver.cjs --admin 1 (an administrator window)",
    // Setup's own installer of the NVIDIA driver (non-OEM card, restore point, Authenticode check). Exit 10: installed, a
    // restart is needed (told to the owner, never forced). A standard window cannot install a driver: NEEDS YOU with the page.
    // UNVERIFIED on Windows.
    unfixable: (ctx, rows) => {
      if (ctx.admin !== false || ctx.platform !== "win32") return null;
      const page =
        text(rows[0] && (rows[0].advice || rows[0].url)) ||
        "https://www.nvidia.com/Download/index.aspx";
      return {
        why: "installing a display driver needs an administrator window",
        next: `open the Windows Terminal with Run as administrator and run node scripts/ensure-gpu-driver.cjs --admin 1, or install it from ${page}`,
      };
    },
    rungs: (ctx) => [
      {
        label: "ensure-gpu-driver.cjs --admin 1",
        run: async (c, r, deps, limit) => {
          const step = node(c, "ensure-gpu-driver.cjs", "--admin", "1");
          const result = await deps.spawn(step.cmd, step.args, {
            cwd: c.repo,
            env: { ...(c.env || {}), FRIDAY_RUN_ID: c.runId },
            timeoutMs: limit.timeoutMs,
            stdio: "inherit",
          });
          const status = result ? result.status : 1;
          if (isCtrlC(result)) return { ok: false, interrupted: true, reason: "interrupted" };
          // Exit 10: the driver is installed and Windows needs a restart (never forced); the row then waits on the owner.
          if (status === 10)
            return {
              ok: false,
              kind: "restart",
              reason: "the driver was installed; Windows needs a restart to load it",
            };
          return status === 0
            ? { ok: true, reason: "" }
            : {
                ok: false,
                reason: firstCause(result && result.stderrTail) || `exit code ${status}`,
              };
        },
      },
    ],
  }),
  entry({
    id: "gpu-libs",
    order: 9,
    title: "GPU libraries (CUDA 12 and 13, GPU ONNX Runtime)",
    phase: "gpu-libs",
    timeoutMs: 10 * MIN,
    needsNetwork: true,
    usesPip: true,
    stamps: ["gpu-libs"],
    matches: (row) => phaseOf(row) === "gpu-libs",
    command: (ctx) => node(ctx, "setup-python.cjs", "--phase", "gpu-libs"),
    // The fourth way re-installs the ONNX Runtime build of this PC's plan next to the libraries (hash-checked wheels; pip sets
    // the old build aside and rolls back on a failed install): the "upgrade to the recommended build" of the Install Manager.
    rungs: (ctx, rows) => [
      ...pipLadder(ctx, "gpu-libs", GPU_READ_ROADS),
      // Only for the ONNX Runtime build row ("planned X, installed Y").
      ...((rows || []).some((row) => idIs(row, /^onnx-runtime$/i))
        ? [
            {
              label:
                "ONNX Runtime build of this PC's plan re-installed with its libraries (setup-python.cjs --phase runtimes,gpu-libs --force)",
              steps: [node(ctx, "setup-python.cjs", "--phase", "runtimes,gpu-libs", "--force")],
              env: { FRIDAY_FORCE: "1", PIP_NO_CACHE_DIR: "1", FRIDAY_RETRY_PAUSE_MS: "30000" },
            },
          ]
        : []),
    ],
  }),
  entry({
    id: "engines",
    order: 10,
    title: "llama.cpp and Ollama",
    phase: "engines",
    timeoutMs: 10 * MIN,
    needsNetwork: true,
    usesPip: true,
    stamps: ["engines"],
    matches: (row) => phaseOf(row) === "engines",
    command: (ctx) => node(ctx, "setup-python.cjs", "--phase", "engines"),
    // The fourth way updates the installed runner itself (newest release, health check, rollback on a failure): a runner that is
    // behind or the wrong llama.cpp build is changed by the installer that owns it.
    rungs: (ctx, rows) => [
      ...pipLadder(ctx, "engines"),
      // Only for a runner row (the llama.cpp build "planned X, installed Y", an Ollama that is behind).
      // The updater only updates an installed runner: a row that says missing / not installed is the installer's (the pip
      // ways above), so the updater is offered only when a matching runner is there to update.
      ...((rows || []).some(
        (row) =>
          idIs(row, /^(llama-backend|llama-answers|llamacpp-runtime|ollama|ollama-update)$/i) &&
          !/(^|\W)(missing|not installed)\b/i.test(text(row.found)),
      )
        ? [
            {
              label:
                "runners-status.cjs --update (newest official release, health check, rollback)",
              steps: [node(ctx, "runners-status.cjs", "--update")],
              // The update has its own limits (per runner a 15 min download, a 10 min installer, the restore): the 10 min
              // of this entry would kill it in the middle of a swap. It gets up to RUNNER_RUNG_MS of the time Doctor has
              // left, and FRIDAY_STEP_DEADLINE_MS (set by runSteps) makes the updater start nothing it cannot finish.
              run: (c, r, deps, limit) =>
                runSteps(deps, c, [node(c, "runners-status.cjs", "--update")], {
                  timeoutMs: runnerRungMs(limit),
                }),
            },
          ]
        : []),
    ],
  }),
  entry({
    id: "service",
    order: 11,
    title: "Ollama service",
    startsProgram: true,
    phase: "service",
    timeoutMs: 10 * MIN,
    matches: (row) => phaseOf(row) === "service" || idIs(row, /^ollama-running$/i),
    next: () => "ollama serve",
    // Three ways: `ollama serve` (the plan's OLLAMA_* settings, output kept in a log), the tray app of the Windows installer,
    // and a report of what holds port 11434. The server is started detached (it keeps running after Doctor ends).
    rungs: () => [
      {
        label:
          "ollama serve with the plan's settings (output kept in runtime/logs/ollama-serve.log)",
        run: (ctx, rows, deps) => startOllama(ctx, deps, "serve"),
      },
      {
        label: "the Ollama app of the Windows installer (ollama app.exe)",
        run: (ctx, rows, deps) => startOllama(ctx, deps, "app"),
      },
      {
        label: "report what holds port 11434",
        run: (ctx, rows, deps) => reportPortHolder(ctx, deps),
      },
    ],
  }),
  entry({
    id: "models",
    order: 12,
    title: "Chat models and recall",
    phase: "ollama-models",
    timeoutMs: 60 * MIN,
    needsNetwork: true,
    usesPip: true,
    stamps: ["ollama-models", "local-models"],
    matches: (row) => ["ollama-models", "local-models"].includes(phaseOf(row)),
    // A model file whose structure check failed is moved aside first (`.bad-<time>`, never deleted); a model Ollama lists but
    // cannot open is pulled again; then the phases of setup-python (a damaged chat file is fetched again by the chat phase).
    command: (ctx, rows) => {
      const phases = chatPhasesOf(rows);
      const pulls = (rows || [])
        .filter((row) => /^model-open:/.test(text(row.id)))
        .map((row) => ({
          cmd: "ollama",
          args: ["pull", text(row.id).slice("model-open:".length)],
        }));
      const aside = (rows || []).some((row) => text(row.id) === "model-files")
        ? [
            {
              cmd: process.execPath,
              args: [
                "-e",
                "const p = require(process.argv[1]); for (const b of p.brokenModelFiles(process.argv[2])) p.moveBadAside(b.file)",
                script(ctx, "doctor-probes.cjs"),
                path.join(ctx.root || "", "models"),
              ],
            },
          ]
        : [];
      return [...aside, ...pulls, node(ctx, "setup-python.cjs", "--phase", phases.join(","))];
    },
    rungs: (ctx, rows) => {
      const steps = CATALOGUE_BY_ID.models.steps(ctx, rows);
      const phases = chatPhasesOf(rows).join(",");
      return [
        { label: `setup-python.cjs --phase ${phases}`, steps },
        {
          label: "the same through the opt-in Hugging Face mirror (FRIDAY_HF_MIRROR=1)",
          steps,
          // The same phase again: worth it after a failure, and only for what comes from Hugging Face (an Ollama model does not).
          repeat: true,
          hfOnly: true,
          env: { FRIDAY_HF_MIRROR: "1" },
        },
        {
          label:
            "every file re-verified (--force), fast-transfer off, a 20 s wait between source passes",
          steps: [node(ctx, "setup-python.cjs", "--phase", phases, "--force")],
          repeat: true,
          // huggingface_hub 1.x ignores HF_HUB_ENABLE_HF_TRANSFER; its Xet transfer is the fast path that is switched off.
          env: {
            FRIDAY_FORCE: "1",
            HF_XET_HIGH_PERFORMANCE: "0",
            FRIDAY_RETRY_PAUSE_MS: "20000",
          },
        },
      ];
    },
  }),
  entry({
    id: "voice",
    order: 13,
    title: "Voice runtimes, packs and models",
    phase: "voice-packs",
    timeoutMs: 60 * MIN,
    needsNetwork: true,
    usesPip: true,
    stamps: ["voice-runtimes", "voice-packs", "voice-models"],
    firstLabel: "setup-python.cjs voice phases, then the opt-in mirror when Hugging Face is down",
    matches: (row) => ["voice-runtimes", "voice-packs", "voice-models"].includes(phaseOf(row)),
    command: (ctx, rows) =>
      node(
        ctx,
        "setup-python.cjs",
        "--phase",
        phasesOf(rows, ["voice-runtimes", "voice-packs", "voice-models"]).join(","),
      ),
    rungs: (ctx, rows) => [
      {
        label: "setup-python.cjs voice phases, then the opt-in mirror when Hugging Face is down",
        run: CATALOGUE_BY_ID.voice.run,
      },
      {
        label:
          "every voice file re-verified (--force), fast-transfer off, the opt-in mirror when Hugging Face is down",
        repeat: true,
        run: async (c, r, deps, limit) => {
          const down = typeof c.hfDown === "function" ? await c.hfDown() : c.hfDown;
          return runSteps(
            deps,
            c,
            [
              node(
                c,
                "setup-python.cjs",
                "--phase",
                phasesOf(r, ["voice-runtimes", "voice-packs", "voice-models"]).join(","),
                "--force",
              ),
            ],
            limit,
            {
              FRIDAY_FORCE: "1",
              HF_XET_HIGH_PERFORMANCE: "0",
              ...(down === true ? { FRIDAY_HF_MIRROR: "1" } : {}),
            },
          );
        },
      },
    ],
    // One retry with the opt-in Hugging Face mirror, only when huggingface.co does not answer (as the doctor did).
    run: async (ctx, rows, deps, limit) => {
      const steps = CATALOGUE_BY_ID.voice.steps(ctx, rows);
      const first = await runSteps(deps, ctx, steps, limit);
      if (first.ok || first.interrupted || first.timedOut) return first;
      if (text(ctx.env && ctx.env.FRIDAY_HF_MIRROR) === "1") return first;
      const down = typeof ctx.hfDown === "function" ? await ctx.hfDown() : ctx.hfDown;
      if (down !== true) return first;
      deps.log(
        `${PREFIX} huggingface.co does not answer now: trying the opt-in mirror once (FRIDAY_HF_MIRROR=1)`,
      );
      const again = await runSteps(
        deps,
        ctx,
        steps.map((step) => ({ ...step, env: { ...(step.env || {}), FRIDAY_HF_MIRROR: "1" } })),
        limit,
      );
      return again.ok ? again : first;
    },
  }),
  entry({
    id: "exe-packs",
    order: 14,
    title: "Packs that ship inside the EXE",
    phase: "exe-packs",
    timeoutMs: 10 * MIN,
    needsNetwork: true,
    stamps: ["exe-packs"],
    rowsOnlyWhenBroken: true,
    matches: (row) => phaseOf(row) === "exe-packs",
    command: (ctx) => node(ctx, "stage-toolchain.cjs"),
    firstLabel: "stage-toolchain.cjs",
    // Every pack already walks its official sources in order (scripts/stage-toolchain.cjs); a later way repeats the whole
    // walk with every pin re-verified and a long wait first (a rate limit lifts), then again through the opt-in mirror.
    rungs: (ctx) => [
      { label: "stage-toolchain.cjs", steps: [node(ctx, "stage-toolchain.cjs")] },
      {
        label:
          "stage-toolchain.cjs again, every pin re-verified, a 30 s wait between source passes",
        steps: [node(ctx, "stage-toolchain.cjs")],
        env: { FRIDAY_FORCE: "1", FRIDAY_RETRY_PAUSE_MS: "30000" },
      },
      {
        label: "stage-toolchain.cjs through the opt-in Hugging Face and PyPI mirrors",
        steps: [node(ctx, "stage-toolchain.cjs")],
        env: { FRIDAY_FORCE: "1", FRIDAY_HF_MIRROR: "1", FRIDAY_RETRY_PAUSE_MS: "30000" },
      },
    ],
  }),
  entry({
    id: "toolkit",
    order: 15,
    title: "Agent toolkit",
    phase: "toolkit",
    timeoutMs: 10 * MIN,
    needsNetwork: true,
    platforms: ["win32"],
    stamps: ["agent-tools"],
    matches: (row) => phaseOf(row) === "toolkit",
    command: (ctx) => node(ctx, "prefetch-toolkit.cjs"),
    firstLabel: "prefetch-toolkit.cjs",
    // Both ways name the open rows (FRIDAY_PREFETCH_TOOLKIT_ONLY): Doctor repairs what its table lists, it does not ask the
    // version of every other tool. The second way ignores every stamp and the earlier answers and goes to winget and the
    // official installer only: no version question, no new lookup of the sources the first way already asked.
    needsGitHub: true,
    rungs: (ctx, rows) => {
      const only = toolkitScope(rows);
      return [
        {
          label: "prefetch-toolkit.cjs",
          steps: [node(ctx, "prefetch-toolkit.cjs")],
          ...(only ? { env: { FRIDAY_PREFETCH_TOOLKIT_ONLY: only } } : {}),
        },
        {
          label:
            "prefetch-toolkit.cjs again with a fresh PATH, no stamp reused, winget and the official installer only (no version check)",
          steps: [node(ctx, "prefetch-toolkit.cjs")],
          // UPDATE=0 and NO_RERESOLVE=1: no GitHub question is asked; the installs go through winget and the vendor installer.
          needsGitHub: false,
          env: {
            ...(only ? { FRIDAY_PREFETCH_TOOLKIT_ONLY: only } : {}),
            FRIDAY_FORCE: "1",
            FRIDAY_PREFETCH_TOOLKIT_UPDATE: "0",
            FRIDAY_PREFETCH_TOOLKIT_NO_RERESOLVE: "1",
          },
        },
      ];
    },
  }),
  entry({
    id: "runners",
    order: 16,
    title: "Local runners (llama.cpp, Ollama)",
    phase: "runners",
    // Above the updater's own limits (per runner: 15 min update, 10 min installer, 10 min restore, 15 min repair), the same
    // backstop as the Doctor step: a kill in the middle of a restore would leave the runner half swapped.
    timeoutMs: 120 * MIN,
    needsNetwork: true,
    matches: (row) => phaseOf(row) === "runners",
    command: (ctx) => node(ctx, "runners-status.cjs", "--update"),
    rungs: (ctx) => [
      {
        label: "runners-status.cjs --update",
        steps: [node(ctx, "runners-status.cjs", "--update")],
      },
      {
        label: "setup-python.cjs --phase engines (the engine installer itself)",
        steps: [node(ctx, "setup-python.cjs", "--phase", "engines")],
      },
    ],
  }),
  entry({
    id: "init-runtime",
    order: 17,
    title: "Runtime folders and database",
    phase: "init-runtime",
    timeoutMs: 10 * MIN,
    matches: (row) => phaseOf(row) === "init-runtime",
    command: (ctx) => node(ctx, "init-runtime.cjs"),
    // The folders and the database need the isolated Python: the second way makes sure it is there first.
    rungs: (ctx) => [
      { label: "init-runtime.cjs", steps: [node(ctx, "init-runtime.cjs")] },
      {
        label: "setup-python.cjs --phase runtimes, then init-runtime.cjs",
        steps: [
          node(ctx, "setup-python.cjs", "--phase", "runtimes"),
          node(ctx, "init-runtime.cjs"),
        ],
      },
    ],
  }),
  entry({
    id: "registry",
    order: 18,
    title: "Component registry (last)",
    phase: "registry",
    timeoutMs: 10 * MIN,
    matches: (row) => phaseOf(row) === "registry",
    command: (ctx) => node(ctx, "env-registry.cjs", "repair"),
    rungs: (ctx) => [
      { label: "env-registry.cjs repair", steps: [node(ctx, "env-registry.cjs", "repair")] },
      {
        label: "env-registry.cjs repair --with-renderer (the renderer entries too)",
        steps: [node(ctx, "env-registry.cjs", "repair", "--with-renderer")],
      },
    ],
  }),
  entry({
    id: "training",
    order: 19,
    title: "Training kit (fine-tuning environments)",
    phase: "training",
    timeoutMs: 60 * MIN,
    needsNetwork: true,
    platforms: ["win32"],
    stamps: [],
    matches: (row) => phaseOf(row) === "training",
    command: (ctx) => node(ctx, "setup-training.cjs", "--root", ctx.root),
    rungs: (ctx) => [
      { label: "setup-training.cjs", steps: [node(ctx, "setup-training.cjs", "--root", ctx.root)] },
      {
        label: "setup-training.cjs again, no cache, every pin re-verified, a 30 s wait",
        steps: [node(ctx, "setup-training.cjs", "--root", ctx.root)],
        env: { FRIDAY_FORCE: "1", PIP_NO_CACHE_DIR: "1", FRIDAY_RETRY_PAUSE_MS: "30000" },
      },
    ],
  }),
]);

const CATALOGUE_BY_ID = Object.freeze(Object.fromEntries(CATALOGUE.map((e) => [e.id, e])));

/* ---------------------------------------------------------------------------------------------------- ledger */

function ledgerFile(root) {
  const base = root || defaultRoot();
  return base ? path.join(base, "runtime", LEDGER_FILE) : "";
}

/** The ledger of the last run, or null (missing, damaged or of another shape). Never throws. */
function readLedger({ root } = {}) {
  try {
    const file = ledgerFile(root);
    if (!file) return null;
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    const ok =
      parsed &&
      typeof parsed === "object" &&
      parsed.schema === 1 &&
      typeof parsed.runId === "string" &&
      parsed.actions &&
      typeof parsed.actions === "object" &&
      Array.isArray(parsed.rows);
    return ok ? parsed : null;
  } catch {
    return null;
  }
}

/** Writes the ledger through a temporary file and a rename, so a reader never sees half of it. True when written. */
function writeLedger(ledger, { root } = {}) {
  const file = ledgerFile(root);
  if (!file || !ledger) return false;
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(tmp, `${JSON.stringify(ledger, null, 2)}\n`);
    fs.renameSync(tmp, file);
    return true;
  } catch {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      /* nothing to clean */
    }
    return false;
  }
}

/** True when this run already attempted the entry (a skip is not an attempt: its cause can change). */
function alreadyRan(entryId, ledger, runId) {
  return !!(
    ledger &&
    ledger.runId === runId &&
    ledger.actions &&
    ledger.actions[entryId] &&
    ledger.actions[entryId].attempted === true
  );
}

/** How many rows that block the build are still broken. */
function blockersLeft(ledger) {
  const rows = ledger && Array.isArray(ledger.rows) ? ledger.rows : [];
  return rows.filter((row) => row.state === "STILL BROKEN" && row.blocker === true).length;
}

/* -------------------------------------------------------------------------------------------------- planning */

/** The broken rows grouped by the first entry that matches them, in catalogue order; unmatched rows last (entry null). */
function planFixes(rows, ctx = {}) {
  void ctx;
  const groups = new Map();
  const unmatched = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!isBroken(row)) continue;
    const found = CATALOGUE.find((candidate) => candidate.matches(row));
    if (!found) {
      unmatched.push(row);
      continue;
    }
    if (!groups.has(found.id)) groups.set(found.id, []);
    groups.get(found.id).push(row);
  }
  const plan = CATALOGUE.filter((candidate) => groups.has(candidate.id)).map((candidate) => ({
    entry: candidate,
    rows: groups.get(candidate.id),
  }));
  if (unmatched.length) plan.push({ entry: null, rows: unmatched });
  return plan;
}

/* ------------------------------------------------------------------------------------------- default deps */

/** `cmd` as a full path: a bare program name is looked up on PATH (`.exe`), "" when it is not there. */
function resolveOnPath(cmd, env) {
  if (/[\\/]/.test(cmd)) return cmd;
  const name = /\.(exe|com|cmd|bat)$/i.test(cmd) ? cmd : `${cmd}.exe`;
  for (const dir of String(env.PATH || env.Path || "").split(";")) {
    if (!dir) continue;
    const candidate = path.win32.join(dir.replace(/^"|"$/g, ""), name);
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch {
      /* the next folder */
    }
  }
  return "";
}

/**
 * A server that outlives Doctor (ollama serve) starts through a hidden cmd.exe on Windows (electron/hidden-process.cjs): a
 * detached start has no console, so the server's own children (GPU discovery) would each flash a window. Resolves the
 * result of the hand-over, or `null` when that form cannot carry this command (a name not on PATH, a path cmd.exe could read
 * as syntax) or did not work: the caller then keeps the plain detached start.
 */
function startHidden(cmd, args, opts) {
  let plan = null;
  try {
    const env = { ...process.env, ...(opts.env || {}) };
    const exe = resolveOnPath(cmd, env);
    if (!exe) return Promise.resolve(null);
    if (opts.logFile) fs.mkdirSync(path.dirname(opts.logFile), { recursive: true });
    plan = require("./electron-module.cjs")
      .load("hidden-process.cjs")
      .servicePlan(exe, args, {
        env,
        cwd: opts.cwd,
        priority: "belownormal",
        ...(opts.logFile ? { logFile: opts.logFile } : {}),
      });
  } catch {
    plan = null;
  }
  if (!plan) return Promise.resolve(null);
  return new Promise((resolve) => {
    let done = false;
    let timer = null;
    let child = null;
    const finish = (result) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      try {
        if (child) child.unref();
      } catch {
        /* a gone child has nothing to release */
      }
      resolve(result);
    };
    try {
      child = childProcess.spawn(plan.command, plan.args, plan.options);
    } catch {
      finish(null);
      return;
    }
    child.once("error", () => finish(null));
    child.once("exit", (code) =>
      finish(code === 0 ? { status: 0, signal: null, stderrTail: "", hidden: true } : null),
    );
    timer = setTimeout(() => finish(null), 3000);
    if (timer.unref) timer.unref();
  });
}

/** Runs a command with a time limit; stderr is shown as it comes and its tail is kept. Never throws. */
async function defaultSpawn(cmd, args, opts = {}) {
  if (opts.detached === true && process.platform === "win32") {
    const hidden = await startHidden(cmd, args, opts);
    if (hidden) return hidden;
  }
  return spawnPlain(cmd, args, opts);
}

function spawnPlain(cmd, args, opts) {
  return new Promise((resolve) => {
    const detached = opts.detached === true;
    let child;
    // A detached server keeps its output in a log file (its cause of failure), not nowhere.
    let logFd = null;
    if (detached && opts.logFile) {
      try {
        fs.mkdirSync(path.dirname(opts.logFile), { recursive: true });
        logFd = fs.openSync(opts.logFile, "a");
      } catch {
        logFd = null;
      }
    }
    try {
      child = childProcess.spawn(cmd, args, {
        cwd: opts.cwd,
        env: { ...process.env, ...(opts.env || {}) },
        stdio: detached
          ? logFd === null
            ? "ignore"
            : ["ignore", logFd, logFd]
          : ["inherit", "inherit", "pipe"],
        detached,
        windowsHide: detached,
      });
    } catch (error) {
      resolve({
        status: 1,
        signal: null,
        stderrTail: String(error && error.message),
        error,
        notFound: error && error.code === "ENOENT",
      });
      return;
    }
    let tail = "";
    let timedOut = false;
    let done = false;
    let timer = null;
    const finish = (result) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      if (logFd !== null) {
        try {
          fs.closeSync(logFd);
        } catch {
          /* closed */
        }
      }
      resolve(result);
    };
    if (child.stderr) {
      child.stderr.on("data", (chunk) => {
        process.stderr.write(chunk);
        // The first 1 KB (where a crash names its cause) and the last 3 KB (where a failure ends) are kept.
        tail += chunk.toString("utf8");
        if (tail.length > 8192) tail = `${tail.slice(0, 1024)}\n...\n${tail.slice(-3072)}`;
      });
    }
    child.on("error", (error) =>
      finish({
        status: 1,
        signal: null,
        stderrTail: String(error && error.message),
        error,
        notFound: error && error.code === "ENOENT",
      }),
    );
    if (detached) {
      child.on("spawn", () => {
        child.unref();
        finish({ status: 0, signal: null, stderrTail: "" });
      });
      return;
    }
    if (opts.timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        if (process.platform === "win32" && child.pid) {
          childProcess.spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
            windowsHide: true,
          });
        } else {
          child.kill("SIGTERM");
        }
      }, opts.timeoutMs);
    }
    child.on("close", (status, signal) =>
      finish({
        status: signal === "SIGINT" ? 130 : status,
        signal: signal || null,
        stderrTail: tail,
        ...(timedOut ? { timedOut: true } : {}),
      }),
    );
  });
}

/** True as soon as `host:port` accepts a connection, false when `timeoutMs` pass first. */
function defaultPoll({ host, port, timeoutMs }) {
  const until = Date.now() + timeoutMs;
  const tryOnce = () =>
    new Promise((resolve) => {
      const socket = net.connect({ host, port, timeout: 1500 });
      const end = (ok) => {
        socket.destroy();
        resolve(ok);
      };
      socket.once("connect", () => end(true));
      socket.once("timeout", () => end(false));
      socket.once("error", () => end(false));
    });
  const loop = async () => {
    for (;;) {
      if (await tryOnce()) return true;
      if (Date.now() >= until) return false;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  };
  return loop();
}

/**
 * The rows of `check-environment.cjs --json` (only `ids` when given). A check that crashes or prints no rows THROWS with its
 * first error line: the caller says "the re-check crashed: <cause>", never a bare "could not re-check".
 */
function defaultProbe(ctx) {
  const rowsOf = (out) => {
    const parsed = JSON.parse(out);
    if (!parsed || !Array.isArray(parsed.rows)) throw new Error("it printed no rows");
    return parsed.rows;
  };
  return async (ids) => {
    let rows;
    try {
      const out = childProcess.execFileSync(
        process.execPath,
        [path.join(ctx.repo, "scripts", "check-environment.cjs"), "--json"],
        {
          cwd: ctx.repo,
          encoding: "utf8",
          maxBuffer: 64 * 1024 * 1024,
          timeout: 10 * MIN,
          env: {
            ...process.env,
            ...(ctx.env || {}),
            ...(ctx.pathEnv || {}),
            FRIDAY_RUN_ID: ctx.runId,
          },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      rows = rowsOf(out);
    } catch (error) {
      // A check that exits non-zero but printed its rows still answered.
      try {
        rows = rowsOf(String((error && error.stdout) || ""));
      } catch {
        const cause =
          firstCause(error && error.stderr) ||
          firstCause(error && error.message) ||
          "it gave no answer";
        throw new Error(cause, { cause: error });
      }
    }
    return Array.isArray(ids) && ids.length ? rows.filter((row) => ids.includes(row.id)) : rows;
  };
}

const NOTICE_KIND = Object.freeze({
  toolchain: "tool",
  toolkit: "tool",
  training: "tool",
  "ollama-models": "model",
  "local-models": "model",
  "voice-runtimes": "voice",
  "voice-packs": "voice",
  "voice-models": "voice",
  "exe-packs": "pack",
  runtimes: "package",
  "gpu-libs": "package",
  engines: "runtime",
  service: "runtime",
});

function defaultRecordNotice(item, { root } = {}) {
  const notices = require("./setup-notices.cjs");
  return notices.recordNotice(item, { ...(root ? { root } : {}), print: false });
}

function defaultClearNotice(id, { root } = {}) {
  return require("./setup-notices.cjs").clearNotice(id, { ...(root ? { root } : {}) });
}

function defaultClearStamp(name, { root } = {}) {
  return require("./verified-stamp.cjs").clear(name, { ...(root ? { root } : {}) });
}

function defaultHfDown(env) {
  return () => {
    try {
      const probes = require("./doctor-probes.cjs");
      return probes.huggingFaceDown(probes.reachSync([probes.HUGGING_FACE], { env })) === true;
    } catch {
      return false;
    }
  };
}

/** The notice ids a setup step records for an environment row (the row id and the notice id are not always the same word). */
const ROW_NOTICE_IDS = Object.freeze({
  "onnx-runtime": ["package:onnxruntime-gpu"],
});

function defaultReadNotices(root) {
  try {
    return require("./setup-notices.cjs").readNotices(root);
  } catch {
    return [];
  }
}

/** When this run began (scripts/run-state.cjs), in ms; 0 when it is not known. */
function defaultRunStartedAt(ctx) {
  try {
    const state = require("./run-state.cjs").read({ root: ctx.root });
    const at = state && state.runId === ctx.runId ? Date.parse(state.startedAt) : 0;
    return Number.isFinite(at) ? at : 0;
  } catch {
    return 0;
  }
}

function readPipStop(root) {
  try {
    return require("./setup-notices.cjs")
      .readNotices(root)
      .some((n) => n.id === "package:pip-timeout");
  } catch {
    return false;
  }
}

function defaultRefreshPath(ctx) {
  if (ctx.platform !== "win32") return false;
  try {
    return require("./win-path.cjs").refreshWindowsPath(process.env) === true;
  } catch {
    return false;
  }
}

function normalizeCtx(input = {}) {
  const env = input.env || process.env;
  const root = input.root || defaultRoot();
  const wanted = Number(input.maxMinutes ?? env.FRIDAY_DOCTOR_MAX_MINUTES);
  return {
    ...input,
    env,
    root,
    repo: input.repo || REPO,
    platform: input.platform || process.platform,
    mode: input.mode === "once" ? "once" : "full",
    runId: text(input.runId) || text(env.FRIDAY_RUN_ID) || `doctor-${process.pid}-${Date.now()}`,
    offline: input.offline === undefined ? text(env.FRIDAY_OFFLINE) === "1" : !!input.offline,
    ...(input.offline === undefined && text(env.FRIDAY_OFFLINE) === "1"
      ? { offlineBy: "switch" }
      : {}),
    strict: !!input.strict,
    maxMinutes: wanted > 0 ? wanted : DEFAULT_MAX_MINUTES,
    pipStopOpen: input.pipStopOpen === undefined ? readPipStop(root) : !!input.pipStopOpen,
    // A lock error (a scan holds a file for a moment) is tried once more after this wait; 0 under the test runner.
    lockRetryMs:
      input.lockRetryMs !== undefined
        ? Number(input.lockRetryMs) || 0
        : process.env.VITEST
          ? 0
          : LOCK_RETRY_MS,
  };
}

function normalizeDeps(input = {}, ctx) {
  return {
    probe: input.probe || defaultProbe(ctx),
    spawn: input.spawn || defaultSpawn,
    now: input.now || Date.now,
    readLedger: input.readLedger || readLedger,
    writeLedger: input.writeLedger || writeLedger,
    log: input.log || ((line) => console.log(line)),
    recordNotice: input.recordNotice || defaultRecordNotice,
    clearNotice: input.clearNotice || defaultClearNotice,
    clearStamp: input.clearStamp || defaultClearStamp,
    poll: input.poll || defaultPoll,
    isInterrupted: input.isInterrupted || (() => false),
    readNotices: input.readNotices || ((root) => defaultReadNotices(root)),
    runStartedAt: input.runStartedAt || (() => defaultRunStartedAt(ctx)),
    // Re-reads the Windows PATH after an attempt (a tool an installer just added is on it now); true when it changed.
    refreshPath: input.refreshPath || (() => defaultRefreshPath(ctx)),
    sleep: input.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
    scanLeftovers:
      input.scanLeftovers || ((root) => require("./doctor-probes.cjs").scanLeftovers(root)),
    cleanLeftovers:
      input.cleanLeftovers || ((scan) => require("./doctor-probes.cjs").cleanLeftovers(scan)),
    // Does GitHub answer? Asked after a failed way of an entry that goes to GitHub (never under the test runner).
    probeHosts:
      input.probeHosts ||
      (process.env.VITEST ? null : (hosts) => require("./doctor-probes.cjs").probeHosts(hosts)),
    ...(input.portHolder ? { portHolder: input.portHolder } : {}),
  };
}

/* ------------------------------------------------------------------------------------------------ running */

/**
 * What a failed command's last words say about the cause. Kinds: `uac` (a declined prompt), `busy` (a running FRIDAY holds a
 * file), `sync` (OneDrive, Dropbox or Google Drive holds it), `cfa` (Controlled folder access refused the write), `av` (a lock
 * that may be a scan: tried once more after a wait, then the scanner exclusion), `elevated` (a folder that an administrator
 * run owns: Program Files, ProgramData, Windows) and `perm` (a plain permission error: the ladder goes on).
 */
function failureKind(message) {
  const line = text(message);
  if (
    /canceled by the user|cancelled by the user|operation was cancel|elevation|\buac\b|requires administrator/i.test(
      line,
    )
  )
    return "uac";
  const locked = /EBUSY|EPERM|EACCES|being used by another process|access is denied/i.test(line);
  // A file held by a running FRIDAY (or its unpacked build) is cured by closing FRIDAY, not by a scanner exclusion.
  if (locked && /win-unpacked|FRIDAY\.exe/i.test(line)) return "busy";
  if (locked && /OneDrive|Dropbox|Google ?Drive/i.test(line)) return "sync";
  if (/controlled folder access|ransomware protection/i.test(line)) return "cfa";
  if (/EBUSY|being used by another process|access is denied|quarantin|virus/i.test(line))
    return "av";
  // A plain permission error (a read-only or admin-owned folder) is not a scan: the ladder goes on with the next way.
  if (/EPERM|EACCES/i.test(line))
    return /Program Files|ProgramData|[\\/]Windows[\\/]|run as administrator/i.test(line)
      ? "elevated"
      : "perm";
  return "";
}

/** The most the runner update rung of the engines entry may take: above the updater's own limits for one runner. */
const RUNNER_RUNG_MS = 45 * MIN;

/**
 * The limit of the runner update rung: the larger of the entry's own limit and RUNNER_RUNG_MS, but never more than the
 * time Doctor has left in all (`limit.leftMs`, when the engine knows it).
 */
function runnerRungMs(limit) {
  const own = Number(limit && limit.timeoutMs) || 0;
  const left = Number(limit && limit.leftMs);
  const wanted = Math.max(own, RUNNER_RUNG_MS);
  return Number.isFinite(left) && left > 0 ? Math.max(own, Math.min(wanted, left)) : wanted;
}

/** Runs the commands one after the other under `limit.timeoutMs` in all; stops at the first failure. */
async function runSteps(deps, ctx, steps, limit, extraEnv = {}) {
  const started = deps.now();
  for (const step of steps) {
    const left = Math.max(MIN, limit.timeoutMs - (deps.now() - started));
    const result = await deps.spawn(step.cmd, step.args, {
      cwd: ctx.repo,
      env: {
        ...(ctx.env || {}),
        ...(ctx.pathEnv || {}),
        FRIDAY_RUN_ID: ctx.runId,
        // The moment this step must be over, a minute before its limit: a child that knows it can stop starting new work,
        // say what waits for the next run, and exit instead of being killed in the middle of an installer.
        FRIDAY_STEP_DEADLINE_MS: String(started + limit.timeoutMs - MIN),
        ...extraEnv,
        ...(step.env || {}),
      },
      timeoutMs: left,
      stdio: "inherit",
    });
    const r = result || { status: 1 };
    if (isCtrlC(r)) return { ok: false, interrupted: true, reason: "interrupted" };
    if (r.timedOut === true || r.status === 124) {
      return { ok: false, timedOut: true, reason: `stopped after ${Math.round(left / MIN)} min` };
    }
    if (r.status !== 0) {
      const reason =
        firstCause(r.stderrTail) ||
        `exit code ${r.status === null || r.status === undefined ? "none" : r.status}`;
      // A step that says "nothing here can settle this" (its stopStatus): the ladder does not go on with another way.
      if (step.stopStatus !== undefined && r.status === step.stopStatus)
        return { ok: false, reason, kind: "cannot" };
      return { ok: false, reason, kind: failureKind(reason) };
    }
  }
  return { ok: true, reason: "" };
}

/**
 * The one line Doctor prints after the ways of an entry, so a log never ends on a bare `fixing:` line. Console words only:
 * ok (everything repaired), notice (some of it waits and the build can go on), still broken (a required item is open).
 */
function resultLine(def, states, open, ways) {
  const done = states.filter((item) => item.state === "FIXED").length;
  const waiting = open.length;
  const tried = ways > 0 ? ` (${ways === 1 ? "1 way" : `${ways} ways`} tried)` : "";
  if (!waiting) return `${PREFIX} ${def.title}: ok - ${done} repaired${tried}`;
  const first = open[0] || {};
  const why = text(first.why).slice(0, 160);
  const blocking = open.some((item) => item.blocker === true);
  if (!blocking && states.length > 1)
    return `${PREFIX} ${def.title}: notice - ${done} of ${states.length} repaired; ${waiting} ${waiting === 1 ? "waits" : "wait"}: ${why}${tried}`;
  return `${PREFIX} ${def.title}: ${blocking ? "still broken" : "notice"} - ${why}${tried}`;
}

/** What a FIXED row says happened: `v1 -> v2`, `installed v2`, or `repaired`. */
function fixedWhat(before, after) {
  const clean = (value) =>
    /^(missing|not installed|none|-)$/i.test(text(value)) ? "" : text(value);
  const b = clean(before);
  const a = clean(after);
  if (b && a && b !== a) return `${b} -> ${a}`;
  if (a && !b) return `installed ${a}`;
  return b ? "repaired" : "installed";
}

/** True for a model or voice row: a wanted download that FRIDAY can also fetch later from Install Manager / Models. */
const isModelOrVoice = (row) => ["model", "voice"].includes(NOTICE_KIND[phaseOf(row)]);

/**
 * What was found and what is wanted, as one phrase. A model or voice row reads `<found>; <want>` (its want is a phrase:
 * "missing; npm run setup downloads it, so ..."); any other row keeps `found X, want Y`.
 */
function foundWant(found, want, row) {
  const f = text(found);
  const w = text(want);
  // Only a want that already reads as a phrase ("npm run setup downloads it, so ...") joins with a semicolon; a plain
  // want of a model row ("every layer of the model on disk") keeps `found X, want Y`, as check-environment records it.
  if (
    isModelOrVoice(row) &&
    (NOTICE_KIND[phaseOf(row)] === "voice" || /^npm run setup downloads it\b/i.test(w))
  )
    return [f, w].filter(Boolean).join("; ");
  return [f && `found ${f}`, w && `want ${w}`].filter(Boolean).join(", ");
}

/** The exact next action of a row: its own fix, unless that is the circular one, else the entry's command. */
function nextOf(def, ctx, rows, row) {
  const own = text(row && row.fix);
  if (own && !isBareDoctor(own)) return own;
  const line = def.next(ctx, rows);
  return isBareDoctor(line) || !line ? `see ${WHERE}` : line;
}

/** True when the item must be fine for the build and the app (scripts/setup-categories.cjs); false when it is a later install. */
function requiredRow(row) {
  try {
    return require("./setup-categories.cjs").blocksBuild({
      id: row.id,
      ...(Number.isInteger(row.setupStep) ? { stage: row.setupStep } : {}),
      ...(row.phase ? { phase: row.phase } : {}),
    });
  } catch {
    return false;
  }
}

/**
 * The real manual action of the rows whose failure stops the build (D01): the vendor page and the exact command, per phase.
 * A restart is named only after an installer asked for one (`ctx.restartPending === true`).
 */
const MANUAL_ACTIONS = Object.freeze({
  electron: (ctx) =>
    `install it by hand from its official page (https://github.com/electron/electron/releases), or run: npm install electron --force${restartWords(ctx)}, then start the build`,
  // The Python interpreter itself is a page; the packages of the venv and pip are a pip command, never a Python download.
  runtimes: (ctx, row) => {
    const venvPython = "runtime\\.venv\\Scripts\\python.exe";
    if (text(row && row.id) === "pip")
      return `repair pip with: ${venvPython} -m ensurepip --upgrade, then start the build`;
    if (text(row && row.group) === "python-packages")
      return `install the kernel packages with: ${venvPython} -m pip install -r kernel\\requirements.txt, then start the build`;
    // A broken FRIDAY venv is made again by setup:python, never by a python.org download.
    if (/\.venv/i.test(text(row && row.name)))
      return "delete runtime\\.venv and run: node scripts/setup-python.cjs, then start the build";
    return `install it by hand from its official page (https://www.python.org/downloads/windows/, tick Add python.exe to PATH)${restartWords(ctx)}, then start the build`;
  },
  // The CUDA libraries are pip wheels of the FRIDAY venv (the probe imports nvidia.cublas and nvidia.cudnn): the CUDA
  // toolkit page does not satisfy it.
  "gpu-libs": () =>
    "the libraries are pip wheels of the FRIDAY venv: run runtime\\.venv\\Scripts\\python.exe -m pip install --upgrade <the nvidia-* wheel names in the WHY, for example nvidia-cublas-cu12 nvidia-cudnn-cu12>, then start the build",
  engines: (ctx, row) => {
    const page = /^https?:\/\//i.test(text(row && row.url))
      ? text(row.url)
      : "https://ollama.com/download";
    return `start the engine, or reinstall it from its official page (${page})${restartWords(ctx)}, then start the build`;
  },
  "exe-packs": () =>
    "delete the pack named in the WHY from .cache\\toolchain and run: node scripts/stage-toolchain.cjs, then start the build",
  deps: () =>
    "install it by hand from its official page (https://registry.npmjs.org through npm): run npm ci --prefer-online in the FRIDAY folder (a company proxy: set npm config proxy), then start the build",
  toolchain: (ctx, row) => {
    const page = /^https?:\/\//i.test(text(row && row.url))
      ? text(row.url)
      : "https://learn.microsoft.com/windows/package-manager/winget/";
    return `install ${text(row && row.name) || "it"} by hand from its official page (${page}), or with winget install <id>${restartWords(ctx)}, then start the build`;
  },
});

function restartWords(ctx) {
  return ctx && ctx.restartPending === true ? ", restart Windows" : "";
}

function manualAction(row, ctx) {
  const make = MANUAL_ACTIONS[phaseOf(row)];
  return make ? make(ctx || {}, row) : "";
}

/**
 * What the owner can still do for an item Doctor ATTEMPTED: never a command of the ladder, never setup or Doctor again. The
 * row's own manual action when it has one (a vendor page, a restart, free disk), else the plain manual step for a required
 * item, else "finish it later in Install Manager / Models".
 */
function afterAttemptNext(def, ctx, rows, row, tried = []) {
  const ladder = new Set(
    [...tried, ...(def && def.rungs ? def.rungs(ctx, rows).map((rung) => rung.label) : [])].map(
      text,
    ),
  );
  const shown = (def ? def.steps(ctx, rows) : []).map((step) => display(step, ctx.repo || REPO));
  const own = text(row && row.fix);
  if (own && !isCircular(own) && !ladder.has(own) && !shown.includes(own)) return own;
  // An entry that starts a program of its own (the Ollama service) names the manual way to start it.
  if (def && (def.run || def.startsProgram) && def.ownsNext) {
    const manual = text(def.next(ctx, rows));
    if (manual && !isCircular(manual)) return manual;
  }
  const advice = text(row && row.advice);
  if (advice && !isCircular(advice)) return advice;
  if (!requiredRow(row)) return `finish it later in ${WHERE}`;
  const manual = manualAction(row, ctx);
  if (manual) return manual;
  const page = /^https?:\/\//i.test(text(row && row.url)) ? text(row.url) : "";
  // "restart Windows" only on Windows, and not once the probe said no restart is waiting (ctx.restartPending === false).
  const restart =
    (ctx && ctx.platform ? ctx.platform : process.platform) === "win32" &&
    !(ctx && ctx.restartPending === false);
  return (
    `install it by hand from its official page (${page || "the source is named in the WHY"})` +
    `${restart ? ", restart Windows" : ""}, then start the build`
  );
}

function interrupted(ledger) {
  const error = new Error("interrupted by Ctrl+C");
  error.code = "SIGINT";
  error.exitCode = 130;
  error.ledger = ledger;
  return error;
}

/**
 * Repairs the broken rows, once per entry per run id, and returns the ledger (also written to disk).
 * `rows`: EnvRow[] from check-environment --json (null: probed here). Rejects with `exitCode: 130` on Ctrl+C after
 * writing the ledger, so the doctor can exit 130 with the attempt on record.
 */
/** The hosts every ladder ends up at; when all of them are down the PC has no connection. */
const REACH_HOSTS = Object.freeze([
  "github.com",
  "pypi.org",
  "registry.npmjs.org",
  "huggingface.co",
]);

/** The hosts every GitHub-bound way of an entry depends on, and what Doctor says when they do not answer. */
const GITHUB_HOSTS = Object.freeze(["github.com", "api.github.com"]);
const NET_REASON = "no answer from github.com; run npm run doctor again online";

/** True when a reason is a network failure (DNS, timeout, reset, refused, TLS), by the one classifier the app uses. */
function isNetworkFailure(reason) {
  try {
    return require("../electron/net-cause.cjs").classifyNetworkError(text(reason)).network === true;
  } catch {
    return false;
  }
}

/** True only when every probed host is "down" (an unchecked host is never read as offline). */
function allHostsDown(reach, hosts = REACH_HOSTS) {
  return reachVerdict(reach, hosts).down;
}

/** `{ down, cause }`: every probed host is down, and the first reason a host gave ("ENOTFOUND", "timed out"), so the line can name it. */
function reachVerdict(reach, hosts = REACH_HOSTS) {
  if (typeof reach !== "function") return { down: false, cause: "" };
  try {
    const answer = reach([...hosts]) || {};
    const down = hosts.every((host) => answer[host] && answer[host].state === "down");
    const first = down ? hosts.map((host) => answer[host]).find((one) => text(one.error)) : null;
    return { down, cause: first ? text(first.error) : "" };
  } catch {
    return { down: false, cause: "" };
  }
}

/** True when a recorded notice is about this row (its id, its notice ids, or the same item under another kind prefix). */
function noticeIsAbout(notice, row) {
  const tail = (id) =>
    text(id)
      .toLowerCase()
      .replace(/^[a-z-]+:/, "");
  const id = text(notice && notice.id).toLowerCase();
  if (!id) return false;
  const own = text(row && row.id).toLowerCase();
  const names = new Set([
    own,
    tail(own),
    ...(ROW_NOTICE_IDS[row && row.id] || []).map((known) => known.toLowerCase()),
  ]);
  return names.has(id) || names.has(tail(id));
}

/**
 * A reason no retry changes: a refused redirect, a source that publishes no digest or signature, a build that does not
 * exist for this PC. A writer that knows marks its notice `permanent`; these words say the same for a writer that cannot
 * (the PowerShell toolchain). Read only on a notice that is about the row.
 */
const PERMANENT_REASON =
  /sent the request on to another project|no (?:published )?sha-?256|no digest (?:is |was )?published|no valid signature|no (?:wheel|build) for (?:python|this pc)/i;

/**
 * What a rung left behind for a row that is still open: the failures its children recorded about it while it ran (`since`),
 * split into a permanent one (no other way can change it) and any other (a dropped line, a timeout: another try can help).
 * Only a notice about the row counts: another item's failure is no reason to run this phase again.
 */
function rungEvidence(notices, row, since) {
  const mine = (notices || []).filter(
    (n) =>
      n &&
      n.owner !== true &&
      n.optional !== true &&
      n.intentional !== true &&
      n.state !== "skipped" &&
      Date.parse(n.at) >= since &&
      text(n.reason) &&
      noticeIsAbout(n, row),
  );
  const permanent = mine.find((n) => n.permanent === true || PERMANENT_REASON.test(text(n.reason)));
  return { permanent: permanent || null, failed: mine.length > 0 };
}

async function runFixes(rows, ctxInput, depsInput) {
  const ctx = normalizeCtx(ctxInput);
  const verdict = !ctx.offline && depsInput ? reachVerdict(depsInput.reach) : { down: false };
  if (verdict.down) {
    ctx.offline = true;
    ctx.offlineBy = "reach";
    ctx.offlineCause = verdict.cause;
    (depsInput.log || ((line) => console.log(line)))(
      `no connection: downloads wait, local repairs still run${verdict.cause ? ` (${verdict.cause})` : ""}`,
    );
  }
  const deps = normalizeDeps(depsInput, ctx);
  const started = deps.now();
  const maxMs = ctx.maxMinutes * MIN;
  const input = rows === null || rows === undefined ? await deps.probe() : rows;
  const broken = (Array.isArray(input) ? input : []).filter(isBroken);
  const run = { ...ctx, broken };

  const prior = deps.readLedger({ root: ctx.root });
  const ledger =
    prior && prior.runId === ctx.runId
      ? { ...prior, endedAt: null, actions: { ...prior.actions }, rows: [...prior.rows] }
      : {
          schema: 1,
          runId: ctx.runId,
          mode: ctx.mode,
          startedAt: isoOf(started),
          endedAt: null,
          actions: {},
          rows: [],
        };
  const save = () => deps.writeLedger(ledger, { root: ctx.root });

  const setRow = (row, state, why, next) => {
    const item = {
      id: row.id,
      name: text(row.name) || row.id,
      state,
      // A row the build or the app cannot work without stays a blocker while it is open: it is never a quiet NOTICE.
      blocker: rowBlocks(row) || (state === "STILL BROKEN" && requiredRow(row)),
      // The setup category of the row (`Step N of 11`): the closing table and list are grouped by it.
      ...(Number.isInteger(row.setupStep) ? { stage: row.setupStep } : {}),
      why,
      next,
    };
    const at = ledger.rows.findIndex((old) => old.id === row.id);
    if (at >= 0) ledger.rows[at] = item;
    else ledger.rows.push(item);
    // Every row that is not FIXED is told to the notice list with its exact next action, so the build lists it.
    if (state !== "FIXED") {
      try {
        deps.recordNotice(
          {
            id: (ROW_NOTICE_IDS[row.id] || [row.id])[0],
            kind: NOTICE_KIND[phaseOf(row)] || "other",
            label: item.name,
            reason: why,
            repair: next,
            owner: state === "NEEDS YOU",
            state: { "STILL BROKEN": "failed", "NEEDS YOU": "needs-you", SKIPPED: "skipped" }[
              state
            ],
            ...(Number.isInteger(row.setupStep) ? { stage: row.setupStep } : {}),
          },
          { root: ctx.root },
        );
      } catch {
        /* a notice that cannot be written never stops a repair */
      }
    }
    return item;
  };

  const record = (def, patch) => {
    const kept = ledger.actions[def.id] && ledger.actions[def.id].attempts;
    ledger.actions[def.id] = {
      attempted: false,
      ...(Array.isArray(kept) ? { attempts: kept } : {}),
      at: isoOf(deps.now()),
      ms: 0,
      why: "",
      next: "",
      rows: [],
      ...patch,
    };
  };

  // A row that waits on the owner: NEEDS YOU, or STILL BROKEN when the build cannot go on without it.
  const ownerState = (row) => (rowBlocks(row) ? "STILL BROKEN" : "NEEDS YOU");

  for (const group of planFixes(broken, run)) {
    // Ctrl+C between two repairs: nothing else starts, the attempt so far stays on record.
    if (deps.isInterrupted()) {
      ledger.endedAt = isoOf(deps.now());
      save();
      throw interrupted(ledger);
    }
    const def = group.entry;
    if (!def) {
      for (const row of group.rows) {
        setRow(
          row,
          "STILL BROKEN",
          "no automatic repair is known for this item",
          text(row.fix) && !isBareDoctor(row.fix) ? text(row.fix) : `see ${WHERE}`,
        );
      }
      continue;
    }

    // 1. What no program can finish.
    const runnable = [];
    const stuck = [];
    for (const row of group.rows) {
      const words = def.unfixable(run, [row]);
      if (words) {
        stuck.push(setRow(row, ownerState(row), words.why, words.next));
      } else runnable.push(row);
    }
    if (stuck.length) {
      record(def, {
        result: stuck.some((r) => r.state === "STILL BROKEN") ? "still-broken" : "needs-you",
        why: stuck.map((r) => r.why).join("; "),
        next: stuck.map((r) => r.next).join("; "),
        rows: stuck.map((r) => r.id),
      });
    }
    if (!runnable.length) {
      save();
      continue;
    }
    let ids = runnable.map((row) => row.id);

    const knownWhy = new Map();
    // The ways this entry has (a ladder), and how many an earlier caller of this run already used. A record without an
    // `attempts` list (an older ledger) counts as every way used.
    const rungs = def.rungs(run, runnable);
    const earlier = prior && prior.runId === ctx.runId ? prior.actions[def.id] : null;
    let startAt = 0;
    if (earlier && earlier.attempted === true)
      startAt = Array.isArray(earlier.attempts) ? earlier.attempts.length : rungs.length;
    const maxRungs = Number(ctx.maxRungs) > 0 ? Number(ctx.maxRungs) : rungs.length;

    // 2. Every way of this entry was used in this run: nothing runs again, the earlier outcome stands.
    if (startAt >= rungs.length) {
      for (const row of runnable) {
        const was = ledger.rows.find((old) => old.id === row.id);
        if (was && was.state !== "FIXED") setRow(row, was.state, was.why, was.next);
        else
          setRow(
            row,
            "STILL BROKEN",
            was
              ? "broke again after it was fixed in this run"
              : "already tried every way in this run",
            afterAttemptNext(
              def,
              run,
              runnable,
              row,
              (earlier.attempts || []).map((a) => a.label),
            ),
          );
      }
      continue;
    }

    // 2b. An item the setup (or an earlier step) of THIS run already failed to repair, with its reason on record: the first
    // way is the command setup ran, so the repair goes on with the next way; with no next way nothing repeats (R3).
    // `--force` repeats the first way too.
    if (!ctx.force && text(ctx.env && ctx.env.FRIDAY_FORCE) !== "1") {
      const begun = deps.runStartedAt();
      let notices = [];
      try {
        notices = begun > 0 ? deps.readNotices(ctx.root) : [];
      } catch {
        notices = [];
      }
      // A voice or model row is recorded as `voice:<row id>` or `model:<row id>`; only a notice marked permanent (a refused
      // redirect, a blocked host: no other way can change it) stops the repair of such a row, every other notice of it
      // leaves the ladder as it was.
      const failedHere = (row) => {
        const known = ROW_NOTICE_IDS[row.id] || [];
        const byKind = [row.id, `voice:${row.id}`, `model:${row.id}`];
        return notices.find(
          (n) =>
            (known.includes(n.id) || (n.permanent === true && byKind.includes(n.id))) &&
            n.owner !== true &&
            n.optional !== true &&
            n.intentional !== true &&
            Date.parse(n.at) >= begun &&
            text(n.reason),
        );
      };
      const same = runnable.filter((row) => failedHere(row));
      if (same.length) {
        // With a next way left, a row goes on to it; a row whose failure is permanent never does.
        const again =
          startAt === 0 && rungs.length > 1
            ? same.filter((row) => failedHere(row).permanent !== true)
            : [];
        const stop = same.filter((row) => !again.includes(row));
        if (again.length) {
          for (const row of again) knownWhy.set(row.id, text(failedHere(row).reason));
          deps.log(
            `${PREFIX} ${again.map((row) => row.name || row.id).join(", ")} already failed in this run with the first way; starting at the next way`,
          );
          startAt = 1;
        }
        if (stop.length) {
          for (const row of stop) {
            const was = failedHere(row);
            deps.log(
              `${PREFIX} not repeating: ${row.name || row.id} already failed in this run (${text(was.reason)}); no other way is left`,
            );
            setRow(
              row,
              "STILL BROKEN",
              text(was.reason),
              afterAttemptNext(def, run, runnable, row),
            );
          }
          record(def, {
            result: "still-broken",
            why: "the same item failed earlier in this run",
            next: afterAttemptNext(def, run, runnable, stop[0]),
            rows: stop.map((row) => row.id),
          });
          save();
          runnable.splice(0, runnable.length, ...runnable.filter((row) => !stop.includes(row)));
          ids = runnable.map((row) => row.id);
          if (!runnable.length) continue;
        }
      }
    }

    // 3. Waits: wrong platform, pip's stop, a low disk, no network, the doctor's time limit.
    let skip = def.skip(run, runnable);
    if (!skip && deps.now() - started >= maxMs) {
      skip = {
        why: `the ${ctx.maxMinutes} min doctor limit was reached`,
        next: def.next(run, runnable),
      };
    }
    if (skip) {
      // Only a planned decision (the wrong platform, an installed copy that stays offline) is a SKIPPED row. A repair that
      // could not start (offline, a low drive, pip's stop, the time limit) leaves its item broken: a required one stays a
      // blocker and any other one stays on the Later list, each with this skip's own reason and next step.
      for (const row of runnable)
        setRow(
          row,
          skip.planned ? "SKIPPED" : "STILL BROKEN",
          skip.why,
          skip.next || nextOf(def, run, runnable, row),
        );
      record(def, { result: "skipped", why: skip.why, next: skip.next || "", rows: ids });
      save();
      continue;
    }

    // 4. The attempts: for each way a stamp cleared, the ledger written BEFORE anything starts, one run under its time
    // limit, then the PATH read again and only these rows checked again. The next way starts only while a row is open.
    const attempts = Array.isArray(earlier && earlier.attempts) ? [...earlier.attempts] : [];
    const at = deps.now();
    deps.log(`${PREFIX} fixing: ${def.title} (${countText(runnable.length)}) ...`);
    let outcome = null;
    let after = [];
    let probeCrash = "";
    // A clean re-check that no longer lists a row of an entry whose rows exist only while broken means the row cleared.
    let cleanProbe = false;
    const absentIsFixed = () => cleanProbe && def.rowsOnlyWhenBroken === true;
    // Rows whose failure no other way can change (a notice marked permanent in this run): the ladder stops caring for them.
    const permanentWhy = new Map();
    // Set when GitHub did not answer after a failed way: the ways that need it are skipped and a network failure of a row
    // gets the hint appended (see below); the row's own reason is never replaced.
    let netDown = false;
    const rowSettled = (rows, row) => {
      const now = rows.find((candidate) => candidate.id === row.id);
      if (!now) return absentIsFixed();
      return now.ok === true || now.intentional === true || !!now.skipped;
    };
    const settled = (rows) =>
      Array.isArray(rows) &&
      (rows.length > 0 || absentIsFixed()) &&
      runnable.every((row) => permanentWhy.has(row.id) || rowSettled(rows, row));
    // What each row said before the rung ran: a row that says the same after a clean rung was not changed by it.
    let said = new Map(runnable.map((row) => [row.id, text(row.found)]));
    for (let k = startAt; k < Math.min(rungs.length, startAt + maxRungs); k += 1) {
      const rung = rungs[k];
      const rungStarted = deps.now();
      for (const name of def.stamps) {
        try {
          deps.clearStamp(name, { root: ctx.root });
        } catch {
          /* a stamp that is not there is already clear */
        }
      }
      if (k > 0) deps.log(`${PREFIX} trying another way: ${rung.label}`);
      record(def, {
        attempted: true,
        at: isoOf(at),
        result: "still-broken",
        why: "interrupted before it finished",
        next: def.next(run, runnable),
        rows: ids,
        attempts: [...attempts, { label: rung.label, result: "running", why: "" }],
      });
      save();
      const leftMs = Math.max(MIN, maxMs - (deps.now() - started));
      const limit = { timeoutMs: Math.min(def.timeoutMs, leftMs), leftMs };
      if (def.needsAdmin && ctx.admin === false && ctx.platform === "win32" && k === startAt) {
        deps.log(
          `${PREFIX} this repair needs an administrator window; Windows will ask for permission once`,
        );
      }
      const attempt = async () => {
        try {
          return rung.run
            ? await rung.run(run, runnable, deps, limit)
            : await runSteps(deps, run, rung.steps || [], limit, rung.env || {});
        } catch (error) {
          return {
            ok: false,
            reason: firstCause(error && error.message) || "the repair could not start",
          };
        }
      };
      outcome = await attempt();
      // A lock that may be a scan (a file held for a moment) is tried once more after a short wait before the ladder stops.
      if (
        outcome &&
        outcome.ok === false &&
        outcome.kind === "av" &&
        Number(ctx.lockRetryMs) > 0 &&
        !deps.isInterrupted()
      ) {
        deps.log(
          `${PREFIX} a file is locked (maybe a scan): trying the same way once more in ${Math.round(ctx.lockRetryMs / 1000)} s`,
        );
        await deps.sleep(ctx.lockRetryMs);
        outcome = await attempt();
        if (outcome && outcome.ok === false) outcome = { ...outcome, retried: true };
      }
      if (outcome && outcome.interrupted) {
        ledger.actions[def.id] = { ...ledger.actions[def.id], ms: deps.now() - at };
        ledger.endedAt = isoOf(deps.now());
        save();
        throw interrupted(ledger);
      }
      // A tool an installer just added is on the PATH now: the re-check and the next way see it.
      try {
        if (deps.refreshPath()) {
          const key = Object.keys(process.env).find((name) => /^path$/i.test(name)) || "PATH";
          run.pathEnv = { [key]: process.env[key] };
        }
      } catch {
        /* the PATH stays as it was */
      }
      // The re-check of the rows this way touched. A check that crashes says so (never "could not re-check").
      probeCrash = "";
      after = [];
      cleanProbe = false;
      try {
        const probed = await deps.probe(ids);
        cleanProbe = Array.isArray(probed);
        after = Array.isArray(probed) ? probed.filter((row) => row && ids.includes(row.id)) : [];
      } catch (error) {
        after = [];
        cleanProbe = false;
        if (error && error.stack)
          deps.log(`${PREFIX} re-check crash detail: ${firstCause(error.stack)}`);
        const cause = firstCause(error && error.message) || text(error && error.message);
        probeCrash = `the re-check crashed: ${cause || "no answer"}`;
      }
      const done = settled(after);
      attempts.push({
        label: rung.label,
        result: done ? "fixed" : "failed",
        why: done
          ? ""
          : probeCrash || (outcome && outcome.ok === false ? text(outcome.reason) : "still not ok"),
      });
      if (done) break;
      if (outcome && outcome.kind === "restart") run.restartPending = true;
      if (
        outcome &&
        ["uac", "av", "busy", "sync", "cfa", "elevated", "restart", "cannot"].includes(outcome.kind)
      )
        break;
      if (deps.isInterrupted()) break;
      if (deps.now() - started >= maxMs) break;

      // The next way runs only for a row that is still not ok on this fresh re-check, whose failure another way can change.
      // (1) A failure the writer marked permanent (a refused redirect, a source with no digest) ends the ladder for that row.
      // (2) The same phase run again with other switches (`repeat`) needs a reason: the way failed, a child recorded a
      //     failure while it ran, or the row says something else now; a clean way that changed nothing is not asked twice.
      // (3) A way that only helps pip rows (`pipOnly`) is not run for an item pip does not install.
      let seen = [];
      try {
        seen = deps.readNotices(ctx.root);
      } catch {
        seen = [];
      }
      const open = runnable.filter((row) => !permanentWhy.has(row.id) && !rowSettled(after, row));
      let anyFailure = !!(outcome && outcome.ok === false) || !!probeCrash;
      for (const row of open) {
        const evidence = rungEvidence(seen, row, rungStarted);
        if (evidence.permanent) {
          permanentWhy.set(row.id, text(evidence.permanent.reason));
          deps.log(
            `${PREFIX} ${row.name || row.id}: ${text(evidence.permanent.reason)}; no other way can change this, so it is not tried again`,
          );
          continue;
        }
        const now = after.find((candidate) => candidate.id === row.id);
        if (evidence.failed || (now && text(now.found) !== said.get(row.id))) anyFailure = true;
      }
      for (const row of after) said.set(row.id, text(row.found));
      const stillOpen = open.filter((row) => !permanentWhy.has(row.id));
      if (!stillOpen.length) break;
      let next = k + 1;
      // A way that goes to GitHub failed and GitHub does not answer: the ways that need GitHub are not started (the rows wait
      // for a run online); a way that asks GitHub nothing (`needsGitHub: false`) still runs.
      if (def.needsGitHub && !netDown && typeof deps.probeHosts === "function" && rungs[next]) {
        let answers = null;
        try {
          answers = await deps.probeHosts([...GITHUB_HOSTS]);
        } catch {
          answers = null;
        }
        netDown =
          !!answers &&
          GITHUB_HOSTS.every((host) => answers[host] && answers[host].state === "down");
      }
      if (netDown) {
        while (rungs[next] && rungs[next].needsGitHub !== false) {
          attempts.push({ label: rungs[next].label, result: "skipped", why: NET_REASON });
          next += 1;
        }
      }
      // Why the next way cannot change what is still open ("" when it can).
      const noHelp = (rung) => {
        if (
          rung.pipOnly &&
          !stillOpen.some((row) => ["runtimes", "gpu-libs"].includes(phaseOf(row)))
        )
          return "it only helps what pip installs";
        // The opt-in Hugging Face mirror changes nothing for a model Ollama pulls from its own registry.
        if (
          rung.hfOnly &&
          stillOpen.every((row) => /^(model:ollama:|model-open:)/.test(text(row.id)))
        )
          return "Ollama models do not come from Hugging Face";
        if (rung.repeat && !anyFailure) return "the last way ended clean and changed nothing";
        return "";
      };
      while (rungs[next] && noHelp(rungs[next])) {
        deps.log(`${PREFIX} not trying: ${rungs[next].label} (${noHelp(rungs[next])})`);
        attempts.push({
          label: rungs[next].label,
          result: "skipped",
          why: "nothing it could change",
        });
        next += 1;
      }
      if (!rungs[next]) break;
      k = next - 1;
    }

    // 5. Say what happened to each row.
    const failed = !!outcome && outcome.ok === false;
    const tried = attempts
      .filter((entryOf) => entryOf.result !== "skipped")
      .map((entryOf) => entryOf.label);
    const states = [];
    for (const row of runnable) {
      const now = after.find((candidate) => candidate.id === row.id);
      const later = () => afterAttemptNext(def, run, runnable, row, tried);
      if (!now && absentIsFixed()) {
        states.push(setRow(row, "FIXED", "the re-check no longer lists it", ""));
      } else if (!after.length) {
        states.push(
          setRow(row, "STILL BROKEN", probeCrash || "could not re-check after the repair", later()),
        );
      } else if (!now) {
        states.push(setRow(row, "STILL BROKEN", "not listed in the re-check", later()));
      } else if (now.intentional === true && now.ok === true) {
        // A pass on purpose (a package with no build for this Python): nothing was repaired, the plan leaves it out.
        states.push(setRow(row, "SKIPPED", text(now.found) || "a planned skip", ""));
      } else if (now.ok === true) {
        states.push(setRow(row, "FIXED", fixedWhat(row.found, now.found), ""));
        // A way that failed on the road to this fix leaves no open item behind: the notices of this run about the row go.
        try {
          for (const old of deps.readNotices(ctx.root))
            if (noticeIsAbout(old, row)) deps.clearNotice(old.id, { root: ctx.root });
        } catch {
          /* a notice that cannot be cleared is cleared by the final look of Doctor */
        }
      } else if (now.intentional === true || now.skipped) {
        states.push(setRow(row, "SKIPPED", text(now.skipped) || "a planned skip", ""));
      } else if (failed && outcome.kind === "uac") {
        states.push(
          setRow(
            row,
            ownerState(row),
            "the Windows permission prompt was declined",
            `accept the Windows prompt when it appears, then start the build (Doctor tried: ${tried.join("; ")})`,
          ),
        );
      } else if (failed && outcome.kind === "restart") {
        states.push(
          setRow(
            row,
            ownerState(row),
            text(outcome.reason),
            "restart Windows, then start the build",
          ),
        );
      } else if (failed && outcome.kind === "sync") {
        states.push(
          setRow(
            row,
            "STILL BROKEN",
            text(outcome.reason),
            "the FRIDAY folder is inside a synced folder (OneDrive, Dropbox, Google Drive): move it to a plain local folder such as C:\\FRIDAY-AI-ASSISTANT or D:\\FRIDAY, then start the build",
          ),
        );
      } else if (failed && outcome.kind === "cfa") {
        states.push(
          setRow(
            row,
            "STILL BROKEN",
            text(outcome.reason),
            "Controlled folder access refused the write: allow node.exe and python.exe in Windows Security > Ransomware protection, or keep FRIDAY outside Documents, Pictures and Desktop",
          ),
        );
      } else if (failed && outcome.kind === "elevated") {
        states.push(
          setRow(
            row,
            "STILL BROKEN",
            text(outcome.reason),
            "an earlier administrator run owns that folder: run the repair once from an administrator window, or take ownership of the folder (Properties > Security)",
          ),
        );
      } else if (failed && outcome.kind === "busy") {
        states.push(
          setRow(
            row,
            "STILL BROKEN",
            text(outcome.reason),
            "close FRIDAY (and any Explorer window on its folder), then start the build",
          ),
        );
      } else {
        const own =
          permanentWhy.get(row.id) ||
          (failed && text(outcome.reason)) ||
          knownWhy.get(row.id) ||
          foundWant(now.found ?? row.found, now.want ?? row.want, row) ||
          "still not ok after the repair";
        // GitHub is silent: a failure that is itself a network failure says so once; any other cause (an installer's exit
        // code, a missing digest, a permanent reason) keeps its own words.
        const hint = netDown && !permanentWhy.has(row.id) && isNetworkFailure(own);
        const why = hint ? `${own}; ${NET_REASON}` : own;
        const next = hint
          ? "connect to the internet, then run the repair again"
          : failed && outcome.kind === "av"
            ? `exclude ${ctx.root || ctx.repo} in Windows Security, then start the build`
            : later();
        states.push(setRow(row, "STILL BROKEN", why, next));
      }
    }
    const open = states.filter((item) => item.state !== "FIXED" && item.state !== "SKIPPED");
    const first = open[0];
    deps.log(resultLine(def, states, open, tried.length));
    ledger.actions[def.id] = {
      attempted: true,
      at: isoOf(at),
      ms: Math.max(0, deps.now() - at),
      result: open.length ? "still-broken" : "fixed",
      why: first ? first.why : "",
      next: first ? first.next : "",
      rows: ids,
      attempts,
    };
    if (first && ledger.actions[def.id] && first.state === "NEEDS YOU")
      ledger.actions[def.id].result = "needs-you";
    save();
  }

  ledger.endedAt = isoOf(deps.now());
  save();
  return ledger;
}

/**
 * The ledger judged against a FINAL look at the PC: a row that Doctor recorded as open but that is fine now (a later step
 * repaired it, or the owner did) becomes FIXED ("settled by a later step"); rows that are still open stay. The rows of
 * `final` are check-environment rows. Returns the ledger (changed in place) and the ids it settled.
 */
function reconcileLedger(ledger, final) {
  const settled = [];
  if (!ledger || !Array.isArray(ledger.rows) || !Array.isArray(final)) return { ledger, settled };
  for (const item of ledger.rows) {
    if (item.state === "FIXED" || item.state === "SKIPPED") continue;
    const now = final.find((row) => row && row.id === item.id);
    if (now && (now.ok === true || now.intentional === true || now.skipped)) {
      item.state = "FIXED";
      item.blocker = false;
      item.why = "fine at the final check (settled by a later step)";
      item.next = "";
      settled.push(item.id);
    }
  }
  if (settled.length && ledger.actions) {
    for (const action of Object.values(ledger.actions)) {
      if (action && Array.isArray(action.rows) && action.rows.every((id) => settled.includes(id)))
        Object.assign(action, { result: "fixed", why: "", next: "" });
    }
  }
  return { ledger, settled };
}

/* ------------------------------------------------------------------------------------------ closing table */

function localWidth() {
  try {
    const table = require("./console-table.cjs");
    if (typeof table.consoleWidth === "function") return table.consoleWidth();
  } catch {
    /* the fallback below is the same rule */
  }
  const asked =
    Number(process.env.FRIDAY_COLUMNS) || (process.stdout && process.stdout.columns) || 80;
  return Math.min(81, Math.max(61, asked));
}

/**
 * The open and the settled rows of a run as STATE | ITEM | WHY | NEXT (every line fits `width - 1`), then the count line
 * `FIXED n  STILL BROKEN n  NOTICE n  NEEDS YOU n`. An empty ledger prints only the count line. With `byCategory` the rows
 * are grouped under `Step N  <category>` in setup order (scripts/setup-categories.cjs), each item once.
 */
function closingTable(ledger, { width, optionalAsNotice = false, byCategory = false, later } = {}) {
  const all = ledger && Array.isArray(ledger.rows) ? ledger.rows : [];
  // `optionalAsNotice`: an open item that blocks nothing is a NOTICE (the build goes on), only a blocker is STILL BROKEN.
  // A later item (FRIDAY installs it from FRIDAY > Install Manager / Models) is listed apart by Doctor, never counted here.
  const { blocksBuild } = require("./setup-categories.cjs");
  const rows = optionalAsNotice
    ? all
        .filter(
          (row) =>
            row.blocker === true ||
            !["STILL BROKEN", "NEEDS YOU", "NOTICE"].includes(row.state) ||
            blocksBuild({ id: row.id, stage: row.stage }),
        )
        .map((row) =>
          row.state === "STILL BROKEN" && row.blocker !== true ? { ...row, state: "NOTICE" } : row,
        )
    : all;
  const count = (state) => rows.filter((row) => row.state === state).length;
  const tally = `FIXED ${count("FIXED")}  STILL BROKEN ${count("STILL BROKEN")}  NOTICE ${count("NOTICE")}  NEEDS YOU ${count("NEEDS YOU")}`;
  // The later items the table hides are told in one line before the counts, so the table and the list agree. An item only
  // the owner can finish (a restart) installs from nowhere, so it is not one of them.
  const { isOwnerOnly } = require("./setup-notices.cjs");
  // `later` is the count of the items the caller prints below the table; without it the ledger's hidden rows are counted.
  const laterCount = Number.isInteger(later)
    ? optionalAsNotice
      ? later
      : 0
    : optionalAsNotice
      ? all.filter(
          (row) =>
            !rows.some((shown) => shown.id === row.id) &&
            ["STILL BROKEN", "NEEDS YOU", "NOTICE"].includes(row.state) &&
            !isOwnerOnly({ id: row.id }),
        ).length
      : 0;
  const laterLine = (at) => {
    const line = `LATER ${laterCount}  (installs from ${WHERE}, listed below)`;
    if (line.length <= at) return line;
    return require("./console-table.cjs")
      .wrap(line, Math.max(20, at - 7))
      .map((part, i) => (i === 0 ? part : `       ${part}`))
      .join("\n");
  };
  const counts = laterCount ? `${laterLine((Number(width) || localWidth()) - 1)}\n${tally}` : tally;
  if (!rows.length) return counts;
  // A SKIPPED row is data of the ledger (a planned decision), never a printed row or count.
  const ordered = [...STATES.slice(0, 1), "NOTICE", ...STATES.slice(1)]
    .filter((state) => state !== "SKIPPED")
    .flatMap((state) => rows.filter((row) => row.state === state));
  if (!ordered.length) return counts;
  const { renderTable } = require("./console-table.cjs");
  const columns = [
    { key: "state", title: "STATE", min: 5 },
    { key: "item", title: "ITEM", wrap: true, max: 24 },
    { key: "why", title: "WHY", wrap: true, max: 36 },
    { key: "next", title: "NEXT", wrap: true },
  ];
  const lineOf = (row) => ({
    state: row.state,
    item: row.name,
    why: row.why || "-",
    next: row.next || "-",
  });
  const tableWidth = Number(width) || localWidth();
  if (!byCategory) {
    return `${renderTable(ordered.map(lineOf), columns, { width: tableWidth })}\n\n${counts}`;
  }
  // One block per setup category, in setup order (the same words and order as `npm run setup`); an item sits in one place.
  const { CATEGORIES, categoryOf } = require("./setup-categories.cjs");
  const blocks = [];
  for (const category of CATEGORIES) {
    const own = ordered.filter(
      (row) => categoryOf({ id: row.id, stage: row.stage }) === category.n,
    );
    if (!own.length) continue;
    blocks.push(
      `Step ${category.n}  ${category.title}\n${renderTable(own.map(lineOf), columns, { width: tableWidth })}`,
    );
  }
  return `${blocks.join("\n\n")}\n\n${counts}`;
}

module.exports = {
  RUNNER_RUNG_MS,
  runnerRungMs,
  defaultSpawn,
  firstCause,
  isCircular,
  afterAttemptNext,
  requiredRow,
  CATALOGUE,
  ROW_NOTICE_IDS,
  UNFIXABLE,
  planFixes,
  runFixes,
  readLedger,
  writeLedger,
  alreadyRan,
  closingTable,
  blockersLeft,
  isCtrlC,
  allHostsDown,
  failureKind,
  reconcileLedger,
  rungSignature,
  manualAction,
  MANUAL_ACTIONS,
  WINGET_IDS,
  WINGET_SECOND_IDS,
};
