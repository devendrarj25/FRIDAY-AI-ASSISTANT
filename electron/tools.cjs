// FRIDAY · catalog tool runtime.
//
// Shipped tools (appRoot) run their existing index.cjs in-process — they
// already delegate to electron engines. Workspace / forged / imported tools
// run inside sandbox.cjs, the same isolation custom skills use. Discovery is
// capabilities.list(); this module does not scan a second tree.
const fs = require("fs");
const path = require("path");

const capabilities = require("./capabilities.cjs");
const { lazyModule } = require("./lazy-module.cjs");

const toolPack = lazyModule(() => require("./tool-pack.cjs"));
// The shared helpers a shipped toolkit runs with (programs, Python, PowerShell, folders, fetch, health).
const toolkitRuntime = lazyModule(() => require("./toolkit-runtime.cjs"));
// What an added tool's folder holds now, its run in the sandbox, its settings and its versions.
const lifecycle = lazyModule(() => require("./tool-lifecycle.cjs"));

function isRoots(value) {
  return Boolean(
    value && typeof value === "object" && (value.appRoot || value.workspaceRoot || value.root),
  );
}

function normalizeRoots(rootOrRoots) {
  if (isRoots(rootOrRoots)) {
    return {
      appRoot: rootOrRoots.appRoot || null,
      workspaceRoot: rootOrRoots.workspaceRoot || rootOrRoots.root || null,
    };
  }
  return { appRoot: null, workspaceRoot: rootOrRoots || null };
}

/**
 * The decorated items of this tree, built once per index generation (capabilities.derived) and
 * shared: the runnable check and the id lookup are no longer repeated for every call.
 */
function decorated(roots) {
  const items = capabilities.derived(roots, "tools:runnable", (report) =>
    (report.items || []).filter((item) => item.tree === "tools").map(withRunnable),
  );
  return items.some(isAdded) ? items.map((item) => (isAdded(item) ? asOnDisk(item) : item)) : items;
}

const isAdded = (item) => item.origin === "workspace" && Boolean(item.manifestFile);
const liveItems = new WeakMap();

/**
 * An added tool as its files are now, never only as its manifest says: every action's tier raised to what the code of every
 * file does, off when its files changed since the sandbox check (`changedOnDisk`), off while it has no code (`draft`). The
 * catalogue is cached until a folder changes, and an edited helper file does not change one, so this reads the file stamps.
 */
function asOnDisk(item) {
  const state = lifecycle.diskState(item.path);
  const known = liveItems.get(item);
  if (known && known.state === state) return known.item;
  const blocked = Boolean(state.problem) || state.draft;
  const actions = (item.actions || []).map((action) => {
    const effectiveRisk = action.kernelTool
      ? action.effectiveRisk
      : capabilities.maxRisk(action.effectiveRisk || action.risk, state.derived);
    // An added tool is on by a switch only: the one its check wrote or the owner's own. A folder put here by hand or
    // unpacked here has none, whatever its tool.json says about a check, so it stays off until its test (the owner's
    // copy of a shipped toolkit is as it was). A tier raised to exec is off until the owner turns it on.
    const byDefault =
      action.source === "default" &&
      (!item.fork || (effectiveRisk === "exec" && action.effectiveRisk !== "exec"));
    return {
      ...action,
      ...(action.kernelTool ? {} : { risk: effectiveRisk }),
      effectiveRisk,
      enabled: Boolean(action.enabled) && !blocked && !byDefault,
    };
  });
  const enabled = actions.some((action) => action.enabled);
  const live = {
    ...item,
    actions,
    risk: actions.reduce((top, action) => capabilities.maxRisk(top, action.effectiveRisk), "safe"),
    enabled,
    runnable: item.runnable && !state.draft,
    language: state.language,
    ...(state.installedAt ? { installedAt: state.installedAt } : {}),
    ...(enabled ? {} : { stateSummary: "off" }),
    ...(state.source ? { source: state.source } : {}),
    ...(state.draft ? { draft: true } : {}),
    ...(state.problem ? { changedOnDisk: true, changedReason: state.problem } : {}),
    ...(state.warnings.length ? { warnings: state.warnings } : {}),
  };
  liveItems.set(item, { state, item: live });
  return live;
}

function list(rootOrRoots) {
  const tools = decorated(normalizeRoots(rootOrRoots));
  return { ok: true, tools };
}

/** A toolkit by id, `id#action`, legacy alias, or `…/name` suffix. */
function find(rootOrRoots, id) {
  const wanted = String(id || "").split("#")[0];
  if (!wanted) return null;
  const roots = normalizeRoots(rootOrRoots);
  const items = decorated(roots);
  const hit = capabilities.findIn(items, wanted);
  if (hit) return hit;
  const resolved = capabilities.resolveToolId(roots, wanted);
  return resolved ? capabilities.findIn(items, resolved.toolkitId) : null;
}

function entryFile(item) {
  if (!item || !item.path) return null;
  const declared = item.entry ? path.join(item.path, item.entry) : null;
  if (declared && fs.existsSync(declared) && fs.statSync(declared).isFile()) return declared;
  for (const name of ["index.cjs", "index.js", "index.mjs", "tool.cjs", "main.py"]) {
    const file = path.join(item.path, name);
    if (fs.existsSync(file) && fs.statSync(file).isFile()) return file;
  }
  return null;
}

function asRecord(value) {
  if (value && typeof value === "object" && !Array.isArray(value)) return { ...value };
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return { prompt: String(value) };
  }
  return {};
}

function valueToText(value) {
  if (value == null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) {
    const lastOk = [...value]
      .reverse()
      .find((item) => item && typeof item === "object" && item.ok !== false && item.value != null);
    if (lastOk) return valueToText(lastOk.value);
    if (value.length && (typeof value[0] === "string" || typeof value[0] === "number")) {
      return value.map(String).join("\n");
    }
    return "";
  }
  if (typeof value === "object") {
    if (typeof value.text === "string") return value.text;
    if (typeof value.value === "string") return value.value;
    if (typeof value.content === "string") return value.content;
    if (typeof value.result === "string") return value.result;
    if (typeof value.host === "string") return value.host;
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

function previousText(input) {
  if (!input || input.previous == null || input.previous === "") return "";
  return valueToText(input.previous);
}

function extractUrl(text) {
  const match = String(text || "").match(/https?:\/\/[^\s<>"']+/i);
  return match ? match[0] : "";
}

function looksLikePath(text) {
  const value = String(text || "").trim();
  if (!value || value.length > 400 || extractUrl(value) || /[\n\r]/.test(value)) return false;
  return /[\\/]/.test(value) || /\.[a-z0-9]{1,8}$/i.test(value);
}

function extractHost(text) {
  const value = String(text || "").trim();
  if (!value) return "";
  const url = extractUrl(value);
  if (url) {
    try {
      return new URL(url).hostname;
    } catch {
      /* ignore */
    }
  }
  const dotted = value.match(/\b((?:[a-z0-9-]+\.)+[a-z]{2,})\b/i);
  if (dotted) return dotted[1];
  if (/^[a-z0-9.-]+$/i.test(value) && value.length < 255) return value;
  return "";
}

function missing(input, key) {
  return input[key] == null || input[key] === "";
}

function declaredInputs(item) {
  return new Set(Array.isArray(item && item.inputs) ? item.inputs.map(String) : []);
}

/**
 * Chat and Test selected often send `{ prompt }`. Shipped packs read `text`,
 * `query`, `url`, `path`, `host`, … Fill only missing declared keys. A prior
 * successful sequence output wins over the original prompt.
 */
function enrichInput(item, raw, workspaceRoot) {
  const input = asRecord(raw);
  const declared = declaredInputs(item);
  const prompt = input.prompt != null && input.prompt !== "" ? String(input.prompt) : "";
  const fromPrev = previousText(input);
  const source = fromPrev || prompt;

  if (missing(input, "prompt") && source) input.prompt = source;

  const fill = (key, extraWhenEmpty) => {
    if (!missing(input, key)) return;
    if (declared.has(key) || (extraWhenEmpty && declared.size === 0)) input[key] = source;
  };

  if (source) {
    fill("text", true);
    fill("query", false);
    fill("content", false);
    fill("html", false);
    fill("csv", false);
    fill("json", false);
    if (!declared.has("from") && !declared.has("to")) fill("value", false);

    const url = extractUrl(prompt || source);
    if (url && declared.has("url") && missing(input, "url")) input.url = url;

    const pathHint = looksLikePath(prompt)
      ? prompt.trim()
      : looksLikePath(source)
        ? String(source).trim()
        : "";
    for (const key of ["path", "folder", "file"]) {
      if (pathHint && declared.has(key) && missing(input, key)) input[key] = pathHint;
    }

    const host = extractHost(prompt || source);
    for (const key of ["host", "hostname"]) {
      if (host && declared.has(key) && missing(input, key)) input[key] = host;
    }
  }

  if (workspaceRoot && missing(input, "root")) input.root = workspaceRoot;
  return input;
}

function withRunnable(item) {
  // A toolkit whose every action runs in the kernel has no JS body to find.
  const kernelOnly =
    Array.isArray(item.actions) &&
    item.actions.length > 0 &&
    item.actions.every((action) => action.kernelTool);
  return { ...item, runnable: kernelOnly || Boolean(entryFile(item)) };
}

/* --------------------------------------------------------------- arguments */

const typeOf = (value) =>
  value === null
    ? "null"
    : Array.isArray(value)
      ? "array"
      : Number.isInteger(value)
        ? "integer"
        : typeof value;

function typeMatches(type, value) {
  const actual = typeOf(value);
  if (type === "number") return actual === "number" || actual === "integer";
  return actual === type;
}

/** Chat and voice send strings; a declared number or boolean takes the obvious reading. */
function coerce(types, value) {
  if (typeof value === "string") {
    const text = value.trim();
    if (
      (types.includes("integer") || types.includes("number")) &&
      text &&
      Number.isFinite(Number(text))
    )
      return Number(text);
    if (types.includes("boolean") && /^(true|false)$/i.test(text)) return /^true$/i.test(text);
  }
  if (
    (typeof value === "number" || typeof value === "boolean") &&
    types.length === 1 &&
    types[0] === "string"
  )
    return String(value);
  return value;
}

function checkValue(schema, value, where, errors, depth = 0) {
  if (!schema || typeof schema !== "object" || depth > 8) return value;
  const types = Array.isArray(schema.type) ? schema.type : schema.type ? [schema.type] : [];
  let out = types.length ? coerce(types, value) : value;
  if (types.length && !types.some((type) => typeMatches(type, out))) {
    errors.push(`${where} must be ${types.join(" or ")}`);
    return out;
  }
  if (
    Array.isArray(schema.enum) &&
    !schema.enum.some((option) => JSON.stringify(option) === JSON.stringify(out))
  ) {
    errors.push(
      `${where} must be one of ${schema.enum.map((option) => JSON.stringify(option)).join(", ")}`,
    );
    return out;
  }
  if (typeof out === "number") {
    if (typeof schema.minimum === "number" && out < schema.minimum)
      errors.push(`${where} must be at least ${schema.minimum}`);
    if (typeof schema.maximum === "number" && out > schema.maximum)
      errors.push(`${where} must be at most ${schema.maximum}`);
  }
  if (
    typeof out === "string" &&
    typeof schema.maxLength === "number" &&
    out.length > schema.maxLength
  )
    errors.push(`${where} is longer than ${schema.maxLength} characters`);
  if (Array.isArray(out) && schema.items)
    out = out.map((entry, i) =>
      checkValue(schema.items, entry, `${where}[${i}]`, errors, depth + 1),
    );
  if (
    out &&
    typeof out === "object" &&
    !Array.isArray(out) &&
    (schema.properties || schema.required)
  )
    out = checkObject(schema, out, where, errors, depth + 1);
  return out;
}

function checkObject(schema, input, where, errors, depth) {
  const properties =
    schema.properties && typeof schema.properties === "object" ? schema.properties : {};
  const out = {};
  for (const [key, value] of Object.entries(input)) {
    const known = Object.prototype.hasOwnProperty.call(properties, key);
    if (!known) {
      if (schema.additionalProperties === false)
        errors.push(`${where ? `${where}.` : ""}${key} is not a parameter`);
      else out[key] = value;
      continue;
    }
    if (value === undefined) continue;
    out[key] = checkValue(properties[key], value, where ? `${where}.${key}` : key, errors, depth);
  }
  for (const [key, child] of Object.entries(properties)) {
    if (out[key] === undefined && child && typeof child === "object" && child.default !== undefined)
      out[key] = JSON.parse(JSON.stringify(child.default));
  }
  for (const key of Array.isArray(schema.required) ? schema.required : []) {
    if (out[key] === undefined || out[key] === null || out[key] === "")
      errors.push(`${where ? `${where}.` : ""}${key} is required`);
  }
  return out;
}

/**
 * Checks `input` against an action's parameter schema (the subset tool.json may use: type, enum,
 * minimum, maximum, maxLength, items, properties, required, default, additionalProperties).
 * Returns `{ ok, value, errors }`; `value` has defaults filled and plain strings coerced.
 */
function validateArgs(schema, input) {
  const errors = [];
  const record = input && typeof input === "object" && !Array.isArray(input) ? input : {};
  const value = checkObject(schema || {}, record, "", errors, 0);
  return { ok: errors.length === 0, value, errors };
}

/* ---------------------------------------------------------- action resolve */

const RUNTIME_KEYS = capabilities.RUNTIME_KEYS;

/**
 * Which toolkit action a call means, with its tier and switch. `id` may be a toolkit id
 * (`tools/text/text-toolkit`), a toolkit action (`…#encode`), or a legacy single-tool id that is
 * now an alias (`tools/text/base64-encode`). The action comes from the id, then the alias rule,
 * then `input.action`, then the toolkit's only action. The alias preset sits under the input.
 */
function resolveAction(rootOrRoots, id, input = {}) {
  const roots = normalizeRoots(rootOrRoots);
  const listing = capabilities.list(roots);
  let resolved = capabilities.resolveToolIdIn(listing, id);
  if (!resolved) return { ok: false, error: "Tool not found." };
  // A legacy id an older workspace still holds as a copy with no code (the old starter kit seeded some) runs the
  // shipped toolkit action it now names, never the dead copy. (The alias index skips ids a real item holds.)
  const asked = String(id || "").trim();
  if (
    resolved.item &&
    resolved.item.id === asked &&
    resolved.item.origin === "workspace" &&
    !withRunnable(resolved.item).runnable
  ) {
    const shipped = (listing.items || []).find(
      (entry) =>
        entry.tree === "tools" &&
        entry.origin !== "workspace" &&
        entry.aliases &&
        typeof entry.aliases === "object" &&
        Object.prototype.hasOwnProperty.call(entry.aliases, asked),
    );
    if (shipped) {
      const alias = shipped.aliases[asked] || {};
      resolved = {
        toolkitId: shipped.id,
        action: alias.action || null,
        preset: alias.preset || {},
        presetByInput: alias.presetByInput || null,
        item: shipped,
      };
    }
  }
  const item = find(roots, resolved.toolkitId) || withRunnable(resolved.item);
  const actions = Array.isArray(item.actions) ? item.actions : [];
  const names = actions.map((action) => action.name);
  const raw = asRecord(input);
  let actionName = resolved.action;
  let preset = { ...(resolved.preset || {}) };
  let consumed = null;
  if (!actionName && resolved.presetByInput) {
    const rule = resolved.presetByInput;
    const hit =
      rule.map[String(raw[rule.input] ?? "")] ||
      (rule.default ? { action: rule.default, preset: {} } : null);
    if (!hit || !names.includes(hit.action))
      return {
        ok: false,
        error: `This tool needs "${rule.input}" to be one of: ${Object.keys(rule.map).join(", ")}.`,
      };
    actionName = hit.action;
    preset = { ...preset, ...(hit.preset || {}) };
    consumed = rule.input;
  }
  if (!actionName) {
    if (typeof raw.action === "string" && names.includes(raw.action)) {
      actionName = raw.action;
      consumed = "action";
    } else if (names.length === 1) actionName = names[0];
    else
      return {
        ok: false,
        error: `Pick one of the actions of ${item.name}: ${names.join(", ")}.`,
        actions: names,
      };
  }
  const action = actions.find((entry) => entry.name === actionName);
  if (!action) return { ok: false, error: `${item.name} has no action "${actionName}".` };
  const properties = (action.params && action.params.properties) || {};
  const declares = (key) => Object.prototype.hasOwnProperty.call(properties, key);
  if (consumed && !declares(consumed)) delete raw[consumed];
  if (resolved.action && raw.action === actionName && !declares("action")) delete raw.action;
  const aliasTargets =
    item.aliasTargets && typeof item.aliasTargets === "object" ? item.aliasTargets : {};
  const legacyIds = Object.keys(aliasTargets).filter((key) => aliasTargets[key] === actionName);
  const requested = String(id || "");
  const policyKeys = [
    `${item.id}#${actionName}`,
    item.id,
    ...legacyIds,
    ...(requested &&
    requested !== item.id &&
    !legacyIds.includes(requested) &&
    !requested.includes("#")
      ? [requested]
      : []),
  ];
  let health = null;
  try {
    // What the last health check found for this action (never computed here): main and the router read it.
    health = toolkitRuntime.cachedHealth(item.id, actionName);
  } catch {
    health = null;
  }
  // A custom pack that asked for the network asks once before its first run, even a safe action (G12).
  const firstRunAsk = firstRunPending(roots.workspaceRoot, item);
  const tierNow = action.effectiveRisk || capabilities.effectiveRiskOf(action);
  return {
    ok: true,
    item,
    toolkitId: item.id,
    actionName,
    action,
    args: { ...preset, ...raw },
    enabled: Boolean(action.enabled),
    // The files of an added tool changed since its check, or it has no code yet: it does not run, and this says why.
    ...(item.changedOnDisk ? { changed: true, blocked: item.changedReason } : {}),
    ...(item.draft ? { draft: true, blocked: lifecycle.NO_CODE } : {}),
    effectiveRisk: firstRunAsk ? capabilities.maxRisk(tierNow, "write") : tierNow,
    ...(firstRunAsk ? { firstRunAsk: true } : {}),
    sensitive: Boolean(action.sensitive),
    private: action.private === true,
    network: action.network === true,
    requires: action.requires || null,
    limits: action.limits || null,
    secretParams: Array.isArray(action.secretParams) ? action.secretParams : [],
    health,
    kernelTool: action.kernelTool || null,
    approvalPrompt: action.approvalPrompt || item.approvalPrompt || "",
    policyKeys: [...new Set(policyKeys)],
    via: requested !== item.id && !requested.startsWith(`${item.id}#`) ? requested : null,
  };
}

/**
 * The arguments an action really receives: prompt-shaped input mapped onto its declared keys,
 * checked against its schema, then the runtime keys (root, prompt, previous, probe) added.
 * A schema-1 pack keeps the old loose mapping.
 */
function prepareArgs(resolution, workspaceRoot) {
  const { action, args, item } = resolution;
  const params = action.params || { type: "object", properties: {} };
  const properties = params.properties || {};
  const declared = Object.keys(properties);
  if (params.loose) {
    const filled = enrichInput(
      { inputs: declared.length ? declared : item.inputs },
      args,
      workspaceRoot,
    );
    // The root is the runtime's, never the caller's: it is what file actions stay inside.
    if (workspaceRoot) filled.root = workspaceRoot;
    return { ok: true, args: filled, clean: filled };
  }
  // A schema-2 toolkit dispatches on `action`, and the runtime keys are FRIDAY's own: an action
  // that declares one of them as a parameter could be steered by its caller, so it does not run.
  const reservedParam = [...RUNTIME_KEYS, "action"].find((key) => declared.includes(key));
  if (resolution.item.toolSchema === 2 && reservedParam)
    return {
      ok: false,
      error: `the action declares "${reservedParam}", which FRIDAY sets itself`,
      errors: [`${reservedParam} is reserved`],
    };
  const runtime = RUNTIME_KEYS.filter((key) => !declared.includes(key));
  const filled = enrichInput(
    { inputs: declared.length ? declared : ["\u0000"] },
    args,
    workspaceRoot,
  );
  const candidate = {};
  for (const [key, value] of Object.entries(filled)) {
    if (runtime.includes(key)) continue;
    if (declared.includes(key) || Object.prototype.hasOwnProperty.call(args, key))
      candidate[key] = value;
  }
  const checked = validateArgs(params, candidate);
  if (!checked.ok) return { ok: false, error: checked.errors.join("; "), errors: checked.errors };
  const clean = checked.value;
  const full = { ...clean };
  for (const key of runtime)
    if (filled[key] !== undefined && filled[key] !== "") full[key] = filled[key];
  // The root is the runtime's, never the caller's: it is what file actions stay inside.
  if (workspaceRoot) full.root = workspaceRoot;
  // The toolkit code dispatches on `action`: it is always the action the gate weighed.
  if (resolution.item.toolSchema === 2) full.action = resolution.actionName;
  return { ok: true, args: full, clean };
}

/* -------------------------------------------------------------------- runs */

const RUN_LOG = path.join("logs", "tool-runs.jsonl");
const RUN_LOG_OLD = path.join("logs", "tool-runs.1.jsonl");
const RUN_LOG_MAX = 1024 * 1024;

/** Why a run failed. Only "tool" and "timeout" say something about the tool itself. */
const FAILURE_CLASSES = new Set([
  "tool",
  "timeout",
  "input",
  "offline",
  "needsInstall",
  "unsupported",
  "denied",
  "cancelled",
]);
const COUNTED_FAILURES = new Set(["tool", "timeout"]);

/**
 * The failure class of a result, from what the runtime said about it. The text of an error is read for one thing only:
 * a file or a thing the owner named that is not there, which is no fault of the tool.
 */
function failureClass(result) {
  if (!result || result.ok) return null;
  const value = result.value && typeof result.value === "object" ? result.value : {};
  const says = (key) => Boolean(result[key] || value[key]);
  if (says("cancelled") || says("halted") || says("aborted")) return "cancelled";
  if (says("denied") || result.disabled || result.changed || result.draft) return "denied";
  if (says("invalid")) return "input";
  if (says("needsInstall") || says("needsSecret")) return "needsInstall";
  if (says("unsupported") || result.needsKernel) return "unsupported";
  if (says("offline")) return "offline";
  if (says("timedOut")) return "timeout";
  if (
    /\b(?:was not found|file not found|no such file)\b/i.test(
      String(result.error || value.error || ""),
    )
  )
    return "input";
  return "tool";
}

/**
 * Appends one run to `<workspace>/logs/tool-runs.jsonl` (rotated at 1 MB, two files kept).
 * A run records what ran and how it went; never its input or its output.
 */
function recordRun(workspaceRoot, entry) {
  if (!workspaceRoot || !entry || typeof entry !== "object") return false;
  const file = path.join(workspaceRoot, RUN_LOG);
  const row = {
    at: Number(entry.at) || Date.parse(String(entry.at || "")) || Date.now(),
    id: String(entry.id || ""),
    action: entry.action == null ? null : String(entry.action),
    risk: entry.risk == null ? null : String(entry.risk),
    decision: entry.decision == null ? null : String(entry.decision),
    ok: Boolean(entry.ok),
    ms: Number(entry.ms) || 0,
    error: entry.ok
      ? null
      : entry.sensitive || entry.private
        ? "failed (details withheld)"
        : entry.error == null
          ? null
          : String(entry.error).slice(0, 300),
    ...(entry.via ? { via: String(entry.via) } : {}),
    ...(entry.ok
      ? {}
      : {
          failure:
            entry.decision === "deny"
              ? "denied"
              : FAILURE_CLASSES.has(entry.failure)
                ? entry.failure
                : "tool",
        }),
  };
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    try {
      if (fs.statSync(file).size >= RUN_LOG_MAX)
        fs.renameSync(file, path.join(workspaceRoot, RUN_LOG_OLD));
    } catch {
      /* no log yet */
    }
    fs.appendFileSync(file, `${JSON.stringify(row)}\n`, "utf8");
    return true;
  } catch {
    return false;
  }
}

/**
 * The newest runs (newest first) of a toolkit, a toolkit action (`id#action`), or all. `limit` is capped at 200 for a
 * caller; the usage summary reads the whole journal (`unbounded`).
 */
function runs(workspaceRoot, id, limit = 10, { unbounded = false } = {}) {
  if (!workspaceRoot) return [];
  const wanted = String(id || "");
  const rows = [];
  for (const name of [RUN_LOG_OLD, RUN_LOG]) {
    let text = "";
    try {
      text = fs.readFileSync(path.join(workspaceRoot, name), "utf8");
    } catch {
      continue;
    }
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const row = JSON.parse(line);
        if (
          !wanted ||
          row.id === wanted ||
          `${row.id}#${row.action}` === wanted ||
          row.via === wanted
        )
          rows.push(row);
      } catch {
        /* a torn line */
      }
    }
  }
  if (unbounded) return rows.reverse();
  const max = Math.max(1, Math.min(200, Number(limit) || 10));
  return rows.slice(-max).reverse();
}

/**
 * Does this toolkit still owe its first-run question? Only a workspace (custom) pack that asked for the "network"
 * permission does, until the run log holds one run of it that the owner let through (asked or allowed, and ok). The
 * sandbox cannot tell what such a pack sends, so its first run asks once even when its code reads as safe. Clearing the
 * run history makes it ask once more, never less, and so does a new version: other code may send something else.
 */
function firstRunPending(workspaceRoot, item) {
  if (!workspaceRoot || !item || item.origin !== "workspace") return false;
  const permissions = Array.isArray(item.permissions) ? item.permissions.map(String) : [];
  if (!permissions.includes("network")) return false;
  return !runs(workspaceRoot, item.id, 0, { unbounded: true }).some(
    (row) =>
      row &&
      row.ok === true &&
      (Number(row.at) || 0) >= (Number(item.installedAt) || 0) &&
      (row.decision === "asked" || row.decision === "allow"),
  );
}

/** Removes the run journal (both files). The Tools page's "Clear history"; returns how many files went. */
function clearRuns(workspaceRoot) {
  if (!workspaceRoot) return { ok: false, removed: 0, error: "No FRIDAY workspace is selected." };
  let removed = 0;
  for (const name of [RUN_LOG, RUN_LOG_OLD]) {
    try {
      fs.rmSync(path.join(workspaceRoot, name));
      removed += 1;
    } catch {
      /* not there */
    }
  }
  return { ok: true, removed };
}

const startOfDay = (at) => {
  const day = new Date(at);
  day.setHours(0, 0, 0, 0);
  return day.getTime();
};

const RELIABILITY_WINDOW = 20;
const RELIABILITY_MIN = 5;
const RELIABILITY_COOL_MS = 10 * 60_000;

/**
 * How far one action can be trusted right now, from its newest runs (newest first): `{ state, score, failures, counted,
 * lastError, lastFailAt, until }`. Over the last 20 runs, 3 failures in a row or half of at least 5 pauses automatic use
 * for 10 minutes ("cooling"); then one trial is allowed ("trial"), and a success ends it. Only a failure of the tool itself
 * counts: a refusal, bad input, no internet or a missing program says nothing about it, and an old row without a class is
 * not guessed. It decides what FRIDAY offers by herself; the owner's own Run always works. Pure.
 */
function reliability(rows, now = Date.now()) {
  const counted = (Array.isArray(rows) ? rows : [])
    .slice(0, RELIABILITY_WINDOW)
    .filter((row) => row && (row.ok === true || COUNTED_FAILURES.has(row.failure)));
  const failed = counted.filter((row) => !row.ok);
  const streak = counted.findIndex((row) => row.ok);
  const inRow = streak === -1 ? counted.length : streak;
  const lastFailAt = failed.length ? Number(failed[0].at) || 0 : null;
  const tripped =
    inRow > 0 &&
    (inRow >= 3 || (counted.length >= RELIABILITY_MIN && failed.length * 2 >= counted.length));
  const until = tripped ? lastFailAt + RELIABILITY_COOL_MS : null;
  return {
    state: tripped
      ? now < until
        ? "cooling"
        : "trial"
      : counted.length < RELIABILITY_MIN
        ? "new"
        : "ready",
    score: Math.round(((counted.length - failed.length + 1) / (counted.length + 2)) * 100) / 100,
    failures: failed.length,
    counted: counted.length,
    lastError: failed.length ? failed[0].error || null : null,
    lastFailAt,
    until,
  };
}

/** Forgets the recent failures of a tool or one action (`id#action`); the run history stays. */
function resetReliability(workspaceRoot, id) {
  return lifecycle.resetReliability(workspaceRoot, id);
}

/**
 * How the catalogue is used, from the run journal: per toolkit and per `toolkit#action`, `{ runs, ok, okPct, lastAt,
 * avgMs }`, `today` (runs since local midnight), and `reliability` per `toolkit#action`. Nothing about inputs or outputs exists to read.
 */
function usage(workspaceRoot, { now = Date.now() } = {}) {
  const rows = runs(workspaceRoot, "", 0, { unbounded: true });
  const toolkits = {};
  const actions = {};
  const bump = (map, key, row) => {
    const entry = map[key] || (map[key] = { runs: 0, ok: 0, totalMs: 0, lastAt: 0 });
    entry.runs += 1;
    if (row.ok) entry.ok += 1;
    entry.totalMs += Number(row.ms) || 0;
    entry.lastAt = Math.max(entry.lastAt, Number(row.at) || 0);
  };
  const midnight = startOfDay(now);
  const resets = lifecycle.reliabilityResets(workspaceRoot);
  const recent = {};
  let today = 0;
  for (const row of rows) {
    if (!row || !row.id) continue;
    bump(toolkits, row.id, row);
    if (row.action) {
      const key = `${row.id}#${row.action}`;
      bump(actions, key, row);
      const since = Math.max(resets[row.id] || 0, resets[key] || 0);
      if ((Number(row.at) || 0) > since) (recent[key] ||= []).push(row);
    }
    if ((Number(row.at) || 0) >= midnight) today += 1;
  }
  const finish = (map) =>
    Object.fromEntries(
      Object.entries(map).map(([key, entry]) => [
        key,
        {
          runs: entry.runs,
          ok: entry.ok,
          okPct: entry.runs ? Math.round((entry.ok / entry.runs) * 100) : 0,
          lastAt: entry.lastAt || null,
          avgMs: entry.runs ? Math.round(entry.totalMs / entry.runs) : 0,
        },
      ]),
    );
  const perAction = finish(actions);
  const perToolkit = finish(toolkits);
  for (const [id, entry] of Object.entries(perToolkit)) {
    // The page reads a toolkit's actions under it, keyed by the action name.
    entry.actions = {};
    for (const [key, row] of Object.entries(perAction))
      if (key.startsWith(`${id}#`)) entry.actions[key.slice(id.length + 1)] = row;
  }
  return {
    ok: true,
    total: rows.length,
    today,
    toolkits: perToolkit,
    actions: perAction,
    reliability: Object.fromEntries(
      Object.keys(actions).map((key) => [key, reliability(recent[key], now)]),
    ),
  };
}

/* ------------------------------------------------------- settings transfer */

const SETTINGS_KIND = "friday-tool-settings";
const SETTINGS_VERSION = 1;
const POLICY_DECISIONS = new Set(["allow", "ask", "deny"]);
const MAX_PINNED = 200;
const MAX_SETTINGS_KEYS = 5000;
const isToolKey = (key) => typeof key === "string" && key.startsWith("tools/") && key.length <= 300;

/**
 * The toolkit settings the Tools page may change (`toolkitSettings` in settings.json), each checked: the home city for
 * Weather, metric or imperial units, a language tag, an IANA time zone, and the HTTP client's "Allow local network
 * addresses" switch (`httpAllowLocal`, true only when set to exactly true). An empty text clears the value back to
 * FRIDAY's default. Anything else in the patch is dropped. Answers `{ok, settings}` merged over `current`.
 */
const TOOLKIT_SETTINGS = Object.freeze([
  "homeCity",
  "units",
  "language",
  "timeZone",
  "httpAllowLocal",
]);
function sanitizeToolkitSettings(patch, current = {}) {
  if (!patch || typeof patch !== "object" || Array.isArray(patch))
    return { ok: false, error: "No settings to change." };
  const base = current && typeof current === "object" && !Array.isArray(current) ? current : {};
  const out = {};
  for (const key of TOOLKIT_SETTINGS) if (base[key] !== undefined) out[key] = base[key];
  const textOf = (value, max) =>
    typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : null;
  for (const [key, value] of Object.entries(patch)) {
    if (!TOOLKIT_SETTINGS.includes(key)) continue;
    if (key === "httpAllowLocal") {
      out.httpAllowLocal = value === true;
      continue;
    }
    const text = textOf(value, key === "homeCity" ? 80 : 64);
    if (text === null) return { ok: false, error: `${key} must be text.` };
    if (!text) {
      delete out[key];
      continue;
    }
    if (key === "units" && text !== "metric" && text !== "imperial")
      return { ok: false, error: "Units are metric or imperial." };
    if (key === "language" && !/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(text))
      return { ok: false, error: "The language is a tag like en, hi or en-IN." };
    if (key === "timeZone") {
      try {
        new Intl.DateTimeFormat("en", { timeZone: text });
      } catch {
        return { ok: false, error: `${text} is not a time zone this PC knows.` };
      }
    }
    if (key === "homeCity" && /[<>{}\\]/.test(text))
      return { ok: false, error: "The home city is a plain place name." };
    out[key] = text;
  }
  return { ok: true, settings: out };
}

/**
 * A tool settings file (the Tools page's "Export settings" / "Import settings") with its shape checked and anything
 * else dropped: `{ kind, version, exportedAt, enabled: {toolKey: bool}, policy: {toolKey: allow|ask|deny}, pinned }`.
 * Only `tools/` keys survive, so a file can never carry a secret, an input, or a switch of another section. Main runs
 * this on the way out (save) and on the way in (open); the page then shows the diff and applies it through the one
 * switch store and the one policy store.
 */
function sanitizeToolSettings(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || raw.kind !== SETTINGS_KIND)
    return { ok: false, error: "That file is not a FRIDAY tool settings file." };
  const version = Number(raw.version);
  if (version !== SETTINGS_VERSION)
    return {
      ok: false,
      error:
        version > SETTINGS_VERSION
          ? "That settings file is from a newer FRIDAY."
          : "That settings file has no version FRIDAY knows.",
    };
  const enabled = {};
  const policy = {};
  let count = 0;
  for (const [key, value] of Object.entries(
    raw.enabled && typeof raw.enabled === "object" ? raw.enabled : {},
  )) {
    if (count >= MAX_SETTINGS_KEYS) break;
    if (isToolKey(key) && typeof value === "boolean") {
      enabled[key] = value;
      count += 1;
    }
  }
  for (const [key, value] of Object.entries(
    raw.policy && typeof raw.policy === "object" ? raw.policy : {},
  )) {
    if (count >= MAX_SETTINGS_KEYS) break;
    if (isToolKey(key) && POLICY_DECISIONS.has(value)) {
      policy[key] = value;
      count += 1;
    }
  }
  const at = Date.parse(String(raw.exportedAt || ""));
  return {
    ok: true,
    file: {
      kind: SETTINGS_KIND,
      version: SETTINGS_VERSION,
      exportedAt: Number.isFinite(at) ? new Date(at).toISOString() : new Date(0).toISOString(),
      enabled,
      policy,
      pinned: [
        ...new Set((Array.isArray(raw.pinned) ? raw.pinned : []).filter(isToolKey).map(String)),
      ].slice(0, MAX_PINNED),
    },
  };
}

/**
 * `{ kernelToolName: true | false | null }` for every kernel tool an action runs or mirrors.
 * False when the owner turned off an action mapped to it (an off wins), true when a mapped action
 * is on, null when it is only off by default: the kernel then keeps its own default, so a fresh
 * install changes nothing there. Main pushes this to the kernel's tool_state.
 */
function kernelToolStates(rootOrRoots) {
  const states = {};
  for (const item of decorated(normalizeRoots(rootOrRoots))) {
    for (const action of item.actions || []) {
      // The owner's off: an action on by default that is off now, or any action the owner switched off himself
      // (its own switch or the toolkit's), so switching git-code#push off also turns the generic kernel `git` off.
      const ownerOff =
        !action.enabled &&
        (action.default !== "off" || action.source === "action" || action.source === "toolkit");
      const declared = capabilities.effectiveRiskOf({ risk: action.risk });
      for (const name of [action.kernelTool, ...(action.mirrors || [])]) {
        if (!name || states[name] === false) continue;
        // An on action never switches on a kernel tool above its own declared tier (clipboard read and write
        // mirror the kernel's exec clipboard tools), nor one whose tier the kernel has not reported yet: the
        // kernel then keeps its own default for it. An owner off still turns it off.
        const above =
          capabilities.effectiveRiskOf({ risk: action.risk, kernelTool: name }) !== declared;
        if (ownerOff) states[name] = false;
        else if (action.enabled && !above) states[name] = true;
        else if (!(name in states)) states[name] = null;
      }
    }
  }
  return states;
}

/* ------------------------------------------------------------------ invoke */

/** An honest "not on this machine" answer (`needsInstall`, `unsupported`, `offline`), or "" for any other answer. */
function environmentAnswer(value) {
  if (!value || typeof value !== "object") return "";
  if (value.needsInstall) return "needsInstall";
  if (value.unsupported) return "unsupported";
  if (value.offline) return "offline";
  return "";
}

/**
 * Runs a candidate (the forge's or a dialog's `{ code, files, language, sample }`) once in the sandbox, without installing
 * it, laid out as an installed tool is, and says which tier its code calls for.
 */
async function verifyCandidate(
  root,
  { code, sample = {}, allowNetwork = false, risk, permissions, files, language, settings } = {},
) {
  const set = toolPack.packFileSet({ code, files, language });
  const derivedRisk = capabilities.maxRisk(
    risk == null || risk === "" ? "safe" : String(risk),
    toolPack.derivePackRisk(set.files, permissions),
  );
  const manifest = {
    entry: set.entry,
    permissions: allowNetwork || toolPack.usesNetwork(set.files) ? ["network"] : [],
    ...(settings ? { settings } : {}),
  };
  const refused = toolPack.scriptHelper({ files, entry: set.entry });
  if (refused || !String(code || "").trim())
    return { ok: false, output: refused || lifecycle.NO_CODE, value: null, ms: 0, derivedRisk };
  const input = sample && typeof sample === "object" ? sample : {};
  const result = await lifecycle.runPack({
    root,
    pack: {
      manifest,
      files: set.files,
      entry: set.entry,
      language: set.language,
      derived: toolPack.derivePackRisk(set.files, permissions),
    },
    calls: [
      {
        name: "run",
        input,
        ctx: {
          ...(typeof input.action === "string" ? { action: input.action } : {}),
          ...lifecycle.runContext(manifest, null, ""),
        },
      },
    ],
    timeoutMs: 30000,
  });
  const value = result.result?.value ?? null;
  // An answer of {ok:false} to its own sample fails the candidate, unless it is an honest answer about this machine.
  const failed =
    value && typeof value === "object" && value.ok === false && !environmentAnswer(value);
  return {
    ok: Boolean(result.ok && result.result?.ok) && !failed,
    output: failed
      ? `${result.output || ""}\nThe tool answered its own example with ok:false: ${String(value.error || "no reason given").slice(0, 300)}`
      : result.output,
    value,
    ms: result.ms,
    derivedRisk,
    ...(value && typeof value === "object" && environmentAnswer(value)
      ? { environment: environmentAnswer(value) }
      : {}),
  };
}

/**
 * Saves a tool the owner or the forge wrote: `{ ok, id, version, replaced }`. An id that is taken is refused with
 * `{ exists: true, name, suggestedId }` unless `opts.replace`; a replace gets a higher version and keeps the one before.
 */
function write(rootOrRoots, pack, opts = {}) {
  const options = opts && typeof opts === "object" ? opts : {};
  return capabilities.installPack(
    normalizeRoots(rootOrRoots),
    { ...pack, tree: "tools" },
    "tools",
    {
      replace: options.replace === true,
      bump: true,
      reason: options.reason,
      source: options.source,
      fallbackSource: { type: pack?.provenance === "forge" ? "forge" : "dialog" },
    },
  );
}

/**
 * Where a toolkit's `require` of a main-process module lands. Toolkits reach `electron/<name>.cjs` by a path relative to
 * their own folder (`tools/<cat>/<kit>/../../../electron`), which is right in a checkout. In the installed app `tools/`
 * is an extra resource beside app.asar (and the FRIDAY folder may hold its own copy), so that path does not exist; the
 * same file is this module's own sibling. Only a request from a file under a `tools` folder, for a missing
 * `electron/<name>.cjs`, is mapped, and only to FRIDAY's own main-process folder. Answers the mapped path, or null.
 */
function toolkitElectronTarget(request, parentFile, ownDir = __dirname) {
  if (typeof request !== "string" || typeof parentFile !== "string") return null;
  if (!/[\\/]tools[\\/]/.test(parentFile)) return null;
  const absolute = path.isAbsolute(request)
    ? request
    : request.startsWith(".")
      ? path.resolve(path.dirname(parentFile), request)
      : null;
  if (!absolute || path.basename(path.dirname(absolute)) !== "electron") return null;
  const name = path.basename(absolute);
  if (!/^[a-z0-9][a-z0-9-]*(?:\.cjs)?$/i.test(name)) return null;
  const target = path.join(ownDir, name);
  return path.resolve(target) === path.resolve(absolute) ? null : target;
}

let toolkitRequiresMapped = false;
/** Once per process: a toolkit's missing `electron/<name>.cjs` resolves to FRIDAY's own (toolkitElectronTarget). */
function mapToolkitElectronRequires() {
  if (toolkitRequiresMapped) return;
  toolkitRequiresMapped = true;
  const Module = require("module");
  const original = Module._resolveFilename;
  Module._resolveFilename = function resolveToolkitElectron(request, parent, isMain, options) {
    try {
      return original.call(this, request, parent, isMain, options);
    } catch (error) {
      const mapped = toolkitElectronTarget(request, parent && parent.filename);
      if (!mapped) throw error;
      return original.call(this, mapped, parent, isMain, options);
    }
  };
}

function loadShipped(item) {
  const file = entryFile(item);
  if (!file) return null;
  mapToolkitElectronRequires();
  return require(file);
}

/** The reason inside a failed answer: its own error, then why, a note, or the first failed part, before a generic line. */
function failureText(value, generic) {
  const first = (list) =>
    Array.isArray(list)
      ? list.find((row) => row && typeof row === "object" && row.ok !== true && row.error)?.error
      : "";
  for (const text of [
    value.error?.message || value.error,
    value.reason,
    value.note,
    value.message,
    first(value.results),
    first(value.errors) || (Array.isArray(value.errors) ? value.errors[0] : ""),
  ])
    if (typeof text === "string" && text.trim()) return text.trim();
  return generic;
}

async function invokeShipped(item, input, ctx) {
  const mod = loadShipped(item);
  if (!mod) return { ok: false, error: "This tool has no index.cjs to run." };
  const fn =
    mod && (typeof mod.run === "function" ? mod.run : typeof mod === "function" ? mod : null);
  if (!fn) return { ok: false, error: "This tool does not export run()." };
  const value = await toolkitRuntime.runAction(() => fn(input || {}, ctx || {}));
  if (value && typeof value === "object" && value.ok === false) {
    // An honest "not on this machine" answer is lifted to the top, where the chat, the model bridge and the Tools
    // page read it (the Install chip, the offline note).
    const environment = {};
    if (value.needsInstall && typeof value.needsInstall === "object")
      environment.needsInstall = value.needsInstall;
    if (value.unsupported) environment.unsupported = true;
    if (value.offline) environment.offline = true;
    if (value.halted) environment.halted = true;
    return { ok: false, error: failureText(value, "tool failed"), value, ...environment };
  }
  return { ok: true, value };
}

/**
 * One run of an added tool in the sandbox. The bytes are read once, compared with the hash its check pinned, and those same
 * bytes run, so a file edited since the check never does.
 */
async function invokeCustom(item, input, workspace, ctx, timeoutMs, fetchWithSecret) {
  const pack = lifecycle.loadPack(item.path);
  if (!pack.ok) return { ok: false, error: pack.error };
  if (pack.draft) return { ok: false, draft: true, error: lifecycle.NO_CODE };
  if (!pack.entry)
    return { ok: false, error: "This tool has no index.cjs, index.mjs or main.py to run." };
  const problem = lifecycle.pinProblem(pack.manifest, pack.sha256);
  if (problem) return { ok: false, changed: true, error: problem };
  const result = await lifecycle.runPack({
    root: workspace,
    pack,
    calls: [
      {
        name: ctx.action,
        input: input || {},
        ctx: { ...ctx, ...lifecycle.runContext(pack.manifest, workspace, item.id) },
      },
    ],
    timeoutMs: Number(timeoutMs) > 0 ? Math.min(Number(timeoutMs), 10 * 60_000) : 60000,
    broker: lifecycle.secretBroker({
      id: item.id,
      manifest: pack.manifest,
      workspaceRoot: workspace,
      fetchWithSecret,
    }),
  });
  const ran = Boolean(result.ok && result.result?.ok);
  const value = ran ? (result.result?.value ?? null) : null;
  if (!ran)
    return {
      ok: false,
      value: null,
      error: result.ok
        ? "The tool ended without an answer."
        : String(result.output || result.error || "tool failed").slice(-1200),
      ...(result.timedOut ? { timedOut: true } : {}),
      ...(result.halted ? { halted: true } : {}),
      ms: result.ms,
    };
  // The tool said it failed: that is the answer, with its own reason and any honest fact about this PC.
  if (value && typeof value === "object" && value.ok === false) {
    const facts = {};
    for (const key of ["unsupported", "offline", "needsSecret"]) if (value[key]) facts[key] = true;
    if (value.needsInstall && typeof value.needsInstall === "object")
      facts.needsInstall = value.needsInstall;
    return { ok: false, error: failureText(value, "tool failed"), value, ...facts, ms: result.ms };
  }
  return { ok: true, value, error: undefined, ms: result.ms };
}

/** The kernel's answer as a tool result. */
function fromKernel(answer) {
  if (!answer || typeof answer !== "object")
    return { ok: false, error: "The kernel gave no answer." };
  if (answer.ok === false)
    return {
      ok: false,
      error: failureText(answer, "kernel tool failed"),
      value: answer,
      ...(answer.denied ? { denied: true } : {}),
    };
  return { ok: true, value: answer };
}

/* ---------------------------------------------------------------- services */

/** Kernel methods a shipped toolkit may call (`ctx.services.kernelMethod`), with the tier each needs at least. */
const KERNEL_METHODS = Object.freeze({
  "memory.search": "safe",
  "memory.status": "safe",
  // The SQLite copy of the memory page (recall, recent, note_list); a read.
  "memstore.search": "safe",
  "privacy.classify": "safe",
  // A model call goes through the kernel, so the privacy and billing firewalls apply to it.
  "chat.complete": "safe",
  "memory.add": "write",
  "memory.remove": "write",
});
/** Connectors a toolkit may call through `ctx.services.connectors` this release. */
const SERVICE_CONNECTORS = new Set(["github"]);
/** Native notices one toolkit may raise per minute (`ctx.services.notify`); more answer false and show nothing. */
const NOTICES_PER_MINUTE = 6;
const noticeTimes = new Map();
function noticeAllowed(toolkitId, now = Date.now()) {
  const recent = (noticeTimes.get(toolkitId) || []).filter((at) => now - at < 60_000);
  if (recent.length >= NOTICES_PER_MINUTE) {
    noticeTimes.set(toolkitId, recent);
    return false;
  }
  recent.push(now);
  noticeTimes.set(toolkitId, recent);
  return true;
}
/** One toolkit action may run another (through the gate again), at most this deep. */
const MAX_NESTING = 2;
const RISK_RANK = { safe: 0, write: 1, exec: 2 };
const rankOf = (risk) =>
  Object.prototype.hasOwnProperty.call(RISK_RANK, risk) ? RISK_RANK[risk] : 2;

const refuse = (error, extra = {}) => ({ ok: false, error, ...extra });

/**
 * The arguments a toolkit's kernel call carries, with every firewall override taken out: a toolkit can never say the
 * owner OK'd a paid model (`explicitPaid`) or a cloud send of private text (`privacyConfirmed`). Only the owner's own
 * click carries those, so the billing and privacy firewalls decide a toolkit's model call as for any other.
 */
const FIREWALL_OVERRIDES = Object.freeze(["explicitPaid", "privacyConfirmed"]);
function firewallArgs(method, args) {
  const out = args && typeof args === "object" && !Array.isArray(args) ? { ...args } : {};
  for (const key of FIREWALL_OVERRIDES) delete out[key];
  if (method === "chat.complete" && out.requirements && typeof out.requirements === "object") {
    out.requirements = { ...out.requirements };
    for (const key of FIREWALL_OVERRIDES) delete out.requirements[key];
  }
  return out;
}

/**
 * What a shipped toolkit action gets as `ctx.services`, built from main's raw services for this one call. Each door is
 * narrowed to the action that runs: the kernel methods of the allowlist up to its tier, another action only through the
 * gate and at most two deep, its own jobs, the GitHub connector up to its tier, printing only from an action that asks,
 * and a secret only when the toolkit declared it, injected into a request and never handed back. A custom (sandboxed)
 * tool never gets services; a key the owner granted it goes through the broker in tool-lifecycle.cjs.
 */
/** The desk calls that only read; every other one needs an action that asks first. */
const DESK_READS = Object.freeze({
  tasks: ["list", "get"],
  ledger: [
    "list",
    "udhaar.list",
    "budgets.list",
    "invoices.list",
    "invoices.get",
    "invoices.nextNumber",
  ],
});
const DESK_WRITES = Object.freeze({
  tasks: ["add", "edit", "complete", "reopen", "remove"],
  ledger: [
    "add",
    "addMany",
    "edit",
    "remove",
    "udhaar.add",
    "udhaar.remove",
    "budgets.set",
    "budgets.remove",
    "invoices.add",
    "invoices.edit",
    "invoices.markPaid",
    "invoices.remove",
  ],
});
/** The books' mark (owner-work-logic.ts LEDGER_MARK): the privacy firewall keeps text that carries it off a cloud model. */
const LEDGER_MARK = "FRIDAY_LEDGER";

/** One desk service as a toolkit sees it: `tasks.add(…)`, `ledger.udhaar.list(…)`. */
function deskService(name, call) {
  const service = {};
  for (const op of [...DESK_READS[name], ...DESK_WRITES[name]]) {
    const [group, method] = op.includes(".") ? op.split(".") : [null, op];
    const at = group ? (service[group] ??= {}) : service;
    at[method] = (...args) => call(name, op, args);
  }
  for (const value of Object.values(service)) if (typeof value === "object") Object.freeze(value);
  return Object.freeze(service);
}

/** A result that came out of the owner's books says so first, whatever the toolkit kept of the mark. */
function markLedger(result) {
  const out = { ...result, ledger: true };
  if (!out.ok || out.value === undefined || out.value === null) return out;
  out.value =
    typeof out.value === "object" && !Array.isArray(out.value)
      ? Object.assign({ mark: LEDGER_MARK }, out.value, { mark: LEDGER_MARK })
      : { mark: LEDGER_MARK, output: out.value };
  return out;
}

function buildServices(raw, resolution, depth = 0) {
  if (!raw || typeof raw !== "object") return null;
  const toolkitId = resolution.toolkitId;
  const caller = `${toolkitId}#${resolution.actionName}`;
  const tier = resolution.effectiveRisk || "exec";
  const declaredSecrets =
    resolution.requires && Array.isArray(resolution.requires.secrets)
      ? resolution.requires.secrets
      : [];
  const jobs = raw.jobs && typeof raw.jobs === "object" ? raw.jobs : null;
  const ownJob = (id) => {
    const job = jobs && typeof jobs.get === "function" ? jobs.get(id) : null;
    return Boolean(job && job.toolkitId === toolkitId);
  };
  const desk = async (service, op, args) => {
    if (typeof raw.desk !== "function")
      return refuse("Your desk is not reachable.", { needsWindow: true });
    if (!DESK_READS[service].includes(op) && rankOf(tier) < rankOf("write"))
      return refuse("Changing your tasks or books needs an action that asks first.");
    if (service === "ledger") resolution.usedLedger = true;
    return raw.desk(service, op, args);
  };
  return Object.freeze({
    caller,
    depth,
    tasks: deskService("tasks", desk),
    ledger: deskService("ledger", desk),
    async kernelMethod(name, args = {}) {
      const method = String(name || "");
      if (!Object.prototype.hasOwnProperty.call(KERNEL_METHODS, method))
        return refuse(`"${method}" is not open to toolkits.`);
      if (rankOf(KERNEL_METHODS[method]) > rankOf(tier))
        return refuse(
          `"${method}" changes FRIDAY's memory, so only an action that asks first may call it.`,
        );
      if (typeof raw.kernelMethod !== "function")
        return refuse("FRIDAY's kernel is not connected.", { needsKernel: true });
      return raw.kernelMethod(method, firewallArgs(method, args));
    },
    async invoke(id, args = {}) {
      if (depth >= MAX_NESTING)
        return refuse(`Toolkits may call each other at most ${MAX_NESTING} deep.`);
      if (typeof raw.invoke !== "function") return refuse("Another tool cannot be run from here.");
      const answer = await raw.invoke(
        String(id || ""),
        args && typeof args === "object" ? args : {},
        { nested: true, depth: depth + 1, caller },
      );
      if (answer?.ledger === true) resolution.usedLedger = true;
      return answer;
    },
    notify(title, body) {
      if (typeof raw.notify !== "function") return false;
      // A toolkit may raise a few notices a minute, not a flood (a safe action could otherwise loop on it).
      if (!noticeAllowed(toolkitId)) return false;
      return raw.notify(String(title || "").slice(0, 120), String(body || "").slice(0, 400), {
        caller,
      });
    },
    /**
     * One short line for the voice (a timer that rang). Main hands it to the page, whose Auto mode says it under its
     * own rules (Chat and Manual never speak, mute, quiet hours and the tray pause hold it); capped at 300 characters.
     */
    speak(text) {
      if (typeof raw.speak !== "function") return false;
      const line = String(text || "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 300);
      return line ? raw.speak(line, { caller }) : false;
    },
    folders: raw.folders && typeof raw.folders === "object" ? raw.folders : null,
    jobs: jobs
      ? Object.freeze({
          start: (job = {}) => jobs.start({ ...job, toolkitId }),
          list: () => jobs.list().filter((job) => job.toolkitId === toolkitId),
          get: (id) => (ownJob(id) ? jobs.get(id) : null),
          update: (id, meta) => (ownJob(id) ? jobs.update(id, meta) : false),
          end: (id) => (ownJob(id) ? jobs.end(id) : false),
          stop: (id) => (ownJob(id) ? jobs.stop(id) : false),
        })
      : null,
    powerSave: raw.powerSave || null,
    connectors: Object.freeze({
      async call(id, action, params = {}) {
        const connector = String(id || "");
        if (!SERVICE_CONNECTORS.has(connector))
          return refuse(`The ${connector || "unnamed"} connector is not open to toolkits.`);
        const source = raw.connectors;
        if (!source || typeof source.call !== "function")
          return refuse("Connectors are not available.");
        const risk =
          typeof source.risk === "function" ? source.risk(connector, String(action || "")) : null;
        if (!risk) return refuse(`The ${connector} connector has no "${action}" action.`);
        if (rankOf(risk) > rankOf(tier))
          return refuse(
            `That ${connector} action is ${risk}; this tool action is ${tier}, so it may not run it.`,
          );
        return source.call(
          connector,
          String(action || ""),
          params && typeof params === "object" ? params : {},
        );
      },
    }),
    async printers() {
      return typeof raw.printers === "function" ? raw.printers() : [];
    },
    async printFile(file, options = {}) {
      if (rankOf(tier) < rankOf("write"))
        return refuse("Printing needs an action that asks first.");
      if (typeof raw.printFile !== "function") return refuse("Printing is not available.");
      return raw.printFile(
        String(file || ""),
        options && typeof options === "object" ? options : {},
      );
    },
    settings: Object.freeze({
      get: (key) =>
        raw.settings && typeof raw.settings.get === "function"
          ? raw.settings.get(String(key))
          : null,
    }),
    secrets: Object.freeze({
      has: (id) =>
        declaredSecrets.includes(String(id)) && raw.secrets && typeof raw.secrets.has === "function"
          ? raw.secrets.has(String(id))
          : false,
      /** A request with the secret in one header; the value itself never comes back. */
      async fetch(id, url, options = {}) {
        const opts = options && typeof options === "object" ? options : {};
        // Every secret request ends: at most a minute, 20 s unless the toolkit asks for less or more.
        const timeoutMs = Math.min(Math.max(Number(opts.timeoutMs) || 20_000, 1_000), 60_000);
        if (!declaredSecrets.includes(String(id)))
          return refuse(`This toolkit did not declare the secret "${id}".`);
        if (!raw.secrets || typeof raw.secrets.fetch !== "function")
          return refuse("Secrets are not available.");
        return raw.secrets.fetch(String(id), String(url || ""), { ...opts, timeoutMs });
      },
    }),
    requestInstall(catalogId) {
      if (typeof raw.requestInstall !== "function")
        return refuse("The Install Manager is not reachable.");
      return raw.requestInstall(String(catalogId || ""), caller);
    },
    online: () => (typeof raw.online === "function" ? raw.online() !== false : true),
  });
}

/** Cuts a result down to `maxChars` of JSON: long strings first, then the whole value as a preview. */
function capOutput(value, maxChars) {
  const limit = Number(maxChars) || 0;
  if (!limit || value == null) return { value, truncated: false };
  let text;
  try {
    text = JSON.stringify(value);
  } catch {
    return { value, truncated: false };
  }
  if (text.length <= limit) return { value, truncated: false };
  const cut = (entry, budget, depth = 0) => {
    if (typeof entry === "string")
      return entry.length > budget ? `${entry.slice(0, Math.max(0, budget))}… [cut]` : entry;
    if (depth > 6 || !entry || typeof entry !== "object") return entry;
    if (Array.isArray(entry)) return entry.map((item) => cut(item, budget, depth + 1));
    return Object.fromEntries(
      Object.entries(entry).map(([key, item]) => [key, cut(item, budget, depth + 1)]),
    );
  };
  let budget = Math.max(200, Math.floor(limit / 2));
  for (let i = 0; i < 6; i += 1) {
    const next = cut(value, budget);
    if (JSON.stringify(next).length <= limit) return { value: next, truncated: true };
    budget = Math.floor(budget / 2);
  }
  return { value: { preview: text.slice(0, limit), cut: true }, truncated: true };
}

function withTimeout(promise, ms, label) {
  const limit = Number(ms) || 0;
  if (!limit) return promise;
  let timer;
  return Promise.race([
    promise,
    new Promise((resolve) => {
      timer = setTimeout(
        () =>
          resolve({
            ok: false,
            timedOut: true,
            error: `${label} took longer than ${Math.round(limit / 1000)} s and was stopped waiting.`,
          }),
        limit,
      );
      if (timer.unref) timer.unref();
    }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * Runs one toolkit action. `ctx.allowDisabled` runs an action that is switched off (the Tools
 * page Test; main allows it only for its own window), `ctx.kernel(name, args)` runs a
 * kernel-backed action (main passes its authorized kernel call; without it such an action
 * returns `needsKernel`), and `ctx.onRun(entry)` hears how every call ended. The approval gate
 * is the caller's: main runs it before this.
 */
async function invoke(rootOrRoots, id, input = {}, ctx = {}) {
  const started = Date.now();
  const roots = normalizeRoots(rootOrRoots);
  const finish = (result, resolution) => {
    const out = {
      ...(resolution?.usedLedger ? markLedger(result) : result),
      id: resolution?.toolkitId || id,
      ...(resolution
        ? {
            toolkitId: resolution.toolkitId,
            action: resolution.actionName,
            risk: resolution.effectiveRisk,
            sensitive: resolution.sensitive,
            // The output is for the owner's eyes only: never a model, the voice, or a log.
            ...(resolution.private ? { private: true } : {}),
            ...(resolution.network ? { network: true } : {}),
            ...(resolution.via ? { via: resolution.via } : {}),
          }
        : {}),
      ms: result.ms ?? Date.now() - started,
    };
    const maxChars = resolution && resolution.limits ? resolution.limits.maxOutputChars : 0;
    if (maxChars && out.ok && out.value !== undefined) {
      const capped = capOutput(out.value, maxChars);
      out.value = capped.value;
      if (capped.truncated) out.truncated = true;
    }
    if (typeof ctx.onRun === "function") {
      try {
        ctx.onRun({
          at: started,
          id: out.id,
          action: out.action ?? null,
          risk: out.risk ?? null,
          decision: ctx.decision ?? null,
          ok: Boolean(out.ok),
          ms: out.ms,
          error: out.ok ? null : out.error,
          ...(out.ok ? {} : { failure: failureClass(out) }),
          sensitive: Boolean(out.sensitive),
          private: Boolean(out.private),
          via: out.via ?? null,
        });
      } catch {
        /* a listener never breaks a run */
      }
    }
    return out;
  };
  const resolution = resolveAction(roots, id, input);
  if (!resolution.ok)
    return finish(
      {
        ok: false,
        error: resolution.error,
        ...(resolution.actions ? { actions: resolution.actions } : {}),
      },
      null,
    );
  if (resolution.blocked)
    return finish(
      {
        ok: false,
        error: resolution.blocked,
        ...(resolution.changed ? { changed: true } : {}),
        ...(resolution.draft ? { draft: true } : {}),
      },
      resolution,
    );
  if (!resolution.enabled && !ctx.allowDisabled)
    return finish(
      { ok: false, error: "This tool action is disabled. Turn it on in Tools.", disabled: true },
      resolution,
    );
  const workspace = roots.workspaceRoot || roots.appRoot;
  const prepared = prepareArgs(resolution, workspace);
  if (!prepared.ok)
    return finish({ ok: false, error: `Bad input: ${prepared.error}`, invalid: true }, resolution);
  const { item, actionName } = resolution;
  const runCtx = { action: actionName, toolkitId: item.id };
  // An action that reaches the internet answers honestly when this PC is offline (main says so through ctx.online).
  if (resolution.network && !resolution.kernelTool && typeof ctx.online === "function") {
    let online = true;
    try {
      online = ctx.online() !== false;
    } catch {
      online = true;
    }
    if (!online)
      return finish(
        {
          ok: false,
          offline: true,
          error: `This PC is offline, so ${item.name} cannot reach the internet. Try again when you are back online.`,
        },
        resolution,
      );
  }
  if (item.origin !== "workspace") {
    // Shipped code only: the runtime helpers, the workspace and granted folders, and the narrowed services.
    const services = buildServices(ctx.services, resolution, Number(ctx.depth) || 0);
    runCtx.root = workspace;
    runCtx.runtime = require("./toolkit-runtime.cjs");
    runCtx.folders = (services && services.folders) || {
      workspace,
      read: [],
      write: [],
      readOnly: [],
    };
    if (services) runCtx.services = services;
  }
  const timeoutMs = resolution.limits ? resolution.limits.timeoutMs : 0;
  try {
    if (resolution.kernelTool) {
      if (typeof ctx.kernel !== "function")
        return finish(
          {
            ok: false,
            needsKernel: true,
            kernelTool: resolution.kernelTool,
            error: "This action runs in FRIDAY's kernel, which is not connected.",
          },
          resolution,
        );
      let kernelArgs = prepared.clean;
      if (item.origin !== "workspace") {
        const mod = loadShipped(item);
        const map = mod && mod.kernelArgs && mod.kernelArgs[actionName];
        if (typeof map === "function")
          kernelArgs = (await map({ ...prepared.clean, root: workspace })) || {};
      }
      const answer = await ctx.kernel(resolution.kernelTool, kernelArgs);
      return finish({ ...fromKernel(answer), kernelTool: resolution.kernelTool }, resolution);
    }
    if (item.origin === "workspace") {
      // The one door a sandboxed tool has: main's secret fetch, behind the broker, for a key the owner granted.
      const fetchWithSecret = ctx.services?.secrets?.fetch;
      const custom = await invokeCustom(
        item,
        prepared.args,
        workspace,
        runCtx,
        timeoutMs,
        fetchWithSecret,
      );
      return finish(custom, resolution);
    }
    return finish(
      await withTimeout(invokeShipped(item, prepared.args, runCtx), timeoutMs, item.name),
      resolution,
    );
  } catch (error) {
    return finish({ ok: false, error: String(error.message || error) }, resolution);
  }
}

module.exports = {
  list,
  find,
  invoke,
  resolveAction,
  validateArgs,
  prepareArgs,
  recordRun,
  runs,
  clearRuns,
  usage,
  reliability,
  resetReliability,
  failureClass,
  sanitizeToolSettings,
  sanitizeToolkitSettings,
  toolkitElectronTarget,
  NOTICES_PER_MINUTE,
  mapToolkitElectronRequires,
  TOOLKIT_SETTINGS,
  buildServices,
  DESK_READS,
  DESK_WRITES,
  capOutput,
  KERNEL_METHODS,
  MAX_NESTING,
  kernelToolStates,
  verifyCandidate,
  environmentAnswer,
  firstRunPending,
  write,
  enrichInput,
  entryFile,
};
