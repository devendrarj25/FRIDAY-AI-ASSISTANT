/**
 * The below-floor stop reaches every entry point (the plan itself), the disk reasons are true, and the display driver
 * is said with the PC. Pure: injected facts, no hardware, no network, no real disk.
 */
import { afterAll, describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";
import { seedResolved } from "./helpers/resolved-fixture";

const resolvedFixture = seedResolved();
afterAll(() => resolvedFixture.restore());

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const plan = require_(path.join(root, "electron/setup-plan.cjs"));
const models = require_(path.join(root, "scripts/prefetch-models.cjs"));
const toolkit = require_(path.join(root, "scripts/prefetch-toolkit.cjs"));
const driver = require_(path.join(root, "electron/gpu-driver.cjs"));

const PIN = {
  kind: "pinned",
  version: "12230",
  tag: "b12230",
  assets: [
    {
      name: "llama-b12230-bin-win-cpu-x64.zip",
      url: "https://example.invalid/llama-b12230-bin-win-cpu-x64.zip",
      bytes: 24898046,
      sha256: "a".repeat(64),
    },
  ],
};
const deps = () => ({
  llamaPin: PIN,
  root: path.join(root, "testing", "setup-plan-fake-root"),
  exists: () => false,
  statfs: () => ({ bavail: 500 * 1024 ** 2, bsize: 1024 }),
});
type Facts = Record<string, any>;
const pc = (extra: Facts = {}): Facts => ({
  ramGb: 16,
  ramFreeGb: 12,
  diskFreeGb: 200,
  systemDiskFreeGb: 200,
  os: { build: 22631 },
  gpus: [],
  cpuClass: "mid",
  cpu: { avx2: true, avx512: false, logicalCores: 8, physicalCores: 4 },
  network: { online: true, metered: false },
  power: { batteryPresent: false, onAc: true },
  health: { level: "ok", reasons: [] },
  ...extra,
});
const card = (extra: Facts = {}) =>
  pc({
    vramGb: 8,
    vramFreeGb: 7,
    gpuVendor: "nvidia",
    gpuName: "Test NVIDIA card",
    gpus: [
      { vendor: "nvidia", name: "Test NVIDIA card", vramGb: 8, driver: "576.80", computeCap: 8.6 },
    ],
    cudaReady: true,
    driverVersion: "576.80",
    vulkan: true,
    cuda: { driverCuda: "12.8", cublas12: false, cudnn9: false, runtimeFilesFound: false },
    ...extra,
  });

describe("S1: the floor holds for every PC, with a card or without", () => {
  const cases: [string, Facts][] = [
    ["6 GB with an 8 GB card", card({ ramGb: 6, ramFreeGb: 4 })],
    ["6 GB CPU-only", pc({ ramGb: 6, ramFreeGb: 4 })],
    ["Windows 10 build 19045 with 16 GB", pc({ os: { build: 19045 } })],
  ];
  for (const [name, facts] of cases) {
    it(`${name}: unsupported, zero download, one floor line`, () => {
      const p = plan.buildSetupPlan(facts, deps());
      expect(p.supported).toBe(false);
      expect(p.chat.tag).toBeNull();
      expect(p.downloadBytes).toBe(0);
      expect(p.deferredBytes).toBe(0);
      expect(p.download.byStage.every((x: { bytes: number }) => x.bytes === 0)).toBe(true);
      expect(p.toolkit.filter((r: { state: string }) => r.state === "planned")).toEqual([]);
      expect(p.platform.filter((r: { status: string }) => r.status === "planned")).toEqual([]);
      expect(["install", "update", "pull"]).not.toContain(p.llama.action);
      expect(p.packages.cudaLibs.action).toBe("skip");
      expect(p.voice.planned).toBe(false);
      const lines = plan.describePlan(p).join("\n");
      expect(lines).toContain(p.floor.text);
      expect(lines).toMatch(/download now: 0 GB/);
      expect(lines).not.toMatch(/chat model: (pull|keep)|llama\.cpp: install/);
      const json = plan.toJSON(p);
      expect(json.supported).toBe(false);
      expect(json.floor.text).toBe(p.floor.text);
      expect(json.required).toEqual([]);
    });
  }

  it("the printed plan table says the floor in This PC, has no download row and totals zero", () => {
    const p = plan.buildSetupPlan(card({ ramGb: 6, ramFreeGb: 4 }), deps());
    const table = models.planTable(p, { width: 120 }).join("\n");
    expect(table).toMatch(/Floor\s+This PC is below what FRIDAY needs/);
    expect(table).toMatch(/download 0\.0 GB|download 0 B|download 0 GB/);
    expect(models.planItems(p).map((r: { item: string }) => r.item)).toEqual(["Floor"]);
  });

  it("a PC at the floor is unchanged: supported and planned (an 8 GB PC that reports 7.7 GB included)", () => {
    for (const ram of [7.7, 8, 12, 16]) {
      const p = plan.buildSetupPlan(pc({ ramGb: ram, ramFreeGb: ram - 3 }), deps());
      expect(p.supported, `${ram} GB`).toBe(true);
      expect(p.downloadBytes, `${ram} GB`).toBeGreaterThan(0);
      expect(plan.toJSON(p).supported, `${ram} GB`).toBe(true);
    }
  });
});

describe("S2: the low-disk wording does not invent a total", () => {
  it("the preflight names the 8 GB stop and no fixed full-setup size", () => {
    const ps = readFileSync(path.join(root, "scripts/setup-windows.ps1"), "utf8");
    expect(ps).not.toMatch(/the full setup needs about/);
    expect(ps).toMatch(/smallest setup[^"]*needs about \$\(\$line\.Stop\) GB/);
  });
  it("a PC with no room for any chat model carries one disk notice from the plan", () => {
    // 6 GB free: the voice plan (one ear per job, about 3.5 GB) and the disk reserve leave no room for the smallest model.
    const p = plan.buildSetupPlan(pc({ diskFreeGb: 6 }), deps());
    expect(p.chat.tag).toBeNull();
    expect(p.notices.map((n: { id: string }) => n.id)).toContain("disk:chat-model");
  });
});

describe("S3: pairWhy names the true blocker", () => {
  it("disk, not memory, when the best model is dropped for free space", () => {
    // 7.5 GB free: the light pair's best model (2b) no longer fits beside the voice plan, its fast model (0.8b) does.
    const tight = plan.buildSetupPlan(pc({ diskFreeGb: 7.5 }), deps());
    const roomy = plan.buildSetupPlan(pc({ diskFreeGb: 200 }), deps());
    expect(roomy.chat.tag).toBe("gemma4:e4b-it-qat");
    expect(tight.chat.tag).not.toBe("gemma4:e4b-it-qat");
    expect(tight.chat.pairWhy).toMatch(/free disk space/);
    expect(tight.chat.pairWhy).not.toMatch(/total memory/);
  });
});

describe("S4: toolkit disk is checked per drive", () => {
  const rows = [
    { id: "Git", action: "install", bytes: 4e9 },
    { id: "uv", action: "install", bytes: 4e9 },
  ];
  const homeOf = (row: { id: string }) => (row.id === "Git" ? "machine" : "friday-root");
  it("a small FRIDAY drive does not block a PC tool that fits the system drive", () => {
    const d = toolkit.diskPlan(rows, 3e9, { systemFreeBytes: 100e9, homeOf });
    expect(d.blocked.Git).toBeUndefined();
    expect(d.blocked.uv).toMatch(/not enough disk space: needs/);
  });
  it("a full system drive blocks the PC tool and says it is the system drive", () => {
    const d = toolkit.diskPlan(rows, 100e9, { systemFreeBytes: 3e9, homeOf });
    expect(d.blocked.Git).toMatch(/on the system drive/);
    expect(d.blocked.uv).toBeUndefined();
  });
  it("an unmeasured system drive blocks nothing, and the old call shape is unchanged", () => {
    expect(toolkit.diskPlan(rows, 100e9, { homeOf }).ok).toBe(true);
    expect(toolkit.diskPlan(rows, 100e9).ok).toBe(true);
  });
});

describe("S5: the display driver is said with This PC", () => {
  it("an NVIDIA PC with no driver version shows its one notice line in the plan table", () => {
    const p = plan.buildSetupPlan(
      card({
        driverVersion: "",
        cudaReady: false,
        cuda: { driverCuda: null },
        gpus: [{ vendor: "nvidia", name: "Test NVIDIA card", vramGb: 8, driver: "" }],
      }),
      deps(),
    );
    const table = models.planTable(p, { width: 140 }).join("\n");
    expect(table).toMatch(
      /Driver\s+NVIDIA no display driver: newest driver at https:\/\/www\.nvidia\.com/,
    );
  });
  it("a PC whose driver meets the floor prints no Driver row", () => {
    const table = models.planTable(plan.buildSetupPlan(card(), deps()), { width: 140 }).join("\n");
    expect(table).not.toMatch(/\n\s+Driver\s/);
  });
});

describe("S6: the driver notice is per capability", () => {
  it("a driver that runs CUDA 12.4 is not told it is below what it runs", () => {
    const d = driver.decideDriver({
      adapters: [{ name: "Test NVIDIA card", vendor: "nvidia", driverVersion: "552.22" }],
    });
    expect(d.line).toMatch(/runs CUDA 12\.4 \(chat and speech work\)/);
    expect(d.line).toMatch(/needs 570\.65 or newer for CUDA 12\.8 features/);
  });
  it("a driver too old for any CUDA keeps the plain floor line", () => {
    const d = driver.decideDriver({
      adapters: [{ name: "Test NVIDIA card", vendor: "nvidia", driverVersion: "520.10" }],
    });
    expect(d.line).toMatch(/needs 570\.65 or newer/);
    expect(d.line).not.toMatch(/runs CUDA/);
  });
});
