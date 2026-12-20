// @vitest-environment jsdom
/**
 * The Models page stays still when nothing changed: a background inventory re-read that finds the same models logs
 * nothing, syncs nothing and re-renders nothing; a real change (a running model's video memory) does. The desktop
 * ticker keeps no timer for a running model and emits nothing when no counter changed. Unload says "VRAM released"
 * only when the engine let the model go. Fake desktop api, no network.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const inventory = vi.hoisted(() => ({
  value: null as unknown,
}));
const syncKernelModels = vi.hoisted(() => vi.fn(async () => ({ ok: true, registered: 1 })));
const unloadModel = vi.hoisted(() => vi.fn(async () => ({ ok: true })));
const catalog = vi.hoisted(() => ({
  listeners: new Set<(change: { reason: string; at: number }) => void>(),
}));
vi.mock("../../src/lib/friday/desktop", async (orig) => ({
  ...(await orig<typeof import("../../src/lib/friday/desktop")>()),
  desktopApi: () => ({
    modelsInventory: async () => inventory.value,
    syncKernelModels,
    unloadModel,
    onInstallerCatalogChanged: (cb: (change: { reason: string; at: number }) => void) => {
      catalog.listeners.add(cb);
      return () => catalog.listeners.delete(cb);
    },
  }),
}));

import { models } from "../../src/lib/friday/models-engine";
import { modelCatalog, registryTag } from "../../src/lib/friday/model-catalog";

type Inner = {
  refreshFromDesktop(o?: { quiet?: boolean }): Promise<boolean>;
  tick(): void;
  timer: unknown;
  stopTimer(): void;
};
const inner = () => models as unknown as Inner;

const local = modelCatalog.find(
  (m) => m.kind === "local" && m.provider === "ollama" && registryTag(m),
)!;
const tag = registryTag(local)!;

const inv = (vramGb: number) => ({
  at: 1,
  providers: [
    {
      id: "ollama",
      kind: "local",
      online: true,
      latencyMs: 3,
      error: null,
      models: [{ id: tag }],
    },
  ],
  running: [{ id: tag, sizeGb: 4, vramGb }],
  totals: { providersOnline: 1, localModels: 1 },
});

beforeEach(() => {
  models.state.bridge = "desktop";
  models.state.runtimes = {};
  syncKernelModels.mockClear();
  unloadModel.mockClear();
});
afterEach(() => {
  inner().stopTimer();
  models.state.runtimes = {};
});

const scanLines = () =>
  models.state.log.filter((l) => String(l.line).startsWith("scan complete")).length;

describe("a quiet re-read changes nothing when nothing changed", () => {
  it("logs, syncs and re-renders once for the same inventory, again on a real change", async () => {
    inventory.value = inv(2);
    const listener = vi.fn();
    const off = models.subscribe(listener);
    await inner().refreshFromDesktop({ quiet: true });
    const lines = scanLines();
    const syncs = syncKernelModels.mock.calls.length;
    listener.mockClear();
    expect(await inner().refreshFromDesktop({ quiet: true })).toBe(false);
    expect(scanLines()).toBe(lines);
    expect(syncKernelModels.mock.calls.length).toBe(syncs);
    expect(listener).not.toHaveBeenCalled();
    inventory.value = inv(3);
    expect(await inner().refreshFromDesktop({ quiet: true })).toBe(true);
    expect(scanLines()).toBe(lines + 1);
    off();
  });

  it("a scan the owner asked for always reports", async () => {
    inventory.value = inv(2);
    await inner().refreshFromDesktop();
    const lines = scanLines();
    expect(await inner().refreshFromDesktop()).toBe(true);
    expect(scanLines()).toBe(lines + 1);
  });
});

describe("the desktop ticker", () => {
  it("emits nothing for a running desktop model and keeps no timer for it", () => {
    models.state.runtimes[local.id] = {
      modelId: local.id,
      state: "Running",
      loadedAt: 0,
      vramGb: 2,
      ramGb: 2,
      cpuPct: 0,
      gpuPct: 0,
      tokensPerSec: 0,
      latencyMs: 0,
      requests: 0,
      lastUsed: 0,
    };
    const listener = vi.fn();
    const off = models.subscribe(listener);
    listener.mockClear();
    inner().timer = setInterval(() => undefined, 1_000_000);
    inner().tick();
    expect(listener).not.toHaveBeenCalled();
    expect(inner().timer).toBeNull();
    off();
  });
});

describe("unload is honest", () => {
  it("says VRAM released only when the engine let the model go", async () => {
    models.state.runtimes[local.id] = {
      modelId: local.id,
      state: "Running",
      loadedAt: 0,
      vramGb: 2,
      ramGb: 2,
      cpuPct: 0,
      gpuPct: 0,
      tokensPerSec: 0,
      latencyMs: 0,
      requests: 0,
      lastUsed: 0,
    };
    inventory.value = inv(2);
    unloadModel.mockResolvedValueOnce({
      ok: false,
      error: "a turn is using it right now",
    } as never);
    models.unload(local.id);
    await vi.waitFor(() =>
      expect(models.state.log.some((l) => String(l.line).includes("was not unloaded"))).toBe(true),
    );
    expect(unloadModel).toHaveBeenCalledWith(tag);
    expect(
      models.state.log.some((l) =>
        String(l.line).includes(`${local.name} unloaded — VRAM released`),
      ),
    ).toBe(false);
  });
});

describe("the Install Manager's word re-reads the inventory", () => {
  it("re-reads at once on a catalog change, quietly, and lets go when no view listens", async () => {
    inventory.value = inv(2);
    const listener = vi.fn();
    const off = models.subscribe(listener);
    expect(catalog.listeners.size).toBe(1);
    await inner().refreshFromDesktop({ quiet: true });
    listener.mockClear();
    const lines = scanLines();
    // Same inventory: the word changes nothing on screen.
    catalog.listeners.forEach((cb) => cb({ reason: "update", at: 2 }));
    await new Promise((r) => setTimeout(r, 0));
    expect(listener).not.toHaveBeenCalled();
    expect(scanLines()).toBe(lines);
    // An install changed what is running: the word re-renders without waiting for the poll.
    inventory.value = inv(3);
    catalog.listeners.forEach((cb) => cb({ reason: "environment", at: 3 }));
    await vi.waitFor(() => expect(listener).toHaveBeenCalled());
    expect(scanLines()).toBe(lines + 1);
    off();
    expect(catalog.listeners.size).toBe(0);
  });
});
