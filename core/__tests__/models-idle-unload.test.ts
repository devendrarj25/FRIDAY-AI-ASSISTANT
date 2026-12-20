/**
 * Idle unload has one owner: the main process's governor (its residency policy). The page never runs a second idle
 * clock; it forwards the owner's switches and the conversation model, and the governor's sweep never unloads a model in
 * use, keeps the conversation model while the window is on screen, honours "Unload idle models" and "Keep local models
 * loaded", and unloads a really idle model after the owner's idle time. Fake clock, fake desktop api, no timers of the
 * day: the tick and the sweep are driven by hand.
 */
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const flags = vi.hoisted(() => ({ unload: true, warm: false, idleMs: 600_000 }));

vi.mock("../../src/lib/friday/settings-runtime", async (orig) => ({
  ...(await orig<typeof import("../../src/lib/friday/settings-runtime")>()),
  shouldUnloadIdleModels: () => flags.unload,
  shouldKeepModelsWarm: () => flags.warm,
  modelIdleMs: () => flags.idleMs,
}));

const unloadModel = vi.hoisted(() => vi.fn());
const setModelIdlePolicy = vi.hoisted(() => vi.fn(async (p: unknown) => p));
vi.mock("../../src/lib/friday/desktop", async (orig) => ({
  ...(await orig<typeof import("../../src/lib/friday/desktop")>()),
  desktopApi: () => ({ unloadModel, setModelIdlePolicy }),
}));

import { models } from "../../src/lib/friday/models-engine";
import { modelCatalog, registryTag } from "../../src/lib/friday/model-catalog";

const require_ = createRequire(import.meta.url);
const gov = require_("../../electron/resource-governor.cjs");
const residencyApi = require_("../../electron/model-residency.cjs");

const MIN = 60_000;
const T0 = Date.UTC(2026, 0, 1, 12, 0, 0);
const chatId = "qwen2.5-32b";
const otherId = modelCatalog.find(
  (m) => m.kind === "local" && m.id !== chatId && registryTag(m),
)!.id;

type Inner = { tick(): void; syncIdlePolicy(): void; lastIdlePolicy: string };
const inner = () => models as unknown as Inner;

function run(id: string, lastUsed: number) {
  models.state.runtimes[id] = {
    modelId: id,
    state: "Running",
    loadedAt: lastUsed,
    vramGb: 0,
    ramGb: 0,
    cpuPct: 0,
    gpuPct: 0,
    tokensPerSec: 0,
    latencyMs: 0,
    requests: 0,
    lastUsed,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  unloadModel.mockClear();
  setModelIdlePolicy.mockClear();
  Object.assign(flags, { unload: true, warm: false, idleMs: 10 * MIN });
  models.state.bridge = "desktop";
  models.state.runtimes = {};
  models.state.active = [];
  models.state.routing.brain = chatId;
  inner().lastIdlePolicy = "";
});

afterEach(() => {
  models.state.runtimes = {};
  vi.useRealTimers();
});

describe("the page runs no idle clock of its own", () => {
  it("never unloads a Running desktop model from its tick, however idle", () => {
    run(otherId, T0);
    vi.setSystemTime(T0 + 60 * MIN);
    inner().tick();
    expect(models.state.runtimes[otherId]?.state).toBe("Running");
    expect(unloadModel).not.toHaveBeenCalled();
  });

  it("forwards the owner's switches, idle time and the conversation model to the governor, once per change", () => {
    inner().syncIdlePolicy();
    const tag = registryTag(modelCatalog.find((m) => m.id === chatId)!);
    expect(setModelIdlePolicy).toHaveBeenCalledTimes(1);
    expect(setModelIdlePolicy.mock.calls[0]?.[0]).toEqual({
      unloadIdle: true,
      keepWarm: false,
      idleMs: 10 * MIN,
      activeChat: [chatId, tag].filter(Boolean),
    });
    inner().syncIdlePolicy();
    expect(setModelIdlePolicy).toHaveBeenCalledTimes(1);
    flags.unload = false;
    inner().syncIdlePolicy();
    expect(setModelIdlePolicy).toHaveBeenCalledTimes(2);
    expect(setModelIdlePolicy.mock.calls[1]?.[0]).toMatchObject({ unloadIdle: false });
  });
});

/** The governor with the residency policy (its sweep is the one idle unload), on a fake clock. */
function governed({ visible = true } = {}) {
  const clock = { t: T0 };
  const residency = residencyApi.createResidency({ getFacts: () => ({ ramGb: 16, vramGb: 6 }) });
  residency.setForeground(() => state.visible);
  const state = { visible };
  const evictModel = vi.fn(async () => ({ ok: true }));
  const g = gov.createResourceGovernor({
    now: () => clock.t,
    readMemory: () => ({ freeMb: 9_000, totalMb: 16_384 }),
    readVram: () => null,
    getFacts: () => ({ ramGb: 16, vramGb: 6 }),
    getPower: () => ({ onBattery: false, saver: false, speedLimit: 100 }),
    actions: { evictModel },
    notify: vi.fn(),
    sweepEveryMs: 0,
    ...residency.governorOptions(),
  });
  const book = (id: string) =>
    g.reconcile(
      [
        {
          spec: {
            id,
            role: "chat",
            engine: "ollama",
            weightBytes: 2 * 1024 ** 3,
            placement: { kind: "gpu" },
          },
          priority: "chat",
        },
      ],
      { engines: [] },
    );
  return { g, clock, residency, evictModel, state, book };
}

describe("the governor's sweep honours the same rules", () => {
  it("does not unload a model a turn is using", async () => {
    const { g, clock, residency, evictModel } = governed();
    residency.setIdlePolicy({ keepWarm: false, idleMs: 10 * MIN });
    const held = await g.acquire({
      owner: "chat:busy",
      kind: "llm",
      priority: "chat",
      fixed: true,
      spec: { id: "busy", role: "chat", weightBytes: 2 * 1024 ** 3, placement: { kind: "gpu" } },
      options: [{ vramMb: 2048, hint: null }],
      resident: true,
    });
    expect(held.state).toBe("granted");
    clock.t += 30 * MIN;
    await g.sweepIdle();
    expect(evictModel).not.toHaveBeenCalled();
  });

  it("keeps the conversation model while the window is on screen, and lets it go once it is not", async () => {
    const { g, clock, residency, evictModel, state, book } = governed();
    residency.setIdlePolicy({ keepWarm: false, idleMs: 10 * MIN, activeChat: ["qwen3:4b"] });
    book("qwen3:4b");
    clock.t += 30 * MIN;
    await g.sweepIdle();
    expect(evictModel).not.toHaveBeenCalled();
    state.visible = false;
    await g.sweepIdle();
    expect(evictModel).toHaveBeenCalledTimes(1);
  });

  it("unloads a really idle model after the owner's idle time, not before", async () => {
    const { g, clock, residency, evictModel, book } = governed();
    residency.setIdlePolicy({ keepWarm: false, idleMs: 10 * MIN });
    book("other:1b");
    clock.t += 9 * MIN;
    await g.sweepIdle();
    expect(evictModel).not.toHaveBeenCalled();
    clock.t += 2 * MIN;
    await g.sweepIdle();
    expect(evictModel).toHaveBeenCalledTimes(1);
    expect(g.status().resident).toEqual([]);
  });

  it("keeps unloadIdleModels false honoured", async () => {
    const { g, clock, residency, evictModel, book } = governed();
    residency.setIdlePolicy({ unloadIdle: false, keepWarm: false, idleMs: 10 * MIN });
    book("other:1b");
    clock.t += 60 * MIN;
    await g.sweepIdle();
    expect(evictModel).not.toHaveBeenCalled();
  });

  it("keeps keep-models-warm honoured (the tier's longer chat class time, never the short owner minutes)", async () => {
    const { g, clock, residency, evictModel, book } = governed();
    residency.setIdlePolicy({ keepWarm: true, idleMs: 1 * MIN });
    book("other:1b");
    const classMs = residency.ttlMsFor({ id: "other:1b", role: "chat", engine: "ollama" });
    expect(classMs).toBeGreaterThan(1 * MIN);
    clock.t += Math.min(classMs - 1000, 30 * MIN);
    await g.sweepIdle();
    expect(evictModel).not.toHaveBeenCalled();
  });
});
