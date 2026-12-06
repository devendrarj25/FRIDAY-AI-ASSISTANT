/** specsFromPlan: the embed, speech and vision rows, header-derived figures, and rows that agree with the plan. */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const setupPlan = require("../../electron/setup-plan.cjs");
const manager = require("../../electron/model-load-manager.cjs");
const GB = 1024 ** 3;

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
  gpus: [{ vendor: "nvidia", name: "Test card", vramGb: 8, driver: "581.15", computeCap: 8.9 }],
  cudaReady: true,
  driverVersion: "581.15",
};
const voice = {
  chosen: [
    { role: "live ear", pick: "ear-model", where: "GPU (float16)", sizeBytes: 1.5e9 },
    { role: "voice", pick: "voice-model", where: "CPU", sizeBytes: 3e8 },
    { role: "voice activity", pick: "vad", where: "CPU", sizeBytes: 2e6 },
  ],
};
const planOf = () => ({ pc: { ramGb: 32 }, chat: setupPlan.chatModelFor(facts), voice });
const byRole = (rows: any[], role: string) => rows.filter((r) => r.role === role);

describe("specsFromPlan rows", () => {
  it("emits chat, vision, embed and speech rows with weights from sizes, marked estimate until resolved", () => {
    const plan = planOf();
    const rows = setupPlan.specsFromPlan(plan);
    expect(rows.map((r: any) => r.role)).toEqual([
      "fast",
      "best",
      "vision",
      "embed",
      "speech",
      "speech",
    ]);
    const vision = byRole(rows, "vision")[0];
    const best = byRole(rows, "best")[0];
    expect(vision.companionOf).toBe(best.id);
    expect(vision.weightBytes).toBeGreaterThan(1e8);
    expect(best.weightBytes).toBeGreaterThan(vision.weightBytes);
    expect(byRole(rows, "embed")[0]).toMatchObject({ id: "recall", estimated: true });
    expect(byRole(rows, "speech").map((r: any) => [r.id, r.placement.kind])).toEqual([
      ["ear-model", "gpu"],
      ["voice-model", "cpu"],
    ]);
    // a resolved size replaces the planning hint
    const resolved = setupPlan.specsFromPlan({
      ...plan,
      chat: {
        ...plan.chat,
        bestPin: {
          ...plan.chat.bestPin,
          mmproj: { ...plan.chat.bestPin.mmproj, bytes: 777 },
          gguf: { ...plan.chat.bestPin.gguf, bytes: 5e9 },
        },
      },
    });
    expect(byRole(resolved, "best")[0]).toMatchObject({ estimated: false, weightBytes: 5e9 + 777 });
    expect(byRole(resolved, "vision")[0]).toMatchObject({ weightBytes: 777, estimated: false });
  });

  it("agrees with the plan's chosen rows: same ids, same placement, same active-weights rule", () => {
    const plan = planOf();
    const rows = setupPlan.specsFromPlan(plan);
    for (const c of plan.chat.chosen) {
      const row = byRole(rows, c.role)[0];
      expect(row.id, c.role).toBe(c.pick);
      const kind = c.where === "GPU" ? "gpu" : c.where === "CPU" ? "cpu" : "hybrid";
      expect(row.placement.kind, c.role).toBe(kind);
    }
    const best = byRole(rows, "best")[0];
    expect(best.ctx).toBe(plan.chat.bestModel.numCtx);
    if (best.placement.kind === "hybrid")
      expect(best.placement.gpuShare).toBe(plan.chat.placement.gpuShare);
    if (best.activeWeightBytes) expect(best.activeWeightBytes).toBeLessThan(best.weightBytes);
  });

  it("takes cache and layer figures from a recorded GGUF header and falls back to the estimate without one", () => {
    const plan = planOf();
    const bestTag = plan.chat.bestModel.tag;
    const pin = plan.chat.bestPin;
    const header = {
      source: "gguf-header",
      layers: 40,
      kvBytesPerToken: 40960,
      kvFixedBytes: 123456,
      recurrent: false,
      contextLength: 16384,
      file: pin.gguf.file,
      size: null,
    };
    const off = byRole(setupPlan.specsFromPlan(plan), "best")[0];
    const on = byRole(
      setupPlan.specsFromPlan(plan, { headerFacts: { [bestTag]: header } }),
      "best",
    )[0];
    expect(off.kvEstimated).toBe(true);
    expect(on).toMatchObject({ kvEstimated: false, kvBytesPerToken: 40960, kvFixedBytes: 123456 });
    expect(on.ctx).toBeLessThanOrEqual(16384);
    if (on.placement.kind === "hybrid") {
      expect(on.placement.totalLayers).toBe(40);
      expect(on.placement.gpuLayers).toBe(Math.round(on.placement.gpuShare * 40));
      if (on.placement.nCpuMoe) expect(on.placement.nCpuMoe).toBe(40);
    }
    // a header of another file is not used
    const other = byRole(
      setupPlan.specsFromPlan(plan, {
        headerFacts: { [bestTag]: { ...header, file: "other.gguf" } },
      }),
      "best",
    )[0];
    expect(other.kvEstimated).toBe(true);
    // a recurrent model keeps the table's fixed estimate on top of the header's
    const rec = byRole(
      setupPlan.specsFromPlan(plan, { headerFacts: { [bestTag]: { ...header, recurrent: true } } }),
      "best",
    )[0];
    expect(rec.kvFixedBytes).toBeGreaterThanOrEqual(123456);
  });

  it("never changes a row when another model is added: rows depend on their own model and the PC only", () => {
    const plan = planOf();
    const rows = setupPlan.specsFromPlan(plan);
    const frozen = JSON.stringify(rows);
    const extra = {
      role: "extra",
      id: "extra",
      weightBytes: 6 * GB,
      kvFixedBytes: 0,
      kvBytesPerToken: 50_000,
      ctx: 8192,
      placement: { kind: "cpu" },
      pinned: false,
      priority: 9,
    };
    for (const [ram, vram] of [
      [16, 0],
      [32, 8],
      [64, 24],
    ] as [number, number][]) {
      const cap = {
        ramTotalBytes: ram * GB,
        vramTotalBytes: vram * GB,
        gpuBandwidthGBs: null,
        ramBandwidthGBs: null,
        commitLimitBytes: null,
        reserveBytes: 4 * GB,
      };
      const solo = manager.admit(rows, cap);
      const more = manager.admit([...rows, extra], cap);
      expect(JSON.stringify(rows)).toBe(frozen);
      expect(setupPlan.specsFromPlan(plan)).toEqual(rows);
      // the vision row is never resident without its model, and never counted twice
      const ids = (r: any) => r.resident.map((s: any) => s.id);
      if (ids(solo).includes(byRole(rows, "vision")[0].id))
        expect(ids(solo)).toContain(byRole(rows, "best")[0].id);
      const total = manager.footprintOf(byRole(rows, "best")[0]);
      expect(total.gpu + total.cpu).toBe(manager.totalBytesOf(byRole(rows, "best")[0]));
      expect(more.queued.length + more.resident.length).toBe(rows.length + 1);
    }
  });

  it("the embed row follows the recall pick of this PC's RAM, from the manifest it is given", () => {
    const manifest = (tiers: unknown) => ({
      schemaVersion: 1,
      recallTiers: tiers,
      variants: [
        {
          id: "big",
          role: "embedder",
          caps: ["embed"],
          overheadGb: 0.1,
          files: [{ kind: "model", sizeHint: 600 }],
        },
        {
          id: "small",
          role: "embedder-lite",
          caps: ["embed"],
          overheadGb: 0.1,
          files: [{ kind: "model", sizeHint: 400, bytes: 399 }],
        },
      ],
    });
    const tiers = [
      { minRamGb: 15, variant: "big" },
      { minRamGb: 0, variant: "small" },
    ];
    const at = (ramGb: number) =>
      byRole(
        setupPlan.specsFromPlan({ ...planOf(), pc: { ramGb } }, { core: manifest(tiers) }),
        "embed",
      )[0];
    expect(at(32)).toMatchObject({ id: "big", weightBytes: 600, estimated: true });
    expect(at(8)).toMatchObject({ id: "small", weightBytes: 399, estimated: false });
    expect(
      setupPlan
        .specsFromPlan(planOf(), { core: { schemaVersion: 1, variants: [] } })
        .some((r: any) => r.role === "embed"),
    ).toBe(false);
  });
});
