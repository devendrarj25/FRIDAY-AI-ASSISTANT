/**
 * Node.js and npm run `npm run setup`, so a newer release cannot be installed from inside it. When a supported copy is
 * installed it is USED and never uninstalled; a newer release is put in only by the safe upgrade of setup-windows.ps1:
 * the installer is downloaded and checked first (nodejs.org SHASUMS256 and the OpenJS Foundation signature), a visible
 * PowerShell window waits for the setup's npm command to end, runs the verified MSI as one Windows Installer upgrade
 * (one permission prompt, rolled back by Windows Installer when it fails), then checks that node and npm answer, and
 * puts the old copy back when they do not. `winget upgrade` is never used on Node.js: it uninstalls the old MSI and
 * installs the new one as two separate runs, and a failure between them leaves a PC with no Node.js.
 *
 * Every Node.js program (npm, Doctor, the build) holds node.exe open, so none of them may wait for that window: they say
 * it is still open and end (exit 75); only a CMD wait (scripts/build-windows.cmd) is safe. The helper's process id is in
 * a lock file in the temp folder (written BEFORE the helper starts); a lock that is old, or whose process is gone, is
 * ignored and removed.
 *
 * The helper writes one result line per tool (label|from|to|exit code|version that answers afterwards|phase|log). The
 * next setup, doctor or build says once what happened, names the one command that works without npm
 * (scripts\setup-windows.cmd, or scripts\update-node.cmd for Node.js) and removes the file, so a silent failure
 * (a refused prompt, a restart pending) is never hidden. Result lines of the older helper (five fields) are read too.
 */
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const TEMP_DIR = process.env.TEMP || process.env.TMPDIR || os.tmpdir();
const LOCK = path.join(TEMP_DIR, "friday-running-tools-upgrade.lock");
const RESULT = path.join(TEMP_DIR, "friday-running-tools-upgrade.result");
const LOG = path.join(TEMP_DIR, "friday-running-tools-upgrade.log");
const MAX_WAIT_MS = 15 * 60_000;
/** The exit code of a command that stops because the Node.js update window is still open. */
const BUSY_EXIT = 75;
/** The commands that work with no npm (npm is not there when Node.js is gone). */
const RECOVER = "scripts\\setup-windows.cmd";
const COMMANDS = {
  "Node.js": "scripts\\update-node.cmd (it needs no Node.js and no npm)",
  npm: "npm install --global npm@latest",
};

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

/** The pid of a helper that is still running, or 0. Removes a stale lock. */
function pending(file = LOCK, { now = Date.now(), isAlive = alive } = {}) {
  let pid = 0;
  let age = 0;
  try {
    pid = Number(String(fs.readFileSync(file, "utf8")).trim());
    age = now - fs.statSync(file).mtimeMs;
  } catch {
    return 0;
  }
  if (Number.isInteger(pid) && pid > 0 && age < MAX_WAIT_MS && isAlive(pid)) return pid;
  try {
    fs.rmSync(file, { force: true });
  } catch {
    /* the next run removes it */
  }
  return 0;
}

function atLeast(have, want) {
  const a = String(have).split(".").map(Number);
  const b = String(want).split(".").map(Number);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] || 0;
    const y = b[i] || 0;
    if (Number.isNaN(x) || Number.isNaN(y)) return false;
    if (x !== y) return x > y;
  }
  return true;
}

/** What each phase of the helper's result means for the person, in one line (the phases of Invoke-NodeUpgrade). */
function phaseLine(phase, { label, from, to, now, code }) {
  const log = ` Log: ${LOG}`;
  switch (phase) {
    case "updated":
      return `[FRIDAY] ok       ${label} was updated from ${from} to ${now} after the last setup`;
    case "restart":
      return `[FRIDAY] ok       ${label} ${to} is installed after the last setup; ${label} ${now || from} answers until Windows restarts, restart Windows to finish`;
    case "kept":
      return `[FRIDAY] ok       ${label} ${now || from} was kept: the update to ${to} was not applied and nothing was changed. To update it later run ${COMMANDS[label] || "npm run setup"}.${log}`;
    case "declined":
      return `[FRIDAY] ok       ${label} ${now || from} was kept: the Windows permission prompt for the ${to} update was declined, so nothing was changed. To update it later run ${COMMANDS[label] || "npm run setup"}.`;
    case "restored":
      return `[FRIDAY] WARN     the ${label} ${to} update after the last setup failed (exit code ${code || "unknown"}); the old ${label} ${now || from} was put back and answers. To try again run ${COMMANDS[label] || "npm run setup"}.${log}`;
    case "bootstrapped":
      return `[FRIDAY] WARN     the ${label} ${to} update after the last setup failed (exit code ${code || "unknown"}) and the machine copy could not be restored; ${label} ${now} was installed for this Windows user instead (open a new terminal). To repair the machine copy run ${COMMANDS[label] || RECOVER}.${log}`;
    case "failed":
      return `[FRIDAY] FAIL     ${label} is NOT installed on this PC after the last setup (the ${to} update failed with exit code ${code || "unknown"} and could not be undone). npm does not work now: run ${RECOVER} (it needs no npm and installs Node.js again), then open a new terminal.${log}`;
    default:
      return "";
  }
}

/** The lines that say whether the last helper's updates took effect. Reads and removes the result file. */
function reportResult({ file = RESULT, log = console.log } = {}) {
  let text = "";
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return [];
  }
  const lines = [];
  for (const row of text.split(/\r?\n/)) {
    const [label, from, to, code, now, phase] = row.trim().split("|");
    if (!label || !to) continue;
    const fields = { label, from, to, code, now };
    const byPhase = phase ? phaseLine(phase, fields) : "";
    if (byPhase) {
      lines.push(byPhase);
    } else if (now && atLeast(now, to)) {
      lines.push(
        `[FRIDAY] ok       ${label} was updated from ${from} to ${now} after the last setup`,
      );
    } else if (now && now !== from && atLeast(now, from)) {
      // The version moved up, only not to the one that was promised (the package source offered an older release):
      // that is progress, not a failure, so it is said with its real before and after.
      lines.push(
        `[FRIDAY] ok       ${label} moved from ${from} to ${now} after the last setup (${to} was not offered yet; newer ones install on a later setup)`,
      );
    } else {
      lines.push(
        `[FRIDAY] WARN     the ${label} ${to} update after the last setup did not take effect (exit code ${code || "unknown"}; ${label} answers ${now || "nothing"}). ${label} ${from} keeps working. To update it, run: ${COMMANDS[label] || "npm run setup"}. If ${label} does not answer at all, run ${RECOVER} (it needs no npm). Log: ${LOG}`,
      );
    }
  }
  try {
    fs.rmSync(file, { force: true });
  } catch {
    /* the next run reads it again */
  }
  for (const line of lines) log(line);
  return lines;
}

/** The line a Node.js command prints when the update window is still open (it cannot wait: it holds node.exe itself). */
function busyLine() {
  return `[FRIDAY] the Node.js / npm update window from the last setup is still open: answer its Windows prompt and wait until it says it is done (or close it), then run this command again. A command that runs on node.exe cannot wait for it, because the update replaces node.exe. Nothing is changed by this command.`;
}

/**
 * Called first by Doctor and the build, which both run on node.exe. A finished helper's result is reported; a helper that
 * is still running is NOT waited for (waiting would keep node.exe open under it, and the helper replaces node.exe): the
 * command says so and ends with BUSY_EXIT through `onBusy`. Returns true when it had to stop (only with an `onBusy` that
 * returns), false when nothing is pending.
 */
function waitForPending({
  file = LOCK,
  result = RESULT,
  log = console.log,
  isAlive = alive,
  now = Date.now,
  onBusy = null,
} = {}) {
  const pid = pending(file, { now: now(), isAlive });
  if (!pid) {
    reportResult({ file: result, log });
    return false;
  }
  log(busyLine());
  if (onBusy) onBusy(BUSY_EXIT);
  else process.exit(BUSY_EXIT);
  return true;
}

module.exports = {
  LOCK,
  RESULT,
  LOG,
  MAX_WAIT_MS,
  BUSY_EXIT,
  RECOVER,
  COMMANDS,
  atLeast,
  pending,
  phaseLine,
  busyLine,
  reportResult,
  waitForPending,
};

if (require.main === module && process.argv.includes("--report")) reportResult();
