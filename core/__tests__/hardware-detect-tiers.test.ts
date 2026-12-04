// The detection table the setup plan reads: NPU, VM, AMX, hybrid graphics, CPU architecture, where the video memory
// figure came from, the skip-reason texts as data, and the disk speed probe. Every case is a fixture shaped like the
// real probe output; nothing here touches the real PC, the network, a real disk or today's date.
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);

type Rec = Record<string, unknown>;
type GpuFact = {
  vendor: string;
  name: string | null;
  vramGb: number | null;
  vramCapped: boolean;
  vramSource: string | null;
  vramNote: string | null;
  integrated: boolean | null;
  unifiedMemory: boolean | null;
  unifiedUsableGb: number | null;
  computeCap: string | null;
  driver: string | null;
};
type Facts = {
  gpus: GpuFact[];
  npu: boolean;
  npuDevice: { present: boolean | null; name: string | null } | null;
  vm: { isVirtual: boolean | null; why: string | null } | null;
  amx: boolean | null;
  hybrid: {
    integrated: boolean | null;
    discrete: boolean | null;
    discreteVisible: boolean | null;
    warning: string | null;
  };
  cpu: { arch: string | null };
};
const hw = require_("../../electron/hardware.cjs") as {
  hardwareFacts: (hw: unknown, deps?: Rec) => Facts;
  parseVideoControllers: (text: string) => Rec[];
  parseNvidiaSmi: (text: string) => Rec[];
  bestGpuFirst: (gpus: Rec[]) => Rec[];
  gpuSkipReason: (facts: unknown) => string | null;
  npuSkipNote: (facts: unknown) => string | null;
  GPU_SKIP_REASONS: Record<string, string>;
  cpuArchOf: (input: Rec) => string | null;
  amxFromCpuinfo: (text: string) => boolean | null;
  parseNpu: (rows: unknown) => { present: boolean; name: string | null } | null;
  parseVirtualMachine: (v: unknown) => { isVirtual: boolean; why: string | null } | null;
  parseVulkanHeaps: (text: string) => Array<{ name: string; bytes: number }>;
  applyVulkanHeaps: (rows: Rec[], heaps: Array<{ name: string; bytes: number }>) => Rec[];
  detectWindowsGpus: (deps: Rec) => Promise<Rec[]>;
  detectCapabilities: (options: Rec) => Promise<Rec | null>;
  createCapabilityCache: () => Rec;
  CAPABILITY_SCRIPTS: { STATIC_SCRIPT: string };
  probeDiskWriteSpeed: (options: Rec) => Promise<Rec | null>;
  diskSpeedBeforeDownload: (options: Rec) => Promise<Rec | null>;
};

const GB = 1024 ** 3;
const WMI_CAP = 4293918720; // what a 4 GB or larger card reports as Win32_VideoController.AdapterRAM

/** The hardware object detectHardware returns, for a PC described by its parts. */
function pc(parts: {
  smi?: string;
  video?: Rec[];
  ramGb?: number;
  cpuModel?: string;
  caps?: Rec | null;
}) {
  const nvidia = parts.smi ? hw.parseNvidiaSmi(parts.smi) : [];
  const cim = hw
    .parseVideoControllers(JSON.stringify(parts.video ?? []))
    .filter((g) => nvidia.length === 0 || g["vendor"] !== "nvidia");
  return {
    arch: "x64",
    cpu: {
      model: parts.cpuModel ?? "Test CPU",
      cores: 16,
      threads: 16,
      physicalCores: 8,
    },
    memory: { totalGb: parts.ramGb ?? 32, freeGb: 20 },
    disk: { freeGb: 400, totalGb: 1000 },
    gpus: hw.bestGpuFirst([...nvidia, ...cim]),
    cuda: { driverAvailable: nvidia.length > 0, driverCudaVersion: nvidia.length ? "12.6" : null },
    capabilities: parts.caps ?? null,
  };
}
const facts = (parts: Parameters<typeof pc>[0]) => hw.hardwareFacts(pc(parts));
const smiRow = (name: string, mib: number, cap: string, driver = "560.94") =>
  `${name}, ${mib}, 600, ${driver}, 3, 41, ${cap}`;

describe("video memory: the 32-bit WMI figure is never the card's memory", () => {
  it("RTX 2060 6 GB: nvidia-smi gives 6 GB, a usable card, no skip reason", () => {
    const f = facts({ smi: smiRow("NVIDIA GeForce RTX 2060", 6144, "7.5") });
    expect(f.gpus[0]).toMatchObject({
      vramGb: 6,
      vramSource: "nvidia-smi",
      integrated: false,
      vramNote: null,
    });
    expect(hw.gpuSkipReason(f)).toBeNull();
    expect(f.hybrid).toEqual({
      integrated: false,
      discrete: true,
      discreteVisible: true,
      warning: null,
    });
  });

  it("a 12 GB card whose AdapterRAM stops at 4 GB reads 12 GB from the registry, never 4", () => {
    const f = facts({
      video: [{ Name: "AMD Radeon RX 7600 XT", AdapterRAM: WMI_CAP, Qw: 12 * GB }],
    });
    expect(f.gpus[0]).toMatchObject({
      vramGb: 12,
      vramSource: "registry-qwMemorySize",
      vramCapped: false,
    });
    expect(hw.gpuSkipReason(f)).toBeNull();
  });

  it("with only AdapterRAM the memory is not measured: no figure, wmi-capped, a note, and a skip text", () => {
    const f = facts({ video: [{ Name: "AMD Radeon RX 7600 XT", AdapterRAM: WMI_CAP }] });
    expect(f.gpus[0]).toMatchObject({ vramGb: null, vramCapped: true, vramSource: "wmi-capped" });
    expect(f.gpus[0]?.vramNote).toMatch(/at least/);
    expect(f.gpus[0]?.vramNote).toMatch(/32-bit/);
    expect(hw.gpuSkipReason(f)).toBe(hw.GPU_SKIP_REASONS["unmeasured"]);
    expect(hw.gpuSkipReason(f)).toMatch(/^video memory not measured \(32-bit WMI limit\)/);
  });

  it("a negative wrapped AdapterRAM is capped too, and a DXGI figure beats it", () => {
    const wrapped = facts({ video: [{ Name: "Some Card", AdapterRAM: -1 }] });
    expect(wrapped.gpus[0]?.vramSource).toBe("wmi-capped");
    expect(wrapped.gpus[0]?.vramGb).toBeNull();
    const dxgi = facts({
      video: [{ Name: "Some Card", AdapterRAM: WMI_CAP, Dx: 16 * GB }],
    });
    expect(dxgi.gpus[0]).toMatchObject({ vramGb: 16, vramSource: "dxgi" });
  });

  it("an 8-byte registry binary (little endian) is read as the 64-bit size", () => {
    const bytes = [0, 0, 0, 0, 2, 0, 0, 0]; // 2^33 = 8 GB
    const f = facts({ video: [{ Name: "Some Card", AdapterRAM: WMI_CAP, Qw: bytes }] });
    expect(f.gpus[0]).toMatchObject({ vramGb: 8, vramSource: "registry-qwMemorySize" });
  });

  it("a card under 4 GB keeps its exact WMI reading (it is below the ceiling)", () => {
    const f = facts({ video: [{ Name: "Small Card", AdapterRAM: 2 * GB }] });
    expect(f.gpus[0]).toMatchObject({ vramGb: 2, vramCapped: false });
    expect(hw.gpuSkipReason(f)).toBe(hw.GPU_SKIP_REASONS["underVram"]);
  });
});

describe("Vulkan heaps are the last resort for a card whose memory is still unknown", () => {
  const VULKANINFO = [
    "Devices:",
    "GPU0:",
    "VkPhysicalDeviceProperties:",
    "\tdeviceName         = AMD Radeon RX 7600 XT",
    "VkPhysicalDeviceMemoryProperties:",
    "\tmemoryHeaps: count = 2",
    "\t\tmemoryHeaps[0]:",
    "\t\t\tsize   = 16106127360 (0x3c0000000) (15.00 GiB)",
    "\t\t\tflags: count = 1",
    "\t\t\t\tMEMORY_HEAP_DEVICE_LOCAL_BIT",
    "\t\tmemoryHeaps[1]:",
    "\t\t\tsize   = 17179869184 (0x400000000) (16.00 GiB)",
    "\t\t\tflags: count = 0",
    "\tmemoryTypes: count = 4",
  ].join("\n");

  it("reads the largest device-local heap of each GPU", () => {
    expect(hw.parseVulkanHeaps(VULKANINFO)).toEqual([
      { name: "AMD Radeon RX 7600 XT", bytes: 16106127360 },
    ]);
    expect(hw.parseVulkanHeaps("")).toEqual([]);
    expect(hw.parseVulkanHeaps("garbage")).toEqual([]);
  });

  it("detectWindowsGpus asks vulkaninfo only for a card still capped, and marks the source", async () => {
    const psOut = JSON.stringify([
      { Name: "AMD Radeon RX 7600 XT", AdapterRAM: WMI_CAP, Qw: null, Dx: null, Driver: "31.0" },
    ]);
    const calls: string[] = [];
    const rows = await hw.detectWindowsGpus({
      runPowerShell: async () => ({ ok: true, stdout: psOut, error: null }),
      runProbe: async (cmd: string) => {
        calls.push(cmd);
        return { ok: true, stdout: VULKANINFO, error: null };
      },
    });
    expect(calls).toEqual(["vulkaninfo"]);
    expect(rows[0]).toMatchObject({ vramSource: "vulkan", vramKnown: true });
    expect(Number(rows[0]?.["vramTotalMb"])).toBe(15360);

    const known = JSON.stringify([{ Name: "Some Card", AdapterRAM: WMI_CAP, Qw: 8 * GB }]);
    const quiet: string[] = [];
    await hw.detectWindowsGpus({
      runPowerShell: async () => ({ ok: true, stdout: known, error: null }),
      runProbe: async (cmd: string) => {
        quiet.push(cmd);
        return { ok: false, stdout: null, error: "x" };
      },
    });
    expect(quiet).toEqual([]);
  });

  it("a probe that throws or fails is an empty answer, never an exception", async () => {
    const boom = async () => {
      throw new Error("spawn failed");
    };
    await expect(hw.detectWindowsGpus({ runPowerShell: boom, runProbe: boom })).resolves.toEqual(
      [],
    );
    await expect(
      hw.detectWindowsGpus({
        runPowerShell: async () => ({ ok: false, stdout: null, error: "denied" }),
        runProbe: async () => ({ ok: false, stdout: null, error: "no wmic" }),
      }),
    ).resolves.toEqual([]);
  });
});

describe("integrated graphics, APUs and the discrete card of a hybrid laptop", () => {
  it("no adapter at all: exactly `no GPU available`", () => {
    const f = facts({});
    expect(hw.gpuSkipReason(f)).toBe("no GPU available");
    expect(f.hybrid).toMatchObject({ integrated: false, discrete: false, warning: null });
  });

  it("Intel iGPU only: not a GPU for chat, with the integrated-graphics text", () => {
    const f = facts({
      video: [{ Name: "Intel(R) Iris(R) Xe Graphics", AdapterRAM: 1 * GB, Qw: 128 * 1024 ** 2 }],
    });
    expect(f.gpus[0]).toMatchObject({ integrated: true, unifiedMemory: true });
    expect(hw.gpuSkipReason(f)).toBe("no GPU available (integrated graphics share system memory)");
  });

  it("Intel Arc A750 8 GB is a discrete card; the Arc iGPU of a Core Ultra is not", () => {
    const arc = facts({
      video: [{ Name: "Intel(R) Arc(TM) A750 Graphics", AdapterRAM: WMI_CAP, Qw: 8 * GB }],
    });
    expect(arc.gpus[0]).toMatchObject({ integrated: false, vramGb: 8 });
    expect(hw.gpuSkipReason(arc)).toBeNull();
    const igpu = facts({
      video: [{ Name: "Intel(R) Arc(TM) Graphics", AdapterRAM: WMI_CAP, Qw: 2 * GB }],
    });
    expect(igpu.gpus[0]?.integrated).toBe(true);
    expect(hw.gpuSkipReason(igpu)).toMatch(/integrated graphics/);
  });

  it("AMD RX 7600 8 GB is a usable card (ROCm family): no skip reason", () => {
    const f = facts({
      video: [{ Name: "AMD Radeon RX 7600", AdapterRAM: WMI_CAP, Qw: 8 * GB }],
    });
    expect(f.gpus[0]).toMatchObject({ integrated: false, vramGb: 8 });
    expect(hw.gpuSkipReason(f)).toBeNull();
  });

  it("Strix Halo (Ryzen AI Max): shared memory, unified, usable share is RAM minus 8 GB", () => {
    const f = facts({
      cpuModel: "AMD RYZEN AI MAX+ 395 w/ Radeon 8060S",
      ramGb: 128,
      video: [{ Name: "AMD Radeon(TM) 8060S Graphics", AdapterRAM: WMI_CAP, Qw: 32 * GB }],
    });
    expect(f.gpus[0]).toMatchObject({
      integrated: true,
      unifiedMemory: true,
      unifiedUsableGb: 120,
      vramGb: 32,
    });
    // The same graphics part under another CPU has no unified share to offer.
    const other = facts({
      cpuModel: "AMD Ryzen 7 7840U",
      ramGb: 32,
      video: [{ Name: "AMD Radeon(TM) 780M Graphics", AdapterRAM: 512 * 1024 ** 2 }],
    });
    expect(other.gpus[0]).toMatchObject({ integrated: true, unifiedUsableGb: null });
  });

  const HIDDEN_NVIDIA = [
    { name: "Intel(R) Iris(R) Xe Graphics", present: true, status: "OK" },
    { name: "NVIDIA GeForce RTX 4060 Laptop GPU", present: false, status: "Unknown" },
  ];
  const iGpu = [{ Name: "Intel(R) Iris(R) Xe Graphics", AdapterRAM: 1 * GB, Qw: 128 * 1024 ** 2 }];

  it("hybrid laptop with the discrete card hidden: a warning, not a silent downgrade", () => {
    const f = facts({
      video: iGpu,
      caps: { displayDevices: HIDDEN_NVIDIA, power: { batteryPresent: true } },
    });
    expect(f.hybrid).toEqual({
      integrated: true,
      discrete: true,
      discreteVisible: false,
      warning: "discrete GPU not visible (MUX or power state), re-run setup on mains power",
    });
    expect(hw.gpuSkipReason(f)).toBe(f.hybrid.warning);
  });

  it("the same ghost device on a desktop (no battery) is an old driver entry, not a hidden card", () => {
    const f = facts({
      video: iGpu,
      caps: { displayDevices: HIDDEN_NVIDIA, power: { batteryPresent: false } },
    });
    expect(f.hybrid.warning).toBeNull();
    expect(hw.gpuSkipReason(f)).toMatch(/integrated graphics/);
  });

  it("hybrid laptop with both visible: the discrete card runs chat", () => {
    const f = facts({
      smi: smiRow("NVIDIA GeForce RTX 4060 Laptop GPU", 8188, "8.9"),
      video: iGpu,
      caps: { displayDevices: HIDDEN_NVIDIA.slice(0, 1), power: { batteryPresent: true } },
    });
    expect(f.hybrid).toMatchObject({ integrated: true, discrete: true, discreteVisible: true });
    expect(f.hybrid.warning).toBeNull();
    expect(hw.gpuSkipReason(f)).toBeNull();
    expect(f.gpus[0]?.vendor).toBe("nvidia");
  });
});

describe("the other GPU skip texts, exact", () => {
  const nv = (name: string, mib: number, cap: string, driver: string) =>
    facts({ smi: smiRow(name, mib, cap, driver) });

  it("NVIDIA below the floor, an old card on an old driver, and too little memory", () => {
    expect(hw.gpuSkipReason(nv("Old Card", 2048, "3.5", "560.94"))).toBe(
      "no GPU available for chat (compute capability below 5.0 or driver below 550)",
    );
    expect(hw.gpuSkipReason(nv("Some Card", 8192, "7.5", "531.79"))).toBe(
      "no GPU available for chat (compute capability below 5.0 or driver below 550)",
    );
    expect(hw.gpuSkipReason(nv("Pascal Card", 8192, "6.1", "560.94"))).toBe(
      "GPU needs driver 570 or newer for compute capability 5.0 to 6.2",
    );
    expect(hw.gpuSkipReason(nv("Pascal Card", 8192, "6.1", "576.80"))).toBeNull();
    expect(hw.gpuSkipReason(nv("Tiny Card", 2048, "7.5", "560.94"))).toBe(
      "no GPU available for chat (under 3.5 GB video memory)",
    );
  });

  it("AMD and Intel cards under 6 GB without a ROCm card name need Vulkan memory", () => {
    const amd = facts({
      video: [{ Name: "AMD Radeon RX 6500 XT", AdapterRAM: WMI_CAP, Qw: 4 * GB }],
    });
    expect(hw.gpuSkipReason(amd)).toBe(
      "no GPU available for chat (AMD card needs 6 GB for Vulkan)",
    );
    const intel = facts({
      video: [{ Name: "Intel(R) Arc(TM) A380 Graphics", AdapterRAM: WMI_CAP, Qw: 4 * GB }],
    });
    expect(hw.gpuSkipReason(intel)).toBe(hw.GPU_SKIP_REASONS["intelVram"]);
  });

  it("a virtual machine without a passed-through card says so; an unreadable input never throws", () => {
    const vm = hw.hardwareFacts(
      pc({
        caps: { vm: { isVirtual: true, why: "VMware: VMware, Inc. VMware Virtual Platform" } },
      }),
    );
    expect(hw.gpuSkipReason(vm)).toBe("no GPU available (virtual machine, GPU not passed through)");
    expect(hw.gpuSkipReason(null)).toBe("no GPU available");
    expect(hw.gpuSkipReason({ gpus: [null, 5] })).toBe("no GPU available");
    expect(hw.gpuSkipReason(undefined)).toBe("no GPU available");
  });

  it("the exact texts are data, frozen", () => {
    expect(hw.GPU_SKIP_REASONS["none"]).toBe("no GPU available");
    expect(Object.isFrozen(hw.GPU_SKIP_REASONS)).toBe(true);
    expect(hw.GPU_SKIP_REASONS["npu"]).toBe("NPU found, not used for chat");
  });
});

describe("NPU, VM, CPU architecture and AMX parsers", () => {
  it("finds Intel's NPU by class, AMD's by name, and says none when the probe found none", () => {
    expect(
      hw.parseNpu([{ name: "Intel(R) AI Boost", present: true, cls: "NeuralProcessors" }]),
    ).toEqual({ present: true, name: "Intel(R) AI Boost" });
    expect(hw.parseNpu([{ name: "AMD IPU Device", present: true, cls: "name" }])).toEqual({
      present: true,
      name: "AMD IPU Device",
    });
    expect(
      hw.parseNpu({ name: "Snapdragon(R) X Elite Hexagon NPU", present: true, cls: "name" }),
    ).toMatchObject({ present: true });
    expect(hw.parseNpu([])).toEqual({ present: false, name: null });
    expect(hw.parseNpu([{ name: "AMD IPU Device", present: false, cls: "name" }])).toEqual({
      present: false,
      name: null,
    });
    expect(hw.parseNpu(undefined)).toBeNull();
  });

  it("npu stays the old boolean and npuDevice carries the name; the note is informational", () => {
    const f = facts({
      caps: { npu: { present: true, name: "Intel(R) AI Boost" } },
    });
    expect(f.npu).toBe(true);
    expect(f.npuDevice).toEqual({ present: true, name: "Intel(R) AI Boost" });
    expect(hw.npuSkipNote(f)).toBe("NPU found, not used for chat");
    const none = facts({});
    expect(none.npu).toBe(false);
    expect(none.npuDevice).toBeNull();
    expect(hw.npuSkipNote(none)).toBeNull();
  });

  it("a VM is a model string; HypervisorPresent alone (WSL2 host) is not", () => {
    const cases: Array<[Rec, boolean, RegExp | null]> = [
      [{ manufacturer: "VMware, Inc.", model: "VMware Virtual Platform" }, true, /^VMware/],
      [{ manufacturer: "innotek GmbH", model: "VirtualBox" }, true, /^VirtualBox/],
      [{ manufacturer: "QEMU", model: "Standard PC (Q35 + ICH9, 2009)" }, true, /^QEMU/],
      [{ manufacturer: "Red Hat", model: "KVM" }, true, /^KVM/],
      [{ manufacturer: "Microsoft Corporation", model: "Virtual Machine" }, true, /Hyper-V/],
      [{ manufacturer: "Dell Inc.", model: "XPS 15 9530", hypervisor: true }, false, null],
    ];
    for (const [input, isVirtual, why] of cases) {
      const out = hw.parseVirtualMachine(input);
      expect(out?.isVirtual).toBe(isVirtual);
      if (why) expect(out?.why).toMatch(why);
      else expect(out?.why).toBeNull();
    }
    expect(hw.parseVirtualMachine({ hypervisor: true })).toBeNull();
    expect(hw.parseVirtualMachine(null)).toBeNull();
  });

  it("CPU architecture: x64, native arm64, and x64 emulated on arm64 (host seen by env or WMI)", () => {
    expect(hw.cpuArchOf({ processArch: "x64", env: {} })).toBe("x64");
    expect(hw.cpuArchOf({ processArch: "x64", env: { PROCESSOR_ARCHITEW6432: "AMD64" } })).toBe(
      "x64",
    );
    expect(hw.cpuArchOf({ processArch: "arm64", env: {} })).toBe("arm64");
    expect(hw.cpuArchOf({ processArch: "x64", env: { PROCESSOR_ARCHITEW6432: "ARM64" } })).toBe(
      "x64-emulated-on-arm64",
    );
    expect(hw.cpuArchOf({ processArch: "x64", env: {}, wmiArch: 12 })).toBe(
      "x64-emulated-on-arm64",
    );
    expect(hw.cpuArchOf({ processArch: "arm64", env: {}, wmiArch: 12 })).toBe("arm64");
    expect(hw.cpuArchOf({ processArch: "ia32", env: {} })).toBeNull();
    expect(hw.cpuArchOf({})).toBeNull();
  });

  it("AMX from /proc/cpuinfo flags: true with amx_tile, false without, null without a flags line", () => {
    expect(hw.amxFromCpuinfo("flags\t: fpu avx512f amx_bf16 amx_tile amx_int8")).toBe(true);
    expect(hw.amxFromCpuinfo("flags\t: fpu avx2 fma")).toBe(false);
    expect(hw.amxFromCpuinfo("model name\t: x")).toBeNull();
    expect(hw.amxFromCpuinfo("")).toBeNull();
  });
});

describe("the static capability script carries the new probes and reaches the facts", () => {
  const STATIC = (extra: Rec) =>
    JSON.stringify({
      os: { ProductName: "Windows 11 Pro", CurrentBuildNumber: "26100", UBR: 1, EditionID: "Pro" },
      cpu: {
        name: "Test CPU",
        cores: 8,
        logical: 16,
        maxMhz: 3000,
        arch: 9,
        feat: { avx: true, avx2: true, avx512: false, fma: true, src: "IsProcessorFeaturePresent" },
      },
      video: [],
      ...extra,
    });
  const run = (answer: string) => async (script: string) =>
    script.includes("Win32_OperatingSystem")
      ? { ok: true, stdout: "{}", error: null }
      : { ok: true, stdout: answer, error: null };
  const options = (answer: string, extra: Rec = {}) => ({
    platform: "win32",
    os: { release: () => "10.0.26100", arch: () => "x64" },
    env: { SystemRoot: "C:\\Windows" },
    fsApi: {
      stat: () => Promise.reject(Object.assign(new Error("ENOENT"), { code: "ENOENT" })),
      readdir: () => Promise.resolve([]),
      readFile: () => Promise.reject(new Error("ENOENT")),
    },
    runPowerShell: run(answer),
    now: () => 1_800_000_000_000,
    root: "D:\\FRIDAY",
    cache: hw.createCapabilityCache(),
    ...extra,
  });
  const factsFrom = async (answer: string, extra: Rec = {}, ramGb = 16) => {
    const caps = await hw.detectCapabilities(options(answer, extra));
    return hw.hardwareFacts({ ...pc({ ramGb, caps }), arch: "x64" });
  };

  it("asks for the NPU, the VM strings, the display devices and AMX inside the one script", () => {
    const script = hw.CAPABILITY_SCRIPTS.STATIC_SCRIPT;
    expect(script).toContain("Get-PnpDevice -Class NeuralProcessors");
    expect(script).toContain("Win32_ComputerSystem");
    expect(script).toContain("Get-PnpDevice -Class Display");
    expect(script).toContain("GetEnabledXStateFeatures");
    expect(script).toContain("arch=$c[0].Architecture");
    expect(script).not.toMatch(/[\r\n"`]/);
  });

  it("a Core Ultra laptop: NPU, real PC (hypervisor flag only), x64, AMX measured by the OS", async () => {
    const f = await factsFrom(
      STATIC({
        vm: { manufacturer: "Dell Inc.", model: "XPS 13", hypervisor: true },
        npu: [{ name: "Intel(R) AI Boost", present: true, cls: "NeuralProcessors" }],
        display: [{ name: "Intel(R) Arc(TM) Graphics", present: true, status: "OK" }],
        amx: true,
      }),
    );
    expect(f.npuDevice).toEqual({ present: true, name: "Intel(R) AI Boost" });
    expect(f.vm).toEqual({ isVirtual: false, why: null });
    expect(f.cpu.arch).toBe("x64");
    expect(f.amx).toBe(true);
  });

  it("a VMware guest is virtual, and the facts say why", async () => {
    const f = await factsFrom(
      STATIC({ vm: { manufacturer: "VMware, Inc.", model: "VMware7,1", hypervisor: true } }),
    );
    expect(f.vm).toEqual({ isVirtual: true, why: "VMware: VMware, Inc. VMware7,1" });
    expect(hw.gpuSkipReason(f)).toBe("no GPU available (virtual machine, GPU not passed through)");
  });

  it("a Snapdragon PC: native arm64 is arm64; an x64 build on it is emulated and AMX is null", async () => {
    const native = await factsFrom(STATIC({ amx: true }), {
      os: { release: () => "10.0.26100", arch: () => "arm64" },
    });
    expect(native.cpu.arch).toBe("arm64");
    expect(native.amx).toBeNull();
    const emulated = await factsFrom(STATIC({ amx: true }), {
      env: { SystemRoot: "C:\\Windows", PROCESSOR_ARCHITEW6432: "ARM64" },
    });
    expect(emulated.cpu.arch).toBe("x64-emulated-on-arm64");
    expect(emulated.amx).toBeNull();
  });

  it("when the probe fails every new fact is null, never a guess and never an exception", async () => {
    const f = await factsFrom("this is not json");
    expect(f.vm).toBeNull();
    expect(f.npuDevice).toBeNull();
    expect(f.amx).toBeNull();
    expect(f.npu).toBe(false);
    const thrown = await hw.detectCapabilities(
      options("{}", {
        runPowerShell: () => {
          throw new Error("powershell missing");
        },
      }),
    );
    expect(thrown).toBeTruthy();
  });

  it("on Linux AMX comes from cpuinfo flags and the Windows-only facts stay null", async () => {
    const caps = (await hw.detectCapabilities({
      platform: "linux",
      os: { release: () => "6.1.0", arch: () => "x64" },
      env: {},
      fsApi: {
        stat: () => Promise.reject(Object.assign(new Error("ENOENT"), { code: "ENOENT" })),
        readdir: () => Promise.resolve([]),
        readFile: () => Promise.resolve("flags\t: fpu avx2 avx512f amx_tile amx_int8\n"),
      },
      runPowerShell: async () => ({ ok: false, stdout: null, error: "none" }),
      now: () => 1_800_000_000_000,
      cache: hw.createCapabilityCache(),
    })) as Rec;
    expect(caps["amx"]).toBe(true);
    expect(caps["vm"]).toBeNull();
    expect(caps["npu"]).toBeNull();
  });
});

describe("disk speed: only before a download of 5 GB or more, time-boxed, always cleaned up", () => {
  function fakeDisk(opts: { failOpen?: boolean; stepMs?: number } = {}) {
    const log = { opened: [] as string[], unlinked: [] as string[], written: 0, synced: 0 };
    let clock = 0;
    const fsApi = {
      open: async (file: string) => {
        if (opts.failOpen) throw new Error("EACCES");
        log.opened.push(file);
        return {
          write: async (_buffer: Buffer, _offset: number, length: number) => {
            log.written += length;
          },
          sync: async () => {
            log.synced += 1;
          },
          close: async () => undefined,
        };
      },
      unlink: async (file: string) => {
        log.unlinked.push(file);
      },
    };
    const now = () => {
      clock += opts.stepMs ?? 100;
      return clock;
    };
    return { fsApi, now, log };
  }

  it("a 3 GB download writes nothing and reads nothing", async () => {
    const disk = fakeDisk();
    const out = await hw.diskSpeedBeforeDownload({
      dir: "D:\\FRIDAY",
      plannedBytes: 3 * GB,
      fsApi: disk.fsApi,
      now: disk.now,
    });
    expect(out).toBeNull();
    expect(disk.log.opened).toEqual([]);
  });

  it("a 6 GB download writes 256 MB, syncs, reports MB/s and deletes its file", async () => {
    const disk = fakeDisk();
    const out = await hw.diskSpeedBeforeDownload({
      dir: "D:\\FRIDAY",
      plannedBytes: 6 * GB,
      fsApi: disk.fsApi,
      now: disk.now,
    });
    expect(out).toMatchObject({ bytes: 256 * 1024 ** 2, complete: true });
    expect(Number(out?.["mbPerSecond"])).toBeGreaterThan(0);
    expect(disk.log.written).toBe(256 * 1024 ** 2);
    expect(disk.log.synced).toBe(1);
    expect(disk.log.unlinked).toHaveLength(1);
    expect(disk.log.unlinked[0]).toContain("friday-disk-probe-");
  });

  it("stops at the time box with a partial, honest reading", async () => {
    const disk = fakeDisk({ stepMs: 400 });
    const out = await hw.probeDiskWriteSpeed({
      dir: "D:\\FRIDAY",
      timeoutMs: 2000,
      fsApi: disk.fsApi,
      now: disk.now,
    });
    expect(out?.["complete"]).toBe(false);
    expect(Number(out?.["bytes"])).toBeLessThan(256 * 1024 ** 2);
    expect(disk.log.unlinked).toHaveLength(1);
  });

  it("a drive that refuses the write is null, not an exception, and the cleanup still runs", async () => {
    const disk = fakeDisk({ failOpen: true });
    await expect(
      hw.probeDiskWriteSpeed({ dir: "D:\\FRIDAY", fsApi: disk.fsApi, now: disk.now }),
    ).resolves.toBeNull();
    expect(disk.log.unlinked).toHaveLength(1);
    await expect(hw.probeDiskWriteSpeed({})).resolves.toBeNull();
  });
});
