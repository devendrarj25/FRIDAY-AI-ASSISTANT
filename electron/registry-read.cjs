/**
 * One HKCU registry string, and the App Paths program index, through `reg query`, without ever blocking the main loop (Windows only).
 *
 * The async reader is the real one (`execFile`, a timeout, silent failure) and fills a small cache. The sync peek is for
 * code that cannot wait (a quick snapshot): it never spawns on the calling thread, answers from the cache, and starts one
 * background read when the value was never asked for, so the next peek has it. Tests inject their own reader and never
 * reach this module.
 */
"use strict";

const { execFile } = require("node:child_process");

const TIMEOUT_MS = 3000;
const cache = new Map();
const inflight = new Map();

const idOf = (keyPath, name) => `${keyPath}\u0000${name}`;

/** The string value out of `reg query` output, or null. */
function parseRegistryString(out, name) {
  const match = new RegExp(
    `${String(name).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s+REG_(?:EXPAND_)?SZ\\s+(.+)`,
    "i",
  ).exec(String(out || ""));
  return match ? match[1].trim() : null;
}

/** Reads the value; never rejects. `exec` is injectable for tests. */
function readRegistryStringAsync(
  keyPath,
  name,
  { platform = process.platform, exec = execFile } = {},
) {
  if (platform !== "win32") return Promise.resolve(null);
  const id = idOf(keyPath, name);
  if (inflight.has(id)) return inflight.get(id);
  const job = new Promise((resolve) => {
    try {
      exec(
        "reg",
        ["query", keyPath, "/v", name],
        { encoding: "utf8", timeout: TIMEOUT_MS, windowsHide: true },
        (error, stdout) => {
          const value = error ? null : parseRegistryString(stdout, name);
          cache.set(id, value);
          resolve(value);
        },
      );
    } catch {
      cache.set(id, null);
      resolve(null);
    }
  }).finally(() => inflight.delete(id));
  inflight.set(id, job);
  return job;
}

/** The last value read, or null. Starts one background read when the value was never asked for. */
function peekRegistryString(keyPath, name, { platform = process.platform, exec } = {}) {
  if (platform !== "win32") return null;
  const id = idOf(keyPath, name);
  if (!cache.has(id)) void readRegistryStringAsync(keyPath, name, { platform, exec });
  return cache.get(id) ?? null;
}

function clearRegistryCache() {
  cache.clear();
  appPaths = { map: new Map(), at: 0 };
}

/* ------------------------------------------------------------------ App Paths
 * Microsoft's recommended way to register a program (Application Registration, Microsoft Learn): HKCU and HKLM
 * Software\Microsoft\Windows\CurrentVersion\App Paths\<exe>, whose default value is the full path. Installers such as
 * LibreOffice, 7-Zip, VLC and browsers write it instead of touching PATH; ShellExecute uses it, CreateProcess does not,
 * so FRIDAY looks a program up here when PATH, the catalogue folders and winget miss it. Read with `reg query /s /ve`
 * (default values only, so a localized "(Default)" label does not matter), HKCU first as Windows does, then the
 * 64-bit and 32-bit machine views.
 */
const APP_PATHS_KEY = "Software\\Microsoft\\Windows\\CurrentVersion\\App Paths";
const APP_PATHS_QUERIES = [
  ["query", `HKCU\\${APP_PATHS_KEY}`, "/s", "/ve"],
  ["query", `HKLM\\${APP_PATHS_KEY}`, "/s", "/ve", "/reg:64"],
  ["query", `HKLM\\${APP_PATHS_KEY}`, "/s", "/ve", "/reg:32"],
];
const APP_PATHS_MAX_AGE_MS = 20_000;
let appPaths = { map: new Map(), at: 0 };
let appPathsJob = null;

/** `%NAME%` from `env`; null when a variable is not set (the value is then not a usable path). */
function expandValue(text, env) {
  let missing = false;
  const out = String(text).replace(/%([^%]+)%/g, (_m, name) => {
    const value =
      env[name] ?? env[Object.keys(env).find((k) => k.toLowerCase() === name.toLowerCase()) || ""];
    if (value === undefined) missing = true;
    return value ?? "";
  });
  return missing ? null : out;
}

/**
 * `reg query <App Paths> /s /ve` output as a Map of exe name (lower case) -> program path. A quoted value loses its
 * quotes and anything after them; REG_EXPAND_SZ is expanded from `env`; a value that is not an absolute Windows path
 * ("(value not set)", a bare name) is skipped. An entry already in `into` is kept (HKCU is read first and wins).
 */
function parseAppPaths(out, env = process.env, into = new Map()) {
  let exe = "";
  for (const raw of String(out || "").split(/\r?\n/)) {
    const line = raw.replace(/\s+$/, "");
    if (/^HKEY_/i.test(line)) {
      const tail = line.split("\\").pop() || "";
      exe = /\.[A-Za-z0-9]{2,4}$/.test(tail) && !/app paths$/i.test(line) ? tail.toLowerCase() : "";
      continue;
    }
    const match = /^\s+.*?\s+REG_(EXPAND_)?SZ\s+(.+)$/.exec(line);
    if (!exe || !match || into.has(exe)) continue;
    let value = match[2].trim();
    const quoted = /^"([^"]+)"/.exec(value);
    if (quoted) value = quoted[1];
    if (match[1]) value = expandValue(value, env);
    if (!value || !/^(?:[A-Za-z]:\\|\\\\)/.test(value)) continue;
    into.set(exe, value);
  }
  return into;
}

/**
 * The App Paths index (Map exe -> path), read at most every 20 s unless `force`. Never rejects; off Windows it is an
 * empty Map. One read runs at a time.
 */
function readAppPathsAsync({
  force = false,
  platform = process.platform,
  exec = execFile,
  env = process.env,
  now = Date.now,
} = {}) {
  if (platform !== "win32") return Promise.resolve(new Map());
  if (!force && appPaths.at && now() - appPaths.at < APP_PATHS_MAX_AGE_MS)
    return Promise.resolve(appPaths.map);
  if (appPathsJob) return appPathsJob;
  const one = (args) =>
    new Promise((resolve) => {
      try {
        exec(
          "reg",
          args,
          {
            encoding: "utf8",
            timeout: TIMEOUT_MS * 2,
            windowsHide: true,
            maxBuffer: 8 * 1024 * 1024,
          },
          (_error, stdout) => resolve(String(stdout || "")),
        );
      } catch {
        resolve("");
      }
    });
  appPathsJob = (async () => {
    const map = new Map();
    for (const args of APP_PATHS_QUERIES) parseAppPaths(await one(args), env, map);
    appPaths = { map, at: now() };
    return map;
  })().finally(() => {
    appPathsJob = null;
  });
  return appPathsJob;
}

/** The last App Paths index read (an empty Map before the first read, which this starts in the background). */
function peekAppPaths({ platform = process.platform, exec } = {}) {
  if (platform !== "win32") return new Map();
  if (!appPaths.at && !appPathsJob) void readAppPathsAsync({ platform, exec });
  return appPaths.map;
}

module.exports = {
  parseRegistryString,
  readRegistryStringAsync,
  peekRegistryString,
  clearRegistryCache,
  APP_PATHS_QUERIES,
  parseAppPaths,
  readAppPathsAsync,
  peekAppPaths,
};
