/**
 * Hidden child processes: the one place FRIDAY starts a child without a console window.
 *
 * - hide(), spawn(), spawnSync(), execFile(), execFileSync(): node:child_process with windowsHide forced on (a GUI
 *   child asks for windowsHide:false with { gui: true }).
 * - servicePlan() / spawnService(): a background service (Ollama) outlives FRIDAY. A detached start has NO console,
 *   so libuv ignores CREATE_NO_WINDOW and the service's own children (GPU discovery) open visible windows. On
 *   Windows the service therefore starts through a hidden, non-detached cmd.exe: cmd gets CREATE_NO_WINDOW and
 *   hands that hidden console to the service and to its children, then exits. A path or argument cmd.exe could
 *   read as a command is refused (null), and the caller keeps today's detached start.
 */
const childProcess = require("node:child_process");

/** A drive path with nothing cmd.exe treats as syntax. */
const SAFE_PATH = /^[A-Za-z]:\\[^"%&^|<>!\r\n]*$/;
/** serve, --flag=value, a path. */
const SAFE_ARG = /^[A-Za-z0-9_.:=\\/-]+$/;
/** start.exe priority switches. */
const PRIORITY_FLAGS = {
  belownormal: "/BELOWNORMAL",
  low: "/LOW",
  abovenormal: "/ABOVENORMAL",
  normal: "",
};
/** How long the hidden cmd.exe may take to hand the service over before the start is called failed. */
const START_WAIT_MS = 3000;

/** Options with windowsHide forced on (off only for a GUI child). Never mutates the caller's object. */
function hide(options, { gui = false } = {}) {
  return { ...(options || {}), windowsHide: !gui };
}

/** Split (file, args?, options?, callback?) the way node does and hide the options. */
function split(args) {
  const rest = [...args];
  const callback = typeof rest[rest.length - 1] === "function" ? rest.pop() : null;
  const file = rest[0];
  let argv = [];
  let options;
  if (Array.isArray(rest[1])) {
    argv = rest[1];
    options = rest[2];
  } else {
    options = rest[1];
  }
  return { file, argv, options: hide(options), callback };
}

function spawn(...args) {
  const { file, argv, options } = split(args);
  return childProcess.spawn(file, argv, options);
}
function spawnSync(...args) {
  const { file, argv, options } = split(args);
  return childProcess.spawnSync(file, argv, options);
}
function execFile(...args) {
  const { file, argv, options, callback } = split(args);
  return callback
    ? childProcess.execFile(file, argv, options, callback)
    : childProcess.execFile(file, argv, options);
}
function execFileSync(...args) {
  const { file, argv, options } = split(args);
  return childProcess.execFileSync(file, argv, options);
}

/**
 * How to start a background service. Returns { command, args, options } or null when the Windows hidden form
 * cannot be built safely. opts: env, cwd, logFile, priority ('belownormal' default), platform, comspec, and
 * form: "detached" for a service whose pid FRIDAY must hold (the plain detached start, windowsHide on).
 */
function servicePlan(cmd, args = [], opts = {}) {
  const {
    platform = process.platform,
    comspec,
    logFile,
    priority = "belownormal",
    form = "hidden",
    ...rest
  } = opts;
  if (platform !== "win32" || form === "detached") {
    return {
      command: cmd,
      args: [...args],
      options: { ...rest, detached: true, stdio: "ignore", windowsHide: true },
    };
  }
  const flag = Object.hasOwn(PRIORITY_FLAGS, priority) ? PRIORITY_FLAGS[priority] : null;
  if (flag === null) return null;
  if (typeof cmd !== "string" || !SAFE_PATH.test(cmd)) return null;
  if (args.some((a) => typeof a !== "string" || !SAFE_ARG.test(a))) return null;
  if (logFile && !SAFE_PATH.test(logFile)) return null;
  const start = ["start", '""', "/B", ...(flag ? [flag] : []), `"${cmd}"`, ...args].join(" ");
  const inner = `${start}${logFile ? ` >>"${logFile}" 2>&1` : ""}`;
  return {
    command: comspec || process.env.ComSpec || "cmd.exe",
    args: ["/d", "/s", "/c", `"${inner}"`],
    options: {
      ...rest,
      detached: false,
      stdio: "ignore",
      windowsHide: true,
      windowsVerbatimArguments: true,
    },
  };
}

/**
 * Start a background service and say honestly whether it was launched.
 * Windows: resolves when the hidden cmd.exe exits (0 = launched; non-zero, an error, or no exit within waitMs is
 * "could not start <exe>"). Elsewhere: resolves when the process spawned, with its pid.
 * The result carries the spawned child (the hidden cmd.exe on Windows). opts as servicePlan, plus spawnImpl and
 * waitMs (tests).
 */
function spawnService(cmd, args = [], opts = {}) {
  const { spawnImpl = childProcess.spawn, waitMs = START_WAIT_MS, ...planOpts } = opts;
  const plan = servicePlan(cmd, args, planOpts);
  const hiddenForm = Boolean(plan) && plan.options.detached === false;
  const use = plan || servicePlan(cmd, args, { ...planOpts, form: "detached" });
  const failed = (detail) => ({
    ok: false,
    error: `could not start ${cmd}${detail ? ` (${detail})` : ""}`.replace(/ \(\)$/, ""),
  });
  return new Promise((resolve) => {
    let settled = false;
    let timer = null;
    let child;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try {
        child?.unref();
      } catch {
        /* an already gone child has nothing to release */
      }
      resolve(result);
    };
    try {
      child = spawnImpl(use.command, use.args, use.options);
    } catch (err) {
      finish(failed(String(err?.message || err)));
      return;
    }
    child.once("error", (err) => finish(failed(String(err?.message || err))));
    if (hiddenForm) {
      child.once("exit", (code) =>
        finish(code === 0 ? { ok: true, hidden: true, child } : failed("")),
      );
      timer = setTimeout(() => finish(failed("")), waitMs);
      timer.unref?.();
    } else {
      child.once("spawn", () => finish({ ok: true, pid: child.pid, child }));
    }
  });
}

module.exports = { hide, spawn, spawnSync, execFile, execFileSync, servicePlan, spawnService };
