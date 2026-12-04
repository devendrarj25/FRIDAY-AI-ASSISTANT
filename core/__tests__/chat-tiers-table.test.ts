/**
 * The ONE chat table (config/chat-tiers.json) and how electron/setup-plan.cjs follows it: tiers by TOTAL RAM and TOTAL
 * video memory, a `fast` and a `best` model per tier with their pins, the fit rule, the skip texts, the CPU speed gate.
 * Pure facts in, plan out: no hardware, no network, no real disk, no date.
 */
import { describe, expect, it, afterAll } from "vitest";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";
import { seedResolved } from "./helpers/resolved-fixture";

const resolvedFixture = seedResolved();
afterAll(() => resolvedFixture.restore());

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const plan = require_(path.join(root, "electron/setup-plan.cjs"));
const table = JSON.parse(readFileSync(path.join(root, "config/chat-tiers.json"), "utf8"));

type Facts = Record<string, any>;
type Tier = any;
const tiers: Tier[] = table.tiers;
const cpuTiers = tiers.filter((t) => t.device === "cpu");
const gpuTiers = tiers.filter((t) => t.device === "gpu");

const base = (extra: Facts = {}): Facts => ({
  vramGb: null,
  vramFreeGb: null,
  ramGb: 16,
  ramFreeGb: 12,
  diskFreeGb: 500,
  gpuVendor: null,
  gpuName: null,
  gpus: [],
  cudaReady: false,
  driverVersion: null,
  cpuClass: "mid",
  arch: "x64",
  cpu: { avx2: true, avx512: false },
  vulkan: false,
  cuda: { driverCuda: null, cublas12: null, cudnn9: null, runtimeFilesFound: null },
  network: { online: true, metered: false },
  power: { batteryPresent: false, onAc: true },
  health: { level: "ok", reasons: [] },
  ...extra,
});
const noGpu = (ramGb: number, extra: Facts = {}) =>
  base({ ramGb, ramFreeGb: Math.max(0.5, ramGb - 2), ...extra });
const card = (vramGb: number, extra: Facts = {}, over: Facts = {}): Facts =>
  base({
    vramGb,
    vramFreeGb: vramGb - 0.5,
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
        unifiedMemory: false,
        computeCap: 7.5,
        ...over,
      },
    ],
    cudaReady: true,
    driverVersion: "576.80",
    vulkan: true,
    cuda: { driverCuda: "12.6", cublas12: false, cudnn9: false, runtimeFilesFound: false },
    ...extra,
  });
const weightsOf = (pin: Tier) => pin.gguf.sizeHint / 1e9;
const projectorOf = (pin: Tier) => (pin.mmproj?.sizeHint ?? 0) / 1e9;
/** The memory a pin needs: weights x the margin (key-value cache, buffers) plus the fixed vision projector file. */
const needOf = (pin: Tier) => weightsOf(pin) * table.rules.weightsMargin + projectorOf(pin);
/** What Windows, Electron and speech keep of this much RAM (the table's own points, linear between them). */
const reserveFor = (ram: number) => {
  const r = table.rules.cpuReserveGb;
  const pts = [
    [4, r.at4],
    [8, r.at8],
    [16, r.at16],
  ];
  if (ram <= 4) return r.at4;
  for (let i = 1; i < pts.length; i += 1)
    if (ram <= pts[i]![0]!) {
      const [x0, y0] = pts[i - 1]!;
      const [x1, y1] = pts[i]!;
      return y0! + ((y1! - y0!) * (ram - x0!)) / (x1! - x0!);
    }
  return r.at16;
};

describe("the table: tiers, minima and pins", () => {
  it("has the 8 RAM tiers and the 9 video-memory tiers, minima 4% under the nominal size", () => {
    expect(cpuTiers.map((t) => t.id)).toEqual([
      "cpu-ram-under-8",
      "cpu-ram-8",
      "cpu-ram-12",
      "cpu-ram-16",
      "cpu-ram-24",
      "cpu-ram-32",
      "cpu-ram-48",
      "cpu-ram-64",
    ]);
    expect(cpuTiers.map((t) => t.minTotalGb)).toEqual([3.5, 7, 11, 15, 23, 31, 46, 62]);
    expect(gpuTiers.map((t) => t.id)).toEqual([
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
    expect(gpuTiers.map((t) => t.minTotalGb)).toEqual([
      3.5, 5.5, 7.5, 9.5, 11.5, 15.5, 23.5, 31, 47,
    ]);
  });

  it("fast is qwen3.5:0.8b below 12 GB of RAM or under 6 GB of video memory, else qwen3.5:2b", () => {
    for (const t of tiers) {
      const small = t.device === "cpu" ? t.minTotalGb < 11 : t.minTotalGb < 5.5;
      expect(t.pair.fast, t.id).toBe(small ? "qwen3.5:0.8b" : "qwen3.5:2b");
    }
  });

  it("the pair per tier is exactly the table (fast, best)", () => {
    const want: Record<string, [string, string]> = {
      "cpu-ram-under-8": ["qwen3.5:0.8b", "qwen3.5:2b-q4_K_M"],
      "cpu-ram-8": ["qwen3.5:0.8b", "qwen3.5:4b"],
      "cpu-ram-12": ["qwen3.5:2b", "qwen3.5:4b"],
      "cpu-ram-16": ["qwen3.5:2b", "qwen3.5:9b"],
      "cpu-ram-24": ["qwen3.5:2b", "qwen3.5:9b"],
      "cpu-ram-32": ["qwen3.5:2b", "gemma4:26b-a4b-it-qat"],
      "cpu-ram-48": ["qwen3.5:2b", "qwen3.6:35b-a3b"],
      "cpu-ram-64": ["qwen3.5:2b", "qwen3.6:35b-a3b"],
      "gpu-4": ["qwen3.5:0.8b", "qwen3.5:2b-q4_K_M"],
      "gpu-6": ["qwen3.5:2b", "qwen3.5:4b"],
      "gpu-8": ["qwen3.5:2b", "qwen3.5:4b-q8_0"],
      "gpu-10": ["qwen3.5:2b", "qwen3.5:9b"],
      "gpu-12": ["qwen3.5:2b", "gemma4:12b"],
      "gpu-16": ["qwen3.5:2b", "gemma4:12b"],
      "gpu-24": ["qwen3.5:2b", "qwen3.6:27b-q4_K_M"],
      "gpu-32": ["qwen3.5:2b", "qwen3.6:35b-a3b-q4_K_M"],
      "gpu-48": ["qwen3.5:2b", "qwen3.6:35b-a3b-q8_0"],
    };
    expect(Object.keys(want).sort()).toEqual(tiers.map((t) => t.id).sort());
    for (const t of tiers) {
      expect([t.pair.fast, t.pair.best], t.id).toEqual(want[t.id]);
      expect(t.tag, t.id).toBe(t.pair.best);
      expect(t.fastPin.ollamaTag, t.id).toBe(t.pair.fast);
      expect(t.bestPin.ollamaTag, t.id).toBe(t.pair.best);
      expect(t, t.id).not.toHaveProperty("voice");
    }
  });

  it("every pin carries a pinned commit, file, size, SHA-256 and the ordered sources; only the best model has a projector", () => {
    for (const t of tiers) {
      for (const [role, pin] of [
        ["fast", t.fastPin],
        ["best", t.bestPin],
      ] as const) {
        const where = `${t.id} ${role}`;
        expect(pin.gguf.repo, where).toMatch(/^[\w.-]+\/[\w.-]+$/);
        expect(pin.gguf, where).not.toHaveProperty("commit");
        expect(pin.gguf.file, where).toMatch(/\.gguf$/);
        expect(pin.gguf, where).not.toHaveProperty("sha256");
        expect(Number.isInteger(pin.gguf.sizeHint) && pin.gguf.sizeHint > 1e8, where).toBe(true);
        expect(pin.gguf.file, where).toContain(pin.quant.replace(/^UD-/, ""));
        const kinds = pin.sources.map((s: Tier) => s.kind);
        expect(kinds[0], where).toBe("ollama-registry");
        expect(kinds[1], where).toBe("ollama-hf");
        expect(kinds[kinds.length - 1], where).toBe("gguf");
        expect(
          kinds.filter((k: string) => k === "ollama-modelscope").length,
          where,
        ).toBeLessThanOrEqual(1);
        if (kinds.includes("ollama-modelscope"))
          expect(kinds.indexOf("ollama-modelscope"), where).toBe(2);
        expect(pin.sources[0].ref, where).toBe(pin.ollamaTag);
        expect(pin.sources[1].ref, where).toMatch(/^hf\.co\/[\w.-]+\/[\w.-]+:[\w-]+$/);
        expect(pin.sources[1].ref, where).toContain(pin.gguf.repo);
        expect(pin.downloadGb, where).toBeGreaterThan(0);
      }
      expect(t.fastPin.mmproj, `${t.id} fast`).toBeNull();
      expect(t.bestPin.mmproj.file, t.id).toBe("mmproj-F16.gguf");
      expect(t.bestPin.mmproj, t.id).not.toHaveProperty("sha256");
      expect(t.bestPin.mmproj.sizeHint, t.id).toBeGreaterThan(1e8);
    }
  });

  it("the same Ollama tag is pinned to the same file in every tier", () => {
    const seen = new Map<string, string>();
    for (const t of tiers)
      for (const pin of [t.fastPin, t.bestPin, ...(t.upgrade ? [t.upgrade] : [])]) {
        const key = JSON.stringify([pin.gguf, pin.mmproj ?? null]);
        const had = seen.get(pin.ollamaTag);
        if (pin === t.fastPin) {
          // a fast pin never has a projector, so only the file is compared
          const file = JSON.stringify(pin.gguf);
          const other = [...seen.entries()].find(([tag]) => tag === pin.ollamaTag);
          if (other) expect(other[1].startsWith(`[${file}`), `${t.id} ${pin.ollamaTag}`).toBe(true);
          else seen.set(pin.ollamaTag, key);
        } else if (had)
          expect(had.startsWith(`[${JSON.stringify(pin.gguf)}`), `${t.id} ${pin.ollamaTag}`).toBe(
            true,
          );
        else seen.set(pin.ollamaTag, key);
      }
  });

  it("the CPU tiers declare the speed gate as data (4 tokens a second, a one-size-down fallback), the GPU tiers none", () => {
    expect(table.rules.speedGate).toMatchObject({ minTokPerS: 4, devices: ["cpu"] });
    for (const t of gpuTiers) expect(t.speedGate, t.id).toBeUndefined();
    for (const t of cpuTiers.filter((x) => !["cpu-ram-under-8"].includes(x.id))) {
      expect(t.speedGate.minTokPerS, t.id).toBe(4);
      expect(t.speedGate.fallbackBest, t.id).toBeTruthy();
      expect(t.speedGate.fallbackBest, t.id).not.toBe(t.pair.best);
    }
    const p = plan.chatModelFor(noGpu(16));
    expect(p.speedGate).toEqual({ minTokPerS: 4, fallbackBest: "qwen3.5:4b" });
    expect(plan.chatModelFor(card(6)).speedGate).toBeNull();
  });

  it("the skip texts of the table are the exact words, exposed as skipReasons", () => {
    expect(table.skipReasons).toEqual({
      noGpu: "no GPU available",
      integratedOnly: "no GPU available (integrated graphics share system memory)",
      virtualMachine: "no GPU available (virtual machine, GPU not passed through)",
      belowFloor: "no GPU available for chat (compute capability below 5.0 or driver below 550)",
      pascalDriver: "GPU needs driver 570 or newer for compute capability 5.0 to 6.2",
      underVram: "no GPU available for chat (under 3.5 GB video memory)",
      amdNeedsSixGb: "no GPU available for chat (AMD card needs 6 GB for Vulkan)",
      intelNeedsSixGb: "no GPU available for chat (Intel card needs 6 GB for Vulkan)",
      smiSilent:
        "nvidia-smi did not answer: the NVIDIA card could not be checked, using the CPU plan until it does",
      vramNotMeasured:
        "video memory not measured (32-bit WMI limit); using the CPU plan until qwMemorySize or nvidia-smi answers",
      npu: "NPU found, not used for chat",
      discreteHidden: "discrete GPU not visible (MUX or power state), re-run setup on mains power",
      lowDisk: "not enough disk space: needs {need} GB, {free} GB free",
      windowsHome: "skipped: Windows Home has no Windows Sandbox",
    });
    expect(plan.skipReasons).toEqual(table.skipReasons);
  });
});

describe("snapshots: one per tier", () => {
  type Want = [string, string, string]; // tier, fast, best
  const cpu: Array<[number, Want]> = [
    // The projector counts: the 4b with it needs about 8.6 GB of RAM (weights x 1.2 plus the projector plus the reserve), so 8 GB runs the 2b.
    [5, ["cpu-ram-under-8", "qwen3.5:0.8b", "qwen3.5:2b-q4_K_M"]],
    [8, ["cpu-ram-under-8", "qwen3.5:0.8b", "qwen3.5:2b-q4_K_M"]],
    [9, ["cpu-ram-8", "qwen3.5:0.8b", "qwen3.5:4b"]],
    [12, ["cpu-ram-12", "qwen3.5:2b", "qwen3.5:4b"]],
    [16, ["cpu-ram-16", "qwen3.5:2b", "qwen3.5:9b"]],
    [24, ["cpu-ram-24", "qwen3.5:2b", "qwen3.5:9b"]],
    [32, ["cpu-ram-32", "qwen3.5:2b", "gemma4:26b-a4b-it-qat"]],
    [48, ["cpu-ram-48", "qwen3.5:2b", "qwen3.6:35b-a3b"]],
    [64, ["cpu-ram-64", "qwen3.5:2b", "qwen3.6:35b-a3b"]],
  ];
  const gpu: Array<[number, Want]> = [
    [4, ["gpu-4", "qwen3.5:0.8b", "qwen3.5:2b-q4_K_M"]],
    [6, ["gpu-6", "qwen3.5:2b", "qwen3.5:4b"]],
    // 8 GB: the 9b with its projector needs 8.8 GB whole on the card, so the 8-bit 4b is the pick and the 9b an offer.
    [8, ["gpu-8", "qwen3.5:2b", "qwen3.5:4b-q8_0"]],
    [10, ["gpu-10", "qwen3.5:2b", "qwen3.5:9b"]],
    [12, ["gpu-12", "qwen3.5:2b", "gemma4:12b"]],
    [16, ["gpu-16", "qwen3.5:2b", "gemma4:12b"]],
    [24, ["gpu-24", "qwen3.5:2b", "qwen3.6:27b-q4_K_M"]],
    [32, ["gpu-32", "qwen3.5:2b", "qwen3.6:35b-a3b-q4_K_M"]],
    [48, ["gpu-48", "qwen3.5:2b", "qwen3.6:35b-a3b-q8_0"]],
  ];
  const summary = (p: Tier) => ({
    tier: p.tier,
    fast: p.fastModel?.tag,
    best: p.bestModel?.tag,
    tag: p.tag,
    voice: p.voice,
    device: p.device,
  });

  it.each(cpu)(
    "%s GB of RAM, no GPU: the CPU tier, whole in RAM, free memory never an input",
    (ram, [tier, fast, best]) => {
      const p = plan.chatModelFor(noGpu(ram));
      expect(summary(p)).toEqual({ tier, fast, best, tag: best, voice: null, device: "cpu" });
      expect(p.fastPin.ollamaTag).toBe(fast);
      expect(p.bestPin.ollamaTag).toBe(best);
      // the same PC with its memory busy or idle plans the same two models and windows
      const busy = plan.chatModelFor(noGpu(ram, { ramFreeGb: 0.2 }));
      const idle = plan.chatModelFor(noGpu(ram, { ramFreeGb: ram }));
      expect(summary(busy)).toEqual(summary(idle));
      expect(busy.numCtx).toBe(idle.numCtx);
      expect(busy.needs).toEqual(idle.needs);
      // weights x 1.2 plus the reserve fit the total RAM
      expect(needOf(p.bestPin) + reserveFor(ram)).toBeLessThanOrEqual(ram + 1e-9);
    },
  );

  it.each(gpu)(
    "%s GB of video memory: the GPU tier, both models whole on the card",
    (vram, [tier, fast, best]) => {
      const p = plan.chatModelFor(card(vram, { ramGb: 16 }));
      expect(summary(p)).toEqual({ tier, fast, best, tag: best, voice: null, device: "gpu" });
      expect(p.fastModel.device).toBe("gpu");
      expect(p.bestModel.device).toBe("gpu");
      const busy = plan.chatModelFor(card(vram, { ramGb: 16, vramFreeGb: 0.1 }));
      expect(summary(busy)).toEqual(summary(p));
      expect(needOf(p.bestPin) + table.rules.gpuHeadroomGb).toBeLessThanOrEqual(vram + 1e-9);
    },
  );

  it("the owner PC (15.8 GB RAM, RTX 2060 6 GB, compute 7.5, driver 610.88): fast 2b, best 4b Q4_K_M, the 9b an offer", () => {
    const f = card(
      6,
      { ramGb: 15.8, ramFreeGb: 5.8, vramFreeGb: 5.2, driverVersion: "610.88" },
      {
        driver: "610.88",
        computeCap: 7.5,
      },
    );
    const p = plan.chatModelFor(f);
    expect(p.tier).toBe("gpu-6");
    expect(p.fastModel).toMatchObject({ tag: "qwen3.5:2b", device: "gpu" });
    expect(p.bestModel).toMatchObject({ tag: "qwen3.5:4b", device: "gpu", quant: "Q4_K_M" });
    expect(p.bestPin.gguf.file).toBe("Qwen3.5-4B-Q4_K_M.gguf");
    expect(p.bestPin.mmproj.file).toBe("mmproj-F16.gguf");
    expect(p.upgrade).toMatchObject({ tag: "qwen3.5:9b", partialOffload: true });
    expect(p.voice).toBeNull();
    // the same 9B is never planned as a default: no partial offload
    expect(p.bestModel.device).not.toBe("split");
    expect(plan.chatModelFor(card(6, { ramGb: 15.8 })).bestModel.tag).not.toBe("qwen3.5:9b");
    const built = plan.buildSetupPlan(f, {});
    expect(built.chat.fastModel.tag).toBe("qwen3.5:2b");
    expect(built.chat.bestModel.tag).toBe("qwen3.5:4b");
    expect(built.offered.map((o: { id: string }) => o.id)).toContain("qwen3.5:9b");
  });
});

describe("a CPU-only PC: every GPU item is skipped with `no GPU available`", () => {
  it("the plan skips the CUDA libraries, the GPU llama.cpp builds and the GPU ONNX Runtime with the exact text", () => {
    const p = plan.buildSetupPlan(noGpu(16), {});
    const reasonOf = (id: string) => p.skipped.find((s: { id: string }) => s.id === id)?.reason;
    for (const id of [
      "cuda-libs",
      "llama.cpp:cuda",
      "llama.cpp:rocm",
      "llama.cpp:vulkan",
      "onnxruntime-gpu",
    ])
      expect(reasonOf(id), id).toBe("no GPU available");
    expect(p.chat.gpuSkipReason).toBe("no GPU available");
    expect(p.chat.device).toBe("cpu");
    expect(p.packages.cudaLibs).toMatchObject({ action: "skip", reason: "no GPU available" });
  });

  it("the variants name the cause: integrated only, a virtual machine, a card under the floor", () => {
    const integrated = base({
      gpus: [{ vendor: "intel", name: "iGPU", vramGb: 0.5, integrated: true, computeCap: null }],
    });
    const skipTexts = table.skipReasons;
    expect(plan.chatModelFor(integrated).gpuSkipReason).toBe(skipTexts.integratedOnly);
    expect(
      plan.chatModelFor(noGpu(16, { vm: { isVirtual: true, why: "VMware" } })).gpuSkipReason,
    ).toBe(skipTexts.virtualMachine);
    expect(plan.chatModelFor(card(12, {}, { computeCap: 3.5 })).gpuSkipReason).toBe(
      skipTexts.belowFloor,
    );
    expect(plan.chatModelFor(card(12, {}, { driver: "540.10" })).gpuSkipReason).toBe(
      skipTexts.belowFloor,
    );
    expect(
      plan.chatModelFor(card(12, {}, { computeCap: 6.1, driver: "560.94" })).gpuSkipReason,
    ).toBe(skipTexts.pascalDriver);
    expect(plan.chatModelFor(card(2)).gpuSkipReason).toBe(skipTexts.underVram);
    expect(plan.chatModelFor(card(12, {}, { vramSource: "wmi-capped" })).gpuSkipReason).toBe(
      skipTexts.vramNotMeasured,
    );
    const amd = base({
      gpus: [{ vendor: "amd", name: "card", vramGb: 4, integrated: false, unifiedMemory: false }],
      vulkan: true,
    });
    expect(plan.chatModelFor(amd).gpuSkipReason).toBe(skipTexts.amdNeedsSixGb);
    const hidden = base({
      hybrid: { integrated: true, discrete: true, discreteVisible: false },
      gpus: [{ vendor: "intel", name: "iGPU", vramGb: 0.5, integrated: true }],
    });
    expect(plan.chatModelFor(hidden).gpuSkipReason).toBe(skipTexts.discreteHidden);
    expect(plan.chatModelFor(noGpu(16, { npu: { present: true, name: "NPU" } })).notes).toContain(
      skipTexts.npu,
    );
    // a usable card has no skip text
    expect(plan.chatModelFor(card(12)).gpuSkipReason).toBeNull();
  });

  it("a small Intel Arc card prints the Intel text, an AMD one the AMD text, both from the one table", () => {
    const small = (vendor: string) =>
      base({
        gpus: [{ vendor, name: "card", vramGb: 4, integrated: false, unifiedMemory: false }],
        vulkan: true,
      });
    expect(plan.chatModelFor(small("intel")).gpuSkipReason).toBe(
      "no GPU available for chat (Intel card needs 6 GB for Vulkan)",
    );
    expect(plan.chatModelFor(small("amd")).gpuSkipReason).toBe(
      "no GPU available for chat (AMD card needs 6 GB for Vulkan)",
    );
  });

  it("the NPU note reads the facts hardware.cjs really returns: npu as a boolean, the device as npuDevice", () => {
    const real = { npu: true, npuDevice: { present: true, name: "Intel AI Boost" } };
    expect(plan.chatModelFor(noGpu(16, real)).notes).toContain(table.skipReasons.npu);
    expect(plan.chatModelFor(noGpu(16, { npuDevice: real.npuDevice })).notes).toContain(
      table.skipReasons.npu,
    );
    expect(plan.chatModelFor(noGpu(16, { npu: true })).notes).toContain(table.skipReasons.npu);
    for (const none of [{ npu: false, npuDevice: null }, { npu: null }, {}])
      expect(plan.chatModelFor(noGpu(16, none)).notes).not.toContain(table.skipReasons.npu);
  });

  it("hardware.cjs holds no second copy of the skip texts: its names read the same table", () => {
    const hw = require_(path.join(root, "electron/hardware.cjs"));
    const keyOf: Record<string, string> = {
      none: "noGpu",
      integrated: "integratedOnly",
      virtual: "virtualMachine",
      nvidiaFloor: "belowFloor",
      pascalDriver: "pascalDriver",
      underVram: "underVram",
      amdVram: "amdNeedsSixGb",
      intelVram: "intelNeedsSixGb",
      unmeasured: "vramNotMeasured",
      npu: "npu",
      hybridHidden: "discreteHidden",
    };
    expect(Object.keys(hw.GPU_SKIP_REASONS).sort()).toEqual(Object.keys(keyOf).sort());
    for (const [name, key] of Object.entries(keyOf))
      expect(hw.GPU_SKIP_REASONS[name], name).toBe(table.skipReasons[key]);
    const arc = [{ vendor: "intel", name: "Intel Arc A380", vramGb: 4, integrated: false }];
    expect(hw.gpuSkipReason({ gpus: arc })).toBe(
      plan.chatModelFor(base({ gpus: arc, vulkan: true })).gpuSkipReason,
    );
    expect(hw.npuSkipNote({ npu: true })).toBe(table.skipReasons.npu);
  });

  it("a unified-memory APU (Ryzen AI Max): the model never counts on more than the RAM minus 8 GB", () => {
    const apu = (ramGb: number, usable: number | null) =>
      base({
        ramGb,
        ramFreeGb: ramGb - 4,
        gpus: [
          {
            vendor: "amd",
            name: "Radeon 8060S",
            vramGb: 32,
            integrated: true,
            unifiedMemory: true,
            unifiedUsableGb: usable,
          },
        ],
      });
    const shared = plan.chatModelFor(apu(128, 120));
    const plain = plan.chatModelFor(noGpu(128));
    expect(shared.memory.usableGb).toBe(120);
    expect(plain.memory.usableGb).toBeGreaterThan(120);
    expect(shared.notes.join(" ")).toMatch(/shares its memory with the graphics part: 120 GB/);
    expect(shared.device).toBe("cpu");
    // a facts row without the figure (or a PC that is not unified) plans as before
    expect(plan.chatModelFor(apu(128, null)).memory.usableGb).toBe(plain.memory.usableGb);
    expect(plan.chatModelFor(apu(16, 8)).memory.usableGb).toBe(8);
    expect(plan.chatModelFor(apu(16, 8)).needs.memoryGb).toBeLessThanOrEqual(8);
  });

  it("the new hardware fields are read tolerantly: absent means the old behaviour", () => {
    const old = plan.chatModelFor(card(8));
    const withFields = plan.chatModelFor(
      card(
        8,
        { vm: { isVirtual: false, why: "" }, hybrid: null, npu: null, amx: false },
        {
          vramSource: "nvidia-smi",
          integrated: false,
        },
      ),
    );
    expect(withFields.tier).toBe(old.tier);
    expect(withFields.bestModel.tag).toBe(old.bestModel.tag);
  });
});

describe("the fit rule and the caps", () => {
  it("no PC from 3.5 GB to 128 GB of RAM (CPU) gets a model whose weights x 1.2 plus the reserve do not fit", () => {
    let last = 0;
    for (let ram = 3.5; ram <= 128; ram += 0.25) {
      const p = plan.chatModelFor(noGpu(ram));
      expect(p.tag, `ram ${ram}`).toBeTruthy();
      const pin = p.bestModel ? p.bestPin : p.fastPin;
      expect(needOf(pin) + reserveFor(ram), `ram ${ram}`).toBeLessThanOrEqual(ram + 1e-9);
      expect(p.needs.memoryGb, `ram ${ram}`).toBeLessThanOrEqual(p.memory.usableGb + 1e-9);
      const quality = plan.qualityOf(p.tag, table) as number;
      expect(quality, `ram ${ram}`).toBeGreaterThanOrEqual(last);
      last = quality;
    }
    expect(plan.chatModelFor(noGpu(3.25)).tag).toBeNull();
  });

  it("no card from 3.5 GB to 64 GB gets a model whose weights x 1.2 plus 1 GB do not fit the video memory", () => {
    for (let vram = 3.5; vram <= 64; vram += 0.25) {
      const p = plan.chatModelFor(card(vram, { ramGb: 128 }));
      expect(p.tag, `vram ${vram}`).toBeTruthy();
      expect(p.device, `vram ${vram}`).toBe("gpu");
      for (const [row, pin] of [
        [p.fastModel, p.fastPin],
        [p.bestModel, p.bestPin],
      ]) {
        if (!row) continue;
        expect(row.device).toBe("gpu");
        expect(
          needOf(pin) + table.rules.gpuHeadroomGb,
          `vram ${vram} ${row.tag}`,
        ).toBeLessThanOrEqual(vram + 1e-9);
      }
    }
  });

  it("the vision projector counts in the fit: an 8 GB card never gets the 9b as a whole-on-GPU best", () => {
    const nine = tiers.find((t) => t.id === "gpu-10")!.bestPin;
    expect(nine.ollamaTag).toBe("qwen3.5:9b");
    // the file alone would fit an 8 GB card (6.82 GB of weights x 1.2 within the 7 GB usable), the file plus projector does not
    const fileOnly = (nine.gguf.sizeHint / 1e9) * table.rules.weightsMargin;
    const withProjector = needOf(nine);
    expect(fileOnly).toBeLessThanOrEqual(8 - table.rules.gpuHeadroomGb);
    expect(withProjector).toBeGreaterThan(8 - table.rules.gpuHeadroomGb);
    const p = plan.chatModelFor(card(8, { ramGb: 16 }));
    expect(p.tier).toBe("gpu-8");
    expect(p.bestModel).toMatchObject({ tag: "qwen3.5:4b-q8_0", device: "gpu" });
    expect(p.bestPin.mmproj.file).toBe("mmproj-F16.gguf");
    expect(p.upgrade).toMatchObject({ tag: "qwen3.5:9b", partialOffload: true });
    // the largest model that fits whole on the card is the pick; the 9b becomes the pick as soon as it fits whole
    expect(plan.chatModelFor(card(9.5, { ramGb: 16 })).bestModel.tag).toBe("qwen3.5:9b");
    for (let vram = 6; vram < 8.75; vram += 0.25)
      expect(plan.chatModelFor(card(vram, { ramGb: 16 })).bestModel.tag, `vram ${vram}`).not.toBe(
        "qwen3.5:9b",
      );
  });

  it("a 4 GB PC keeps only the 0.8b when the 2b with its projector no longer fits, and says so", () => {
    const p = plan.chatModelFor(noGpu(4));
    expect(p.tag).toBe("qwen3.5:0.8b");
    expect(p.bestModel).toBeNull();
    expect(plan.chatModelFor(noGpu(5)).bestModel.tag).toBe("qwen3.5:2b-q4_K_M");
  });

  it("no AVX2 caps every CPU PC at 2b (0.8b on a weak processor), whatever its RAM", () => {
    for (const ram of [8, 16, 32, 64, 128]) {
      const p = plan.chatModelFor(noGpu(ram, { cpu: { avx2: false } }));
      expect(p.bestModel.tag, `ram ${ram}`).toBe("qwen3.5:2b-q4_K_M");
      expect(p.fastModel.tag, `ram ${ram}`).toBe("qwen3.5:0.8b");
      expect(p.notes.join(" "), `ram ${ram}`).toMatch(/no AVX2/);
      const weak = plan.chatModelFor(noGpu(ram, { cpu: { avx2: false }, cpuClass: "low" }));
      expect(weak.tag, `ram ${ram}`).toBe("qwen3.5:0.8b");
      expect(weak.bestModel, `ram ${ram}`).toBeNull();
    }
  });

  it("a one-model PC is the only case where `best` is missing, and it says why", () => {
    const p = plan.chatModelFor(noGpu(3.5));
    expect(p.bestModel).toBeNull();
    expect(p.fastModel.tag).toBe("qwen3.5:0.8b");
    expect(p.pairWhy).toMatch(/does not fit this PC's total memory/);
  });
});
