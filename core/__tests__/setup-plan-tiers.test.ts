/**
 * Setup plan: hardware-aware tiers (config/chat-tiers.json through electron/setup-plan.cjs). From a 4 GB laptop to a
 * 64 GB / 24 GB workstation: the model, its context window, the fast voice twin, the CPU caps, Vulkan cards, the
 * fingerprint. Pure facts in, plan out: no hardware, no network, no real disk.
 */
import { describe, expect, it, afterAll } from "vitest";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";
import { seedResolved } from "./helpers/resolved-fixture";
import { base, noGpu, nvidia, other, type Facts } from "./helpers/synthetic-pcs";

const resolvedFixture = seedResolved();
afterAll(() => resolvedFixture.restore());

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const plan = require_(path.join(root, "electron/setup-plan.cjs"));
const tiersFile = JSON.parse(readFileSync(path.join(root, "config/chat-tiers.json"), "utf8"));
const PIN = {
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
};
const deps = (extra: Record<string, unknown> = {}) => ({ llamaPin: PIN, ...extra });

describe("tiny and big PCs get the best model that fits their total memory", () => {
  it("below the 8 GB floor (3, 4, 5, 6, 7 GB) no chat model is planned and the reason is the one below-floor text; 8 GB (7.7 reported) is the lowest tier", () => {
    for (const ram of [3, 4, 5, 6, 7]) {
      const p = plan.chatModelFor(noGpu(ram));
      expect(p.tag, `ram ${ram}`).toBeNull();
      expect(p.reason, `ram ${ram}`).toMatch(
        new RegExp(`${ram} GB of RAM, the floor is 8 GB.*Setup stops here`),
      );
    }
    // 7.7 GB is what an 8 GB PC reports: it is at the floor and gets a working small pair on the CPU
    for (const ram of [7.5, 7.7, 8]) {
      const p = plan.chatModelFor(noGpu(ram));
      expect(p.tier, `ram ${ram}`).toBe("cpu-ram-8");
      expect(p.tag, `ram ${ram}`).toBe("qwen3.5:2b-q4_K_M");
      expect(p.fastModel.tag, `ram ${ram}`).toBe("qwen3.5:0.8b");
      expect(p.needs.memoryGb).toBeLessThanOrEqual(p.memory.usableGb);
    }
    // 12 GB takes the 4b, 15.8 GB (a 16 GB PC) Gemma 4 E4B
    expect(plan.chatModelFor(noGpu(11.8)).tier).toBe("cpu-ram-12");
    expect(plan.chatModelFor(noGpu(11.8)).tag).toBe("qwen3.5:4b");
    expect(plan.chatModelFor(noGpu(15.8)).tag).toBe("gemma4:e4b-it-qat");
    expect(plan.chatModelFor(noGpu(16)).tier).toBe("cpu-ram-16");
  });

  it("every CPU RAM size from the 8 GB floor to 128 GB gets a model whose memory fits, and the model never shrinks as RAM grows", () => {
    const quality = (tag: string) => plan.qualityOf(tag, tiersFile) as number;
    let last = 0;
    for (const ram of [7.7, 8, 10, 12, 16, 24, 32, 48, 64, 96, 128]) {
      const p = plan.chatModelFor(noGpu(ram));
      expect(p.tag, `ram ${ram}`).toBeTruthy();
      expect(p.needs.memoryGb).toBeLessThanOrEqual(p.memory.usableGb);
      expect(quality(p.tag)).toBeGreaterThanOrEqual(last);
      last = quality(p.tag);
    }
  });

  it("a small PC gets a small context window (4k below 9 GB, 8k below 15 GB) and a 16 GB PC more", () => {
    expect(plan.chatModelFor(noGpu(7.7)).numCtx).toBe(4096);
    expect(plan.chatModelFor(noGpu(8)).numCtx).toBe(4096);
    expect(plan.chatModelFor(noGpu(12)).numCtx).toBe(8192);
    expect(plan.chatModelFor(noGpu(15.8, { cpuClass: "high" })).numCtx).toBeGreaterThanOrEqual(
      8192,
    );
    expect(plan.chatModelFor(noGpu(32)).numCtx).toBeGreaterThanOrEqual(16384);
  });

  it("a mixture-of-experts CPU tier is marked estimated, a dense one is not", () => {
    expect(plan.chatModelFor(noGpu(32)).estimated).toBe(true);
    expect(plan.chatModelFor(noGpu(16)).estimated).toBe(false);
  });

  it("gpu-4 is reachable by the real table: a 4 GB card in a PC with almost no RAM gets the 4-bit 2b whole on the GPU, because the per-layer table of E2B has no room in that RAM", () => {
    const p = plan.chatModelFor(nvidia(4, 3.9, { ramGb: 3, ramFreeGb: 1.5 }));
    expect(p.placement.kind).toBe("gpu");
    expect(p.needs.memoryGb).toBeLessThanOrEqual(4 - 1);
    expect(p.tier).toBe("gpu-4");
    expect(p.tag).toBe("qwen3.5:2b-q4_K_M");
    expect(p.voiceBrain.tag).toBe("qwen3.5:2b-q4_K_M");
    expect(p.device).toBe("gpu");
    expect(p.voice).toBeNull();
    // with the RAM of a normal PC the same card speaks with E2B and writes with E4B split over the card and RAM
    const usual = plan.chatModelFor(nvidia(4, 3.9, { ramGb: 16, ramFreeGb: 12 }));
    expect(usual.voiceBrain).toMatchObject({ tag: "gemma4:e2b-it-qat", device: "gpu" });
    expect(usual).toMatchObject({ tag: "gemma4:e4b-it-qat", device: "hybrid", tier: "gpu-4" });
  });

  it("a 24 GB card takes the 27b whole on the GPU, and with more RAM it stays whole (qwen3.8 outranks the 35b mixture of experts); a 32 GB card takes the same 27b whole", () => {
    expect(plan.chatModelFor(nvidia(24, 23, { ramGb: 8, ramFreeGb: 5 })).tag).toBe(
      "qwen3.8:27b-q4_K_M",
    );
    const split = plan.chatModelFor(nvidia(24, 23, { ramGb: 64, ramFreeGb: 50 }));
    // qwen3.8 ranks above the 35b mixture of experts (family factor 1.1), so the 27b stays whole on the card
    expect(split.tag).toBe("qwen3.8:27b-q4_K_M");
    expect(split.device).toBe("gpu");
    expect(split.tier).toBe("gpu-24");
    const p = plan.chatModelFor(nvidia(32, 31));
    expect(p.tag).toBe("qwen3.8:27b-q4_K_M");
    expect(p.tier).toBe("gpu-32");
  });

  it("several graphics cards stay single-card and say so", () => {
    const f = nvidia(12, 11);
    f["gpus"].push({
      vendor: "nvidia",
      name: "Second card",
      vramGb: 8,
      integrated: false,
      unifiedMemory: false,
      computeCap: 7.5,
      driver: "560.94",
    });
    const p = plan.chatModelFor(f);
    expect(p.tag).toBe("gemma4:12b-it-qat");
    expect(p.notes.join(" ")).toMatch(/only the largest one/);
  });
});

describe("the free memory warns and never changes the plan", () => {
  it("a busy PC keeps the same tag, window, twin and action", () => {
    for (const f of [noGpu(16), nvidia(12, 11), nvidia(6, 5.5)]) {
      const busy = structuredClone(f);
      busy["ramFreeGb"] = 0.6;
      if (busy["vramFreeGb"]) busy["vramFreeGb"] = 0.4;
      const a = plan.buildSetupPlan(f, deps());
      const b = plan.buildSetupPlan(busy, deps());
      for (const key of ["tag", "numCtx", "action", "tier"])
        expect(b.chat[key]).toEqual(a.chat[key]);
      expect(b.chat.voice).toEqual(a.chat.voice);
      expect(b.chat.warn).toBeTruthy();
    }
  });
});

describe("NVIDIA floors follow Ollama's rule (docs.ollama.com/gpu, read 2026-11-28)", () => {
  it("compute capability 5.0 and driver 550 qualify; 5.0 to 6.2 needs driver 570", () => {
    expect(
      plan.chatModelFor(nvidia(8, 7, {}, { computeCap: 8.6, driver: "550.54" })).device,
    ).not.toBe("cpu");
    expect(plan.chatModelFor(nvidia(8, 7, {}, { computeCap: 8.6, driver: "549.99" })).device).toBe(
      "cpu",
    );
    expect(
      plan.chatModelFor(nvidia(8, 7, {}, { computeCap: 6.1, driver: "572.16" })).device,
    ).not.toBe("cpu");
    const old = plan.chatModelFor(nvidia(8, 7, {}, { computeCap: 6.1, driver: "560.94" }));
    expect(old.device).toBe("cpu");
    expect(old.reason).toMatch(/older than 570/);
    expect(
      plan.chatModelFor(nvidia(8, 7, {}, { computeCap: 5.0, driver: "570.10" })).device,
    ).not.toBe("cpu");
    expect(plan.chatModelFor(nvidia(8, 7, {}, { computeCap: 3.5, driver: "570.10" })).device).toBe(
      "cpu",
    );
    expect(
      plan.chatModelFor(nvidia(8, 7, {}, { computeCap: 3.5, driver: "570.10" })).reason,
    ).toMatch(/below 5/);
  });
});

describe("dedicated AMD and Intel cards run chat through Vulkan, estimated", () => {
  it.each(["amd", "intel"] as const)(
    "a dedicated %s card with 8 GB gets a GPU tier on Vulkan",
    (vendor) => {
      // little RAM beside the card: the model runs whole on it, with 6.5 GB usable (1.5 GB kept for the desktop)
      const p = plan.chatModelFor(other(vendor, 8, {}, { ramGb: 3, ramFreeGb: 1.5 }));
      expect(p.device).toBe("gpu");
      expect(p.backend).toBe("vulkan");
      expect(p.estimated).toBe(true);
      expect(p.memory.usableGb).toBe(6.5);
      expect(p.needs.memoryGb).toBeLessThanOrEqual(p.memory.usableGb);
      // with the RAM of a normal PC the card and RAM carry a larger model together, still through Vulkan
      const roomy = plan.chatModelFor(other(vendor, 8));
      expect(roomy.backend).toBe("vulkan");
      expect(["gpu", "hybrid"]).toContain(roomy.device);
      expect(p.notes.join(" ")).toMatch(/Vulkan/);
    },
  );

  it("below 6 GB, a unified-memory APU, an integrated part and a missing Vulkan driver all stay on the CPU", () => {
    expect(plan.chatModelFor(other("amd", 4)).device).toBe("cpu");
    expect(plan.chatModelFor(other("amd", 16, { unifiedMemory: true })).device).toBe("cpu");
    expect(
      plan.chatModelFor(other("intel", 16, { integrated: true, unifiedMemory: true })).device,
    ).toBe("cpu");
    expect(plan.chatModelFor(other("amd", 16, {}, { vulkan: false })).device).toBe("cpu");
    expect(plan.chatModelFor(other("amd", 4)).reason).toMatch(/below the 6 GB/);
  });

  it("an APU's carve-out is never read as video memory, even with a large figure", () => {
    const apu = other("amd", 16, { unifiedMemory: true }, { ramGb: 32, ramFreeGb: 24 });
    const p = plan.buildSetupPlan(apu, deps());
    expect(p.chat.device).toBe("cpu");
    expect(p.chat.backend).toBe("cpu");
  });
});

describe("num_ctx comes from the memory left, the native window and the device", () => {
  it("the window is a ladder step, grows with room, and CPU PCs stop at 16k", () => {
    const ladder: number[] = tiersFile.rules.numCtx.ladder;
    for (const f of [
      noGpu(16),
      noGpu(64),
      noGpu(128),
      nvidia(6, 5),
      nvidia(12, 11),
      nvidia(24, 23),
      nvidia(48, 47),
    ]) {
      const p = plan.chatModelFor(f);
      expect(ladder).toContain(p.numCtx);
      // RAM caps by the PC's total RAM: 16k, 32k from 32 GB, 64k from 48 GB (the processor reads the prompt slowly)
      const cap = f["ramGb"] >= 48 ? 65536 : f["ramGb"] >= 32 ? 32768 : 16384;
      if (p.device !== "gpu") expect(p.numCtx).toBeLessThanOrEqual(cap);
    }
    // Gemma 4 12B speaks here too: its window is what fits beside the live ear, not beside an empty card.
    expect(plan.chatModelFor(nvidia(12, 11)).numCtx).toBe(32768);
    expect(plan.chatModelFor(nvidia(12, 11), { earVramGb: 0.01 }).numCtx).toBe(65536);
    expect(plan.chatModelFor(nvidia(6, 5)).numCtx).toBe(16384);
    expect(plan.chatModelFor(noGpu(16)).numCtx).toBe(16384);
    expect(plan.chatModelFor(noGpu(32)).numCtx).toBe(32768);
    expect(plan.chatModelFor(noGpu(64)).numCtx).toBe(65536);
  });

  it("a row that carries no key-value figure falls back to the conservative default", () => {
    const tiers = structuredClone(tiersFile);
    for (const t of tiers.tiers) {
      delete t.kvKbPerToken;
      delete t.bestPin.kvKbPerToken;
      delete t.fastPin.kvKbPerToken;
    }
    const withKv = plan.chatModelFor(nvidia(12, 11)).numCtx;
    const without = plan.chatModelFor(nvidia(12, 11), { tiers }).numCtx;
    expect(without).toBeLessThan(withKv);
  });

  it("the recorded Ollama window is the plan's window (the config default 8192 only when no plan exists)", () => {
    expect(tiersFile.ollamaSettings.options.num_ctx).toBe(8192);
    for (const f of [noGpu(16), nvidia(24, 23)]) {
      const p = plan.buildSetupPlan(f, deps());
      expect(p.chat.settings.options.num_ctx).toBe(p.chat.numCtx);
      expect(p.chat.runtime.numCtx).toBe(p.chat.numCtx);
      expect(p.chat.numCtx).toBe(plan.chatModelFor(f).numCtx);
    }
    // below the floor there is no chat plan and so no window (the default stays)
    expect(plan.buildSetupPlan(noGpu(4), deps()).chat.numCtx ?? null).toBeNull();
    expect(plan.buildSetupPlan(noGpu(16), deps()).chat.numCtx).toBe(16384);
  });
});

describe("only two chat models per PC: there is no voice twin", () => {
  it("no tier row names a twin, and no PC plans one", () => {
    for (const t of tiersFile.tiers) expect(t, t.id).not.toHaveProperty("voice");
    for (const f of [
      noGpu(5),
      noGpu(8),
      noGpu(16),
      noGpu(32),
      nvidia(4, 3.9),
      nvidia(6, 5),
      nvidia(16, 15),
    ]) {
      const p = plan.chatModelFor(f);
      expect(p.voice).toBeNull();
      expect(p).not.toHaveProperty("voiceWhy");
    }
    expect(plan.buildSetupPlan(noGpu(16), deps()).chat.voice).toBeNull();
  });

  it("voiceModelTags lists the fast models the quick spoken lane may use: voice.tags plus every tier's fast pick", () => {
    const tags: string[] = plan.voiceModelTags();
    expect(tags.slice(0, tiersFile.voice.tags.length)).toEqual(tiersFile.voice.tags);
    const fastTags = tiersFile.tiers.map((t: any) => t.pair.fast);
    expect(fastTags.length).toBeGreaterThan(0);
    for (const tag of fastTags) expect(tags).toContain(tag.toLowerCase());
    expect(
      plan.voiceModelTags({
        tiers: { tiers: [{ pair: { fast: "X:1b" } }], voice: { tags: ["y:2b", "Y:2B"] } },
      }),
    ).toEqual(["y:2b", "x:1b"]);
    expect(plan.voiceModelTags({ tiers: { tiers: [] } })).toEqual([]);
  });
});

describe("a tight disk never lets a card cost the PC its better chat model", () => {
  const GIB = 1024 ** 3;
  const tight = (f: Facts, free = 8) =>
    plan.buildSetupPlan(
      { ...f, diskFreeGb: free },
      deps({
        root: path.join(root, "testing", "setup-plan-tiers-tight-root"),
        exists: () => false,
        statfs: () => ({ bsize: 4096, bavail: Math.floor((free * GIB) / 4096) }),
        installedModels: [],
      }),
    );

  it("the better model that fits alone beats the pair of the card's tier: a 4 GB card with 12 GB of RAM gets the 4b, like the same PC without a card", () => {
    const withCard = plan.chatModelFor(nvidia(4, 3.5, { ramGb: 12, ramFreeGb: 8, diskFreeGb: 8 }), {
      diskReserveGb: 2.64,
    });
    const without = plan.chatModelFor(noGpu(12, { ramFreeGb: 8, diskFreeGb: 8 }), {
      diskReserveGb: 2.64,
    });
    expect(without.tag).toBe("qwen3.5:4b");
    expect(withCard.tag).toBe("qwen3.5:4b");
    // the pair does not fit the disk, so the 4b is its own fast model (one model, pulled once)
    expect(withCard.fastModel.tag).toBe("qwen3.5:4b");
  });

  it("the large GPU llama.cpp build gives way to the small Vulkan build when the disk would otherwise cost the chat model", () => {
    const card = tight(nvidia(4, 3.5, { ramGb: 12, ramFreeGb: 8 }), 7.25);
    const none = tight(noGpu(12, { ramFreeGb: 8 }), 7.25);
    expect(card.chat.tag).toBe(none.chat.tag);
    expect(card.llama.install.backend).toBe("vulkan");
    expect(card.llama.skipped.map((s: { backend: string }) => s.backend)).toContain("cuda");
    // also where not even the smallest model would be left beside the big build
    for (const free of [4.5, 5, 5.5]) {
      const small = tight(nvidia(4, 3.5, { ramGb: 12, ramFreeGb: 8 }), free);
      expect(small.chat.tag, `${free} GB free`).toBe(
        tight(noGpu(12, { ramFreeGb: 8 }), free).chat.tag,
      );
      expect(small.chat.tag, `${free} GB free`).toBeTruthy();
    }
    // with room on the disk the card keeps its CUDA build
    const roomy = plan.buildSetupPlan(
      nvidia(4, 3.5, { ramGb: 12, ramFreeGb: 8, diskFreeGb: 200 }),
      deps(),
    );
    expect(roomy.llama.install.backend).toBe("cuda");
  });
});

describe("CPU caps: no AVX2 and ARM64 Windows", () => {
  it("no AVX2 caps a 16 GB PC at the work of a 2b for each word: E2B (0.8b on a weak processor) and names the llama.cpp CPU build", () => {
    const f = noGpu(16, { cpu: { avx2: false } });
    const p = plan.chatModelFor(f);
    expect(p.tag).toBe("gemma4:e2b-it-qat");
    // the 8 GB class is the highest whose own pair fits the cap; E2B reads less for a word than the 2b does
    expect(p.tier).toBe("cpu-ram-8");
    expect(p.fastModel.tag).toBe("qwen3.5:0.8b");
    expect(p.bestModel.tag).toBe("gemma4:e2b-it-qat");
    expect(p.notes.join(" ")).toMatch(/no AVX2/);
    expect(p.notes.join(" ")).toMatch(/plain CPU build/);
    expect(plan.chatModelFor(noGpu(16, { cpu: { avx2: false }, cpuClass: "low" })).tag).toBe(
      "qwen3.5:0.8b",
    );
    expect(plan.chatModelFor(noGpu(64, { cpu: { avx2: false } })).tag).toBe("gemma4:e2b-it-qat");
    expect(plan.chatModelFor(noGpu(16, { cpu: { avx2: true } })).tag).toBe("gemma4:e4b-it-qat");
  });

  it("ARM64 Windows is capped and the plan says x64 emulation, slow", () => {
    const f = noGpu(16, { arch: "arm64", cpu: { avx2: null } });
    const p = plan.buildSetupPlan(f, deps());
    expect(p.chat.tag).toBe("gemma4:e2b-it-qat");
    expect(p.chat.notes.join(" ")).toMatch(/x64 emulation, slow/);
    expect(p.pc.arch).toBe("arm64");
    const viaOs = plan.chatModelFor(noGpu(16, { arch: undefined, os: { arch: "arm64" } }), {
      llamaPin: PIN,
    });
    expect(viaOs.tag).toBe("gemma4:e2b-it-qat");
  });

  it("a card is not capped by the processor: the GPU model stands on a no-AVX2 PC", () => {
    expect(plan.chatModelFor(nvidia(12, 11, { cpu: { avx2: false } })).tag).toBe(
      "gemma4:12b-it-qat",
    );
  });
});

describe("the first NVIDIA setup picks the GPU ear and the GPU ONNX Runtime", () => {
  const VOICE_ROOT = path.join(root, "testing", "setup-plan-tiers-fake-root");
  const capture = () => {
    const seen: any[] = [];
    const voiceWeights = {
      voiceInstallPlan: (_root: string, probe: unknown) => {
        seen.push(probe);
        return {
          items: [],
          blocked: [],
          optional: [],
          lines: [],
          downloadBytes: 0,
          budget: {
            profile: "p",
            sttSize: "small",
            sttCompute: "float16",
            sttDevice: "cuda",
            speechBudgetGb: 2,
            notes: [],
          },
        };
      },
    };
    return { seen, voiceWeights };
  };

  it("CUDA libraries planned in this same setup count as a ready runtime for the voice plan", () => {
    const c = capture();
    const p = plan.buildSetupPlan(
      nvidia(8, 7),
      deps({ root: VOICE_ROOT, voiceWeights: c.voiceWeights }),
    );
    expect(p.packages.cudaLibs.action).toBe("install");
    expect(c.seen[0].gpu.cudaRuntimeReady).toBe(true);
    expect(p.packages.ort.installNow).toBe("gpu");
    // The size is the resolver's stored answer for the wheel of the driver's stack (never a second copy of it).
    const engines = require_(path.join(root, "electron/engine-install.cjs"));
    const stored = ["onnxruntime-gpu", "onnxruntime-gpu-cu12"].map(
      (key) =>
        (engines.PINNED_WHEELS[key].assets as { name: string; bytes: number }[]).find((a) =>
          /cp312/.test(a.name),
        )?.bytes,
    );
    expect(p.packages.ort.bytes).toBeGreaterThan(0);
    expect(stored).toContain(p.packages.ort.bytes);
  });

  it("a deferred (metered) install is not ready: CPU ear, CPU ONNX Runtime, the GPU build offered", () => {
    const c = capture();
    const f = nvidia(8, 7, { network: { online: true, metered: true } });
    const p = plan.buildSetupPlan(f, deps({ root: VOICE_ROOT, voiceWeights: c.voiceWeights }));
    expect(p.packages.cudaLibs.action).toBe("defer");
    expect(c.seen[0].gpu.cudaRuntimeReady).toBe(false);
    expect(p.packages.ort.installNow).toBe("cpu");
    expect(p.offered.map((o: { id: string }) => o.id)).toContain("onnxruntime-gpu");
  });

  it("a PC without an NVIDIA card never gets the GPU ONNX Runtime now", () => {
    expect(plan.buildSetupPlan(other("amd", 8), deps()).packages.ort.installNow).toBe("cpu");
  });
});

describe("planFingerprint detects a changed PC and ignores the minute-to-minute facts", () => {
  const fp = (f: Facts) => plan.planFingerprint(plan.buildSetupPlan(f, deps()));
  it("is stable across free memory, free disk, the line and the power state", () => {
    const a = fp(nvidia(8, 7));
    expect(a).toMatch(/^[a-f0-9]{32}$/);
    expect(
      fp(
        nvidia(8, 2, {
          ramFreeGb: 1,
          diskFreeGb: 50,
          network: { online: false },
          power: { batteryPresent: true, onAc: false },
        }),
      ),
    ).toBe(a);
    expect(plan.buildSetupPlan(nvidia(8, 7), deps()).fingerprint).toBe(a);
  });

  it("changes with the total RAM, the card, the architecture, the processor class, AVX2 and the drive type", () => {
    const a = fp(nvidia(8, 7));
    const changed = [
      fp(nvidia(8, 7, { ramGb: 32 })),
      fp(nvidia(12, 11)),
      fp(nvidia(8, 7, { arch: "arm64" })),
      fp(nvidia(8, 7, { cpuClass: "low" })),
      fp(nvidia(8, 7, { cpu: { avx2: false } })),
      fp(nvidia(8, 7, { modelDrive: { media: "hdd" } })),
      fp(other("amd", 8)),
    ];
    for (const c of changed) expect(c).not.toBe(a);
    expect(new Set([a, ...changed]).size).toBe(changed.length + 1);
  });

  it("never throws on garbage", () => {
    for (const bad of [null, undefined, 7, "x", {}, { pc: 3 }])
      expect(() => plan.planFingerprint(bad)).not.toThrow();
  });
});

describe("the table", () => {
  it("every tier row and every pin has a key-value figure, and the small light picks of 8 to 16 GB of RAM are in the voice tag list", () => {
    for (const t of tiersFile.tiers) {
      expect(t.kvKbPerToken, t.id).toBeGreaterThan(0);
      expect(t.bestPin.kvKbPerToken ?? t.kvKbPerToken, `${t.id} best`).toBeGreaterThan(0);
      expect(t.fastPin.kvKbPerToken, `${t.id} fast`).toBeGreaterThan(0);
      if (t.device === "cpu") expect(tiersFile.voice.tags, t.id).toContain(t.pair.fast);
      // a table beside the weights is always smaller than them
      for (const pin of [t.bestPin, t.fastPin])
        if (pin.ramTableGb) expect(pin.ramTableGb).toBeLessThan(pin.gguf.sizeHint / 1e9);
      expect(plan.qualityOf(t.pair.fast, tiersFile), t.id).not.toBeNull();
    }
  });

  it("the flash attention variable is never written as a word Ollama rejects", () => {
    const env = plan.buildSetupPlan(nvidia(8, 7), deps()).chat.settings.env;
    for (const [key, value] of Object.entries(env))
      if (key === "OLLAMA_FLASH_ATTENTION") expect(["0", "1"]).toContain(value);
  });
});

const ARM_PIN = {
  ...PIN,
  assets: [
    ...PIN.assets,
    {
      name: "llama-b1-bin-win-cpu-arm64.zip",
      url: "https://example.invalid/arm.zip",
      bytes: 2,
      sha256: "b".repeat(64),
    },
  ],
};
const withDriver = (version: string, cuda: string) =>
  nvidia(12, 11, { driverVersion: version, cuda: { driverCuda: cuda } }, { driver: version });

describe("hardware plan: the window follows the real attention layout", () => {
  it("a 16 GB card gets at least 8k and a 12 GB card 32k beside the live ear (Gemma 4 12B keeps 8 global layers only)", () => {
    const t = tiersFile.tiers.find((x: { id: string }) => x.id === "gpu-16");
    expect(t.kvKbPerToken).toBeLessThanOrEqual(32);
    expect(t.kvEstimated).toBeUndefined();
    expect(t.kvFixedGb).toBeGreaterThan(0);
    const small = { ramGb: 8, ramFreeGb: 5 };
    const c12 = plan.chatModelFor(nvidia(12, 11, small)).numCtx;
    const c16 = plan.chatModelFor(nvidia(16, 15, small)).numCtx;
    expect(c12).toBeGreaterThanOrEqual(32768);
    expect(c16).toBeGreaterThanOrEqual(8192);
    const a12 = plan.chatModelFor(other("amd", 12, {}, small)).numCtx;
    const a16 = plan.chatModelFor(other("amd", 16, {}, small)).numCtx;
    expect(a12).toBeGreaterThanOrEqual(32768);
    expect(a16).toBeGreaterThanOrEqual(8192);
  });

  it("the fixed sliding-window cache comes off the spare memory before the ladder step is picked", () => {
    const tiers = JSON.parse(JSON.stringify(tiersFile));
    const row = tiers.tiers.find((x: { id: string }) => x.id === "gpu-16");
    const small = { ramGb: 8, ramFreeGb: 5 };
    const lean = plan.chatModelFor(nvidia(16, 15, small), { tiers }).numCtx;
    // every row of that model, so the class still picks it and only its window shrinks
    for (const t of tiers.tiers)
      if (t.bestPin.ollamaTag === row.bestPin.ollamaTag) t.kvFixedGb = t.bestPin.kvFixedGb = 5;
    expect(plan.chatModelFor(nvidia(16, 15, small), { tiers }).numCtx).toBeLessThan(lean);
  });
});

describe("hardware plan: a big PC gets the big model, a small one never does", () => {
  it("a 64 GB or 128 GB CPU PC pulls the 39 GB 8-bit build, a 48 GB one the 24 GB 4-bit build (no offer: what the PC runs well is the pick)", () => {
    for (const ram of [64, 128]) {
      const p = plan.buildSetupPlan(noGpu(ram), deps());
      expect(p.chat.tag).toBe("qwen3.6:35b-a3b-q8_0");
      expect(p.chat.action).toBe("pull");
      expect(p.chat.needs.downloadGb).toBe(39);
      expect(p.chat.upgrade).toBeNull();
      expect(p.offered.map((o: { id: string }) => o.id)).not.toContain("qwen3.6:35b-a3b-q8_0");
      expect(plan.toJSON(p).fastModel.tag).toBe("gemma4:e2b-it-qat");
      expect(plan.toJSON(p).bestModel.tag).toBe("qwen3.6:35b-a3b-q8_0");
    }
    const mid = plan.buildSetupPlan(noGpu(48), deps());
    expect(mid.chat.tag).toBe("qwen3.6:35b-a3b");
    expect(mid.chat.needs.downloadGb).toBeLessThanOrEqual(24);
    // a PC under 32 GB never gets a 20 GB class model
    for (const ram of [16, 24])
      expect(
        plan.buildSetupPlan(noGpu(ram), deps()).chat.needs.downloadGb,
        `${ram} GB`,
      ).toBeLessThan(16);
  });
});

describe("hardware plan: ARM64 caps and the native build", () => {
  const arm = (extra: Facts = {}) => noGpu(32, { arch: "arm64", cpu: { avx2: null }, ...extra });

  it("with a native ARM64 build pinned the cap rises to 4b and the plan names the native build", () => {
    const p = plan.buildSetupPlan(arm(), deps({ llamaPin: ARM_PIN }));
    expect(p.chat.tag).toBe("qwen3.5:4b");
    expect(p.chat.notes.join(" ")).toMatch(/native ARM64/);
    expect(p.chat.notes.join(" ")).not.toMatch(/x64 emulation/);
    expect(p.llama.install.assetId).toBe("cpu-arm64");
    expect(p.llama.install.asset).toBe("llama-b1-bin-win-cpu-arm64.zip");
    expect(p.llama.install.sha256).toBe("b".repeat(64));
    expect(p.llama.chain).toEqual(["cpu"]);
    expect(p.llama.cpuVariant).toBe("cpu-arm64");
    expect(plan.chatModelFor(arm({ cpuClass: "low" }), { llamaPin: ARM_PIN }).tag).toBe(
      "qwen3.5:0.8b",
    );
  });

  it("without a native build the x64 build runs by emulation and the cap stays at the work of a 2b", () => {
    const p = plan.buildSetupPlan(arm(), deps());
    expect(p.chat.tag).toBe("gemma4:e2b-it-qat");
    expect(p.chat.notes.join(" ")).toMatch(/x64 emulation, slow/);
    expect(p.llama.install.assetId).toBe("cpu-x64");
    expect(p.llama.install.asset).toBe("llama-b1-bin-win-cpu-x64.zip");
    expect(p.llama.skipped.some((s: { reason: string }) => /emulation/.test(s.reason))).toBe(true);
  });
});

describe("hardware plan: llama.cpp build order (NVIDIA, AMD, Intel, ARM64, CPU)", () => {
  it("NVIDIA at driver 580 or CUDA 13 gets the CUDA 13.5 build, an older driver CUDA 12.4", () => {
    const n13 = plan.buildSetupPlan(withDriver("581.42", "13.0"), deps()).llama;
    expect(n13.install.backend).toBe("cuda");
    expect(n13.install.assetId).toBe("cuda-13.5-x64");
    expect(n13.install.runtimeAssetId).toBe("cudart-13.5-x64");
    expect(n13.reason).toMatch(/CUDA 13/);
    const n12 = plan.buildSetupPlan(withDriver("560.94", "12.6"), deps()).llama;
    expect(n12.install.assetId).toBe("cuda-12.4-x64");
    expect(n12.install.runtimeAssetId).toBe("cudart-12.4-x64");
    expect(n12.reason).toMatch(/CUDA 12/);
    const edge = plan.buildSetupPlan(withDriver("579.9", "12.9"), deps()).llama;
    expect(edge.install.assetId).toBe("cuda-12.4-x64");
  });

  it("AMD and Intel are served by Vulkan first (ROCm is an optional step), and the CPU build is always last", () => {
    const amd = plan.buildSetupPlan(other("amd", 16), deps()).llama;
    expect(amd.chain).toEqual(["vulkan", "cpu"]);
    expect(amd.install.backend).toBe("vulkan");
    expect(amd.install.assetId).toBe("vulkan-x64");
    expect(amd.fallbacks).toEqual(["cpu-pinned"]);
    const intel = plan.buildSetupPlan(other("intel", 16), deps()).llama;
    expect(intel.chain).toEqual(["vulkan", "cpu"]);
    expect(intel.install.assetId).toBe("vulkan-x64");
    const cpu = plan.buildSetupPlan(noGpu(16), deps()).llama;
    expect(cpu.chain).toEqual(["cpu"]);
    expect(cpu.install.assetId).toBe("cpu-x64");
  });

  it("an integrated AMD part never reaches ROCm", () => {
    const apu = other("amd", 2, { integrated: true });
    expect(plan.buildSetupPlan(apu, deps()).llama.chain).not.toContain("rocm");
  });
});

describe("the installed-model picker follows the total memory too (electron/local-library.cjs)", () => {
  it("an installed 4b stays the chat model on a 16 GB PC with little RAM free right now", () => {
    const lib = require_(path.join(root, "electron/local-library.cjs"));
    const installed = [{ name: "qwen3.5:4b", size: 3.3 * 1024 ** 3 }];
    const idle = lib.installedChatModel(installed, { facts: noGpu(16) });
    const busy = lib.installedChatModel(installed, { facts: noGpu(16, { ramFreeGb: 0.8 }) });
    expect(idle.tag).toBe("qwen3.5:4b");
    expect(busy).toEqual(idle);
  });
});

describe("two chat models per PC, by TOTAL RAM and TOTAL video memory", () => {
  const pairOf = (f: Facts) => {
    const pick = plan.chatModelFor(f);
    return { fast: pick.fastModel, best: pick.bestModel, tag: pick.tag };
  };

  it("CPU only: 8 GB is 0.8b and 2b (4-bit), 12 GB is E2B and 4b, 16 GB (15.8 reported) is E2B and E4B, 32 GB is E2B and gemma4 26b, 48 GB the 35b mixture of experts; below 8 GB there is no pair", () => {
    for (const ram of [3, 5, 7]) expect(plan.chatModelFor(noGpu(ram)).tag, `ram ${ram}`).toBeNull();
    expect(pairOf(noGpu(8))).toMatchObject({
      fast: { tag: "qwen3.5:0.8b", device: "cpu" },
      best: { tag: "qwen3.5:2b-q4_K_M", device: "cpu" },
    });
    expect(pairOf(noGpu(11.8))).toMatchObject({
      fast: { tag: "gemma4:e2b-it-qat", device: "cpu" },
      best: { tag: "qwen3.5:4b", device: "cpu" },
    });
    for (const ram of [15.8, 16]) {
      expect(pairOf(noGpu(ram))).toMatchObject({
        fast: { tag: "gemma4:e2b-it-qat", device: "cpu" },
        best: { tag: "gemma4:e4b-it-qat", device: "cpu" },
      });
    }
    expect(pairOf(noGpu(32))).toMatchObject({
      fast: { tag: "gemma4:e2b-it-qat", device: "cpu" },
      best: { tag: "gemma4:26b-a4b-it-qat", device: "cpu" },
    });
    expect(pairOf(noGpu(48))).toMatchObject({
      fast: { tag: "gemma4:e2b-it-qat", device: "cpu" },
      best: { tag: "qwen3.6:35b-a3b", device: "cpu" },
    });
  });

  it("the owner's PC (15.8 GB RAM, RTX 2060 6 GB): fast Gemma 4 E4B, which speaks and writes whole on the card, and best qwen3.5:9b split over the card and RAM (no offer)", () => {
    const f = nvidia(6, 5.2, { ramGb: 15.8, ramFreeGb: 5.8 });
    const p = pairOf(f);
    expect(p.fast).toMatchObject({ tag: "gemma4:e4b-it-qat", device: "gpu", numCtx: 16384 });
    expect(p.best).toMatchObject({
      tag: "qwen3.5:9b",
      device: "hybrid",
      quant: "Q4_K_M",
      numCtx: 16384,
    });
    expect(p.fast.numCtx).toBeGreaterThanOrEqual(4096);
    const pick = plan.chatModelFor(f);
    expect(pick.voice).toBeNull();
    // the ears run on the processor, so E4B and the display have the 6 GB for themselves
    expect(pick.voiceBrain).toMatchObject({
      tag: "gemma4:e4b-it-qat",
      device: "gpu",
      estimated: true,
    });
    expect(pick.voiceBrain.gpuShare).toBeGreaterThan(0.8);
    expect(pick.voiceBrain.tokPerS).toBeGreaterThanOrEqual(15);
    expect(pick.voiceBrain.firstWordMs).toBeLessThan(3000);
    // nothing is offered: the 9b is the pick, the estimate reaches the 8 tokens a second floor of a split
    expect(pick.upgrade).toBeNull();
    expect(pick.placement).toMatchObject({ kind: "hybrid", where: "GPU+CPU", floorTokPerS: 8 });
    expect(pick.placement.tokPerS).toBeGreaterThanOrEqual(8);
    expect(pick.chosen.map((c: { role: string; where: string }) => [c.role, c.where])).toEqual([
      ["fast", "GPU"],
      ["best", "GPU+CPU"],
    ]);
    expect(pick.bestPin.gguf.file).toBe("Qwen3.5-9B-Q4_K_M.gguf");
    expect(pick.fastPin.gguf.file).toBe("gemma-4-E4B_q4_0-it.gguf");
  });

  it("free memory never changes the pair: a busy PC plans the same two models", () => {
    const idle = pairOf(nvidia(6, 5.2, { ramGb: 15.8, ramFreeGb: 12 }));
    const busy = pairOf(nvidia(6, 0.3, { ramGb: 15.8, ramFreeGb: 0.6 }));
    expect(busy).toEqual(idle);
    expect(pairOf(noGpu(16, { ramFreeGb: 0.5 }))).toEqual(pairOf(noGpu(16, { ramFreeGb: 14 })));
  });

  it("every tier names a fast and a best model, its own model is the best, fast never outweighs best", () => {
    for (const t of tiersFile.tiers) {
      expect(t.pair.best, `${t.id} best is the tier model`).toBe(t.tag);
      expect(t.bestPin.ollamaTag, `${t.id} best pin`).toBe(t.pair.best);
      expect(t.fastPin.ollamaTag, `${t.id} fast pin`).toBe(t.pair.fast);
      expect(t.fastPin.gguf.sizeHint, t.id).toBeLessThanOrEqual(t.bestPin.gguf.sizeHint);
    }
    for (const f of [
      noGpu(16),
      noGpu(64),
      nvidia(4, 3),
      nvidia(12, 11),
      nvidia(24, 23, { ramGb: 64 }),
    ]) {
      const p = pairOf(f);
      expect(p.best, JSON.stringify(f["gpus"]?.[0]?.vramGb ?? f["ramGb"])).toBeTruthy();
      expect(p.fast.sizeGb).toBeLessThanOrEqual(p.best.sizeGb);
      expect(p.best.tag).toBe(p.tag);
    }
  });

  it("the plan never names one model twice: a bigger model that does not fit leaves `best` null with the reason", () => {
    const grid: Facts[] = [];
    for (const ram of [7.7, 8, 12, 15.8, 16, 20, 24, 32, 48, 64, 128]) {
      grid.push(noGpu(ram));
      // a weak processor reaches the speed floor with the light model only
      grid.push(noGpu(ram, { cpu: { avx2: false }, cpuClass: "low" }));
    }
    for (const vram of [4, 6, 8, 12, 16, 24])
      for (const ram of [8, 16, 32]) grid.push(nvidia(vram, vram - 1, { ramGb: ram }));
    let collapsed = 0;
    for (const f of grid) {
      const pick = plan.chatModelFor(f);
      if (!pick.tag) continue;
      if (pick.bestModel === null) {
        collapsed += 1;
        expect(pick.fastModel.tag).toBe(pick.tag);
        expect(pick.pairWhy).toMatch(/does not fit this PC's total memory/);
      } else if (pick.bestModel.tag === pick.fastModel.tag) {
        // one model for everything (an 8 GB PC has no RAM for a light model beside it): named, pulled and printed once
        expect(Number(f["ramGb"]), `${f["vramGb"]} GB`).toBeLessThan(11);
        expect(pick.chosen).toHaveLength(1);
        expect(pick.voiceBrain.tag).toBe(pick.tag);
      }
    }
    // only a weak processor (no best model reaches the speed floor) leaves one model
    expect(collapsed).toBeGreaterThan(0);
    expect(plan.chatModelFor(noGpu(16, { cpu: { avx2: false }, cpuClass: "low" }))).toMatchObject({
      bestModel: null,
      fastModel: { tag: "qwen3.5:0.8b" },
    });
    // below the 8 GB floor there is no pair at all; every PC of the table from 8 GB keeps its two models
    for (const ram of [4, 5, 6, 7])
      expect(plan.chatModelFor(noGpu(ram)).bestModel ?? null, `ram ${ram}`).toBeNull();
    expect(plan.chatModelFor(noGpu(8)).bestModel).toMatchObject({ tag: "qwen3.5:2b-q4_K_M" });
    expect(plan.chatModelFor(noGpu(12)).bestModel).toMatchObject({ tag: "qwen3.5:4b" });
    expect(plan.chatModelFor(noGpu(16)).bestModel).toMatchObject({ tag: "gemma4:e4b-it-qat" });
  });

  it("a plan with one model prints one model and pulls it once", () => {
    const p = plan.buildSetupPlan(noGpu(16, { cpu: { avx2: false }, cpuClass: "low" }), deps());
    expect(p.chat.bestModel).toBeNull();
    const lines: string[] = plan.describePlan(p);
    expect(lines.join("\n")).toMatch(
      /chat models \(tier cpu-ram-8[^)]*\): one model, qwen3\.5:0\.8b/,
    );
    expect(lines.join("\n")).not.toMatch(/chat models[^\n]*: fast .*best /);
    const json = plan.toJSON(p);
    expect(json.bestModel).toBeNull();
    expect(json.fastModel).toMatchObject({ tag: "qwen3.5:0.8b" });
  });

  it("thinking stays off for chat and voice in the recorded Ollama settings", () => {
    expect(tiersFile.ollamaSettings.think).toBe(false);
  });
});
