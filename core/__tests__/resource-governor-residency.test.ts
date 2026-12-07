/**
 * Model residency in the resource governor: idle models leave memory by class and PC tier whatever the pressure,
 * pinned and in-use models stay, the tier's soft goals (a memory margin, a cap on resident chat models) make the load
 * manager evict more idle models and never refuse one that fits, Stop everything runs the halt hooks, and the plan's
 * row is found by tag however Ollama spells it. Fake clock, fake actions: no timer, no engine, no Windows.
 */
import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";

const require_ = createRequire(import.meta.url);
const gov = require_("../../electron/resource-governor.cjs");
const residencyApi = require_("../../electron/model-residency.cjs");
const manager = require_("../../electron/model-load-manager.cjs");
const GB = 1024 ** 3;

const spec = (id: string, gb: number, over: Record<string, unknown> = {}) => ({
  id,
  role: "chat",
  weightBytes: gb * GB,
  kvFixedBytes: 0,
  kvBytesPerToken: 0,
  ctx: 0,
  placement: { kind: "cpu" },
  pinned: false,
  ...over,
});

const TTL = { default: 60 };
const table = {
  tierMultiplier: { T0: 0.5, T1: 1, T2: 1.5, T3: 2 },
  batteryMultiplier: 0.5,
  ttlSeconds: {
    default: 60,
    "model-fast": 600,
    "model-chat": 600,
    "model-embed": 120,
    "model-other": 90,
    "voice-stt": 600,
  },
  roleClasses: {
    "model-local": {
      fast: "model-fast",
      best: "model-chat",
      chat: "model-chat",
      embed: "model-embed",
    },
    "voice-engine": { speech: "voice-stt" },
  },
  kinds: { "model-local": { ttlClass: "model-other" }, "voice-engine": { ttlClass: "voice-stt" } },
};
void TTL;

function rig(over: Record<string, unknown> = {}, facts = { ramGb: 16, vramGb: 0 }) {
  const clock = { t: 1_000_000 };
  const actions = {
    evictModel: vi.fn(async () => true),
    unloadIdleByClass: vi.fn(async () => false),
    idleSweep: vi.fn(async () => []),
  };
  const residency = residencyApi.createResidency({
    readTtl: () => table,
    readTiers: () => ({
      ollamaSettings: {
        residency: {
          maxChatModels: { T0: 1, T1: 2, T2: 2, T3: 3 },
          marginGb: { T1: { ram: 2, vram: 0.5 } },
        },
      },
    }),
    getFacts: () => facts,
    now: () => clock.t,
  });
  const g = gov.createResourceGovernor({
    now: () => clock.t,
    readMemory: () => ({ freeMb: 12_000, totalMb: 16_384 }),
    readVram: () => null,
    getFacts: () => facts,
    actions,
    sweepEveryMs: 1000,
    ...residency.governorOptions(),
    ...over,
  });
  return { g, clock, actions, residency };
}

const hold = (g: any, id: string, gb: number, over: Record<string, unknown> = {}) =>
  g.acquire({
    owner: `chat:${id}`,
    kind: "llm",
    priority: "chat",
    fixed: true,
    spec: spec(id, gb, (over["spec"] as Record<string, unknown>) || {}),
    options: [{ ramMb: gb * 1024, hint: null }],
    resident: true,
    ...Object.fromEntries(Object.entries(over).filter(([k]) => k !== "spec")),
  });

describe("the class idle sweep", () => {
  it("evicts a resident chat model after its class time even when memory pressure is ok", async () => {
    const { g, clock, actions } = rig();
    const got = await hold(g, "qwen3:8b", 5);
    got.lease.release();
    expect(g.status().level).toBe("ok");
    // T1: model-chat is 600 s
    clock.t += 599_000;
    await g.tick();
    expect(actions.evictModel).not.toHaveBeenCalled();
    clock.t += 2000;
    await g.tick();
    expect(actions.evictModel).toHaveBeenCalledTimes(1);
    expect((actions.evictModel.mock.calls[0] as unknown[])[0]).toMatchObject({ id: "qwen3:8b" });
    expect(g.status().resident.find((r: { id: string }) => r.id === "qwen3:8b")).toBeUndefined();
  });

  it("uses the tier: the same model goes after half the time on a T0 PC and twice on a T3 PC", async () => {
    for (const [facts, seconds] of [
      [{ ramGb: 8, vramGb: 0 }, 300],
      [{ ramGb: 64, vramGb: 24 }, 1200],
    ] as const) {
      const { g, clock, actions } = rig({}, facts as never);
      (await hold(g, "m", 2)).lease.release();
      clock.t += (seconds - 1) * 1000;
      await g.tick();
      expect(actions.evictModel).not.toHaveBeenCalled();
      clock.t += 2000;
      await g.tick();
      expect(actions.evictModel).toHaveBeenCalledTimes(1);
    }
  });

  it("never evicts a model a lease holds, a pinned model, or a voice model while a voice session is live", async () => {
    const { g, clock, actions, residency } = rig();
    const busy = await hold(g, "busy", 4);
    const pinnedOne = await hold(g, "pinned", 2, { spec: { pinned: true } });
    pinnedOne.lease.release();
    const fast = await hold(g, "qwen3:4b", 3, { spec: { role: "fast" } });
    fast.lease.release();
    residency.setVoiceSession(true);
    clock.t += 5_000_000;
    await g.tick();
    expect(actions.evictModel).not.toHaveBeenCalled();
    // the voice session ends: the fast model is an ordinary resident again
    residency.setVoiceSession(false);
    clock.t += 2000;
    await g.tick();
    expect(
      actions.evictModel.mock.calls.map((c: unknown[]) => (c[0] as { id: string }).id),
    ).toEqual(["qwen3:4b"]);
    busy.lease.release();
  });

  it("under memory pressure the idle time is zero for every unpinned model", async () => {
    const { g, clock, actions } = rig({ readMemory: () => ({ freeMb: 500, totalMb: 16_384 }) });
    (await hold(g, "m", 2)).lease.release();
    clock.t += 5000;
    await g.tick();
    expect(g.level()).not.toBe("ok");
    expect(actions.evictModel).toHaveBeenCalledTimes(1);
  });

  it("is rate limited, does nothing without a class table, and never overlaps itself", async () => {
    const { g, clock, actions } = rig();
    (await hold(g, "m", 2)).lease.release();
    clock.t += 900_000;
    await Promise.all([g.tick(), g.tick()]);
    expect(actions.unloadIdleByClass).toHaveBeenCalledTimes(1);
    expect(actions.idleSweep).toHaveBeenCalledTimes(1);
    await g.tick();
    expect(actions.idleSweep).toHaveBeenCalledTimes(1);
    clock.t += 1500;
    await g.tick();
    expect(actions.idleSweep).toHaveBeenCalledTimes(2);

    const plain = gov.createResourceGovernor({
      now: () => clock.t,
      readMemory: () => ({ freeMb: 12_000, totalMb: 16_384 }),
      actions: { evictModel: vi.fn(), unloadIdleByClass: vi.fn() },
    });
    await plain.tick();
    expect(plain.status().actions.some((a: { kind: string }) => a.kind === "idle-sweep")).toBe(
      false,
    );
  });

  it("books a resident that has no lease (the recall embedder) and sweeps it on its own class time", async () => {
    const { g, clock, actions } = rig();
    expect(g.noteResident(spec("bge-small", 0.4, { role: "embed" }))).toBe(true);
    clock.t += 119_000;
    await g.tick();
    expect(actions.evictModel).not.toHaveBeenCalled();
    // a use moves it
    g.touch("bge-small");
    clock.t += 119_000;
    await g.tick();
    expect(actions.evictModel).not.toHaveBeenCalled();
    clock.t += 3000;
    await g.tick();
    expect(actions.evictModel).toHaveBeenCalledTimes(1);
  });

  it("shows the resident list with pin, idle and limit in the status", async () => {
    const { g, clock } = rig();
    (await hold(g, "m", 2)).lease.release();
    clock.t += 30_000;
    const row = g.status().resident.find((r: { id: string }) => r.id === "m");
    expect(row).toMatchObject({ pinned: false, idleMs: 30_000, ttlMs: 600_000 });
  });
});

describe("Ollama models no lease booked", () => {
  it("unloads a running model whose class time is over, keeps a busy and a pinned one, and reports waiting otherwise", async () => {
    const clock = { t: 0 };
    const tracker = gov.createIdleTracker({ now: () => clock.t, minIdleMs: 45_000 });
    const unload = vi.fn(async () => ({ ok: true }));
    const running = [
      { id: "old:8b", expiresAt: "A" },
      { id: "busy:8b", expiresAt: "B" },
      { id: "keep:8b", expiresAt: "C" },
    ];
    const call = () =>
      gov.unloadIdleOllamaByClass({
        ollamaRunning: async () => ({ ok: true, models: running }),
        ollamaUnload: unload,
        tracker,
        busyOwners: ["chat:busy:8b"],
        ttlMsFor: () => 100_000,
        isPinned: (s: { id: string }) => s.id === "keep:8b",
        specOf: () => null,
      });
    expect(await call()).toBe("pending");
    clock.t = 99_000;
    expect(await call()).toBe("pending");
    clock.t = 101_000;
    expect(await call()).toBe(true);
    expect(unload.mock.calls).toEqual([["old:8b"]]);
    // a use moves the stamp, so the clock starts again
    running[0]!.expiresAt = "A2";
    clock.t = 150_000;
    unload.mockClear();
    expect(await call()).toBe("pending");
    expect(unload).not.toHaveBeenCalled();
  });
});

describe("the tier's soft goals in the load plan", () => {
  const cap = (extra: Record<string, unknown> = {}) => ({
    ramTotalBytes: 32 * GB,
    vramTotalBytes: 0,
    commitLimitBytes: null,
    reserveBytes: 4 * GB,
    ...extra,
  });
  const resident = (
    id: string,
    gb: number,
    lastUsed: number,
    over: Record<string, unknown> = {},
  ) => ({ ...spec(id, gb, over), priority: 6, lastUsed });

  it("evicts the least recently used chat model when the cap is reached, though memory would fit both", () => {
    const plan = manager.planLoad(
      { ...spec("new", 4), priority: 6 },
      [resident("a", 4, 1), resident("b", 4, 2)],
      cap({ maxChatModels: 2 }),
    );
    expect(plan.ok).toBe(true);
    expect(plan.evict.map((s: { id: string }) => s.id)).toEqual(["a"]);
    // the same PC with no cap keeps both
    expect(
      manager.planLoad(
        { ...spec("new", 4), priority: 6 },
        [resident("a", 4, 1), resident("b", 4, 2)],
        cap(),
      ).evict,
    ).toEqual([]);
  });

  it("does not count the embedder or the speech worker toward the chat cap", () => {
    const plan = manager.planLoad(
      { ...spec("new", 4), priority: 6 },
      [
        resident("a", 4, 1),
        resident("e", 0.4, 0, { role: "embed" }),
        resident("s", 1, 0, { role: "speech" }),
      ],
      cap({ maxChatModels: 2 }),
    );
    expect(plan.evict).toEqual([]);
  });

  it("evicts an idle model to keep the memory margin free beside other residents", () => {
    // budget = 32 - 4 = 28 GB; resident 20 + new 6 = 26, margin 3 leaves 2 < 3
    const plan = manager.planLoad(
      { ...spec("new", 6), priority: 6 },
      [resident("a", 10, 1), resident("b", 10, 2)],
      cap({ marginBytes: { cpu: 3 * GB, gpu: 0 } }),
    );
    expect(plan.ok).toBe(true);
    expect(plan.evict.map((s: { id: string }) => s.id)).toEqual(["a"]);
  });

  it("never refuses a model that fits only because of the margin, and never touches a pinned model for it", () => {
    const plan = manager.planLoad(
      { ...spec("new", 6), priority: 6 },
      [resident("a", 20, 1, { pinned: true })],
      cap({ marginBytes: { cpu: 3 * GB, gpu: 0 }, maxChatModels: 1 }),
    );
    // 28 - 20 = 8 free for a 6 GB model: fits; the margin (3) and the cap (1) cannot be met without the pinned one
    expect(plan).toMatchObject({ ok: true, evict: [], reason: "fits" });
  });

  it("a card margin never evicts for a model that sits in RAM only", () => {
    const plan = manager.planLoad(
      { ...spec("new", 4), priority: 6 },
      [resident("a", 4, 1)],
      cap({ marginBytes: { cpu: 1 * GB, gpu: 1 * GB } }),
    );
    expect(plan).toMatchObject({ ok: true, evict: [], reason: "fits" });
  });

  it("a model that fits alone is never refused for the margin", () => {
    const plan = manager.planLoad(
      { ...spec("big", 27), priority: 6 },
      [],
      cap({ marginBytes: { cpu: 3 * GB, gpu: 0 } }),
    );
    expect(plan).toMatchObject({ ok: true, reason: "fits" });
  });

  it("the residency table gives the governor the goals of its tier", async () => {
    const { g, clock } = rig();
    const a = await hold(g, "a", 4);
    a.lease.release();
    // the free-memory reading settles after each load (the governor's own settle window)
    clock.t += 31_000;
    const b = await hold(g, "b", 4);
    b.lease.release();
    clock.t += 31_000;
    // T1 cap is 2 chat models: a third load evicts the least recently used one
    const c = await hold(g, "c", 4);
    expect(c.state).toBe("granted");
    expect(
      g
        .status()
        .resident.map((r: { id: string }) => r.id)
        .sort(),
    ).toEqual(["b", "c"]);
  });
});

describe("Stop everything and the plan's rows", () => {
  it("runs the halt hooks once, with the reason, and the resume hooks when it lifts", async () => {
    const onHalt = vi.fn();
    const onResume = vi.fn();
    const { g } = rig({
      onHalt: [onHalt, async () => Promise.reject(new Error("one hook fails"))],
      onResume,
    });
    await g.haltAll("stop-everything");
    expect(onHalt).toHaveBeenCalledWith("stop-everything");
    await g.resumeAll();
    expect(onResume).toHaveBeenCalledTimes(1);
  });

  it("no class sweep runs while everything is stopped", async () => {
    const { g, clock, actions } = rig();
    (await hold(g, "m", 2)).lease.release();
    await g.haltAll();
    clock.t += 5_000_000;
    await g.tick();
    expect(actions.evictModel).not.toHaveBeenCalled();
  });

  it("finds the planned row of a tag however Ollama spells it", async () => {
    const rows = [spec("Qwen3:8B", 5, { role: "best", kvBytesPerToken: 100, ctx: 8192 })];
    const { g } = rig({ getPlannedSpecs: () => rows });
    const got = await g.acquire({
      owner: "chat:qwen3:8b:latest",
      kind: "llm",
      priority: "chat",
      fixed: true,
      spec: { id: "qwen3:8b" },
      options: [{ ramMb: 5120, hint: null }],
    });
    expect(got.state).toBe("granted");
    expect(gov.sameTag("Qwen3:8B", "qwen3:8b:latest")).toBe(true);
    expect(gov.sameTag("qwen3:8b", "qwen3:4b")).toBe(false);
  });

  it("a lease booked beside a free-memory placement carries the granted size as its spec", async () => {
    const { g } = rig();
    const got = await g.acquire({
      owner: "speech-worker",
      kind: "speech",
      priority: "voice",
      options: [{ ramMb: 800, hint: "small" }],
      bookSpec: spec("speech-worker", 0.8, { role: "speech" }),
    });
    expect(got.state).toBe("granted");
    expect(g.status().resident.find((r: { id: string }) => r.id === "speech-worker")).toMatchObject(
      {
        role: "speech",
        inUse: true,
        bytes: 800 * 1024 * 1024,
      },
    );
  });
});
