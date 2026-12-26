#!/usr/bin/env node
"use strict";
/**
 * The run state: which parts (setup, doctor, fix, build) already ran in the current run, in
 * <FRIDAY_ROOT>/runtime/run-state.json, so one run does setup once, doctor once and each doctor fix once.
 * The run id comes from FRIDAY_RUN_ID (inherited by every child process). Stdlib only, atomic writes, a
 * damaged file reads as null, nothing here throws.
 *
 * A step may also record its readiness verdict (scripts/setup-readiness.cjs): `ready` (true when no required item is open),
 * `blockers` and `later` (counts), so a later command of the run can tell "setup done and ready" from "setup done with
 * required items open" (readyOf).
 *
 * CLI: begin --by <setup|doctor|build> [--run-id X] | mark <step> --state <s> [--exit N] [--mode once|full]
 *      [--ready 0|1] [--blockers N] [--later N]
 *      | ran <step> (exit 0 when the step ran in FRIDAY_RUN_ID, else 1) | ready <step> (exit 0 when the step ran and
 *      recorded ready) | show. `--root DIR` overrides the root.
 */
const fs = require("node:fs");
const path = require("node:path");

const FILE_NAME = "run-state.json";
const STEPS = ["setup", "doctor", "fix", "build"];
const STATES = ["running", "done", "failed"];
const RUN_ID = /^[a-z]+-[A-Za-z0-9-]{4,80}$/;

function defaultRoot() {
  try {
    return require("./friday-root.cjs").workspaceRootOrDev({ record: false }).root || "";
  } catch {
    return "";
  }
}

function stateFile(root) {
  const base = root || defaultRoot();
  return base ? path.join(base, "runtime", FILE_NAME) : "";
}

const iso = (now) => new Date(now === undefined ? Date.now() : now).toISOString();

function currentRunId(env = process.env) {
  const value = env && env.FRIDAY_RUN_ID;
  return typeof value === "string" && RUN_ID.test(value) ? value : null;
}

function newRunId(by = "run", { now = Date.now(), pid = process.pid } = {}) {
  const stamp = new Date(now).toISOString().replace(/\D/g, "").slice(0, 14);
  const prefix =
    String(by)
      .toLowerCase()
      .replace(/[^a-z]/g, "") || "run";
  return `${prefix}-${stamp}-${pid}`;
}

function read({ root } = {}) {
  try {
    const file = stateFile(root);
    if (!file) return null;
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    if (parsed.schema !== 1 || typeof parsed.runId !== "string") return null;
    if (!parsed.steps || typeof parsed.steps !== "object") parsed.steps = {};
    return parsed;
  } catch {
    return null;
  }
}

function write(file, state) {
  try {
    require("./atomic-json.cjs").atomicWriteJson(file, state);
    return true;
  } catch {
    return false;
  }
}

function begin({ by = "run", runId, root, env = process.env, now } = {}) {
  try {
    const owner = (env && env.FRIDAY_RUN_BY) || by;
    const id =
      (runId && RUN_ID.test(runId) ? runId : null) || currentRunId(env) || newRunId(owner, { now });
    if (env) {
      if (!currentRunId(env)) env.FRIDAY_RUN_ID = id;
      if (!env.FRIDAY_RUN_BY) env.FRIDAY_RUN_BY = owner;
    }
    const file = stateFile(root);
    if (!file) return { runId: id, fresh: true };
    const existing = read({ root });
    if (existing && existing.runId === id) return { runId: id, fresh: false };
    // A run that never ended (Ctrl+C, a closed window) is remembered, so the closing can say what it fetched before this one.
    const previous =
      existing && existing.runId && existing.endedAt == null && existing.startedAt
        ? { runId: String(existing.runId), startedAt: String(existing.startedAt) }
        : existing?.previous || null;
    write(file, {
      schema: 1,
      runId: id,
      by: String(owner),
      startedAt: iso(now),
      endedAt: null,
      ...(previous ? { previous } : {}),
      steps: {},
    });
    return { runId: id, fresh: true };
  } catch {
    return { runId: runId || currentRunId(env) || newRunId(by, { now }), fresh: true };
  }
}

function mark(step, data = {}, { root, runId, now } = {}) {
  try {
    if (!STEPS.includes(step) || !runId) return false;
    const file = stateFile(root);
    const state = read({ root });
    if (!file || !state || state.runId !== runId) return false;
    const record = { ...(data && typeof data === "object" ? data : {}), at: iso(now) };
    if (record.state !== undefined && !STATES.includes(record.state)) delete record.state;
    if (record.ready !== undefined) record.ready = record.ready === true;
    for (const key of ["blockers", "later"]) {
      if (record[key] === undefined) continue;
      const count = Number(record[key]);
      if (Number.isFinite(count) && count >= 0) record[key] = Math.floor(count);
      else delete record[key];
    }
    state.steps[step] = record;
    return write(file, state);
  } catch {
    return false;
  }
}

function ran(step, { root, runId } = {}) {
  try {
    const state = read({ root });
    if (!state || !runId || state.runId !== runId) return null;
    const record = state.steps[step];
    return record && typeof record === "object" ? record : null;
  } catch {
    return null;
  }
}

/**
 * True when `step` ran in this run, finished (not running or failed) and recorded a ready verdict with no required item
 * open: the command that reads it (Doctor --once, the build) then repeats nothing. False when it recorded none.
 */
function readyOf(step, { root, runId } = {}) {
  const record = ran(step, { root, runId });
  return Boolean(
    record &&
    record.ready === true &&
    record.state !== "running" &&
    record.state !== "failed" &&
    !(Number(record.blockers) > 0),
  );
}

function done({ root, runId, now, exit } = {}) {
  try {
    const file = stateFile(root);
    const state = read({ root });
    if (!file || !state || !runId || state.runId !== runId) return false;
    state.endedAt = iso(now);
    if (exit !== undefined) state.exit = Number(exit);
    return write(file, state);
  } catch {
    return false;
  }
}

function parseArgs(argv) {
  const flags = {};
  const rest = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith("--")) {
      flags[arg.slice(2)] =
        argv[i + 1] !== undefined && !argv[i + 1].startsWith("--") ? argv[(i += 1)] : "1";
    } else rest.push(arg);
  }
  return { flags, rest };
}

/**
 * Setup and the build begin here, before Python or any package is there: every folder of the contract is made in the
 * FRIDAY folder, and FRIDAY-FOLDERS.txt says what is where (electron/friday-paths.cjs ensureStructure). Silent, and a
 * folder that cannot be made never stops the run: the check of the folder names it.
 */
function prepareFolder(root) {
  try {
    const target = root || defaultRoot();
    if (!target) return false;
    const { load } = require("./electron-module.cjs");
    load("friday-paths.cjs").ensureStructure(target);
    // Setup in a folder he left in Settings makes it the FRIDAY folder again, for the app installed in it too.
    load("root-move.cjs").forget(target);
    return true;
  } catch {
    return false;
  }
}

function cli(argv) {
  const { flags, rest } = parseArgs(argv);
  const root = flags.root || process.env.FRIDAY_RUN_STATE_ROOT || undefined;
  const [command, step] = rest;
  if (command === "begin") {
    const out = begin({
      by: flags.by || "run",
      ...(flags["run-id"] ? { runId: flags["run-id"] } : {}),
      ...(root ? { root } : {}),
    });
    if (["setup", "build"].includes(flags.by)) prepareFolder(root);
    console.log(out.runId);
    return 0;
  }
  const runId = currentRunId();
  if (command === "mark") {
    const data = {};
    if (flags.state) data.state = flags.state;
    if (flags.exit !== undefined && Number.isFinite(Number(flags.exit)))
      data.exit = Number(flags.exit);
    if (flags.mode === "once" || flags.mode === "full") data.mode = flags.mode;
    if (flags.ready !== undefined) data.ready = flags.ready === "1" || flags.ready === "true";
    if (flags.blockers !== undefined) data.blockers = Number(flags.blockers);
    if (flags.later !== undefined) data.later = Number(flags.later);
    if (runId) mark(step, data, { ...(root ? { root } : {}), runId });
    return 0;
  }
  if (command === "ran") {
    return runId && ran(step, { ...(root ? { root } : {}), runId }) ? 0 : 1;
  }
  if (command === "ready") {
    return runId && readyOf(step, { ...(root ? { root } : {}), runId }) ? 0 : 1;
  }
  if (command === "show") {
    console.log(JSON.stringify(read(root ? { root } : {}) || {}, null, 2));
    return 0;
  }
  return 0;
}

module.exports = {
  FILE_NAME,
  currentRunId,
  newRunId,
  begin,
  prepareFolder,
  mark,
  ran,
  readyOf,
  done,
  read,
};

if (require.main === module) {
  let code = 0;
  try {
    code = cli(process.argv.slice(2));
  } catch {
    code = 0;
  }
  process.exit(code);
}
