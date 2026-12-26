/**
 * FRIDAY · MCP sessions: starts an MCP server when a tool of it is used, keeps it while it is busy or just used, and
 * stops it when it is idle, so the number of servers installed never equals the number running.
 *
 *  - One start per server however many callers wait for it, a lease per call (refcount), idle stop by class time
 *    (config/capability-ttl.json: stdio 90 s, stateful 5 min), a live cap by PC tier with the least recently used idle
 *    server going first, crash backoff 1 s / 2 s / 4 s. All of that is electron/capability-host.cjs; this module is its
 *    `mcp` driver. The start itself runs in the resource governor's `app` lane with its start time limit.
 *  - Each server is called at most `maxConcurrent` at a time; a request in flight when the child exits is rejected with
 *    the end of its stderr; a call that never reached the child because the session had just closed is sent once more
 *    on a fresh session (a call that reached it is never repeated).
 *  - The tool catalog is read once per start (and again when the server's version changed, when it says its list changed,
 *    or when the owner presses Refresh), kept in config/mcp-servers.json and served while the server is stopped. A refresh
 *    that fails keeps the old catalog. A tool whose description or inputs changed is blocked until approved.
 *  - What comes back from a tool is untrusted data: only the isolated, redacted, capped `output` leaves this module for the
 *    connector path. A request the server makes of FRIDAY is always answered (sampling only when the owner allowed it, and
 *    only after the privacy check).
 *  - Stop everything (`stopAll`) cancels the starts in flight, ends every child (the whole tree on Windows) and rejects
 *    what is pending. The children are also tracked by the app lifecycle, so the app quit ends any that are left.
 *
 * Without a host given, a private one is built from the same table and swept by one unref'd timer that runs only while a
 * server is live; once the app gives its own host (`attachHost`), that host's sweep (the governor tick) does the work.
 */
"use strict";

const client = require("./mcp-client.cjs");
const proto = require("./mcp-protocol.cjs");
const index = require("./mcp-tool-index.cjs");
const registryStore = require("./mcp-servers.cjs");

const RECORD_PREFIX = "mcp:";
const SWEEP_EVERY_MS = 15_000;

const coded = (code, message, extra = {}) => Object.assign(new Error(message), { code }, extra);
const fail = (error, extra = {}) => ({
  ok: false,
  error: String(error?.message || error),
  untrusted: true,
  ...extra,
});

function createMcpSessions({
  root = () => null,
  legacy = null,
  credentials = null,
  host = null,
  governor = null,
  tier = "T1",
  battery = () => false,
  clock = Date.now,
  log = () => undefined,
  table = null,
  openStdio = client.openStdio,
  openHttp = client.openHttp,
  fetchImpl = null,
  complete = null,
  setIntervalImpl = setInterval,
  clearIntervalImpl = clearInterval,
  sweepEveryMs = SWEEP_EVERY_MS,
  refreshDebounceMs = 150,
} = {}) {
  const rootNow = () => (typeof root === "function" ? root() : root);
  const creds = credentials || require("./credentials.cjs");
  const live = new Map(); // record id -> { session, info, serverVersion, serverId }
  const starting = new Map(); // record id -> session being opened (for the start time limit and Stop everything)
  const gates = new Map(); // server id -> { active, queue[] }
  const refreshing = new Map(); // server id -> Promise
  const timers = new Map(); // server id -> debounce timer
  const catalogWaiters = new Set();
  let capHost = host;
  let ownTimer = null;
  let external = Boolean(host);

  /* ---------------------------------------------------------------- lookup */

  const serverOf = (id) => registryStore.get(rootNow(), id, { legacy });
  const recordId = (serverId) => `${RECORD_PREFIX}${serverId}`;

  function recordOf(server) {
    const stateful = server.stateful === true || Number(server.idleTtlMs) >= 180_000;
    return {
      id: recordId(server.id),
      kind: "mcp",
      serverId: server.id,
      name: server.name,
      transport: server.transport,
      stateful,
      enabled: server.enabled !== false,
      runnable: true,
      startupTimeoutMs: server.startupTimeoutMs,
    };
  }

  /** The registry the capability host reads: `mcp:<server id>` -> its record. */
  const registry = {
    get(id) {
      const text = String(id || "");
      if (!text.startsWith(RECORD_PREFIX)) return null;
      const server = serverOf(text.slice(RECORD_PREFIX.length));
      return server && server.transport === "stdio" ? recordOf(server) : null;
    },
  };

  /* ---------------------------------------------------------------- driver */

  function launchSpec(server) {
    const cwd = server.cwd || undefined;
    // `command` is one line (the connector's field) or a program with `args`.
    return server.args && server.args.length
      ? { line: server.command, argv: [server.command, ...server.args], cwd }
      : { line: server.command, argv: undefined, cwd };
  }

  function openFor(server, { onExit, onNotification }) {
    const spec = launchSpec(server);
    const env = registryStore.resolveEnv(rootNow(), server, creds);
    return openStdio(spec.line, {
      cwd: spec.cwd,
      argv: spec.argv,
      env,
      timeoutMs: server.callTimeoutMs || registryStore.DEFAULTS.callTimeoutMs,
      detach: true,
      onExit,
      onNotification,
      onServerRequest: client.makeResponder({
        samplingAllowed: server.samplingAllowed === true,
        complete: complete || undefined,
      }),
    });
  }

  const driver = {
    async start(rec, ctx) {
      const server = serverOf(rec.serverId);
      if (!server) throw coded("NOT_FOUND", "That MCP server is not in the list.");
      const session = openFor(server, {
        onExit: (why) => {
          live.delete(rec.id);
          if (typeof ctx.exited === "function") ctx.exited(why);
        },
        onNotification: (msg) => {
          if (msg.method === "notifications/tools/list_changed") scheduleRefresh(server.id);
        },
      });
      starting.set(rec.id, session);
      const stop = () => session.kill();
      if (ctx.signal) {
        if (ctx.signal.aborted) stop();
        else ctx.signal.addEventListener("abort", stop, { once: true });
      }
      try {
        const info = await client.handshake(session, { timeoutMs: server.startupTimeoutMs });
        if (ctx.signal?.aborted) throw coded("CANCELLED", "stopped while it started");
        const handle = {
          session,
          info,
          serverId: server.id,
          serverVersion: String(info?.serverInfo?.version || ""),
          startedAt: clock(),
        };
        live.set(rec.id, handle);
        ensureSweeper();
        // The catalog is read with the session just opened, so a stopped server is shown from disk and a started one is fresh.
        const cached = registryStore.readCatalog(rootNow(), server.id);
        if (index.needsRefresh(cached, handle.serverVersion)) {
          await refreshWith(server, session, info).catch(() => undefined);
        }
        return handle;
      } catch (error) {
        stop();
        throw error;
      } finally {
        starting.delete(rec.id);
        ctx.signal?.removeEventListener?.("abort", stop);
      }
    },
    async stop(rec, handle, why) {
      live.delete(rec.id);
      await handle.session.close({ graceMs: why === "idle" ? 2000 : 0 });
    },
    abort(rec) {
      starting.get(rec.id)?.kill();
    },
  };

  function makeHost() {
    const { createCapabilityHost } = require("./capability-host.cjs");
    return createCapabilityHost({
      registry,
      drivers: { mcp: driver },
      governor,
      clock,
      log,
      table,
      tier,
      battery,
    });
  }

  const hostNow = () => (capHost ||= makeHost());

  /** The app gives its own host (built with `drivers: { mcp: sessions.driver }` and `registry` from here). */
  function attachHost(next) {
    if (ownTimer) {
      clearIntervalImpl(ownTimer);
      ownTimer = null;
    }
    capHost = next;
    external = true;
  }

  function ensureSweeper() {
    if (external || ownTimer || !capHost) return;
    ownTimer = setIntervalImpl(() => {
      void capHost
        .sweep()
        .then(() => {
          if (!live.size && !starting.size && ownTimer) {
            clearIntervalImpl(ownTimer);
            ownTimer = null;
          }
        })
        .catch(() => undefined);
    }, sweepEveryMs);
    if (ownTimer && ownTimer.unref) ownTimer.unref();
  }

  /* -------------------------------------------------------------- catalogs */

  const catalogOf = (serverId) => registryStore.readCatalog(rootNow(), serverId);

  /** Read a server's tools through an open session and keep the result; a failure keeps the old catalog. */
  async function refreshWith(server, session, info) {
    const before = catalogOf(server.id);
    let outcome;
    try {
      const tools = client.namespaceTools(server.id, await client.listTools(session));
      const built = index.buildCatalog({
        serverId: server.id,
        serverName: server.name || info?.serverInfo?.name || "",
        serverVersion: info?.serverInfo?.version || before?.serverVersion || "",
        tools,
        pins: registryStore.readPins(rootNow(), server.id),
        trustReadOnly: server.trustReadOnly === true,
      });
      outcome = { ok: true, catalog: built.catalog, pins: built.pins, changes: built.changes };
    } catch (error) {
      outcome = { ok: false, error: String(error?.message || error) };
    }
    const next = index.mergeRefresh(before, outcome);
    if (next)
      registryStore.writeCatalog(rootNow(), server.id, next, outcome.ok ? outcome.pins : undefined);
    for (const wait of catalogWaiters) wait(server.id);
    return outcome.ok
      ? { ok: true, catalog: next, changes: outcome.changes }
      : { ok: false, error: outcome.error, kept: Boolean(before), catalog: next };
  }

  function scheduleRefresh(serverId) {
    clearTimeout(timers.get(serverId));
    const timer = setTimeout(() => {
      timers.delete(serverId);
      void refreshCatalog(serverId, { quiet: true }).catch(() => undefined);
    }, refreshDebounceMs);
    if (timer.unref) timer.unref();
    timers.set(serverId, timer);
  }

  /**
   * Read the tool list again (the owner's Refresh, a `list_changed`, a new server version). A stopped stdio server is
   * started for it and left to its idle time. A failure keeps the catalog it has. Several callers share one read.
   */
  function refreshCatalog(serverId, { priority = "app" } = {}) {
    const existing = refreshing.get(serverId);
    if (existing) return existing;
    const work = (async () => {
      const server = serverOf(serverId);
      if (!server) return { ok: false, error: "That MCP server is not in the list." };
      if (server.enabled === false) return { ok: false, error: "That MCP server is turned off." };
      if (server.permissions && server.permissions.tools === false)
        return { ok: false, error: "Tools are turned off for this server." };
      const refused = client.refuseRemote(server.url, server.ownerApprovedRemote);
      if (server.transport === "http" && refused) return { ok: false, error: refused };
      if (server.transport === "http") return refreshHttp(server);
      let lease;
      try {
        lease = await hostNow().ensure(recordId(server.id), { reason: "catalog", priority });
      } catch (error) {
        return keepOld(server.id, error);
      }
      try {
        const handle = live.get(recordId(server.id));
        if (!handle) return { ok: false, error: "The server closed before its tools were read." };
        return await refreshWith(server, handle.session, handle.info);
      } finally {
        lease.release();
      }
    })().finally(() => refreshing.delete(serverId));
    refreshing.set(serverId, work);
    return work;
  }

  async function refreshHttp(server) {
    const session = openHttp(
      server.url,
      registryStore.resolveBearer(rootNow(), server, creds),
      fetchImpl || undefined,
    );
    try {
      const info = await client.handshake(session, { timeoutMs: server.startupTimeoutMs });
      return await refreshWith(server, session, info);
    } catch (error) {
      return keepOld(server.id, error);
    } finally {
      await session.close();
    }
  }

  /** A read that could not happen: the old catalog stays, marked stale with the reason. */
  function keepOld(serverId, error) {
    const before = catalogOf(serverId);
    const next = index.mergeRefresh(before, { ok: false, error: String(error?.message || error) });
    if (next) registryStore.writeCatalog(rootNow(), serverId, next);
    return fail(error, { kept: Boolean(before), catalog: next });
  }

  /** Keep what a one-shot check of a server just read (the connector's Connect or Verify) as that server's catalog. */
  function seedCatalog(serverId, { serverName, serverVersion, tools, trustReadOnly = false }) {
    const built = index.buildCatalog({
      serverId,
      serverName,
      serverVersion,
      tools: tools || [],
      pins: registryStore.readPins(rootNow(), serverId),
      trustReadOnly,
    });
    registryStore.writeCatalog(rootNow(), serverId, built.catalog, built.pins);
    return { catalog: built.catalog, changes: built.changes };
  }

  /** The owner approved the new text of a tool: it can be called again. */
  function approveTool(serverId, toolName) {
    const catalog = catalogOf(serverId);
    const row = catalog?.tools.find((t) => t.name === toolName || t.rawName === toolName);
    if (!row) return { ok: false, error: "Unknown tool." };
    const pins = index.approvePin(registryStore.readPins(rootNow(), serverId), {
      name: row.name,
      description: row.description,
      inputSchema: row.inputSchema,
      title: row.title,
      annotations: row.annotations,
      outputSchema: row.outputSchema,
    });
    row.blocked = false;
    row.blockedReason = "";
    delete row.warnings;
    registryStore.writeCatalog(rootNow(), serverId, catalog, pins);
    return { ok: true, catalog };
  }

  /* --------------------------------------------------------------- calling */

  function acquireGate(server) {
    let gate = gates.get(server.id);
    if (!gate) gates.set(server.id, (gate = { active: 0, queue: [] }));
    const cap = server.maxConcurrent || registryStore.DEFAULTS.maxConcurrent;
    if (gate.active < cap) {
      gate.active += 1;
      return Promise.resolve(() => releaseGate(gate));
    }
    return new Promise((resolve) => {
      gate.queue.push(() => {
        gate.active += 1;
        resolve(() => releaseGate(gate));
      });
    });
  }
  function releaseGate(gate) {
    gate.active -= 1;
    const next = gate.queue.shift();
    if (next) next();
  }

  function check(server, rawName) {
    if (!server) return "That MCP server is not in the list.";
    if (server.enabled === false) return "The owner has not allowed this server.";
    if (server.permissions && server.permissions.tools === false)
      return "Tools are turned off for this server.";
    const refused =
      server.transport === "http"
        ? client.refuseRemote(server.url, server.ownerApprovedRemote)
        : null;
    if (refused) return refused;
    const catalog = catalogOf(server.id);
    const row = catalog?.tools.find((t) => t.rawName === rawName || t.name === rawName);
    const allow = Array.isArray(server.allow) ? server.allow.map(String) : null;
    if (allow && !allow.includes(String(rawName)) && !allow.includes(`${server.id}__${rawName}`))
      return "That tool is not on this server's allow list.";
    if (!row) return "That tool is not in this server's list. Refresh the list first.";
    if (row.blocked)
      return `${row.rawName} changed since you approved it. Review it in Connectors, then approve it.`;
    return null;
  }

  /** The readable lines of a result: text parts only, redacted and capped; other parts are named, never dumped. */
  function linesOf(result) {
    const parts = Array.isArray(result?.content) ? result.content : [];
    const rows = parts
      .map((part) =>
        part?.type === "text"
          ? String(part.text ?? "")
          : part?.type
            ? `[${String(part.type)}]`
            : "",
      )
      .filter(Boolean);
    const joined = proto.capText(rows.join("\n")).text;
    return joined ? joined.split("\n") : [];
  }

  /** The `outputSchema` a server declared for one of its tools, from the catalog on disk (null when it declared none). */
  function outputSchemaOf(serverId, rawName) {
    try {
      const row = registryStore
        .readCatalog(rootNow(), serverId)
        ?.tools?.find((tool) => tool.rawName === rawName);
      return row?.outputSchema || null;
    } catch {
      return null;
    }
  }

  function finish(result, outputSchema = null) {
    const output = client.isolateToolOutput(result);
    const lines = linesOf(result);
    if (result?.resultType === "input_required") {
      return { ok: true, inputRequired: true, untrusted: true, output, lines };
    }
    // A result that does not match what the server promised is still data, but it is marked so the caller can say so.
    const checked = client.checkOutput(outputSchema, result);
    return {
      ok: true,
      untrusted: true,
      output,
      lines,
      isError: result?.isError === true,
      ...(checked.ok ? {} : { schemaMismatch: checked.reason }),
    };
  }

  async function callHttp(server, rawName, args, callTimeoutMs) {
    const session = openHttp(
      server.url,
      registryStore.resolveBearer(rootNow(), server, creds),
      fetchImpl || undefined,
    );
    try {
      await client.handshake(session, { timeoutMs: server.startupTimeoutMs });
      return finish(
        await client.callTool(session, rawName, args, { timeoutMs: callTimeoutMs }),
        outputSchemaOf(server.id, rawName),
      );
    } catch (error) {
      return fail(error);
    } finally {
      await session.close();
    }
  }

  /**
   * Call one tool. Starts the server if it is stopped, shares it with other callers, and gives the lease back at the end
   * (the idle time starts then). Returns only isolated output: `{ ok, output: { untrusted, instruction: false, text } }`.
   */
  async function callTool(serverId, toolName, args, { priority = "chat", signal = null } = {}) {
    const server = serverOf(serverId);
    const rawName = String(toolName || "").startsWith(`${serverId}__`)
      ? String(toolName).slice(serverId.length + 2)
      : String(toolName || "");
    // A tool the catalog does not know (never read, or the server gained tools) makes one fresh read of the list first.
    const known = () =>
      catalogOf(serverId)?.tools.some((t) => t.rawName === rawName || t.name === rawName);
    const listed = Array.isArray(server?.allow)
      ? server.allow.map(String).some((n) => n === rawName || n === `${server.id}__${rawName}`)
      : true;
    if (server && server.enabled !== false && listed && !known()) {
      const read = await refreshCatalog(server.id, { priority }).catch((error) => fail(error));
      if (!read.ok && !catalogOf(server.id))
        return fail(read.error || "The server could not be reached.");
    }
    const problem = check(server, rawName);
    if (problem) return { ok: false, error: problem, untrusted: true };
    const callTimeoutMs = server.callTimeoutMs || registryStore.DEFAULTS.callTimeoutMs;
    if (server.transport === "http") return callHttp(server, rawName, args, callTimeoutMs);
    const release = await acquireGate(server);
    try {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        let lease;
        try {
          lease = await hostNow().ensure(recordId(server.id), {
            reason: `tool:${rawName}`,
            priority,
            signal,
          });
        } catch (error) {
          return fail(error, { code: error?.code });
        }
        try {
          const handle = live.get(recordId(server.id));
          if (!handle)
            throw coded("MCP_CLOSED", "The server closed before the call.", { sent: false });
          const result = await client.callTool(handle.session, rawName, args, {
            timeoutMs: callTimeoutMs,
          });
          hostNow().touch(recordId(server.id));
          return finish(result, outputSchemaOf(server.id, rawName));
        } catch (error) {
          if (error?.code === "MCP_CLOSED" && error.sent === false && attempt === 0) continue;
          return fail(error, { code: error?.code });
        } finally {
          lease.release();
        }
      }
      return fail("The server could not be reached.");
    } finally {
      release();
    }
  }

  /**
   * One piece of work with a server that is no tool call (its prompts, its resources): the server is started when it is
   * stopped and goes back to its idle time after. `work({ session, server, info })`.
   */
  async function withSession(serverId, work) {
    const server = serverOf(serverId);
    if (!server) return fail("That MCP server is not in the list.");
    if (server.enabled === false) return fail("That MCP server is turned off.");
    if (server.transport === "http") {
      const refused = client.refuseRemote(server.url, server.ownerApprovedRemote);
      if (refused) return fail(refused);
      const session = openHttp(
        server.url,
        registryStore.resolveBearer(rootNow(), server, creds),
        fetchImpl || undefined,
      );
      try {
        const info = await client.handshake(session, { timeoutMs: server.startupTimeoutMs });
        return await work({ session, server, info });
      } catch (error) {
        return fail(error);
      } finally {
        await session.close();
      }
    }
    let lease;
    try {
      lease = await hostNow().ensure(recordId(server.id), { reason: "extras", priority: "app" });
    } catch (error) {
      return fail(error, { code: error?.code });
    }
    try {
      const handle = live.get(recordId(server.id));
      if (!handle) return fail("The server closed before it was read.");
      return await work({ session: handle.session, server, info: handle.info });
    } catch (error) {
      return fail(error);
    } finally {
      lease.release();
    }
  }

  /* ------------------------------------------------------- tool exposure */

  /** What the model sees of the owner's servers for this request (see mcp-tool-index `exposure`). Never starts a server. */
  function exposeTools({ query = "", topK = 8, contextTokens = 8192 } = {}) {
    const servers = registryStore.list(rootNow(), { legacy }).filter((s) => s.enabled !== false);
    // A tool the owner switched off is not shown either.
    const catalogs = servers.flatMap((server) => {
      const catalog = catalogOf(server.id);
      if (!catalog) return [];
      if (!Array.isArray(server.allow)) return [catalog];
      const allow = new Set(server.allow.map(String));
      const tools = catalog.tools.filter((t) => allow.has(t.rawName) || allow.has(t.name));
      return [{ ...catalog, tools }];
    });
    return index.exposure({ servers, catalogs, query, topK, contextTokens });
  }

  /* --------------------------------------------------------------- control */

  function stopServer(serverId, why = "owner") {
    return hostNow().forget(recordId(serverId), why);
  }

  async function stopAll(why = "stop-everything") {
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
    for (const session of [...starting.values()]) session.kill();
    const count = capHost ? await capHost.stopAll(why) : 0;
    for (const handle of [...live.values()]) handle.session.kill();
    live.clear();
    if (ownTimer) {
      clearIntervalImpl(ownTimer);
      ownTimer = null;
    }
    return count;
  }

  function status() {
    const base = capHost ? capHost.status() : { ok: true, live: [], byKind: {}, caps: {} };
    return {
      ...base,
      servers: registryStore.list(rootNow(), { legacy }).length,
      running: [...live.values()].map((h) => ({
        serverId: h.serverId,
        pid: h.session.pid,
        version: h.serverVersion,
      })),
    };
  }

  return {
    driver,
    registry,
    attachHost,
    get host() {
      return capHost;
    },
    ensureHost: hostNow,
    sweep: (...args) => (capHost ? capHost.sweep(...args) : Promise.resolve([])),
    callTool,
    withSession,
    refreshCatalog,
    seedCatalog,
    catalogOf,
    approveTool,
    exposeTools,
    stopServer,
    stopAll,
    status,
    onCatalog(cb) {
      catalogWaiters.add(cb);
      return () => catalogWaiters.delete(cb);
    },
    retry: (serverId) => hostNow().retry(recordId(serverId)),
    recordId,
  };
}

module.exports = { createMcpSessions, RECORD_PREFIX };
