/**
 * FRIDAY · the kept runs of the workflows (main process).
 *
 * One file per run under `<workspace>/logs/workflow-runs`: its trigger, its steps with what each did, what it waits for
 * and what can be taken back. The window writes it after every step, so a run goes on after a restart. Private answers
 * never arrive here. The newest 20 runs of a workflow are kept, none older than 90 days; one that still waits is kept.
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { shippedIdOf } = require("./friday-contract.cjs");
const { formerKey } = require("./legacy-items.cjs");
const { renameWithRetry } = require("./safe-write.cjs");

const DIR = path.join("logs", "workflow-runs");
const KEEP = 20;
const KEEP_MS = 90 * 24 * 60 * 60 * 1000;
const MAX_BYTES = 4 * 1024 * 1024;
const STATES = new Set([
  "running",
  "waiting",
  "done",
  "partly",
  "failed",
  "stopped",
  "nothing",
  "previewed",
]);

const isRunId = (value) => /^wf-[a-z0-9]{1,20}-[a-z0-9]{1,12}$/.test(String(value || ""));
const folder = (root) => path.join(root, DIR);
const fileOf = (root, runId) => path.join(folder(root), `${runId}.json`);
const fail = (error) => ({ ok: false, error });

function readFile(file) {
  try {
    const run = JSON.parse(fs.readFileSync(file, "utf8"));
    return run && typeof run === "object" && isRunId(run.runId) && STATES.has(run.state)
      ? run
      : null;
  } catch {
    return null;
  }
}

/** Every kept run of this workspace, newest first. */
function all(root) {
  let names = [];
  try {
    names = fs.readdirSync(folder(root));
  } catch {
    return [];
  }
  return names
    .filter((name) => name.endsWith(".json") && isRunId(name.slice(0, -5)))
    .map((name) => readFile(path.join(folder(root), name)))
    .filter(Boolean)
    .sort((a, b) => (Number(b.startedAt) || 0) - (Number(a.startedAt) || 0));
}

const open = (run) => run.state === "running" || run.state === "waiting";

function prune(root, now) {
  const kept = new Map();
  for (const run of all(root)) {
    if (open(run)) continue;
    const count = (kept.get(run.id) || 0) + 1;
    kept.set(run.id, count);
    if (count > KEEP || now - (Number(run.endedAt) || Number(run.startedAt) || 0) > KEEP_MS)
      fs.rmSync(fileOf(root, run.runId), { force: true });
  }
}

/** Writes one run. Answers `{ ok, ended }`: `ended` is true the first time the run is over. */
function save(root, run, now = Date.now()) {
  if (!root) return fail("No FRIDAY folder is selected.");
  if (!run || typeof run !== "object" || !isRunId(run.runId) || !STATES.has(run.state))
    return fail("That is not a workflow run.");
  if (!/^workflows\/[^/\\]+\/[^/\\]+$/.test(String(run.id || "")))
    return fail("That is not a workflow.");
  const text = JSON.stringify(run);
  if (text.length > MAX_BYTES) return fail("The run is too large to keep.");
  const file = fileOf(root, run.runId);
  const before = readFile(file);
  try {
    fs.mkdirSync(folder(root), { recursive: true });
    const draft = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(draft, text, "utf8");
    // A virus scan or an indexer may hold the file for a moment on Windows: that is no reason to lose the run.
    renameWithRetry(draft, file);
    const ended = Boolean(run.endedAt) && !before?.endedAt;
    if (ended) prune(root, now);
    return { ok: true, ended };
  } catch (error) {
    return fail(String(error?.message || error));
  }
}

/**
 * The runs of one workflow, or of all; `open` alone gives the ones a restart cut off or that wait. `ships(id)` says whether
 * an id is an item of today.
 */
function list(root, { id = "", limit = 20, onlyOpen = false, ships = () => false } = {}) {
  if (!root) return { ok: true, runs: [] };
  const max = Math.max(1, Math.min(200, Number(limit) || 20));
  const seen = new Map();
  // A run of a shipped workflow under the id it had before is told with the id of today, so the pages find it.
  const today = (old) => {
    if (!seen.has(old)) {
      const now = shippedIdOf(old);
      seen.set(old, now && ships(now) && formerKey(root, now) ? now : old);
    }
    return seen.get(old);
  };
  return {
    ok: true,
    runs: all(root)
      .map((run) => (today(run.id) === run.id ? run : { ...run, id: today(run.id) }))
      .filter((run) => (!id || run.id === id) && (!onlyOpen || open(run)))
      .slice(0, max),
  };
}

/** Forgets the runs that are over, for "Clear history". One that still runs or waits for the owner stays. */
function clear(root) {
  if (!root) return 0;
  const over = all(root).filter((run) => !open(run));
  for (const run of over) fs.rmSync(fileOf(root, run.runId), { force: true });
  return over.length;
}

function read(root, runId) {
  if (!root || !isRunId(runId)) return fail("That run is no longer kept.");
  const run = readFile(fileOf(root, runId));
  return run ? { ok: true, run } : fail("That run is no longer kept.");
}

const FAILURES = { stopped: "cancelled" };
const TRIGGERS = { undo: "page", "windows-task": "schedule" };
/** The row a finished run writes in the one run log, or null for a run that ran nothing. */
function logRow(run) {
  if (run.state === "nothing" || run.state === "previewed") return null;
  const ok = run.state === "done";
  const trigger = String(run.trigger?.kind || "page");
  return {
    at: Number(run.startedAt) || Date.now(),
    id: run.id,
    trigger: TRIGGERS[trigger] || trigger,
    decision: "allow",
    ok,
    ms: Number(run.ms) || 0,
    private: run.private === true,
    ...(ok ? {} : { error: String(run.error || run.summary || "a step did not finish") }),
    ...(ok ? {} : { failure: FAILURES[run.state] || "tool" }),
    ...(run.private === true ? {} : { summary: String(run.summary || "") }),
  };
}

module.exports = { DIR, KEEP, KEEP_MS, isRunId, save, list, read, clear, logRow };
