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
const RTX_3060 = () => ({
  vramGb: 12,
  gpuName: "NVIDIA GeForce RTX 3060",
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

describe("what the voice summary may say about the GPU", () => {
  it("is proven only when a speech model really ran on the card, this run or today", () => {
    expect(proof.proofOutcome(okProof, "this run")).toEqual({ proven: true, when: "this run" });
    expect(proof.proofOutcome(okProof, "today")).toEqual({ proven: true, when: "today" });
    const no = { proven: false, when: null };
    // A CUDA device with no model on disk, a failure, an unknown answer, nothing at all, or an unknown "when".
    expect(proof.proofOutcome({ ok: true, level: "device" }, "this run")).toEqual(no);
    expect(proof.proofOutcome({ ok: false, level: "model" }, "this run")).toEqual(no);
    expect(proof.proofOutcome({ ok: null }, "today")).toEqual(no);
    expect(proof.proofOutcome(null, "today")).toEqual(no);
    expect(proof.proofOutcome(okProof, "yesterday")).toEqual(no);
  });

  it("Doctor's voice check reads the stored proof: proven today only for a fresh model-level pass", () => {
    const no = { proven: false, when: null };
    expect(proof.storedProofOutcome({ proof: okProof }, NOW)).toEqual({
      proven: true,
      when: "today",
    });
    // Older than a day, from the future, no time, a CUDA device only, a failure, no proof, no record.
    expect(proof.storedProofOutcome({ proof: okProof }, NOW + 24 * 3600 * 1000)).toEqual(no);
    expect(proof.storedProofOutcome({ proof: okProof }, NOW - 2 * 3600 * 1000 - 1)).toEqual(no);
    expect(proof.storedProofOutcome({ proof: { ...okProof, at: undefined } }, NOW)).toEqual(no);
    expect(proof.storedProofOutcome({ proof: { ...okProof, level: "device" } }, NOW)).toEqual(no);
    expect(proof.storedProofOutcome({ proof: { ...okProof, ok: false } }, NOW)).toEqual(no);
    expect(proof.storedProofOutcome({}, NOW)).toEqual(no);
    expect(proof.storedProofOutcome(null, NOW)).toEqual(no);
  });

  it("the voice check run on its own (Doctor) passes the stored proof to the summary", () => {
    const smoke = readFileSync(path.join(root, "scripts/voice-smoke.cjs"), "utf8");
    const cli = smoke.slice(smoke.indexOf("if (require.main === module)"));
    expect(cli).toContain("proofs.storedProofOutcome(proofs.readRecord(root))");
    expect(cli).toMatch(/voiceSmoke\(\{[^}]*\bgpuProof,/);
  });

  it("setup's proof step returns that verdict on every road", () => {
    const step = setup.slice(setup.indexOf("function gpuSpeechProofStep("));
    const body = step.slice(0, step.indexOf("\n}\n"));
    expect(body).toContain('return proof.proofOutcome(stored?.proof, "today");');
    expect(body).toContain('return proof.proofOutcome(result, "this run");');
    // Every early way out says "not proven", never undefined.
    expect(body).not.toMatch(/return;\n/);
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
      hardwareFacts: RTX_3060,
      cudaRuntimeReady: true,
      now: NOW,
      ...deps,
    });
    return { probe, budget: weights.budgetForProbe(probe) };
  };

  it("without a record the kernel's verdict plans large-v3-turbo int8_float16 on the GPU (RTX 3060, 12 GB)", () => {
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

describe("a stand-in is never recorded as the planned size", () => {
  const standIn = { ...okProof, model: "small", compute: "int8_float16" };
  it("records the model and compute that RAN beside the size that was planned", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "friday-proof-"));
    try {
      proof.storeProof(dir, standIn, wanted);
      const rec = proof.readRecord(dir).proof;
      expect(rec).toMatchObject({
        model: "small",
        compute: "int8_float16",
        size: "small",
        plannedSize: "large-v3-turbo",
        requestedCompute: "int8_float16",
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("is proven for the planned size only when that very model ran: a stand-in is proved again", () => {
    const stale = (proofRow: object) =>
      proof.proofStale({ python: "cp314", proof: proofRow }, { ...wanted, now: NOW });
    expect(stale({ ...okProof, plannedSize: "large-v3-turbo" })).toBe(false);
    expect(stale({ ...standIn, size: "small", plannedSize: "large-v3-turbo" })).toBe(true);
    // an old record without plannedSize keeps its meaning
    expect(stale({ ...okProof })).toBe(false);
    expect(stale({ ...okProof, plannedSize: "small" })).toBe(true);
  });

  it("the line says why: not on disk yet is proved again later, a size that failed hands the card over", () => {
    expect(proof.proofLine(standIn, wanted)).toMatch(/small stood in.*proven again once it is/);
    expect(
      proof.proofLine({ ...standIn, plannedFailed: "large-v3-turbo float16 on cuda: oom" }, wanted),
    ).toMatch(/did not run on the card, so the plan puts small on the GPU/);
  });

  it("a stand-in that ran because the planned size failed puts the size that ran on the GPU, once, in the plan", () => {
    const rec = {
      ok: true,
      at: "2026-12-06T09:00:00Z",
      proof: {
        ...standIn,
        plannedSize: "large-v3-turbo",
        plannedFailed: "large-v3-turbo float16 on cuda: oom",
      },
    };
    expect(weights.gpuProofStandIn({ gpuSmoke: rec, now: NOW })).toEqual({
      planned: "large-v3-turbo",
      model: "small",
      compute: "int8_float16",
    });
    const probe = weights.probeHardware({
      hardwareFacts: RTX_3060,
      cudaRuntimeReady: true,
      gpuSmoke: rec,
      now: NOW,
      nvidiaSmi: () => "",
    });
    const budget = weights.budgetForProbe(probe);
    expect(budget).toMatchObject({
      sttDevice: "cuda",
      sttSize: "small",
      sttCompute: "int8_float16",
    });
    expect(
      budget.notes.filter((note: string) => /did not run on the card/.test(note)),
    ).toHaveLength(1);
    // a stand-in only because the planned weights were not on disk yet changes nothing
    const pending = { ...rec, proof: { ...rec.proof, plannedFailed: undefined } };
    expect(weights.gpuProofStandIn({ gpuSmoke: pending, now: NOW })).toBeNull();
    // an old record changes nothing
    expect(weights.gpuProofStandIn({ gpuSmoke: rec, now: NOW + 8 * 24 * 3600 * 1000 })).toBeNull();
  });

  it("Doctor names the size that ran", () => {
    const row = proof.doctorRow({
      proof: { ...standIn, plannedSize: "large-v3-turbo", plannedFailed: "oom" },
    });
    expect(row.found).toMatch(/small int8_float16 ran on the GPU/);
    expect(row.found).toMatch(/large-v3-turbo did not run on the card, so small is the GPU ear/);
    expect(proof.doctorRow({ proof: { ...standIn, plannedSize: "large-v3-turbo" } }).found).toMatch(
      /large-v3-turbo is proven once its weights are on disk/,
    );
  });
});

describe("the CPU bench that decides the turbo promotion", () => {
  const ran =
    (stdout: string, extra: object = {}) =>
    () => ({ stdout, ...extra });
  const ctx = { python: "py", kernelDir: "/k", root: "/r", ramGb: 32, cores: 8 };

  it("runs kernel/gpu_proof.py --cpu-bench offline and reads the measured factor", () => {
    let call: { args: string[]; options: { env: Record<string, string> } } | null = null;
    const got = proof.runCpuBench({
      ...ctx,
      run: (_python: string, args: string[], options: { env: Record<string, string> }) => {
        call = { args, options };
        return { stdout: '{"ok":true,"rtf":0.42,"clipSeconds":8,"reason":""}\n' };
      },
    });
    expect(got).toMatchObject({ ok: true, rtf: 0.42 });
    expect(call!.args).toEqual([
      path.join("/k", "gpu_proof.py"),
      "--cpu-bench",
      "--ram-gb",
      "32",
      "--cores",
      "8",
    ]);
    expect(call!.options.env["HF_HUB_OFFLINE"]).toBe("1");
  });

  it("a timeout, no output or a crash is unmeasured (ok:null), never a promotion", () => {
    expect(
      proof.runCpuBench({ ...ctx, run: ran("", { error: { code: "ETIMEDOUT" } }) }).ok,
    ).toBeNull();
    expect(proof.runCpuBench({ ...ctx, run: ran("no json here") }).ok).toBeNull();
    expect(
      proof.runCpuBench({
        ...ctx,
        run: () => {
          throw new Error("spawn failed");
        },
      }).ok,
    ).toBeNull();
  });

  it("stores only a measured result, with the PC it was measured on, and the plan reads it back", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "friday-bench-"));
    try {
      expect(proof.storeCpuBench(dir, { ok: null, rtf: 0 }, { ramGb: 32, cores: 8 })).toBe(false);
      expect(proof.storeCpuBench(dir, { ok: false, rtf: 0.2 }, { ramGb: 32, cores: 8 })).toBe(
        false,
      );
      expect(
        proof.storeCpuBench(dir, { ok: true, rtf: 0.4, clipSeconds: 8 }, { ramGb: 32, cores: 8 }),
      ).toBe(true);
      const rec = JSON.parse(readFileSync(path.join(dir, "runtime", "stt-cpu-bench.json"), "utf8"));
      expect(rec).toMatchObject({
        model: "large-v3-turbo",
        compute: "int8",
        rtf: 0.4,
        ramGb: 32,
        cores: 8,
        synthetic: true,
      });
      expect(
        weights.cpuBenchFor({ fridayRoot: dir }, { cores: 8, totalRamGb: 31.8 }),
      ).toMatchObject({
        rtf: 0.4,
      });
      expect(weights.cpuBenchFor({ fridayRoot: dir }, { cores: 4, totalRamGb: 31.8 })).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the line says what happens next, and setup wires the step after the GPU proof", () => {
    expect(proof.cpuBenchLine({ ok: true, rtf: 0.4 })).toMatch(/becomes the live ear/);
    expect(proof.cpuBenchLine({ ok: true, rtf: 0.6 })).toMatch(/small stays the live ear/);
    expect(proof.cpuBenchLine({ ok: null, rtf: 0, reason: "no answer" })).toMatch(/not measured/);
    expect(setup.indexOf("cpuSpeechBenchStep(picked.root)")).toBeGreaterThan(
      setup.indexOf("gpuSpeechProofStep(picked.root)"),
    );
  });

  it("the probe carries the physical cores, the card's compute capability and the bench", () => {
    const bench = { model: "large-v3-turbo", compute: "int8", rtf: 0.3, cores: 8, ramGb: 32 };
    const facts = () => ({
      ramGb: 32,
      vramGb: 6,
      gpuName: "NVIDIA GeForce GTX 1060",
      cudaReady: true,
      cpu: { physicalCores: 8, logicalCores: 16 },
      gpus: [{ name: "NVIDIA GeForce GTX 1060", vramGb: 6, computeCap: 6.1 }],
    });
    const probe = weights.probeHardware({
      hardwareFacts: facts,
      cpuBench: bench,
      os: {
        totalmem: () => 32 * 1024 ** 3,
        freemem: () => 16 * 1024 ** 3,
        cpus: () => new Array(16).fill({}),
        platform: () => "win32",
      },
      nvidiaSmi: () => "",
    });
    expect(probe).toMatchObject({ physicalCores: 8, cpuBench: { rtf: 0.3 } });
    expect(probe.gpu.computeCap).toBe(6.1);
    expect(weights.budgetForProbe(probe)).toMatchObject({
      sttSize: "large-v3-turbo",
      cpuPromotion: { state: "promoted" },
    });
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
    const call = setup.indexOf("const speechProof = gpuSpeechProofStep(picked.root);");
    expect(call).toBeGreaterThan(0);
    // The proof's verdict reaches the voice check's summary line.
    expect(call).toBeLessThan(setup.indexOf("voiceSmokeTest(picked.root, speechProof)"));
    expect(setup).toContain("gpuProof: speechProof,");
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
