/**
 * One owner for start, hide, restart, and exit.
 * Only processes FRIDAY started are stopped. The owner's own runtimes stay up.
 *
 * Electron's app.exit(code) closes windows immediately and does not emit
 * before-quit or will-quit. A caller that fires quit and then exit
 * in the same turn leaves the quit cleanup unfinished. This module awaits
 * cleanup, then exits once.
 */

const { spawn, spawnSync, execFile, execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const GRACE_MS = 5000;
const KERNEL_WAIT_MS = 3500;
const SESSION_GRACE_MS = 2500;
// Each cleanup step has its own bound so one slow step cannot eat the whole grace and skip the rest.
const STEP_BOUNDS_MS = {
  microphone: 1000,
  flush: 1500,
  plugins: 1000,
  kernel: 2500,
  wake: 1500,
};
const DEFAULT_STEP_MS = 2500;
// The steps that run alone and in this order: the pages save first, and the windows and the lock go last.
const SERIAL_HEAD = ["microphone", "flush"];
const SERIAL_TAIL = ["tray", "windows", "lock"];
// After app.exit, a process that is still here this long later is ended from outside.
const ESCALATE_MS = 2000;
const RESTART_WAIT_MS = 8000;

const APP_RESTART = "app_restart";
const APP_SHUTDOWN = "app_shutdown";

const OWNED_ROLES = new Set([
  "microphone",
  "downloads",
  "tasks",
  "kernel",
  "stt",
  "tts",
  "wake",
  "browser",
  "sandbox",
  "terminal",
  "runner",
  "mcp",
  "tool",
  "plugin-worker",
  "installer",
  "tray",
  "windows",
]);

const SHUTDOWN_ORDER = [
  "microphone",
  // The page's last settings and state go to disk before anything it talks to is stopped: its save delay may
  // not have fired, and destroying the window does not run its page-hide handlers reliably.
  "flush",
  "downloads",
  "tasks",
  "runner",
  "plugins",
  "browser",
  "kernel",
  "stt",
  "tts",
  "wake",
  "sandbox",
  "terminal",
  "tray",
  "windows",
  "lock",
  "exit",
];

function isAppControl(name) {
  const tool = String(name || "");
  return tool === APP_RESTART || tool === APP_SHUTDOWN;
}

function alwaysAsk(name) {
  return isAppControl(name);
}

/** The owner's own local engines. FRIDAY did not start these. */
function isOwnerRuntime(command) {
  return /ollama|lm[\s-]?studio|lms\.exe/i.test(String(command || ""));
}

function shouldStop(entry) {
  if (!entry || typeof entry !== "object") return false;
  if (isOwnerRuntime(entry.command)) return false;
  return OWNED_ROLES.has(String(entry.role || ""));
}

function processesToStop(list) {
  return (Array.isArray(list) ? list : []).filter(shouldStop);
}

/**
 * Stop every process of one program by image name (Windows only), for a tool
 * FRIDAY started whose children cannot be walked from one pid. Only the tool
 * service module calls it, and only for a service it started itself.
 */
function killImage(name, options = {}) {
  const image = String(name || "");
  if (!/^[\w.-]+\.exe$/i.test(image)) return false;
  if ((options.platform || process.platform) !== "win32") return false;
  try {
    const child = (options.spawn || spawn)(taskkillExe(options.env), ["/F", "/IM", image], {
      windowsHide: true,
      stdio: "ignore",
    });
    if (child && typeof child.unref === "function") child.unref();
    return true;
  } catch {
    return false;
  }
}

/** Signal a pid FRIDAY started and wait until it is gone, or the deadline passes. */
async function waitForProcessGone(pid, options = {}) {
  const id = Number(pid);
  const alive = options.alive || pidAlive;
  const kill = options.kill || ((target) => killProcessTree(target, options));
  const timeoutMs = Math.max(0, Number(options.timeoutMs) || 8000);
  const sleep = options.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  if (!Number.isFinite(id) || id <= 0) return { gone: true, waited: false };
  const started = Date.now();
  if (alive(id)) {
    try {
      kill(id);
    } catch {
      /* the poll below is the result */
    }
  }
  while (alive(id) && Date.now() - started < timeoutMs) {
    await sleep(100);
  }
  return { gone: !alive(id), waited: true };
}

function shutdownPlan() {
  return {
    order: SHUTDOWN_ORDER.slice(),
    graceMs: GRACE_MS,
    kernelWaitMs: KERNEL_WAIT_MS,
    relaunch: false,
  };
}

function restartPlan() {
  return {
    order: SHUTDOWN_ORDER.filter((step) => step !== "exit"),
    graceMs: GRACE_MS,
    kernelWaitMs: KERNEL_WAIT_MS,
    relaunch: "after-owned-exit",
  };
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

function atomSleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.max(0, Number(ms) || 0));
}

function systemRoot(env = process.env) {
  return String(env.SystemRoot || env.SYSTEMROOT || env.windir || "");
}

/** The absolute taskkill.exe (a packaged process may have no System32 on PATH); the bare name where no root is known. */
function taskkillExe(env = process.env) {
  const root = systemRoot(env);
  return root ? path.win32.join(root, "System32", "taskkill.exe") : "taskkill";
}

/** The absolute Windows PowerShell 5.1 (never the bare name, which fails with ENOENT when PATH lacks System32). */
function powershellExe(env = process.env) {
  const root = systemRoot(env);
  return root
    ? path.win32.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
    : "powershell.exe";
}

const TREE_KILL_TIMEOUT_MS = 3000;

/**
 * Whole-tree stop. Windows uses taskkill /T. Other platforms signal the pid.
 * A command that is the owner's own runtime is never signalled. Fire and forget: the exit path uses stopTreeSync.
 */
function killProcessTree(pid, options = {}) {
  const id = Number(pid);
  if (!Number.isFinite(id) || id <= 0) return false;
  if (options.command && isOwnerRuntime(options.command)) return false;
  const platform = options.platform || process.platform;
  if (platform === "win32") {
    try {
      const spawnImpl = options.spawn || spawn;
      const child = spawnImpl(taskkillExe(options.env), ["/pid", String(id), "/T", "/F"], {
        windowsHide: true,
        stdio: "ignore",
      });
      // A missing taskkill.exe is an 'error' event on the child; unhandled it would be an uncaught exception.
      if (child && typeof child.on === "function") child.on("error", () => {});
      if (child && typeof child.unref === "function") child.unref();
      return true;
    } catch {
      return false;
    }
  }
  try {
    const killImpl = options.kill || ((target, signal) => process.kill(target, signal));
    killImpl(id, options.signal || "SIGKILL");
    return true;
  } catch {
    return false;
  }
}

/**
 * The same whole-tree stop, finished before it returns (bounded by TREE_KILL_TIMEOUT_MS). The exit path uses it so
 * the kill is done before app.exit and cannot race the end of this process. Returns true when the stop was run.
 */
function stopTreeSync(pid, options = {}) {
  const id = Number(pid);
  if (!Number.isFinite(id) || id <= 0) return false;
  if (options.command && isOwnerRuntime(options.command)) return false;
  const platform = options.platform || process.platform;
  if (platform === "win32") {
    try {
      const run = options.spawnSync || spawnSync;
      const result = run(taskkillExe(options.env), ["/PID", String(id), "/T", "/F"], {
        windowsHide: true,
        stdio: "ignore",
        timeout: options.timeoutMs || TREE_KILL_TIMEOUT_MS,
      });
      return !(result && result.error);
    } catch {
      return false;
    }
  }
  try {
    const killImpl = options.kill || ((target, signal) => process.kill(target, signal));
    killImpl(id, options.signal || "SIGKILL");
    return true;
  } catch {
    return false;
  }
}

/**
 * Stop a child this app started. On Windows `child.kill()` ends only that one process, so a shell, `npx`, a Python
 * launcher or an installer would leave what it started still running: the whole tree goes there. Elsewhere the signal
 * is sent to the child. Never throws.
 */
function stopChild(child, signal, options = {}) {
  if (!child) return false;
  const platform = options.platform || process.platform;
  try {
    if (platform === "win32" && child.pid) return killProcessTree(child.pid, options);
    return child.kill(signal) !== false;
  } catch {
    return false;
  }
}

function normalizeImage(name) {
  return String(name || "")
    .trim()
    .toLowerCase()
    .replace(/\.exe$/, "")
    .replace(/-mainthread$/, "");
}

const READ_TIMEOUT_MS = 4000;
const WIN_PROBE_FIELDS =
  "$_.Id.ToString() + '|' + $_.ProcessName + '|' + $(try { $_.StartTime.ToUniversalTime().Ticks } catch { '' })";

/** Parse the "name|ticks" answer of one Get-Process probe. */
function parseWindowsIdentity(raw) {
  const out = String(raw).trim();
  if (!out) return null;
  const cut = out.lastIndexOf("|");
  if (cut <= 0 || cut === out.length - 1) return undefined;
  return { image: out.slice(0, cut), startTime: out.slice(cut + 1) };
}

/** Parse /proc/<pid>/stat: the image is the "(comm)" field, the start tick is field 22. */
function parseProcStat(stat) {
  const open = stat.indexOf("(");
  const close = stat.lastIndexOf(")");
  if (open < 0 || close < open) return undefined;
  const fields = stat
    .slice(close + 2)
    .trim()
    .split(/\s+/);
  // After the "(comm)" field the state is field 3, so the start time (field 22) sits at index 19.
  const started = fields[19];
  if (!started) return undefined;
  return { image: stat.slice(open + 1, close), startTime: started };
}

const PS_LINE = /^(\S+\s+\S+\s+\d+\s+[\d:]+\s+\d{4})\s+(.+)$/;

function parsePsIdentity(raw) {
  const out = String(raw).trim();
  if (!out) return null;
  const match = PS_LINE.exec(out);
  if (!match) return undefined;
  return { image: path.basename(match[2]), startTime: match[1] };
}

/** A missing pid is reported by `ps` and Get-Process as exit code 1 or an empty list; anything else is unreadable. */
function missingOrUnreadable(error) {
  const code = error && (error.status !== undefined ? error.status : error.code);
  return code === 1 ? null : undefined;
}

function windowsProbe(id) {
  return (
    `$p = Get-Process -Id ${id} -ErrorAction SilentlyContinue; ` +
    "if ($p) { $p.ProcessName + '|' + $p.StartTime.ToUniversalTime().Ticks }"
  );
}

const WIN_ARGS = (script) => [
  "-NoProfile",
  "-NonInteractive",
  "-ExecutionPolicy",
  "Bypass",
  "-Command",
  script,
];
const RUN_OPTIONS = {
  encoding: "utf8",
  windowsHide: true,
  timeout: READ_TIMEOUT_MS,
  stdio: ["ignore", "pipe", "ignore"],
};
const PS_OPTIONS = {
  encoding: "utf8",
  timeout: READ_TIMEOUT_MS,
  stdio: ["ignore", "pipe", "ignore"],
};

/**
 * Read one process's identity: the program image name and the time it started. A pid alone is not an identity,
 * because the system hands a finished process's pid to the next program that starts.
 * Returns { image, startTime } for a live process, null when no such process exists, and undefined when the
 * table cannot be read here. Windows reads the process list through PowerShell (name and creation time);
 * Linux reads /proc/<pid>/stat; other systems use ps. Tests inject their own table instead of calling this.
 */
function inspectProcess(pid, options = {}) {
  const id = Number(pid);
  if (!Number.isInteger(id) || id <= 0) return null;
  const platform = options.platform || process.platform;
  try {
    if (platform === "win32") {
      const run = options.execFile || execFileSync;
      return parseWindowsIdentity(run(powershellExe(), WIN_ARGS(windowsProbe(id)), RUN_OPTIONS));
    }
    if (platform === "linux") {
      const read = options.readFile || ((file) => fs.readFileSync(file, "utf8"));
      let stat;
      try {
        stat = String(read(`/proc/${id}/stat`));
      } catch (error) {
        return error && error.code === "ENOENT" ? null : undefined;
      }
      return parseProcStat(stat);
    }
    const run = options.execFile || execFileSync;
    return parsePsIdentity(run("ps", ["-o", "lstart=,comm=", "-p", String(id)], PS_OPTIONS));
  } catch (error) {
    return missingOrUnreadable(error);
  }
}

/**
 * The same read as inspectProcess, but it never blocks the caller: PowerShell and ps run through an asynchronous
 * execFile with the same timeout (a timeout answers undefined), and /proc is read without waiting on the thread.
 * track() uses it so a spawn never waits for the process table.
 */
async function inspectProcessAsync(pid, options = {}) {
  const id = Number(pid);
  if (!Number.isInteger(id) || id <= 0) return null;
  const platform = options.platform || process.platform;
  const run =
    options.execFileAsync ||
    ((cmd, args, opts) =>
      new Promise((resolve, reject) => {
        execFile(cmd, args, opts, (error, stdout) => (error ? reject(error) : resolve(stdout)));
      }));
  try {
    if (platform === "win32") {
      return parseWindowsIdentity(
        await run(powershellExe(), WIN_ARGS(windowsProbe(id)), RUN_OPTIONS),
      );
    }
    if (platform === "linux") {
      const read = options.readFileAsync || ((file) => fs.promises.readFile(file, "utf8"));
      let stat;
      try {
        stat = String(await read(`/proc/${id}/stat`));
      } catch (error) {
        return error && error.code === "ENOENT" ? null : undefined;
      }
      return parseProcStat(stat);
    }
    return parsePsIdentity(await run("ps", ["-o", "lstart=,comm=", "-p", String(id)], PS_OPTIONS));
  } catch (error) {
    return missingOrUnreadable(error);
  }
}

/** The Get-Process rows `pid|image|start` as a Map pid -> identity | null (not listed) | undefined (unreadable row). */
function parseWindowsTable(out, ids) {
  const result = new Map();
  for (const id of ids) result.set(id, null);
  for (const line of String(out).split(/\r?\n/)) {
    const first = line.indexOf("|");
    const last = line.lastIndexOf("|");
    const id = Number(line.slice(0, first));
    if (first <= 0 || !result.has(id)) continue;
    const image = line.slice(first + 1, last).trim();
    const startTime = line.slice(last + 1).trim();
    result.set(id, last > first && image && startTime ? { image, startTime } : undefined);
  }
  return result;
}

/**
 * Read the identity of several pids in ONE call (Windows: one Get-Process; others: one ps, or one /proc pass).
 * Returns a Map pid -> { image, startTime } | null (no such process) | undefined (this pid cannot be read), or
 * undefined when the whole table cannot be read. Used at stop, so quitting costs one process-table read, not one per row.
 */
function inspectProcesses(pids, options = {}) {
  const ids = [...new Set((Array.isArray(pids) ? pids : []).map(Number))].filter(
    (id) => Number.isInteger(id) && id > 0,
  );
  const result = new Map();
  if (!ids.length) return result;
  const platform = options.platform || process.platform;
  if (platform === "linux") {
    for (const id of ids) result.set(id, inspectProcess(id, options));
    return result;
  }
  try {
    const run = options.execFile || execFileSync;
    if (platform === "win32") {
      const script = `Get-Process -Id ${ids.join(",")} -ErrorAction SilentlyContinue | ForEach-Object { ${WIN_PROBE_FIELDS} }`;
      return parseWindowsTable(String(run(powershellExe(), WIN_ARGS(script), RUN_OPTIONS)), ids);
    }
    let out = "";
    try {
      out = String(run("ps", ["-o", "pid=,lstart=,comm=", "-p", ids.join(",")], PS_OPTIONS));
    } catch (error) {
      if (missingOrUnreadable(error) !== null) return undefined;
    }
    for (const id of ids) result.set(id, null);
    for (const line of out.split(/\r?\n/)) {
      const match = /^\s*(\d+)\s+(.+)$/.exec(line);
      if (!match || !result.has(Number(match[1]))) continue;
      result.set(Number(match[1]), parsePsIdentity(match[2]));
    }
    return result;
  } catch {
    return undefined;
  }
}

/**
 * The same read as inspectProcesses without blocking the caller: the process table is read through an asynchronous
 * execFile (same arguments and timeout), so a cold PowerShell start never stops the message pump of the main process.
 * Stale-process recovery at start and every kernel restart use it.
 */
async function inspectProcessesAsync(pids, options = {}) {
  const ids = [...new Set((Array.isArray(pids) ? pids : []).map(Number))].filter(
    (id) => Number.isInteger(id) && id > 0,
  );
  const result = new Map();
  if (!ids.length) return result;
  const platform = options.platform || process.platform;
  if (platform === "linux") {
    for (const id of ids) result.set(id, await inspectProcessAsync(id, options));
    return result;
  }
  const run =
    options.execFileAsync ||
    ((cmd, args, opts) =>
      new Promise((resolve, reject) => {
        execFile(cmd, args, opts, (error, stdout) => (error ? reject(error) : resolve(stdout)));
      }));
  try {
    if (platform === "win32") {
      const script = `Get-Process -Id ${ids.join(",")} -ErrorAction SilentlyContinue | ForEach-Object { ${WIN_PROBE_FIELDS} }`;
      return parseWindowsTable(await run(powershellExe(), WIN_ARGS(script), RUN_OPTIONS), ids);
    }
    let out = "";
    try {
      out = String(await run("ps", ["-o", "pid=,lstart=,comm=", "-p", ids.join(",")], PS_OPTIONS));
    } catch (error) {
      if (missingOrUnreadable(error) !== null) return undefined;
    }
    for (const id of ids) result.set(id, null);
    for (const line of out.split(/\r?\n/)) {
      const match = /^\s*(\d+)\s+(.+)$/.exec(line);
      if (!match || !result.has(Number(match[1]))) continue;
      result.set(Number(match[1]), parsePsIdentity(match[2]));
    }
    return result;
  } catch {
    return undefined;
  }
}

/** The program a recorded command starts: a quoted path, a path ending in .exe (spaces allowed), or its first word. */
function commandImage(command) {
  const text = String(command || "").trim();
  if (!text) return "";
  const quoted = /^"([^"]+)"|^'([^']+)'/.exec(text);
  let first = quoted ? quoted[1] || quoted[2] : "";
  if (!first) {
    const exe = /^(.+?\.exe)(?:\s|$)/i.exec(text);
    first = exe ? exe[1] : text.split(/\s+/)[0];
  }
  return first.split(/[\\/]/).pop() || "";
}

/** True only when the live process is the one that was recorded: both image and start time match. */
function sameIdentity(row, live) {
  return (
    !!live &&
    normalizeImage(live.image) === normalizeImage(row.image) &&
    String(live.startTime) === String(row.startTime)
  );
}

/**
 * The pids FRIDAY started and still owns. Options: `inspectProcess(pid)` is one injected synchronous table (tests);
 * `inspectProcessAsync(pid)` and `inspectProcesses(pids)` override the asynchronous read at track() and the single
 * read at stop. With only `inspectProcess` given, the other two are derived from it.
 */
function createPidRegistry({
  file,
  fsImpl = fs,
  inspectProcess: inspectOne,
  inspectProcessAsync: inspectAsyncOption,
  inspectProcesses: inspectManyOption,
  inspectProcessesAsync: inspectManyAsyncOption,
} = {}) {
  const rows = new Map();
  const pending = new Set();
  // Rows written by this run carry this token. A row from an earlier run cannot be proved to be the process under its
  // pid without a readable process table, so only this run's own rows may be stopped by pid alone.
  const session = `${process.pid}-${Date.now().toString(36)}`;
  const inspectAsync =
    inspectAsyncOption || (inspectOne ? async (pid) => inspectOne(pid) : inspectProcessAsync);
  const inspectMany =
    inspectManyOption ||
    (inspectOne ? (pids) => new Map(pids.map((pid) => [pid, inspectOne(pid)])) : inspectProcesses);
  const inspectManyAsync =
    inspectManyAsyncOption ||
    (inspectOne || inspectManyOption
      ? async (pids) => inspectMany(pids)
      : (pids) => inspectProcessesAsync(pids));

  let generation = 0;
  let saveTimer = null;
  const SAVE_SOON_MS = 250;

  /**
   * track() writes the table twice per spawn (the row, then its identity). On Windows the rename of a freshly written
   * file is scanned by the virus scanner and blocked the message loop for up to 290 ms each time, so those two writes
   * are coalesced into one asynchronous write. Anything that stops or forgets a process still saves synchronously, and
   * a synchronous save cancels a write still in flight (the generation changes), so the file never goes backwards.
   * A file system without promises (the in-memory one of the tests) saves at once.
   */
  function saveSoon() {
    if (!file) return;
    if (!fsImpl.promises) {
      save();
      return;
    }
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = null;
      const mine = generation;
      const text = JSON.stringify({ pids: [...rows.values()] });
      // Its own temp name per generation: a synchronous save (which renames "${file}.tmp") can never publish this
      // older text, even when the slow write below is still open on a scanned Windows disk.
      const tmp = `${file}.${mine}.tmp`;
      void fsImpl.promises
        .mkdir(path.dirname(file), { recursive: true })
        .then(() => fsImpl.promises.writeFile(tmp, text))
        .then(() => {
          if (mine === generation) return fsImpl.promises.rename(tmp, file);
          return fsImpl.promises.unlink(tmp);
        })
        .catch(() => {
          /* the registry is best-effort and must not block shutdown */
        });
    }, SAVE_SOON_MS);
    saveTimer.unref?.();
  }

  function save() {
    if (!file) return;
    generation += 1;
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    try {
      fsImpl.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      fsImpl.writeFileSync(tmp, JSON.stringify({ pids: [...rows.values()] }));
      fsImpl.renameSync(tmp, file);
    } catch {
      /* the registry is best-effort and must not block shutdown */
    }
  }

  function load() {
    rows.clear();
    if (!file) return;
    try {
      const parsed = JSON.parse(fsImpl.readFileSync(file, "utf8"));
      const list = Array.isArray(parsed) ? parsed : parsed && parsed.pids;
      for (const row of Array.isArray(list) ? list : []) {
        const pid = Number(row && row.pid);
        if (pid) rows.set(pid, { ...row, pid });
      }
    } catch {
      rows.clear();
    }
  }

  load();

  function track(role, child, command) {
    const pid = Number(child && child.pid);
    if (!pid) return false;
    // The identity is recorded at spawn from what is known without a process table: the pid, the run and the time.
    const row = {
      role: String(role || ""),
      command: String(command || ""),
      pid,
      spawnedAt: Date.now(),
      session,
    };
    if (isOwnerRuntime(row.command)) return false;
    rows.set(pid, row);
    saveSoon();
    // The identity is read in the background: track() never waits on the process table, and the row is
    // completed (and the file rewritten) when the read returns. A row stopped before that has no identity.
    const read = Promise.resolve()
      .then(() => inspectAsync(pid))
      .then((identity) => {
        if (rows.get(pid) !== row || !identity || !identity.image || !identity.startTime) return;
        row.image = String(identity.image);
        row.startTime = String(identity.startTime);
        saveSoon();
      })
      .catch(() => {
        /* an unreadable table leaves the row without identity; stop treats it as unreadable */
      })
      .finally(() => pending.delete(read));
    pending.add(read);
    if (child && typeof child.once === "function") {
      child.once("exit", () => {
        rows.delete(pid);
        save();
      });
    }
    return true;
  }

  function forget(pid) {
    rows.delete(Number(pid));
    save();
  }

  function list() {
    return [...rows.values()];
  }

  /**
   * A row is killed only while the process under its pid is the one that was recorded. With an identity, image and
   * start time must both match. A row with no identity (written by an older version, or its read timed out) is
   * killed only when the live image is the program named by row.command. A different process, or none, means the
   * pid was reused or the process ended: the row is dropped and nothing is signalled. A table that cannot be read
   * never kills anything.
   */
  function isRecordedProcess(row, live) {
    if (row.image && row.startTime) return sameIdentity(row, live);
    if (!live || !live.image) return false;
    const want = normalizeImage(commandImage(row.command));
    return !!want && normalizeImage(live.image) === want;
  }

  /**
   * A row leaves the table only when its process is proved gone or not ours (no such pid, or another program under it)
   * or when the stop was run. An unreadable process table never forgets a row: a row of THIS run is stopped by its pid
   * (the child was started here and its exit handler would have removed the row), and a row of an earlier run stays
   * for the next read. A stop that could not be run keeps the row too.
   */
  function applyStop(targets, table, kill) {
    for (const row of targets) {
      const live = table && typeof table.get === "function" ? table.get(row.pid) : undefined;
      if (live === undefined) {
        if (row.session === session) {
          if (kill(row.pid, { command: row.command }) !== false) rows.delete(row.pid);
        }
        continue;
      }
      if (!isRecordedProcess(row, live)) {
        rows.delete(row.pid);
        continue;
      }
      if (kill(row.pid, { command: row.command }) !== false) rows.delete(row.pid);
    }
    save();
  }

  function stopMatching(predicate, kill = killProcessTree) {
    const targets = list().filter((row) => shouldStop(row) && predicate(row));
    if (!targets.length) return;
    let table;
    try {
      table = inspectMany(targets.map((row) => row.pid));
    } catch {
      table = undefined;
    }
    applyStop(targets, table, kill);
  }

  /** The same stop with the process table read asynchronously: the start path never blocks on a PowerShell. */
  async function stopMatchingAsync(predicate, kill = killProcessTree) {
    const targets = list().filter((row) => shouldStop(row) && predicate(row));
    if (!targets.length) return;
    let table;
    try {
      table = await inspectManyAsync(targets.map((row) => row.pid));
    } catch {
      table = undefined;
    }
    applyStop(targets, table, kill);
  }

  function stopAll(kill = killProcessTree) {
    stopMatching(() => true, kill);
  }

  function stopAllAsync(kill = killProcessTree) {
    return stopMatchingAsync(() => true, kill);
  }

  function stopRole(role, kill = killProcessTree) {
    stopMatching((row) => row.role === role, kill);
  }

  /** Resolves when every background identity read started by track() has finished. */
  async function settled() {
    while (pending.size) await Promise.all([...pending]);
  }

  return { track, forget, list, stopAll, stopAllAsync, stopRole, settled, load, file };
}

let activeRegistry = null;

function usePidRegistry(registry) {
  activeRegistry = registry || null;
  return activeRegistry;
}

let spawnHook = null;

/** One function called for every process FRIDAY starts and tracks (the priority of workers is set there, from spawn). */
function onTrackedSpawn(fn) {
  spawnHook = typeof fn === "function" ? fn : null;
}

let quitting = false;

/** Set once the app is shutting down, restarting or exiting: a child that starts after this is ended, not tracked. */
function setQuitting(value = true) {
  quitting = Boolean(value);
}

function isQuitting() {
  return quitting;
}

function trackOwned(role, child, command, options = {}) {
  if (quitting) {
    // A spawn that raced the quit: nothing will stop it later, so it is ended now.
    const pid = Number(child && child.pid);
    if (pid && !isOwnerRuntime(command)) {
      try {
        (options.kill || killProcessTree)(pid, { command });
      } catch {
        /* the final sweep and the parent watch are the backstop */
      }
    }
    return false;
  }
  if (spawnHook) {
    try {
      spawnHook(role, child, command);
    } catch {
      /* a hook never stops a spawn from being tracked */
    }
  }
  if (!activeRegistry) return false;
  return activeRegistry.track(role, child, command);
}

/**
 * The instance record: the pid plus what identifies the process under it (its program image, the time it started
 * and whether it is the Portable EXE), so a reused pid is never mistaken for another FRIDAY.
 */
function writeOwnerPid(file, pid, extra = {}) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    const record = {
      pid: Number(pid),
      at: Date.now(),
      image: extra.image === undefined ? path.basename(process.execPath || "") : extra.image,
      startedMs:
        extra.startedMs === undefined
          ? Math.round(Date.now() - process.uptime() * 1000)
          : extra.startedMs,
      portable:
        extra.portable === undefined
          ? Boolean(process.env.PORTABLE_EXECUTABLE_FILE)
          : extra.portable,
      state: extra.state || "STARTING",
    };
    fs.writeFileSync(tmp, JSON.stringify(record));
    fs.renameSync(tmp, file);
    return true;
  } catch {
    return false;
  }
}

/** .NET ticks (100 ns since 0001-01-01) to epoch milliseconds. */
function ticksToEpochMs(ticks) {
  const value = Number(ticks);
  return Number.isFinite(value) && value > 0 ? (value - 621355968000000000) / 10000 : NaN;
}

function pidAliveOrDenied(pid) {
  const id = Number(pid);
  if (!Number.isFinite(id) || id <= 0) return false;
  try {
    process.kill(id, 0);
    return true;
  } catch (error) {
    return Boolean(error && error.code === "EPERM");
  }
}

/** The recorded pid when it can be another live FRIDAY by pid alone (no process-table read), else 0. */
function ownerCandidatePid(recorded, options) {
  const pid = Number(recorded && recorded.pid);
  if (!pid || pid === process.pid) return 0;
  return (options.alive || pidAliveOrDenied)(pid) ? pid : 0;
}

/** Judges what the process table said about a live recorded pid: image, then (Windows) start time. */
function ownerLiveVerdict(recorded, live, options) {
  if (live === null) return false;
  if (!live || !live.image) return true;
  if (recorded.image && normalizeImage(live.image) !== normalizeImage(recorded.image)) return false;
  const platform = options.platform || process.platform;
  if (platform === "win32" && Number(recorded.startedMs) > 0) {
    const started = ticksToEpochMs(live.startTime);
    if (Number.isFinite(started) && Math.abs(started - Number(recorded.startedMs)) > 15000) {
      return false;
    }
  }
  return true;
}

/**
 * Is the process under a recorded pid really the FRIDAY that wrote the record? A dead pid is not. A live pid whose
 * program image differs (or, on Windows, whose start time is far from the recorded one) is a reused pid: not FRIDAY.
 * A table that cannot be read answers true (the old, careful behaviour). Options inject the pid test and the probe.
 */
function ownerRecordLive(recorded, options = {}) {
  const pid = ownerCandidatePid(recorded, options);
  if (!pid) return false;
  let live;
  try {
    live = (options.inspect || inspectProcess)(pid, options);
  } catch {
    live = undefined;
  }
  return ownerLiveVerdict(recorded, live, options);
}

/**
 * The same answer without blocking the caller: the process table is read through inspectProcessAsync, so a cold
 * PowerShell start never stops the message pump while the splash paints. A dead pid answers without any read at all.
 */
async function ownerRecordLiveAsync(recorded, options = {}) {
  const pid = ownerCandidatePid(recorded, options);
  if (!pid) return false;
  let live;
  try {
    live = await (options.inspectAsync || inspectProcessAsync)(pid, options);
  } catch {
    live = undefined;
  }
  return ownerLiveVerdict(recorded, live, options);
}

function clearOwnerPid(file) {
  try {
    fs.rmSync(file, { force: true });
    return true;
  } catch {
    return false;
  }
}

/** The default wait test: a live pid whose process is still the recorded FRIDAY (a reused pid is not). */
function recordedAlive(pid, recorded) {
  if (!pidAlive(pid)) return false;
  if (pid === process.pid || !recorded) return true;
  return ownerRecordLive(recorded, { alive: () => true });
}

/** The default wait test of the asynchronous wait: the same answer, read without blocking the thread. */
function recordedAliveAsync(pid, recorded) {
  if (!pidAlive(pid)) return false;
  if (pid === process.pid || !recorded) return true;
  return ownerRecordLiveAsync(recorded, { alive: () => true });
}

/**
 * Used only after a restart flag. A normal second launch must not wait: the
 * running instance focuses its window. requestSingleInstanceLock cannot be
 * retried in the same process, so the wait happens before the lock is taken.
 */
function waitForPreviousInstance({
  file,
  budgetMs = RESTART_WAIT_MS,
  stepMs = 200,
  alive = recordedAlive,
  sleep = atomSleep,
  read = null,
  now = Date.now,
} = {}) {
  const started = now();
  let waited = false;
  const readFile = read || ((target) => fs.readFileSync(target, "utf8"));
  while (now() - started < budgetMs) {
    let recorded = null;
    try {
      recorded = JSON.parse(readFile(file));
    } catch {
      return { waited, released: true };
    }
    const pid = Number(recorded && recorded.pid);
    if (!pid || !alive(pid, recorded)) return { waited, released: true };
    waited = true;
    sleep(stepMs);
  }
  return { waited: true, released: false };
}

/**
 * The same wait without blocking the thread: the message pump keeps running (and the splash keeps painting) while the
 * previous FRIDAY closes. The bootstrap entry awaits it before main.cjs loads, so the synchronous call there finds the
 * previous process gone and returns at once.
 */
async function waitForPreviousInstanceAsync({
  file,
  budgetMs = RESTART_WAIT_MS,
  stepMs = 200,
  alive = recordedAliveAsync,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  read = null,
  now = Date.now,
} = {}) {
  const started = now();
  let waited = false;
  const readFile = read || ((target) => fs.promises.readFile(target, "utf8"));
  while (now() - started < budgetMs) {
    let recorded = null;
    try {
      recorded = JSON.parse(await readFile(file));
    } catch {
      return { waited, released: true };
    }
    const pid = Number(recorded && recorded.pid);
    if (!pid || !(await alive(pid, recorded))) return { waited, released: true };
    waited = true;
    await sleep(stepMs);
  }
  return { waited: true, released: false };
}

function createLifecycle(options = {}) {
  const app = options.app || {};
  const steps = options.steps || {};
  const log = typeof options.log === "function" ? options.log : () => {};
  const graceMs = Number(options.graceMs) || GRACE_MS;
  const setTimer = options.setTimer || setTimeout;
  const stepTimer = options.stepTimer || setTimeout;
  const stepClear = options.stepClear || clearTimeout;
  const clearTimer = options.clearTimer || clearTimeout;
  const relaunchArgs = options.relaunchArgs;
  const env = options.env || process.env;
  const exists = options.exists || require("node:fs").existsSync;
  let state = "STARTING";
  let running = false;
  let exited = false;
  const listeners = new Set();

  function note(message) {
    try {
      log(message);
    } catch {
      /* logging must not block an exit */
    }
  }

  function emit(event, detail) {
    for (const fn of listeners) {
      try {
        fn(event, detail);
      } catch {
        /* one listener cannot block the rest */
      }
    }
  }

  function setState(next) {
    state = next;
    emit("state", { state: next });
  }

  function getState() {
    return state;
  }

  const ownPid = Number(options.ownPid) || process.pid;
  const escalateMs = Number(options.escalateMs) || 0;
  const bounds = { ...STEP_BOUNDS_MS, ...(options.stepBounds || {}) };

  let relaunched = false;
  let relaunchWanted = false;
  const relaunchOnce = () => {
    if (relaunched) return;
    relaunched = true;
    try {
      const args = typeof relaunchArgs === "function" ? relaunchArgs() : relaunchArgs;
      // A Portable build runs from a copy unpacked into the temp folder, which
      // is removed when the launcher exits. Relaunching process.execPath would
      // start a file that is gone, so the portable launcher itself is started.
      const portable = String(env.PORTABLE_EXECUTABLE_FILE || "");
      const launcher = portable && exists(portable) ? portable : "";
      const list = Array.isArray(args) ? args : [];
      if (launcher) app.relaunch({ execPath: launcher, args: list });
      else if (list.length) app.relaunch({ args: list });
      else app.relaunch();
    } catch (error) {
      note(`relaunch failed: ${error && error.message ? error.message : error}`);
    }
  };

  /**
   * A launch that arrived while this FRIDAY was closing is not lost: it is remembered, and FRIDAY starts again once
   * this process has exited (the Portable build starts its own launcher). Returns false when nothing is closing.
   */
  function relaunchAfterExit() {
    if (exited) return false;
    if (state !== "SHUTTING_DOWN" && state !== "RESTARTING") return false;
    relaunchWanted = true;
    return true;
  }

  /**
   * The exit watchdog: app.exit can be held up by a stuck native module or a blocked main thread. A detached
   * taskkill of this process's own tree (absolute path, unref'd) ends whatever is still here a moment later.
   * Armed only when the owner of this lifecycle passes escalateMs (the real app does; tests do not).
   */
  function armEscalation() {
    if (!escalateMs) return;
    const timer = setTimer(() => {
      try {
        const platform = options.platform || process.platform;
        if (platform === "win32") {
          const child = (options.spawn || spawn)(
            taskkillExe(env),
            ["/PID", String(ownPid), "/T", "/F"],
            {
              detached: true,
              windowsHide: true,
              stdio: "ignore",
            },
          );
          if (child && typeof child.on === "function") child.on("error", () => {});
          if (child && typeof child.unref === "function") child.unref();
        } else {
          (options.kill || process.kill)(ownPid, "SIGKILL");
        }
      } catch {
        /* nothing more can be done from here */
      }
    }, escalateMs);
    if (timer && typeof timer.unref === "function") timer.unref();
  }

  function exitOnce(code) {
    if (exited) return false;
    exited = true;
    setState("EXITED");
    armEscalation();
    if (relaunchWanted) relaunchOnce();
    // The last synchronous sweep: a quit cut short by its deadline (or a forced exit) must not leave a process
    // FRIDAY started holding the FRIDAY folder, so the identity-checked registry sweep runs on every path.
    try {
      if (typeof steps.final === "function") steps.final(code);
    } catch (error) {
      note(`final sweep failed: ${error && error.message ? error.message : error}`);
    }
    try {
      if (typeof app.releaseSingleInstanceLock === "function") app.releaseSingleInstanceLock();
    } catch {
      /* the process exit releases it anyway */
    }
    try {
      app.exit(code);
    } catch {
      /* already leaving */
    }
    return true;
  }

  /**
   * The first thing a quit does: every window and the tray icon disappear, so the taskbar button is gone at once and
   * the closing that follows happens out of sight. Never throws and never waits.
   */
  function concealAll() {
    try {
      if (typeof steps.concealAll === "function") steps.concealAll();
    } catch (error) {
      note(`hiding the windows failed: ${error && error.message ? error.message : error}`);
    }
  }

  /** Run one cleanup step, never waiting on it longer than its own bound. */
  function runStep(step, reason) {
    const fn = steps[step];
    if (typeof fn !== "function") return Promise.resolve();
    const limit = Number(bounds[step]) || DEFAULT_STEP_MS;
    return new Promise((resolve) => {
      const timer = stepTimer(() => {
        note(`cleanup ${step} passed its ${limit} ms bound`);
        resolve();
      }, limit);
      if (timer && typeof timer.unref === "function") timer.unref();
      const done = () => {
        stepClear(timer);
        resolve();
      };
      let work;
      try {
        work = Promise.resolve(fn(reason));
      } catch (error) {
        note(`cleanup ${step} failed: ${error && error.message ? error.message : error}`);
        done();
        return;
      }
      work.then(done, (error) => {
        note(`cleanup ${step} failed: ${error && error.message ? error.message : error}`);
        done();
      });
    });
  }

  /**
   * The ordered cleanup. The head (microphone, then the page flush) runs first and alone, the independent steps in
   * the middle run together (their total is the slowest one, not the sum), and the tray, the windows and the lock
   * go last. Every step is bounded, so the whole stays under the grace.
   */
  async function runCleanup(reason) {
    const order = shutdownPlan().order.filter((step) => step !== "exit");
    for (const step of SERIAL_HEAD) await runStep(step, reason);
    const middle = order.filter(
      (step) => !SERIAL_HEAD.includes(step) && !SERIAL_TAIL.includes(step),
    );
    await Promise.allSettled(middle.map((step) => runStep(step, reason)));
    for (const step of SERIAL_TAIL) await runStep(step, reason);
  }

  function arm(ms, onFire) {
    const timer = setTimer(onFire, ms);
    if (timer && typeof timer.unref === "function") timer.unref();
    return timer;
  }

  async function requestShutdown(reason, opts = {}) {
    if (running || exited) return false;
    running = true;
    setState("SHUTTING_DOWN");
    try {
      app.__fridayQuitting = true;
    } catch {
      /* a fake app has no flag */
    }
    note(`shutting FRIDAY down: ${reason || "requested by the owner"}`);
    concealAll();
    const delay = Math.max(0, Number(opts.delayMs) || 0);
    const grace = Math.max(0, Number(opts.graceMs) || graceMs);
    const code = opts.code == null ? 0 : opts.code;
    let forced = false;
    const timer = arm(grace + delay, () => {
      forced = true;
      note(`shutdown deadline (${reason || "requested"})`);
      exitOnce(code);
    });
    try {
      if (delay > 0) await new Promise((resolve) => arm(delay, resolve));
      await runCleanup(reason);
    } catch (error) {
      note(`shutdown cleanup failed: ${error && error.message ? error.message : error}`);
    }
    clearTimer(timer);
    if (!forced) exitOnce(code);
    return true;
  }

  async function requestRestart(reason, opts = {}) {
    if (running || exited) return false;
    running = true;
    setState("RESTARTING");
    try {
      app.__fridayQuitting = true;
    } catch {
      /* a fake app has no flag */
    }
    note(`restarting FRIDAY: ${reason || "requested by the owner"}`);
    concealAll();
    const grace = Math.max(0, Number(opts.graceMs) || graceMs);
    let forced = false;
    const timer = arm(grace, () => {
      forced = true;
      note(`restart deadline (${reason || "requested"})`);
      relaunchOnce();
      exitOnce(0);
    });
    try {
      await runCleanup(reason);
    } catch (error) {
      note(`restart cleanup failed: ${error && error.message ? error.message : error}`);
    }
    clearTimer(timer);
    if (!forced) {
      relaunchOnce();
      exitOnce(0);
    }
    return true;
  }

  function hideToBackground() {
    if (state === "SHUTTING_DOWN" || state === "EXITED" || state === "RESTARTING") return false;
    setState("BACKGROUND");
    const fn = steps.hide;
    if (typeof fn === "function") {
      try {
        return fn() !== false;
      } catch {
        return false;
      }
    }
    return true;
  }

  function exitNow(code, reason) {
    if (exited) return false;
    running = true;
    if (state !== "EXITED") setState("SHUTTING_DOWN");
    try {
      app.__fridayQuitting = true;
    } catch {
      /* a fake app has no flag */
    }
    if (reason) note(`exit ${code}: ${reason}`);
    concealAll();
    return exitOnce(code);
  }

  function onSessionEnd(reason) {
    return requestShutdown(reason || "session-end", { graceMs: SESSION_GRACE_MS });
  }

  function markReady() {
    if (state === "STARTING") setState("READY");
  }

  function noteVisible() {
    if (state === "BACKGROUND" || state === "STARTING") setState("READY");
  }

  function on(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  /** Reload the page. Does not signal an owned process. */
  function reloadRenderer() {
    if (typeof steps.reload !== "function") {
      return { ok: false, action: "reload-renderer", killsProcesses: false };
    }
    try {
      steps.reload();
      note("reloaded the renderer");
      return { ok: true, action: "reload-renderer", killsProcesses: false };
    } catch (error) {
      return {
        ok: false,
        action: "reload-renderer",
        killsProcesses: false,
        error: String((error && error.message) || error),
      };
    }
  }

  return {
    requestShutdown,
    requestRestart,
    relaunchAfterExit,
    hideToBackground,
    exitNow,
    reloadRenderer,
    onSessionEnd,
    getState,
    markReady,
    noteVisible,
    on,
  };
}

module.exports = {
  GRACE_MS,
  STEP_BOUNDS_MS,
  ESCALATE_MS,
  KERNEL_WAIT_MS,
  SESSION_GRACE_MS,
  RESTART_WAIT_MS,
  APP_RESTART,
  APP_SHUTDOWN,
  OWNED_ROLES,
  SHUTDOWN_ORDER,
  isAppControl,
  alwaysAsk,
  isOwnerRuntime,
  shouldStop,
  processesToStop,
  shutdownPlan,
  restartPlan,
  pidAlive,
  killProcessTree,
  stopTreeSync,
  taskkillExe,
  powershellExe,
  setQuitting,
  isQuitting,
  ownerRecordLive,
  ownerRecordLiveAsync,
  stopChild,
  killImage,
  waitForProcessGone,
  createPidRegistry,
  inspectProcess,
  inspectProcessAsync,
  inspectProcesses,
  usePidRegistry,
  trackOwned,
  onTrackedSpawn,
  writeOwnerPid,
  clearOwnerPid,
  waitForPreviousInstance,
  waitForPreviousInstanceAsync,
  inspectProcessesAsync,
  createLifecycle,
};
