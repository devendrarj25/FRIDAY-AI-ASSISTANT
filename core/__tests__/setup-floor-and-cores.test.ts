import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const thresholds = require("../../electron/setup-thresholds.cjs");
const identity = require("../../electron/pc-identity.cjs");
const hw = require("../../electron/hardware.cjs");
const governor = require("../../electron/model-load-manager.cjs");
const topo = require("../../electron/cpu-topology.cjs");
const setupPlan = require("../../electron/setup-plan.cjs");
const models = require("../../scripts/prefetch-models.cjs");

describe("the floor and the ceiling live in config/setup-thresholds.json (R12)", () => {
  it("reads Windows 11 (build 22000), 8 GB and the 64 GB planning ceiling from the one file", () => {
    const t = thresholds.load();
    expect(t).toMatchObject({ osMinBuild: 22000, ramFloorGb: 8, ramCeilingGb: 64 });
    expect(thresholds.DEFAULTS).toMatchObject({
      osMinBuild: 22000,
      ramFloorGb: 8,
      ramCeilingGb: 64,
    });
    // the file and the built-in defaults are the same floor, so a missing file never moves it
    const file = JSON.parse(
      readFileSync(path.join(import.meta.dirname, "../../config/setup-thresholds.json"), "utf8"),
    );
    expect(file.ramFloorGb).toBe(thresholds.DEFAULTS.ramFloorGb);
    // a damaged file keeps the defaults
    expect(thresholds.load({ osMinBuild: -1, ramFloorGb: "x" })).toMatchObject({
      osMinBuild: 22000,
      ramFloorGb: 8,
    });
    // a changed floor in the file is the floor everywhere that reads it
    expect(thresholds.load({ ramFloorGb: 12 }).ramFloorGb).toBe(12);
  });

  it("plans RAM as the measured total capped at 64 GB; an unmeasured PC plans as the 8 GB floor", () => {
    expect(thresholds.planRamGb(8)).toBe(8);
    expect(thresholds.planRamGb(16)).toBe(16);
    expect(thresholds.planRamGb(24)).toBe(24);
    expect(thresholds.planRamGb(64)).toBe(64);
    expect(thresholds.planRamGb(128)).toBe(64);
    expect(thresholds.planRamGb(null)).toBe(8);
    expect(thresholds.planRamGb(0)).toBe(8);
  });

  it("the floor reads the RAM installed: an 8 GB APU laptop with a graphics reserve is at the floor, 4 GB stays below", () => {
    for (const usable of [5.9, 7.2, 7.4])
      expect(
        thresholds.floorCheck({ osBuild: 22631, ramGb: usable, ramInstalledGb: 8 }),
      ).toMatchObject({
        supported: true,
      });
    expect(thresholds.floorCheck({ osBuild: 22631, ramGb: 3.9, ramInstalledGb: 4 })).toMatchObject({
      supported: false,
      reasons: [{ kind: "ram", measured: 4, floor: 8 }],
    });
    // an unmeasured or nonsense installed figure leaves the usable total in charge
    expect(thresholds.floorCheck({ ramGb: 7.2, ramInstalledGb: null }).supported).toBe(false);
    expect(thresholds.floorCheck({ ramGb: 7.2, ramInstalledGb: 2 }).supported).toBe(false);
    // the setup plan uses the same rule: the installed figure lifts the floor, the usable one still sizes the model
    const plan = setupPlan.buildSetupPlan(
      {
        ramGb: 7.2,
        ramFreeGb: 5,
        ramInstalledGb: 8,
        diskFreeGb: 200,
        gpus: [],
        cpuClass: "mid",
        os: { build: 22631 },
      },
      {
        root: path.join(require("node:os").tmpdir(), "friday-floor"),
        exists: () => false,
        installedModels: [],
      },
    );
    expect(plan.supported).toBe(true);
    // the static probe asks Windows for the installed memory modules
    expect(hw.CAPABILITY_SCRIPTS.STATIC_SCRIPT).toContain("Win32_PhysicalMemory");
  });

  it("the floor check: Windows below build 22000 or RAM below 8 GB (7.7 reported by an 8 GB PC is at the floor) is one true notice", () => {
    for (const build of [17763, 19045, 21999])
      expect(thresholds.floorCheck({ osBuild: build, ramGb: 8 })).toMatchObject({
        supported: false,
        reasons: [{ kind: "os", measured: build, floor: 22000 }],
      });
    for (const ram of [2, 3.9, 4, 6, 7.3])
      expect(thresholds.floorCheck({ osBuild: 22631, ramGb: ram })).toMatchObject({
        supported: false,
        reasons: [{ kind: "ram", measured: ram, floor: 8 }],
      });
    for (const ok of [
      { osBuild: 22000, ramGb: 7.5 },
      { osBuild: 22000, ramGb: 7.7 },
      { osBuild: 22631, ramGb: 8 },
      { osBuild: 22631, ramGb: 11.8 },
      { osBuild: 22631, ramGb: 15.8 },
      { osBuild: 22631, ramGb: 16 },
      { osBuild: 26100, ramGb: 128 },
      {},
      { osBuild: null, ramGb: null },
    ])
      expect(thresholds.floorCheck(ok), JSON.stringify(ok)).toMatchObject({
        supported: true,
        text: "",
      });
    const both = thresholds.floorCheck({ osBuild: 19045, ramGb: 4 });
    expect(both.reasons).toHaveLength(2);
    expect(both.text).toMatch(
      /Windows build 19045.*Windows 11.*4 GB of RAM, the floor is 8 GB.*Setup stops here/,
    );
    // the same line follows a floor changed in the file (no second copy of the number)
    expect(thresholds.floorCheck({ osBuild: 22631, ramGb: 10 }, { ramFloorGb: 12 }).text).toMatch(
      /10 GB of RAM, the floor is 12 GB/,
    );
  });

  it("the Doctor memory row warns below the floor line only: an 8 GB PC (7.7 reported) is Ready, 7.2 GB is a Warning that names the floor", async () => {
    const hwPath = require.resolve("../../electron/hardware.cjs");
    const diagPath = require.resolve("../../electron/diagnostics.cjs");
    const real = require(hwPath);
    const measured = await real.detectHardware({});
    // Both memory facts are injected: the floor counts the RAM installed when it was measured, so a host's own installed
    // figure (a Windows runner reads it from the firmware) must never stand in for the PC this test describes.
    const ramRow = async (totalGb: number, ramInstalledGb: number | null = null) => {
      require.cache[hwPath]!.exports = {
        ...real,
        detectHardware: async () => ({
          ...measured,
          memory: { ...measured.memory, totalGb },
          capabilities: { ...measured.capabilities, ramInstalledGb },
        }),
      };
      delete require.cache[diagPath];
      const out = await require(diagPath).runDiagnostics({}, {});
      return (out.checks || out).find((c: { id: string }) => c.id === "ram");
    };
    try {
      expect(await ramRow(7.7)).toMatchObject({ status: "Ready", cause: null });
      expect(await ramRow(15.8)).toMatchObject({ status: "Ready" });
      const low = await ramRow(7.2);
      expect(low.status).toBe("Warning");
      expect(low.cause).toMatch(/Less than 8 GB RAM, the floor FRIDAY needs/);
      // An 8 GB APU laptop that shows 7.2 GB usable is at the floor (the graphics reserve does not warn) ...
      expect(await ramRow(7.2, 8)).toMatchObject({ status: "Ready", cause: null });
      // ... and a measured installed figure below the floor warns, whatever the usable total says.
      expect(await ramRow(3.9, 4)).toMatchObject({ status: "Warning" });
    } finally {
      require.cache[hwPath]!.exports = real;
      delete require.cache[diagPath];
    }
  }, 60_000);

  it("the Windows 11 build hardware.cjs names by is the same floor number", () => {
    const win = (release: string) =>
      hw.parseOsInfo({ platform: "win32", release, arch: "x64", registry: {} });
    expect(win("10.0.22000").windows11).toBe(true);
    expect(win("10.0.21999").windows11).toBe(false);
  });

  it("the load manager and the plan count at most 64 GB of RAM", () => {
    const cap = governor.capacityFromFacts({ ramGb: 128 });
    expect(cap.ramTotalBytes).toBe(64 * 1024 ** 3);
    expect(governor.capacityFromFacts({ ramGb: 16 }).ramTotalBytes).toBe(16 * 1024 ** 3);
    expect(governor.capacityFromFacts({ ramGb: null })).toBeNull();
    const big = setupPlan.chatModelFor({
      ramGb: 128,
      ramFreeGb: 100,
      cpu: { avx2: true },
      cpuClass: "mid",
      arch: "x64",
      diskFreeGb: 500,
      gpus: [],
    });
    expect(big.memory.usableGb).toBeLessThanOrEqual(64);
    expect(big.notes.join(" ")).toMatch(/counts 64 GB of the 128 GB of RAM/);
  });
});

describe("cores are first-class facts: P/E split, sockets, SMT and instruction sets reach the facts and the identity", () => {
  const hybridPc = {
    platform: "win32 10.0.22631",
    arch: "x64",
    cpu: {
      model: "Test hybrid",
      cores: 16,
      threads: 16,
      physicalCores: 10,
      performanceCores: 6,
      efficiencyCores: 4,
      sockets: 1,
      smt: true,
      isa: { avx2: true, avx512: false, amx: false, neon: false, sve: false, fma: true },
    },
    memory: { totalGb: 32, freeGb: 20 },
    disk: { freeGb: 300, totalGb: 900 },
    drives: [],
    gpus: [],
    cuda: { driverAvailable: false, driverCudaVersion: null },
    capabilities: null,
  };

  it("hardwareFacts carries the hybrid split to cpu.performanceCores / efficiencyCores (what llama.cpp reads)", () => {
    const facts = hw.hardwareFacts(hybridPc);
    expect(facts.cpu).toMatchObject({
      physicalCores: 10,
      performanceCores: 6,
      efficiencyCores: 4,
      sockets: 1,
      smt: true,
    });
    expect(facts.cpu.isa).toMatchObject({ avx2: true, fma: true });
  });

  it("the identity reads the P/E split, sockets, SMT and instruction sets through cpu-topology stableIdentity", () => {
    const facts = hw.hardwareFacts(hybridPc);
    const id = identity.identityOf(identity.fromFacts(facts));
    expect(id.schema).toBe(2);
    expect(id.parts).toMatchObject({ hybridCores: "6P+4E", sockets: 1, smt: true });
    expect(id.parts.isa).toContain("fma");
    const flat = identity.identityOf(
      identity.fromFacts(
        hw.hardwareFacts({
          ...hybridPc,
          cpu: { ...hybridPc.cpu, performanceCores: null, efficiencyCores: null },
        }),
      ),
    );
    expect(flat.parts.hybridCores).toBeNull();
    expect(flat.hash).not.toBe(id.hash);
    // a changed socket count or SMT flips the identity; the diff names it
    const dual = identity.identityOf(
      identity.fromFacts(
        hw.hardwareFacts({ ...hybridPc, cpu: { ...hybridPc.cpu, sockets: 2, smt: false } }),
      ),
    );
    expect(identity.changedParts(id, dual)).toEqual(
      expect.arrayContaining(["processor sockets", "simultaneous multithreading"]),
    );
    // the plan's pc block and the recorded facts agree on the same PC
    const pcBlock = setupPlan.buildSetupPlan(
      { ...facts, ramGb: 32, ramFreeGb: 20, diskFreeGb: 300 },
      { chatTiers: undefined },
    ).pc;
    expect(pcBlock).toMatchObject({
      performanceCores: 6,
      efficiencyCores: 4,
      sockets: 1,
      smt: true,
    });
    expect(identity.identityOf(identity.fromPlanPc(pcBlock)).parts).toMatchObject({
      hybridCores: "6P+4E",
      sockets: 1,
      smt: true,
    });
  });

  it("the cpu-topology normaliser feeds the same fields (a Linux cpuinfo and a Windows probe)", () => {
    const win = topo.normalizeCpuTopology({
      arch: "x64",
      windows: topo.parseWindowsProbe(
        JSON.stringify({
          processors: [
            {
              Name: "Test",
              Manufacturer: "GenuineIntel",
              NumberOfCores: 8,
              NumberOfLogicalProcessors: 12,
            },
          ],
          cores: [
            ...Array.from({ length: 4 }, () => ({ cls: 1, smt: true, threads: 2 })),
            ...Array.from({ length: 4 }, () => ({ cls: 0, smt: false, threads: 1 })),
          ],
        }),
      ),
    });
    expect(win).toMatchObject({
      physicalCores: 8,
      logicalThreads: 12,
      performanceCores: 4,
      efficiencyCores: 4,
      sockets: 1,
    });
  });

  it("the 'This PC' row prints the cores, the P/E split and the threads", () => {
    const rows = models.thisPcRows({
      pc: {
        cpuModel: "Test",
        cpuCores: 8,
        performanceCores: 6,
        efficiencyCores: 2,
        cpuThreads: 16,
        arch: "x64",
        avx2: true,
      },
    });
    expect(rows[0].text).toBe("Test, 8 cores (6P+2E), 16 threads, x64, AVX2");
    const flat = models.thisPcRows({
      pc: { cpuModel: "Test", cpuCores: 1, cpuThreads: 2, arch: "x64", avx2: true },
    });
    expect(flat[0].text).toBe("Test, 1 core, 2 threads, x64, AVX2");
  });

  it("the 'This PC' Windows row names the release channel, and the Line row says online or offline", () => {
    const rowOf = (pc: Record<string, unknown>, label: string) =>
      models.thisPcRows({ pc }).find((row: { label: string }) => row.label === label)?.text;
    const os = { name: "Windows 11 Pro", edition: "Pro", build: "26300.1", channel: "Canary" };
    expect(rowOf({ os }, "Windows")).toBe("Windows 11 Pro, Pro, build 26300.1, Canary channel");
    expect(rowOf({ os: { ...os, channel: null } }, "Windows")).toBe(
      "Windows 11 Pro, Pro, build 26300.1",
    );
    expect(rowOf({ online: true }, "Line")).toBe("online");
    expect(rowOf({ online: false }, "Line")).toBe("offline");
  });
});

describe("the core budget of the children (one thread rule)", () => {
  const finetune = require("../../electron/finetune.cjs");
  it("coreEnv gives the voice, training and build budgets and keeps a value the owner set", () => {
    const hybrid = {
      physicalCores: 10,
      logicalThreads: 16,
      performanceCores: 6,
      efficiencyCores: 4,
    };
    const env = topo.coreEnv(hybrid, { ramGb: 32 }, {});
    expect(Number(env.FRIDAY_TRAIN_CORES)).toBe(6);
    expect(Number(env.FRIDAY_BUILD_JOBS)).toBe(15);
    expect(Number(env.FRIDAY_VOICE_CORES)).toBeGreaterThanOrEqual(1);
    // RAM caps the build jobs (1.5 GB a job): a 16 GB PC with 32 threads never runs 31 jobs
    expect(
      Number(
        topo.coreEnv({ physicalCores: 16, logicalThreads: 32 }, { ramGb: 16 }, {})
          .FRIDAY_BUILD_JOBS,
      ),
    ).toBe(10);
    expect(topo.coreEnv(hybrid, {}, { FRIDAY_TRAIN_CORES: "3" })).not.toHaveProperty(
      "FRIDAY_TRAIN_CORES",
    );
    expect(topo.coreEnv(null, {}, {})).toMatchObject({ FRIDAY_TRAIN_CORES: expect.any(String) });
  });

  it("a trainer starts with the training cores as its maths-library threads, and with nothing invented when none is measured", () => {
    expect(finetune.trainerEnv({ FRIDAY_TRAIN_CORES: "6" })).toMatchObject({
      OMP_NUM_THREADS: "6",
      MKL_NUM_THREADS: "6",
      PYTHONUNBUFFERED: "1",
    });
    expect(
      finetune.trainerEnv({ FRIDAY_TRAIN_CORES: "6", OMP_NUM_THREADS: "2" }).OMP_NUM_THREADS,
    ).toBe("2");
    const bare = finetune.trainerEnv({});
    expect(bare).not.toHaveProperty("OMP_NUM_THREADS");
    expect(bare.PYTHONDONTWRITEBYTECODE).toBe("1");
  });

  it("the load manager's capacity carries the cores from the facts (P/E aware) and the capped RAM", () => {
    const cap = governor.capacityFromFacts({
      ramGb: 96,
      cpu: { physicalCores: 10, logicalCores: 16, performanceCores: 6, efficiencyCores: 4 },
    });
    expect(cap.ramTotalBytes).toBe(64 * 1024 ** 3);
    expect(cap.cores).toMatchObject({ generation: 4, training: 6 });
    expect(governor.capacityFromFacts({ ramGb: 16 }).cores).toBeNull();
  });
});

describe("specsFromPlan feeds the run-time load manager from the plan", () => {
  const facts = {
    ramGb: 32,
    ramFreeGb: 20,
    cpu: { physicalCores: 8, logicalCores: 16, avx2: true },
    cpuClass: "mid",
    arch: "x64",
    diskFreeGb: 500,
    vramGb: 8,
    vramFreeGb: 7,
    gpuVendor: "nvidia",
    gpuName: "Test card",
    gpus: [
      {
        vendor: "nvidia",
        name: "Test card",
        vramGb: 8,
        vramCapped: false,
        driver: "581.15",
        computeCap: 8.9,
      },
    ],
    cudaReady: true,
    driverVersion: "581.15",
  };

  it("emits one ModelSpec per chosen chat model with weights, cache, window and placement", () => {
    const chat = setupPlan.chatModelFor(facts);
    const specs = setupPlan.specsFromPlan({ chat });
    // no PC block and no voice plan here: the chat rows and the best model's vision projector only
    expect(specs.map((s: { role: string }) => s.role)).toEqual(["fast", "best", "vision"]);
    for (const s of specs.filter((x: { role: string }) => x.role !== "vision")) {
      expect(s.weightBytes, s.id).toBeGreaterThan(1e8);
      expect(s.kvBytesPerToken, s.id).toBeGreaterThan(0);
      expect(s.ctx, s.id).toBeGreaterThan(0);
      expect(["gpu", "cpu", "hybrid"]).toContain(s.placement.kind);
      expect(s.pinned).toBe(false);
    }
    const best = specs.find((s: { role: string }) => s.role === "best");
    expect(best.id).toBe(chat.bestModel.tag);
    expect(best.kvBytesPerToken).toBe(Math.round(chat.bestPin.kvKbPerToken * 1024));
    // a mixture of experts carries its active weights; a hybrid its GPU share
    if (best.placement.kind === "hybrid") expect(best.placement.gpuShare).toBeGreaterThan(0);
    // estimated while the pin has no resolved size; the resolved size wins as soon as there is one
    expect(best.estimated).toBe(true);
    const resolved = setupPlan.specsFromPlan({
      chat: {
        ...chat,
        bestPin: { ...chat.bestPin, gguf: { ...chat.bestPin.gguf, bytes: 12_345_678_901 } },
      },
    });
    const rb = resolved.find((s: { role: string }) => s.role === "best");
    expect(rb.estimated).toBe(false);
    expect(rb.weightBytes).toBeGreaterThanOrEqual(12_345_678_901);
    expect(rb.weightBytes).toBeLessThan(12_345_678_901 + 2e9); // plus the vision projector only
  });

  it("gives nothing for a PC with no chat model, and never throws", () => {
    expect(setupPlan.specsFromPlan({ chat: { tag: null } })).toEqual([]);
    expect(setupPlan.specsFromPlan(null)).toEqual([]);
    const below = setupPlan.chatModelFor({ ...facts, gpus: [], vramGb: null, ramGb: 6 });
    expect(below.tag).toBeNull();
    expect(setupPlan.specsFromPlan({ chat: below })).toEqual([]);
    // an 8 GB PC (7.7 reported) is at the floor: its small model is handed to the governor
    const floorPc = setupPlan.chatModelFor({ ...facts, gpus: [], vramGb: null, ramGb: 7.7 });
    expect(floorPc.tag).toBeTruthy();
    expect(setupPlan.specsFromPlan({ chat: floorPc }).length).toBeGreaterThan(0);
  });

  it("the recorded specs are read back and handed to the governor (setup-plan.json `specs` to getPlannedSpecs)", () => {
    const fs = require("node:fs");
    const os = require("node:os");
    const path = require("node:path");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-specs-"));
    try {
      fs.mkdirSync(path.join(dir, "runtime"));
      const specs = setupPlan.specsFromPlan({ chat: setupPlan.chatModelFor(facts) });
      fs.writeFileSync(path.join(dir, "runtime", "setup-plan.json"), JSON.stringify({ specs }));
      const back = require("../../electron/ollama-env.cjs").recordedSpecs(dir);
      expect(back.map((x: { id: string }) => x.id)).toEqual(specs.map((x: { id: string }) => x.id));
      expect(
        require("../../electron/ollama-env.cjs").recordedSpecs(path.join(dir, "none")),
      ).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    const read = (f: string) => fs.readFileSync(path.join(__dirname, "..", "..", f), "utf8");
    expect(read("electron/main.cjs")).toContain(
      'getPlannedSpecs: () => require("./ollama-env.cjs").recordedSpecs',
    );
    expect(read("electron/resource-governor.cjs")).toContain("...plannedSpecOf(id), ...req.spec");
    expect(read("scripts/prefetch-models.cjs")).toContain("setupPlan.specsFromPlan(plan, {");
  });
});

describe("the 128 GB axis of the synthetic PCs plans as 64 GB", () => {
  it("every video-memory class gives the same chat pick at 128 GB as at 64 GB (the planning ceiling)", async () => {
    const { pcOf } = await import("./helpers/synthetic-pcs");
    for (const vram of [0, 4, 8, 16, 24]) {
      const a = setupPlan.chatModelFor(pcOf(64, vram, "nvidia", 200).facts);
      const b = setupPlan.chatModelFor(pcOf(128, vram, "nvidia", 200).facts);
      expect(
        { tag: b.tag, tier: b.tier, device: b.device, numCtx: b.numCtx },
        `vram ${vram}`,
      ).toEqual({
        tag: a.tag,
        tier: a.tier,
        device: a.device,
        numCtx: a.numCtx,
      });
    }
  });
});
