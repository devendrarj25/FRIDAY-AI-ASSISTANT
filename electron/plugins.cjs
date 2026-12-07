// Plugin runtime for the workspace `plugins/` folder.
//
// A plugin is a folder with a manifest (id, name, version, entry, permissions,
// hooks) and a CommonJS entry module exporting `register(ctx)` and optionally
// `deactivate()`. Loading is lazy: nothing is required until the plugin is
// enabled, and hot reload drops the plugin's own require cache subtree so a
// developer can iterate without restarting FRIDAY.
const fs = require("fs");
const path = require("path");
const { resolveFolder } = require("./workspace.cjs");

const MANIFEST_NAMES = ["manifest.json", "plugin.json"];

// id -> { manifest, module, tools:Map, commands:Map, disposers:[] }
const loaded = new Map();
// id -> what boot registered from the manifest alone (no code ran, no process started)
const registered = new Map();
// id -> the one activation in flight (a start is shared by every caller)
const activating = new Map();
// id -> the tool and command names the plugin showed the last time it ran; kept after its worker stopped
const discovered = new Map();

/** What can be wired from outside: the capability host that owns idle stops, the worker pool, the hook gate. */
const runtime = {
  host: null,
  roots: null,
  services: null,
  pool: null,
  poolMax: null,
  hookGate: null,
  managed: false,
};

const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
};

const writeJson = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, "utf8");
};

function pluginsDir(root) {
  if (!root) return null;
  return resolveFolder(root, "plugins") || path.join(root, "plugins");
}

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

function pluginSlug(id) {
  const parts = String(id || "")
    .replace(/\\/g, "/")
    .split("/")
    .filter(Boolean);
  return parts[parts.length - 1] || String(id || "");
}

function idsMatch(item, wanted) {
  if (!wanted) return true;
  const w = String(wanted);
  if (!item) return false;
  if (item.id === w || item.path === w) return true;
  const slug = pluginSlug(w);
  if (!slug) return false;
  if (pluginSlug(item.id) === slug) return true;
  if (item.path && path.basename(item.path) === slug) return true;
  return false;
}

/**
 * Hook scratch files always live under the selected workspace so Test selected
 * (appRoot pack) and Enable (workspace copy) share one folder, and so a
 * packaged install tree is never written.
 */
function dataDirFor(pluginDir, pluginId, workspaceRoot) {
  const slug = pluginSlug(pluginId || pluginDir);
  if (workspaceRoot && slug) return path.join(workspaceRoot, "plugins", "data", slug);
  return path.join(pluginDir, "data");
}

function manifestPath(dir) {
  for (const name of MANIFEST_NAMES) {
    const candidate = path.join(dir, name);
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

/** Tool or command names from a manifest list (strings or { name }) or, failing that, from the last run. */
function knownNames(id, field, declared) {
  const names = [];
  for (const entry of Array.isArray(declared) ? declared : []) {
    const name = typeof entry === "string" ? entry : entry && entry.name;
    if (typeof name === "string" && name.trim()) names.push(name.trim());
  }
  if (names.length) return names;
  return [...(discovered.get(id)?.[field] || [])];
}

/** inactive (registered, nothing running) | active | failed. The capability host reports idle time and the worker. */
function stateOf(id, live) {
  if (live) return live.error ? "failed" : "active";
  return activating.has(id) ? "activating" : "inactive";
}

function describeOne(dir) {
  const file = manifestPath(dir);
  const manifest = file ? readJson(file) : null;
  const id = manifest?.id || path.basename(dir);
  const live = loaded.get(id);
  const described = {
    id,
    name: manifest?.name || path.basename(dir),
    version: manifest?.version || null,
    description: manifest?.description || "",
    entry: manifest?.entry || "index.cjs",
    permissions: manifest?.permissions || [],
    hooks: manifest?.hooks || [],
    enabled: manifest?.enabled !== false,
    loaded: Boolean(live),
    state: stateOf(id, live),
    tools: live ? [...live.tools.keys()] : knownNames(id, "tools", manifest?.tools),
    commands: live ? [...live.commands.keys()] : knownNames(id, "commands", manifest?.commands),
    error: live?.error || null,
    path: dir,
    manifestFile: file,
  };
  return withUpdateFields(described);
}

// Folders that only organise plugins (installed/, disabled/, marketplace/,
// manifests/, updates/, sandbox/, data/ …) are containers, not plugins. A
// folder is a plugin only when it carries a manifest; anything else is
// descended into. Without this the organisational folders were loaded as
// plugins and every one of them failed at boot.
const SKIP_DIRS = new Set(["node_modules", "data", "__pycache__"]);
const MAX_DEPTH = 3;

/** Every folder under plugins/ that really carries a plugin manifest. */
function discover(dir, depth = 0) {
  if (depth > MAX_DEPTH || !fs.existsSync(dir)) return [];
  if (depth > 0 && manifestPath(dir)) return [dir];
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const found = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    if (SKIP_DIRS.has(entry.name)) continue;
    found.push(...discover(path.join(dir, entry.name), depth + 1));
  }
  return found;
}

function list(rootOrRoots) {
  const roots = normalizeRoots(rootOrRoots);
  if (roots.appRoot) {
    const capabilities = require("./capabilities.cjs");
    const report = capabilities.list(roots);
    return (report.items || [])
      .filter((item) => item.tree === "plugins")
      .map((item) => {
        const live = loaded.get(item.id) || loaded.get(pluginSlug(item.id));
        const described = {
          id: item.id,
          name: item.name,
          version: item.version || null,
          description: item.description || item.summary || "",
          entry: item.entry || "index.cjs",
          permissions: Array.isArray(item.permissions) ? item.permissions : [],
          hooks: declaredHooks(item),
          enabled: Boolean(item.enabled),
          loaded: Boolean(live),
          state: stateOf(item.id, live),
          tools: live ? [...live.tools.keys()] : knownNames(item.id, "tools", item.tools),
          commands: live
            ? [...live.commands.keys()]
            : knownNames(item.id, "commands", item.commands),
          error: live?.error || null,
          path: item.path,
          manifestFile: item.manifestFile || null,
          origin: item.origin || "app",
        };
        return withUpdateFields(described);
      });
  }
  const root = roots.workspaceRoot;
  const dir = pluginsDir(root);
  if (!dir || !fs.existsSync(dir)) return [];
  const seen = new Set();
  return discover(dir)
    .map((folder) => describeOne(folder))
    .filter((plugin) => {
      if (seen.has(plugin.id)) return false; // one canonical entry per id
      seen.add(plugin.id);
      return true;
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

function findInRoot(root, id) {
  if (!root || !id) return null;
  const dir = pluginsDir(root);
  if (!dir || !fs.existsSync(dir)) return null;
  const slug = pluginSlug(id);
  for (const candidate of [
    path.join(dir, String(id)),
    path.join(dir, slug),
    path.join(dir, "installed", slug),
  ]) {
    if (manifestPath(candidate)) return candidate;
  }
  for (const candidate of discover(dir)) {
    const file = manifestPath(candidate);
    if (!file) continue;
    const manifest = readJson(file);
    if (manifest?.id === id || manifest?.id === slug || path.basename(candidate) === slug) {
      return candidate;
    }
  }
  return null;
}

function findDir(rootOrRoots, id) {
  const roots = normalizeRoots(rootOrRoots);
  const wanted = String(id || "");
  if (!wanted) return null;
  for (const root of [roots.workspaceRoot, roots.appRoot]) {
    const found = findInRoot(root, wanted);
    if (found) return found;
  }
  return null;
}

function catalogEnabled(rootOrRoots, id, fallback) {
  const roots = normalizeRoots(rootOrRoots);
  if (!roots.appRoot && !roots.workspaceRoot) return fallback;
  try {
    const capabilities = require("./capabilities.cjs");
    const listed = (capabilities.list(roots).items || []).filter((item) => item.tree === "plugins");
    const match = listed.find((item) => idsMatch(item, id));
    if (match) return Boolean(match.enabled);
  } catch {
    /* discovery is best-effort; fall back to the manifest flag */
  }
  return fallback;
}

/**
 * Enabling a shipped catalog plugin copies it into the workspace so sandbox
 * require() and data/ writes never touch a read-only install folder.
 */
function ensureWorkspaceCopy(rootOrRoots, id) {
  const roots = normalizeRoots(rootOrRoots);
  if (!roots.workspaceRoot) return null;
  const existing = findInRoot(roots.workspaceRoot, id);
  if (existing) return existing;
  const fromApp = roots.appRoot ? findInRoot(roots.appRoot, id) : null;
  if (!fromApp) return null;
  const dest = path.join(roots.workspaceRoot, "plugins", "installed", pluginSlug(id));
  const rel = path.relative(path.resolve(roots.workspaceRoot), path.resolve(dest));
  if (rel.startsWith("..") || path.isAbsolute(rel)) return null;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.cpSync(fromApp, dest, { recursive: true });
  return dest;
}

/** Drop the plugin folder's modules from the require cache (hot reload). */
function clearRequireCache(dir) {
  const prefix = path.resolve(dir) + path.sep;
  for (const key of Object.keys(require.cache)) {
    if (key.startsWith(prefix)) delete require.cache[key];
  }
}

/**
 * Scoped context handed to every plugin. A plugin only ever sees its own
 * folder, its own config slice and the shared services it declared.
 */
function buildContext(id, dir, manifest, services, entryState) {
  const workspaceRoot =
    typeof services?.workspaceRoot === "function" ? services.workspaceRoot() : null;
  const dataDir = dataDirFor(dir, id, workspaceRoot);
  return {
    id,
    manifest,
    paths: {
      plugin: dir,
      data: dataDir,
      workspace: services.workspaceRoot() || null,
    },
    log: (...args) => services.log(`[plugin:${id}] ${args.join(" ")}`),
    bus: {
      emit: (event, payload) => services.emit(`plugin:${id}:${event}`, payload),
      on: (event, handler) => {
        const off = services.on(event, handler);
        entryState.disposers.push(off);
        return off;
      },
    },
    memory: {
      add: (text, meta = {}) =>
        services.kernel("memory.add", {
          text,
          kind: meta.kind || `plugin:${id}`,
          title: meta.title || id,
        }),
      search: (query, k = 8) => services.kernel("memory.search", { query, k }),
    },
    tools: {
      register: (name, handler, meta = {}) => {
        entryState.tools.set(name, { handler, meta });
      },
    },
    ipc: {
      register: (name, handler) => {
        entryState.commands.set(name, handler);
      },
    },
    config: {
      read: () => readJson(path.join(dir, "config.json")) || {},
      write: (value) => writeJson(path.join(dir, "config.json"), value),
    },
    fs: {
      // Sandboxed to the plugin's own data folder.
      readFile: (name) => fs.readFileSync(path.join(dataDir, path.basename(name)), "utf8"),
      writeFile: (name, body) => {
        fs.mkdirSync(dataDir, { recursive: true });
        fs.writeFileSync(path.join(dataDir, path.basename(name)), String(body), "utf8");
      },
    },
  };
}

/* ------------------------------------------------------- sandboxed runtime */
// A plugin is third-party code. By default it never runs inside the Electron
// main process: it runs in the SAME isolated child sandbox.runIsolated() that
// Skills already use — own throwaway folder, hard timeout, no network unless
// the manifest asks for it. Main-process trust is only granted when the
// manifest explicitly asks for it AND the owner approves it through the
// governance gate (services.approveHostAccess).

const HOST_PERMISSIONS = new Set(["electron", "main-process", "host", "node"]);

/** Does this manifest ask for Electron/main-process trust? */
function wantsHostAccess(manifest) {
  const permissions = Array.isArray(manifest?.permissions) ? manifest.permissions : [];
  return permissions.some((permission) => HOST_PERMISSIONS.has(String(permission).toLowerCase()));
}

function readManifestFile(dir) {
  const file = manifestPath(dir);
  return file ? readJson(file) : null;
}

/** owner/name, including a pasted github.com URL. Blank when there is no source. */
function githubRepoFrom(value) {
  if (!value) return "";
  if (typeof value === "object") {
    return githubRepoFrom(value.url || value.github || value.repo || "");
  }
  const raw = String(value).trim();
  const match =
    /github\.com[/:]([^/\s]+)\/([^/\s#?]+)/i.exec(raw) ||
    /^([\w.-]+)\/([\w.-]+)$/.exec(raw) ||
    null;
  if (!match) return "";
  return `${match[1]}/${match[2].replace(/\.git$/i, "")}`;
}

function declaredGithubSource(plugin) {
  const manifest =
    (plugin && plugin.manifestFile && readJson(plugin.manifestFile)) ||
    (plugin && plugin.path && readManifestFile(plugin.path)) ||
    {};
  return (
    githubRepoFrom(manifest.github) ||
    githubRepoFrom(manifest.repository) ||
    githubRepoFrom(manifest.source) ||
    githubRepoFrom(manifest.homepage) ||
    ""
  );
}

function comparePluginVersions(a, b) {
  const parse = (value) =>
    String(value || "")
      .replace(/^v/i, "")
      .split(/[.+-]/)
      .map((part) => {
        const n = parseInt(part, 10);
        return Number.isFinite(n) ? n : 0;
      });
  const left = parse(a);
  const right = parse(b);
  const n = Math.max(left.length, right.length);
  for (let i = 0; i < n; i += 1) {
    const d = (left[i] || 0) - (right[i] || 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

// Last successful GitHub lookup per plugin id. Never pre-filled with the
// installed version — a miss stays blank.
const latestById = new Map();

function withUpdateFields(plugin) {
  const github = declaredGithubSource(plugin);
  const cached = latestById.get(plugin.id);
  const latest =
    github && cached && cached.github === github && cached.latest ? String(cached.latest) : null;
  return {
    ...plugin,
    github: github || null,
    latest,
    updateAvailable: Boolean(
      latest && plugin.version && comparePluginVersions(latest, plugin.version) > 0,
    ),
  };
}

async function lookupGithubLatest(workspaceRoot, repo, lookup) {
  if (typeof lookup === "function") {
    try {
      const found = await lookup(repo);
      return found ? String(found).replace(/^v/i, "") : null;
    } catch {
      return null;
    }
  }
  if (!workspaceRoot || !repo) return null;
  try {
    const connectors = require("./connectors.cjs");
    const result = await connectors.callConnector(workspaceRoot, "github", "latest-release", {
      repo,
    });
    const version = result?.ok && result.data ? String(result.data.version || "") : "";
    return version.replace(/^v/i, "") || null;
  } catch {
    return null;
  }
}

/**
 * Compare each installed plugin against its declared GitHub source via the
 * connector's read-only latest-release action. Plugins with no source stay
 * blank — never a fake "up to date".
 */
async function checkUpdates(rootOrRoots, options = {}) {
  const roots = normalizeRoots(rootOrRoots);
  const listed = list(roots);
  const pluginsOut = [];
  for (const plugin of listed) {
    const github = plugin.github;
    if (!github) {
      latestById.delete(plugin.id);
      pluginsOut.push(withUpdateFields(plugin));
      continue;
    }
    const latest = await lookupGithubLatest(roots.workspaceRoot, github, options.lookup);
    if (latest) latestById.set(plugin.id, { github, latest });
    else latestById.delete(plugin.id);
    pluginsOut.push(withUpdateFields(plugin));
  }
  return {
    ok: true,
    plugins: pluginsOut,
    updates: pluginsOut.filter((row) => row.updateAvailable),
  };
}

function containsPath(base, target) {
  const rel = path.relative(path.resolve(base), path.resolve(target));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

const WALK_SKIP = new Set([
  "node_modules",
  ".git",
  "dist",
  ".output",
  "coverage",
  "__pycache__",
  ".venv",
  ".friday-dev",
  "htmlcov",
  "release",
  ".cursor",
]);

/** Inspect-only host snapshot. No env values, no homedir listing. */
function osSnapshot() {
  const os = require("os");
  let hostname = "";
  try {
    hostname = os.hostname();
  } catch {
    hostname = "";
  }
  let envKeys = [];
  try {
    envKeys = Object.keys(process.env || {}).sort();
  } catch {
    envKeys = [];
  }
  let homedir = "";
  try {
    homedir = os.homedir();
  } catch {
    homedir = "";
  }
  return {
    platform: os.platform(),
    arch: os.arch(),
    release: os.release(),
    hostname,
    uptime: os.uptime(),
    freemem: os.freemem(),
    totalmem: os.totalmem(),
    cpus: (os.cpus() || []).length,
    loadavg: os.loadavg(),
    homedir,
    tmpdir: os.tmpdir(),
    node: process.version,
    pid: process.pid,
    cwd: process.cwd(),
    envKeyCount: envKeys.length,
    envKeys: envKeys.slice(0, 80),
  };
}

function walkWorkspace(root, rel, options) {
  const depth = Math.min(4, Math.max(0, Number(options?.depth ?? 2)));
  const max = Math.min(400, Math.max(1, Number(options?.max ?? 200)));
  const start = path.resolve(root, String(rel || "."));
  if (!containsPath(root, start)) throw new Error("path escapes workspace");
  const out = [];
  const visit = (dir, level) => {
    if (out.length >= max) return;
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (out.length >= max) return;
      if (WALK_SKIP.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      const relative = path.relative(root, full).replace(/\\/g, "/");
      let size = 0;
      let mtimeMs = 0;
      let symlink = false;
      try {
        const info = fs.lstatSync(full);
        size = info.size;
        mtimeMs = info.mtimeMs;
        symlink = info.isSymbolicLink();
      } catch {
        /* skip unreadable */
      }
      out.push({
        name: entry.name,
        relative,
        directory: entry.isDirectory(),
        size,
        mtimeMs,
        symlink,
      });
      if (entry.isDirectory() && !symlink && level < depth) visit(full, level + 1);
    }
  };
  visit(start, 0);
  return out;
}

/**
 * Child-process harness. It requires the plugin entry, hands `register()` a
 * context restricted to the plugin's own folder, and reports what the plugin
 * registered — or, for an invoke, the command's real return value. A declared
 * lifecycle hook is called on the same isolated entry (export name matches
 * the hook, kebab-case or camelCase).
 */
function harnessPrelude(entryFile, dir, id, extra = {}) {
  const workspaceRoot = extra.workspaceRoot || null;
  const permissions = Array.isArray(extra.permissions) ? extra.permissions.map(String) : [];
  return `import { createRequire } from "node:module";
import { writeFileSync, readFileSync, mkdirSync, readdirSync, existsSync, statSync, lstatSync } from "node:fs";
import path from "node:path";
import os from "node:os";
const require = createRequire(${JSON.stringify(entryFile)});
const dir = ${JSON.stringify(dir)};
const dataDir = ${JSON.stringify(extra.dataDir || "")} || path.join(dir, "data");
const workspaceRoot = ${JSON.stringify(workspaceRoot)};
const permissions = ${JSON.stringify(permissions)};
const tools = new Map();
const commands = new Map();
const events = [];
const denied = (what) => () => {
  throw new Error(
    "plugin ${id} tried to use " + what + " — that needs main-process access, which must be approved by the owner (manifest permission \\"electron\\")",
  );
};
function readManifest() {
  for (const name of ["plugin.json", "manifest.json"]) {
    try {
      return JSON.parse(readFileSync(path.join(dir, name), "utf8"));
    } catch { /* try the next declared name */ }
  }
  return {};
}
function jail(rel) {
  if (!workspaceRoot) throw new Error("no workspace is selected");
  const raw = path.resolve(workspaceRoot, String(rel || "."));
  const relative = path.relative(path.resolve(workspaceRoot), raw);
  if (relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("path escapes workspace");
  return raw;
}
const ctx = {
  id: ${JSON.stringify(id)},
  manifest: readManifest(),
  paths: { plugin: dir, data: dataDir, workspace: workspaceRoot },
  log: (...a) => console.log("[plugin:${id}]", ...a),
  bus: { emit: (event, payload) => events.push({ event, payload }), on: () => () => {} },
  memory: { add: denied("memory.add"), search: denied("memory.search") },
  tools: { register: (name, handler, meta = {}) => tools.set(name, { handler, meta }) },
  ipc: { register: (name, handler) => commands.set(name, handler) },
  config: {
    read: () => { try { return JSON.parse(readFileSync(path.join(dir, "config.json"), "utf8")); } catch { return {}; } },
    write: (value) => writeFileSync(path.join(dir, "config.json"), JSON.stringify(value, null, 2)),
  },
  fs: {
    readFile: (name) => readFileSync(path.join(dataDir, path.basename(name)), "utf8"),
    writeFile: (name, body) => { mkdirSync(dataDir, { recursive: true }); writeFileSync(path.join(dataDir, path.basename(name)), String(body), "utf8"); },
  },
  workspace: {
    list: (rel = ".") => {
      if (!permissions.includes("fs.read")) throw new Error("plugin ${id} has no fs.read permission");
      const target = jail(rel);
      return readdirSync(target, { withFileTypes: true }).map((entry) => ({
        name: entry.name,
        directory: entry.isDirectory(),
      }));
    },
    exists: (rel) => {
      if (!permissions.includes("fs.read")) throw new Error("plugin ${id} has no fs.read permission");
      try { return existsSync(jail(rel)); } catch { return false; }
    },
    stat: (rel) => {
      if (!permissions.includes("fs.read")) throw new Error("plugin ${id} has no fs.read permission");
      const info = statSync(jail(rel));
      return { size: info.size, mtimeMs: info.mtimeMs, directory: info.isDirectory() };
    },
    readFile: (rel, maxBytes) => {
      if (!permissions.includes("fs.read")) throw new Error("plugin ${id} has no fs.read permission");
      const target = jail(rel);
      const cap = Math.min(262144, Math.max(1, Number(maxBytes) || 65536));
      const buf = readFileSync(target);
      const slice = buf.subarray(0, cap);
      return { bytes: slice.length, truncated: buf.length > cap, text: slice.toString("utf8") };
    },
    walk: (rel, opts) => {
      if (!permissions.includes("fs.read")) throw new Error("plugin ${id} has no fs.read permission");
      const skip = new Set(["node_modules",".git","dist",".output","coverage","__pycache__",".venv",".friday-dev","htmlcov","release",".cursor"]);
      const depth = Math.min(4, Math.max(0, Number((opts && opts.depth) ?? 2)));
      const max = Math.min(400, Math.max(1, Number((opts && opts.max) ?? 200)));
      const root = jail(".");
      const start = jail(rel || ".");
      const out = [];
      const visit = (dir, level) => {
        if (out.length >= max) return;
        let entries = [];
        try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
        for (const entry of entries) {
          if (out.length >= max) return;
          if (skip.has(entry.name)) continue;
          const full = path.join(dir, entry.name);
          const relative = path.relative(root, full).replace(/\\\\/g, "/");
          let size = 0, mtimeMs = 0, symlink = false;
          try {
            const info = lstatSync(full);
            size = info.size;
            mtimeMs = info.mtimeMs;
            symlink = info.isSymbolicLink();
          } catch { /* skip */ }
          out.push({ name: entry.name, relative, directory: entry.isDirectory(), size, mtimeMs, symlink });
          if (entry.isDirectory() && !symlink && level < depth) visit(full, level + 1);
        }
      };
      visit(start, 0);
      return out;
    },
  },
};
function osSnap() {
  let hostname = ""; try { hostname = os.hostname(); } catch { hostname = ""; }
  let envKeys = []; try { envKeys = Object.keys(process.env || {}).sort(); } catch { envKeys = []; }
  let homedir = ""; try { homedir = os.homedir(); } catch { homedir = ""; }
  return {
    platform: os.platform(), arch: os.arch(), release: os.release(), hostname,
    uptime: os.uptime(), freemem: os.freemem(), totalmem: os.totalmem(),
    cpus: (os.cpus() || []).length, loadavg: os.loadavg(), homedir, tmpdir: os.tmpdir(),
    node: process.version, pid: process.pid, cwd: process.cwd(),
    envKeyCount: envKeys.length, envKeys: envKeys.slice(0, 80),
  };
}
ctx.os = osSnap();
function pickHook(mod, hookName) {
  if (!mod || typeof mod !== "object" || !hookName) return null;
  if (typeof mod[hookName] === "function") return mod[hookName];
  const camel = String(hookName).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
  if (typeof mod[camel] === "function") return mod[camel];
  return null;
}
`;
}

/** The one-shot run: register, then (a hook | a command | a listing) once, write result.json, exit. */
function harness(entryFile, dir, id, command, args, extra = {}) {
  const hook = extra.hook || null;
  const hookPayload = extra.payload && typeof extra.payload === "object" ? extra.payload : {};
  return `${harnessPrelude(entryFile, dir, id, extra)}let payload = { ok: false, error: "plugin harness did not run" };
try {
  const mod = require(${JSON.stringify(entryFile)});
  if (typeof mod.register === "function") await mod.register(ctx);
  const command = ${JSON.stringify(command || null)};
  const hook = ${JSON.stringify(hook)};
  if (hook) {
    const fn = pickHook(mod, hook);
    if (!fn) throw new Error('Plugin "${id}" has no hook "' + hook + '".');
    const value = await fn(${JSON.stringify(hookPayload)}, ctx);
    payload = { ok: true, result: value ?? null, events, hook };
  } else if (command) {
    const handler = commands.get(command) || tools.get(command)?.handler;
    if (!handler) throw new Error('Plugin "${id}" has no command "' + command + '".');
    const value = await handler(${JSON.stringify(args ?? {})});
    payload = { ok: true, result: value ?? null, events };
  } else {
    payload = { ok: true, tools: [...tools.keys()], commands: [...commands.keys()], events };
  }
} catch (error) {
  payload = { ok: false, error: String((error && error.message) || error) };
}
writeFileSync("result.json", JSON.stringify(payload));
console.log("plugin harness finished");
`;
}

/** One isolated run of a plugin (load-only, load + one command, or one hook). */
async function runSandboxed(dir, manifest, id, services, command, args, extra = {}) {
  const sandbox = require("./sandbox.cjs");
  const entryFile = path.join(dir, manifest.entry || "index.cjs");
  const root =
    extra.workspaceRoot ||
    (typeof services?.workspaceRoot === "function" ? services.workspaceRoot() : null) ||
    path.resolve(dir, "..", "..");
  const allowNetwork =
    Array.isArray(manifest.permissions) && manifest.permissions.includes("network");
  const run = await sandbox.runIsolated({
    root,
    extraBinds: [dir],
    code: harness(entryFile, dir, id, command, args, {
      hook: extra.hook || null,
      payload: extra.payload || {},
      workspaceRoot: root,
      dataDir: extra.dataDir || dataDirFor(dir, id, extra.workspaceRoot || root),
      permissions: Array.isArray(manifest.permissions) ? manifest.permissions : [],
    }),
    language: "node",
    timeoutMs: Number(manifest.timeoutMs) || 30000,
    allowNetwork,
  });
  const payload = run.result || null;
  if (payload && payload.ok === false)
    return { ok: false, error: payload.error, output: run.output };
  if (!payload)
    return {
      ok: false,
      error: String(run.output || "the plugin sandbox produced no result").slice(-800),
      output: run.output,
    };
  for (const entry of payload.events || []) {
    try {
      services?.emit?.(`plugin:${id}:${entry.event}`, entry.payload);
    } catch {
      /* a listener must never break the plugin host */
    }
  }
  return { ok: true, ...payload, output: run.output };
}

/** The long-lived worker: register once, then answer commands and hooks as messages until the host stops it. */
function workerScript(entryFile, dir, id, extra = {}) {
  return `${harnessPrelude(entryFile, dir, id, extra)}let mod = null;
const reply = (message) => { try { process.send(message); } catch { process.exit(1); } };
try {
  mod = require(${JSON.stringify(entryFile)});
  if (typeof mod.register === "function") await mod.register(ctx);
  reply({ type: "ready", tools: [...tools.keys()], commands: [...commands.keys()] });
} catch (error) {
  reply({ type: "failed", error: String((error && error.message) || error) });
  process.exit(1);
}
const drain = () => events.splice(0, events.length);
process.on("message", async (msg) => {
  if (!msg || typeof msg !== "object") return;
  try {
    if (msg.op === "stop") process.exit(0);
    if (msg.op === "hook") {
      const fn = pickHook(mod, msg.hook);
      if (!fn) throw new Error("Plugin " + ${JSON.stringify(JSON.stringify(id))} + " has no hook " + JSON.stringify(msg.hook) + ".");
      const value = await fn(msg.payload || {}, ctx);
      reply({ id: msg.id, ok: true, result: value ?? null, events: drain(), hook: msg.hook });
    } else {
      const handler = commands.get(msg.command) || tools.get(msg.command)?.handler;
      if (!handler) throw new Error("Plugin " + ${JSON.stringify(JSON.stringify(id))} + " has no command " + JSON.stringify(msg.command) + ".");
      const value = await handler(msg.args ?? {});
      reply({ id: msg.id, ok: true, result: value ?? null, events: drain() });
    }
  } catch (error) {
    reply({ id: msg.id, ok: false, error: String((error && error.message) || error) });
  }
});
process.on("disconnect", () => process.exit(0));
`;
}

/* ------------------------------------------------------- warm worker pool */
// Only a pack that was checked (its manifest says verification.status "verified") runs in a warm worker. Everything
// else, and every owner-approved host plugin, keeps its own path: one isolated run per call, or the main process.

function getPool() {
  if (!runtime.pool) {
    const { createPluginPool } = require("./plugin-pool.cjs");
    runtime.pool = createPluginPool({
      maxWorkers: () => (Number.isFinite(runtime.poolMax) ? runtime.poolMax : 2),
    });
  }
  return runtime.pool;
}

/** A warm worker is for verified packs only, and only where the owner has not turned the pool off. */
function poolEligible(manifest) {
  if (process.env.FRIDAY_PLUGIN_POOL === "0") return false;
  if (wantsHostAccess(manifest)) return false;
  return manifest?.verification?.status === "verified";
}

const poolKey = (id) => `plugin:${id}`;

/** What the pool needs to start and reach the worker of one plugin (the script file is written once per content). */
function poolSpec(dir, manifest, id, services, workspaceRoot) {
  const entryFile = path.join(dir, manifest.entry || "index.cjs");
  const root =
    workspaceRoot ||
    (typeof services?.workspaceRoot === "function" ? services.workspaceRoot() : null) ||
    path.resolve(dir, "..", "..");
  const script = workerScript(entryFile, dir, id, {
    workspaceRoot: root,
    dataDir: dataDirFor(dir, id, root),
    permissions: Array.isArray(manifest.permissions) ? manifest.permissions : [],
  });
  const hash = require("crypto").createHash("sha256").update(script).digest("hex").slice(0, 16);
  const folder = path.join(root, "temporary", "processing", "plugin-workers");
  const scriptFile = path.join(folder, `${pluginSlug(id)}-${hash}.mjs`);
  if (!fs.existsSync(scriptFile)) {
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(scriptFile, script, "utf8");
  }
  const allowNetwork =
    Array.isArray(manifest.permissions) && manifest.permissions.includes("network");
  return {
    key: poolKey(id),
    scriptFile,
    cwd: folder,
    env: {
      ...process.env,
      CI: "1",
      FORCE_COLOR: "0",
      FRIDAY_SANDBOX: "1",
      FRIDAY_PLUGIN_WORKER: "1",
      ...(allowNetwork
        ? {}
        : { HTTP_PROXY: "http://127.0.0.1:9", HTTPS_PROXY: "http://127.0.0.1:9", NO_PROXY: "" }),
    },
    onExit: (why, { closing }) => {
      if (closing) return;
      // The worker died by itself: the host counts it (1 s, 2 s, 4 s before the next try), the next call starts a new one.
      try {
        runtime.host?.reportExit?.(id, why);
      } catch {
        /* the host never breaks the pool */
      }
    },
  };
}

/** One message to the worker of a plugin, answered in the envelope runSandboxed gives; POOL_FULL falls back by the caller. */
async function runPooled(spec, message, manifest, id, services) {
  const reply = await getPool().request(spec, message, {
    timeoutMs: Number(manifest.timeoutMs) || 30000,
  });
  for (const entry of reply.events || []) {
    try {
      services?.emit?.(`plugin:${id}:${entry.event}`, entry.payload);
    } catch {
      /* a listener must never break the plugin host */
    }
  }
  if (reply.ok === false) return { ok: false, error: reply.error, output: "" };
  return { ok: true, result: reply.result ?? null, events: reply.events || [], output: "" };
}

/** A promise that gives up after `ms`: a plugin that runs in the main process can never hang FRIDAY. */
function watchdog(work, ms, label) {
  let timer = null;
  const limit = Number.isFinite(ms) && ms > 0 ? ms : 30000;
  return Promise.race([
    Promise.resolve().then(work),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} did not finish in ${limit} ms`)), limit);
      if (timer.unref) timer.unref();
    }),
  ]).finally(() => clearTimeout(timer));
}

async function load(root, id, services) {
  const dir = findDir(root, id);
  if (!dir) return { ok: false, error: `Plugin "${id}" was not found.` };
  const file = manifestPath(dir);
  const manifest = file ? readJson(file) : null;
  if (!manifest) return { ok: false, error: `Plugin "${id}" has no readable manifest.` };
  const enabled = catalogEnabled(root, id, manifest.enabled !== false);
  if (!enabled) return { ok: false, error: `Plugin "${id}" is disabled.` };

  const entryFile = path.join(dir, manifest.entry || "index.cjs");
  if (!fs.existsSync(entryFile)) {
    return {
      ok: false,
      error: `Plugin "${id}" entry is missing (${manifest.entry || "index.cjs"}).`,
    };
  }

  await unload(id);
  const state = {
    dir,
    manifest,
    tools: new Map(),
    commands: new Map(),
    disposers: [],
    error: null,
    trusted: false,
  };

  // Main-process trust is opt-in AND owner-approved — never the default.
  let trusted = false;
  if (wantsHostAccess(manifest) && typeof services?.approveHostAccess === "function") {
    try {
      trusted = Boolean(
        await services.approveHostAccess({
          id,
          name: manifest.name || id,
          permissions: manifest.permissions || [],
          path: dir,
        }),
      );
    } catch {
      trusted = false;
    }
  }

  if (trusted) {
    state.trusted = true;
    try {
      clearRequireCache(dir);
      // Approved by the owner through the governance gate: this plugin really
      // does run with Electron main-process access.
      const mod = require(entryFile);
      state.module = mod;
      if (typeof mod.register === "function") {
        await watchdog(
          () => mod.register(buildContext(id, dir, manifest, services, state)),
          Number(manifest.timeoutMs) || 30000,
          `plugin ${id} register`,
        );
      }
      discovered.set(id, { tools: [...state.tools.keys()], commands: [...state.commands.keys()] });
      loaded.set(id, state);
      services.log(
        `[plugin:${id}] loaded v${manifest.version || "0"} (owner-approved host access)`,
      );
      return { ok: true, plugin: describeOne(dir), trusted: true };
    } catch (error) {
      state.error = String(error?.message || error);
      loaded.set(id, state);
      services.log(`[plugin:${id}] failed to load: ${state.error}`);
      return { ok: false, error: state.error };
    }
  }

  // A checked pack gets a warm worker (one process for every command and hook while it is in use); a full pool, or
  // a pack that was not checked, runs one isolated child per call as before.
  let spec = null;
  let run = null;
  if (poolEligible(manifest)) {
    try {
      spec = poolSpec(dir, manifest, id, services, workspaceRootOf(root, services));
      const info = await getPool().start(spec);
      run = { ok: true, tools: info.tools, commands: info.commands };
      state.pooled = true;
    } catch (error) {
      spec = null;
      if (error?.code === "START_FAILED" || error?.code === "START_TIMEOUT")
        run = { ok: false, error: String(error.message) };
      // POOL_FULL or a worker that would not spawn: one isolated run instead.
    }
  }
  if (!run) run = await runSandboxed(dir, manifest, id, services, null, null);
  if (!run.ok) {
    state.error = run.error;
    loaded.set(id, state);
    services?.log?.(`[plugin:${id}] failed to load: ${state.error}`);
    return { ok: false, error: state.error, sandboxed: true };
  }
  const call = (name, args) =>
    spec
      ? runPooled(
          spec,
          { op: "invoke", command: name, args: args ?? {} },
          manifest,
          id,
          services,
        ).catch((error) =>
          error?.code === "POOL_FULL"
            ? runSandboxed(dir, manifest, id, services, name, args)
            : { ok: false, error: String(error?.message || error) },
        )
      : runSandboxed(dir, manifest, id, services, name, args);
  state.spec = spec;
  // Registered names are real; a pooled plugin answers from its warm worker, any other invocation re-runs the plugin
  // in its own isolated child, so no plugin code ever lives in the main process.
  for (const name of run.commands || []) state.commands.set(name, (args) => call(name, args));
  for (const name of run.tools || [])
    state.tools.set(name, {
      meta: { sandboxed: true },
      handler: (args) => call(name, args),
    });
  discovered.set(id, { tools: [...state.tools.keys()], commands: [...state.commands.keys()] });
  loaded.set(id, state);
  services?.log?.(
    `[plugin:${id}] loaded v${manifest.version || "0"} (${state.pooled ? "sandboxed, warm worker" : "sandboxed"})`,
  );
  return { ok: true, plugin: describeOne(dir), sandboxed: true };
}

/** The workspace folder a plugin's data lives under: the services' own, else the roots'. */
function workspaceRootOf(rootOrRoots, services) {
  const roots = normalizeRoots(rootOrRoots);
  return (
    roots.workspaceRoot ||
    (typeof services?.workspaceRoot === "function" ? services.workspaceRoot() : null) ||
    null
  );
}

async function unload(id) {
  const state = loaded.get(id);
  if (!state) return { ok: true };
  for (const dispose of state.disposers) {
    try {
      dispose();
    } catch {
      /* a broken disposer must not block unloading */
    }
  }
  try {
    if (typeof state.module?.deactivate === "function")
      await watchdog(() => state.module.deactivate(), 5000, `plugin ${id} deactivate`);
  } catch {
    /* deactivate failures are logged by the caller */
  }
  if (state.pooled && runtime.pool) runtime.pool.close(poolKey(id), "unloaded");
  if (state.trusted && state.dir) clearRequireCache(state.dir);
  loaded.delete(id);
  return { ok: true };
}

function setEnabled(rootOrRoots, id, enabled) {
  const roots = normalizeRoots(rootOrRoots);
  const wanted = String(id || "");
  if (enabled && roots.workspaceRoot && roots.appRoot) ensureWorkspaceCopy(roots, wanted);
  let capOk = false;
  if (roots.workspaceRoot) {
    try {
      const capabilities = require("./capabilities.cjs");
      const listed = (capabilities.list(roots).items || []).filter(
        (item) => item.tree === "plugins",
      );
      const match = listed.find((item) => idsMatch(item, wanted));
      const capId =
        (match && match.id) ||
        (wanted.includes("/") ? wanted : `plugins/installed/${pluginSlug(wanted)}`);
      const cap = capabilities.setEnabled(
        { workspaceRoot: roots.workspaceRoot },
        capId,
        Boolean(enabled),
      );
      capOk = Boolean(cap.ok);
    } catch {
      capOk = false;
    }
  }
  const workspaceDir = roots.workspaceRoot ? findInRoot(roots.workspaceRoot, wanted) : null;
  if (workspaceDir) {
    const file = manifestPath(workspaceDir) || path.join(workspaceDir, "manifest.json");
    const manifest = readJson(file) || {
      id: pluginSlug(wanted),
      name: pluginSlug(wanted),
      version: "0.0.0",
    };
    manifest.enabled = Boolean(enabled);
    writeJson(file, manifest);
    if (!enabled) void unload(manifest.id || pluginSlug(wanted));
    return { ok: true, plugin: describeOne(workspaceDir) };
  }
  if (capOk) return { ok: true, id: wanted, enabled: Boolean(enabled) };
  return { ok: false, error: `Plugin "${id}" was not found.` };
}

function remove(rootOrRoots, id) {
  const roots = normalizeRoots(rootOrRoots);
  const wanted = String(id || "");
  const dir = roots.workspaceRoot
    ? findInRoot(roots.workspaceRoot, wanted)
    : findDir(rootOrRoots, wanted);
  if (!dir) return { ok: false, error: `Plugin "${id}" was not found.` };
  if (
    roots.appRoot &&
    containsPath(roots.appRoot, dir) &&
    !(roots.workspaceRoot && containsPath(roots.workspaceRoot, dir))
  ) {
    return {
      ok: false,
      error: "Shipped plugins stay in the catalog. Disable them instead of removing.",
    };
  }
  void unload(pluginSlug(wanted));
  fs.rmSync(dir, { recursive: true, force: true });
  return { ok: true, removed: id };
}

/** Install from a folder already on disk (copy) — no network access here. */
function install(root, sourceDir) {
  const dir = pluginsDir(root);
  if (!dir) return { ok: false, error: "No FRIDAY workspace is selected." };
  if (!sourceDir || !fs.existsSync(sourceDir)) {
    return { ok: false, error: "The selected plugin folder does not exist." };
  }
  const file = manifestPath(sourceDir);
  const manifest = file ? readJson(file) : null;
  if (!manifest?.id) return { ok: false, error: "The folder has no plugin manifest with an id." };
  const target = path.join(dir, manifest.id);
  fs.mkdirSync(dir, { recursive: true });
  fs.cpSync(sourceDir, target, { recursive: true });
  return { ok: true, plugin: describeOne(target) };
}

/** Start the plugin once, however many callers ask at the same time, and reuse it while it is up. */
function activate(root, id, services) {
  const live = loaded.get(id);
  if (live && !live.error) return Promise.resolve({ ok: true, reused: true });
  const running = activating.get(id);
  if (running) return running;
  const start = load(root, id, services)
    .catch((error) => ({ ok: false, error: String((error && error.message) || error) }))
    .finally(() => activating.delete(id));
  activating.set(id, start);
  return start;
}

const bound = (value) => (typeof value === "function" ? value() : value);

/**
 * Run `work` while the plugin is up. With a capability host bound, the host starts it (a governor job, one start per
 * plugin, a cap on live workers), counts the call as a lease and stops the plugin after its idle time; without one the
 * plugin is started on first use and stays up until it is unloaded.
 */
async function withActive(root, id, services, { reason, priority = "app" } = {}, work) {
  if (runtime.host) {
    let lease;
    try {
      lease = await runtime.host.ensure(id, { reason, priority });
    } catch (error) {
      return { ok: false, error: String(error?.message || error), code: error?.code };
    }
    try {
      return await work();
    } finally {
      lease.release();
    }
  }
  const started = await activate(root, id, services);
  if (!started.ok) return started;
  return work();
}

async function invoke(root, id, command, args, services) {
  const gate = await withActive(
    root,
    id,
    services,
    { reason: `onCommand:${command}`, priority: "app" },
    async () => {
      const state = loaded.get(id);
      const handler = state?.commands.get(command) || state?.tools.get(command)?.handler;
      if (!handler) return { ok: false, error: `Plugin "${id}" has no command "${command}".` };
      try {
        const limit = Number(state.manifest?.timeoutMs) || 30000;
        const value = state.trusted
          ? await watchdog(() => handler(args || {}), limit, `plugin ${id} ${command}`)
          : await handler(args || {});
        // A sandboxed handler already answers with the isolated run's envelope;
        // a trusted (owner-approved) handler returns its raw value.
        if (!state.trusted && value && typeof value === "object" && "ok" in value) {
          return value.ok
            ? { ok: true, result: value.result ?? null, sandboxed: true }
            : { ok: false, error: value.error, sandboxed: true };
        }
        return { ok: true, result: value };
      } catch (error) {
        return { ok: false, error: String(error?.message || error) };
      }
    },
  );
  return gate;
}

/** Every tool contributed by plugins, for the Brain's tool registry: the running ones, and the names the rest declared. */
function tools() {
  const out = [];
  for (const [id, state] of loaded) {
    for (const [name, tool] of state.tools) {
      out.push({ plugin: id, name, ...tool.meta });
    }
  }
  for (const [id, entry] of registered) {
    if (loaded.has(id)) continue;
    for (const name of entry.tools) out.push({ plugin: id, name, lazy: true });
  }
  return out;
}

/** How many plugin sandboxes start at once at boot. Each one waits on its own process, so one at a time left a
 * PC with twenty plugins loading for several seconds before FRIDAY called itself ready. */
const LOAD_CONCURRENCY = 4;

/**
 * Register what the manifest says, cheaply: the folder exists, the entry file exists. No plugin code is read or run and
 * no process starts; the plugin is started by its first command, tool or hook (activate) or by the capability host.
 */
function register(rootOrRoots, plugin) {
  const dir = plugin.path || findDir(rootOrRoots, plugin.id);
  if (!dir) return { ok: false, error: `Plugin "${plugin.id}" was not found.` };
  const file = manifestPath(dir);
  const manifest = file ? readJson(file) : null;
  if (!manifest) return { ok: false, error: `Plugin "${plugin.id}" has no readable manifest.` };
  const entryName = manifest.entry || "index.cjs";
  if (!fs.existsSync(path.join(dir, entryName))) {
    return { ok: false, error: `Plugin "${plugin.id}" entry is missing (${entryName}).` };
  }
  registered.set(plugin.id, {
    dir,
    trusted: wantsHostAccess(manifest),
    tools: knownNames(plugin.id, "tools", manifest.tools ?? plugin.tools),
    commands: knownNames(plugin.id, "commands", manifest.commands ?? plugin.commands),
    at: Date.now(),
  });
  return { ok: true, registered: true, lazy: true };
}

/** What a plugin asks for at start-up: only `onStartupFinished` is allowed to start anything at boot. */
const wantsStartup = (plugin) =>
  Array.isArray(plugin.activates) && plugin.activates.includes("onStartupFinished");

/**
 * Boot options from the start-up scheduler's tier policy: `pluginsLazy` (T0) means nothing starts at boot, otherwise
 * only the plugins that declared `onStartupFinished` start, at most `caps.spawn` at once.
 */
function bootOptions(policy = {}) {
  return {
    lazy: policy.pluginsLazy !== false,
    concurrency: Number(policy.caps?.spawn) > 0 ? Number(policy.caps.spawn) : LOAD_CONCURRENCY,
  };
}

/**
 * Register every enabled plugin at boot or after a workspace change. Registration reads manifests only (no code, no
 * process), so 10 or 1000 plugins cost the same few milliseconds each; `lazy: false` also starts the ones that
 * declared `onStartupFinished`. Results keep the plugin order.
 */
async function loadEnabled(rootOrRoots, services, options = {}) {
  const roots = normalizeRoots(rootOrRoots);
  const seen = new Set();
  const packs = roots.appRoot
    ? (require("./capabilities.cjs").list(roots).items || []).filter(
        (item) => item.tree === "plugins" && item.enabled,
      )
    : list(roots.workspaceRoot).filter((plugin) => plugin.enabled);
  const wanted = [];
  for (const plugin of packs) {
    const key = plugin.path || plugin.id;
    const slug = pluginSlug(plugin.id || plugin.path);
    if (seen.has(key) || seen.has(plugin.id) || (slug && seen.has(slug))) continue;
    seen.add(key);
    seen.add(plugin.id);
    if (slug) seen.add(slug);
    wanted.push(plugin);
  }
  const eager = options.lazy === false;
  const limit = Math.max(1, Math.floor(Number(options.concurrency)) || LOAD_CONCURRENCY);
  const results = new Array(wanted.length);
  let next = 0;
  const worker = async () => {
    while (next < wanted.length) {
      const at = next;
      next += 1;
      const plugin = wanted[at];
      let outcome;
      try {
        outcome = register(roots.appRoot ? roots : roots.workspaceRoot, plugin);
        if (outcome.ok && eager && wantsStartup(plugin)) {
          outcome = await activate(
            roots.appRoot ? roots : roots.workspaceRoot,
            plugin.id,
            services,
          );
        }
      } catch (error) {
        outcome = { ok: false, error: String((error && error.message) || error) };
      }
      results[at] = { id: plugin.id, ...outcome };
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, wanted.length) }, () => worker()));
  return results;
}

/* ------------------------------------------------------- hook registry */
// Real lifecycle moments FRIDAY already has. Do not invent hooks for events
// the app does not fire. Dispatch reuses this plugin host (sandbox by default,
// owner-approved host require() when granted) — not a second event bus.

const HOOKS = [
  "on-app-start",
  "on-app-quit",
  "on-turn-start",
  "on-turn-complete",
  "on-error",
  "on-idle",
  "on-skill-run",
  "on-file-change",
];
const HOOK_SET = new Set(HOOKS);
/** How many plugin sandboxes may start at once for one hook. */
const HOOK_CONCURRENCY = 4;
const INSIGHT_WARN_TTL_MS = 24 * 60 * 60 * 1000;

function canonicalHook(name) {
  const raw = String(name || "")
    .trim()
    .replace(/[_\s]+/g, "-");
  if (!raw) return null;
  const lower = raw.toLowerCase();
  if (HOOK_SET.has(lower)) return lower;
  const fromCamel = raw
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/_/g, "-")
    .toLowerCase();
  return HOOK_SET.has(fromCamel) ? fromCamel : null;
}

function hookCamel(hook) {
  return String(hook).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
}

function declaredHooks(source) {
  const raw = Array.isArray(source?.hooks) ? source.hooks : [];
  return [
    ...new Set(
      raw
        .map((entry) => canonicalHook(entry && typeof entry === "object" ? entry.hook : entry))
        .filter(Boolean),
    ),
  ];
}

/**
 * Optional filters of one hook of one plugin, from the manifest file: `hooks: [{ hook, when: { minIntervalMs,
 * pathGlob, onlyOnError } }]`. Read for the few plugins a dispatch is about to start, never for the whole library.
 */
function hookFilter(item, hook) {
  const manifest = readManifestFile(item.path);
  for (const entry of Array.isArray(manifest?.hooks) ? manifest.hooks : []) {
    if (entry && typeof entry === "object" && canonicalHook(entry.hook) === hook) {
      return entry.when && typeof entry.when === "object" ? entry.when : {};
    }
  }
  return {};
}

const lastRunAt = new Map();

/** Does this payload pass the plugin's own filters for the hook? (An unfiltered hook always passes.) */
function passesHookFilter(item, hook, payload, at) {
  const when = hookFilter(item, hook);
  if (when.onlyOnError && hook !== "on-error" && !(payload && payload.error)) return false;
  if (typeof when.pathGlob === "string" && when.pathGlob) {
    const file = String((payload && (payload.path || payload.file)) || "");
    if (file) {
      const escaped = when.pathGlob
        .replace(/[.+^${}()|[\]\\]/g, "\\$&")
        .replace(/\*\*/g, "\u0000")
        .replace(/\*/g, "[^/\\\\]*")
        .replace(/\u0000/g, ".*");
      if (!new RegExp(`^${escaped}$`, "i").test(file.replace(/\\/g, "/"))) return false;
    }
  }
  if (Number(when.minIntervalMs) > 0) {
    const key = `${item.id}:${hook}`;
    if (at - (lastRunAt.get(key) || 0) < Number(when.minIntervalMs)) return false;
    lastRunAt.set(key, at);
  }
  return true;
}

function inferHookRisk(item) {
  const explicit = String((item && item.risk) || "safe");
  if (explicit === "write" || explicit === "exec") return explicit;
  const perms = Array.isArray(item && item.permissions) ? item.permissions.map(String) : [];
  if (
    perms.some((perm) =>
      /shell\.|process\.|exec|\.cmd|electron|main-process|^host$|^node$/i.test(perm),
    )
  )
    return "exec";
  if (perms.some((perm) => /fs\.write|network|workspace\.write/i.test(perm))) return "write";
  return "safe";
}

function workspacePluginItems(workspaceRoot) {
  if (!workspaceRoot) return [];
  return list(workspaceRoot).map((plugin) => ({
    id: plugin.id,
    name: plugin.name,
    path: plugin.path,
    entry: plugin.entry,
    enabled: plugin.enabled,
    hooks: declaredHooks(plugin),
    permissions: Array.isArray(plugin.permissions) ? plugin.permissions : [],
    risk: inferHookRisk(plugin),
    origin: "workspace",
  }));
}

function catalogPluginItems(roots) {
  const capabilities = require("./capabilities.cjs");
  const report = capabilities.list(roots);
  return (report.items || [])
    .filter((item) => item.tree === "plugins")
    .map((item) => ({
      id: item.id,
      name: item.name,
      path: item.path,
      entry: item.entry || "index.cjs",
      enabled: Boolean(item.enabled),
      hooks: declaredHooks(item),
      permissions: Array.isArray(item.permissions) ? item.permissions : [],
      risk: inferHookRisk(item),
      origin: item.origin || "app",
    }));
}

/** Enabled (or allowDisabled) plugins that declare this hook, catalog first. */
function pluginsForHook(rootOrRoots, hook, allowDisabled, pluginId) {
  const roots = normalizeRoots(rootOrRoots);
  const wanted = canonicalHook(hook);
  if (!wanted) return [];
  const seen = new Set();
  const out = [];
  const push = (item) => {
    if (!item) return;
    const slug = pluginSlug(item.id || item.path);
    if (seen.has(item.id) || (item.path && seen.has(item.path)) || (slug && seen.has(slug))) return;
    if (pluginId && !idsMatch(item, pluginId)) return;
    seen.add(item.id);
    if (item.path) seen.add(item.path);
    if (slug) seen.add(slug);
    // Mark the catalog row even when it is disabled so a workspace copy with a
    // different id (manifest slug vs plugins/installed/<slug>) cannot fire after
    // the owner turned the pack off in capabilities.json.
    if (!allowDisabled && !item.enabled) return;
    if (!declaredHooks(item).includes(wanted)) return;
    out.push({ ...item, hook: wanted });
  };
  for (const item of catalogPluginItems(roots)) push(item);
  for (const item of workspacePluginItems(roots.workspaceRoot)) push(item);
  return out;
}

function entryFileOf(item) {
  if (!item || !item.path) return null;
  const declared = item.entry ? path.join(item.path, item.entry) : null;
  if (declared && fs.existsSync(declared)) return declared;
  for (const name of ["index.cjs", "index.js"]) {
    const file = path.join(item.path, name);
    if (fs.existsSync(file)) return file;
  }
  return null;
}

function pickHookFn(mod, hook) {
  if (!mod || typeof mod !== "object") return null;
  if (typeof mod[hook] === "function") return mod[hook];
  const camel = hookCamel(hook);
  if (typeof mod[camel] === "function") return mod[camel];
  return null;
}

function buildHookContext(item, services) {
  const dir = item.path;
  const id = item.id;
  const dummy = { tools: new Map(), commands: new Map(), disposers: [] };
  const ctx = buildContext(id, dir, readManifestFile(dir) || { id }, services || {}, dummy);
  const workspaceRoot =
    typeof services?.workspaceRoot === "function" ? services.workspaceRoot() : null;
  ctx.os = osSnapshot();
  ctx.workspace = {
    list: (rel = ".") => {
      if (!(item.permissions || []).includes("fs.read")) {
        throw new Error(`plugin ${id} has no fs.read permission`);
      }
      const target = path.resolve(workspaceRoot || dir, String(rel || "."));
      if (workspaceRoot && !containsPath(workspaceRoot, target)) {
        throw new Error("path escapes workspace");
      }
      return fs.readdirSync(target, { withFileTypes: true }).map((entry) => ({
        name: entry.name,
        directory: entry.isDirectory(),
      }));
    },
    exists: (rel) => {
      if (!(item.permissions || []).includes("fs.read")) {
        throw new Error(`plugin ${id} has no fs.read permission`);
      }
      try {
        const target = path.resolve(workspaceRoot || dir, String(rel || "."));
        if (workspaceRoot && !containsPath(workspaceRoot, target)) return false;
        return fs.existsSync(target);
      } catch {
        return false;
      }
    },
    stat: (rel) => {
      if (!(item.permissions || []).includes("fs.read")) {
        throw new Error(`plugin ${id} has no fs.read permission`);
      }
      const target = path.resolve(workspaceRoot || dir, String(rel || "."));
      if (workspaceRoot && !containsPath(workspaceRoot, target)) {
        throw new Error("path escapes workspace");
      }
      const info = fs.statSync(target);
      return { size: info.size, mtimeMs: info.mtimeMs, directory: info.isDirectory() };
    },
    readFile: (rel, maxBytes) => {
      if (!(item.permissions || []).includes("fs.read")) {
        throw new Error(`plugin ${id} has no fs.read permission`);
      }
      const target = path.resolve(workspaceRoot || dir, String(rel || "."));
      if (workspaceRoot && !containsPath(workspaceRoot, target)) {
        throw new Error("path escapes workspace");
      }
      const cap = Math.min(262144, Math.max(1, Number(maxBytes) || 65536));
      const buf = fs.readFileSync(target);
      const slice = buf.subarray(0, cap);
      return { bytes: slice.length, truncated: buf.length > cap, text: slice.toString("utf8") };
    },
    walk: (rel, opts) => {
      if (!(item.permissions || []).includes("fs.read")) {
        throw new Error(`plugin ${id} has no fs.read permission`);
      }
      if (!workspaceRoot) throw new Error("no workspace is selected");
      return walkWorkspace(workspaceRoot, rel || ".", opts || {});
    },
  };
  return ctx;
}

async function fireOneHook(item, hook, payload, services, roots, testRun = false) {
  const entryFile = entryFileOf(item);
  if (!entryFile) {
    return { ok: false, id: item.id, error: `Plugin "${item.id}" entry is missing.` };
  }
  const manifest = readManifestFile(item.path) || {
    id: item.id,
    entry: item.entry || "index.cjs",
    permissions: item.permissions || [],
  };
  let state = loaded.get(item.id) || loaded.get(path.basename(item.path));
  if (state?.trusted && state.module) {
    const fn = pickHookFn(state.module, hook);
    if (!fn) return { ok: false, id: item.id, error: `Plugin "${item.id}" has no hook "${hook}".` };
    try {
      const value = await watchdog(
        () => fn(payload || {}, buildHookContext(item, services)),
        Number(manifest.timeoutMs) || 30000,
        `plugin ${item.id} ${hook}`,
      );
      return { ok: true, id: item.id, result: value ?? null, trusted: true };
    } catch (error) {
      return { ok: false, id: item.id, error: String(error?.message || error) };
    }
  }
  // A checked pack answers a hook from its warm worker (started by the capability host when one is bound).
  if (!testRun && poolEligible(manifest)) {
    const piece = await withActive(
      roots.appRoot ? roots : roots.workspaceRoot,
      item.id,
      services,
      { reason: `onHook:${hook}`, priority: "background" },
      async () => {
        state = loaded.get(item.id);
        if (!state?.spec) return null;
        try {
          const run = await runPooled(
            state.spec,
            { op: "hook", hook, payload: payload || {} },
            manifest,
            item.id,
            services,
          );
          return run.ok
            ? { ok: true, id: item.id, result: run.result ?? null, sandboxed: true }
            : { ok: false, id: item.id, error: run.error, sandboxed: true };
        } catch (error) {
          // POOL_FULL and the like: the isolated run below answers instead.
          return error?.code === "TIMEOUT"
            ? { ok: false, id: item.id, error: String(error.message), sandboxed: true }
            : null;
        }
      },
    );
    if (piece && piece.id) return piece;
    if (piece && piece.ok === false)
      return { ok: false, id: item.id, error: piece.error, sandboxed: true };
    // null: the pool was full or had no worker for it, so one isolated run answers below.
  }
  const workspaceRoot = roots.workspaceRoot || roots.appRoot;
  // A test run keeps its files in a sub-folder, so pressing Test never changes a plugin's real counters.
  const realDir = dataDirFor(item.path, item.id, roots.workspaceRoot);
  const dataDir = testRun ? path.join(realDir, "__test__") : realDir;
  const run = await runSandboxed(item.path, manifest, item.id, services, null, null, {
    hook,
    payload: payload || {},
    workspaceRoot,
    dataDir,
  });
  if (!run.ok) return { ok: false, id: item.id, error: run.error, sandboxed: true };
  const done = { ok: true, id: item.id, result: run.result ?? null, sandboxed: true };
  if (testRun) done.insight = readJson(path.join(dataDir, "insight.json")) || null;
  return done;
}

/**
 * Call every enabled plugin that declared `hook`. Consequential (write/exec)
 * hooks must pass services.authorizeHook — the same tool-authority gate tools
 * and modules use. A plugin is not a bypass.
 */
async function dispatchNow(rootOrRoots, wanted, payload, options = {}) {
  const roots = normalizeRoots(rootOrRoots);
  const services = options.services || {
    workspaceRoot: () => roots.workspaceRoot,
    log: () => {},
    emit: () => {},
    on: () => () => {},
    kernel: async () => null,
  };
  if (typeof services.workspaceRoot !== "function") {
    services.workspaceRoot = () => roots.workspaceRoot;
  }
  const allowDisabled = Boolean(options.allowDisabled);
  const pluginId = String(options.pluginId || options.id || "").trim();
  const subscribersList = pluginsForHook(roots, wanted, allowDisabled, pluginId);
  const subscribers = subscribersList.length;
  let targets = subscribersList;
  const policy = hookPolicy(wanted);
  if (runtime.managed && policy.droppable && !pluginId && !options.test) {
    // A hook that fires often reaches a window of the subscribers each time, not all of them: with a hundred
    // subscribers every turn would otherwise start a hundred workers.
    const rt = hookRuntime(wanted);
    const cap = Math.max(1, Number(options.fanOutCap) || policy.fanOutCap);
    if (targets.length > cap) {
      targets = [...targets].sort((a, b) => String(a.id).localeCompare(String(b.id)));
      const from = rt.cursor % targets.length;
      rt.cursor = (from + cap) % targets.length;
      targets = [...targets, ...targets].slice(from, from + cap);
    }
    const at = Date.now();
    const before = targets.length;
    targets = targets.filter((item) => passesHookFilter(item, wanted, payload || {}, at));
    rt.stats.filtered += before - targets.length;
  }
  if (pluginId && !targets.length) {
    return {
      ok: false,
      error: `Plugin "${pluginId}" is not installed or does not declare hook "${wanted}".`,
      hook: wanted,
      fired: [],
    };
  }
  const fireTarget = async (item) => {
    const risk = inferHookRisk(item);
    if (risk !== "safe") {
      if (
        typeof options.authorizeHook === "function" ||
        typeof services.authorizeHook === "function"
      ) {
        const authorize = options.authorizeHook || services.authorizeHook;
        let allowed = false;
        try {
          const decision = await authorize({
            id: item.id,
            name: item.name,
            hook: wanted,
            risk,
            permissions: item.permissions,
            payload: payload || {},
          });
          allowed =
            decision === true || (decision && decision.ok !== false && decision.granted !== false);
        } catch (error) {
          return {
            ok: false,
            id: item.id,
            denied: true,
            risk,
            error: String(error?.message || error),
          };
        }
        if (!allowed) {
          return {
            ok: false,
            id: item.id,
            denied: true,
            risk,
            error: `Plugin hook "${wanted}" on "${item.id}" was not approved.`,
          };
        }
      } else {
        return {
          ok: false,
          id: item.id,
          denied: true,
          risk,
          error: `Plugin hook "${wanted}" on "${item.id}" needs owner approval (${risk}).`,
        };
      }
    }
    return {
      ...(await fireOneHook(item, wanted, payload || {}, services, roots, Boolean(options.test))),
      risk,
    };
  };
  // Plugins start in small batches, not one after another: each one is its own sandbox process, and a
  // library of useful plugins must not make every turn wait for the sum of their start-up times.
  const fired = new Array(targets.length);
  let cursor = 0;
  const worker = async () => {
    while (cursor < targets.length) {
      const index = cursor++;
      fired[index] = await fireTarget(targets[index]);
    }
  };
  const width = Math.max(1, Number(options.concurrency) || policy.concurrency || HOOK_CONCURRENCY);
  await Promise.all(Array.from({ length: Math.min(width, targets.length) }, worker));
  hookRuntime(wanted).stats.fired += fired.length;
  return {
    ok: fired.every((row) => row.ok || row.denied),
    hook: wanted,
    fired,
    skipped: Math.max(0, subscribers - fired.length),
  };
}

/* ------------------------------------------------------- hook scheduler */
// A hook that fires often (a turn, an error, a file change) must not start a process per subscriber every time.
// Each hook has a policy: `coalesceMs` (calls inside the window join one trailing call with the payloads as a batch),
// `minGapMs` (calls closer than this are dropped), `maxConcurrent` (dispatches of this hook at once), `droppable`
// (may be skipped or merged: a turn event yes, app start and quit no) and `fanOutCap` (how many subscribers one
// dispatch reaches, a rotating window). A droppable hook also waits while the PC is busy (the gate: loop lag, memory
// pressure, a voice turn or a generation running). A named plugin (the Test button) and a non-droppable hook run at once.

const HOOK_POLICY = {
  "on-app-start": { droppable: false },
  "on-app-quit": { droppable: false },
  "on-turn-start": { droppable: true, coalesceMs: 250, minGapMs: 0, maxConcurrent: 1 },
  "on-turn-complete": { droppable: true, coalesceMs: 250, minGapMs: 0, maxConcurrent: 1 },
  "on-error": { droppable: true, coalesceMs: 1000, minGapMs: 0, maxConcurrent: 1 },
  "on-idle": { droppable: true, coalesceMs: 0, minGapMs: 30_000, maxConcurrent: 1 },
  "on-skill-run": { droppable: true, coalesceMs: 250, minGapMs: 0, maxConcurrent: 1 },
  "on-file-change": { droppable: true, coalesceMs: 1000, minGapMs: 0, maxConcurrent: 1 },
};
const DEFAULT_FAN_OUT = 8;
const MAX_BATCH = 50;
const hookStates = new Map();
let hookPolicyOverride = {};

function hookPolicy(hook) {
  const base = HOOK_POLICY[hook] || { droppable: false };
  const own = hookPolicyOverride[hook] || {};
  return {
    droppable: false,
    coalesceMs: 0,
    minGapMs: 0,
    maxConcurrent: HOOK_CONCURRENCY,
    fanOutCap: DEFAULT_FAN_OUT,
    concurrency: null,
    ...base,
    ...own,
  };
}

function hookRuntime(hook) {
  let rt = hookStates.get(hook);
  if (!rt) {
    rt = {
      lastAt: 0,
      inFlight: 0,
      cursor: 0,
      pending: [],
      timer: null,
      last: null,
      stats: { fired: 0, dropped: 0, coalesced: 0, deferred: 0, filtered: 0 },
    };
    hookStates.set(hook, rt);
  }
  return rt;
}

/** Why a droppable hook should wait right now, or null. */
function hookDeferral(options) {
  try {
    const gate = options?.defer || runtime.hookGate;
    const why = typeof gate === "function" ? gate() : null;
    return why ? String(why === true ? "busy" : why) : null;
  } catch {
    return null;
  }
}

async function dispatch(rootOrRoots, hook, payload, options = {}) {
  const wanted = canonicalHook(hook);
  if (!wanted) {
    return {
      ok: false,
      error: `Unknown plugin hook "${hook}".`,
      hook: String(hook || ""),
      fired: [],
    };
  }
  const policy = hookPolicy(wanted);
  const direct =
    !runtime.managed ||
    !policy.droppable ||
    options.test ||
    options.pluginId ||
    options.id ||
    options.force;
  if (direct) return dispatchNow(rootOrRoots, wanted, payload, options);

  const rt = hookRuntime(wanted);
  const now = Date.now();
  const reason = hookDeferral(options);
  if (reason) {
    rt.stats.deferred += 1;
    return { ok: true, hook: wanted, fired: [], skipped: 0, deferred: reason };
  }
  if (rt.inFlight >= policy.maxConcurrent) {
    rt.stats.dropped += 1;
    return { ok: true, hook: wanted, fired: [], skipped: 0, dropped: true };
  }
  const windowMs = Math.max(policy.coalesceMs, policy.minGapMs);
  if (windowMs > 0 && rt.lastAt && now - rt.lastAt < windowMs) {
    if (policy.coalesceMs > 0) {
      rt.stats.coalesced += 1;
      if (rt.pending.length < MAX_BATCH) rt.pending.push(payload || {});
      rt.last = { rootOrRoots, options };
      if (!rt.timer) {
        rt.timer = setTimeout(
          () => {
            rt.timer = null;
            const batch = rt.pending.splice(0, rt.pending.length);
            const ctx = rt.last;
            if (!batch.length || !ctx || hookDeferral(ctx.options)) return;
            void dispatch(
              ctx.rootOrRoots,
              wanted,
              {
                ...batch[batch.length - 1],
                batch,
                count: batch.length,
              },
              ctx.options,
            ).catch(() => undefined);
          },
          Math.max(1, windowMs - (now - rt.lastAt)),
        );
        if (rt.timer.unref) rt.timer.unref();
      }
      return { ok: true, hook: wanted, fired: [], skipped: 0, coalesced: true };
    }
    rt.stats.dropped += 1;
    return { ok: true, hook: wanted, fired: [], skipped: 0, dropped: true };
  }
  rt.lastAt = now;
  rt.inFlight += 1;
  try {
    return await dispatchNow(rootOrRoots, wanted, payload, options);
  } finally {
    rt.inFlight -= 1;
  }
}

/** What the hook scheduler did: for the status line and the tests. */
function hookStats() {
  const out = {};
  for (const [hook, rt] of hookStates) out[hook] = { ...rt.stats, pending: rt.pending.length };
  return out;
}

/**
 * A plugin that has something worth saying writes `insight.json` into its own data folder:
 * { level: "info" | "good" | "warn", title, text, metrics?, at }. This reads them all, so the Plugins page and
 * FRIDAY herself can show what the plugins noticed without opening any plugin's files by hand.
 */
function insights(rootOrRoots) {
  const roots = normalizeRoots(rootOrRoots);
  const out = [];
  if (!roots.workspaceRoot) return out;
  const items = list(rootOrRoots);
  for (const item of Array.isArray(items) ? items : []) {
    const dir = dataDirFor(item.path, item.id, roots.workspaceRoot);
    const file = path.join(dir, "insight.json");
    let raw = null;
    try {
      raw = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      continue;
    }
    if (!raw || typeof raw !== "object") continue;
    let level = ["info", "good", "warn"].includes(raw.level) ? raw.level : "info";
    // A warning nobody refreshed for a day is history, not news: show it as plain info.
    if (level === "warn" && Date.now() - (Number(raw.at) || 0) > INSIGHT_WARN_TTL_MS)
      level = "info";
    out.push({
      id: item.id,
      name: item.name,
      enabled: Boolean(item.enabled),
      level,
      title: String(raw.title || item.name).slice(0, 120),
      text: String(raw.text || "").slice(0, 600),
      metrics: raw.metrics && typeof raw.metrics === "object" ? raw.metrics : {},
      at: Number(raw.at) || 0,
    });
  }
  const rank = { warn: 0, info: 1, good: 2 };
  return out.sort((a, b) => rank[a.level] - rank[b.level] || b.at - a.at);
}

/* ------------------------------------------------------- capability host */

/** The registry record the capability host reads for one plugin (manifest facts; the host keeps the runtime state). */
function hostRecord(id) {
  const roots = bound(runtime.roots) || {};
  const dir = findDir(roots, id);
  if (!dir) return null;
  const manifest = readManifestFile(dir);
  if (!manifest) return null;
  const live = loaded.get(id);
  return {
    id,
    kind: "plugin",
    enabled: catalogEnabled(roots, id, manifest.enabled !== false),
    runnable: Boolean(fs.existsSync(path.join(dir, manifest.entry || "index.cjs"))),
    trusted: live ? Boolean(live.trusted) : wantsHostAccess(manifest),
    startupTimeoutMs: Number(manifest.startupTimeoutMs) || undefined,
  };
}

/** How the host starts and stops a plugin: start is the one activation, stop is unload (and the worker closes with it). */
const hostDriver = {
  async start(rec) {
    const started = await activate(bound(runtime.roots), rec.id, runtime.services);
    if (!started.ok) throw new Error(started.error || `plugin ${rec.id} did not start`);
    return rec.id;
  },
  async stop(rec) {
    await unload(rec.id);
  },
  async abort(rec) {
    if (runtime.pool) runtime.pool.close(poolKey(rec.id), "startup-timeout");
    await unload(rec.id);
  },
};

/**
 * Wire the capability host (electron/capability-host.cjs): `host` owns idle stops, caps and the kill switch,
 * `roots` and `services` are what a start needs (roots may be a function), `poolMax` bounds the warm workers,
 * `hookGate()` returns a reason while background work must wait (loop lag, memory pressure, a voice turn).
 * The host's registry is `hostRegistry`, its driver for kind "plugin" is `hostDriver`.
 */
function bindHost({ host, roots, services, poolMax, hookGate } = {}) {
  runtime.managed = true;
  runtime.host = host || null;
  runtime.roots = roots ?? runtime.roots;
  runtime.services = services ?? runtime.services;
  if (Number.isFinite(poolMax)) runtime.poolMax = poolMax;
  if (hookGate !== undefined) runtime.hookGate = hookGate;
}

const hostRegistry = { get: (id) => hostRecord(String(id || "")) };

/** The kill switch and quit: hook timers cleared, every plugin stopped, every worker killed. */
async function stopAll(why = "stop-everything") {
  for (const rt of hookStates.values()) {
    if (rt.timer) clearTimeout(rt.timer);
    rt.timer = null;
    rt.pending.length = 0;
  }
  if (runtime.pool) runtime.pool.closeAll(why);
  await Promise.all([...loaded.keys()].map((id) => unload(id)));
  if (runtime.pool && typeof runtime.pool.whenStopped === "function")
    await runtime.pool.whenStopped();
  return { ok: true };
}

/** Close pooled workers idle past `idleMs` when no capability host is bound (with one, the host stops them). */
function sweepIdle(now = Date.now(), idleMs = 60_000) {
  return runtime.pool && !runtime.host ? runtime.pool.sweep(now, idleMs) : [];
}

/** What is registered and what is running, for governor:status and the tests. */
function status() {
  return {
    registered: registered.size,
    active: [...loaded.keys()],
    activating: [...activating.keys()],
    pool: runtime.pool ? runtime.pool.stats() : { live: 0, cap: runtime.poolMax ?? 2 },
    hooks: hookStats(),
  };
}

/** Forget runtime state (tests and a workspace switch). Running plugins are not touched: use stopAll for that. */
function resetRuntime() {
  registered.clear();
  discovered.clear();
  lastRunAt.clear();
  for (const rt of hookStates.values()) if (rt.timer) clearTimeout(rt.timer);
  hookStates.clear();
  hookPolicyOverride = {};
  runtime.host = null;
  runtime.roots = null;
  runtime.services = null;
  runtime.pool = null;
  runtime.poolMax = null;
  runtime.hookGate = null;
  runtime.managed = false;
}

/** Tests: replace the worker pool (a fake) or a hook's policy. */
function configureForTests({ pool, hookPolicies } = {}) {
  if (pool) runtime.pool = pool;
  if (hookPolicies) hookPolicyOverride = hookPolicies;
}

module.exports = {
  insights,
  HOOKS,
  canonicalHook,
  declaredHooks,
  inferHookRisk,
  list,
  load,
  unload,
  reload: load,
  setEnabled,
  remove,
  install,
  invoke,
  tools,
  loadEnabled,
  activate,
  register,
  bootOptions,
  bindHost,
  hostRegistry,
  hostDriver,
  stopAll,
  sweepIdle,
  status,
  hookStats,
  hookPolicy,
  resetRuntime,
  configureForTests,
  pluginsDir,
  dispatch,
  pluginsForHook,
  idsMatch,
  dataDirFor,
  checkUpdates,
  declaredGithubSource,
  comparePluginVersions,
};
