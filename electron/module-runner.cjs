// FRIDAY · how a module runs.
//
// One runner for every module, shipped or added, Python or JavaScript: tool-lifecycle.cjs runPack, the sandbox that runs
// every added tool. The module's own files go in unchanged; beside them FRIDAY puts her side of the run
// (module-kit/friday_module_run.py, friday-module-run.js) and what a Python module may import (friday_kit.py). The job
// says which action, with which checked parameters, which saved records, and which folders it may read and write.
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const KIT = path.join(__dirname, "module-kit");
const PYTHON_ENTRY = "friday_module_run.py";
const NODE_ENTRY = "friday-module-run.js";
const DEFAULT_TIMEOUT_MS = 60_000;
/** FRIDAY's own records in the workspace: a module may read a folder there, but never writes in these. */
const KEEP = ["config", "security", "Security", "logs", "database", "memory", "data", "backup"];
const TREES = ["agents", "skills", "tools", "plugins", "modules", "workflows"];
/** Holds keys and enrolment: not even read. */
const REFUSE = ["security", "Security"];

const kitFiles = new Map();
function kitFile(name) {
  if (!kitFiles.has(name)) kitFiles.set(name, fs.readFileSync(path.join(KIT, name)));
  return { path: name, data: kitFiles.get(name) };
}

const unique = (list) => [...new Set(list.filter(Boolean).map(String))];
const under = (root, names) => (root ? names.map((name) => path.join(root, name)) : []);

/**
 * What one action may touch, by the tier its manifest declares: a safe one is held to looking even when its code reads as
 * more (the owner is then asked for that higher tier first). The folders are the ones the owner allows FRIDAY (`{ workspace, read, write, readOnly }`);
 * `given` are the places he named for this run, which stay readable even for a module that asked for no folder at all.
 */
function policyOf({ manifest, action, folders, given = [], shipped }) {
  const may = (pattern) => manifest.permissions.some((one) => pattern.test(one));
  const { workspace, read = [], write = [], readOnly = [] } = folders;
  const reads = may(/^(?:fs\.|filesystem|git$)/) ? [workspace, ...read, ...write] : [];
  const writes =
    action && action.risk !== "safe" && may(/^fs\.write$/) ? [workspace, ...write] : [];
  return {
    read: unique([...reads, ...given]),
    write: unique(writes),
    keep: unique([...readOnly, ...under(workspace, [...KEEP, ...TREES])]),
    refuse: unique(under(workspace, REFUSE)),
    trusted: shipped === true,
    exec: Boolean(action) && action.risk === "exec" && may(/shell|process|exec/i),
    network: Boolean(action?.network),
  };
}

/** The part of a job that is the same for every kind of call. */
function jobOf({ manifest, raw, action, folders, given, shipped, data, checking = false, tier }) {
  return {
    action: action?.name || "",
    function: action?.function || "run",
    args: {},
    preset: action?.preset || {},
    entry: "",
    manifest: raw,
    permissions: manifest.permissions,
    collections: Object.fromEntries(
      Object.entries(manifest.data).map(([name, collection]) => [name, { key: collection.key }]),
    ),
    data: data || {},
    workspace: folders.workspace,
    checking,
    ...(tier ? { tier } : {}),
    policy: policyOf({ manifest, action, folders, given, shipped }),
  };
}

/**
 * Runs one job, or several in one process, in the sandbox. `tier` is the highest tier of what runs. The answer is what
 * the module said, `{ ok, value, changes }`, or why it did not get that far.
 */
async function runJobs({ root, pack, jobs, tier, network, timeoutMs, runPack }) {
  if (!pack.entry) return { ok: false, error: "This module has no code to run." };
  const python = pack.language === "python";
  const clash = pack.files.find((file) =>
    [PYTHON_ENTRY, NODE_ENTRY, "friday_kit.py"].includes(file.path),
  );
  if (clash) return { ok: false, error: `A module may not bring its own ${clash.path}.` };
  const entry = python ? PYTHON_ENTRY : NODE_ENTRY;
  const ready = jobs.map((job) => ({ ...job, entry: pack.entry }));
  const done = await runPack({
    root,
    pack: {
      ...pack,
      manifest: { permissions: network ? ["network"] : [] },
      files: [...pack.files, kitFile(entry), ...(python ? [kitFile("friday_kit.py")] : [])],
      entry,
      derived: tier,
    },
    calls: [{ name: "run", input: { op: "batch", jobs: ready }, ctx: {} }],
    timeoutMs: timeoutMs || DEFAULT_TIMEOUT_MS,
  });
  const answers = done.ok && done.result?.ok ? done.result.value?.value : null;
  if (Array.isArray(answers))
    return { ok: true, answers, ms: done.ms, ...(done.private ? { private: true } : {}) };
  return {
    ok: false,
    ms: done.ms,
    ...(done.halted ? { halted: true } : {}),
    ...(done.timedOut ? { timedOut: true } : {}),
    error: done.halted
      ? done.output
      : done.timedOut
        ? `The module took longer than ${Math.round((timeoutMs || DEFAULT_TIMEOUT_MS) / 1000)} seconds, so it was stopped.`
        : lastLine(done.output || done.error) || "The module ended without an answer.",
  };
}

/** The line of a crash that says what went wrong, without the trace above it. */
function lastLine(output) {
  return (
    String(output || "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !/^(?:at |File |\^+$|Node\.js v)/.test(line))
      .pop() || ""
  ).slice(0, 600);
}

module.exports = { jobOf, policyOf, runJobs };
