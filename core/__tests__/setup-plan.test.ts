/**
 * The setup plan (electron/setup-plan.cjs): one plan for this PC from measured facts. Pure, with injected facts, an
 * injected pinned llama.cpp release and a fake disk for the voice plan: no hardware, no network, no real disk.
 */
import { describe, expect, it, afterAll } from "vitest";
import { createRequire } from "node:module";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { seedResolved } from "./helpers/resolved-fixture";

const resolvedFixture = seedResolved();
afterAll(() => resolvedFixture.restore());

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const plan = require_(path.join(root, "electron/setup-plan.cjs"));
const tiersFile = JSON.parse(readFileSync(path.join(root, "config/chat-tiers.json"), "utf8"));

const PIN = {
  kind: "pinned",
  version: "12230",
  tag: "b12230",
  assets: [
    {
      name: "llama-b12230-bin-win-cpu-x64.zip",
      url: "https://example.invalid/llama-b12230-bin-win-cpu-x64.zip",
      bytes: 24898046,
      sha256: "a".repeat(64),
    },
  ],
};
const VOICE = {
  root: path.join(root, "testing", "setup-plan-fake-root"),
  exists: () => false,
  statfs: () => ({ bavail: 500 * 1024 ** 2, bsize: 1024 }),
};
const deps = (extra = {}) => ({ llamaPin: PIN, ...VOICE, ...extra });

type Facts = Record<string, any>;
/** A PC with no graphics card, 16 GB of RAM, online, healthy. */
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
  cpu: { avx2: true, avx512: false, logicalCores: 8, physicalCores: 4 },
  vulkan: false,
  cuda: { driverCuda: null, cublas12: null, cudnn9: null, runtimeFilesFound: null },
  network: { online: true, metered: false },
  power: { batteryPresent: false, onAc: true },
  health: { level: "ok", reasons: [] },
  ...extra,
});
const nvidia = (vramGb: number, freeGb: number, extra: Facts = {}): Facts =>
  base({
    vramGb,
    vramFreeGb: freeGb,
    gpuVendor: "nvidia",
    gpuName: "Test NVIDIA card",
    gpus: [
      {
        vendor: "nvidia",
        name: "Test NVIDIA card",
        vramGb,
        vramCapped: false,
        driver: "576.80",
        integrated: false,
        computeCap: 7.5,
      },
    ],
    cudaReady: true,
    driverVersion: "576.80",
    vulkan: true,
    cuda: { driverCuda: "12.6", cublas12: false, cudnn9: false, runtimeFilesFound: false },
    ...extra,
  });
const noGpu = (ramGb: number, ramFreeGb: number, extra: Facts = {}) =>
  base({ ramGb, ramFreeGb, ...extra });

describe("setup plan: chat model by memory", () => {
  it("below the 8 GB floor (no GPU, 2 to 7 GB of RAM) there is no chat plan: the one below-floor notice, nothing to pull", () => {
    for (const ram of [7, 6, 5, 4, 3, 2]) {
      const none = plan.buildSetupPlan(noGpu(ram, ram - 1), deps());
      expect(none.chat.tag, `ram ${ram}`).toBeNull();
      expect(none.chat.action, `ram ${ram}`).toBe("none");
      expect(none.chat.reason, `ram ${ram}`).toMatch(
        new RegExp(`${ram} GB of RAM, the floor is 8 GB.*Setup stops here`),
      );
    }
  });

  it("no GPU, 8 GB (7.7 reported): fast 0.8b and best the 4-bit 2b on the CPU, planned and pulled like any other PC", () => {
    const p = plan.buildSetupPlan(noGpu(7.7, 5), deps());
    expect(p.supported).toBe(true);
    expect(p.chat.tier).toBe("cpu-ram-8");
    expect(p.chat.tag).toBe("qwen3.5:2b-q4_K_M");
    expect(p.chat.fastModel.tag).toBe("qwen3.5:0.8b");
    expect(p.chat.device).toBe("cpu");
    expect(p.chat.action).toBe("pull");
    expect(p.chat.needs.memoryGb).toBeLessThanOrEqual(p.chat.memory.usableGb);
    expect(p.llama.install.backend).toBe("cpu");
  });

  it("no GPU, 16 GB (15.8 reported): Gemma 4 E2B speaks and E4B writes on the CPU, the CPU llama.cpp zip, no GPU packages; the speed gate falls back to the 4b", () => {
    const p = plan.buildSetupPlan(noGpu(16, 12), deps());
    expect(p.chat.tag).toBe("gemma4:e4b-it-qat");
    expect(p.chat.tier).toBe("cpu-ram-16");
    expect(p.chat.fastModel.tag).toBe("gemma4:e2b-it-qat");
    expect(p.chat.speedGate).toMatchObject({ minTokPerS: 5, fallbackBest: "qwen3.5:4b" });
    expect(p.chat.device).toBe("cpu");
    expect(p.chat.action).toBe("pull");
    expect(p.llama.install.backend).toBe("cpu");
    expect(p.llama.install.source).toBe("pinned");
    expect(p.packages.cudaLibs.action).toBe("skip");
    expect(p.packages.ort.variant).toBe("cpu");
    expect(p.supported).toBe(true);
    expect(plan.chatModelFor(noGpu(15.8, 12)).tag).toBe("gemma4:e4b-it-qat");
    // a quick processor could run the 9b at 6 tokens a second: E4B writes twice as fast, so the 9b is used only when installed
    const quick = plan.chatModelFor(noGpu(16, 12, { cpuClass: "high" }));
    expect([quick.tag, quick.chatOrder[0]]).toEqual(["gemma4:e4b-it-qat", "gemma4:e4b-it-qat"]);
    expect(quick.hardOrder).toContain("qwen3.5:9b");
  });

  it("the plan carries the floor: a PC below Windows 11 or 8 GB is unsupported with the one notice, and a 7.7 GB, 15.8 GB or 128 GB PC is supported", () => {
    const ok = plan.buildSetupPlan(noGpu(16, 12), deps());
    expect(ok.supported).toBe(true);
    expect(ok.floor.reasons).toEqual([]);
    expect(ok.notices.map((n: { id: string }) => n.id)).not.toContain("below-floor");
    for (const ram of [4, 6, 7.3, 7.7, 8, 12, 15.8]) {
      const p = plan.buildSetupPlan(noGpu(ram, ram - 2), deps());
      expect(p.supported, `ram ${ram}`).toBe(ram >= 7.7);
    }
    const low = plan.buildSetupPlan(noGpu(6, 4), deps());
    expect(low.floor.reasons).toEqual([{ kind: "ram", measured: 6, floor: 8 }]);
    expect(low.notices.find((n: { id: string }) => n.id === "below-floor").reason).toBe(
      low.floor.text,
    );
    expect(low.floor.text).toMatch(/6 GB of RAM, the floor is 8 GB.*Setup stops here/);
    const w10 = plan.buildSetupPlan(noGpu(16, 12, { os: { build: 19045 } }), deps());
    expect(w10.supported).toBe(false);
    expect(w10.floor.text).toMatch(/Windows build 19045.*Windows 11 \(build 22000/);
    expect(plan.buildSetupPlan(noGpu(16, 12, { os: { build: 22000 } }), deps()).supported).toBe(
      true,
    );
    expect(plan.buildSetupPlan(noGpu(128, 100), deps()).supported).toBe(true);
  });

  it("a browser open at Doctor time never flips the planned model on any PC", () => {
    for (const total of [16, 32]) {
      const idle = plan.chatModelFor(noGpu(total, total - 1));
      const busy = plan.chatModelFor(noGpu(total, 0.5));
      expect(busy.tag).toBe(idle.tag);
      expect(busy.numCtx).toBe(idle.numCtx);
    }
    // An installed model that fits the total stays in use even when little is free right now.
    const p = plan.buildSetupPlan(noGpu(16, 1.5), deps({ installedModels: ["qwen3.5:9b"] }));
    expect(p.chat.action).toBe("keep");
    expect(p.chat.use).toBe("qwen3.5:9b");
  });

  it("no GPU, 16 GB: E2B and E4B on the CPU; bigger RAM climbs the CPU tiers, each fitting its memory", () => {
    const pick = plan.chatModelFor(noGpu(16, 12));
    expect(pick.tag).toBe("gemma4:e4b-it-qat");
    expect(pick.fastModel.tag).toBe("gemma4:e2b-it-qat");
    expect(pick.device).toBe("cpu");
    expect(plan.chatModelFor(noGpu(7, 5)).tag).toBeNull();
    expect(plan.chatModelFor(noGpu(8, 6)).tag).toBe("qwen3.5:2b-q4_K_M");
    expect(plan.chatModelFor(noGpu(12, 10)).tag).toBe("qwen3.5:4b");
    expect(plan.chatModelFor(noGpu(24, 20)).tag).toBe("gemma4:e4b-it-qat");
    expect(plan.chatModelFor(noGpu(32, 28)).tag).toBe("gemma4:26b-a4b-it-qat");
    expect(plan.chatModelFor(noGpu(48, 44)).tag).toBe("qwen3.6:35b-a3b");
    const big = plan.chatModelFor(noGpu(64, 50));
    expect(big.tag).toBe("qwen3.6:35b-a3b-q8_0");
    expect(big.needs.downloadGb).toBe(39);
    expect(big.upgrade).toBeNull();
    expect(big.estimated).toBe(true);
    for (const ram of [8, 12, 16, 24, 32, 48, 64]) {
      const p = plan.chatModelFor(noGpu(ram, ram - 2));
      expect(p.needs.memoryGb).toBeLessThanOrEqual(p.memory.usableGb);
    }
  });

  it("a 4 GB card is served: the 4-bit qwen3.5:2b runs on the GPU when there is almost no RAM beside it, the CUDA build is chosen by the TOTAL 4 GB, never a spill", () => {
    const f = nvidia(4, 3.4, { ramGb: 3, ramFreeGb: 1.5 });
    // The tier table is judged by total memory alone (chatModelFor); a whole plan below the 8 GB floor is stopped.
    const p = plan.chatModelFor(f);
    expect(p.tag).toBe("qwen3.5:2b-q4_K_M");
    expect(p.voiceBrain.tag).toBe("qwen3.5:2b-q4_K_M");
    expect(p.tier).toBe("gpu-4");
    expect(p.device).toBe("gpu");
    expect(p.backend).toBe("cuda");
    expect(p.needs.memoryGb).toBeLessThanOrEqual(p.memory.usableGb);
    const stopped = plan.buildSetupPlan(f, deps());
    expect(stopped.supported).toBe(false);
    expect(stopped.chat.tag).toBeNull();
    // At the floor the same card builds the CUDA llama.cpp.
    const atFloor = plan.buildSetupPlan(nvidia(4, 3.4, { ramGb: 16, ramFreeGb: 12 }), deps());
    expect(atFloor.llama.install.backend).toBe("cuda");
    expect(atFloor.llama.skipped.map((s: { backend: string }) => s.backend)).not.toContain("cuda");
    // The same card with little free video memory keeps the tier and only warns.
    const busy = nvidia(4, 1.2, { ramGb: 3, ramFreeGb: 1.5 });
    expect(plan.chatModelFor(busy).tag).toBe("qwen3.5:2b-q4_K_M");
    expect(plan.chatModelFor(busy).warn).toMatch(/free right now/);
    // The same card in a PC with RAM carries a bigger model together with it (the split is a plan, not an offer).
    const roomy = plan.chatModelFor(nvidia(4, 3.4));
    expect(roomy.tier).toBe("gpu-4");
    expect(roomy.upgrade).toBeNull();
  });

  it("the owner's PC (6 GB card, 15.8 GB RAM with 5.8 free, CUDA 12 driver, cuDNN files): qwen3.5:9b split over the card and RAM, the older installed model stays on disk", () => {
    const f = nvidia(6, 5.2, {
      ramGb: 15.8,
      ramFreeGb: 5.8,
      cuda: { driverCuda: "12.6", cublas12: true, cudnn9: true, runtimeFilesFound: true },
    });
    const p = plan.buildSetupPlan(f, deps({ installedModels: ["qwen3:4b"] }));
    expect(p.chat.tag).toBe("qwen3.5:9b");
    expect(p.chat.device).toBe("hybrid");
    // qwen3:4b is installed and works, but the better model that fits is pulled (no offer); the old one is never deleted.
    expect(p.chat.action).toBe("pull");
    expect(p.chat.use).toBe("qwen3.5:9b");
    expect(p.chat.installed).toBe("qwen3:4b");
    expect(p.chat.offer).toBeUndefined();
    expect(p.downloadBytes).toBeGreaterThanOrEqual(0);
    expect(p.llama.install.backend).toBe("cuda");
    expect(p.llama.install.source).toBe("release-api");
    expect(p.llama.install.digest).toBe("release-api-sha256");
    expect(p.llama.fallbacks).toEqual(["vulkan", "cpu-pinned"]);
    expect(p.packages.cudaLibs.action).toBe("present");
    expect(p.packages.ort.variant).toBe("gpu");
    // The CUDA libraries are on this PC, so the GPU build of ONNX Runtime is the one installed now.
    expect(p.packages.ort.installNow).toBe("gpu");
    expect(p.offered.map((o: { id: string }) => o.id)).not.toContain("onnxruntime-gpu");
  });

  it("a 10 GB and a 12 GB card: gemma4 12b (the build trained for 4 bits) whole; a 24 GB card with little RAM: qwen3.8:27b-q4_K_M whole, with 16 GB of RAM the same 27b (qwen3.8 outranks the 35b mixture of experts)", () => {
    expect(plan.chatModelFor(nvidia(10, 9)).tag).toBe("gemma4:12b-it-qat");
    expect(plan.chatModelFor(nvidia(12, 11)).tag).toBe("gemma4:12b-it-qat");
    expect(plan.chatModelFor(nvidia(24, 23.2, { ramGb: 8, ramFreeGb: 6 })).tag).toBe(
      "qwen3.8:27b-q4_K_M",
    );
    expect(plan.chatModelFor(nvidia(24, 23.2)).tag).toBe("qwen3.8:27b-q4_K_M");
  });

  it("an 8 GB card: the 9b whole (the projector stays in RAM), never the 12b split at half its speed; 16 GB card: gemma4 12b whole with room for the ear, whatever is free right now", () => {
    const small = { ramGb: 3, ramFreeGb: 2 };
    const whole = plan.chatModelFor(nvidia(8, 7.9, small));
    expect(whole.tag).toBe("qwen3.5:9b");
    expect(whole.placement).toMatchObject({ kind: "gpu", projectorOn: "cpu" });
    expect(plan.chatModelFor(nvidia(8, 6.5, small)).tag).toBe("qwen3.5:9b");
    expect(whole.upgrade).toBeNull();
    expect(plan.chatModelFor(nvidia(8, 7.9))).toMatchObject({ tag: "qwen3.5:9b", device: "gpu" });
    expect(plan.chatModelFor(nvidia(8, 7.9, { cpuClass: "high" }))).toMatchObject({
      tag: "qwen3.5:9b",
      device: "gpu",
    });
    expect(plan.chatModelFor(nvidia(10, 9.9)).tag).toBe("gemma4:12b-it-qat");
    const sixteen = plan.chatModelFor(nvidia(16, 15));
    expect(sixteen.tag).toBe("gemma4:12b-it-qat");
    expect(sixteen.voiceBrain).toMatchObject({ tag: "gemma4:12b-it-qat", device: "gpu" });
  });

  it("weights plus 20 percent must fit the total: the 48 GB card takes the 30 GB 8-bit 27b, a 32 GB card the 4-bit build", () => {
    expect(plan.chatModelFor(nvidia(48, 47.9)).tag).toBe("qwen3.8:27b-q8_0");
    expect(plan.chatModelFor(nvidia(48, 46.5)).tag).toBe("qwen3.8:27b-q8_0");
    expect(plan.chatModelFor(nvidia(32, 31)).tag).toBe("qwen3.8:27b-q4_K_M");
  });

  it("a card nearly full of other work keeps its tier (the total counts) and warns about the free memory", () => {
    const pick = plan.chatModelFor(nvidia(12, 5));
    expect(pick.tag).toBe("gemma4:12b-it-qat");
    expect(pick.warn).toMatch(/close other apps/);
    expect(pick.memory.freeUsableGb).toBe(3.8);
  });

  it("alternatives that fit are listed, one that only fits as a mixture-of-experts split is marked", () => {
    const pick = plan.chatModelFor(nvidia(24, 23.2));
    expect(pick.alternatives.map((a: { tag: string }) => a.tag)).toContain("gemma4:26b-a4b-it-qat");
    const small = plan.chatModelFor(nvidia(10, 9));
    expect(small.alternatives.map((a: { tag: string }) => a.tag)).toContain("mimo-v2.6:9b");
    // an alternative is data of the plan: the Doctor reads it as a decision, setup never prints it as an offer
    const plain = plan.buildSetupPlan(nvidia(10, 9), deps());
    expect(plain.decisions.map((d: { id: string }) => d.id)).toContain("mimo-v2.6:9b");
    expect(plain.offered.map((o: { id: string }) => o.id)).not.toContain("mimo-v2.6:9b");
  });

  it("a dedicated AMD card (Vulkan only) gets the Vulkan llama.cpp build and a video-memory-sized Ollama model", () => {
    const f = base({
      vramGb: 8,
      gpuVendor: "amd",
      gpuName: "Test AMD card",
      gpus: [
        {
          vendor: "amd",
          name: "Test AMD card",
          vramGb: 8,
          vramCapped: false,
          driver: "24.1",
          integrated: false,
          computeCap: null,
        },
      ],
      vulkan: true,
    });
    const p = plan.buildSetupPlan(f, deps());
    // Decision D-8: a dedicated AMD card is served by Vulkan first (ROCm is an optional step); Ollama chat stays on Vulkan.
    expect(p.llama.install.backend).toBe("vulkan");
    expect(p.llama.chain).toEqual(["vulkan", "cpu"]);
    expect(p.llama.fallbacks).toEqual(["cpu-pinned"]);
    expect(p.chat.device).toBe("gpu");
    expect(p.chat.backend).toBe("vulkan");
    expect(p.chat.estimated).toBe(true);
    // the 9b whole on the card through Vulkan (6.5 GB usable), the projector in RAM
    expect(p.chat.tag).toBe("qwen3.5:9b");
    expect(p.chat.fastModel.tag).toBe("gemma4:e4b-it-qat");
    expect(p.chat.reason).toMatch(/Vulkan, speed is estimated/);
    expect(p.packages.cudaLibs.action).toBe("skip");
    expect(p.packages.ort.variant).toBe("directml");
    expect(p.packages.ort.installNow).toBe("cpu");
  });

  it("an integrated graphics part counts as no GPU: CPU zip, CPU model, no Vulkan build", () => {
    const f = base({
      gpuVendor: "intel",
      gpus: [
        {
          vendor: "intel",
          name: "Test integrated part",
          vramGb: 0.5,
          vramCapped: false,
          driver: "31.0",
          integrated: true,
          computeCap: null,
        },
      ],
      vulkan: true,
    });
    const p = plan.buildSetupPlan(f, deps());
    expect(p.llama.install.backend).toBe("cpu");
    expect(p.llama.chain).toEqual(["cpu"]);
    expect(p.chat.device).toBe("cpu");
    expect(p.pc.integratedOnly).toBe(true);
    expect(p.packages.ort.variant).toBe("cpu");
  });

  it("a driver below what Ollama needs keeps chat on the CPU but may still plan the CUDA llama.cpp build", () => {
    const f = nvidia(12, 11);
    f["gpus"][0].driver = "540.10";
    const p = plan.buildSetupPlan(f, deps());
    expect(p.chat.device).toBe("cpu");
    expect(p.chat.reason).toMatch(/older than 550/);
    expect(p.llama.install.backend).toBe("cuda");
  });

  it("an NVIDIA driver without CUDA 12: no CUDA build, no CUDA libraries, no GPU chat", () => {
    const f = nvidia(12, 11, { cudaReady: false, cuda: { driverCuda: "11.8" } });
    const p = plan.buildSetupPlan(f, deps());
    expect(p.llama.install.backend).toBe("vulkan");
    expect(p.packages.cudaLibs.action).toBe("skip");
    expect(p.chat.device).toBe("cpu");
  });

  it("an unknown memory reading is planned as the 8 GB floor (never a smaller PC) and says so", () => {
    const pick = plan.chatModelFor(base({ ramGb: null, ramFreeGb: null }));
    expect(pick.tag).toBe("qwen3.5:2b-q4_K_M");
    expect(pick.tier).toBe("cpu-ram-8");
    expect(pick.notes.join(" ")).toMatch(/not measured, so it is planned as the 8 GB floor/);
  });
});

describe("setup plan: an x64 app emulated on an ARM64 PC", () => {
  const emulated = (extra: Facts = {}) =>
    noGpu(16, 12, { arch: "x64-emulated-on-arm64", ...extra });
  it("prefers the native arm64 llama.cpp build when one is pinned", () => {
    const arm = {
      ...PIN,
      assets: [
        ...PIN.assets,
        {
          name: "llama-b12230-bin-win-cpu-arm64.zip",
          url: "https://example.invalid/llama-b12230-bin-win-cpu-arm64.zip",
          bytes: 21000000,
          sha256: "b".repeat(64),
        },
      ],
    };
    const p = plan.buildSetupPlan(emulated(), deps({ llamaPin: arm }));
    expect(p.llama.install).toMatchObject({
      backend: "cpu",
      variant: "cpu-arm64",
      asset: "llama-b12230-bin-win-cpu-arm64.zip",
    });
  });

  it("falls back to the x64 zip with a notice when no arm64 build is pinned", () => {
    const p = plan.buildSetupPlan(emulated(), deps());
    expect(p.llama.install.asset).toBe("llama-b12230-bin-win-cpu-x64.zip");
    expect(p.llama.skipped).toContainEqual({
      backend: "cpu",
      reason: "no native ARM64 llama.cpp build is pinned: the x64 build runs by x64 emulation",
    });
  });

  it("keeps the ARM64 chat cap (the work of a 2b without a native build) and drops the x64 GPU builds", () => {
    const p = plan.buildSetupPlan(emulated(), deps());
    // a 16 GB PC would take E4B; the emulation cap leaves E2B
    expect(p.chat.bestModel.tag).toBe("gemma4:e2b-it-qat");
    expect(p.chat.notes.join(" ")).toMatch(/x64 emulation, slow/);
    expect(p.llama.chain).not.toContain("cuda");
  });
});

describe("setup plan: installed models, disk, line", () => {
  const owner = () =>
    nvidia(6, 5.2, {
      ramGb: 15.8,
      ramFreeGb: 5.8,
      cuda: { driverCuda: "12.6", cublas12: true, cudnn9: true, runtimeFilesFound: true },
    });

  it("an installed model at least as good as the tier choice is kept and nothing is pulled", () => {
    const p = plan.buildSetupPlan(nvidia(10, 9.9), deps({ installedModels: ["gemma4:12b"] }));
    expect(p.chat.action).toBe("keep");
    expect(p.chat.use).toBe("gemma4:12b");
    // A smaller installed model than the pick is not offered the upgrade: the better model that fits is pulled, and
    // the installed one stays on disk (never deleted).
    const up = plan.buildSetupPlan(nvidia(12, 11), deps({ installedModels: ["qwen3.5:9b"] }));
    expect(up.chat.action).toBe("pull");
    expect(up.chat.use).toBe("gemma4:12b-it-qat");
    expect(up.chat.installed).toBe("qwen3.5:9b");
    expect(up.chat.reason).not.toMatch(/offer/i);
    const stageOf = (name: string) =>
      (p.download.byStage as { stage: string; bytes: number }[]).find((s) => s.stage === name);
    expect(stageOf("chat")?.bytes).toBe(0);
    // the training kit is a default row of its own (scripts/setup-training.cjs decides what it builds); the voice stage
    // is its own number (the speech models of this card), so what is left is the runtimes alone: llama.cpp and the GPU libraries
    const voiceBytes = stageOf("voice")?.bytes ?? 0;
    expect(voiceBytes).toBeLessThan(6.5 * 1024 ** 3);
    expect(p.downloadBytes - (stageOf("training")?.bytes ?? 0) - voiceBytes).toBeLessThan(
      0.5 * 1024 ** 3 + 2.5 * 1024 ** 3,
    );
    expect(p.chat.reason).toMatch(/kept/);
  });

  it("the unversioned alias resolves to its real tag", () => {
    const p = plan.buildSetupPlan(
      nvidia(10, 9.9, { ramGb: 16, ramFreeGb: 12 }),
      deps({ installedModels: ["qwen3.5:latest"] }),
    );
    expect(p.chat.action).toBe("pull");
    expect(p.chat.installed).toBe("qwen3.5:latest");
    // a PC whose pick is that very model keeps the alias
    const same = plan.buildSetupPlan(noGpu(16, 12), deps({ installedModels: ["qwen3.5:latest"] }));
    expect(same.chat.action).toBe("keep");
    expect(same.chat.use).toBe("qwen3.5:latest");
  });

  it("an installed model that does not fit this PC is not used", () => {
    const p = plan.buildSetupPlan(
      owner(),
      deps({ installedModels: [{ name: "qwen3:32b", size: 20 * 1024 ** 3 }] }),
    );
    expect(p.chat.action).toBe("pull");
    expect(p.chat.use).toBe("qwen3.5:9b");
  });

  it("embedding models and unknown tags are ignored", () => {
    const p = plan.buildSetupPlan(
      owner(),
      deps({ installedModels: ["nomic-embed-text:latest", "something:7b", ""] }),
    );
    expect(p.chat.action).toBe("pull");
  });

  it("a far weaker installed model does not stop the pull", () => {
    const p = plan.buildSetupPlan(nvidia(24, 23.2), deps({ installedModels: ["llama3.2:3b"] }));
    expect(p.chat.action).toBe("pull");
    expect(p.chat.installed).toBe("llama3.2:3b");
  });

  it("a low disk picks a smaller model or none, and never more than the drive can take", () => {
    const f = noGpu(16, 12, { diskFreeGb: 3 });
    const pick = plan.chatModelFor(f);
    if (pick.tag) expect(pick.needs.diskGb).toBeLessThanOrEqual(3 - 1);
    const none = plan.chatModelFor(noGpu(16, 12, { diskFreeGb: 1.5 }));
    expect(none.tag).toBeNull();
    expect(none.reason).toMatch(/disk space/);
    const p = plan.buildSetupPlan(f, deps());
    expect(p.chat.needs === null || p.chat.needs.diskGb <= 2).toBe(true);
  });

  it("a metered line defers the big pulls and keeps the small pinned zip", () => {
    const f = owner();
    f["network"] = { online: true, metered: true };
    f["cuda"] = { driverCuda: "12.6", cublas12: false, cudnn9: false, runtimeFilesFound: false };
    const p = plan.buildSetupPlan(f, deps());
    expect(p.llama.install.backend).toBe("cpu");
    expect(p.llama.install.source).toBe("pinned");
    expect(p.llama.offered.backend).toBe("cuda");
    expect(p.packages.cudaLibs.action).toBe("defer");
    expect(p.packages.cudaLibs.deferReason).toMatch(/metered/);
    expect(p.chat.action).toBe("defer");
    expect(p.deferredBytes).toBeGreaterThan(1.2 * 1024 ** 3);
  });

  it("battery or a critical load defers big downloads too", () => {
    const onBattery = owner();
    onBattery["power"] = { batteryPresent: true, onAc: false };
    expect(plan.waitReason(onBattery, 600 * 1024 ** 2)).toMatch(/battery/);
    expect(plan.waitReason(onBattery, 10 * 1024 ** 2)).toBe("");
    const critical = owner();
    critical["health"] = { level: "critical", reasons: [] };
    expect(plan.waitReason(critical, 600 * 1024 ** 2)).toMatch(/load/);
  });

  it("offline: what is installed is used, nothing is downloaded, the rest waits", () => {
    const f = owner();
    f["network"] = { online: false };
    const p = plan.buildSetupPlan(
      f,
      deps({ installedModels: ["qwen3:4b"], installed: { llama: true } }),
    );
    expect(p.chat.use).toBe("qwen3:4b");
    expect(["keep", "offer-upgrade"]).toContain(p.chat.action);
    expect(p.llama.action).toBe("present");
    expect(p.downloadBytes).toBe(0);
    const bare = plan.buildSetupPlan(f, deps());
    expect(bare.chat.action).toBe("defer");
    expect(bare.llama.action).toBe("defer");
    expect(bare.downloadBytes).toBe(0);
    expect(bare.deferredBytes).toBeGreaterThan(0);
  });

  it("a GPU build is never planned when the disk cannot hold it", () => {
    const p = plan.buildSetupPlan(owner(), deps());
    expect(p.llama.install.backend).toBe("cuda");
    const tight = nvidia(6, 5.2, { diskFreeGb: 1.5 });
    const q = plan.buildSetupPlan(tight, deps());
    expect(q.llama.install.backend).toBe("cpu");
    expect(q.llama.skipped.some((s: { reason: string }) => /disk/.test(s.reason))).toBe(true);
  });
});

describe("setup plan: llama.cpp default and the real pin", () => {
  it("the default is the pinned CPU zip with its SHA-256; a PC with no GPU never gets a GPU build", () => {
    for (const f of [noGpu(16, 9), noGpu(16, 12), base({ vulkan: true })]) {
      const p = plan.buildSetupPlan(f, deps());
      expect(p.llama.install.backend).toBe("cpu");
      expect(p.llama.install.sha256).toBe("a".repeat(64));
      expect(p.llama.install.digest).toBe("pinned-sha256");
      expect(p.llama.fallbacks).toBeUndefined();
    }
  });

  it("reads the llama.cpp release the resolver last stored (config/local-runners.json keeps no tag) when none is injected", () => {
    const stored = JSON.parse(
      readFileSync(path.join(resolvedFixture.root, "cache", "resolved.json"), "utf8"),
    );
    stored.entries["llamacpp"] = {
      resolvedAt: "2026-12-04T00:00:00.000Z",
      runId: "fixture",
      etag: null,
      lastModified: null,
      result: {
        id: "llamacpp",
        ok: true,
        version: "12774",
        tag: "b12774",
        url: "https://github.com/ggml-org/llama.cpp/releases/download/b12774/llama-b12774-bin-win-cpu-x64.zip",
        sha256: "a".repeat(64),
        digestSource: "official",
        size: 25_288_075,
        assetName: "llama-b12774-bin-win-cpu-x64.zip",
        source: "github-releases",
      },
    };
    writeFileSync(
      path.join(resolvedFixture.root, "cache", "resolved.json"),
      JSON.stringify(stored),
    );
    const p = plan.buildSetupPlan(noGpu(16, 12), {});
    expect(p.llama.install.asset).toMatch(/^llama-b\d+-bin-win-cpu-x64\.zip$/);
    expect(p.llama.install.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(p.llama.bytes).toBeGreaterThan(1_000_000);
  });

  it("with no pin the CPU step reads its digest from the release API instead", () => {
    const p = plan.buildSetupPlan(noGpu(16, 12), deps({ llamaPin: null }));
    expect(p.llama.install.source).toBe("release-api");
  });
});

describe("setup plan: voice, output, never throws", () => {
  it("carries the voice plan's decision in the same object", () => {
    const p = plan.buildSetupPlan(noGpu(16, 12), deps());
    expect(p.voice.planned).toBe(true);
    expect(p.voice.install).toContain("supertonic-3");
    expect(p.voice.sttDevice).toBe("cpu");
    expect(p.voice.lines.length).toBeGreaterThan(0);
    expect(p.downloadBytes).toBeGreaterThan(p.voice.downloadBytes);
  });

  it("says why when no FRIDAY folder was given", () => {
    const p = plan.buildSetupPlan(noGpu(16, 12), { llamaPin: PIN });
    expect(p.voice.planned).toBe(false);
    expect(p.voice.reason).toMatch(/no FRIDAY folder/);
  });

  it("a voice plan that throws never throws the setup plan", () => {
    const p = plan.buildSetupPlan(
      noGpu(16, 12),
      deps({
        voiceWeights: {
          voiceInstallPlan: () => {
            throw new Error("boom");
          },
        },
      }),
    );
    expect(p.voice.planned).toBe(false);
    expect(p.voice.reason).toMatch(/boom/);
  });

  it("describePlan prints the 'this PC' block in the [FRIDAY] INFO style", () => {
    const f = nvidia(6, 5.2, {
      ramGb: 15.8,
      ramFreeGb: 5.8,
      cuda: { driverCuda: "12.6", cublas12: true, cudnn9: true, runtimeFilesFound: true },
    });
    const lines: string[] = plan.describePlan(plan.buildSetupPlan(f, deps()));
    expect(lines.every((l) => l.startsWith("[FRIDAY] INFO     "))).toBe(true);
    const joined = lines.join("\n");
    // TOTAL memory only: the plan never prints a free RAM or free video memory figure
    expect(joined).toMatch(/this PC: 15\.8 GB RAM in total, /);
    expect(joined).toMatch(/6 GB video memory in total, compute 7\.5/);
    expect(joined).not.toMatch(/GB free\)|5\.8 GB free|5\.2 GB free|free memory is low/);
    // the two chat models with the tier that chose them: the fast one (the voice brain) whole on the card, the best (the 9b) split over the card and RAM
    expect(joined).toMatch(
      /chat models \(tier gpu-6: graphics card with 6 GB of video memory\): fast gemma4:e4b-it-qat \(6\.1 GB, on the GPU\), best qwen3\.5:9b \(6\.6 GB, split over the GPU and RAM\)/,
    );
    // what was not chosen is a decision (data): it is never printed, and it is in the plan's decisions
    expect(joined).not.toMatch(/chat upgrade offer|offered|skipped|optional/i);
    expect(JSON.stringify(plan.toJSON(plan.buildSetupPlan(f, deps())).decisions)).toContain(
      "gemma4:12b",
    );
    expect(joined).not.toMatch(/voice twin/);
    // the voice on the same card: the speech models are planned by the card's total video memory, never by what the chat holds
    expect(joined).toMatch(/voice: profile balanced, small int8 on the CPU/);
    expect(joined).toMatch(/CUDA 12: driver yes, cuBLAS\/cuDNN files found/);
    expect(joined).toMatch(/llama\.cpp: install cuda/);
    expect(joined).toMatch(/chat model: pull qwen3\.5:9b/);
    expect(joined).toMatch(/ONNX Runtime: install gpu - the CUDA libraries are on this PC/);
    expect(joined).toMatch(/chat context: \d+k tokens/);
    expect(joined).toMatch(/download now:/);
  });

  it("describePlan prints nothing about what a PC without a GPU does not get; its decisions carry the one text", () => {
    const built = plan.buildSetupPlan(noGpu(16, 12), deps());
    const joined = plan.describePlan(built).join("\n");
    expect(joined).toMatch(/graphics: no GPU found/);
    // D-7: every GPU item of a CPU-only PC is a decision with the one exact text, and in no printed line
    const decisions = plan.toJSON(built).decisions as { id: string; reason: string }[];
    for (const id of ["cuda-libs", "llama.cpp:cuda", "llama.cpp:vulkan", "onnxruntime-gpu"])
      expect(decisions).toContainEqual(expect.objectContaining({ id, reason: "no GPU available" }));
    expect(joined).not.toMatch(
      /skipp?ed|optional|offered|on demand|left out|turned off|unsupported|not in this PC|no GPU available/i,
    );
    expect(joined).not.toMatch(/CUDA libraries|ONNX Runtime: skip/);
  });

  it("toJSON is plain data: the required set, skipped and offered rows", () => {
    const f = nvidia(6, 5.2, {
      cuda: { driverCuda: "12.6", cublas12: true, cudnn9: true, runtimeFilesFound: true },
    });
    const json = plan.toJSON(plan.buildSetupPlan(f, deps()));
    expect(JSON.parse(JSON.stringify(json))).toEqual(json);
    // prefetch-models.cjs pulls these two chat models: the one that speaks and writes, and the best one
    expect(json.fastModel).toMatchObject({ tag: "gemma4:e4b-it-qat", device: "gpu" });
    expect(json.bestModel).toMatchObject({ tag: "qwen3.5:9b", device: "hybrid" });
    expect(json).not.toHaveProperty("voiceTwin");
    const ids = json.required.map((r: { id: string }) => r.id);
    expect(ids).toEqual(
      expect.arrayContaining(["llama.cpp", "qwen3.5:9b", "cuda-libs", "onnxruntime"]),
    );
    const none = plan.toJSON(plan.buildSetupPlan(noGpu(16, 12), deps()));
    expect(none.required.map((r: { id: string }) => r.id)).not.toContain("cuda-libs");
    expect(none.skipped.some((s: { id: string }) => s.id === "cuda-libs")).toBe(true);
  });

  it("garbage facts never throw", () => {
    for (const f of [null, undefined, "x", 7, [], {}, { gpus: "no", network: 3, ramGb: "lots" }]) {
      expect(() => plan.describePlan(plan.buildSetupPlan(f, deps()))).not.toThrow();
      expect(() => plan.toJSON(plan.buildSetupPlan(f, deps()))).not.toThrow();
    }
    const p = plan.buildSetupPlan(null, deps());
    expect(p.llama.install.backend).toBe("cpu");
  });

  it("Ollama settings are recorded, not forced", () => {
    const small = plan.buildSetupPlan(nvidia(6, 5.2), deps()).chat.settings;
    expect(small.forced).toBe(false);
    // the window is the plan's, one number for Ollama, llama.cpp and the kernel
    const planned = plan.buildSetupPlan(nvidia(6, 5.2), deps()).chat;
    expect(small.options.num_ctx).toBe(planned.numCtx);
    expect(small.keep_alive).toBe("30m");
    // one key-value cache rule: q8_0 on a tight card or above 16k, else f16; q8_0 only with flash attention explicit
    expect(small.env.OLLAMA_KV_CACHE_TYPE).toBe(planned.runtime.kvCache);
    expect(small.env.OLLAMA_FLASH_ATTENTION).toBe("1");
    expect(plan.buildSetupPlan(noGpu(16, 12), deps()).chat.settings.env).toMatchObject({
      OLLAMA_FLASH_ATTENTION: "1",
      OLLAMA_KV_CACHE_TYPE: "f16",
    });
    // Ollama accepts 0 or 1 for this variable: the word "automatic" is never written to it.
    expect(tiersFile.ollamaSettings.env.OLLAMA_FLASH_ATTENTION).toBeUndefined();
    expect(small.env.OLLAMA_MAX_LOADED_MODELS).toBe("1");
    const big = plan.buildSetupPlan(nvidia(24, 23.2), deps()).chat.settings;
    // A card above the small-card limit takes its tier's resident cap (the chat models it may hold together plus the
    // recall embedder), from the one table in config/chat-tiers.json; it is never left to Ollama's own default.
    const caps = tiersFile.ollamaSettings.residency.maxChatModels;
    expect(Object.values(caps).map((n) => String(Number(n) + 1))).toContain(
      big.env.OLLAMA_MAX_LOADED_MODELS,
    );
  });

  it("the plan itself carries think:false, so prefetch reads it from the plan and not only from the tiers file", () => {
    expect(tiersFile.ollamaSettings.think).toBe(false);
    expect(plan.buildSetupPlan(nvidia(6, 5.2), deps()).chat.settings.think).toBe(false);
    expect(plan.ollamaSettingsFor(null, {}).think).toBeUndefined();
  });
});

describe("setup plan: the tier table and the source", () => {
  const rows = (): any[] => tiersFile.tiers;

  it("covers every PC class the packet names, each with tag, size, context and capabilities", () => {
    expect(rows().map((r) => r.id)).toEqual([
      "cpu-ram-8",
      "cpu-ram-12",
      "cpu-ram-16",
      "cpu-ram-24",
      "cpu-ram-32",
      "cpu-ram-48",
      "cpu-ram-64",
      "gpu-4",
      "gpu-6",
      "gpu-8",
      "gpu-10",
      "gpu-12",
      "gpu-16",
      "gpu-24",
      "gpu-32",
      "gpu-48",
    ]);
    for (const r of rows()) {
      expect(String(r.tag)).toMatch(/^[a-z0-9.-]+:[A-Za-z0-9._-]+$/);
      expect(Number(r.downloadGb)).toBeGreaterThan(0);
      expect(Number(r.contextK)).toBeGreaterThan(0);
      expect((r.capabilities as string[]).length).toBeGreaterThan(0);
      expect(String(r.licence)).toBeTruthy();
      expect(String(r.unverified)).toMatch(/estimates/);
      expect(plan.qualityOf(String(r.tag), tiersFile)).not.toBeNull();
    }
  });

  it("never lists a superseded, community or Apple-oriented tag", () => {
    const tags = rows().flatMap((r) => [
      String(r.tag),
      ...((r.alternatives as Array<{ tag: string }>) || []).map((a) => a.tag),
    ]);
    for (const tag of tags) {
      expect(tag).not.toMatch(/-mtp-|-mlx|bonsai|mxfp8|nvfp4|^qwen3:|phi4|sarvam/i);
    }
    // a split over the card and RAM is a placement the planner takes when its estimated speed reaches the floor
    expect(tiersFile.rules.partialOffloadByDefault).toBeUndefined();
    expect(tiersFile.rules.speed.floorTokPerS).toEqual({ gpu: 8, hybrid: 8, cpu: 5 });
  });

  it("marks what was not read from the library page", () => {
    const text = JSON.stringify(tiersFile);
    expect(text).toMatch(/sizeUnverified/);
    // the gpt-oss licence was verified (Apache-2.0 on its Hugging Face card, 2026-12-06): no row carries the flag any more
    expect(text).not.toMatch(/licenceUnverified/);
    expect(rows().find((r) => r.id === "gpu-16")?.alternatives).toContainEqual(
      expect.objectContaining({ tag: "gpt-oss:20b", textOnly: true }),
    );
    expect(text).toMatch(/contextUnverified/);
  });

  it("the module never branches on a graphics card's name", () => {
    const source = readFileSync(path.join(root, "electron/setup-plan.cjs"), "utf8");
    expect(source).not.toMatch(
      /\b(rtx|gtx|geforce|radeon|quadro|titan|iris|arc\s?a\d|rx\s?\d{3,4})\b/i,
    );
    expect(source).not.toMatch(/\.name\s*(===|!==|==|!=|\.test|\.includes|\.match)/);
    expect(source).not.toMatch(/(?:name|gpuName)\)?\s*\.(?:test|includes|match|startsWith)\(/);
    expect(JSON.stringify(tiersFile)).not.toMatch(/\b(rtx|gtx|geforce|radeon)\b/i);
  });
});

describe("setup plan: a tight disk keeps the chat model, the voice extras yield", () => {
  const tight = (freeGb: number) => ({
    statfs: () => ({ bavail: Math.round(freeGb * 1024 ** 2), bsize: 1024 }),
  });

  it("8 GB free on a 12 GB card still plans a chat model of 1.3 GB or more", () => {
    const p = plan.buildSetupPlan(nvidia(12, 11, { diskFreeGb: 8 }), deps(tight(8)));
    expect(p.chat.tag).not.toBeNull();
    expect(p.chat.needs.downloadGb).toBeGreaterThanOrEqual(1.3);
    expect(["pull", "defer"]).toContain(p.chat.action);
  });

  it("with room for everything nothing yields: the chat model and the voice extras both stay", () => {
    const roomy = plan.buildSetupPlan(nvidia(12, 11), deps());
    expect(roomy.chat.tag).toBe("gemma4:12b-it-qat");
    expect(roomy.voice.optionalBytes).toBeGreaterThan(0);
    expect(
      roomy.voice.skipped.filter((s: { reason: string }) => /disk|space/i.test(s.reason)),
    ).toEqual([]);
  });
});
