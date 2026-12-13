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

/** The parent pid in /proc/<pid>/stat: the field after the closing parenthesis of the name (a name may hold spaces). */
function procParent(pid) {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
    const ppid = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
    return Number.isFinite(ppid) ? ppid : 0;
  } catch {
    return 0;
  }
}

/** Every process on this machine as { pid, ppid, exe, cwd, command }: /proc on Linux, one CIM query on Windows. */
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
      out.push({
        pid: Number(name),
        ppid: procParent(name),
        exe: read("exe"),
        cwd: read("cwd"),
        command: "",
      });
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
          "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,ExecutablePath,CommandLine | ConvertTo-Json -Compress",
        ],
        { encoding: "utf8", windowsHide: true, timeout: 20000, maxBuffer: 32 * 1024 * 1024 },
      );
      const parsed = JSON.parse(raw || "[]");
      return (Array.isArray(parsed) ? parsed : [parsed]).map((row) => ({
        pid: Number(row.ProcessId),
        ppid: Number(row.ParentProcessId) || 0,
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

/** The pids above `pid` in `rows` (parent, its parent, ...), following ppid; a loop in a stale list ends the walk. */
function ancestorsOf(rows, pid) {
  const parent = new Map();
  for (const row of rows || []) if (row && row.ppid) parent.set(Number(row.pid), Number(row.ppid));
  const seen = new Set();
  let at = parent.get(Number(pid));
  while (at && at !== Number(pid) && !seen.has(at)) {
    seen.add(at);
    at = parent.get(at);
  }
  return seen;
}

/** `roots` and every pid below them in `rows` (child, grandchild, ...), following ppid. */
function descendantsOf(rows, roots) {
  const family = new Set([...roots].map(Number).filter(Boolean));
  let grew = true;
  while (grew) {
    grew = false;
    for (const row of rows || []) {
      if (row && row.ppid && family.has(Number(row.ppid)) && !family.has(Number(row.pid))) {
        family.add(Number(row.pid));
        grew = true;
      }
    }
  }
  return family;
}

/**
 * Leak check by place: any process whose program, working folder or command line is under `dir` (the checkout or the
 * folder a build wrote). Such a process is what makes the folder refuse to be deleted. This process and its ancestors
 * (the build node and build-windows.cmd name the checkout on their command lines) are never a leak, and neither is a
 * pid in `ignore` (the list taken before the launch). `list` injects the process list (tests).
 */
function leakCheckUnder(dir, list = listProcesses, { ignore = new Set() } = {}) {
  const found = [];
  const rows = list();
  const skip = ancestorsOf(rows, process.pid);
  for (const row of rows) {
    if (!row || Number(row.pid) === process.pid) continue;
    if (skip.has(Number(row.pid)) || ignore.has(Number(row.pid))) continue;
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

/**
 * Stops one process and its tree: System32 taskkill /T /F on Windows, a signal elsewhere. `run` and `signal` are
 * injected in tests, so no real process is touched there. Returns whether the call went out.
 */
function killPid(
  pid,
  {
    platform = process.platform,
    run = (file, args) => spawnSync(file, args, { windowsHide: true }),
    signal = (id) => process.kill(id),
  } = {},
) {
  try {
    if (platform === "win32") {
      run(path.join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe"), [
        "/PID",
        String(pid),
        "/T",
        "/F",
      ]);
    } else signal(Number(pid));
    return true;
  } catch {
    return false;
  }
}

/**
 * After a launch: stops what that launch left under `dir`, then looks again. A process is stopped only when it is of
 * the launched child's process tree (`tree`: the pids recorded while it ran, widened by ppid in the list now), was not
 * in `before` (the pids listed before the launch), is not this process or an ancestor, and its program file is under
 * `dir`. The list is read again just before each stop and the pid must still name the same program (a reused pid is
 * left alone). Anything else under `dir` (npm run dev, the owner's running FRIDAY, an editor) is only reported. With no
 * `before` or no `tree` nothing is stopped. Polls up to `wait` ms for the stopped ones to go. Returns
 * { ok, found, killed }: `found` is what is still there.
 */
async function stopLeftovers(
  dir,
  {
    before = new Set(),
    tree = new Set(),
    list = listProcesses,
    kill = killPid,
    wait = 3000,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  } = {},
) {
  let rows = list();
  const check = () => leakCheckUnder(dir, () => rows, { ignore: before });
  let now = check();
  const killed = [];
  if (before.size > 0 && tree.size > 0) {
    const family = descendantsOf(rows, tree);
    for (const row of now.found) {
      if (!family.has(row.pid) || !isUnder(row.exe, dir)) continue;
      const fresh = list().find((item) => item && Number(item.pid) === row.pid);
      if (!fresh || fresh.exe !== row.exe) continue;
      if (kill(row.pid)) killed.push(row.pid);
    }
  }
  if (killed.length === 0) return { ...now, killed };
  const deadline = Date.now() + wait;
  do {
    await sleep(250);
    rows = list();
    now = check();
  } while (now.found.some((row) => killed.includes(row.pid)) && Date.now() < deadline);
  return { ...now, killed };
}

module.exports = {
  waitForExit,
  ancestorsOf,
  descendantsOf,
  killPid,
  stopLeftovers,
  leakCheckUnder,
  listProcesses,
  killTree,
  readText,
  pidAlive,
  childPids,
  leakCheck,
  leakCheckRegistry,
};
