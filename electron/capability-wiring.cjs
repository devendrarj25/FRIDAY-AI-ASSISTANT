/**
 * Capability wiring: the one place the desktop joins the capability host (electron/capability-host.cjs) to what it
 * manages: the plugin workers (electron/plugins.cjs), the MCP servers (electron/connectors.cjs, electron/mcp-sessions.cjs),
 * the model prewarm (electron/model-prewarm.cjs) and the resource governor's tick and kill switch.
 *
 * Nothing starts here. The host is built on first use (a plugin or an MCP call, or the first sweep that finds it built),
 * its idle sweep rides the governor tick (no timer of its own), and `stopAll` is what Stop everything and the app quit
 * call: it ends every plugin worker, every MCP child, every start in flight and every waiting prewarm.
 *
 * Pure apart from the injected owners, so the whole wiring is tested with fakes (core/__tests__/capability-wiring.test.ts).
 */
"use strict";

/**
 * @param {object} deps
 * @param {object} deps.plugins        electron/plugins.cjs (bindHost, hostRegistry, hostDriver, stopAll, status)
 * @param {object} deps.connectors     electron/connectors.cjs (mcpSessionsFor, useMcpHost, stopMcp)
 * @param {() => string|null} deps.getRoot       the workspace root of the MCP server list
 * @param {() => object} deps.getRoots           the capability roots a plugin start reads
 * @param {object} deps.services                 plugin services
 * @param {object|null} deps.governor            the resource governor
 * @param {() => string} deps.tier               the PC tier (T0..T3)
 * @param {() => boolean} deps.battery
 * @param {object|null} deps.prewarm             model prewarm (cancelAll/resume)
 * @param {() => (object|null)} [deps.runners]   the runner manager once built (electron/runner-manager.cjs), or null: it joins
 *                                               the idle sweep, Stop everything (halt), its lift (resume) and the status
 */
function createCapabilityWiring({
  plugins,
  connectors,
  getRoot = () => null,
  getRoots = () => ({}),
  services = {},
  governor = null,
  tier = () => "T1",
  battery = () => false,
  prewarm = null,
  runners = () => null,
  poolMaxFor = null,
  log = () => undefined,
  createHost = (options) => require("./capability-host.cjs").createCapabilityHost(options),
  now = Date.now,
} = {}) {
  let host = null;
  let lastSweep = { at: 0, stopped: [] };

  const note = (line) => {
    try {
      log(line);
    } catch {
      /* a log line never stops a start */
    }
  };

  /** The ids the host asks about: a plugin by its own registry, `mcp:<server>` by the session manager of the workspace. */
  const registry = {
    get(id) {
      const text = String(id || "");
      if (text.startsWith("mcp:")) {
        const root = getRoot();
        return root ? connectors.mcpSessionsFor(root).registry.get(text) : null;
      }
      return plugins.hostRegistry.get(text);
    },
  };

  /** The `mcp` driver: delegates to the session manager that started the server (a workspace switch never strands a child). */
  const owners = new Map();
  const mcpDriver = {
    start(rec, ctx) {
      const sessions = connectors.mcpSessionsFor(getRoot());
      owners.set(rec.id, sessions);
      return sessions.driver.start(rec, ctx);
    },
    async stop(rec, handle, why) {
      const sessions = owners.get(rec.id) || connectors.mcpSessionsFor(getRoot());
      owners.delete(rec.id);
      return sessions.driver.stop(rec, handle, why);
    },
    abort(rec) {
      const sessions = owners.get(rec.id);
      return sessions?.driver.abort?.(rec);
    },
  };

  /** The runner manager when something has built it; never builds one. */
  const runnersBuilt = () => {
    try {
      return runners() || null;
    } catch {
      return null;
    }
  };

  /** Why background hooks must wait now: Stop everything, memory pressure, the event loop lagging. Null = go ahead. */
  function hookGate() {
    try {
      const status = governor?.status?.();
      if (!status) return null;
      if (status.halted) return "halted";
      if (status.level && status.level !== "ok") return `pressure-${status.level}`;
      if (status.lag?.paused) return "loop-lag";
    } catch {
      /* a gate that cannot read says nothing */
    }
    return null;
  }

  /** Build the host on first use and bind every owner to it. Safe to call again. */
  function ensureHost() {
    if (host) return host;
    host = createHost({
      registry,
      drivers: { plugin: plugins.hostDriver, mcp: mcpDriver },
      governor,
      clock: now,
      log: (event, detail) => note(`capability ${event}: ${detail}`),
      tier,
      battery,
    });
    const poolMax = typeof poolMaxFor === "function" ? poolMaxFor(tier()) : undefined;
    plugins.bindHost({ host, roots: getRoots, services, poolMax, hookGate });
    connectors.useMcpHost(host);
    note("capability host ready (nothing started)");
    return host;
  }

  /** From the governor tick: ends what has been idle past its class time. Does nothing until the host exists. */
  async function sweep() {
    const manager = runnersBuilt();
    if (manager) {
      try {
        await manager.sweep();
      } catch (error) {
        note(`runner sweep failed: ${String(error?.message || error)}`);
      }
    }
    if (!host) return [];
    try {
      // The times plugins set, and their shared worker once nobody used it for a while: on this tick, no timer of its own.
      plugins.tick?.(now());
    } catch (error) {
      note(`plugin times failed: ${String(error?.message || error)}`);
    }
    try {
      const stopped = await host.sweep();
      lastSweep = { at: now(), stopped };
      return stopped;
    } catch (error) {
      note(`capability sweep failed: ${String(error?.message || error)}`);
      return [];
    }
  }

  /** Stop everything and the app quit: workers, MCP children, starts in flight, waiting prewarms. Never throws. */
  async function stopAll(why = "stop-everything") {
    const results = {};
    const run = async (name, fn) => {
      try {
        results[name] = await fn();
      } catch (error) {
        results[name] = { ok: false, error: String(error?.message || error) };
      }
    };
    try {
      prewarm?.cancelAll?.(why);
    } catch {
      /* a prewarm that cannot cancel has nothing in flight */
    }
    await run("runners", () => {
      const manager = runnersBuilt();
      return manager ? manager.halt(why) : 0;
    });
    await run("host", () => (host ? host.stopAll(why) : 0));
    await run("plugins", () => plugins.stopAll(why));
    await run("mcp", () => connectors.stopMcp(why));
    note(`capabilities stopped (${why})`);
    return results;
  }

  /** The lift of Stop everything: waiting prewarms may be asked again. Nothing restarts by itself. */
  function resume() {
    try {
      prewarm?.resume?.();
    } catch {
      /* nothing to resume */
    }
    try {
      runnersBuilt()?.resume();
    } catch {
      /* a runner manager that cannot resume starts nothing */
    }
  }

  /** What governor:status shows beside the models: live workers, live MCP sessions, the plugin pool. */
  function status() {
    let hostStatus = null;
    try {
      hostStatus = host ? host.status() : null;
    } catch {
      hostStatus = null;
    }
    let pluginStatus = null;
    try {
      pluginStatus = plugins.status();
    } catch {
      pluginStatus = null;
    }
    return {
      built: Boolean(host),
      tier: tier(),
      byKind: hostStatus?.byKind || {},
      caps: hostStatus?.caps || {},
      live: (hostStatus?.live || []).map((row) => ({
        id: row.id,
        kind: row.kind,
        state: row.state,
        refs: row.refs,
        pinned: row.pinned,
        idleForMs: row.idleForMs,
        expiresInMs: row.expiresInMs,
        lastUsedAt: row.lastUsedAt,
        failures: row.failures,
        lastError: row.lastError,
      })),
      plugins: pluginStatus
        ? {
            registered: pluginStatus.registered,
            active: pluginStatus.active,
            pool: pluginStatus.pool,
          }
        : null,
      lastSweep,
      runners: (() => {
        try {
          return runnersBuilt()?.status() || null;
        } catch {
          return null;
        }
      })(),
    };
  }

  return {
    ensureHost,
    sweep,
    stopAll,
    resume,
    status,
    hookGate,
    get host() {
      return host;
    },
  };
}

module.exports = { createCapabilityWiring };
