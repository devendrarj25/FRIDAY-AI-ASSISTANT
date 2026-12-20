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

// Loaded by the first workspace tool that needs the sandbox, not when this file is read.
const sandbox = lazyModule(() => require("./sandbox.cjs"));
const toolPack = lazyModule(() => require("./tool-pack.cjs"));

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
  return capabilities.derived(roots, "tools:runnable", (report) =>
    (report.items || []).filter((item) => item.tree === "tools").map(withRunnable),
  );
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
  for (const name of ["index.cjs", "index.js", "tool.cjs"]) {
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
  return {
    ok: true,
    item,
    toolkitId: item.id,
    actionName,
    action,
    args: { ...preset, ...raw },
    enabled: Boolean(action.enabled),
    effectiveRisk: action.effectiveRisk || capabilities.effectiveRiskOf(action),
    sensitive: Boolean(action.sensitive),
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
      : entry.sensitive
        ? "failed (details withheld)"
        : entry.error == null
          ? null
          : String(entry.error).slice(0, 300),
    ...(entry.via ? { via: String(entry.via) } : {}),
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

/** The newest runs (newest first) of a toolkit, a toolkit action (`id#action`), or all. */
function runs(workspaceRoot, id, limit = 10) {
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
  const max = Math.max(1, Math.min(200, Number(limit) || 10));
  return rows.slice(-max).reverse();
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
      const ownerOff = !action.enabled && action.default !== "off";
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

function harness(code, input, ctx = {}) {
  // Sandbox always writes main.mjs (ESM). Shipped / forged tools are CJS
  // (module.exports = { run }), so the harness writes tool.cjs beside it and
  // require()s that file instead of evaluating CJS inside ESM.
  return `import { createRequire } from "node:module";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const __dir = dirname(fileURLToPath(import.meta.url));
writeFileSync(join(__dir, "tool.cjs"), ${JSON.stringify(String(code || ""))});
const __mod = require("./tool.cjs");
const __fn = typeof __mod?.run === "function" ? __mod.run : typeof __mod === "function" ? __mod : null;
if (!__fn) { console.error("tool does not define run(input)"); process.exit(1); }
const __input = ${JSON.stringify(input ?? {})};
const __ctx = ${JSON.stringify(ctx ?? {})};
const __out = await __fn(__input, __ctx);
writeFileSync("result.json", JSON.stringify({ ok: true, value: __out ?? null }));
console.log("tool finished");
`;
}

async function verifyCandidate(
  root,
  { code, sample = {}, allowNetwork = false, risk, permissions } = {},
) {
  const derivedRisk = capabilities.maxRisk(
    risk == null || risk === "" ? "safe" : String(risk),
    toolPack.deriveRisk(code, permissions),
  );
  const result = await sandbox.runIsolated({
    root,
    code: harness(code, sample),
    language: "node",
    timeoutMs: 30000,
    allowNetwork,
  });
  return {
    ok: Boolean(result.ok && result.result?.ok),
    output: result.output,
    value: result.result?.value ?? null,
    ms: result.ms,
    derivedRisk,
  };
}

function write(workspaceRoot, pack) {
  return capabilities.installPack({ workspaceRoot }, { ...pack, tree: "tools" }, "tools");
}

function loadShipped(item) {
  const file = entryFile(item);
  if (!file) return null;
  return require(file);
}

async function invokeShipped(item, input, ctx) {
  const mod = loadShipped(item);
  if (!mod) return { ok: false, error: "This tool has no index.cjs to run." };
  const fn =
    mod && (typeof mod.run === "function" ? mod.run : typeof mod === "function" ? mod : null);
  if (!fn) return { ok: false, error: "This tool does not export run()." };
  const value = await fn(input || {}, ctx || {});
  if (value && typeof value === "object" && value.ok === false) {
    return { ok: false, error: String(value.error || "tool failed"), value };
  }
  return { ok: true, value };
}

async function invokeCustom(item, input, workspace, ctx) {
  const file = entryFile(item);
  if (!file) return { ok: false, error: "This tool has no index.cjs to run." };
  let code = "";
  try {
    code = fs.readFileSync(file, "utf8");
  } catch (error) {
    return { ok: false, error: String(error.message || error) };
  }
  // Network only for a pack that asks for exactly the "network" permission.
  const allowNetwork = (item.permissions || []).some((p) => String(p) === "network");
  const result = await sandbox.runIsolated({
    root: workspace,
    code: harness(code, input || {}, ctx || {}),
    language: "node",
    timeoutMs: 60000,
    allowNetwork,
  });
  const ok = Boolean(result.ok && result.result?.ok);
  return {
    ok,
    value: ok ? (result.result?.value ?? null) : null,
    error: ok ? undefined : String(result.output || result.error || "tool failed").slice(-1200),
    ms: result.ms,
  };
}

/** The kernel's answer as a tool result. */
function fromKernel(answer) {
  if (!answer || typeof answer !== "object")
    return { ok: false, error: "The kernel gave no answer." };
  if (answer.ok === false)
    return {
      ok: false,
      error: String(answer.error || "kernel tool failed"),
      value: answer,
      ...(answer.denied ? { denied: true } : {}),
    };
  return { ok: true, value: answer };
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
      ...result,
      id: resolution?.toolkitId || id,
      ...(resolution
        ? {
            toolkitId: resolution.toolkitId,
            action: resolution.actionName,
            risk: resolution.effectiveRisk,
            sensitive: resolution.sensitive,
            ...(resolution.via ? { via: resolution.via } : {}),
          }
        : {}),
      ms: result.ms ?? Date.now() - started,
    };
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
          sensitive: Boolean(out.sensitive),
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
      const custom = await invokeCustom(item, prepared.args, workspace, runCtx);
      return finish(custom, resolution);
    }
    return finish(await invokeShipped(item, prepared.args, runCtx), resolution);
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
  kernelToolStates,
  verifyCandidate,
  write,
  harness,
  enrichInput,
  entryFile,
};
