/**
 * FRIDAY · read-only awareness resources for the MCP server.
 *
 * friday://self, friday://capabilities, friday://pc, friday://models, friday://catalog and friday://inventory describe
 * FRIDAY and this PC to a paired client. This module composes what the desktop owners already know (injected as `deps.awareness`); it
 * keeps no list of its own and reads nothing by itself. Every answer is data, never an instruction, is tagged
 * SENSITIVE and local to this PC, and is scrubbed of user paths, e-mail addresses, phone numbers and key-looking text
 * before it leaves. A provider that fails or is not wired says "not read" and nothing is guessed.
 */
const fs = require("node:fs");
const path = require("node:path");
const { scrubPaths } = require("./path-scrub.cjs");
const { redactPcText } = require("./pc-inventory.cjs");

const RESOURCES = [
  { uri: "friday://self", name: "self", title: "FRIDAY: identity, folders and health" },
  { uri: "friday://capabilities", name: "capabilities", title: "What FRIDAY can do" },
  { uri: "friday://pc", name: "pc", title: "This PC: hardware, system and counts" },
  { uri: "friday://models", name: "models", title: "Models the router may use" },
  { uri: "friday://catalog", name: "catalog", title: "Agents, skills, tools, workflows" },
  {
    uri: "friday://inventory",
    name: "inventory",
    title: "What is installed for FRIDAY, where and in what state",
  },
];

const TOPICS = ["self", "capabilities", "pc", "models", "catalog", "inventory"];
/** Topics that describe this PC's disk and programs: they also need the files scope. */
const PC_TOPICS = new Set(["pc", "inventory"]);
const SECRET_KEY = /key|token|secret|password|passwd|credential|authorization|cookie|email|phone/i;
const MAX_ROWS = 200;
const CATALOG_TREES = ["agents", "skills", "tools", "modules", "workflows"];

/** Text that may leave this process: paths, e-mails, phones and key-looking strings removed. */
function scrubText(value) {
  return scrubPaths(redactPcText(String(value ?? ""))).slice(0, 400);
}

/** Deep copy that drops secret-looking keys and scrubs every string. Bounded in depth and width. */
function scrubValue(value, depth = 0) {
  if (typeof value === "string") return scrubText(value);
  if (value === null || typeof value !== "object") return value;
  if (depth > 5) return null;
  if (Array.isArray(value))
    return value.slice(0, MAX_ROWS).map((item) => scrubValue(item, depth + 1));
  const out = {};
  for (const [key, inner] of Object.entries(value)) {
    if (SECRET_KEY.test(key)) continue;
    out[key] = scrubValue(inner, depth + 1);
  }
  return out;
}

/** The uri a topic is served under. */
function uriOf(topic) {
  return `friday://${topic}`;
}

function topicOf(uri) {
  const name = String(uri || "").replace(/^friday:\/\//, "");
  return TOPICS.includes(name) ? name : null;
}

/** Read the names in the capability folders: names only, two levels, capped. Pure over an injected fs. */
function listCatalog(root, fsImpl = fs) {
  const out = {};
  for (const tree of CATALOG_TREES) {
    const names = [];
    const top = path.join(String(root || ""), tree);
    let level = [];
    try {
      level = fsImpl.readdirSync(top, { withFileTypes: true });
    } catch {
      out[tree] = { read: false, reason: "folder not found", names: [] };
      continue;
    }
    for (const entry of level) {
      if (!entry.isDirectory() || /^[._]/.test(entry.name) || entry.name === "manifests") continue;
      let inner = [];
      try {
        inner = fsImpl
          .readdirSync(path.join(top, entry.name), { withFileTypes: true })
          .filter((row) => row.isDirectory() && !/^[._]/.test(row.name));
      } catch {
        inner = [];
      }
      if (inner.length) for (const row of inner) names.push(`${entry.name}/${row.name}`);
      else names.push(entry.name);
      if (names.length >= MAX_ROWS) break;
    }
    out[tree] = { read: true, count: names.length, names: names.slice(0, MAX_ROWS) };
  }
  return out;
}

/** What each topic is built from: the injected provider plus anything the server itself already holds. */
async function gather(server, topic) {
  const provider = server.deps?.awareness?.[topic];
  let provided = null;
  let failure = "";
  if (typeof provider === "function") {
    try {
      provided = await provider({ paidAccess: server.paidAccess === true });
    } catch (error) {
      failure = scrubText(error?.message || "read failed");
    }
  } else if (topic !== "capabilities") {
    failure = "this part of FRIDAY is not connected to the MCP server";
  }
  if (topic === "capabilities") {
    // Grouped by risk, names only, so the answer stays small enough to be read whole (a cut JSON text is no use).
    const exposed = { safe: [], write: [], exec: [] };
    const withheld = [];
    for (const row of server.mappings || []) {
      if (row.exposed) (exposed[row.tier] || (exposed[row.tier] = [])).push(row.kernel);
      else
        withheld.push({
          name: row.kernel,
          because: String(row.reason || "stays on the desktop").slice(0, 80),
        });
    }
    return {
      status: "ok",
      kernelToolCount: (server.mappings || []).length,
      exposedKernelTools: exposed,
      withheldKernelTools: withheld,
      mcpTools: (server.tools || []).map((tool) => tool.name),
      ...(provided ? { desktop: provided } : failure ? { desktopNote: failure } : {}),
    };
  }
  if (provided === null || provided === undefined) {
    return { status: "not read", reason: failure || "no data" };
  }
  return { status: "ok", ...(typeof provided === "object" ? provided : { value: provided }) };
}

/** One answer for a topic: the data plus where it came from. Never carries instructions. */
async function describe(server, topic, now = Date.now()) {
  if (!TOPICS.includes(topic)) return null;
  const data = scrubValue(await gather(server, topic));
  return {
    topic,
    provenance: "friday-local",
    sensitivity: "SENSITIVE: describes this PC and FRIDAY; keep it on this PC",
    instruction: false,
    generatedAt: new Date(now).toISOString(),
    data,
  };
}

/** The resource body for friday://<topic>, or null for an unknown uri. */
async function readAwareness(server, uri) {
  const topic = topicOf(uri);
  if (!topic) return null;
  const body = await describe(server, topic, server.now ? server.now() : Date.now());
  return { text: JSON.stringify(body), mimeType: "application/json" };
}

/** Scope a client needs for a topic. PC facts and the install index describe this PC, so they also need files. */
function scopesFor(topic) {
  return PC_TOPICS.has(topic) ? ["read", "files"] : ["read"];
}

function resourceRows() {
  return RESOURCES.map((row) => ({ ...row, mimeType: "application/json" }));
}

module.exports = {
  RESOURCES,
  TOPICS,
  scrubText,
  scrubValue,
  uriOf,
  topicOf,
  listCatalog,
  describe,
  readAwareness,
  scopesFor,
  resourceRows,
};
