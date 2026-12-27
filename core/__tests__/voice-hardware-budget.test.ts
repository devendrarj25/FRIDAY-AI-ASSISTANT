/**
 * The voice budget (8 GB floor): which speech size, compute type and packs a machine gets, with fake hardware.
 * `electron/voice-weights.cjs` is what setup and Doctor call; `hardware-profile.ts` is the same table for the
 * Models page, and the parity test at the end keeps the two equal. No GPU, no network, no weights.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { seedResolved } from "./helpers/resolved-fixture";
import { createRequire } from "node:module";
import {
  budgetFor as tsBudgetFor,
  RAM_FLOOR_GB,
  RAM_SLACK,
} from "../../src/lib/friday/voice-engine/hardware-profile";
import { voiceModelFacts } from "../../src/lib/friday/model-catalog";

const require_ = createRequire(import.meta.url);

type Budget = {
  profile: "lite" | "balanced" | "quality";
  sttSize: string;
  sttDevice: "cpu" | "cuda";
  sttCompute: "int8" | "float16";
  ttsEngine: string;
  packs: {
    id: string;
    install: string[];
    optional: string[];
    skipped: { id: string; reason: string }[];
  }[];
  install: string[];
  optionalInstall: string[];
  finalDecoder?: { size: string; catalogId: string; auto: boolean; reason: string };
  allowedSizes: string[];
  maxResidentModels: number;
  idleUnloadMs: number;
  threads: number;
  speechBudgetGb: number;
  notes: string[];
};
type Gpu = {
  name?: string;
  vramGb?: number;
  vramFreeGb?: number;
  cudaRuntimeReady?: boolean;
  cudaDriverReady?: boolean;
  computeCap?: number;
  proofFailed?: string;
  proofStandIn?: { planned: string; model: string; compute: string };
};
type Opts = {
  cpuThreads?: number;
  cpuClass?: string;
  physicalCores?: number;
  cpuBench?: { rtf: number };
};
const weights = require_("../../electron/voice-weights.cjs") as {
  budgetFor: (
    total: number,
    free: number,
    vram: number,
    gpu?: Gpu,
    options?: Opts,
  ) => Budget & {
    threads: number;
    cpuPromotion?: { state: string; rtf?: number };
    decisions: { id: string; role: string; reason: string }[];
    residents: { role: string; id: string; gb: number }[];
    gpuDeferred?: { needs: string; vramGb: number; detail: string };
    gpuUpgrade?: { needs: string; vramGb: number; detail: string };
    finalDecoder?: unknown;
  };
  speechCapGb: (total: number) => number;
  asrFinalThreads: (cores: number) => number;
  cpuBenchFor: (
    deps: { cpuBench?: unknown; fridayRoot?: string },
    pc: { cores: number; totalRamGb: number },
  ) => { rtf: number } | null;
  probeHardware: (deps?: Record<string, unknown>) => {
    totalRamGb: number;
    freeRamGb: number;
    cpuThreads: number;
    gpu: { name: string; vramGb: number; source: string; cudaRuntimeReady: boolean };
  };
};

const budget = (total: number, free: number, vram = 0, gpu: Gpu = {}, cpuThreads = 8) =>
  weights.budgetFor(total, free, vram, gpu, { cpuThreads });
const withOpts = (total: number, vram: number, gpu: Gpu, opts: Opts) =>
  weights.budgetFor(total, 1, vram, gpu, { cpuThreads: 16, ...opts });
const BIG = ["medium", "large-v3-turbo", "large-v3"];

describe("the 16 GB CPU-only budget", () => {
  const b = budget(16, 10);

  it("makes small int8 the primary and never allows a big size on a CPU-only 16 GB machine", () => {
    expect(b.profile).toBe("balanced");
    expect(b.sttSize).toBe("small");
    expect(b.sttDevice).toBe("cpu");
    expect(b.sttCompute).toBe("int8");
    expect(b.allowedSizes).toEqual(["tiny", "base", "small"]);
    for (const size of BIG) expect(b.allowedSizes).not.toContain(size);
    expect(b.ttsEngine).toBe("supertonic");
  });

  it("holds the owner's memory policy: two resident models, speech at most 5 GB on 16 GB, idle unload", () => {
    expect(b.maxResidentModels).toBe(2);
    expect(b.speechBudgetGb).toBe(5);
    expect(b.idleUnloadMs).toBe(600_000); // the same ten minutes as kernel/stt.py
    // one thread source: the final reader's share of kernel/voice_budget.py (8 logical processors: 6 threads)
    expect(b.threads).toBe(6);
    expect(b.residents.map((row) => row.role)).toEqual([
      "live-ear",
      "voice",
      "helpers",
      "on-demand-ear",
    ]);
    expect(b.residents[0]).toMatchObject({ id: "faster-whisper-small" });
  });

  it("the speech cap grows with the PC: 3, 4, 5, 8 and 12 GB for 8, 12, 16, 32 and 64 GB", () => {
    const caps = [8, 12, 16, 32, 64].map((ram) => budget(ram, 1).speechBudgetGb);
    expect(caps).toEqual([3, 4, 5, 8, 12]);
    expect([8, 12, 15.8, 31.8, 64].map((ram) => weights.speechCapGb(ram))).toEqual([
      4, 4, 5, 8, 12,
    ]);
  });

  it("the thread count is the voice budget's final-reader share on any core count", () => {
    expect([1, 2, 4, 8, 16, 64].map((cores) => weights.asrFinalThreads(cores))).toEqual([
      1, 1, 3, 6, 6, 6,
    ]);
    expect(budget(16, 1, 0, {}, 4).threads).toBe(3);
  });

  it("installs the primary ear, Smart Turn, Silero VAD, Supertonic and the Hindi ear, in that order of need", () => {
    expect(b.install).toEqual([
      "silero-vad",
      "smart-turn",
      "faster-whisper-small",
      "friday-live-voice",
      "supertonic-3",
      "hindi-ear",
      "hindi-punct",
    ]);
    const hindi = b.packs.find((p) => p.id === "voice-pack-hindi")!;
    expect(hindi.install).toEqual([
      "hindi-ear",
      "hindi-punct",
      "friday-live-voice",
      "supertonic-3",
    ]);
    expect(hindi.optional).toEqual(["hindi-light-tts", "hindi-fallback-ear"]);
    const hinglish = b.packs.find((p) => p.id === "voice-pack-hinglish")!;
    expect(hinglish.optional).toContain("hinglish-ear");
  });

  it("says in words what listens, and records why turbo is not planned", () => {
    expect(b.notes.join(" ")).toMatch(/CPU only: small int8 is the live ear/);
    const turbo = b.decisions.find((row) => row.id === "faster-whisper-large-v3-turbo");
    expect(turbo).toMatchObject({ role: "not-planned" });
    expect(turbo?.reason).toMatch(/24 GB of RAM and 8 cores/);
  });
});

describe("RAM sizes", () => {
  it("a CPU PC listens with small at every RAM size: 8 GB is the floor, so there is no tiny or base band by memory", () => {
    for (const [total, free] of [
      [16, 10],
      [15.8, 9],
      [8, 5],
      [3, 2],
    ] as const)
      expect(budget(total, free).sttSize).toBe("small");
  });

  it("32 GB CPU-only is still small: a bigger ear is not auto-loaded without a verified GPU", () => {
    const b32 = budget(32, 24);
    expect(b32.sttSize).toBe("small");
    for (const size of BIG) expect(b32.allowedSizes).not.toContain(size);
    expect(b32.speechBudgetGb).toBe(8);
    expect(b32.cpuPromotion).toBeUndefined(); // no core count, no bench: nothing is promoted or fetched for it
  });

  it("free memory never decides the plan: 16 GB with 3 GB or 1 GB free plans exactly like 10 GB free", () => {
    const roomy = budget(16, 10);
    for (const free of [3, 1, 0.2, NaN]) {
      const tight = budget(16, free);
      expect(tight).toEqual(roomy);
      expect(tight.sttSize).toBe("small");
      expect(tight.speechBudgetGb).toBe(5);
      expect(tight.notes.join(" ")).not.toMatch(/free memory|GB free/i);
    }
  });

  it("a CPU-only 16 GB PC plans no turbo at all: nothing is downloaded that no code would use", () => {
    for (const total of [8, 15.8, 16, 23.9]) {
      const b16 = withOpts(total, 0, {}, { physicalCores: 16 });
      expect(b16.sttSize).toBe(total >= 8 ? "small" : "base");
      expect(b16.allowedSizes).not.toContain("large-v3-turbo");
      expect(b16.optionalInstall).not.toContain("faster-whisper-large-v3-turbo");
      expect(b16.install).not.toContain("faster-whisper-large-v3-turbo");
      expect(b16.finalDecoder).toBeUndefined();
      expect(b16.cpuPromotion).toBeUndefined();
    }
  });

  it("a CPU PC with 24 GB and 8 cores fetches turbo once to bench it and listens with small until a measured pass", () => {
    for (const [ram, cores] of [
      [24, 8],
      [31.8, 12],
      [64, 16],
    ] as const) {
      const pending = withOpts(ram, 0, {}, { physicalCores: cores });
      expect(pending.sttSize).toBe("small");
      expect(pending.cpuPromotion).toMatchObject({
        state: "pending-bench",
        candidate: "faster-whisper-large-v3-turbo",
        maxRtf: 0.5,
      });
      expect(pending.optionalInstall).toContain("faster-whisper-large-v3-turbo");
      expect(pending.install).not.toContain("faster-whisper-large-v3-turbo");
      expect(pending.notes.join(" ")).toMatch(/measured once on this PC/);
    }
  });

  it("the measured bench decides: 0.5 or less promotes turbo to the live ear, above keeps small and stops planning it", () => {
    const fast = withOpts(32, 0, {}, { physicalCores: 8, cpuBench: { rtf: 0.5 } });
    expect(fast).toMatchObject({
      sttSize: "large-v3-turbo",
      sttDevice: "cpu",
      sttCompute: "int8",
      profile: "quality",
      cpuPromotion: { state: "promoted", rtf: 0.5 },
    });
    expect(fast.install).toContain("faster-whisper-large-v3-turbo");
    expect(fast.optionalInstall).not.toContain("faster-whisper-large-v3-turbo");
    expect(fast.allowedSizes).toContain("large-v3-turbo");
    const slow = withOpts(32, 0, {}, { physicalCores: 8, cpuBench: { rtf: 0.51 } });
    expect(slow).toMatchObject({
      sttSize: "small",
      cpuPromotion: { state: "stayed-small", rtf: 0.51 },
    });
    expect(slow.optionalInstall).not.toContain("faster-whisper-large-v3-turbo");
    expect(
      slow.decisions.find((row) => row.id === "faster-whisper-large-v3-turbo")?.reason,
    ).toMatch(/measured 0\.51 of real time, above the 0\.5 line/);
    // fewer cores, less RAM, a weak processor or a nonsense bench never promote
    for (const [ram, cores, cls, rtf] of [
      [32, 6, undefined, 0.1],
      [23.9, 16, undefined, 0.1],
      [64, 16, "low", 0.1],
      [32, 8, undefined, 0],
      [32, 8, undefined, NaN],
    ] as const) {
      const none = withOpts(
        ram,
        0,
        {},
        {
          physicalCores: cores,
          cpuBench: { rtf },
          ...(cls ? { cpuClass: cls } : {}),
        },
      );
      expect(none.sttSize, `${ram}/${cores}/${cls}/${rtf}`).not.toBe("large-v3-turbo");
    }
  });

  it("a bench record counts only for the PC it was measured on", () => {
    const rec = { model: "large-v3-turbo", compute: "int8", rtf: 0.3, cores: 8, ramGb: 32 };
    const pc = { cores: 8, totalRamGb: 31.8 };
    expect(weights.cpuBenchFor({ cpuBench: rec }, pc)).toMatchObject({ rtf: 0.3 });
    expect(weights.cpuBenchFor({ cpuBench: { ...rec, cores: 16 } }, pc)).toBeNull();
    expect(weights.cpuBenchFor({ cpuBench: { ...rec, ramGb: 16 } }, pc)).toBeNull();
    expect(weights.cpuBenchFor({ cpuBench: { ...rec, compute: "float16" } }, pc)).toBeNull();
    expect(weights.cpuBenchFor({ cpuBench: { ...rec, model: "small" } }, pc)).toBeNull();
    expect(weights.cpuBenchFor({ cpuBench: { ...rec, rtf: 0 } }, pc)).toBeNull();
    expect(weights.cpuBenchFor({ cpuBench: null }, pc)).toBeNull();
  });

  it("a PC that reports 15.8 GB is a 16 GB PC", () => {
    expect(budget(15.8, 9).sttSize).toBe("small");
  });

  it("unknown values never crash and never pick a big size", () => {
    for (const args of [
      [0, 0],
      [NaN, NaN],
      [-1, 5],
      [16, NaN],
    ] as [number, number][]) {
      const b0 = budget(args[0], args[1]);
      expect(["tiny", "base", "small"]).toContain(b0.sttSize);
      expect(b0.maxResidentModels).toBe(2);
    }
  });
});

describe("the GPU is used only after the runtime check", () => {
  it("an NVIDIA card whose CUDA 12 libraries are not verified stays on the CPU, and says why", () => {
    const b = budget(16, 10, 8, { name: "NVIDIA GeForce RTX 3070", cudaRuntimeReady: false });
    expect(b.sttDevice).toBe("cpu");
    expect(b.sttCompute).toBe("int8");
    expect(b.sttSize).toBe("small");
    for (const size of BIG) expect(b.allowedSizes).not.toContain(size);
    expect(b.notes.join(" ")).toMatch(/CUDA/);
    // setup installs the CUDA 12 libraries from PyPI with SHA-256 checks: the old "never downloads" claim is gone
    expect(b.notes.join(" ")).not.toMatch(/never downloads CUDA|third parties/i);
  });

  it("a driver that can run CUDA 12 keeps the GPU row planned and says the libraries are installing (deferred)", () => {
    const b = budget(16, 10, 12, { name: "NVIDIA GeForce RTX 3060", cudaDriverReady: true });
    expect(b).toMatchObject({
      sttDevice: "cuda",
      sttCompute: "int8_float16",
      sttSize: "large-v3-turbo",
    });
    expect(b.gpuDeferred).toMatchObject({ needs: "cuda-runtime", vramGb: 12 });
    expect(b.gpuDeferred?.detail).toMatch(/installing the CUDA runtime libraries/);
    expect(b.gpuUpgrade).toEqual(b.gpuDeferred); // the older name
    expect(b.notes.join(" ")).toMatch(/PyPI with SHA-256 checks/);
    // verified libraries: nothing is deferred
    expect(
      budget(16, 10, 12, { cudaRuntimeReady: true, cudaDriverReady: true }),
    ).not.toHaveProperty("gpuDeferred");
    // a failed proof never defers, and a card the libraries are not installed for (compute capability under 7.5) neither
    expect(
      budget(16, 10, 12, { cudaDriverReady: true, proofFailed: "the GPU speech proof failed" }),
    ).toMatchObject({ sttDevice: "cpu" });
    expect(budget(16, 10, 12, { cudaDriverReady: true, computeCap: 7.0 })).toMatchObject({
      sttDevice: "cpu",
    });
    expect(budget(16, 10, 12, { cudaDriverReady: true, computeCap: 7.5 })).toMatchObject({
      sttDevice: "cuda",
    });
    // a card that belongs to the brain defers nothing either: the ears run on the processor for good
    const brain = budget(16, 10, 8, { cudaDriverReady: true, computeCap: 7.5 });
    expect(brain).toMatchObject({ sttDevice: "cpu", sttSize: "small", sttCompute: "int8" });
    expect(brain).not.toHaveProperty("gpuDeferred");
    expect(brain.notes.join(" ")).toMatch(/8 GB of video memory go to the brain/);
    // below the small-ear line there is nothing to defer
    expect(budget(16, 10, 1, { cudaDriverReady: true })).toMatchObject({ sttDevice: "cpu" });
  });

  it("the compute type follows the card's compute capability (CTranslate2 quantization table)", () => {
    const run = (vram: number, computeCap?: number) =>
      budget(16, 10, vram, { cudaRuntimeReady: true, ...(computeCap ? { computeCap } : {}) });
    expect(run(32, 7.5).sttCompute).toBe("float16");
    expect(run(32, 7.0).sttCompute).toBe("float16");
    expect(run(12, 7.0).sttCompute).toBe("int8_float16");
    expect(run(32, 6.9).sttCompute).toBe("int8_float32");
    expect(run(12, 6.1)).toMatchObject({ sttDevice: "cuda", sttCompute: "int8_float32" });
    expect(run(2, 6.1)).toMatchObject({ sttSize: "small", sttCompute: "int8_float32" });
    expect(run(12, 6.0)).toMatchObject({ sttDevice: "cpu", sttCompute: "int8" });
    expect(run(32).sttCompute).toBe("float16"); // an unknown capability is a modern card
    expect(run(12, 6.5).notes.join(" ")).toMatch(/compute capability 6\.5 runs int8_float32/);
  });

  it("a size that failed on the card and a smaller one that ran: the plan puts the one that ran on the GPU", () => {
    const standIn = { planned: "large-v3-turbo", model: "small", compute: "int8_float16" };
    const b = budget(16, 10, 12, { cudaRuntimeReady: true, proofStandIn: standIn });
    expect(b).toMatchObject({ sttDevice: "cuda", sttSize: "small", sttCompute: "int8_float16" });
    expect(b.notes.join(" ")).toMatch(
      /large-v3-turbo did not run on the card, so small listens on the GPU/,
    );
    // a stand-in for another planned size changes nothing
    expect(
      budget(16, 10, 12, {
        cudaRuntimeReady: true,
        proofStandIn: { ...standIn, planned: "small" },
      }),
    ).toMatchObject({ sttSize: "large-v3-turbo" });
  });

  it("a verified 32 GB card uses float16 and a bigger ear", () => {
    const b = budget(32, 10, 32, { name: "NVIDIA GeForce RTX 5090", cudaRuntimeReady: true });
    expect(b.profile).toBe("quality");
    expect(b.sttDevice).toBe("cuda");
    expect(b.sttCompute).toBe("float16");
    expect(b.sttSize).toBe("large-v3-turbo");
    expect(b.allowedSizes).toContain("large-v3-turbo");
    expect(b.allowedSizes).not.toContain("large-v3"); // the biggest size stays the owner's own lock
  });

  it("the owner's PC (15.8 GB RAM, RTX 2060 6 GB, CUDA verified) listens on the processor, by TOTAL video memory: the brain needs the card", () => {
    const gpu = { name: "NVIDIA GeForce RTX 2060", cudaRuntimeReady: true, vramFreeGb: 0.5 };
    const b = budget(15.8, 5, 6, gpu);
    expect(b).toMatchObject({ profile: "balanced", sttDevice: "cpu", sttSize: "small" });
    expect(b.allowedSizes).toEqual(["tiny", "base", "small"]);
    expect(b.notes.join(" ")).toMatch(/6 GB of video memory go to the brain/);
    expect(b.notes.join(" ")).not.toMatch(/resident|GB free|usable beside/);
    expect(b.finalDecoder).toBeUndefined();
    // turbo sits on the card from 11 GB; every smaller card that carries a brain keeps the ears off it, and a card too
    // small for a brain carries the small ear
    for (const card of [3.5, 4, 6, 8, 10, 10.9])
      expect(budget(16, 10, card, { cudaRuntimeReady: true }).sttDevice, `${card} GB`).toBe("cpu");
    expect(budget(16, 10, 11, { cudaRuntimeReady: true })).toMatchObject({
      sttDevice: "cuda",
      sttSize: "large-v3-turbo",
      sttCompute: "int8_float16",
    });
    expect(budget(16, 10, 2.5, { cudaRuntimeReady: true })).toMatchObject({
      sttDevice: "cuda",
      sttSize: "small",
      sttCompute: "int8_float16",
    });
  });

  it("a verified small card carries the small ear on the GPU from 1.2 GB left, and stays on the CPU below", () => {
    const small = budget(16, 10, 2, { cudaRuntimeReady: true });
    expect(small).toMatchObject({
      sttDevice: "cuda",
      sttSize: "small",
      sttCompute: "int8_float16",
    });
    expect(small.notes.join(" ")).toMatch(/small runs at int8_float16/);
    expect(budget(16, 10, 1.2, { cudaRuntimeReady: true })).toMatchObject({
      sttDevice: "cuda",
      sttSize: "small",
      sttCompute: "int8_float16",
    });
    const tiny = budget(16, 10, 1, { cudaRuntimeReady: true });
    expect(tiny).toMatchObject({ sttDevice: "cpu", sttSize: "small", sttCompute: "int8" });
    expect(tiny.notes.join(" ")).toMatch(/below the 1\.2 GB GPU speech needs/);
    // the CUDA libraries stay the gate: an unverified 2 GB card never carries speech
    expect(budget(16, 10, 2, { cudaRuntimeReady: false }).sttDevice).toBe("cpu");
  });

  it("a GPU PC needs 8 GB of RAM for turbo on the card (not 15): 8 GB gets it, under 8 GB listens small", () => {
    expect(budget(8, 5, 32, { cudaRuntimeReady: true })).toMatchObject({
      sttDevice: "cuda",
      sttSize: "large-v3-turbo",
      sttCompute: "float16",
    });
    expect(budget(8, 5, 12, { cudaRuntimeReady: true })).toMatchObject({
      sttSize: "large-v3-turbo",
      sttCompute: "int8_float16",
    });
    // an 8 GB PC reports about 7.7 GB: the 8 GB line is drawn with the slack of config/setup-thresholds.json
    expect(budget(7.5, 5, 12, { cudaRuntimeReady: true })).toMatchObject({
      sttDevice: "cuda",
      sttSize: "large-v3-turbo",
    });
    expect(budget(7.2, 5, 12, { cudaRuntimeReady: true })).toMatchObject({
      sttDevice: "cuda",
      sttSize: "small",
    });
    // a card below 3 GB still carries the small ear only
    expect(budget(8, 5, 2, { cudaRuntimeReady: true })).toMatchObject({
      sttSize: "small",
      sttCompute: "int8_float16",
    });
  });
});

describe("the floor and the slack are the one of config/setup-thresholds.json", () => {
  it("the Models page table, the setup table and the kernel read the same RAM floor and slack, and an unknown memory plans as the floor", () => {
    const file = JSON.parse(
      fs.readFileSync(path.join(import.meta.dirname, "../../config/setup-thresholds.json"), "utf8"),
    );
    expect(RAM_FLOOR_GB).toBe(file.ramFloorGb);
    expect(RAM_SLACK).toBe(file.ramSlack);
    const py = fs.readFileSync(path.join(import.meta.dirname, "../../kernel/stt.py"), "utf8");
    expect(py).toContain(`RAM_SLACK = ${file.ramSlack}`);
    const sessionSrc = fs.readFileSync(
      path.join(import.meta.dirname, "../../src/lib/friday/voice-session.ts"),
      "utf8",
    );
    expect(sessionSrc).toContain(`const RAM_SLACK = ${file.ramSlack};`);
    const unknown = tsBudgetFor(0, 0, 0, {}, {});
    expect(unknown.notes.join(" ")).toContain(`planned as the ${file.ramFloorGb} GB floor`);
    const setup = require_("../../electron/voice-weights.cjs").budgetFor(0, 0, 0, {}, {});
    expect(setup.notes.join(" ")).toContain(`planned as the ${file.ramFloorGb} GB floor`);
    expect(setup.speechBudgetGb).toBe(unknown.speechBudgetGb);
  });
});

describe("the Node-side probe", () => {
  it("reads memory and processors from the OS and the GPU from Electron when it is there", () => {
    const probe = weights.probeHardware({
      os: {
        totalmem: () => 16 * 1024 ** 3,
        freemem: () => 9.5 * 1024 ** 3,
        cpus: () => new Array(8).fill({}),
        platform: () => "win32",
      },
      gpuInfo: {
        gpuDevice: [{ active: true, vendorId: 0x10de, deviceString: "NVIDIA GeForce RTX 3070" }],
      },
      nvidiaSmi: () => "",
    });
    expect(probe.totalRamGb).toBe(16);
    expect(probe.freeRamGb).toBe(9.5);
    expect(probe.cpuThreads).toBe(8);
    expect(probe.gpu.name).toMatch(/RTX 3070/);
    expect(probe.gpu.cudaRuntimeReady).toBe(false); // only the kernel's own check can say true
  });

  it("takes video memory from nvidia-smi when Electron does not give it, with no new dependency", () => {
    const probe = weights.probeHardware({
      os: {
        totalmem: () => 16 * 1024 ** 3,
        freemem: () => 8 * 1024 ** 3,
        cpus: () => new Array(4).fill({}),
        platform: () => "win32",
      },
      nvidiaSmi: () => "NVIDIA GeForce GTX 1660, 6144\n",
    });
    expect(probe.gpu).toMatchObject({
      name: "NVIDIA GeForce GTX 1660",
      vramGb: 6,
      source: "nvidia-smi",
    });
  });

  it("is quiet and CPU-only when nothing answers", () => {
    const probe = weights.probeHardware({
      os: {
        totalmem: () => 8 * 1024 ** 3,
        freemem: () => 4 * 1024 ** 3,
        cpus: () => [{}, {}],
        platform: () => "linux",
      },
      nvidiaSmi: () => {
        throw new Error("not found");
      },
    });
    expect(probe.gpu).toMatchObject({ name: "", vramGb: 0, source: "none" });
  });
});

describe("the Models page table is the same as setup's", () => {
  const cases: [number, number, number, Gpu][] = [
    [16, 10, 0, {}],
    [16, 3, 0, {}],
    [16, 1, 0, {}],
    [8, 5, 0, {}],
    [6, 4, 0, {}],
    [3, 2, 0, {}],
    [32, 24, 0, {}],
    [16, 10, 8, { cudaRuntimeReady: true }],
    [16, 10, 8, { cudaRuntimeReady: false }],
    [16, 10, 5, { cudaRuntimeReady: true }],
    [15.8, 5, 6, { name: "NVIDIA GeForce RTX 2060", cudaRuntimeReady: true }],
    [15.8, 1, 0, {}],
    [8, 5, 8, { cudaRuntimeReady: true }],
    [16, 10, 2, { cudaRuntimeReady: true }],
    [16, 10, 1.2, { cudaRuntimeReady: true }],
    [16, 10, 1, { cudaRuntimeReady: true }],
    [8, 5, 2, { cudaRuntimeReady: true }],
    [16, 10, 8, { name: "NVIDIA GeForce RTX 3070", cudaDriverReady: true }],
    [16, 10, 8, { cudaRuntimeReady: true, cudaDriverReady: true }],
  ];
  for (const [total, free, vram, gpu] of cases) {
    it(`budgetFor(${total}, ${free}, ${vram}, ${JSON.stringify(gpu)})`, () => {
      expect(tsBudgetFor(total, free, vram, gpu, { cpuThreads: 8 })).toEqual(
        budget(total, free, vram, gpu),
      );
    });
  }
});

describe("the Models page table follows the same options as setup's", () => {
  const cases: [number, number, Gpu, Opts][] = [
    [32, 0, {}, { physicalCores: 8 }],
    [32, 0, {}, { physicalCores: 8, cpuBench: { rtf: 0.4 } }],
    [64, 0, {}, { physicalCores: 16, cpuBench: { rtf: 0.9 } }],
    [64, 0, {}, { physicalCores: 16, cpuBench: { rtf: 0.9 }, cpuClass: "low" }],
    [16, 8, { cudaRuntimeReady: true, computeCap: 6.1 }, {}],
    [16, 2, { cudaDriverReady: true, name: "NVIDIA GeForce GTX 1650" }, {}],
    [16, 2, { cudaDriverReady: true, computeCap: 7.0 }, {}],
    [8, 6, { cudaRuntimeReady: true }, {}],
    [7.5, 8, { cudaRuntimeReady: true }, {}],
    [
      16,
      8,
      {
        cudaRuntimeReady: true,
        proofStandIn: { planned: "large-v3-turbo", model: "small", compute: "int8_float16" },
      },
      {},
    ],
    [16, 8, { cudaDriverReady: true, proofFailed: "the GPU speech proof failed (x)" }, {}],
  ];
  for (const [total, vram, gpu, opts] of cases) {
    it(`budgetFor(${total}, ${vram}, ${JSON.stringify(gpu)}, ${JSON.stringify(opts)})`, () => {
      expect(tsBudgetFor(total, 1, vram, gpu, { cpuThreads: 16, ...opts })).toEqual(
        weights.budgetFor(total, 1, vram, gpu, { cpuThreads: 16, ...opts }),
      );
    });
  }
});

describe("the catalog's manifest fields are the pinned ones", () => {
  const registry = require_("../../electron/voice-weights.cjs") as {
    modelRegistry: () => { catalogId: string }[];
    manifestOf: (id: string) => Record<string, unknown> | null;
    fileSets: () => { id: string; diskBytes: number }[];
  };

  // The pins keep a size hint; the exact size of each file is the resolver's record. Here the resolver has read the
  // files, so a derived ear's community plan exists and its disk bytes are the conversion's files' sum.
  let seeded: ReturnType<typeof seedResolved>;
  beforeAll(() => {
    seeded = seedResolved();
  });
  afterAll(() => seeded.restore());

  it("every pinned voice model has the same fields and numbers on both sides, and the disk bytes are the pins' sum", () => {
    const ids = registry.modelRegistry().map((row) => row.catalogId);
    expect(ids.length).toBe(27); // 14 before FRIDAY Voice Live, the two denoisers, the speaker model, the Vaani ear, the streaming ear, the Trelis Hinglish ear, the wake embedding, the four acquired-ear rows (English, Swift, Quick and its vocabulary) and FRIDAY Ear Hinglish Pro (the community conversion)
    expect(ids).toEqual(
      expect.arrayContaining([
        "denoise-dpdfnet",
        "denoise-gtcrn",
        "speaker-wespeaker",
        "hindi-vaani-ear",
        "stream-ear-nemotron",
        "hinglish-ear-trelis",
        "wake-embed",
      ]),
    );
    // A file set (several single files from the publisher's host, no repository to pin) is a catalog model of its own
    // beside the registry: the same facts table carries it, its disk bytes are the pinned files' sum.
    const sets = registry.fileSets();
    expect(sets.map((set) => set.id)).toEqual(["moonshine-en"]);
    expect(Object.keys(voiceModelFacts).sort()).toEqual(
      [...ids, ...sets.map((set) => set.id)].sort(),
    );
    for (const set of sets) expect(voiceModelFacts[set.id]?.diskBytes, set.id).toBe(set.diskBytes);
    for (const id of ids) {
      const node = registry.manifestOf(id)!;
      const web = voiceModelFacts[id]!;
      for (const key of Object.keys(web) as (keyof typeof web)[]) {
        expect(web[key], `${id}.${key}`).toEqual(node[key]);
      }
    }
  });

  it("plans a derived ear with its source pin's size hints until the resolver has answered", () => {
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), "friday-hw-empty-"));
    const saved = process.env["FRIDAY_ROOT"];
    try {
      process.env["FRIDAY_ROOT"] = empty;
      const pins = require_("../../electron/voice-pins.cjs") as {
        refreshResolved: () => void;
        PINS: Record<string, { files: Record<string, { sizeHint: number; bytes: number | null }> }>;
      };
      pins.refreshResolved();
      const source = pins.PINS["Oriserve/Whisper-Hindi2Hinglish-Apex"]!;
      expect(Object.values(source.files).every((row) => row.bytes === null)).toBe(true);
      const hints = Object.values(source.files).reduce((sum, row) => sum + row.sizeHint, 0);
      expect(hints).toBe(1622643843);
      expect(registry.manifestOf("hinglish-ear-pro")!["diskBytes"]).toBe(hints);
      // Resolved, the same ear is the community conversion the catalog shows.
      expect(voiceModelFacts["hinglish-ear-pro"]!.diskBytes).toBe(819109174);
    } finally {
      if (saved === undefined) delete process.env["FRIDAY_ROOT"];
      else process.env["FRIDAY_ROOT"] = saved;
      (
        require_("../../electron/voice-pins.cjs") as { refreshResolved: () => void }
      ).refreshResolved();
      fs.rmSync(empty, { recursive: true, force: true });
    }
  });
});
