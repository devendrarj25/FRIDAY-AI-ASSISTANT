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
 *   OLLAMA_NUM_PARALLEL     always "1": one request at a time per model, so the plan's context window is not
 *                           multiplied by parallel slots (FRIDAY's load manager orders the work itself).
 * keep_alive and num_ctx are not variables: FRIDAY sends them as request options (electron/models.cjs,
 * kernel/router.py).
 */
const fs = require("node:fs");
const path = require("node:path");

const KV_TYPES = new Set(["f16", "q8_0"]);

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
  const planned = safeEnv(recorded ?? recordedEnv(root));
  const out = { ...env };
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

module.exports = { ollamaServeEnv, safeEnv, recordedEnv, recordedSpecs, planEnvStatus };
