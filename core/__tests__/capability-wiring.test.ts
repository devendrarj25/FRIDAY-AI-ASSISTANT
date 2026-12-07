/**
 * Capability wiring (electron/capability-wiring.cjs): the desktop's join between the capability host, the plugin workers, the
 * MCP sessions, the prewarm and the resource governor. Fakes for every owner, the real capability host and the real
 * resource governor: nothing starts at construction, the host is built once on first use, its sweep rides the governor tick,
 * and Stop everything (the governor's onHalt hook) ends workers, MCP children and waiting prewarms. No dates, no processes.
 */
import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";

const require_ = createRequire(import.meta.url);
const { createCapabilityWiring } = require_("../../electron/capability-wiring.cjs");
const { createCapabilityHost } = require_("../../electron/capability-host.cjs");
const gov = require_("../../electron/resource-governor.cjs");

type Anything = Record<string, any>;
type Rec = { id: string };
type GovState = { halted: boolean; level: string; lag: { paused: boolean } };

function fakes() {
  const mcpDriver = {
    start: vi.fn(async () => ({ session: "s" })),
    stop: vi.fn(async () => undefined),
    abort: vi.fn(),
  };
  const mcpSessions = {
    registry: {
      get: (id: string) =>
        id === "mcp:files"
          ? { id, kind: "mcp", serverId: "files", enabled: true, runnable: true }
          : null,
    },
    driver: mcpDriver,
  };
  const pluginDriver = {
    start: vi.fn(async (rec: Rec) => rec.id),
    stop: vi.fn(async () => undefined),
    abort: vi.fn(),
  };
  const plugins = {
    hostRegistry: {
      get: (id: string) =>
        id === "plugins/demo" ? { id, kind: "plugin", enabled: true, runnable: true } : null,
    },
    hostDriver: pluginDriver,
    bindHost: vi.fn(),
    stopAll: vi.fn(async () => ({ ok: true })),
    status: vi.fn(() => ({ registered: 3, active: [], pool: { live: 0, cap: 2 } })),
  };
  const connectors = {
    mcpSessionsFor: vi.fn(() => mcpSessions),
    useMcpHost: vi.fn(),
    stopMcp: vi.fn(async () => 1),
  };
  const prewarm = { cancelAll: vi.fn(), resume: vi.fn() };
  return { mcpDriver, pluginDriver, plugins, connectors, prewarm };
}

describe("capability wiring", () => {
  it("builds nothing until it is used, then builds one host and binds every owner to it", () => {
    const f = fakes();
    const createHost = vi.fn((o: Anything) => createCapabilityHost({ ...o, table: {} }));
    const wiring = createCapabilityWiring({ ...f, getRoot: () => "/ws", createHost });
    expect(createHost).not.toHaveBeenCalled();
    expect(wiring.status().built).toBe(false);
    const host = wiring.ensureHost();
    expect(wiring.ensureHost()).toBe(host);
    expect(createHost).toHaveBeenCalledTimes(1);
    expect(f.plugins.bindHost).toHaveBeenCalledTimes(1);
    expect(f.plugins.bindHost.mock.calls[0]?.[0]?.host).toBe(host);
    expect(f.connectors.useMcpHost).toHaveBeenCalledWith(host);
    expect(wiring.status().built).toBe(true);
    // Constructing and building start nothing.
    expect(f.pluginDriver.start).not.toHaveBeenCalled();
    expect(f.mcpDriver.start).not.toHaveBeenCalled();
  });

  it("reads plugin ids from the plugin registry and mcp:<server> ids from the workspace's session manager", async () => {
    const f = fakes();
    const wiring = createCapabilityWiring({ ...f, getRoot: () => "/ws" });
    const host = wiring.ensureHost();
    const plugin = await host.ensure("plugins/demo", { reason: "test", priority: "app" });
    expect(f.pluginDriver.start).toHaveBeenCalledTimes(1);
    plugin.release();
    const mcp = await host.ensure("mcp:files", { reason: "test", priority: "chat" });
    expect(f.connectors.mcpSessionsFor).toHaveBeenCalledWith("/ws");
    expect(f.mcpDriver.start).toHaveBeenCalledTimes(1);
    mcp.release();
    await expect(host.ensure("mcp:ghost", { reason: "x", priority: "app" })).rejects.toBeTruthy();
  });

  it("sweeps only once the host exists, and the sweep ends an idle item", async () => {
    const f = fakes();
    let at = 1_000_000;
    const wiring = createCapabilityWiring({
      ...f,
      getRoot: () => "/ws",
      now: () => at,
      createHost: (o: Anything) =>
        createCapabilityHost({
          ...o,
          clock: () => at,
          table: {
            ttlSeconds: { "mcp-stdio": 90 },
            tierMultiplier: { T1: 1 },
            kinds: { mcp: { ttlClass: "mcp-stdio", group: "mcp" } },
          },
        }),
    });
    expect(await wiring.sweep()).toEqual([]);
    const host = wiring.ensureHost();
    (await host.ensure("mcp:files", { reason: "t", priority: "app" })).release();
    at += 10_000;
    expect(await wiring.sweep()).toEqual([]);
    at += 100_000;
    expect(await wiring.sweep()).toEqual(["mcp:files"]);
    expect(f.mcpDriver.stop).toHaveBeenCalledTimes(1);
  });

  it("stopAll ends the host's items, every plugin worker, every MCP child and the waiting prewarms", async () => {
    const f = fakes();
    const wiring = createCapabilityWiring({ ...f, getRoot: () => "/ws" });
    const host = wiring.ensureHost();
    await host.ensure("mcp:files", { reason: "t", priority: "app" });
    await wiring.stopAll("stop-everything");
    expect(f.prewarm.cancelAll).toHaveBeenCalledWith("stop-everything");
    expect(f.mcpDriver.stop).toHaveBeenCalledTimes(1);
    expect(f.plugins.stopAll).toHaveBeenCalledWith("stop-everything");
    expect(f.connectors.stopMcp).toHaveBeenCalledWith("stop-everything");
    wiring.resume();
    expect(f.prewarm.resume).toHaveBeenCalled();
  });

  it("stopAll never throws when an owner fails", async () => {
    const f = fakes();
    f.plugins.stopAll.mockRejectedValueOnce(new Error("boom"));
    f.connectors.stopMcp.mockRejectedValueOnce(new Error("boom"));
    const wiring = createCapabilityWiring({ ...f, getRoot: () => "/ws" });
    const result = await wiring.stopAll("quit");
    expect(result.plugins.ok).toBe(false);
    expect(result.mcp.ok).toBe(false);
  });

  it("the governor's Stop everything calls the hook that ends the capabilities, and lifting it resumes the prewarm", async () => {
    const f = fakes();
    const wiring = createCapabilityWiring({ ...f, getRoot: () => "/ws" });
    const governor = gov.createResourceGovernor({
      onHalt: [(reason: string) => wiring.stopAll(reason)],
      onResume: [() => wiring.resume()],
      readMemory: () => ({ freeMb: 16000, totalMb: 32000 }),
    });
    await governor.haltAll("stop-everything");
    expect(f.plugins.stopAll).toHaveBeenCalledWith("stop-everything");
    expect(f.connectors.stopMcp).toHaveBeenCalledWith("stop-everything");
    expect(f.prewarm.cancelAll).toHaveBeenCalled();
    await governor.resumeAll();
    expect(f.prewarm.resume).toHaveBeenCalled();
  });

  it("the hook gate holds background hooks while halted, under pressure or while the loop lags", () => {
    const f = fakes();
    const state: GovState = { halted: false, level: "ok", lag: { paused: false } };
    const wiring = createCapabilityWiring({ ...f, governor: { status: () => state } });
    expect(wiring.hookGate()).toBeNull();
    state.level = "high";
    expect(wiring.hookGate()).toBe("pressure-high");
    state.level = "ok";
    state.lag.paused = true;
    expect(wiring.hookGate()).toBe("loop-lag");
    state.halted = true;
    expect(wiring.hookGate()).toBe("halted");
  });

  it("status lists what is live without any secret or prompt", async () => {
    const f = fakes();
    const wiring = createCapabilityWiring({ ...f, getRoot: () => "/ws" });
    const host = wiring.ensureHost();
    await host.ensure("mcp:files", { reason: "t", priority: "app" });
    const status = wiring.status();
    expect(status.live.map((r: Rec) => r.id)).toContain("mcp:files");
    expect(status.plugins.registered).toBe(3);
    expect(JSON.stringify(status)).not.toMatch(/token|secret|apikey/i);
  });
});
