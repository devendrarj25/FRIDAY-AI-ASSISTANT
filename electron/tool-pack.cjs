// FRIDAY · tool-pack healer and tools-only collector.
//
// The Tools page accepts only tool-shaped content (tool.json, index.cjs,
// or JSON with tree/kind "tools"). Incomplete packs are healed into the same
// shipped-tool runtime shape (tool.json + index.cjs run()). Non-tool trees
// are refused here so they stay on their own pages. This module does not
// write the workspace — installPack() in capabilities.cjs remains the single
// writer. Git clone reuses skill-pack.stageGitClone (one clone helper).
const fs = require("fs");
const path = require("path");
const skillPack = require("./skill-pack.cjs");
const packShape = require("./pack-shape.cjs");

const KIND_FILES = {
  "plugin.json": "plugins",
  "module.json": "modules",
  "agent.json": "agents",
  "tool.json": "tools",
  "workflow.json": "workflows",
  "skill.json": "skills",
};

const IGNORED = new Set([
  "node_modules",
  ".git",
  ".venv",
  "__pycache__",
  ".cache",
  "__MACOSX",
  "dist",
  "release",
]);

const STUB_RUN = `// FRIDAY · healed tool stub
// Written because the imported pack had no loadable run(). Replace this with
// real tool logic; the sandbox still has to pass before the tool is enabled.
async function run(input = {}) {
  return {
    ok: true,
    healed: true,
    input,
    note: "Healed stub — FRIDAY installed a loadable run() so you can test and replace it.",
  };
}
module.exports = { run };
`;

const slugify = (value) =>
  String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");

function canonicalTree(value) {
  const key = String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, "-");
  if (!key) return null;
  if (
    key === "skills" ||
    key === "plugins" ||
    key === "tools" ||
    key === "agents" ||
    key === "modules" ||
    key === "workflows" ||
    key === "models"
  )
    return key;
  return null;
}

function declaredTree(pack) {
  const p = pack || {};
  const aliases = {
    skill: "skills",
    plugin: "plugins",
    tool: "tools",
    agent: "agents",
    module: "modules",
    workflow: "workflows",
    model: "models",
  };
  const raw = String(p.tree || p.kind || p.type || p.manifestName || "")
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, "-");
  if (!raw) return null;
  if (canonicalTree(raw)) return canonicalTree(raw);
  return aliases[raw] || null;
}

function hasRun(code) {
  const src = String(code || "");
  return (
    /function\s+run\s*\(|const\s+run\s*=|exports\.run\s*=|export\s+\{[^}]*\brun\b/.test(src) ||
    /module\.exports\s*=\s*\{[^}]*\brun\b/.test(src)
  );
}

function looksLikeTool(pack) {
  if (!pack || typeof pack !== "object" || Array.isArray(pack)) return false;
  if (packShape.crossSectionMismatch(pack, "tools")) return false;
  const tree = declaredTree(pack);
  if (tree && tree !== "tools") return false;
  if (tree === "tools") return true;
  if (packShape.isToolkit(pack)) return true;
  if (String(pack.manifestName || "").toLowerCase() === "tool") return true;
  if (String(pack.manifestName || "").toLowerCase() === "skill") return false;
  const id = slugify(pack.id || pack.slug || pack.name);
  if (!id) return false;
  if (pack.entry === "index.cjs" || pack.entry === "index.js") return true;
  const category = String(pack.category || pack.segment || "").toLowerCase();
  if (TOOL_SEGMENTS.has(category)) return true;
  if (Array.isArray(pack.inputs) && (pack.approvalPrompt || pack.permissions || pack.risk))
    return true;
  // looksLikeSkill treats any pack with `code` or `inputs` as a skill. On this
  // page, CJS run() / module.exports is the shipped-tool shape — keep it.
  const src = String(pack.code || "");
  if (hasRun(src) && /module\.exports|exports\.run/.test(src)) return true;
  if (hasRun(src) && !/export\s+(async\s+)?function\s+run|export\s+\{[^}]*\brun\b/.test(src))
    return true;
  return false;
}

function toCjs(code) {
  let src = String(code || "").trim();
  if (!src) return src;
  src = src.replace(/export\s+default\s+run\s*;?/g, "");
  src = src.replace(/export\s*\{[^}]*\brun\b[^}]*\}\s*;?/g, "");
  src = src.replace(/export\s+async\s+function\s+run/g, "async function run");
  src = src.replace(/export\s+function\s+run/g, "function run");
  return src.trim();
}

function wrapRun(code) {
  const original = String(code || "").trim();
  if (!hasRun(original)) return { code: STUB_RUN, healed: true, reason: "missing run()" };
  let src = toCjs(original);
  const converted = src !== original;
  if (!/module\.exports|exports\.run/.test(src)) {
    src = `${src}\nmodule.exports = { run };\n`;
    return {
      code: src,
      healed: true,
      reason: converted ? "converted ESM run() to CJS" : "added CJS export for run()",
    };
  }
  if (converted) return { code: src, healed: true, reason: "converted ESM run() to CJS" };
  return { code: src, healed: false, reason: null };
}

const TOOL_SEGMENTS = new Set([
  "system",
  "filesystem",
  "applications",
  "browser",
  "network",
  "automation",
  "developer",
  "devices",
  "data",
  "documents",
  "text",
  "media",
  "time",
  "math",
  "knowledge",
  "productivity",
  "custom",
]);

/* ------------------------------------------------------------------ risk */

const RISK_RANK = { safe: 0, write: 1, exec: 2 };
const higher = (a, b) => ((RISK_RANK[a] ?? 2) >= (RISK_RANK[b] ?? 2) ? a : b);
const tier = (value) =>
  value == null || value === "" ? "safe" : RISK_RANK[value] !== undefined ? value : "exec";

// What code does, read from its source. Running other programs, opening sockets, loading native
// code or evaluating strings is exec; changing files is write. A match only ever raises a tier.
const EXEC_PATTERNS = [
  /\bchild_process\b/,
  /\b(?:spawn|execFile|fork)(?:Sync)?\s*\(/,
  /\bexec(?:Sync)\s*\(/,
  // A bare exec() call (not a RegExp's `.exec(`).
  /(?<![.\w$])exec(?:Sync)?\s*\(/,
  /\brequire\s*\(\s*["'](?:node:)?(?:net|dgram|tls|worker_threads|vm|cluster|inspector)["']\s*\)/,
  /\bfrom\s+["'](?:node:)?(?:net|dgram|tls|worker_threads|vm|cluster|inspector)["']/,
  /\bnet\.(?:connect|createConnection|createServer|Socket)\b/,
  /\bdgram\b/,
  /\bworker_threads\b/,
  /\bprocess\.(?:dlopen|binding|kill)\b/,
  /\bvm\.(?:runIn\w*|Script|compileFunction|createContext)\b/,
  /\beval\s*\(/,
  /\bnew\s+Function\s*\(/,
  // A module name built at run time hides what is loaded.
  /\brequire\s*\(\s*(?!["'`]\s*[\w@:./-]+\s*["'`]\s*\))/,
  /\bimport\s*\(\s*(?!["'`]\s*[\w@:./-]+\s*["'`]\s*\))/,
];
const WRITE_PATTERNS = [
  /\bfs(?:\.promises)?\.(?:write\w*|appendFile\w*|unlink\w*|rm\w*|rename\w*|mkdir\w*|copyFile\w*|cp\w*|symlink\w*|chmod\w*|chown\w*|truncate\w*|createWriteStream|utimes\w*)\b/,
  /\b(?:writeFile|writeFileSync|appendFile|appendFileSync|unlink|unlinkSync|rmSync|rmdir|rmdirSync|rename|renameSync|mkdir|mkdirSync|copyFile|copyFileSync|createWriteStream)\s*\(/,
  /\b(?:symlink|truncate)(?:Sync)?\s*\(/,
];
const EXEC_PERMISSIONS = /^(?:exec|shell|process|spawn|system\.exec|native)$/i;
const WRITE_PERMISSIONS = /^(?:write|fs\.write|filesystem\.write|files\.write|delete)$/i;

/**
 * The tier the code and permissions of a pack call for: exec, write or safe. A pack's own
 * claim is never trusted below this; callers take max(declared, derived).
 */
function deriveRisk(code, permissions) {
  const src = String(code || "");
  const perms = Array.isArray(permissions) ? permissions.map(String) : [];
  if (perms.some((p) => EXEC_PERMISSIONS.test(p)) || EXEC_PATTERNS.some((re) => re.test(src)))
    return "exec";
  if (perms.some((p) => WRITE_PERMISSIONS.test(p)) || WRITE_PATTERNS.some((re) => re.test(src)))
    return "write";
  return "safe";
}

/* ---------------------------------------------------------- param schemas */

const SCHEMA_KEYWORDS = new Set([
  "type",
  "enum",
  "minimum",
  "maximum",
  "maxLength",
  "items",
  "properties",
  "required",
  "default",
  "description",
  "additionalProperties",
]);
const SCHEMA_TYPES = new Set(["string", "number", "integer", "boolean", "object", "array", "null"]);
// The runtime adds these itself, and a toolkit dispatches on `action`: no parameter may use them.
const RUNTIME_KEYS = new Set(["root", "probe", "previous", "prompt", "action"]);
const ACTION_NAME = /^[a-z][a-z0-9_]{0,47}$/;

function schemaProblem(schema, where, depth = 0) {
  if (!schema || typeof schema !== "object" || Array.isArray(schema))
    return `${where} is not a schema object`;
  if (depth > 6) return `${where} is nested too deeply`;
  for (const key of Object.keys(schema))
    if (!SCHEMA_KEYWORDS.has(key)) return `${where} uses "${key}", which is not allowed`;
  const types = Array.isArray(schema.type) ? schema.type : schema.type == null ? [] : [schema.type];
  for (const type of types)
    if (!SCHEMA_TYPES.has(type)) return `${where} has unknown type "${type}"`;
  if (schema.enum !== undefined && (!Array.isArray(schema.enum) || !schema.enum.length))
    return `${where}.enum must be a non-empty list`;
  if (schema.properties !== undefined) {
    if (
      !schema.properties ||
      typeof schema.properties !== "object" ||
      Array.isArray(schema.properties)
    )
      return `${where}.properties must be an object`;
    for (const [name, child] of Object.entries(schema.properties)) {
      const problem = schemaProblem(child, `${where}.${name}`, depth + 1);
      if (problem) return problem;
    }
  }
  if (schema.items !== undefined) {
    const problem = schemaProblem(schema.items, `${where}[]`, depth + 1);
    if (problem) return problem;
  }
  return null;
}

/**
 * Why an action's `params` is not a strict parameter schema, or null. Strict means: an object
 * schema, `additionalProperties: false`, every required key listed in `properties`, only the
 * allowed keywords, and none of the keys the runtime adds itself.
 */
function checkParamsSchema(params, name = "params") {
  if (!params || typeof params !== "object" || Array.isArray(params))
    return `${name} must be a JSON schema object`;
  if (params.type !== "object") return `${name}.type must be "object"`;
  if (params.additionalProperties !== false) return `${name}.additionalProperties must be false`;
  const problem = schemaProblem(params, name);
  if (problem) return problem;
  const properties = params.properties || {};
  for (const key of Object.keys(properties))
    if (RUNTIME_KEYS.has(key)) return `${name} may not declare "${key}" (FRIDAY adds it itself)`;
  const required = params.required === undefined ? [] : params.required;
  if (!Array.isArray(required)) return `${name}.required must be a list`;
  for (const key of required)
    if (!Object.prototype.hasOwnProperty.call(properties, key))
      return `${name}.required names "${key}", which is not in properties`;
  return null;
}

/**
 * The actions of an uploaded schema-2 pack, made safe to install: every action off, no kernel
 * tool or mirror, each tier raised to `derived`, a strict schema each, and an approval prompt
 * for anything that may write or run.
 */
function healActions(actions, { derived, name, toolkitPrompt }) {
  const out = {};
  for (const [actionName, raw] of Object.entries(actions || {})) {
    if (!ACTION_NAME.test(actionName))
      return {
        ok: false,
        error: `Action name "${actionName}" must be lower case letters, digits or _.`,
      };
    if (!raw || typeof raw !== "object" || Array.isArray(raw))
      return { ok: false, error: `Action "${actionName}" must be an object.` };
    const params = raw.params ?? { type: "object", properties: {}, additionalProperties: false };
    const problem = checkParamsSchema(params, `${actionName}.params`);
    if (problem) return { ok: false, error: `Action "${actionName}": ${problem}.` };
    const risk = higher(tier(raw.risk), derived);
    const ownPrompt = String(raw.approvalPrompt || "").trim();
    const prompt =
      risk === "safe"
        ? ownPrompt
        : ownPrompt.length > 20 && /Allow/.test(ownPrompt)
          ? ownPrompt
          : toolkitPrompt.length > 20 && /Allow/.test(toolkitPrompt)
            ? toolkitPrompt
            : `FRIDAY wants to use “${name}” to ${actionName.replace(/_/g, " ")}. Allow this?`;
    out[actionName] = {
      summary: String(raw.summary || raw.description || actionName),
      ...(raw.description ? { description: String(raw.description) } : {}),
      risk,
      default: "off",
      ...(raw.sensitive === true ? { sensitive: true } : {}),
      ...(Array.isArray(raw.keywords) ? { keywords: raw.keywords.map(String).slice(0, 24) } : {}),
      params,
      ...(raw.example && typeof raw.example === "object" && !Array.isArray(raw.example)
        ? { example: raw.example }
        : {}),
      ...(prompt ? { approvalPrompt: prompt } : {}),
    };
  }
  if (!Object.keys(out).length) return { ok: false, error: "The pack declares no usable action." };
  return { ok: true, actions: out };
}

/** Helper scripts a custom pack cannot bring: the sandbox runs Node only, and their tier cannot be read from code. */
const SCRIPT_HELPER = /\.(?:py|pyw|ps1|psm1)$/i;

/**
 * Why a custom pack that carries a Python or PowerShell helper is refused, or "". Shipped toolkits run their fixed
 * helper scripts from the app folder; an upload's tier is read from its code (deriveRisk), which a script is not, and
 * the sandbox it runs in runs Node only, so such a pack would be exec at best and cannot be tested before it is on.
 */
function scriptHelper(pack) {
  const names = [
    pack?.entry,
    ...(Array.isArray(pack?.files) ? pack.files.map((file) => file?.path || file?.name) : []),
  ]
    .filter(Boolean)
    .map(String);
  const found = names.find((name) => SCRIPT_HELPER.test(name));
  if (!found) return "";
  return `This tool brings a script (${found.split(/[\\/]/).pop()}). A custom tool runs in FRIDAY's Node sandbox only, so Python and PowerShell helpers cannot be tested or tiered; rewrite it in JavaScript (index.cjs).`;
}

/** Fill shipped-tool fields. Never enables the pack. */
function healToolPack(pack) {
  if (!looksLikeTool(pack)) {
    const tree = declaredTree(pack);
    const label = tree && tree !== "tools" ? tree : "this file";
    return {
      ok: false,
      error: `Tools page only accepts tool packs. ${label} belongs on its own page.`,
    };
  }
  const slug = slugify(pack.id || pack.slug || pack.name);
  if (!slug) return { ok: false, error: "The pack needs an id." };
  const script = scriptHelper(pack);
  if (script) return { ok: false, refused: "script", error: script };
  const wrapped = wrapRun(pack.code);
  const description = String(pack.description || pack.summary || pack.name || slug).trim();
  const categoryRaw = String(pack.category || pack.segment || "custom")
    .trim()
    .toLowerCase();
  const category = TOOL_SEGMENTS.has(categoryRaw) ? categoryRaw : "custom";
  const name = String(pack.name || slug);
  const permissions = Array.isArray(pack.permissions) ? pack.permissions.map(String) : [];
  // The pack's claimed tier is a floor, never a ceiling: the code decides how high it goes.
  const derived = higher(
    deriveRisk(wrapped.code, permissions),
    deriveRisk(String(pack.code || ""), permissions),
  );
  const approvalPrompt = String(
    pack.approvalPrompt || `FRIDAY wants to run the tool “${name}”. Allow this?`,
  ).trim();
  let actions = null;
  if (pack.actions !== undefined) {
    const healedActions = healActions(pack.actions, {
      derived,
      name,
      toolkitPrompt: approvalPrompt,
    });
    if (!healedActions.ok) return healedActions;
    actions = healedActions.actions;
  }
  const declaredRisk = tier(pack.risk);
  const risk = actions
    ? Object.values(actions).reduce((top, action) => higher(top, action.risk), "safe")
    : higher(declaredRisk, derived);
  const healed = {
    tree: "tools",
    segment: category,
    slug,
    id: slug,
    name,
    version: String(pack.version || "1.0.0"),
    description,
    category,
    entry: "index.cjs",
    inputs: Array.isArray(pack.inputs) ? pack.inputs.map(String) : [],
    permissions,
    risk,
    ...(risk !== declaredRisk ? { riskDerived: risk } : {}),
    ...(actions ? { schema: 2, actions: networkActions(actions, permissions) } : {}),
    // A pack that asked for the network shows the "network" chip, and its first run asks once (tools.cjs).
    ...(permissions.includes("network") ? { network: true, firstRunAsk: true } : {}),
    // An upload never reaches the kernel and never claims a legacy id: kernelTool, mirrors and
    // aliases are not copied.
    enabled: false,
    approvalPrompt,
    author: String(pack.author || "imported"),
    code: wrapped.code,
    selfTest: pack.selfTest || { input: {} },
    files: Array.isArray(pack.files) ? pack.files : [],
    keywords: Array.isArray(pack.keywords) ? pack.keywords.map(String).slice(0, 24) : [],
    healed: Boolean(wrapped.healed || !pack.description || !pack.approvalPrompt),
    healedReason: wrapped.reason,
  };
  return { ok: true, pack: healed };
}

/** Every action of a pack that asked for the network is marked so (the Tools page's "network" chip). */
function networkActions(actions, permissions) {
  if (!permissions.includes("network")) return actions;
  const out = {};
  for (const [name, action] of Object.entries(actions)) out[name] = { ...action, network: true };
  return out;
}

function flattenPayload(payload) {
  return skillPack.flattenPayload(payload);
}

function prepareToolsOnly(payload, extra = {}) {
  const items = flattenPayload(payload);
  const nonToolKinds = new Set(extra.nonToolKinds || extra.nonSkillKinds || []);
  const packs = [];
  const refused = [];
  let skipped = 0;
  for (const item of items) {
    const mismatch = packShape.crossSectionMismatch(item, "tools");
    if (mismatch) {
      skipped += 1;
      nonToolKinds.add(mismatch.tree);
      continue;
    }
    if (!looksLikeTool(item)) {
      skipped += 1;
      const tree = declaredTree(item) || packShape.detectPackShape(item).tree;
      if (tree) nonToolKinds.add(tree);
      continue;
    }
    const healed = healToolPack(item);
    if (!healed.ok) {
      skipped += 1;
      if (healed.refused) refused.push(healed.error);
      continue;
    }
    packs.push(healed.pack);
  }
  if (!packs.length && refused.length) return { ok: false, error: refused[0], skipped };
  if (!packs.length) {
    const mismatch = packShape.kindListMismatch(nonToolKinds, "tools");
    if (mismatch) {
      return { ok: false, error: packShape.refuseError("tools", mismatch), skipped };
    }
    const named = [...nonToolKinds].filter((k) => k !== "tools");
    const other = named.length ? named.join(", ") : extra.otherHint || "non-tool files";
    return {
      ok: false,
      error: `Tools page only accepts tool packs (tool.json / index.cjs, or JSON with tree "tools"). ${other} belong on their own pages.`,
      skipped,
    };
  }
  return {
    ok: true,
    packs,
    skipped,
    healed: packs.filter((p) => p.healed).length,
    ...(refused.length ? { refused } : {}),
  };
}

function walkFiles(dir, base = dir, out = []) {
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (IGNORED.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, base, out);
    else if (entry.isFile())
      out.push({
        name: entry.name,
        full,
        rel: path.relative(base, full).replace(/\\/g, "/"),
      });
  }
  return out;
}

function readText(file, limit = 262_144) {
  try {
    if (!file || !fs.existsSync(file) || fs.statSync(file).size > limit) return "";
    return fs.readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

function readJson(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    return data && typeof data === "object" ? data : null;
  } catch {
    return null;
  }
}

function siblingCode(dir) {
  for (const name of ["index.cjs", "index.js", "tool.cjs", "tool.js"]) {
    const file = path.join(dir, name);
    if (fs.existsSync(file) && fs.statSync(file).isFile()) return readText(file);
  }
  return "";
}

function extraFiles(dir, skipNames) {
  const skip = new Set(skipNames);
  const files = [];
  for (const entry of walkFiles(dir)) {
    if (skip.has(entry.name)) continue;
    if (!/\.(md|txt|json|mjs|js|cjs|py|pyw|ps1|psm1)$/i.test(entry.name)) continue;
    const content = readText(entry.full);
    if (!content) continue;
    files.push({ path: entry.rel || entry.name, content });
  }
  return files;
}

/** Walk a folder (or extracted zip) and return tool packs plus other kinds seen. */
function collectToolPacksFromDir(dir) {
  const packs = [];
  const nonToolKinds = new Set();
  const seen = new Set();
  if (!dir || !fs.existsSync(dir)) return { packs, nonToolKinds: [] };

  const files = walkFiles(dir);
  for (const file of files) {
    const kind = KIND_FILES[file.name.toLowerCase()];
    if (kind && kind !== "tools") nonToolKinds.add(kind);
    if (file.name.toLowerCase() === "manifest.json") {
      const data = readJson(file.full) || {};
      const folder = path.dirname(file.full);
      const shape = packShape.detectPackShape({
        ...data,
        filename: file.name,
        code: data.code || siblingCode(folder) || readText(path.join(folder, "index.cjs")),
      });
      const tree = declaredTree(data) || shape.tree;
      if (tree && tree !== "tools") nonToolKinds.add(tree);
    }
  }

  for (const file of files) {
    if (file.name.toLowerCase() !== "tool.json") continue;
    const data = readJson(file.full) || {};
    const folder = path.dirname(file.full);
    const code = siblingCode(folder);
    const pack = {
      ...data,
      filename: file.name,
      code: data.code || code,
      files: extraFiles(folder, new Set(["tool.json", "index.cjs", "index.js"])),
    };
    const shape = packShape.detectPackShape(pack);
    if (shape.tree && shape.tree !== "tools") {
      nonToolKinds.add(shape.tree);
      continue;
    }
    const slug = slugify(pack.id || pack.slug || pack.name || path.basename(folder));
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);
    packs.push({
      ...pack,
      tree: data.tree || "tools",
      manifestName: "tool",
      id: slug,
      name: pack.name || slug,
    });
  }

  for (const file of files) {
    if (!/^index\.(cjs|js)$/i.test(file.name)) continue;
    const folder = path.dirname(file.full);
    if (fs.existsSync(path.join(folder, "tool.json"))) continue;
    const otherKind = Object.keys(KIND_FILES).some(
      (name) => name !== "tool.json" && fs.existsSync(path.join(folder, name)),
    );
    if (otherKind) continue;
    const slug = slugify(path.basename(folder));
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);
    packs.push({
      tree: "tools",
      id: slug,
      name: slug,
      code: readText(file.full),
      category: "custom",
    });
  }

  for (const file of files) {
    if (!/\.json$/i.test(file.name)) continue;
    if (KIND_FILES[file.name.toLowerCase()] && file.name.toLowerCase() !== "tool.json") continue;
    if (file.name.toLowerCase() === "tool.json") continue;
    const data = readJson(file.full);
    if (!data) continue;
    const folder = path.dirname(file.full);
    const pack = {
      ...data,
      filename: file.name,
      code: data.code || siblingCode(folder),
    };
    const shape = packShape.detectPackShape(pack);
    if (shape.tree && shape.tree !== "tools") {
      nonToolKinds.add(shape.tree);
      continue;
    }
    if (!looksLikeTool(pack)) continue;
    const slug = slugify(data.id || data.slug || data.name || file.name.replace(/\.json$/i, ""));
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);
    packs.push({ ...pack, tree: data.tree || "tools", id: slug, name: data.name || slug });
  }

  return { packs, nonToolKinds: [...nonToolKinds] };
}

function attachSiblingToolCode(packs, files) {
  const list = Array.isArray(packs) ? packs : [];
  const sources = Array.isArray(files) ? files : [];
  for (const file of sources) {
    const code = String(file?.code || "");
    if (!code) continue;
    const filePath = String(file.path || file.name || "").replace(/\\/g, "/");
    const folder = filePath.replace(/\/tool\.json$/i, "").replace(/\/index\.cjs$/i, "");
    const base = folder.split("/").filter(Boolean).pop() || "";
    const matches = [];
    for (const pack of list) {
      if (!pack || typeof pack !== "object" || pack.code) continue;
      if (list.length === 1) {
        matches.push(pack);
        break;
      }
      const slug = slugify(pack.id || pack.slug || pack.name);
      if (!slug) continue;
      if (base === slug || folder === slug || folder.endsWith(`/${slug}`)) matches.push(pack);
    }
    if (matches.length === 1) matches[0].code = code;
  }
  return list;
}

module.exports = {
  deriveRisk,
  checkParamsSchema,
  looksLikeTool,
  healToolPack,
  prepareToolsOnly,
  collectToolPacksFromDir,
  attachSiblingToolCode,
  STUB_RUN,
};
