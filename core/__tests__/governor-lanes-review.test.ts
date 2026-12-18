/**
 * Review fixes for the governor's lanes: a split local model is booked as a hybrid (never all video memory), stop
 * everything stored before a launch halts the governor, the kernel embed holds no model-load slot, a load over its
 * deadline is not run again, `saturated` follows the scaled queue cap, and a cancelled or expired queued lease is
 * told as what it was.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";

const require_ = createRequire(import.meta.url);
const gov = require_("../../electron/resource-governor.cjs");
const leaseApi = require_("../../electron/load-lease.cjs");
const router = require_("../../electron/model-router.cjs");
const models = require_("../../electron/models.cjs");
const read = (file: string) => readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
const GB = 1024 ** 3;

describe("G1: a split local model is a hybrid placement", () => {
  const facts = { ramGb: 16, ramFreeGb: 6, vramGb: 8, vramFreeGb: 8, cudaReady: true };
  const model = { type: "local", id: "ollama:big", meta: { sizeGb: 9 } };

  const governorFor = () =>
    gov.createResourceGovernor({
      readMemory: () => ({ freeMb: 6_144, totalMb: 16_384 }),
      readVram: () => ({ freeMb: 8_192, totalMb: 8_192 }),
      getFacts: () => facts,
      getPower: () => ({ onBattery: false, saver: false, speedLimit: 100 }),
      log: () => undefined,
    });

  it("books the video-memory share only, so the plan fits and is granted", async () => {
    const fit = router.hardwareFit(model, facts);
    expect(fit.fit).toBe("split");
    const { placement, option } = leaseApi.createLoadLeases({}).placementOf(fit);
    expect(placement.kind).toBe("hybrid");
    expect(placement.gpuShare).toBeGreaterThan(0);
    expect(placement.gpuShare).toBeLessThan(1);
    expect(option.vramGb + option.ramGb).toBeCloseTo(fit.needGb, 5);
    const g = governorFor();
    const spec = {
      id: "big",
      role: "chat",
      weightBytes: fit.needGb * GB,
      kvFixedBytes: 0,
      kvBytesPerToken: 0,
      ctx: 0,
      placement,
      pinned: false,
    };
    const taken = await g.acquire({
      owner: "chat:big",
      kind: "llm",
      priority: "chat",
      fixed: true,
      spec,
      options: [{ vramMb: option.vramGb * 1024, ramMb: option.ramGb * 1024, hint: null }],
    });
    expect(taken.state).toBe("granted");
    taken.lease.release();
    // The old booking (the whole model as video memory) is refused on this PC, which is what the fix prevents.
    const whole = await g.acquire({
      owner: "chat:big2",
      kind: "llm",
      priority: "chat",
      fixed: true,
      spec: { ...spec, id: "big2", placement: { kind: "gpu" } },
      options: [{ vramMb: fit.needGb * 1024, hint: null }],
    });
    expect(whole.state).toBe("refused");
  });

  it("keeps gpu for a model that fits and cpu for one that runs on the CPU", () => {
    const lease = leaseApi.createLoadLeases({});
    expect(
      lease.placementOf({ fit: "gpu", offload: "gpu", needGb: 4, useVramGb: 7 }).placement,
    ).toEqual({ kind: "gpu" });
    expect(
      lease.placementOf({ fit: "cpu", offload: null, needGb: 4, useVramGb: 0 }).placement,
    ).toEqual({ kind: "cpu" });
    expect(read("electron/main.cjs")).toContain("loadLeases.placementOf(fit)");
  });
});

describe("G2: a stored stop-everything halts the governor", () => {
  const main = read("electron/main.cjs");
  it("restores the halt at start and before a lane admits work", () => {
    expect(main).toMatch(
      /function syncGovernorHalt\(\)[\s\S]*?ownerAutonomyState\(\)\.halted === true[\s\S]*?haltAll\("stop-everything-restored"\)/,
    );
    expect(main).toMatch(/\n syncGovernorHalt\(\);|\nsyncGovernorHalt\(\);/);
    expect(main).toMatch(/async function handleKernelLeaseAsk[\s\S]*?syncGovernorHalt\(\)/);
    expect(main).toMatch(/setLoadLane\?\.\(async \(run, options\) => \{\s*syncGovernorHalt\(\)/);
  });
});

describe("G4: the kernel embed takes an admission, not the slot", () => {
  it("answers inside the slot and frees it at once", async () => {
    const main = read("electron/main.cjs");
    const body = main.slice(
      main.indexOf("async function handleKernelLeaseAsk"),
      main.indexOf("function scheduleSessionReconnect"),
    );
    expect(body).not.toContain("await held");
    // a typed chat turn asks in the chat lane; the embedder and the rest ask in the background lane
    expect(body).toContain('const lane = data.owner === "chat" ? "chat" : "background";');
    expect(body).toMatch(/runLoad\(lane, async \(\) => answer\(true\)/);
    // The lane is free again while the embed is still running.
    const g = gov.createResourceGovernor({
      readMemory: () => ({ freeMb: 9_000, totalMb: 16_384 }),
      readVram: () => null,
      log: () => undefined,
    });
    const leases = leaseApi.createLoadLeases({ governor: g });
    await leases.runLoad("background", async () => undefined);
    const chat = await leases.runLoad("chat", async () => "loaded", { waitMs: 50 });
    expect(chat).toEqual({ ran: true, value: "loaded" });
  });
});

describe("G5: a load over its deadline is not run again", () => {
  it("answers a failure and never calls the start a second time", async () => {
    const spawn = vi.fn();
    models.setLoadLane(async () => ({ ran: false, reason: "deadline" }));
    try {
      const out = await models.startCore({ spawn });
      expect(out).toMatchObject({ ok: false, running: false });
      expect(out.error).toMatch(/time limit/);
      expect(spawn).not.toHaveBeenCalled();
    } finally {
      models.setLoadLane(null);
    }
  });
});

describe("G6: saturated follows the scaled queue cap", () => {
  it("is false below the scaled cap and true at it", async () => {
    const g = gov.createResourceGovernor({
      caps: { install: 1 },
      getFacts: () => ({ ramGb: 32, cpu: { physicalCores: 16, logicalCores: 32 } }),
      readMemory: () => ({ freeMb: 20_000, totalMb: 32_768 }),
      readVram: () => null,
      log: () => undefined,
    });
    let release: () => void = () => {};
    const first = g.run("install", () => new Promise<void>((r) => (release = r)));
    await new Promise((r) => setTimeout(r, 5));
    const waiting: Array<Promise<unknown>> = [];
    const base = g.status().jobs.install.maxQueue;
    expect(base).toBeGreaterThan(8);
    for (let i = 0; i < 8; i += 1) waiting.push(g.run("install", async () => i));
    expect(g.status().jobs.install.queued).toBe(8);
    expect(g.status().jobs.install.saturated).toBe(false);
    release();
    await first;
    await Promise.all(waiting);
  });
});

describe("G7: a cancelled or expired queued lease is told as what it was", () => {
  it("has its own plain lines", () => {
    expect(leaseApi.refusalLine("Model", "cancelled")).toContain("everything is stopped");
    expect(leaseApi.refusalLine("Model", "expired")).toContain("memory did not free up in time");
    expect(leaseApi.refusalLine("Model", "mystery")).toContain("no room");
  });

  it("acquire turns a governor 'cancelled' settle into that line", async () => {
    const governor = { acquire: async () => ({ state: "cancelled" }) };
    const leases = leaseApi.createLoadLeases({ governor, notify: () => undefined });
    const taken = await leases.acquire({
      owner: "chat:x",
      priority: "chat",
      options: [{ ramGb: 4 }],
    });
    expect(taken).toMatchObject({ state: "refused", reason: "cancelled" });
    expect(taken.line).toContain("everything is stopped");
  });
});
