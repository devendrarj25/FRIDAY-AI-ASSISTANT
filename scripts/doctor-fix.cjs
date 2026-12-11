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
const { PREFIX } = require("./console-table.cjs");

const REPO = path.resolve(__dirname, "..");
const LEDGER_FILE = "doctor-run.json";
const MIN = 60_000;
const DEFAULT_MAX_MINUTES = 120;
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
    test: (row) => idIs(row, /^(gpu-driver|nvidia-driver|video-driver|vulkan-driver)$/i),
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
    why: () => "Windows is waiting for a restart",
    next: () => "restart Windows, then run the repair again",
  },
  {
    id: "disk-low",
    test: (row) => idIs(row, /^disk$/i),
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
    why:
      [text(row.found) && `found ${text(row.found)}`, text(row.want) && `want ${text(row.want)}`]
        .filter(Boolean)
        .join(", ") || "only you can finish this",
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
  const row = pool.find((r) => idIs(r, /^disk$/i) && isBroken(r));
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
      return {
        why: missing
          ? "offline: nothing was downloaded; this item is still missing"
          : "offline: nothing was downloaded; the installed copy stays",
        next: "connect to the internet, then run the repair again",
      };
    }
  }
  return null;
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
      env: { FRIDAY_PIP_ONLY: "1", PIP_NO_CACHE_DIR: "1", ...(roads.second || {}) },
    },
    {
      label: `every pin re-verified, no cache, a 20 s wait between source passes${roads.third ? ", PyPI's JSON page alone, one wheel at a time" : ""}`,
      steps: [node(ctx, "setup-python.cjs", "--phase", phase, "--force")],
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

const CATALOGUE = Object.freeze([
  entry({
    id: "precheck",
    order: 1,
    title: "Checks that only you can finish",
    phase: "owner",
    timeoutMs: 10 * MIN,
    matches: (row) =>
      !!row && (row.owner === true || phaseOf(row) === "owner" || !!unfixableRule(row)),
    unfixable: (ctx, rows) => (rows && rows[0] ? ownerWords(rows[0], ctx) : null),
    next: () => "do the step named in the NEXT column",
  }),
  entry({
    id: "deps",
    order: 2,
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
  }),
  entry({
    id: "toolchain",
    order: 3,
    title: "Toolchain (Git, PowerShell, FFmpeg, Tesseract, VC++)",
    phase: "toolchain",
    timeoutMs: 30 * MIN,
    needsNetwork: true,
    needsAdmin: true,
    platforms: ["win32"],
    stamps: ["toolchain"],
    firstLabel: "setup-windows.ps1 -ToolchainOnly",
    rungs: (ctx, rows) => [
      {
        label: "setup-windows.ps1 -ToolchainOnly",
        steps: CATALOGUE_BY_ID.toolchain.steps(ctx, rows),
      },
      {
        label:
          "the same installers again with a fresh PATH, every pin re-verified and a longer wait between sources",
        steps: CATALOGUE_BY_ID.toolchain.steps(ctx, rows),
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
    order: 4,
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
    order: 5,
    title: "Python environment and packages",
    phase: "runtimes",
    blocker: true,
    timeoutMs: 10 * MIN,
    needsNetwork: true,
    usesPip: true,
    stamps: ["runtimes"],
    matches: (row) => phaseOf(row) === "runtimes",
    command: (ctx) => node(ctx, "setup-python.cjs", "--phase", "runtimes"),
    rungs: (ctx) => pipLadder(ctx, "runtimes"),
  }),
  entry({
    id: "gpu-libs",
    order: 6,
    title: "GPU libraries (CUDA 12 and 13, GPU ONNX Runtime)",
    phase: "gpu-libs",
    timeoutMs: 10 * MIN,
    needsNetwork: true,
    usesPip: true,
    stamps: ["gpu-libs"],
    matches: (row) => phaseOf(row) === "gpu-libs",
    command: (ctx) => node(ctx, "setup-python.cjs", "--phase", "gpu-libs"),
    rungs: (ctx) => pipLadder(ctx, "gpu-libs", GPU_READ_ROADS),
  }),
  entry({
    id: "engines",
    order: 7,
    title: "Ollama and llama.cpp",
    phase: "engines",
    timeoutMs: 10 * MIN,
    needsNetwork: true,
    usesPip: true,
    stamps: ["engines"],
    matches: (row) => phaseOf(row) === "engines",
    command: (ctx) => node(ctx, "setup-python.cjs", "--phase", "engines"),
    rungs: (ctx) => pipLadder(ctx, "engines"),
  }),
  entry({
    id: "service",
    order: 8,
    title: "Ollama service",
    phase: "service",
    timeoutMs: 10 * MIN,
    matches: (row) => phaseOf(row) === "service" || idIs(row, /^ollama-running$/i),
    next: () => "ollama serve",
    // Started detached (it keeps running after the doctor ends), then 127.0.0.1:11434 is polled for 30 s.
    run: async (ctx, rows, deps) => {
      const exes = ["ollama"];
      const local = text(ctx.env && ctx.env.LOCALAPPDATA);
      if (ctx.platform === "win32" && local)
        exes.push(path.join(local, "Programs", "Ollama", "ollama.exe"));
      let started = false;
      let reason = "ollama was not found on this PC";
      for (const exe of exes) {
        const result = await deps.spawn(exe, ["serve"], {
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
        });
        const missing =
          !!result &&
          (result.notFound === true || (result.error && result.error.code === "ENOENT"));
        if (missing) continue;
        started = !result || result.status === 0 || result.status === undefined;
        if (!started)
          reason =
            firstCause(result.stderrTail) || `ollama serve exited with code ${result.status}`;
        break;
      }
      if (!started) return { ok: false, reason: `could not start ollama: ${reason}` };
      const up = await deps.poll({
        host: "127.0.0.1",
        port: OLLAMA_PORT,
        timeoutMs: OLLAMA_WAIT_MS,
      });
      return up
        ? { ok: true, reason: "" }
        : {
            ok: false,
            reason: `ollama serve did not answer on 127.0.0.1:${OLLAMA_PORT} within 30 s`,
          };
    },
  }),
  entry({
    id: "models",
    order: 9,
    title: "Chat models and recall",
    phase: "ollama-models",
    timeoutMs: 60 * MIN,
    needsNetwork: true,
    usesPip: true,
    stamps: ["ollama-models", "local-models"],
    matches: (row) => ["ollama-models", "local-models"].includes(phaseOf(row)),
    command: (ctx, rows) => {
      const phases = phasesOf(rows || [], ["ollama-models", "local-models"]);
      return [node(ctx, "setup-python.cjs", "--phase", phases.join(","))];
    },
  }),
  entry({
    id: "voice",
    order: 10,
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
    order: 11,
    title: "Packs that ship inside the EXE",
    phase: "exe-packs",
    timeoutMs: 10 * MIN,
    needsNetwork: true,
    stamps: ["exe-packs"],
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
    order: 12,
    title: "Agent toolkit",
    phase: "toolkit",
    timeoutMs: 10 * MIN,
    needsNetwork: true,
    platforms: ["win32"],
    stamps: ["agent-tools"],
    matches: (row) => phaseOf(row) === "toolkit",
    command: (ctx) => node(ctx, "prefetch-toolkit.cjs"),
    firstLabel: "prefetch-toolkit.cjs",
    // The second way ignores every stamp and the earlier answers (a tool that failed is tried again from its other
    // sources: GitHub web page, vendor site, winget) after a longer wait.
    rungs: (ctx) => [
      { label: "prefetch-toolkit.cjs", steps: [node(ctx, "prefetch-toolkit.cjs")] },
      {
        label:
          "prefetch-toolkit.cjs again with a fresh PATH, no stamp reused, a 20 s wait between source passes",
        steps: [node(ctx, "prefetch-toolkit.cjs")],
        env: { FRIDAY_FORCE: "1", FRIDAY_RETRY_PAUSE_MS: "20000" },
      },
    ],
  }),
  entry({
    id: "runners",
    order: 13,
    title: "Local runners (Ollama, llama.cpp)",
    phase: "runners",
    timeoutMs: 10 * MIN,
    needsNetwork: true,
    matches: (row) => phaseOf(row) === "runners",
    command: (ctx) => node(ctx, "runners-status.cjs", "--update"),
  }),
  entry({
    id: "init-runtime",
    order: 14,
    title: "Runtime folders and database",
    phase: "init-runtime",
    timeoutMs: 10 * MIN,
    matches: (row) => phaseOf(row) === "init-runtime",
    command: (ctx) => node(ctx, "init-runtime.cjs"),
  }),
  entry({
    id: "registry",
    order: 15,
    title: "Component registry (last)",
    phase: "registry",
    timeoutMs: 10 * MIN,
    matches: (row) => phaseOf(row) === "registry",
    command: (ctx) => node(ctx, "env-registry.cjs", "repair"),
  }),
  entry({
    id: "training",
    order: 16,
    title: "Training kit (fine-tuning environments)",
    phase: "training",
    timeoutMs: 60 * MIN,
    needsNetwork: true,
    platforms: ["win32"],
    stamps: [],
    matches: (row) => phaseOf(row) === "training",
    command: (ctx) => node(ctx, "setup-training.cjs", "--root", ctx.root),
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

/** Runs a command with a time limit; stderr is shown as it comes and its tail is kept. Never throws. */
function defaultSpawn(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    const detached = opts.detached === true;
    let child;
    try {
      child = childProcess.spawn(cmd, args, {
        cwd: opts.cwd,
        env: { ...process.env, ...(opts.env || {}) },
        stdio: detached ? "ignore" : ["inherit", "inherit", "pipe"],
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
    strict: !!input.strict,
    maxMinutes: wanted > 0 ? wanted : DEFAULT_MAX_MINUTES,
    pipStopOpen: input.pipStopOpen === undefined ? readPipStop(root) : !!input.pipStopOpen,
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
    clearStamp: input.clearStamp || defaultClearStamp,
    poll: input.poll || defaultPoll,
    isInterrupted: input.isInterrupted || (() => false),
    readNotices: input.readNotices || ((root) => defaultReadNotices(root)),
    runStartedAt: input.runStartedAt || (() => defaultRunStartedAt(ctx)),
    // Re-reads the Windows PATH after an attempt (a tool an installer just added is on it now); true when it changed.
    refreshPath: input.refreshPath || (() => defaultRefreshPath(ctx)),
  };
}

/* ------------------------------------------------------------------------------------------------ running */

/** What a failed command's last words say about the cause: a declined prompt, a locked file, or neither. */
function failureKind(message) {
  const line = text(message);
  if (
    /canceled by the user|cancelled by the user|operation was cancel|elevation|\buac\b|requires administrator/i.test(
      line,
    )
  )
    return "uac";
  // A file held by a running FRIDAY (or its unpacked build) is cured by closing FRIDAY, not by a scanner exclusion.
  if (
    /EBUSY|EPERM|EACCES|being used by another process|access is denied/i.test(line) &&
    /win-unpacked|FRIDAY\.exe/i.test(line)
  )
    return "busy";
  if (/EBUSY|being used by another process|access is denied|quarantin|virus/i.test(line))
    return "av";
  // A plain permission error (a read-only or admin-owned folder) is not a scan: the ladder goes on with the next way.
  if (/EPERM|EACCES/i.test(line)) return "perm";
  return "";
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
      return { ok: false, reason, kind: failureKind(reason) };
    }
  }
  return { ok: true, reason: "" };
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

const foundWant = (found, want) =>
  [text(found) && `found ${text(found)}`, text(want) && `want ${text(want)}`]
    .filter(Boolean)
    .join(", ");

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
  if (def && def.run && def.ownsNext) {
    const manual = text(def.next(ctx, rows));
    if (manual && !isCircular(manual)) return manual;
  }
  const advice = text(row && row.advice);
  if (advice && !isCircular(advice)) return advice;
  if (!requiredRow(row)) return `finish it later in ${WHERE}`;
  const page = /^https?:\/\//i.test(text(row && row.url)) ? text(row.url) : "";
  const restart = (ctx && ctx.platform ? ctx.platform : process.platform) === "win32";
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

/** True only when every probed host is "down" (an unchecked host is never read as offline). */
function allHostsDown(reach, hosts = REACH_HOSTS) {
  if (typeof reach !== "function") return false;
  try {
    const answer = reach([...hosts]) || {};
    return hosts.every((host) => answer[host] && answer[host].state === "down");
  } catch {
    return false;
  }
}

async function runFixes(rows, ctxInput, depsInput) {
  const ctx = normalizeCtx(ctxInput);
  if (!ctx.offline && depsInput && allHostsDown(depsInput.reach)) {
    ctx.offline = true;
    (depsInput.log || ((line) => console.log(line)))(
      "no connection: downloads wait, local repairs still run",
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
      const failedHere = (row) => {
        const known = ROW_NOTICE_IDS[row.id] || [];
        return notices.find(
          (n) =>
            known.includes(n.id) &&
            n.owner !== true &&
            n.optional !== true &&
            n.intentional !== true &&
            Date.parse(n.at) >= begun &&
            text(n.reason),
        );
      };
      const same = runnable.filter((row) => failedHere(row));
      if (same.length) {
        if (startAt === 0 && rungs.length > 1) {
          for (const row of same) knownWhy.set(row.id, text(failedHere(row).reason));
          deps.log(
            `${PREFIX} ${same.map((row) => row.name || row.id).join(", ")} already failed in this run with the first way; starting at the next way`,
          );
          startAt = 1;
        } else {
          for (const row of same) {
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
            next: afterAttemptNext(def, run, runnable, same[0]),
            rows: same.map((row) => row.id),
          });
          save();
          runnable.splice(0, runnable.length, ...runnable.filter((row) => !same.includes(row)));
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
      // A skipped repair of a row the build cannot go on without is still broken, never a quiet SKIPPED.
      for (const row of runnable)
        setRow(
          row,
          rowBlocks(row) ? "STILL BROKEN" : "SKIPPED",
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
    deps.log(
      `${PREFIX} fixing: ${def.title} (${runnable.length} item${runnable.length === 1 ? "" : "s"}) ...`,
    );
    let outcome = null;
    let after = [];
    let probeCrash = "";
    const settled = (rows) =>
      Array.isArray(rows) &&
      rows.length > 0 &&
      runnable.every((row) => {
        const now = rows.find((candidate) => candidate.id === row.id);
        return !!now && (now.ok === true || now.intentional === true || !!now.skipped);
      });
    for (let k = startAt; k < Math.min(rungs.length, startAt + maxRungs); k += 1) {
      const rung = rungs[k];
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
      const limit = {
        timeoutMs: Math.min(def.timeoutMs, Math.max(MIN, maxMs - (deps.now() - started))),
      };
      try {
        outcome = rung.run
          ? await rung.run(run, runnable, deps, limit)
          : await runSteps(deps, run, rung.steps || [], limit, rung.env || {});
      } catch (error) {
        outcome = {
          ok: false,
          reason: firstCause(error && error.message) || "the repair could not start",
        };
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
      try {
        const probed = await deps.probe(ids);
        after = Array.isArray(probed) ? probed.filter((row) => row && ids.includes(row.id)) : [];
      } catch (error) {
        after = [];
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
      if (outcome && ["uac", "av", "busy"].includes(outcome.kind)) break;
      if (deps.isInterrupted()) break;
      if (deps.now() - started >= maxMs) break;
    }

    // 5. Say what happened to each row.
    const failed = !!outcome && outcome.ok === false;
    const tried = attempts.map((entryOf) => entryOf.label);
    const states = [];
    for (const row of runnable) {
      const now = after.find((candidate) => candidate.id === row.id);
      const later = () => afterAttemptNext(def, run, runnable, row, tried);
      if (!after.length) {
        states.push(
          setRow(row, "STILL BROKEN", probeCrash || "could not re-check after the repair", later()),
        );
      } else if (!now) {
        states.push(setRow(row, "STILL BROKEN", "not listed in the re-check", later()));
      } else if (now.ok === true) {
        states.push(setRow(row, "FIXED", fixedWhat(row.found, now.found), ""));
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
        const why =
          (failed && text(outcome.reason)) ||
          knownWhy.get(row.id) ||
          foundWant(now.found ?? row.found, now.want ?? row.want) ||
          "still not ok after the repair";
        const next =
          failed && outcome.kind === "av"
            ? `exclude ${ctx.root || ctx.repo} in Windows Security, then start the build`
            : later();
        states.push(setRow(row, "STILL BROKEN", why, next));
      }
    }
    const open = states.filter((item) => item.state !== "FIXED" && item.state !== "SKIPPED");
    const first = open[0];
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
function closingTable(ledger, { width, optionalAsNotice = false, byCategory = false } = {}) {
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
  const counts = `FIXED ${count("FIXED")}  STILL BROKEN ${count("STILL BROKEN")}  NOTICE ${count("NOTICE")}  NEEDS YOU ${count("NEEDS YOU")}`;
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
};
