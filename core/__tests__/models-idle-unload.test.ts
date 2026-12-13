/**
 * The idle timer must never unload a model that is in use. Fake clock, fake desktop api, no timers
 * of the day: the tick is driven by hand.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const flags = vi.hoisted(() => ({ unload: true, warm: false, idleMs: 600_000, visible: true }));

vi.mock("../../src/lib/friday/settings-runtime", async (orig) => ({
  ...(await orig<typeof import("../../src/lib/friday/settings-runtime")>()),
  shouldUnloadIdleModels: () => flags.unload,
  shouldKeepModelsWarm: () => flags.warm,
  modelIdleMs: () => flags.idleMs,
}));
vi.mock("../../src/lib/friday/visibility-store", async (orig) => ({
  ...(await orig<typeof import("../../src/lib/friday/visibility-store")>()),
  isUiVisible: () => flags.visible,
}));

const unloadModel = vi.hoisted(() => vi.fn());
vi.mock("../../src/lib/friday/desktop", async (orig) => ({
  ...(await orig<typeof import("../../src/lib/friday/desktop")>()),
  desktopApi: () => ({ unloadModel }),
}));

import { models } from "../../src/lib/friday/models-engine";
import { modelCatalog, registryTag } from "../../src/lib/friday/model-catalog";

const MIN = 60_000;
const T0 = Date.UTC(2026, 0, 1, 12, 0, 0);
const chatId = "qwen2.5-32b";
const otherId = modelCatalog.find(
  (m) => m.kind === "local" && m.id !== chatId && registryTag(m),
)!.id;

type Tickable = { tick(): void };
const tick = () => (models as unknown as Tickable).tick();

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
  Object.assign(flags, { unload: true, warm: false, idleMs: 10 * MIN, visible: true });
  models.state.bridge = "desktop";
  models.state.runtimes = {};
  models.state.active = [];
  models.state.routing.brain = chatId;
});

afterEach(() => {
  models.state.runtimes = {};
  vi.useRealTimers();
});

describe("idle unload never takes a model in use", () => {
  it("does not unload a Running model with a chat event 1 minute ago", () => {
    run(otherId, T0 - 30 * MIN);
    models.markModelUsed(otherId);
    vi.setSystemTime(T0 + MIN);
    tick();
    expect(models.state.runtimes[otherId]?.state).toBe("Running");
    expect(unloadModel).not.toHaveBeenCalled();
  });

  it("does not unload the active chat model during a turn", () => {
    run(chatId, T0 - 30 * MIN);
    tick();
    expect(models.state.runtimes[chatId]?.state).toBe("Running");
    expect(unloadModel).not.toHaveBeenCalled();
  });

  it("still unloads a really idle model after modelIdleMs", () => {
    run(otherId, T0);
    vi.setSystemTime(T0 + 9 * MIN);
    tick();
    expect(models.state.runtimes[otherId]).toBeDefined();
    vi.setSystemTime(T0 + 11 * MIN);
    tick();
    expect(models.state.runtimes[otherId]).toBeUndefined();
    expect(unloadModel).toHaveBeenCalledTimes(1);
  });

  it("unloads an idle chat model only once the window is off screen", () => {
    run(chatId, T0);
    flags.visible = false;
    vi.setSystemTime(T0 + 11 * MIN);
    tick();
    expect(models.state.runtimes[chatId]).toBeUndefined();
  });

  it("keeps unloadIdleModels false honoured", () => {
    flags.unload = false;
    run(otherId, T0);
    vi.setSystemTime(T0 + 60 * MIN);
    tick();
    expect(models.state.runtimes[otherId]?.state).toBe("Running");
    expect(unloadModel).not.toHaveBeenCalled();
  });

  it("keeps keep-models-warm honoured", () => {
    flags.warm = true;
    run(otherId, T0);
    vi.setSystemTime(T0 + 60 * MIN);
    tick();
    expect(models.state.runtimes[otherId]?.state).toBe("Running");
  });
});
