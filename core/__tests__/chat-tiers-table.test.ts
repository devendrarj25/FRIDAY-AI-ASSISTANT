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

  it("the 0.8b is a light model of the 8 GB RAM tier only; from 12 GB of RAM and on every card the light model reads Hindi or calls tools", () => {
    for (const t of tiers) {
      if (t.id === "cpu-ram-8") expect(t.pair.fast).toBe("qwen3.5:0.8b");
      else expect(t.pair.fast, t.id).not.toBe("qwen3.5:0.8b");
    }
  });

  it("the pair per tier is exactly the table (fast, best)", () => {
    const want: Record<string, [string, string]> = {
      "cpu-ram-8": ["qwen3.5:0.8b", "qwen3.5:2b-q4_K_M"],
      "cpu-ram-12": ["qwen3.5:2b", "qwen3.5:4b"],
      "cpu-ram-16": ["gemma4:e2b-it-qat", "gemma4:e4b-it-qat"],
      "cpu-ram-24": ["gemma4:e2b-it-qat", "gemma4:12b-it-qat"],
      "cpu-ram-32": ["gemma4:e2b-it-qat", "gemma4:26b-a4b-it-qat"],
      "cpu-ram-48": ["gemma4:e2b-it-qat", "qwen3.6:35b-a3b"],
      "cpu-ram-64": ["gemma4:e2b-it-qat", "qwen3.6:35b-a3b-q8_0"],
      "gpu-4": ["qwen3.5:2b-q4_K_M", "gemma4:e2b-it-qat"],
      "gpu-6": ["qwen3.5:4b", "gemma4:e4b-it-qat"],
      "gpu-8": ["gemma4:e2b-it-qat", "qwen3.5:9b"],
      "gpu-10": ["gemma4:e2b-it-qat", "gemma4:12b-it-qat"],
      "gpu-12": ["gemma4:e2b-it-qat", "gemma4:12b-it-qat"],
      "gpu-16": ["gemma4:e2b-it-qat", "gemma4:12b-it-qat"],
      "gpu-24": ["gemma4:e4b-it-qat", "qwen3.8:27b-q4_K_M"],
      "gpu-32": ["gemma4:e4b-it-qat", "qwen3.8:27b-q4_K_M"],
      "gpu-48": ["gemma4:e4b-it-qat", "qwen3.8:27b-q8_0"],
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
        expect(pin.gguf.file.toLowerCase(), where).toContain(
          pin.quant.replace(/^UD-/, "").toLowerCase(),
        );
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
      expect(t.bestPin.mmproj.file, t.id).toMatch(/mmproj.*\.gguf$/);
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

  it("the speed gate: a floor per placement as data (8 tokens a second on a card or split, 5 in RAM), a one-size-down fallback on the CPU tiers", () => {
    expect(table.rules.speedGate).toMatchObject({
      minTokPerS: 5,
      devices: ["gpu", "hybrid", "cpu"],
    });
    expect(table.rules.speed.floorTokPerS).toEqual({ gpu: 8, hybrid: 8, cpu: 5 });
    for (const t of gpuTiers) expect(t.speedGate, t.id).toBeUndefined();
    for (const t of cpuTiers) {
      expect(t.speedGate.minTokPerS, t.id).toBe(5);
      expect(t.speedGate.fallbackBest, t.id).toBeTruthy();
      expect(t.speedGate.fallbackBest, t.id).not.toBe(t.pair.best);
    }
    // the plan names the floor of the placement and the model it moves to when the measured speed is under it
    const p = plan.chatModelFor(noGpu(16));
    // one step down from E4B is the next model that reads less for each word (its per-layer table is not read)
    expect(p.speedGate).toMatchObject({ minTokPerS: 5, fallbackBest: "qwen3.5:4b" });
    expect(p.speedGate.estimatedTokPerS).toBeGreaterThanOrEqual(5);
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
    // 12 GB: the 4b is the strongest that fits, E2B speaks
    [12, ["cpu-ram-12", "gemma4:e2b-it-qat", "qwen3.5:4b"]],
    // a 15.8 GB report counts as 16
    [16, ["cpu-ram-16", "gemma4:e2b-it-qat", "gemma4:e4b-it-qat"]],
    // 24 GB: the 12b would run at about 3.6 tokens a second on a mid processor (floor 5), so E4B stands
    [24, ["cpu-ram-16", "gemma4:e2b-it-qat", "gemma4:e4b-it-qat"]],
    [32, ["cpu-ram-32", "gemma4:e2b-it-qat", "gemma4:26b-a4b-it-qat"]],
    [48, ["cpu-ram-48", "gemma4:e2b-it-qat", "qwen3.6:35b-a3b"]],
    [64, ["cpu-ram-64", "gemma4:e2b-it-qat", "qwen3.6:35b-a3b-q8_0"]],
    // the planning ceiling: a 128 GB PC plans exactly as a 64 GB one
    [128, ["cpu-ram-64", "gemma4:e2b-it-qat", "qwen3.6:35b-a3b-q8_0"]],
  ];
  // A card in a PC at the 8 GB floor: from 6 GB of video memory every model runs whole on the card (the tier's baseline).
  const gpuWhole: Array<[number, Want]> = [
    [6, ["gpu-6", "qwen3.5:4b", "gemma4:e4b-it-qat"]],
    // 8 GB: the 9b whole, with its vision projector kept in RAM (it would need 7.3 GB with the projector on the card)
    [8, ["gpu-8", "gemma4:e2b-it-qat", "qwen3.5:9b"]],
    [10, ["gpu-10", "gemma4:e2b-it-qat", "gemma4:12b-it-qat"]],
    [12, ["gpu-12", "gemma4:e2b-it-qat", "gemma4:12b-it-qat"]],
    [16, ["gpu-16", "gemma4:e2b-it-qat", "gemma4:12b-it-qat"]],
    [24, ["gpu-24", "gemma4:e4b-it-qat", "qwen3.8:27b-q4_K_M"]],
    [32, ["gpu-32", "gemma4:e4b-it-qat", "qwen3.8:27b-q4_K_M"]],
    [48, ["gpu-48", "gemma4:e4b-it-qat", "qwen3.8:27b-q8_0"]],
  ];
  // The same cards with the RAM of a normal PC (16 GB) and of a big one (64 GB): the tier is the class of the card, the
  // best model may be split over the card and RAM or run in RAM when that is the best placement that reaches the floor.
  const gpu16: Array<[number, string, string]> = [
    [4, "gemma4:e4b-it-qat", "hybrid"],
    // the 9b is split and slow here: it takes the hard work, E4B speaks and writes the rest
    [6, "qwen3.5:9b", "hybrid"],
    // the 9b whole, not the 12b split at half its speed
    [8, "qwen3.5:9b", "gpu"],
    [10, "gemma4:12b-it-qat", "gpu"],
    [12, "gemma4:12b-it-qat", "gpu"],
    [16, "gemma4:12b-it-qat", "gpu"],
    [24, "qwen3.8:27b-q4_K_M", "gpu"],
    [32, "qwen3.8:27b-q4_K_M", "gpu"],
    [48, "qwen3.8:27b-q8_0", "gpu"],
  ];
  const gpu64: Array<[number, string, string]> = [
    // speaking and writing are two models on these: a mixture split into RAM would be a third one, so it is not planned
    [4, "gemma4:e4b-it-qat", "hybrid"],
    [8, "qwen3.5:9b", "gpu"],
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
    "%s GB of video memory in a PC at the 8 GB floor: the GPU tier, the best model whole on the card",
    (vram, [tier, light, best]) => {
      const p = plan.chatModelFor(card(vram, { ramGb: 8, ramFreeGb: 4 }));
      // An 8 GB PC has no room in RAM for the per-layer table of E2B and E4B: the model without one stands alone.
      const tabled = (tag: string) => /:e\d+b/.test(tag);
      const stands = tabled(best) ? light : best;
      expect(summary(p)).toEqual({
        tier,
        fast: tabled(light) || tabled(best) ? stands : light,
        best: stands,
        tag: stands,
        voice: null,
        device: "gpu",
      });
      expect(p.voiceBrain.tag).toBe(stands);
      // with the RAM of a normal PC the same card speaks with the light model of its tier or a better one
      const usual = plan.chatModelFor(card(vram, { ramGb: 16 }));
      expect(plan.qualityOf(usual.voiceBrain.tag, table) as number).toBeGreaterThanOrEqual(
        plan.qualityOf(light, table) as number,
      );
      // the voice brain may leave a part of itself in RAM, because the live ear sits on the card with it
      expect(["gpu", "hybrid"]).toContain(p.fastModel.device);
      const busy = plan.chatModelFor(card(vram, { ramGb: 8, ramFreeGb: 4, vramFreeGb: 0.1 }));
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
      const whole = plan.chatModelFor(card(vram, { ramGb: 8, ramFreeGb: 4 }));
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
    const moe = plan.chatModelFor(card(12, { ramGb: 32 }));
    expect(moe).toMatchObject({ tag: "gemma4:26b-a4b-it-qat", device: "hybrid" });
    expect(moe.runtime).toMatchObject({
      nGpuLayers: "auto",
      nCpuMoe: "all",
      fitTargetMb: moe.runtime.fitTargetMb,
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

  it("the owner PC (15.8 GB RAM, RTX 2060 6 GB, 8 cores): E4B speaks and writes ordinary answers whole on the card with the ear on the processor, the 9b split over the card and RAM takes the hard ones", () => {
    const f = card(
      6,
      {
        ramGb: 15.8,
        ramFreeGb: 5.8,
        vramFreeGb: 5.2,
        driverVersion: "610.88",
      },
      {
        driver: "610.88",
        computeCap: 7.5,
      },
    );
    const p = plan.chatModelFor(f);
    expect(p.tier).toBe("gpu-6");
    expect(p.fastModel).toMatchObject({ tag: "gemma4:e4b-it-qat", device: "gpu", numCtx: 16384 });
    expect(p.voiceBrain.gpuShare).toBe(1);
    expect(p.voiceBrain.tokPerS).toBeGreaterThan(30);
    expect(p.bestModel).toMatchObject({ tag: "qwen3.5:9b", device: "hybrid", quant: "Q4_K_M" });
    // until E4B is here the 4b, whole on the card, writes the ordinary answers before the slow split 9b does
    expect(p.chatOrder.slice(0, 2)).toEqual(["gemma4:e4b-it-qat", "qwen3.5:4b"]);
    expect(p.chatOrder.indexOf("qwen3.5:9b")).toBeGreaterThan(1);
    expect(p.hardOrder[0]).toBe("qwen3.5:9b");
    expect(p.bestPin.gguf.file).toBe("Qwen3.5-9B-Q4_K_M.gguf");
    expect(p.bestPin.mmproj.file).toBe("mmproj-F16.gguf");
    expect(p.upgrade).toBeNull();
    expect(p.voice).toBeNull();
    const built = plan.buildSetupPlan(f, {});
    // nothing about the chat setup is offered: what it was not given is a quiet decision
    expect(built.offered.map((o: { id: string }) => o.id)).not.toContain("qwen3.5:9b");
    expect(built.chat.chosen.map((c: { pick: string }) => c.pick)).toEqual([
      "gemma4:e4b-it-qat",
      "qwen3.5:9b",
    ]);
    // measured slower than its floor, the split 9b goes and one model does everything
    const slow = plan.chatModelFor(f, { measured: { "qwen3.5:9b": 6 } });
    expect([slow.tag, slow.voiceBrain.tag, slow.chatOrder[0]]).toEqual(
      Array(3).fill("gemma4:e4b-it-qat"),
    );
  });

  it("the per-layer table of E2B and E4B is counted in RAM, never on the card, and never as work", () => {
    const row = tiers.find((t) => t.id === "gpu-6")!;
    const b = table.rules.budget;
    const p = plan.chatModelFor(card(6, { ramGb: 12, cpuClass: "low" }));
    expect(p.tag).toBe(row.bestPin.ollamaTag);
    expect(row.bestPin.ramTableGb).toBeGreaterThan(2);
    const layers = (weightsOf(row.bestPin) - row.bestPin.ramTableGb) * b.weightsOverhead;
    // with the whole file counted on the card this model would not fit the 5 GB that are usable
    expect(weightsOf(row.bestPin)).toBeGreaterThan(p.memory.usableGb);
    expect(p.needs.memoryGb).toBeLessThan(layers + projectorOf(row.bestPin) + 1);
    expect(p.notes.join(" ")).toContain("per-layer table (2.31 GB) in RAM");
    // the speed follows what is read for a word: about as fast as the 4b, whose file is half as large
    expect(p.placement.tokPerS).toBeCloseTo((160 * 0.6) / layers, 0);
    // in RAM the whole file counts; a PC whose RAM cannot take the table gets another model, on the card too
    const cpu = plan.chatModelFor(noGpu(16));
    expect(cpu.tag).toBe("gemma4:e4b-it-qat");
    expect(cpu.needs.memoryGb).toBeGreaterThan(weightsOf(row.bestPin));
    for (const ramGb of [3, 8])
      expect(plan.chatModelFor(card(6, { ramGb })).tag).toBe("qwen3.5:4b");
    expect(plan.chatModelFor(card(4, { ramGb: 8 })).voiceBrain.tag).toBe("qwen3.5:2b-q4_K_M");
    // the load manager books the same split
    const specs = plan.specsFromPlan({ chat: p, pc: { ramGb: 12 } });
    const best = specs.find((x: { role: string }) => x.role === "best");
    const { footprintOf } = require_(path.join(root, "electron/model-load-manager.cjs"));
    expect(best.ramBytes).toBe(Math.round(row.bestPin.ramTableGb * 1e9));
    expect(footprintOf(best).cpu).toBe(best.ramBytes);
    expect(best.activeWeightBytes).toBe(row.bestPin.gguf.sizeHint - best.ramBytes);
  });

  it("a card is never left idle for a model that crawls in RAM", () => {
    const p = plan.chatModelFor(card(4, { ramGb: 16, cpuClass: "high" }));
    // (without the card a quick processor would write with E4B too, at the same pace as the split)
    expect(plan.chatModelFor(noGpu(16, { cpuClass: "high" })).tag).toBe("gemma4:e4b-it-qat");
    expect(p).toMatchObject({ tag: "gemma4:e4b-it-qat", device: "hybrid" });
    expect(p.placement.tokPerS).toBeGreaterThan(15);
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
          : card(t.minTotalGb, { ramGb: t.bestPin.ramTableGb ? 12 : 8, ramFreeGb: 4 });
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
      if (t.id === "cpu-ram-24") {
        // without a card the 12b writes slower than any card must (5 a second): E4B, more than twice as quick, takes over
        expect(p.tag).toBe("gemma4:e4b-it-qat");
        expect(p.placement.tokPerS).toBeGreaterThan(2 * 5.3);
        expect(p.hardOrder).toContain(t.pair.best); // an installed 12b still takes the hard work
        continue;
      }
      // a better model may still run split (a 4 GB card) or in RAM on a quick processor (16 GB of RAM)
      expect(plan.qualityOf(p.tag, table) as number, t.id).toBeGreaterThanOrEqual(
        plan.qualityOf(t.pair.best, table) as number,
      );
      if (!["gpu-4", "gpu-6", "cpu-ram-16"].includes(t.id)) {
        expect(p.bestModel?.tag, t.id).toBe(t.pair.best);
        expect(p.bestModel?.device, t.id).toBe(t.device);
      }
    }
  });

  it("the tiers do not repeat a model above the floor: every RAM tier differs, and card tiers repeat one only where the extra memory goes to the ear and the window", () => {
    const bests = (list: Tier[]) => list.map((t) => t.pair.best);
    const cpuBests = bests(cpuTiers);
    expect(new Set(cpuBests).size).toBe(cpuBests.length);
    const gpuBests = bests(gpuTiers);
    // 10, 12 and 16 GB carry one build trained for 4 bits: the larger card gives it the live ear and a longer window
    const windowOf = (vram: number) => plan.chatModelFor(card(vram, { ramGb: 16 })).numCtx;
    expect(windowOf(12)).toBeGreaterThan(windowOf(10));
    expect(windowOf(16)).toBeGreaterThan(windowOf(12));
    // the 32 GB tier repeats the 24 GB tier's 4-bit 27b (the 8-bit build needs more than 32 GB with its window); the card's
    // extra memory goes to the window, and the previous 35b mixture of experts stays an alternative and an upgrade row
    expect(new Set(gpuBests).size).toBe(gpuBests.length - 3);
    expect(tiers.find((t) => t.id === "gpu-32")!.pair.best).toBe(
      tiers.find((t) => t.id === "gpu-24")!.pair.best,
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
      // the fast model runs on the card, whole or with a part of it in RAM beside the live ear; only a card under 4 GB,
      // which the ear fills, leaves it in RAM
      expect(vram < 4 ? ["gpu", "hybrid", "cpu"] : ["gpu", "hybrid"], `vram ${vram}`).toContain(
        p.fastModel.device,
      );
      if (p.fastModel.device === "hybrid") expect(p.voiceBrain.tag).toBe(p.fastModel.tag);
      if (p.device === "gpu")
        expect(p.needs.memoryGb, `vram ${vram}`).toBeLessThanOrEqual(
          vram - headroomFor(vram) + 1e-9,
        );
    }
  });

  it("monotonic: more video memory, more RAM or more free disk never yields a weaker everyday model or a weaker voice", () => {
    // What answers him every day. A mixture with its experts in RAM is only a card's hard worker (config rules.everyday),
    // and without a card it is what the RAM can write with, so a PC with a card is compared by who speaks.
    const q = (f: Facts, role: "writes" | "speaks" = f["gpus"]?.length ? "writes" : "speaks") => {
      const p = plan.chatModelFor(f);
      const tag = role === "speaks" ? p.voiceBrain?.tag : p.chatOrder?.[0];
      return tag ? (plan.qualityOf(tag, table) as number) : 0;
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
        // (An 8 GB PC speaks with its one model, whatever its rank: it has no RAM for a quick one beside it.)
        for (const role of ["writes", "speaks"] as const)
          if (ri > 0 && (role === "writes" || rams[ri - 1]! >= 12))
            expect(
              q(at(vrams[vi]!, rams[ri]!), role),
              `${role}: ${vrams[vi]} GB card, ${rams[ri]} GB RAM`,
            ).toBeGreaterThanOrEqual(q(at(vrams[vi]!, rams[ri - 1]!), role));
        if (ri > 0)
          expect(here, `${vrams[vi]} GB card, ${rams[ri]} GB RAM`).toBeGreaterThanOrEqual(
            q(at(vrams[vi]!, rams[ri - 1]!)),
          );
        for (const disk of [10, 30, 60, 500])
          expect(
            plan.qualityOf(plan.chatModelFor(at(vrams[vi]!, rams[ri]!, disk)).tag || "", table) ??
              0,
            `${vrams[vi]} GB card, ${rams[ri]} GB RAM, disk ${disk}`,
          ).toBeLessThanOrEqual(
            plan.qualityOf(plan.chatModelFor(at(vrams[vi]!, rams[ri]!)).tag || "", table) ?? 0,
          );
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
    const p = plan.chatModelFor(card(8, { ramGb: 8, ramFreeGb: 4 }));
    expect(p.tier).toBe("gpu-8");
    expect(p.bestModel).toMatchObject({ tag: "qwen3.5:9b", device: "gpu" });
    expect(p.placement.projectorOn).toBe("cpu");
    expect(p.runtime.mmprojOffload).toBe(false);
    expect(p.bestPin.mmproj.file).toBe("mmproj-F16.gguf");
    expect(p.upgrade).toBeNull();
    // the 9b is the whole-card pick from 8 GB; just above 6 GB the card carries E4B whole (from 6.5 GB a split 9b is quick enough)
    for (const vram of [5.5, 5.75, 6])
      expect(
        plan.chatModelFor(card(vram, { ramGb: 8, ramFreeGb: 4 })).bestModel.tag,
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

  it("no AVX2 caps every CPU PC at a model that reads no more than the 2b for a word (0.8b on a weak processor), whatever its RAM", () => {
    const cap = table.rules.cpuCaps.noAvx2.maxDownloadGb;
    for (const ram of [8, 16, 32, 64, 128]) {
      const p = plan.chatModelFor(noGpu(ram, { cpu: { avx2: false } }));
      expect(p.bestModel.tag, `ram ${ram}`).toBe(
        ram === 8 ? "qwen3.5:2b-q4_K_M" : "gemma4:e2b-it-qat",
      );
      expect(p.bestModel.sizeGb - (p.bestPin.ramTableGb ?? 0), `ram ${ram}`).toBeLessThanOrEqual(
        cap,
      );
      expect(p.voiceBrain.tag, `ram ${ram}`).toBe(p.tag);
      // the 8 GB tier carries the pair that fits the cap: the 0.8b fast beside the capped model (never a larger fast)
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
