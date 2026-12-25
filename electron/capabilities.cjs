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
const TREES = require("./friday-contract.cjs").TREES;
const packShape = require("./pack-shape.cjs");
const { boundedInit } = require("./net-fetch.cjs");
const safeWrite = require("./safe-write.cjs");
const builtinsSync = require("./builtins-sync.cjs");
const idx = require("./capability-index.cjs");
const { drain, runSliced } = require("./slice.cjs");
const { isUnsafeSegment } = require("./archive-safe.cjs");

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

/** The parsed manifest and the hash of its bytes, read once. `value` is null when it does not parse. */
function readJsonHashed(file) {
  try {
    const raw = fs.readFileSync(file, "utf8");
    return { value: JSON.parse(raw.replace(/^\uFEFF/, "")), hash: idx.sha1(raw) };
  } catch {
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

/** What a step says beyond its ref: conditions, groups, undo, and for a tool step its action and arguments. */
function stepExtras(rec, kind) {
  const out = {};
  for (const key of ["when", "parallel", "onError", "postcondition", "undo"])
    if (typeof rec[key] === "string" && rec[key].trim()) out[key] = rec[key].trim().slice(0, 240);
  const loopMax = Math.floor(Number(rec.loopMax));
  if (loopMax > 1) out.loopMax = Math.min(8, loopMax);
  if (rec.approvesSelf === true) out.approvesSelf = true;
  if (kind === "tool") {
    if (ACTION_NAME.test(String(rec.action || ""))) out.action = String(rec.action);
    const args = plainCopy(rec.args);
    if (args) out.args = args;
  }
  return out;
}

function packSteps(m) {
  const nested = m && m.manifest && Array.isArray(m.manifest.steps) ? m.manifest.steps : [];
  const top = Array.isArray(m && m.steps) ? m.steps : nested;
  return top.map((item, index) => {
    if (typeof item === "string") {
      const label = String(item).trim() || `step-${index + 1}`;
      return { id: `s${index + 1}`, label, kind: "note", ref: label, risk: "safe" };
    }
    const rec = item && typeof item === "object" ? item : {};
    const kind = String(rec.kind || "note");
    const risk = String(rec.risk || "safe");
    const label = String(rec.label || rec.name || rec.ref || `step-${index + 1}`);
    return {
      id: String(rec.id || `s${index + 1}`),
      label,
      kind: kind || "note",
      ref: String(rec.ref || rec.id || label),
      risk: risk === "write" || risk === "exec" ? risk : "safe",
      ...stepExtras(rec, kind),
    };
  });
}

function packSchedule(m) {
  if (m && m.schedule) return String(m.schedule);
  if (m && m.trigger) return String(m.trigger);
  if (m && m.manifest && m.manifest.schedule) return String(m.manifest.schedule);
  if (m && m.manifest && m.manifest.trigger) return String(m.manifest.trigger);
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

/** Up to 8 example phrasings of an action (English, Hinglish, Devanagari), for the router and "Ask FRIDAY". */
function normalizePhrases(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const entry of raw) {
    const text = String(entry == null ? "" : entry)
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 160);
    if (text && !out.includes(text)) out.push(text);
    if (out.length >= 8) break;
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

function normalize(
  tree,
  segment,
  id,
  target,
  manifestFile,
  manifest,
  origin,
  roots = [],
  manifestHash = null,
) {
  const m = manifest || {};
  const state = health(tree, segment, target, manifest, manifestFile, roots);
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
    : tierOf(m.risk);
  const name = String(m.name || path.basename(target, path.extname(target)));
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
    steps: packSteps(m),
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
    inputs: Array.isArray(m.inputs) ? m.inputs.map(String) : [],
    approvalPrompt: m.approvalPrompt == null ? "" : String(m.approvalPrompt),
    uiPage: m.ui && typeof m.ui === "object" && !Array.isArray(m.ui) ? String(m.ui.page || "") : "",
    uiIcon: m.ui && typeof m.ui === "object" && !Array.isArray(m.ui) ? String(m.ui.icon || "") : "",
    keywords: Array.isArray(m.keywords) ? m.keywords.map(String).slice(0, 24) : [],
    risk,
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
    requires: state.requires,
    missingDependencies: state.missingDependencies,
    problems: state.problems,
    healthy: state.healthy,
    // detected + registered + dependency-checked + health-checked
    installed: Boolean(manifest) && state.healthy,
    updatedAt: (() => {
      try {
        return fs.statSync(target).mtimeMs;
      } catch {
        return 0;
      }
    })(),
  };
}

/** What the last sandbox check of an installed pack found, kept with the pack. */
function verificationOf(raw) {
  if (!isPlain(raw)) return null;
  const status = String(raw.status || "");
  return {
    ok: status === "verified" ? true : status === "pending" || !status ? null : false,
    status: status || null,
    error: raw.error == null ? null : String(raw.error).slice(-1200),
    at: Number(raw.at) || null,
  };
}

function readManifestIn(target, names) {
  for (const candidate of names) {
    const file = path.join(target, candidate);
    const read = fs.existsSync(file) ? readJsonHashed(file) : { value: null, hash: null };
    if (read.value) return { manifestFile: file, manifest: read.value, manifestHash: read.hash };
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
      const { manifestFile, manifest, manifestHash } = readManifestIn(target, names);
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

/** Full scan of one root, as steps. */
function* scanRootSteps(root, origin, roots = [root]) {
  if (!root || !fs.existsSync(root)) return [];
  const out = [];
  for (const [tree, config] of Object.entries(TREES)) {
    for (const segment of config.segments)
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
const scanRoot = (root, origin, roots) => drain(scanRootSteps(root, origin, roots));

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
 * Merges the scan of the program folder and the scan of the workspace into one list.
 * Workspace entries win over app entries with the same id (user override),
 * unless the built-in is strictly newer.
 */
function* mergeScans({ appRoot, workspaceRoot, appItems, workspaceItems, overrides }) {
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
    const builtIn = merged.get(entry.id);
    const key = entry.id.toLowerCase();
    const shippedItem = shipped.ok ? shipped.byId.get(key) : null;
    // shadowHash never throws (a locked file reads as "not identical") and caches per item.
    if (builtIn && shippedItem) shadowed.push(entry.path);
    if (
      builtIn &&
      shippedItem &&
      (yield* builtinsSync.shadowHashSteps(entry.path)) === shippedItem.sha256
    ) {
      merged.set(entry.id, {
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
      const behind = Boolean(shippedItem) && fork.baseSha256 !== shippedItem.sha256;
      merged.set(entry.id, {
        ...entry,
        shadows: { origin: builtIn.origin, path: builtIn.path, version: builtIn.version },
        status: behind ? "forked-stale" : "overridden",
        fork,
      });
      continue;
    }
    if (builtIn && versionGreater(builtIn.version, entry.version)) {
      merged.set(entry.id, {
        ...builtIn,
        shadows: null,
        status: "builtin",
        staleOverride: { origin: "workspace", path: entry.path, version: entry.version },
      });
      continue;
    }
    merged.set(entry.id, {
      ...entry,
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
      trees.push(idx.fingerprintRoot(root, { trees: { [tree]: config }, skip: SKIP_SCAN }));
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
    flushSnapshot();
  }, SNAPSHOT_DELAY_MS);
  if (typeof index.snapshotTimer.unref === "function") index.snapshotTimer.unref();
}

/** Writes the newest built entry to `index.cache.json` now. For quit and for tests. */
function flushSnapshot() {
  if (index.snapshotTimer) {
    clearTimeout(index.snapshotTimer);
    index.snapshotTimer = null;
  }
  if (!index.cacheDir) return false;
  let newest = null;
  for (const [key, entry] of index.entries) {
    if (entry.dirty && entry.fingerprint) newest = { key, entry };
  }
  if (!newest) return false;
  const [appRoot, workspaceRoot] = newest.key.split("\u0000");
  const wrote = idx.writeSnapshot(index.cacheDir, {
    appRoot: appRoot ? appRoot : null,
    workspaceRoot: workspaceRoot ? workspaceRoot : null,
    fingerprint: newest.entry.fingerprint,
    app: newest.entry.app,
    workspace: newest.entry.workspace,
    shadows: [...newest.entry.shadowHashes],
    savedAt: Date.now(),
  });
  if (wrote) {
    newest.entry.dirty = false;
    index.stats.snapshotWrites += 1;
  }
  return wrote;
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
    app: yield* scanRootSteps(appRoot, "app", roots),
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
  if (state) return `s:${shipped}:${JSON.stringify(state)}`;
  if (!workspaceRoot) return `n:${shipped}`;
  const file = overridesFile(workspaceRoot);
  const main = idx.fileToken(file);
  return `f:${shipped}:${main !== "-" ? main : `b${idx.fileToken(`${file}.bak`)}`}`;
}

function* finalSteps(entry, appRoot, workspaceRoot, state) {
  const token = stateToken(appRoot, workspaceRoot, state);
  if (entry.final && entry.final.token === token) return entry.final;
  const overrides = state || readOverrides(workspaceRoot);
  const { merged, shadowed } = yield* mergeScans({
    appRoot,
    workspaceRoot,
    appItems: entry.app,
    workspaceItems: entry.workspace,
    overrides,
  });
  const shadowHashes = new Map();
  for (const file of shadowed) {
    shadowHashes.set(file, yield* builtinsSync.shadowHashSteps(file));
    yield;
  }
  entry.shadowHashes = shadowHashes;
  const items = merged.map((item) =>
    item.tree === "tools" && Array.isArray(item.actions)
      ? decorateTool(item, overrides)
      : overrides[item.id] === undefined
        ? item
        : { ...item, enabled: Boolean(overrides[item.id]) },
  );
  items.sort((a, b) => a.id.localeCompare(b.id));
  const aliasIndex = buildAliasIndex(items);
  const counts = {};
  for (const item of items) {
    counts[item.tree] = counts[item.tree] || { total: 0, enabled: 0 };
    counts[item.tree].total += 1;
    if (item.enabled) counts[item.tree].enabled += 1;
  }
  Object.freeze(items);
  index.stats.finals += 1;
  entry.final = {
    token,
    result: {
      items,
      counts,
      aliasIndex,
      scannedAt: Date.now(),
      appRoot: appRoot || null,
      workspaceRoot: workspaceRoot || null,
    },
    byId: null,
    rows: null,
    derived: new Map(),
  };
  return entry.final;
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
  if (!key.startsWith("tools/") || !listing) return { key };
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
function applyToggle(record, change, resolved) {
  const { key, item } = resolved;
  if (change.enabled === null || change.reset === true) {
    delete record[key];
    if (item && key === item.id)
      for (const action of item.actions || []) delete record[`${item.id}#${action.name}`];
    return;
  }
  const on = Boolean(change.enabled);
  record[key] = on;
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
  const needsCatalog = wanted.some((change) => String(change.id ?? "").startsWith("tools/"));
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
    const reason = blind || refusalOf(change, resolved);
    if (reason) {
      refused.push({ id: String(change.id ?? ""), reason });
      continue;
    }
    plan.push({ change, resolved });
  }
  if (!plan.length) return { ok: refused.length === 0, applied, refused };
  const written = editState(workspaceRoot, (record) => {
    if (listing && !own(record, "_toolsSchema")) migrateToolToggles(record, listing);
    for (const { change, resolved } of plan) {
      applyToggle(record, change, resolved);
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

const slugify = (value) =>
  String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");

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

const toolPackHelpers = () => require("./tool-pack.cjs");
const toolLifecycle = () => require("./tool-lifecycle.cjs");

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

/** The actions of an installed tool with their tiers raised to what its code does (`derived`). */
const checkedActions = (manifest, derived) =>
  parseToolSpec(manifest, { trustKernel: false }).actions.map((action) => ({
    ...action,
    risk: maxRisk(action.risk, derived),
  }));

/**
 * The switches the owner set himself, `{ action: boolean }`: what the record says now where it differs from what FRIDAY
 * last wrote (`verification.applied`), over the choices already known. A check or an update never loses one.
 */
function ownerChoices(manifest, record, id) {
  const check = isPlain(manifest?.verification) ? manifest.verification : {};
  const choices = isPlain(check.choices) ? { ...check.choices } : {};
  if (!manifest) return choices;
  for (const action of parseToolSpec(manifest, { trustKernel: false }).actions) {
    const ownSwitch = record[`${id}#${action.name}`];
    const now = typeof ownSwitch === "boolean" ? ownSwitch : record[id];
    if (typeof now !== "boolean") continue;
    const applied = isPlain(check.applied)
      ? check.applied[action.name] === true
      : check.status === "verified"
        ? quietAction(action)
        : check.status
          ? false
          : null;
    // A toolkit-wide "on" never turned a default-off action on, so it is no choice about one.
    if (typeof ownSwitch !== "boolean" && now === true && applied !== true) continue;
    if (now !== applied) choices[action.name] = now;
  }
  return choices;
}

/** The hash and tiers of the last version that passed its check: an owner's "on" of a write action holds only for it. */
function trustedOf(manifest) {
  const check = isPlain(manifest?.verification) ? manifest.verification : {};
  if (check.status !== "verified" || !check.sha256)
    return isPlain(check.trusted) ? check.trusted : null;
  return {
    sha256: check.sha256,
    tiers: isPlain(check.tiers) ? check.tiers : {},
  };
}

/**
 * The `verification` a tool version starts with before its check: pending, with what must outlive the change (the owner's
 * choices, the last trusted hash). `diff` (tool-pack.cjs diffPacks) names what the new version asks for on top: a new
 * permission or host, or a raised tier, keeps the actions it touches off until the owner turns them on.
 */
function pendingVerification(workspaceRoot, id, current, diff, next = null) {
  const choices = ownerChoices(current, readOverrides(workspaceRoot), id);
  const trusted = trustedOf(current);
  const wider = Boolean(diff && (diff.newPermissions.length || diff.newHosts.length));
  const held = wider
    ? parseToolSpec(next, { trustKernel: false }).actions.map((action) => action.name)
    : (diff?.raisedTiers || []).map((row) => row.action);
  for (const name of held) choices[name] = false;
  return {
    status: "pending",
    at: Date.now(),
    ...(Object.keys(choices).length ? { choices } : {}),
    ...(trusted ? { trusted } : {}),
    ...(held.length ? { held } : {}),
  };
}

/** Turns a tool and every action of it off in the owner's record, so nothing old stays on while a new version is checked. */
function switchOff(workspaceRoot, id, manifest) {
  return editState(workspaceRoot, (record) => {
    for (const key of Object.keys(record)) if (key.startsWith(`${id}#`)) delete record[key];
    record[id] = false;
    for (const action of parseToolSpec(manifest, { trustKernel: false }).actions)
      record[`${id}#${action.name}`] = false;
  });
}

/** `1.2.3` -> `1.2.4`; anything else gets a last part. */
function nextVersion(version) {
  const parts = /^v?(\d+(?:\.\d+)*)/.exec(String(version || ""))?.[1].split(".") || ["1", "0", "0"];
  parts[parts.length - 1] = String(Number(parts[parts.length - 1]) + 1);
  return parts.join(".");
}

/**
 * Installs or replaces one added tool. A tool that is already there is never overwritten unless the caller says `replace`:
 * the answer is `{ ok: false, exists: true, id, name, suggestedId, diff }`. A replace keeps the version in use first
 * (with its switches), turns every switch off, and puts the new files in whole; markVerified then keeps the new version or
 * puts the old one back. An id that ships with FRIDAY is installed beside the toolkit, in tools/custom, unless `replace`.
 */
function installTool(roots, pack, { segment: asked, slug: wanted, provenance }, options) {
  const { workspaceRoot, appRoot } = roots;
  const helpers = toolPackHelpers();
  const lifecycle = toolLifecycle();
  const replace = options.replace === true;
  const shippedAt = (seg, name) =>
    Boolean(appRoot) &&
    path.resolve(appRoot) !== path.resolve(workspaceRoot) &&
    fs.existsSync(path.join(appRoot, "tools", seg, name, "tool.json"));
  let segment = asked;
  let slug = wanted;
  let renamedFrom = null;
  if (
    !replace &&
    shippedAt(segment, slug) &&
    !fs.existsSync(packDir(workspaceRoot, "tools", segment, slug))
  ) {
    renamedFrom = `tools/${segment}/${slug}`;
    segment = "custom";
    slug = `${slug}-custom`;
  }
  const refused = helpers.scriptHelper(pack);
  if (refused) return { ok: false, error: refused };
  const set = helpers.packFileSet(pack);
  // A tool whose code uses the internet asks for it, said or not: its first run then asks, and it shows "network".
  const permissions = helpers.honestPermissions(pack.permissions, set.files);
  const network = permissions.includes("network");
  const settings = helpers.normalizeSettings(pack.settings);
  if (!settings.ok) return settings;
  const secrets = helpers.normalizeSecrets(pack.requires, permissions);
  if (!secrets.ok) return secrets;

  // The tier is never lower than what the code itself does, in every file of the pack (tool-pack.cjs derivePackRisk).
  const derived = helpers.derivePackRisk(set.files, permissions);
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
  const id = `tools/${segment}/${slug}`;
  const dir = packDir(workspaceRoot, "tools", segment, slug);
  const answer = {
    ok: true,
    id,
    tree: "tools",
    segment,
    slug,
    path: dir,
    enabled: false,
    // The caller (main.cjs) must run capability-verify before this pack counts
    // as working; discovery keeps it visible but disabled until then.
    needsVerification: true,
    ...(set.draft ? { draft: true } : {}),
    ...(set.skipped.length ? { skippedFiles: set.skipped } : {}),
    ...(renamedFrom ? { renamedFrom } : {}),
  };

  const existing = fs.existsSync(dir);
  const old = existing ? lifecycle.loadPack(dir) : null;
  const current = old?.ok
    ? old.manifest
    : existing
      ? readJson(path.join(dir, "tool.json")) || readJson(path.join(dir, "manifest.json"))
      : null;
  const same = (value) => ({ ...value, author: null, provenance: null });
  if (
    old?.ok &&
    helpers.packHash(same(old.manifest), old.files) === helpers.packHash(same(manifest), set.files)
  )
    return { ...answer, version: manifest.version, unchanged: true, replaced: false };
  const diff = current ? helpers.diffPacks(current, manifest) : null;
  if (existing && !replace) {
    const free = `tools/${segment}/${lifecycle.freeSlug(roots, segment, slug)}`;
    const shown = String(current?.name || slug);
    return {
      ok: false,
      exists: true,
      id,
      name: shown,
      version: String(current?.version || ""),
      suggestedId: free,
      ...(diff ? { diff } : {}),
      error: `You already have a tool named “${shown}” (${id}). Replace it, or save this one as ${free}.`,
    };
  }
  const from = current ? String(current.version || "1.0.0") : null;
  if (current && options.bump === true && !versionGreater(manifest.version, from))
    manifest.version = nextVersion(from);
  // An edit keeps where the tool came from, so its source can still bring an update.
  const source =
    lifecycle.cleanSource(options.source) ||
    lifecycle.cleanSource(current?.source) ||
    lifecycle.cleanSource(options.fallbackSource);
  if (source) manifest.source = source;
  const switches = lifecycle.switchesOf(workspaceRoot, id);
  // A copy that stands in for a shipped toolkit remembers the switches of the toolkit, for when the copy is removed.
  if (current?.shadowedSwitches) manifest.shadowedSwitches = current.shadowedSwitches;
  else if (!existing && shippedAt(segment, slug)) manifest.shadowedSwitches = switches;
  manifest.verification = pendingVerification(workspaceRoot, id, current, diff, manifest);
  // Text that reads as an order to the model keeps the tool out of the model's catalogue until the owner clears it.
  const warnings = helpers.scanDescriptions(manifest);
  if (warnings.length) manifest.verification.warnings = warnings;
  if (existing) {
    const kept = lifecycle.archiveVersion(
      roots,
      id,
      options.reason || `Before version ${manifest.version}`,
    );
    if (!kept.ok) return kept;
    const back = current ? lifecycle.fallbackStamp(current, kept.stamp) : null;
    if (back) manifest.verification.previous = back;
  }
  const off = switchOff(workspaceRoot, id, manifest);
  if (!off.ok) return { ok: false, error: off.error };
  const placed = lifecycle.placePack(workspaceRoot, dir, (staged) => {
    for (const file of set.files) {
      const target = path.join(staged, ...file.path.split("/"));
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, file.data);
    }
    if (!set.files.some((file) => /^readme\.md$/i.test(file.path)))
      fs.writeFileSync(
        path.join(staged, "README.md"),
        `# ${name}\n\n${pack.description || ""}\n\n- tree: tools/${segment}\n- installed: ${new Date().toISOString()}\n`,
        "utf8",
      );
    fs.writeFileSync(path.join(staged, "tool.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  });
  if (!placed.ok) {
    lifecycle.writeSwitches(workspaceRoot, id, switches);
    return placed;
  }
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
  };
}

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

  // A catalogue entry for one of FRIDAY's shipped toolkits (or one action of it) is already
  // installed: nothing is written, and the Tools switch turns it on.
  if (tree === "tools" && typeof pack.builtin === "string" && pack.builtin) {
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

  const segment = TREES[tree].segments.includes(pack.segment)
    ? pack.segment
    : DEFAULT_SEGMENT[tree];
  const slug =
    tree === "tools"
      ? toolPackHelpers().slugify(pack.slug || pack.id || pack.name)
      : slugify(pack.slug || pack.id || pack.name);
  if (!slug) return { ok: false, error: "The pack needs an id." };
  // The id becomes a folder name: never one that points elsewhere or that Windows cannot hold.
  if (!/^[a-z0-9_]/.test(slug) || slug.length > 100 || isUnsafeSegment(slug))
    return { ok: false, error: `"${slug}" cannot be used as an id.` };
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

  const dir = packDir(workspaceRoot, tree, segment, slug);
  try {
    fs.mkdirSync(dir, { recursive: true });

    if (tree === "skills") {
      // Skill manifests follow the custom-skill runtime shape so the installed
      // skill is really invocable through skills:invoke.
      const existing = readJson(path.join(dir, "skill.json"));
      const summary = String(pack.summary || pack.description || "").trim();
      const description = String(pack.description || pack.summary || "").trim();
      const capabilities = Array.isArray(pack.capabilities)
        ? pack.capabilities
        : Array.isArray(pack.permissions)
          ? pack.permissions
          : [];
      const permissions = Array.isArray(pack.permissions)
        ? pack.permissions
        : Array.isArray(pack.capabilities)
          ? pack.capabilities
          : [];
      const manifest = {
        id: slug,
        name: pack.name || slug,
        summary,
        description,
        category: pack.category || segment,
        capabilities,
        permissions,
        risk: pack.risk || "safe",
        inputs: Array.isArray(pack.inputs) ? pack.inputs : [],
        version: Number(existing?.version || 0) + 1,
        author: pack.author || "friday-marketplace",
        provenance,
        createdAt: Number(existing?.createdAt || Date.now()),
        updatedAt: Date.now(),
        runs: Number(existing?.runs || 0),
        failures: Number(existing?.failures || 0),
        // Installed-but-not-yet-proven. capability-verify.cjs flips this to
        // true only after the pack really ran inside the sandbox.
        enabled: false,
        verification: { status: "pending", at: Date.now() },
        ...(pack.selfTest ? { selfTest: pack.selfTest } : {}),
      };
      writeJson(path.join(dir, "skill.json"), manifest);
      if (pack.code) fs.writeFileSync(path.join(dir, "skill.mjs"), String(pack.code), "utf8");
    } else if (tree === "modules") {
      const entryName = String(pack.entry || "main.py").replace(/^[\\/]+/, "") || "main.py";
      const rawUi =
        pack.ui && typeof pack.ui === "object" && !Array.isArray(pack.ui) ? pack.ui : null;
      const manifest = {
        name: pack.name || slug,
        version: String(pack.version || "1.0.0"),
        description: String(pack.description || pack.summary || "").trim(),
        category: pack.category || segment,
        permissions: Array.isArray(pack.permissions) ? pack.permissions.map(String) : [],
        entry: entryName,
        author: pack.author || "friday-marketplace",
        provenance,
        enabled: false,
        verification: { status: "pending", at: Date.now() },
        installedAt: Date.now(),
        ...(rawUi
          ? { ui: { page: String(rawUi.page || ""), icon: String(rawUi.icon || "") } }
          : {}),
        ...(pack.selfTest ? { selfTest: pack.selfTest } : {}),
      };
      writeJson(path.join(dir, "manifest.json"), manifest);
      if (pack.code) fs.writeFileSync(path.join(dir, entryName), String(pack.code), "utf8");
    } else if (tree === "plugins") {
      const entryName = String(pack.entry || "index.cjs").replace(/^[\\/]+/, "") || "index.cjs";
      const hooks = Array.isArray(pack.hooks) ? pack.hooks.map(String) : [];
      const manifest = {
        id: slug,
        name: pack.name || slug,
        version: String(pack.version || "1.0.0"),
        description: String(pack.description || pack.summary || "").trim(),
        category: pack.category || segment,
        permissions: Array.isArray(pack.permissions) ? pack.permissions.map(String) : [],
        hooks,
        entry: entryName,
        author: pack.author || "friday-marketplace",
        provenance,
        enabled: false,
        verification: { status: "pending", at: Date.now() },
        installedAt: Date.now(),
        ...(pack.selfTest ? { selfTest: pack.selfTest } : {}),
      };
      writeJson(path.join(dir, "plugin.json"), manifest);
      if (pack.code) fs.writeFileSync(path.join(dir, entryName), String(pack.code), "utf8");
    } else if (tree === "workflows") {
      const extra = pack.manifest && typeof pack.manifest === "object" ? pack.manifest : {};
      const rawSteps = Array.isArray(pack.steps)
        ? pack.steps
        : Array.isArray(extra.steps)
          ? extra.steps
          : Array.isArray(pack.nodes)
            ? pack.nodes
            : [];
      const steps = packSteps({ steps: rawSteps });
      const schedule =
        String(pack.schedule || extra.schedule || extra.trigger || "on demand").trim() ||
        "on demand";
      const manifest = {
        id: slug,
        name: pack.name || slug,
        version: String(pack.version || "1.0.0"),
        description: String(pack.description || pack.summary || "").trim(),
        category: pack.category || segment,
        permissions: Array.isArray(pack.permissions) ? pack.permissions.map(String) : [],
        risk: pack.risk || "safe",
        schedule,
        steps: steps.length
          ? steps
          : [
              {
                id: "s1",
                label: String(pack.name || slug),
                kind: "note",
                ref: slug,
                risk: "safe",
              },
            ],
        inputs: Array.isArray(pack.inputs) ? pack.inputs.map(String) : [],
        author: pack.author || "friday-marketplace",
        provenance,
        enabled: false,
        verification: { status: "pending", at: Date.now() },
        installedAt: Date.now(),
        ...(pack.selfTest ? { selfTest: pack.selfTest } : {}),
      };
      writeJson(path.join(dir, "workflow.json"), manifest);
    } else {
      const manifest = {
        id: `${tree}/${segment}/${slug}`,
        name: pack.name || slug,
        version: String(pack.version || "1.0.0"),
        description: pack.description || "",
        category: pack.category || segment,
        permissions: Array.isArray(pack.permissions) ? pack.permissions : [],
        risk: pack.risk || "safe",
        entry: pack.entry || (tree === "plugins" ? "index.cjs" : null),
        author: pack.author || "friday-marketplace",
        // Same contract as skills: enabled is earned by a real sandbox run.
        enabled: false,
        verification: { status: "pending", at: Date.now() },
        installedAt: Date.now(),
        ...(pack.manifest || {}),
        ...(Array.isArray(pack.skills) ? { skills: pack.skills.map(String) } : {}),
        ...(Array.isArray(pack.workflows) ? { workflows: pack.workflows.map(String) } : {}),
        provenance,
      };
      writeJson(path.join(dir, "manifest.json"), manifest);
      if (pack.code)
        fs.writeFileSync(path.join(dir, manifest.entry || "index.cjs"), String(pack.code), "utf8");
    }

    for (const file of Array.isArray(pack.files) ? pack.files : []) {
      if (!file || !file.path) continue;
      const target = path.join(dir, String(file.path).replace(/^[\\/]+/, ""));
      if (!contains(dir, target)) continue;
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, String(file.content ?? ""), "utf8");
    }

    fs.writeFileSync(
      path.join(dir, "README.md"),
      `# ${pack.name || slug}\n\n${pack.description || ""}\n\n- tree: ${tree}/${segment}\n- installed: ${new Date().toISOString()}\n`,
      "utf8",
    );
  } catch (error) {
    return { ok: false, error: String(error?.message || error) };
  }

  return {
    ok: true,
    id: `${tree}/${segment}/${slug}`,
    tree,
    segment,
    slug,
    path: dir,
    enabled: false,
    // The caller (main.cjs) must run capability-verify before this pack counts
    // as working; discovery keeps it visible but disabled until then.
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
  const slug = slugify(name);
  return plain(slug) ? path.join(home, slug) : null;
}

/**
 * Records the real outcome of a sandbox smoke test on the installed pack.
 * `enabled` is written to the manifest AND the override file, so a pack that
 * failed stays installed-but-disabled with its real error attached.
 */
function markVerified({ workspaceRoot }, id, result) {
  invalidate(); // the tree changes in here; the index re-reads it at the next list()
  if (RESERVED_KEYS.has(String(id)) || NOT_AN_ID.has(String(id)))
    return { ok: false, error: "not a capability id" };
  const dir = packPath(workspaceRoot, id);
  if (!dir || !fs.existsSync(dir)) return { ok: false, error: "Not installed in this workspace." };
  const tree = String(id).split("/")[0];
  const preferred =
    tree === "skills"
      ? "skill.json"
      : tree === "tools"
        ? "tool.json"
        : tree === "workflows"
          ? "workflow.json"
          : "manifest.json";
  const file = fs.existsSync(path.join(dir, preferred))
    ? path.join(dir, preferred)
    : path.join(dir, "manifest.json");
  const manifest = readJson(file);
  if (!manifest) return { ok: false, error: "The installed pack has no readable manifest." };
  if (tree === "tools") return markToolVerified(workspaceRoot, id, { dir, file, manifest }, result);
  const ok = Boolean(result?.ok);
  manifest.enabled = ok;
  // What the smoke test found the pack to offer is written once, and never over what the
  // manifest already declares: the registry then lists its tools without running it again.
  for (const field of ["tools", "commands"]) {
    const found = idx.normalizeNames(result?.[field]);
    if (found.length && !Array.isArray(manifest[field])) manifest[field] = found;
  }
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
 * The outcome of a tool's check. A pass pins the hash of what was tested and turns on only its safe actions the owner has
 * not switched off (by the tier FRIDAY derived from every file); an action that writes or runs stays on only when the owner
 * turned it on for exactly these files. A failure turns everything off, or, when the version before is kept, puts that
 * version back as it was (`restored`). A result for other files than the ones on disk changes nothing.
 */
function markToolVerified(workspaceRoot, id, { dir, file, manifest }, result) {
  const lifecycle = toolLifecycle();
  const helpers = toolPackHelpers();
  const pack = lifecycle.loadPack(dir);
  if (pack.ok && result?.sha256 && result.sha256 !== pack.sha256)
    return {
      ok: false,
      id,
      changed: true,
      error: "The tool changed while it was tested. Test it again.",
    };
  // FRIDAY writes a switch for every tool it installs. A folder without one was put here by hand, and what its own
  // tool.json says about a check, a choice of the owner or a cleared warning is only its author's word.
  const record = readOverrides(workspaceRoot);
  const known = Object.keys(record).some((key) => key === id || key.startsWith(`${id}#`));
  if (!known) delete manifest.verification;
  const before = isPlain(manifest.verification) ? manifest.verification : {};
  const ok = Boolean(result?.ok) && pack.ok && !pack.draft;
  const check = verificationRecord(ok, pack.ok ? result : { ...result, error: pack.error });
  if (!ok && before.previous) {
    const back = lifecycle.reinstateVersion({ workspaceRoot }, id, before.previous);
    if (back.ok) {
      const switches = lifecycle.switchesOf(workspaceRoot, id);
      const names = (on) =>
        Object.keys(switches)
          .filter((key) => key.includes("#") && switches[key] === on)
          .map((key) => key.split("#")[1]);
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
    const found = idx.normalizeNames(result?.[field]);
    if (found.length && !Array.isArray(manifest[field])) manifest[field] = found;
  }
  const derived = pack.ok ? pack.derived : "exec";
  const actions = checkedActions(manifest, derived);
  const choices = ownerChoices(manifest, record, id);
  const trusted = trustedOf(manifest);
  const sha256 = pack.ok ? helpers.packHash(manifest, pack.files) : null;
  const applied = {};
  for (const action of actions) {
    const same =
      Boolean(trusted) && trusted.sha256 === sha256 && trusted.tiers?.[action.name] === action.risk;
    const choice = choices[action.name];
    const on = choice === false ? false : quietAction(action) || (choice === true && same);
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
  const warnings = helpers.scanDescriptions(manifest);
  if (warnings.length) check.warnings = warnings;
  if (before.warningsCleared === true) check.warningsCleared = true;
  manifest.verification = check;
  writeJson(file, manifest);
  const recorded = editState(workspaceRoot, (overrides) => {
    overrides[id] = ok;
    for (const [name, on] of Object.entries(applied)) overrides[`${id}#${name}`] = on;
  });
  return {
    ok: true,
    id,
    enabled: ok,
    enabledActions: Object.keys(applied).filter((name) => applied[name]),
    waitingActions: Object.keys(applied).filter((name) => !applied[name]),
    verification: check,
    ...(recorded.ok ? {} : { warning: recorded.error }),
  };
}

/** Removes an installed pack (workspace only — shipped capabilities stay). */
function uninstallPack({ workspaceRoot, keyRoot }, id) {
  invalidate(); // the tree changes in here; the index re-reads it at the next list()
  if (!workspaceRoot) return { ok: false, error: "No FRIDAY workspace is selected." };
  const parts = String(id || "").split("/");
  if (!own(TREES, parts[0])) return { ok: false, error: "Unknown capability tree." };
  const dir = packPath(workspaceRoot, id);
  if (!dir) return { ok: false, error: "Unknown capability id." };
  if (!fs.existsSync(dir)) return { ok: false, error: "Not installed in this workspace." };
  // A copy that stood in for a shipped toolkit gives the toolkit its own switches back.
  const shadowed =
    parts[0] === "tools" ? readJson(path.join(dir, "tool.json"))?.shadowedSwitches : null;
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
  // The tool's settings and key grants go with it; the store entry of a key is cleared after (never awaited here).
  if (parts[0] === "tools") void toolLifecycle().forgetTool(id, { workspaceRoot, keyRoot });
  return { ok: true, id, ...(recorded.ok ? {} : { warning: recorded.error }) };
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
  return scanRoot(root, origin, [root]).find((item) => item.id.toLowerCase() === key) || null;
}

/** The scanned item with exactly this id in one root; when several carry it, the last one (as list() does). */
function findExact(root, origin, id) {
  const wanted = String(id || "");
  if (!root || !wanted) return null;
  const hits = scanRoot(root, origin, [root]).filter((item) => item.id === wanted);
  return hits.length ? hits[hits.length - 1] : null;
}

/** Records that the workspace copy of a built-in is the owner's fork, cut from today's built-in. */
function recordFork({ appRoot, workspaceRoot }, id, now = Date.now) {
  if (!workspaceRoot) return { ok: false, error: "No FRIDAY workspace is selected." };
  const builtIn = findItem(appRoot, "app", id);
  if (!builtIn) return { ok: false, error: "That is not a built-in capability." };
  const shipped = builtinsSync.readBuiltins(appRoot);
  const known = shipped.ok ? shipped.byId.get(builtIn.id.toLowerCase()) : null;
  const fork = {
    baseVersion: builtIn.version,
    baseSha256: known ? known.sha256 : builtinsSync.itemHash(builtIn.path),
    at: now(),
  };
  // Through editState like every other writer: a damaged record with no backup, or one from a
  // newer FRIDAY, is refused instead of being rebuilt around this one fork.
  const written = editState(workspaceRoot, (value) => {
    const state = upgradeState(value);
    state.forks[builtIn.id] = fork;
    return state;
  });
  return written.ok ? { ok: true, id: builtIn.id } : { ok: false, error: written.error };
}

/** Copies a built-in into the workspace (never over an existing copy) and records the fork. */
function forkBuiltin({ appRoot, workspaceRoot }, id, now = Date.now) {
  invalidate(); // the tree changes in here; the index re-reads it at the next list()
  if (!workspaceRoot) return { ok: false, error: "No FRIDAY workspace is selected." };
  const builtIn = findItem(appRoot, "app", id);
  if (!builtIn) return { ok: false, error: "That is not a built-in capability." };
  const target = path.join(workspaceRoot, path.relative(appRoot, builtIn.path));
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
  const recorded = recordFork({ appRoot, workspaceRoot }, builtIn.id, now);
  return recorded.ok ? { ok: true, id: builtIn.id, path: target } : recorded;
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
  if (!findExact(appRoot, "app", id))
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
  revalidate,
  resetIndex,
  indexStats,
  getById,
  derived,
  findIn,
  rows,
  getRow,
  setFacts,
  isWatched: (roots) => isWatched(rootsKey(roots?.appRoot || null, roots?.workspaceRoot || null)),
  resolveTree,
  detectPackShape: packShape.detectPackShape,
  assertMatchesSection: packShape.assertMatchesSection,

  packPath,
  markVerified,
  uninstallPack,
  installFromUrl,
};
