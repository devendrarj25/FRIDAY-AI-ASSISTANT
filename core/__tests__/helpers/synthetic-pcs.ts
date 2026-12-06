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

export const RAM_GB = [16, 24, 32, 48, 64] as const;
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
