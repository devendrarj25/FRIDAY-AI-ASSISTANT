/**
 * One HKCU registry string through `reg query`, without ever blocking the main loop (Windows only).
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
}

module.exports = {
  parseRegistryString,
  readRegistryStringAsync,
  peekRegistryString,
  clearRegistryCache,
};
