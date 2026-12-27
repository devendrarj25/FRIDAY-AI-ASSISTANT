/**
 * Which graphics card runs the chat model, and what the plan says when it cannot: a dedicated AMD or Intel card is
 * not mistaken for an APU, the WMI driver text maps to the NVIDIA number, a silent nvidia-smi is named as such, a
 * capped AMD or Intel card is "not measured", the largest usable card wins across vendors, and the Ollama store drive
 * decides the disk gate. Raw probe rows in, plan out: no hardware, no network, no real disk.
 */
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const hw = require_("../../electron/hardware.cjs") as {
  hardwareFacts: (raw: unknown, deps?: Record<string, unknown>) => any;
  detectWindowsGpus: (deps: Record<string, unknown>) => Promise<any[]>;
  detectNvidia: (deps: Record<string, unknown>) => Promise<{ gpus: any[] }>;
  parseVulkanDeviceTypes: (text: string) => Array<{ name: string; type: string }>;
};
const plan = require_("../../electron/setup-plan.cjs") as {
  chatModelFor: (facts: any, opts?: any) => any;
  buildSetupPlan: (facts: any, deps?: any) => any;
  skipReasons: Record<string, string>;
};

type Gpu = {
  vendor: string;
  name: string;
  mb: number | null;
  known?: boolean;
  src?: string;
  driver?: string;
  cc?: string;
  deviceType?: string;
};
const rtx = (name: string, mb: number, cc: string, driver = "560.94"): Gpu => ({
  vendor: "nvidia",
  name,
  mb,
  known: true,
  src: "nvidia-smi",
  driver,
  cc,
});
const reg = (vendor: string, name: string, mb: number, extra: Partial<Gpu> = {}): Gpu => ({
  vendor,
  name,
  mb,
  src: "registry-qwMemorySize",
  ...extra,
});

function facts(opts: {
  ram: number;
  gpus?: Gpu[];
  smi?: boolean;
  cudaVer?: string | null;
  ollamaStoreFreeGb?: number;
  disk?: number;
}) {
  const gpus = (opts.gpus ?? []).map((g) => ({
    vendor: g.vendor,
    name: g.name,
    vramTotalMb: g.mb,
    vramKnown: g.known ?? g.mb !== null,
    vramUsedMb: null,
    vramSource: g.src,
    driver: g.driver ?? null,
    computeCap: g.cc ?? null,
    ...(g.deviceType ? { deviceType: g.deviceType } : {}),
  }));
  const raw = {
    platform: "win32 10.0.22631",
    arch: "x64",
    cpu: { model: "Core i7", cores: 16, threads: 16, physicalCores: 8 },
    memory: { totalGb: opts.ram, freeGb: opts.ram * 0.6 },
    disk: {
      freeGb: opts.disk ?? 200,
      ...(opts.ollamaStoreFreeGb !== undefined
        ? { ollamaStoreFreeGb: opts.ollamaStoreFreeGb }
        : {}),
    },
    drives: [],
    gpus,
    cuda: {
      driverAvailable: opts.smi ?? gpus.some((g) => g.vendor === "nvidia" && g.vramKnown),
      driverCudaVersion: opts.cudaVer ?? null,
    },
    capabilities: {
      cpu: { avx2: true, avx: true, avx512: false },
      vm: { isVirtual: false },
      power: { batteryPresent: false, onAc: true },
      network: { online: true },
      // a probe that answered: only a measured yes makes Vulkan usable (an unmeasured one is unknown, never a yes)
      vulkan: { loaderPresent: true, driverCount: 1 },
    },
  };
  return hw.hardwareFacts(raw, { freeRamGb: opts.ram * 0.6 });
}
const tierOf = (f: any) => plan.chatModelFor(f);

describe("A5-1: a dedicated AMD or Intel card is not an APU", () => {
  it("24 GB RAM + RX 7800 XT 16 GB runs on the card through Vulkan", () => {
    const f = facts({ ram: 24, gpus: [reg("amd", "AMD Radeon RX 7800 XT", 16384)] });
    expect(f.gpus[0].unifiedMemory).toBe(false);
    const c = tierOf(f);
    // on the card, with the rest of the model in RAM when it is the better placement
    expect(["gpu", "hybrid"]).toContain(c.device);
    expect(c.backend).toBe("vulkan");
    expect(c.tier).toBe("gpu-16");
  });

  it("Vulkan's device type is final: a discrete Arc A770 16 GB on a 16 GB PC is a card", () => {
    const g = reg("intel", "Intel(R) Arc(TM) A770 Graphics", 16384, { deviceType: "discrete" });
    const f = facts({ ram: 16, gpus: [g] });
    expect(f.gpus[0].unifiedMemory).toBe(false);
    expect(["gpu", "hybrid"]).toContain(tierOf(f).device);
  });

  it("a part Vulkan calls integrated shares memory whatever its figure", () => {
    const g = reg("amd", "AMD Unknown Part", 4096, { deviceType: "integrated" });
    expect(facts({ ram: 64, gpus: [g] }).gpus[0].unifiedMemory).toBe(true);
  });

  it("with no device type, three quarters of the RAM or more still reads as a carve-out", () => {
    const f = facts({ ram: 16, gpus: [reg("amd", "AMD Unknown Part", 12288)] });
    expect(f.gpus[0].unifiedMemory).toBe(true);
    expect(
      facts({ ram: 16, gpus: [reg("amd", "AMD Unknown Part", 8192)] }).gpus[0].unifiedMemory,
    ).toBe(false);
  });

  it("reads the device type of each GPU block of vulkaninfo", () => {
    const text = [
      "GPU0:",
      "\tdeviceType         = PHYSICAL_DEVICE_TYPE_INTEGRATED_GPU",
      "\tdeviceName         = AMD Radeon(TM) Graphics",
      "GPU1:",
      "\tdeviceType         = PHYSICAL_DEVICE_TYPE_DISCRETE_GPU",
      "\tdeviceName         = AMD Radeon RX 6700 XT",
    ].join("\n");
    expect(hw.parseVulkanDeviceTypes(text)).toEqual([
      { name: "AMD Radeon(TM) Graphics", type: "integrated" },
      { name: "AMD Radeon RX 6700 XT", type: "discrete" },
    ]);
    expect(hw.parseVulkanDeviceTypes("garbage")).toEqual([]);
  });

  it("detectWindowsGpus asks vulkaninfo for an ambiguous card and keeps the device type", async () => {
    const ps = JSON.stringify([
      { Name: "AMD Radeon RX 6700 XT", AdapterRAM: 4293918720, Qw: 12 * 1024 ** 3, Driver: "31.0" },
    ]);
    const vulkan = [
      "GPU0:",
      "\tdeviceType         = PHYSICAL_DEVICE_TYPE_DISCRETE_GPU",
      "\tdeviceName         = AMD Radeon RX 6700 XT",
    ].join("\n");
    const calls: string[] = [];
    const rows = await hw.detectWindowsGpus({
      totalMemGb: 16,
      runPowerShell: async () => ({ ok: true, stdout: ps, error: null }),
      runProbe: async (cmd: string) => {
        calls.push(cmd);
        return { ok: true, stdout: vulkan, error: null };
      },
    });
    expect(calls).toEqual(["vulkaninfo"]);
    expect(rows[0]?.deviceType).toBe("discrete");
    const f = hw.hardwareFacts({
      gpus: rows,
      memory: { totalGb: 16, freeGb: 10 },
    });
    expect(f.gpus[0].unifiedMemory).toBe(false);
  });

  it("an APU by family name never costs a vulkaninfo call", async () => {
    const ps = JSON.stringify([
      { Name: "AMD Radeon(TM) Graphics", AdapterRAM: 536870912, Qw: 8 * 1024 ** 3, Driver: "31.0" },
    ]);
    const calls: string[] = [];
    await hw.detectWindowsGpus({
      totalMemGb: 16,
      runPowerShell: async () => ({ ok: true, stdout: ps, error: null }),
      runProbe: async (cmd: string) => {
        calls.push(cmd);
        return { ok: false, stdout: null, error: "x" };
      },
    });
    expect(calls).toEqual([]);
  });
});

describe("A5-5: a WMI driver text and a silent nvidia-smi", () => {
  const sleeping = (extra: Partial<Gpu> = {}) =>
    reg("nvidia", "NVIDIA GeForce RTX 4070", 12288, { driver: "31.0.15.5161", ...extra });

  it("maps the Windows driver text 31.0.15.5161 to 551.61 and passes the driver floor", () => {
    const f = facts({ ram: 16, smi: false, gpus: [sleeping()] });
    const c = tierOf(f);
    expect(c.gpuSkipReason).not.toMatch(/driver below 550/);
    expect(c.gpuSkipReason).not.toBe(plan.skipReasons["belowFloor"]);
  });

  it("names the silent nvidia-smi, never a wrong compute-capability or driver text", () => {
    const f = facts({ ram: 16, smi: false, gpus: [sleeping()] });
    const c = tierOf(f);
    expect(c.device).toBe("cpu");
    expect(c.gpuSkipReason).toBe(plan.skipReasons["smiSilent"]);
    expect(c.gpuSkipReason).toMatch(/nvidia-smi did not answer/);
    expect(c.gpuSkipReason).not.toMatch(/compute capability|driver below/);
  });

  it("a real old Windows driver text still says the driver is too old (31.0.15.4500 is 545.00)", () => {
    const f = facts({ ram: 16, smi: false, gpus: [sleeping({ driver: "31.0.15.4500" })] });
    expect(tierOf(f).gpuSkipReason).toBe(plan.skipReasons["belowFloor"]);
  });

  it("the owner PC (15.8 GB, RTX 2060 6 GB, driver 610.88) speaks with E4B and keeps the 9b for the hard work", () => {
    const f = facts({
      ram: 15.8,
      cudaVer: "13.0",
      gpus: [rtx("RTX 2060", 6144, "7.5", "610.88")],
    });
    const c = tierOf(f);
    expect(c.tier).toBe("gpu-6");
    expect(c.fastModel.tag).toBe("gemma4:e4b-it-qat");
    expect(c.voiceBrain.tag).toBe("gemma4:e4b-it-qat");
    expect(c.chatOrder[0]).toBe("gemma4:e4b-it-qat");
    // the 9b split over the card and RAM
    expect(c.bestModel.tag).toBe("qwen3.5:9b");
    expect(c.device).toBe("hybrid");
  });

  it("nvidia-smi gets one longer retry after a timeout", async () => {
    const seen: number[] = [];
    let first = true;
    const probe = async (_cmd: string, args: string[], timeout: number) => {
      seen.push(timeout);
      if (timeout <= 8000 && first && args.length > 0) {
        return { ok: false, stdout: null, error: "nvidia-smi timed out after 8000 ms" };
      }
      if (timeout <= 8000)
        return { ok: false, stdout: null, error: "nvidia-smi timed out after 8000 ms" };
      first = false;
      return {
        ok: true,
        stdout: "NVIDIA GeForce RTX 4070, 12282, 300, 551.61, 5, 40, 8.9",
        error: null,
      };
    };
    const r = await hw.detectNvidia({ exe: "nvidia-smi", probe });
    expect(r.gpus).toHaveLength(1);
    expect(Math.max(...seen)).toBeGreaterThan(8000);
  });
});

describe("A5-6: a capped AMD or Intel card is not measured, not absent", () => {
  it("a WMI-capped RX 7800 XT says the video memory was not measured", () => {
    const f = facts({
      ram: 32,
      gpus: [reg("amd", "AMD Radeon RX 7800 XT", 4095, { known: false, src: "wmi-capped" })],
    });
    const c = tierOf(f);
    expect(c.device).toBe("cpu");
    expect(c.gpuSkipReason).toBe(plan.skipReasons["vramNotMeasured"]);
  });
});

describe("A5-7: the largest usable card wins across vendors", () => {
  it("RTX 3050 4 GB + RX 7900 XTX 24 GB on a 64 GB PC runs on the 24 GB card", () => {
    const f = facts({
      ram: 64,
      cudaVer: "12.6",
      gpus: [rtx("RTX 3050", 4096, "8.6"), reg("amd", "AMD Radeon RX 7900 XTX", 24576)],
    });
    const c = tierOf(f);
    expect(["gpu", "hybrid"]).toContain(c.device);
    expect(c.tier).toBe("gpu-24");
    expect(c.backend).toBe("vulkan");
  });

  it("an NVIDIA card as large as the other card keeps the CUDA path", () => {
    const f = facts({
      ram: 64,
      cudaVer: "12.6",
      gpus: [rtx("RTX 3090", 24576, "8.6"), reg("amd", "AMD Radeon RX 7900 XTX", 24576)],
    });
    expect(tierOf(f).backend).toBe("cuda");
  });

  it("a larger NVIDIA card still wins over a smaller AMD card", () => {
    const f = facts({
      ram: 32,
      cudaVer: "12.6",
      gpus: [rtx("RTX 3060", 12288, "8.6"), reg("amd", "AMD Radeon RX 6600", 8192)],
    });
    expect(tierOf(f).backend).toBe("cuda");
  });
});

describe("C4: the Ollama store drive decides the disk gate", () => {
  it("a full Ollama drive blocks the pull although the model drive is empty", () => {
    const f = facts({
      ram: 15.8,
      cudaVer: "13.0",
      disk: 500,
      ollamaStoreFreeGb: 3,
      gpus: [rtx("RTX 2060", 6144, "7.5", "610.88")],
    });
    const c = tierOf(f);
    expect(c.bestModel?.tag).not.toBe("qwen3.5:9b");
  });

  it("an absent figure keeps the old behaviour", () => {
    const f = facts({
      ram: 15.8,
      cudaVer: "13.0",
      disk: 500,
      gpus: [rtx("RTX 2060", 6144, "7.5", "610.88")],
    });
    expect(tierOf(f).bestModel.tag).toBe("qwen3.5:9b");
  });
});

describe("A1-8: a trailing space in a CMD set value is trimmed", () => {
  it("FRIDAY_SETUP_CANDIDATES='1 ' is the owner override (a trailing space is trimmed); ' 0' and unset leave candidates out", () => {
    const f = facts({ ram: 16 });
    const on = plan.buildSetupPlan(f, { env: { FRIDAY_SETUP_CANDIDATES: "1 " } });
    const group = (p: any) => p.optional.find((g: { id: string }) => g.id === "candidates");
    expect(group(on).optedIn).toBe(true);
    for (const value of [" 0", undefined]) {
      const off = plan.buildSetupPlan(f, {
        env: value === undefined ? {} : { FRIDAY_SETUP_CANDIDATES: value },
      });
      expect(group(off)).toBeUndefined();
      expect(off.decisions.some((d: { id: string }) => d.id === "candidates")).toBe(true);
    }
  });
});

describe("A5-10: FRIDAY Core is not part of the default plan", () => {
  it("buildSetupPlan without deps.core adds no core or recall stage and no model", () => {
    const p = plan.buildSetupPlan(facts({ ram: 15.8 }), {});
    expect(p.core).toBeUndefined();
    expect(p.download.byStage.map((s: { stage: string }) => s.stage)).not.toContain("core");
    expect(p.download.byStage.map((s: { stage: string }) => s.stage)).not.toContain("recall");
  });
});

describe("A9-13: the surprising GPU pins say why they are what they are", () => {
  it("gpu-4, gpu-6 and gpu-8 carry a notes field naming the builds and where their memory sits", () => {
    const table = JSON.parse(
      readFileSync(path.resolve(import.meta.dirname, "../../config/chat-tiers.json"), "utf8"),
    );
    const byId = Object.fromEntries(table.tiers.map((t: { id: string }) => [t.id, t]));
    for (const id of ["gpu-4", "gpu-6"])
      expect(byId[id].notes, id).toMatch(/per-layer table .* in RAM/);
    expect(byId["gpu-6"].notes).toMatch(/qwen3\.5:4b/);
    expect(byId["gpu-8"].notes).toMatch(/9b/);
  });
});
