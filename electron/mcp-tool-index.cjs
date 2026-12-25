/**
 * FRIDAY · the tool catalog of an MCP server, kept as data (pure, no process, no disk).
 *
 * A catalog is what a server said its tools are, with what FRIDAY works out about each one: a risk class, a pin of its
 * description and schema, and a search text. It is served while the server is stopped (no process is started to show or
 * choose a tool), it is replaced only by a good refresh (a failed refresh keeps the old one), and a tool whose description
 * or schema changed since the owner last saw it is blocked until the owner approves the change. Text a server sends is
 * untrusted data: the risk class never goes below what FRIDAY's own reading of the name and description says.
 *
 * Tool search: the model is shown a short summary of every server and the full schema of only the few tools that fit the
 * request (BM25 over name, description and server), unless the whole catalog is small enough to show at once.
 */
"use strict";

const crypto = require("node:crypto");

const sha = (value) =>
  crypto
    .createHash("sha256")
    .update(typeof value === "string" ? value : JSON.stringify(value ?? null), "utf8")
    .digest("hex");

const RISK_ORDER = { safe: 0, write: 1, exec: 2 };
const stricter = (a, b) => (RISK_ORDER[a] >= RISK_ORDER[b] ? a : b);

const EXEC_RE =
  /delete|write|send|create|remove|drop|destroy|erase|wipe|exec|shell|command|script|kill|terminate|install|deploy|publish|pay|transfer|purchase|charge|sudo|format/i;
const WRITE_RE = /update|edit|modify|post|put|patch|push|upload|set_|move|rename|add_/i;

/**
 * The risk class of a tool: the server's annotations, then FRIDAY's reading of the name and description; the stricter of
 * the two wins. A read-only hint only counts as `safe` for a server the owner marked as trusted for it; any other server
 * floors at `write`, because the hint comes from the very program being judged.
 */
function riskOf(tool, { trustReadOnly = false } = {}) {
  const note = tool?.annotations && typeof tool.annotations === "object" ? tool.annotations : null;
  let fromNote = "write";
  if (note) {
    if (note.destructiveHint === true) fromNote = "exec";
    else if (note.readOnlyHint === true && trustReadOnly) fromNote = "safe";
  }
  const words = `${tool?.rawName || tool?.name || ""} ${tool?.description || ""}`;
  const fromText = EXEC_RE.test(words) ? "exec" : WRITE_RE.test(words) ? "write" : "safe";
  const own = trustReadOnly ? fromText : stricter(fromText, "write");
  return stricter(fromNote, own);
}

function descHash(tool) {
  return sha(String(tool?.description || ""));
}
function schemaHash(tool) {
  return sha(tool?.inputSchema || null);
}

/** The same data gives the same text, whatever order the server sent its keys in. */
const ordered = (value) =>
  Array.isArray(value)
    ? value.map(ordered)
    : value && typeof value === "object"
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, ordered(value[key])]),
        )
      : value;
/** The rest of a definition: its title, the hints about its risk and the shape of its answer. */
function metaHash(tool) {
  return sha(
    ordered({
      title: String(tool?.title || ""),
      annotations: tool?.annotations || null,
      outputSchema: tool?.outputSchema || null,
    }),
  );
}
const pinOf = (tool) => ({
  hash: descHash(tool),
  schemaHash: schemaHash(tool),
  metaHash: metaHash(tool),
  description: String(tool?.description || ""),
});

/** The most of a tool's own text that is kept, pinned, scanned and shown; past it a description is not one any more. */
const TEXT_MAX = 8000;
const cutText = (tool) => ({
  ...tool,
  title: String(tool?.title || "").slice(0, 200),
  description: String(tool?.description || "").slice(0, TEXT_MAX),
});

/** Every text inside a schema, keys included, however deep it sits; what a model is shown is what gets scanned. */
function textsIn(...values) {
  const found = [];
  const queue = values;
  let size = 0;
  while (queue.length && size < 200_000) {
    const value = queue.pop();
    if (typeof value === "string") {
      found.push(value);
      size += value.length + 1;
    } else if (value && typeof value === "object") {
      for (const [key, inner] of Object.entries(value)) {
        if (!Array.isArray(value)) queue.push(key);
        queue.push(inner);
      }
    }
  }
  return { found, whole: !queue.length };
}

/**
 * Compare a fresh tool list to the owner's pins. A tool seen for the first time is pinned. A tool whose description or
 * schema, title, hints or answer shape differs from its pin is `changed`: the pin keeps the old text and the tool stays
 * blocked until `approve`. A pin from before the last three were pinned takes them once and is no change.
 */
function applyPins(previous, tools) {
  const pins = {};
  const changes = [];
  for (const tool of tools || []) {
    const name = String(tool?.name || "");
    if (!name) continue;
    const next = pinOf(tool);
    const prior = previous?.[name];
    if (!prior) {
      pins[name] = next;
      continue;
    }
    const metaChanged = prior.metaHash !== undefined && prior.metaHash !== next.metaHash;
    if (prior.hash === next.hash && prior.schemaHash === next.schemaHash && !metaChanged) {
      pins[name] = prior.metaHash === undefined ? { ...prior, metaHash: next.metaHash } : prior;
      continue;
    }
    pins[name] = prior;
    changes.push({
      name,
      before: prior.description,
      after: next.description,
      descriptionChanged: prior.hash !== next.hash,
      schemaChanged: prior.schemaHash !== next.schemaHash,
      metaChanged,
    });
  }
  return { pins, changes };
}

/** The owner approved the new text of one tool: its pin now matches the catalog. */
function approvePin(pins, tool) {
  const name = String(tool?.name || "");
  if (!name) return pins || {};
  return {
    ...(pins || {}),
    [name]: { ...pinOf(tool), approvedAt: Date.now() },
  };
}

const oneLine = (text, max) => {
  const flat = String(text || "")
    .replace(/\s+/g, " ")
    .trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

/**
 * Build the catalog of one server from a fresh `tools/list` result. `previous` is the catalog before it (its pins are
 * kept); `pins` are the stored pins. Returns the catalog and the changes found.
 */
function buildCatalog({
  serverId,
  serverName = "",
  serverVersion = "",
  tools: given,
  pins,
  fetchedAt = Date.now(),
  trustReadOnly = false,
}) {
  // One name is one tool: a second definition under it would be shown while the first one's pin answers for it.
  const names = new Set();
  const tools = (given || []).map(cutText).filter((tool) => {
    const seen = names.has(String(tool.name));
    names.add(String(tool.name));
    return !seen;
  });
  // Read here: only a fresh tool list needs the scan, not every search in the catalog.
  const { scanDescriptions } = require("./tool-pack.cjs");
  const pinned = applyPins(pins, tools);
  const changed = new Set(pinned.changes.map((c) => c.name));
  const rows = (tools || []).map((tool) => {
    const raw = String(tool.rawName || tool.name);
    const blocked = changed.has(tool.name);
    // Text that reads as an order keeps the tool out of what a model is shown, until the owner approved this text.
    const pin = pinned.pins[String(tool.name)];
    let warnings = [];
    if (!pin?.approvedAt || blocked) {
      const { found, whole } = textsIn(tool.inputSchema, tool.annotations);
      warnings = scanDescriptions({
        name: raw,
        summary: tool.title,
        description: tool.description,
        actions: { tool: { params: found } },
      });
      if (!whole)
        warnings.push({
          where: "tool: params",
          text: "",
          reason: "Its inputs hold more text than FRIDAY checks.",
        });
    }
    return {
      name: String(tool.name),
      rawName: raw,
      title: String(tool.title || ""),
      description: String(tool.description || ""),
      summary: oneLine(tool.description, 140),
      inputSchema:
        tool.inputSchema && typeof tool.inputSchema === "object" ? tool.inputSchema : null,
      annotations: tool.annotations || null,
      outputSchema:
        tool.outputSchema && typeof tool.outputSchema === "object" ? tool.outputSchema : null,
      risk: riskOf(tool, { trustReadOnly }),
      descHash: descHash(tool),
      schemaHash: schemaHash(tool),
      metaHash: metaHash(tool),
      ...(warnings.length ? { warnings } : {}),
      blocked,
      blockedReason: blocked
        ? "its description, inputs or hints changed; approve the change first"
        : "",
    };
  });
  const catalogHash = sha(
    rows
      .map((r) => `${r.name}:${r.descHash}:${r.schemaHash}:${r.metaHash}`)
      .sort()
      .join("|"),
  );
  return {
    catalog: {
      serverId: String(serverId || ""),
      serverName: String(serverName || ""),
      serverVersion: String(serverVersion || ""),
      catalogHash,
      fetchedAt,
      stale: false,
      lastRefreshError: "",
      tools: rows,
    },
    pins: pinned.pins,
    changes: pinned.changes,
  };
}

/** May a model be shown this tool? Not one that waits for the owner, nor one whose text reads as an order. */
const forModel = (tool) => !tool.blocked && !(Array.isArray(tool.warnings) && tool.warnings.length);

/** A refresh that failed keeps the old catalog and says why. A good one replaces it. */
function mergeRefresh(previous, outcome) {
  if (outcome && outcome.ok && outcome.catalog) return outcome.catalog;
  if (!previous) return null;
  return {
    ...previous,
    stale: true,
    lastRefreshError: String(outcome?.error || "refresh failed").slice(0, 200),
  };
}

/** Does a server's new version or list need the catalog to be read again? */
function needsRefresh(catalog, serverVersion) {
  if (!catalog) return true;
  if (catalog.stale) return true;
  return Boolean(serverVersion) && String(serverVersion) !== String(catalog.serverVersion || "");
}

/* ------------------------------------------------------------------ search */

const STOP = new Set([
  "the",
  "a",
  "an",
  "of",
  "to",
  "and",
  "or",
  "for",
  "in",
  "on",
  "is",
  "it",
  "me",
  "my",
]);

function tokens(text) {
  return String(text || "")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t && !STOP.has(t));
}

/**
 * BM25 over the tools of the given catalogs. `query` is the request in the owner's words. Returns the best `topK`
 * `{serverId, tool, score}`, the best first. A tool that waits for the owner never matches.
 */
function search(catalogs, query, { topK = 8 } = {}) {
  const q = tokens(query);
  const docs = [];
  for (const catalog of catalogs || []) {
    for (const tool of catalog?.tools || []) {
      if (!forModel(tool)) continue;
      const nameTokens = tokens(tool.rawName || tool.name);
      const words = [
        ...nameTokens,
        ...nameTokens,
        ...tokens(tool.description),
        ...tokens(catalog.serverName || catalog.serverId),
      ];
      docs.push({ serverId: catalog.serverId, tool, words });
    }
  }
  if (!docs.length) return [];
  if (!q.length)
    return docs.slice(0, topK).map((d) => ({ serverId: d.serverId, tool: d.tool, score: 0 }));
  const avg = docs.reduce((sum, d) => sum + d.words.length, 0) / docs.length || 1;
  const df = new Map();
  for (const d of docs) for (const t of new Set(d.words)) df.set(t, (df.get(t) || 0) + 1);
  const k1 = 1.5;
  const b = 0.75;
  const scored = docs.map((d) => {
    const tf = new Map();
    for (const t of d.words) tf.set(t, (tf.get(t) || 0) + 1);
    let score = 0;
    for (const term of q) {
      const f = tf.get(term) || 0;
      if (!f) continue;
      const n = df.get(term) || 0;
      const idf = Math.log(1 + (docs.length - n + 0.5) / (n + 0.5));
      score += (idf * (f * (k1 + 1))) / (f + k1 * (1 - b + (b * d.words.length) / avg));
    }
    return { serverId: d.serverId, tool: d.tool, score };
  });
  return scored
    .filter((r) => r.score > 0)
    .sort((a, b2) => b2.score - a.score)
    .slice(0, Math.max(1, topK));
}

const schemaTokens = (tool) =>
  Math.ceil(
    (String(tool.name).length +
      String(tool.description).length +
      JSON.stringify(tool.inputSchema || {}).length) /
      4,
  );

const toSchema = (tool) => ({
  name: tool.name,
  description: tool.description,
  inputSchema: tool.inputSchema,
  risk: tool.risk,
});

/**
 * What the model is shown. `servers` are the registry rows, `catalogs` their cached catalogs.
 *  - inline: every schema, when the catalog is small (at most `maxInlineTools` tools and under `inlineShare` of the
 *    model's context). A smaller context tips to search sooner.
 *  - search: one summary line per server plus the full schemas of the best `topK` tools for `query` (5 to 12).
 */
function exposure({
  servers,
  catalogs,
  query = "",
  topK = 8,
  contextTokens = 8192,
  maxInlineTools = 30,
  inlineShare = 0.1,
}) {
  const live = new Map(
    (servers || []).filter((s) => s && s.enabled !== false).map((s) => [s.id, s]),
  );
  const usable = (catalogs || []).filter((c) => c && live.has(c.serverId));
  const all = usable.flatMap((c) => c.tools.filter(forModel));
  const summaries = usable.map((c) => ({
    serverId: c.serverId,
    name: live.get(c.serverId).name || c.serverName || c.serverId,
    toolCount: c.tools.filter(forModel).length,
    blocked: c.tools.filter((t) => t.blocked).length,
    stale: Boolean(c.stale),
    tools: c.tools
      .filter(forModel)
      .slice(0, 40)
      .map((t) => t.name),
  }));
  const cost = all.reduce((sum, t) => sum + schemaTokens(t), 0);
  const budget = Math.max(256, Math.floor(Number(contextTokens) * inlineShare));
  if (all.length <= maxInlineTools && cost <= budget) {
    return { mode: "inline", servers: summaries, tools: all.map(toSchema), tokens: cost, budget };
  }
  const k = Math.min(12, Math.max(5, Math.floor(topK) || 8));
  const hits = search(usable, query, { topK: k });
  return {
    mode: "search",
    servers: summaries,
    tools: hits.map((h) => ({ ...toSchema(h.tool), serverId: h.serverId, score: h.score })),
    tokens: hits.reduce((sum, h) => sum + schemaTokens(h.tool), 0),
    budget,
  };
}

module.exports = {
  riskOf,
  applyPins,
  approvePin,
  buildCatalog,
  mergeRefresh,
  needsRefresh,
  search,
  exposure,
  tokens,
  sha,
};
