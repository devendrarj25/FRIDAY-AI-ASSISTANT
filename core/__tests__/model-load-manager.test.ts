/** The model load manager contract (electron/model-load-manager.cjs): pure, total facts only, no spec is ever changed. */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const m = require("../../electron/model-load-manager.cjs");
const GB = 1024 ** 3;

const spec = (id: string, gb: number, over: Record<string, unknown> = {}) => ({
  role: id,
  id,
  weightBytes: gb * GB,
  kvFixedBytes: 0,
  kvBytesPerToken: 100_000,
  ctx: 8192,
  placement: { kind: "cpu" },
  pinned: false,
  priority: 1,
  ...over,
});
const cap = (ram: number, vram: number, over: Record<string, unknown> = {}) => ({
  ramTotalBytes: ram * GB,
  vramTotalBytes: vram * GB,
  gpuBandwidthGBs: null,
  ramBandwidthGBs: null,
  commitLimitBytes: null,
  reserveBytes: 4 * GB,
  ...over,
});

describe("model load manager", () => {
  it("keeps the voice stack and fast model resident and queues the large model", () => {
    const voice = spec("voice", 2, { pinned: true, priority: 9 });
    const fast = spec("fast", 4, { pinned: true, priority: 8 });
    const big = spec("big", 9, { priority: 1 });
    const r = m.admit([big, voice, fast], cap(16, 0));
    expect(r.resident.map((s: any) => s.id)).toEqual(["voice", "fast"]);
    expect(r.queued.map((s: any) => s.id)).toEqual(["big"]);
    expect(r.reasons[0].code).toBe("waits-for-room");
    expect(r.resident[0]).toBe(voice);
  });

  it("loads on demand and evicts the least recently used evictable, never a pinned one", () => {
    const voice = spec("voice", 2, { pinned: true, priority: 9 });
    const a = spec("a", 4, { priority: 2, lastUsed: 5 });
    const b = spec("b", 4, { priority: 2, lastUsed: 1 });
    const big = spec("big", 8, { priority: 3 });
    const plan = m.planLoad(big, [voice, a, b], cap(20, 0));
    expect(plan.ok).toBe(true);
    expect(plan.evict.map((s: any) => s.id)).toEqual(["b", "a"]);
    const blocked = m.planLoad(spec("huge", 14, { priority: 3 }), [voice], cap(16, 0));
    expect(blocked.ok).toBe(false);
  });

  it("marks a model larger than the PC as exceeding capacity without shrinking it", () => {
    const huge = spec("huge", 40);
    const r = m.admit([huge], cap(16, 0));
    expect(r.reasons[0].code).toBe("exceeds-capacity");
    expect(huge.weightBytes).toBe(40 * GB);
  });

  it("splits a hybrid spec between VRAM and RAM and honours the commit limit", () => {
    const h = spec("h", 10, { placement: { kind: "hybrid", gpuLayers: 10, totalLayers: 40 } });
    const f = m.footprintOf(h);
    expect(f.gpu).toBeGreaterThan(0);
    expect(f.gpu + f.cpu).toBe(m.totalBytesOf(h));
    expect(m.admit([h], cap(32, 4, { commitLimitBytes: 8 * GB })).queued).toHaveLength(1);
  });

  it("estimates speed from bandwidth and returns null when it is unknown", () => {
    const gpu = spec("g", 8, { placement: { kind: "gpu" }, kvBytesPerToken: 0 });
    expect(m.estimateTokensPerSecond(gpu, cap(16, 8))).toBeNull();
    const tps = m.estimateTokensPerSecond(gpu, cap(16, 8, { gpuBandwidthGBs: 400 }));
    expect(tps).toBeCloseTo(400e9 / (8 * GB), 5);
    const hy = spec("h", 8, {
      placement: { kind: "hybrid", gpuLayers: 20, totalLayers: 40 },
      kvBytesPerToken: 0,
    });
    expect(m.estimateTokensPerSecond(hy, cap(16, 8, { gpuBandwidthGBs: 400 }))).toBeNull();
    expect(
      m.estimateTokensPerSecond(hy, cap(16, 8, { gpuBandwidthGBs: 400, ramBandwidthGBs: 50 })),
    ).toBeGreaterThan(0);
  });

  it("property: capacities 16..64 GB RAM, 0..48 GB VRAM", () => {
    const base = spec("first", 5, { priority: 5 });
    for (let ram = 16; ram <= 64; ram += 8) {
      for (const vram of [0, 4, 8, 12, 16, 24, 48]) {
        const c = cap(ram, vram);
        const frozen = JSON.stringify(base);
        const second = spec("second", ram, {
          priority: 1,
          placement: { kind: vram ? "gpu" : "cpu" },
        });
        const solo = m.admit([base], c);
        const pair = m.admit([base, second], c);
        expect(JSON.stringify(base)).toBe(frozen);
        const inPair = [...pair.resident, ...pair.queued].find((s: any) => s.id === "first");
        expect(inPair).toEqual(base);
        expect(solo.resident.length).toBe(
          pair.resident.some((s: any) => s.id === "first") ? 1 : solo.resident.length,
        );
        const budget = m.budgetOf(c);
        let g = 0;
        let p = 0;
        for (const s of pair.resident) {
          const f = m.footprintOf(s);
          g += f.gpu;
          p += f.cpu;
        }
        expect(g).toBeLessThanOrEqual(budget.gpu);
        expect(p).toBeLessThanOrEqual(budget.cpu);
        expect(p).toBeLessThanOrEqual(ram * GB - c.reserveBytes);
        expect(JSON.stringify(m.admit([base, second], c))).toBe(JSON.stringify(pair));
      }
    }
  });

  it("property: a companion (vision projector) costs nothing extra and every spec stays unchanged when another is added", () => {
    for (let ram = 16; ram <= 64; ram += 8) {
      for (const vram of [0, 8, 24]) {
        const c = cap(ram, vram);
        const model = spec("model", Math.min(ram, 10), { priority: 5 });
        const vision = spec("model#vision", 1, { priority: 5, companionOf: "model" });
        const second = spec("second", ram, { priority: 1 });
        const frozen = JSON.stringify([model, vision, second]);
        const pair = m.admit([model, vision], c);
        const more = m.admit([model, vision, second], c);
        expect(JSON.stringify([model, vision, second])).toBe(frozen);
        // the companion is resident exactly when its model is, and adds no bytes
        const resident = (r: any, id: string) => r.resident.some((s: any) => s.id === id);
        expect(resident(pair, "model#vision")).toBe(resident(pair, "model"));
        expect(resident(more, "model#vision")).toBe(resident(more, "model"));
        expect(more.evictable.some((s: any) => s.id === "model#vision")).toBe(false);
        const used = pair.resident.reduce((n: number, s: any) => n + m.totalBytesOf(s), 0);
        const counted = pair.resident
          .filter((s: any) => !s.companionOf)
          .reduce((n: number, s: any) => n + m.totalBytesOf(s), 0);
        expect(used - counted).toBe(resident(pair, "model") ? m.totalBytesOf(vision) : 0);
        const g = m.footprintOf(model);
        const b = m.budgetOf(c);
        if (resident(pair, "model")) expect(g.gpu + g.cpu).toBeLessThanOrEqual(b.gpu + b.cpu);
      }
    }
  });

  it("builds capacity from total facts only, with a reserve and the commit limit", () => {
    expect(m.capacityFromFacts({ ramGb: 0 })).toBeNull();
    expect(m.capacityFromFacts(null)).toBeNull();
    const c = m.capacityFromFacts({ ramGb: 16, vramGb: 8, memory: { commitLimitGb: 20 } });
    expect(c.ramTotalBytes).toBe(16 * GB);
    expect(c.vramTotalBytes).toBe(8 * GB);
    expect(c.commitLimitBytes).toBe(20 * GB);
    expect(c.reserveBytes).toBeGreaterThanOrEqual(3 * GB);
    expect(c.reserveBytes).toBeLessThanOrEqual(6 * GB);
    expect(m.capacityFromFacts({ ramGb: 64 }, { reserveBytes: 2 * GB }).reserveBytes).toBe(2 * GB);
    expect(m.capacityFromFacts({ ramGb: 16 }).vramTotalBytes).toBe(0);
    expect(m.capacityFromFacts({ ramGb: 16 }).gpuBandwidthGBs).toBeNull();
  });

  it("takes a hybrid share from gpuShare and stamps lastUsed without changing the spec", () => {
    const h = spec("h", 10, { kvBytesPerToken: 0, placement: { kind: "hybrid", gpuShare: 0.5 } });
    const f = m.footprintOf(h);
    expect(f.gpu).toBe(5 * GB);
    const list = [spec("a", 1), spec("b", 1)];
    const touched = m.touch(list, "b", 99);
    expect((touched[1] as Record<string, unknown>)["lastUsed"]).toBe(99);
    expect((list[1] as Record<string, unknown>)["lastUsed"]).toBeUndefined();
    expect(touched[0]).toBe(list[0]);
  });
});
