/**
 * The GPU speech proof: setup proves the planned speech model runs on the card (kernel/gpu_proof.py, bounded, no
 * download), stores the answer in runtime/gpu-smoke.json, and the voice plan and Doctor read it, so a failed proof is
 * never a promise of GPU speech. The voice-runtimes step also lists every package the kernel's listen and speak path
 * imports and reports the ONNX Runtime build. Everything runs with injected answers: no GPU, no network, no Windows.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const proof = require_(path.join(root, "scripts/gpu-speech-proof.cjs"));
const weights = require_(path.join(root, "electron/voice-weights.cjs"));
const probes = require_(path.join(root, "scripts/doctor-probes.cjs"));
const setup = readFileSync(path.join(root, "scripts/setup-python.cjs"), "utf8");
const environment = readFileSync(path.join(root, "scripts/check-environment.cjs"), "utf8");

const NOW = Date.parse("2026-12-06T10:00:00Z");
const RTX_2060 = () => ({
  vramGb: 6,
  gpuName: "NVIDIA GeForce RTX 2060",
  cudaReady: true,
  totalRamGb: 16,
});
const wanted = { size: "large-v3-turbo", compute: "int8_float16", python: "cp314" };
const okProof = {
  ran: true,
  ok: true,
  level: "model",
  model: "large-v3-turbo",
  compute: "int8_float16",
  ms: 900,
  size: "large-v3-turbo",
  requestedCompute: "int8_float16",
  python: "cp314",
  at: "2026-12-06T09:00:00Z",
};

describe("runProof reads the kernel answer and never throws", () => {
  const run = (stdout: string, extra: object = {}) =>
    proof.runProof({
      kernelDir: "k",
      root: "r",
      ...wanted,
      python: "py",
      run: () => ({ status: 0, stdout, ...extra }),
    });

  it("passes a model proof and keeps the planned compute", () => {
    const got = run(
      `noise\n${JSON.stringify({ ok: true, level: "model", model: "large-v3-turbo", compute: "int8_float16", ms: 812, reason: "" })}\n`,
    );
    expect(got).toMatchObject({
      ran: true,
      ok: true,
      level: "model",
      model: "large-v3-turbo",
      ms: 812,
    });
  });

  it("a proof that ran and failed is ok:false with the reason", () => {
    const got = run(
      JSON.stringify({ ok: false, level: "none", reason: "cublas64_12.dll not found" }),
    );
    expect(got).toMatchObject({ ok: false, reason: "cublas64_12.dll not found" });
  });

  it("a timeout, no output or a crash is unknown (ok:null), never a failure", () => {
    expect(run("", { error: { code: "ETIMEDOUT" } })).toMatchObject({ ok: null });
    expect(run("")).toMatchObject({ ok: null, reason: "the proof printed no result" });
    const thrown = proof.runProof({
      kernelDir: "k",
      root: "r",
      ...wanted,
      python: "py",
      run: () => {
        throw new Error("spawn EPERM");
      },
    });
    expect(thrown.ok).toBeNull();
    expect(thrown.reason).toContain("spawn EPERM");
  });

  it("asks the kernel offline with the 60 s bound", () => {
    let seen: { args: string[]; opts: { timeout: number; env: Record<string, string> } } | null =
      null;
    proof.runProof({
      kernelDir: "kdir",
      root: "R",
      ...wanted,
      python: "py",
      run: (_py: string, args: string[], opts: never) => {
        seen = { args, opts };
        return { status: 0, stdout: "{}" };
      },
    });
    expect(seen!.args.join(" ")).toContain(
      "gpu_proof.py --size large-v3-turbo --compute int8_float16",
    );
    expect(seen!.opts.timeout).toBe(60000);
    expect(seen!.opts.env["HF_HUB_OFFLINE"]).toBe("1");
    expect(seen!.opts.env["FRIDAY_ROOT"]).toBe("R");
  });
});

describe("the honest line", () => {
  it("says PASS with the model, compute and time", () => {
    expect(proof.proofLine(okProof, wanted)).toBe(
      "GPU speech proof: PASS large-v3-turbo int8_float16 ran on the GPU in 900 ms",
    );
  });
  it("says which model stood in when the planned one is not on disk", () => {
    expect(proof.proofLine({ ...okProof, model: "small" }, wanted)).toContain("small stood in");
  });
  it("says a device-only proof did not prove the model", () => {
    expect(proof.proofLine({ ok: true, level: "device" }, wanted)).toContain("is not proven");
  });
  it("says FAILED and that speech stays on the CPU", () => {
    const line = proof.proofLine({ ok: false, reason: "out of memory" }, wanted);
    expect(line).toMatch(
      /^NOTE GPU speech proof: FAILED \(out of memory\); speech stays on the CPU/,
    );
  });
  it("says not proven when it could not run", () => {
    expect(proof.proofLine({ ok: null, reason: "no answer within 60 s" }, wanted)).toContain(
      "not proven",
    );
  });
});

describe("the record and when the proof runs again", () => {
  it("stores the proof next to the library check and keeps the check", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "friday-proof-"));
    try {
      const file = path.join(dir, "runtime", "gpu-smoke.json");
      expect(proof.storeProof(dir, okProof, wanted)).toBe(true);
      const rec = JSON.parse(readFileSync(file, "utf8"));
      expect(rec.proof).toMatchObject({ ok: true, size: "large-v3-turbo", python: "cp314" });
      expect(proof.readRecord(dir).proof.ok).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("is stale when missing, failed, unknown, old, or for another plan or Python", () => {
    const rec = { python: "cp314", proof: okProof };
    const stale = (r: object, w: object = wanted) => proof.proofStale(r, { ...w, now: NOW });
    expect(stale(rec)).toBe(false);
    expect(stale({})).toBe(true);
    expect(stale({ proof: { ...okProof, ok: false } })).toBe(true);
    expect(stale({ proof: { ...okProof, ok: null } })).toBe(true);
    expect(stale({ python: "cp314", proof: { ...okProof, at: "2026-12-01T00:00:00Z" } })).toBe(
      true,
    );
    expect(stale(rec, { ...wanted, size: "small" })).toBe(true);
    expect(stale(rec, { ...wanted, compute: "float16" })).toBe(true);
    expect(stale(rec, { ...wanted, python: "cp313" })).toBe(true);
  });
});

describe("the voice plan never promises GPU speech the proof could not run", () => {
  const plan = (deps: object) => {
    const probe = weights.probeHardware({
      hardwareFacts: RTX_2060,
      cudaRuntimeReady: true,
      now: NOW,
      ...deps,
    });
    return { probe, budget: weights.budgetForProbe(probe) };
  };

  it("without a record the kernel's verdict plans large-v3-turbo int8_float16 on the GPU (RTX 2060, 6 GB)", () => {
    const { budget } = plan({ gpuSmoke: null });
    expect(budget).toMatchObject({
      sttSize: "large-v3-turbo",
      sttDevice: "cuda",
      sttCompute: "int8_float16",
    });
  });

  it("a passed proof changes nothing", () => {
    const { budget } = plan({ gpuSmoke: { ok: true, at: "2026-12-06T09:00:00Z", proof: okProof } });
    expect(budget.sttDevice).toBe("cuda");
  });

  it("a failed proof keeps speech on the CPU and the plan says why", () => {
    const { probe, budget } = plan({
      gpuSmoke: {
        ok: true,
        at: "2026-12-06T09:00:00Z",
        proof: { ...okProof, ok: false, reason: "CUDA out of memory" },
      },
    });
    expect(probe.gpu.cudaRuntimeReady).toBe(false);
    expect(budget.sttDevice).toBe("cpu");
    expect(budget.sttCompute).toBe("int8");
    expect(budget.notes.join(" ")).toContain("the GPU speech proof failed (CUDA out of memory)");
  });

  it("a failed library check keeps speech on the CPU too", () => {
    const { budget } = plan({
      gpuSmoke: { ok: false, reason: "cuDNN 9 did not load", at: "2026-12-06T09:00:00Z" },
    });
    expect(budget.sttDevice).toBe("cpu");
  });

  it("an unknown proof (timeout) and an old failure block nothing", () => {
    expect(
      plan({ gpuSmoke: { ok: true, at: "2026-12-06T09:00:00Z", proof: { ...okProof, ok: null } } })
        .budget.sttDevice,
    ).toBe("cuda");
    expect(
      plan({
        gpuSmoke: {
          ok: true,
          at: "2026-11-01T00:00:00Z",
          proof: { ...okProof, ok: false, at: "2026-11-01T00:00:00Z" },
        },
      }).budget.sttDevice,
    ).toBe("cuda");
  });

  it("ignoreGpuProof asks what the plan would pick (the proof's own question)", () => {
    const { budget } = plan({
      ignoreGpuProof: true,
      gpuSmoke: { ok: true, at: "2026-12-06T09:00:00Z", proof: { ...okProof, ok: false } },
    });
    expect(budget).toMatchObject({ sttSize: "large-v3-turbo", sttCompute: "int8_float16" });
  });
});

describe("Doctor shows what the proof found", () => {
  it("is silent without a record, a pass row on success, a warning row on failure", () => {
    expect(proof.doctorRow(null)).toBeNull();
    expect(proof.doctorRow({ proof: okProof })).toMatchObject({
      ok: true,
      warn: true,
      required: false,
    });
    const failed = proof.doctorRow({ proof: { ...okProof, ok: false, reason: "no CUDA device" } });
    expect(failed).toMatchObject({ ok: false, phase: "voice-models" });
    expect(failed.found).toContain("speech runs on the CPU");
  });

  it("has a stable row id and is added by the environment check", () => {
    expect(probes.rowIdOf({ name: proof.DOCTOR_ROW_NAME })).toBe("gpu-speech-proof");
    expect(environment).toContain("doctorRow");
  });
});

describe("setup wires the proof after the voice models, as a notice and never a failure", () => {
  it("runs it before the voice smoke test and records a notice on failure", () => {
    const step = setup.slice(setup.indexOf("function gpuSpeechProofStep("));
    const body = step.slice(0, step.indexOf("\n}\n"));
    const call = setup.indexOf("gpuSpeechProofStep(picked.root)");
    expect(call).toBeGreaterThan(0);
    expect(call).toBeLessThan(setup.indexOf("voiceSmokeTest(picked.root)"));
    expect(body).toContain("ignoreGpuProof: true");
    expect(body).toContain("proofStale");
    expect(body).toContain('id: "package:gpu-proof"');
    expect(body).toContain("optional: true");
    expect(body).not.toContain("incomplete.push");
    expect(body).not.toContain("blockers.push");
  });

  it("starts the venv interpreter path, never the wheel tag that the wanted record carries", () => {
    const spawned: string[] = [];
    const run = (exe: string) => {
      spawned.push(exe);
      return { stdout: '{"ok":true,"level":"decode","model":"small","compute":"float16","ms":5}' };
    };
    const wanted = { size: "small", compute: "float16", python: "cp314" };
    const result = proof.runWanted(wanted, {
      python: "C:\\FRIDAY\\venv\\Scripts\\python.exe",
      kernelDir: "kernel",
      root: "C:\\FRIDAY",
      run,
    });
    expect(result.ok).toBe(true);
    expect(spawned).toEqual(["C:\\FRIDAY\\venv\\Scripts\\python.exe"]);
    expect(setup).toContain("proof.runWanted(wanted, { python, kernelDir, root: fridayRoot })");
    expect(setup).not.toMatch(/runProof\(\{[^}]*\.\.\.wanted/);
  });

  it("a library recheck keeps the stored proof", () => {
    expect(setup).toMatch(/\.\.\.\(proof \? \{ proof \} : \{\}\)/);
  });
});

describe("the voice-runtimes step", () => {
  it("reports the ONNX Runtime build with the plan's own provider check", () => {
    const body = setup.slice(setup.indexOf("function onnxBuildKind("));
    expect(body.slice(0, body.indexOf("\n}\n"))).toContain("onnxRuntimeBuild?.(python)");
    expect(setup).toContain('" (GPU, CUDA provider)" : " (CPU build)"');
    expect(setup).toContain('check.id === "onnxruntime" ? onnxBuildKind()');
  });
});
