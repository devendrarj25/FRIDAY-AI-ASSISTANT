#!/usr/bin/env node
/**
 * The GPU speech proof of setup: a short, bounded run of kernel/gpu_proof.py (ctranslate2 sees a CUDA device, the planned
 * speech size, or the smallest one on disk, opens on CUDA and decodes about 1.5 seconds of generated audio). No network,
 * no download. The answer is stored in `<root>/runtime/gpu-smoke.json` under `proof`, next to the CUDA 12 library check
 * (scripts/setup-python.cjs gpuSmokeCheck); the voice plan (electron/voice-weights.cjs gpuProofBlock) and Doctor read it,
 * so a card whose speech model failed is never promised as the GPU ear. A timeout or a proof that could not run is
 * unknown (`ok: null`) and blocks nothing; only a proof that ran and failed does.
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const PROOF_TIMEOUT_MS = 60000;
const DAY_MS = 24 * 3600 * 1000;

const recordFile = (root) => path.join(root, "runtime", "gpu-smoke.json");

function readRecord(root) {
  try {
    const rec = JSON.parse(fs.readFileSync(recordFile(root), "utf8"));
    return rec && typeof rec === "object" ? rec : null;
  } catch {
    return null;
  }
}

/** True when the proof has to run again: none yet, failed or unknown, older than a day, or made for another plan or Python. */
function proofStale(rec, { size, compute, python, now = Date.now() } = {}) {
  const proof = rec?.proof;
  if (!proof || proof.ok !== true) return true;
  const age = now - Date.parse(proof.at);
  if (!Number.isFinite(age) || age > DAY_MS || age < -3600 * 1000) return true;
  if (proof.size !== size || proof.requestedCompute !== compute) return true;
  return Boolean(python && rec.python && proof.python !== python);
}

/**
 * Runs the proof for a `wanted` record ({ size, compute, python }). In that record `python` is the wheel TAG of the venv
 * (`cp314`, what proofStale compares), never the program to start: the interpreter is `ctx.python`, a path.
 */
function runWanted(wanted, ctx) {
  return runProof({ ...ctx, size: wanted.size, compute: wanted.compute });
}

/** Runs the kernel proof. Never throws; `{ ran, ok, level, model, compute, ms, reason }` with `ok: null` when unknown. */
function runProof({
  python,
  kernelDir,
  root,
  size,
  compute,
  run = spawnSync,
  timeoutMs = PROOF_TIMEOUT_MS,
}) {
  const base = { ran: true, ok: null, level: "none", model: "", compute, ms: 0, reason: "" };
  try {
    const got = run(
      python,
      [path.join(kernelDir, "gpu_proof.py"), "--size", size, "--compute", compute],
      {
        encoding: "utf8",
        shell: false,
        windowsHide: true,
        timeout: timeoutMs,
        env: { ...process.env, FRIDAY_ROOT: root, HF_HUB_OFFLINE: "1", PYTHONIOENCODING: "utf-8" },
      },
    );
    if (got?.error?.code === "ETIMEDOUT" || got?.signal === "SIGTERM")
      return { ...base, reason: `no answer within ${Math.round(timeoutMs / 1000)} s` };
    const line = String(got?.stdout || "")
      .split(/\r?\n/)
      .filter((text) => text.trim().startsWith("{"))
      .pop();
    if (!line) return { ...base, reason: "the proof printed no result" };
    const parsed = JSON.parse(line);
    return {
      ...base,
      ok: parsed.ok === true,
      level: String(parsed.level || "none"),
      model: String(parsed.model || ""),
      compute: String(parsed.compute || compute),
      ms: Number(parsed.ms) || 0,
      reason: String(parsed.reason || "").slice(0, 200),
    };
  } catch (error) {
    return {
      ...base,
      reason: `the proof could not run: ${String(error?.message || error).slice(0, 120)}`,
    };
  }
}

/** One honest line for the setup log. */
function proofLine(result, { size, compute } = {}) {
  const planned = `${size || "the planned model"} ${compute || ""}`.trim();
  if (result.ok === true && result.level === "model") {
    const used =
      result.model && result.model !== size
        ? ` (${result.model} stood in: ${planned} is not on disk)`
        : "";
    return `GPU speech proof: PASS ${result.model} ${result.compute} ran on the GPU in ${result.ms} ms${used}`;
  }
  if (result.ok === true)
    return `GPU speech proof: CUDA device ok, but no speech model is on disk yet, so ${planned} on the GPU is not proven`;
  if (result.ok === false)
    return `NOTE GPU speech proof: FAILED (${result.reason}); speech stays on the CPU until it passes (npm run setup:python tries again)`;
  return `NOTE GPU speech proof: not proven (${result.reason}); the plan keeps the kernel's own CUDA verdict`;
}

/** Writes `proof` into the record (the record is created when the library check has not written one). */
function storeProof(root, result, { size, compute, python, now = new Date() } = {}) {
  try {
    const file = recordFile(root);
    const rec = readRecord(root) || {};
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const proof = { ...result, size, requestedCompute: compute, python, at: now.toISOString() };
    fs.writeFileSync(file, `${JSON.stringify({ ...rec, proof }, null, 2)}\n`);
    return true;
  } catch {
    return false;
  }
}

/** The Doctor row name (scripts/doctor-probes.cjs ROW_IDS maps it to `gpu-speech-proof`). */
const DOCTOR_ROW_NAME = "GPU speech proof (speech model on CUDA)";

/**
 * The Doctor row for the recorded proof, or null when none was recorded (a PC without a card, or setup has not reached the
 * voice models yet). A failed proof is a warning row that names the reason and says speech runs on the CPU.
 */
function doctorRow(rec) {
  const proof = rec?.proof;
  if (!proof) return null;
  const base = {
    name: DOCTOR_ROW_NAME,
    phase: "voice-models",
    required: false,
    warn: true,
    want: "the planned speech model runs on the GPU (the plan only promises GPU speech when it does)",
    fix: "npm run setup:python",
  };
  if (proof.ok === true && proof.level === "model")
    return {
      ...base,
      ok: true,
      found: `${proof.model} ${proof.compute} ran on the GPU in ${proof.ms} ms`,
    };
  if (proof.ok === true)
    return {
      ...base,
      ok: true,
      found: "CUDA device ok; no speech model on disk yet, so not proven",
    };
  if (proof.ok === false)
    return { ...base, ok: false, found: `failed: ${proof.reason}; speech runs on the CPU` };
  return { ...base, ok: true, found: `not proven (${proof.reason || "unknown"})` };
}

module.exports = {
  doctorRow,
  DOCTOR_ROW_NAME,
  proofStale,
  runProof,
  runWanted,
  proofLine,
  storeProof,
  readRecord,
  PROOF_TIMEOUT_MS,
};
