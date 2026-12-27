// FRIDAY · capability index helpers (pure, no state).
//
// The registry in capabilities.cjs keeps ONE merged, cached view of every installed
// capability. This file holds the parts of it that need no state of their own:
//
//   * the validation fingerprint of the capability trees (stat only, no JSON parse),
//   * the persisted snapshot (`index.cache.json`, one file in the app data folder),
//   * the watcher noise filter,
//   * the manifest schema of `activates`, `tools[]`, `commands[]` and `cost`, with a
//     derivation for manifests that say nothing (no shipped manifest has to change),
//   * the registry row shape, including the model facts (local and cloud).
//
// It stores FACTS. It never chooses a model, never starts anything and never talks to the
// network; model choice stays in kernel/router.py after the privacy and billing firewalls.
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const SNAPSHOT_FILE = "index.cache.json";
const SNAPSHOT_SCHEMA = 1;
/** Bump when the shape of a scanned item changes, so an old snapshot is never read. */
const SCAN_VERSION = 4;

const sha1 = (value) => crypto.createHash("sha1").update(value).digest("hex");

/* ------------------------------------------------------------------ kinds */

const KIND_BY_TREE = {
  agents: "agent",
  skills: "skill",
  tools: "tool",
  modules: "module",
  plugins: "plugin",
  workflows: "workflow",
  models: "model-local",
};
/** Every kind a registry row can have. */
const KINDS = [
  "skill",
  "tool",
  "module",
  "plugin",
  "workflow",
  "agent",
  "mcp",
  "model-local",
  "model-cloud",
  "voice-engine",
];
/** Kinds whose rows come from an owner's facts (setFacts), not from a manifest on disk. */
const FACT_KINDS = new Set(["mcp", "model-local", "model-cloud", "voice-engine"]);

/* ----------------------------------------------------------- noise filter */

const NOISE_SEGMENTS = new Set(["node_modules", "__pycache__", ".git", "__test__", "__tests__"]);
const NOISE_SUFFIXES = [".tmp", ".ndjson", ".log", ".bak", ".swp"];
const NOISE_NAMES = new Set(["insight.json", ".DS_Store", "Thumbs.db"]);

/**
 * True when a watcher event under a capability tree cannot change discovery: a plugin's data
 * folder, a temp or log file, a cache. `rel` is the path inside the tree folder. A manifest
 * file always counts, wherever it is, so an item that happens to be called `data` still shows.
 * Only a `data` folder that CONTAINS the changed file is noise (a plugin's data folder and
 * the `plugins/data/<name>` store); `tools/data/...` is a capability segment and stays live.
 */
function isNoisePath(tree, rel, manifestNames = []) {
  const parts = String(rel || "")
    .split(/[\\/]+/)
    .filter(Boolean);
  if (!parts.length) return false;
  const base = parts[parts.length - 1];
  if (manifestNames.includes(base) || (parts[0] === "manifests" && base.endsWith(".json")))
    return false;
  if (NOISE_NAMES.has(base)) return true;
  if (NOISE_SUFFIXES.some((suffix) => base.endsWith(suffix))) return true;
  for (let i = 0; i < parts.length; i += 1) {
    if (NOISE_SEGMENTS.has(parts[i])) return true;
    const containing = i < parts.length - 1;
    if (parts[i] === "data" && containing && (i >= 1 || tree === "plugins")) return true;
  }
  return false;
}

/* ------------------------------------------------------------ fingerprint */

const stat = (file) => {
  try {
    return fs.statSync(file, { throwIfNoEntry: false }) || null;
  } catch {
    return null;
  }
};
const stamp = (s) => (s ? `${s.size}:${Math.trunc(s.mtimeMs)}:${s.ino}` : "-");

/** The files whose presence makes an agent, tool or module runnable (top level of its folder). */
const RUNNABLE_NAMES = {
  agents: ["index.cjs", "index.js", "agent.cjs"],
  tools: ["index.cjs", "index.js", "tool.cjs"],
  modules: ["main.py", "module.py", "index.py"],
};

/**
 * One digest of everything discovery reads from one root, by stat only: every folder that the
 * scan visits (its modified time changes when an entry file or a child folder appears or
 * goes), the manifest files (size, time, inode), and for agents, tools and modules the
 * top-level runnable files. It walks like `scanSegment` does and never opens a file, so it
 * costs a fraction of a scan and sees exactly what a scan would see.
 */
function fingerprintRoot(root, { trees, skip }) {
  if (!root) return "none";
  const hash = crypto.createHash("sha1");
  const put = (text) => hash.update(text).update("\n");
  const rootStat = stat(root);
  if (!rootStat) return "missing";
  for (const [tree, config] of Object.entries(trees)) {
    const treeDir = path.join(root, tree);
    const treeStat = stat(treeDir);
    put(`T${tree}:${treeStat ? Math.trunc(treeStat.mtimeMs) : "-"}`);
    if (!treeStat) continue;
    const runnable = RUNNABLE_NAMES[tree] || [];
    const interesting = new Set([...config.names, ...runnable]);
    // One listing of the item folder: its names catch a file that appeared or went (no folder
    // time needed), and only the manifest and runnable files that exist are stat-ed.
    const itemStamp = (dir) => {
      let names;
      try {
        names = fs.readdirSync(dir);
      } catch {
        return null;
      }
      const stamps = [];
      let hasManifest = false;
      for (const name of names) {
        if (!interesting.has(name)) continue;
        if (config.names.includes(name)) hasManifest = true;
        stamps.push(`${name}=${stamp(stat(path.join(dir, name)))}`);
      }
      return { hasManifest, text: `${names.length}:${stamps.join(",")}` };
    };
    const walk = (base) => {
      let entries;
      try {
        entries = fs.readdirSync(base, { withFileTypes: true });
      } catch {
        return;
      }
      const baseStat = stat(base);
      put(`D${base}:${baseStat ? Math.trunc(baseStat.mtimeMs) : "-"}`);
      for (const entry of entries) {
        if (!entry.isDirectory() || skip.has(entry.name)) continue;
        const target = path.join(base, entry.name);
        const item = itemStamp(target);
        if (!item) continue;
        if (item.hasManifest) {
          put(`I${target}:${item.text}`);
          continue;
        }
        walk(target);
      }
    };
    for (const segment of config.segments) walk(path.join(treeDir, segment));
    const flatDir = path.join(treeDir, "manifests");
    try {
      for (const file of fs.readdirSync(flatDir).sort()) {
        if (!file.toLowerCase().endsWith(".json")) continue;
        put(`F${file}:${stamp(stat(path.join(flatDir, file)))}`);
      }
    } catch {
      /* no flat manifests */
    }
    if (tree === "modules") {
      const skipNames = new Set([...config.segments, "manifests", ...skip]);
      let entries = [];
      try {
        entries = fs.readdirSync(treeDir, { withFileTypes: true });
      } catch {
        entries = [];
      }
      for (const entry of entries) {
        if (!entry.isDirectory() || skipNames.has(entry.name)) continue;
        const target = path.join(treeDir, entry.name);
        const item = itemStamp(target);
        put(`L${target}:${item ? item.text : "-"}`);
      }
    }
  }
  return hash.digest("hex");
}

/** Which tree folders exist in a root: the one thing a recursive watcher cannot see appear. */
function treeSignature(root, trees) {
  if (!root) return "none";
  return Object.keys(trees)
    .map((tree) => (stat(path.join(root, tree)) ? "1" : "0"))
    .join("");
}

/** The stamp of a file that is not a tree: the owner's record, the shipped manifest. */
function fileToken(file) {
  return stamp(stat(file));
}

/* --------------------------------------------------------------- snapshot */

function snapshotPath(cacheDir) {
  return cacheDir ? path.join(cacheDir, SNAPSHOT_FILE) : null;
}

/** The persisted snapshot, or null when missing, damaged, of another schema or for other roots. */
function readSnapshot(cacheDir, { appRoot, workspaceRoot }) {
  const file = snapshotPath(cacheDir);
  if (!file) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    if (
      !parsed ||
      parsed.schema !== SNAPSHOT_SCHEMA ||
      parsed.scanVersion !== SCAN_VERSION ||
      parsed.appRoot !== (appRoot || null) ||
      parsed.workspaceRoot !== (workspaceRoot || null) ||
      typeof parsed.fingerprint !== "string" ||
      !Array.isArray(parsed.app) ||
      !Array.isArray(parsed.workspace)
    )
      return null;
    return parsed;
  } catch {
    return null;
  }
}

/** Atomic write (temp file, then rename). Never throws; `false` when it could not be written. */
function writeSnapshot(cacheDir, snapshot) {
  const file = snapshotPath(cacheDir);
  if (!file) return false;
  const temp = `${file}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(
      temp,
      JSON.stringify({ ...snapshot, schema: SNAPSHOT_SCHEMA, scanVersion: SCAN_VERSION }),
      "utf8",
    );
    fs.renameSync(temp, file);
    return true;
  } catch {
    try {
      fs.rmSync(temp, { force: true });
    } catch {
      /* nothing to clean */
    }
    return false;
  }
}

/** The snapshot as text, item by item, so a long index is written in slices of the window's thread. */
function* snapshotText({ app, workspace, ...about }) {
  const parts = [];
  for (const [name, items] of [
    ["app", app],
    ["workspace", workspace],
  ]) {
    const rows = [];
    for (const item of items) {
      rows.push(JSON.stringify(item) ?? "null");
      yield;
    }
    parts.push(`${JSON.stringify(name)}:[${rows.join(",")}]`);
  }
  const head = JSON.stringify({ ...about, schema: SNAPSHOT_SCHEMA, scanVersion: SCAN_VERSION });
  return `${head.slice(0, -1)},${parts.join(",")}}`;
}

/** `writeSnapshot` for the running app: text in slices, the file without holding the thread. */
async function writeSnapshotAsync(cacheDir, snapshot, { runSliced } = require("./slice.cjs")) {
  const file = snapshotPath(cacheDir);
  if (!file) return false;
  const temp = `${file}.${process.pid}.tmp`;
  try {
    const text = await runSliced(snapshotText(snapshot));
    await fs.promises.mkdir(cacheDir, { recursive: true });
    await fs.promises.writeFile(temp, text, "utf8");
    await fs.promises.rename(temp, file);
    return true;
  } catch {
    await fs.promises.rm(temp, { force: true }).catch(() => undefined);
    return false;
  }
}

/* --------------------------------------------------- manifest schema bits */

const ACTIVATION_PREFIXES = [
  "onIntent:",
  "onTool:",
  "onSkill:",
  "onWorkflowRun:",
  "onAgentSpawn:",
  "onMcpTool:",
  "onVoiceMode:",
  "onFileOpen:",
  "onHook:",
  "onSchedule:",
];
const ACTIVATION_BARE = new Set(["onStartupFinished", "onUserPin"]);
const VOICE_MODES = new Set(["auto", "manual"]);
const MAX_ACTIVATES = 32;

/**
 * The activation events a manifest asks for, validated. Unknown events, empty arguments and the
 * always-on `*` are dropped (always-on is the owner's pin, never a manifest's claim), duplicates
 * collapse, and the list is capped. Returns null when the manifest has no usable `activates`,
 * so the caller derives them.
 */
function normalizeActivates(raw) {
  if (!Array.isArray(raw)) return null;
  const out = [];
  for (const entry of raw) {
    const event = typeof entry === "string" ? entry.trim() : "";
    if (!event || event === "*" || event.length > 200) continue;
    if (ACTIVATION_BARE.has(event)) {
      out.push(event);
      continue;
    }
    const prefix = ACTIVATION_PREFIXES.find((p) => event.startsWith(p));
    if (!prefix) continue;
    const arg = event.slice(prefix.length).trim();
    if (!arg || arg === "*") continue;
    if (prefix === "onVoiceMode:" && !VOICE_MODES.has(arg)) continue;
    out.push(`${prefix}${arg}`);
  }
  const unique = [...new Set(out)].slice(0, MAX_ACTIVATES);
  return unique.length ? unique : null;
}

const tail = (id) =>
  String(id || "")
    .split("/")
    .pop() || String(id || "");

/**
 * Activation events for a manifest that declares none. A shipped manifest never has to change:
 * an item wakes on the one thing that names it. Nothing is derived to run at start-up.
 */
function deriveActivates({ tree, id, name, hooks, schedule, category }) {
  const out = [];
  switch (tree) {
    case "skills":
      out.push(`onSkill:${id}`);
      break;
    case "tools":
      out.push(`onTool:${name || tail(id)}`);
      break;
    case "agents":
      out.push(`onAgentSpawn:${id}`);
      break;
    case "workflows":
      out.push(`onWorkflowRun:${id}`);
      if (schedule) out.push(`onSchedule:${schedule}`);
      break;
    case "plugins":
      for (const hook of Array.isArray(hooks) ? hooks : []) out.push(`onHook:${hook}`);
      out.push(`onTool:${tail(id)}`);
      break;
    case "modules":
      out.push(`onIntent:${category || tail(id)}`);
      break;
    default:
      break;
  }
  return normalizeActivates(out) || [];
}

const MAX_NAMES = 64;
const MAX_SUMMARY = 120;

/**
 * `tools[]` / `commands[]`: names with a one-line summary, capped. A string or an object with
 * `name` (and `summary` or `description`) is accepted; anything else is dropped.
 */
function normalizeNames(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const entry of raw) {
    const name =
      typeof entry === "string"
        ? entry.trim()
        : entry && typeof entry === "object" && typeof entry.name === "string"
          ? entry.name.trim()
          : "";
    if (!name || name.length > 120 || seen.has(name)) continue;
    seen.add(name);
    const summary =
      entry && typeof entry === "object"
        ? String(entry.summary ?? entry.description ?? "")
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, MAX_SUMMARY)
        : "";
    out.push({ name, summary });
    if (out.length >= MAX_NAMES) break;
  }
  return out;
}

const COST_CLASSES = new Set(["ephemeral", "standby", "heavy", "resident"]);
const num = (value) =>
  Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : null;

/**
 * What an item costs while it is running, from the manifest's `cost` when it has one and from its
 * kind otherwise. Facts for the capability host's TTL table; this file starts nothing.
 */
function deriveCost(tree, manifest) {
  const given = manifest && typeof manifest.cost === "object" && manifest.cost ? manifest.cost : {};
  const spawnByTree = { plugins: true, modules: true, tools: false };
  const classByTree = { modules: "standby", plugins: "ephemeral" };
  const klass = COST_CLASSES.has(given.class) ? given.class : classByTree[tree] || "ephemeral";
  return {
    class: klass,
    ramMb: num(given.ramMb),
    vramMb: num(given.vramMb),
    spawn: typeof given.spawn === "boolean" ? given.spawn : Boolean(spawnByTree[tree]),
    coldMs: num(given.coldMs),
  };
}

/* ------------------------------------------------------------------- rows */

/** Registry row of one scanned item: manifest facts only, runtime state lives in the host. */
function rowOfItem(item) {
  const kind =
    item.tree === "models"
      ? item.segment === "cloud"
        ? "model-cloud"
        : "model-local"
      : KIND_BY_TREE[item.tree] || item.tree;
  return {
    kind,
    id: item.id,
    tree: item.tree,
    manifestHash: item.manifestHash || null,
    source: item.origin === "workspace" ? "custom" : "builtin",
    activates: item.activates || [],
    cost: item.cost,
    tools: item.tools || [],
    commands: item.commands || [],
    runnable: item.runnable === undefined ? Boolean(item.installed) : Boolean(item.runnable),
    enabled: Boolean(item.enabled),
    installed: Boolean(item.installed),
  };
}

const PAID = new Set(["paid", "unknown"]);

const pick = (source, keys) => {
  const out = {};
  for (const key of keys) if (source[key] !== undefined) out[key] = source[key];
  return out;
};
const text = (value, max = 200) =>
  typeof value === "string" ? value.slice(0, max) : value == null ? undefined : String(value);
const list = (value, max = 24) =>
  Array.isArray(value) ? value.map((v) => String(v).slice(0, 80)).slice(0, max) : undefined;

/**
 * The only fields a fact row may carry. A key, a token or a path in a fact is dropped here: the
 * registry is read by the renderer and by the brain, and a cloud row holds a key REFERENCE
 * (`hasKey`), never the key.
 */
function cleanFact(kind, fact) {
  const base = {
    id: text(fact.id, 200),
    name: text(fact.name ?? fact.id, 200),
    role: text(fact.role, 40),
    modalities: list(fact.modalities),
    capabilities: list(fact.capabilities),
    contextWindow: num(fact.contextWindow),
    installed: fact.installed === undefined ? undefined : Boolean(fact.installed),
  };
  if (kind === "model-local")
    return {
      ...base,
      engine: text(fact.engine, 60),
      family: text(fact.family, 80),
      params: typeof fact.params === "number" ? fact.params : text(fact.params, 40),
      quant: text(fact.quant, 40),
      sizeBytes: num(fact.sizeBytes),
      ramMb: num(fact.ramMb),
      vramMb: num(fact.vramMb),
      coldLoadMs: num(fact.coldLoadMs),
    };
  if (kind === "model-cloud")
    return {
      ...base,
      provider: text(fact.provider, 60),
      costClass: PAID.has(fact.costClass) || fact.costClass === "free" ? fact.costClass : "unknown",
      freeEvidence: ["official", "cached", "none"].includes(fact.freeEvidence)
        ? fact.freeEvidence
        : "none",
      hasKey: Boolean(fact.hasKey),
      inputPerMTok: num(fact.inputPerMTok),
      outputPerMTok: num(fact.outputPerMTok),
    };
  if (kind === "mcp")
    return {
      ...base,
      transport: text(fact.transport, 20),
      trusted: Boolean(fact.trusted),
      toolCount: num(fact.toolCount),
    };
  return { ...base, engine: text(fact.engine, 60), languages: list(fact.languages) };
}

/** A registry row for a model, MCP server or voice engine. Facts only; no residency, no choice. */
function factRow(kind, fact) {
  if (!FACT_KINDS.has(kind) || !fact || typeof fact !== "object" || !fact.id) return null;
  const facts = cleanFact(kind, fact);
  const clean = Object.fromEntries(Object.entries(facts).filter(([, v]) => v !== undefined));
  const local = kind === "model-local" || kind === "voice-engine";
  return {
    kind,
    id: String(clean.id),
    tree: null,
    manifestHash: sha1(JSON.stringify(clean)),
    source: "builtin",
    activates: [],
    cost: {
      class: local ? "heavy" : kind === "mcp" ? "standby" : "ephemeral",
      ramMb: clean.ramMb ?? null,
      vramMb: clean.vramMb ?? null,
      spawn: kind === "mcp",
      coldMs: clean.coldLoadMs ?? null,
    },
    tools: [],
    commands: [],
    runnable: clean.installed !== false,
    enabled: true,
    installed: clean.installed !== false,
    facts: clean,
  };
}

/**
 * Billing firewall at the index: a paid or unknown-cost cloud model is not listed until paid
 * access is on. Local rows and every other kind are never hidden here.
 */
function billingVisible(row, paidAccess) {
  if (row.kind !== "model-cloud") return true;
  if (paidAccess) return true;
  return row.facts?.costClass === "free";
}

module.exports = {
  SNAPSHOT_FILE,
  SCAN_VERSION,
  KINDS,
  FACT_KINDS,
  KIND_BY_TREE,
  RUNNABLE_NAMES,
  ACTIVATION_PREFIXES,
  COST_CLASSES,
  sha1,
  isNoisePath,
  fingerprintRoot,
  treeSignature,
  fileToken,
  readSnapshot,
  writeSnapshot,
  writeSnapshotAsync,
  normalizeActivates,
  deriveActivates,
  normalizeNames,
  deriveCost,
  rowOfItem,
  factRow,
  billingVisible,
};
