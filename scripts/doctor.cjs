#!/usr/bin/env node
/**
 * FRIDAY Doctor - check everything, repair what can be repaired, check again.
 *
 *   npm run doctor
 *
 * It is the backup for `npm run setup`: when setup stopped halfway (a download
 * dropped, an installer needed a restart, a tool was missing) Doctor picks up
 * where it stopped and fetches what is missing again from every source. Every step
 * is safe to run again and reuses what is healthy.
 *
 * Two tiers. A BLOCKER step (dependencies, the environment check, the runtime folders, the main-process
 * dependencies) is what the build cannot run without: when it cannot finish it fails the run with its reason. A NOTICE
 * step (the EXE packs, the models, the voice files, the voice stack, the registry, the pinned runners) that cannot
 * finish prints a NOTICE row, is recorded in <FRIDAY_ROOT>/runtime/setup-notices.json and does not fail the run: the
 * build still runs (it fetches the packs again and stops there only when that fails too) and FRIDAY > Install Manager /
 * Models finishes the item. FRIDAY_SETUP_STRICT=1 makes every step a blocker again. The run is always steps 1 to 10
 * ("doctor N/10").
 *
 *   1. dependencies    npm ci when node_modules does not match package-lock.json
 *   2. environment     scripts/check-environment.cjs --fix: the toolchain, Electron,
 *                      the Python environment, the local chat engine and the agent
 *                      toolkit are installed or repaired, then checked again
 *   3. runtime         scripts/init-runtime.cjs: the FRIDAY folders and the database
 *   4. models          scripts/prefetch-models.cjs: the speech, voice and chat weights, fetched again
 *                      (retrying a network drop) when any is missing
 *   5. voice files     scripts/voice-smoke.cjs: silero, the noise suppressor and Smart Turn are run, and
 *                      Supertonic speaks a test line (Windows)
 *   6. voice stack     scripts/voice-stack.cjs --root <FRIDAY folder>: every runner, model, package, router,
 *                      gate and connection of the voice mode, the models on disk, and one row per language
 *                      (Hindi, English, Hinglish: ears, speaking, punctuation, light voice, fallback ear);
 *                      only the rows that need a look and the count are printed (FRIDAY_VERBOSE=1: all of them)
 *   7. EXE packs       scripts/stage-toolchain.cjs: the packs the EXE carries, from the .cache when already fetched
 *   8. main process    scripts/verify-deps.cjs: every module the app requires ships
 *   9. registry        scripts/env-registry.cjs repair: the persistent component list
 *  10. pinned runners  scripts/runners-status.cjs: Ollama and llama.cpp against the newest official
 *                      release (one informational line: it never fails the run and never changes a pin)
 *
 * Every download row (models, runtimes, packages, tools) names all its source hosts in order and which of them answers
 * now (scripts/doctor-probes.cjs: one HEAD request per distinct host, in parallel, cached for this run in the file
 * FRIDAY_REACH_CACHE; "not checked" when offline, never a failure).
 *
 * A step that setup or an earlier Doctor verified clean at most 15 minutes ago on this same PC (scripts/verified-stamp.cjs)
 * prints one line, "verified by setup N min ago", instead of its block again; FRIDAY_DOCTOR_FULL=1 or --force runs every
 * step in full (and passes the force on to the steps). The list of open items is printed once per command
 * (FRIDAY_NOTICE_LIST_FILE is shared with the steps; FRIDAY_SUMMARY_OWNER names the command that prints it, so a step
 * started by setup or the build prints only "N item(s) open, listed at the end") and counts only real failures: an item
 * that is optional or off by default (FRIDAY Core) is a count line, not a fault, and leaves its row PASS.
 *
 * Exit 0 when every blocker step passed (notices never change the exit code unless strict).
 */
"use strict";
// Colour that means something (ok green, FAIL red, a note yellow) on a real console; plain text everywhere else.
if (require.main === module) require("./live-console.cjs").installColorConsole();

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const setupNotices = require("./setup-notices.cjs");
const probes = require("./doctor-probes.cjs");
const verifiedStamp = require("./verified-stamp.cjs");
// Children inherit this process's PATH: pick up what a previous setup installed.
require("./win-path.cjs").refreshWindowsPath();

const ROOT = path.resolve(__dirname, "..");

/** True when the owner asked for a full run: `--force` or FRIDAY_FORCE=1 (the steps get it in their environment). */
function forced(env = process.env, argv = process.argv) {
  return argv.includes("--force") || String(env.FRIDAY_FORCE || "") === "1";
}

/**
 * The environment every step runs in: this command is the owner of the closing blocks unless setup or the build already
 * is (FRIDAY_SUMMARY_OWNER), and `--force` becomes FRIDAY_FORCE=1 and FRIDAY_DOCTOR_FULL=1. Returns `env`.
 */
function prepareRun(env = process.env, argv = process.argv) {
  if (!setupNotices.summaryOwner(env)) env.FRIDAY_SUMMARY_OWNER = "doctor";
  if (argv.includes("--in-setup")) env.FRIDAY_DOCTOR_IN_SETUP = "1";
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
  return env.FRIDAY_SETUP_RUN === "1" ? "setup" : "doctor";
}

/**
 * Who a reused row is credited to, by the command that started this run: the build, setup, or (Doctor on its own) the
 * last run. A stage verified in the same command is the command's work, whoever wrote the stamp file.
 */
function verifiedByLabel(env = process.env) {
  const by = startedBy(env);
  return by === "build" ? "the build" : by === "setup" ? "setup" : "the last run";
}

function node(script, args = []) {
  return () =>
    spawnSync(process.execPath, [path.join(ROOT, "scripts", script), ...args], {
      cwd: ROOT,
      stdio: "inherit",
    });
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
    console.log("[friday] node_modules already matches package-lock.json; npm ci skipped");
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
 * The speech, voice and chat weights: Doctor used to pass without ever looking for them. Before giving up it tries once
 * more with the opt-in Hugging Face mirror when the Hugging Face host answers "down" now (a missing weight is a notice,
 * so this is the last source tried, never a stop). `deps` is injectable for a test.
 */
function models(deps = {}) {
  const {
    run = spawnSync,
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
  const fetchModels = (extra = {}) =>
    run(process.execPath, [path.join(ROOT, "scripts", "prefetch-models.cjs")], {
      cwd: ROOT,
      stdio: "inherit",
      env: { ...env, ...(python ? { FRIDAY_PYTHON: python } : {}), ...extra },
    });
  const first = fetchModels();
  const unfinished = !first || first.status !== 0 || readOpen();
  if (!unfinished || String(env.FRIDAY_HF_MIRROR || "") === "1") return first;
  if (!probes.huggingFaceDown(reach([probes.HUGGING_FACE], { env }))) return first;
  log(
    "[friday] huggingface.co does not answer now: trying the opt-in mirror once (FRIDAY_HF_MIRROR=1)",
  );
  const again = fetchModels({ FRIDAY_HF_MIRROR: "1" });
  // The second pass counts when it finished the work; otherwise the first result (and its notices) stand.
  return again && again.status === 0 ? again : first;
}

/**
 * The lines Doctor prints for the voice stack inside `npm run setup` (compact): ONE count line, then a row only for a WARN or
 * a FAIL (an INFO row is a choice the PC made, not a fault). The full inventory is `npm run doctor` on its own or
 * FRIDAY_VERBOSE=1. Pure.
 */
function voiceStackLines(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const count = (state) => list.filter((row) => row.state === state).length;
  const fails = count("FAIL");
  const warns = count("WARN");
  const head = `voice stack: ${count("PASS")} pass, ${count("INFO")} info, ${warns} warn${fails ? `, ${fails} fail` : ""}`;
  const shown = list.filter((row) => row.state === "WARN" || row.state === "FAIL");
  const width = Math.max(...shown.map((row) => String(row.name).length), 10);
  const lines = [];
  let layer = "";
  for (const row of shown) {
    if (row.layer !== layer) {
      layer = row.layer;
      lines.push(`[${layer}]`);
    }
    lines.push(
      `  ${String(row.state).padEnd(4)}  ${String(row.name).padEnd(width)}  ${row.detail}`,
    );
  }
  return [head, ...lines];
}

/** voice-stack.cjs with the FRIDAY folder, so the models on disk are checked as well as the code. */
function voiceStack(env = process.env) {
  let root = "";
  try {
    root = require("./friday-root.cjs").workspaceRootOrDev().root || "";
  } catch {
    root = "";
  }
  const script = path.join(ROOT, "scripts", "voice-stack.cjs");
  const rootArgs = root ? ["--root", root] : [];
  // Inside setup the count is one line (the notices are recorded by voice-stack.cjs either way).
  if (String(env.FRIDAY_DOCTOR_IN_SETUP || "") === "1" && !detailRows(env)) {
    const result = spawnSync(process.execPath, [script, ...rootArgs, "--json"], {
      cwd: ROOT,
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
      stdio: ["ignore", "pipe", "inherit"],
    });
    try {
      for (const line of voiceStackLines(JSON.parse(String(result.stdout || "[]"))))
        console.log(line);
      return { status: result.status === null ? 1 : result.status };
    } catch {
      // The compact reading failed: the plain listing is the safe answer.
    }
  }
  return spawnSync(
    process.execPath,
    [
      script,
      ...rootArgs,
      // The rows that need a look and the count ("124 rows: N pass, 0 fail"); the full listing is FRIDAY_VERBOSE=1.
      ...(detailRows(env) ? [] : ["--summary"]),
    ],
    { cwd: ROOT, stdio: "inherit" },
  );
}

/**
 * `doctor.cjs --in-setup`: the environment check and repair already ran in this setup (step 11 wrote its run tally), so
 * Doctor skips its own step 2 and prints one compact summary. Doctor on its own never takes this path.
 */
function environmentRanInSetup(env = process.env, read = verifiedStamp.readTally) {
  if (String(env.FRIDAY_DOCTOR_IN_SETUP || "") !== "1") return false;
  try {
    return Boolean(read({ since: env.FRIDAY_RUN_STARTED || "" }).environment);
  } catch {
    return false;
  }
}

/** A command that runs its steps inside setup or the build prints a count where Doctor on its own prints the table. */
function insideAnotherCommand(env = process.env) {
  return (
    env.FRIDAY_SETUP_RUN === "1" || ["setup", "build"].includes(setupNotices.summaryOwner(env))
  );
}

/** FRIDAY_VERBOSE=1 asks every step for its full detail (the 74-row voice stack, the runner rows, the whole table). */
const detailRows = (env = process.env) => String(env.FRIDAY_VERBOSE || "") === "1";

const STEPS = [
  { name: "dependencies", run: dependencies, tier: "blocker" },
  {
    name: "environment check and repair",
    // Its own exit is blocker-only now: a missing tool or model is a NOTICE row inside it.
    tier: "blocker",
    // Setup (or an earlier Doctor) checked and repaired it minutes ago on this same PC: one line instead of the block.
    stamp: "environment",
    // `--in-setup`: step 11 of this setup already ran it and listed what is open, so it is not run again.
    skipInSetup: true,
    // Inside setup or the build the table was just printed: the confirming pass shows a count and any failure.
    run: () =>
      node("check-environment.cjs", [
        "--fix",
        // Doctor prints the list of open items once, at its end; this step records its rows and prints the table.
        "--in-setup",
        ...(insideAnotherCommand() && !detailRows() ? ["--summary"] : []),
        ...(forced() ? ["--force"] : []),
      ])(),
  },
  { name: "runtime folders and database", run: node("init-runtime.cjs"), tier: "blocker" },
  // `npm run setup` fetched, verified and spoke with these seconds ago (setup-python.cjs), and stops on a failure,
  // so its confirming Doctor pass does not repeat the downloads check, the Qwen test prompt or the speak test.
  {
    name: "speech, voice and chat models",
    run: models,
    stamp: "models",
    setupVerified: true,
    needsPrefetch: true,
    tier: "notice",
  },
  {
    name: "voice files load and speak",
    run: node("voice-smoke.cjs"),
    stamp: "voice-files",
    setupVerified: true,
    windowsOnly: true,
    tier: "notice",
  },
  {
    name: "voice stack: runners, models, packages and connections",
    run: voiceStack,
    stamp: "voice-stack",
    tier: "notice",
  },
  // A failed pack download is a notice here as in `npm run setup`: the build fetches the packs again and stops there
  // when that fails too, so Doctor never blocks on it.
  {
    name: "packs that ship inside the EXE",
    run: node("stage-toolchain.cjs"),
    // Staged minutes ago by setup (stamp exe-packs) or an earlier Doctor on this PC: one line, not the block again.
    stamp: "exe-packs",
    tier: "notice",
  },
  { name: "main-process dependencies", run: node("verify-deps.cjs"), tier: "blocker" },
  { name: "environment registry", run: node("env-registry.cjs", ["repair"]), tier: "notice" },
  {
    name: "pinned local runners against the newest release",
    // One informational line; the per-runner detail is FRIDAY_VERBOSE=1 (or `node scripts/runners-status.cjs`).
    run: () => node("runners-status.cjs", detailRows() ? [] : ["--line"])(),
    tier: "notice",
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
const noticeIdOf = (name) => `${NOTICE_KINDS[name] || "other"}:${legacyNoticeIdOf(name)}`;

/**
 * One table row, wrapped on word boundaries (never cut in the middle of a word, never an ellipsis) at 78 columns, the width
 * of the table rule, unless `columns` says otherwise. Continuation lines start at `indent`, under the name column.
 */
function wrapRow(text, indent, columns = 78) {
  return setupNotices.wrap(text, columns, indent);
}

/**
 * Run every step in order (later steps still run after a failure, so one pass reports everything). A step is a
 * `blocker` unless it says `tier: "notice"`; a failed notice step prints NOTICE, is recorded, and does not fail the run
 * (FRIDAY_SETUP_STRICT=1 makes it fail again). `deps.readNotices` / `deps.recordNotice` / `deps.clearNotice` are the
 * one record (scripts/setup-notices.cjs); a caller that passes none keeps the run free of any file.
 */
/** The mark column: as wide as NOTICE, so PASS, SKIP, NOTICE and FAIL start their text in the same column. */
const MARK_WIDTH = 6;

function runDoctor(steps = STEPS, log = console.log, env = process.env, deps = {}) {
  const { recordNotice, clearNotice } = deps;
  // A candidate or training-kit item is "optional, not installed" while its switch is off: never open, never a NOTICE.
  const readNotices = deps.readNotices
    ? () => probes.withoutOptionalGroups(deps.readNotices(), env)
    : null;
  const inSetup = String(env.FRIDAY_DOCTOR_IN_SETUP || "") === "1";
  const platform = deps.platform || process.platform;
  const strict = setupNotices.isStrict(env);
  // `deps.stamps` is the verified-stamp record (scripts/verified-stamp.cjs); a step with no `stamp` never touches it.
  const stamps = deps.stamps || verifiedStamp;
  const full =
    String(env.FRIDAY_DOCTOR_FULL || "") === "1" || String(env.FRIDAY_FORCE || "") === "1";
  const by = startedBy(env);
  setupNotices.resetListed();
  const rows = [];
  steps.forEach((step, index) => {
    log(`[friday] doctor ${index + 1}/${steps.length}: ${step.name}`);
    // A Windows-only check (the voice smoke needs the staged Windows voice files) is not run on another system and is
    // not reported as passed: FRIDAY_VOICE_SMOKE=1 forces it, as it does in the check itself.
    if (step.windowsOnly && platform !== "win32" && env.FRIDAY_VOICE_SMOKE !== "1") {
      const reason = "Windows only; nothing was run on this system";
      log(`[friday] skipped  ${reason}`);
      rows.push({ name: step.name, ok: true, status: 0, error: "", skipped: true, reason });
      return;
    }
    if (step.skipInSetup && inSetup && (deps.environmentRan || environmentRanInSetup)(env)) {
      const reason = "already checked and repaired by setup; its result is listed once above";
      log(`[friday] skipped  ${reason}`);
      rows.push({ name: step.name, ok: true, status: 0, error: "", skipped: true, reason });
      return;
    }
    if (step.setupVerified && env.FRIDAY_SETUP_RUN === "1") {
      // Setup only fetched and checked the models when its prefetch ran: FRIDAY_PREFETCH=0 (or a hosted run that did
      // not opt in) leaves nothing to reuse, so the row says so instead of claiming a check.
      if (step.needsPrefetch && !prefetchRan(env)) {
        const reason = "FRIDAY_PREFETCH=0: setup did not fetch or check the models";
        log(`[friday] skipped (FRIDAY_PREFETCH=0)  ${reason}`);
        rows.push({ name: step.name, ok: true, status: 0, error: "", skipped: true, reason });
        return;
      }
      // How long ago setup stamped it, when it did (the models and the voice files carry their own stamps).
      const seen =
        step.stamp && !full ? stamps.fresh(step.stamp, verifiedStamp.STAGE_MINUTES) : null;
      log(
        `[friday] ok       verified by ${by === "build" ? "the build" : "npm run setup"} a moment ago; not repeated (npm run doctor checks it in full)`,
      );
      // Settled after the last step, from the notices that are still open then (a later step may clear one).
      rows.push({
        name: step.name,
        ok: true,
        status: 0,
        error: "",
        reused: true,
        by: verifiedByLabel(env),
        minutes: seen ? seen.minutes : 0,
      });
      return;
    }
    // Verified minutes ago by setup or an earlier Doctor on this same PC (a fresh stamp): one line, not the block again.
    const hit =
      step.stamp && !full ? stamps.fresh(step.stamp, verifiedStamp.DEFAULT_MINUTES) : null;
    if (hit) {
      const credited = { ...hit, by: verifiedByLabel(env) };
      log(stamps.line ? stamps.line(credited) : verifiedStamp.line(credited));
      rows.push({
        name: step.name,
        ok: true,
        status: 0,
        error: "",
        reused: true,
        by: verifiedByLabel(env),
        minutes: hit.minutes,
      });
      return;
    }
    let status = 1;
    let error = "";
    try {
      const result = step.run();
      status = result && typeof result.status === "number" ? result.status : 1;
      if (result && result.error) error = String(result.error.message || result.error);
    } catch (err) {
      error = String((err && err.message) || err);
    }
    const ok = status === 0;
    const notice = !ok && step.tier === "notice" && !strict;
    rows.push({ name: step.name, ok, status, error, ...(notice ? { notice: true } : {}) });
    if (step.stamp) {
      // Only a clean pass is stamped: a failed step must not leave an older clean stamp standing.
      let clean = ok;
      try {
        if (clean && readNotices) clean = !readNotices().some(setupNotices.isRealFailure);
      } catch {
        clean = false;
      }
      if (clean) stamps.record(step.stamp, { by });
      else if (stamps.clear) stamps.clear(step.stamp);
    }
    if (step.tier === "notice") {
      const id = noticeIdOf(step.name);
      if (ok && clearNotice) {
        clearNotice(id);
        clearNotice(legacyNoticeIdOf(step.name));
      }
      if (notice && recordNotice)
        recordNotice(
          {
            id,
            kind: NOTICE_KINDS[step.name] || "other",
            label: step.name,
            reason: `step ended with exit ${status}${error ? `: ${error}` : ""}`,
            repair: "npm run doctor",
          },
          { print: false },
        );
    }
  });
  // A reused row is not PASS while a speech, voice or chat item is still open at the end of the run.
  // Only a real failure counts: an item that is off by default or optional (a skip on purpose) is not a fault, and a row
  // that stays PASS says how many such items were left out.
  const modelItems = readNotices
    ? setupNotices
        .dedupeNotices(readNotices())
        .filter((entry) => entry.kind === "model" || entry.kind === "voice")
    : [];
  const itemOpen = modelItems.some(setupNotices.isRealFailure);
  const leftOut = modelItems.filter((entry) => !setupNotices.isRealFailure(entry)).length;
  for (const row of rows) {
    const modelRow = row.reused || ["model", "voice"].includes(NOTICE_KINDS[row.name]);
    if (!modelRow || row.skipped || !row.ok) continue;
    if (itemOpen && row.reused) {
      if (strict) {
        Object.assign(row, { ok: false, status: 1, error: "a model or voice item is still open" });
      } else {
        row.notice = true;
      }
    } else if (leftOut && !itemOpen && ["model", "voice"].includes(NOTICE_KINDS[row.name])) {
      row.leftOut = leftOut;
    }
  }
  const failed = rows.filter((row) => !row.ok && !row.notice);
  const noticed = rows.filter((row) => row.notice);
  if (inSetup && !failed.length) {
    // Inside setup: one compact line; the table and the list of open items were printed once above by setup.
    const openHere = setupNotices
      .dedupeNotices(readNotices ? readNotices() : noticed)
      .filter(setupNotices.isRealFailure).length;
    log("");
    log(
      `DOCTOR PASS - ready to build; ${openHere ? `${openHere} item(s) open, listed in the table below` : "nothing open"}`,
    );
    return { ok: true, rows, notices: readNotices ? readNotices() : [] };
  }
  log("");
  log("FRIDAY Doctor");
  log("-".repeat(78));
  const labelOf = (row) =>
    row.skipped ? "SKIP" : row.notice ? "NOTICE" : row.ok ? "PASS" : "FAIL";
  // One column for every mark, wide enough for the longest (NOTICE): PASS, SKIP and FAIL line up under it.
  for (const row of rows) {
    const age = row.minutes ? `${row.minutes} min ago` : "a moment ago";
    const suffix = row.skipped
      ? ` (${row.reason})`
      : row.ok
        ? row.notice
          ? " (a model or voice item is still open)"
          : row.leftOut
            ? ` (${row.leftOut} optional item(s) skipped on purpose)`
            : row.reused
              ? ` (verified by ${row.by || "setup"} ${age})`
              : ""
        : ` (exit ${row.status}${row.error ? `: ${row.error}` : ""})`;
    for (const text of wrapRow(
      `${labelOf(row).padEnd(MARK_WIDTH)}  ${row.name}${suffix}`,
      MARK_WIDTH + 2,
    ))
      log(text);
  }
  log("-".repeat(78));
  const open = readNotices
    ? readNotices()
    : noticed.map((row) => ({
        id: noticeIdOf(row.name),
        label: row.name,
        reason: `step ended with exit ${row.status}`,
      }));
  // The count is the real one: every item once (no repeats), and only what failed (an optional item is not a fault).
  const realOpen = setupNotices.dedupeNotices(open).filter(setupNotices.isRealFailure);
  for (const line of setupNotices.summaryLinesOnce(open, { env, owner: "doctor" })) log(line);
  if (failed.length) {
    log(
      `DOCTOR FAIL - ${failed.length} step(s) did not finish: ${failed.map((r) => r.name).join(", ")}`,
    );
    log(
      "Read the first error above, fix it (network, administrator prompt, restart), then run: npm run doctor",
    );
  } else if (realOpen.length) {
    log(
      `DOCTOR PASS - FRIDAY is ready to build and run. ${realOpen.length} item(s) can be finished later in ${setupNotices.WHERE}.`,
    );
  } else {
    log("DOCTOR PASS - FRIDAY is ready to test, build and run.");
  }
  return { ok: failed.length === 0, rows, notices: open };
}

/** Child steps trust the Windows certificate store (a company proxy CA); an owner's own value is kept. */
function useSystemCa(env = process.env) {
  if (env.NODE_USE_SYSTEM_CA === undefined) env.NODE_USE_SYSTEM_CA = "1";
}

module.exports = {
  STEPS,
  runDoctor,
  models,
  modelNoticesOpen,
  useSystemCa,
  wrapRow,
  forced,
  prepareRun,
  startedBy,
  verifiedByLabel,
  dependencies,
  quickEditConsole,
  environmentRanInSetup,
  voiceStackLines,
};

if (require.main === module) {
  // exitCode, not process.exit(): ending the process while child pipes are closing can abort Node on Windows.
  // A Node.js / npm update left by the last `npm run setup` finishes first.
  require("./running-tools-upgrade.cjs").waitForPending();
  useSystemCa();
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
  try {
    quickEditConsole("off");
    process.exitCode = runDoctor(STEPS, console.log, process.env, setupNotices).ok ? 0 : 1;
  } finally {
    if (reachCache) fs.rmSync(reachCache, { force: true });
    if (listFile) fs.rmSync(listFile, { force: true });
    quickEditConsole("restore");
  }
}
