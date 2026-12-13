/**
 * One launch harness for the packaged app.
 * Readiness, the boot self-test, and installer smoke share this kill, marker
 * read, and leak check. The harness owns the process it spawned. It does not
 * decide which processes the running app owns.
 */
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

function killTree(child) {
  if (!child) return false;
  try {
    if (process.platform === "win32" && child.pid) {
      spawnSync(
        path.join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe"),
        ["/PID", String(child.pid), "/T", "/F"],
        { windowsHide: true },
      );
      return true;
    }
    if (typeof child.kill === "function") {
      child.kill();
      return true;
    }
  } catch {
    /* already gone */
  }
  return false;
}

function readText(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

function pidAlive(pid) {
  const id = Number(pid);
  if (!Number.isFinite(id) || id <= 0) return false;
  try {
    process.kill(id, 0);
    return true;
  } catch {
    return false;
  }
}

function childPids(child) {
  const pid = Number(child && child.pid);
  return pid ? [pid] : [];
}

/** After a lifecycle exit, none of these pids should still be alive. */
function leakCheck(pids) {
  const alive = [];
  for (const pid of Array.isArray(pids) ? pids : []) {
    if (pidAlive(pid)) alive.push(Number(pid));
  }
  return { ok: alive.length === 0, alive };
}

function leakCheckRegistry(file) {
  let rows = [];
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    rows = Array.isArray(parsed) ? parsed : parsed.pids || [];
  } catch {
    rows = [];
  }
  return leakCheck(rows.map((row) => row && row.pid));
}

/** Resolves once the child has exited (or after timeoutMs): a kill that is not waited for can race the cleanup after it. */
function waitForExit(child, timeoutMs = 5000) {
  return new Promise((resolve) => {
    if (!child || (child.exitCode !== null && child.exitCode !== undefined)) return resolve(true);
    if (child.signalCode) return resolve(true);
    let timer = null;
    const finish = (value) => {
      clearTimeout(timer);
      resolve(value);
    };
    timer = setTimeout(() => finish(false), timeoutMs);
    if (typeof timer.unref === "function") timer.unref();
    if (typeof child.once === "function") child.once("exit", () => finish(true));
    else finish(true);
  });
}

function normalisedPrefix(dir) {
  const base = path.resolve(String(dir || "")).replace(/[\\/]+$/, "");
  return process.platform === "win32" ? base.toLowerCase() : base;
}

function isUnder(file, dir) {
  const text = String(file || "");
  if (!text || !dir) return false;
  const value = process.platform === "win32" ? text.toLowerCase() : text;
  const prefix = normalisedPrefix(dir);
  return (
    value === prefix || value.startsWith(`${prefix}${path.sep}`) || value.startsWith(`${prefix}/`)
  );
}

/** Every process on this machine as { pid, exe, cwd, command }: /proc on Linux, one CIM query on Windows. */
function listProcesses() {
  if (process.platform === "linux") {
    const out = [];
    for (const name of fs.readdirSync("/proc")) {
      if (!/^\d+$/.test(name)) continue;
      const read = (entry) => {
        try {
          return fs.readlinkSync(`/proc/${name}/${entry}`);
        } catch {
          return "";
        }
      };
      out.push({ pid: Number(name), exe: read("exe"), cwd: read("cwd"), command: "" });
    }
    return out;
  }
  if (process.platform === "win32") {
    try {
      const raw = require("node:child_process").execFileSync(
        path.join(
          process.env.SystemRoot || "C:\\Windows",
          "System32",
          "WindowsPowerShell",
          "v1.0",
          "powershell.exe",
        ),
        [
          "-NoProfile",
          "-NonInteractive",
          "-ExecutionPolicy",
          "Bypass",
          "-Command",
          "Get-CimInstance Win32_Process | Select-Object ProcessId,ExecutablePath,CommandLine | ConvertTo-Json -Compress",
        ],
        { encoding: "utf8", windowsHide: true, timeout: 20000, maxBuffer: 32 * 1024 * 1024 },
      );
      const parsed = JSON.parse(raw || "[]");
      return (Array.isArray(parsed) ? parsed : [parsed]).map((row) => ({
        pid: Number(row.ProcessId),
        exe: row.ExecutablePath || "",
        cwd: "",
        command: row.CommandLine || "",
      }));
    } catch {
      return [];
    }
  }
  return [];
}

/**
 * Leak check by place: any process (other than this one) whose program, working folder or command line is under `dir`
 * (the checkout or the folder a build wrote). Such a process is what makes the folder refuse to be deleted.
 * `list` injects the process list (tests).
 */
function leakCheckUnder(dir, list = listProcesses) {
  const found = [];
  for (const row of list()) {
    if (!row || Number(row.pid) === process.pid) continue;
    const inCommand =
      row.command &&
      dir &&
      String(row.command).toLowerCase().includes(normalisedPrefix(dir).toLowerCase());
    if (isUnder(row.exe, dir) || isUnder(row.cwd, dir) || inCommand) {
      found.push({ pid: Number(row.pid), exe: row.exe || "", cwd: row.cwd || "" });
    }
  }
  return { ok: found.length === 0, found };
}

module.exports = {
  waitForExit,
  leakCheckUnder,
  listProcesses,
  killTree,
  readText,
  pidAlive,
  childPids,
  leakCheck,
  leakCheckRegistry,
};
