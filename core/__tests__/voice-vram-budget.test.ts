/**
 * The speech size on a GPU PC is chosen from the video memory LEFT after the chat models of the same setup hold their
 * planned share (a TOTAL-budget figure, never a free reading). Four files must agree on it: the setup budget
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
  chatVramGb: number;
  vramLeftGb: number;
  size: string;
  device: string;
  compute: string;
};
const table: { rows: Row[] } = JSON.parse(
  readFileSync(path.join(root, "kernel/tests/fixtures/stt_vram_parity.json"), "utf8"),
);
/** From this much video memory left, the small ear runs on the GPU at int8_float16 (electron/voice-weights.cjs). */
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

describe("the speech size on a GPU PC is chosen from the video memory left after the chat models", () => {
  it("the shared table covers CPU 8, 16, 32 GB and GPU 4, 6, 8, 12, 24 GB with and without a chat model", () => {
    expect(table.rows.length).toBeGreaterThanOrEqual(23);
    expect(new Set(table.rows.map((r) => r.vramGb))).toEqual(new Set([0, 4, 6, 8, 12, 24]));
    expect(table.rows.some((r) => r.chatVramGb > 0)).toBe(true);
  });

  for (const row of table.rows) {
    it(row.label, () => {
      const probe = probeOf(row.ramGb, row.vramGb);
      const options = row.chatVramGb > 0 ? { llmResidentVramGb: row.chatVramGb } : {};
      const cjs = weights.budgetForProbe(probe, options);
      const want = row;
      expect(cjs).toMatchObject({
        sttSize: want.size,
        sttDevice: want.device,
        sttCompute: want.compute,
      });
      // the Models page table gives the same budget from the same numbers
      const ts = tsBudgetFor(probe.totalRamGb, probe.freeRamGb, probe.gpu.vramGb, probe.gpu, {
        cpuThreads: probe.cpuThreads,
        ...options,
      });
      expect(ts).toEqual(cjs);
      // the tier ladder agrees with the live ear of the budget
      expect(
        applySttTier({
          auto: true,
          ramGb: row.ramGb,
          gpu: row.vramGb > 0,
          battery: false,
          ...(row.vramGb > 0 ? { vramLeftGb: row.vramLeftGb } : {}),
        }),
      ).toBe(row.size);
    });
  }

  it("the shared table has rows on both sides of the small-on-GPU line (1.2 GB left)", () => {
    const gpuRows = table.rows.filter((r) => r.vramGb > 0);
    expect(gpuRows.some((r) => r.vramLeftGb >= SMALL_ON_GPU_FROM_GB && r.vramLeftGb < 3)).toBe(
      true,
    );
    expect(gpuRows.every((r) => r.vramLeftGb >= SMALL_ON_GPU_FROM_GB)).toBe(true);
    // below the line the CPU keeps the ear, with or without chat models
    const probe = probeOf(15.8, 4);
    expect(weights.budgetForProbe(probe, { llmResidentVramGb: 2.9 })).toMatchObject({
      sttDevice: "cpu",
      sttSize: "small",
    });
    expect(weights.budgetForProbe(probe, { llmResidentVramGb: 2.8 })).toMatchObject({
      sttDevice: "cuda",
      sttSize: "small",
      sttCompute: "int8_float16",
    });
  });

  it("the owner's PC (15.8 GB RAM, 6 GB card, planned qwen3.5:4b on the card): the fast chat model stays resident and small listens on the GPU", () => {
    const chat = plan.chatModelFor(nvidia(6, 15.8));
    expect(chat.fastModel).toMatchObject({ tag: "qwen3.5:4b", device: "gpu" });
    const held = plan.chatVramGb(chat);
    expect(held).toBeGreaterThanOrEqual(3.5);
    expect(held).toBeLessThanOrEqual(5);
    const b = weights.budgetForProbe(probeOf(15.8, 6), { llmResidentVramGb: held });
    expect(b).toMatchObject({
      sttSize: "small",
      sttDevice: "cuda",
      sttCompute: "int8_float16",
      vramLeftGb: round1(6 - held),
    });
    expect(b.vramLeftGb).toBeGreaterThanOrEqual(SMALL_ON_GPU_FROM_GB);
    // the GPU carries speech, so there is no CPU-only final decoder to keep on disk
    expect(b.finalDecoder).toBeUndefined();
  });

  it("the setup plan takes the chat model off the card before it picks the speech size", () => {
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
      sttDevice: "cuda",
      sttSize: "small",
      sttCompute: "int8_float16",
    });
    // a 24 GB card keeps 3 GB or more for speech after the best chat model: turbo on the GPU
    const big = plan.buildSetupPlan(nvidia(24, 32), deps);
    expect(big.voice).toMatchObject({
      planned: true,
      sttDevice: "cuda",
      sttSize: "large-v3-turbo",
    });
    expect(["float16", "int8_float16"]).toContain(big.voice.sttCompute);
  });

  it("a free reading never changes the figure, and a CPU chat model holds no video memory", () => {
    const idle = plan.chatVramGbFor(nvidia(6, 15.8, { vramFreeGb: 5 }));
    const busy = plan.chatVramGbFor(nvidia(6, 15.8, { vramFreeGb: 0.2, ramFreeGb: 0.5 }));
    expect(busy).toBe(idle);
    expect(plan.chatVramGbFor(base({ ramGb: 16 }))).toBe(0);
    expect(plan.chatVramGb({})).toBe(0);
    expect(plan.chatVramGb(null)).toBe(0);
    // a model split with the RAM holds none of the card by this figure; a voice twin on the card adds its share
    expect(
      plan.chatVramGb({
        fastModel: { device: "gpu", needGb: 4 },
        bestModel: { device: "split", needGb: 8 },
        voice: { device: "gpu", needGb: 0.6 },
      }),
    ).toBe(4.6);
    expect(
      plan.chatVramGb({
        fastModel: { device: "gpu", needGb: 4 },
        bestModel: { device: "gpu", needGb: 9.2 },
        voice: { device: "cpu", needGb: 1.6 },
      }),
    ).toBe(9.2);
  });

  it("large-v3 says why it is not offered when the chat models leave under 8 GB", () => {
    const probe = probeOf(32, 24);
    const lines = weights
      .voiceInstallPlan("/friday", probe, { exists: () => false, llmResidentVramGb: 20.4 })
      .lines.join("\n");
    expect(lines).toMatch(/large-v3 needs 8 GB of video memory, this GPU has 3\.6 GB for speech/);
  });

  it("the budget wiring is live: main passes the chat memory and budgetFor reads it", () => {
    const main = readFileSync(path.join(root, "electron/main.cjs"), "utf8");
    expect(main).toMatch(/chatVramGbFor\(facts\)/);
    expect(main).toMatch(
      /budgetForProbe\(probe, llmResidentVramGb > 0 \? \{ llmResidentVramGb \} : \{\}\)/,
    );
    const src = readFileSync(path.join(root, "electron/voice-weights.cjs"), "utf8");
    expect(src).toMatch(/options\.llmResidentVramGb/);
    expect(src).toMatch(/deps\.llmResidentVramGb/);
  });
});
