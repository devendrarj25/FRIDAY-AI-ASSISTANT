/**
 * The 16 GB voice budget: which speech size, compute type and packs a machine gets, with fake hardware.
 * `electron/voice-weights.cjs` is what setup and Doctor call; `hardware-profile.ts` is the same table for the
 * Models page, and the parity test at the end keeps the two equal. No GPU, no network, no weights.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { recordsOfManifest, seedResolved } from "./helpers/resolved-fixture";
import { createRequire } from "node:module";
import { budgetFor as tsBudgetFor } from "../../src/lib/friday/voice-engine/hardware-profile";
import { voiceModelFacts } from "../../src/lib/friday/model-catalog";

const require_ = createRequire(import.meta.url);

type Budget = {
  profile: "lite" | "balanced" | "quality";
  sttSize: string;
  sttDevice: "cpu" | "cuda";
  sttCompute: "int8" | "float16";
  ttsEngine: string;
  packs: {
    id: string;
    install: string[];
    optional: string[];
    skipped: { id: string; reason: string }[];
  }[];
  install: string[];
  optionalInstall: string[];
  finalDecoder?: { size: string; catalogId: string; auto: boolean; reason: string };
  allowedSizes: string[];
  maxResidentModels: number;
  idleUnloadMs: number;
  threads: number;
  speechBudgetGb: number;
  notes: string[];
};
type Gpu = {
  name?: string;
  vramGb?: number;
  vramFreeGb?: number;
  cudaRuntimeReady?: boolean;
  cudaDriverReady?: boolean;
};
const weights = require_("../../electron/voice-weights.cjs") as {
  budgetFor: (
    total: number,
    free: number,
    vram: number,
    gpu?: Gpu,
    options?: { cpuThreads?: number; cpuClass?: string },
  ) => Budget;
  probeHardware: (deps?: Record<string, unknown>) => {
    totalRamGb: number;
    freeRamGb: number;
    cpuThreads: number;
    gpu: { name: string; vramGb: number; source: string; cudaRuntimeReady: boolean };
  };
};

const budget = (total: number, free: number, vram = 0, gpu: Gpu = {}, cpuThreads = 8) =>
  weights.budgetFor(total, free, vram, gpu, { cpuThreads });
const BIG = ["medium", "large-v3-turbo", "large-v3"];

describe("the 16 GB CPU-only budget", () => {
  const b = budget(16, 10);

  it("makes small int8 the primary and never allows a big size on a CPU-only 16 GB machine", () => {
    expect(b.profile).toBe("balanced");
    expect(b.sttSize).toBe("small");
    expect(b.sttDevice).toBe("cpu");
    expect(b.sttCompute).toBe("int8");
    expect(b.allowedSizes).toEqual(["tiny", "base", "small"]);
    for (const size of BIG) expect(b.allowedSizes).not.toContain(size);
    expect(b.ttsEngine).toBe("supertonic");
  });

  it("holds the owner's memory policy: two resident models, speech at most 4 GB, idle unload", () => {
    expect(b.maxResidentModels).toBe(2);
    expect(b.speechBudgetGb).toBeLessThanOrEqual(4);
    expect(b.speechBudgetGb).toBeGreaterThanOrEqual(2);
    expect(b.idleUnloadMs).toBe(600_000); // the same ten minutes as kernel/stt.py
    expect(b.threads).toBe(4); // half of 8 logical processors
  });

  it("installs the primary ear, Smart Turn, Silero VAD, Supertonic and the Hindi ear, in that order of need", () => {
    expect(b.install).toEqual([
      "silero-vad",
      "smart-turn",
      "faster-whisper-small",
      "supertonic-3",
      "hindi-ear",
      "hindi-punct",
    ]);
    const hindi = b.packs.find((p) => p.id === "voice-pack-hindi")!;
    expect(hindi.install).toEqual(["hindi-ear", "hindi-punct", "supertonic-3"]);
    expect(hindi.optional).toEqual(["hindi-light-tts", "hindi-fallback-ear"]);
    const hinglish = b.packs.find((p) => p.id === "voice-pack-hinglish")!;
    expect(hinglish.optional).toContain("hinglish-ear");
  });

  it("says in words why a big size is not loaded", () => {
    expect(b.notes.join(" ")).toMatch(/large-v3/);
    expect(b.notes.join(" ")).toMatch(/CPU/);
  });
});

describe("RAM sizes", () => {
  it("8 GB gets small, 6 GB gets base, under 4 GB gets tiny (the same steps as the boot rule)", () => {
    expect(budget(8, 5).sttSize).toBe("small");
    expect(budget(6, 4).sttSize).toBe("base");
    expect(budget(4, 2.5).sttSize).toBe("base");
    expect(budget(3, 2).sttSize).toBe("tiny");
    expect(budget(6, 4).profile).toBe("lite");
  });

  it("32 GB CPU-only is still small: a bigger ear is not auto-loaded without a verified GPU", () => {
    const b32 = budget(32, 24);
    expect(b32.sttSize).toBe("small");
    for (const size of BIG) expect(b32.allowedSizes).not.toContain(size);
    expect(b32.speechBudgetGb).toBeLessThanOrEqual(4);
  });

  it("free memory never decides the plan: 16 GB with 3 GB or 1 GB free plans exactly like 10 GB free", () => {
    const roomy = budget(16, 10);
    for (const free of [3, 1, 0.2, NaN]) {
      const tight = budget(16, free);
      expect(tight).toEqual(roomy);
      expect(tight.sttSize).toBe("small");
      expect(tight.speechBudgetGb).toBe(4);
      expect(tight.notes.join(" ")).not.toMatch(/free memory|GB free/i);
    }
  });

  it("a CPU-only 16 GB PC keeps large-v3-turbo on disk as the optional final decoder, never the live ear", () => {
    for (const total of [15.8, 16, 32]) {
      const b16 = budget(total, 5);
      expect(b16.sttSize).toBe("small");
      expect(b16.allowedSizes).not.toContain("large-v3-turbo");
      expect(b16.optionalInstall).toContain("faster-whisper-large-v3-turbo");
      expect(b16.install).not.toContain("faster-whisper-large-v3-turbo");
      expect(b16.finalDecoder).toEqual({
        size: "large-v3-turbo",
        catalogId: "faster-whisper-large-v3-turbo",
        auto: false,
        reason: expect.stringMatching(/off until it is measured/),
      });
    }
    // below 16 GB, or on a low-end processor, there is no final decoder at all
    expect(budget(8, 5).finalDecoder).toBeUndefined();
    expect(budget(8, 5).optionalInstall).not.toContain("faster-whisper-large-v3-turbo");
    const weak = weights.budgetFor(16, 10, 0, {}, { cpuThreads: 8, cpuClass: "low" });
    expect(weak.finalDecoder).toBeUndefined();
  });

  it("a PC that reports 15.8 GB is a 16 GB PC", () => {
    expect(budget(15.8, 9).sttSize).toBe("small");
  });

  it("unknown values never crash and never pick a big size", () => {
    for (const args of [
      [0, 0],
      [NaN, NaN],
      [-1, 5],
      [16, NaN],
    ] as [number, number][]) {
      const b0 = budget(args[0], args[1]);
      expect(["tiny", "base", "small"]).toContain(b0.sttSize);
      expect(b0.maxResidentModels).toBe(2);
    }
  });
});

describe("the GPU is used only after the runtime check", () => {
  it("an NVIDIA card whose CUDA 12 libraries are not verified stays on the CPU, and says why", () => {
    const b = budget(16, 10, 8, { name: "NVIDIA GeForce RTX 3070", cudaRuntimeReady: false });
    expect(b.sttDevice).toBe("cpu");
    expect(b.sttCompute).toBe("int8");
    expect(b.sttSize).toBe("small");
    for (const size of BIG) expect(b.allowedSizes).not.toContain(size);
    expect(b.notes.join(" ")).toMatch(/cuBLAS|CUDA/);
    expect(b.notes.join(" ")).toMatch(/never downloads CUDA/i);
  });

  it("a driver that can run CUDA 12 picks no GPU size; it only adds the upgrade the installer shows", () => {
    const b = budget(16, 10, 8, { name: "NVIDIA GeForce RTX 3070", cudaDriverReady: true });
    expect(b).toMatchObject({ sttDevice: "cpu", sttCompute: "int8", sttSize: "small" });
    expect(b).toMatchObject({ gpuUpgrade: { needs: "cuda-runtime", vramGb: 8 } });
    expect(budget(16, 10, 8, { cudaRuntimeReady: true, cudaDriverReady: true })).not.toHaveProperty(
      "gpuUpgrade",
    );
  });

  it("a verified 8 GB card on 16 GB RAM may use float16 and a bigger ear", () => {
    const b = budget(16, 10, 8, { name: "NVIDIA GeForce RTX 3070", cudaRuntimeReady: true });
    expect(b.profile).toBe("quality");
    expect(b.sttDevice).toBe("cuda");
    expect(b.sttCompute).toBe("float16");
    expect(b.sttSize).toBe("large-v3-turbo");
    expect(b.allowedSizes).toContain("large-v3-turbo");
    expect(b.allowedSizes).not.toContain("large-v3"); // the biggest size stays the owner's own lock
  });

  it("the owner's PC (15.8 GB RAM, RTX 2060 6 GB, CUDA verified) listens with large-v3-turbo on the GPU, by TOTAL video memory", () => {
    const gpu = { name: "NVIDIA GeForce RTX 2060", cudaRuntimeReady: true, vramFreeGb: 0.5 };
    const b = budget(15.8, 5, 6, gpu);
    expect(b).toMatchObject({ profile: "quality", sttDevice: "cuda", sttSize: "large-v3-turbo" });
    expect(b.allowedSizes).toEqual(["tiny", "base", "small", "medium", "large-v3-turbo"]);
    expect(b.notes.join(" ")).not.toMatch(/resident|GB free|usable beside/);
    expect(b.finalDecoder).toBeUndefined();
    // a 3 GB card is enough for the large GPU ear; 2.5 GB carries the small ear on the GPU instead
    expect(budget(16, 10, 3, { cudaRuntimeReady: true }).sttSize).toBe("large-v3-turbo");
    expect(budget(16, 10, 2.5, { cudaRuntimeReady: true })).toMatchObject({
      sttDevice: "cuda",
      sttSize: "small",
      sttCompute: "int8_float16",
    });
  });

  it("a verified small card carries the small ear on the GPU from 1.2 GB left, and stays on the CPU below", () => {
    const small = budget(16, 10, 2, { cudaRuntimeReady: true });
    expect(small).toMatchObject({
      sttDevice: "cuda",
      sttSize: "small",
      sttCompute: "int8_float16",
    });
    expect(small.notes.join(" ")).toMatch(/small runs at int8_float16/);
    expect(budget(16, 10, 1.2, { cudaRuntimeReady: true })).toMatchObject({
      sttDevice: "cuda",
      sttSize: "small",
      sttCompute: "int8_float16",
    });
    const tiny = budget(16, 10, 1, { cudaRuntimeReady: true });
    expect(tiny).toMatchObject({ sttDevice: "cpu", sttSize: "small", sttCompute: "int8" });
    expect(tiny.notes.join(" ")).toMatch(/below the 1\.2 GB GPU speech needs/);
    // the CUDA libraries stay the gate: an unverified 2 GB card never carries speech
    expect(budget(16, 10, 2, { cudaRuntimeReady: false }).sttDevice).toBe("cpu");
  });

  it("a verified card with little RAM left does not get a big size", () => {
    const b = budget(8, 5, 8, { cudaRuntimeReady: true });
    expect(b.sttSize).toBe("small");
  });
});

describe("the Node-side probe", () => {
  it("reads memory and processors from the OS and the GPU from Electron when it is there", () => {
    const probe = weights.probeHardware({
      os: {
        totalmem: () => 16 * 1024 ** 3,
        freemem: () => 9.5 * 1024 ** 3,
        cpus: () => new Array(8).fill({}),
        platform: () => "win32",
      },
      gpuInfo: {
        gpuDevice: [{ active: true, vendorId: 0x10de, deviceString: "NVIDIA GeForce RTX 3070" }],
      },
      nvidiaSmi: () => "",
    });
    expect(probe.totalRamGb).toBe(16);
    expect(probe.freeRamGb).toBe(9.5);
    expect(probe.cpuThreads).toBe(8);
    expect(probe.gpu.name).toMatch(/RTX 3070/);
    expect(probe.gpu.cudaRuntimeReady).toBe(false); // only the kernel's own check can say true
  });

  it("takes video memory from nvidia-smi when Electron does not give it, with no new dependency", () => {
    const probe = weights.probeHardware({
      os: {
        totalmem: () => 16 * 1024 ** 3,
        freemem: () => 8 * 1024 ** 3,
        cpus: () => new Array(4).fill({}),
        platform: () => "win32",
      },
      nvidiaSmi: () => "NVIDIA GeForce GTX 1660, 6144\n",
    });
    expect(probe.gpu).toMatchObject({
      name: "NVIDIA GeForce GTX 1660",
      vramGb: 6,
      source: "nvidia-smi",
    });
  });

  it("is quiet and CPU-only when nothing answers", () => {
    const probe = weights.probeHardware({
      os: {
        totalmem: () => 8 * 1024 ** 3,
        freemem: () => 4 * 1024 ** 3,
        cpus: () => [{}, {}],
        platform: () => "linux",
      },
      nvidiaSmi: () => {
        throw new Error("not found");
      },
    });
    expect(probe.gpu).toMatchObject({ name: "", vramGb: 0, source: "none" });
  });
});

describe("the Models page table is the same as setup's", () => {
  const cases: [number, number, number, Gpu][] = [
    [16, 10, 0, {}],
    [16, 3, 0, {}],
    [16, 1, 0, {}],
    [8, 5, 0, {}],
    [6, 4, 0, {}],
    [3, 2, 0, {}],
    [32, 24, 0, {}],
    [16, 10, 8, { cudaRuntimeReady: true }],
    [16, 10, 8, { cudaRuntimeReady: false }],
    [16, 10, 5, { cudaRuntimeReady: true }],
    [15.8, 5, 6, { name: "NVIDIA GeForce RTX 2060", cudaRuntimeReady: true }],
    [15.8, 1, 0, {}],
    [8, 5, 8, { cudaRuntimeReady: true }],
    [16, 10, 2, { cudaRuntimeReady: true }],
    [16, 10, 1.2, { cudaRuntimeReady: true }],
    [16, 10, 1, { cudaRuntimeReady: true }],
    [8, 5, 2, { cudaRuntimeReady: true }],
    [16, 10, 8, { name: "NVIDIA GeForce RTX 3070", cudaDriverReady: true }],
    [16, 10, 8, { cudaRuntimeReady: true, cudaDriverReady: true }],
  ];
  for (const [total, free, vram, gpu] of cases) {
    it(`budgetFor(${total}, ${free}, ${vram}, ${JSON.stringify(gpu)})`, () => {
      expect(tsBudgetFor(total, free, vram, gpu, { cpuThreads: 8 })).toEqual(
        budget(total, free, vram, gpu),
      );
    });
  }
});

describe("the catalog's manifest fields are the pinned ones", () => {
  const registry = require_("../../electron/voice-weights.cjs") as {
    modelRegistry: () => { catalogId: string }[];
    manifestOf: (id: string) => Record<string, unknown> | null;
    fileSets: () => { id: string; diskBytes: number }[];
  };

  // The pins keep a size hint; the exact size of each file is the resolver's record. Here the resolver has read the files
  // the release manifest copies, so a derived ear's release plan exists and its disk bytes are the converted files' sum.
  let seeded: ReturnType<typeof seedResolved>;
  beforeAll(() => {
    seeded = seedResolved(recordsOfManifest());
  });
  afterAll(() => seeded.restore());

  it("every pinned voice model has the same fields and numbers on both sides, and the disk bytes are the pins' sum", () => {
    const ids = registry.modelRegistry().map((row) => row.catalogId);
    expect(ids.length).toBe(26); // 14 before the two denoisers, the speaker model, the Vaani ear, the streaming ear, the Trelis Hinglish ear, the wake embedding, the four acquired-ear rows (English, Swift, Quick and its vocabulary) and FRIDAY Ear Hinglish Pro (the converted copy)
    expect(ids).toEqual(
      expect.arrayContaining([
        "denoise-dpdfnet",
        "denoise-gtcrn",
        "speaker-wespeaker",
        "hindi-vaani-ear",
        "stream-ear-nemotron",
        "hinglish-ear-trelis",
        "wake-embed",
      ]),
    );
    // A file set (several single files from the publisher's host, no repository to pin) is a catalog model of its own
    // beside the registry: the same facts table carries it, its disk bytes are the pinned files' sum.
    const sets = registry.fileSets();
    expect(sets.map((set) => set.id)).toEqual(["moonshine-en"]);
    expect(Object.keys(voiceModelFacts).sort()).toEqual(
      [...ids, ...sets.map((set) => set.id)].sort(),
    );
    for (const set of sets) expect(voiceModelFacts[set.id]?.diskBytes, set.id).toBe(set.diskBytes);
    for (const id of ids) {
      const node = registry.manifestOf(id)!;
      const web = voiceModelFacts[id]!;
      for (const key of Object.keys(web) as (keyof typeof web)[]) {
        expect(web[key], `${id}.${key}`).toEqual(node[key]);
      }
    }
  });

  it("plans a derived ear with its source pin's size hints until the resolver has answered", () => {
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), "friday-hw-empty-"));
    const saved = process.env["FRIDAY_ROOT"];
    try {
      process.env["FRIDAY_ROOT"] = empty;
      const pins = require_("../../electron/voice-pins.cjs") as {
        refreshResolved: () => void;
        PINS: Record<string, { files: Record<string, { sizeHint: number; bytes: number | null }> }>;
      };
      pins.refreshResolved();
      const source = pins.PINS["Oriserve/Whisper-Hindi2Hinglish-Apex"]!;
      expect(Object.values(source.files).every((row) => row.bytes === null)).toBe(true);
      const hints = Object.values(source.files).reduce((sum, row) => sum + row.sizeHint, 0);
      expect(hints).toBe(1622643843);
      expect(registry.manifestOf("hinglish-ear-pro")!["diskBytes"]).toBe(hints);
      // Resolved, the same ear is the converted copy the catalog shows.
      expect(voiceModelFacts["hinglish-ear-pro"]!.diskBytes).toBe(825369378);
    } finally {
      if (saved === undefined) delete process.env["FRIDAY_ROOT"];
      else process.env["FRIDAY_ROOT"] = saved;
      (
        require_("../../electron/voice-pins.cjs") as { refreshResolved: () => void }
      ).refreshResolved();
      fs.rmSync(empty, { recursive: true, force: true });
    }
  });
});
