"use strict";
/**
 * The OLLAMA_* variables the setup plan records (config/chat-tiers.json ollamaSettings.env, decided per PC by
 * electron/setup-plan.cjs ollamaSettingsFor), applied to the one Ollama server process FRIDAY itself starts.
 *
 * Scope: the child's environment only. Nothing here writes the owner's system or user environment (no setx, no
 * registry), and an OLLAMA_* variable the owner already set in the environment FRIDAY runs in is never replaced.
 * An Ollama that is already running (the owner's tray app, a service) is never restarted or changed; its own
 * settings stand. Variable names and values: https://docs.ollama.com/faq (read 2026-12-05).
 *   OLLAMA_FLASH_ATTENTION  "1" forces flash attention on (unset = Ollama decides).
 *   OLLAMA_KV_CACHE_TYPE    f16 (default) or q8_0 (about half the cache memory); q4_0 is never applied. A
 *                           quantized cache needs flash attention, so q8_0 is applied only with it on.
 *   OLLAMA_MAX_LOADED_MODELS  a whole number, 1 to 8 here.
 *   OLLAMA_GPU_OVERHEAD     bytes of video memory reserved per GPU (the plan's `runtime.fitTargetMb` headroom, the same margin
 *                           llama.cpp keeps with --fit-target), so the desktop and a game keep room; 0.5 to 8 GiB.
 *   OLLAMA_SCHED_SPREAD     never set: it spreads one model over every GPU, which on a hybrid laptop would put the
 *                           integrated graphics in the way of the discrete card (the owner's own value is left alone).
 *   OLLAMA_NUM_PARALLEL     always "1": one request at a time per model, so the plan's context window is not
 *                           multiplied by parallel slots (FRIDAY's load manager orders the work itself).
 * keep_alive and num_ctx are not variables: FRIDAY sends them as request options (electron/models.cjs,
 * kernel/router.py).
 */
const fs = require("node:fs");
const path = require("node:path");

const KV_TYPES = new Set(["f16", "q8_0"]);
const MIB = 1024 * 1024;
const MIN_OVERHEAD = 512 * MIB;
const MAX_OVERHEAD = 8192 * MIB;

/** The video-memory headroom the plan recorded (runtime/chat-ctx.json `runtime.fitTargetMb`) as OLLAMA_GPU_OVERHEAD bytes. */
function overheadFromPlan(root) {
  if (!root) return {};
  const mb = Number(readJson(path.join(root, "runtime", "chat-ctx.json"))?.runtime?.fitTargetMb);
  if (!Number.isFinite(mb) || mb <= 0) return {};
  const bytes = Math.round(mb) * MIB;
  return bytes >= MIN_OVERHEAD && bytes <= MAX_OVERHEAD
    ? { OLLAMA_GPU_OVERHEAD: String(bytes) }
    : {};
}

/** The safe subset of a recorded env: only known names with valid values, a quantized cache only with flash attention. */
function safeEnv(recorded) {
  const src = recorded && typeof recorded === "object" ? recorded : {};
  const out = {};
  if (String(src.OLLAMA_FLASH_ATTENTION ?? "").trim() === "1") out.OLLAMA_FLASH_ATTENTION = "1";
  const kv = String(src.OLLAMA_KV_CACHE_TYPE ?? "")
    .trim()
    .toLowerCase();
  if (KV_TYPES.has(kv) && (kv === "f16" || out.OLLAMA_FLASH_ATTENTION === "1"))
    out.OLLAMA_KV_CACHE_TYPE = kv;
  const overhead = String(src.OLLAMA_GPU_OVERHEAD ?? "").trim();
  if (
    /^\d{9,10}$/.test(overhead) &&
    Number(overhead) >= MIN_OVERHEAD &&
    Number(overhead) <= MAX_OVERHEAD
  )
    out.OLLAMA_GPU_OVERHEAD = overhead;
  const loaded = String(src.OLLAMA_MAX_LOADED_MODELS ?? "").trim();
  if (/^[1-8]$/.test(loaded)) out.OLLAMA_MAX_LOADED_MODELS = loaded;
  return out;
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/** The env the plan recorded for this PC: <root>/runtime/chat-ctx.json, then runtime/setup-plan.json. */
function recordedEnv(root) {
  if (!root) return {};
  for (const name of ["chat-ctx.json", "setup-plan.json"]) {
    const env = readJson(path.join(root, "runtime", name))?.ollamaEnv;
    if (env && typeof env === "object") return env;
  }
  return {};
}

/** The ModelSpec rows the plan recorded (runtime/setup-plan.json `specs`, setup-plan.cjs specsFromPlan); [] when none. */
function recordedSpecs(root) {
  if (!root) return [];
  const specs = readJson(path.join(root, "runtime", "setup-plan.json"))?.specs;
  return Array.isArray(specs) ? specs.filter((s) => s && typeof s === "object" && s.id) : [];
}

/**
 * The environment for an `ollama serve` FRIDAY spawns: `base` (default process.env) plus the plan's safe variables.
 * A variable already set in `base` keeps the owner's value. Returns a new object; `base` is not changed.
 */
function ollamaServeEnv({ root, env = process.env, recorded } = {}) {
  const planned = safeEnv({ ...overheadFromPlan(root), ...(recorded ?? recordedEnv(root)) });
  const out = { ...env };
  // Its models lie in one place: the owner's OLLAMA_MODELS, the store this PC already has, else the FRIDAY folder.
  if (root && String(env.OLLAMA_MODELS ?? "").trim() === "") {
    const store = require("./tool-places.cjs")
      .toolPlaces({ root, env })
      .find((row) => row.id === "ollama-models");
    if (store?.where === "root") planned.OLLAMA_MODELS = store.dir;
  }
  // One request at a time per model: the load manager orders the work, and the context window is not multiplied.
  planned.OLLAMA_NUM_PARALLEL = "1";
  for (const [name, value] of Object.entries(planned)) {
    if (String(env[name] ?? "").trim() === "") out[name] = value;
  }
  return out;
}

/**
 * What to tell the owner about an Ollama that is already answering and that FRIDAY did not start: the plan's variables
 * are not applied to it and it is never restarted. `ours` is true when the process is one FRIDAY spawned.
 */
function planEnvStatus({ running, ours } = {}) {
  if (!running) return { applied: null };
  if (ours) return { applied: true };
  return {
    applied: false,
    restart: false,
    note: "Ollama was already running, so FRIDAY's plan settings are not applied; its own settings stand",
  };
}

module.exports = {
  ollamaServeEnv,
  overheadFromPlan,
  safeEnv,
  recordedEnv,
  recordedSpecs,
  planEnvStatus,
};
