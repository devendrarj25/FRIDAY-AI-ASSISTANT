import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const weights = require("../../electron/voice-weights.cjs");
const models = require("../../scripts/prefetch-models.cjs");
const toolchain = require("../../electron/toolchain.cjs");
const hardware = require("../../electron/hardware.cjs");

// W4: one measurement asks each tool once. The shared facts carry the card, so a plan with a record present runs no
// nvidia-smi and no speech-kernel probe; the CUDA verdict is re-asked only when its key changes.
const smiFacts = {
  ramGb: 16,
  gpuName: "RTX 4060",
  vramGb: 8,
  gpus: [
    {
      vendor: "nvidia",
      name: "RTX 4060",
      vramGb: 8,
      driver: "581.15",
      computeCap: "8.9",
      vramSource: "nvidia-smi",
    },
  ],
  sources: ["nvidia-smi"],
};

describe("probeHardware reads the facts before the driver", () => {
  it("spawns no nvidia-smi when the facts carry the card's memory from it, and one when they do not", () => {
    let calls = 0;
    const nvidiaSmi = () => {
      calls += 1;
      return "RTX 4060, 8188\n";
    };
    const withFacts = weights.probeHardware({ hardwareFacts: () => smiFacts, nvidiaSmi });
    expect(calls).toBe(0);
    expect(withFacts.gpu.vramGb).toBe(8);
    expect(withFacts.gpu.name).toBe("RTX 4060");
    const without = weights.probeHardware({ nvidiaSmi });
    expect(calls).toBe(1);
    expect(without.gpu.vramGb).toBe(8);
    // facts from a source that is not nvidia-smi (a capped WMI figure) still ask the driver
    weights.probeHardware({
      hardwareFacts: () => ({
        ...smiFacts,
        gpus: [{ ...smiFacts.gpus[0], vramSource: "wmi-capped" }],
      }),
      nvidiaSmi,
    });
    expect(calls).toBe(2);
  });

  it("setupProbe reads nvidia-smi once even when the CUDA verdict runs a second probe", () => {
    let smiCalls = 0;
    const python = process.execPath;
    const probe = models.setupProbe(
      { FRIDAY_PYTHON: python },
      {
        nvidiaSmi: () => {
          smiCalls += 1;
          return "RTX 4060, 8188\n";
        },
        spawnSync: () => ({ status: 0, stdout: '{"cudaRuntimeReady": true}\n' }),
      },
    );
    expect(probe.gpu.cudaRuntimeReady).toBe(true);
    expect(smiCalls).toBe(1);
  });
});

describe("the CUDA verdict is recorded under a key", () => {
  let root = "";
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-probe-dedup-"));
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it("asks the speech kernel once per key and once more when the driver changes", async () => {
    const env = { FRIDAY_ROOT: root, FRIDAY_PYTHON: process.execPath };
    const thisRam = Math.round((os.totalmem() / 1024 ** 3) * 10) / 10;
    let driver = "581.15";
    const facts = () => ({
      ...smiFacts,
      ramGb: thisRam,
      driverVersion: driver,
      gpus: [{ ...smiFacts.gpus[0], driver }],
    });
    await models.measureThisPc(root, { env, measure: async () => facts() });
    let spawns = 0;
    const deps = {
      root,
      env,
      hardwareFacts: facts,
      spawnSync: () => {
        spawns += 1;
        return { status: 0, stdout: '{"cudaRuntimeReady": true}\n' };
      },
    };
    const first = { gpu: { vramGb: 8 } };
    expect(models.setupCudaVerdict(env, first, deps)).toBe(true);
    expect(models.setupCudaVerdict(env, first, deps)).toBe(true);
    expect(spawns).toBe(1);
    driver = "590.00";
    expect(models.setupCudaVerdict(env, first, deps)).toBe(true);
    expect(spawns).toBe(2);
  });
});

describe("the toolchain strategies read the recorded card", () => {
  const recorded = {
    ...smiFacts,
    driverVersion: "581.15",
    cudaDriverVersion: "13.0",
    nvidia: { present: true },
  };
  afterEach(() => toolchain.setFactsProvider(null));

  it("takes compute capability and driver CUDA from the facts with no nvidia-smi call", async () => {
    toolchain.setFactsProvider(() => recorded);
    const asked: string[] = [];
    const run = async (cmd: string) => {
      asked.push(cmd);
      return "";
    };
    expect(await toolchain.readComputeCap(run)).toBe(8.9);
    const out = await toolchain.pytorchCudaStrategy({ run, cudaTags: ["cu124", "cu128"] });
    expect(out.note).toMatch(/CUDA 13\.0/);
    expect(asked).toEqual([]);
  });

  it("a record that found no card is final, and no record keeps the nvidia-smi read", async () => {
    toolchain.setFactsProvider(() => ({ gpus: [], nvidia: { present: false } }));
    const asked: string[] = [];
    const run = async (cmd: string) => {
      asked.push(cmd);
      return "";
    };
    const none = await toolchain.pytorchCudaStrategy({ run, cudaTags: [] });
    expect(none.note).toMatch(/no NVIDIA driver/);
    expect(asked).toEqual([]);
    toolchain.setFactsProvider(null);
    await toolchain.pytorchCudaStrategy({ run, cudaTags: [] });
    expect(asked.length).toBeGreaterThan(0);
  });
});

describe("the capability script queries each CIM class once", () => {
  it("asks Win32_Processor a single time and the merged topology reaches detectHardware", () => {
    const script: string = hardware.CAPABILITY_SCRIPTS.STATIC_SCRIPT;
    expect(script.match(/Get-CimInstance Win32_Processor/g)).toHaveLength(1);
    expect(script).toContain("$c[0].VirtualizationFirmwareEnabled");
    const src = fs.readFileSync(path.join(__dirname, "../../electron/hardware.cjs"), "utf8");
    expect(src).toMatch(/known\?\.physicalCores > 0/);
  });
});

describe("Doctor reads the recorded Windows edition", () => {
  it("windowsEdition prefers the record and probes only the registry EditionID otherwise", () => {
    const src = fs.readFileSync(
      path.join(__dirname, "../../scripts/check-environment.cjs"),
      "utf8",
    );
    expect(src).toMatch(
      /recordFacts\?\.os\?\.edition|recordedFacts\?\.os\?\.edition|recordFacts\?\.os/,
    );
    expect(src).toContain("EditionID");
    expect(src).not.toContain("Win32_OperatingSystem).Caption");
  });
});
