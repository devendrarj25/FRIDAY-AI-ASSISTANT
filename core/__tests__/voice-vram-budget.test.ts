/**
 * The speech size on a GPU PC is chosen from the card's TOTAL video memory and the model's own need: the chat models of
 * the same setup are never subtracted and a free reading never counts. Four files must agree on it: the setup budget
 * (electron/voice-weights.cjs `budgetFor`), the Models page table (hardware-profile.ts `budgetFor`), the tier ladder
 * (voice-session.ts `applySttTier`) and the kernel (kernel/stt.py `select_model`, `gpu_compute_type`). One table of
 * fake PCs (kernel/tests/fixtures/stt_vram_parity.json) is read here and by kernel/tests/test_stt_vram_select.py.
 * No GPU, no network, no weights.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";
import { budgetFor as tsBudgetFor } from "../../src/lib/friday/voice-engine/hardware-profile";
import { applySttTier } from "../../src/lib/friday/voice-session";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const weights = require_(path.join(root, "electron/voice-weights.cjs"));
const plan = require_(path.join(root, "electron/setup-plan.cjs"));

type Row = {
  label: string;
  ramGb: number;
  vramGb: number;
  size: string;
  device: string;
  compute: string;
  tier: string;
};
const table: { rows: Row[] } = JSON.parse(
  readFileSync(path.join(root, "kernel/tests/fixtures/stt_vram_parity.json"), "utf8"),
);
/** From this much total video memory the small ear runs on the GPU at int8_float16 (electron/voice-weights.cjs). */
const SMALL_ON_GPU_FROM_GB = 1.2;

type Facts = Record<string, any>;
const round1 = (value: number) => Math.round(value * 10) / 10;
const base = (extra: Facts = {}): Facts => ({
  vramGb: null,
  vramFreeGb: null,
  ramGb: 16,
  ramFreeGb: 12,
  diskFreeGb: 200,
  gpuVendor: null,
  gpuName: null,
  gpus: [],
  cudaReady: false,
  driverVersion: null,
  cpuClass: "mid",
  arch: "x64",
  cpu: { avx2: true, avx512: false, logicalCores: 8, physicalCores: 4 },
  vulkan: false,
  cuda: { driverCuda: null, cublas12: null, cudnn9: null, runtimeFilesFound: null },
  network: { online: true, metered: false },
  power: { batteryPresent: false, onAc: true },
  health: { level: "ok", reasons: [] },
  ...extra,
});
const nvidia = (vramGb: number, ramGb: number, extra: Facts = {}): Facts =>
  base({
    ramGb,
    ramFreeGb: ramGb - 2,
    vramGb,
    vramFreeGb: vramGb - 1,
    gpuVendor: "nvidia",
    gpuName: "Test NVIDIA card",
    gpus: [
      {
        vendor: "nvidia",
        name: "Test NVIDIA card",
        vramGb,
        driver: "576.80",
        integrated: false,
        computeCap: 7.5,
      },
    ],
    cudaReady: true,
    driverVersion: "576.80",
    vulkan: true,
    cuda: { driverCuda: "12.6", cublas12: true, cudnn9: true, runtimeFilesFound: true },
    ...extra,
  });

const probeOf = (ramGb: number, vramGb: number) => ({
  totalRamGb: ramGb,
  freeRamGb: ramGb / 2,
  cpuThreads: 8,
  platform: "win32",
  gpu: {
    name: vramGb > 0 ? "Test NVIDIA card" : "",
    vramGb,
    source: "facts",
    cudaRuntimeReady: vramGb > 0,
    cudaDriverReady: vramGb > 0,
  },
});

describe("the speech size on a GPU PC is chosen from the card's total video memory", () => {
  it("the shared table covers CPU 16, 32 GB and GPU 1, 2, 4, 6, 8, 10, 12, 24, 32 GB", () => {
    expect(table.rows.length).toBeGreaterThanOrEqual(14);
    expect(new Set(table.rows.map((r) => r.vramGb))).toEqual(
      new Set([0, 1, 2, 4, 6, 8, 10, 12, 24, 32]),
    );
    expect(table.rows.every((r) => !("chatVramGb" in r) && !("vramLeftGb" in r))).toBe(true);
  });

  for (const row of table.rows) {
    it(row.label, () => {
      const probe = probeOf(row.ramGb, row.vramGb);
      const cjs = weights.budgetForProbe(probe);
      expect(cjs).toMatchObject({
        sttSize: row.size,
        sttDevice: row.device,
        sttCompute: row.compute,
      });
      expect(cjs.speechTier.tier).toBe(row.tier);
      expect(cjs.vramLeftGb).toBeUndefined();
      // the Models page table gives the same budget from the same numbers
      const ts = tsBudgetFor(probe.totalRamGb, probe.freeRamGb, probe.gpu.vramGb, probe.gpu, {
        cpuThreads: probe.cpuThreads,
      });
      expect(ts).toEqual(cjs);
      // the tier ladder agrees with the live ear of the budget
      expect(
        applySttTier({
          auto: true,
          ramGb: row.ramGb,
          gpu: row.vramGb > 0,
          battery: false,
          ...(row.vramGb > 0 ? { cardVramGb: row.vramGb } : {}),
        }),
      ).toBe(row.size);
    });
  }

  it("the shared table has rows on both sides of the small-on-GPU line (1.2 GB) and the turbo line (11 GB)", () => {
    const gpuRows = table.rows.filter((r) => r.vramGb > 0);
    expect(gpuRows.some((r) => r.vramGb < SMALL_ON_GPU_FROM_GB)).toBe(true);
    expect(gpuRows.some((r) => r.vramGb >= SMALL_ON_GPU_FROM_GB && r.vramGb < 3.5)).toBe(true);
    expect(gpuRows.some((r) => r.vramGb >= 3.5 && r.vramGb < 11)).toBe(true);
    expect(gpuRows.some((r) => r.vramGb >= 11)).toBe(true);
  });

  it("the chat models never take video memory off speech: the old chat-share input is ignored", () => {
    const probe = probeOf(15.8, 6);
    const plain = weights.budgetForProbe(probe);
    for (const held of [2, 4.6, 5, 5.9, 6]) {
      expect(weights.budgetForProbe(probe, { llmResidentVramGb: held })).toEqual(plain);
      expect(
        tsBudgetFor(probe.totalRamGb, probe.freeRamGb, probe.gpu.vramGb, probe.gpu, {
          cpuThreads: probe.cpuThreads,
          llmResidentVramGb: held,
        }),
      ).toEqual(plain);
    }
    expect(plain).toMatchObject({ sttSize: "small", sttDevice: "cpu", sttCompute: "int8" });
    expect(plain.notes.join(" ")).not.toMatch(/left after the chat models/);
  });

  it("the owner's PC (15.8 GB RAM, 6 GB card): the ears run on the processor, the card is the brain's", () => {
    const b = weights.budgetForProbe(probeOf(15.8, 6));
    expect(b).toMatchObject({ sttSize: "small", sttDevice: "cpu", sttCompute: "int8" });
    expect(b.speechTier.tier).toBe("T16");
    // English has its own ear on the processor (parakeet), so there is no second final decoder to keep on disk
    expect(b.optionalInstall).toContain("parakeet-ear");
    expect(b.finalDecoder).toBeUndefined();
  });

  it("the setup plan decides the speech size without the chat models", () => {
    const deps = {
      root: "/friday",
      llamaPin: {
        kind: "pinned",
        version: "1",
        tag: "b1",
        assets: [
          {
            name: "llama-b1-bin-win-cpu-x64.zip",
            url: "https://example.invalid/x.zip",
            bytes: 1,
            sha256: "a".repeat(64),
          },
        ],
      },
      exists: () => false,
      statfs: () => ({ bavail: 500 * 1024 ** 3, bsize: 1 }),
    };
    const owner = plan.buildSetupPlan(nvidia(6, 15.8), deps);
    expect(owner.voice).toMatchObject({
      planned: true,
      sttDevice: "cpu",
      sttSize: "small",
      sttCompute: "int8",
    });
    const big = plan.buildSetupPlan(nvidia(24, 32), deps);
    expect(big.voice).toMatchObject({
      planned: true,
      sttDevice: "cuda",
      sttSize: "large-v3-turbo",
      sttCompute: "int8_float16",
    });
  });

  it("a free reading never changes the speech figure either", () => {
    const idle = weights.budgetForProbe({ ...probeOf(15.8, 6), freeRamGb: 12 });
    const busy = weights.budgetForProbe({ ...probeOf(15.8, 6), freeRamGb: 0.5 });
    expect(busy).toEqual(idle);
  });

  it("large-v3 says why it is not planned below 8 GB of video memory, from the card total, in the quiet decisions", () => {
    const result = weights.voiceInstallPlan("/friday", probeOf(32, 6), { exists: () => false });
    const row = result.decisions.find((item: { id: string }) => item.id === "large-v3");
    expect(row).toMatchObject({ role: "not-planned" });
    expect(row.reason).toMatch(/large-v3 needs 8 GB of video memory, this GPU has 6 GB;/);
    const lines = result.lines.join("\n");
    expect(lines).not.toMatch(/chat models|skipped|optional|offered/i);
  });

  it("the tier ladder agrees with the kernel on the 8 GB RAM floor and the measured CPU promotion", () => {
    const ladder = (extra: Record<string, unknown>) =>
      applySttTier({ auto: true, battery: false, ...extra } as Parameters<typeof applySttTier>[0]);
    expect(ladder({ ramGb: 8, gpu: true, cardVramGb: 12 })).toBe("large-v3-turbo");
    for (const card of [2.9, 4, 6, 10.9])
      expect(ladder({ ramGb: 16, gpu: true, cardVramGb: card })).toBe("small");
    expect(ladder({ ramGb: 12, gpu: true })).toBe("small"); // an unknown card keeps the 15 GB rule
    expect(ladder({ ramGb: 15.8, gpu: true })).toBe("large-v3-turbo");
    expect(ladder({ ramGb: 32, gpu: false, cores: 8, cpuBenchRtf: 0.5 })).toBe("large-v3-turbo");
    expect(ladder({ ramGb: 32, gpu: false, cores: 8, cpuBenchRtf: 0.51 })).toBe("small");
    expect(ladder({ ramGb: 32, gpu: false, cores: 8 })).toBe("small");
    expect(ladder({ ramGb: 32, gpu: false, cores: 6, cpuBenchRtf: 0.1 })).toBe("small");
    expect(ladder({ ramGb: 16, gpu: false, cores: 16, cpuBenchRtf: 0.1 })).toBe("small");
    expect(ladder({ ramGb: 32, gpu: false, cores: 8, cpuBenchRtf: 0.1, battery: true })).toBe(
      "small",
    );
  });

  it("no source of the speech plan reads a left-over video figure any more", () => {
    const src = readFileSync(path.join(root, "electron/voice-weights.cjs"), "utf8");
    const budget = src.slice(
      src.indexOf("function budgetFor("),
      src.indexOf("function defaultNvidiaSmi"),
    );
    expect(budget).not.toMatch(/vramLeft|chatVram/);
    expect(src).not.toMatch(/vramLeftGb/);
    const ts = readFileSync(
      path.join(root, "src/lib/friday/voice-engine/hardware-profile.ts"),
      "utf8",
    );
    expect(ts).not.toMatch(/vramLeft|chatVram/);
    const py = readFileSync(path.join(root, "kernel/stt.py"), "utf8");
    expect(py).not.toMatch(/def vram_left_gb/);
    // the launcher and the tier ladder speak of the card's TOTAL memory: the old left-over names live on only as the
    // kernel's alias for an older launcher
    for (const file of ["electron/stt.cjs", "src/lib/friday/voice-session.ts"]) {
      const text = readFileSync(path.join(root, file), "utf8");
      expect(text, file).not.toMatch(/vramLeftGb|VRAM_LEFT_GB/);
      expect(text, file).toMatch(/cardVramGb/);
    }
    expect(readFileSync(path.join(root, "electron/stt.cjs"), "utf8")).toContain(
      "FRIDAY_STT_VRAM_GB",
    );
    expect(py).toMatch(/FRIDAY_STT_VRAM_GB[\s\S]{0,80}FRIDAY_STT_VRAM_LEFT_GB/);
  });

  it("the free-memory guard runs only at load time and never feeds the size choice", () => {
    const py = readFileSync(path.join(root, "kernel/stt.py"), "utf8");
    expect(py).toMatch(/CUDA_LOAD_HEADROOM_GB = 0\.5/);
    const select = py.slice(
      py.indexOf("def select_model("),
      py.indexOf("def select_model(") + 2500,
    );
    expect(select).not.toMatch(/free_vram_gb|cuda_load_plan/);
    const open = py.slice(py.indexOf("def open_whisper("), py.indexOf("def resolve_model_name("));
    expect(open).toMatch(/cuda_load_plan\(wanted, spec\["compute_type"\], free_vram_gb\(\)\)/);
    // the plan is tested with a fake NVML in kernel/tests/test_stt_vram_guard.py
    expect(readFileSync(path.join(root, "kernel/tests/test_stt_vram_guard.py"), "utf8")).toContain(
      "FakeNvml",
    );
  });
});
