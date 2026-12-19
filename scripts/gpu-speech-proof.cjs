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
  // The proof counts for the planned size only when that very model ran: a stand-in (the planned size was not on disk, or
  // did not run on the card) is re-proved on the next run, after the planned weights land.
  if ((proof.plannedSize || proof.size) !== size || proof.requestedCompute !== compute) return true;
  if (proof.model && proof.model !== size) return true;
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
      ...(parsed.plannedFailed
        ? { plannedFailed: String(parsed.plannedFailed).slice(0, 200) }
        : {}),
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
        ? result.plannedFailed
          ? ` (${planned} did not run on the card, so the plan puts ${result.model} on the GPU)`
          : ` (${result.model} stood in: ${planned} is not on disk yet and is proven again once it is)`
        : "";
    return `GPU speech proof: PASS ${result.model} ${result.compute} ran on the GPU in ${result.ms} ms${used}`;
  }
  if (result.ok === true)
    return `GPU speech proof: CUDA device ok, but no speech model is on disk yet, so ${planned} on the GPU is not proven`;
  if (result.ok === false)
    return `NOTE GPU speech proof: FAILED (${result.reason}); speech stays on the CPU until it passes (npm run setup:python tries again)`;
  return `NOTE GPU speech proof: not proven (${result.reason}); the plan keeps the kernel's own CUDA verdict`;
}

/**
 * What the voice summary may say about the GPU after the proof step: `{ proven: true, when }` only when a speech model really
 * ran on the card (`ok` and level "model"; a CUDA device with no model on disk proves no speech), else
 * `{ proven: false, when: null }`. `when` is "this run" for a proof that just ran, "today" for a stored one still fresh. Pure.
 */
function proofOutcome(result, when) {
  return result?.ok === true &&
    result.level === "model" &&
    (when === "this run" || when === "today")
    ? { proven: true, when }
    : { proven: false, when: null };
}

/**
 * The outcome of the proof STORED on this PC for a run that did not prove it itself (Doctor's voice check runs as its own
 * process): `{ proven: true, when: "today" }` only for a model-level proof that passed within the last day (the same age
 * bounds as proofStale), else `{ proven: false, when: null }`. A proof that only found a CUDA device, or failed, never
 * counts. Pure; `rec` is what readRecord returns.
 */
function storedProofOutcome(rec, now = Date.now()) {
  const age = now - Date.parse(rec?.proof?.at);
  if (!Number.isFinite(age) || age > DAY_MS || age < -3600 * 1000)
    return { proven: false, when: null };
  return proofOutcome(rec.proof, "today");
}

/** Writes `proof` into the record (the record is created when the library check has not written one). */
function storeProof(root, result, { size, compute, python, now = new Date() } = {}) {
  try {
    const file = recordFile(root);
    const rec = readRecord(root) || {};
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // `size` stays the size that RAN (a stand-in is never recorded as the planned size); `plannedSize` is what the plan asked
    // for, and `plannedFailed` is set when the planned weights were on disk and did not run on the card.
    const ran = result.model || size;
    const proof = {
      ...result,
      size: ran,
      plannedSize: size,
      requestedCompute: compute,
      python,
      at: now.toISOString(),
    };
    fs.writeFileSync(file, `${JSON.stringify({ ...rec, proof }, null, 2)}\n`);
    return true;
  } catch {
    return false;
  }
}

const CPU_BENCH_TIMEOUT_MS = 180000;
const cpuBenchFile = (root) => path.join(root, "runtime", "stt-cpu-bench.json");

/**
 * Runs the CPU bench of kernel/gpu_proof.py (`--cpu-bench`): the real-time factor of large-v3-turbo int8 on this CPU, from
 * the weights already on disk (no network). Never throws; `{ ran, ok, rtf, ... }` with `ok: null` when it could not run.
 */
function runCpuBench({
  python,
  kernelDir,
  root,
  ramGb = 0,
  cores = 0,
  run = spawnSync,
  timeoutMs = CPU_BENCH_TIMEOUT_MS,
}) {
  const base = { ran: true, ok: null, rtf: 0, reason: "" };
  try {
    const got = run(
      python,
      [
        path.join(kernelDir, "gpu_proof.py"),
        "--cpu-bench",
        "--ram-gb",
        String(ramGb),
        "--cores",
        String(cores),
      ],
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
    if (!line) return { ...base, reason: "the bench printed no result" };
    const parsed = JSON.parse(line);
    return {
      ...base,
      ok: parsed.ok === true,
      rtf: Number(parsed.rtf) || 0,
      clipSeconds: Number(parsed.clipSeconds) || 0,
      reason: String(parsed.reason || "").slice(0, 200),
    };
  } catch (error) {
    return {
      ...base,
      reason: `the bench could not run: ${String(error?.message || error).slice(0, 120)}`,
    };
  }
}

/** One honest line for the setup log: what was measured and what the plan does with it. */
function cpuBenchLine(result, { maxRtf = 0.5 } = {}) {
  if (result.ok === true && result.rtf > 0)
    return result.rtf <= maxRtf
      ? `CPU speech bench: large-v3-turbo int8 ran at ${result.rtf} of real time (line ${maxRtf}); it becomes the live ear on this PC`
      : `CPU speech bench: large-v3-turbo int8 ran at ${result.rtf} of real time (line ${maxRtf}); small stays the live ear on this PC`;
  return `NOTE CPU speech bench: not measured (${result.reason || "no result"}); small stays the live ear until it is`;
}

/** Writes the bench record kernel/stt.py `cpu_bench_record` and the voice plan read; only a measured result is stored. */
function storeCpuBench(root, result, { ramGb, cores, now = new Date() } = {}) {
  if (result?.ok !== true || !(result.rtf > 0)) return false;
  try {
    const file = cpuBenchFile(root);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const rec = {
      model: "large-v3-turbo",
      compute: "int8",
      rtf: result.rtf,
      clipSeconds: result.clipSeconds || 0,
      synthetic: true,
      ramGb,
      cores,
      at: now.toISOString(),
    };
    fs.writeFileSync(file, `${JSON.stringify(rec, null, 2)}\n`);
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
  if (proof.ok === true && proof.level === "model") {
    const stood = proof.model && proof.plannedSize && proof.model !== proof.plannedSize;
    return {
      ...base,
      ok: true,
      found: `${proof.model} ${proof.compute} ran on the GPU in ${proof.ms} ms${
        stood
          ? proof.plannedFailed
            ? `; ${proof.plannedSize} did not run on the card, so ${proof.model} is the GPU ear`
            : `; ${proof.plannedSize} is proven once its weights are on disk`
          : ""
      }`,
    };
  }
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
  proofOutcome,
  storedProofOutcome,
  storeProof,
  runCpuBench,
  cpuBenchLine,
  storeCpuBench,
  readRecord,
  PROOF_TIMEOUT_MS,
};
