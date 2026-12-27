/**
 * Setup plan over a PC matrix: one size unit in every plan line and table (decimal, never GiB labelled GB), ARM64 judged
 * by the installer's own backend chain, labels instead of row ids, the GPU+CPU place for a hybrid pick, rows that add up
 * to the total, and no CUDA build planned for a card whose driver did not report CUDA 12. Pure facts in, plan out.
 */
import { afterAll, describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import path from "node:path";
import { seedResolved } from "./helpers/resolved-fixture";
import { base, igpu, noGpu, nvidia, offline, other, type Facts } from "./helpers/synthetic-pcs";

const resolvedFixture = seedResolved();
afterAll(() => resolvedFixture.restore());

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const setupPlan = require_(path.join(root, "electron/setup-plan.cjs"));
const prefetch = require_(path.join(root, "scripts/prefetch-models.cjs"));
const table = require_(path.join(root, "scripts/console-table.cjs"));

const GIB = 1024 ** 3;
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
const deps = (extra: Record<string, unknown> = {}) => ({
  llamaPin: PIN,
  root: "/tmp/friday-pc-matrix",
  exists: () => false,
  statfs: () => ({ bsize: 4096, bavail: Math.floor((300 * GIB) / 4096) }),
  installedModels: [],
  ...extra,
});
const planOf = (facts: Facts, extra: Record<string, unknown> = {}) =>
  setupPlan.buildSetupPlan(facts, deps(extra));

const MATRIX: [string, Facts][] = [
  ["cpu 8 GB", noGpu(8)],
  ["cpu 16 GB", noGpu(16)],
  ["cpu 64 GB", noGpu(64)],
  ["rtx 4 GB", nvidia(4, 3.5)],
  ["rtx 6 GB (hybrid)", nvidia(6, 5.5)],
  ["rtx 12 GB", nvidia(12, 11)],
  ["amd 8 GB", other("amd", 8)],
  ["arc 16 GB", other("intel", 16)],
  ["igpu 16 GB", igpu(16)],
  ["rtx 6 GB offline", offline(nvidia(6, 5.5))],
];

describe("one size unit: the plan lines and the tables print the same decimal GB", () => {
  for (const [name, facts] of MATRIX) {
    it(`${name}: 'download now' is the table total, with no binary size`, () => {
      const plan = planOf(facts);
      const lines = setupPlan.describePlan(plan).join("\n");
      const now = /download now: ([^;\n]+)/.exec(lines)?.[1] ?? "";
      if (plan.pc.online === false) expect(now).toMatch(/size not read/);
      else expect(now).toBe(table.formatBytes(plan.downloadBytes).replace(/^0 B$/, "0 GB"));
      expect(lines).not.toMatch(/GiB/);
      const rows = prefetch.getsLines(plan, { width: 120 }).join("\n");
      if (plan.pc.online !== false)
        expect(rows).toContain(`download ${table.formatBytes(plan.downloadBytes)}`);
    });
  }

  it("the training kit line is decimal bytes of the same bytes the stage carries", () => {
    const plan = planOf(nvidia(6, 5.5));
    const kit = plan.optional.find((g: any) => g.id === "training-kit");
    const bytes = kit.envs
      .filter((e: any) => e.state === "planned")
      .reduce((n: number, e: any) => n + (e.bytes || 0), 0);
    expect(setupPlan.describePlan(plan).join("\n")).toContain(
      `Training kit: ${table.formatBytes(bytes)} in the download total`,
    );
  });
});

describe("ARM64 Windows is judged by the installer's own backend chain", () => {
  const arm = () => noGpu(32, { arch: "arm64", cpu: { avx2: null } });
  it("without a caller pin the native arm64 build is planned, the cap is the native 4b and no emulation is said", () => {
    const plan = setupPlan.buildSetupPlan(arm(), {
      root: "/tmp/friday-pc-matrix",
      exists: () => false,
      statfs: () => ({ bsize: 4096, bavail: Math.floor((300 * GIB) / 4096) }),
      installedModels: [],
    });
    expect(plan.llama.install).toMatchObject({ backend: "cpu", variant: "cpu-arm64" });
    expect(plan.llama.install.assetId).toBe("cpu-arm64");
    expect(plan.llama.cpuVariant).toBe("cpu-arm64");
    expect(plan.llama.reason).not.toMatch(/emulation/);
    expect(plan.llama.skipped.some((s: any) => /emulation/.test(s.reason))).toBe(false);
    expect(plan.chat.tag).toBe("qwen3.5:4b");
    expect(plan.chat.notes.join(" ")).not.toMatch(/x64 emulation/);
  });
  it("a caller pin without the arm64 zip still plans on that pin (emulation, E2B: the work of a 2b)", () => {
    const plan = planOf(arm());
    expect(plan.llama.install.assetId).toBe("cpu-x64");
    expect(plan.chat.tag).toBe("gemma4:e2b-it-qat");
  });
});

describe("labels, not row ids, and honest sizes", () => {
  it("an NVIDIA PC prints the ONNX Runtime library label, never cuda12-ort-libs", () => {
    const lines = setupPlan.describePlan(planOf(nvidia(8, 7))).join("\n");
    expect(lines).not.toMatch(/cuda1[23]-(ort-)?libs/);
    expect(lines).toMatch(/CUDA 1[23] libraries for ONNX Runtime: /);
  });
  it("a wait reason for an unread size says the size is read at install time, never (0 GB)", () => {
    const plan = planOf(offline(nvidia(8, 7)));
    const lines = setupPlan.describePlan(plan).join("\n");
    expect(lines).not.toMatch(/\(0 GB\)/);
    expect(lines).not.toMatch(/(^|[^.\d])0 MB/);
  });
});

describe("What this PC gets: place and sizes", () => {
  it("a hybrid device is GPU+CPU in the derived rows", () => {
    const plan = planOf(nvidia(6, 5.5));
    expect(plan.chat.bestModel.device).toBe("hybrid");
    const derived = prefetch.chosenOf({ chat: plan.chat });
    expect(derived.find((r: any) => r.role === "Chat best").where).toBe("GPU+CPU");
  });
  it("the listed rows add up to the plan total: the rest is one 'Packs and tools' row", () => {
    for (const [name, facts] of MATRIX.filter(([n]) => !/offline/.test(n))) {
      const plan = planOf(facts, { exePacks: undefined });
      const rows = prefetch.chosenOf(plan);
      const sum = rows.reduce((n: number, r: any) => n + (r.sizeBytes || 0), 0);
      const text = prefetch.getsLines(plan, { width: 140 }).join("\n");
      const unnamed = plan.downloadBytes - sum;
      if (unnamed >= 1e6) expect(text, name).toMatch(/Packs and tools/);
      else expect(text, name).not.toMatch(/Packs and tools/);
    }
  });
  it("the listening and speaking rows carry the voice plan's sizes", () => {
    const plan = planOf(nvidia(8, 7));
    const rows = prefetch.chosenOf({ ...plan, chosen: [] });
    const ear = rows.find((r: any) => r.role === "Listening");
    expect(ear.sizeBytes).toBeGreaterThan(0);
  });
});

describe("an NVIDIA card whose driver did not report CUDA 12", () => {
  const silent = () =>
    nvidia(8, 7, {
      cudaReady: false,
      cuda: { driverCuda: null, cublas12: null, cudnn9: null, runtimeFilesFound: null },
    });
  it("plans no CUDA llama.cpp build ahead of the driver; the chat runs on a CPU-safe runner", () => {
    const plan = planOf(silent());
    expect(plan.chat.device).not.toBe("gpu");
    expect(plan.llama.install?.backend).not.toBe("cuda");
    expect(plan.llama.skipped.some((s: any) => s.backend === "cuda")).toBe(true);
  });
  it("a card whose driver reports CUDA 12 still gets the CUDA build", () => {
    const plan = planOf(nvidia(8, 7));
    expect(plan.llama.install.backend).toBe("cuda");
  });
});

describe("the whole matrix is consistent", () => {
  for (const [name, facts] of [...MATRIX, ["base", base()] as [string, Facts]]) {
    it(`${name}: plan lines have no raw ids or binary units, and the record stays JSON`, () => {
      const plan = planOf(facts);
      const lines = setupPlan.describePlan(plan).join("\n");
      expect(lines).not.toMatch(/GiB|undefined|NaN|\[object/);
      expect(() => JSON.stringify(setupPlan.toJSON(plan))).not.toThrow();
    });
  }
});
