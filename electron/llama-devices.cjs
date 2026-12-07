"use strict";

/**
 * The devices a llama-server build reports (`llama-server --list-devices`), read once per binary so FRIDAY Core's
 * launch can pass `--device` on a PC with two or more GPUs (a hybrid laptop, an AMD dual-card desktop). The probe is
 * the same binary `findServer` returns, started asynchronously with a short timeout and a size cap; it never blocks
 * the main process, never throws, and answers [] when nothing is certain (the build's own default then stands).
 * The choice itself is `llama-runtime.chooseDevice`; this file only asks the build.
 */

const path = require("node:path");

const PROBE_TIMEOUT_MS = 5000;
const OUTPUT_CAP = 64 * 1024;
const CACHE_MAX = 8;
/** `<binary path>|<mtime>|<size>` -> devices. A new build (another mtime) is probed again. */
const cache = new Map();

/** The key of one binary, or null when it cannot be read. */
function binaryKey(bin, stat) {
  try {
    const s = stat(bin);
    return `${path.resolve(bin)}|${Math.round(Number(s.mtimeMs))}|${s.size}`;
  } catch {
    return null;
  }
}

/**
 * The devices of `bin`: `[{ id, backend, index, name, totalMb, freeMb }]` ([] on any failure).
 * `deps`: `spawn` (child_process.spawn), `stat` (fs.statSync), `env`, `timeoutMs`, `log`.
 */
async function probeDevices(bin, deps = {}) {
  if (typeof bin !== "string" || !bin || !path.isAbsolute(bin)) return [];
  const key = binaryKey(bin, deps.stat || require("node:fs").statSync);
  if (!key) return [];
  if (cache.has(key)) return cache.get(key);
  const devices = await run(bin, deps);
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
  cache.set(key, devices);
  return devices;
}

function run(bin, deps) {
  const { parseListDevices } = require("./llama-runtime.cjs");
  const spawn = deps.spawn || require("node:child_process").spawn;
  const timeoutMs = Number.isFinite(deps.timeoutMs) ? deps.timeoutMs : PROBE_TIMEOUT_MS;
  return new Promise((resolve) => {
    let out = "";
    let done = false;
    let child = null;
    let timer = null;
    const finish = (list) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(list);
    };
    try {
      // The libraries sit beside the binary; the key never reaches this process (a plain environment, no LLAMA_API_KEY).
      const env = { ...(deps.env || process.env) };
      delete env.LLAMA_API_KEY;
      child = spawn(bin, ["--list-devices"], {
        cwd: path.dirname(bin),
        env,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch {
      finish([]);
      return;
    }
    const take = (chunk) => {
      if (out.length < OUTPUT_CAP) out += String(chunk).slice(0, OUTPUT_CAP - out.length);
    };
    child.stdout?.on("data", take);
    child.stderr?.on("data", take);
    child.once("error", () => finish([]));
    child.once("close", () => finish(parseListDevices(out)));
    timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        /* already gone */
      }
      finish([]);
    }, timeoutMs);
    timer.unref?.();
  });
}

/** Forget what was probed (a build was replaced, or a test). */
function clearProbeCache() {
  cache.clear();
}

module.exports = { probeDevices, clearProbeCache, PROBE_TIMEOUT_MS, OUTPUT_CAP };
