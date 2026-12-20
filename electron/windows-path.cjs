"use strict";
/**
 * The one place that makes this process see what was installed.
 *
 * A package manager or an installer writes the new PATH to the registry, and a program folder (LibreOffice\program,
 * a winget package folder) appears while this process runs, but a process keeps the PATH it started with. Three steps
 * make it honest, in this order: the Machine and User PATH of the registry is merged in (entries already in the
 * process stay first), then the folders FRIDAY unpacked herself (runtime\<tool>) and the folders PC-wide installs use
 * (config/agent-toolkit.json probe dirs, WinGet Links and Packages, cargo) are added when they exist at that instant.
 * Setup, Doctor, the build and the Install Manager all call this, before they probe and after every install, so a
 * later scan finds exactly what the install put there. `scripts/win-path.cjs` re-exports it for the command line.
 * Unverified on Windows (written and tested on Linux with injected readers).
 */
const { spawnSync } = require("node:child_process");

// Windows PowerShell 5.1 writes piped output in the OEM code page, so a folder with a Hindi or accented letter would
// reach Node as "?". The value leaves PowerShell as Base64 of its UTF-8 bytes (plain ASCII) and is decoded here.
const READ_PATH =
  "[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')))";
const READ_ARGS = ["-NoProfile", "-NonInteractive", "-Command", READ_PATH];

/** Decode the Base64 line that READ_PATH prints. Empty when the text is not Base64. */
function decodePathOutput(text) {
  const encoded = String(text || "").replace(/\s+/g, "");
  if (!encoded || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return "";
  return Buffer.from(encoded, "base64").toString("utf8").trim();
}

/**
 * The other variables installers write beside PATH that FRIDAY's tools read: the CUDA toolkit (CUDA_PATH and the
 * versioned CUDA_PATH_V13_x), Tesseract's data folder, Java, Go, Rust, Ollama's model folder and address. Names only,
 * never a value, and nothing secret-looking ever passes (SECRET_NAME below). A `*` matches the rest of the name.
 */
const ENV_NAMES = Object.freeze([
  "CUDA_PATH",
  "CUDA_PATH_V*",
  "CUDNN_PATH",
  "TESSDATA_PREFIX",
  "JAVA_HOME",
  "GOROOT",
  "GOPATH",
  "CARGO_HOME",
  "RUSTUP_HOME",
  "OLLAMA_MODELS",
  "OLLAMA_HOST",
  "VULKAN_SDK",
]);
const SECRET_NAME =
  /(SECRET|TOKEN|API_?KEY|PASSWORD|PASSWD|CREDENTIAL|PRIVATE_?KEY|SIGNING|SESSION)/i;

/** True when `name` is on the allow-list (case-insensitive, `*` is a suffix wildcard) and never secret-looking. */
function isRefreshedName(name, names = ENV_NAMES) {
  const text = String(name || "");
  if (!text || SECRET_NAME.test(text)) return false;
  const upper = text.toUpperCase();
  return names.some((pattern) =>
    pattern.endsWith("*") ? upper.startsWith(pattern.slice(0, -1)) : upper === pattern,
  );
}

// One PowerShell read for PATH and the allow-listed variables: Machine first, then User, so the User value wins, as
// Windows builds a new process's block. The .NET reader expands REG_EXPAND_SZ. Out as Base64 of UTF-8 JSON.
const READ_ENV = [
  `$n=@(${ENV_NAMES.map((name) => `'${name}'`).join(",")});$v=@{}`,
  "foreach($s in 'Machine','User'){$e=[Environment]::GetEnvironmentVariables($s);foreach($k in $e.Keys){foreach($p in $n){if([string]$k -like $p){$v[[string]$k]=[string]$e[$k]}}}}",
  "$o=@{Path=([Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User'));vars=$v}",
  "[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes(($o | ConvertTo-Json -Compress)))",
].join(";");
const READ_ENV_ARGS = ["-NoProfile", "-NonInteractive", "-Command", READ_ENV];

/**
 * Decode what READ_ENV (or the older READ_PATH) printed: `{ path, vars }`. A plain PATH payload gives `vars: null`
 * ("not read", so no variable is touched); JSON gives the allow-listed variables. Anything else is `{ path: "", vars: null }`.
 */
function decodeEnvOutput(text) {
  const decoded = decodePathOutput(text);
  if (!decoded) return { path: "", vars: null };
  if (!decoded.startsWith("{")) return { path: decoded, vars: null };
  try {
    const data = JSON.parse(decoded);
    const vars = {};
    const raw = data && typeof data.vars === "object" && data.vars ? data.vars : {};
    for (const [name, value] of Object.entries(raw))
      if (isRefreshedName(name) && typeof value === "string" && value && !value.includes("\0"))
        vars[name] = value;
    return { path: String(data?.Path || "").trim(), vars };
  } catch {
    return { path: "", vars: null };
  }
}

/** The key `env` uses for `name` (Windows names ignore case; a plain object here does not). */
const keyOf = (env, name) =>
  Object.keys(env).find((key) => key.toLowerCase() === String(name).toLowerCase()) || name;

/**
 * Put the registry's allow-listed variables into `env`. A variable the registry no longer holds is removed only when
 * `env` still has exactly the value the registry held last time (`previous`, the recorded `vars`): a value set for
 * this process alone, or by the shell that started FRIDAY, is never touched. Returns `{ changed, unset }`.
 */
function applyFreshVars(env, vars, previous = {}) {
  if (!vars || typeof vars !== "object") return { changed: false, unset: [] };
  let changed = false;
  for (const [name, value] of Object.entries(vars)) {
    if (!isRefreshedName(name)) continue;
    const key = keyOf(env, name);
    if (env[key] !== value) {
      env[key] = value;
      changed = true;
    }
  }
  const unset = [];
  const fresh = new Set(Object.keys(vars).map((name) => name.toLowerCase()));
  for (const [name, value] of Object.entries(previous || {})) {
    if (!isRefreshedName(name) || fresh.has(name.toLowerCase())) continue;
    const key = keyOf(env, name);
    if (Object.prototype.hasOwnProperty.call(env, key) && env[key] === value) {
      delete env[key];
      unset.push(name);
      changed = true;
    }
  }
  return { changed, unset };
}

/** The registry PATH as folders (absolute, no duplicates, case ignored), for the kernel's record. */
function registryDirs(fresh) {
  const seen = new Set();
  const out = [];
  for (const part of String(fresh || "").split(";")) {
    const dir = part
      .trim()
      .replace(/^"|"$/g, "")
      .replace(/[\\/]+$/, "");
    if (!dir || !/^(?:[A-Za-z]:[\\/]|\\\\)/.test(dir) || dir.includes("%")) continue;
    const key = dir.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(dir);
  }
  return out;
}

function readRegistryPath(spawn = spawnSync) {
  const out = spawn("powershell", READ_ARGS, {
    encoding: "utf8",
    windowsHide: true,
    timeout: 15000,
  });
  return out && out.status === 0 ? decodePathOutput(out.stdout) : "";
}

/** Merge two PATH strings, first one first, without duplicates (Windows paths ignore case). */
function mergePaths(current, fresh) {
  const seen = new Set();
  const merged = [];
  for (const part of `${current || ""};${fresh || ""}`.split(";")) {
    const dir = part.trim().replace(/[\\/]+$/, "");
    if (!dir) continue;
    const key = dir.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(dir);
  }
  return merged.join(";");
}

/** Merge `fresh` (the registry's PATH) into `env`. True when PATH changed. */
function applyFreshPath(env, fresh) {
  if (!fresh) return false;
  const key = Object.keys(env).find((name) => name.toLowerCase() === "path") || "PATH";
  const next = mergePaths(env[key], fresh);
  const changed = next !== env[key];
  env[key] = next;
  return changed;
}

/** Returns true when PATH changed. Off Windows it does nothing. */
function refreshWindowsPath(
  env = process.env,
  read = readRegistryPath,
  platform = process.platform,
) {
  if (platform !== "win32") return false;
  return applyFreshPath(env, read());
}

/**
 * Registry PATH, FRIDAY's managed folders, machine and winget folders, into `env`. Folders are judged at call time, so
 * one created by an install a moment ago is added now, not on the next scan. `read` returns the registry PATH text
 * (sync; the async caller passes the text it read as `fresh`, and the allow-listed variables it read as `vars`).
 * The registry PATH folders, the variables and `programs` (exe name -> full path, App Paths) are recorded in
 * runtime\managed-path.json, so a kernel that is already running sees them on its next spawn too.
 * Returns `{ registry, dirs, changed, unset }`.
 */
function refreshProcessPath({
  root = "",
  tools = [],
  env = process.env,
  platform = process.platform,
  read = readRegistryPath,
  fresh,
  vars = null,
  programs,
  managed = require("./managed-path.cjs"),
  io = {},
} = {}) {
  let registry = false;
  let varsChanged = false;
  let unset = [];
  let freshText;
  if (platform === "win32") {
    freshText = fresh !== undefined ? fresh : read();
    registry = applyFreshPath(env, freshText);
    if (vars) {
      const previous = root && managed.readRecord ? managed.readRecord(root).vars : null;
      ({ changed: varsChanged, unset } = applyFreshVars(env, vars, previous || {}));
    }
  }
  let dirs = [];
  let added = false;
  try {
    if (root) {
      const got = managed.applyManagedPath(root, tools, env, {
        platform,
        ...(freshText ? { registryDirs: registryDirs(freshText) } : {}),
        ...(platform === "win32" && vars ? { vars, unset } : {}),
        ...(programs ? { programs } : {}),
        ...io,
      });
      dirs = got.dirs;
      added = got.changed;
    }
  } catch {
    /* the folders are a convenience: the registry PATH is already in */
  }
  return { registry, dirs, changed: registry || varsChanged || added, unset };
}

/** WM_SETTINGCHANGE: Windows (and every installer, and setup) broadcasts it after the environment changes. */
const WM_SETTINGCHANGE = 0x001a;

/**
 * Re-read the environment when Windows says it changed: `win.hookWindowMessage(WM_SETTINGCHANGE)` (Windows only, see
 * the Electron BrowserWindow API). lParam is a pointer, so the message is not decoded: a burst of setting changes is
 * folded into one call of `onChange` after `delayMs` by one timer (no polling). Returns the unhook function.
 */
function watchEnvironmentChanges(
  win,
  onChange,
  { platform = process.platform, delayMs = 2000, timers = { setTimeout, clearTimeout } } = {},
) {
  if (platform !== "win32" || !win || typeof win.hookWindowMessage !== "function") return () => {};
  let timer = null;
  const fire = () => {
    timer = null;
    try {
      if (typeof win.isDestroyed === "function" && win.isDestroyed()) return;
      const out = onChange();
      if (out && typeof out.catch === "function") out.catch(() => {});
    } catch {
      /* a failed refresh waits for the next change or scan */
    }
  };
  win.hookWindowMessage(WM_SETTINGCHANGE, () => {
    if (timer) timers.clearTimeout(timer);
    timer = timers.setTimeout(fire, delayMs);
    if (timer && typeof timer.unref === "function") timer.unref();
  });
  const unhook = () => {
    if (timer) timers.clearTimeout(timer);
    timer = null;
    try {
      if (typeof win.isDestroyed !== "function" || !win.isDestroyed())
        win.unhookWindowMessage?.(WM_SETTINGCHANGE);
    } catch {
      /* the window is gone */
    }
  };
  if (typeof win.once === "function")
    win.once("closed", () => (timer ? timers.clearTimeout(timer) : null));
  return unhook;
}

module.exports = {
  READ_PATH,
  READ_ARGS,
  READ_ENV,
  READ_ENV_ARGS,
  ENV_NAMES,
  WM_SETTINGCHANGE,
  isRefreshedName,
  decodePathOutput,
  decodeEnvOutput,
  applyFreshVars,
  registryDirs,
  watchEnvironmentChanges,
  readRegistryPath,
  mergePaths,
  applyFreshPath,
  refreshWindowsPath,
  refreshProcessPath,
};
