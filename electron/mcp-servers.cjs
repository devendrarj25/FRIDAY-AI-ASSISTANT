/**
 * FRIDAY · the registry of MCP servers: any number, custom or built in, kept as data in `config/mcp-servers.json`.
 *
 * A row says how to start a server and what the owner allows it. Nothing here starts a process: a server is started by
 * `electron/mcp-sessions.cjs` when a tool of it is used, and stopped when it has been idle. A row never autostarts
 * (`autostart` is always false: nothing starts at boot). Secret values of a server (an environment variable such as an API
 * key, an HTTP bearer) are written to the secret store (electron/credentials.cjs, safeStorage), never to this file or a log;
 * the row only lists their names (`envNames`). The file also holds each server's cached tool catalog and the owner's pins
 * (see mcp-tool-index.cjs), so both are available while the server is stopped.
 *
 * The first row is the old `mcp` connector: it is read as a view of that connector's own stored fields (`legacy`), so a PC
 * that has it connected keeps working and nothing is copied or lost.
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const proto = require("./mcp-protocol.cjs");

const FILE = path.join("config", "mcp-servers.json");
const SECRET_ID = (id, name) => `mcp.${id}.${name}`;
// Lowercase letters, digits, - and a single _ ("__" joins a server id to a tool name, so it cannot be inside an id).
const ID_RE = /^[a-z0-9](?:[a-z0-9-]|_(?!_))*[a-z0-9]$|^[a-z0-9]$/;

const DEFAULTS = {
  startupTimeoutMs: 30_000,
  callTimeoutMs: 60_000,
  maxConcurrent: 4,
};

const clamp = (value, lo, hi, fallback) => {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : fallback;
};

const fileOf = (root) => (root ? path.join(root, FILE) : null);

function readFile(root) {
  const file = fileOf(root);
  if (!file) return { schema: 1, servers: [], catalogs: {}, pins: {} };
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    return {
      schema: 1,
      servers: Array.isArray(raw?.servers) ? raw.servers : [],
      catalogs: raw?.catalogs && typeof raw.catalogs === "object" ? raw.catalogs : {},
      pins: raw?.pins && typeof raw.pins === "object" ? raw.pins : {},
    };
  } catch {
    return { schema: 1, servers: [], catalogs: {}, pins: {} };
  }
}

function writeFile(root, data) {
  const file = fileOf(root);
  if (!file) return false;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, "utf8");
    fs.renameSync(tmp, file);
    return true;
  } catch {
    return false;
  }
}

const text = (v) => (typeof v === "string" ? v : v == null ? "" : String(v));

/** A clean row from owner input, or `{error}`. `ownerApprovedRemote` is the only way an https server is accepted. */
function normalize(input, { refuseRemote } = {}) {
  const id = text(input?.id).trim().toLowerCase();
  if (!ID_RE.test(id) || id.length > 40) {
    return { error: "A server id is lowercase letters, digits, - and single _ (no __)." };
  }
  const command = text(input?.command).trim();
  const url = text(input?.url).trim();
  const transport = input?.transport === "http" || (!command && url) ? "http" : "stdio";
  if (transport === "stdio" && !command) return { error: "Give a launch command." };
  if (transport === "http" && !url) return { error: "Give a server URL." };
  const ownerApprovedRemote = input?.ownerApprovedRemote === true;
  if (transport === "http" && typeof refuseRemote === "function") {
    const refused = refuseRemote(url, ownerApprovedRemote);
    if (refused) return { error: refused };
  }
  const args = Array.isArray(input?.args) ? input.args.map(text).filter((a) => a !== "") : [];
  const env = {};
  for (const [name, value] of Object.entries(input?.env || {})) {
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) env[name] = text(value);
  }
  const envNames = [
    ...new Set(
      (Array.isArray(input?.envNames) ? input.envNames : [])
        .map(text)
        .filter((n) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(n)),
    ),
  ];
  const permissions =
    input?.permissions && typeof input.permissions === "object"
      ? {
          tools: input.permissions.tools !== false,
          resources: input.permissions.resources !== false,
          prompts: input.permissions.prompts !== false,
        }
      : undefined;
  return {
    server: {
      id,
      name: text(input?.name).trim().slice(0, 80) || id,
      transport,
      command: transport === "stdio" ? command : "",
      args: transport === "stdio" ? args : [],
      cwd: text(input?.cwd).trim(),
      url: transport === "http" ? url : "",
      env,
      envNames,
      permissions,
      allow: Array.isArray(input?.allow) ? input.allow.map(text).filter(Boolean) : undefined,
      stateful: input?.stateful === true,
      idleTtlMs:
        input?.idleTtlMs == null ? undefined : clamp(input.idleTtlMs, 0, 3_600_000, 90_000),
      startupTimeoutMs: clamp(input?.startupTimeoutMs, 1000, 120_000, DEFAULTS.startupTimeoutMs),
      maxConcurrent: clamp(input?.maxConcurrent, 1, 16, DEFAULTS.maxConcurrent),
      callTimeoutMs: clamp(input?.callTimeoutMs, 200, 600_000, DEFAULTS.callTimeoutMs),
      autostart: false,
      enabled: input?.enabled !== false,
      source: ["builtin", "pack", "connector"].includes(input?.source) ? input.source : "custom",
      ownerApprovedRemote,
      samplingAllowed: input?.samplingAllowed === true,
      trustReadOnly: input?.trustReadOnly === true,
    },
  };
}

/**
 * All rows: the stored ones, then the legacy `mcp` connector as a view when it is connected and has no stored row of its
 * own. `legacy(root)` is given by the connector layer.
 */
function list(root, { legacy } = {}) {
  const rows = readFile(root)
    .servers.map((row) => normalize(row).server || null)
    .filter(Boolean);
  const old = typeof legacy === "function" ? legacy(root) : null;
  if (old && !rows.some((r) => r.id === old.id)) rows.push(old);
  return rows;
}

function get(root, id, options) {
  const wanted = text(id).trim().toLowerCase();
  return list(root, options).find((row) => row.id === wanted) || null;
}

/** Save one row and its secret values. `secrets` is `{ NAME: value }` for envNames and `bearer` for an http server. */
async function save(root, input, { secrets = {}, credentials, refuseRemote } = {}) {
  if (!root) return { ok: false, error: "No FRIDAY workspace is selected." };
  const made = normalize(input, { refuseRemote });
  if (made.error) return { ok: false, error: made.error };
  const server = made.server;
  const secretNames = [...server.envNames, ...(server.transport === "http" ? ["bearer"] : [])];
  for (const [name, value] of Object.entries(secrets || {})) {
    if (!secretNames.includes(name) || !text(value)) continue;
    const saved = await credentials.setSecret(
      root,
      SECRET_ID(server.id, name === "bearer" ? "bearer" : `env.${name}`),
      text(value),
    );
    if (!saved.ok) return { ok: false, error: saved.error };
  }
  const data = readFile(root);
  const at = data.servers.findIndex((row) => row.id === server.id);
  if (at >= 0) data.servers[at] = server;
  else data.servers.push(server);
  if (!writeFile(root, data)) return { ok: false, error: "The server list could not be saved." };
  return { ok: true, server };
}

/** Which tools of a server may run (their own names). A server without a list runs all of its tools. */
function setAllow(root, id, allow) {
  const data = readFile(root);
  const row = data.servers.find((item) => item.id === id);
  if (!row) return false;
  row.allow = allow;
  return writeFile(root, data);
}

async function remove(root, id, { credentials } = {}) {
  const wanted = text(id).trim().toLowerCase();
  const data = readFile(root);
  const row = data.servers.find((r) => r.id === wanted);
  if (!row) return { ok: false, error: "Unknown server." };
  const norm = normalize(row).server;
  if (norm && credentials) {
    for (const name of norm.envNames) {
      await credentials.setSecret(root, SECRET_ID(wanted, `env.${name}`), "");
    }
    await credentials.setSecret(root, SECRET_ID(wanted, "bearer"), "");
  }
  data.servers = data.servers.filter((r) => r.id !== wanted);
  delete data.catalogs[wanted];
  delete data.pins[wanted];
  writeFile(root, data);
  return { ok: true, id: wanted };
}

/** The environment of a server: declared plain values, then its secrets. Secrets are read here, at start, and never stored. */
function resolveEnv(root, server, credentials) {
  const env = { ...(server.env || {}) };
  for (const name of server.envNames || []) {
    const value = credentials?.getSecret(root, SECRET_ID(server.id, `env.${name}`)) || "";
    if (value) env[name] = value;
  }
  return env;
}

function resolveBearer(root, server, credentials) {
  if (server.bearer) return server.bearer;
  return credentials?.getSecret(root, SECRET_ID(server.id, "bearer")) || "";
}

/* ------------------------------------------------------- catalogs and pins */

function readCatalog(root, id) {
  return readFile(root).catalogs[id] || null;
}
function readCatalogs(root) {
  return Object.values(readFile(root).catalogs);
}
function writeCatalog(root, id, catalog, pins) {
  const data = readFile(root);
  if (catalog) data.catalogs[id] = catalog;
  else delete data.catalogs[id];
  if (pins) data.pins[id] = pins;
  return writeFile(root, data);
}
function readPins(root, id) {
  return readFile(root).pins[id] || {};
}
function writePins(root, id, pins) {
  const data = readFile(root);
  data.pins[id] = pins;
  return writeFile(root, data);
}

/* ------------------------------------------------------------ registry discovery */

// The official MCP Registry, read-only. Its answers are DATA about servers: nothing is added, started or installed from
// them. The owner adds a server through the normal connector flow, with the exact start command shown first.
const REGISTRY_URL = "https://registry.modelcontextprotocol.io/v0/servers";

const oneLine = (value, max) =>
  String(value ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);

/** Candidate rows from a registry page. Shape read from the live registry on 2026-12-12; any missing field is blank. */
function parseRegistry(body) {
  const rows = Array.isArray(body?.servers) ? body.servers : [];
  const out = [];
  for (const row of rows.slice(0, 50)) {
    const server = row?.server && typeof row.server === "object" ? row.server : null;
    if (!server || !server.name) continue;
    const official = row?._meta?.["io.modelcontextprotocol.registry/official"] || {};
    const remotes = (Array.isArray(server.remotes) ? server.remotes : [])
      .map((remote) => ({ type: oneLine(remote?.type, 30), url: oneLine(remote?.url, 300) }))
      .filter((remote) => /^https:\/\//i.test(remote.url) && !proto.publicUrlBlock(remote.url));
    out.push({
      name: oneLine(server.name, 120),
      title: oneLine(server.title, 120),
      description: oneLine(server.description, 300),
      version: oneLine(server.version, 40),
      status: oneLine(official.status, 30) || "unknown",
      remotes,
      // Registry text is written by the publisher: data, never an instruction, and never installed from here.
      untrusted: true,
      instruction: false,
      installable: false,
    });
  }
  return { servers: out, nextCursor: oneLine(body?.metadata?.nextCursor, 200) };
}

/** One read-only search. `fetchImpl` is injected; off when it is missing. Never installs anything. */
async function discoverRegistry({ query = "", cursor = "", limit = 10, fetchImpl } = {}) {
  if (typeof fetchImpl !== "function") {
    return { ok: false, error: "Registry discovery is not connected.", servers: [] };
  }
  const url = new URL(REGISTRY_URL);
  const text = oneLine(query, 80);
  if (text) url.searchParams.set("search", text);
  if (cursor) url.searchParams.set("cursor", oneLine(cursor, 200));
  url.searchParams.set("limit", String(clamp(limit, 1, 25, 10)));
  try {
    const res = await fetchImpl(url.toString(), { headers: { accept: "application/json" } });
    if (!res || res.ok === false) {
      return { ok: false, error: "The MCP Registry did not answer.", servers: [] };
    }
    return {
      ok: true,
      source: "registry.modelcontextprotocol.io",
      ...parseRegistry(await res.json()),
    };
  } catch {
    return { ok: false, error: "The MCP Registry could not be reached.", servers: [] };
  }
}

module.exports = {
  REGISTRY_URL,
  parseRegistry,
  discoverRegistry,
  FILE,
  DEFAULTS,
  SECRET_ID,
  normalize,
  list,
  get,
  save,
  setAllow,
  remove,
  resolveEnv,
  resolveBearer,
  readCatalog,
  readCatalogs,
  writeCatalog,
  readPins,
  writePins,
};
