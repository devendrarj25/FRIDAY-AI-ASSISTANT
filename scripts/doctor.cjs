#!/usr/bin/env node
/**
 * FRIDAY Doctor - check everything, repair what can be repaired, check again.
 *
 *   npm run doctor            the full run: every broken item is repaired once, re-checked, and reported
 *   node scripts/doctor.cjs --once    the build's single pass: one attempt per item, never loops, always exit 0
 *
 * It is the backup for `npm run setup`: when setup stopped halfway (a download dropped, an installer needed a restart, a
 * tool was missing) Doctor picks up where it stopped. Each step probes its slice of the environment rows
 * (scripts/check-environment.cjs --json) and repairs what is broken through the ONE fix engine (scripts/doctor-fix.cjs: the
 * same commands setup runs, once per item per run, re-checked after). The run ends with its own table: FIXED, STILL
 * BROKEN (why and the exact next action), SKIPPED (why) and NEEDS YOU.
 *
 * Two tiers. A BLOCKER step (dependencies, the environment check, the runtime folders, the main-process dependencies) is
 * what the build cannot run without: when it cannot finish it fails the run with its reason. A NOTICE step (the EXE packs,
 * the models, the voice files, the voice stack, the registry, the local runners) that cannot finish is recorded in
 * <FRIDAY_ROOT>/runtime/setup-notices.json with its exact next action and does not fail the run: FRIDAY > Install Manager /
 * Models finishes the item. FRIDAY_SETUP_STRICT=1 makes every step a blocker again. The run is always steps 1 to 10
 * ("doctor N/10").
 *
 *   1. dependencies    npm ci when node_modules does not match package-lock.json
 *   2. environment     the toolchain, Electron, the Python environment, the local chat engine, the service and the agent
 *                      toolkit: broken rows are repaired by the engine, then checked again
 *   3. runtime         scripts/init-runtime.cjs: the FRIDAY folders and the database
 *   4. models          the speech, voice and chat weights, repaired by the engine (a network drop retries through the
 *                      Hugging Face mirror once)
 *   5. voice files     the voice runtimes, packs and models, then scripts/voice-smoke.cjs: silero, the noise suppressor and
 *                      Smart Turn are run, and Supertonic speaks a test line (Windows)
 *   6. voice stack     scripts/voice-stack.cjs --root <FRIDAY folder>: every runner, model, package, router, gate and
 *                      connection of the voice mode; only the rows that need a look and the count are printed
 *                      (FRIDAY_VERBOSE=1: all of them)
 *   7. EXE packs       the packs the EXE carries, from the .cache when already fetched
 *   8. main process    scripts/verify-deps.cjs: every module the app requires ships
 *   9. registry        scripts/env-registry.cjs repair: the persistent component list
 *  10. local runners   Ollama and llama.cpp against the newest official release: the build (`--once`) prints one information
 *                      line (runners-status.cjs); a full run updates an installed runner that is behind
 *                      (`runners-status.cjs --update`: health check, rollback), on AC power and an unmetered line only
 *
 * A step with a broken row is never shown as "verified": the engine clears its stamp first. A step that setup or an earlier
 * Doctor verified clean at most 15 minutes ago on this same PC (scripts/verified-stamp.cjs) and has nothing broken prints
 * "verified ... N min ago" instead of running again; FRIDAY_DOCTOR_FULL=1 or --force runs every step in full.
 *
 * Run state: Doctor joins the run id of the build (FRIDAY_RUN_ID, scripts/run-state.cjs); `--once` in a run where Doctor
 * already ran prints the ledger and starts nothing. Exit: `--once` 0 always (130 on Ctrl+C); plain 1 only when a blocker is
 * still broken (or FRIDAY_SETUP_STRICT=1 and anything is).
 */
"use strict";
// Colour that means something (ok green, FAIL red, a note yellow) on a real console; plain text everywhere else.
if (require.main === module) require("./live-console.cjs").installColorConsole();

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync, spawn } = require("node:child_process");
const setupNotices = require("./setup-notices.cjs");
const categories = require("./setup-categories.cjs");
const readiness = require("./setup-readiness.cjs");
const probes = require("./doctor-probes.cjs");
const verifiedStamp = require("./verified-stamp.cjs");
const setupLedger = require("./setup-ledger.cjs");
const consoleTable = require("./console-table.cjs");
const runState = require("./run-state.cjs");
const doctorFix = require("./doctor-fix.cjs");
const { PREFIX } = require("./console-table.cjs");
// Children inherit this process's PATH: pick up what a previous setup installed.
require("./win-path.cjs").refreshWindowsPath();

const ROOT = path.resolve(__dirname, "..");

/** True when the owner asked for a full run: `--force` or FRIDAY_FORCE=1 (the steps get it in their environment). */
function forced(env = process.env, argv = process.argv) {
  return argv.includes("--force") || String(env.FRIDAY_FORCE || "") === "1";
}

/** True for the build's single pass: `--once` or FRIDAY_DOCTOR_ONCE=1. */
function onceMode(env = process.env, argv = process.argv) {
  return argv.includes("--once") || String(env.FRIDAY_DOCTOR_ONCE || "") === "1";
}

/**
 * The environment every step runs in: this command is the owner of the closing blocks unless setup or the build already
 * is (FRIDAY_SUMMARY_OWNER; a Doctor the build starts belongs to the build), `--once` becomes FRIDAY_DOCTOR_ONCE=1, and
 * `--force` becomes FRIDAY_FORCE=1 and FRIDAY_DOCTOR_FULL=1, and FRIDAY_PLAN_READONLY=1 keeps setup-plan.json as setup wrote it. Returns `env`.
 */
function prepareRun(env = process.env, argv = process.argv) {
  if (!setupNotices.summaryOwner(env)) {
    env.FRIDAY_SUMMARY_OWNER = ["setup", "build"].includes(String(env.FRIDAY_RUN_BY || ""))
      ? env.FRIDAY_RUN_BY
      : "doctor";
  }
  // Doctor reads the plan setup recorded and never re-baselines it (one replan after this PC changed is the exception).
  env.FRIDAY_PLAN_READONLY = "1";
  if (onceMode(env, argv)) env.FRIDAY_DOCTOR_ONCE = "1";
  if (forced(env, argv)) {
    env.FRIDAY_FORCE = "1";
    env.FRIDAY_DOCTOR_FULL = "1";
  }
  return env;
}

/** The command that started this run: setup, the build or (on its own) Doctor. */
function startedBy(env = process.env) {
  const owner = setupNotices.summaryOwner(env);
  if (owner === "setup" || owner === "build") return owner;
  const by = String(env.FRIDAY_RUN_BY || "");
  return by === "setup" || by === "build" ? by : "doctor";
}

/** Who a reused row is credited to: the build, setup, or (Doctor on its own) the last run. */
function verifiedByLabel(env = process.env) {
  const by = startedBy(env);
  return by === "build" ? "the build" : by === "setup" ? "setup" : "the last run";
}

/**
 * A Doctor step that is one script of this folder. It runs under the live line (a spinner with the label and the elapsed
 * time on a console, a "still working" line in a log: scripts/with-activity.cjs), so a step that is silent for minutes
 * (the voice check, the runner update) never looks stuck. The script's own output is passed through unchanged and its
 * exit code is the step's. No idle limit: these steps have their own timeouts, and a silent voice model load is normal.
 */
const HARD_LIMITS = Object.freeze({
  "init-runtime.cjs": 10 * 60_000,
  "voice-smoke.cjs": 60 * 60_000,
  "stage-toolchain.cjs": 60 * 60_000,
  "verify-deps.cjs": 10 * 60_000,
  "env-registry.cjs": 20 * 60_000,
  // The runner update (step 10) downloads, installs and health-checks each runner (Ollama and llama.cpp), and rolls back
  // or reinstalls on failure. Its own calls carry their limits: per runner the update deadline (15 min), the installer
  // (10 min), the restore (10 min) and the repair deadline (15 min), so up to about 50 min each. This is the last-resort
  // backstop above the sum for both runners, so an inner limit, which rolls back, always fires first and a slow line is
  // never cut in the middle of a restore.
  "runners-status.cjs": 120 * 60_000,
});

function node(script, args = [], label = "", { reason = true, hardMs = 0 } = {}) {
  const limit = hardMs || HARD_LIMITS[script] || 0;
  return () => {
    const began = Date.now();
    const result = reasonRun(
      (extraEnv) =>
        require("./with-activity.cjs").withActivityCommand(
          label || script.replace(/\.cjs$/, "").replace(/-/g, " "),
          [],
          process.execPath,
          [path.resolve(ROOT, "scripts", script), ...args],
          { cwd: ROOT, ...(reason ? { env: { ...process.env, ...extraEnv } } : {}) },
          limit > 0 ? { hardMs: limit } : {},
        ),
      reason,
    );
    // A step that ran into its hard time limit says so (the host stopped its whole process tree). `hardMs` is a generous
    // limit per step (the registry 20 min, the runtime folders 10 min, the voice check 60 min).
    if (
      limit > 0 &&
      result &&
      result.status !== 0 &&
      (result.status === 124 || Date.now() - began >= limit * 0.98)
    )
      return {
        ...result,
        error:
          `stopped after ${limit >= 60_000 ? `${Math.round(limit / 60000)} min` : `${Math.max(1, Math.round(limit / 1000))} s`} (the time limit of this step); ${String((result.error && result.error.message) || result.error || "no output was left")}`.slice(
            0,
            300,
          ),
      };
    return result;
  };
}

/**
 * Runs `run(extraEnv)` so that the script it starts leaves its CAUSE in the file FRIDAY_STEP_REASON_FILE names (scripts/step-reason.cjs: the script's own
 * line, or the first error line of its stderr, or `crashed: <error>` for an uncaught exception, never Node's closing
 * `Node.js v26` line). That text becomes the step's error, so the table says "no official source gave an answer" and not
 * only "exit 1". `on: false` runs it plainly.
 */
function reasonRun(run, on = true) {
  if (!on) return run({});
  const file = path.join(os.tmpdir(), `friday-step-reason-${process.pid}-${Date.now()}.txt`);
  const result = run(require("./step-reason.cjs").stepReasonEnv(file, process.env));
  try {
    const said = fs.readFileSync(file, "utf8").replace(/\s+/g, " ").trim().slice(0, 300);
    if (said && result && !result.error && result.status !== 0) return { ...result, error: said };
  } catch {
    /* the script gave no reason: the exit code says what it can */
  } finally {
    fs.rmSync(file, { force: true });
  }
  return result;
}

/**
 * npm ci only when node_modules does not match package-lock.json (the pipeline's own check). The attempts are the
 * pipeline's too (scripts/build-pipeline.cjs npmCiAttempt and npmCiFallbacks): the limit of the step and the three
 * sources, as in `npm run setup`. `deps` is for tests: the pipeline module and the root.
 */
function dependencies(deps = {}) {
  const pipeline = deps.pipeline || require("./build-pipeline.cjs");
  const root = deps.root || ROOT;
  if (pipeline.nodeModulesCurrent(root)) {
    console.log(`${PREFIX} node_modules already matches package-lock.json; npm ci not needed`);
    return { status: 0 };
  }
  const first = pipeline.npmCiAttempt(root, "");
  if (first.status === 0) return first;
  return pipeline.npmCiFallbacks(root);
}

/**
 * The text selection of a Windows console (QuickEdit) freezes the output when a click lands in the window. `-QuickEdit
 * off` and `-QuickEdit restore` of scripts/setup-windows.ps1 change it for THIS console only (no setup work). Best effort:
 * a console that cannot be changed never stops Doctor. A Doctor that setup or the build started leaves it alone: that
 * command switched it off and puts it back itself. Returns whether the switch was called.
 */
function quickEditConsole(mode, deps = {}) {
  const platform = deps.platform || process.platform;
  const env = deps.env || process.env;
  if (platform !== "win32" || startedBy(env) !== "doctor") return false;
  const spawn = deps.spawn || spawnSync;
  try {
    // No windowsHide: a hidden child gets a console of its own, and that is the one it would change.
    spawn(
      "powershell.exe",
      [
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        path.join(deps.root || ROOT, "scripts", "setup-windows.ps1"),
        "-QuickEdit",
        mode,
      ],
      { stdio: "ignore", timeout: 20_000 },
    );
    return true;
  } catch {
    return false;
  }
}

/** True when the model prefetch of `npm run setup` ran: FRIDAY_PREFETCH=0, or a hosted run without =1, plans no job. */
function prefetchRan(env = process.env) {
  const flag = String(env.FRIDAY_PREFETCH ?? "").trim();
  if (flag === "0") return false;
  return !((env.CI || env.GITHUB_ACTIONS) && flag !== "1");
}

/** True when a speech, voice or chat weight is still an open notice. */
function modelNoticesOpen(read = setupNotices.readNotices) {
  return probes
    .withoutOptionalGroups(read())
    .some((entry) => entry.kind === "model" || entry.kind === "voice");
}

/**
 * The speech, voice and chat weights, fetched again when any is missing. Before giving up it tries once more with the
 * opt-in Hugging Face mirror when the Hugging Face host answers "down" now (a missing weight is a notice, so this is the
 * last source tried, never a stop). `deps` is injectable for a test.
 */
function models(deps = {}) {
  const {
    // The prefetch draws its own download board; the live line beside it names the step and shows the time while a
    // model is checked or a first byte is awaited (no idle limit: the 'model-download' kind has none).
    run = (cmd, args, options) =>
      require("./with-activity.cjs").withActivityCommand(
        "fetching the speech, voice and chat models",
        [],
        cmd,
        args,
        options,
        { limit: "model-download" },
      ),
    env = process.env,
    reach = probes.reachSync,
    readOpen = modelNoticesOpen,
    log = console.log,
  } = deps;
  let python = require("./explicit-python.cjs").explicitPython(env.FRIDAY_PYTHON);
  if (!python) {
    try {
      python = require("./python-runtime.cjs").resolveVenvPython() || "";
    } catch {
      python = "";
    }
  }
  // FRIDAY_RUNNER_UPDATE=doctor-step: the runner step (step 10, runners-status --update: AC power, the rollback and the
  // record of a release that was rolled back) is the one Doctor step that updates a runner; this step installs a missing
  // llama.cpp build and replaces a broken one, and leaves a working older build to that step.
  const fetchModels = (extra = {}) =>
    reasonRun((cause) =>
      run(process.execPath, [path.join(ROOT, "scripts", "prefetch-models.cjs")], {
        cwd: ROOT,
        stdio: "inherit",
        env: {
          ...env,
          FRIDAY_RUNNER_UPDATE: "doctor-step",
          ...(python ? { FRIDAY_PYTHON: python } : {}),
          ...cause,
          ...extra,
        },
      }),
    );
  // The Doctor asks once for the short NVIDIA read: a card or driver changed outside FRIDAY is measured again.
  const first = fetchModels({ FRIDAY_CHECK_GPU: "1" });
  const unfinished = !first || first.status !== 0 || readOpen();
  if (!unfinished || String(env.FRIDAY_HF_MIRROR || "") === "1") return first;
  if (!probes.huggingFaceDown(reach([probes.HUGGING_FACE], { env }))) return first;
  log(
    `${PREFIX} huggingface.co does not answer now: trying the opt-in mirror once (FRIDAY_HF_MIRROR=1)`,
  );
  const again = fetchModels({ FRIDAY_HF_MIRROR: "1" });
  // The second pass counts when it finished the work; otherwise the first result (and its notices) stand, and the
  // error names both tries.
  if (again && again.status === 0) return again;
  const said = (result) => String((result && (result.error?.message || result.error)) || "").trim();
  const both = [
    said(first) && `first try: ${said(first)}`,
    said(again) && `mirror try: ${said(again)}`,
  ].filter(Boolean);
  return first && both.length ? { ...first, error: both.join("; ").slice(0, 300) } : first;
}

/** FRIDAY_VERBOSE=1 asks every step for its full detail (the voice stack inventory, the runner rows). */
const detailRows = (env = process.env) => String(env.FRIDAY_VERBOSE || "") === "1";

/**
 * The lines Doctor prints for the voice stack: the one implementation of scripts/voice-stack.cjs (STATE | ROW | DETAIL at
 * the console width, chains shown as the first three and `+N more`). Compact (the default): only the rows that need a look
 * and the count; `verbose` lists every row. Pure.
 */
function voiceStackLines(rows, { env = process.env, verbose = detailRows(env) } = {}) {
  return require("./voice-stack.cjs").stackLines(Array.isArray(rows) ? rows : [], {
    summary: !verbose,
    width: consoleTable.consoleWidth(env),
  });
}

/**
 * Runs a child that prints data for Doctor (JSON on stdout) while the console shows it is alive: on a console a spinner
 * row with the label and the elapsed time (scripts/live-console.cjs), in a log the "still working" line of
 * scripts/with-activity.cjs. The output is captured, never printed. Resolves `{ status, stdout, stderr, error }`, never rejects.
 */
function captureLive(
  label,
  file,
  args,
  { env = process.env, cwd = ROOT, timeoutMs = 10 * 60_000, stdio } = {},
) {
  return new Promise((resolve) => {
    const { LiveLine } = require("./live-console.cjs");
    const { probe } = require("./console-probe.cjs");
    const live = probe(env, process.stdout).interactive ? new LiveLine({ env }) : null;
    const ticker = live ? null : require("./with-activity.cjs").startTickerProcess({ label });
    let out = "";
    let err = "";
    let done = false;
    let child = null;
    let timer = null;
    const settle = (result) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      if (live) live.stop("");
      else ticker.stop();
      resolve({ stdout: out, stderr: err, ...result });
    };
    if (live) {
      live.setIndeterminate(true);
      live.start(label);
    }
    try {
      child = spawn(process.execPath, [file, ...args], {
        cwd,
        env: { ...env },
        windowsHide: true,
        stdio: stdio || ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      settle({ status: null, error });
      return;
    }
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk) => {
      if (out.length < 64 * 1024 * 1024) out += chunk;
    });
    child.stderr?.on("data", (chunk) => {
      err = `${err}${chunk}`.slice(-65536);
    });
    child.on("error", (error) => settle({ status: null, error }));
    child.on("close", (status) => settle({ status }));
    timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        /* already gone */
      }
      settle({ status: null, error: Object.assign(new Error("timed out"), { code: "ETIMEDOUT" }) });
    }, timeoutMs);
    timer.unref?.();
  });
}

/** voice-stack.cjs with the FRIDAY folder, so the models on disk are checked as well as the code. */
async function voiceStack(env = process.env) {
  let root = "";
  try {
    root = require("./friday-root.cjs").workspaceRootOrDev().root || "";
  } catch {
    root = "";
  }
  const script = path.join(ROOT, "scripts", "voice-stack.cjs");
  const rootArgs = root ? ["--root", root] : [];
  // The rows come back as data and print through the one formatter (the notices are recorded by voice-stack.cjs either way).
  const result = await captureLive("checking the voice stack", script, [...rootArgs, "--json"], {
    env,
    timeoutMs: 10 * 60_000,
  });
  // What the check said on stderr stays visible, as it did with an inherited stream.
  if (result.stderr) process.stderr.write(result.stderr);
  try {
    for (const line of voiceStackLines(JSON.parse(String(result.stdout || "[]")), { env }))
      console.log(line);
    return { status: result.status === null ? 1 : result.status };
  } catch {
    // The reading failed: the plain listing is the safe answer.
  }
  return spawnSync(
    process.execPath,
    [script, ...rootArgs, ...(detailRows(env) ? [] : ["--summary"])],
    {
      cwd: ROOT,
      stdio: "inherit",
    },
  );
}

/** Whether a runner update may start now (AC power, an unmetered line): the one rule, scripts/doctor-probes.cjs. */
function runnerUpdateAllowed(root, read = (file) => fs.readFileSync(file, "utf8")) {
  return probes.runnerUpdateAllowed(root, read);
}

/**
 * The runners step: a build (`--once`) only reports one line; a full Doctor run updates an installed runner that is behind
 * (`runners-status.cjs --update`: newest release, health check, rollback on a failed check; it prints UPDATED, KEPT or
 * FAILED per runner), only on AC power and an unmetered line.
 */
function runners(deps = {}) {
  const env = deps.env || process.env;
  const once = deps.once === undefined ? onceMode(env, []) : !!deps.once;
  const run = deps.run || ((args) => node("runners-status.cjs", args, RUNNERS_LABEL)());
  // A report changes nothing on this PC (`changedPc: false`): only an update makes Doctor check the PC again at the end.
  const report = (args) => ({ ...(run(args) || { status: 1 }), changedPc: false });
  if (once) return report(detailRows(env) ? [] : ["--line"]);
  const allowed = (deps.allowed || runnerUpdateAllowed)(deps.root || env.FRIDAY_ROOT || ROOT);
  if (!allowed.ok) {
    (deps.log || console.log)(`${PREFIX} runner update waits: ${allowed.why}`);
    return report(["--line"]);
  }
  return run(["--update"]);
}

/*
 * The ten steps. `phases` is the slice of environment rows a step repairs (a row's `phase`, scripts/check-environment.cjs
 * --json); `rest` takes the rows no other step names. `run` is the step's own check: a `verifier` runs after a repair
 * too, any other body is the repair itself and is skipped when the engine already worked on the slice. `next` is the exact
 * command a failed step records.
 */
const RUNNERS_LABEL = "comparing the local runners with the newest release";
const STEPS = [
  {
    name: "dependencies",
    run: dependencies,
    tier: "blocker",
    phases: ["deps"],
    next: "npm ci",
  },
  {
    name: "environment check and repair",
    // A missing tool or model is a repairable row here; only an environment check that gives no answer fails the step.
    tier: "blocker",
    needsProbe: true,
    phases: [
      "owner",
      "toolchain",
      "electron",
      "runtimes",
      "gpu-libs",
      "engines",
      "service",
      "toolkit",
    ],
    next: "node scripts/check-environment.cjs --json",
  },
  {
    name: "runtime folders and database",
    run: node("init-runtime.cjs", [], "preparing the runtime folders and database"),
    needs: ["runtimes"],
    tier: "blocker",
    stamp: "doctor-runtime",
    phases: ["init-runtime"],
    verifier: true,
    next: "node scripts/init-runtime.cjs",
  },
  // Setup fetched, verified and spoke with these seconds ago (setup-python.cjs); a row that is broken now is repaired here.
  {
    name: "speech, voice and chat models",
    run: models,
    needs: ["runtimes"],
    stamp: "models",
    tallies: ["voice-packs", "voice-models", "local-models", "ollama-models"],
    tallyNoun: "model",
    needsPrefetch: true,
    tier: "notice",
    phases: ["ollama-models", "local-models"],
    next: "node scripts/prefetch-models.cjs",
  },
  {
    name: "voice files load and speak",
    run: node("voice-smoke.cjs", [], "checking that the voice files load and speak"),
    needs: ["runtimes"],
    stamp: "voice-files",
    windowsOnly: true,
    tier: "notice",
    phases: ["voice-runtimes", "voice-packs", "voice-models"],
    verifier: true,
    next: "node scripts/voice-smoke.cjs",
  },
  {
    name: "voice stack: runners, models, packages and connections",
    run: voiceStack,
    needs: ["runtimes"],
    stamp: "voice-stack",
    tier: "notice",
    verifier: true,
    next: "node scripts/voice-stack.cjs --summary",
  },
  // A failed pack download is a notice here as in `npm run setup`: the build fetches the packs again and stops there
  // when that fails too, so Doctor never blocks on it.
  {
    name: "packs that ship inside the EXE",
    run: node("stage-toolchain.cjs", [], "staging the packs that ship inside the EXE"),
    // The packs are the Windows ones (python-embed, node-win): another system stages none and says so.
    windowsOnly: true,
    // Staged minutes ago by setup (stamp exe-packs) or an earlier Doctor on this PC: one line, not the block again.
    stamp: "exe-packs",
    tallies: ["exe-packs"],
    // The tally counts the packs AND the Python wheels fetched (stage-toolchain.cjs stampCounts), with their bytes: "3 files
    // fetched, 0.9 MB", never "3 packs" when all the packs were kept and three wheels arrived.
    tallyNoun: "file",
    tier: "notice",
    phases: ["exe-packs"],
    next: "node scripts/stage-toolchain.cjs",
  },
  {
    name: "main-process dependencies",
    run: node("verify-deps.cjs", [], "checking the main-process dependencies"),
    tier: "blocker",
    stamp: "doctor-main-deps",
    verifier: true,
    next: "node scripts/verify-deps.cjs",
  },
  {
    name: "environment registry",
    run: node("env-registry.cjs", ["repair"], "checking the environment registry"),
    tallies: ["registry"],
    tallyNoun: "component",
    tallyVerb: "repaired",
    tier: "notice",
    stamp: "doctor-registry",
    phases: ["registry", "stamps"],
    rest: true,
    next: "node scripts/env-registry.cjs repair",
  },
  {
    name: "local runners against the newest release",
    // One informational line; the per-runner detail is FRIDAY_VERBOSE=1 (or `node scripts/runners-status.cjs`).
    run: () => runners(),
    tier: "notice",
    phases: ["runners"],
    // The update can swap a runner: the final check probes the PC again after it (never the rows from before it).
    changesPc: true,
    // An update that was rolled back leaves the build in use, and it starts: an optional notice, never an open item that
    // drops the stamps of the other steps or sends the owner to Install Manager. A runner that no longer starts is the
    // required notice of runners-status itself (llamacpp-runtime, runtime:ollama).
    noticeOptional: true,
    next: "node scripts/runners-status.cjs --update",
  },
];

/** What a notice step records when it cannot finish: the kind of item it stands for. */
const NOTICE_KINDS = {
  "packs that ship inside the EXE": "pack",
  "speech, voice and chat models": "model",
  "voice files load and speak": "voice",
  "voice stack: runners, models, packages and connections": "voice",
  "environment registry": "runtime",
};
/** The bare id older runs recorded; a passing step clears it with the current one. */
const legacyNoticeIdOf = (name) =>
  `doctor-${String(name)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")}`;
/** `<kind>:doctor-<step>`, one id scheme with the download steps (scripts/setup-notices.cjs). */
const noticeSlug = (value) =>
  String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
/** Notices that are a plain note (never an unfinished item): the development folder is in use, or the CMD folder replaced another saved folder. */
const NOTE_IDS = new Set(["other:friday-dev-folder", "other:friday-folder"]);
const noticeIdOf = (name) => `${NOTICE_KINDS[name] || "other"}:${legacyNoticeIdOf(name)}`;

/** The notice kind of an environment row, by its phase (the engine records the same kinds). */
function kindOfRow(row) {
  const phase = String((row && row.phase) || "");
  if (/models/.test(phase)) return "model";
  if (/^voice/.test(phase)) return "voice";
  if (phase === "exe-packs") return "pack";
  if (/toolchain|toolkit/.test(phase)) return "tool";
  if (phase === "runtimes" || phase === "gpu-libs") return "package";
  if (/engines|service|runners/.test(phase)) return "runtime";
  return "other";
}

/** A row that needs a repair: not ok, not a planned skip, not switched off (the engine's own rule). */
const isBrokenRow = (row) => !!row && row.ok !== true && row.intentional !== true && !row.skipped;

const BARE_DOCTOR = /^\s*(npm run doctor|node scripts[\\/]doctor\.cjs)\s*$/i;
const MORE_ROWS = 3;

/** `a: x; b: y; c: z; +2 more` - the first three of a list of short texts. */
function firstFew(parts) {
  const shown = parts.slice(0, MORE_ROWS);
  return parts.length > MORE_ROWS ? [...shown, `+${parts.length - MORE_ROWS} more`] : shown;
}

/** The stamp (verified-stamp.cjs) of a step says how long ago it was verified; `by` follows the command that started the run. */
function reusedWhat(row) {
  const age = row.minutes ? `${row.minutes} min ago` : "a moment ago";
  return `verified by ${row.by || "setup"} ${age}`;
}

/** The ms time the run began (the tally of a stage written before it belongs to an earlier run); 0 when unknown. */
function runStartedMs(stamps, root, env) {
  try {
    return typeof stamps.runStartedAt === "function"
      ? stamps.runStartedAt({ ...(root ? { root } : {}), env }) || 0
      : 0;
  } catch {
    return 0;
  }
}

/**
 * What a step's own body changed: the installed items and bytes its stages wrote to the run tally since it began. A stage
 * tally written earlier in this same run is added up by the writer (prefetch-models), so it is taken off the new total; one
 * from an earlier run is replaced by it. Pure.
 */
function tallyDelta(names, before, after, runStarted = 0) {
  let installed = 0;
  let bytes = 0;
  for (const name of names) {
    const now = after && after[name];
    if (!now) continue;
    const was = before && before[name];
    const sameRun = was && Date.parse(was.at) >= runStarted;
    installed += Math.max(
      0,
      (now.counts.installed || 0) - (sameRun ? was.counts.installed || 0 : 0),
    );
    bytes += Math.max(0, (now.counts.bytes || 0) - (sameRun ? was.counts.bytes || 0 : 0));
  }
  return { installed, bytes };
}

/** The text of the WHAT HAPPENED column for one step row. Pure. */
function whatOf(row) {
  if (row.what) return row.what;
  if (row.skipped) return row.reason;
  if (!row.ok) return `exit ${row.status}${row.error ? `: ${row.error}` : ""}`;
  if (row.notice) return "a model or voice item is still open";
  if (row.leftOut) return "checked, nothing to repair";
  if (row.reused) return reusedWhat(row);
  return "checked, nothing to repair";
}

/** One step row of the final table as STATE | STEP | WHAT HAPPENED. */
const stateOf = (row) => {
  // A step this PC has no work for is data (`row.skipped`), never a printed word: the table says KEPT.
  if (row.state) return row.state === "SKIPPED" ? "KEPT" : row.state;
  if (row.skipped) return "KEPT";
  if (row.notice) return "NOTICE";
  return row.ok ? "KEPT" : "STILL BROKEN";
};

const wrapLine = (text, width, indent = 0) =>
  consoleTable
    .wrap(String(text), Math.max(10, width - indent))
    .map((line, at) => `${at === 0 ? "" : " ".repeat(indent)}${line}`);

/** The step table, as lines at the console width. */
function stepTable(rows, env, stream) {
  const width = consoleTable.consoleWidth(env, stream);
  return consoleTable
    .renderTable(
      rows.map((row) => ({ state: stateOf(row), step: row.name, what: whatOf(row) })),
      [
        { key: "state", title: "STATE", cut: "never" },
        { key: "step", title: "STEP", wrap: true },
        { key: "what", title: "WHAT HAPPENED", wrap: true },
      ],
      { width },
    )
    .split("\n");
}

/** What a repair of a slice left, from the engine's ledger rows: the state word, the failure flags and the text. */
function sliceOutcome(rows, { strict }) {
  const by = (state) => rows.filter((row) => row.state === state);
  const broken = by("STILL BROKEN");
  const needs = by("NEEDS YOU");
  const fixed = by("FIXED");
  const skipped = by("SKIPPED");
  const blockerLeft = broken.some((row) => row.blocker === true);
  const open = broken.length + needs.length;
  const say = (row) => `${row.name}: ${row.state === "FIXED" ? row.why || "repaired" : row.why}`;
  const failedRun = blockerLeft || (strict && open > 0);
  // A slice whose only open rows are items the build does not need (a pending restart, a model) is no failure: the closing
  // tally counts them as later items. A pending restart or another item only the owner can finish stays KEPT (it waits for
  // him); a wanted model that is still missing is a NOTICE row (it installs later), and neither counts as a failed step.
  const onlyLater =
    !failedRun &&
    open > 0 &&
    [...broken, ...needs].every(
      (row) =>
        row.blocker !== true &&
        !categories.blocksBuild({
          id: row.id,
          ...(Number.isInteger(row.stage) ? { stage: row.stage } : {}),
        }),
    );
  const wantedLater =
    onlyLater && [...broken, ...needs].some((row) => !setupNotices.isOwnerOnly({ id: row.id }));
  // An optional item that is still open and blocks nothing is a NOTICE (the build goes on), never STILL BROKEN.
  const state = onlyLater
    ? wantedLater
      ? "NOTICE"
      : "SKIPPED"
    : broken.length
      ? failedRun
        ? "STILL BROKEN"
        : "NOTICE"
      : needs.length
        ? "NOTICE"
        : fixed.length
          ? "FIXED"
          : "SKIPPED";
  const lead = {
    "STILL BROKEN": broken,
    NOTICE: [...broken, ...needs],
    FIXED: fixed,
    SKIPPED: onlyLater ? [...broken, ...needs] : skipped,
  }[state];
  const parts = firstFew(lead.map(say));
  const rest = [fixed.length && state !== "FIXED" ? `${fixed.length} fixed` : ""].filter(Boolean);
  const what = `${parts.join("; ")}${rest.length ? ` (${rest.join(", ")})` : ""}`;
  return {
    state,
    what,
    ok: !failedRun && (open === 0 || onlyLater),
    notice: !failedRun && open > 0 && !onlyLater,
    open,
    fixed: fixed.length,
  };
}

/** How long the rows of setup's confirming check stay usable for the Doctor of the same run. */
const ENV_RECORD_MAX_AGE_MS = 30 * 60 * 1000;

/** True when the repair engine attempted anything after `at` (the record of its ledger), so older rows no longer describe the PC. */
function repairedSince(root, at) {
  try {
    const since = Date.parse(at);
    const ledger = doctorFix.readLedger({ root });
    if (!ledger || !Number.isFinite(since)) return false;
    return Object.values(ledger.actions || {}).some(
      (action) => action && action.attempted === true && Date.parse(action.at) > since,
    );
  } catch {
    return false;
  }
}

/**
 * The rows setup's last step (the confirming pass of check-environment.cjs) left in <root>/runtime/env-check.json for THIS
 * run id, or null: another run, no run id, a record older than half an hour, or none at all means "check the PC".
 */
function recordedEnvironment(env = process.env, { root, now = Date.now(), read } = {}) {
  try {
    const base = root || require("./friday-root.cjs").workspaceRootOrDev({ record: false }).root;
    if (!base) return null;
    const record = JSON.parse(
      (read || ((file) => fs.readFileSync(file, "utf8")))(
        path.join(base, "runtime", "env-check.json"),
      ),
    );
    if (record?.schema !== 1 || !Array.isArray(record.rows)) return null;
    // A repair that started after these rows were written changed the PC: the rows are history, check again.
    if (repairedSince(base, record.at)) return null;
    // The same run, young: setup's confirming pass for the Doctor that follows it.
    const runId = runState.currentRunId(env);
    const age = now - Date.parse(record.at);
    if (runId && record.runId === runId && age >= 0 && age < ENV_RECORD_MAX_AGE_MS)
      return record.rows;
    // Any other run (a new window, a reboot): valid while this PC is the one it was written for and nothing was
    // installed, repaired or moved since (scripts/setup-ledger.cjs).
    return setupLedger.envRecordUsable(record, { root: base }) ? record.rows : null;
  } catch {
    return null;
  }
}

/** The rows a repair touched, checked again: verified when the re-check is ok, failed (with what it found) when not. */
function settleRepaired(rows, root) {
  try {
    const items = setupLedger.readLedger({ root }).items;
    for (const row of rows) {
      const item = items[row && row.id];
      if (!item || item.state !== "planned" || item.reason !== "repaired by Doctor") continue;
      setupLedger.setItem(
        row.id,
        row.ok === true
          ? { state: "verified", stage: "doctor", kind: "row", version: String(row.found || "") }
          : {
              state: "failed",
              stage: "doctor",
              kind: "row",
              reason: String(row.found || "still broken"),
            },
        { root },
      );
    }
  } catch {
    /* the ledger is a record, not a gate */
  }
}

/** Leaves the rows of a full check where the next Doctor or build finds them (best effort). */
function recordEnvironment(rows, env = process.env, { root, now = Date.now() } = {}) {
  try {
    const base = root || require("./friday-root.cjs").workspaceRootOrDev({ record: false }).root;
    if (!base || !Array.isArray(rows)) return;
    require("./atomic-json.cjs").atomicWriteJson(
      path.join(base, "runtime", "env-check.json"),
      {
        schema: 1,
        runId: runState.currentRunId(env) || "",
        pc: setupLedger.currentPc(base),
        at: new Date(now).toISOString(),
        rows,
      },
      { space: 0, newline: false },
    );
  } catch {
    /* the next Doctor checks the PC itself */
  }
}

/**
 * The answer of `check-environment.cjs --json` as { ok, rows, reason? } from what the child produced (`result`) or why
 * it did not (`cause`). Never throws; ok is false when the check gave no answer.
 */
function parseProbe(result, cause) {
  // Why it gave no answer: the last line the check said on stderr, else how it ended.
  const reasonOf = (why) => {
    const cause = doctorFix.firstCause((result && result.stderr) || "");
    if (cause) return cause.slice(0, 200);
    if (result && result.error) return String(result.error.message || result.error).slice(0, 200);
    if (result && result.status) return `exit ${result.status}`;
    return why ? String((why && why.message) || why).slice(0, 200) : "";
  };
  let parsed;
  const text = String((result && result.stdout) || "");
  try {
    parsed = JSON.parse(text);
  } catch (why) {
    // A stray line before the document must not hide the rows: parse from the first line that opens it.
    const start = text.search(/^\{/m);
    try {
      if (start <= 0) throw why;
      parsed = JSON.parse(text.slice(start));
    } catch {
      return { ok: false, rows: [], reason: reasonOf(why) };
    }
  }
  return Array.isArray(parsed && parsed.rows)
    ? { ok: true, rows: parsed.rows }
    : { ok: false, rows: [], reason: reasonOf(cause) };
}

/**
 * Probes `check-environment.cjs --json`: { ok, rows }. Never throws; ok is false when the check gave no answer. A
 * `run` is the synchronous runner (tests); without one the check runs under the live line (`probeEnvironmentLive`).
 */
function probeEnvironment(env = process.env, run = spawnSync) {
  try {
    const result = run(
      process.execPath,
      [path.join(ROOT, "scripts", "check-environment.cjs"), "--json"],
      {
        cwd: ROOT,
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
        timeout: 10 * 60_000,
        env: { ...env },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    return parseProbe(result);
  } catch (error) {
    return { ok: false, rows: [], reason: String((error && error.message) || error).slice(0, 200) };
  }
}

/** The same probe without blocking the console: a spinner row with the elapsed time (or the activity line in a log) runs beside it. */
async function probeEnvironmentLive(env = process.env) {
  try {
    const result = await captureLive(
      "checking the environment",
      path.join(ROOT, "scripts", "check-environment.cjs"),
      ["--json"],
      { env },
    );
    return parseProbe(result);
  } catch (error) {
    return { ok: false, rows: [], reason: String((error && error.message) || error).slice(0, 200) };
  }
}

/** Ctrl+C as a step's child reports it: 130, a SIGINT, or the Windows status STATUS_CONTROL_C_EXIT (0xC000013A). */
const interruptedBy = (result) => !!result && doctorFix.isCtrlC(result);

/**
 * Clears the notice of every row that is fine now: the ids the row can be recorded under are its own id, the slug of its
 * name, and either one with a kind in front (`engines:ollama`). A row that is only skipped or off on purpose keeps its
 * notice. `clearNotice` is the notice store's. Returns the ids it cleared.
 */
function clearSettledNotices(rows, notices, clearNotice, root) {
  const slug = (value) =>
    String(value || "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
  const settled = new Set();
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || row.ok !== true || row.skipped || row.intentional === true) continue;
    for (const id of [row.id, slug(row.name), ...(doctorFix.ROW_NOTICE_IDS[row.id] || [])])
      if (id) settled.add(id);
  }
  const cleared = [];
  for (const entry of Array.isArray(notices) ? notices : []) {
    const id = String((entry && entry.id) || "");
    if (!id || (!settled.has(id) && !settled.has(id.replace(/^[a-z-]+:/, "")))) continue;
    clearNotice(id, root ? { root } : undefined);
    cleared.push(id);
  }
  return cleared;
}

/** One turn of the event loop: a SIGINT that arrived while spawnSync blocked it is delivered before the check. */
const tick = () => new Promise((resolve) => setImmediate(resolve));

/**
 * Run every step in order (later steps still run after a failure, so one pass reports everything) and print the final
 * table. A step probes its slice of the environment rows and repairs the broken ones through the fix engine (once per
 * item per run); its own check runs when nothing was repaired (or after a repair, for a `verifier`). A step is a `blocker`
 * unless it says `tier: "notice"`; a failed notice step is recorded with its exact next action and does not fail the run
 * (FRIDAY_SETUP_STRICT=1 makes it fail again). Resolves { ok, rows, notices, ledger, interrupted }.
 *
 * `deps`: `readNotices` / `recordNotice` / `clearNotice` are the one notice record (scripts/setup-notices.cjs; a caller
 * that passes none keeps the run free of any file), `stamps` the verified-stamp record, `root` the FRIDAY folder, `probe`
 * (-> EnvRow[]) and `engine` (the fix engine) and `engineDeps` for tests, `once` and `runId` from `runCommand`.
 */
async function runDoctor(steps = STEPS, log = console.log, env = process.env, deps = {}) {
  const { recordNotice, clearNotice } = deps;
  const root = deps.root;
  // A candidate or training-kit item is "optional, not installed" while its switch is off: never open, never a NOTICE.
  const readNotices = deps.readNotices
    ? () => probes.withoutOptionalGroups(deps.readNotices(root), env)
    : null;
  const platform = deps.platform || process.platform;
  const strict = setupNotices.isStrict(env);
  const once = deps.once === undefined ? onceMode(env, []) : !!deps.once;
  // `deps.stamps` is the verified-stamp record (scripts/verified-stamp.cjs); a step with no `stamp` never touches it.
  const stamps = deps.stamps || verifiedStamp;
  const full =
    String(env.FRIDAY_DOCTOR_FULL || "") === "1" || String(env.FRIDAY_FORCE || "") === "1";
  const by = startedBy(env);
  const engine = deps.engine || doctorFix;
  const runId = deps.runId || runState.currentRunId(env) || `doctor-${process.pid}-${Date.now()}`;
  const width = consoleTable.lineWidth(env, deps.stream);
  const out = (text, indent = 2) => {
    for (const line of wrapLine(text, width, indent)) log(line);
  };
  const say = (text) => {
    for (const line of consoleTable.say(text, { width }).split("\n")) log(line);
  };
  const interrupted = () => (deps.isInterrupted ? deps.isInterrupted() : false);
  setupNotices.resetListed();

  // The environment rows, probed on first use and again after a repair changed something.
  let cache = null;
  // True once a step body that changes the PC ran: the final check then probes the PC again.
  let pcChanged = false;
  const probeFresh = async () => {
    if (deps.probe) {
      try {
        const rows = await deps.probe();
        return { ok: Array.isArray(rows), rows: Array.isArray(rows) ? rows : [] };
      } catch {
        return { ok: false, rows: [] };
      }
    }
    // The first look of a run that setup just checked reuses setup's rows; a look after a repair (the cache was
    // dropped) and a Doctor started alone always check the PC again.
    if (!reuseSpent) {
      reuseSpent = true;
      const rows = recordedEnvironment(env, { root, ...(deps.now ? { now: deps.now() } : {}) });
      if (rows) return { ok: true, rows };
    }
    const probed = deps.probeRun
      ? probeEnvironment(env, deps.probeRun)
      : await probeEnvironmentLive(env);
    if (probed.ok && root) recordEnvironment(probed.rows, env, { root });
    return probed;
  };
  let reuseSpent = false;
  const rowsNow = async () => {
    if (!cache) {
      cache = await probeFresh();
      if (root && cache.ok) settleRepaired(cache.rows, root);
    }
    return cache;
  };
  const claimed = new Set(steps.flatMap((step) => step.phases || []));
  const sliceOf = (step, rows) =>
    rows.filter((row) => {
      const phase = String(row.phase || "");
      return (step.phases || []).includes(phase) || (step.rest && !claimed.has(phase));
    });

  // What the Windows window and system say (administrator or standard, a restart waiting): read once, on Windows only.
  let winFacts = null;
  const windowsFacts = () => {
    if (!winFacts) {
      try {
        winFacts = (deps.windowsState || probes.windowsState)({ platform });
      } catch {
        winFacts = {};
      }
    }
    return winFacts;
  };
  const engineCtx = {
    runId,
    mode: once ? "once" : "full",
    platform,
    env,
    strict,
    ...(root ? { root } : {}),
    ...(platform === "win32"
      ? {
          ...(windowsFacts().admin === null || windowsFacts().admin === undefined
            ? {}
            : { admin: windowsFacts().admin }),
          ...(windowsFacts().restartPending === null || windowsFacts().restartPending === undefined
            ? {}
            : { restartPending: windowsFacts().restartPending }),
          ...(windowsFacts().restartReasons?.length
            ? { restartReasons: windowsFacts().restartReasons }
            : {}),
        }
      : {}),
  };
  const engineDeps = {
    log: (line) => out(String(line), 2),
    probe: async (ids) => {
      const now = await probeFresh();
      // A check that crashed or gave no answer is told with its cause (never "could not re-check").
      if (!now.ok) throw new Error(now.reason || "the environment check gave no answer");
      return Array.isArray(ids) && ids.length
        ? now.rows.filter((row) => ids.includes(row.id))
        : now.rows;
    },
    isInterrupted: interrupted,
    reach: (hosts) => probes.reachSync(hosts, { settle: [4000, 10000] }),
    ...(deps.engineDeps || {}),
  };
  let ledger = null;

  const rows = [];
  // The environment rows each repaired step looked at (a step row is settled when every one of them is fine at the end).
  const sliceIdsByRow = new Map();
  let stop = false;
  for (let index = 0; index < steps.length && !stop; index += 1) {
    const step = steps[index];
    say(`doctor ${index + 1}/${steps.length}: ${step.name}`);
    const base = { name: step.name, ok: true, status: 0, error: "" };
    const skip = (reason) => {
      say(reason);
      rows.push({ ...base, skipped: true, reason });
    };
    // The models are only repaired when setup's prefetch is on: FRIDAY_PREFETCH=0 (or a hosted run that did not opt in)
    // plans no model job, so the row says so instead of claiming a check.
    if (step.needsPrefetch && !prefetchRan(env)) {
      skip("FRIDAY_PREFETCH=0: the models are not fetched or checked here");
      continue;
    }
    // A Windows-only check (the voice smoke needs the staged Windows voice files) is not run on another system and is
    // not reported as passed: FRIDAY_VOICE_SMOKE=1 forces it, as it does in the check itself.
    const bodySkipped =
      !!step.windowsOnly && platform !== "win32" && env.FRIDAY_VOICE_SMOKE !== "1";

    // 0. A step that needs another phase (the folders and the database, the models and the voice files need the isolated
    // Python) does not run while that phase is still broken: it waits and names the real blocker's next action.
    if (step.needs && step.needs.length) {
      const seen = await rowsNow();
      // Only a row the build needs (required or a blocker) holds a later step back: a notice of that phase (a pip check
      // note, a pending-repair mark the app clears itself, a build that differs from the plan) never turns the next
      // step into a failure.
      const blocking = seen.ok
        ? seen.rows.filter(
            (row) =>
              isBrokenRow(row) &&
              (row.required === true || row.blocker === true) &&
              step.needs.includes(String(row.phase || "")),
          )
        : [];
      if (blocking.length) {
        const first = blocking[0];
        const why = `waits for ${first.name || first.id}: ${String(first.found || "it is not fixed yet")}`;
        const nextWords = String(first.fix || "").trim();
        const waits = {
          ...base,
          ok: false,
          status: 1,
          waiting: true,
          error: `${why}${nextWords ? `. Next: ${nextWords}` : ""}`.slice(0, 300),
          what: `waits for ${first.name || first.id}${nextWords ? `. Next: ${nextWords}` : ""}`,
          ...(step.tier === "notice" && !strict ? { notice: true } : {}),
        };
        say(waits.what);
        rows.push(waits);
        continue;
      }
    }

    // 1. The slice of this step: probed now, repaired once through the engine.
    let slice = [];
    let probeFailed = false;
    let probeReason = "";
    if (step.phases && step.phases.length) {
      const seen = await rowsNow();
      probeFailed = !seen.ok;
      probeReason = String(seen.reason || "");
      const own = seen.ok ? sliceOf(step, seen.rows) : [];
      slice = own.filter(isBrokenRow);
      // The environment step prints one line when all is fine, as step 11 of setup does: a step that says nothing looks stopped.
      // The count is the rows that pass and are asked of this PC (`environmentCounts`, the rule of setup's step 11): a row
      // that is informational, off on this run or left out by the plan is not counted as ready.
      // It names its slice and the whole-PC count beside it: setup's step 11 counts every row, this step a slice.
      if (step.needsProbe && seen.ok && !slice.length)
        out(probes.environmentStepLine(own, seen.rows, step.phases));
    }
    if (bodySkipped && !slice.length) {
      skip("Windows only; nothing was run on this system");
      continue;
    }
    let outcome = null;
    let engineError = "";
    if (slice.length) {
      try {
        ledger = await engine.runFixes(slice, engineCtx, engineDeps);
        cache = null;
        // A repair can create what another repair of this step then fixes (the venv it just made lacks the GPU build of ONNX
        // Runtime and the CUDA libraries, which only count once Python exists): the rows that are broken NOW and were not in
        // the slice are repaired once more, in the same run and ledger. One extra pass, never a loop.
        try {
          const now = await rowsNow();
          if (now.ok) {
            const had = new Set(slice.map((row) => row.id));
            const later = sliceOf(step, now.rows)
              .filter(isBrokenRow)
              .filter((row) => !had.has(row.id));
            if (later.length) {
              ledger = await engine.runFixes(later, engineCtx, engineDeps);
              cache = null;
              slice = [...slice, ...later];
            }
          }
        } catch (error) {
          if (error && (error.code === "SIGINT" || error.exitCode === 130)) throw error;
        }
        // What the repair touched is checked again; nothing else is marked.
        if (root)
          setupLedger.touch(
            slice.map((row) => row.id),
            { root, reason: "repaired by Doctor" },
          );
      } catch (error) {
        if (error && (error.code === "SIGINT" || error.exitCode === 130)) {
          ledger = error.ledger || ledger;
          stop = true;
          rows.push({ ...base, ok: false, status: 130, error: "stopped by Ctrl+C" });
          continue;
        }
        engineError = String((error && error.message) || error);
      }
      if (ledger && !engineError) {
        const mine = ledger.rows.filter((entry) => slice.some((row) => row.id === entry.id));
        outcome = sliceOutcome(mine, { strict });
      }
    }
    const repaired = !!slice.length;

    // 2. A step nothing was repaired in: verified minutes ago (a fresh stamp) or its own check.
    // The ledger replaces the clock where it knows the stage: the stamp is trusted while this PC is the one it was made
    // for and every item of the stage is verified and still on disk; else the short window stays.
    const ledgerKnows = !!root && !!step.phases && setupLedger.stageIntact(step.phases, { root });
    const hit =
      step.stamp && !full && !repaired
        ? stamps.fresh(
            step.stamp,
            ledgerKnows ? Number.MAX_SAFE_INTEGER : verifiedStamp.DEFAULT_MINUTES,
          )
        : null;
    if (hit) {
      const credited = { ...hit, by: verifiedByLabel(env) };
      out(stamps.line ? stamps.line(credited) : verifiedStamp.line(credited));
      rows.push({ ...base, reused: true, by: verifiedByLabel(env), minutes: hit.minutes });
      continue;
    }

    // What the step's own body really did is read from the run tally it leaves (installed items and bytes), so the table says
    // DONE for a step that fetched or repaired something and KEPT only for a step that changed nothing.
    const tallyRoot = root || undefined;
    const readTally = (since = "") =>
      step.tallies && typeof stamps.readTally === "function"
        ? stamps.readTally({
            ...(tallyRoot ? { root: tallyRoot } : {}),
            ...(since ? { since } : {}),
          })
        : {};
    const tallyBefore = readTally();
    const stepStarted = Date.now();
    let status = 0;
    let error = engineError;
    const runBody =
      !bodySkipped &&
      typeof step.run === "function" &&
      (!repaired || step.verifier) &&
      !(outcome && !outcome.ok && !outcome.notice) &&
      !engineError;
    if (runBody) {
      try {
        const result = await step.run();
        // A body that can change the PC (a runner update) makes every later look probe the PC again.
        if (step.changesPc && !(result && result.changedPc === false)) {
          cache = null;
          pcChanged = true;
        }
        status = result && typeof result.status === "number" ? result.status : 1;
        if (result && result.error) error = String(result.error.message || result.error);
        await tick();
        if (interruptedBy(result) || interrupted()) {
          stop = true;
          rows.push({ ...base, ok: false, status: 130, error: "stopped by Ctrl+C" });
          continue;
        }
      } catch (err) {
        status = 1;
        error = String((err && err.message) || err);
      }
    } else if (engineError) {
      status = 1;
    }
    await tick();
    if (interrupted()) {
      stop = true;
      rows.push({ ...base, ok: false, status: 130, error: "stopped by Ctrl+C" });
      continue;
    }

    // 3. The row of the table.
    const bodyOk = status === 0;
    const next = step.next || "node scripts/doctor.cjs --force";
    let row;
    if (outcome && (!outcome.ok || outcome.fixed || !bodyOk)) {
      row = {
        ...base,
        engine: true,
        state: outcome.state,
        what: outcome.what,
        ok: outcome.ok,
        notice: outcome.notice,
      };
      if (outcome.ok && !bodyOk) {
        const notice = step.tier === "notice" && !strict;
        Object.assign(row, {
          state: notice ? "NOTICE" : "STILL BROKEN",
          what: `${outcome.what}; the check after it: exit ${status}${error ? `: ${error}` : ""}`,
          ok: false,
          notice,
          verifierFailed: true,
          error,
        });
      }
      row.status = row.ok ? 0 : status || 1;
    } else if (!bodyOk) {
      const notice = step.tier === "notice" && !strict;
      row = {
        ...base,
        ok: false,
        status,
        error,
        ...(notice ? { notice: true } : {}),
        what: `exit ${status}${error ? `: ${error}` : ""}. Next: ${next}`,
      };
    } else if (probeFailed && step.needsProbe) {
      row = {
        ...base,
        ok: false,
        status: 1,
        error: `the environment check gave no answer${probeReason ? `: ${probeReason}` : ""}`,
        what: `the environment check gave no answer${probeReason ? `: ${probeReason}` : ""}. Next: ${next}`,
      };
    } else {
      row = {
        ...base,
        ...(outcome
          ? {
              engine: true,
              state: outcome.state === "NOTICE" && outcome.ok ? "NOTICE" : "SKIPPED",
              what: outcome.what,
            }
          : {}),
      };
      const did = step.tallies
        ? tallyDelta(
            step.tallies,
            tallyBefore,
            readTally(stepStarted - 1000),
            runStartedMs(stamps, root, env),
          )
        : null;
      if (did && did.installed > 0)
        Object.assign(row, {
          state: "DONE",
          what: `${consoleTable.countText(did.installed, step.tallyNoun || "item")} ${step.tallyVerb || "fetched"}${did.bytes > 0 ? `, ${consoleTable.formatBytes(did.bytes)}` : ""}`,
        });
    }
    rows.push(row);
    if (repaired)
      sliceIdsByRow.set(
        row,
        slice.map((item) => item.id),
      );
    if (outcome && outcome.state === "SKIPPED" && row.ok && !row.reused) row.skipped = true;

    // 4. The stamp (only a clean pass is stamped), and the notice of an item that did not finish.
    if (step.stamp && !row.skipped) {
      // A step that left a wanted item for later is no clean pass: it gets no stamp.
      let clean = row.ok && !row.notice && !(row.engine && row.state === "NOTICE");
      try {
        if (clean && readNotices) clean = !readNotices().some(setupNotices.isRealFailure);
      } catch {
        clean = false;
      }
      if (clean) stamps.record(step.stamp, { by });
      else if (stamps.clear) stamps.clear(step.stamp);
    }
    if (step.tier === "notice" || (once && !row.ok && !outcome)) {
      const id = noticeIdOf(step.name);
      if (row.ok && !outcome && clearNotice) {
        clearNotice(id);
        clearNotice(legacyNoticeIdOf(step.name));
      }
      // A repaired item whose check after the repair failed is recorded too (the engine knows only the repair).
      if (!row.ok && (!outcome || row.verifierFailed) && (row.notice || once) && recordNotice)
        recordNotice(
          {
            id,
            kind: NOTICE_KINDS[step.name] || "other",
            label: step.name,
            reason: `exit ${row.status}${row.error ? `: ${row.error}` : ""}`.slice(0, 280),
            repair: next,
            ...(step.noticeOptional ? { optional: true } : {}),
          },
          { print: false, ...(root ? { root } : {}) },
        );
    }
  }
  const interruptedRun = stop;

  // The FINAL look at the PC, before anything is told: a row an earlier step recorded as open that a later step (or the owner)
  // repaired is settled here, so the closing table, the notices and the verdict never list what is fine now.
  if (!stop && ledger && typeof engine.reconcileLedger === "function") {
    try {
      const last = await rowsNow();
      if (last.ok) {
        const { settled } = engine.reconcileLedger(ledger, last.rows);
        if (settled.length) {
          if (typeof engine.writeLedger === "function")
            engine.writeLedger(ledger, root ? { root } : {});
          for (const row of rows) {
            const ids = sliceIdsByRow.get(row);
            if (
              ids &&
              !row.ok &&
              !row.skipped &&
              ids.every(
                (id) =>
                  settled.includes(id) ||
                  last.rows.some(
                    (r) => r.id === id && (r.ok === true || r.intentional === true || r.skipped),
                  ),
              )
            ) {
              Object.assign(row, {
                ok: true,
                status: 0,
                notice: false,
                state: "FIXED",
                error: "",
                what: "repaired (fine at the final check)",
              });
            }
          }
        }
      }
    } catch {
      /* the ledger stays as the engine wrote it */
    }
  }

  // What the engine settled: a repaired item clears its notice; one that is still open is recorded with its exact next
  // action when the engine did not already (the engine's own record keeps its kind).
  const ledgerRows = ledger && Array.isArray(ledger.rows) ? ledger.rows : [];
  const known = new Set(
    readNotices
      ? (() => {
          try {
            return readNotices().map((entry) => entry.id);
          } catch {
            return [];
          }
        })()
      : [],
  );
  for (const item of ledgerRows) {
    if (item.state === "FIXED") {
      if (clearNotice) clearNotice(item.id, { ...(root ? { root } : {}) });
    } else if (recordNotice && !known.has(item.id) && item.state !== "SKIPPED") {
      recordNotice(
        {
          id: item.id,
          kind: kindOfRow(item),
          label: item.name,
          reason: item.why || "still broken",
          repair:
            item.next && !BARE_DOCTOR.test(item.next) ? item.next : "see Install Manager / Models",
          owner: item.state === "NEEDS YOU",
          state: item.state === "NEEDS YOU" ? "needs-you" : "failed",
        },
        { print: false, ...(root ? { root } : {}) },
      );
    }
  }

  // An item that is fine now (installed by hand, in Install Manager, or by an earlier run) no longer stays open.
  if (!stop && readNotices && clearNotice) {
    try {
      const final = await rowsNow();
      if (final.ok) clearSettledNotices(final.rows, readNotices(), clearNotice, root);
    } catch {
      /* a notice that cannot be cleared stays; the next run tries again */
    }
  }

  // A reused row is not KEPT while a speech, voice or chat item is still open at the end of the run.
  // Only a real failure counts: an item that is off by default or optional (a skip on purpose) is not a fault, and a row
  // that stays KEPT says how many such items were left out.
  const modelItems = readNotices
    ? setupNotices
        .dedupeNotices(readNotices())
        .filter((entry) => entry.kind === "model" || entry.kind === "voice")
    : [];
  const itemOpen = modelItems.some(setupNotices.isRealFailure);
  const leftOut = modelItems.filter((entry) => !setupNotices.isRealFailure(entry)).length;
  for (const row of rows) {
    // Only a step that stands for a model or a voice item reflects those notices: the packs row (and every other reused
    // row) shows its own verified result, never another step's open item.
    const modelRow = ["model", "voice"].includes(NOTICE_KINDS[row.name]);
    if (!modelRow || row.skipped || !row.ok || row.engine) continue;
    if (itemOpen && row.reused) {
      if (strict) {
        Object.assign(row, { ok: false, status: 1, error: "a model or voice item is still open" });
      } else {
        row.notice = true;
      }
    } else if (leftOut && !itemOpen) {
      row.leftOut = leftOut;
    }
  }

  if (interruptedRun) {
    say("Doctor stopped by Ctrl+C; what was tried is on record, and a second run continues.");
    return { ok: false, rows, notices: [], ledger, interrupted: true };
  }

  // Every row carries the words of its table line (the build and the tests read them).
  for (const row of rows) {
    row.state = stateOf(row);
    row.what = whatOf(row);
  }
  const failed = rows.filter((row) => !row.ok && !row.notice);
  const noticed = rows.filter((row) => row.notice);
  log("");
  log("FRIDAY Doctor");
  for (const line of stepTable(rows, env, deps.stream)) log(line);
  log("-".repeat(width));
  const openLedger = ledgerRows.filter((item) => item.state !== "FIXED");
  const open = readNotices
    ? readNotices()
    : noticed.map((row) => ({
        id: noticeIdOf(row.name),
        label: row.name,
        reason: `step ended with exit ${row.status}`,
      }));
  // ONE list of open items feeds every count and every sentence below: each item once, with its blocker flag. A plain
  // note (the development folder is in use) is told as a note, never counted as unfinished.
  const everyOpen = setupNotices.dedupeNotices(open);
  const noteLines = everyOpen.filter((entry) => NOTE_IDS.has(entry.id));
  const items = everyOpen.filter(
    (entry) => setupNotices.isRealFailure(entry) && !NOTE_IDS.has(entry.id),
  );
  const lower = (value) => String(value || "").toLowerCase();
  const blockerItems = new Set();
  const addItem = (ids, label, entry, blocks) => {
    const known = new Set(ids.map(lower));
    let found = items.find(
      (item) => known.has(lower(item.id)) || lower(item.label) === lower(label),
    );
    if (!found) {
      found = setupNotices.dedupeNotices([entry])[0];
      if (found) items.push(found);
    }
    if (found && blocks) blockerItems.add(found);
  };
  for (const item of ledgerRows) {
    if (item.state !== "STILL BROKEN" && item.state !== "NEEDS YOU") continue;
    addItem(
      [item.id, noticeSlug(item.name), ...(doctorFix.ROW_NOTICE_IDS[item.id] || [])],
      item.name,
      {
        id: item.id,
        label: item.name,
        reason: item.why || "still broken",
        state: item.state === "NEEDS YOU" ? "needs-you" : "failed",
        ...(item.stage ? { stage: item.stage } : {}),
      },
      item.state === "STILL BROKEN" && item.blocker === true,
    );
  }
  // The step rows the engine did not account for: a failed step, or a check after a repair that failed.
  const optionalStep = (name) =>
    steps.some((step) => step.name === name && step.noticeOptional === true);
  for (const row of rows) {
    if ((row.ok && !row.notice) || row.skipped || (row.engine && !row.verifierFailed)) continue;
    // An optional notice (a runner update that was rolled back) is told in its row, never counted as an open item.
    if (row.notice && optionalStep(row.name)) continue;
    addItem(
      [noticeIdOf(row.name)],
      row.name,
      {
        id: noticeIdOf(row.name),
        label: row.name,
        reason: row.error || row.what || `step ended with exit ${row.status}`,
        state: row.notice ? "notice" : "failed",
      },
      !row.ok && !row.notice,
    );
  }
  // The verdict is judged on a FINAL check of the PC, not on the step rows: a required row still open (or a final check that
  // crashed) blocks the build whatever the steps said.
  let finalProbe = null;
  // The rows of this run's last probe stand when nothing was repaired after it; after a repair (or a runner update) the PC
  // is checked again.
  if (!stop && (cache || ledger || pcChanged)) {
    try {
      finalProbe = await rowsNow();
    } catch {
      finalProbe = { ok: false, rows: [], reason: "the final check could not start" };
    }
  }
  if (finalProbe && !finalProbe.ok) {
    addItem(
      ["environment-check"],
      "Environment check",
      {
        id: "environment-check",
        label: "Environment check",
        reason: `the final check crashed: ${finalProbe.reason || "no answer"}`,
        state: "failed",
        stage: 11,
      },
      true,
    );
  } else if (finalProbe) {
    for (const row of finalProbe.rows) {
      if (!isBrokenRow(row) || !doctorFix.requiredRow(row)) continue;
      addItem(
        [row.id],
        row.name || row.id,
        {
          id: row.id,
          label: row.name || row.id,
          reason:
            [row.found && `found ${row.found}`, row.want && `want ${row.want}`]
              .filter(Boolean)
              .join(", ") || "still not ok",
          repair: doctorFix.afterAttemptNext(null, engineCtx, [], row),
          state: row.owner === true ? "needs-you" : "failed",
          ...(Number.isInteger(row.setupStep) ? { stage: row.setupStep } : {}),
        },
        true,
      );
    }
  }
  // A REQUIRED item (scripts/setup-readiness.cjs: the build or the app cannot work without it) that is still open after the
  // repair is a blocker whatever flag the repair step set; an item FRIDAY installs later is never one.
  // A phase the environment switched off (FRIDAY_PREFETCH=0, a hosted run without =1) planned nothing, so its items are later.
  const phaseEnv = prefetchRan(env) ? env : { ...env, FRIDAY_PREFETCH: "0" };
  for (const item of items) {
    const state = setupNotices.itemState(item);
    if ((state === "FAILED" || state === "NEEDS YOU") && categories.blocksBuild(item, phaseEnv))
      blockerItems.add(item);
  }
  const blockerList = [...blockerItems];
  // What FRIDAY installs later (models, optional tools, voice packs) is its own short list: never a notice, never counted
  // with the notices or the blockers, never a reason to run a command here.
  const laterItems = items.filter(
    (item) => !blockerItems.has(item) && !categories.blocksBuild(item, phaseEnv),
  );
  const openItems = items.filter((item) => !laterItems.includes(item));
  // The closing table: its LATER line counts the items the later list below prints (each once, an owner-only one apart).
  if (openLedger.length && typeof engine.closingTable === "function") {
    log("");
    for (const line of engine
      .closingTable(ledger, {
        width: consoleTable.consoleWidth(env, deps.stream),
        optionalAsNotice: !strict,
        byCategory: true,
        later: setupNotices
          .dedupeNotices(laterItems)
          .filter((item) => !setupNotices.isOwnerOnly(item)).length,
      })
      .split("\n"))
      log(line);
  }
  const noticeCount = openItems.length - blockerList.length;
  const leftItems = laterItems.length;
  const header = [
    blockerList.length
      ? `${consoleTable.countText(blockerList.length, "blocker")} still broken`
      : "",
    noticeCount ? consoleTable.countText(noticeCount, "notice") : "",
  ]
    .filter(Boolean)
    .join(", ");
  const listHeader = `${PREFIX} ${header} open:`;
  for (const line of setupNotices.summaryLinesOnce(openItems, {
    env,
    owner: "doctor",
    header: listHeader,
    byCategory: true,
  }))
    log(line);
  // Inside the build or setup the owner prints the later list once, at its own end.
  if (setupNotices.ownsSummary("doctor", env))
    for (const line of setupNotices.laterLines(laterItems, { env })) log(line);
  for (const note of noteLines) log(`${PREFIX} Note: ${note.reason}`);
  // One information line, never a row, a notice or a blocker: it changes no verdict and no exit code.
  try {
    const older = require("../electron/update-record.cjs").staleLine({
      root: path.resolve(__dirname, ".."),
    });
    if (older) log(`${PREFIX} Info: ${older}`);
  } catch {
    /* an unreadable record is no reason to say anything */
  }
  const blockers = typeof engine.blockersLeft === "function" ? engine.blockersLeft(ledger) : 0;
  const summary = (text) => {
    const [first = "", ...rest] = wrapLine(text, width, 2);
    log(first);
    for (const line of rest) log(line);
  };
  // A blocker that is still broken fails the run, even when every step row passed: PASS and STILL BROKEN never coexist.
  if (failed.length || blockers || blockerList.length) {
    // A short verdict: the count, the first three blockers and the first three things left; the full list is the table above.
    const names = blockerList.length
      ? blockerList.map((item) => item.label)
      : failed.map((r) => r.name);
    const more = (list, shown) =>
      list.length > shown ? ` (+${list.length - shown} more; the full list is above)` : "";
    summary(`DOCTOR FAIL - ${header || "nothing finished"}: ${firstFew(names).join(", ")}`);
    // What Doctor tried (every way of every entry it ran) and what is left for the owner: never "run Doctor or setup again".
    const tried = [
      ...new Set(
        Object.values((ledger && ledger.actions) || {}).flatMap((action) =>
          (Array.isArray(action && action.attempts) ? action.attempts : []).map((a) => a.label),
        ),
      ),
    ];
    const left = (blockerList.length ? blockerList : []).map((item) => {
      const what = String(item.repair || item.next || "").trim();
      return `${item.label}${item.reason ? ` (${String(item.reason).slice(0, 80)})` : ""}${what ? ` -> ${what}` : ""}`;
    });
    summary(
      `DOCTOR: NOT READY FOR BUILD: Doctor tried: ${tried.length ? `${tried.slice(0, 4).join("; ")}${more(tried, 4)}` : "nothing that could change it here"}. What is left needs you: ${left.length ? `${left.slice(0, MORE_ROWS).join("; ")}${more(left, MORE_ROWS)}` : failed.map((r) => r.name).join(", ")}.${once ? " The build stops before it packages anything." : ""}`,
    );
  } else if (leftItems) {
    const laterWords = (list, count) => {
      const owner = list.filter((item) => setupNotices.isOwnerOnly(item)).length;
      if (!owner)
        return `${count === 1 ? "installs" : "install"} later from ${setupNotices.WHERE}.`;
      if (owner === count) return `${count === 1 ? "waits" : "wait"} for you (listed above).`;
      return `${count === 1 ? "waits" : "wait"} for you or ${count === 1 ? "installs" : "install"} later (listed above).`;
    };
    summary(
      `DOCTOR PASS - FRIDAY is ready to build and run: every required item is fine. ${consoleTable.countText(leftItems)} ${laterWords(laterItems, leftItems)}`,
    );
  } else {
    summary("DOCTOR PASS - FRIDAY is ready to test, build and run.");
  }
  if (once && noticeCount)
    say(
      `The build continues; ${consoleTable.countText(noticeCount, "notice")} ${noticeCount === 1 ? "stays" : "stay"} open.`,
    );
  return {
    ok: failed.length === 0 && blockers === 0 && blockerList.length === 0,
    rows,
    notices: open,
    ledger,
    interrupted: false,
    left: leftItems,
    // What this run printed as still broken and blocking: runCommand keeps it in the readiness record of this PC.
    blockerItems: blockerList.map((item) => ({
      id: String(item.id || ""),
      label: String(item.label || item.id || ""),
      next: String(item.repair || item.next || ""),
      stage: Number(item.stage) || 0,
    })),
  };
}

/**
 * The command: `doctor.cjs [--once] [--force]`. Joins the run id of the build (scripts/run-state.cjs), runs the steps and
 * resolves { exitCode, ok, ... }. `--once` exits 0 whatever is left (130 on Ctrl+C) and a second `--once` in the same run
 * prints the ledger and starts nothing; plain exits 1 only when a blocker is still broken.
 */
async function runCommand(argv = process.argv.slice(2), env = process.env, deps = {}) {
  const log = deps.log || console.log;
  const once = onceMode(env, argv);
  if (once) env.FRIDAY_DOCTOR_ONCE = "1";
  const root = deps.root;
  // The FRIDAY folder for every child the steps and the repairs start (the Ollama server Doctor starts reads its plan settings
  // from it); prefetch-models and prefetch-toolkit export it the same way.
  if (!root && env === process.env && !String(env.FRIDAY_ROOT || "").trim()) {
    try {
      const found = require("./friday-root.cjs").workspaceRootOrDev({ record: false }).root;
      if (found) env.FRIDAY_ROOT = found;
    } catch {
      /* the children find their own folder */
    }
  }
  if (env === process.env)
    require("./electron-module.cjs")
      .load("tool-places.cjs")
      .applyToolPlaces({ root: root || env.FRIDAY_ROOT });
  const rootArg = root ? { root } : {};
  const begun = runState.begin({ by: "doctor", ...rootArg, env });
  const stateArg = { ...rootArg, runId: begun.runId };
  const width = consoleTable.lineWidth(env, deps.stream);
  if (once && runState.ran("doctor", stateArg)) {
    for (const line of consoleTable
      .say(`Doctor already ran once in this build (run ${begun.runId}); nothing runs again.`, {
        width,
      })
      .split("\n"))
      log(line);
    const earlier = doctorFix.readLedger(rootArg);
    if (earlier && earlier.runId === begun.runId)
      for (const line of doctorFix
        .closingTable(earlier, {
          width: consoleTable.consoleWidth(env, deps.stream),
          optionalAsNotice: !setupNotices.isStrict(env),
        })
        .split("\n"))
        log(line);
    return { exitCode: 0, ok: true, alreadyRan: true, rows: [] };
  }
  // `--once` inside a build whose setup recorded a ready verdict (nothing required open on this PC) has nothing to repair:
  // Doctor does not run and the build goes straight on.
  if (
    once &&
    runState.readyOf("setup", stateArg) &&
    !readiness.assessNotices(setupNotices.readNotices(root)).blockers.length
  ) {
    for (const line of consoleTable
      .say("Setup left nothing required open; Doctor does not run.", { width })
      .split("\n"))
      log(line);
    runState.mark(
      "doctor",
      { state: "done", mode: "once", exit: 0, ready: true, blockers: 0 },
      stateArg,
    );
    return { exitCode: 0, ok: true, skipped: true, rows: [] };
  }
  runState.mark("doctor", { state: "running", mode: once ? "once" : "full" }, stateArg);
  let result;
  try {
    result = await runDoctor(deps.steps || STEPS, log, env, {
      ...deps,
      once,
      runId: begun.runId,
    });
  } catch (error) {
    runState.mark("doctor", { state: "failed", mode: once ? "once" : "full", exit: 1 }, stateArg);
    // A crash must never leave an earlier "ready" record for the build to read.
    readiness.persist(
      {
        state: readiness.STATES.NOT_READY,
        ready: false,
        stoppedAt: 0,
        later: [],
        blockers: [
          {
            id: "doctor",
            label: "Doctor",
            next: "run npm run doctor again",
            stage: `Doctor stopped: ${String((error && error.message) || error)}`,
          },
        ],
      },
      { ...rootArg, by: "doctor" },
    );
    throw error;
  }
  const exitCode = result.interrupted ? 130 : once ? 0 : result.ok ? 0 : 1;
  // The same verdict setup and the build use, read from what is still open after the repair and kept for the next command.
  const verdict = readiness.assessNotices(setupNotices.readNotices(root));
  // A blocker Doctor printed (a failed step, a row only the final check saw, a final check that crashed) is a blocker of the
  // record too, even when no notice names it: the next command must read NOT READY, never the READY this run did not say.
  const known = new Set(verdict.blockers.map((row) => row.id));
  for (const item of result.blockerItems || []) {
    if (known.has(item.id)) continue;
    known.add(item.id);
    verdict.blockers.push({ ...item, unreached: false });
  }
  if (verdict.blockers.length && verdict.ready) {
    verdict.ready = false;
    verdict.state = readiness.STATES.NOT_READY;
  }
  if (!result.interrupted) readiness.persist(verdict, { ...rootArg, by: "doctor" });
  runState.mark(
    "doctor",
    {
      state: result.interrupted ? "failed" : "done",
      mode: once ? "once" : "full",
      exit: exitCode,
      ready: verdict.ready,
      blockers: verdict.blockers.length,
      later: verdict.later,
    },
    stateArg,
  );
  const ledgerRows = result.ledger && Array.isArray(result.ledger.rows) ? result.ledger.rows : [];
  runState.mark(
    "fix",
    {
      state: "done",
      attempted: !!result.ledger,
      remaining: ledgerRows
        .filter((item) => item.state === "STILL BROKEN" || item.state === "NEEDS YOU")
        .map((item) => item.id),
    },
    stateArg,
  );
  // Doctor on its own owns the run; inside the build the build closes it.
  if (String(env.FRIDAY_RUN_BY || "") === "doctor") runState.done({ ...stateArg, exit: exitCode });
  return { ...result, exitCode };
}

/** Child steps trust the Windows certificate store (a company proxy CA); an owner's own value is kept. */
function useSystemCa(env = process.env) {
  // Node refuses to start when both are asked for: an owner's --use-openssl-ca (or another CA source) wins.
  if (/--use-(openssl|system|bundled)-ca\b/.test(String(env.NODE_OPTIONS || ""))) return;
  if (env.NODE_USE_SYSTEM_CA === undefined) env.NODE_USE_SYSTEM_CA = "1";
}

module.exports = {
  STEPS,
  sliceOutcome,
  runDoctor,
  runCommand,
  models,
  modelNoticesOpen,
  useSystemCa,
  clearSettledNotices,
  interruptedBy,
  forced,
  onceMode,
  prepareRun,
  startedBy,
  verifiedByLabel,
  dependencies,
  runners,
  runnerUpdateAllowed,
  quickEditConsole,
  voiceStackLines,
  probeEnvironment,
  parseProbe,
  node,
  probeEnvironmentLive,
  captureLive,
  recordedEnvironment,
  tallyDelta,
};

if (require.main === module) {
  // exitCode, not process.exit(): ending the process while child pipes are closing can abort Node on Windows.
  const main = async () => {
    // A Node.js / npm update left by the last `npm run setup` finishes first.
    require("./running-tools-upgrade.cjs").waitForPending();
    useSystemCa();
    // The Windows proxy too (setup-windows.ps1 exports it, a direct `npm run doctor` does not).
    await require("./net-env.cjs").exportSystemProxy();
    // This command prints the closing blocks (unless setup or the build does), and --force reaches every step.
    prepareRun();
    // One reachability cache for the whole run: the steps below are separate processes and probe each host once.
    const reachCache = process.env.FRIDAY_REACH_CACHE
      ? ""
      : path.join(os.tmpdir(), `friday-reach-${process.pid}.json`);
    if (reachCache) process.env.FRIDAY_REACH_CACHE = reachCache;
    // The list of open items is printed once per command: the steps (children) and this run share one temp record of it.
    const listFile = process.env.FRIDAY_NOTICE_LIST_FILE
      ? ""
      : path.join(os.tmpdir(), `friday-notice-list-${process.pid}.json`);
    if (listFile) process.env.FRIDAY_NOTICE_LIST_FILE = listFile;
    let stopped = false;
    process.once("SIGINT", () => {
      stopped = true;
    });
    let code = 1;
    try {
      quickEditConsole("off");
      const result = await runCommand(process.argv.slice(2), process.env, {
        readNotices: setupNotices.readNotices,
        recordNotice: setupNotices.recordNotice,
        clearNotice: setupNotices.clearNotice,
        isInterrupted: () => stopped,
      });
      code = result.exitCode;
    } catch (error) {
      console.error(
        consoleTable.say(`Doctor stopped: ${String((error && error.message) || error)}`),
      );
      code = process.env.FRIDAY_DOCTOR_ONCE === "1" ? 0 : 1;
    } finally {
      if (reachCache) fs.rmSync(reachCache, { force: true });
      if (listFile) fs.rmSync(listFile, { force: true });
      quickEditConsole("restore");
    }
    process.exitCode = code;
  };
  main();
}
