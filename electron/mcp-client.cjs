/**
 * FRIDAY · MCP client.
 *
 * Uses electron/mcp-protocol.cjs, the same layer as the server. Connector
 * actions stay on this module. A public URL is refused unless the owner
 * turned remote access on for that https server. Tool text stays data.
 */
const { spawn } = require("node:child_process");
const { fetchCompat } = require("./net-fetch.cjs");
const proto = require("./mcp-protocol.cjs");
const { stopChild } = require("./app-lifecycle.cjs");
const privacy = require("./privacy-firewall.cjs");

const PROTOCOL = proto.CURRENT_VERSION;
const pins = new Map();
/** Where pins live. In memory by default; the connector layer installs a store that writes them to disk. */
let pinStore = null;

function setPinStore(store) {
  pinStore =
    store && typeof store.get === "function" && typeof store.set === "function" ? store : null;
}

function coded(code, message, extra = {}) {
  return Object.assign(new Error(message), { code }, extra);
}

/**
 * How a server's command is started. On Windows `npx`, `npm` and every other `.cmd` file is a batch file, which cannot be
 * started as a program: it runs through cmd.exe, with every word quoted.
 */
function launchPlan(parts, platform = process.platform) {
  const winSpawn = require("./load-win-spawn.cjs").loadWinSpawn(__dirname);
  if (!winSpawn.batchLauncher(parts[0], platform)) return { file: parts[0], args: parts.slice(1) };
  return winSpawn.windowsCmdInvocation(parts[0], parts.slice(1));
}

/**
 * The only environment a server child gets: what a program needs to start and find its way, the proxy and locale
 * settings, and what the owner declared for that server. FRIDAY's own variables and every other secret stay out.
 */
const ENV_ALLOW = new Set([
  "PATH",
  "PATHEXT",
  "SYSTEMROOT",
  "SYSTEMDRIVE",
  "WINDIR",
  "COMSPEC",
  "TEMP",
  "TMP",
  "TMPDIR",
  "HOME",
  "USERPROFILE",
  "HOMEDRIVE",
  "HOMEPATH",
  "APPDATA",
  "LOCALAPPDATA",
  "PROGRAMDATA",
  "PROGRAMFILES",
  "PROGRAMFILES(X86)",
  "PROGRAMW6432",
  "COMMONPROGRAMFILES",
  "USERNAME",
  "USER",
  "LOGNAME",
  "SHELL",
  "LANG",
  "LANGUAGE",
  "TZ",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "ALL_PROXY",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "NODE_EXTRA_CA_CERTS",
  "REQUESTS_CA_BUNDLE",
]);

function childEnv(declared = {}, base = process.env) {
  const out = {};
  for (const [key, value] of Object.entries(base || {})) {
    const upper = key.toUpperCase();
    if (value === undefined) continue;
    if (ENV_ALLOW.has(upper) || upper.startsWith("LC_")) out[key] = String(value);
  }
  out.NO_COLOR = "1";
  for (const [key, value] of Object.entries(declared || {})) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    out[key] = String(value ?? "");
  }
  return out;
}

function parseCommand(line) {
  const raw = String(line || "").trim();
  if (!raw) return null;
  const parts = [];
  let cur = "";
  let quote = "";
  for (const ch of raw) {
    if (quote) {
      if (ch === quote) quote = "";
      else cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (cur) parts.push(cur);
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (cur) parts.push(cur);
  return parts.length ? parts : null;
}

function rpcError(payload) {
  if (!payload || typeof payload !== "object") return "MCP server returned an empty response.";
  if (payload.error) {
    const err = payload.error;
    return String(err.message || err.code || "MCP error");
  }
  return null;
}

function rememberPins(key, tools) {
  const previous = pinStore ? pinStore.get(key) : pins.get(key);
  const next = proto.pinTools(tools, previous);
  if (pinStore) pinStore.set(key, next.pins);
  else pins.set(key, next.pins);
  return next.changes;
}

function namespaceTools(serverId, tools) {
  const prefix = String(serverId || "").trim();
  if (!prefix) return tools;
  return tools.map((tool) => ({
    ...tool,
    rawName: tool.name,
    name: `${prefix}__${tool.name}`,
  }));
}

/* ------------------------------------------------------------------ stdio */

const CLOSE_GRACE_MS = 2000;
const MAX_FRAME_BUFFER = 8 * 1024 * 1024;
/** Progress keeps a call alive, but not for ever: a server that only reports progress ends here. */
const MAX_CALL_MS = 60 * 60_000;

/**
 * Open a stdio server. `commandLine` is one line (quotes allowed) or, with `argv`, only the program. The child gets an
 * allow-listed environment (plus the declared `env`), is tracked by the app lifecycle so Stop everything and app quit
 * end it (the whole tree on Windows), and every pending request is rejected the moment it exits. A request that arrives
 * from the server is always answered (`onServerRequest`, default: refuse what FRIDAY does not do).
 */
function openStdio(
  commandLine,
  {
    cwd,
    timeoutMs = 60_000,
    env,
    argv,
    onServerRequest,
    onNotification,
    onExit,
    track = true,
    detach = false,
    spawnImpl = spawn,
    maxCallMs = MAX_CALL_MS,
    platform = process.platform,
  } = {},
) {
  const parts = Array.isArray(argv) && argv.length ? argv.map(String) : parseCommand(commandLine);
  if (!parts) throw new Error("Give a launch command for the MCP server.");
  const plan = launchPlan(parts, platform);
  const child = spawnImpl(plan.file, plan.args, {
    ...(plan.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
    cwd: cwd || process.cwd(),
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
    env: childEnv(env),
  });
  if (track) {
    try {
      require("./app-lifecycle.cjs").trackOwned("mcp", child, parts.join(" "));
    } catch {
      /* tracking is a safety net; a server still runs without it */
    }
  }
  if (detach) {
    // A warm session never keeps the app alive on its own; the pid registry and Stop everything end it.
    try {
      child.unref?.();
      child.stdin?.unref?.();
      child.stdout?.unref?.();
      child.stderr?.unref?.();
    } catch {
      /* a test double has no handles to release */
    }
  }
  let buf = "";
  const pending = new Map();
  let seq = 0;
  let stderr = "";
  let exited = false;
  let closing = false;
  let exitInfo = null;
  const progress = [];
  const inputs = [];
  const responder = onServerRequest || ((msg, reply) => answerServer(msg, reply, false, undefined));

  child.stderr?.on("data", (chunk) => {
    stderr = (stderr + String(chunk)).slice(-2000);
  });
  // A server that exits mid-write must not take FRIDAY down with its EPIPE.
  child.stdin?.on("error", () => {});

  const tail = () => (stderr ? ` ${stderr.slice(-200).trim()}` : "");
  const failAll = (error) => {
    for (const [id, entry] of [...pending]) {
      pending.delete(id);
      clearTimeout(entry.timer);
      entry.reject(error);
    }
  };
  const arm = (id, entry) => {
    clearTimeout(entry.timer);
    const left = Math.max(0, entry.startedAt + Math.max(maxCallMs, entry.timeoutMs) - Date.now());
    entry.timer = setTimeout(
      () => {
        if (pending.get(id) !== entry) return;
        pending.delete(id);
        try {
          notify("notifications/cancelled", { requestId: id });
        } catch {
          /* the server is already gone */
        }
        entry.reject(coded("MCP_TIMEOUT", `MCP ${entry.method} timed out.${tail()}`));
      },
      Math.min(entry.timeoutMs, left),
    );
    if (entry.timer.unref) entry.timer.unref();
  };

  function respond(id, result, error) {
    const payload = error
      ? proto.jsonRpcError(id, error.code || proto.ERROR.INTERNAL, error.message)
      : proto.jsonRpcResult(id, result);
    try {
      if (!exited) child.stdin.write(proto.encodeLine(payload));
    } catch {
      /* the server is gone */
    }
  }

  const consume = (chunk) => {
    buf += String(chunk);
    if (buf.length > MAX_FRAME_BUFFER) {
      buf = "";
      failAll(coded("MCP_PROTOCOL", "MCP server sent a frame that was too large."));
      kill();
      return;
    }
    const split = proto.splitFrames(buf);
    buf = split.rest;
    for (const raw of split.messages) {
      let msg;
      try {
        msg = JSON.parse(raw);
      } catch {
        continue;
      }
      if (msg?.method === "notifications/progress") {
        progress.push(msg.params || {});
        if (progress.length > 200) progress.splice(0, progress.length - 200);
        // Progress means the call is alive: its idle time starts again.
        for (const [id, entry] of pending) arm(id, entry);
        continue;
      }
      if (msg && msg.method && msg.id != null && !pending.has(msg.id)) {
        try {
          responder(msg, respond);
        } catch {
          respond(msg.id, null, {
            code: proto.ERROR.INTERNAL,
            message: "FRIDAY could not answer.",
          });
        }
        continue;
      }
      if (msg && msg.method && msg.id == null) {
        if (typeof onNotification === "function") {
          try {
            onNotification(msg);
          } catch {
            /* a listener never stops the stream */
          }
        }
        continue;
      }
      if (msg && msg.id != null && pending.has(msg.id)) {
        const entry = pending.get(msg.id);
        pending.delete(msg.id);
        clearTimeout(entry.timer);
        const err = rpcError(msg);
        if (err) entry.reject(coded("MCP_RPC", err, { rpc: msg.error }));
        else entry.resolve(msg.result);
      }
    }
  };
  child.stdout?.on("data", consume);

  const closed = new Promise((resolve) => {
    const done = (code, why) => {
      if (exited) return;
      exited = true;
      exitInfo = { code, why };
      const reason = closing ? "closed" : why || `exited with code ${code}`;
      failAll(
        coded("MCP_CLOSED", `MCP server ${closing ? "was closed" : reason}.${tail()}`, {
          sent: true,
        }),
      );
      if (!closing && typeof onExit === "function") {
        try {
          onExit(`${reason}${tail()}`.slice(0, 300));
        } catch {
          /* a listener never stops the close */
        }
      }
      resolve(code);
    };
    child.on("close", (code) => done(code));
    child.on("error", (error) => done(null, `could not run: ${error?.message || error}`));
  });

  function request(method, params, options = {}) {
    const id = ++seq;
    return new Promise((resolve, reject) => {
      if (exited || !child.stdin || child.stdin.destroyed || closing) {
        reject(coded("MCP_CLOSED", `MCP server is not running.${tail()}`, { sent: false }));
        return;
      }
      const entry = {
        method,
        resolve,
        reject,
        timer: null,
        startedAt: Date.now(),
        timeoutMs: Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : timeoutMs,
      };
      pending.set(id, entry);
      arm(id, entry);
      try {
        child.stdin.write(proto.encodeLine({ jsonrpc: "2.0", id, method, params: params || {} }));
      } catch (error) {
        pending.delete(id);
        clearTimeout(entry.timer);
        reject(coded("MCP_CLOSED", String(error?.message || error), { sent: false }));
      }
    });
  }

  function notify(method, params) {
    if (exited) return;
    try {
      child.stdin.write(proto.encodeLine({ jsonrpc: "2.0", method, params: params || {} }));
    } catch {
      /* the server is gone */
    }
  }

  function cancel(requestId) {
    notify("notifications/cancelled", { requestId });
  }

  /** End the child now (the whole tree on Windows). */
  function kill() {
    closing = true;
    try {
      child.stdin.end();
    } catch {
      /* already gone */
    }
    try {
      if (!exited) stopChild(child, "SIGTERM");
    } catch {
      /* already gone */
    }
    return closed;
  }

  /** Ask the server to leave by closing its input, and end it after a short grace. */
  function close({ graceMs = 0 } = {}) {
    if (graceMs <= 0) return kill();
    closing = true;
    try {
      child.stdin.end();
    } catch {
      /* already gone */
    }
    if (exited) return closed;
    const timer = setTimeout(() => {
      try {
        if (!exited) stopChild(child, "SIGTERM");
      } catch {
        /* already gone */
      }
    }, graceMs);
    if (timer.unref) timer.unref();
    return closed.then((code) => {
      clearTimeout(timer);
      return code;
    });
  }

  return {
    request,
    notify,
    cancel,
    close,
    kill,
    closed,
    progress,
    inputs,
    protocol: PROTOCOL,
    pid: child.pid,
    get exited() {
      return exited;
    },
    get exitInfo() {
      return exitInfo;
    },
    stderrTail: () => stderr,
  };
}

/* ------------------------------------------------------------------- http */

/**
 * Where a server's redirect may lead: another path of the same address (many answer /mcp with /mcp/). Anywhere else the
 * token and the owner's words would follow it, or a server on the internet could reach a service on this PC.
 */
function nextAddress(from, location) {
  let next = null;
  try {
    next = new URL(String(location || ""), from);
  } catch {
    /* no usable address */
  }
  if (!next || next.origin !== new URL(from).origin)
    throw coded(
      "MCP_PROTOCOL",
      `The MCP server moved${next ? ` to ${next.origin}` : ""}. Set the new address in Connectors.`,
    );
  return next.toString();
}

/** The body of an answer, up to the size a local server's frame may have; a longer one is refused, not held. */
async function bodyText(res) {
  if (typeof res.body?.getReader !== "function") return res.text().catch(() => "");
  const reader = res.body.getReader();
  const parts = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_FRAME_BUFFER) {
        void reader.cancel().catch(() => undefined);
        throw coded("MCP_PROTOCOL", "MCP server sent an answer that was too large.");
      }
      parts.push(Buffer.from(value));
    }
  } catch (error) {
    if (error?.code === "MCP_PROTOCOL") throw error;
    /* the connection ended: what came so far is read, as before */
  }
  return Buffer.concat(parts).toString("utf8");
}

async function httpRpc(url, bearer, payload, fetchImpl, extraHeaders) {
  const headers = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "mcp-protocol-version": proto.CURRENT_VERSION,
    "mcp-method": String(payload?.method || ""),
    ...(extraHeaders || {}),
  };
  if (payload?.method === "tools/call") headers["mcp-name"] = String(payload?.params?.name || "");
  if (bearer) headers.Authorization = `Bearer ${bearer}`;
  const init = { method: "POST", headers, body: JSON.stringify(payload), redirect: "manual" };
  let res = await fetchImpl(url, init);
  let at = url;
  for (let hop = 0; [307, 308].includes(res.status) && hop < 5; hop += 1) {
    at = nextAddress(at, res.headers?.get?.("location"));
    res = await fetchImpl(at, init);
  }
  const raw = await bodyText(res);
  if (!res.ok) throw new Error(`MCP HTTP ${res.status}${raw ? ` — ${raw.slice(0, 160)}` : ""}`);
  const type = String(res.headers?.get?.("content-type") || "");
  if (type.includes("text/event-stream")) {
    const events = proto.parseSse(raw);
    const match =
      events.find((event) => event && event.id === payload.id) ||
      events.find((event) => event && event.result);
    if (!match) throw new Error("MCP SSE response had no JSON payload.");
    return match;
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error("MCP HTTP response was not JSON.");
  }
}

function openHttp(url, bearer, fetchImpl = fetchCompat, timeoutMs = 20_000) {
  let seq = 0;
  const progress = [];
  const inputs = [];
  async function request(method, params, options = {}) {
    const id = ++seq;
    const payload = { jsonrpc: "2.0", id, method, params: params || {} };
    const limit = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : timeoutMs;
    let timer = null;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(coded("MCP_TIMEOUT", `MCP ${method} timed out.`)), limit);
      if (timer.unref) timer.unref();
    });
    try {
      const msg = await Promise.race([httpRpc(url, bearer, payload, fetchImpl), timeout]);
      const err = rpcError(msg);
      if (err) throw coded("MCP_RPC", err, { rpc: msg.error });
      return msg.result;
    } finally {
      clearTimeout(timer);
    }
  }
  async function notify(method, params) {
    await httpRpc(url, bearer, { jsonrpc: "2.0", method, params: params || {} }, fetchImpl).catch(
      () => {},
    );
  }
  return {
    request,
    notify,
    cancel: () => {},
    close: () => Promise.resolve(),
    kill: () => Promise.resolve(),
    progress,
    inputs,
    protocol: PROTOCOL,
  };
}

/* ---------------------------------------------------------------- session */

async function handshake(session, { timeoutMs } = {}) {
  const opts = timeoutMs ? { timeoutMs } : undefined;
  try {
    const init = await session.request(
      "initialize",
      {
        protocolVersion: proto.CURRENT_VERSION,
        capabilities: { tools: { listChanged: true }, resources: {}, prompts: {}, elicitation: {} },
        clientInfo: proto.clientInfo(),
      },
      opts,
    );
    session.notify("notifications/initialized", {});
    session.protocol = proto.negotiate(init?.protocolVersion) || proto.LEGACY_VERSION;
    return init || {};
  } catch (error) {
    if (!/method not found|-32601/i.test(String(error?.message || error))) throw error;
    const discovered = await session.request(
      "server/discover",
      { _meta: proto.requestMeta(proto.CURRENT_VERSION, { tools: {}, elicitation: {} }) },
      opts,
    );
    session.protocol = proto.CURRENT_VERSION;
    const info = discovered?._meta?.[proto.META_SERVER_INFO] || {
      name: "MCP server",
      version: "0",
    };
    return {
      protocolVersion: (discovered?.supportedVersions || [proto.CURRENT_VERSION])[0],
      capabilities: discovered?.capabilities || {},
      serverInfo: info,
    };
  }
}

function mapTools(result) {
  const tools = Array.isArray(result?.tools) ? result.tools : [];
  return tools
    .map((tool) => ({
      name: String(tool?.name || "").trim(),
      title: String(tool?.title || ""),
      description: String(tool?.description || ""),
      inputSchema:
        tool?.inputSchema && typeof tool.inputSchema === "object" ? tool.inputSchema : null,
      annotations:
        tool?.annotations && typeof tool.annotations === "object" ? tool.annotations : null,
      outputSchema:
        tool?.outputSchema && typeof tool.outputSchema === "object" ? tool.outputSchema : null,
    }))
    .filter((tool) => tool.name);
}

const JSON_TYPES = {
  string: (v) => typeof v === "string",
  number: (v) => typeof v === "number" && Number.isFinite(v),
  integer: (v) => Number.isInteger(v),
  boolean: (v) => typeof v === "boolean",
  object: (v) => v !== null && typeof v === "object" && !Array.isArray(v),
  array: (v) => Array.isArray(v),
  null: (v) => v === null,
};

/**
 * A small, bounded check of a server's `structuredContent` against the `outputSchema` it declared: type, required keys,
 * nested properties and array items, to a depth of 6. A schema keyword it does not know is not enforced (never a
 * reason to drop output the server did not promise), and a mismatch only marks the result; it never loosens approval.
 */
function validateAgainstSchema(schema, value, depth = 0) {
  if (!schema || typeof schema !== "object" || depth > 6) return null;
  const types = Array.isArray(schema.type) ? schema.type : schema.type ? [schema.type] : [];
  if (types.length && !types.some((t) => JSON_TYPES[t]?.(value) ?? true)) {
    return `expected ${types.join(" or ")}`;
  }
  if (JSON_TYPES.object(value)) {
    for (const key of Array.isArray(schema.required) ? schema.required : []) {
      if (!(key in value)) return `missing "${String(key).slice(0, 40)}"`;
    }
    const props =
      schema.properties && typeof schema.properties === "object" ? schema.properties : {};
    for (const [key, sub] of Object.entries(props)) {
      if (key in value) {
        const why = validateAgainstSchema(sub, value[key], depth + 1);
        if (why) return `${String(key).slice(0, 40)}: ${why}`;
      }
    }
  }
  if (Array.isArray(value) && schema.items && typeof schema.items === "object") {
    for (const item of value.slice(0, 50)) {
      const why = validateAgainstSchema(schema.items, item, depth + 1);
      if (why) return `item: ${why}`;
    }
  }
  return null;
}

/** `{ ok, reason }`: does a tool result's structuredContent match the declared outputSchema? No schema means ok. */
function checkOutput(outputSchema, result) {
  if (!outputSchema || result?.isError === true) return { ok: true, reason: "" };
  if (result?.structuredContent === undefined) return { ok: true, reason: "" };
  const reason = validateAgainstSchema(outputSchema, result.structuredContent);
  return reason ? { ok: false, reason } : { ok: true, reason: "" };
}

async function listTools(session) {
  const all = [];
  let cursor = "";
  let pages = 0;
  do {
    pages += 1;
    if (pages > 50) break;
    const result = await session.request("tools/list", cursor ? { cursor } : {});
    all.push(...mapTools(result));
    cursor = result?.nextCursor ? String(result.nextCursor) : "";
  } while (cursor);
  return all;
}

async function listResources(session) {
  const all = [];
  let cursor = "";
  let pages = 0;
  do {
    pages += 1;
    if (pages > 50) break;
    const result = await session.request("resources/list", cursor ? { cursor } : {});
    const rows = Array.isArray(result?.resources) ? result.resources : [];
    all.push(...rows);
    cursor = result?.nextCursor ? String(result.nextCursor) : "";
  } while (cursor);
  return all;
}

async function readResource(session, uri) {
  return session.request("resources/read", { uri });
}

async function listPrompts(session) {
  const result = await session.request("prompts/list", {});
  return Array.isArray(result?.prompts) ? result.prompts : [];
}

async function getPrompt(session, name, args) {
  return session.request("prompts/get", { name, arguments: args || {} });
}

async function callTool(session, name, args, options) {
  const result = await session.request(
    "tools/call",
    { name, arguments: args && typeof args === "object" ? args : {} },
    options,
  );
  if (result?.resultType === "input_required") {
    session.inputs?.push(result);
  }
  return result;
}

function isLoopbackUrl(value) {
  return proto.isLoopbackUrl(value);
}

function refuseRemote(url, ownerApprovedRemote = false) {
  if (!url) return null;
  if (isLoopbackUrl(url)) return null;
  if (ownerApprovedRemote && /^https:\/\//i.test(String(url))) return null;
  return "A local server must stay on this machine.";
}

function isolateToolOutput(result) {
  return proto.isolateToolOutput(result);
}

const OPENAPI_RISK = {
  get: "read",
  head: "read",
  post: "exec",
  put: "exec",
  patch: "exec",
  delete: "exec",
};

function importOpenApi(spec) {
  const servers = Array.isArray(spec?.servers) ? spec.servers : [];
  const serverUrl = String(servers[0]?.url || "");
  if (!isLoopbackUrl(serverUrl)) {
    return { ok: false, reason: "OpenAPI import stays on this machine.", tools: [] };
  }
  const tools = [];
  const paths = spec?.paths && typeof spec.paths === "object" ? spec.paths : {};
  for (const [route, item] of Object.entries(paths)) {
    if (!item || typeof item !== "object") continue;
    for (const method of Object.keys(item)) {
      const risk = OPENAPI_RISK[method.toLowerCase()];
      if (!risk) continue;
      const op = item[method] || {};
      const raw = String(op.operationId || `${method}_${route}`);
      tools.push({
        name: raw.replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 80),
        description: String(op.summary || route),
        risk,
        method: method.toUpperCase(),
        path: route,
      });
    }
  }
  return { ok: true, tools };
}

function allowed(config, kind) {
  const permissions = config.permissions;
  if (!permissions) return true;
  return permissions[kind] !== false;
}

async function listFromConfig({
  command,
  url,
  bearer,
  cwd,
  fetchImpl,
  ownerAllowed = true,
  ownerApprovedRemote = false,
  serverId,
  permissions,
}) {
  if (!ownerAllowed) return { ok: false, error: "The owner has not allowed this server." };
  if (permissions && permissions.tools === false) {
    return { ok: false, error: "Tools are turned off for this server." };
  }
  const remote = refuseRemote(url, ownerApprovedRemote);
  if (remote) return { ok: false, error: remote };
  const key = url || command || "";
  if (url) {
    const session = openHttp(String(url).trim(), bearer || "", fetchImpl || fetchCompat);
    try {
      const info = await handshake(session);
      const tools = namespaceTools(serverId, await listTools(session));
      const changes = rememberPins(key, tools);
      return {
        ok: true,
        serverName: info?.serverInfo?.name || "MCP server",
        tools,
        changes,
        protocol: session.protocol,
      };
    } catch (error) {
      return { ok: false, error: String(error?.message || error) };
    } finally {
      session.close();
    }
  }
  if (command) {
    let session;
    try {
      session = openStdio(command, { cwd });
      const info = await handshake(session);
      const tools = namespaceTools(serverId, await listTools(session));
      session.close();
      const changes = rememberPins(key, tools);
      return {
        ok: true,
        serverName: info?.serverInfo?.name || "MCP server",
        tools,
        changes,
        protocol: session.protocol,
      };
    } catch (error) {
      try {
        session?.close();
      } catch {
        /* ignore */
      }
      return { ok: false, error: String(error?.message || error) };
    }
  }
  return { ok: false, error: "Give an MCP server URL or a launch command." };
}

async function callFromConfig(config, name, args) {
  const {
    command,
    url,
    bearer,
    cwd,
    fetchImpl,
    allow,
    ownerAllowed = true,
    ownerApprovedRemote = false,
    samplingAllowed = false,
  } = config;
  if (!ownerAllowed)
    return { ok: false, error: "The owner has not allowed this server.", untrusted: true };
  if (!allowed(config, "tools"))
    return { ok: false, error: "Tools are turned off for this server.", untrusted: true };
  const remote = refuseRemote(url, ownerApprovedRemote);
  if (remote) return { ok: false, error: remote, untrusted: true };
  const rawName = String(name || "").includes("__")
    ? String(name).slice(String(name).indexOf("__") + 2)
    : name;
  if (
    Array.isArray(allow) &&
    !allow.map((item) => String(item)).includes(String(rawName)) &&
    !allow.map(String).includes(String(name))
  ) {
    return { ok: false, error: "That tool is not on this server's allow list.", untrusted: true };
  }
  const finish = (result) => {
    if (result?.resultType === "input_required") {
      return {
        ok: true,
        inputRequired: true,
        result,
        untrusted: true,
        output: isolateToolOutput(result),
      };
    }
    return { ok: true, result, untrusted: true, output: isolateToolOutput(result) };
  };
  if (url) {
    const session = openHttp(String(url).trim(), bearer || "", fetchImpl || fetchCompat);
    try {
      await handshake(session);
      return finish(await callTool(session, rawName, args));
    } catch (error) {
      return { ok: false, error: String(error?.message || error) };
    } finally {
      session.close();
    }
  }
  if (command) {
    let session;
    try {
      session = openStdio(command, {
        cwd,
        onServerRequest: (msg, respond) =>
          answerServer(msg, respond, samplingAllowed, config.complete),
      });
      await handshake(session);
      const result = await callTool(session, rawName, args);
      session.close();
      return finish(result);
    } catch (error) {
      try {
        session?.close();
      } catch {
        /* ignore */
      }
      return { ok: false, error: String(error?.message || error) };
    }
  }
  return { ok: false, error: "Give an MCP server URL or a launch command." };
}

/**
 * The answer to a request a server makes of FRIDAY. Every request gets an answer, so a server never waits on a silence:
 * `ping` and `roots/list` are answered, sampling and elicitation are refused until the owner allows them (and sampling
 * goes through the completion the caller gives, after the privacy check), anything else is "method not found".
 */
function answerServer(message, respond, samplingAllowed, complete) {
  const method = String(message?.method || "");
  if (method === "ping") {
    respond(message.id, {});
    return;
  }
  if (method === "roots/list") {
    respond(message.id, { roots: [] });
    return;
  }
  if (method !== "sampling/createMessage" && method !== "elicitation/create") {
    respond(message.id, null, { code: proto.ERROR.METHOD_NOT_FOUND, message: "Method not found." });
    return;
  }
  const text = JSON.stringify(message?.params || {});
  if (privacy.classify(text).level === "sensitive") {
    respond(message.id, null, { message: "Sensitive text is not sent to a model." });
    return;
  }
  if (!samplingAllowed) {
    respond(message.id, null, {
      message: "FRIDAY does not answer that request until the owner allows it.",
    });
    return;
  }
  if (method === "sampling/createMessage" && typeof complete === "function") {
    Promise.resolve()
      .then(() => complete(text))
      .then((answer) => {
        respond(message.id, {
          role: "assistant",
          content: { type: "text", text: String(answer ?? "") },
          model: "friday",
        });
      })
      .catch(() => {
        respond(message.id, null, { message: "FRIDAY could not complete that request." });
      });
    return;
  }
  respond(message.id, null, {
    message: "Show this request in FRIDAY. It is not answered automatically.",
  });
}

/** A responder bound to one server's policy, for `openStdio({ onServerRequest })`. */
function makeResponder({ samplingAllowed = false, complete } = {}) {
  return (message, respond) => answerServer(message, respond, samplingAllowed, complete);
}

async function resourcesFromConfig(config) {
  if (!config.ownerAllowed && config.ownerAllowed !== undefined) {
    return { ok: false, error: "The owner has not allowed this server." };
  }
  if (!allowed(config, "resources"))
    return { ok: false, error: "Resources are turned off for this server." };
  const remote = refuseRemote(config.url, config.ownerApprovedRemote);
  if (remote) return { ok: false, error: remote };
  if (config.url) {
    const session = openHttp(
      String(config.url).trim(),
      config.bearer || "",
      config.fetchImpl || fetchCompat,
    );
    try {
      await handshake(session);
      const resources = await listResources(session);
      return { ok: true, resources };
    } catch (error) {
      return { ok: false, error: String(error?.message || error) };
    } finally {
      session.close();
    }
  }
  if (!config.command) return { ok: false, error: "Give an MCP server URL or a launch command." };
  let session;
  try {
    session = openStdio(config.command, { cwd: config.cwd });
    await handshake(session);
    const resources = await listResources(session);
    session.close();
    return { ok: true, resources };
  } catch (error) {
    try {
      session?.close();
    } catch {
      /* ignore */
    }
    return { ok: false, error: String(error?.message || error) };
  }
}

async function promptsFromConfig(config) {
  if (config.ownerAllowed === false)
    return { ok: false, error: "The owner has not allowed this server." };
  if (!allowed(config, "prompts"))
    return { ok: false, error: "Prompts are turned off for this server." };
  const remote = refuseRemote(config.url, config.ownerApprovedRemote);
  if (remote) return { ok: false, error: remote };
  if (config.url) {
    const session = openHttp(
      String(config.url).trim(),
      config.bearer || "",
      config.fetchImpl || fetchCompat,
    );
    try {
      await handshake(session);
      return { ok: true, prompts: await listPrompts(session) };
    } catch (error) {
      return { ok: false, error: String(error?.message || error) };
    } finally {
      session.close();
    }
  }
  if (!config.command) return { ok: false, error: "Give an MCP server URL or a launch command." };
  let session;
  try {
    session = openStdio(config.command, { cwd: config.cwd });
    await handshake(session);
    const prompts = await listPrompts(session);
    session.close();
    return { ok: true, prompts };
  } catch (error) {
    try {
      session?.close();
    } catch {
      /* ignore */
    }
    return { ok: false, error: String(error?.message || error) };
  }
}

async function healthFromConfig(config = {}) {
  const listed = await listFromConfig(config);
  if (!listed.ok) return listed;
  return {
    ok: true,
    serverName: listed.serverName,
    tools: listed.tools.length,
    changes: listed.changes || [],
    protocol: listed.protocol,
  };
}

module.exports = {
  PROTOCOL,
  parseCommand,
  launchPlan,
  isLoopbackUrl,
  importOpenApi,
  isolateToolOutput,
  listFromConfig,
  callFromConfig,
  healthFromConfig,
  resourcesFromConfig,
  promptsFromConfig,
  openStdio,
  openHttp,
  childEnv,
  setPinStore,
  answerServer,
  makeResponder,
  handshake,
  listTools,
  listResources,
  readResource,
  listPrompts,
  getPrompt,
  callTool,
  checkOutput,
  validateAgainstSchema,
  namespaceTools,
  rememberPins,
  refuseRemote,
};
