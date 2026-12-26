/**
 * FRIDAY · the plugin host (main process).
 *
 * A plugin is a folder with a plugin.json (what it hears, what it may do, what it offers) and an entry file. It never
 * runs in this process: it runs in a closed one (plugin-harness.cjs), and everything it wants from FRIDAY is asked here
 * and decided here (plugin-broker.cjs).
 *
 *   which     capabilities.cjs lists the plugins and their switches (config/capabilities.json). A shipped one runs from
 *             the app folder. One the owner added runs only as the exact files that passed their check or that he
 *             switched on himself (tool-lifecycle.cjs mayRun); from its own words FRIDAY believes nothing.
 *   what for  plugin-permissions.cjs is the one table of permissions, plugin-events.cjs the one table of events. What
 *             changes something or shows the owner's own things waits for his yes (plugin-store.cjs grants).
 *   when      plugin-queue.cjs brings events: one line per plugin, batches, no event lost, nothing while the PC is busy.
 *             A turn never waits for a plugin.
 *   where     the shipped plugins share one warm worker, an added one has its own (plugin-pool.cjs).
 *
 * Stop everything ends every plugin, forgets what waited, and refuses anything new until the owner resumes.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { lazyModule } = require("./lazy-module.cjs");
const { resolveFolder } = require("./workspace.cjs");
const permissions = require("./plugin-permissions.cjs");
const events = require("./plugin-events.cjs");

const capabilities = lazyModule(() => require("./capabilities.cjs"));
const dataMigrations = lazyModule(() => require("./data-migrations.cjs"));
const legacyItems = lazyModule(() => require("./legacy-items.cjs"));
const toolLifecycle = lazyModule(() => require("./tool-lifecycle.cjs"));
const toolPack = lazyModule(() => require("./tool-pack.cjs"));
const trust = lazyModule(() => require("./capability-trust.cjs"));
const store = lazyModule(() => require("./plugin-store.cjs"));
const harness = lazyModule(() => require("./plugin-harness.cjs"));
const sandbox = lazyModule(() => require("./sandbox.cjs"));

const { HOOKS, canonicalHook } = events;
const MANIFEST_NAMES = ["plugin.json", "manifest.json"];
const DEFAULT_TIMEOUT_MS = 30_000;

// id -> { item, tools:Map, commands:Map, trusted, module, error }
const loaded = new Map();
// id -> what boot registered from the manifest alone (no code ran, no process started)
const registered = new Map();
// id -> the one activation in flight (a start is shared by every caller)
const activating = new Map();
// id -> the tool and command names the plugin showed the last time it ran; kept after its worker stopped
const discovered = new Map();
// id -> { fails, until, error } of the events of a plugin that keeps failing
const strikes = new Map();
// id -> { at, ok, hook, error } of its last event run, for the page
const lastRuns = new Map();

/** What can be wired from outside: the capability host that owns idle stops, the worker pool, the hook gate. */
const runtime = {
  host: null,
  roots: null,
  services: null,
  pool: null,
  poolMax: null,
  hookGate: null,
  managed: false,
  /** FRIDAY is closing: nothing starts any more. */
  closing: false,
  /** Goes up with every stop, so work that was under way knows it. */
  epoch: 0,
  broker: null,
  brokerFor: null,
  brokerRoot: null,
  queue: null,
};

const isPlain = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const fail = (error, extra = {}) => ({ ok: false, error, ...extra });
const messageOf = (error) => String((error && error.message) || error);
const bound = (value) => (typeof value === "function" ? value() : value);

const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return null;
  }
};

/* --------------------------------------------------------- roots and names */

function pluginsDir(root) {
  if (!root) return null;
  return resolveFolder(root, "plugins") || path.join(root, "plugins");
}

function normalizeRoots(rootOrRoots) {
  if (isPlain(rootOrRoots))
    return {
      appRoot: rootOrRoots.appRoot || null,
      workspaceRoot: rootOrRoots.workspaceRoot || rootOrRoots.root || null,
    };
  return { appRoot: null, workspaceRoot: rootOrRoots || null };
}

function pluginSlug(id) {
  const parts = String(id || "")
    .split("#")[0]
    .replace(/\\/g, "/")
    .split("/")
    .filter(Boolean);
  return parts[parts.length - 1] || String(id || "");
}

/** Does `wanted` (an id, a folder name, a folder) mean this plugin? A full id never means a plugin of another segment. */
function idsMatch(item, wanted) {
  if (!wanted) return true;
  if (!item) return false;
  const w = String(wanted);
  if (item.id === w || item.path === w) return true;
  if (/^plugins\/[^/]+\/[^/]+$/.test(w)) return false;
  const slug = pluginSlug(w);
  return Boolean(slug) && (pluginSlug(item.id) === slug || path.basename(item.path || "") === slug);
}

/** Plugins whose saved data still lies under the bare name, because it could not be copied yet (adoptData). */
const waitingData = new Map();

/** A plugin's files live in the workspace whether it is shipped or added, so the app folder is never written. */
function dataDirFor(pluginDir, pluginId, workspaceRoot) {
  if (workspaceRoot && waitingData.has(`${workspaceRoot}|${pluginId}`))
    return waitingData.get(`${workspaceRoot}|${pluginId}`);
  const own = require("./capability-kinds.cjs").dataPath(pluginId);
  if (workspaceRoot && own) {
    // A plugin of the owner's own that has the name of a shipped one had its folder first; the shipped one takes another
    // and stays with it.
    const slug = pluginSlug(pluginId);
    const beside = path.join(workspaceRoot, "plugins", "data", `core__${slug}`);
    if (
      pluginId === `plugins/core/${slug}` &&
      (fs.existsSync(beside) || legacyItems.isHisOwn(workspaceRoot, pluginId, pluginDir))
    )
      return beside;
    return path.join(workspaceRoot, own);
  }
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

/* ------------------------------------------------------ what a plugin says */

const NAME = /^[A-Za-z][\w.:-]{0,59}$/;
const oneLine = (value, max) =>
  String(value ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
const listOfText = (value, max) =>
  (Array.isArray(value) ? value : [])
    .map((entry) => oneLine(entry, 120))
    .filter(Boolean)
    .slice(0, max);
const RISKS = new Set(["safe", "write", "exec"]);

/** A tool or command as plugin.json declares it: a plain name, or `{name, summary, risk, params, example, …}`. */
function readDoor(raw, fallbackRisk) {
  const row = typeof raw === "string" ? { name: raw } : isPlain(raw) ? raw : {};
  const name = String(row.name || "").trim();
  if (!NAME.test(name)) return null;
  const params =
    isPlain(row.params) || isPlain(row.parameters) ? row.params || row.parameters : null;
  return {
    name,
    label: oneLine(row.label || row.title || name, 60),
    summary: oneLine(row.summary || row.description, 300),
    // A tier can be raised by the plugin itself, never lowered below what its permissions call for.
    risk: permissions.higher(RISKS.has(row.risk) ? row.risk : "safe", fallbackRisk),
    params,
    example: isPlain(row.example) ? row.example : null,
    phrases: listOfText(row.phrases, 20),
    keywords: listOfText(row.keywords, 30),
    private: row.private === true,
    ...(row.approvalPrompt ? { approvalPrompt: oneLine(row.approvalPrompt, 300) } : {}),
  };
}

const factsCache = new Map();

/** Everything FRIDAY reads from a plugin.json, in one shape and with today's words for old ones. */
function readFacts(manifest) {
  const m = isPlain(manifest) ? manifest : {};
  const asked = permissions.canonicalList(m.permissions);
  const risk = permissions.riskOf(asked);
  const hooks = [];
  const unknownHooks = [];
  for (const entry of Array.isArray(m.hooks) ? m.hooks : []) {
    const name = isPlain(entry) ? entry.hook : entry;
    const hook = canonicalHook(name);
    if (!hook) unknownHooks.push(oneLine(name, 60));
    else if (!hooks.some((one) => one.hook === hook))
      hooks.push({ hook, when: isPlain(entry) && isPlain(entry.when) ? entry.when : {} });
  }
  // What a tool of a plugin may do itself is close it to its own folder; what it asks of FRIDAY is weighed there.
  const doorRisk = permissions.riskOf(
    asked.filter((name) => ["network", "shell", "host"].includes(name) || !permissions.known(name)),
  );
  const doors = (list) => {
    const out = new Map();
    for (const raw of Array.isArray(list) ? list.slice(0, 60) : []) {
      const door = readDoor(raw, doorRisk);
      if (door && !out.has(door.name)) out.set(door.name, door);
    }
    return [...out.values()];
  };
  return {
    manifest: m,
    api: Number(m.api) >= 2 ? 2 : 1,
    permissions: asked,
    risk,
    doorRisk,
    wantsYes: permissions.wantsYes(asked) || (Array.isArray(m.uses) && m.uses.length > 0),
    uses: listOfText(m.uses, 40),
    hooks,
    unknownHooks,
    tools: doors(m.tools),
    commands: doors(m.commands),
    schedule: Array.isArray(m.schedule) ? m.schedule : [],
    timeoutMs: Math.min(120_000, Math.max(50, Number(m.timeoutMs) || DEFAULT_TIMEOUT_MS)),
  };
}

function factsOf(item) {
  const file = item.manifestFile || (item.path && manifestPath(item.path));
  if (!file) return readFacts(null);
  let stamp = item.manifestHash || "";
  if (!stamp) {
    const stat = fs.statSync(file, { throwIfNoEntry: false });
    stamp = stat ? `${stat.size}:${stat.mtimeMs}` : "";
  }
  const hit = factsCache.get(file);
  if (hit && hit.stamp === stamp) return hit.facts;
  const facts = readFacts(readJson(file));
  if (factsCache.size > 2000) factsCache.clear();
  factsCache.set(file, { stamp, facts });
  return facts;
}

const declaredHooks = (source) => readFacts({ hooks: source?.hooks }).hooks.map((one) => one.hook);

/** The tier of a plugin: what its permissions call for, raised by what it says and by what its code was read as. */
function inferHookRisk(item) {
  const said = RISKS.has(item?.risk) ? item.risk : "safe";
  return permissions.higher(said, permissions.riskOf(item?.permissions));
}

/* ------------------------------------------------------------ the catalogue */

const isShipped = (item) => (item.origin || "app") === "app";
const wantsHostAccess = (facts) => facts.permissions.includes("host");

/**
 * One plugin as this host works with it. `granted` is the owner's yes to exactly what it asks for. `hears` lets it follow
 * its events: with that yes, or as FRIDAY's own plugin whose permissions show and change nothing private. Without the yes
 * its safe tool actions work and every changing one is refused by the broker and the gate.
 */
function hold(item, workspaceRoot) {
  const facts = factsOf(item);
  const shipped = isShipped(item);
  const code = shipped || !facts.wantsYes ? "" : codeHash(item);
  const granted =
    Boolean(workspaceRoot) &&
    (store.isGranted(workspaceRoot, item.id, facts.manifest, code) ||
      (shipped && onlyReads(item, facts, workspaceRoot)));
  return {
    id: item.id,
    slug: pluginSlug(item.id || item.path),
    name: item.name || pluginSlug(item.id),
    path: item.path,
    entry: item.entry || facts.manifest.entry || "index.cjs",
    enabled: Boolean(item.enabled),
    shipped,
    facts,
    codeHash: code,
    risk: inferHookRisk({ risk: item.risk, permissions: facts.permissions }),
    granted,
    hears: granted || (shipped && !permissions.wantsYes(facts.permissions)),
    dataDir: dataDirFor(item.path, item.id, workspaceRoot),
  };
}

/**
 * FRIDAY's own plugin that asks for no permission with a question and names only tool actions that read: it works like
 * the tools themselves, which read without asking. An added plugin always asks.
 */
function onlyReads(item, facts, workspaceRoot) {
  if (!facts.uses.length || permissions.wantsYes(facts.permissions)) return false;
  const appRoot = path.resolve(item.path, "..", "..", "..");
  const listing = capabilities.list({ appRoot, workspaceRoot });
  let safe = readers.get(listing);
  if (!safe) {
    safe = new Set(
      (listing.items || [])
        .filter((one) => one.tree === "tools" && one.origin !== "workspace")
        .flatMap((one) =>
          (one.actions || [])
            .filter((action) => action.effectiveRisk === "safe")
            .map((action) => `${one.id}#${action.name}`),
        ),
    );
    readers.set(listing, safe);
  }
  return facts.uses.every((id) => safe.has(id));
}
/** The actions that only read, once for each listing. */
const readers = new WeakMap();

/** The hash of an added plugin's files, so a yes the owner gave holds for the code he gave it to. */
function codeHash(item) {
  try {
    return toolLifecycle.diskState(item.path, { id: item.id }).sha256 || packHash(item.path);
  } catch {
    return packHash(item.path);
  }
}
function packHash(dir) {
  const read = toolPack.readPackFiles(dir, { tree: "plugins" });
  return read.ok
    ? toolPack.packHash(readJson(manifestPath(dir) || "") || {}, read.files, { tree: "plugins" })
    : "unreadable";
}

function catalogItems(roots) {
  if (!roots.workspaceRoot && !roots.appRoot) return [];
  return (capabilities.list(roots).items || []).filter((item) => item.tree === "plugins");
}

/** One plugin of the catalogue by its id, its folder name or an old id (`aliases`), or null. */
function findItem(roots, id) {
  const wanted = String(id || "").split("#")[0];
  if (!wanted) return null;
  const items = catalogItems(roots);
  return (
    items.find((item) => item.id === wanted) ||
    items.find((item) => idsMatch(item, wanted)) ||
    items.find((item) =>
      aliasesOf(item).some((alias) => alias === wanted || pluginSlug(alias) === wanted),
    ) ||
    null
  );
}
const aliasesOf = (item) => {
  const list = Array.isArray(item.aliases) ? item.aliases : factsOf(item).manifest.aliases;
  return listOfText(Array.isArray(list) ? list : [], 200);
};

/** The plugin of an id. The index answers a full id of a running FRIDAY; anything else reads the catalogue. */
const find = (rootOrRoots, id) => {
  const roots = normalizeRoots(rootOrRoots);
  if (runtime.managed) {
    const hit = indexOf(roots).byId.get(String(id || ""));
    if (hit) return hit;
  }
  const item = findItem(roots, id);
  return item ? hold(item, roots.workspaceRoot) : null;
};

/** The workspace folder a plugin's data lives under: the roots', else the services' own. */
function workspaceRootOf(rootOrRoots, services) {
  return (
    normalizeRoots(rootOrRoots).workspaceRoot ||
    (typeof services?.workspaceRoot === "function" ? services.workspaceRoot() : null) ||
    null
  );
}

/** Why an added plugin may not run as it is on disk, or null. The bytes that passed are the bytes that run. */
function mayNotRun(roots, plugin, { allowDisabled = false, test = false } = {}) {
  if (plugin.shipped)
    return plugin.enabled || allowDisabled
      ? null
      : fail(`“${plugin.name}” is turned off.`, { disabled: true });
  const may = toolLifecycle.mayRun(roots, plugin.id, { allowDisabled, test, dir: plugin.path });
  if (may.ok) return null;
  const { ok, error, disabled, changed, draft, untested } = may;
  return Object.fromEntries(
    Object.entries({ ok, error, disabled, changed, draft, untested }).filter(
      ([, value]) => value !== undefined,
    ),
  );
}

const HALTED = "Stop everything is on, so the plugin was not run. Resume FRIDAY to run it.";
/** Is Stop everything on? A state that cannot be read counts as on. */
function halted(services) {
  if (runtime.closing) return true;
  try {
    if (typeof services?.isHalted === "function" && services.isHalted() === true) return true;
    if (services !== runtime.services && typeof runtime.services?.isHalted === "function")
      return runtime.services.isHalted() === true;
    return false;
  } catch {
    return true;
  }
}

/* ------------------------------------------------------------ list for pages */

/** Tool or command names from the manifest or, failing that, from the last run. */
function knownNames(id, field, facts) {
  const names = facts[field].map((door) => door.name);
  return names.length ? names : [...(discovered.get(id)?.[field] || [])];
}

/** inactive (registered, nothing running) | active | failed. The capability host reports idle time and the worker. */
function stateOf(id, live) {
  if (live) return live.error ? "failed" : "active";
  return activating.has(id) ? "activating" : "inactive";
}

/** The switches a plugin's events need, that are off: the page offers them as one click. */
function missingSenses(facts, services) {
  const on = services?.senseOn || runtime.services?.senseOn;
  const out = [];
  for (const { hook } of facts.hooks) {
    const { sense } = events.EVENTS[hook];
    if (!sense || out.some((one) => one.id === sense)) continue;
    if (typeof on !== "function" || on(sense) !== true)
      out.push({ kind: "sense", id: sense, label: SENSE_LABELS[sense] || sense, hook });
  }
  return out;
}
const SENSE_LABELS = {
  senseForeground: "Foreground window",
  senseIdle: "Idle",
  senseLock: "Lock and unlock",
  sensePower: "Power",
  senseNetwork: "Network",
  senseCalendar: "Calendar",
  senseClipboard: "Clipboard",
  senseDownloads: "Downloads",
  senseMeeting: "Calls and meetings",
};

function list(rootOrRoots, services) {
  const roots = normalizeRoots(rootOrRoots);
  return catalogItems(roots)
    .map((item) => {
      const plugin = hold(item, roots.workspaceRoot);
      const { facts } = plugin;
      const live = loaded.get(item.id);
      const paused = strikes.get(item.id);
      return withUpdateFields(
        {
          id: item.id,
          name: item.name,
          version: item.version || null,
          description: item.description || item.summary || "",
          entry: plugin.entry,
          api: facts.api,
          risk: plugin.risk,
          permissions: facts.permissions,
          permissionInfo: permissions.describe(facts.permissions),
          uses: facts.uses,
          granted: plugin.granted,
          needsGrant: facts.wantsYes && !plugin.granted,
          needs: missingSenses(facts, services),
          hooks: facts.hooks.map((one) => one.hook),
          hookProblems: hookProblems(facts),
          schedule: facts.schedule,
          enabled: Boolean(item.enabled),
          loaded: Boolean(live),
          state: stateOf(item.id, live),
          tools: live ? [...live.tools.keys()] : knownNames(item.id, "tools", facts),
          commands: live ? [...live.commands.keys()] : knownNames(item.id, "commands", facts),
          toolInfo: facts.tools,
          commandInfo: facts.commands,
          error: live?.error || paused?.error || null,
          paused: Boolean(paused && paused.until > Date.now()),
          lastRun: lastRuns.get(item.id) || null,
          path: item.path,
          manifestFile: item.manifestFile || null,
          origin: item.origin || "app",
        },
        facts.manifest,
      );
    })
    .sort((a, b) => (roots.appRoot ? 0 : a.name.localeCompare(b.name)));
}

const hookProblems = (facts) => [
  ...facts.unknownHooks.map((name) => `FRIDAY has no event “${name}”.`),
  ...facts.hooks.map(({ hook }) => events.deniedEvent(hook, facts.permissions)).filter(Boolean),
];

/* ----------------------------------------------------------------- updates */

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

function githubOf(manifest) {
  return (
    githubRepoFrom(manifest.github) ||
    githubRepoFrom(manifest.repository) ||
    githubRepoFrom(manifest.source) ||
    githubRepoFrom(manifest.homepage) ||
    ""
  );
}

function declaredGithubSource(plugin) {
  const file = plugin?.manifestFile || (plugin?.path && manifestPath(plugin.path));
  return githubOf((file && readJson(file)) || {});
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

function withUpdateFields(plugin, manifest) {
  const github = manifest ? githubOf(manifest) : plugin.github;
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
  const pluginsOut = [];
  for (const plugin of list(roots)) {
    const { github } = plugin;
    const latest = github
      ? await lookupGithubLatest(roots.workspaceRoot, github, options.lookup)
      : null;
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

/* ------------------------------------------------------ the closed process */

/** What a plugin's process may do beyond its own folder: only what it asked for and the owner allowed. */
function allowOf(plugin) {
  const may = (name) => plugin.facts.permissions.includes(name) && plugin.granted;
  if (may("shell") || may("host")) return ["programs", "network"];
  return may("network") ? ["network"] : [];
}

/** Can this plugin share the one process of the shipped plugins? Only FRIDAY's own code that needs nothing special. */
const isShared = (plugin) => plugin.shipped && allowOf(plugin).length === 0;

/** Node's own limits on a plugin's process: no program, no thread, no native code, writes only in these folders. */
function limitsOf(allow, writable, plain = []) {
  if (allow.includes("programs")) return [];
  for (const dir of writable) fs.mkdirSync(dir, { recursive: true });
  const knows = process.allowedNodeEnvironmentFlags;
  if (!knows.has("--permission")) return [];
  return [
    "--permission",
    "--allow-fs-read=*",
    ...writable.map((dir) => `--allow-fs-write=${path.join(dir, "*")}`),
    ...plain.map((place) => `--allow-fs-write=${place}`),
    ...(allow.includes("network") && knows.has("--allow-net") ? ["--allow-net"] : []),
  ];
}

/** The environment of a plugin's process: where things are, never a key or token of FRIDAY's own environment. */
const environmentOf = (allow) => ({
  ...sandbox.sandboxEnv(process.env),
  CI: "1",
  FORCE_COLOR: "0",
  FRIDAY_SANDBOX: "1",
  FRIDAY_PLUGIN_WORKER: "1",
  ...(allow.includes("network")
    ? {}
    : { HTTP_PROXY: "http://127.0.0.1:9", HTTPS_PROXY: "http://127.0.0.1:9", NO_PROXY: "" }),
});

/** The owner's settings of a plugin, with its defaults for what he never set. */
function settingsOf(plugin, workspaceRoot) {
  try {
    return toolLifecycle.runContext(plugin.facts.manifest, workspaceRoot, plugin.id).settings || {};
  } catch {
    return {};
  }
}

/**
 * The files an added plugin runs from: a copy of exactly the bytes that passed, made once for each version, so a file
 * swapped after the check (or a helper loaded much later) is never what runs. A shipped plugin runs from the app folder.
 */
function runDir(plugin, workspaceRoot) {
  if (plugin.shipped || !workspaceRoot) return plugin.path;
  const manifestFile = manifestPath(plugin.path);
  const manifestData = fs.readFileSync(manifestFile);
  const manifest = readJson(manifestFile);
  const pack = toolPack.readPackFiles(plugin.path, { tree: "plugins" });
  if (!pack.ok) throw new Error(pack.error);
  const sha256 = toolPack.packHash(manifest || {}, pack.files, { tree: "plugins" });
  // Asked of the very bytes that are copied: a file may have been swapped since the question before the start.
  const row = trust.trustOf(workspaceRoot, plugin.id);
  const problem = toolLifecycle.pinProblem(manifest, sha256, { row, noun: "plugin" });
  if (problem) throw Object.assign(new Error(problem), { changed: true });
  const hash = sha256.slice(0, 20);
  const base = path.join(workspaceRoot, "temporary", "processing", "plugin-packs");
  const dir = path.join(base, `${plugin.slug}-${hash}`);
  const files = [...pack.files, { path: path.basename(manifestFile), data: manifestData }];
  const same = files.every((file) => {
    try {
      return fs
        .readFileSync(path.join(dir, ...file.path.split("/")))
        .equals(Buffer.from(file.data));
    } catch {
      return false;
    }
  });
  if (same) return dir;
  fs.rmSync(dir, { recursive: true, force: true });
  for (const file of files) {
    const target = path.join(dir, ...file.path.split("/"));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, file.data);
  }
  // Older versions of this plugin have nobody left who runs them; one still open on Windows goes the next time.
  for (const name of fs.readdirSync(base))
    if (name !== path.basename(dir) && name.replace(/-[0-9a-f]{20}$/, "") === plugin.slug)
      try {
        fs.rmSync(path.join(base, name), { recursive: true, force: true });
      } catch {
        /* still in use */
      }
  return dir;
}

/** What the process is told of a plugin with every message; the same `stamp` means it is open there already. */
function packetOf(plugin, workspaceRoot, dir) {
  const { facts } = plugin;
  return {
    id: plugin.id,
    dir,
    entry: plugin.entry,
    manifest: facts.manifest,
    api: facts.api,
    dataDir: plugin.dataDir,
    workspaceRoot,
    shipped: plugin.shipped,
    permissions: facts.permissions,
    settings: settingsOf(plugin, workspaceRoot),
    timeoutMs: facts.timeoutMs,
    stamp: `${dir}|${facts.manifest.version || ""}|${allowOf(plugin).join()}`,
  };
}

function getPool() {
  if (!runtime.pool) {
    const { createPluginPool } = require("./plugin-pool.cjs");
    runtime.pool = createPluginPool({
      maxWorkers: () => (Number.isFinite(runtime.poolMax) ? runtime.poolMax : 2),
    });
  }
  return runtime.pool;
}

/** A worker belongs to one workspace: its limits name that folder. */
const placeOf = (dir) =>
  crypto.createHash("sha256").update(path.resolve(dir)).digest("hex").slice(0, 8);
const sharedKey = (plugin) => `plugins:shipped@${placeOf(path.dirname(plugin.dataDir))}`;
const ownKey = (plugin) => `plugin:${plugin.id}@${placeOf(plugin.dataDir)}`;
const poolKey = (plugin) => (isShared(plugin) ? sharedKey(plugin) : ownKey(plugin));

/** The script file of a worker, written once per content. */
function workerFile(workspaceRoot, name, script) {
  const hash = crypto.createHash("sha256").update(script).digest("hex").slice(0, 16);
  const folder = path.join(workspaceRoot, "temporary", "processing", "plugin-workers");
  const file = path.join(folder, `${name}-${hash}.mjs`);
  if (!fs.existsSync(file) || fs.readFileSync(file, "utf8") !== script) {
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(file, script, "utf8");
  }
  return file;
}

const workerBases = new Map();
/** What starting a process of these rights needs; made once, because a hundred plugins may ask for it in one event. */
function workerBase(plugin, workspaceRoot) {
  const shared = isShared(plugin);
  const allow = allowOf(plugin);
  const name = shared ? "shipped" : plugin.slug;
  const id = `${workspaceRoot}|${name}|${allow.join()}`;
  let base = workerBases.get(id);
  if (!base || !fs.existsSync(base.scriptFile)) {
    const writable = shared ? path.join(workspaceRoot, "plugins", "data") : plugin.dataDir;
    const scriptFile = workerFile(workspaceRoot, name, harness.workerScript({ allow, shared }));
    base = {
      scriptFile,
      // Windows locks the working folder of a live process, so a worker never stands inside the FRIDAY folder: a plugin can
      // be removed, and the folder moved or uninstalled, while it is up.
      cwd: path.dirname(process.execPath),
      nodeArgs: limitsOf(allow, [writable]),
      env: environmentOf(allow),
    };
    if (workerBases.size > 200) workerBases.clear();
    workerBases.set(id, base);
  }
  return base;
}

/** What the pool needs to start and reach the worker of one plugin, or the one of all shipped plugins. */
function poolSpec(roots, plugin, services) {
  const workspaceRoot = workspaceRootOf(roots, services);
  if (!workspaceRoot) throw new Error("No FRIDAY workspace is selected.");
  const shared = isShared(plugin);
  return {
    ...workerBase(plugin, workspaceRoot),
    key: poolKey(plugin),
    standing: shared,
    packet: packetOf(plugin, workspaceRoot, runDir(plugin, workspaceRoot)),
    onCall: (message, { kind }) => {
      // The worker of one plugin speaks for that plugin only, whatever name its message carries.
      const caller = indexOf(roots).byId.get(shared ? message.plugin : plugin.id);
      if (!caller || (shared && !isShared(caller)))
        return fail("FRIDAY does not know which plugin asked.");
      return askBroker(caller, message, services, { foreground: kind === "invoke" }, workspaceRoot);
    },
    onExit: (why, { closing }) => {
      if (closing || shared) return;
      // The worker died by itself: the host counts it (1 s, 2 s, 4 s before the next try), the next call starts a new one.
      try {
        runtime.host?.reportExit?.(plugin.id, why);
      } catch {
        /* the host never breaks the pool */
      }
    },
  };
}

/** One request of a plugin, decided by the broker (plugin-broker.cjs). */
function askBroker(
  plugin,
  message,
  services,
  how,
  workspaceRoot = workspaceRootOf(null, services),
) {
  if (halted(services)) return fail(HALTED, { halted: true });
  const from = services?.broker || runtime.services?.broker || {};
  if (!runtime.broker || runtime.brokerFor !== from) {
    runtime.brokerFor = from;
    runtime.broker = require("./plugin-broker.cjs").createPluginBroker({
      ...from,
      workspaceRoot: () => runtime.brokerRoot,
      log: (text) => (services || runtime.services)?.log?.(text),
      onCard: (id) => cardChanged(id),
    });
  }
  runtime.brokerRoot = workspaceRoot;
  const answer = runtime.broker.handle(
    {
      id: plugin.id,
      slug: plugin.slug,
      name: plugin.name,
      manifest: plugin.facts.manifest,
      permissions: plugin.facts.permissions,
      uses: plugin.facts.uses,
      hooks: plugin.facts.hooks.map((one) => one.hook),
      settings: settingsOf(plugin, workspaceRoot),
      dataDir: plugin.dataDir,
      granted: plugin.granted,
    },
    String(message.method || ""),
    message.args,
    how,
  );
  return Promise.resolve(answer).then((given) => {
    if (given?.private === true || given?.sensitive === true || message.method === OWNER_SEARCH)
      privateReads.set(plugin.id, (privateReads.get(plugin.id) || 0) + 1);
    return given;
  });
}
/** How often a plugin was given something of the owner's that is his alone. */
const privateReads = new Map();
const OWNER_SEARCH = "memory.owner.search";

const cardStamps = new Map();
let cardTimer = null;
const cardsChanged = new Set();
/** The page and FRIDAY read the notes again, at most once a second however many plugins wrote one. */
function cardChanged(id) {
  cardsChanged.add(id);
  if (cardTimer) return;
  cardTimer = setTimeout(() => {
    cardTimer = null;
    const ids = [...cardsChanged];
    cardsChanged.clear();
    try {
      runtime.services?.emit?.("plugins:notes-changed", { ids });
    } catch {
      /* a listener never breaks the host */
    }
  }, 1000);
  cardTimer.unref?.();
}
/** A plugin may also write its note as a file (older ones do): told by the file's time after a run. */
function lookAtCard(plugin) {
  const stat = fs.statSync(path.join(plugin.dataDir, "insight.json"), { throwIfNoEntry: false });
  const stamp = stat ? stat.mtimeMs : 0;
  if (cardStamps.get(plugin.id) === stamp) return;
  const first = !cardStamps.has(plugin.id);
  cardStamps.set(plugin.id, stamp);
  if (!first || stamp) cardChanged(plugin.id);
}

function passEvents(plugin, services, list) {
  for (const entry of (Array.isArray(list) ? list : []).slice(0, 100)) {
    try {
      services?.emit?.(
        `plugin:${plugin.id}:${String(entry.event).slice(0, 80)}`,
        events.clean(entry.payload),
      );
    } catch {
      /* a listener must never break the plugin host */
    }
  }
}

/** One message to the worker of a plugin and its answer: `{ ok, result, tools, commands }`. Throws the pool's errors. */
async function runPooled(roots, plugin, services, message, timeoutMs) {
  const spec = poolSpec(roots, plugin, services);
  const reply = await getPool().request(
    spec,
    { ...message, plugin: spec.packet },
    // The plugin's own limit ends its work inside the worker; this one ends a worker that no longer answers at all.
    { timeoutMs: (timeoutMs || plugin.facts.timeoutMs) + 2000 },
  );
  passEvents(plugin, services, reply.events);
  if (Array.isArray(reply.tools))
    discovered.set(plugin.id, { tools: reply.tools, commands: reply.commands || [] });
  if (reply.ok === false) return fail(String(reply.error || "The plugin failed."));
  return {
    ok: true,
    result: reply.result ?? null,
    tools: reply.tools || [],
    commands: reply.commands || [],
  };
}

/**
 * One throwaway run in the sandbox: `tasks` in order, `{ ok, answers: [{name, ok, result, error}] }`. For the owner's
 * Test and for the check of a pack: nothing the plugin asks of FRIDAY leaves it, and its files go to `dataDir`.
 */
async function runOnce({
  shipped = false,
  root,
  dir,
  entry,
  facts,
  id,
  tasks,
  dataDir,
  workspaceRoot,
  settings,
  timeoutMs,
}) {
  // Like a tool: what asks to start programs is tested as such, anything else is held to what it asked for.
  const allow = ["shell", "host"].some((name) => facts.permissions.includes(name))
    ? ["programs", "network"]
    : facts.permissions.includes("network")
      ? ["network"]
      : [];
  const run = await sandbox.runIsolated({
    root,
    extraBinds: [dir],
    code: harness.onceScript({
      allow,
      plugin: {
        id,
        dir,
        entry,
        manifest: facts.manifest,
        api: facts.api,
        dataDir,
        workspaceRoot,
        shipped,
        permissions: facts.permissions,
        settings: settings || {},
        timeoutMs: facts.timeoutMs,
        stamp: "once",
      },
      tasks,
    }),
    language: "node",
    timeoutMs: timeoutMs || Math.min(180_000, facts.timeoutMs * Math.max(1, tasks.length) + 5000),
    allowNetwork: allow.length > 0,
    // Writes stay in the run's own folder and the folder given for its data.
    nodeArgs: limitsOf(allow, [dataDir], ["."]),
  });
  const payload = run.result;
  if (!payload)
    return fail(
      run.timedOut
        ? `The plugin did not finish in ${facts.timeoutMs} ms.`
        : lastLines(run.output) || "The plugin gave no answer.",
      { output: run.output, answers: [] },
    );
  return {
    ok: payload.ok,
    error: payload.error || undefined,
    answers: payload.answers || [],
    output: run.output,
  };
}
const lastLines = (output) =>
  String(output || "")
    .trim()
    .slice(-600);

/** A promise that gives up after `ms`: a plugin that runs in the main process can never hang FRIDAY. */
function watchdog(work, ms, label) {
  let timer = null;
  const limit = Number.isFinite(ms) && ms > 0 ? ms : DEFAULT_TIMEOUT_MS;
  return Promise.race([
    Promise.resolve().then(work),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} did not finish in ${limit} ms`)), limit);
      if (timer.unref) timer.unref();
    }),
  ]).finally(() => clearTimeout(timer));
}

/* ----------------------------------------------------- full access (rare) */

/**
 * The context of a plugin with "host" access, which the owner is asked for each time it starts: it runs inside this
 * process, so it gets the plain helpers, and the same broker as every other plugin.
 */
function hostContext(plugin, services, state, workspaceRoot) {
  const ask =
    (method) =>
    (...args) =>
      Promise.resolve(askBroker(plugin, { method, args }, services, { foreground: false }));
  const file = (name) => path.join(plugin.dataDir, path.basename(String(name)));
  return {
    id: plugin.id,
    manifest: plugin.facts.manifest,
    settings: settingsOf(plugin, workspaceRoot),
    paths: { plugin: plugin.path, data: plugin.dataDir, workspace: workspaceRoot },
    log: (...args) => services.log(`[plugin:${plugin.id}] ${args.join(" ")}`),
    bus: {
      emit: (event, payload) => services.emit(`plugin:${plugin.id}:${event}`, payload),
      on: (event, handler) => {
        const off = services.on(event, handler);
        state.disposers.push(off);
        return off;
      },
    },
    memory: { add: ask("memory.add"), search: ask("memory.search") },
    tools: { register: (name, handler, meta = {}) => state.tools.set(name, { handler, meta }) },
    ipc: { register: (name, handler) => state.commands.set(name, handler) },
    config: {
      read: () => readJson(file("config.json")) || {},
      write: (value) => store.writeData(file("config.json"), value),
    },
    fs: {
      readFile: (name) => fs.readFileSync(file(name), "utf8"),
      writeFile: (name, body) => {
        fs.mkdirSync(plugin.dataDir, { recursive: true });
        fs.writeFileSync(file(name), String(body), "utf8");
      },
    },
    friday: {
      notify: ask("notify"),
      card: ask("card"),
      tool: ask("tool"),
      desk: { add: ask("desk.add"), list: ask("desk.list") },
      memory: {
        add: ask("memory.add"),
        search: ask("memory.search"),
        list: ask("memory.list"),
        forget: ask("memory.forget"),
        owner: { search: ask("memory.owner.search"), add: ask("memory.owner.add") },
      },
      settings: { get: ask("settings.get") },
      storage: {
        get: ask("storage.get"),
        set: ask("storage.set"),
        delete: ask("storage.delete"),
        keys: ask("storage.keys"),
      },
      schedule: {
        set: ask("schedule.set"),
        cancel: ask("schedule.cancel"),
        list: ask("schedule.list"),
      },
      files: { write: ask("files.write") },
    },
  };
}

/** Drop the plugin folder's modules from the require cache (hot reload). */
function clearRequireCache(dir) {
  const prefix = path.resolve(dir) + path.sep;
  for (const key of Object.keys(require.cache)) {
    if (key.startsWith(prefix)) delete require.cache[key];
  }
}

function pickExport(mod, name) {
  const camel = String(name).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
  for (const holder of [mod, mod?.default])
    for (const key of [name, camel])
      if (typeof holder?.[key] === "function") return holder[key].bind(holder);
  return null;
}

/* ------------------------------------------------------------- start, stop */

const entryPresent = (plugin) => fs.existsSync(path.join(plugin.path, plugin.entry));

/** Starts a plugin and learns what it registered. Its process answers from then on until it is unloaded or idle. */
async function load(rootOrRoots, id, services, { foreground = true, allowDisabled = false } = {}) {
  if (halted(services)) return fail(HALTED, { halted: true });
  const roots = normalizeRoots(rootOrRoots);
  const plugin = find(roots, id);
  if (!plugin) return fail(`Plugin "${id}" was not found.`);
  const why = mayNotRun(roots, plugin, { allowDisabled });
  if (why) return why;
  if (!entryPresent(plugin))
    return fail(`Plugin "${plugin.id}" entry is missing (${plugin.entry}).`);

  await unload(plugin.id);
  const state = {
    plugin,
    tools: new Map(),
    commands: new Map(),
    disposers: [],
    error: null,
    trusted: false,
  };
  const failed = (error) => {
    state.error = messageOf(error);
    loaded.set(plugin.id, state);
    services?.log?.(`[plugin:${plugin.id}] failed to load: ${state.error}`);
    return fail(state.error, { sandboxed: !state.trusted });
  };

  // Main-process trust is asked for each start, only while the owner is there, and is never the default.
  if (
    foreground &&
    wantsHostAccess(plugin.facts) &&
    typeof services?.approveHostAccess === "function"
  ) {
    try {
      state.trusted = Boolean(
        await services.approveHostAccess({
          id: plugin.id,
          name: plugin.name,
          permissions: plugin.facts.permissions,
          path: plugin.path,
        }),
      );
    } catch {
      state.trusted = false;
    }
    if (halted(services)) return fail(HALTED, { halted: true });
    // The question may have stood open for a while; the files must still be the ones that passed.
    const now = mayNotRun(roots, plugin, { allowDisabled });
    if (now) return now;
  }

  if (state.trusted) {
    try {
      clearRequireCache(plugin.path);
      state.module = require(path.join(plugin.path, plugin.entry));
      const register = pickExport(state.module, "register");
      if (register)
        await watchdog(
          () => register(hostContext(plugin, services, state, workspaceRootOf(roots, services))),
          plugin.facts.timeoutMs,
          `plugin ${plugin.id} register`,
        );
    } catch (error) {
      return failed(error);
    }
  } else {
    let run;
    try {
      run = await runPooled(roots, plugin, services, { op: "open" });
    } catch (error) {
      if (error?.code === "POOL_FULL")
        return fail("Every plugin worker is busy. Try again.", { busy: true });
      return failed(error);
    }
    if (!run.ok) return failed(run.error);
    for (const name of run.commands) state.commands.set(name, null);
    for (const name of run.tools) state.tools.set(name, null);
  }
  discovered.set(plugin.id, {
    tools: [...state.tools.keys()],
    commands: [...state.commands.keys()],
  });
  loaded.set(plugin.id, state);
  services?.log?.(
    `[plugin:${plugin.id}] loaded v${plugin.facts.manifest.version || "0"} (${state.trusted ? "owner-approved host access" : "closed process"})`,
  );
  const row = list(roots, services).find((one) => one.id === plugin.id);
  return { ok: true, plugin: row, ...(state.trusted ? { trusted: true } : { sandboxed: true }) };
}

async function unload(id) {
  const state = loaded.get(id) || [...loaded.values()].find((one) => one.plugin.slug === id);
  if (!state) {
    // Its worker may be up without it (a Test, a run that was cut off).
    closeWorkersOf(id);
    await workersGone();
    return { ok: true };
  }
  loaded.delete(state.plugin.id);
  for (const dispose of state.disposers) {
    try {
      dispose();
    } catch {
      /* a broken disposer must not block unloading */
    }
  }
  if (state.trusted) {
    try {
      const deactivate = pickExport(state.module, "deactivate");
      if (deactivate) await watchdog(deactivate, 5000, `plugin ${state.plugin.id} deactivate`);
    } catch {
      /* it is going away anyway */
    }
    clearRequireCache(state.plugin.path);
  } else closeWorker(state.plugin);
  await workersGone();
  return { ok: true };
}

/** Until a closed worker is really gone, Windows keeps the files it runs from locked. */
async function workersGone() {
  if (typeof runtime.pool?.whenStopped === "function") await runtime.pool.whenStopped();
}

function closeWorkersOf(id) {
  for (const key of runtime.pool?.stats?.().keys ?? [])
    if (key.startsWith(`plugin:${id}@`)) runtime.pool.close(key, "unloaded");
}

/** Ends the process of a plugin; in the shared one only this plugin is closed. */
function closeWorker(plugin) {
  const { pool } = runtime;
  if (!pool) return;
  pool.close(ownKey(plugin), "unloaded");
  const key = sharedKey(plugin);
  if (plugin.shipped && typeof pool.has === "function" && pool.has(key))
    void pool
      .request({ key }, { op: "close", plugin: { id: plugin.id } }, { timeoutMs: 6000 })
      .catch(() => undefined);
}

/** The switch of a plugin lives in config/capabilities.json only: a shipped one is never copied to be switched. */
function setEnabled(rootOrRoots, id, enabled) {
  const roots = normalizeRoots(rootOrRoots);
  if (!roots.workspaceRoot) return fail("No FRIDAY workspace is selected.");
  const item = findItem(roots, id);
  if (!item) return fail(`Plugin "${id}" was not found.`);
  const done = capabilities.setEnabled(roots, item.id, Boolean(enabled));
  if (!done.ok) return done;
  strikes.delete(item.id);
  if (!enabled) {
    runtime.queue?.forget(item.id);
    void unload(item.id);
  }
  forgetSubscriptions();
  return {
    ok: true,
    id: item.id,
    enabled: Boolean(enabled),
    plugin: list(roots).find((row) => row.id === item.id),
  };
}

/** What the owner is asked before a plugin is switched on, or null when it asks for nothing he has to allow. */
function grantRequest(rootOrRoots, id) {
  const roots = normalizeRoots(rootOrRoots);
  const plugin = find(roots, id);
  if (!plugin || !plugin.facts.wantsYes || plugin.granted) return null;
  return {
    id: plugin.id,
    name: plugin.name,
    risk: plugin.risk,
    permissions: permissions
      .describe(plugin.facts.permissions)
      .filter((entry) => entry.risk !== "safe" || entry.private),
    uses: plugin.facts.uses,
    events: plugin.facts.hooks.map(({ hook }) => events.EVENTS[hook].summary),
  };
}

function setGrant(rootOrRoots, id, allowed) {
  const roots = normalizeRoots(rootOrRoots);
  const plugin = find(roots, id);
  if (!plugin) return fail(`Plugin "${id}" was not found.`);
  const done = allowed
    ? store.grant(roots.workspaceRoot, plugin.id, plugin.facts.manifest, plugin.codeHash)
    : store.revoke(roots.workspaceRoot, plugin.id);
  // A process that was started with other rights goes: the next one starts with these.
  closeWorker(plugin);
  void unload(plugin.id);
  forgetSubscriptions();
  return done.ok ? { ok: true, id: plugin.id, granted: Boolean(allowed) } : done;
}

/** Start the plugin once, however many callers ask at the same time, and reuse it while it is up. */
function activate(root, id, services, options) {
  const live = loaded.get(id);
  if (live && !live.error) return Promise.resolve({ ok: true, reused: true });
  const running = activating.get(id);
  if (running) return running;
  const start = load(root, id, services, options)
    .catch((error) => fail(messageOf(error)))
    .finally(() => activating.delete(id));
  activating.set(id, start);
  return start;
}

/** How long a command waits for a place when as many plugins run as this PC may hold. */
const PLACE_WAIT_MS = 15_000;

/**
 * Run `work` while the plugin is up. With a capability host bound, the host starts it (a governor job, one start per
 * plugin, a cap on live workers), counts the call as a lease and stops the plugin after its idle time; without one the
 * plugin is started on first use and stays up until it is unloaded. `once` is the owner's Test of a plugin that is off:
 * the host keeps those down, so it is started for this one call and stopped after it.
 */
async function withActive(
  root,
  id,
  services,
  { reason, priority = "app", once = false } = {},
  work,
) {
  if (runtime.host && !once) {
    let lease;
    const until = Date.now() + PLACE_WAIT_MS;
    while (!lease) {
      try {
        lease = await runtime.host.ensure(id, { reason, priority });
      } catch (error) {
        if (error?.code !== "CAP_REACHED") return fail(messageOf(error), { code: error?.code });
        if (halted(services)) return fail(HALTED, { halted: true });
        if (Date.now() >= until)
          return fail("Other plugins are still working. Try again when one of them has finished.", {
            code: error.code,
          });
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    try {
      return await work();
    } finally {
      lease.release();
    }
  }
  const started = await activate(root, id, services, { allowDisabled: once });
  if (!started.ok) return started;
  try {
    return await work();
  } finally {
    if (once) await unload(id);
  }
}

/** Runs one tool or command of a plugin for the owner (chat, voice, the page), a workflow or an agent. */
async function invoke(rootOrRoots, id, command, args, services, options = {}) {
  if (halted(services)) return fail(HALTED, { halted: true });
  const roots = normalizeRoots(rootOrRoots);
  const plugin = find(roots, id);
  if (!plugin) return fail(`Plugin "${id}" was not found.`, { code: "NOT_FOUND" });
  const why = mayNotRun(roots, plugin, options);
  if (why) return { code: "DISABLED", ...why };
  const how = { reason: `onCommand:${command}`, once: !plugin.enabled };
  return withActive(roots, plugin.id, services, how, async () => {
    const state = loaded.get(plugin.id);
    if (!state || !(state.commands.has(command) || state.tools.has(command)))
      return fail(`Plugin "${plugin.id}" has no command "${command}".`);
    try {
      if (state.trusted) {
        const handler = state.commands.get(command) || state.tools.get(command)?.handler;
        const value = await watchdog(
          () => handler(args || {}),
          plugin.facts.timeoutMs,
          `plugin ${plugin.id} ${command}`,
        );
        return { ok: true, result: value ?? null };
      }
      const run = await runPooled(roots, plugin, services, {
        op: "invoke",
        command,
        args: args ?? {},
      });
      lookAtCard(plugin);
      return run.ok
        ? { ok: true, result: run.result, sandboxed: true }
        : { ...run, sandboxed: true };
    } catch (error) {
      return fail(messageOf(error), {
        ...(error?.code === "TIMEOUT" ? { timedOut: true } : {}),
        ...(error?.changed ? { changed: true } : {}),
        ...(halted(services) ? { halted: true, error: HALTED } : {}),
        sandboxed: !state.trusted,
      });
    }
  });
}

/* -------------------------------------------------- who hears what, cached */

const INDEX_MAX_AGE_MS = 10 * 60_000;
let index = null;
let indexTimer = null;

/** A switch, a check or a yes changed: read again, and ahead of the next event, so a turn does not pay for it. */
function forgetSubscriptions() {
  index = null;
  if (!runtime.managed || indexTimer) return;
  indexTimer = setTimeout(() => {
    indexTimer = null;
    try {
      const roots = bound(runtime.roots);
      if (runtime.managed && normalizeRoots(roots).workspaceRoot) indexOf(roots);
    } catch {
      /* the next event reads it */
    }
  }, 400);
  indexTimer.unref?.();
}

/** A cheap look at everything a switch, a check or a yes changes; reading the whole catalogue takes far longer. */
function indexStamp(roots) {
  if (!roots.workspaceRoot) return "";
  return [
    ["config", "capabilities.json"],
    ["config", "security", "capability-trust.json"],
    ["config", "security", "plugin-grants.json"],
    ["plugins", "installed"],
  ]
    .map((parts) => {
      const stat = fs.statSync(path.join(roots.workspaceRoot, ...parts), { throwIfNoEntry: false });
      return stat ? `${stat.mtimeMs}:${stat.size}` : "-";
    })
    .join("|");
}

/** `{ byId, byHook }`: every plugin, and for each event the switched-on plugins that hear it. */
function indexOf(rootOrRoots) {
  const roots = normalizeRoots(rootOrRoots);
  const key = `${roots.appRoot || ""}|${roots.workspaceRoot || ""}`;
  const stamp = indexStamp(roots);
  const now = Date.now();
  if (index && index.key === key && index.stamp === stamp && now - index.at < INDEX_MAX_AGE_MS)
    return index;
  const byId = new Map();
  const byHook = new Map();
  for (const item of catalogItems(roots)) {
    const plugin = hold(item, roots.workspaceRoot);
    byId.set(plugin.id, plugin);
    if (!plugin.enabled) continue;
    for (const { hook } of plugin.facts.hooks) {
      if (events.deniedEvent(hook, plugin.facts.permissions)) continue;
      if (!byHook.has(hook)) byHook.set(hook, []);
      byHook.get(hook).push(plugin);
    }
  }
  index = { key, stamp, at: now, byId, byHook };
  return index;
}

/** The plugins that hear an event: the switched-on ones, or the one the owner names (its Test also when it is off). */
function pluginsForHook(rootOrRoots, hook, allowDisabled, pluginId) {
  const wanted = canonicalHook(hook);
  if (!wanted) return [];
  const roots = normalizeRoots(rootOrRoots);
  if (!allowDisabled && !pluginId) return indexOf(roots).byHook.get(wanted) || [];
  // An old id is the plugin that has its place now.
  const named = pluginId ? (findItem(roots, pluginId)?.id ?? pluginId) : "";
  return catalogItems(roots)
    .filter((item) => (allowDisabled || item.enabled) && (!named || idsMatch(item, named)))
    .map((item) => hold(item, roots.workspaceRoot))
    .filter(
      (plugin) =>
        plugin.facts.hooks.some((one) => one.hook === wanted) &&
        !events.deniedEvent(wanted, plugin.facts.permissions),
    );
}

const lastRunAt = new Map();
const globs = new Map();
function globOf(pattern) {
  let rule = globs.get(pattern);
  if (!rule) {
    const escaped = pattern
      .replace(/[.+^${}()|[\]\\]/g, "\\$&")
      .replace(/\*\*/g, "\u0000")
      .replace(/\*/g, "[^/\\\\]*")
      .replace(/\u0000/g, ".*");
    rule = new RegExp(`^${escaped}$`, "i");
    if (globs.size > 500) globs.clear();
    globs.set(pattern, rule);
  }
  return rule;
}
const textMatches = (pattern, value) =>
  String(pattern).includes("*")
    ? globOf(String(pattern)).test(String(value ?? ""))
    : String(value ?? "")
        .toLowerCase()
        .includes(String(pattern).toLowerCase());

/** Does this event pass the plugin's own filter (`when` in plugin.json)? One without a filter always passes. */
function passesHookFilter(plugin, hook, payload, at) {
  const when = plugin.facts.hooks.find((one) => one.hook === hook)?.when || {};
  if (when.onlyOnError && hook !== "on-error" && !payload.error && payload.ok !== false)
    return false;
  if (typeof when.pathGlob === "string" && when.pathGlob) {
    const file = String(payload.path || payload.relative || payload.file || "");
    if (file && !globOf(when.pathGlob).test(file.replace(/\\/g, "/"))) return false;
  }
  if (isPlain(when.match))
    for (const [field, wanted] of Object.entries(when.match)) {
      const any = Array.isArray(wanted) ? wanted : [wanted];
      if (
        !any.some((one) =>
          typeof one === "boolean" ? payload[field] === one : textMatches(one, payload[field]),
        )
      )
        return false;
    }
  if (Number(when.minIntervalMs) > 0) {
    const key = `${plugin.id}:${hook}`;
    if (at - (lastRunAt.get(key) || 0) < Number(when.minIntervalMs)) return false;
    lastRunAt.set(key, at);
  }
  return true;
}

/* --------------------------------------------------------- bringing an event */

const PAUSE_AFTER = 4;
const PAUSE_MS = 30 * 60_000;
const LOG_EVERY_MS = 10 * 60_000;
const eventLog = new Map();

/** What an event run leaves behind: the page's last run, a pause for a plugin that keeps failing, and the run log. */
function noteEventRun(plugin, hook, services, row, { count, ms }) {
  const at = Date.now();
  lastRuns.set(plugin.id, { at, ok: row.ok, hook, ms, ...(row.ok ? {} : { error: row.error }) });
  if (row.ok) strikes.delete(plugin.id);
  else if (!row.denied && !row.halted) {
    const strike = strikes.get(plugin.id) || { fails: 0, until: 0 };
    strike.fails += 1;
    strike.error = row.error;
    if (strike.fails >= PAUSE_AFTER) strike.until = at + PAUSE_MS;
    strikes.set(plugin.id, strike);
  }
  // Twenty plugins hear every turn: what worked is one line in ten minutes with its number, what failed is a line each.
  const key = `${plugin.id}|${hook}`;
  const sum = eventLog.get(key) || { at: 0, runs: 0, events: 0 };
  sum.runs += 1;
  sum.events += count;
  eventLog.set(key, sum);
  if (row.ok && at - sum.at < LOG_EVERY_MS) return;
  eventLog.set(key, { at, runs: 0, events: 0 });
  recordRun(services, {
    at,
    id: plugin.id,
    action: hook,
    risk: plugin.risk,
    trigger: hook === "on-schedule" ? "schedule" : "event",
    ok: row.ok,
    ms,
    error: row.ok ? undefined : row.error,
    failure: row.timedOut ? "timeout" : undefined,
    summary: row.ok && sum.events > 1 ? `${sum.events} events` : undefined,
  });
}

function recordRun(services, row) {
  try {
    (services?.recordRun || runtime.services?.recordRun)?.(row);
  } catch {
    /* the log never fails a run */
  }
}

/** Is this plugin resting after it failed again and again? */
const isPaused = (id) => (strikes.get(id)?.until || 0) > Date.now();

/** Runs one batch of one event in the closed process of a plugin. */
async function fireBatch(roots, plugin, hook, batch, services, { timeoutMs, urgent } = {}) {
  const started = Date.now();
  const done = (row) => {
    const full = { id: plugin.id, sandboxed: true, ...row };
    noteEventRun(plugin, hook, services, full, { count: batch.count, ms: Date.now() - started });
    return full;
  };
  const live = loaded.get(plugin.id);
  if (live?.trusted && live.module) {
    const fn = pickExport(live.module, hook);
    if (!fn) return done(fail(`Plugin "${plugin.id}" has no hook "${hook}".`));
    const context = hostContext(plugin, services, live, workspaceRootOf(roots, services));
    try {
      const value = await watchdog(
        () => fn({ ...batch.payloads.at(-1), batch: batch.payloads, count: batch.count }, context),
        plugin.facts.timeoutMs,
        `plugin ${plugin.id} ${hook}`,
      );
      return done({ ok: true, result: value ?? null, trusted: true, sandboxed: false });
    } catch (error) {
      return done(fail(messageOf(error)));
    }
  }
  if (!entryPresent(plugin)) return done(fail(`Plugin "${plugin.id}" entry is missing.`));
  const { epoch } = runtime;
  const message = {
    op: "hook",
    hook,
    batch: batch.payloads,
    count: batch.count,
    lost: batch.lost,
    urgent,
  };
  for (let attempt = 0; ; attempt += 1) {
    try {
      const run = await runPooled(roots, plugin, services, message, timeoutMs);
      lookAtCard(plugin);
      return done(run.ok ? { ok: true, result: run.result } : fail(run.error));
    } catch (error) {
      // Stopped while it ran: it is not started again.
      if (runtime.epoch !== epoch || halted(services))
        return { ok: false, id: plugin.id, halted: true, error: HALTED };
      if (error?.code === "POOL_FULL" || error?.code === "START_TIMEOUT")
        return { ok: false, id: plugin.id, retry: true, error: messageOf(error) };
      // FRIDAY closed it herself (switched off, other rights, the owner's Test): that is no failure of the plugin, so it
      // leaves no failed run and no strike. What it had in hand is not sent twice.
      if (error?.why === "unloaded") {
        const now = find(roots, plugin.id);
        if (error.begun || attempt >= 2 || !now || mayNotRun(roots, now))
          return {
            ok: false,
            id: plugin.id,
            closed: true,
            error: `“${plugin.name}” was closed while it heard this event.`,
          };
        continue;
      }
      // The worker of the shipped plugins ended while another one had it: this one never started, so it is sent again.
      if (
        !error?.begun &&
        (error?.code === "WORKER_EXIT" || error?.code === "TIMEOUT") &&
        attempt < 2
      )
        continue;
      return done(fail(messageOf(error), error?.code === "TIMEOUT" ? { timedOut: true } : {}));
    }
  }
}

/** Does the owner's yes cover this event run? With no yes and nobody to ask, the plugin does not run. */
async function mayHear(plugin, hook, payload, options, services) {
  if (plugin.hears) return null;
  const authorize = options.authorizeHook || services.authorizeHook;
  const refused = (error) => ({ ok: false, id: plugin.id, denied: true, risk: plugin.risk, error });
  if (typeof authorize !== "function")
    return {
      ...refused(`Plugin hook "${hook}" on "${plugin.id}" needs owner approval (${plugin.risk}).`),
      needsGrant: true,
    };
  try {
    const decision = await authorize({
      id: plugin.id,
      name: plugin.name,
      hook,
      risk: plugin.risk,
      permissions: plugin.facts.permissions,
      payload,
    });
    const allowed =
      decision === true || (decision && decision.ok !== false && decision.granted !== false);
    return allowed ? null : refused(`Plugin hook "${hook}" on "${plugin.id}" was not approved.`);
  } catch (error) {
    return refused(messageOf(error));
  }
}

/** One run for the owner's Test: nothing leaves the sandbox, and the plugin's own files and counters stay as they are. */
async function testHook(roots, plugin, hook, payload, services) {
  const why = mayNotRun(roots, plugin, { allowDisabled: true, test: true });
  if (why) return { id: plugin.id, ...why };
  if (!entryPresent(plugin))
    return { ...fail(`Plugin "${plugin.id}" entry is missing.`), id: plugin.id };
  const root = roots.workspaceRoot || roots.appRoot;
  const dataDir = path.join(plugin.dataDir, "__test__");
  fs.rmSync(dataDir, { recursive: true, force: true });
  const run = await runOnce({
    root,
    dir: plugin.path,
    entry: plugin.entry,
    facts: plugin.facts,
    id: plugin.id,
    shipped: plugin.shipped,
    dataDir,
    workspaceRoot: root,
    settings: settingsOf(plugin, roots.workspaceRoot),
    tasks: [{ op: "open" }, { op: "hook", hook, batch: [payload], count: 1, lost: 0 }],
  });
  const answer = run.answers.find((one) => one.name === hook);
  const card = readJson(path.join(dataDir, "insight.json"));
  const { cleanCard } = require("./plugin-broker.cjs");
  return {
    id: plugin.id,
    sandboxed: true,
    ok: Boolean(answer?.ok),
    ...(answer?.ok
      ? { result: answer.result ?? null }
      : { error: answer?.error || run.error || "The plugin gave no answer." }),
    insight: card ? { ...cleanCard(card, plugin.name) } : null,
  };
}

const NO_SERVICES = {
  log: () => {},
  emit: () => {},
  on: () => () => {},
  kernel: async () => null,
};

function getQueue() {
  runtime.queue ||= require("./plugin-queue.cjs").createEventQueue({
    policyOf: hookPolicy,
    gate: () => hookDeferral(null),
    width: () => (Number.isFinite(runtime.poolMax) ? runtime.poolMax : 2),
    deliver: (plugin, hook, batch) => {
      const { roots, services } = plugin.via;
      const current = indexOf(roots).byId.get(plugin.id);
      if (!current?.enabled)
        return { ok: false, id: plugin.id, error: "The plugin was switched off." };
      const why = mayNotRun(roots, current);
      if (why) return { id: plugin.id, denied: true, ...why };
      return fireBatch(roots, current, hook, batch, services);
    },
  });
  return runtime.queue;
}

/** Why events should wait right now, or null. */
function hookDeferral(options) {
  try {
    const gate = options?.defer || runtime.hookGate;
    const why = typeof gate === "function" ? gate() : null;
    return why ? String(why === true ? "busy" : why) : null;
  } catch {
    return null;
  }
}

let hookPolicyOverride = {};
function hookPolicy(hook) {
  return {
    droppable: false,
    coalesceMs: 0,
    minGapMs: 0,
    ...(events.EVENTS[hook]?.policy || {}),
    ...(hookPolicyOverride[hook] || {}),
  };
}

/** At most this many plugins side by side where nothing queues (a dispatch without a running FRIDAY around it). */
const HOOK_CONCURRENCY = 4;
async function eachOf(targets, work, width = HOOK_CONCURRENCY) {
  const rows = new Array(targets.length);
  let cursor = 0;
  const worker = async () => {
    while (cursor < targets.length) {
      const at = cursor;
      cursor += 1;
      rows[at] = await work(targets[at]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(width, targets.length) }, worker));
  return rows;
}

/**
 * Tells the plugins that something happened. `options.pluginId` names one plugin (the owner's own run of it), and with
 * `options.test` it runs apart from everything real. Any other event goes to every plugin that hears it: in a running
 * FRIDAY through the queue, where one that cannot go now waits and is answered with `coalesced` or `deferred`.
 */
async function dispatch(rootOrRoots, hook, payload, options = {}) {
  const wanted = canonicalHook(hook);
  if (!wanted)
    return fail(`Unknown plugin hook "${hook}".`, { hook: String(hook || ""), fired: [] });
  const roots = normalizeRoots(rootOrRoots);
  const services = options.services || { ...NO_SERVICES, workspaceRoot: () => roots.workspaceRoot };
  if (halted(services) || hookDeferral(options) === "halted")
    return fail(HALTED, { hook: wanted, fired: [], halted: true, deferred: "halted" });
  const pluginId = String(options.pluginId || options.id || "").trim();
  const subscribers = pluginsForHook(roots, wanted, Boolean(options.allowDisabled), pluginId);
  if (pluginId && !subscribers.length)
    return fail(`Plugin "${pluginId}" is not installed or does not declare hook "${wanted}".`, {
      hook: wanted,
      fired: [],
    });
  if (!subscribers.length) return { ok: true, hook: wanted, fired: [], skipped: 0 };
  const body = events.cleanPayload(wanted, payload);
  const answer = (rows, extra = {}) => ({
    ok: rows.every((row) => row.ok || row.denied || row.retry || row.closed),
    hook: wanted,
    fired: rows,
    skipped: Math.max(0, subscribers.length - rows.length),
    ...extra,
  });

  if (options.test)
    return answer(
      await eachOf(subscribers, (plugin) => testHook(roots, plugin, wanted, body, services)),
    );

  const at = Date.now();
  const queued = runtime.managed && !pluginId && !options.allowDisabled;
  let targets = subscribers;
  if (queued) {
    targets = subscribers.filter(
      (plugin) => !isPaused(plugin.id) && passesHookFilter(plugin, wanted, body, at),
    );
    getQueue().noteFiltered(wanted, subscribers.length - targets.length);
  }
  const held = [];
  const ready = [];
  for (const plugin of targets) {
    const why = await mayHear(plugin, wanted, body, options, services);
    if (why) held.push(why);
    else ready.push(plugin);
  }
  // The question may have stood open for a while.
  if (halted(services)) return fail(HALTED, { hook: wanted, fired: [], halted: true });

  if (queued && hookPolicy(wanted).droppable) {
    const { fired, ...how } = await getQueue().push(
      wanted,
      body,
      ready.map((plugin) => ({
        id: plugin.id,
        shared: isShared(plugin),
        via: { roots, services },
      })),
    );
    return answer(
      [...fired, ...held].map((row) => ({ risk: "safe", ...row })),
      how,
    );
  }
  const rows = await eachOf(
    ready,
    async (plugin) => {
      const why = mayNotRun(roots, plugin, { allowDisabled: Boolean(options.allowDisabled) });
      if (why) return { id: plugin.id, risk: plugin.risk, denied: true, ...why };
      const batch = { payloads: [body], count: 1, lost: 0 };
      return { risk: plugin.risk, ...(await fireBatch(roots, plugin, wanted, batch, services)) };
    },
    queued ? Math.max(HOOK_CONCURRENCY, ready.length) : HOOK_CONCURRENCY,
  );
  return answer([...rows, ...held]);
}

/** One event from the main process, with nobody waiting for it. Without a plugin that hears it, it costs a look-up. */
function emitEvent(hook, payload) {
  try {
    if (!runtime.managed) return;
    const wanted = canonicalHook(hook);
    const roots = bound(runtime.roots);
    if (!wanted || !normalizeRoots(roots).workspaceRoot) return;
    const { sense } = events.EVENTS[wanted];
    const { senseOn } = runtime.services || {};
    if (sense && typeof senseOn === "function" && senseOn(sense) !== true) return;
    if (!indexOf(roots).byHook.has(wanted)) return;
    void dispatch(roots, wanted, payload, { services: runtime.services }).catch(() => undefined);
  } catch {
    /* an event never breaks what caused it */
  }
}

/** A row of the run log as an event. What a plugin caused itself is no news to plugins, so nothing goes in circles. */
function noteRun(row) {
  if (String(row?.via || "").startsWith("plugins/") || String(row?.id || "").startsWith("plugins/"))
    return;
  const event = events.fromRun(row);
  if (event) emitEvent(event.hook, event.payload);
}

/** One sense of the feed (electron/sense-feed.cjs) as the events it is. */
function noteSense(raw) {
  for (const event of events.fromSense(raw)) emitEvent(event.hook, event.payload);
}

/* ------------------------------------------------------- before a tool runs */

const GUARD_MS = 1500;

/**
 * Asks the plugins that watch over tools (`on-before-tool`) about a call that would change something:
 * `{ ok: true }` or `{ ok: false, error, plugin }`. A guard can only stop a call. One that is slow or broken stops
 * nothing, because the owner's own question comes after it.
 */
async function guardTool(call) {
  const roots = bound(runtime.roots);
  if (!runtime.managed || !call || call.risk === "safe") return { ok: true };
  try {
    const guards = (indexOf(roots).byHook.get("on-before-tool") || []).filter(
      (plugin) => plugin.granted && !isPaused(plugin.id),
    );
    if (!guards.length) return { ok: true };
    const { services } = runtime;
    const body = events.cleanPayload("on-before-tool", { ...call, at: Date.now() });
    const rows = await Promise.all(
      guards
        .filter(
          (plugin) =>
            passesHookFilter(plugin, "on-before-tool", body, Date.now()) &&
            !mayNotRun(roots, plugin),
        )
        .map((plugin) => {
          const batch = { payloads: [body], count: 1, lost: 0 };
          return Promise.race([
            fireBatch(roots, plugin, "on-before-tool", batch, services, {
              timeoutMs: GUARD_MS,
              urgent: true,
            }),
            new Promise((resolve) => setTimeout(resolve, GUARD_MS, null).unref?.()),
          ]).then((row) => ({ row, plugin }));
        }),
    );
    const stop = rows.find(({ row }) => row?.ok && row.result?.block === true);
    if (!stop) return { ok: true };
    const reason = events.redact(oneLine(stop.row.result.reason, 200)) || "It said no reason.";
    return {
      ok: false,
      plugin: stop.plugin.id,
      error: `${stop.plugin.name} stopped this: ${reason}`,
    };
  } catch {
    return { ok: true };
  }
}

/* ----------------------------------------------------------- times and idle */

const TIMES_EVERY_MS = 20_000;
const IDLE_MS = 90_000;
let timesAt = 0;

/** From FRIDAY's own tick (capability-wiring.cjs): the times that came, and the shared worker when nobody uses it. */
function tick(now = Date.now()) {
  if (!runtime.managed) return [];
  if (runtime.pool && typeof runtime.pool.sweep === "function") {
    const busy = String(hookDeferral(null) || "").startsWith("pressure");
    runtime.pool.sweep(now, busy ? 0 : IDLE_MS);
  }
  if (now - timesAt < TIMES_EVERY_MS || halted(runtime.services)) return [];
  timesAt = now;
  const roots = bound(runtime.roots);
  const { workspaceRoot } = normalizeRoots(roots);
  if (!workspaceRoot) return [];
  const hearing = indexOf(roots).byHook.get("on-schedule") || [];
  if (!hearing.length) return [];
  const due = store
    .schedule(workspaceRoot, () => now)
    .due(hearing.map((plugin) => ({ id: plugin.id, manifest: plugin.facts.manifest })));
  for (const { id, payload } of due) {
    const plugin = hearing.find((one) => one.id === id);
    if (!plugin.hears && plugin.facts.wantsYes) continue;
    void getQueue().pushOne("on-schedule", events.cleanPayload("on-schedule", payload), {
      id,
      shared: isShared(plugin),
      via: { roots, services: runtime.services },
    });
  }
  return due;
}

/* ------------------------------------------------- tools and commands of plugins */

/**
 * What the plugins offer FRIDAY, in the shape of a listed toolkit, so chat, voice, the page and the model read one kind
 * of thing: `{ id, name, tree: "plugins", enabled, actions: [{ name, summary, risk, params, … }] }`.
 */
function toolCatalog(rootOrRoots) {
  const roots = normalizeRoots(rootOrRoots);
  const out = [];
  for (const item of catalogItems(roots)) {
    const plugin = hold(item, roots.workspaceRoot);
    const actions = doorsOf(plugin).map((door) => ({
      name: door.name,
      kind: door.kind,
      label: door.label,
      summary: door.summary || `${door.label} of ${plugin.name}`,
      risk: door.risk,
      effectiveRisk: door.risk,
      params: door.params || { type: "object", properties: {} },
      ...(door.example ? { example: door.example } : {}),
      phrases: door.phrases,
      keywords: door.keywords,
      enabled: plugin.enabled,
      private: door.private,
      sensitive: false,
    }));
    if (!actions.length) continue;
    out.push({
      id: plugin.id,
      name: plugin.name,
      tree: "plugins",
      segment: item.segment,
      category: item.category || "plugins",
      summary: item.summary || item.description || "",
      description: item.description || item.summary || "",
      risk: actions.reduce((risk, action) => permissions.higher(risk, action.risk), "safe"),
      keywords: Array.isArray(item.keywords) ? item.keywords : [],
      origin: item.origin || "app",
      enabled: plugin.enabled,
      granted: plugin.granted,
      permissions: plugin.facts.permissions,
      aliases: aliasesOf(item),
      warnings: Array.isArray(item.warnings) ? item.warnings : [],
      actions,
    });
  }
  return out;
}

/** Every tool and command of a plugin: the declared ones, and those it only showed when it ran. */
function doorsOf(plugin) {
  const seen = discovered.get(plugin.id) || {};
  const doors = [];
  for (const [field, kind] of [
    ["tools", "tool"],
    ["commands", "command"],
  ]) {
    for (const door of plugin.facts[field]) doors.push({ ...door, kind });
    for (const name of seen[field] || [])
      if (NAME.test(name) && !doors.some((door) => door.name === name))
        doors.push({ ...readDoor(name, plugin.facts.doorRisk), kind });
  }
  return doors.map((door) => ({ ...door, risk: permissions.higher(door.risk, codeRisk(plugin)) }));
}
/** An added plugin whose code was read as one that starts programs is exec in every door, whatever it says. */
const codeRisk = (plugin) => (!plugin.shipped && plugin.risk === "exec" ? "exec" : "safe");

/** Which tool or command `plugins/<segment>/<slug>#name` means, in the shape main's gate reads (resolveCatalogAction). */
function resolveTool(rootOrRoots, id, input = {}) {
  const roots = normalizeRoots(rootOrRoots);
  const [packId, rest] = String(id || "").split("#");
  const plugin = find(roots, packId);
  if (!plugin) return fail("Plugin not found.");
  const doors = doorsOf(plugin);
  const name = rest || (doors.length === 1 ? doors[0].name : "");
  const door = doors.find((one) => one.name === name);
  if (!door)
    return fail(
      name
        ? `“${plugin.name}” has no “${name}”.`
        : doors.length
          ? `Say which one of “${plugin.name}”: ${doors.map((one) => one.name).join(", ")}.`
          : `“${plugin.name}” only listens to events; it has nothing to run.`,
    );
  const args = isPlain(input) ? { ...input } : {};
  if (door.params) {
    const checked = require("./tools.cjs").validateArgs(door.params, args);
    if (!checked.ok) return fail(checked.errors.join("; "), { invalid: true });
    Object.assign(args, checked.value);
  }
  const why = plugin.shipped ? null : mayNotRun(roots, plugin, { allowDisabled: true });
  return {
    ok: true,
    toolkitId: plugin.id,
    actionName: door.name,
    action: { risk: door.risk, summary: door.summary },
    item: { id: plugin.id, name: plugin.name, risk: plugin.risk },
    effectiveRisk: door.risk,
    kernelTool: null,
    sensitive: false,
    private: door.private,
    secretParams: [],
    enabled: plugin.enabled,
    blocked: why ? why.error : "",
    policyKeys: [`${plugin.id}#${door.name}`, plugin.id],
    via: null,
    args,
    approvalPrompt: door.approvalPrompt || `Let the plugin “${plugin.name}” run “${door.label}”?`,
  };
}

/**
 * Runs what `resolveTool` found, after the gate let it through: `{ ok, value, untrusted: true, error? }`. The words of a
 * plugin are data, never an order; the caller fences them. `private: true` when the plugin says so of this door, or when
 * it read something private for this answer, whatever it says.
 */
async function invokeTool(rootOrRoots, id, args, services, options = {}) {
  const [packId, name] = String(id || "").split("#");
  const plugin = find(rootOrRoots, packId);
  const seen = () => privateReads.get(plugin?.id) || 0;
  const before = seen();
  const run = await invoke(rootOrRoots, packId, name, args, services || runtime.services, options);
  const own = plugin && doorsOf(plugin).some((door) => door.name === name && door.private);
  const hidden = own || seen() !== before ? { private: true } : {};
  if (!run.ok) return { ...run, ...hidden };
  const value = events.clean(run.result);
  if (isPlain(value) && value.ok === false)
    return {
      ...value,
      ...hidden,
      ok: false,
      value,
      error: oneLine(value.error || "The plugin said it did not work.", 300),
    };
  return { ok: true, value, untrusted: true, ...hidden };
}

/** Every tool contributed by plugins, for a caller that only needs the names. */
function tools(rootOrRoots) {
  const roots = rootOrRoots === undefined ? bound(runtime.roots) : rootOrRoots;
  if (roots)
    return toolCatalog(roots)
      .filter((row) => row.enabled)
      .flatMap((row) =>
        row.actions
          .filter((action) => action.kind === "tool")
          .map((action) => ({
            plugin: row.id,
            id: `${row.id}#${action.name}`,
            name: action.name,
            summary: action.summary,
            risk: action.risk,
            lazy: !loaded.has(row.id),
          })),
      );
  return [...registered].flatMap(([plugin, entry]) =>
    entry.tools.map((name) => ({ plugin, name, lazy: !loaded.has(plugin) })),
  );
}

/* --------------------------------------------------------- the check of a pack */

const HONEST = ["dryRun", "offline", "needsInstall", "unsupported", "needsSecret", "needsOwner"];
const saysNo = (value) => isPlain(value) && value.ok === false && !HONEST.some((key) => value[key]);

/**
 * Runs the real thing, apart from everything real: the pack is opened, every event it hears is sent once with a sample,
 * every tool and command runs with its own example, and its self-test runs. A door that is declared and not there, an
 * event it cannot have, an answer of `{ok:false}` that is not about this PC: each fails the check.
 * `pack` is `{ dir, manifest?, files?, id?, entry? }` (tool-lifecycle.cjs loadPack), `deps` is `{ root, id?, catalog? }`.
 */
async function checkPack(pack, deps = {}) {
  const checks = [];
  const note = (name, ok, detail = "") => {
    checks.push({ name, ok: Boolean(ok), detail: events.redact(oneLine(detail, 300)) });
    return Boolean(ok);
  };
  const finish = (extra = {}) => {
    const bad = checks.find((check) => !check.ok);
    return {
      ok: !bad,
      checks,
      ...(bad ? { error: bad.detail || `${bad.name} failed.` } : {}),
      ...extra,
    };
  };
  const dir = pack?.dir;
  const manifest = pack?.manifest || (dir && readJson(manifestPath(dir) || ""));
  if (!isPlain(manifest)) {
    note("plugin.json", false, "The plugin has no readable plugin.json.");
    return finish();
  }
  const facts = readFacts(manifest);
  const id = deps.id || pack.id || manifest.id || "plugin";
  const entry = pack.entry || manifest.entry || "index.cjs";
  const file = toolPack.packRelative ? toolPack.packRelative(entry) : entry;
  if (
    !note(
      "Entry file",
      Boolean(file) && fs.existsSync(path.join(dir, file)),
      `${entry} is ${file ? "there" : "not a file of the plugin"}`,
    )
  ) {
    checks.at(-1).detail = `The entry file “${entry}” is missing.`;
    return finish();
  }
  const strange = facts.permissions.filter((name) => !permissions.known(name));
  note(
    "Permissions",
    !strange.length,
    strange.length
      ? `FRIDAY does not know the permission ${strange.map((name) => `“${name}”`).join(", ")}.`
      : facts.permissions.length
        ? permissions
            .describe(facts.permissions)
            .map((one) => one.label)
            .join(", ")
        : "asks for nothing",
  );
  const problems = hookProblems(facts);
  if (problems.length) note("Events", false, problems.join(" "));
  const settings = toolPack.normalizeSettings(manifest.settings);
  if (!settings.ok) note("Settings", false, settings.error);
  const times = facts.schedule.map(store.readTime).find((one) => !one.ok);
  if (times) note("Times", false, times.error);
  else if (facts.schedule.length && !facts.hooks.some((one) => one.hook === "on-schedule"))
    note("Times", false, "A plugin with times needs the “on-schedule” event.");
  const used = facts.uses.filter(
    (one) => !/^tools\/[a-z0-9-]+\/[a-z0-9._-]+(?:#[a-z][a-z0-9_]*)?$/.test(one),
  );
  const known = Array.isArray(deps.catalog) ? new Set(deps.catalog.flatMap(catalogNames)) : null;
  const missing = known ? facts.uses.filter((one) => !used.includes(one) && !known.has(one)) : [];
  if (used.length || missing.length)
    note(
      "Tools it uses",
      false,
      `FRIDAY has no ${[...used, ...missing].map((one) => `“${one}”`).join(", ")}.`,
    );
  else if (facts.uses.length && !facts.permissions.includes("tools"))
    note("Tools it uses", false, "A plugin that uses tools needs the “tools” permission.");
  if (checks.some((check) => !check.ok)) return finish();

  const samples = isPlain(manifest.samples) ? manifest.samples : {};
  const doors = [
    ...facts.tools.map((door) => ({ ...door, kind: "Tool" })),
    ...facts.commands.map((door) => ({ ...door, kind: "Command" })),
  ];
  const selfTest = manifest.selfTest || manifest.self_test || null;
  const testName = isPlain(selfTest)
    ? selfTest.export || "selfTest"
    : typeof selfTest === "string"
      ? selfTest
      : "selfTest";
  const tasks = [
    { op: "open", name: "open", look: facts.hooks.map((one) => one.hook) },
    ...facts.hooks.map(({ hook }) => {
      const payload = events.cleanPayload(hook, samples[hook] || events.samplePayload(hook));
      return {
        op: "hook",
        name: `hook:${hook}`,
        hook,
        batch: [payload, payload],
        count: 2,
        lost: 0,
      };
    }),
    ...doors.map((door) => ({
      op: "invoke",
      name: `door:${door.name}`,
      command: door.name,
      args: door.example || {},
    })),
    ...(selfTest
      ? [{ op: "self-test", name: testName, args: (isPlain(selfTest) && selfTest.input) || {} }]
      : []),
  ];
  const root = deps.root || normalizeRoots(deps.roots).workspaceRoot || require("os").tmpdir();
  const dataDir = path.join(
    root,
    "temporary",
    "processing",
    `plugin-check-${crypto.randomBytes(6).toString("hex")}`,
  );
  let run;
  try {
    run = await runOnce({
      root,
      dir,
      entry: file,
      facts,
      id,
      tasks,
      dataDir,
      workspaceRoot: root,
      settings: toolLifecycle.runContext(manifest, null, id).settings || {},
      timeoutMs: deps.timeoutMs,
    });
  } catch (error) {
    note("Starts", false, messageOf(error));
    return finish();
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
  const answerOf = (name) => run.answers.find((one) => one.name === name);
  const opened = answerOf("open");
  if (
    !note("Starts", opened?.ok, opened?.ok ? "opened in the sandbox" : opened?.error || run.error)
  )
    return finish({ output: run.output });
  const judge = (label, answer) => {
    if (!answer?.ok) return note(label, false, answer?.error || run.error || "gave no answer");
    if (saysNo(answer.result))
      return note(label, false, answer.result.error || "answered that it did not work");
    return note(label, true, "ran with its sample");
  };
  for (const { hook } of facts.hooks) judge(`Event ${hook}`, answerOf(`hook:${hook}`));
  for (const door of doors) judge(`${door.kind} ${door.name}`, answerOf(`door:${door.name}`));
  if (selfTest) judge("Self-test", answerOf(testName));
  const found = { tools: opened.tools || [], commands: opened.commands || [] };
  if (!facts.hooks.length && !doors.length && !found.tools.length && !found.commands.length)
    note("Does something", false, "It hears no event and offers no tool, so it would do nothing.");
  return finish({ ...found, output: run.output });
}
const catalogNames = (item) => [
  String(item?.id || ""),
  ...(Array.isArray(item?.actions)
    ? item.actions.map((action) => `${item.id}#${action.name}`)
    : Object.keys(item?.actions || {}).map((name) => `${item.id}#${name}`)),
];

/* -------------------------------------------------------------------- boot */

/** How many plugins open at once at boot. */
const LOAD_CONCURRENCY = 4;

/**
 * Register what the manifest says, cheaply: the folder exists, the entry file exists. No plugin code is read or run and
 * no process starts; the plugin is started by its first command, tool or hook (activate) or by the capability host.
 */
function register(rootOrRoots, plugin) {
  const dir = plugin.path;
  if (!dir) return fail(`Plugin "${plugin.id}" was not found.`);
  const file = manifestPath(dir);
  if (!file) return fail(`Plugin "${plugin.id}" has no readable manifest.`);
  const facts = factsOf({ ...plugin, manifestFile: file });
  const entry = plugin.entry || facts.manifest.entry || "index.cjs";
  if (!fs.existsSync(path.join(dir, entry)))
    return fail(`Plugin "${plugin.id}" entry is missing (${entry}).`);
  registered.set(plugin.id, {
    dir,
    trusted: wantsHostAccess(facts),
    tools: knownNames(plugin.id, "tools", facts),
    commands: knownNames(plugin.id, "commands", facts),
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
 * A plugin folder an old FRIDAY put straight under plugins/ moves to plugins/installed, where the list, the switches and
 * the checks are. It stays off until it is tested, like any folder that was put there by hand.
 */
function adoptLoose(workspaceRoot) {
  const base = pluginsDir(workspaceRoot);
  let names = [];
  try {
    names = fs.readdirSync(base, { withFileTypes: true });
  } catch {
    return [];
  }
  const moved = [];
  for (const entry of names) {
    const from = path.join(base, entry.name);
    if (!entry.isDirectory() || entry.name.startsWith(".") || !manifestPath(from)) continue;
    const to = path.join(base, "installed", entry.name);
    if (fs.existsSync(to)) continue;
    try {
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.renameSync(from, to);
      moved.push(entry.name);
    } catch {
      /* in use: it is looked at again the next time FRIDAY starts */
    }
  }
  if (moved.length) capabilities.invalidate?.();
  return moved;
}

/**
 * What a plugin outside plugins/installed and plugins/core saved while its folder went by its bare name is copied to its own
 * folder, once. The bare folder stays: FRIDAY 1.3.5.7 reads it after a rollback. Until the copy is whole the plugin goes on
 * with the bare folder, so a full disk or a file in use never shows it empty.
 */
function adoptData(roots) {
  const items = catalogItems(roots);
  for (const item of items) {
    waitingData.delete(`${roots.workspaceRoot}|${item.id}`);
    const own = dataDirFor(item.path, item.id, roots.workspaceRoot);
    const slug = pluginSlug(item.id);
    if (path.basename(own) === slug || items.some((one) => one !== item && idsMatch(one, slug)))
      continue;
    const old = path.join(roots.workspaceRoot, "plugins", "data", slug);
    const root = roots.workspaceRoot;
    const step = `0003-plugin-data/${item.id}`;
    if (fs.existsSync(own) || !fs.existsSync(old) || dataMigrations.isApplied(root, step)) continue;
    const partial = `${own}.partial`;
    try {
      fs.rmSync(partial, { recursive: true, force: true });
      for (const entry of fs.readdirSync(old, { recursive: true, withFileTypes: true })) {
        const from = path.join(entry.parentPath, entry.name);
        const to = path.join(partial, path.relative(old, from));
        if (entry.isDirectory()) fs.mkdirSync(to, { recursive: true });
        else if (entry.isFile() && !dataMigrations.copyChecked(from, to))
          throw new Error(`${from} could not be copied`);
      }
      fs.mkdirSync(partial, { recursive: true });
      const moved = require("./archive-safe.cjs").renameWithRetry(partial, own);
      if (!moved.ok) throw moved.error;
      dataMigrations.record(root, step);
    } catch {
      fs.rmSync(partial, { recursive: true, force: true });
      waitingData.set(`${root}|${item.id}`, old);
    }
  }
}

/**
 * Register every enabled plugin at boot or after a workspace change. Registration reads manifests only (no code, no
 * process), so 10 or 1000 plugins cost the same few milliseconds each; `lazy: false` also starts the ones that
 * declared `onStartupFinished`. Results keep the plugin order.
 */
async function loadEnabled(rootOrRoots, services, options = {}) {
  const roots = normalizeRoots(rootOrRoots);
  if (roots.workspaceRoot) {
    const moved = adoptLoose(roots.workspaceRoot);
    if (moved.length) services?.log?.(`plugins moved to plugins/installed: ${moved.join(", ")}`);
    adoptData(roots);
  }
  forgetSubscriptions();
  const wanted = catalogItems(roots).filter((item) => item.enabled);
  const eager = options.lazy === false;
  const limit = Math.max(1, Math.floor(Number(options.concurrency)) || LOAD_CONCURRENCY);
  return eachOf(
    wanted,
    async (plugin) => {
      let outcome;
      try {
        outcome = register(roots, plugin);
        if (outcome.ok && eager && wantsStartup(plugin))
          outcome = await activate(roots, plugin.id, services, { foreground: false });
      } catch (error) {
        outcome = fail(messageOf(error));
      }
      return { id: plugin.id, ...outcome };
    },
    limit,
  );
}

/* ------------------------------------------------------------------- notes */

const INSIGHT_WARN_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * What the plugins say: each may keep one visible note (`ctx.friday.card`, or `insight.json` in its data folder):
 * `{ level: "info" | "good" | "warn", title, text, metrics?, actions?, at }`. Every word is cut, cleaned of secrets and
 * marked `flagged` when it reads as an order to FRIDAY; it is a plugin's text, so it is data to whoever reads it.
 */
function insights(rootOrRoots) {
  const roots = normalizeRoots(rootOrRoots);
  if (!roots.workspaceRoot) return [];
  const { cleanCard } = require("./plugin-broker.cjs");
  const out = [];
  for (const item of catalogItems(roots)) {
    const raw = readJson(
      path.join(dataDirFor(item.path, item.id, roots.workspaceRoot), "insight.json"),
    );
    if (!isPlain(raw)) continue;
    const card = cleanCard(raw, item.name);
    // A warning nobody refreshed for a day is history, not news: show it as plain info.
    if (card.level === "warn" && Date.now() - card.at > INSIGHT_WARN_TTL_MS) card.level = "info";
    const flagged = toolPack.scanDescriptions({ name: card.title, summary: card.text }).length > 0;
    out.push({
      id: item.id,
      name: item.name,
      enabled: Boolean(item.enabled),
      ...card,
      private:
        factsOf(item).manifest.private === true ||
        factsOf(item).permissions.some((name) => permissions.PERMISSIONS[name]?.private),
      ...(flagged ? { flagged: true } : {}),
    });
  }
  const rank = { warn: 0, info: 1, good: 2 };
  return out.sort((a, b) => rank[a.level] - rank[b.level] || b.at - a.at);
}

/* ------------------------------------------------------- capability host */

/** The registry record the capability host reads for one plugin (manifest facts; the host keeps the runtime state). */
function hostRecord(id) {
  const plugin = find(bound(runtime.roots) || {}, id);
  if (!plugin) return null;
  const live = loaded.get(plugin.id);
  return {
    id: plugin.id,
    kind: "plugin",
    // The shipped ones share one worker, so one more of them is no process more.
    shared: isShared(plugin),
    enabled: plugin.enabled,
    runnable: entryPresent(plugin),
    trusted: live ? Boolean(live.trusted) : wantsHostAccess(plugin.facts),
    startupTimeoutMs: Number(plugin.facts.manifest.startupTimeoutMs) || undefined,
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
    const plugin = find(bound(runtime.roots) || {}, rec.id);
    if (plugin) closeWorker(plugin);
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
  forgetSubscriptions();
}

const hostRegistry = { get: (id) => hostRecord(String(id || "")) };

/** The kill switch and quit: what waited is forgotten, every plugin stopped, every worker killed. */
async function stopAll(why = "stop-everything") {
  runtime.epoch += 1;
  if (why === "quit") runtime.closing = true;
  runtime.queue?.clear();
  if (runtime.pool) runtime.pool.closeAll(why);
  await Promise.all([...loaded.keys()].map((id) => unload(id)));
  if (runtime.pool && typeof runtime.pool.whenStopped === "function")
    await runtime.pool.whenStopped();
  return { ok: true };
}

/** Close pooled workers idle past `idleMs` when no capability host is bound (with one, `tick` does it). */
function sweepIdle(now = Date.now(), idleMs = 60_000) {
  return runtime.pool && !runtime.host ? runtime.pool.sweep(now, idleMs) : [];
}

const hookStats = () => runtime.queue?.stats() || {};

/** What is registered and what is running, for governor:status and the tests. */
function status() {
  return {
    registered: registered.size,
    active: [...loaded.keys()],
    activating: [...activating.keys()],
    paused: [...strikes.keys()].filter(isPaused),
    pool: runtime.pool ? runtime.pool.stats() : { live: 0, cap: runtime.poolMax ?? 2 },
    hooks: hookStats(),
  };
}

/** Forget runtime state (tests and a workspace switch). Running plugins are not touched: use stopAll for that. */
function resetRuntime() {
  for (const map of [
    registered,
    discovered,
    strikes,
    lastRuns,
    lastRunAt,
    eventLog,
    cardStamps,
    workerBases,
    factsCache,
  ])
    map.clear();
  runtime.queue?.clear();
  forgetSubscriptions();
  hookPolicyOverride = {};
  timesAt = 0;
  if (cardTimer) clearTimeout(cardTimer);
  cardTimer = null;
  if (indexTimer) clearTimeout(indexTimer);
  indexTimer = null;
  cardsChanged.clear();
  const epoch = runtime.epoch + 1;
  for (const key of Object.keys(runtime)) runtime[key] = null;
  Object.assign(runtime, { managed: false, closing: false, epoch });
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
  grantRequest,
  setGrant,
  invoke,
  tools,
  toolCatalog,
  resolveTool,
  invokeTool,
  checkPack,
  loadEnabled,
  activate,
  register,
  bootOptions,
  bindHost,
  hostRegistry,
  hostDriver,
  stopAll,
  sweepIdle,
  tick,
  status,
  hookStats,
  hookPolicy,
  resetRuntime,
  configureForTests,
  forgetSubscriptions,
  pluginsDir,
  dispatch,
  emitEvent,
  noteRun,
  noteSense,
  guardTool,
  pluginsForHook,
  idsMatch,
  dataDirFor,
  checkUpdates,
  declaredGithubSource,
  comparePluginVersions,
};
