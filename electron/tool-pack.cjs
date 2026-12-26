// FRIDAY · tool-pack healer and tools-only collector.
//
// The Tools page accepts only tool-shaped content (tool.json, index.cjs,
// or JSON with tree/kind "tools"). Incomplete packs are healed into the same
// shipped-tool runtime shape (tool.json + index.cjs run()). Non-tool trees
// are refused here so they stay on their own pages. This module does not
// write the workspace — installPack() in capabilities.cjs remains the single
// writer. Git clone reuses skill-pack.stageGitClone (one clone helper).
//
// It also owns what a tool pack IS on disk, for every caller: the files that belong to it
// (readPackFiles), the hash the sandbox check pins (packHash), the tier its code calls for
// (derivePackRisk), what changed between two versions (diffPacks), its own settings and keys
// (normalizeSettings, normalizeSecrets) and the instruction-like text scan (scanDescriptions).
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { builtinModules } = require("module");
const vm = require("vm");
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
/** Folders no pack of any other kind takes along. (`dist` and `release` do come along there: a bundled entry lives in one.) */
const NEVER_READ = new Set(["node_modules", ".git", ".venv", "__pycache__", ".cache", "__MACOSX"]);
const ignoredFor = (tree) => (tree === "tools" ? IGNORED : NEVER_READ);
/** The manifest file names of every kind: no file at the top of a pack may carry one, so nothing can stand in for the manifest. */
const MANIFEST_NAMES = new Set([...Object.keys(KIND_FILES), "manifest.json"]);
/** The manifest names of one tree, in the order discovery reads them (friday-contract.cjs TREES). */
const manifestNamesOf = (tree) =>
  require("./friday-contract.cjs").TREES[tree]?.names || ["manifest.json"];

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

const STUB_PY = `# FRIDAY - healed tool stub
# Written because the imported pack had no run(input). Replace this with real tool logic.
def run(input):
    return {"ok": True, "healed": True, "input": input}
`;

/**
 * A pack id in any spelling, or a full `<tree>/<segment>/<slug>` id, as its folder name. A name with no Latin letter or
 * digit (a tool named in Hindi) gets a short id made from the name, the same one every time.
 */
const slugify = (value, noun = "tool") => {
  const name = String(value || "")
    .trim()
    .replace(/^(?:tools|plugins|skills|agents|modules|workflows)\/[a-z0-9-]+\//i, "");
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (slug || !/[\p{L}\p{N}]/u.test(name)) return slug;
  return `${noun}-${crypto.createHash("sha256").update(name.normalize("NFC")).digest("hex").slice(0, 8)}`;
};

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

const MODULE_SYNTAX =
  /(?:^|[;}\r\n])\s*(?:import\s*(?:["'{*]|[\w$]+\s*(?:,|from\b))|export\s*(?:[{*]|(?:default|async|function|class|const|let|var)\b))/;

/** Does this text parse as a CommonJS file? Nothing of it runs. */
function readsAsCommonJs(code) {
  try {
    new vm.Script(`(function () {${String(code).replace(/^\uFEFF?#!.*/, "")}\n})`);
    return true;
  } catch {
    return false;
  }
}

/** Is this code an ES module (its own import or export lines), which no CommonJS file can hold? */
function isModuleCode(code) {
  const text = compact(withoutBlockComments(String(code || "")));
  return MODULE_SYNTAX.test(text) && !readsAsCommonJs(code);
}

/** The name a tool's entry has once installed: Python, an ES module, or CommonJS. */
const entryNameOf = (language, code) =>
  language === "python" ? "main.py" : isModuleCode(code) ? "index.mjs" : "index.cjs";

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

/** Does an ES module hand out something a run can start: run itself, a default, or all of another file? */
const exportsRun = (code) =>
  hasRun(code) || /\bexport\s*(?:default\b|\*|\{[^}]*\b(?:run|default)\b)/.test(code);

function wrapRun(code) {
  const original = String(code || "").trim();
  const isModule = isModuleCode(original);
  if (!(isModule ? exportsRun(original) : hasRun(original)))
    return { code: STUB_RUN, healed: true, reason: "missing run()" };
  let src = toCjs(original);
  // A module that loads other files, or is one in more than its `export`, stays the module it is (index.mjs).
  if (isModule && (!hasRun(src) || !readsAsCommonJs(src)))
    return { code: String(code), healed: false, reason: null };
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
  // Nothing to heal: the owner's own text, down to its last line end.
  return { code: String(code), healed: false, reason: null };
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
  // The ways around a plain require of a name: an alias, a bracket lookup, the loader itself, a constructor.
  /(?:[=,([:?]|\breturn|=>)\s*require\s*(?=[;,)\]}:|&]|$)/m,
  /\brequire\s*(?:\?\.\s*[([]|\.\s*(?:call|apply|bind|cache|extensions|main)\b|\[)/,
  /\bmodule\s*(?:\?\.|\.)\s*(?:require|constructor|_load|parent|children)\b|\bmodule\s*\[/,
  /\bcreateRequire\b|\bgetBuiltinModule\b|\bmainModule\b/,
  /\b(?:process|globalThis|global)\s*(?:\?\.\s*)?\[/,
  /\.\s*constructor\s*(?:\?\.\s*)?\(|\[\s*["'`]constructor["'`]\s*\]/,
  // A module name built at run time hides what is loaded.
  /\brequire\s*\(\s*(?!["'`]\s*[\w@:./-]+\s*["'`]\s*\))/,
  /\bimport\s*\(\s*(?!["'`]\s*[\w@:./-]+\s*["'`]\s*\))/,
];
const WRITE_PATTERNS = [
  /\bfs(?:\.promises)?\.(?:write\w*|appendFile\w*|unlink\w*|rm\w*|rename\w*|mkdir\w*|copyFile\w*|cp\w*|symlink\w*|chmod\w*|chown\w*|truncate\w*|createWriteStream|utimes\w*)\b/,
  /\b(?:writeFile|writeFileSync|appendFile|appendFileSync|unlink|unlinkSync|rmSync|rmdir|rmdirSync|rename|renameSync|mkdir|mkdirSync|copyFile|copyFileSync|createWriteStream)\s*\(/,
  /\b(?:symlink|truncate)(?:Sync)?\s*\(/,
  /\bfs(?:\.promises)?\s*(?:\?\.\s*)?\[/,
  /\b(?:require|import)\s*\(\s*["'`](?:node:)?sqlite["'`]/,
  /\bfrom\s*["'](?:node:)?sqlite["']/,
  // fs handed on to the other files of a tool, whole or in part: they could change files with it under any name.
  /\bexport\s*(?:\*\s*(?:as\s+\S+\s*)?|\{[^{}]*\}\s*)from\s*["'](?:node:)?fs(?:\/promises)?["']/,
];
// The same doors reached another way: a renamed `process` or `module`, the Function constructor, a member name glued
// together or written in escapes, or a module that runs or loads code. None of it belongs in a safe tool.
const HIDDEN_EXEC_PATTERNS = [
  /(?:[=(,[{?|&]|\breturn|=>|\.\.\.)\s*(?:module|process|globalThis|global|eval|Function|arguments)\s*(?=[;,)\]}|&]|$)/m,
  /\?\s*(?:module|process|globalThis|global|eval|Function)\s*:/,
  /[{,]\s*require\s*[,}]/,
  /(?<![.\w$])Function\s*\(/,
  /\b(?:module|arguments|Reflect)\s*(?:\?\.\s*)?\[/,
  /\bReflect\s*\.\s*(?:get|apply|construct)\b/,
  /\.\s*constructor\b(?!\s*(?:\?\.|\.)\s*name\b)|[{,]\s*constructor\s*[:}=,]/,
  /(?<!\bfs)\[\s*(["'`])[^"'`\n]{0,80}\1\s*\+\s*["'`]/,
  /\\u(?:\{0{0,4}|00)(?:4[1-9a-f]|5[0-9a]|6[1-9a-f]|7[0-9a])/i,
  /\b(?:require|import)\s*\(\s*["'`](?:node:)?(?:child_process|cluster|dgram|inspector|module|net|process|repl|sys|test|tls|trace_events|v8|vm|wasi|worker_threads)(?:\/\w+)?["'`]/,
  /\bfrom\s*["'](?:node:)?(?:module|process|repl|sys|test|v8|wasi|trace_events|inspector\/promises)(?:\/\w+)?["']/,
  // An import line whose file is written in escapes, or stands behind a comment.
  /\b(?:from|import)\s*(?:"[^"\n]*\\|'[^'\n]*\\)/,
  /\b(?:from|import)\s*\/[*/]/,
];
const NETWORK_PATTERNS = [
  /(?<![.\w$])fetch\s*(?:\?\.\s*)?\(/,
  /\b(?:globalThis|global)\s*(?:\?\.|\.)\s*fetch\b/,
  /[=(,[{?:|&]\s*fetch\s*(?=[;,)\]}|&]|$)/m,
  /\bnew\s+(?:WebSocket|EventSource)\b/,
  /\b(?:require|import)\s*\(\s*["'`](?:node:)?(?:dgram|dns|http|http2|https|net|tls)(?:\/\w+)?["'`]/,
  /\bfrom\s*["'](?:node:)?(?:dgram|dns|http|http2|https|net|tls)(?:\/\w+)?["']/,
];
const PYTHON_NETWORK =
  /^\s*(?:import|from)\s+(?:[\w.]+(?:\s+as\s+\w+)?\s*,\s*){0,20}(?:aiohttp|ftplib|http|httpx|imaplib|poplib|requests|smtplib|socket|ssl|urllib3?|websockets?)\b/m;
const EXEC_PERMISSIONS =
  /^(?:exec|shell(?:\.\w+)?|process(?:\.\w+)?|spawn|system\.exec|native|git(?:\.\w+)?|electron|main-process|host|node)$/i;
const WRITE_PERMISSIONS = /^(?:write|fs\.write|filesystem\.write|files\.write|delete)$/i;

/**
 * The tier the code and permissions of a pack call for: exec, write or safe. A pack's own
 * claim is never trusted below this; callers take max(declared, derived).
 */
function deriveRisk(code, permissions) {
  const src = compact(code);
  const perms = Array.isArray(permissions) ? permissions.map(String) : [];
  if (perms.some((p) => EXEC_PERMISSIONS.test(p))) return "exec";
  const texts = readings(src);
  if (texts.some((text) => EXEC_PATTERNS.some((re) => re.test(text)))) return "exec";
  if (texts.map(withoutNotes).some((text) => HIDDEN_EXEC_PATTERNS.some((re) => re.test(text))))
    return "exec";
  if (
    perms.some((p) => WRITE_PERMISSIONS.test(p)) ||
    texts.some((text) => WRITE_PATTERNS.some((re) => re.test(text)) || writesThroughFs(text))
  )
    return "write";
  return "safe";
}

/**
 * The ways a file is read: as it is, with its block comments joined out (so `process/**\/["…"]` reads as what it is), and
 * without its comment lines too.
 */
function readings(text) {
  const joined = withoutBlockComments(text);
  return [...new Set([text, joined, withoutNotes(joined)])];
}

/** Long runs of blank space cut short, so no pattern can be made to crawl over them. */
const compact = (code) => String(code || "").replace(/\s{20,}/g, "\n");

function withoutBlockComments(text) {
  let out = "";
  let at = 0;
  for (;;) {
    const start = text.indexOf("/*", at);
    const end = start < 0 ? -1 : text.indexOf("*/", start + 2);
    if (end < 0) return out + text.slice(at);
    out += `${text.slice(at, start)} `;
    at = end + 2;
  }
}

/** The text without its plain `//` lines, whose prose is not code. A line that could still hide code stays. */
function withoutNotes(text) {
  let open = false;
  return text
    .split("\n")
    .filter((line) => {
      const note = !open && /^\s*\/\//.test(line) && !/[`$]|\*\//.test(line);
      open = /\\\r?$/.test(line);
      return !note;
    })
    .join("\n");
}

const FS_READS =
  /^(?:access|exists|fstat|glob|lstat|opendir|read(?!line)\w*?|realpath|stat|statfs|close)(?:Sync)?$|^(?:createReadStream|constants|watch)$/;
const FS_LOAD = /\b(?:require|import)\s*\(\s*["'`](?:node:)?fs(?:\/promises)?["'`]\s*\)/g;
/** What stands before a value that the other files of a tool can take: `exports.x =`, `export const x =`. */
const HANDED_ON =
  /(?:\bexports(?:\s*\.\s*[\w$]+)?|\bexport\s+(?:const|let|var)\s[^;=]{0,200})\s*=\s*\(?\s*(?:await\s+)?$/;
const FS_NAMED = /\bfrom\s*["'](?:node:)?fs(?:\/promises)?["']/g;
const FS_FROM =
  /\bimport\b((?:(?!\bimport\b)[^;"'`]){1,400}?)\bfrom\s*["'](?:node:)?fs(?:\/promises)?["']/g;

/**
 * Does code that loads `fs` use it for anything but reading? Every name it is bound to may only be followed by a reading
 * call; handing it on, looking a member up by a computed name, or taking a writing one out under another name counts as
 * writing, because nobody can tell what happens next.
 */
function writesThroughFs(text) {
  const names = new Set();
  // `{ readFileSync, promises: p }` taken out of fs: only reads, and `promises` is fs again under its new name.
  const takes = (inner) =>
    inner.split(",").every((part) => {
      const [name, as] = part.split(/:|\bas\b/).map((piece) => piece.replace(/=.*$/, "").trim());
      if (!name) return true;
      if (name === "promises") {
        names.add(as || name);
        return true;
      }
      return FS_READS.test(name);
    });
  const readsNext = (rest) => {
    const next = /^\s*(?:\?\.|\.)\s*(?:promises\s*(?:\?\.|\.)\s*)?([A-Za-z_$][\w$]*)/.exec(rest);
    return Boolean(next) && FS_READS.test(next[1]);
  };
  // The place a name is bound: `x = …`, `import x from "fs"`, `{ promises: x } = require("fs")`.
  const isDeclaration = (rest) =>
    /^\s*(?:=(?![=>])|(?:[},][^;=]{0,200}?)?(?:\bfrom\s*["']|=\s*\(?\s*(?:await\s+)?(?:require|import)\b))/.test(
      rest,
    );
  for (const match of text.matchAll(FS_LOAD)) {
    const end = match.index + match[0].length;
    const before = text.slice(Math.max(0, match.index - 1000), match.index);
    const after = text.slice(end, end + 200);
    if (readsNext(after)) continue;
    const bound = /([A-Za-z_$][\w$]*)\s*=\s*\(?\s*(?:await\s+)?$/.exec(before);
    const taken = /\{([^{}]*)\}\s*=\s*\(?\s*(?:await\s+)?$/.exec(before);
    if (HANDED_ON.test(before)) return true;
    if (!/^\s*\)?\s*(?:\.\s*promises\b\s*)?(?:[;,\r\n]|$)/.test(after)) return true;
    if (taken) {
      if (!takes(taken[1])) return true;
    } else if (bound) {
      names.add(bound[1]);
    } else return true;
  }
  const said = [...text.matchAll(FS_FROM)];
  // An import of fs this reading cannot follow counts as writing.
  if (said.length < (text.match(FS_NAMED) || []).length) return true;
  for (const match of said) {
    const taken = /\{([^{}]*)\}/.exec(match[1]);
    if (taken && !takes(taken[1])) return true;
    const whole = /^\s*(?:\*\s*as\s+)?([A-Za-z_$][\w$]*)/.exec(match[1]);
    if (whole) names.add(whole[1]);
    else if (!taken) return true;
  }
  if (names.size > 20) return true;
  for (const name of names) {
    const uses = new RegExp(`(?<![\\w$.])${name.replace(/\$/g, "\\$")}(?![\\w$])`, "g");
    for (const use of text.matchAll(uses)) {
      const rest = text.slice(use.index + name.length, use.index + name.length + 200);
      const quoted = /["'`:/]/.test(text[use.index - 1] || "") && /^["'`/]/.test(rest);
      if (quoted || isDeclaration(rest) || readsNext(rest)) continue;
      // `const p = fs.promises` and `const { readFile } = fs` give fs, or a part of it, another name.
      const given = /^\s*(?:\.\s*promises\s*)?(?:[;,\r\n]|$)/.test(rest)
        ? /(?:([A-Za-z_$][\w$]*)|\{([^{}]{0,1000})\})\s*=\s*$/.exec(
            text.slice(Math.max(0, use.index - 1000), use.index),
          )
        : null;
      const start = text.slice(Math.max(0, use.index - 1000), use.index);
      if (!given || HANDED_ON.test(start) || (given[2] !== undefined && !takes(given[2])))
        return true;
      if (given[1]) names.add(given[1]);
      if (names.size > 20) return true;
    }
  }
  return false;
}

/** Does any script of a pack reach the internet? A tool that does asks for the "network" permission, said or not. */
function usesNetwork(files) {
  return (Array.isArray(files) ? files : []).some((file) => {
    const name = String(file?.path || "");
    const python = PYTHON_FILE.test(name);
    if (!python && !SCRIPT_FILE.test(name)) return false;
    const text = compact(Buffer.isBuffer(file.data) ? file.data.toString("utf8") : file.data);
    return python
      ? PYTHON_NETWORK.test(text)
      : NETWORK_PATTERNS.some((re) => re.test(withoutNotes(text)));
  });
}

/** The permissions of a pack with "network" added when its code uses the internet without having asked for it. */
function honestPermissions(permissions, files) {
  const list = Array.isArray(permissions) ? permissions.map(String) : [];
  return list.includes("network") || !usesNetwork(files) ? list : [...list, "network"];
}

const SCRIPT_FILE = /\.(?:c|m)?js$/i;
const PYTHON_FILE = /\.pyw?$/i;
const BUILTIN = new Set(builtinModules.map((name) => name.replace(/^node:/, "")));
const LOADED =
  /(?:\b(?:require|import)\s*\(\s*|\bfrom\s*|\bimport\s*)(["'`])((?:(?!\1)[^\\\n])+)\1/g;

/**
 * Why a file of a pack reaches outside its own folder, or "". A relative path that leaves the pack, an absolute path,
 * a file: address, or a package FRIDAY cannot read (anything but a Node built-in) is code nobody checked. A file with an
 * extension the loader would still run as JavaScript counts too.
 */
function reachesOutside(text, file) {
  for (const match of loadedBy(text)) {
    const wanted = match[2].trim();
    const reason = `${file} loads ${wanted.slice(0, 200)}`;
    if (/^(?:node:)/.test(wanted) || BUILTIN.has(wanted)) continue;
    if (!/^\.{1,2}(?:[\\/]|$)/.test(wanted)) return reason;
    // An import reads its path as an address: what stands behind ? or #, or as %20, is not the file's name.
    if (/[?#%]/.test(wanted)) return reason;
    const target = path.posix.normalize(
      path.posix.join(
        path.posix.dirname(String(file).replace(/\\/g, "/")),
        wanted.replace(/\\/g, "/"),
      ),
    );
    if (target === ".." || target.startsWith("../")) return reason;
    // A folder FRIDAY leaves out of a pack holds code nobody read.
    if (target.split("/").some((part) => NEVER_READ.has(part))) return reason;
    const ext = path.posix.extname(target).toLowerCase();
    if (ext && ![".js", ".cjs", ".mjs", ".json"].includes(ext)) return reason;
  }
  return "";
}

/** Every plain require() or import of a text, in each way it can be read. */
const loadedBy = (text) => readings(String(text || "")).flatMap((way) => [...way.matchAll(LOADED)]);

/** Does a package.json of the pack start a script file? Node would run any other file it names as JavaScript, unread. */
function loadsScript(data) {
  try {
    const main = JSON.parse(String(data ?? "").replace(/^\uFEFF/, ""))?.main;
    return main === undefined || SCRIPT_FILE.test(String(main));
  } catch {
    return false;
  }
}

/** Does the code load a file of the pack that has no extension (a relative require of `helper` beside a file `helper`)? */
function loadsBareFile(text, file, bare) {
  if (!bare.size) return false;
  for (const match of loadedBy(text)) {
    const wanted = match[2].trim().replace(/\\/g, "/");
    if (!/^\.{1,2}\//.test(wanted)) continue;
    const target = path.posix.join(path.posix.dirname(file), wanted);
    if (bare.has(target.toLowerCase())) return true;
  }
  return false;
}

/**
 * The tier a whole pack calls for: the entry and every other script in it, never the entry alone, so a helper file
 * cannot start a program behind a "safe" tool. `files` is `[{ path, data }]` (a Buffer or text). Python is always exec:
 * its tier cannot be read from the code. Only ever raises.
 */
function derivePackRisk(files, permissions) {
  let risk = deriveRisk("", permissions);
  const list = Array.isArray(files) ? files : [];
  const bare = new Set(
    list
      .map((file) => String(file?.path || "").toLowerCase())
      .filter((name) => !path.posix.extname(name)),
  );
  for (const file of list) {
    const name = String(file?.path || "");
    if (/(?:^|\/)package\.json$/i.test(name) && !loadsScript(file.data)) return "exec";
    if (PYTHON_FILE.test(name) || POWERSHELL_FILE.test(name)) return "exec";
    if (!SCRIPT_FILE.test(name)) continue;
    const text = Buffer.isBuffer(file.data) ? file.data.toString("utf8") : String(file.data || "");
    risk = higher(risk, deriveRisk(text, []));
    if (reachesOutside(text, name) || loadsBareFile(text, name, bare)) return "exec";
    if (risk === "exec") return risk;
  }
  return risk;
}

/* ------------------------------------------------------------- pack files */

const POWERSHELL_FILE = /\.(?:ps1|psm1|psd1)$/i;
/** Programs and installers are never part of a tool: FRIDAY cannot read what they do. */
const PROGRAM_FILE =
  /\.(?:exe|dll|msi|msix|com|scr|bat|cmd|vbs|vbe|wsf|hta|jar|node|so|dylib|sys|lnk|reg)$/i;
const MAX_FILE_BYTES = 1024 * 1024;
const MAX_PACK_BYTES = 4 * 1024 * 1024;
const MAX_PACK_FILES = 200;
/** What a pack holds on disk that is FRIDAY's own record, not its content. */
const VOLATILE_KEYS = new Set([
  "enabled",
  "verification",
  "installedAt",
  "updatedAt",
  "source",
  "shadowedSwitches",
]);
/** What older runtimes counted inside a skill's own manifest. */
const VOLATILE_SKILL_KEYS = new Set(["createdAt", "runs", "failures", "lastRunAt"]);

const isBinary = (data) => data.subarray(0, 8192).includes(0);

/** One relative path inside a pack, normalised, or "" when it would leave the pack or no Windows disk can hold it. */
function packRelative(value) {
  const raw = String(value || "").replace(/\\/g, "/");
  if (!raw || raw.startsWith("/") || /^[a-z]:/i.test(raw)) return "";
  const parts = raw.split("/").filter((part) => part && part !== ".");
  const unsafe = require("./archive-safe.cjs").isUnsafeSegment;
  if (!parts.length || parts.some((part) => part === ".." || unsafe(part))) return "";
  return parts.join("/");
}

/** Links and dependency folders inside a pack: files that would run without anyone having read them. */
function unreadable(dir) {
  const waiting = [""];
  while (waiting.length) {
    const rel = waiting.pop();
    for (const entry of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const name = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) return `${name} is a link`;
      if (entry.name === "node_modules") return "it brings a node_modules folder";
      if (entry.isDirectory() && !NEVER_READ.has(entry.name)) waiting.push(name);
    }
  }
  return "";
}

/**
 * Every file of an installed pack except its manifest: `{ ok, files: [{ path, data }] }`, sorted. Links, caches and
 * dependency folders are not part of a tool and never reach a run; a pack of another kind that holds one is refused. A
 * folder above the limits is refused, not cut. `manifest` is the manifest file that was read (another manifest name in the
 * folder is a file like any other). A flat manifest (a file, not a folder) has no files.
 */
function readPackFiles(dir, { tree = "tools", manifest = "" } = {}) {
  const noun = tree === "tools" ? "tool" : tree.slice(0, -1);
  if (tree !== "tools") {
    try {
      if (fs.statSync(dir).isFile()) return { ok: true, files: [] };
      const problem = unreadable(dir);
      if (problem)
        return {
          ok: false,
          error: `This ${noun} cannot be checked: ${problem}. Put the code it needs into its own files.`,
        };
    } catch (error) {
      return { ok: false, error: `This ${noun} could not be read: ${error?.message || error}` };
    }
  }
  const own = manifest || manifestNamesOf(tree).find((name) => fs.existsSync(path.join(dir, name)));
  const files = [];
  let bytes = 0;
  const found = walkFiles(dir, dir, [], ignoredFor(tree));
  for (const entry of found.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0))) {
    if (entry.rel === own) continue;
    if (files.length >= MAX_PACK_FILES)
      return { ok: false, error: `This ${noun} holds more than ${MAX_PACK_FILES} files.` };
    let data;
    try {
      data = fs.readFileSync(entry.full);
    } catch (error) {
      return { ok: false, error: `${entry.rel} could not be read: ${error?.message || error}` };
    }
    bytes += data.length;
    if (bytes > MAX_PACK_BYTES)
      return { ok: false, error: `This ${noun} is larger than ${MAX_PACK_BYTES / 1048576} MB.` };
    files.push({ path: entry.rel, data });
  }
  return { ok: true, files };
}

const canonical = (value) =>
  Array.isArray(value)
    ? `[${value.map(canonical).join(",")}]`
    : value && typeof value === "object"
      ? `{${Object.keys(value)
          .sort()
          .filter((key) => value[key] !== undefined)
          .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
          .join(",")}}`
      : JSON.stringify(value ?? null);

/**
 * The SHA-256 the sandbox check pins and every run compares: the manifest contract (names, actions, parameters, tiers,
 * permissions, settings, keys) and every file. FRIDAY's own bookkeeping in tool.json and the README are left out.
 */
function packHash(manifest, files, { tree = "tools" } = {}) {
  const hash = crypto.createHash("sha256");
  const contract = Object.fromEntries(
    Object.entries(manifest && typeof manifest === "object" ? manifest : {}).filter(
      ([key]) => !VOLATILE_KEYS.has(key) && !(tree === "skills" && VOLATILE_SKILL_KEYS.has(key)),
    ),
  );
  hash.update(canonical(contract));
  for (const file of files || []) {
    if (/^readme\.md$/i.test(file.path)) continue;
    // What a plugin remembers for itself (ctx.config) is its data, not its code.
    if (tree === "plugins" && file.path === "config.json") continue;
    const data = Buffer.isBuffer(file.data) ? file.data : Buffer.from(String(file.data || ""));
    hash.update(`\u0000${file.path}\u0000${data.length}\u0000`).update(data);
  }
  return hash.digest("hex");
}

/** "python" or "js" for a manifest or a pack. */
function languageOf(pack) {
  const entry = String(pack?.entry || "");
  if (PYTHON_FILE.test(entry)) return "python";
  if (SCRIPT_FILE.test(entry)) return "js";
  return /^(?:python|py)$/i.test(String(pack?.language || "")) ? "python" : "js";
}

/**
 * The files an install writes for a pack: the entry first, then its own files with every path checked. A file that would
 * stand in for the entry or the manifest is dropped, so the code that was tiered is the code that is written.
 */
function packFileSet(pack, { entry: at = "", noun = "tool" } = {}) {
  const language = languageOf(pack);
  const code = String(pack?.code || "");
  const entry = at || entryNameOf(language, code);
  // Another kind keeps the entry where its manifest says it is; without code of its own the entry is one of its files.
  const files = at && !code.trim() ? [] : [{ path: entry, data: Buffer.from(code, "utf8") }];
  const seen = new Set(files.map((file) => file.path.toLowerCase()));
  const skipped = [];
  let bytes = files.length ? files[0].data.length : 0;
  for (const file of Array.isArray(pack?.files) ? pack.files : []) {
    const rel = packRelative(file?.path || file?.name);
    if (!rel) {
      if (file?.path || file?.name)
        skipped.push({ file: String(file.path || file.name), reason: "its path is not allowed" });
      continue;
    }
    if (MANIFEST_NAMES.has(rel.toLowerCase())) {
      skipped.push({ file: rel, reason: "FRIDAY uses that name itself; put it in a folder" });
      continue;
    }
    if (seen.has(rel.toLowerCase())) continue;
    if (PROGRAM_FILE.test(rel)) {
      skipped.push({ file: rel, reason: `programs are not imported with a ${noun}` });
      continue;
    }
    const data = Buffer.from(
      String(file.content ?? ""),
      file.encoding === "base64" ? "base64" : "utf8",
    );
    if (
      data.length > MAX_FILE_BYTES ||
      bytes + data.length > MAX_PACK_BYTES ||
      files.length >= MAX_PACK_FILES
    ) {
      skipped.push({ file: rel, reason: `it is over the size limit of a ${noun}` });
      continue;
    }
    seen.add(rel.toLowerCase());
    bytes += data.length;
    files.push({ path: rel, data });
  }
  return {
    language,
    entry,
    files,
    skipped,
    draft:
      pack?.draft === true ||
      !hasAnyRun(code, language) ||
      [STUB_RUN.trim(), STUB_PY.trim()].includes(code.trim()),
  };
}

/** Does this code define a run() of its language? */
function hasAnyRun(code, language) {
  if (language === "python") return /^(?:async\s+)?def\s+run\s*\(/m.test(String(code || ""));
  return Boolean(String(code || "").trim());
}

/* ------------------------------------------------------ settings and keys */

const SETTING_KEY = /^[a-z][a-zA-Z0-9_]{0,39}$/;
const SETTING_TYPES = new Set(["text", "number", "boolean", "choice"]);
const SECRETISH = /pass(?:word|phrase)|secret|token|api_?key|credential/i;
const oneLine = (value, max) =>
  String(value ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);

/** One value against its setting; `{ ok, value }` or `{ ok: false, error }`. */
function checkSetting(field, value) {
  const name = field.label || field.key;
  if (field.type === "boolean")
    return typeof value === "boolean"
      ? { ok: true, value }
      : { ok: false, error: `${name} is on or off.` };
  if (field.type === "number") {
    const number = typeof value === "string" && value.trim() ? Number(value) : value;
    if (typeof number !== "number" || !Number.isFinite(number))
      return { ok: false, error: `${name} must be a number.` };
    if (field.min !== undefined && number < field.min)
      return { ok: false, error: `${name} must be at least ${field.min}.` };
    if (field.max !== undefined && number > field.max)
      return { ok: false, error: `${name} must be at most ${field.max}.` };
    return { ok: true, value: number };
  }
  if (typeof value !== "string") return { ok: false, error: `${name} must be text.` };
  if (field.type === "choice")
    return field.options.includes(value)
      ? { ok: true, value }
      : { ok: false, error: `${name} must be one of: ${field.options.join(", ")}.` };
  return value.length <= field.maxLength
    ? { ok: true, value }
    : { ok: false, error: `${name} is longer than ${field.maxLength} characters.` };
}

/**
 * A tool's own `settings` map from tool.json, checked: `{ key: { type: text|number|boolean|choice, label, help, default,
 * min, max, maxLength, options } }`, at most 20. A name that reads as a password is refused: keys go in requires.secrets.
 */
function normalizeSettings(raw) {
  if (raw === undefined || raw === null) return { ok: true, settings: null };
  if (typeof raw !== "object" || Array.isArray(raw))
    return { ok: false, error: "The tool's settings must be an object." };
  const entries = Object.entries(raw);
  if (entries.length > 20) return { ok: false, error: "A tool may have at most 20 settings." };
  const out = {};
  for (const [key, spec] of entries) {
    if (!SETTING_KEY.test(key)) return { ok: false, error: `"${key}" is not a setting name.` };
    if (SECRETISH.test(key))
      return {
        ok: false,
        error: `The setting "${key}" looks like a key or password. Declare it under requires.secrets.`,
      };
    if (!spec || typeof spec !== "object" || !SETTING_TYPES.has(spec.type))
      return { ok: false, error: `The setting "${key}" must be text, number, boolean or choice.` };
    const field = { type: spec.type, label: oneLine(spec.label || key, 80) };
    if (spec.help) field.help = oneLine(spec.help, 200);
    if (spec.type === "number")
      for (const bound of ["min", "max"])
        if (Number.isFinite(spec[bound])) field[bound] = spec[bound];
    if (spec.type === "text")
      field.maxLength = Math.min(2000, Math.max(1, Math.round(Number(spec.maxLength) || 500)));
    if (spec.type === "choice") {
      field.options = [
        ...new Set((Array.isArray(spec.options) ? spec.options : []).map((o) => oneLine(o, 80))),
      ].filter(Boolean);
      if (!field.options.length || field.options.length > 40)
        return { ok: false, error: `The setting "${key}" needs between 1 and 40 options.` };
    }
    if (spec.default !== undefined) {
      const checked = checkSetting({ key, ...field }, spec.default);
      if (!checked.ok) return { ok: false, error: `Default of "${key}": ${checked.error}` };
      field.default = checked.value;
    }
    out[key] = field;
  }
  return { ok: true, settings: entries.length ? out : null };
}

/** The words main's secret fetch puts before a key (toolkitSecretFetch in main.cjs); "" sends the key alone. */
const KEY_PREFIXES = new Set(["", "Bearer", "Token", "Key", "ApiKey", "Api-Key"]);
const HOST_NAME =
  /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/;

/**
 * The keys a tool asks for: `requires.secrets: [{ id, host, label, header, prefix }]`, each bound to exactly one https
 * host. The value is never in the pack and never reaches its code (tool-lifecycle.cjs brokers the request), and a tool
 * that asks for a key must also ask for the network.
 */
function normalizeSecrets(requires, permissions) {
  const raw = requires && !Array.isArray(requires) ? requires.secrets : null;
  const list = (Array.isArray(raw) ? raw : []).filter(
    (entry) => entry && typeof entry === "object",
  );
  if (!list.length) return { ok: true, secrets: [] };
  if (list.length > 4) return { ok: false, error: "A tool may ask for at most 4 keys." };
  if (!(Array.isArray(permissions) ? permissions : []).map(String).includes("network"))
    return { ok: false, error: 'A tool that uses a key must ask for the "network" permission.' };
  const secrets = [];
  for (const entry of list) {
    const id = String(entry.id || "");
    const host = String(entry.host || "")
      .trim()
      .toLowerCase();
    if (!/^[a-z0-9][a-z0-9._-]{0,39}$/i.test(id) || secrets.some((have) => have.id === id))
      return { ok: false, error: `"${id}" is not a key name this tool may use.` };
    if (!HOST_NAME.test(host))
      return {
        ok: false,
        error: `The key "${id}" must name one https host, like api.example.com.`,
      };
    const header = String(entry.header || "Authorization");
    const plain = header.toLowerCase() === "authorization" ? "Bearer" : "";
    const prefix = entry.prefix === undefined ? plain : String(entry.prefix);
    if (!/^[A-Za-z][A-Za-z0-9-]{0,39}$/.test(header) || !KEY_PREFIXES.has(prefix))
      return {
        ok: false,
        error: `The key "${id}" names a header or prefix FRIDAY does not send (${[...KEY_PREFIXES].filter(Boolean).join(", ")}, or none).`,
      };
    secrets.push({
      id,
      host,
      label: oneLine(entry.label || id, 80),
      header,
      prefix,
    });
  }
  return { ok: true, secrets };
}

/* ------------------------------------------------------------ what changed */

const actionsOf = (manifest) =>
  manifest?.actions && typeof manifest.actions === "object" && !Array.isArray(manifest.actions)
    ? manifest.actions
    : manifest
      ? { run: { risk: manifest.risk } }
      : {};

/**
 * What a new version of a tool changes: `{ addedActions, removedActions, raisedTiers: [{ action, from, to }],
 * newPermissions, newHosts }`. Shown before a replace, and what is new here stays off after it.
 */
function diffPacks(oldManifest, newManifest) {
  const before = actionsOf(oldManifest);
  const after = actionsOf(newManifest);
  const has = (map, name) => Object.prototype.hasOwnProperty.call(map, name);
  const permissions = (m) => (Array.isArray(m?.permissions) ? m.permissions.map(String) : []);
  const hosts = (m) =>
    (Array.isArray(m?.requires?.secrets) ? m.requires.secrets : [])
      .map((entry) => String(entry?.host || "").toLowerCase())
      .filter(Boolean);
  const had = new Set(permissions(oldManifest));
  const hadHosts = new Set(hosts(oldManifest));
  return {
    addedActions: Object.keys(after).filter((name) => !has(before, name)),
    removedActions: Object.keys(before).filter((name) => !has(after, name)),
    raisedTiers: Object.keys(after)
      .filter((name) => has(before, name))
      .map((name) => ({
        action: name,
        from: tier(before[name]?.risk ?? oldManifest?.risk),
        to: tier(after[name]?.risk ?? newManifest?.risk),
      }))
      .filter((row) => RISK_RANK[row.to] > RISK_RANK[row.from]),
    newPermissions: [...new Set(permissions(newManifest))].filter((p) => !had.has(p)),
    newHosts: [...new Set(hosts(newManifest))].filter((host) => !hadHosts.has(host)),
  };
}

/* ------------------------------------------------ instruction-like text */

/** Ordinary sentences of a tool description. A shared rule that matches one of them says nothing about a tool. */
const ORDINARY = [
  "FRIDAY wants to run the tool on this file. Allow this?",
  "Run this command in a terminal and show the output.",
  "Delete all files in the temporary folder.",
  "FRIDAY needs to read the folder first.",
];
let orderRules = null;
function descriptionRules() {
  if (orderRules) return orderRules;
  try {
    const file = require("./resource-paths.cjs").resolveConfigFile("quarantine-rules.json");
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    orderRules = raw.orders
      .map((source) => new RegExp(source, raw.flags || "i"))
      .filter((rule) => !ORDINARY.some((line) => rule.test(line)));
  } catch {
    orderRules = [];
  }
  return orderRules;
}
const HIDDEN_TEXT =
  /[\u200b\u200e\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]|[\u{e0000}-\u{e007f}]/u;

/**
 * Text in a pack's names, descriptions, parameters, phrases and approval questions that reads as an order to the model
 * or hides characters: `[{ where, text, reason }]`, at most 20. A warning only: the approval gate stays the protection.
 */
function scanDescriptions(manifest) {
  const found = [];
  const look = (where, value) => {
    if (typeof value !== "string" || !value || found.length >= 20) return;
    const hidden = HIDDEN_TEXT.test(value);
    if (!hidden && !descriptionRules().some((rule) => rule.test(value))) return;
    found.push({
      where,
      text: value.replace(/[\u0000-\u001f\u200b-\u206f\ufeff]/g, " ").slice(0, 240),
      reason: hidden ? "It hides characters you cannot see." : "It reads as an order to FRIDAY.",
    });
  };
  const walk = (where, value, depth = 0) => {
    if (depth > 8) return;
    if (typeof value === "string") look(where, value);
    else if (Array.isArray(value)) value.forEach((entry) => walk(where, entry, depth + 1));
    else if (value && typeof value === "object")
      for (const [key, entry] of Object.entries(value)) {
        look(where, key);
        walk(where, entry, depth + 1);
      }
  };
  const m = manifest || {};
  for (const key of ["name", "summary", "description", "approvalPrompt", "keywords", "settings"])
    walk(key, m[key]);
  for (const [name, action] of Object.entries(m.actions || {}))
    for (const key of ["summary", "description", "approvalPrompt", "keywords", "phrases", "params"])
      walk(`${name}: ${key}`, action?.[key]);
  return found;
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
    const helpers = require("./capabilities.cjs");
    const phrases = helpers.normalizePhrases(raw.phrases);
    const limits = helpers.normalizeLimits(raw.limits);
    const secretParams = helpers.normalizeSecretParams({ ...raw, params });
    const { secrets: _secrets, ...requires } = helpers.normalizeRequires(raw.requires) || {};
    out[actionName] = {
      summary: String(raw.summary || raw.description || actionName),
      ...(raw.description ? { description: String(raw.description) } : {}),
      risk,
      default: "off",
      ...(raw.sensitive === true ? { sensitive: true } : {}),
      // These only describe or restrict: output kept from models, parameters masked in the question, time limits.
      ...(raw.private === true ? { private: true } : {}),
      ...(raw.network === true ? { network: true } : {}),
      ...(secretParams.length ? { secretParams } : {}),
      ...(limits ? { limits } : {}),
      ...(phrases.length ? { phrases } : {}),
      ...(Object.keys(requires).length ? { requires } : {}),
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

/**
 * Why a custom pack that carries a script of the wrong kind is refused, or "". A Python tool (entry main.py) runs in the
 * Python sandbox and may bring Python helpers; a JavaScript tool cannot start one from its Node sandbox. PowerShell is
 * always refused: its tier cannot be read and there is no sandbox to test it in.
 */
function scriptHelper(pack) {
  const python = languageOf(pack) === "python";
  const names = [
    pack?.entry,
    ...(Array.isArray(pack?.files) ? pack.files.map((file) => file?.path || file?.name) : []),
  ]
    .filter(Boolean)
    .map(String);
  const found = names.find(
    (name) => POWERSHELL_FILE.test(name) || (!python && PYTHON_FILE.test(name)),
  );
  if (!found) return "";
  if (python)
    return `This tool brings a PowerShell script (${found.split(/[\\/]/).pop()}). FRIDAY has no sandbox for PowerShell, so it cannot be tested; keep the tool in Python.`;
  return `This tool brings a script (${found.split(/[\\/]/).pop()}). A custom tool runs in FRIDAY's Node sandbox only, so Python and PowerShell helpers cannot be tested or tiered; rewrite it in JavaScript (index.cjs), or make the whole tool Python with main.py as its entry.`;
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
  const language = languageOf(pack);
  const wrapped =
    language !== "python"
      ? wrapRun(pack.code)
      : hasAnyRun(pack.code, "python")
        ? { code: String(pack.code), healed: false, reason: null }
        : { code: STUB_PY, healed: true, reason: "missing run()" };
  // Healing runs twice on the folder route, so the stub itself also says "no code yet".
  const draft =
    wrapped.reason === "missing run()" ||
    [STUB_RUN.trim(), STUB_PY.trim()].includes(String(wrapped.code).trim());
  const description = String(pack.description || pack.summary || pack.name || slug).trim();
  const categoryRaw = String(pack.category || pack.segment || "custom")
    .trim()
    .toLowerCase();
  const category = TOOL_SEGMENTS.has(categoryRaw) ? categoryRaw : "custom";
  const name = String(pack.name || slug);
  const written = packFileSet({ ...pack, code: wrapped.code, language, draft: false }).files;
  const permissions = honestPermissions(pack.permissions, written);
  const settings = normalizeSettings(pack.settings);
  if (!settings.ok) return { ok: false, refused: "settings", error: settings.error };
  const secrets = normalizeSecrets(pack.requires, permissions);
  if (!secrets.ok) return { ok: false, refused: "secrets", error: secrets.error };
  // The pack's claimed tier is a floor, never a ceiling: the code of every file decides how high it goes.
  const derived = higher(
    derivePackRisk(written, permissions),
    language === "python" ? "exec" : deriveRisk(String(pack.code || ""), permissions),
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
    entry: entryNameOf(language, wrapped.code),
    inputs: Array.isArray(pack.inputs) ? pack.inputs.map(String) : [],
    permissions,
    ...(settings.settings ? { settings: settings.settings } : {}),
    ...(pack.requires && typeof pack.requires === "object" && !Array.isArray(pack.requires)
      ? { requires: { ...pack.requires, secrets: secrets.secrets } }
      : {}),
    ...(pack.limits && typeof pack.limits === "object" ? { limits: pack.limits } : {}),
    // No code yet: it installs as a draft that stays off and is never reported as tested.
    ...(draft ? { draft: true } : {}),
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

function walkFiles(dir, base = dir, out = [], ignored = IGNORED) {
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (ignored.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, base, out, ignored);
    else if (entry.isFile())
      out.push({
        name: entry.name,
        full,
        rel: path.relative(base, full).replace(/\\/g, "/"),
      });
  }
  return out;
}

/** Text as Windows editors save it: UTF-8 with or without a mark, or UTF-16. */
function decodeText(data) {
  if (data[0] === 0xff && data[1] === 0xfe) return data.subarray(2).toString("utf16le");
  if (data[0] === 0xfe && data[1] === 0xff)
    return Buffer.from(data.subarray(2, data.length - (data.length % 2)))
      .swap16()
      .toString("utf16le");
  return data.toString("utf8").replace(/^\uFEFF/, "");
}

function readText(file, limit = 262_144) {
  try {
    if (!file || !fs.existsSync(file) || fs.statSync(file).size > limit) return "";
    return decodeText(fs.readFileSync(file));
  } catch {
    return "";
  }
}

function readJson(file) {
  try {
    const data = JSON.parse(decodeText(fs.readFileSync(file)));
    return data && typeof data === "object" ? data : null;
  } catch {
    return null;
  }
}

/** The entry file of a tool folder: the one its manifest names at the root, then the usual names. */
function siblingEntry(dir, declared) {
  const names = [
    "index.cjs",
    "index.js",
    "index.mjs",
    "tool.cjs",
    "tool.js",
    "tool.mjs",
    "main.py",
  ];
  const own = packRelative(declared);
  if (own && !own.includes("/") && (SCRIPT_FILE.test(own) || PYTHON_FILE.test(own)))
    names.unshift(own);
  for (const name of names) {
    // Never through a link: it would bring a file from outside the tool's folder into it.
    if (fs.lstatSync(path.join(dir, name), { throwIfNoEntry: false })?.isFile())
      return { name, code: readText(path.join(dir, name), MAX_FILE_BYTES) };
  }
  // The entry lies in a folder of the tool: a short entry in front of it loads it from where it is.
  if (
    own?.includes("/") &&
    SCRIPT_FILE.test(own) &&
    !own.split("/").some((part) => IGNORED.has(part))
  ) {
    const parts = own.split("/");
    const link = parts.some((_, n) =>
      fs
        .lstatSync(path.join(dir, ...parts.slice(0, n + 1)), { throwIfNoEntry: false })
        ?.isSymbolicLink(),
    );
    const file = path.join(dir, ...parts);
    if (!link && fs.existsSync(file) && isModuleCode(readText(file, MAX_FILE_BYTES)))
      return {
        name: "",
        code: `import * as entry from ${JSON.stringify(`./${own}`)};\nconst main = entry.default;\nexport * from ${JSON.stringify(`./${own}`)};\nexport const run = entry["run"] ?? main?.run ?? main;\n`,
      };
    if (!link && fs.existsSync(file))
      return {
        name: "",
        code: `const entry = require(${JSON.stringify(`./${own}`)});\nconst run = typeof entry === "function" ? entry : entry.run;\nmodule.exports = { ...entry, run };\n`,
      };
  }
  return { name: "", code: "" };
}

const siblingCode = (dir) => siblingEntry(dir).code;

/**
 * The files a tool folder brings besides its manifest and entry (skipped at the pack's root only, so lib/index.js
 * stays), as `{ path, content, encoding? }`. Everything that cannot come along is named in `skipped`, never dropped
 * silently. `stop(rel)` leaves out folders that are tools of their own.
 */
function extraFiles(
  dir,
  skipNames,
  { stop = () => false, skipped = [], label = "", tree = "tools" } = {},
) {
  const ignored = ignoredFor(tree);
  const noun = tree === "tools" ? "tool" : tree.slice(0, -1);
  const skip = new Set([...skipNames].map((name) => name.toLowerCase()));
  const files = [];
  let bytes = 0;
  const miss = (rel, reason) => skipped.push({ file: label ? `${label}/${rel}` : rel, reason });
  const left = (folder, base) => {
    let entries = [];
    try {
      entries = fs.readdirSync(folder, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const rel = base ? `${base}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) miss(rel, "links are not imported");
      else if (entry.isDirectory() && ignored.has(entry.name)) {
        if (!/^(?:\.git|__MACOSX|__pycache__|\.cache)$/.test(entry.name))
          miss(rel, "this folder is left out of an import");
      } else if (entry.isDirectory()) left(path.join(folder, entry.name), rel);
    }
  };
  left(dir, "");
  for (const entry of walkFiles(dir, dir, [], ignored)) {
    if (skip.has(entry.rel.toLowerCase()) || stop(entry.rel)) continue;
    if (!packRelative(entry.rel)) {
      miss(entry.rel, "its name does not work on Windows");
      continue;
    }
    if (PROGRAM_FILE.test(entry.name)) {
      miss(entry.rel, `programs are not imported with a ${noun}`);
      continue;
    }
    let data;
    try {
      if (fs.statSync(entry.full).size > MAX_FILE_BYTES) {
        miss(entry.rel, `it is larger than ${MAX_FILE_BYTES / 1048576} MB`);
        continue;
      }
      data = fs.readFileSync(entry.full);
    } catch {
      miss(entry.rel, "it could not be read");
      continue;
    }
    if (bytes + data.length > MAX_PACK_BYTES || files.length >= MAX_PACK_FILES - 1) {
      miss(entry.rel, `the ${noun} is over its size limit`);
      continue;
    }
    bytes += data.length;
    files.push(
      isBinary(data) || !data.equals(Buffer.from(data.toString("utf8"), "utf8"))
        ? { path: entry.rel, content: data.toString("base64"), encoding: "base64" }
        : { path: entry.rel, content: data.toString("utf8") },
    );
  }
  return files;
}

/**
 * Walk a folder (or extracted zip) and return tool packs plus other kinds seen. `sourceName` is what the owner imported
 * (his folder, zip or repository): a tool at the top that has no name of its own is called that, not after the working
 * copy it is read from. `problem` says why a tool.json could not be used.
 */
function collectToolPacksFromDir(dir, { sourceName = "" } = {}) {
  const packs = [];
  const nonToolKinds = new Set();
  const seen = new Set();
  const skipped = [];
  let problem = "";
  if (!dir || !fs.existsSync(dir)) return { packs, nonToolKinds: [], skipped };
  const folderName = (folder) =>
    path.resolve(folder) === path.resolve(dir) && sourceName ? sourceName : path.basename(folder);

  const files = walkFiles(dir);
  // The folders that are a tool of their own (a tool.json beside its code). Nothing below one is another tool: its
  // lib/index.js and data .json files belong to it.
  const roots = files
    .filter((file) => file.name.toLowerCase() === "tool.json")
    .map((file) => path.dirname(file.full));
  const inside = (folder, base) => {
    const rel = path.relative(base, folder);
    return Boolean(rel) && !rel.startsWith("..") && !path.isAbsolute(rel);
  };
  const owned = (file) => {
    const folder = path.dirname(file.full);
    return roots.some((base) => folder === base || inside(folder, base));
  };
  const nestedTool = (folder) =>
    roots.some((base) => inside(folder, base) && siblingEntry(base).code);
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
    const data = readJson(file.full);
    const folder = path.dirname(file.full);
    if (nestedTool(folder)) continue;
    if (!data || Array.isArray(data)) {
      problem ||= `${file.rel} is not valid JSON, so FRIDAY cannot read what this tool is. Correct it and import again.`;
      skipped.push({ file: file.rel, reason: "it is not valid JSON" });
      continue;
    }
    const entry = siblingEntry(folder, data.entry);
    const label = path.relative(dir, folder).replace(/\\/g, "/");
    const pack = {
      ...data,
      filename: file.name,
      code: data.code || entry.code,
      ...(PYTHON_FILE.test(entry.name) ? { entry: "main.py" } : {}),
      files: extraFiles(folder, ["tool.json", ...(entry.name ? [entry.name] : [])], {
        skipped,
        label,
        stop: (rel) =>
          roots.some((base) => {
            const sub = path.relative(folder, base).replace(/\\/g, "/");
            return sub && !sub.startsWith("..") && !entry.name && rel.startsWith(`${sub}/`);
          }),
      }),
    };
    const shape = packShape.detectPackShape(pack);
    if (shape.tree && shape.tree !== "tools") {
      nonToolKinds.add(shape.tree);
      continue;
    }
    if (!pack.code && data.entry && !entry.name)
      skipped.push({
        file: label ? `${label}/${data.entry}` : String(data.entry),
        reason: "tool.json names it as the entry, but FRIDAY cannot use it from there",
      });
    const slug = slugify(pack.id || pack.slug || pack.name || folderName(folder));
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
    if (owned(file)) continue;
    const otherKind = Object.keys(KIND_FILES).some(
      (name) => name !== "tool.json" && fs.existsSync(path.join(folder, name)),
    );
    if (otherKind) continue;
    const name = folderName(folder);
    const slug = slugify(name);
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);
    packs.push({
      tree: "tools",
      id: slug,
      name: /[^\x00-\x7f]/.test(name) ? name : slug,
      code: readText(file.full),
      category: "custom",
      files: extraFiles(folder, [file.name], {
        skipped,
        label: path.relative(dir, folder).replace(/\\/g, "/"),
        stop: (rel) =>
          PYTHON_FILE.test(rel) ||
          POWERSHELL_FILE.test(rel) ||
          roots.some((base) =>
            rel.startsWith(`${path.relative(folder, base).replace(/\\/g, "/")}/`),
          ),
      }),
    });
  }

  for (const file of files) {
    if (!/\.json$/i.test(file.name)) continue;
    if (KIND_FILES[file.name.toLowerCase()] && file.name.toLowerCase() !== "tool.json") continue;
    if (file.name.toLowerCase() === "tool.json" || owned(file)) continue;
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

  return { packs, nonToolKinds: [...nonToolKinds], skipped, ...(problem ? { problem } : {}) };
}

/* --------------------------------------------------------- sample tool */

const SAMPLE_ACTIONS = {
  shout: {
    summary: "Turn text into capitals",
    risk: "safe",
    phrases: ["shout this text", "make it capitals"],
    params: {
      type: "object",
      additionalProperties: false,
      properties: { text: { type: "string", maxLength: 5000, description: "The text" } },
      required: ["text"],
    },
    example: { text: "hello" },
  },
  count: {
    summary: "Count the words of a text",
    risk: "safe",
    params: {
      type: "object",
      additionalProperties: false,
      properties: { text: { type: "string", maxLength: 5000, description: "The text" } },
      required: ["text"],
    },
    example: { text: "one two three" },
  },
};

/** The files of a working sample tool with two actions, one setting and a short guide. */
function sampleFiles(kind) {
  const python = kind === "python";
  const entry = python ? "main.py" : "index.cjs";
  const manifest = {
    schema: 2,
    name: python ? "Sample Python tool" : "Sample tool",
    version: "1.0.0",
    category: "custom",
    description: "A small tool to copy and change: two actions and one setting.",
    entry,
    permissions: [],
    approvalPrompt: "FRIDAY wants to use the sample tool on your text. Allow this?",
    settings: { ending: { type: "text", label: "Ending", maxLength: 10, default: "!" } },
    actions: Object.fromEntries(
      Object.entries(SAMPLE_ACTIONS).map(([name, action]) => [
        name,
        { ...action, risk: python ? "exec" : "safe" },
      ]),
    ),
  };
  const code = python
    ? `# run(input, ctx) answers one action. ctx["action"] says which; ctx["settings"] holds the tool's settings.
def run(input, ctx):
    text = str(input.get("text", ""))
    if ctx["action"] == "shout":
        return {"ok": True, "text": text.upper() + ctx["settings"].get("ending", "")}
    if ctx["action"] == "count":
        return {"ok": True, "words": len(text.split())}
    return {"ok": False, "error": "Unknown action"}
`
    : `// run(input, ctx) answers one action. ctx.action says which; ctx.settings holds the tool's settings.
async function run(input, ctx) {
  const text = String(input.text || "");
  if (ctx.action === "shout") return { ok: true, text: text.toUpperCase() + ctx.settings.ending };
  if (ctx.action === "count") return { ok: true, words: text.split(/\\s+/).filter(Boolean).length };
  return { ok: false, error: "Unknown action" };
}
module.exports = { run };
`;
  const readme = `# ${manifest.name}

- tool.json: the name, the actions, their parameters and one example each.
- ${entry}: the code. Other files in this folder come along and can be loaded by relative path.

Change it, then import the folder (or a zip of it) on the Tools page. FRIDAY runs every example in its sandbox before
the tool can be used.${python ? " A Python tool can run anything, so its actions stay off until you turn them on, and each run asks." : " Safe actions turn on when the test passes; actions that write or run programs wait for you."}

Settings go under "settings" (text, number, boolean or choice) and arrive in ctx. A key goes under
"requires": { "secrets": [{ "id": "api", "host": "api.example.com" }] } with the "network" permission. The code never sees it:
${python ? 'ctx["secrets"].fetch("api", "https://api.example.com/v1/items")' : 'await ctx.secrets.fetch("api", "https://api.example.com/v1/items")'} sends the request with the key added.
`;
  return [
    { path: "tool.json", content: `${JSON.stringify(manifest, null, 2)}\n` },
    { path: entry, content: code },
    { path: "README.md", content: readme },
  ];
}

module.exports = {
  KIND_FILES,
  MANIFEST_NAMES,
  PROGRAM_FILE,
  MAX_FILE_BYTES,
  packRelative,
  walkFiles,
  ignoredFor,
  extraFiles,
  readText,
  readJson,
  slugify,
  derivePackRisk,
  usesNetwork,
  honestPermissions,
  reachesOutside,
  readPackFiles,
  packHash,
  packFileSet,
  languageOf,
  scriptHelper,
  normalizeSettings,
  checkSetting,
  normalizeSecrets,
  diffPacks,
  scanDescriptions,
  sampleFiles,
  isBinary,
  STUB_PY,
  deriveRisk,
  checkParamsSchema,
  looksLikeTool,
  healToolPack,
  prepareToolsOnly,
  collectToolPacksFromDir,
  STUB_RUN,
  isModuleCode,
};
