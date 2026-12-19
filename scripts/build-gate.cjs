#!/usr/bin/env node
"use strict";

/**
 * What the build must do before it builds: read the RECORDED readiness of this PC (runtime/readiness.json, written by setup
 * and by Doctor with scripts/setup-readiness.cjs) and decide, once, which of the two earlier parts still have to run.
 *
 *   ready   (exit 0)   setup or Doctor already left this PC with no required item open: neither runs, the build starts.
 *   refresh (exit 15)  the record is ready with nothing required open and only the dependency files (package.json or
 *                      package-lock.json) or a recorded input (kernel requirements, Python series, offline packs, Electron pin)
 *                      differ from the verdict: `--refresh` brings node_modules, Electron, the packs and the Python packages in
 *                      line (only what changed), records the new verdict and the build starts. Doctor does not run; a refresh
 *                      that fails falls back to Doctor once.
 *   doctor  (exit 10)  setup ran, but a required item is still open (or the dependency files changed): Doctor runs ONCE.
 *                      Setup never runs again for that.
 *   setup   (exit 20)  nothing is recorded for this PC (a first run, another PC, or the PC changed): setup, then Doctor.
 *   notReady (exit 30) Doctor itself already ran on this PC and left a required item open: Doctor does not run a second
 *                      time for the same state; the build stops with NOT READY FOR BUILD and the fix of each item.
 *
 * An item FRIDAY installs later from Install Manager / Models is never required, so it never blocks and never re-triggers.
 * `--final` is the check AFTER Doctor: exit 30 and the NOT READY FOR BUILD lines with the fix of each item when a required
 * item is still open, else exit 0. build-windows.cmd and prepareEnvironment of scripts/build-pipeline.cjs use it.
 * Stdlib only, never throws. Windows behaviour is unverified (Linux unit tests only).
 */
/** `2026-12-15 15:42`: the stored UTC time as this PC's clock shows it (the console prints local times everywhere else). */
function localStamp(at) {
  const date = new Date(String(at || ""));
  if (Number.isNaN(date.getTime()))
    return String(at || "")
      .slice(0, 16)
      .replace("T", " ");
  const two = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}`;
}

const fs = require("node:fs");
const path = require("node:path");

const PREFIX = "[FRIDAY]";
const CODES = Object.freeze({ ready: 0, doctor: 10, refresh: 15, setup: 20, notReady: 30 });

const defaultRoot = () => {
  try {
    return require("./friday-root.cjs").workspaceRootOrDev({ record: false }).root || "";
  } catch {
    return "";
  }
};

/**
 * Labels of the recorded inputs (record.inputs: py, python, packs, electron) that differ from the files in `repo` now. A record
 * from before a field existed has no value for it and never reports it, so an older verdict is not refreshed for nothing.
 */
function changedInputs(record, repo) {
  const was = (record && record.inputs) || {};
  if (!Object.keys(was).length) return [];
  const now = require("./npm-newest.cjs").inputsFingerprint(repo);
  const out = [];
  if (was.py && was.py !== now.py) out.push("kernel requirements");
  if (was.python && was.python !== now.python) out.push("Python series");
  if (was.packs && was.packs !== now.packs) out.push("offline packs");
  if (was.electron && was.electron !== now.electron) out.push("Electron pin");
  return out;
}

/**
 * The label of the first REQUIRED item (setup-readiness assessNotices) the notice record holds open that was recorded
 * after the verdict `since` (its `at`), or "" when none is. An item the verdict already weighed (recorded before it) is the
 * verdict's own business. `readiness` is the readiness module (a stub without assessNotices uses the real one),
 * `readNotices` the notice reader (tests). Best effort: a record that cannot be read opens nothing.
 */
function openSince(readiness, readNotices, home, since) {
  try {
    const verdictAt = Date.parse(String(since || ""));
    if (!Number.isFinite(verdictAt)) return "";
    const assess =
      readiness && typeof readiness.assessNotices === "function"
        ? readiness.assessNotices
        : require("./setup-readiness.cjs").assessNotices;
    const read = readNotices || ((root) => require("./setup-notices.cjs").readNotices(root));
    const later = (read(home) || []).filter(
      (entry) => entry && Date.parse(String(entry.at || "")) > verdictAt,
    );
    if (!later.length) return "";
    const open = assess(later).blockers || [];
    const first = open.find((row) => row && (row.label || row.id));
    return first ? String(first.label || first.id) : "";
  } catch {
    return "";
  }
}

/**
 * `{ state: "ready"|"doctor"|"setup"|"notReady", reason, record }` for the PC `root` (the FRIDAY data folder) and the project folder
 * `project` (package.json). FRIDAY_REDO_SETUP=1 asks for the full setup again. A ready record is not trusted while the
 * notice record holds a required item open (recorded after the verdict): Doctor runs once. deps (tests): readiness, ledger,
 * exists, readNotices.
 */
function decide({ root, project, env = process.env, ...deps } = {}) {
  const home = root || defaultRoot();
  const repo = project || path.resolve(__dirname, "..");
  if (String(env.FRIDAY_REDO_SETUP || "").trim() === "1")
    return {
      state: "setup",
      reason: "setup was asked for again (FRIDAY_REDO_SETUP=1)",
      record: null,
    };
  if (!home) return { state: "setup", reason: "no FRIDAY folder is recorded yet", record: null };
  try {
    const readiness = deps.readiness || require("./setup-readiness.cjs");
    const ledger = deps.ledger || require("./setup-ledger.cjs");
    const exists = deps.exists || ((file) => fs.existsSync(file));
    const record = readiness.readRecord({ root: home });
    const known = ledger.readLedger({ root: home });
    const ledgerFile = path.join(home, "runtime", "setup-ledger.json");
    if (!record) {
      if (known.stale)
        return { state: "setup", reason: "this PC changed since the last setup", record: null };
      if (exists(ledgerFile) || Object.keys(known.items || {}).length)
        return {
          state: "doctor",
          reason: "setup ran here but left no verdict; Doctor checks this PC once",
          record: null,
        };
      return { state: "setup", reason: "no setup is recorded for this PC", record: null };
    }
    if (record.ready !== true || (record.blockers || []).length) {
      const unchanged = !record.pkg || require("./npm-newest.cjs").fingerprint(repo) === record.pkg;
      if (record.by === "doctor" && unchanged && exists(path.join(repo, "node_modules")))
        return {
          state: "notReady",
          reason: `Doctor already ran on this PC and a required item is still open; it does not run a second time (fix the item, then run npm run doctor)`,
          record,
        };
      const names = (record.blockers || []).map((row) => row.label || row.id).filter(Boolean);
      return {
        state: "doctor",
        reason: `${names.length || "a"} required item${names.length === 1 ? " is" : "s are"} open${names.length ? ` (${names.slice(0, 4).join(", ")})` : ""}; Doctor runs once`,
        record,
      };
    }
    // A required item recorded open AFTER the verdict (a runner update that left no starting llama.cpp, run on its own
    // or by the app) is not covered by it: Doctor runs once instead of the build trusting the record.
    const opened = openSince(readiness, deps.readNotices, home, record.at);
    if (opened)
      return {
        state: "doctor",
        reason: `${opened} was recorded open after the last verdict; Doctor runs once`,
        record,
      };
    if (record.pkg) {
      const now = require("./npm-newest.cjs").fingerprint(repo);
      if (now !== record.pkg) {
        // Nothing required is open: only the packages differ, and the build refreshes exactly those itself.
        if (exists(path.join(repo, "node_modules")))
          return {
            state: "refresh",
            reason:
              "package.json or package-lock.json changed since the last verdict; the build refreshes the packages (Doctor does not run)",
            record,
          };
        return {
          state: "doctor",
          reason:
            "package.json or package-lock.json changed and node_modules is missing; Doctor runs once",
          record,
        };
      }
    }
    if (!exists(path.join(repo, "node_modules")))
      return { state: "doctor", reason: "node_modules is missing; Doctor runs once", record };
    // An update re-records the package fingerprint after its npm ci (scripts/setup-readiness.cjs rerecordPackages), so the
    // package files alone no longer say that the kernel requirements, the Python pins, the packs for the EXE or the Electron
    // pin moved. The inputs the verdict recorded do: only what changed is refreshed, Doctor does not run.
    const moved = changedInputs(record, repo);
    if (moved.length)
      return {
        state: "refresh",
        reason: `${moved.join(", ")} changed since the last verdict; the build refreshes exactly those (Doctor does not run)`,
        record,
      };
    return {
      state: "ready",
      reason: `${record.by === "doctor" ? "Doctor" : "setup"} already verified this PC (${localStamp(record.at)}); neither runs again`,
      record,
    };
  } catch {
    return { state: "setup", reason: "the recorded readiness could not be read", record: null };
  }
}

const defaultInstallState = (repo) => {
  const state = require("./electron-module.cjs").load("source-update.cjs").npmInstallState(repo);
  if (state === "match" || state === "missing") return state;
  try {
    // The stamp setup, Doctor and the build trust (node_modules/.friday-lock-sha): when it says the lock is installed, so is it.
    if (require("./build-pipeline.cjs").installedMatchesLock(repo)) return "match";
  } catch {
    /* the first answer stands */
  }
  return state;
};

const defaultRun = (repo, env) => (script, args) => {
  const result = require("node:child_process").spawnSync(
    process.execPath,
    [path.join(repo, script), ...args],
    { cwd: repo, env, stdio: "inherit", windowsHide: true },
  );
  return result.status === null ? 1 : result.status;
};

/**
 * The cheap in-build refresh that replaces Doctor when only the dependency files changed (state "refresh"): npm ci only when
 * node_modules does not match the lockfile, the Electron binary through ensure-electron (a copy that runs is kept, nothing
 * is downloaded for it), the packs for the EXE only when config/wheelhouse.lock.json or the toolchain files changed, the
 * Python packages only when kernel/requirements*.txt changed, then the verdict is recorded again with the new fingerprints
 * (by "build"). `{ ok, reason }`: ok false when the record is not ready, node_modules is missing or any step failed, and the
 * caller then runs Doctor once. deps (tests): readiness, npmNewest, installState, npmCi, run(script, args) -> exit code, log.
 */
function refresh({ root, project, env = process.env, ...deps } = {}) {
  const log = deps.log || console.log;
  const say = (text) => log(`${PREFIX} ${text}`);
  try {
    const home = root || defaultRoot();
    const repo = project || path.resolve(__dirname, "..");
    const readiness = deps.readiness || require("./setup-readiness.cjs");
    const npm = deps.npmNewest || require("./npm-newest.cjs");
    const record = home ? readiness.readRecord({ root: home }) : null;
    if (!record || record.ready !== true || (record.blockers || []).length)
      return { ok: false, reason: "no ready verdict is recorded" };
    const state = (deps.installState || defaultInstallState)(repo);
    if (state === "missing") return { ok: false, reason: "node_modules is missing" };
    const run = deps.run || defaultRun(repo, env);
    if (state !== "match") {
      say("npm packages differ from package-lock.json; npm ci");
      try {
        (deps.npmCi || ((dir) => require("./build-pipeline.cjs").npmCi(dir)))(repo);
      } catch (error) {
        return { ok: false, reason: `npm ci failed: ${String((error && error.message) || error)}` };
      }
    }
    const was = record.inputs || {};
    const now = npm.inputsFingerprint(repo);
    if (was.electron && was.electron !== now.electron)
      say(
        `the Electron pin moved (${was.electron} -> ${now.electron}); the binary is checked against it`,
      );
    const electron = run("scripts/ensure-electron.cjs", ["--quiet"]);
    if (electron !== 0)
      return {
        ok: false,
        // Exit 3: Electron is verified and only the NSIS installer tools failed (scripts/ensure-electron.cjs).
        reason:
          electron === 3
            ? "the NSIS installer tools could not be fetched (Electron is verified): npm run setup:electron"
            : "the Electron binary could not be verified",
      };
    if (was.packs !== now.packs) {
      say("the packs for the EXE changed; checking them");
      if (
        run("scripts/stage-toolchain.cjs", ["--cache-complete"]) !== 0 &&
        run("scripts/stage-toolchain.cjs", []) !== 0
      )
        return { ok: false, reason: "the packs for the EXE could not be staged" };
    }
    if (was.py !== now.py || (was.python && was.python !== now.python)) {
      say("kernel requirements or the Python series changed; installing the Python packages");
      if (run("scripts/setup-python.cjs", []) !== 0)
        return { ok: false, reason: "the Python packages could not be installed" };
    }
    const done = readiness.persist(
      {
        state: record.state,
        ready: true,
        stoppedAt: 0,
        blockers: [],
        later: Number(record.later) || 0,
        laterOwner: Number(record.laterOwner) || 0,
      },
      { root: home, by: "build" },
    );
    if (!done) return { ok: false, reason: "the new verdict could not be recorded" };
    say("packages refreshed; the verdict of this PC is recorded again");
    return { ok: true, reason: "refreshed" };
  } catch (error) {
    return { ok: false, reason: String((error && error.message) || error) };
  }
}

/**
 * The check after Doctor: `{ ok, lines }`. ok is false only when the record of this PC says a required item is open; lines
 * are the printed `Later:`, `NOT READY FOR BUILD` and `Fix:` lines. No record at all is ok (the build's own check decides).
 */
function finalCheck({ root, ...deps } = {}) {
  try {
    const readiness = deps.readiness || require("./setup-readiness.cjs");
    const record = readiness.readRecord({ root: root || defaultRoot() });
    if (!record || record.ready === true) return { ok: true, lines: [] };
    const lines = readiness.verdictLines(
      {
        state: readiness.STATES.NOT_READY,
        ready: false,
        stoppedAt: Number(record.stoppedAt) || 0,
        blockers: (record.blockers || []).map((row) => ({ ...row, unreached: false })),
        later: Number(record.later) || 0,
        laterOwner: Number(record.laterOwner) || 0,
      },
      { listedAbove: false },
    );
    return { ok: false, lines };
  } catch {
    return { ok: true, lines: [] };
  }
}

function cli(argv, env = process.env) {
  const at = argv.indexOf("--root");
  const root = at >= 0 && argv[at + 1] ? path.resolve(argv[at + 1]) : "";
  if (argv.includes("--final")) {
    const result = finalCheck({ root });
    for (const line of result.lines)
      console.log(line.startsWith(PREFIX) ? line : `${PREFIX} ${line}`);
    return result.ok ? CODES.ready : CODES.notReady;
  }
  if (argv.includes("--refresh")) {
    const result = refresh({ root, env });
    if (!result.ok)
      console.log(`${PREFIX} refresh not possible (${result.reason}); Doctor runs once`);
    return result.ok ? CODES.ready : CODES.doctor;
  }
  const verdict = decide({ root, env });
  console.log(`${PREFIX} ${verdict.reason}`);
  return CODES[verdict.state];
}

module.exports = { CODES, decide, changedInputs, refresh, finalCheck, cli };

if (require.main === module) process.exitCode = cli(process.argv.slice(2));
