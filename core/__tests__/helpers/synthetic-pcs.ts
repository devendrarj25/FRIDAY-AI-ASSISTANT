/**
 * Deterministic fake PCs for the setup plan: pure facts (the shape electron/hardware.cjs measures) with no hardware, no
 * network and no real disk. `base` is a mid CPU-only PC; `nvidia`, `other` (AMD or Intel card), `intel` (an Intel
 * Arc card), `igpu` (graphics that share system memory) and `lowDisk` build the others; `grid` is the whole table of
 * PCs the property test walks (RAM x video memory x vendor x free disk), always in the same order.
 */

export type Facts = Record<string, any>;

export const base = (extra: Facts = {}): Facts => ({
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
  cpu: { avx2: true, avx512: false },
  vulkan: false,
  cuda: { driverCuda: null, cublas12: null, cudnn9: null, runtimeFilesFound: null },
  network: { online: true, metered: false },
  power: { batteryPresent: false, onAc: true },
  health: { level: "ok", reasons: [] },
  ...extra,
});

export const nvidia = (
  vramGb: number,
  freeGb: number,
  extra: Facts = {},
  card: Facts = {},
): Facts =>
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
        unifiedMemory: false,
        computeCap: 7.5,
        ...card,
      },
    ],
    cudaReady: true,
    driverVersion: "576.80",
    vulkan: true,
    cuda: { driverCuda: "12.6", cublas12: false, cudnn9: false, runtimeFilesFound: false },
    ...extra,
  });

export const other = (
  vendor: "amd" | "intel",
  vramGb: number,
  card: Facts = {},
  extra: Facts = {},
): Facts =>
  base({
    vramGb,
    gpuVendor: vendor,
    gpuName: "Test card",
    gpus: [
      {
        vendor,
        name: "Test card",
        vramGb,
        vramCapped: false,
        driver: "31.0",
        integrated: false,
        unifiedMemory: false,
        computeCap: null,
        ...card,
      },
    ],
    vulkan: true,
    ...extra,
  });

export const noGpu = (ramGb: number, extra: Facts = {}): Facts =>
  base({ ramGb, ramFreeGb: ramGb - 2, ...extra });

/** A discrete Intel Arc card. */
export const intel = (vramGb: number, extra: Facts = {}): Facts =>
  other("intel", vramGb, { name: "Test Arc card" }, extra);

/** Graphics that share system memory: counted as no GPU by the plan. */
export const igpu = (ramGb: number, extra: Facts = {}): Facts =>
  base({
    ramGb,
    ramFreeGb: ramGb - 2,
    vramGb: 1,
    gpuVendor: "intel",
    gpuName: "Test integrated graphics",
    gpus: [
      {
        vendor: "intel",
        name: "Test integrated graphics",
        vramGb: 1,
        vramCapped: false,
        driver: "31.0",
        integrated: true,
        unifiedMemory: true,
        computeCap: null,
      },
    ],
    vulkan: true,
    ...extra,
  });

/** The same facts with `diskFreeGb` free on the model drive. */
export const lowDisk = (facts: Facts, diskFreeGb: number): Facts => ({ ...facts, diskFreeGb });

// 128 is above the planning ceiling (config/setup-thresholds.json ramCeilingGb): it must plan exactly as 64
export const RAM_GB = [8, 12, 16, 24, 32, 48, 64, 128] as const;
export const VRAM_GB = [0, 2, 4, 6, 8, 12, 16, 24, 48] as const;
export const VENDORS = ["nvidia", "amd", "intel", "igpu"] as const;
export const DISK_GB = [8, 30, 200] as const;

export type Vendor = (typeof VENDORS)[number];
export type GridPc = {
  name: string;
  ram: number;
  vram: number;
  vendor: Vendor;
  disk: number;
  facts: Facts;
};

/** One PC of the grid. VRAM 0 is a PC with no card (every vendor then reads as the same CPU-only PC). */
export function pcOf(ram: number, vram: number, vendor: Vendor, disk: number): GridPc {
  const sized = { ramGb: ram, ramFreeGb: Math.round(ram * 0.7) };
  let facts: Facts;
  if (vram === 0) facts = noGpu(ram);
  else if (vendor === "nvidia") facts = nvidia(vram, vram - 0.3, sized);
  else if (vendor === "igpu") facts = igpu(ram);
  else facts = other(vendor, vram, {}, sized);
  return {
    name: `${ram} GB RAM, ${vram ? `${vram} GB ${vendor}` : "no card"}, ${disk} GB free`,
    ram,
    vram,
    vendor,
    disk,
    facts: lowDisk(facts, disk),
  };
}

/** Every PC of the table, in one fixed order. A PC with no card appears once (vendor "nvidia" stands for it). */
export function grid(): GridPc[] {
  const out: GridPc[] = [];
  for (const ram of RAM_GB)
    for (const vram of VRAM_GB)
      for (const vendor of VENDORS) {
        if ((vram === 0 && vendor !== "nvidia") || (vendor === "igpu" && vram !== 2)) continue;
        for (const disk of DISK_GB) out.push(pcOf(ram, vram, vendor, disk));
      }
  return out;
}

/* ------------------------------------------------------------------------------------------------------------------
 * PC classes beyond the RAM x video memory x vendor x disk table: the processor architecture, the line, the power,
 * the NVIDIA driver tier, the Vulkan answer, a hybrid laptop, no AVX2, the compute capability, an unread disk and a
 * session without administrator rights. Windows 11 and 8 GB of RAM are the floor, so no class sits below them.
 * ---------------------------------------------------------------------------------------------------------------- */

/** The architectures the hardware probe reports: native x64, native ARM64, and an x64 app on an ARM64 PC. */
export const ARCHES = ["x64", "arm64", "x64-emulated-on-arm64"] as const;
/** A driver tier of the NVIDIA card: no driver at all, and the floors that matter (520 below 527.41, 551, 570.65, 576, 580). */
export const DRIVER_TIERS = [
  { name: "missing", driver: null, cuda: null },
  { name: "520", driver: "520.10", cuda: null },
  { name: "551", driver: "551.61", cuda: "12.4" },
  { name: "570.65", driver: "570.65", cuda: "12.8" },
  { name: "576", driver: "576.02", cuda: "12.9" },
  { name: "580", driver: "580.88", cuda: "13.0" },
] as const;
export type DriverTier = (typeof DRIVER_TIERS)[number];

export const onArch = (facts: Facts, arch: (typeof ARCHES)[number]): Facts => ({ ...facts, arch });
export const offline = (facts: Facts): Facts => ({
  ...facts,
  network: { online: false, metered: false },
});
export const metered = (facts: Facts): Facts => ({
  ...facts,
  network: { online: true, metered: true },
});
export const onBattery = (facts: Facts): Facts => ({
  ...facts,
  power: { batteryPresent: true, onAc: false },
});
export const noAvx2 = (facts: Facts): Facts => ({ ...facts, cpu: { avx2: false, avx512: false } });
export const withVulkan = (facts: Facts, vulkan: boolean | null): Facts => ({ ...facts, vulkan });
export const noAdmin = (facts: Facts): Facts => ({ ...facts, admin: false });
export const nullDisk = (facts: Facts): Facts => ({ ...facts, diskFreeGb: null });
export const withComputeCap = (facts: Facts, cap: number | null): Facts => ({
  ...facts,
  gpus: (facts["gpus"] as Facts[]).map((g) =>
    g["vendor"] === "nvidia" ? { ...g, computeCap: cap } : g,
  ),
});

/**
 * An NVIDIA PC at one driver tier. `cudaReady` follows the driver as the hardware probe sets it (527 or newer), and the
 * CUDA level nvidia-smi prints is there only when a driver is. `windowsText` carries the driver as Windows prints it
 * (WMI `32.0.15.8088`) when nvidia-smi was silent.
 */
export function nvidiaAt(
  vramGb: number,
  tier: DriverTier,
  extra: Facts = {},
  windowsText = false,
): Facts {
  const major = tier.driver ? Number(tier.driver.split(".")[0]) : 0;
  const driver = tier.driver && windowsText ? toWindowsDriver(tier.driver) : tier.driver;
  return nvidia(
    vramGb,
    vramGb - 0.3,
    {
      driverVersion: driver,
      cudaReady: major >= 527,
      cuda: {
        driverCuda: windowsText ? null : tier.cuda,
        cublas12: false,
        cudnn9: false,
        runtimeFilesFound: false,
      },
      ...extra,
    },
    { driver },
  );
}

/** `576.02` as WMI prints it: the marketing number sits in the last five digits (`32.0.15.7602`; `580.88` is `32.0.15.8088`). */
export function toWindowsDriver(number: string): string {
  const [major = "0", minor = "00"] = number.split(".");
  const digits = `${major}${minor.padEnd(2, "0")}`.slice(-5).padStart(5, "0");
  return `32.0.15.${digits.slice(-5)}`;
}

/** A laptop with an integrated part and a discrete card next to it: the discrete one is the one FRIDAY uses. */
export const hybrid = (vendor: "nvidia" | "amd", vramGb: number, extra: Facts = {}): Facts => {
  const dgpu = vendor === "nvidia" ? nvidia(vramGb, vramGb - 0.3) : other("amd", vramGb);
  const integrated = {
    vendor: "intel",
    name: "Test integrated graphics",
    vramGb: 1,
    vramCapped: false,
    driver: "31.0",
    integrated: true,
    unifiedMemory: true,
    computeCap: null,
  };
  return {
    ...dgpu,
    gpus: [integrated, ...(dgpu["gpus"] as Facts[])],
    hybrid: { integrated: true, discrete: true, discreteVisible: true },
    ...extra,
  };
};

export type ClassPc = { name: string; facts: Facts; tags: string[] };

/** Every PC class of the second table, in one fixed order. Each carries the tags the properties select on. */
export function classes(): ClassPc[] {
  const out: ClassPc[] = [];
  const add = (name: string, facts: Facts, ...tags: string[]) =>
    out.push({ name, facts: { ...facts }, tags });
  for (const arch of ARCHES)
    for (const ram of [16, 32]) {
      add(`${arch}, ${ram} GB, no card`, onArch(noGpu(ram), arch), "arch", arch);
      add(
        `${arch}, ${ram} GB, NVIDIA card`,
        onArch(nvidia(8, 7.7, { ramGb: ram }), arch),
        "arch",
        arch,
        "card",
      );
      add(
        `${arch}, ${ram} GB, AMD card`,
        onArch(other("amd", 12, {}, { ramGb: ram }), arch),
        "arch",
        arch,
        "card",
      );
    }
  for (const tier of DRIVER_TIERS)
    for (const windowsText of [false, true]) {
      if (windowsText && !tier.driver) continue;
      add(
        `NVIDIA 8 GB, driver ${tier.name}${windowsText ? " (Windows text)" : ""}`,
        nvidiaAt(8, tier, {}, windowsText),
        "driver",
        tier.name,
      );
    }
  for (const vulkan of [true, false, null] as const)
    for (const vendor of ["amd", "intel"] as const)
      add(
        `${vendor} 12 GB, Vulkan ${vulkan}`,
        withVulkan(other(vendor, 12), vulkan),
        "vulkan",
        String(vulkan),
      );
  add("hybrid laptop, Intel + NVIDIA 6 GB", hybrid("nvidia", 6), "hybrid");
  add("hybrid laptop, Intel + AMD 8 GB", hybrid("amd", 8), "hybrid");
  add("no AVX2, no card", noAvx2(noGpu(16)), "avx2");
  add("no AVX2, NVIDIA 8 GB", noAvx2(nvidia(8, 7.7)), "avx2");
  for (const cap of [null, 5.2, 6.1, 7.5, 8.6, 12])
    add(`NVIDIA 8 GB, compute ${cap}`, withComputeCap(nvidia(8, 7.7), cap), "cap");
  add("offline, no card", offline(noGpu(16)), "offline");
  add("offline, NVIDIA 8 GB", offline(nvidia(8, 7.7)), "offline");
  add("metered, NVIDIA 8 GB", metered(nvidia(8, 7.7)), "metered");
  add("on battery, NVIDIA 8 GB", onBattery(nvidia(8, 7.7)), "battery");
  add("disk not read, no card", nullDisk(noGpu(16)), "disk");
  add("disk not read, NVIDIA 8 GB", nullDisk(nvidia(8, 7.7)), "disk");
  add("no administrator rights, NVIDIA 8 GB", noAdmin(nvidia(8, 7.7)), "admin");
  add("offline ARM64, no card", offline(onArch(noGpu(16), "arm64")), "offline", "arch");
  return out;
}
