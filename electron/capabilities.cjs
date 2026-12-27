// FRIDAY · capability discovery (manifest-driven).
//
// One canonical discovery pass over every capability tree — agents, skills,
// tools, modules, plugins, workflows, models — in BOTH the application folder
// and the selected workspace root. A capability is either:
//
//   <tree>/<segment>/<name>/manifest.json     (folder capability)
//   <tree>/manifests/<name>.json              (flat manifest)
//
// Drop a folder + manifest in the right place and it shows up at the next boot
// (or immediately, because the tree folders are watched) — no UI code changes,
// no registry edits. Enabled state lives in <workspace>/config/capabilities.json
// so a toggle survives a restart.
const fs = require("fs");
const path = require("path");

/**
 * Real path containment. A string prefix test would accept a sibling folder
 * whose name merely starts with the workspace name, so the relative path
 * between the two is checked instead.
 */
function contains(base, target) {
  const rel = path.relative(path.resolve(base), path.resolve(target));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

// Capability trees come from the ONE structure contract shared with
// core/discovery.ts, friday-paths and workspace verification — one definition,
// no second registry that could disagree about segments or manifest names.
const {
  TREES,
  FORMER_HOMES,
  SHIPPED_HOME,
  isOwnerSegment,
  shippedIdOf,
  formerIdOf,
} = require("./friday-contract.cjs");
const packShape = require("./pack-shape.cjs");
const { boundedInit } = require("./net-fetch.cjs");
const safeWrite = require("./safe-write.cjs");
const builtinsSync = require("./builtins-sync.cjs");
const idx = require("./capability-index.cjs");
const { drain, runSliced } = require("./slice.cjs");
const { isUnsafeSegment } = require("./archive-safe.cjs");
const { lazyModule } = require("./lazy-module.cjs");
const fridayPaths = lazyModule(() => require("./friday-paths.cjs"));
const trust = require("./capability-trust.cjs");
// Loaded when used: `npm run update:root` loads this file through the importer, also in a folder where a cut update left the
// files of two versions side by side, and it must reach the step that puts the old ones back.
const legacy = lazyModule(() => require("./legacy-items.cjs"));
const migrations = lazyModule(() => require("./data-migrations.cjs"));

// The table of kinds and the life cycle read this file too, so they are loaded at the first use.
const workflowModel = lazyModule(() => require("./workflow-model.cjs"));
const packSteps = (...args) => workflowModel.packSteps(...args);
const packSchedule = (...args) => workflowModel.packSchedule(...args);
const workflows = lazyModule(() => require("./workflows.cjs"));
const kinds = lazyModule(() => require("./capability-kinds.cjs"));
const lifecycle = lazyModule(() => require("./tool-lifecycle.cjs"));
const toolPack = lazyModule(() => require("./tool-pack.cjs"));
const runLog = lazyModule(() => require("./capability-runs.cjs"));

const RISKS = new Set(["safe", "write", "exec"]);
const RISK_RANK = { safe: 0, write: 1, exec: 2 };
/** The higher of two tiers; an unknown tier counts as exec. */
const maxRisk = (a, b) => {
  const top = (RISK_RANK[a] ?? 2) >= (RISK_RANK[b] ?? 2) ? a : b;
  return RISKS.has(top) ? top : "exec";
};
/** A declared tier: missing reads as safe (as before), anything unknown as exec. */
const tierOf = (value) =>
  value == null || value === "" ? "safe" : RISKS.has(String(value)) ? String(value) : "exec";
const STATE_FILE = path.join("config", "capabilities.json");

function readJson(file) {
  try {
    // A UTF-8 byte order mark (an editor's save) is not content.
    return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return null;
  }
}

/**
 * The manifests of the last scans, by file. One changed file makes the index stale as a whole, and a start writes many:
 * the next scan then opens only what changed, by the same marks (size, times, inode) the index itself is validated by.
 */
const manifestCache = new Map();
const MANIFESTS_KEPT = 5000;

/** The parsed manifest and the hash of its bytes, read once. `value` is null when it does not parse. */
function readJsonHashed(file) {
  try {
    const stat = fs.statSync(file);
    const stamp = `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}:${stat.ino}`;
    const held = manifestCache.get(file);
    if (held?.stamp === stamp) return held.read;
    const raw = fs.readFileSync(file, "utf8");
    const read = { value: JSON.parse(raw.replace(/^\uFEFF/, "")), hash: idx.sha1(raw) };
    if (manifestCache.size >= MANIFESTS_KEPT) manifestCache.clear();
    manifestCache.set(file, { stamp, read });
    return read;
  } catch {
    manifestCache.delete(file);
    return { value: null, hash: null };
  }
}

function writeJson(file, value) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, "utf8");
    return true;
  } catch {
    return false;
  }
}

function overridesFile(workspaceRoot) {
  return path.join(workspaceRoot, STATE_FILE);
}

function readOverrides(workspaceRoot) {
  if (!workspaceRoot) return {};
  return readStateFile(workspaceRoot).value;
}

// config/capabilities.json is the owner's record. Schema 1 (no `schema` key) is
// a flat id -> boolean toggle map. Schema 2 keeps that map unchanged and adds
// records beside it: forks, removedBuiltins and lastBuiltins. Migration is
// forward only; a file from a newer FRIDAY is never rewritten.
const STATE_SCHEMA = 2;
const RESERVED_KEYS = new Set([
  "schema",
  "forks",
  "removedBuiltins",
  "lastBuiltins",
  "prunedToggles",
  "_toolsSchema",
]);
const PROVENANCE = new Set(["user", "import", "marketplace", "forge", "release-content"]);
/** Where a pack came from when the owner did not write it: it may not reach the kernel. */
const UNTRUSTED_PROVENANCE = new Set(["import", "marketplace", "forge"]);
/** What a pack body may say about itself; every other mark needs a trusted caller. */
const BODY_PROVENANCE = new Set(["forge"]);
const isPlain = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const own = (object, key) => Object.prototype.hasOwnProperty.call(object || {}, key);

/**
 * `{ exists, readable, value, source }`; `value` is `{}` when the file is missing or damaged
 * beyond repair. A truncated or damaged file is read from its `.bak` (the previous good body
 * the atomic writer keeps); `source` says "backup" then. `readable: false` means neither
 * body parses: no writer may then build a new record from `{}`. A main file that is missing
 * while a good `.bak` is there (a move or a cleanup took the main) reads from the backup too.
 */
function readStateFile(workspaceRoot) {
  const file = overridesFile(workspaceRoot);
  if (!fs.existsSync(file)) {
    const kept = readJson(`${file}.bak`);
    return isPlain(kept)
      ? { exists: true, readable: true, source: "backup", value: kept }
      : { exists: false, readable: true, value: {} };
  }
  const main = readJson(file);
  if (isPlain(main)) return { exists: true, readable: true, source: "file", value: main };
  const backup = readJson(`${file}.bak`);
  return isPlain(backup)
    ? { exists: true, readable: true, source: "backup", value: backup }
    : { exists: true, readable: false, source: "none", value: {} };
}

/** The schema-2 shape of a record, toggles untouched. Pure; a newer schema is returned as it is. */
function upgradeState(raw) {
  const source = isPlain(raw) ? raw : {};
  if (Number(source.schema) > STATE_SCHEMA) return source;
  const {
    schema: _schema,
    forks,
    removedBuiltins,
    lastBuiltins,
    prunedToggles,
    ...toggles
  } = source;
  return {
    schema: STATE_SCHEMA,
    ...toggles,
    forks: isPlain(forks) ? forks : {},
    removedBuiltins: isPlain(removedBuiltins) ? removedBuiltins : {},
    ...(isPlain(lastBuiltins) ? { lastBuiltins } : {}),
    ...(isPlain(prunedToggles) && Object.keys(prunedToggles).length ? { prunedToggles } : {}),
  };
}

/** Atomic JSON write that keeps the previous body as `<file>.bak`. */
function writeAtomic(file, value) {
  try {
    safeWrite.writeJsonSafe(file, value);
    return true;
  } catch {
    return false;
  }
}

function writeState(workspaceRoot, state) {
  return writeAtomic(overridesFile(workspaceRoot), state);
}

/**
 * The one way to change the owner's record: read it (through the .bak), let `mutate` edit the
 * value (return `false` for "nothing to write"), write it atomically. A record that cannot be
 * read, or that a newer FRIDAY wrote, is never rebuilt from `{}` and never rewritten, so a
 * truncated file cannot cost the forks and tombstones it holds. `mutate` may return a plain
 * object to be written instead of the edited value (the boot sync builds a whole new record);
 * `write` is injectable for tests.
 */
function editState(workspaceRoot, mutate, { write = writeState } = {}) {
  const current = readStateFile(workspaceRoot);
  if (current.exists && !current.readable)
    return {
      ok: false,
      error: "config/capabilities.json is damaged and has no backup, so it was not changed",
    };
  if (Number(current.value.schema) > STATE_SCHEMA)
    return {
      ok: false,
      error: "config/capabilities.json is from a newer FRIDAY and was not changed",
    };
  const edited = mutate(current.value);
  if (edited === false) return { ok: true, changed: false };
  // The first record of a workspace starts the trust record beside it: from here on nothing is taken over from old days.
  if (!current.exists && !trust.read(workspaceRoot).exists) trust.edit(workspaceRoot, () => true);
  return write(workspaceRoot, isPlain(edited) ? edited : current.value)
    ? { ok: true, changed: true }
    : { ok: false, error: "could not write config/capabilities.json" };
}

/** v1 to v2, once. Never creates a file, never downgrades, never touches a damaged one. */
function migrateState(workspaceRoot) {
  if (!workspaceRoot) return { ok: false, migrated: false, reason: "no-root" };
  const current = readStateFile(workspaceRoot);
  if (!current.exists) return { ok: true, migrated: false, reason: "none" };
  if (!current.readable) return { ok: false, migrated: false, reason: "unreadable" };
  if (Number(current.value.schema) >= STATE_SCHEMA)
    return { ok: true, migrated: false, reason: "current" };
  const edited = editState(workspaceRoot, (value) => upgradeState(value));
  return edited.ok
    ? { ok: true, migrated: true, from: 1 }
    : { ok: false, migrated: false, reason: "write" };
}

/**
 * Real install state for one discovered capability.
 *
 * "Installed" is never just "the folder exists": the manifest must parse, the
 * entry file it declares must be on disk, and every capability it depends on
 * (manifest `requires: ["tree/segment/name", …]`) must itself be present.
 */
function entryExists(target, entry, roots) {
  if (!entry) return true;
  if (fs.existsSync(path.join(target, entry))) return true;
  const file = String(entry).split("#")[0];
  if (!file) return false;
  return (roots || []).some((root) => root && fs.existsSync(path.join(root, file)));
}

function health(tree, segment, target, manifest, manifestFile, roots) {
  const problems = [];
  if (!manifest) problems.push("no manifest");
  const entry = manifest && manifest.entry ? String(manifest.entry) : null;
  const isFolder = manifestFile !== target;
  if (entry && isFolder && !entryExists(target, entry, roots))
    problems.push(`missing entry ${entry}`);
  const requires = Array.isArray(manifest && manifest.requires)
    ? manifest.requires.map(String)
    : [];
  const missingDeps = requires.filter(
    (dep) => !roots.some((root) => root && fs.existsSync(path.join(root, ...dep.split("/")))),
  );
  for (const dep of missingDeps) problems.push(`missing dependency ${dep}`);
  return {
    requires,
    missingDependencies: missingDeps,
    problems,
    healthy: problems.length === 0,
  };
}

function packSkills(m) {
  const nested = m && m.manifest && Array.isArray(m.manifest.skills) ? m.manifest.skills : [];
  const top = Array.isArray(m && m.skills) ? m.skills : nested;
  return top.map(String).filter(Boolean);
}

function packWorkflows(m) {
  const nested = m && m.manifest && Array.isArray(m.manifest.workflows) ? m.manifest.workflows : [];
  const top = Array.isArray(m && m.workflows) ? m.workflows : nested;
  return top.map(String).filter(Boolean);
}

function packRole(m) {
  if (m && m.role) return String(m.role);
  if (m && m.manifest && m.manifest.role) return String(m.manifest.role);
  return "";
}

/* ------------------------------------------------------------- tool actions */
// A tool pack (tools/<category>/<slug>/tool.json) is a toolkit of named actions. Schema 2
// declares them in an `actions` map; a schema-1 pack is read as one action, `run`. Each action
// carries its own tier, its default (on, ask or off) and its parameter schema, and legacy ids
// reach their new home through the toolkit's `aliases`. The owner's switches live in the same
// record as every other toggle: `<toolkitId>` and `<toolkitId>#<action>`.

const ACTION_DEFAULTS = new Set(["on", "ask", "off"]);
const ACTION_NAME = /^[a-z][a-z0-9_]{0,47}$/;
/** Keys the runtime adds to every call; they are never part of an action's parameters. */
const RUNTIME_KEYS = Object.freeze(["root", "probe", "previous", "prompt"]);

const plainCopy = (value) => {
  try {
    return isPlain(value) ? JSON.parse(JSON.stringify(value)) : null;
  } catch {
    return null;
  }
};

/** The default an action of this tier may have: exec is always off, write never plain on. */
function clampDefault(risk, wanted, sensitive) {
  if (sensitive || risk === "exec") return "off";
  const value = ACTION_DEFAULTS.has(wanted) ? wanted : risk === "write" ? "ask" : "on";
  if (value === "off") return "off";
  return risk === "write" ? "ask" : "on";
}

/** Schema-1 `inputs` as a loose parameter schema (no type is known, extra keys pass). */
function looseParams(inputs) {
  const properties = {};
  for (const name of Array.isArray(inputs) ? inputs : []) {
    const key = String(name || "").trim();
    if (key && !NOT_AN_ID.has(key)) properties[key] = {};
  }
  return { type: "object", properties, loose: true };
}

/** The `presetByInput` rule of an alias: one input value picks the action (and its preset). */
function normalizePresetByInput(raw) {
  if (!isPlain(raw)) return null;
  const input = String(raw.input || raw.key || raw.field || "").trim();
  const table = isPlain(raw.map) ? raw.map : isPlain(raw.cases) ? raw.cases : raw.values;
  if (!input || !isPlain(table)) return null;
  const map = {};
  for (const [value, target] of Object.entries(table)) {
    if (NOT_AN_ID.has(value)) continue;
    if (typeof target === "string" && target) map[value] = { action: target, preset: {} };
    else if (isPlain(target) && target.action)
      map[value] = { action: String(target.action), preset: plainCopy(target.preset) || {} };
  }
  const fallback = raw.default == null ? null : String(raw.default);
  return Object.keys(map).length ? { input, map, default: fallback } : null;
}

const BIN_NAME = /^[A-Za-z0-9._+-]{1,64}$/;
const PY_MODULE = /^[A-Za-z_][A-Za-z0-9_.]{0,63}$/;
const SECRET_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const PLATFORMS = new Set(["win32", "darwin", "linux"]);

/**
 * What an action needs on this PC (manifest v2 `requires`): `{ bins: [{ bin, catalogId }], python: [module],
 * platform: ["win32"], network, secrets: [id] }`, or null when nothing is declared. `catalogId` names the Install
 * Manager row (config/agent-toolkit.json) that brings the program. An array `requires` is the older pack-dependency
 * list (read by `health`), not this.
 */
function normalizeRequires(raw) {
  if (!isPlain(raw)) return null;
  const out = {};
  const binList = (list) => {
    const bins = [];
    for (const entry of list) {
      const bin = typeof entry === "string" ? entry : isPlain(entry) ? String(entry.bin || "") : "";
      if (!BIN_NAME.test(bin)) continue;
      const catalogId =
        isPlain(entry) && typeof entry.catalogId === "string" && entry.catalogId.trim()
          ? entry.catalogId.trim().slice(0, 80)
          : null;
      if (!bins.some((have) => have.bin === bin)) bins.push({ bin, catalogId });
    }
    return bins.slice(0, 8);
  };
  if (Array.isArray(raw.bins)) out.bins = binList(raw.bins);
  // "Either one": the action runs when at least one of these programs is on this PC (Pandoc or LibreOffice).
  if (Array.isArray(raw.anyBins)) {
    const any = binList(raw.anyBins);
    if (any.length) out.anyBins = any;
  }
  if (Array.isArray(raw.python))
    out.python = [...new Set(raw.python.map(String).filter((mod) => PY_MODULE.test(mod)))].slice(
      0,
      16,
    );
  if (Array.isArray(raw.platform))
    out.platform = [...new Set(raw.platform.map(String).filter((name) => PLATFORMS.has(name)))];
  if (typeof raw.network === "boolean") out.network = raw.network;
  if (Array.isArray(raw.secrets))
    out.secrets = [...new Set(raw.secrets.map(String).filter((id) => SECRET_ID.test(id)))].slice(
      0,
      8,
    );
  return Object.keys(out).length ? out : null;
}

/** An action's own `requires` over its toolkit's: each key the action declares replaces the toolkit's key. */
function mergeRequires(toolkit, action) {
  if (!toolkit && !action) return null;
  return { ...(toolkit || {}), ...(action || {}) };
}

/** Example sentences for the router and "Ask FRIDAY", each once. An action needs a few; an item with one door carries those of three languages. */
function normalizePhrases(raw, max = 16) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const entry of raw) {
    const text = String(entry == null ? "" : entry)
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 160);
    if (text && !out.includes(text)) out.push(text);
    if (out.length >= max) break;
  }
  return out;
}

/** `{ timeoutMs, maxOutputChars }` an action runs within (tools.cjs enforces them), or null. */
function normalizeLimits(raw, fallback = null) {
  const base = fallback ? { ...fallback } : {};
  if (isPlain(raw)) {
    const timeoutMs = Number(raw.timeoutMs);
    if (Number.isFinite(timeoutMs) && timeoutMs > 0)
      base.timeoutMs = Math.round(Math.min(Math.max(timeoutMs, 1000), 30 * 60_000));
    const maxOutputChars = Number(raw.maxOutputChars);
    if (Number.isFinite(maxOutputChars) && maxOutputChars > 0)
      base.maxOutputChars = Math.round(Math.min(Math.max(maxOutputChars, 1000), 8_000_000));
  }
  return Object.keys(base).length ? base : null;
}

/**
 * The actions and aliases of one tool manifest. `trustKernel` is false for a pack that came from
 * outside (an import, the marketplace, a forge): such a pack can never name a kernel tool, as its
 * own action or as a mirror, and never claims a legacy id as an alias.
 */
function parseToolSpec(m, { trustKernel = true } = {}) {
  const manifest = m || {};
  const toolkitPrompt = String(manifest.approvalPrompt || "").trim();
  const toolkitRequires = normalizeRequires(manifest.requires);
  const toolkitLimits = normalizeLimits(manifest.limits);
  const actions = [];
  const declared = isPlain(manifest.actions) ? manifest.actions : null;
  if (declared) {
    for (const [rawName, rawAction] of Object.entries(declared)) {
      const name = String(rawName || "").trim();
      if (!ACTION_NAME.test(name) || !isPlain(rawAction)) continue;
      const risk = tierOf(rawAction.risk ?? manifest.risk);
      const sensitive = rawAction.sensitive === true;
      const params = plainCopy(rawAction.params) || {
        type: "object",
        properties: {},
        additionalProperties: false,
      };
      actions.push({
        name,
        summary: String(rawAction.summary || rawAction.description || name),
        description: String(rawAction.description || rawAction.summary || ""),
        risk,
        default: clampDefault(risk, rawAction.default, sensitive),
        sensitive,
        keywords: Array.isArray(rawAction.keywords)
          ? rawAction.keywords.map(String).slice(0, 24)
          : [],
        kernelTool:
          trustKernel && typeof rawAction.kernelTool === "string" && rawAction.kernelTool
            ? rawAction.kernelTool
            : null,
        mirrors:
          trustKernel && Array.isArray(rawAction.mirrors)
            ? rawAction.mirrors.map(String).filter(Boolean)
            : [],
        params,
        example: plainCopy(rawAction.example),
        approvalPrompt: String(rawAction.approvalPrompt || toolkitPrompt || "").trim(),
        ...actionExtras(manifest, rawAction, toolkitRequires, toolkitLimits),
      });
    }
  } else {
    // Schema 1: the whole pack is one action. Its default follows the manifest's `enabled`.
    const risk = tierOf(manifest.risk);
    const selfTest = isPlain(manifest.selfTest) ? manifest.selfTest : null;
    actions.push({
      name: "run",
      summary: String(manifest.summary || manifest.description || manifest.name || "run"),
      description: String(manifest.description || manifest.summary || ""),
      risk,
      default: manifest.enabled === false ? "off" : clampDefault(risk, undefined, false),
      sensitive: false,
      keywords: [],
      kernelTool:
        trustKernel && typeof manifest.kernelTool === "string" && manifest.kernelTool
          ? manifest.kernelTool
          : null,
      mirrors: [],
      params: looseParams(manifest.inputs),
      example: selfTest ? plainCopy(selfTest.input) : null,
      approvalPrompt: toolkitPrompt,
      ...actionExtras(manifest, {}, toolkitRequires, toolkitLimits),
    });
  }
  const names = new Set(actions.map((action) => action.name));
  const aliases = {};
  if (trustKernel && isPlain(manifest.aliases)) {
    for (const [legacy, rawAlias] of Object.entries(manifest.aliases)) {
      const key = String(legacy || "").trim();
      if (!key.startsWith("tools/") || NOT_AN_ID.has(key) || RESERVED_KEYS.has(key)) continue;
      const alias = isPlain(rawAlias) ? rawAlias : { action: rawAlias };
      const action = alias.action == null ? null : String(alias.action);
      const presetByInput = normalizePresetByInput(alias.presetByInput);
      if (action && !names.has(action)) continue;
      if (!action && !presetByInput) continue;
      aliases[key] = { action, preset: plainCopy(alias.preset) || {}, presetByInput };
    }
  }
  return {
    schema: declared ? 2 : 1,
    actions,
    aliases,
    requires: toolkitRequires,
    limits: toolkitLimits,
  };
}

/**
 * The manifest v2 flags of one action: `requires` (its own keys over the toolkit's), `private` (the output is shown
 * to the owner only, never to a model or a log), `network` (it reaches the internet), `phrases` and `limits`.
 */
function actionExtras(manifest, rawAction, toolkitRequires, toolkitLimits) {
  const requires = mergeRequires(toolkitRequires, normalizeRequires(rawAction.requires));
  const network =
    rawAction.network === true ||
    (rawAction.network !== false && manifest.network === true) ||
    Boolean(requires && requires.network === true);
  return {
    requires,
    private: rawAction.private === true,
    network,
    phrases: normalizePhrases(rawAction.phrases),
    limits: normalizeLimits(rawAction.limits, toolkitLimits),
    secretParams: normalizeSecretParams(rawAction),
  };
}

/**
 * The parameters of an action that carry a secret the owner types (a PDF password): `secretParams` names them, and
 * only names of real parameters count. Their values are masked in the approval question and never reach a log.
 */
function normalizeSecretParams(rawAction) {
  if (!Array.isArray(rawAction.secretParams)) return [];
  const properties =
    isPlain(rawAction.params) && isPlain(rawAction.params.properties)
      ? rawAction.params.properties
      : {};
  return [
    ...new Set(
      rawAction.secretParams
        .map(String)
        .filter((name) => Object.prototype.hasOwnProperty.call(properties, name)),
    ),
  ].slice(0, 8);
}

/* Kernel tiers, as the kernel reports them (`tool.list`). Main pushes them in once the kernel is
 * up; until then an action backed by a kernel tool counts as exec. */
const kernelRisk = { map: new Map(), version: 0 };

/** `{ name: tier }` or `[{ name, risk }]` from kernel `tool.list`. Returns how many were kept. */
function setKernelRisk(entries) {
  const next = new Map();
  const list = Array.isArray(entries)
    ? entries
    : isPlain(entries)
      ? Object.entries(entries).map(([name, risk]) => ({ name, risk }))
      : [];
  for (const entry of list) {
    const name = String(entry?.name || "");
    const risk = String(entry?.risk || "");
    if (name && RISKS.has(risk)) next.set(name, risk);
  }
  const changed =
    next.size !== kernelRisk.map.size ||
    [...next].some(([name, risk]) => kernelRisk.map.get(name) !== risk);
  if (changed) {
    kernelRisk.map = next;
    kernelRisk.version += 1;
  }
  return next.size;
}

/** Bumps each time the kernel's reported tiers change, so callers know to re-read effective tiers. */
function kernelRiskVersion() {
  return kernelRisk.version;
}

/** An action's tier once its kernel tool is counted: max(declared, kernel), exec if unknown. */
function effectiveRiskOf(action) {
  if (!action) return "exec";
  if (!action.kernelTool) return tierOf(action.risk);
  return maxRisk(tierOf(action.risk), kernelRisk.map.get(action.kernelTool) || "exec");
}

/** The legacy keys of a toolkit that point at one action. */
function legacyKeysFor(item, actionName) {
  const aliases = item && isPlain(item.aliasTargets) ? item.aliasTargets : {};
  return Object.keys(aliases).filter((key) => aliases[key] === actionName);
}

/**
 * The resolved state of every action of a tool item under the owner's record:
 * `{ name, enabled, effectiveRisk, default, sensitive, … }`. Precedence: the action's own key,
 * then a toolkit-wide off, then (for a record not yet migrated) the legacy ids that point at
 * the action, then the action's default. A toolkit-wide on never enables an action whose
 * default is off: that takes the action's own switch.
 */
function actionState(item, overrides = {}) {
  const record = isPlain(overrides) ? overrides : {};
  const spec = item && Array.isArray(item.actions) ? item.actions : [];
  const id = String(item?.id || "");
  const single = item?.toolSchema === 1;
  return spec.map((action) => {
    const effectiveRisk = effectiveRiskOf(action);
    const own = record[`${id}#${action.name}`];
    let enabled;
    let source;
    if (typeof own === "boolean") {
      enabled = own;
      source = "action";
    } else if (record[id] === false) {
      enabled = false;
      source = "toolkit";
    } else if (single && record[id] === true) {
      // A schema-1 pack is one action: its old on switch still means on.
      enabled = true;
      source = "toolkit";
    } else {
      const legacy = legacyKeysFor(item, action.name)
        .map((key) => record[key])
        .filter((value) => typeof value === "boolean");
      const merged = legacy.length ? mergeLegacy(legacy, effectiveRisk, action.sensitive) : null;
      if (typeof merged === "boolean") {
        enabled = merged;
        source = "legacy";
      } else {
        enabled = action.default !== "off";
        source = "default";
      }
    }
    return {
      ...action,
      key: `${id}#${action.name}`,
      enabled,
      source,
      effectiveRisk,
    };
  });
}

/**
 * Several legacy switches folded into one action: for a safe action any on wins; for write and
 * exec it is on only when every legacy switch was on; a sensitive action is never switched on
 * by a migration. `null` means "no opinion" (the default applies).
 */
function mergeLegacy(values, risk, sensitive) {
  if (!values.length) return null;
  const anyOn = values.some(Boolean);
  const allOn = values.every(Boolean);
  if (sensitive) return allOn ? null : false;
  if (risk === "safe") return anyOn;
  return allOn;
}

/** "on", "asks", "partly" or "off" for a toolkit's resolved actions. */
function stateSummaryOf(actions) {
  const on = actions.filter((action) => action.enabled);
  if (!on.length) return "off";
  if (on.length < actions.length) return "partly";
  return on.some((action) => action.effectiveRisk !== "safe") ? "asks" : "on";
}

/** A tool item with its actions resolved against the owner's record. */
function decorateTool(item, overrides) {
  const actions = actionState(item, overrides);
  const risk = actions.reduce((tier, action) => maxRisk(tier, action.effectiveRisk), "safe");
  return {
    ...item,
    actions,
    risk: actions.length ? risk : item.risk,
    enabled: actions.some((action) => action.enabled),
    stateSummary: stateSummaryOf(actions),
    // False until the kernel has named its tool tiers: the Tools page shows "Reading kernel tiers…" for a
    // kernel-backed action instead of the exec placeholder.
    kernelTiersKnown: kernelRisk.version > 0,
  };
}

/** The item made from a manifest that is still the same object: everything a manifest alone decides stays. */
const madeItems = new WeakMap();

/** What of an item the disk around its manifest decides, read at every scan. */
function itemState(tree, segment, target, manifest, manifestFile, roots) {
  const state = health(tree, segment, target, manifest, manifestFile, roots);
  let updatedAt = 0;
  try {
    updatedAt = fs.statSync(target).mtimeMs;
  } catch {
    /* gone since the folder was listed */
  }
  return {
    needs: needsOf(manifest || {}, state.missingDependencies),
    requires: state.requires,
    missingDependencies: state.missingDependencies,
    problems: state.problems,
    healthy: state.healthy,
    // detected + registered + dependency-checked + health-checked
    installed: Boolean(manifest) && state.healthy,
    updatedAt,
  };
}

function normalize(tree, segment, id, target, manifestFile, manifest, origin, roots = [], hash) {
  const live = itemState(tree, segment, target, manifest, manifestFile, roots);
  const place = [origin, id, segment, target, manifestFile].join("|");
  const held = manifest && madeItems.get(manifest);
  if (held?.place === place) {
    const same = Object.keys(live).every(
      (key) => JSON.stringify(held.item[key]) === JSON.stringify(live[key]),
    );
    if (!same) held.item = { ...held.item, ...live };
    return held.item;
  }
  const item = itemOf(tree, segment, id, target, manifestFile, manifest, origin, live, hash);
  if (manifest) madeItems.set(manifest, { place, item });
  return item;
}

function itemOf(
  tree,
  segment,
  id,
  target,
  manifestFile,
  manifest,
  origin,
  live,
  manifestHash = null,
) {
  const m = manifest || {};
  // A pack in the owner's workspace that does not stand in for a built-in may not name kernel
  // tools: its code runs in the sandbox, never through the kernel. A fork or override of a
  // built-in keeps them (the kernel still checks its own tier, token and argument policy).
  const toolSpec =
    tree === "tools"
      ? parseToolSpec(m, {
          trustKernel: origin !== "workspace" || !UNTRUSTED_PROVENANCE.has(m.provenance),
        })
      : null;
  const risk = toolSpec
    ? toolSpec.actions.reduce((tier, action) => maxRisk(tier, action.risk), "safe")
    : tree === "modules" && isPlain(m.actions)
      ? Object.values(m.actions).reduce(
          (tier, action) => maxRisk(tier, tierOf(action?.risk)),
          tierOf(m.risk),
        )
      : tierOf(m.risk);
  const plainName = String(m.name || path.basename(target, path.extname(target)));
  // A module is an app with a title of its own; its `name` is often only the folder's.
  const name =
    tree === "modules" && m.title && /^[a-z0-9._-]+$/.test(plainName) ? String(m.title) : plainName;
  const said = saidByManifest(tree, m, origin);
  // Up to 1.3.5.7 it lay in a folder of the owner's: that id finds it for good (friday-contract.cjs FORMER_HOMES).
  const former = formerIdOf(id);
  if (former && !said.aliases.includes(former)) said.aliases.push(former);
  // What came from outside may have other names of its own, never the id of something else.
  if (
    origin === "workspace" &&
    UNTRUSTED_PROVENANCE.has(m.provenance) &&
    Array.isArray(said.aliases)
  )
    said.aliases = said.aliases.filter((name) => !name.includes("/"));
  // A hook is a name, or { hook, when } (the filters are read by electron/plugins.cjs from the manifest file).
  const hooks = Array.isArray(m.hooks)
    ? m.hooks.map((h) => String(h && typeof h === "object" ? h.hook : h))
    : [];
  const schedule = packSchedule(m);
  return {
    id,
    tree,
    segment,
    origin, // "app" (shipped) or "workspace" (user-installed)
    name,
    version: m.version == null ? null : String(m.version),
    summary: String(m.summary || m.description || ""),
    description: String(m.description || m.summary || ""),
    category: String(m.category || segment),
    path: target,
    manifestFile,
    entry: m.entry == null ? null : String(m.entry),
    role: packRole(m),
    skills: packSkills(m),
    workflows: packWorkflows(m),
    permissions: Array.isArray(m.permissions)
      ? m.permissions.map(String)
      : Array.isArray(m.capabilities)
        ? m.capabilities.map(String)
        : [],
    hooks,
    steps: tree === "workflows" ? [] : packSteps(m),
    schedule,
    // Registry facts (capability-index.cjs): the hash of the manifest bytes, what wakes the item,
    // the tools and commands it declares, and what it costs while running. All of it is read from
    // the manifest or derived from the kind, so no shipped manifest has to change.
    manifestHash,
    activates:
      idx.normalizeActivates(m.activates) ||
      idx.deriveActivates({
        tree,
        id,
        name,
        hooks,
        schedule,
        category: String(m.category || segment),
      }),
    tools: idx.normalizeNames(m.tools),
    commands: idx.normalizeNames(m.commands),
    cost: idx.deriveCost(tree, m),
    inputs: Array.isArray(m.inputs)
      ? m.inputs
          .map((input) => String(isPlain(input) ? input.name || input.id || "" : input))
          .filter(Boolean)
      : [],
    approvalPrompt: m.approvalPrompt == null ? "" : String(m.approvalPrompt),
    // What a workflow is made of: its steps, inputs, triggers and what happens when it fails (workflow-model.cjs).
    ...(tree === "workflows" ? workflowModel.workflowFields(m) : {}),
    uiPage: m.ui && typeof m.ui === "object" && !Array.isArray(m.ui) ? String(m.ui.page || "") : "",
    uiIcon: m.ui && typeof m.ui === "object" && !Array.isArray(m.ui) ? String(m.ui.icon || "") : "",
    keywords: Array.isArray(m.keywords) ? m.keywords.map(String).slice(0, 24) : [],
    risk,
    editable: origin === "workspace",
    ...said,
    // Written by an install of FRIDAY's, in a workspace that is also the program folder (a checkout).
    ...(origin === "workspace" && (Number(m.installedAt) || PROVENANCE.has(m.provenance))
      ? { added: true }
      : {}),
    // Who put a workspace item there; a missing value reads as the owner's own.
    provenance:
      origin === "workspace" ? (PROVENANCE.has(m.provenance) ? m.provenance : "user") : null,
    enabled: m.enabled !== false,
    ...(toolSpec
      ? {
          toolSchema: toolSpec.schema,
          actions: toolSpec.actions,
          // Legacy id -> { action, preset, presetByInput }, as the manifest declares it.
          aliases: toolSpec.aliases,
          aliasTargets: Object.fromEntries(
            Object.entries(toolSpec.aliases)
              .filter(([, alias]) => alias.action)
              .map(([key, alias]) => [key, alias.action]),
          ),
          verification: verificationOf(m.verification),
          // What the whole toolkit needs (manifest v2 `requires` object); each action carries its merged copy.
          toolRequires: toolSpec.requires,
          toolLimits: toolSpec.limits,
        }
      : {}),
    configured: Boolean(manifest),
    ...live,
  };
}

const words = (value, max = 24) =>
  Array.isArray(value)
    ? value
        .filter((entry) => typeof entry === "string" && entry.trim())
        .map((entry) => entry.trim().slice(0, 120))
        .slice(0, max)
    : [];

const onPath = new Map();
/** Is a program of this name on this PC's PATH? Asked once a minute at most. */
function programHere(name) {
  const hit = onPath.get(name);
  if (hit && Date.now() - hit.at < 60_000) return hit.here;
  const ends =
    process.platform === "win32"
      ? ["", ...String(process.env.PATHEXT || ".EXE;.CMD;.BAT").split(";")]
      : [""];
  const here = String(process.env.PATH || "")
    .split(path.delimiter)
    .filter(Boolean)
    .some((dir) => ends.some((end) => fs.existsSync(path.join(dir, `${name}${end}`))));
  onPath.set(name, { at: Date.now(), here });
  return here;
}

/** The tools of a plugin manifest, whether it lists them or names them. */
const partsOf = (value) =>
  (Array.isArray(value) ? value : isPlain(value) ? Object.values(value) : []).filter(isPlain);

/**
 * The words every kind of item is found by, as its manifest says them: other names (`aliases`; a tool keeps its own map),
 * example phrases and trigger words. What it needs that is not here (`needs`) is `needsOf`.
 */
function saidByManifest(tree, m, origin) {
  return {
    // A big item may stand for dozens of small ones of before; `replaces` are those that shipped switched on.
    ...(tree === "tools"
      ? {}
      : {
          // A merged module says with each old id which of its actions that one is now.
          aliases: words(isPlain(m.aliases) ? Object.keys(m.aliases) : m.aliases, 200),
          ...(m.replaces ? { replaces: words(m.replaces, 200) } : {}),
        }),
    phrases: normalizePhrases(m.phrases, tree === "tools" ? 16 : 60),
    // A plugin is asked for by the sentences of its tools. Those run as tools while it is on; while it is off it is found
    // by them, and offered.
    ...(tree === "plugins"
      ? {
          toolPhrases: normalizePhrases(
            partsOf(m.tools).flatMap((part) => part.phrases || []),
            120,
          ),
        }
      : {}),
    // Works for other items and is no entry of its own on a page.
    ...(m.hidden === true ? { hidden: true } : {}),
    // FRIDAY's own advice of what to turn on first; a pack somebody else made cannot recommend itself.
    ...(m.recommended === true && origin === "app" ? { recommended: true } : {}),
    // Trigger words of the other kinds; what starts a workflow (a time, an event) is read by workflow-model.cjs above.
    ...(tree === "workflows" ? {} : { triggers: words(m.triggers, 80) }),
  };
}

/** What an item needs that is not on this PC: the other items it names, and programs. */
function needsOf(m, missing) {
  const programs = [
    ...words(m.requiresTools),
    ...(isPlain(m.requires)
      ? (normalizeRequires(m.requires)?.bins || []).map((row) => row.bin)
      : []),
  ];
  return [...missing, ...programs.filter((name) => BIN_NAME.test(name) && !programHere(name))];
}

/** What the last sandbox check of an installed pack found, kept with the pack. */
/** Statuses that say no check ran: it waits for one, he turned it on untested, or an update of FRIDAY placed it. */
const NOT_CHECKED = new Set(["", "pending", "owner", "release"]);

function verificationOf(raw) {
  if (!isPlain(raw)) return null;
  const status = String(raw.status || "");
  return {
    ok: status === "verified" ? true : NOT_CHECKED.has(status) ? null : false,
    status: status || null,
    error: raw.error == null ? null : String(raw.error).slice(-1200),
    at: Number(raw.at) || null,
  };
}

function readManifestIn(target, names, tree = "") {
  for (const candidate of names) {
    const file = path.join(target, candidate);
    const read = fs.existsSync(file) ? readJsonHashed(file) : { value: null, hash: null };
    if (read.value) return { manifestFile: file, manifest: read.value, manifestHash: read.hash };
  }
  // A skill in the open form is a folder with a SKILL.md and nothing else FRIDAY's own.
  if (tree === "skills" && fs.existsSync(path.join(target, "SKILL.md"))) {
    const found = kinds.manifestIn(target, tree);
    if (found.manifest)
      return {
        manifestFile: found.file,
        manifest: found.manifest,
        manifestHash: idx.sha1(found.raw),
      };
  }
  return { manifestFile: null, manifest: null, manifestHash: null };
}

const SKIP_SCAN = new Set(["node_modules", ".git", "__pycache__"]);

/*
 * The scans below are step generators (see slice.cjs): they yield after every folder or file they handle.
 * `scanRoot` runs them in place for callers that cannot wait, `scanRootAsync` in short slices for the start path.
 */
function* scanSegment(root, origin, tree, segment, names, roots = [root]) {
  const dir = path.join(root, tree, segment);
  const out = [];

  const walk = function* (base, relParts) {
    let entries = [];
    try {
      entries = fs.readdirSync(base, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || SKIP_SCAN.has(entry.name)) continue;
      yield;
      const target = path.join(base, entry.name);
      const rel = [...relParts, entry.name];
      const { manifestFile, manifest, manifestHash } = readManifestIn(target, names, tree);
      if (manifest) {
        out.push(
          normalize(
            tree,
            segment,
            `${tree}/${segment}/${rel.join("/")}`,
            target,
            manifestFile,
            manifest,
            origin,
            roots,
            manifestHash,
          ),
        );
        continue;
      }
      let children = [];
      try {
        children = fs.readdirSync(target, { withFileTypes: true });
      } catch {
        children = [];
      }
      const subdirs = children.filter((child) => child.isDirectory() && !SKIP_SCAN.has(child.name));
      if (subdirs.length) {
        yield* walk(target, rel);
        continue;
      }
      if (
        !fs.existsSync(path.join(target, "index.ts")) &&
        !fs.existsSync(path.join(target, "index.js"))
      ) {
        continue;
      }
      out.push(
        normalize(
          tree,
          segment,
          `${tree}/${segment}/${rel.join("/")}`,
          target,
          null,
          null,
          origin,
          roots,
        ),
      );
    }
  };

  yield* walk(dir, []);
  return out;
}

/**
 * The id of a flat `<tree>/manifests/<file>.json`. The path's id by default; the body may only
 * pick another name inside the same `<tree>/manifests/` namespace, and never a name that is
 * another file's path id or a reserved record key. So a flat manifest cannot claim a folder
 * item's id (`skills/core/<owner item>`), another flat file's id, or `forks`, and shadow it.
 * core/discovery.ts applies the same rule.
 */
function flatManifestId(tree, file, claimed, fileIds) {
  const prefix = `${tree}/manifests/`;
  const own = `${prefix}${path.basename(file, ".json")}`;
  const want = typeof claimed === "string" ? claimed : "";
  const name = want.slice(prefix.length);
  if (
    want.toLowerCase().startsWith(prefix) &&
    name &&
    !name.includes("/") &&
    !RESERVED_KEYS.has(want) &&
    !NOT_AN_ID.has(want) &&
    (want.toLowerCase() === own.toLowerCase() || !fileIds.has(want.toLowerCase()))
  )
    return want;
  return own;
}

function* scanManifestFolder(root, origin, tree, roots = [root]) {
  const dir = path.join(root, tree, "manifests");
  let files = [];
  try {
    files = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const out = [];
  const jsonFiles = files.filter((file) => file.toLowerCase().endsWith(".json"));
  const fileIds = new Set(
    jsonFiles.map((file) => `${tree}/manifests/${path.basename(file, ".json")}`.toLowerCase()),
  );
  for (const file of jsonFiles) {
    yield;
    const full = path.join(dir, file);
    const { value: manifest, hash } = readJsonHashed(full);
    if (!manifest) continue;
    const id = flatManifestId(tree, file, manifest.id, fileIds);
    out.push(normalize(tree, "manifests", id, full, full, manifest, origin, roots, hash));
  }
  return out;
}

/**
 * Shipped modules that live at modules/<name>/ (repo-import convention)
 * instead of modules/<segment>/<name>/. Kernel glob is one (or two) levels
 * of manifest.json; this scan is the matching Electron discovery so the
 * Modules page lists those packs. Known segment folders are skipped — they
 * are already walked by scanSegment.
 */
function* scanLooseModulePacks(root, origin, names, skipSegments, roots = [root]) {
  const dir = path.join(root, "modules");
  const skip = new Set([...(skipSegments || []), "manifests", ...SKIP_SCAN]);
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || skip.has(entry.name)) continue;
    yield;
    const target = path.join(dir, entry.name);
    const { manifestFile, manifest, manifestHash } = readManifestIn(target, names);
    if (!manifest) continue;
    const segment = String(manifest.category || entry.name);
    out.push(
      normalize(
        "modules",
        segment,
        `modules/${entry.name}`,
        target,
        manifestFile,
        manifest,
        origin,
        roots,
        manifestHash,
      ),
    );
  }
  return out;
}

/**
 * Full scan of one root, as steps. `shippedOnly` passes the owner's folders by: nothing that ships lies there, so what is in
 * them (when the program folder is the FRIDAY folder too) is his, or was left behind by an update.
 */
function* scanRootSteps(root, origin, roots = [root], { shippedOnly = false } = {}) {
  if (!root || !fs.existsSync(root)) return [];
  const out = [];
  for (const [tree, config] of Object.entries(TREES)) {
    for (const segment of config.segments)
      if (!shippedOnly || !isOwnerSegment(tree, segment))
        out.push(...(yield* scanSegment(root, origin, tree, segment, config.names, roots)));
    out.push(...(yield* scanManifestFolder(root, origin, tree, roots)));
    if (tree === "modules")
      out.push(
        ...(yield* scanLooseModulePacks(root, origin, config.names, config.segments, roots)),
      );
  }
  return out;
}

/** Full scan of one root. */
const scanRoot = (root, origin, roots, options) =>
  drain(scanRootSteps(root, origin, roots, options));

/** a > b for dotted numeric versions; false when either side is not one. */
function versionGreater(a, b) {
  const parse = (value) => {
    const match = /^v?(\d+(?:\.\d+){0,3})/.exec(String(value ?? "").trim());
    return match ? match[1].split(".").map(Number) : null;
  };
  const left = parse(a);
  const right = parse(b);
  if (!left || !right) return false;
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const diff = (left[i] || 0) - (right[i] || 0);
    if (diff !== 0) return diff > 0;
  }
  return false;
}

/**
 * Is an item in one of the folders FRIDAY's own shipped in up to 1.3.5.7 a copy of the shipped one with its folder name?
 * Recorded as his fork or as standing in for it, placed there by Update content, or shipped there by that release. His own new item of the same
 * name is none of these: both are listed.
 */
const isCopyOfShipped = (entry, forks, rows) =>
  own(forks, entry.id) ||
  isPlain(rows[entry.id]?.shadowedSwitches) ||
  entry.provenance === "release-content" ||
  legacy.shippedBefore(entry.id);

/** Is a workspace item one FRIDAY brings herself, in a folder of hers (folder-report.cjs has the list of every release)? */
const isUnbuilt = (workspaceRoot, entry) =>
  !isOwnerSegment(entry.tree, entry.segment) &&
  require("./folder-report.cjs").isReleased(workspaceRoot, entry.id);

/** His copy in his own folder answers to the id and the old names of the shipped one it stands for, too. */
const namesOfBoth = (entry, builtIn) =>
  !builtIn || builtIn.id === entry.id || !Array.isArray(entry.aliases)
    ? {}
    : {
        aliases: [...new Set([...entry.aliases, builtIn.id, ...(builtIn.aliases || [])])].filter(
          (name) => name !== entry.id,
        ),
      };

/**
 * Merges the scan of the program folder and the scan of the workspace into one list.
 * Workspace entries win over app entries with the same id (user override),
 * unless the built-in is strictly newer.
 */
function* mergeScans({ appRoot, workspaceRoot, appItems, workspaceItems, overrides, rows = {} }) {
  const forks = isPlain(overrides.forks) ? overrides.forks : {};
  const removed = isPlain(overrides.removedBuiltins) ? overrides.removedBuiltins : {};
  const shipped = builtinsSync.readBuiltins(appRoot);
  const merged = new Map();
  // Workspace copies that are byte-identical to a built-in: their identity depends on file
  // content, so the index re-checks their stamp when it validates without a watcher.
  const shadowed = [];
  // ONE deterministic precedence rule: packaged built-ins load first, a
  // user-installed copy with the same id replaces it, and the replaced built-in
  // is recorded on the winner so the UI can show what it shadows. One exception
  // keeps updates flowing: a built-in whose version is strictly newer than the
  // copy in the workspace (an older "Update content" merge, or an old
  // customisation) wins, and the older copy is recorded as `staleOverride`
  // instead of silently blocking the fix the new app ships. The reverse
  // exception is the owner's recorded fork (config/capabilities.json `forks`):
  // it always wins, and is `forked-stale` once the built-in it was cut from changed.
  // `status` says which of these an item is.
  for (const entry of appItems)
    merged.set(entry.id, { ...entry, shadows: null, status: "builtin" });
  for (const entry of workspaceItems) {
    yield;
    let builtIn = merged.get(entry.id);
    if (!builtIn && legacy.inFormerHome(entry.id)) {
      // One of the folders of the owner's FRIDAY's own items shipped in up to 1.3.5.7. What an update left behind there is no item
      // at all; his edited copy of one stands before the one that ships in `core` now; anything else is just his.
      const twin = merged.get(shippedIdOf(entry.id));
      const ships = twin?.origin === "app" ? twin : null;
      const his = own(forks, entry.id) || own(rows, entry.id);
      shadowed.push(entry.path);
      if (!his && legacy.isLeftBehind(entry.id, entry.path, ships?.path)) continue;
      if (ships && isCopyOfShipped(entry, forks, rows)) builtIn = ships;
    }
    const key = (builtIn || entry).id.toLowerCase();
    // A checkout that is also the workspace: the same folder read twice is what ships, unless FRIDAY put it there.
    if (
      builtIn &&
      path.resolve(builtIn.path) === path.resolve(entry.path) &&
      !entry.added &&
      !own(rows, entry.id)
    )
      continue;
    const shippedItem = shipped.ok ? shipped.byId.get(key) : null;
    // shadowHash never throws (a locked file reads as "not identical") and caches per item.
    if (builtIn && shippedItem) shadowed.push(entry.path);
    if (
      builtIn &&
      shippedItem &&
      (yield* builtinsSync.shadowHashSteps(entry.path)) === shippedItem.sha256
    ) {
      merged.set(builtIn.id, {
        ...builtIn,
        shadows: null,
        status: "identical",
        identicalCopy: { origin: "workspace", path: entry.path },
      });
      continue;
    }
    const fork =
      builtIn && own(forks, entry.id) && isPlain(forks[entry.id]) ? forks[entry.id] : null;
    if (fork) {
      if (builtIn.id !== entry.id) merged.delete(builtIn.id);
      const behind = Boolean(shippedItem) && fork.baseSha256 !== shippedItem.sha256;
      merged.set(entry.id, {
        ...entry,
        ...namesOfBoth(entry, builtIn),
        shadows: { origin: builtIn.origin, path: builtIn.path, version: builtIn.version },
        status: behind ? "forked-stale" : "overridden",
        fork,
      });
      continue;
    }
    // `update:root` lays FRIDAY's newer items into the source folder; the app has them after the next build. They are hers:
    // never "added by you", never a copy of his that is behind, and nothing runs from there before that.
    if (!own(rows, entry.id) && !entry.added && isUnbuilt(workspaceRoot, entry)) {
      merged.set(
        entry.id,
        builtIn
          ? {
              ...builtIn,
              shadows: null,
              status: "builtin",
              ...(versionGreater(entry.version, builtIn.version)
                ? { nextBuild: entry.version }
                : {}),
            }
          : {
              ...entry,
              provenance: null,
              enabled: false,
              shadows: null,
              status: "unbuilt",
              ...(shippedItem ? { gone: true } : {}),
            },
      );
      continue;
    }
    // A folder that came past FRIDAY (or an old private copy) never takes the place of what ships with her: it would
    // switch off or change something the owner trusts. It is named beside it, and counts once it came through her.
    if (builtIn && !own(rows, entry.id)) {
      merged.set(builtIn.id, {
        ...builtIn,
        shadows: null,
        status: "builtin",
        untestedCopy: { origin: "workspace", path: entry.path, version: entry.version },
        ...(versionGreater(builtIn.version, entry.version)
          ? { staleOverride: { origin: "workspace", path: entry.path, version: entry.version } }
          : {}),
      });
      continue;
    }
    if (builtIn && versionGreater(builtIn.version, entry.version)) {
      merged.set(builtIn.id, {
        ...builtIn,
        shadows: null,
        status: "builtin",
        staleOverride: { origin: "workspace", path: entry.path, version: entry.version },
      });
      continue;
    }
    if (builtIn && builtIn.id !== entry.id) merged.delete(builtIn.id);
    merged.set(entry.id, {
      ...entry,
      ...namesOfBoth(entry, builtIn),
      shadows: builtIn
        ? { origin: builtIn.origin, path: builtIn.path, version: builtIn.version }
        : null,
      status: builtIn ? "overridden" : own(removed, key) ? "removed" : "custom",
    });
  }
  return { merged: [...merged.values()], shadowed };
}

/* ------------------------------------------------------------------ index */
// ONE merged, cached view of every capability. `list()` used to rescan every tree on every
// call (28 ms at 843 items, 195 ms at 10 843) and each plugin, tool, agent and module lookup
// called it again. Now:
//
//   scans   the raw scan of both roots, valid while the generation is unchanged. With a live
//           watcher the generation is bumped by the watcher (and by every writer in this file),
//           so a hit costs a few stats. Without one, the scan is validated by a stat-only
//           fingerprint of the trees (capability-index.cjs), so a file written behind our back
//           is still seen at the next call.
//   final   the merge with the owner's record (forks, tombstones, toggles), valid while the
//           record and the shipped manifest are unchanged. It owns the by-id map, the rows and
//           the memos other modules keep (`derived`).
//   snapshot  `index.cache.json` in the app data folder: the scans plus their fingerprint, so a
//           boot validates by stat and skips the scan. A damaged or stale file is ignored.
const SNAPSHOT_DELAY_MS = 1500;
const MAX_ENTRIES = 4;

const index = {
  generation: 1,
  cacheDir: null,
  entries: new Map(),
  watches: new Map(),
  facts: new Map(),
  snapshotTried: new Set(),
  snapshotTimer: null,
  stats: {
    scans: 0,
    hits: 0,
    validations: 0,
    snapshotLoads: 0,
    snapshotWrites: 0,
    finals: 0,
    derivedBuilds: 0,
  },
};

const rootsKey = (appRoot, workspaceRoot) =>
  `${appRoot ? path.resolve(appRoot) : ""}\u0000${workspaceRoot ? path.resolve(workspaceRoot) : ""}`;

/**
 * The stat fingerprint of both roots, one tree at a time: each tree is a step of its own, so `listAsync` (the window's
 * `capabilities:list`) slices a validation without a watcher as it slices a scan, and the main thread keeps answering.
 */
function* fingerprintSteps(appRoot, workspaceRoot) {
  const parts = [];
  for (const root of [appRoot, workspaceRoot]) {
    const trees = [];
    for (const [tree, config] of Object.entries(TREES)) {
      const names = tree === "skills" ? [...config.names, "SKILL.md"] : config.names;
      trees.push(
        idx.fingerprintRoot(root, { trees: { [tree]: { ...config, names } }, skip: SKIP_SCAN }),
      );
      yield;
    }
    parts.push(trees.join(","));
  }
  return parts.join("|");
}
const treeSigOf = (appRoot, workspaceRoot) =>
  `${idx.treeSignature(appRoot, TREES)}|${idx.treeSignature(workspaceRoot, TREES)}`;

const isWatched = (key) => {
  const set = index.watches.get(key);
  if (!set) return false;
  for (const handle of set) if (handle.ok) return true;
  return false;
};

/**
 * Point the index at the app data folder (`index.cache.json` lives there), or at none (no
 * snapshot is read or written). Called once by the main process at start.
 */
function configureIndex({ cacheDir } = {}) {
  index.cacheDir = cacheDir ? String(cacheDir) : null;
  index.snapshotTried.clear();
}

/** Marks every cached scan stale. The writers in this file call it; so does the watcher. */
function invalidate() {
  index.generation += 1;
}

function* shadowStampsOk(entry) {
  for (const [file, hash] of entry.shadowHashes) {
    if ((yield* builtinsSync.shadowHashSteps(file)) !== hash) return false;
    yield;
  }
  return true;
}

function* loadSnapshot(key, appRoot, workspaceRoot, fingerprint) {
  if (!index.cacheDir || index.snapshotTried.has(key)) return null;
  index.snapshotTried.add(key);
  const snap = idx.readSnapshot(index.cacheDir, { appRoot, workspaceRoot });
  if (!snap || snap.fingerprint !== fingerprint) return null;
  const entry = {
    generation: index.generation,
    fingerprint,
    treeSig: treeSigOf(appRoot, workspaceRoot),
    app: snap.app,
    workspace: snap.workspace,
    shadowHashes: new Map(Array.isArray(snap.shadows) ? snap.shadows : []),
    final: null,
    fromSnapshot: true,
  };
  if (!(yield* shadowStampsOk(entry))) return null;
  index.stats.snapshotLoads += 1;
  return entry;
}

function scheduleSnapshot() {
  if (!index.cacheDir || index.snapshotTimer) return;
  index.snapshotTimer = setTimeout(() => {
    index.snapshotTimer = null;
    void saveSnapshot();
  }, SNAPSHOT_DELAY_MS);
  if (typeof index.snapshotTimer.unref === "function") index.snapshotTimer.unref();
}

/** The newest built entry that is not on disk yet, with the snapshot that would hold it; null when there is none. */
function pendingSnapshot() {
  let newest = null;
  for (const [key, entry] of index.entries) {
    if (entry.dirty && entry.fingerprint) newest = { key, entry };
  }
  if (!newest) return null;
  const { key, entry } = newest;
  const [appRoot, workspaceRoot] = key.split("\u0000");
  return {
    entry,
    snapshot: {
      appRoot: appRoot ? appRoot : null,
      workspaceRoot: workspaceRoot ? workspaceRoot : null,
      fingerprint: entry.fingerprint,
      app: entry.app,
      workspace: entry.workspace,
      shadows: [...entry.shadowHashes],
      savedAt: Date.now(),
    },
  };
}

function snapshotWritten(entry, wrote) {
  if (wrote) {
    entry.dirty = false;
    index.stats.snapshotWrites += 1;
  }
  return wrote;
}

/** Writes the newest built entry to `index.cache.json` now. For quit and for tests. */
function flushSnapshot() {
  if (index.snapshotTimer) {
    clearTimeout(index.snapshotTimer);
    index.snapshotTimer = null;
  }
  const pending = index.cacheDir ? pendingSnapshot() : null;
  if (!pending) return false;
  return snapshotWritten(pending.entry, idx.writeSnapshot(index.cacheDir, pending.snapshot));
}

/** The same write while the app runs: in slices, the file asynchronously, so the window never waits for it. */
let snapshotJob = null;
function saveSnapshot() {
  snapshotJob ??= (async () => {
    const pending = index.cacheDir ? pendingSnapshot() : null;
    if (!pending) return false;
    return snapshotWritten(
      pending.entry,
      await idx.writeSnapshotAsync(index.cacheDir, pending.snapshot),
    );
  })().finally(() => {
    snapshotJob = null;
  });
  return snapshotJob;
}

function* build(key, appRoot, workspaceRoot, watched) {
  // The fingerprint is taken BEFORE the scan: a change made while scanning shows as a mismatch
  // at the next validation instead of being baked in.
  const fingerprint =
    !watched || index.cacheDir ? yield* fingerprintSteps(appRoot, workspaceRoot) : null;
  const generation = index.generation;
  const roots = [appRoot, workspaceRoot].filter(Boolean);
  const entry = {
    generation,
    fingerprint,
    treeSig: treeSigOf(appRoot, workspaceRoot),
    app: yield* scanRootSteps(appRoot, "app", roots, { shippedOnly: true }),
    workspace: yield* scanRootSteps(workspaceRoot, "workspace", roots),
    shadowHashes: new Map(),
    final: null,
    dirty: Boolean(index.cacheDir),
  };
  index.stats.scans += 1;
  return entry;
}

function* scansSteps(appRoot, workspaceRoot) {
  const key = rootsKey(appRoot, workspaceRoot);
  const watched = isWatched(key);
  let entry = index.entries.get(key);
  if (entry && entry.generation === index.generation) {
    if (watched) {
      if (entry.treeSig === treeSigOf(appRoot, workspaceRoot)) {
        index.stats.hits += 1;
        return entry;
      }
    } else if (entry.fingerprint) {
      index.stats.validations += 1;
      if (
        entry.fingerprint === (yield* fingerprintSteps(appRoot, workspaceRoot)) &&
        (yield* shadowStampsOk(entry))
      ) {
        index.stats.hits += 1;
        return entry;
      }
    }
  }
  if (!entry) {
    // First call for these roots: the persisted snapshot, validated by stat, replaces the scan.
    const fingerprint = index.cacheDir ? yield* fingerprintSteps(appRoot, workspaceRoot) : null;
    const loaded = fingerprint
      ? yield* loadSnapshot(key, appRoot, workspaceRoot, fingerprint)
      : null;
    if (loaded) {
      index.entries.set(key, loaded);
      return loaded;
    }
  }
  entry = yield* build(key, appRoot, workspaceRoot, watched);
  index.entries.delete(key);
  index.entries.set(key, entry);
  while (index.entries.size > MAX_ENTRIES) index.entries.delete(index.entries.keys().next().value);
  if (watched) for (const handle of index.watches.get(key)) handle.ensure();
  if (index.cacheDir) scheduleSnapshot();
  return entry;
}

const scansFor = (appRoot, workspaceRoot) => drain(scansSteps(appRoot, workspaceRoot));

/** What the merged view depends on besides the scans: the owner's record and the shipped manifest. */
function stateToken(appRoot, workspaceRoot, state) {
  const built = builtinsSync.readBuiltins(appRoot);
  // Tool tiers follow the kernel's own table, so a new table is a new merged view.
  const shipped = `${built.ok ? built.sha256 : built.reason}:k${kernelRisk.version}`;
  if (state) return `s:${shipped}:t${trust.token(workspaceRoot)}:${JSON.stringify(state)}`;
  if (!workspaceRoot) return `n:${shipped}`;
  const file = overridesFile(workspaceRoot);
  const main = idx.fileToken(file);
  return `f:${shipped}:t${trust.token(workspaceRoot)}:${main !== "-" ? main : `b${idx.fileToken(`${file}.bak`)}`}`;
}

/** When a file or folder came to this place on this disk. An archive, a copy or a manifest cannot say an older time. */
const placedAt = (stat) => Math.max(Number(stat.ctimeMs) || 0, Number(stat.birthtimeMs) || 0);

/**
 * When the program that runs now was put on this PC, if an earlier FRIDAY worked in this workspace before it, else 0. The
 * record she left there names what that one shipped; a new workspace has none, or only the one of this very build.
 */
function broughtAt(appRoot, workspaceRoot, record) {
  const built = builtinsSync.readBuiltins(appRoot);
  const last = isPlain(record.lastBuiltins) ? record.lastBuiltins.sha256 : "";
  const before = [last, builtinsSync.readSnapshot(workspaceRoot).sha256].filter(Boolean);
  if (!before.length || (built.ok && before.includes(built.sha256))) return 0;
  try {
    return placedAt(fs.statSync(built.ok ? path.join(appRoot, "builtins.json") : __filename));
  } catch {
    return 0;
  }
}

/** Did all of this item lie here before `time`? One file that came later makes it an item nobody has looked at. */
function wasHere(target, time) {
  if (!time) return false;
  let left = 5000;
  const old = (file) => {
    const stat = fs.lstatSync(file);
    if ((left -= 1) < 0 || stat.isSymbolicLink() || placedAt(stat) > time) return false;
    if (!stat.isDirectory()) return true;
    return fs
      .readdirSync(file)
      .every((name) => name === "node_modules" || name === ".git" || old(path.join(file, name)));
  };
  try {
    return old(target);
  } catch {
    return false;
  }
}

/** Was it on for an earlier FRIDAY: by his switch, or without one by its manifest, as she read it? */
function wasOn(item, overrides) {
  const parked = isPlain(overrides.prunedToggles) ? overrides.prunedToggles[item.id] : undefined;
  const said = typeof overrides[item.id] === "boolean" ? overrides[item.id] : parked;
  return typeof said === "boolean" ? said : item.enabled !== false;
}

/**
 * One time per workspace, when FRIDAY starts to keep a trust record: what already came through her and is in use is taken
 * over with the bytes it has now. A tool must hold a passed check of exactly these files, and anything else needs a switch
 * FRIDAY wrote for it (config/capabilities.json), or it was here and on before this version came (`wasHere`): an update
 * never switches off what he used. A copy of something that ships is not taken over (migrateWorkspace clears those), except
 * the owner's recorded fork. Everything else is untested until its check.
 */
function adoptTrust({ appRoot, workspaceRoot }, workspaceItems, appItems, overrides) {
  const current = readStateFile(workspaceRoot);
  if (!current.exists || !current.readable || trust.read(workspaceRoot).exists) return;
  const shipped = new Set(appItems.map((item) => item.id));
  const time = broughtAt(appRoot, workspaceRoot, current.value);
  trust.edit(workspaceRoot, (rows) => {
    for (const item of workspaceItems) {
      if (!kinds.kindOf(item.tree) || isUnbuilt(workspaceRoot, item)) continue;
      const fork = isPlain(overrides.forks) && own(overrides.forks, item.id);
      const known = Object.keys(overrides).some(
        (key) => (key === item.id || key.startsWith(`${item.id}#`)) && overrides[key] === true,
      );
      const here = !fork && wasOn(item, overrides) && wasHere(item.path, time);
      // What a manifest says about a check counts only for an item that is not new here.
      const checked = item.tree === "tools" && item.verification?.ok === true && (known || here);
      if (!fork && !known && !checked && !here) continue;
      if (!fork && !checked) {
        if (shipped.has(item.id) || legacy.isLeftBehind(item.id, item.path)) continue;
        if (shipped.has(shippedIdOf(item.id)) && legacy.shippedBefore(item.id)) continue;
      }
      const pack = lifecycle.loadPack(item.path, item.tree, item.id);
      if (!pack.ok || pack.draft) continue;
      const check = isPlain(pack.manifest.verification) ? pack.manifest.verification : null;
      if (!fork && item.tree === "tools" && check && check.sha256 !== pack.sha256) {
        if (check.sha256) rows[item.id] = rowOfCheck(check, check.sha256, pack);
        // Up to 1.3.5.7 a check named no bytes: such a tool goes on as it was, by his word.
        if (check.sha256 || !here) continue;
      }
      const passed = check && (fork || known || check.sha256 === pack.sha256);
      rows[item.id] = passed
        ? rowOfCheck(check, pack.sha256, pack)
        : { status: "owner", sha256: pack.sha256, risk: pack.derived, at: Date.now() };
      if (here) rows[item.id].here = true;
      const source = lifecycle.cleanSource(pack.manifest.source);
      if (source) rows[item.id].source = source;
    }
    return true;
  });
}
const rowOfCheck = (check, sha256, pack) => ({
  status: "verified",
  sha256,
  risk: pack.derived,
  at: Number(check.at) || Date.now(),
  check: { ...check, status: "verified", sha256 },
});

const liveItems = new WeakMap();

/**
 * An added item of any kind as its files and FRIDAY's record are now (tools.cjs does the same per action). It is
 * on only when the owner's record switches it on AND names exactly these files; what its manifest says about being on,
 * tested or safe counts for nothing.
 */
function liveItem(item, workspaceRoot, overrides) {
  const state = lifecycle.diskState(item.path, { id: item.id, workspaceRoot });
  const row = trust.trustOf(workspaceRoot, item.id);
  if (item.tree === "tools") return liveTool(item, state);
  const wanted =
    typeof overrides[item.id] === "boolean"
      ? overrides[item.id]
      : (row?.status === "release" || row?.here === true) && item.enabled !== false;
  const known = liveItems.get(item);
  if (known && known.state === state && known.wanted === wanted && known.row === row)
    return known.live;
  const live = {
    ...item,
    enabled: wanted && !state.problem && !state.draft,
    risk: maxRisk(item.risk, state.derived),
    derivedRisk: state.derived,
    language: state.language,
    warnings: state.warnings,
    verification: verificationOf(row?.check || (row ? { ...row } : null)),
    ...(state.source ? { source: state.source } : {}),
    ...(state.installedAt ? { installedAt: state.installedAt } : {}),
    ...(state.draft ? { draft: true } : {}),
    ...(state.changed && !state.draft ? { changedOnDisk: true, changedReason: state.problem } : {}),
    ...(state.untested && !state.draft ? { untested: true, untestedReason: state.problem } : {}),
  };
  liveItems.set(item, { state, wanted, row, live });
  return live;
}

/** The same for a tool: with every action off while it may not run, for whoever reads this list instead of tools.cjs. */
function liveTool(item, state) {
  const known = liveItems.get(item);
  if (known && known.state === state) return known.live;
  const blocked = Boolean(state.problem) || state.draft;
  const live = {
    ...item,
    language: state.language,
    ...(state.warnings.length ? { warnings: state.warnings } : {}),
    ...(state.source ? { source: state.source } : {}),
    ...(state.installedAt ? { installedAt: state.installedAt } : {}),
    ...(blocked
      ? {
          enabled: false,
          stateSummary: "off",
          actions: (item.actions || []).map((action) => ({ ...action, enabled: false })),
        }
      : {}),
    ...(state.draft ? { draft: true } : {}),
    ...(state.changed && !state.draft ? { changedOnDisk: true, changedReason: state.problem } : {}),
    ...(state.untested && !state.draft ? { untested: true, untestedReason: state.problem } : {}),
  };
  liveItems.set(item, { state, live });
  return live;
}

const needsLive = (item) =>
  item.origin === "workspace" &&
  item.status !== "unbuilt" &&
  Boolean(item.manifestFile) &&
  Boolean(kinds.kindOf(item.tree));

/**
 * The listing with every added item as it is now. The same arrays and memos stay while nothing changed. A step per item,
 * so a workspace full of them is read in slices at the start (slice.cjs).
 */
function* refreshSteps(final, workspaceRoot) {
  if (final.liveAt === index.generation && final.watched) return final;
  let same = Boolean(final.result);
  const items = [];
  for (const item of final.base) {
    if (!needsLive(item)) {
      items.push(item);
      continue;
    }
    const live = liveItem(item, workspaceRoot, final.overrides);
    if (final.live.get(item.id) !== live) {
      final.live.set(item.id, live);
      same = false;
    }
    items.push(live);
    yield;
  }
  final.liveAt = index.generation;
  if (same) return final;
  // A workflow is as strong as what its steps start, and says which of them are not here.
  for (const [at, item] of items.entries()) {
    if (item.tree !== "workflows" || !item.steps.length) continue;
    yield;
    const steps = workflows.deriveSteps(item.steps, items);
    const missing = workflowModel.flatten(steps).filter((step) => step?.missing);
    items[at] = {
      ...item,
      steps,
      risk: maxRisk(item.risk, workflowModel.stepsRisk(steps)),
      ...(missing.length
        ? { needs: [...new Set([...item.needs, ...missing.map((step) => String(step.ref))])] }
        : {}),
    };
  }
  const counts = {};
  // One that only works for the others is on no page, so it is in no count.
  for (const item of items) {
    if (item.hidden) continue;
    counts[item.tree] = counts[item.tree] || { total: 0, enabled: 0 };
    counts[item.tree].total += 1;
    if (item.enabled) counts[item.tree].enabled += 1;
  }
  Object.freeze(items);
  final.result = { ...final.about, items, counts };
  final.byId = null;
  final.oldIds = null;
  final.rows = null;
  final.derived.clear();
  return final;
}

/**
 * A shipped item that took older ones over keeps the owner's word about those until he says something about it: one he
 * had switched on switches it on, and it is off when he had switched off each of them that was on.
 */
function inheritSwitch(item, overrides, present = new Set()) {
  if (item.origin !== "app" || !item.aliases?.length) return item;
  const parked = isPlain(overrides.prunedToggles) ? overrides.prunedToggles : {};
  // An old id that is still an item (his edited copy) has its switch for itself.
  const said = (id) =>
    present.has(id) ? undefined : typeof overrides[id] === "boolean" ? overrides[id] : parked[id];
  // The id it went by itself up to 1.3.5.7: his word about that one is about this one, whatever he said about the others.
  const itself = said(formerIdOf(item.id));
  const older = item.aliases.filter((alias) => alias !== formerIdOf(item.id));
  const was = item.replaces?.length ? item.replaces : older.filter((alias) => alias.includes("/"));
  const enabled =
    typeof itself === "boolean"
      ? itself
      : older.some((id) => said(id) === true)
        ? true
        : was.length && was.every((id) => said(id) === false)
          ? false
          : item.enabled;
  if (enabled === item.enabled) return item;
  // What he only ever started himself does not begin to start by itself because a bigger one took it over.
  const started = item.aliases.filter((id) => said(id) === true);
  if (item.tree === "workflows" && enabled && started.every(legacy.isOnDemand))
    return {
      ...item,
      enabled,
      triggers: (item.triggers || []).map((t) => ({ ...t, enabled: false })),
    };
  return { ...item, enabled };
}

/**
 * The id under which 1.3.5.7 knows this shipped item, or "". His switch is kept under that id too: an older version that he
 * goes back to finds it as he left it, and what he switches there counts here again.
 */
function olderKey(id, taken) {
  const former = formerIdOf(id);
  return former && legacy.shippedBefore(former) && !taken(former) ? former : "";
}

/** His own switch of an item, or undefined. The one under its older id wins: only an older version leaves the two apart. */
function switchOf(item, overrides, present = new Set()) {
  const older = item.origin === "app" ? olderKey(item.id, (id) => present.has(id)) : "";
  const parked = isPlain(overrides.prunedToggles) ? overrides.prunedToggles : {};
  const said = older ? [overrides[older], parked[older]] : [];
  return said.find((value) => typeof value === "boolean") ?? overrides[item.id];
}

/** Is this the old name an item goes by: the whole one, or its last part? */
const isAlias = (item, wanted) =>
  Array.isArray(item?.aliases) &&
  item.aliases.some((alias) => alias === wanted || alias.endsWith(`/${wanted}`));

/** The item of a list that an old id means now, of any kind but the tools (resolveToolIdIn reads theirs), or null. */
function findByAlias(items, wanted) {
  const key = String(wanted || "");
  if (!key) return null;
  const hits = (items || []).filter((item) => isAlias(item, key));
  return hits.find((item) => item.aliases.includes(key)) || hits[0] || null;
}

/**
 * The order of the listing: by id, a shipped item where it lay before, right behind an item of the owner's with the same
 * folder name. Whoever looks for a bare name ("goal-planner", as older workflows and agents say it) takes the first: his.
 */
function byPlace(a, b) {
  const [one, two] = [a, b].map((item) => formerIdOf(item.id) || item.id);
  return one.localeCompare(two) || b.id.localeCompare(a.id);
}

function* finalSteps(entry, appRoot, workspaceRoot, state) {
  if (workspaceRoot && !trust.read(workspaceRoot).exists)
    adoptTrust(
      { appRoot, workspaceRoot },
      entry.workspace,
      entry.app,
      state || readOverrides(workspaceRoot),
    );
  const token = stateToken(appRoot, workspaceRoot, state);
  if (entry.final && entry.final.token === token) {
    entry.final.watched = isWatched(rootsKey(appRoot, workspaceRoot));
    return yield* refreshSteps(entry.final, workspaceRoot);
  }
  const overrides = state || readOverrides(workspaceRoot);
  const { merged, shadowed } = yield* mergeScans({
    appRoot,
    workspaceRoot,
    appItems: entry.app,
    workspaceItems: entry.workspace,
    overrides,
    rows: trust.read(workspaceRoot).items,
  });
  const shadowHashes = new Map();
  for (const file of shadowed) {
    shadowHashes.set(file, yield* builtinsSync.shadowHashSteps(file));
    yield;
  }
  entry.shadowHashes = shadowHashes;
  const present = new Set(merged.map((item) => item.id));
  const switched = (item) => {
    if (item.tree === "tools" && Array.isArray(item.actions))
      return item.status === "unbuilt"
        ? decorateTool({ ...item, enabled: false }, { ...overrides, [item.id]: false })
        : decorateTool(item, overrides);
    // Not in the app yet: a switch from before does not start it.
    if (item.status === "unbuilt") return item;
    // With no word under its id of today, inheritSwitch reads the older ones, that of 1.3.5.7 first.
    const said = overrides[item.id] === undefined ? undefined : switchOf(item, overrides, present);
    return said === undefined
      ? inheritSwitch(item, overrides, present)
      : { ...item, enabled: Boolean(said) };
  };
  const items = [];
  for (const item of merged) {
    items.push(switched(item));
    yield;
  }
  items.sort(byPlace);
  yield;
  index.stats.finals += 1;
  entry.final = {
    token,
    base: items,
    overrides,
    live: new Map(),
    watched: isWatched(rootsKey(appRoot, workspaceRoot)),
    about: {
      aliasIndex: buildAliasIndex(items),
      scannedAt: Date.now(),
      appRoot: appRoot || null,
      workspaceRoot: workspaceRoot || null,
    },
    result: null,
    byId: null,
    oldIds: null,
    rows: null,
    derived: new Map(),
  };
  return yield* refreshSteps(entry.final, workspaceRoot);
}

/** The rows `withRuns` made, by the list they were made from. */
const ranItems = new WeakMap();

/**
 * The listing with what the run log says about each item: `uses`, `lastRun`, `success` (percent) and `health` ("ok",
 * "warn", "error"; "error" too when it changed or misses something, null when nothing is known yet). For the pages; the
 * plain list stays free of it, so a run does not rebuild everything that is derived from the list.
 */
function withRuns(result, workspaceRoot) {
  const stats = runLog.stats(workspaceRoot);
  // The same list and the same log are the same rows, so a reader sees by the array alone that nothing changed.
  const held = ranItems.get(result.items);
  if (held?.stats === stats) return { ...result, items: held.items };
  const items = Object.freeze(
    result.items.map((item) => {
      const known = stats[item.id] || { uses: 0, lastRun: null, success: null, health: null };
      const broken = item.changedOnDisk || !item.healthy;
      return {
        ...item,
        // On a page it is FRIDAY's own; for a run it stays an item outside the app, which nothing starts.
        ...(item.status === "unbuilt" ? { origin: "app", editable: false, runnable: false } : {}),
        ...known,
        health: broken ? "error" : item.needs?.length ? "warn" : known.health,
      };
    }),
  );
  ranItems.set(result.items, { stats, items });
  return { ...result, items };
}

/**
 * Legacy tool id -> `{ toolkitId, action, preset, presetByInput }`. A real id is never an alias,
 * and a shipped toolkit's alias wins over a workspace one with the same key.
 */
function buildAliasIndex(items) {
  const real = new Set(items.map((item) => item.id));
  const index = {};
  const tools = items.filter((item) => item.tree === "tools" && isPlain(item.aliases));
  const ordered = [
    ...tools.filter((item) => item.origin !== "workspace"),
    ...tools.filter((item) => item.origin === "workspace"),
  ];
  for (const item of ordered) {
    for (const [key, alias] of Object.entries(item.aliases)) {
      if (real.has(key) || own(index, key)) continue;
      index[key] = Object.freeze({
        toolkitId: item.id,
        action: alias.action,
        preset: alias.preset || {},
        presetByInput: alias.presetByInput || null,
      });
    }
  }
  return Object.freeze(index);
}

const finalFor = (entry, appRoot, workspaceRoot, state) =>
  drain(finalSteps(entry, appRoot, workspaceRoot, state));

/**
 * Merged view of shipped + user-installed capabilities with persisted toggles. Served from the
 * index: `items` is one shared, frozen array, the object around it is a fresh copy per call.
 */
function list({ appRoot, workspaceRoot, state } = {}) {
  const entry = scansFor(appRoot || null, workspaceRoot || null);
  return { ...finalFor(entry, appRoot || null, workspaceRoot || null, state).result };
}

const inFlight = new Map();

/**
 * `list()` for the start path: the same answer, built in short slices (slice.cjs) so the main thread keeps answering
 * its window while a large tree is scanned or hashed. It fills the same index, so the `list()` that follows is a
 * cache hit. Calls for the same roots made while one is running share it (unless they carry their own `state`).
 * `options.slicer` is a shared time budget; the default is a fresh one.
 */
function listAsync({ appRoot, workspaceRoot, state } = {}, options = {}) {
  const app = appRoot || null;
  const workspace = workspaceRoot || null;
  const build = async () => {
    const entry = await runSliced(scansSteps(app, workspace), options);
    const final = await runSliced(finalSteps(entry, app, workspace, state), options);
    return final.result;
  };
  if (state !== undefined) return build().then((result) => ({ ...result }));
  const key = rootsKey(app, workspace);
  let work = inFlight.get(key);
  if (!work) {
    work = build().finally(() => inFlight.delete(key));
    inFlight.set(key, work);
  }
  return work.then((result) => ({ ...result }));
}

function currentFinal(roots) {
  const { appRoot = null, workspaceRoot = null, state } = roots || {};
  return finalFor(
    scansFor(appRoot || null, workspaceRoot || null),
    appRoot || null,
    workspaceRoot || null,
    state,
  );
}

/** The item with exactly this id (case as written), or null. O(1) after the first call. */
function getById(roots, id) {
  const final = currentFinal(roots);
  if (!final.byId) final.byId = new Map(final.result.items.map((item) => [item.id, item]));
  return final.byId.get(String(id || "")) || null;
}

/** The id an item has today: the same one when it is listed, else the item that took an old id over, else as it came. */
function currentId(roots, id) {
  const wanted = String(id || "");
  const tree = wanted.split("/")[0];
  if (tree === "tools" || !wanted.includes("/") || getById(roots, wanted)) return wanted;
  const final = currentFinal(roots);
  if (!final.oldIds) {
    final.oldIds = new Map();
    const items = final.result.items.filter((item) => Array.isArray(item.aliases));
    // What ships comes first: an added item never takes the name of a shipped one's past.
    for (const item of [
      ...items.filter((one) => one.origin === "app"),
      ...items.filter((one) => one.origin !== "app"),
    ])
      for (const alias of item.aliases)
        if (alias.startsWith(`${item.tree}/`) && !final.oldIds.has(alias))
          final.oldIds.set(alias, item.id);
  }
  return final.oldIds.get(wanted) || wanted;
}

/**
 * A value derived from the merged list, built once per index generation and shared: the
 * runnable agents, the decorated modules. `build(result)` gets the `list()` result. An array is
 * frozen. The memo goes with the list it came from, so it is never older than the manifests.
 */
function derived(roots, name, build) {
  const final = currentFinal(roots);
  if (final.derived.has(name)) return final.derived.get(name);
  const value = build(final.result);
  index.stats.derivedBuilds += 1;
  if (Array.isArray(value)) Object.freeze(value);
  final.derived.set(name, value);
  return value;
}

const lookups = new WeakMap();

/**
 * One item of an array of items by id: the exact id first, else the first whose id ends with
 * `/<wanted>`. The same answer `array.find` gave, in O(1) after the array's first lookup.
 */
function findIn(items, wanted) {
  const key = String(wanted || "");
  if (!key || !Array.isArray(items)) return null;
  let table = lookups.get(items);
  if (!table) {
    table = { exact: new Map(), suffix: new Map() };
    for (const item of items) {
      if (!table.exact.has(item.id)) table.exact.set(item.id, item);
      for (let at = item.id.indexOf("/"); at !== -1; at = item.id.indexOf("/", at + 1)) {
        const tailId = item.id.slice(at + 1);
        if (!table.suffix.has(tailId)) table.suffix.set(tailId, item);
      }
    }
    lookups.set(items, table);
  }
  return table.exact.get(key) || table.suffix.get(key) || null;
}

/** Owners push the facts of what is not a manifest: models, MCP servers, voice engines. */
function setFacts(kind, facts) {
  if (!idx.FACT_KINDS.has(kind)) return { ok: false, error: "not a fact kind" };
  const rows = new Map();
  for (const fact of Array.isArray(facts) ? facts : []) {
    const row = idx.factRow(kind, fact);
    if (row && !rows.has(row.id)) rows.set(row.id, row);
  }
  index.facts.set(kind, [...rows.values()]);
  return { ok: true, count: rows.size };
}

/**
 * The registry rows: one per capability, plus the pushed facts. `kind` narrows the answer.
 * Paid and unknown-cost cloud models are left out until `paidAccess` is true (billing firewall).
 */
function rows(roots, { kind, paidAccess = false } = {}) {
  const final = currentFinal(roots);
  if (!final.rows) final.rows = Object.freeze(final.result.items.map(idx.rowOfItem));
  const manifestRows = kind && idx.FACT_KINDS.has(kind) ? [] : final.rows;
  const factRows = [];
  for (const [factKind, list] of index.facts) {
    if (!kind || kind === factKind) factRows.push(...list);
  }
  const all = [...manifestRows, ...factRows].filter(
    (row) => (!kind || row.kind === kind) && idx.billingVisible(row, paidAccess),
  );
  return all;
}

/** One row by id (any kind). */
function getRow(roots, id, kind) {
  const wanted = String(id || "");
  return rows(roots, { kind, paidAccess: true }).find((row) => row.id === wanted) || null;
}

/**
 * Full rescan against the snapshot or cache in memory; true when something changed. The
 * scheduler calls it in the background after a snapshot boot.
 */
function revalidate({ appRoot, workspaceRoot } = {}) {
  const key = rootsKey(appRoot || null, workspaceRoot || null);
  const before = index.entries.get(key);
  const fresh = drain(build(key, appRoot || null, workspaceRoot || null, isWatched(key)));
  const same =
    Boolean(before) &&
    JSON.stringify(before.app.map((i) => [i.id, i.manifestHash, i.updatedAt])) ===
      JSON.stringify(fresh.app.map((i) => [i.id, i.manifestHash, i.updatedAt])) &&
    JSON.stringify(before.workspace.map((i) => [i.id, i.manifestHash, i.updatedAt])) ===
      JSON.stringify(fresh.workspace.map((i) => [i.id, i.manifestHash, i.updatedAt]));
  index.entries.delete(key);
  index.entries.set(key, fresh);
  if (!same) {
    index.generation += 1;
    fresh.generation = index.generation;
  }
  if (index.cacheDir) scheduleSnapshot();
  return { ok: true, changed: !same };
}

/** Counters for tests and the health line: scans, hits, validations, snapshot loads. */
function indexStats() {
  return { ...index.stats, generation: index.generation, entries: index.entries.size };
}

/** Test seam and workspace switch: forget every cached entry and the snapshot attempts. */
function resetIndex() {
  index.entries.clear();
  index.snapshotTried.clear();
  index.generation += 1;
  if (index.snapshotTimer) {
    clearTimeout(index.snapshotTimer);
    index.snapshotTimer = null;
  }
}

const NOT_AN_ID = new Set(["__proto__", "constructor", "prototype"]);

/**
 * A tool id as the owner or a caller wrote it -> `{ toolkitId, action, preset, presetByInput,
 * item }`, or null. Order: the exact id (with an optional `#action`), a legacy alias, then an
 * id or alias that ends with `/<id>`.
 */
function resolveToolIdIn(listing, id) {
  const raw = String(id || "").trim();
  if (!raw || !listing) return null;
  const hash = raw.indexOf("#");
  const base = hash === -1 ? raw : raw.slice(0, hash);
  const wantedAction = hash === -1 ? null : raw.slice(hash + 1);
  const tools = (listing.items || []).filter((item) => item.tree === "tools");
  const aliases = isPlain(listing.aliasIndex) ? listing.aliasIndex : {};
  const byId = (key) => tools.find((item) => item.id === key) || null;
  const finish = (item, action, preset, presetByInput) => {
    if (!item) return null;
    if (action && !(item.actions || []).some((entry) => entry.name === action)) return null;
    return {
      toolkitId: item.id,
      action: action || null,
      preset: preset || {},
      presetByInput: presetByInput || null,
      item,
    };
  };
  const exact = byId(base);
  if (exact) return finish(exact, wantedAction);
  if (own(aliases, base) && !wantedAction) {
    const alias = aliases[base];
    return finish(byId(alias.toolkitId), alias.action, alias.preset, alias.presetByInput);
  }
  const tail = `/${base}`;
  const suffix = tools.find((item) => item.id.endsWith(tail));
  if (suffix) return finish(suffix, wantedAction);
  if (!wantedAction) {
    const key = Object.keys(aliases).find((name) => name.endsWith(tail));
    if (key) {
      const alias = aliases[key];
      return finish(byId(alias.toolkitId), alias.action, alias.preset, alias.presetByInput);
    }
  }
  return null;
}

/** `resolveToolIdIn` over the merged list for these roots. */
function resolveToolId(roots, id) {
  return resolveToolIdIn(list(roots || {}), id);
}

/** The record key for a toggle of `id`: a legacy tool id is rewritten to its toolkit action. */
function toggleKey(listing, id) {
  const key = String(id ?? "");
  if (!listing) return { key };
  if (!key.startsWith("tools/")) {
    // An old id switches the item that took it over; a listed id is never one.
    const item = findExactIn(listing, key) || (key.includes("/") && findExactAlias(listing, key));
    return item ? { key: item.id, item } : { key };
  }
  const resolved = resolveToolIdIn(listing, key);
  if (!resolved) return { key, unknownTool: key.includes("#") };
  const target = resolved.action ? `${resolved.toolkitId}#${resolved.action}` : resolved.toolkitId;
  return {
    key: target,
    item: resolved.item,
    action: resolved.action
      ? resolved.item.actions.find((entry) => entry.name === resolved.action)
      : null,
  };
}

/**
 * Applies one change to the record in place. A toolkit-wide change also clears its actions'
 * own switches, so "off" turns every action off and "on" brings the toolkit back to its
 * defaults; an action whose default is off is never switched on that way.
 */
function applyToggle(record, change, resolved, listing = null) {
  const { key, item } = resolved;
  if (change.enabled === null || change.reset === true) {
    delete record[key];
    if (item && key === item.id)
      for (const action of item.actions || []) delete record[`${item.id}#${action.name}`];
    // Back to how it ships: what was said about the ones it took over goes too, or it would count again.
    if (item && Array.isArray(item.aliases))
      for (const alias of item.aliases) {
        // An old name that is an item of his own now keeps its switch.
        if (listing && findExactIn(listing, alias)) continue;
        delete record[alias];
        if (isPlain(record.prunedToggles)) delete record.prunedToggles[alias];
      }
    return;
  }
  const on = Boolean(change.enabled);
  record[key] = on;
  const older =
    item?.origin === "app" && key === item.id
      ? olderKey(key, (id) => Boolean(listing && findExactIn(listing, id)))
      : "";
  if (older) {
    record[older] = on;
    if (isPlain(record.prunedToggles)) delete record.prunedToggles[older];
  }
  if (item && key === item.id) {
    for (const action of item.actions || []) {
      const actionKey = `${item.id}#${action.name}`;
      if (!own(record, actionKey)) continue;
      if (!on || record[actionKey] === false) delete record[actionKey];
    }
  }
}

/** Why a change is refused, or null. */
function refusalOf(change, resolved) {
  const key = String(change?.id ?? "");
  if (!key || RESERVED_KEYS.has(key) || NOT_AN_ID.has(key) || RESERVED_KEYS.has(resolved.key))
    return "not a capability id";
  if (resolved.unknownTool) return "unknown tool action";
  const action = resolved.action;
  if (action && change.enabled === true && action.default === "off" && change.explicit !== true)
    return action.sensitive
      ? "this action is sensitive and is only turned on from its own switch"
      : "this action is off by default and is only turned on from its own switch";
  return null;
}

function setEnabled(roots, id, enabled, options = {}) {
  const { workspaceRoot } = roots || {};
  if (!workspaceRoot) return { ok: false, error: "no workspace root selected" };
  const done = setEnabledMany(roots, [{ id, enabled, explicit: options.explicit === true }]);
  if (!done.ok && !done.applied?.length)
    return {
      ok: false,
      id,
      enabled: Boolean(enabled),
      error: done.error || done.refused?.[0]?.reason,
    };
  const refused = done.refused?.[0];
  return {
    ok: !refused,
    id,
    key: done.applied?.[0]?.key || String(id),
    enabled: Boolean(enabled),
    error: refused ? refused.reason : undefined,
  };
}

/** The listed item of the same kind that an exact old id means now. */
function findExactAlias(listing, id) {
  const hits = (listing.items || []).filter(
    (item) =>
      Array.isArray(item.aliases) && item.aliases.includes(id) && id.startsWith(`${item.tree}/`),
  );
  return hits.find((item) => item.origin === "app") || hits[0] || null;
}

/** The listed item with exactly this id (a suffix does not count here). */
function findExactIn(listing, id) {
  const hit = findIn(listing.items, id);
  return hit?.id === id ? hit : null;
}

/** Why an added item cannot be switched on: it has no code, or its files are not the ones that were checked. */
function blockedItem(item) {
  if (item?.gone) return 'its file is missing from the installed app; say "repair your files"';
  if (item?.status === "unbuilt")
    return "it came with the last update of the FRIDAY folder and is in the app after the next build";
  if (!item || item.origin !== "workspace" || !kinds.kindOf(item.tree) || !item.manifestFile)
    return null;
  const state = lifecycle.diskState(item.path, workspaceOf(item));
  if (state.draft) return kinds.kindOf(item.tree).noCode;
  return state.changed ? state.problem : null;
}
/** The workspace an added item lies in, for the calls that need its record: `{ id, workspaceRoot }`. */
function workspaceOf(item) {
  const depth = item.id.split("/").length;
  const file = item.manifestFile === item.path;
  return {
    id: item.id,
    workspaceRoot: path.resolve(item.path, ...Array(file ? 3 : depth).fill("..")),
  };
}
/** The owner's yes to items nobody tested, each pinned to the files it has now, in one write of the trust record. */
function trustByOwner(workspaceRoot, items) {
  const rows = [];
  for (const item of items) {
    if (item?.origin !== "workspace" || !kinds.kindOf(item.tree) || !item.manifestFile) continue;
    const state = lifecycle.diskState(item.path, { id: item.id, workspaceRoot });
    if (!state.sha256 || !state.problem || state.draft) continue;
    const { manifest } = kinds.manifestIn(item.path, item.tree);
    const row = trust.trustOf(workspaceRoot, item.id) || {};
    const { error: _error, ...kept } = row;
    const { sha256, derived } = state;
    rows.push([
      item.id,
      {
        ...kept,
        status: "owner",
        sha256,
        risk: derived,
        at: Date.now(),
        check: {
          ...(row.check || {}),
          trusted: { sha256, tiers: tiersOf(item.tree, manifest, derived) },
        },
      },
    ]);
  }
  if (rows.length)
    trust.edit(workspaceRoot, (known) => {
      for (const [id, row] of rows) known[id] = row;
    });
}

/**
 * Many switches in one guarded write of the record. `changes` is `[{ id, enabled, explicit? }]`
 * (`enabled: null` removes the switch). Legacy tool ids are rewritten to their toolkit action;
 * an action whose default is off is only switched on with `explicit: true` (the owner's own
 * per-action switch). Returns `{ ok, applied: [{ id, key, enabled }], refused: [{ id, reason }] }`.
 */
function setEnabledMany(roots, changes) {
  const { workspaceRoot } = roots || {};
  if (!workspaceRoot)
    return { ok: false, error: "no workspace root selected", applied: [], refused: [] };
  const wanted = Array.isArray(changes) ? changes.filter(isPlain) : [];
  const needsCatalog = wanted.some((change) => String(change.id ?? "").includes("/"));
  let listing = null;
  if (needsCatalog) {
    try {
      listing = list(roots);
    } catch {
      listing = null;
    }
  }
  const applied = [];
  const refused = [];
  const plan = [];
  for (const change of wanted) {
    const resolved = toggleKey(listing, change.id);
    // Without the catalogue a tool switch cannot be checked against its action's default, so
    // nothing in the tools tree is switched on blind.
    const blind =
      needsCatalog &&
      !listing &&
      change.enabled === true &&
      String(change.id ?? "").startsWith("tools/")
        ? "the tool catalogue could not be read, so this tool is not turned on"
        : null;
    const item = resolved.item || (listing ? findExactIn(listing, resolved.key) : null);
    const reason =
      blind || refusalOf(change, resolved) || (change.enabled === true && blockedItem(item));
    if (reason) {
      refused.push({ id: String(change.id ?? ""), reason });
      continue;
    }
    plan.push({ change, resolved, item });
  }
  // His own yes to something nobody tested counts for the files it has now, and for no others.
  trustByOwner(
    workspaceRoot,
    plan.filter(({ change }) => change.enabled === true).map(({ item }) => item),
  );
  if (!plan.length) return { ok: refused.length === 0, applied, refused };
  const written = editState(workspaceRoot, (record) => {
    if (listing && !own(record, "_toolsSchema")) migrateToolToggles(record, listing);
    for (const { change, resolved } of plan) {
      applyToggle(record, change, resolved, listing);
      applied.push({
        id: String(change.id),
        key: resolved.key,
        enabled: change.enabled === null || change.reset === true ? null : Boolean(change.enabled),
      });
    }
  });
  if (!written.ok) return { ok: false, error: written.error, applied: [], refused };
  return { ok: refused.length === 0, applied, refused };
}

/**
 * Folds the record's legacy tool switches (one per old single-purpose pack) into the toolkit
 * actions they now point at, once (`_toolsSchema: 2` marks it). The owner's own switch on the
 * action wins; see mergeLegacy for how several legacy switches meet. Mutates and returns `record`.
 */
function migrateToolToggles(record, listing) {
  if (!isPlain(record) || !listing) return record;
  const aliases = isPlain(listing.aliasIndex) ? listing.aliasIndex : {};
  const byId = new Map((listing.items || []).map((item) => [item.id, item]));
  const groups = new Map();
  for (const key of Object.keys(record)) {
    if (!own(aliases, key) || byId.has(key) || typeof record[key] !== "boolean") continue;
    const alias = aliases[key];
    const target = alias.action ? `${alias.toolkitId}#${alias.action}` : alias.toolkitId;
    if (!groups.has(target)) groups.set(target, { alias, keys: [] });
    groups.get(target).keys.push(key);
  }
  for (const [target, { alias, keys }] of groups) {
    const values = keys.map((key) => record[key]);
    for (const key of keys) delete record[key];
    if (typeof record[target] === "boolean") continue;
    const item = byId.get(alias.toolkitId);
    const action = alias.action
      ? (item?.actions || []).find((entry) => entry.name === alias.action)
      : null;
    if (!action) {
      // A legacy id that stood for a whole toolkit: only an off carries over.
      if (values.every((value) => value === false)) record[target] = false;
      continue;
    }
    const merged = mergeLegacy(values, effectiveRiskOf(action), action.sensitive);
    if (typeof merged === "boolean") record[target] = merged;
  }
  record._toolsSchema = 2;
  return record;
}

/** Every record key a toggle of a listed item may use: the item ids and the tool action keys. */
function toggleIds(listing) {
  const ids = new Set();
  for (const item of listing?.items || []) {
    ids.add(item.id.toLowerCase());
    for (const action of item.tree === "tools" ? item.actions || [] : [])
      ids.add(`${item.id}#${action.name}`.toLowerCase());
  }
  return ids;
}

/**
 * Watches every capability tree folder in both roots and calls `onChange`
 * (debounced, one call per burst) when something is added, changed or removed. One watcher per
 * folder, never two for the same path.
 *
 * The index generation moves at once on every relevant event, so a `list()` in the debounce
 * window is already fresh. Noise (a plugin's data folder, temp, log and cache files) moves
 * nothing and calls nobody. `options.handles === false` opens no watcher at all (the low-memory
 * tier): the index then validates by stat at the next `list()` and `onChange` is never called.
 */
function watch({ appRoot, workspaceRoot }, onChange, options = {}) {
  if (options.handles === false) return () => {};
  const key = rootsKey(appRoot || null, workspaceRoot || null);
  const watchers = new Map();
  const handle = { ok: true, ensure: () => {} };
  let timer = null;
  let stopped = false;
  const fire = (info) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      try {
        onChange(info);
      } catch {
        /* a listener must never break discovery */
      }
    }, 300);
  };
  const drop = (dir) => {
    try {
      watchers.get(dir)?.close();
    } catch {
      /* already closed */
    }
    watchers.delete(dir);
  };

  const ensure = () => {
    for (const root of [appRoot, workspaceRoot]) {
      if (!root || !fs.existsSync(root)) continue;
      for (const tree of Object.keys(TREES)) {
        const dir = path.join(root, tree);
        if (watchers.has(dir) && !fs.existsSync(dir)) drop(dir);
        if (!fs.existsSync(dir) || watchers.has(dir)) continue;
        try {
          const watcher = fs.watch(dir, { recursive: true }, (event, file) => {
            const rel = file ? String(file) : null;
            if (rel && idx.isNoisePath(tree, rel, TREES[tree].names)) return;
            // Windows reports a folder's own "change" when a file inside it is written (its modified time moved).
            // That is the write the filter above already judged, not a folder that appeared or went (those are
            // "rename" events), so an existing folder with a plain change event moves nothing.
            if (rel && event === "change") {
              try {
                if (fs.statSync(path.join(dir, rel)).isDirectory()) return;
              } catch {
                /* gone: let it through */
              }
            }
            index.generation += 1;
            fire({ tree, file: rel, root });
          });
          // A watcher that failed is a watcher we cannot trust: fall back to stat validation.
          watcher.on("error", () => {
            handle.ok = false;
            index.generation += 1;
          });
          watchers.set(dir, watcher);
        } catch {
          // Watching is best-effort; without it the index validates by stat on every list().
          handle.ok = false;
        }
      }
    }
  };
  handle.ensure = () => {
    if (!stopped) ensure();
  };
  ensure();

  const set = index.watches.get(key) || new Set();
  set.add(handle);
  index.watches.set(key, set);
  index.generation += 1;

  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    for (const dir of [...watchers.keys()]) drop(dir);
    set.delete(handle);
    if (!set.size) index.watches.delete(key);
    index.generation += 1;
  };
}

/* --------------------------------------------------------------- install */
// A "pack" is one installable capability: a manifest plus the files it needs.
// Installing writes real folders into the selected workspace, so discovery,
// the skill runtime and the plugin loader all pick it up immediately.

const DEFAULT_SEGMENT = {
  agents: "installed",
  skills: "custom",
  tools: "custom",
  modules: "custom",
  plugins: "installed",
  workflows: "saved",
  models: "configs",
};

const slugify = (value, noun) => toolPack.slugify(value, noun);

// Historical / singular / display spellings a pack author may write. Routing
// must never depend on the exact word used: "Agent", "agent", "ai-agent" and
// "agents" all mean the SAME first-class tree in friday-contract.cjs.
const TREE_ALIASES = {
  agent: "agents",
  "ai-agent": "agents",
  assistant: "agents",
  skill: "skills",
  ability: "skills",
  tool: "tools",
  command: "tools",
  module: "modules",
  extension: "modules",
  plugin: "plugins",
  "plug-in": "plugins",
  addon: "plugins",
  "add-on": "plugins",
  workflow: "workflows",
  automation: "workflows",
  flow: "workflows",
  model: "models",
};

const canonicalTree = (value) => {
  const key = String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, "-");
  if (TREES[key]) return key;
  return TREE_ALIASES[key] || null;
};

/**
 * The single routing decision: which capability tree does this pack belong to?
 *
 * Order of authority — an explicit declaration always wins, then the pack's
 * real content shape (pack-shape.cjs), then the page / import source the owner
 * used. Skills / Tools / Agents imports refuse a content/page mismatch in
 * installPack() instead of rewriting the pack into the page's tree.
 */
function resolveTree(pack, hint) {
  const p = pack || {};
  const declared =
    canonicalTree(p.tree) ||
    canonicalTree(p.kind) ||
    canonicalTree(p.type) ||
    canonicalTree(p.category && TREE_ALIASES[String(p.category).toLowerCase()] ? p.category : "");
  if (declared) return declared;

  const detected = packShape.detectPackShape(p);
  if (detected.tree) return detected.tree;

  const fromHint = canonicalTree(hint);
  if (fromHint) return fromHint;

  // Shape inference — only used when nothing was declared anywhere.
  if (canonicalTree(p.manifestName)) return canonicalTree(p.manifestName);
  if (Array.isArray(p.steps) || Array.isArray(p.nodes) || p.schedule) return "workflows";
  if (Array.isArray(p.agents) || p.goal || p.persona) return "agents";
  if (p.provider && (p.contextWindow || p.parameters)) return "models";
  if (/\.(cjs|js)$/i.test(String(p.entry || "")) && Array.isArray(p.hooks)) return "plugins";
  if (p.code || Array.isArray(p.inputs)) return "skills";
  if (p.command || p.exec || p.binary) return "tools";
  return null;
}

function packDir(workspaceRoot, tree, segment, slug) {
  return path.join(workspaceRoot, tree, segment, slug);
}

/**
 * The `actions` map an installed (imported, forged or written) tool pack gets: every action
 * off, no kernel tool, no mirror, each tier raised to what the code does. Null for a schema-1
 * pack, which stays one `run` action.
 */
function installedToolActions(pack, derived) {
  if (!isPlain(pack.actions)) return null;
  const out = {};
  for (const action of parseToolSpec({ ...pack, enabled: false }, { trustKernel: false }).actions) {
    const risk = maxRisk(action.risk, derived);
    out[action.name] = {
      summary: action.summary,
      ...(action.description ? { description: action.description } : {}),
      risk,
      default: "off",
      ...(action.sensitive ? { sensitive: true } : {}),
      ...(action.keywords.length ? { keywords: action.keywords } : {}),
      params: action.params,
      ...(action.example ? { example: action.example } : {}),
      ...(action.approvalPrompt ? { approvalPrompt: action.approvalPrompt } : {}),
      // Detection facts and output limits travel with the pack; they never raise what it may do.
      ...(action.private ? { private: true } : {}),
      ...(action.network ? { network: true } : {}),
      ...(action.phrases.length ? { phrases: action.phrases } : {}),
      ...(action.secretParams.length ? { secretParams: action.secretParams } : {}),
      ...(action.limits ? { limits: action.limits } : {}),
      ...(action.requires
        ? {
            requires: Object.fromEntries(
              Object.entries(action.requires).filter(([key]) => key !== "secrets"),
            ),
          }
        : {}),
    };
  }
  return Object.keys(out).length ? out : null;
}

/** Is this action turned on by a passing check alone: safe and not sensitive. */
const quietAction = (action) => effectiveRiskOf(action) === "safe" && !action.sensitive;

/**
 * What of an item has a switch of its own, with its tier raised to what the code does (`derived`): every action of a tool;
 * any other kind is one thing (`run`) with one switch, its id.
 */
const checkedActions = (tree, manifest, derived) =>
  tree === "tools"
    ? parseToolSpec(manifest, { trustKernel: false }).actions.map((action) => ({
        ...action,
        risk: maxRisk(action.risk, derived),
      }))
    : [{ name: "run", risk: maxRisk(tierOf(manifest?.risk), derived), sensitive: false }];
const switchKey = (tree, id, name) => (tree === "tools" ? `${id}#${name}` : id);
const tiersOf = (tree, manifest, derived) =>
  Object.fromEntries(
    checkedActions(tree, manifest, derived).map((action) => [action.name, action.risk]),
  );

/**
 * The switches the owner set himself, `{ action: boolean }`: what the record says now where it differs from what FRIDAY
 * last wrote (`check.applied`), over the choices already known. A check or an update never loses one. `check` comes from
 * FRIDAY's trust record, never from the pack.
 */
function ownerChoices(tree, manifest, check, record, id) {
  const choices = isPlain(check?.choices) ? { ...check.choices } : {};
  if (!manifest) return choices;
  for (const action of checkedActions(tree, manifest, "safe")) {
    const ownSwitch = record[switchKey(tree, id, action.name)];
    const now = typeof ownSwitch === "boolean" ? ownSwitch : record[id];
    if (typeof now !== "boolean") continue;
    const applied = isPlain(check?.applied)
      ? check.applied[action.name] === true
      : check?.status === "verified"
        ? tree !== "workflows" && quietAction(action)
        : check?.status
          ? false
          : null;
    // A toolkit-wide "on" never turned a default-off action on, so it is no choice about one.
    if (typeof ownSwitch !== "boolean" && now === true && applied !== true) continue;
    if (now !== applied) choices[action.name] = now;
  }
  return choices;
}

/** The hash and tiers of the last version that was trusted: an owner's "on" of a write action holds only for it. */
function trustedOf(check) {
  if (check?.status !== "verified" || !check.sha256)
    return isPlain(check?.trusted) ? check.trusted : null;
  return { sha256: check.sha256, tiers: isPlain(check.tiers) ? check.tiers : {} };
}

/**
 * The check a version starts with: pending, with what must outlive the change (the owner's choices, the last trusted
 * hash). `diff` (tool-pack.cjs diffPacks) names what the new version asks for on top: a new permission or host, or a
 * raised tier, keeps what it touches off until the owner turns it on.
 */
function pendingVerification(workspaceRoot, id, diff, next = null) {
  const tree = kinds.treeOf(id);
  const check = trust.trustOf(workspaceRoot, id)?.check || null;
  const dir = packPath(workspaceRoot, id);
  const current = dir && fs.existsSync(dir) ? kinds.manifestIn(dir, tree).manifest : null;
  // A folder nobody installed has a switch of the owner's at most by accident: it chooses nothing for the new version.
  const choices = check ? ownerChoices(tree, current, check, readOverrides(workspaceRoot), id) : {};
  const trusted = trustedOf(check);
  const wider = Boolean(diff && (diff.newPermissions.length || diff.newHosts.length));
  const raised = (diff?.raisedTiers || []).map((row) => row.action);
  const held =
    tree !== "tools"
      ? wider || raised.length
        ? ["run"]
        : []
      : wider
        ? checkedActions(tree, next, "safe").map((action) => action.name)
        : raised;
  for (const name of held) choices[name] = false;
  return {
    status: "pending",
    at: Date.now(),
    ...(Object.keys(choices).length ? { choices } : {}),
    ...(trusted ? { trusted } : {}),
    ...(held.length ? { held } : {}),
  };
}

/** Turns an item and every action of it off in the owner's record, so nothing old stays on while a new version is checked. */
function switchOff(workspaceRoot, id, manifest) {
  const tree = kinds.treeOf(id);
  return editState(workspaceRoot, (record) => {
    for (const key of Object.keys(record)) if (key.startsWith(`${id}#`)) delete record[key];
    record[id] = false;
    for (const action of checkedActions(tree, manifest, "safe"))
      record[switchKey(tree, id, action.name)] = false;
  });
}

/** `1.2.3` -> `1.2.4`; anything else gets a last part. */
function nextVersion(version) {
  const parts = /^v?(\d+(?:\.\d+)*)/.exec(String(version || ""))?.[1].split(".") || ["1", "0", "0"];
  parts[parts.length - 1] = String(Number(parts[parts.length - 1]) + 1);
  return parts.join(".");
}

/** Is this folder of the owner's only what an update left behind (legacy-items.cjs), so that a new item may lie there? */
const isLeftover = (workspaceRoot, id, dir) =>
  !trust.trustOf(workspaceRoot, id) &&
  !own(readOverrides(workspaceRoot).forks, id) &&
  legacy.isLeftBehind(id, dir);

/** The place a new item gets: its own, or beside the one that ships with FRIDAY under that id, unless `replace`. */
function placeOf(roots, tree, segment, slug, replace) {
  const { appRoot, workspaceRoot } = roots;
  const names = kinds.manifestNames(tree);
  const ships = (seg, name) =>
    Boolean(appRoot) &&
    path.resolve(appRoot) !== path.resolve(workspaceRoot) &&
    [seg, ...(seg === FORMER_HOMES[tree] ? [SHIPPED_HOME] : [])].some((place) =>
      names.some((file) => fs.existsSync(path.join(appRoot, tree, place, name, file))),
    );
  const id = `${tree}/${segment}/${slug}`;
  const dir = packDir(workspaceRoot, tree, segment, slug);
  const here = fs.existsSync(dir) && !isLeftover(workspaceRoot, id, dir);
  if (replace || !ships(segment, slug) || here) {
    // His own item that only has the name of a shipped one stands in for nothing.
    const state = readOverrides(workspaceRoot);
    const his =
      here &&
      segment === FORMER_HOMES[tree] &&
      !isCopyOfShipped(
        { id, provenance: null },
        isPlain(state.forks) ? state.forks : {},
        trust.read(workspaceRoot).items,
      );
    return { segment, slug, shipped: ships(segment, slug) && !his, renamedFrom: null };
  }
  return {
    segment: DEFAULT_SEGMENT[tree],
    slug: `${slug}-custom`,
    shipped: false,
    renamedFrom: `${tree}/${segment}/${slug}`,
  };
}

/**
 * Installs or replaces one added tool: its manifest in the shape a tool has, then the one placing step every kind goes
 * through (`placeInstalled`).
 */
function installTool(roots, pack, { segment: asked, slug: wanted, provenance }, options) {
  const { segment, slug, renamedFrom, shipped } = placeOf(
    roots,
    "tools",
    asked,
    wanted,
    options.replace === true,
  );
  const refused = toolPack.scriptHelper(pack);
  if (refused) return { ok: false, error: refused };
  const set = toolPack.packFileSet(pack);
  // A tool whose code uses the internet asks for it, said or not: its first run then asks, and it shows "network".
  const permissions = toolPack.honestPermissions(pack.permissions, set.files);
  const network = permissions.includes("network");
  const settings = toolPack.normalizeSettings(pack.settings);
  if (!settings.ok) return settings;
  const secrets = toolPack.normalizeSecrets(pack.requires, permissions);
  if (!secrets.ok) return secrets;

  // The tier is never lower than what the code itself does, in every file of the pack (tool-pack.cjs derivePackRisk).
  const derived = toolPack.derivePackRisk(set.files, permissions);
  const actions = installedToolActions(network ? { ...pack, network } : pack, derived);
  const risk = actions
    ? Object.values(actions).reduce((tier, action) => maxRisk(tier, action.risk), "safe")
    : maxRisk(tierOf(pack.risk), derived);
  const name = pack.name || slug;
  const { secrets: _secretIds, ...needs } = normalizeRequires(pack.requires) || {};
  const requires = { ...needs, ...(secrets.secrets.length ? { secrets: secrets.secrets } : {}) };
  const limits = normalizeLimits(pack.limits);
  const manifest = {
    ...(actions ? { schema: 2 } : {}),
    name,
    version: String(pack.version || "1.0.0"),
    ...(pack.summary ? { summary: String(pack.summary).trim() } : {}),
    description: String(pack.description || pack.summary || "").trim(),
    category: segment === asked ? pack.category || segment : segment,
    entry: set.entry,
    inputs: Array.isArray(pack.inputs) ? pack.inputs.map(String) : [],
    permissions,
    ...(network ? { network } : {}),
    risk,
    ...(risk !== tierOf(pack.risk) ? { riskDerived: risk } : {}),
    // Installed tools start off, every action with them, until the sandbox check passes
    // and the owner turns on what may write or run.
    enabled: false,
    ...(set.draft ? { draft: true } : {}),
    ...(actions ? { actions } : {}),
    ...(settings.settings ? { settings: settings.settings } : {}),
    ...(Object.keys(requires).length ? { requires } : {}),
    ...(limits ? { limits } : {}),
    approvalPrompt: String(
      pack.approvalPrompt || `FRIDAY wants to run the tool “${name}”. Allow this?`,
    ).trim(),
    author: pack.author || "friday-marketplace",
    provenance,
    installedAt: Date.now(),
    ...(Array.isArray(pack.keywords) ? { keywords: pack.keywords.map(String).slice(0, 24) } : {}),
    ...(pack.selfTest ? { selfTest: pack.selfTest } : {}),
  };
  return placeInstalled(
    roots,
    { tree: "tools", segment, slug, pack, manifest, set, derived, renamedFrom, shipped },
    options,
  );
}

/**
 * Installs or replaces one added skill, plugin, agent, workflow or module. Every field and file it brought is kept; an
 * entry that is not in the pack is refused, never replaced by code it did not have; a pack without anything to run is a
 * draft that stays off.
 */
function installKind(roots, pack, { tree, segment: asked, slug: wanted, provenance }, options) {
  const kind = kinds.KINDS[tree];
  const said = isPlain(pack.manifest) ? pack.manifest : {};
  const declared = pack.entry ?? said.entry;
  const bad = kinds.entryProblem(declared);
  if (bad) return { ok: false, error: bad };
  const place = placeOf(roots, tree, asked, wanted, options.replace === true);
  const code = tree === "workflows" ? "" : String(pack.code || said.code || "");
  const python = /\.pyw?$/i.test(kinds.safeEntry(declared));
  const usual = code.trim()
    ? tree === "skills"
      ? toolPack.isModuleCode(code) || !/\bexports\b/.test(code)
        ? "skill.mjs"
        : "skill.cjs"
      : tree === "modules" && !/\bexports\b|\bexport\b/.test(code)
        ? "main.py"
        : toolPack.isModuleCode(code)
          ? "index.mjs"
          : "index.cjs"
    : "";
  const files = Array.isArray(pack.files) ? pack.files : [];
  const named = kinds.safeEntry(declared);
  // Its own files may hold the code under the usual name without the manifest saying so.
  const found = kinds.entryOf(
    tree,
    { entry: named },
    new Set(files.map((file) => toolPack.packRelative(file?.path)).filter(Boolean)),
  );
  const entry = code.trim() ? named || usual : found;
  if (!code.trim() && named && found !== named && files.length)
    return {
      ok: false,
      error: `Its manifest names "${named}" as the code to run, but that file is not in it, so nothing was written.`,
    };
  const set = toolPack.packFileSet(
    { code, files, language: python ? "python" : "js" },
    { entry: entry || "-", noun: kind.noun },
  );
  if (!code.trim() && !entry) set.files = set.files.filter((file) => file.path !== "-");
  const steps =
    tree === "workflows"
      ? packSteps({
          steps: [pack.steps, said.steps, pack.nodes, said.nodes].find(Array.isArray) || [],
        })
      : undefined;
  const base = kinds.carry(pack);
  const permissions = toolPack.honestPermissions(base.permissions, set.files);
  if (permissions.length > (Array.isArray(base.permissions) ? base.permissions.length : 0))
    if (kind.network({ permissions: base.permissions, capabilities: base.capabilities }))
      permissions.pop();
  const derived = kinds.deriveRisk(tree, set.files, { ...base, permissions });
  const risk =
    tree === "workflows"
      ? maxRisk(tierOf(base.risk), workflowModel.stepsRisk(steps))
      : maxRisk(tierOf(base.risk), derived);
  const manifest = kinds.buildManifest(tree, pack, {
    segment: place.segment,
    slug: place.slug,
    provenance,
    entry,
    risk,
    permissions,
    steps,
    draft: false,
    now: Date.now(),
  });
  if (JSON.stringify(manifest).length > MAX_MANIFEST_BYTES)
    return { ok: false, error: `Its manifest is larger than ${MAX_MANIFEST_BYTES / 1024} KB.` };
  if (pack.draft === true || (!entry && !kind.hasWork(manifest, set.files))) manifest.draft = true;
  return placeInstalled(roots, { tree, ...place, pack, manifest, set, derived }, options);
}

const MAX_MANIFEST_BYTES = 512 * 1024;

/**
 * The one step that writes an added item of any kind. What is already there is never overwritten unless the caller says
 * `replace`: the answer is `{ ok: false, exists: true, id, name, suggestedId, diff }`. A replace keeps the version in use
 * first (with its switches and its check), turns every switch off, and puts the new files in whole; markVerified then keeps
 * the new version or puts the old one back. An id that ships with FRIDAY is installed beside it unless `replace`.
 */
function placeInstalled(roots, item, options) {
  const { workspaceRoot } = roots;
  const { tree, segment, slug, pack, manifest, set, derived, renamedFrom, shipped } = item;
  const { noun, write: manifestName } = kinds.KINDS[tree];
  const id = `${tree}/${segment}/${slug}`;
  const dir = packDir(workspaceRoot, tree, segment, slug);
  const answer = {
    ok: true,
    id,
    tree,
    segment,
    slug,
    path: dir,
    enabled: false,
    // The caller (main.cjs) must run capability-verify before this pack counts
    // as working; discovery keeps it visible but disabled until then.
    needsVerification: true,
    ...(manifest.draft ? { draft: true } : {}),
    ...(set.skipped.length ? { skippedFiles: set.skipped } : {}),
    ...(renamedFrom ? { renamedFrom } : {}),
  };

  const there = fs.existsSync(dir);
  // What an update left in his folder is kept as an old version and makes room, without a question.
  const existing = there && !isLeftover(workspaceRoot, id, dir);
  const old = existing ? lifecycle.loadPack(dir, tree, id) : null;
  const current = old?.ok ? old.manifest : existing ? kinds.manifestIn(dir, tree).manifest : null;
  const row = trust.trustOf(workspaceRoot, id);
  const plain = (value) => ({ ...value, author: null, provenance: null });
  const hashOf = (value, files) => toolPack.packHash(plain(value), files, { tree });
  if (old?.ok && hashOf(old.manifest, old.files) === hashOf(manifest, sorted(set.files)))
    return { ...answer, version: manifest.version, unchanged: true, replaced: false };
  const diff = current ? toolPack.diffPacks(current, manifest) : null;
  if (existing && options.replace !== true) {
    const free = `${tree}/${segment}/${lifecycle.freeSlug(roots, segment, slug, tree)}`;
    const shown = String(current?.name || slug);
    return {
      ok: false,
      exists: true,
      id,
      name: shown,
      version: String(current?.version || ""),
      suggestedId: free,
      ...(diff ? { diff } : {}),
      error: `You already have ${/^[aeiou]/.test(noun) ? "an" : "a"} ${noun} named “${shown}” (${id}). Replace it, or save this one as ${free}.`,
    };
  }
  const from = current ? String(current.version || "1.0.0") : null;
  if (current && options.bump === true && !versionGreater(manifest.version, from)) {
    const next = nextVersion(from);
    manifest.version =
      typeof current.version === "number" && /^\d+$/.test(next) ? Number(next) : next;
  }
  // An edit keeps where the item came from, so its source can still bring an update.
  const source =
    lifecycle.cleanSource(options.source) ||
    lifecycle.cleanSource(row?.source) ||
    lifecycle.cleanSource(options.fallbackSource);
  if (source) manifest.source = source;
  const switches = lifecycle.switchesOf(workspaceRoot, id);
  // A copy that stands in for something that ships remembers the switches it had, for when the copy is removed.
  const shadowed = row?.shadowedSwitches || (!existing && shipped ? switches : null);
  const pending = pendingVerification(workspaceRoot, id, diff, manifest);
  // Text that reads as an order to the model keeps the item out of the model's catalogue until the owner clears it.
  const warnings = toolPack.scanDescriptions(manifest);
  if (warnings.length) pending.warnings = warnings;
  if (there) {
    const kept = lifecycle.archiveVersion(
      roots,
      id,
      options.reason || `Before version ${manifest.version}`,
    );
    if (!kept.ok) return kept;
    const back = current ? lifecycle.fallbackStamp(row?.check, kept.stamp) : null;
    if (back) pending.previous = back;
  }
  manifest.verification = pending;
  const off = switchOff(workspaceRoot, id, manifest);
  if (!off.ok) return { ok: false, error: off.error };
  const placed = lifecycle.placePack(workspaceRoot, dir, (staged) => {
    for (const file of set.files) {
      const target = path.join(staged, ...file.path.split("/"));
      if (!contains(staged, target)) throw new Error(`${file.path} is outside the pack`);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, file.data);
    }
    if (!set.files.some((file) => /^readme\.md$/i.test(file.path)))
      fs.writeFileSync(
        path.join(staged, "README.md"),
        `# ${manifest.name}\n\n${pack.description || manifest.description || ""}\n\n- tree: ${tree}/${segment}\n- installed: ${new Date().toISOString()}\n`,
        "utf8",
      );
    fs.writeFileSync(path.join(staged, manifestName), `${JSON.stringify(manifest, null, 2)}\n`);
  });
  if (!placed.ok) {
    lifecycle.writeSwitches(workspaceRoot, id, switches);
    return placed;
  }
  const noted = trust.setTrust(workspaceRoot, id, {
    status: "pending",
    risk: derived,
    at: Date.now(),
    check: pending,
    ...(source ? { source } : {}),
    ...(shadowed ? { shadowedSwitches: shadowed } : {}),
  });
  invalidate();
  return {
    ...answer,
    version: manifest.version,
    replaced: existing,
    ...(existing
      ? {
          previousVersion: from,
          diff,
          ...(versionGreater(from, manifest.version) ? { downgrade: true } : {}),
        }
      : {}),
    ...(warnings.length ? { warnings } : {}),
    ...(noted.ok ? {} : { warning: noted.error }),
  };
}

/** A pack's files in the order they are read from disk. */
const sorted = (files) =>
  [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

/** Writes one capability pack into the workspace. Returns { ok, id, path }. */
function installPack(roots, pack, hint, options = {}) {
  const { workspaceRoot } = roots || {};
  invalidate(); // the tree changes in here; the index re-reads it at the next list()
  if (!workspaceRoot) return { ok: false, error: "No FRIDAY workspace is selected." };
  const gated = packShape.assertMatchesSection(pack, hint);
  if (!gated.ok) return { ok: false, error: gated.error };
  const tree = resolveTree(pack, hint);
  if (!pack || !tree)
    return {
      ok: false,
      error:
        "This pack does not say which capability tree it belongs to (agents, skills, tools, modules, plugins, workflows or models).",
    };

  // A catalogue entry (a tool, or a plugin or module whose work a toolkit does) for one of FRIDAY's shipped toolkits, or
  // one action of it, is already installed: nothing is written, and the Tools switch turns it on.
  if (
    ["tools", "plugins", "modules"].includes(tree) &&
    typeof pack.builtin === "string" &&
    pack.builtin
  ) {
    const builtin = pack.builtin.trim();
    if (!/^tools\/[a-z0-9-]+\/[a-z0-9-]+(?:#[a-z][a-z0-9_]*)?$/.test(builtin))
      return { ok: false, error: "That built-in tool id is not valid." };
    return {
      ok: true,
      builtin,
      id: builtin.split("#")[0],
      tree: "tools",
      written: false,
      enabled: false,
      needsVerification: false,
    };
  }

  // A full id ("agents/custom/x") says its place too, so an edit lands on the item it edits.
  const [idTree, idSegment, idName] = String(pack.id || "").split("/");
  const asked = pack.segment || (tree !== "tools" && idTree === tree && idName ? idSegment : "");
  // `core` is FRIDAY's own: what he adds or edits lies in his folder, which no update and no build ever touches.
  const his = asked === SHIPPED_HOME && own(FORMER_HOMES, tree) ? FORMER_HOMES[tree] : asked;
  const place = TREES[tree].segments.includes(his) ? his : DEFAULT_SEGMENT[tree];
  const slug = slugify(pack.slug || pack.id || pack.name, kinds.KINDS[tree]?.noun);
  if (!slug) return { ok: false, error: "The pack needs an id." };
  // The id becomes a folder name: never one that points elsewhere or that Windows cannot hold.
  if (!/^[a-z0-9_]/.test(slug) || slug.length > 100 || isUnsafeSegment(slug))
    return { ok: false, error: `"${slug}" cannot be used as an id.` };
  // A copy an older FRIDAY put into `core` for him stays where it is.
  const segment =
    place !== asked && trust.trustOf(workspaceRoot, `${tree}/${asked}/${slug}`) ? asked : place;
  // Where the pack came from. The value comes from the trusted `options` argument of an
  // internal caller; the pack body (a web or marketplace file) may claim only "forge", and
  // nobody can claim "release-content": only Update content (importer.cjs) writes that mark,
  // because it makes the item overwritable by the next release. Otherwise a page/import hint
  // means an import and a plain install is the marketplace path.
  const trusted = PROVENANCE.has(options?.provenance)
    ? options.provenance
    : BODY_PROVENANCE.has(pack.provenance)
      ? pack.provenance
      : null;
  const provenance =
    trusted && trusted !== "release-content" ? trusted : hint ? "import" : "marketplace";

  if (tree === "tools")
    return installTool(roots, pack, { segment, slug, provenance }, options || {});

  if (kinds.KINDS[tree])
    return installKind(roots, pack, { tree, segment, slug, provenance }, options || {});
  return installModelConfig(roots, pack, { segment, slug, provenance });
}

/** A model row is data, not code: its manifest is written and there is nothing to run or to switch on by a check. */
function installModelConfig({ workspaceRoot }, pack, { segment, slug, provenance }) {
  const dir = packDir(workspaceRoot, "models", segment, slug);
  const manifest = {
    ...kinds.carry(pack),
    id: `models/${segment}/${slug}`,
    name: pack.name || slug,
    version: String(pack.version || "1.0.0"),
    description: pack.description || "",
    category: pack.category || segment,
    author: pack.author || "friday-marketplace",
    enabled: false,
    installedAt: Date.now(),
    provenance,
  };
  if (!writeJson(path.join(dir, "manifest.json"), manifest))
    return { ok: false, error: "The model row could not be written." };
  return {
    ok: true,
    id: `models/${segment}/${slug}`,
    tree: "models",
    segment,
    slug,
    path: dir,
    enabled: false,
    needsVerification: true,
  };
}

/**
 * Folder of an installed pack id (`tree/segment/slug` or shipped `modules/<name>`), or null. The id comes from a page, a
 * chat or a file, and the folder it names is written and deleted: every part must be one plain name, so an id such as
 * `tools/custom/..` or one that spells nothing (`tools/custom/!!!`) can never name a folder above or beside the pack.
 */
function packPath(workspaceRoot, id) {
  const parts = String(id || "").split("/");
  if (!workspaceRoot || !own(TREES, parts[0])) return null;
  if (parts.length !== 3 && !(parts.length === 2 && parts[0] === "modules")) return null;
  const plain = (part) =>
    Boolean(part) && !/^\.+$/.test(part) && !part.includes("\\") && !isUnsafeSegment(part);
  const name = parts.pop();
  if (!parts.every(plain) || !plain(name)) return null;
  const home = path.join(workspaceRoot, ...parts);
  // A folder the owner made himself may carry capitals or spaces; a pack FRIDAY wrote has its id as its name.
  if (fs.existsSync(path.join(home, name))) return path.join(home, name);
  // A name with no Latin letter names no folder FRIDAY wrote; the id she made for it does.
  const slug = /[a-z0-9]/i.test(name) ? slugify(name) : "";
  return plain(slug) ? path.join(home, slug) : null;
}

/** What a smoke test found, as it is kept in the pack's manifest. */
function verificationRecord(ok, result) {
  return {
    status: ok ? "verified" : result?.status || "failed",
    at: Date.now(),
    mode: result?.mode || null,
    error: ok ? null : String(result?.error || "").slice(-1200) || null,
    guide: ok ? null : result?.guide || null,
    installedDependencies: Array.isArray(result?.installed) ? result.installed : [],
  };
}

/**
 * Records what the check of an installed item of any kind found. A pass pins the hash of what was tested and turns on only its safe actions the owner has
 * not switched off (by the tier FRIDAY derived from every file); an action that writes or runs stays on only when the owner
 * turned it on for exactly these files. A failure turns everything off, or, when the version before is kept, puts that
 * version back as it was (`restored`). A result for other files than the ones on disk changes nothing.
 */
function markVerified({ workspaceRoot }, id, result) {
  invalidate(); // the tree changes in here; the index re-reads it at the next list()
  if (RESERVED_KEYS.has(String(id)) || NOT_AN_ID.has(String(id)))
    return { ok: false, error: "not a capability id" };
  const dir = packPath(workspaceRoot, id);
  if (!dir || !fs.existsSync(dir)) return { ok: false, error: "Not installed in this workspace." };
  const tree = kinds.treeOf(id);
  if (!tree) return markModelRow(workspaceRoot, id, dir, result);
  const found = kinds.manifestIn(dir, tree);
  const { manifest } = found;
  if (!manifest) return { ok: false, error: "The installed pack has no readable manifest." };
  const pack = lifecycle.loadPack(dir, tree, id);
  if (pack.ok && result?.sha256 && result.sha256 !== pack.sha256)
    return {
      ok: false,
      id,
      changed: true,
      error: `The ${kinds.kindOf(id).noun} changed while it was tested. Test it again.`,
    };
  // A folder without a row was put here by hand: what its own manifest says about a check, a choice of the owner or a
  // cleared warning is only its author's word, and is never read.
  const row = trust.trustOf(workspaceRoot, id);
  const before = isPlain(row?.check) ? row.check : {};
  const record = readOverrides(workspaceRoot);
  const ok = Boolean(result?.ok) && pack.ok && !pack.draft;
  const check = verificationRecord(ok, pack.ok ? result : { ...result, error: pack.error });
  if (!ok && before.previous) {
    const back = lifecycle.reinstateVersion({ workspaceRoot }, id, before.previous);
    if (back.ok) {
      const switches = lifecycle.switchesOf(workspaceRoot, id);
      const actions = Object.entries(switches).filter(
        ([key]) => tree !== "tools" || key.includes("#"),
      );
      const names = (on) =>
        actions
          .filter(([, value]) => value === on)
          .map(([key]) => (tree === "tools" ? key.split("#")[1] : "run"));
      return {
        ok: true,
        id,
        enabled: names(true).length > 0,
        enabledActions: names(true),
        waitingActions: names(false),
        verification: check,
        restored: { version: back.version },
        ...(back.warning ? { warning: back.warning } : {}),
      };
    }
    check.error = `${check.error || ""}\n${back.error}`.trim();
  }
  manifest.enabled = ok;
  for (const field of ["tools", "commands"]) {
    const names = idx.normalizeNames(result?.[field]);
    if (names.length && !Array.isArray(manifest[field])) manifest[field] = names;
  }
  const derived = pack.ok ? pack.derived : "exec";
  const actions = checkedActions(
    tree,
    result?.risk
      ? { ...manifest, risk: maxRisk(tierOf(manifest.risk), tierOf(result.risk)) }
      : manifest,
    derived,
  );
  const choices = row ? ownerChoices(tree, manifest, before, record, id) : {};
  const trusted = trustedOf(before);
  const sha256 = pack.ok ? toolPack.packHash(manifest, pack.files, { tree }) : null;
  const applied = {};
  for (const action of actions) {
    const same =
      Boolean(trusted) && trusted.sha256 === sha256 && trusted.tiers?.[action.name] === action.risk;
    const choice = choices[action.name];
    // A workflow may have a timetable, so a check never starts one: it stays as the owner had it, unless its steps may
    // now do more than before.
    const keeps =
      tree === "workflows" &&
      choice === true &&
      Boolean(trusted) &&
      RISK_RANK[action.risk] <= (RISK_RANK[trusted.tiers?.[action.name]] ?? 0);
    const quiet = tree !== "workflows" && quietAction(action);
    const on = choice === false ? false : quiet || keeps || (choice === true && same);
    if (ok && choice === true && !on) delete choices[action.name];
    applied[action.name] = ok && on;
  }
  for (const name of Object.keys(choices)) if (!own(applied, name)) delete choices[name];
  if (ok) {
    check.sha256 = sha256;
    check.tiers = Object.fromEntries(actions.map((action) => [action.name, action.risk]));
    if (Array.isArray(before.held)) check.held = before.held.filter((n) => applied[n] === false);
  }
  check.applied = applied;
  if (Object.keys(choices).length) check.choices = choices;
  if (!ok && trusted) check.trusted = trusted;
  const warnings = toolPack.scanDescriptions(manifest);
  if (warnings.length) check.warnings = warnings;
  if (before.warningsCleared === true) check.warningsCleared = true;
  if (Array.isArray(result?.checks)) check.checks = shortChecks(result.checks);
  manifest.verification = check;
  lifecycle.noteCheck(dir, tree, manifest, found.name);
  const on = Object.values(applied).some(Boolean);
  const noted = trust.setTrust(workspaceRoot, id, {
    status: ok ? "verified" : "failed",
    ...(sha256 ? { sha256 } : {}),
    risk: derived,
    at: Date.now(),
    check,
    ...(ok || !check.error ? {} : { error: failedText(kinds.kindOf(id).noun, result) }),
    ...(row?.source ? { source: row.source } : {}),
    ...(row?.shadowedSwitches ? { shadowedSwitches: row.shadowedSwitches } : {}),
  });
  if (!noted.ok) return { ok: false, id, error: noted.error };
  const recorded = editState(workspaceRoot, (overrides) => {
    overrides[id] = tree === "tools" ? ok : on;
    for (const [name, value] of Object.entries(applied))
      overrides[switchKey(tree, id, name)] = value;
  });
  return {
    ok: true,
    id,
    enabled: tree === "tools" ? ok : on,
    enabledActions: Object.keys(applied).filter((name) => applied[name]),
    waitingActions: Object.keys(applied).filter((name) => !applied[name]),
    ...(ok && !on
      ? { waiting: true, reason: waitingReason(tree, actions, choices, manifest) }
      : {}),
    verification: check,
    ...(recorded.ok ? {} : { warning: recorded.error }),
  };
}

const shortChecks = (checks) =>
  checks.slice(0, 40).map((row) => ({
    name: String(row?.name || "").slice(0, 120),
    ok: row?.ok === true,
    detail: String(row?.detail || "").slice(0, 300),
  }));

const failedText = (noun, result) =>
  result?.status === "draft"
    ? String(result.error || "")
    : `This ${noun} did not pass its last test, so it stays off until a test passes.`;

/** Why something that passed is still off, in the owner's words. */
function waitingReason(tree, actions, choices, manifest = {}) {
  if (Object.values(choices).includes(false))
    return "It passed its test and stays off, as you had it.";
  if (tree === "workflows") return "It passed its check. Turn it on when you want it to run.";
  if (tree === "skills" && manifest.kind === "instructions")
    return "It passed its check. Its words come from outside, so read them, then turn it on.";
  return actions.some((action) => action.risk === "exec")
    ? "It passed its test. It may run programs, so it waits for you to turn it on."
    : "It passed its test. It may change files, so it waits for you to turn it on.";
}

/** A model row has no code: the outcome is noted in its own manifest and in the owner's record. */
function markModelRow(workspaceRoot, id, dir, result) {
  const file = path.join(dir, "manifest.json");
  const manifest = readJson(file);
  if (!manifest) return { ok: false, error: "The installed pack has no readable manifest." };
  const ok = Boolean(result?.ok);
  manifest.enabled = ok;
  manifest.verification = verificationRecord(ok, result);
  writeJson(file, manifest);
  const recorded = editState(workspaceRoot, (overrides) => {
    overrides[id] = ok;
  });
  return {
    ok: true,
    id,
    enabled: ok,
    verification: manifest.verification,
    ...(recorded.ok ? {} : { warning: recorded.error }),
  };
}

/**
 * Removes an added item (what ships with FRIDAY stays). The copy is kept for an undo: `undo: { id, stamp }` brings it back
 * with its switch, its check and its data (undoUninstall). `data` says what happens to what it saved for the owner (a
 * plugin's data folder, a module's records, a tool's settings and keys): "keep" or "remove"; without a word a tool's
 * settings go and the saved data of any other kind stays, and the answer says which (`dataKept`).
 */
function uninstallPack({ workspaceRoot, appRoot, keyRoot }, id, { data } = {}) {
  invalidate(); // the tree changes in here; the index re-reads it at the next list()
  if (!workspaceRoot) return { ok: false, error: "No FRIDAY workspace is selected." };
  const [tree] = String(id || "").split("/");
  if (!own(TREES, tree)) return { ok: false, error: "Unknown capability tree." };
  const dir = packPath(workspaceRoot, id);
  if (!dir) return { ok: false, error: "Unknown capability id." };
  if (!fs.existsSync(dir)) return { ok: false, error: "Not installed in this workspace." };
  const kind = kinds.KINDS[tree];
  const row = trust.trustOf(workspaceRoot, id);
  const saved = kind && kinds.dataPath(id) ? path.join(workspaceRoot, kinds.dataPath(id)) : "";
  const hasData = Boolean(saved) && fs.existsSync(saved);
  const removeData = data === "remove" || (data !== "keep" && tree === "tools");
  let undo = null;
  if (kinds.isPackId(id)) {
    const kept = lifecycle.archiveVersion(
      { workspaceRoot, appRoot },
      id,
      "Before it was removed",
      Date.now(),
      { data: hasData && removeData ? saved : null },
    );
    if (kept.ok) undo = { id: String(id), stamp: kept.stamp };
    else if (data === "remove") return kept;
  }
  // A copy that stood in for something that ships gives it its own switches back.
  const shadowed = row?.shadowedSwitches;
  // Moved away whole first: a file somebody holds open leaves the pack as it was, never half of it.
  const { removeTree, renameWithRetry } = require("./archive-safe.cjs");
  const gone = path.join(
    workspaceRoot,
    "temporary",
    "processing",
    `removed-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
  );
  try {
    fs.mkdirSync(path.dirname(gone), { recursive: true });
    const moved = renameWithRetry(dir, gone);
    if (!moved.ok)
      return {
        ok: false,
        error: `A file of it is in use, so nothing was removed. Close it and try again. (${moved.error?.message || moved.error})`,
      };
  } catch (error) {
    return { ok: false, error: String(error?.message || error) };
  }
  removeTree(gone);
  // The shipped plugin with the name of his own one keeps to its own folder (plugins.cjs dataDirFor), so what he keeps here
  // is not read or written by it.
  if (hasData && !removeData && tree === "plugins" && shippedIdOf(id) && legacy.isOnlyHis(id))
    if (findExact(appRoot, "app", shippedIdOf(id)))
      fs.mkdirSync(path.join(path.dirname(saved), `core__${path.basename(saved)}`), {
        recursive: true,
      });
  if (hasData && removeData) {
    removeTree(saved);
    // The folder an older FRIDAY kept it in, which adoptData (plugins.cjs) copied and left there.
    if (tree === "plugins" && migrations.isApplied(workspaceRoot, `0003-plugin-data/${id}`))
      removeTree(path.join(path.dirname(saved), String(id).split("/").pop()));
    // The copy a safe write keeps beside the file holds the same records.
    if (tree === "modules") removeTree(`${saved}.bak`);
  }
  const recorded = editState(workspaceRoot, (overrides) => {
    const hadFork = isPlain(overrides.forks) && own(overrides.forks, id);
    if (hadFork) delete overrides.forks[id];
    const actionKeys = Object.keys(overrides).filter((key) => key.startsWith(`${id}#`));
    if (overrides[id] === undefined && !hadFork && !actionKeys.length) return false;
    delete overrides[id];
    for (const key of actionKeys) delete overrides[key];
    for (const [key, value] of Object.entries(isPlain(shadowed) ? shadowed : {}))
      if ((key === id || key.startsWith(`${id}#`)) && typeof value === "boolean")
        overrides[key] = value;
    return true;
  });
  if (row) trust.setTrust(workspaceRoot, id, null);
  // Its settings and key grants go with its data; the store entry of a key is cleared after (never awaited here).
  if (kind && removeData) void lifecycle.forgetTool(id, { workspaceRoot, keyRoot });
  return {
    ok: true,
    id,
    dataKept: tree === "tools" ? !removeData : hasData && !removeData,
    ...(undo ? { undo } : {}),
    ...(recorded.ok ? {} : { warning: recorded.error }),
  };
}

/** Brings a removed item back exactly as it was (`undo` of uninstallPack). A key has to be given again. */
function undoUninstall(roots, undo) {
  const id = String(undo?.id || "");
  if (!kinds.isPackId(id) || !roots?.workspaceRoot)
    return { ok: false, error: "That is not something FRIDAY removed." };
  if (lifecycle.addedDir(roots, id))
    return {
      ok: false,
      error: "Something with that name is installed again, so nothing was changed.",
    };
  return lifecycle.reinstateVersion(roots, id, String(undo.stamp || ""));
}

/** Installs a pack described by a remote JSON document (marketplace/gist/repo). */
async function installFromUrl(roots, url) {
  const target = String(url || "").trim();
  if (!/^https?:\/\//i.test(target)) return { ok: false, error: "Enter an http(s) URL." };
  let payload = null;
  try {
    const bounded = boundedInit({ redirect: "follow" }, 30_000);
    try {
      const response = await fetch(target, bounded.init);
      if (!response.ok) return { ok: false, error: `Download failed (${response.status}).` };
      payload = await response.json();
    } finally {
      bounded.clear();
    }
  } catch (error) {
    return { ok: false, error: String(error?.message || error) };
  }
  const packs = Array.isArray(payload)
    ? payload
    : Array.isArray(payload?.packs)
      ? payload.packs
      : [payload];
  // A fetched document is never trusted to say where it came from.
  const results = packs.map((pack) =>
    installPack(roots, pack, undefined, { provenance: "marketplace" }),
  );
  const failed = results.find((r) => !r.ok);
  return failed ? failed : { ok: true, installed: results.map((r) => r.id) };
}

/** The scanned item with this id in one root, or null. Ids compare without case. */
function findItem(root, origin, id) {
  const key = String(id || "").toLowerCase();
  if (!root || !key) return null;
  const items = scanRoot(root, origin, [root], { shippedOnly: origin === "app" });
  return items.find((item) => item.id.toLowerCase() === key) || null;
}

/** The scanned item with exactly this id in one root; when several carry it, the last one (as list() does). */
function findExact(root, origin, id) {
  const wanted = String(id || "");
  if (!root || !wanted) return null;
  const items = scanRoot(root, origin, [root], { shippedOnly: origin === "app" });
  const hits = items.filter((item) => item.id === wanted);
  return hits.length ? hits[hits.length - 1] : null;
}

/**
 * The shipped item his item `id` stands for: the one with this id, or the one whose copy it is in his own folder (`forks`
 * is his record of those). `free` also answers for a copy that is not made yet.
 */
function shippedFor(appRoot, id, { forks = {}, free = false } = {}) {
  if (!appRoot) return null;
  const same = findExact(appRoot, "app", id);
  if (same || !shippedIdOf(id)) return same;
  if (!free && !own(forks, id) && !legacy.shippedBefore(id)) return null;
  return findExact(appRoot, "app", shippedIdOf(id));
}

/** What a fork record says about the built-in it stands before, as it ships today; null when it stands before none. */
function forkOf(appRoot, id, now, options) {
  const builtIn = shippedFor(appRoot, id, options);
  if (!builtIn) return null;
  const shipped = builtinsSync.readBuiltins(appRoot);
  const known = shipped.ok ? shipped.byId.get(builtIn.id.toLowerCase()) : null;
  return {
    baseVersion: builtIn.version,
    baseSha256: known ? known.sha256 : builtinsSync.itemHash(builtIn.path),
    at: now(),
  };
}

/** Records that the workspace copy of a built-in is the owner's fork, cut from today's built-in. */
function recordFork({ appRoot, workspaceRoot }, id, now = Date.now) {
  if (!workspaceRoot) return { ok: false, error: "No FRIDAY workspace is selected." };
  const builtIn = findItem(appRoot, "app", id) || shippedFor(appRoot, id, { free: true });
  if (!builtIn) return { ok: false, error: "That is not a built-in capability." };
  // The copy lies in the owner's folder, or, made by an older FRIDAY, where the shipped one does.
  const kept = [builtIn.id, formerIdOf(builtIn.id)].find(
    (one) => one && one.toLowerCase() === String(id).toLowerCase(),
  );
  const copyId = kept || builtIn.id;
  const fork = forkOf(appRoot, copyId, now, { free: true });
  // Through editState like every other writer: a damaged record with no backup, or one from a
  // newer FRIDAY, is refused instead of being rebuilt around this one fork.
  const written = editState(workspaceRoot, (value) => {
    const state = upgradeState(value);
    state.forks[copyId] = fork;
    // His copy has the switch of the one it stands for, until he gives it its own.
    if (typeof state[copyId] !== "boolean" && typeof state[builtIn.id] === "boolean")
      state[copyId] = state[builtIn.id];
    return state;
  });
  if (!written.ok) return { ok: false, error: written.error };
  // His copy is his: it counts with the bytes it has now, and a later change by hand waits for a test like any other.
  const copy =
    copyId === builtIn.id
      ? path.join(workspaceRoot, path.relative(appRoot, builtIn.path))
      : path.join(workspaceRoot, ...copyId.split("/"));
  const pack =
    kinds.kindOf(builtIn.tree) && contains(workspaceRoot, copy) && fs.existsSync(copy)
      ? lifecycle.loadPack(copy, builtIn.tree, copyId)
      : null;
  if (pack?.ok)
    trust.setTrust(workspaceRoot, copyId, {
      status: "owner",
      sha256: pack.sha256,
      risk: pack.derived,
      at: now(),
    });
  return { ok: true, id: copyId };
}

/** Copies a built-in into the owner's folder (never over an existing copy) and records the fork. */
function forkBuiltin({ appRoot, workspaceRoot }, id, now = Date.now) {
  invalidate(); // the tree changes in here; the index re-reads it at the next list()
  if (!workspaceRoot) return { ok: false, error: "No FRIDAY workspace is selected." };
  const builtIn = findItem(appRoot, "app", id);
  if (!builtIn) return { ok: false, error: "That is not a built-in capability." };
  const former = formerIdOf(builtIn.id);
  const target = path.join(
    workspaceRoot,
    ...(former ? former.split("/") : [path.relative(appRoot, builtIn.path)]),
  );
  if (!contains(workspaceRoot, target))
    return { ok: false, error: "Refusing to write outside the workspace." };
  if (fs.existsSync(target))
    return { ok: false, error: "A copy already exists in this workspace." };
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.cpSync(builtIn.path, target, { recursive: true, errorOnExist: true });
  } catch (error) {
    return { ok: false, error: String(error?.message || error) };
  }
  const recorded = recordFork({ appRoot, workspaceRoot }, former || builtIn.id, now);
  return recorded.ok ? { ok: true, id: recorded.id, path: target } : recorded;
}

/**
 * Reset to built-in: the owner's copy of a built-in goes to
 * <workspace>/backup/capabilities/<id>-<stamp> first, and only then is the user
 * copy removed. The built-in in the program folder is never touched.
 */
function resetBuiltin({ appRoot, workspaceRoot }, id, { now = Date.now } = {}) {
  invalidate(); // the tree changes in here; the index re-reads it at the next list()
  if (!workspaceRoot) return { ok: false, error: "No FRIDAY workspace is selected." };
  // The copy is resolved the way list() does: the exact id, and the last scanned one wins.
  const { forks } = readOverrides(workspaceRoot);
  const row = trust.trustOf(workspaceRoot, id);
  if (!shippedFor(appRoot, id, { forks, free: isPlain(row?.shadowedSwitches) }))
    return { ok: false, error: "That is not a built-in capability." };
  const copy = findExact(workspaceRoot, "workspace", id);
  if (!copy) return { ok: false, error: "There is no copy of it in this workspace." };
  if (
    !contains(workspaceRoot, copy.path) ||
    path.resolve(copy.path) === path.resolve(workspaceRoot)
  )
    return { ok: false, error: "Refusing to remove outside the workspace." };
  const stamp = new Date(now())
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d+Z$/, "");
  const base = path.join(
    workspaceRoot,
    "backup",
    "capabilities",
    `${copy.id.replace(/[\\/:*?"<>|]/g, "__")}-${stamp}`,
  );
  let backup = base;
  for (let n = 2; fs.existsSync(backup); n += 1) backup = `${base}-${n}`;
  try {
    fs.mkdirSync(path.dirname(backup), { recursive: true });
    fs.cpSync(copy.path, backup, { recursive: true, errorOnExist: true });
    if (!fs.existsSync(backup)) throw new Error("the backup copy was not written");
    fs.rmSync(copy.path, { recursive: true, force: true });
  } catch (error) {
    return { ok: false, error: String(error?.message || error) };
  }
  const recorded = editState(workspaceRoot, (record) => {
    if (!isPlain(record.forks) || !own(record.forks, copy.id)) return false;
    delete record.forks[copy.id];
    return true;
  });
  if (row) trust.setTrust(workspaceRoot, copy.id, null);
  // `backup` is the absolute folder, for the main process only (publicResetResult drops it
  // before anything goes to a window). `undo` is what a caller records in the undo journal: the
  // id and the backup's name under <workspace>/backup; resolveUndo re-derives both paths.
  const backupId = `capabilities/${path.basename(backup)}`;
  return {
    ok: true,
    id: copy.id,
    backup,
    backupId,
    undo: { id: copy.id, backupId },
    ...(recorded.ok
      ? {}
      : { warning: `${recorded.error}; the fork record of ${copy.id} may still be there` }),
  };
}

const BOOKKEEPING = new Set([
  "enabled",
  "verification",
  "createdAt",
  "updatedAt",
  "installedAt",
  "runs",
  "failures",
]);
/** What an older FRIDAY wrote when it copied a shipped skill to run or switch it; everything else was lost in the copy. */
const COPIED_SKILL_KEYS = new Set([
  "id",
  "name",
  "summary",
  "category",
  "capabilities",
  "risk",
  "inputs",
  "version",
  "author",
  "triggers",
]);

/**
 * Is this workspace copy of a shipped plugin or skill one an older FRIDAY made only to switch it or to run it? Its files
 * are the shipped ones and its manifest says nothing of its own. Anything the owner changed makes it his.
 */
function isPrivateCopy(tree, copy, shipped) {
  const mine = lifecycle.loadPack(copy, tree);
  const theirs = lifecycle.loadPack(shipped, tree);
  if (!mine.ok || !theirs.ok) return false;
  const text = (data) => data.toString("latin1").replace(/\r\n/g, "\n");
  const filesOf = (pack) =>
    new Map(
      pack.files
        .filter((file) => !/^(?:readme\.md|versions\/.*|config\.json|data\/.*)$/i.test(file.path))
        .map((file) => [file.path, text(file.data)]),
    );
  const own1 = filesOf(mine);
  const own2 = filesOf(theirs);
  if (own1.size !== own2.size || [...own1].some(([name, body]) => own2.get(name) !== body))
    return false;
  const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  const defaults = {
    capabilities: [],
    inputs: [],
    triggers: [],
    risk: "safe",
    summary: "",
    version: 1,
  };
  return Object.entries(mine.manifest).every(([key, value]) => {
    if (BOOKKEEPING.has(key)) return true;
    const theirsSays = theirs.manifest[key] ?? defaults[key];
    if (same(value, theirsSays)) return true;
    // An old copy dropped the long fields: a shorter description is not an edit of his.
    return tree === "skills" && COPIED_SKILL_KEYS.has(key) && key === "summary" && value === "";
  });
}

/**
 * Tidies a workspace of an older FRIDAY, once at start and again only when something is left to do:
 *  - a private copy of a shipped plugin or skill goes to <workspace>/backup/capabilities, its switch stays in the record,
 *    and what ships runs from the program folder again;
 *  - a skill an older FRIDAY wrote for the owner, and an item of his whose id ships now, stay his as they were;
 *  - the old in-folder versions of a skill (`versions/v1` …) become kept versions like everybody else's.
 * `{ ok, moved: [id], versions: [id] }`. Nothing is deleted.
 */
function migrateWorkspace({ appRoot, workspaceRoot }, now = Date.now) {
  const report = { ok: true, moved: [], versions: [], problems: [] };
  if (!workspaceRoot || !fs.existsSync(workspaceRoot)) return report;
  const apart = appRoot && path.resolve(appRoot) !== path.resolve(workspaceRoot);
  // The FRIDAY folder may be the source folder too (update:root lays the sources over it, and the app is built from it).
  // What looks like a private copy there is the source itself, or what an update left behind: it stays where it is, and
  // the listing passes it by.
  const source = fridayPaths.isFridayCheckout(workspaceRoot);
  const stamp = new Date(now()).toISOString().replace(/[-:.]/g, "").replace("Z", "");
  const { renameWithRetry } = require("./archive-safe.cjs");
  const known = readStateFile(workspaceRoot);
  const state = known.value;
  // Before there is a trust record: what an older FRIDAY made for him is his, and counts as she left it (adoptTrust).
  const first = known.exists && known.readable && !trust.read(workspaceRoot).exists;
  const keepAsHis = (id, manifest = null) =>
    editState(workspaceRoot, (value) => {
      const record = upgradeState(value);
      if (typeof record[id] !== "boolean" && manifest) record[id] = manifest.enabled !== false;
      const fork = own(record.forks, id) ? null : forkOf(appRoot, id, now, record);
      if (fork) record.forks[id] = fork;
      return record;
    });
  for (const tree of ["plugins", "skills"])
    for (const segment of TREES[tree].segments) {
      if (source && !isOwnerSegment(tree, segment)) continue;
      const home = path.join(workspaceRoot, tree, segment);
      let names = [];
      try {
        names = fs
          .readdirSync(home, { withFileTypes: true })
          .filter((entry) => entry.isDirectory());
      } catch {
        continue;
      }
      for (const { name } of names) {
        const id = `${tree}/${segment}/${name}`;
        const dir = path.join(home, name);
        try {
          // Read before the kept versions leave the folder: they are one sign that he changed it.
          const written =
            first &&
            tree === "skills" &&
            legacy.isWrittenSkill(name, dir, kinds.manifestIn(dir, tree).manifest);
          if (
            tree === "skills" &&
            fs.existsSync(path.join(dir, "versions")) &&
            keepOldVersions(workspaceRoot, id, dir)
          )
            report.versions.push(id);
          const forked = isPlain(state.forks) && own(state.forks, id);
          if (!apart || forked || trust.trustOf(workspaceRoot, id)) continue;
          if (source && !first) continue;
          const shipped = shippedTwin(appRoot, tree, name);
          const manifest = kinds.manifestIn(dir, tree).manifest || {};
          const pack = lifecycle.loadPack(dir, tree, id);
          const copied = pack.ok && legacy.isShippedCopy(tree, name, pack);
          if (!copied && !(shipped && isPrivateCopy(tree, dir, shipped.dir))) {
            if (written) keepAsHis(id, manifest);
            // An older copy of something that ships steps back; an "off" the owner gave it is still his "off".
            else if (
              shipped &&
              (shipped.id === id || !shippedIdOf(id) || legacy.shippedBefore(id)) &&
              manifest.enabled === false &&
              typeof state[id] !== "boolean" &&
              typeof state[shipped.id] !== "boolean"
            )
              editState(workspaceRoot, (record) => {
                record[shipped.id] = false;
              });
            continue;
          }
          if (source) {
            // An older FRIDAY wrote a switch into the folder itself; the id it had then keeps his word (inheritSwitch).
            const said = manifest.enabled;
            if (first && typeof state[id] !== "boolean" && typeof said === "boolean")
              // A skill that was never touched has no time in it; an "off" with one is his, whatever it shipped as.
              if (said === legacy.shippedOff(tree, name) || (!said && manifest.updatedAt))
                editState(workspaceRoot, (record) => {
                  record[id] = said;
                });
            continue;
          }
          let backup = path.join(
            workspaceRoot,
            "backup",
            "capabilities",
            `${id.replace(/\//g, "__")}-${stamp}`,
          );
          for (let n = 2; fs.existsSync(backup); n += 1)
            backup = `${backup.replace(/-\d$/, "")}-${n}`;
          fs.mkdirSync(path.dirname(backup), { recursive: true });
          const moved = renameWithRetry(dir, backup);
          if (!moved.ok) throw moved.error || new Error("in use");
          editState(workspaceRoot, (record) => {
            const said = typeof record[id] === "boolean" ? record[id] : manifest.enabled;
            // What took a retired one over reads his word from the old id (inheritSwitch); how it shipped is no word of his.
            if (!shipped) {
              if (typeof said === "boolean" && said === legacy.shippedOff(tree, name))
                record[id] = said;
              return;
            }
            if (typeof record[shipped.id] !== "boolean" && typeof said === "boolean")
              record[shipped.id] = said;
            // Under the id it had it stays readable for an older version (switchOf).
            if (formerIdOf(shipped.id) === id && typeof said === "boolean") record[id] = said;
            else if (id !== shipped.id) delete record[id];
          });
          report.moved.push(id);
        } catch (error) {
          report.problems.push({ id, error: String(error?.message || error) });
        }
      }
    }
  // His edited copy of a built-in without a switch of its own was on because its manifest says so; it stays as it was.
  if (first && isPlain(state.forks))
    for (const id of Object.keys(state.forks)) {
      if (typeof state[id] === "boolean" || id.startsWith("tools/")) continue;
      const dir = packPath(workspaceRoot, id);
      const manifest =
        dir && fs.existsSync(dir) ? kinds.manifestIn(dir, id.split("/")[0]).manifest : null;
      if (manifest) keepAsHis(id, manifest);
    }
  if (apart) {
    // His own item whose id ships for the first time now stays his, in front of the shipped one, instead of losing its place
    // and its switch to it. "Reset to built-in" goes over to the shipped one.
    const built = builtinsSync.readBuiltins(appRoot);
    const before = new Set(
      builtinsSync.readSnapshot(workspaceRoot).ids.map((id) => id.toLowerCase()),
    );
    if (built.ok && before.size)
      for (const { id } of built.byId.values()) {
        if (before.has(id.toLowerCase()) || (isPlain(state.forks) && own(state.forks, id)))
          continue;
        const mine = first ? typeof state[id] === "boolean" : trust.trustOf(workspaceRoot, id);
        const dir = mine ? packPath(workspaceRoot, id) : null;
        if (dir && fs.existsSync(dir)) keepAsHis(id);
      }
  }
  if (report.moved.length || report.versions.length) invalidate();
  return report;
}

/** The shipped item an old copy was made from: the same folder name in any segment (a skill was copied to `custom`). */
function shippedTwin(appRoot, tree, name) {
  for (const segment of TREES[tree].segments) {
    const dir = path.join(appRoot, tree, segment, name);
    if (kinds.manifestIn(dir, tree).manifest) return { id: `${tree}/${segment}/${name}`, dir };
  }
  return null;
}

/** Turns `versions/v<n>` of an old skill into kept versions; the old folder leaves the skill so its files are its own. */
function keepOldVersions(workspaceRoot, id, dir) {
  const old = path.join(dir, "versions");
  const { removeTree } = require("./archive-safe.cjs");
  let kept = 0;
  for (const name of fs.readdirSync(old)) {
    const from = path.join(old, name);
    const found = kinds.manifestIn(from, "skills");
    if (!/^v\d+$/.test(name) || !found.manifest) continue;
    const at = Math.trunc(fs.statSync(found.file).mtimeMs);
    const stamp = `${new Date(at).toISOString().replace(/[-:.]/g, "").replace("Z", "")}-${name.slice(1)}`;
    const target = path.join(
      workspaceRoot,
      "backup",
      "capabilities",
      `${id.replace(/\//g, "__")}-v-${stamp}`,
    );
    if (fs.existsSync(target)) continue;
    fs.mkdirSync(target, { recursive: true });
    fs.cpSync(from, path.join(target, "pack"), { recursive: true });
    writeJson(path.join(target, "version.json"), {
      id,
      version: String(found.manifest.version || name.slice(1)),
      at,
      reason: "Kept by an earlier FRIDAY",
      actions: ["run"],
      switches: {},
    });
    kept += 1;
  }
  removeTree(old);
  return kept > 0;
}

/** What a window may see of a reset: ids and names, never an absolute path. */
function publicResetResult(result) {
  if (!result || typeof result !== "object") return { ok: false, error: "reset failed" };
  const { ok, id, backupId, error, warning } = result;
  return {
    ok: Boolean(ok),
    ...(id ? { id } : {}),
    ...(backupId ? { backupId } : {}),
    ...(error ? { error } : {}),
    ...(warning ? { warning } : {}),
  };
}

/**
 * The two absolute paths of an undo record, derived here from its id and backup name and
 * checked against the workspace; never taken from a caller. `{ ok, from, to }`: put `from` back
 * at `to`.
 */
function resolveUndo({ workspaceRoot }, undo) {
  const bad = (error) => ({ ok: false, error });
  if (!workspaceRoot) return bad("No FRIDAY workspace is selected.");
  if (!isPlain(undo) || typeof undo.id !== "string" || typeof undo.backupId !== "string")
    return bad("That is not an undo record.");
  const parts = undo.id.split("/");
  if (
    !TREES[parts[0]] ||
    parts.length < 2 ||
    parts.some((part) => !part || part === "." || part === ".." || /[\\:]/.test(part))
  )
    return bad("Unknown capability id.");
  if (!/^capabilities\/[^\\/:]+$/.test(undo.backupId) || undo.backupId.includes(".."))
    return bad("That is not a backup of a reset.");
  const flat = parts.length === 3 && parts[1] === "manifests";
  const to = path.join(workspaceRoot, ...parts) + (flat ? ".json" : "");
  const from = path.join(workspaceRoot, "backup", ...undo.backupId.split("/"));
  if (
    !contains(workspaceRoot, to) ||
    !contains(path.join(workspaceRoot, "backup", "capabilities"), from)
  )
    return bad("Refusing a path outside the workspace.");
  if (!fs.existsSync(from)) return bad("The backup is gone.");
  return { ok: true, from, to };
}

module.exports = {
  STATE_SCHEMA,
  RESERVED_KEYS,
  NOT_AN_ID,
  editState,
  publicResetResult,
  resolveUndo,
  PROVENANCE,
  readStateFile,
  upgradeState,
  writeState,
  writeAtomic,
  migrateState,
  recordFork,
  forkBuiltin,
  resetBuiltin,
  migrateWorkspace,
  TREES,
  list,
  listAsync,
  setEnabled,
  setEnabledMany,
  resolveToolId,
  resolveToolIdIn,
  parseToolSpec,
  normalizeRequires,
  normalizeLimits,
  normalizePhrases,
  normalizeSecretParams,
  pendingVerification,
  switchOff,
  actionState,
  effectiveRiskOf,
  kernelRiskVersion,
  setKernelRisk,
  migrateToolToggles,
  toggleIds,
  maxRisk,
  RUNTIME_KEYS,
  watch,
  scanRoot,
  installPack,
  configureIndex,
  invalidate,
  flushSnapshot,
  saveSnapshot,
  revalidate,
  resetIndex,
  indexStats,
  getById,
  currentId,
  inheritSwitch,
  switchOf,
  derived,
  findIn,
  findByAlias,
  rows,
  getRow,
  setFacts,
  isWatched: (roots) => isWatched(rootsKey(roots?.appRoot || null, roots?.workspaceRoot || null)),
  resolveTree,
  detectPackShape: packShape.detectPackShape,
  assertMatchesSection: packShape.assertMatchesSection,

  packSteps,
  versionGreater,
  withRuns,
  packPath,
  markVerified,
  uninstallPack,
  undoUninstall,
  installFromUrl,
};
