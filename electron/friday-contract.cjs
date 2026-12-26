/**
 * FRIDAY · ONE canonical structure contract.
 *
 * This file is the single source of truth for
 *   * the FRIDAY_ROOT folder contract (canonical names, legacy aliases,
 *     required sub-folders), and
 *   * the capability trees (which trees exist, which segments they have and
 *     which manifest filenames count).
 *
 * `electron/friday-paths.cjs` (path resolver), `electron/workspace.cjs`
 * (verify/repair), `electron/capabilities.cjs` (discovery), `core/discovery.ts`
 * and `scripts/init-runtime.cjs` all read this contract instead of declaring
 * their own copy, so a folder can never be "required" by one subsystem and
 * unknown to another. Arrange `SOURCE_LAYOUT.trees.capabilities.folders` is
 * generated from `TREES` (`capabilityLayoutFolders`).
 */
const path = require("node:path");

/** The source checkout this file lives in (build/diagnostics only). */
const CHECKOUT_ROOT = path.resolve(__dirname, "..");

/**
 * Canonical folder registry.
 *   aliases  — historical / alternative locations, relative to the root. An
 *              existing alias always wins so no user data is orphaned.
 *   children — required sub-folders of the canonical folder.
 */
const FOLDERS = {
  // THE PROGRAM FOLDER. Setup installs FRIDAY.exe and its resources into
  // "<root>/App" ($INSTDIR), a sibling of every data folder below. It is part
  // of the single scannable root — FRIDAY reads it to debug and repair itself
  // — but it is NEVER a data store: a normal uninstall and every in-place
  // upgrade replace it wholesale, so nothing persistent may be created here.
  app: { aliases: ["App"], children: [] },
  core: {
    aliases: ["Core"],
    children: ["config", "services", "orchestrator", "event_bus", "security"],
  },
  frontend: { aliases: ["Frontend", "ui", "src"], children: [] },
  backend: { aliases: ["Backend", "kernel", "server"], children: ["api", "services", "workers"] },
  ai: { aliases: ["AI", "Ai"], children: ["providers", "router", "agents", "prompts", "tools"] },
  // Legacy model stores FRIDAY has historically used, listed before the
  // case-only variant so a real second store (data/models, cache/models) is
  // migrated first; on case-insensitive volumes a case-only folder already IS
  // the canonical one.
  models: {
    aliases: ["data/models", "cache/models", "Models"],
    children: ["local", "cloud", "embeddings", "vision", "speech", "image"],
  },
  providers: {
    aliases: ["Providers"],
    children: [
      "ollama",
      "lmstudio",
      "llamacpp",
      "openai",
      "anthropic",
      "gemini",
      "deepseek",
      "mistral",
      "groq",
      "openrouter",
    ],
  },
  agents: {
    aliases: ["Agents"],
    children: [
      "developer",
      "coding",
      "research",
      "automation",
      "system",
      "vision",
      "voice",
      "installer",
      "updater",
      "custom",
    ],
  },
  // REGISTRY_HOMES writable slots (import-classify.cjs) — same names TREES
  // already uses, listed here so FOLDERS/NAMES/ensureStructure own them.
  skills: { aliases: ["Skills"], children: ["custom"] },
  plugins: { aliases: ["Plugins"], children: ["installed"] },
  modules: { aliases: ["Modules"], children: ["custom"] },
  workflows: { aliases: ["Workflows"], children: ["saved"] },
  tools: { aliases: ["Tools"], children: ["developer", "automation", "system", "custom"] },
  memory: {
    aliases: ["Memory"],
    children: ["conversations", "long_term", "projects", "preferences"],
  },
  knowledge: { aliases: ["Knowledge"], children: ["documents", "embeddings", "indexes"] },
  // Owner Library: uploaded / generated / modified files under FRIDAY_ROOT.
  // One index + items folder — not a second cloud drive or Import & Build.
  library: { aliases: ["Library"], children: ["items"] },
  database: { aliases: ["Database", "db"], children: ["migrations"] },
  data: { aliases: ["Data"], children: [] },
  state: { aliases: ["data/state"], children: [] },
  preferences: { aliases: ["Preferences"], children: [] },
  tasks: { aliases: ["data/tasks"], children: [] },
  voices: { aliases: ["resources/voices"], children: [] },
  browser: { aliases: ["config/browser"], children: [] },
  sandbox: { aliases: ["Sandbox"], children: [] },
  workspace: { aliases: [], children: [] },
  projects: { aliases: ["Projects"], children: [] },
  downloads: { aliases: ["Downloads"], children: [] },
  installer: { aliases: ["Installer"], children: ["installers", "manifests", "logs"] },
  updates: { aliases: ["Updates"], children: ["pending", "backups", "manifests"] },
  runtime: { aliases: ["app/runtime"], children: [] },
  logs: { aliases: ["Logs"], children: [] },
  cache: { aliases: ["Cache"], children: [] },
  temporary: { aliases: ["Temp", "temp", "tmp"], children: [] },
  testing: { aliases: ["Testing", "tests"], children: [] },
  experimental: { aliases: ["Experimental"], children: [] },
  backups: { aliases: ["Backups"], children: [] },
  assets: { aliases: ["Assets"], children: ["icons", "logo", "themes", "sounds"] },
  config: { aliases: ["Config"], children: [] },
  security: { aliases: ["Security"], children: ["credentials"] },

  docs: { aliases: ["Docs", "documentation"], children: [] },
};

const NAMES = Object.keys(FOLDERS);

/**
 * The canonical folder that holds the installed program files. One root,
 * two roles: `<root>/app` is the application, everything else beside it is
 * data. Installer (installer/build/installer.nsh), path service and the
 * workspace scanner all read this one constant.
 */
const PROGRAM_FOLDER = "app";

/** Is this root-relative path the program folder (or inside it)? */
const isProgramPath = (relative) =>
  /^app([\\/]|$)/i.test(String(relative || "").replace(/^[\\/]+/, ""));

/** Path candidates for one canonical folder, canonical name first. */
const candidates = (name) => {
  const entry = FOLDERS[name];
  if (!entry) return null;
  return [name, ...entry.aliases];
};

/**
 * Legacy aliases.
 *
 * With a folder name, return every historical path for that specific canonical
 * folder so migration tests and repair code exercise real second-store paths
 * such as `data/models` before case-only spellings like `Models`.
 *
 * Without a folder name, return the workspace resolver map. That map must stay
 * first-segment-only because it is used while resolving nested required folders.
 */
const legacyAliases = (name = null) => {
  if (name) return [...(FOLDERS[name]?.aliases || [])];
  const out = {};
  for (const name of NAMES) out[name] = FOLDERS[name].aliases.filter((a) => !a.includes("/"));
  return out;
};

/** Capability trees — the one definition used by every discovery pass. */
const TREES = {
  agents: {
    segments: ["system", "core", "custom", "installed"],
    names: ["manifest.json", "agent.json"],
  },
  skills: {
    segments: ["core", "system", "custom", "installed", "experimental"],
    names: ["manifest.json", "skill.json"],
  },
  tools: {
    segments: [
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
    ],
    names: ["manifest.json", "tool.json"],
  },
  modules: {
    segments: ["ai", "system", "automation", "communication", "developer", "ui", "custom"],
    names: ["manifest.json", "module.json"],
  },
  plugins: {
    segments: ["core", "installed", "marketplace", "disabled", "sandbox", "updates"],
    names: ["manifest.json", "plugin.json"],
  },
  workflows: {
    segments: ["core", "active", "saved", "templates", "schedules", "history"],
    names: ["manifest.json", "workflow.json"],
  },
  models: {
    segments: ["local", "cloud", "downloaded", "configs"],
    names: ["manifest.json", "model.json"],
  },
};

/**
 * The segments that belong to the owner alone: what he installs, writes or edits lies there. An update never places a file
 * in one and a build never ships one, so nothing of FRIDAY's own may lie there either (core/__tests__/owner-folders.test.ts
 * keeps this equal to the update's own list, scripts/update-root.cjs PROTECTED_AREAS).
 */
const OWNER_SEGMENTS = Object.freeze({
  agents: Object.freeze(["custom", "installed"]),
  skills: Object.freeze(["custom", "installed"]),
  tools: Object.freeze(["custom"]),
  modules: Object.freeze(["custom", "ai"]),
  plugins: Object.freeze(["installed", "disabled"]),
  workflows: Object.freeze(["saved"]),
});
const isOwnerSegment = (tree, segment) =>
  Object.prototype.hasOwnProperty.call(OWNER_SEGMENTS, tree) &&
  OWNER_SEGMENTS[tree].includes(segment);

/**
 * Up to 1.3.5.7 FRIDAY's own plugins, skills and workflows lay in a folder of the owner. They ship in `core` now, and the
 * old id of each is an alias of the new one (capabilities.cjs `normalize`): the one rule for all of them, never a list.
 */
const SHIPPED_HOME = "core";
const FORMER_HOMES = Object.freeze({
  plugins: "installed",
  skills: "custom",
  workflows: "saved",
});
const rehome = (id, from, to) => {
  const [tree, segment, ...rest] = String(id || "").split("/");
  if (!Object.prototype.hasOwnProperty.call(FORMER_HOMES, tree) || !rest.join("/")) return "";
  const home = { former: FORMER_HOMES[tree], shipped: SHIPPED_HOME };
  return segment === home[from] ? [tree, home[to], ...rest].join("/") : "";
};
/** "plugins/installed/x" -> "plugins/core/x", where it would ship today; "" for any other id. An action stays with it. */
const shippedIdOf = (id) => rehome(id, "former", "shipped");
/** "plugins/core/x" -> "plugins/installed/x", the id it went by before; "" for any other id. */
const formerIdOf = (id) => rehome(id, "shipped", "former");

/**
 * Capability folders for the source checkout AND the selected FRIDAY folder.
 * Generated from TREES so arrange / ensureStructure / verify cannot drift.
 */
function capabilityLayoutFolders() {
  const out = [];
  for (const [tree, config] of Object.entries(TREES)) {
    for (const segment of config.segments) out.push(`${tree}/${segment}`);
    out.push(`${tree}/manifests`);
  }
  return [...new Set(out)].sort();
}

/** Every folder in the contract, as root-relative POSIX paths. */
function requiredFolders() {
  return [
    ...new Set([
      ...NAMES.flatMap((name) => [
        name,
        ...FOLDERS[name].children.map((child) => `${name}/${child}`),
      ]),
      ...capabilityLayoutFolders(),
    ]),
  ];
}
const SOURCE_LAYOUT = {
  version: 2,
  owner: "Devendra Singh Meena (devendrarj25)",
  trees: {
    code: {
      folders: [
        "src/routes",
        "src/components/friday",
        "src/components/ui",
        "src/hooks",
        "src/lib/friday",
        "src/lib/friday/brain",
        "src/lib/friday/self",
        "src/lib/friday/voice-engine",
        "src/renderer",
        "core",
        "electron",
        "kernel",
        "scripts",
        "scripts/git-hooks",
        "builder",
        "installer",
        "updater",
        "testing",
        "system",
      ],
    },
    capabilities: {
      folders: capabilityLayoutFolders(),
    },
    data: {
      folders: [
        "backup/config",
        "backup/database",
        "backup/memory",
        "backup/plugins",
        "backup/releases",
        "brain-data/instructions",
        "brain-data/knowledge",
        "brain-data/learned-context",
        "brain-data/personality",
        "brain-data/preferences",
        "brain-data/goals",
        "brain-data/reflections",
        "brain-data/skills-learned",
        "config/ai",
        "config/memory",
        "config/paths",
        "config/permissions",
        "config/plugins",
        "config/system",
        "config/user",
        "config/network",
        "config/security",
        "config/updates",
        "config/voice",
        "conversations/active",
        "conversations/attachments",
        "conversations/exports",
        "conversations/history",
        "conversations/sessions",
        "conversations/summaries",
        "conversations/pinned",
        "database/backups",
        "database/indexes",
        "database/migrations",
        "database/exports",
        "debug/crash-dumps",
        "debug/diagnostics",
        "debug/errors",
        "debug/performance",
        "debug/reports",
        "debug/traces",
        "memory/archived",
        "memory/consolidations",
        "memory/daily",
        "memory/embeddings",
        "memory/episodic",
        "memory/imports",
        "memory/indexes",
        "memory/permanent",
        "memory/runbooks",
        "memory/semantic",
        "memory/temporary",
        "memory/working",
        "memory/summaries",
        "releases/current",
        "releases/installers",
        "releases/manifests",
        "releases/previous",
        "releases/notes",
        "resources/animations",
        "resources/assets",
        "resources/fonts",
        "resources/icons",
        "resources/logo",
        "resources/sounds",
        "resources/samples",
        "resources/themes",
        "resources/wake",
        "temporary/cache",
        "temporary/downloads",
        "temporary/generated",
        "temporary/processing",
        "temporary/sessions",
        "temporary/uploads",
      ],
    },
  },
  transient: {
    emptyDirs: [
      "debug/reports",
      "debug/diagnostics",
      "debug/errors",
      "debug/crash-dumps",
      "debug/performance",
      "debug/traces",
      "temporary/cache",
      "temporary/generated",
      "temporary/processing",
    ],
    removeGlobs: ["**/__pycache__", "**/*.pyc", ".tmp-doctor-db"],
  },
  forbidden: {
    paths: ["src/main", "src/preload", "src/pages", "src/App.tsx"],
    canonical: {
      "src/main": "electron/main.cjs",
      "src/preload": "electron/preload.cjs",
      "src/pages": "src/routes",
      "src/App.tsx": "src/renderer/App.tsx",
    },
  },
};

/**
 * The FRIDAY root as seen by a process that is not the Electron main process
 * (scripts, core/* modules, tests). The main process owns selection and
 * exports it as FRIDAY_ROOT; nothing here invents a folder.
 */
function rootFromEnv() {
  const value = process.env["FRIDAY_ROOT"] || process.env["FRIDAY_WORKSPACE_ROOT"] || "";
  return value ? path.resolve(value) : null;
}

/**
 * Real path containment. A string prefix would accept a sibling whose name
 * merely starts with the root name.
 */
function contains(base, target) {
  const rel = path.relative(path.resolve(base), path.resolve(target));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/**
 * Resolve a user-supplied path inside a FRIDAY root. Relative paths join the
 * root; absolute paths are accepted only when they stay inside it.
 */
function resolveInside(root, inputPath) {
  if (!root)
    return {
      ok: false,
      error: "No FRIDAY folder is selected — choose the FRIDAY folder first.",
    };
  const raw = String(inputPath || ".").trim() || ".";
  const target = path.resolve(root, raw);
  if (!contains(root, target))
    return { ok: false, error: "That path is outside the selected FRIDAY folder." };
  return {
    ok: true,
    path: target,
    relative: path.relative(root, target).replace(/\\/g, "/") || ".",
  };
}

/**
 * The root every *persistent* write must resolve against. There is no
 * working-directory fallback on purpose: writing FRIDAY data next to whatever
 * folder a process happened to start in is what created duplicate stores.
 */
function requireRoot() {
  const root = rootFromEnv();
  if (!root)
    throw new Error(
      "No FRIDAY root selected (FRIDAY_ROOT is not set). Persistent FRIDAY data must live inside the selected FRIDAY folder.",
    );
  return root;
}

/**
 * Read-only scan root. Discovery may inspect the source checkout while
 * developing; this is diagnostics/discovery only and is never used to decide
 * where persistent data is written.
 */
function resolveScanRoot() {
  return rootFromEnv() || CHECKOUT_ROOT;
}

/**
 * Who owns each top-level folder of the FRIDAY root. Every update path asks
 * this one table instead of keeping its own list, so "what may an update touch"
 * has one answer:
 *
 *   program   replaced by an update from the new package (the program and the
 *             source trees that ship with it);
 *   shared    shipped defaults and the owner's own additions side by side. A
 *             package adds or replaces only the files it carries, and nothing the
 *             owner added is ever removed;
 *   data      the owner's and FRIDAY's own data. A package never replaces a file
 *             that is already there and nothing here is ever deleted;
 *   backedUp  the small part of the owner's data that is also copied before an
 *             update and put back by a rollback (large folders are not copied
 *             into every backup).
 *
 * `models` is shared on purpose: the source tree ships code in `models/` while
 * the same folder holds the downloaded weights.
 */
const OWNERSHIP = {
  program: [
    "app",
    "core",
    "frontend",
    "backend",
    "src",
    "electron",
    "kernel",
    "scripts",
    "builder",
    "updater",
    "public",
    "docs",
    "testing",
    "releases",
  ],
  shared: [
    "config",
    "agents",
    "skills",
    "plugins",
    "modules",
    "workflows",
    "tools",
    "models",
    "providers",
    "ai",
    "assets",
    "resources",
    "system",
    "installer",
    "experimental",
  ],
  data: [
    "memory",
    "conversations",
    "brain-data",
    "database",
    "security",
    "voices",
    "downloads",
    "logs",
    "backup",
    "backups",
    "temporary",
    "library",
    "knowledge",
    "data",
    "state",
    "preferences",
    "tasks",
    "projects",
    "workspace",
    "sandbox",
    "browser",
    "cache",
    "runtime",
    "updates",
  ],
  backedUp: [
    "config",
    "security",
    "memory",
    "conversations",
    "brain-data",
    "database",
    "workflows",
    "agents",
    "skills",
    "plugins",
    "modules",
  ],
};

/**
 * Owner data that sits inside a shared folder: the recorded voices live in resources/, whose other files are program
 * resources an update replaces. The update paths (CLI Git route, archive route, in-app source update, importer) all
 * protect these sub-paths through isOwnerData(), never a second list.
 */
const DATA_SUBPATHS = ["resources/voices"];

/**
 * Places an update protects that are not OWNERSHIP folders: installations, caches, update state and tool state under the
 * FRIDAY folder. scripts/update-root.cjs PROTECTED_AREAS = OWNERSHIP.data + backedUp + these, and
 * core/__tests__/ownership-contract.test.ts fails when a name is missing from either side.
 */
const UPDATE_EXTRAS = Object.freeze({
  App: "an installed copy of the app next to the data",
  profiles: "browser and tool profiles",
  engines: "downloaded engines",
  training: "local training data",
  debug: "debug captures",
  ".cache": "tool caches",
  "inventory.json": "install inventory",
  "integrity.json": "install integrity record",
  "installer/installers": "downloaded installers",
  "installer/logs": "installer logs",
  "installer/manifests": "installer manifests",
  "system/update-record.json": "the shared update record",
  "system/update-archive.json": "the archive baseline",
});

/** True when a root-relative path is the owner's data by OWNERSHIP.data or DATA_SUBPATHS (never replaced by an update). */
function isOwnerData(relative) {
  const name = String(relative || "")
    .replace(/\\/g, "/")
    .replace(/^\/+/, "")
    .toLowerCase();
  const top = name.split("/")[0];
  if (OWNERSHIP.data.includes(top)) return true;
  return DATA_SUBPATHS.some((p) => name === p || name.startsWith(`${p}/`));
}

/**
 * `models/` is shared: the source tree ships code there while the same folder holds the downloaded weights. An update only
 * ever places source files (code and notes) in it, never anything else, whether or not a file of that name exists.
 */
const MODELS_PLACEABLE = /\.(?:ts|tsx|js|cjs|mjs|py|md)$/i;

/**
 * True when an update archive (CMD archive route, in-app source update, importer) must never place this root-relative
 * path: the owner's data (isOwnerData), the update's own state and tools (UPDATE_EXTRAS), and anything in models/ that is not source. Exists-or-not makes no difference.
 */
function isNeverPlaced(relative) {
  if (isOwnerData(relative)) return true;
  const name = String(relative || "")
    .replace(/\\/g, "/")
    .replace(/^\/+/, "")
    .toLowerCase();
  // Installations, caches, tool state and the update's own record (UPDATE_EXTRAS) are never source either.
  if (
    Object.keys(UPDATE_EXTRAS).some((extra) => {
      const p = extra.toLowerCase();
      return name === p || name.startsWith(`${p}/`);
    })
  )
    return true;
  return name.split("/")[0] === "models" && name.includes("/") && !MODELS_PLACEABLE.test(name);
}

/** The class of a root-relative path's top folder: program, shared, data, or null when unknown. */
function ownerOf(relative) {
  const top = String(relative || "")
    .replace(/^[\\/]+/, "")
    .split(/[\\/]/)[0]
    .toLowerCase();
  for (const kind of ["program", "shared", "data"]) {
    if (OWNERSHIP[kind].includes(top)) return kind;
  }
  return null;
}

/** Folders an update, reinstall or normal uninstall must leave in place: everything but the program. */
const NEVER_DELETED = [...new Set([...OWNERSHIP.backedUp, ...OWNERSHIP.shared, ...OWNERSHIP.data])];

/**
 * Folders "Change FRIDAY folder > Copy my data" does not copy: update and installer state, scratch space and the
 * program-side resources, which the new folder gets from the app itself. Every other owner-data folder is copied, so a
 * data folder added to OWNERSHIP is carried over without touching the move code.
 */
const MIGRATION_SKIPPED = [
  "backup",
  "backups",
  "updates",
  "temporary",
  "installer",
  "system",
  "assets",
  "providers",
  "ai",
  "experimental",
  "resources",
];

/** Root-relative folders a data move copies, derived from OWNERSHIP (never a second list). */
function migrationFolders() {
  const skipped = new Set(MIGRATION_SKIPPED);
  const folders = NEVER_DELETED.filter((name) => !skipped.has(name));
  // The one owner-made part of resources/ (recorded voices) is data.
  folders.push(path.join("resources", "voices"));
  return folders;
}

module.exports = {
  OWNER_SEGMENTS,
  isOwnerSegment,
  SHIPPED_HOME,
  FORMER_HOMES,
  shippedIdOf,
  formerIdOf,
  MIGRATION_SKIPPED,
  migrationFolders,
  FOLDERS,
  OWNERSHIP,
  DATA_SUBPATHS,
  UPDATE_EXTRAS,
  isOwnerData,
  isNeverPlaced,
  ownerOf,
  NEVER_DELETED,
  NAMES,
  PROGRAM_FOLDER,
  isProgramPath,
  TREES,
  capabilityLayoutFolders,
  SOURCE_LAYOUT,
  CHECKOUT_ROOT,
  candidates,
  requiredFolders,
  legacyAliases,
  rootFromEnv,
  requireRoot,
  resolveScanRoot,
  contains,
  resolveInside,
};
