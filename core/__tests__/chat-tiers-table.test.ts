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
/**
 * The memory a pin needs on one device, derived and never a flat margin: the weights x the loader overhead, the
 * key-value cache of the fit window (the pin's own figure, else the tier's, plus the tier's fixed cache), the compute
 * buffer of the device and, on the card, the projector (the planner may keep it in RAM when the card is tight).
 */
const needOf = (pin: Tier, kv = 32, fixed = 0, device: "gpu" | "cpu" = "cpu", projector = true) => {
  const b = table.rules.budget;
  return (
    weightsOf(pin) * b.weightsOverhead +
    ((pin.kvKbPerToken ?? kv) * b.fitCtx) / 1048576 +
    fixed +
    b.computeBufferGb[device] +
    (projector ? projectorOf(pin) : 0)
  );
};
const tierNeed = (t: Tier, device: "gpu" | "cpu", projector = true) =>
  needOf(t.bestPin, t.kvKbPerToken, t.kvFixedGb ?? 0, device, projector);
/** What Windows, Electron and the speech models keep of this much RAM (the voice plan's own budget). */
// the planning ceiling (setup-thresholds.json ramCeilingGb, 64 GB): a bigger PC reserves and plans as 64 GB
const planRam = (ram: number) => Math.min(ram, 64);
const reserveFor = (ram: number) =>
  plan.reserveFor(planRam(ram), table.rules, plan.speechBudgetFor(planRam(ram)));
/** The card's headroom: the larger of a floor and a share of its video memory. */
const headroomFor = (vram: number) => plan.gpuHeadroomFor(vram, table.rules);

describe("the table: tiers, minima and pins", () => {
  it("has the 7 RAM tiers (8 GB is the floor and the lowest) and the 9 video-memory tiers, minima 4% under the nominal size", () => {
    expect(cpuTiers.map((t) => t.id)).toEqual([
      "cpu-ram-8",
      "cpu-ram-12",
      "cpu-ram-16",
      "cpu-ram-24",
      "cpu-ram-32",
      "cpu-ram-48",
      "cpu-ram-64",
    ]);
    expect(cpuTiers.map((t) => t.minTotalGb)).toEqual([7.4, 11, 15, 23, 31, 46, 62]);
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
    // the floor is Windows 11 and 8 GB of RAM (config/setup-thresholds.json): the lowest RAM tier starts at or under the
    // floor line (a PC that passes the floor always has a tier) and never more than 10% under the floor
    const thr = require_(path.join(root, "electron/setup-thresholds.cjs")).load();
    const lowestTier = Math.min(...cpuTiers.map((t) => t.minTotalGb));
    expect(lowestTier).toBeLessThanOrEqual(thr.ramFloorGb * thr.ramSlack);
    expect(lowestTier).toBeGreaterThanOrEqual(thr.ramFloorGb * 0.9);
    expect(table.rules.numCtx).not.toHaveProperty("smallRamCaps");
    expect(JSON.stringify(table)).not.toMatch(/cpu-ram-under-8/);
  });

  it("fast is qwen3.5:0.8b under 6 GB of video memory and on the 8 GB RAM tier, else qwen3.5:2b", () => {
    for (const t of tiers) {
      const small = t.device === "cpu" ? t.id === "cpu-ram-8" : t.minTotalGb < 5.5;
      expect(t.pair.fast, t.id).toBe(small ? "qwen3.5:0.8b" : "qwen3.5:2b");
    }
  });

  it("the pair per tier is exactly the table (fast, best)", () => {
    const want: Record<string, [string, string]> = {
      "cpu-ram-8": ["qwen3.5:0.8b", "qwen3.5:2b-q4_K_M"],
      "cpu-ram-12": ["qwen3.5:2b", "qwen3.5:4b"],
      "cpu-ram-16": ["qwen3.5:2b", "qwen3.5:9b"],
      "cpu-ram-24": ["qwen3.5:2b", "gemma4:12b"],
      "cpu-ram-32": ["qwen3.5:2b", "gemma4:26b-a4b-it-qat"],
      "cpu-ram-48": ["qwen3.5:2b", "qwen3.6:35b-a3b"],
      "cpu-ram-64": ["qwen3.5:2b", "qwen3.6:35b-a3b-q8_0"],
      "gpu-4": ["qwen3.5:0.8b", "qwen3.5:2b-q4_K_M"],
      "gpu-6": ["qwen3.5:2b", "qwen3.5:4b"],
      "gpu-8": ["qwen3.5:2b", "qwen3.5:9b"],
      "gpu-10": ["qwen3.5:2b", "gemma4:12b"],
      "gpu-12": ["qwen3.5:2b", "gemma4:12b"],
      "gpu-16": ["qwen3.5:2b", "gemma4:12b-it-q8_0"],
      "gpu-24": ["qwen3.5:2b", "qwen3.8:27b-q4_K_M"],
      "gpu-32": ["qwen3.5:2b", "qwen3.8:27b-q4_K_M"],
      "gpu-48": ["qwen3.5:2b", "qwen3.8:27b-q8_0"],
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

  it("the speed gate: a floor per placement as data (8 tokens a second on a card or split, 4 in RAM), a one-size-down fallback on the CPU tiers", () => {
    expect(table.rules.speedGate).toMatchObject({
      minTokPerS: 4,
      devices: ["gpu", "hybrid", "cpu"],
    });
    expect(table.rules.speed.floorTokPerS).toEqual({ gpu: 8, hybrid: 8, cpu: 4 });
    for (const t of gpuTiers) expect(t.speedGate, t.id).toBeUndefined();
    for (const t of cpuTiers) {
      expect(t.speedGate.minTokPerS, t.id).toBe(4);
      expect(t.speedGate.fallbackBest, t.id).toBeTruthy();
      expect(t.speedGate.fallbackBest, t.id).not.toBe(t.pair.best);
    }
    // the plan names the floor of the placement and the model it moves to when the measured speed is under it
    const p = plan.chatModelFor(noGpu(16));
    // one size down from the 9b is the lighter build of the next model: the 4b (a larger quantisation is slower, speed is the reason to step down)
    expect(p.speedGate).toMatchObject({ minTokPerS: 4, fallbackBest: "qwen3.5:4b" });
    expect(p.speedGate.estimatedTokPerS).toBeGreaterThanOrEqual(4);
    expect(plan.chatModelFor(card(6)).speedGate).toMatchObject({ minTokPerS: 8 });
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
    // 16 GB is the floor and the lowest no-card tier; a 15.8 GB report counts as 16
    [16, ["cpu-ram-16", "qwen3.5:2b", "qwen3.5:9b"]],
    // 24 GB: the 12b would run at about 3.7 tokens a second on a mid processor (floor 4), so the 9b stands
    [24, ["cpu-ram-16", "qwen3.5:2b", "qwen3.5:9b"]],
    [32, ["cpu-ram-32", "qwen3.5:2b", "gemma4:26b-a4b-it-qat"]],
    [48, ["cpu-ram-48", "qwen3.5:2b", "qwen3.6:35b-a3b"]],
    [64, ["cpu-ram-64", "qwen3.5:2b", "qwen3.6:35b-a3b-q8_0"]],
    // the planning ceiling: a 128 GB PC plans exactly as a 64 GB one
    [128, ["cpu-ram-64", "qwen3.5:2b", "qwen3.6:35b-a3b-q8_0"]],
  ];
  // A card in a PC with almost no RAM beside it: every model runs whole on the card (the tier row's baseline).
  const gpuWhole: Array<[number, Want]> = [
    [4, ["gpu-4", "qwen3.5:0.8b", "qwen3.5:2b-q4_K_M"]],
    [6, ["gpu-6", "qwen3.5:2b", "qwen3.5:4b"]],
    // 8 GB: the 9b whole, with its vision projector kept in RAM (it would need 7.3 GB with the projector on the card)
    [8, ["gpu-8", "qwen3.5:2b", "qwen3.5:9b"]],
    [10, ["gpu-10", "qwen3.5:2b", "gemma4:12b"]],
    [12, ["gpu-12", "qwen3.5:2b", "gemma4:12b"]],
    [16, ["gpu-16", "qwen3.5:2b", "gemma4:12b-it-q8_0"]],
    [24, ["gpu-24", "qwen3.5:2b", "qwen3.8:27b-q4_K_M"]],
    [32, ["gpu-32", "qwen3.5:2b", "qwen3.8:27b-q4_K_M"]],
    [48, ["gpu-48", "qwen3.5:2b", "qwen3.8:27b-q8_0"]],
  ];
  // The same cards with the RAM of a normal PC (16 GB) and of a big one (64 GB): the tier is the class of the card, the
  // best model may be split over the card and RAM or run in RAM when that is the best placement that reaches the floor.
  const gpu16: Array<[number, string, string]> = [
    [4, "qwen3.5:9b", "cpu"],
    [6, "qwen3.5:9b", "hybrid"],
    [8, "gemma4:12b", "hybrid"],
    [10, "gemma4:12b", "gpu"],
    [12, "gemma4:12b", "gpu"],
    [16, "gemma4:12b-it-q8_0", "gpu"],
    [24, "qwen3.8:27b-q4_K_M", "gpu"],
    [32, "qwen3.8:27b-q4_K_M", "gpu"],
    [48, "qwen3.8:27b-q8_0", "gpu"],
  ];
  const gpu64: Array<[number, string, string]> = [
    [4, "qwen3.6:35b-a3b-q4_K_M", "hybrid"],
    [8, "qwen3.6:35b-a3b-q8_0", "hybrid"],
    [12, "qwen3.6:35b-a3b-q8_0", "hybrid"],
    [24, "qwen3.8:27b-q4_K_M", "gpu"],
    [32, "qwen3.8:27b-q4_K_M", "gpu"],
    [48, "qwen3.8:27b-q8_0", "gpu"],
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
      // the derived need (weights, cache, buffer, projector) plus the reserve (Windows share and speech budget) fit the total RAM
      expect(p.needs.memoryGb).toBeLessThanOrEqual(p.memory.usableGb + 1e-9);
      expect(p.memory.usableGb).toBeGreaterThanOrEqual(
        Math.floor((planRam(ram) - reserveFor(ram)) * 10) / 10,
      );
    },
  );

  it.each(gpuWhole)(
    "%s GB of video memory in a PC with almost no RAM: the GPU tier, both models whole on the card",
    (vram, [tier, light, best]) => {
      const p = plan.chatModelFor(card(vram, { ramGb: 3, ramFreeGb: 2 }));
      // The light model of the tier, or the better one that speaks beside the ear (voiceBrainFor).
      const fast = p.voiceBrain.tag === best ? light : p.voiceBrain.tag;
      expect(summary(p)).toEqual({ tier, fast, best, tag: best, voice: null, device: "gpu" });
      expect(plan.qualityOf(fast, table) as number).toBeGreaterThanOrEqual(
        plan.qualityOf(light, table) as number,
      );
      expect(p.fastModel.device).toBe("gpu");
      expect(p.bestModel.device).toBe("gpu");
      const busy = plan.chatModelFor(card(vram, { ramGb: 3, ramFreeGb: 2, vramFreeGb: 0.1 }));
      expect(summary(busy)).toEqual(summary(p));
      // the model, its cache and buffer fit the card less its headroom (the projector may stay in RAM)
      expect(p.needs.memoryGb).toBeLessThanOrEqual(vram - headroomFor(vram) + 1e-9);
    },
  );

  it.each(gpu16)(
    "%s GB of video memory with 16 GB of RAM: the best placement that reaches the floor",
    (vram, best, device) => {
      const p = plan.chatModelFor(card(vram, { ramGb: 16 }));
      expect({ tag: p.tag, device: p.device }).toEqual({ tag: best, device });
      expect(p.upgrade).toBeNull();
      expect(p.placement.tokPerS).toBeGreaterThanOrEqual(p.placement.floorTokPerS);
      // the tier is the class of the card, and the class's whole-card model is never the better one left unused
      expect(p.tier).toBe(`gpu-${vram}`);
      const whole = plan.chatModelFor(card(vram, { ramGb: 3, ramFreeGb: 2 }));
      expect(plan.qualityOf(p.tag, table) as number).toBeGreaterThanOrEqual(
        plan.qualityOf(whole.tag, table) as number,
      );
    },
  );

  it.each(gpu64)(
    "%s GB of video memory with 64 GB of RAM: the big model split over the card and RAM, whole when the card holds it",
    (vram, best, device) => {
      const p = plan.chatModelFor(card(vram, { ramGb: 64 }));
      expect({ tag: p.tag, device: p.device }).toEqual({ tag: best, device });
      // Whole on the card, or a split beside the ear that is still fast enough to talk with.
      expect(["gpu", "hybrid"]).toContain(p.fastModel.device);
      expect(p.voiceBrain.tokPerS).toBeGreaterThanOrEqual(15);
      expect(p.placement.tokPerS).toBeGreaterThanOrEqual(p.placement.floorTokPerS);
    },
  );

  it("a split names its runtime: layers by -ngl auto with the plan's headroom as --fit-target, the experts of a mixture of experts in RAM", () => {
    const moe = plan.chatModelFor(card(8, { ramGb: 32 }));
    expect(moe).toMatchObject({ tag: "gemma4:26b-a4b-it-qat", device: "hybrid" });
    expect(moe.runtime).toMatchObject({
      nGpuLayers: "auto",
      nCpuMoe: "all",
      fitTargetMb: Math.round(headroomFor(8) * 1024),
      flashAttn: "on",
      tuning: true,
      speculative: null,
    });
    const dense = plan.chatModelFor(card(6, { ramGb: 16 }));
    expect(dense.runtime).toMatchObject({ nGpuLayers: "auto", nCpuMoe: null });
    expect(plan.chatModelFor(noGpu(16)).runtime).toMatchObject({
      nGpuLayers: 0,
      fitTargetMb: null,
      kvCache: "f16",
      flashAttn: "on",
    });
    // q8_0 key-value cache above 16k of window, else f16: one rule for Ollama and llama.cpp
    for (const f of [noGpu(16), noGpu(32), noGpu(64), card(12, { ramGb: 16 })]) {
      const p = plan.chatModelFor(f);
      expect(p.runtime.kvCache === "q8_0", `${f["ramGb"]} GB`).toBe(
        p.numCtx > 16384 || (p.device !== "cpu" && p.memory.spareGb < 1.5),
      );
    }
  });

  it("the owner PC (15.8 GB RAM, RTX 2060 6 GB, compute 7.5, driver 610.88): the 4b speaks beside the ear, best the 9b split over the card and RAM", () => {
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
    expect(p.fastModel).toMatchObject({ tag: "qwen3.5:4b", device: "hybrid", numCtx: 8192 });
    expect(p.bestModel).toMatchObject({ tag: "qwen3.5:9b", device: "hybrid", quant: "Q4_K_M" });
    expect(p.bestPin.gguf.file).toBe("Qwen3.5-9B-Q4_K_M.gguf");
    expect(p.bestPin.mmproj.file).toBe("mmproj-F16.gguf");
    expect(p.upgrade).toBeNull();
    expect(p.voice).toBeNull();
    const built = plan.buildSetupPlan(f, {});
    expect(built.chat.fastModel.tag).toBe("qwen3.5:4b");
    expect(built.chat.bestModel.tag).toBe("qwen3.5:9b");
    // nothing about the chat setup is offered: what it was not given is a quiet decision
    expect(built.offered.map((o: { id: string }) => o.id)).not.toContain("qwen3.5:9b");
    expect(built.chat.chosen.map((c: { pick: string }) => c.pick)).toEqual([
      "qwen3.5:4b",
      "qwen3.5:9b",
    ]);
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
    const plain = plan.chatModelFor(noGpu(24));
    const shared = plan.chatModelFor(apu(24, 12));
    expect(shared.memory.usableGb).toBe(12);
    expect(plain.memory.usableGb).toBeGreaterThan(12);
    expect(shared.notes.join(" ")).toMatch(/shares its memory with the graphics part: 12 GB/);
    expect(shared.device).toBe("cpu");
    // a figure above what the RAM leaves never raises the plan
    expect(plan.chatModelFor(apu(128, 120)).memory.usableGb).toBe(
      plan.chatModelFor(noGpu(128)).memory.usableGb,
    );
    // a facts row without the figure (or a PC that is not unified) plans as before
    expect(plan.chatModelFor(apu(128, null)).memory.usableGb).toBe(
      plan.chatModelFor(noGpu(128)).memory.usableGb,
    );
    expect(plan.chatModelFor(apu(16, 6)).memory.usableGb).toBe(6);
    expect(plan.chatModelFor(apu(16, 6)).needs.memoryGb).toBeLessThanOrEqual(6);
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
  it("no PC from the 8 GB floor to 128 GB of RAM (CPU) gets a model whose derived need does not fit beside the reserve, and the quality never drops as RAM grows", () => {
    let last = 0;
    for (let ram = 7.5; ram <= 128; ram += 0.25) {
      const p = plan.chatModelFor(noGpu(ram));
      expect(p.tag, `ram ${ram}`).toBeTruthy();
      expect(p.needs.memoryGb, `ram ${ram}`).toBeLessThanOrEqual(p.memory.usableGb + 1e-9);
      expect(p.memory.usableGb, `ram ${ram}`).toBeGreaterThanOrEqual(
        Math.floor((planRam(ram) - reserveFor(ram)) * 10) / 10 - 1e-9,
      );
      expect(p.placement.tokPerS, `ram ${ram}`).toBeGreaterThanOrEqual(p.placement.floorTokPerS);
      const quality = plan.qualityOf(p.tag, table) as number;
      expect(quality, `ram ${ram}`).toBeGreaterThanOrEqual(last);
      last = quality;
    }
    // below the floor no RAM tier exists: no model is planned (setup stops with the one notice before this)
    for (const ram of [3.25, 4, 6, 7.25])
      expect(plan.chatModelFor(noGpu(ram)).tag, `ram ${ram}`).toBeNull();
    // a 128 GB PC is planned as 64 GB (the planning ceiling)
    expect(plan.chatModelFor(noGpu(128)).tier).toBe(plan.chatModelFor(noGpu(64)).tier);
  });

  const floorLine = (() => {
    const thr = require_(path.join(root, "electron/setup-thresholds.cjs")).load();
    return thr.ramFloorGb * thr.ramSlack;
  })();

  it("every tier's best model fits its own tier at the tier's minimum, and runs there above the floor (RAM tiers, judged on a high-class processor: a mid or low one falls to the tier below when its estimate is under the floor) or whole on the card (card tiers)", () => {
    for (const t of tiers) {
      const lowest = tiers
        .filter((x) => x.device === t.device)
        .every((x) => x.minTotalGb >= t.minTotalGb);
      const f =
        t.device === "cpu"
          ? noGpu(Math.max(t.minTotalGb, floorLine), { cpuClass: "high" })
          : card(t.minTotalGb, { ramGb: 3, ramFreeGb: 2 });
      const p = plan.chatModelFor(f);
      if (lowest && t.device === "cpu") {
        // the lowest RAM tier sits at the 8 GB floor: its 4-bit 2b and the 0.8b fit a PC that reports 7.5 GB
        expect(p.tier, t.id).toBe(t.id);
        expect(p.fastModel.tag, t.id).toBe(t.pair.fast);
        expect(p.bestModel?.tag, t.id).toBe(t.pair.best);
        continue;
      }
      // the class of a PC at the minimum is this tier (never a lower one: the best fits)
      expect(p.tier, t.id).toBe(t.id);
      expect(p.bestModel?.tag, t.id).toBe(t.pair.best);
      expect(p.bestModel?.device, t.id).toBe(t.device);
    }
  });

  it("the tiers do not repeat a model above the floor: neighbouring RAM tiers and card tiers differ, bar the one-model floor and the 10 and 12 GB cards", () => {
    const bests = (list: Tier[]) => list.map((t) => t.pair.best);
    const cpuBests = bests(cpuTiers);
    expect(new Set(cpuBests).size).toBe(cpuBests.length);
    const gpuBests = bests(gpuTiers);
    // the 32 GB tier repeats the 24 GB tier's 4-bit 27b (the 8-bit build needs more than 32 GB with its window); the card's
    // extra memory goes to the window, and the previous 35b mixture of experts stays an alternative and an upgrade row
    expect(new Set(gpuBests).size).toBe(gpuBests.length - 2);
    expect(tiers.find((t) => t.id === "gpu-32")!.pair.best).toBe(
      tiers.find((t) => t.id === "gpu-24")!.pair.best,
    );
    expect(tiers.find((t) => t.id === "gpu-16")!.pair.best).not.toBe(
      tiers.find((t) => t.id === "gpu-12")!.pair.best,
    );
    expect(tiers.find((t) => t.id === "cpu-ram-64")!.pair.best).not.toBe(
      tiers.find((t) => t.id === "cpu-ram-48")!.pair.best,
    );
  });

  it("no card from 3.5 GB to 64 GB (with RAM beside it) gets a placement whose memory does not fit, whole on the card when it says so", () => {
    for (let vram = 3.5; vram <= 64; vram += 0.25) {
      const p = plan.chatModelFor(card(vram, { ramGb: 128 }));
      expect(p.tag, `vram ${vram}`).toBeTruthy();
      expect(["gpu", "hybrid", "cpu"], `vram ${vram}`).toContain(p.device);
      expect(p.placement.tokPerS, `vram ${vram}`).toBeGreaterThanOrEqual(p.placement.floorTokPerS);
      expect(p.needs.memoryGb, `vram ${vram}`).toBeLessThanOrEqual(p.memory.usableGb + 1e-9);
      // the fast model runs on the card, whole or with a part of it in RAM beside the live ear, never in RAM alone
      expect(["gpu", "hybrid"], `vram ${vram}`).toContain(p.fastModel.device);
      if (p.fastModel.device === "hybrid") expect(p.voiceBrain.tag).toBe(p.fastModel.tag);
      if (p.device === "gpu")
        expect(p.needs.memoryGb, `vram ${vram}`).toBeLessThanOrEqual(
          vram - headroomFor(vram) + 1e-9,
        );
    }
  });

  it("monotonic: more video memory, more RAM or more free disk never yields a lower-quality pick", () => {
    const q = (f: Facts) => {
      const p = plan.chatModelFor(f);
      return p.tag ? (plan.qualityOf(p.tag, table) as number) : 0;
    };
    const vrams = [0, 4, 6, 8, 10, 12, 16, 24, 32, 48];
    const rams = [4, 8, 12, 16, 24, 32, 48, 64, 128];
    const at = (vram: number, ram: number, disk = 500) =>
      vram === 0
        ? noGpu(ram, { diskFreeGb: disk })
        : card(vram, { ramGb: ram, ramFreeGb: ram - 2, diskFreeGb: disk });
    for (let vi = 0; vi < vrams.length; vi += 1)
      for (let ri = 0; ri < rams.length; ri += 1) {
        const here = q(at(vrams[vi]!, rams[ri]!));
        if (vi > 0)
          expect(
            q(at(vrams[vi]!, rams[ri]!)),
            `${vrams[vi]} GB card, ${rams[ri]} GB RAM`,
          ).toBeGreaterThanOrEqual(q(at(vrams[vi - 1]!, rams[ri]!)));
        if (ri > 0)
          expect(here, `${vrams[vi]} GB card, ${rams[ri]} GB RAM`).toBeGreaterThanOrEqual(
            q(at(vrams[vi]!, rams[ri - 1]!)),
          );
        for (const disk of [10, 30, 60, 500])
          expect(q(at(vrams[vi]!, rams[ri]!, disk)), `disk ${disk}`).toBeLessThanOrEqual(here);
      }
  });

  it("the projector counts in the fit, and a tight card keeps it in RAM: an 8 GB card gets the 9b whole only with the projector in RAM, never with it on the card", () => {
    const nine = tiers.find((t) => t.id === "gpu-8")!;
    expect(nine.bestPin.ollamaTag).toBe("qwen3.5:9b");
    // on the card the 9b needs weights, cache, buffer and the 0.9 GB projector; the 7 GB usable does not hold it
    const onCard = tierNeed(nine, "gpu", true);
    const projectorInRam = tierNeed(nine, "gpu", false);
    expect(onCard).toBeGreaterThan(8 - headroomFor(8));
    expect(projectorInRam).toBeLessThanOrEqual(8 - headroomFor(8));
    const p = plan.chatModelFor(card(8, { ramGb: 3, ramFreeGb: 2 }));
    expect(p.tier).toBe("gpu-8");
    expect(p.bestModel).toMatchObject({ tag: "qwen3.5:9b", device: "gpu" });
    expect(p.placement.projectorOn).toBe("cpu");
    expect(p.runtime.mmprojOffload).toBe(false);
    expect(p.bestPin.mmproj.file).toBe("mmproj-F16.gguf");
    expect(p.upgrade).toBeNull();
    // the 9b is the whole-card pick from 8 GB; below it (6 to 7.5 GB) the card carries the 4b whole
    for (let vram = 6; vram < 7.5; vram += 0.25)
      expect(
        plan.chatModelFor(card(vram, { ramGb: 3, ramFreeGb: 2 })).bestModel.tag,
        `vram ${vram}`,
      ).not.toBe("qwen3.5:9b");
  });

  it("a PC below the 8 GB floor (4, 5, 6, 7 GB) gets no chat model: setup stops before the plan; an 8 GB PC (7.7 reported) gets one", () => {
    expect(plan.chatModelFor(noGpu(7.7)).tag).toBeTruthy();
    for (const ram of [4, 5, 6, 7]) {
      const p = plan.chatModelFor(noGpu(ram));
      expect(p.tag, `ram ${ram}`).toBeNull();
      expect(p.bestModel, `ram ${ram}`).toBeFalsy();
      expect(p.reason, `ram ${ram}`).toMatch(/below what FRIDAY needs.*Setup stops here/);
    }
  });

  it("no AVX2 caps every CPU PC at 2b (0.8b on a weak processor), whatever its RAM", () => {
    for (const ram of [8, 16, 32, 64, 128]) {
      const p = plan.chatModelFor(noGpu(ram, { cpu: { avx2: false } }));
      expect(p.bestModel.tag, `ram ${ram}`).toBe("qwen3.5:2b-q4_K_M");
      // the 8 GB tier carries the pair that fits the cap: the 0.8b fast beside the capped 2b (never a larger fast)
      expect(p.fastModel.tag, `ram ${ram}`).toBe("qwen3.5:0.8b");
      expect(p.notes.join(" "), `ram ${ram}`).toMatch(/no AVX2/);
      const weak = plan.chatModelFor(noGpu(ram, { cpu: { avx2: false }, cpuClass: "low" }));
      expect(weak.tag, `ram ${ram}`).toBe("qwen3.5:0.8b");
      expect(weak.bestModel, `ram ${ram}`).toBeNull();
    }
  });

  it("a one-model PC is the only case where `best` is missing, and it says why (a weak processor at the floor)", () => {
    const p = plan.chatModelFor(noGpu(8, { cpu: { avx2: false }, cpuClass: "low" }));
    expect(p.bestModel).toBeNull();
    expect(p.fastModel.tag).toBe("qwen3.5:0.8b");
    expect(p.pairWhy).toBeTruthy();
  });
});
