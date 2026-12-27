/**
 * FRIDAY · ONE canonical structure contract.
 *
 * This file is the single source of truth for
 *   * PATHS: every place of the FRIDAY folder, whose it is, and what each phase (install, update, uninstall, reinstall)
 *     does with it. All folder lists of the product are views of this table;
 *   * ALIASES: the older names of a folder, which are still found; and
 *   * TREES: the capability trees, their segments and their manifest names.
 *
 * Electron and the scripts require it. The kernel, an updater and other tools read it as data:
 * config/project-structure.json, written by scripts/arrange-project.cjs --fix, which also writes the generated blocks of
 * .gitignore and electron-builder.yml. `npm run arrange:check` fails when a tracked file has no class, lies in a place
 * that is not FRIDAY's, or a generated part differs.
 */
const path = require("node:path");

/** The source checkout this file lives in (build/diagnostics only). */
const CHECKOUT_ROOT = path.resolve(__dirname, "..");

/**
 * The older names of each folder, relative to the root. An existing one always wins, so no file of the owner is orphaned
 * by a new name. "<root>/App" is the installed program: Setup replaces it whole, so nothing that lasts may lie in it.
 */
const ALIASES = {
  app: ["App"],
  core: ["Core"],
  frontend: ["Frontend", "ui", "src"],
  backend: ["Backend", "kernel", "server"],
  ai: ["AI", "Ai"],
  models: ["data/models", "cache/models", "Models"],
  providers: ["Providers"],
  agents: ["Agents"],
  skills: ["Skills"],
  plugins: ["Plugins"],
  modules: ["Modules"],
  workflows: ["Workflows"],
  tools: ["Tools"],
  memory: ["Memory"],
  knowledge: ["Knowledge"],
  library: ["Library"],
  database: ["Database", "db"],
  data: ["Data"],
  state: ["data/state"],
  preferences: ["Preferences"],
  tasks: ["data/tasks"],
  voices: ["resources/voices"],
  browser: ["config/browser"],
  sandbox: ["Sandbox"],
  workspace: [],
  projects: ["Projects"],
  downloads: ["Downloads"],
  installer: ["Installer"],
  updates: ["Updates"],
  runtime: ["app/runtime"],
  logs: ["Logs"],
  cache: ["Cache"],
  temporary: ["Temp", "temp", "tmp"],
  testing: ["Testing", "tests"],
  experimental: ["Experimental"],
  backups: ["Backups"],
  assets: ["Assets"],
  config: ["Config"],
  security: ["Security"],
  docs: ["Docs", "documentation"],
};

/**
 * The canonical folder that holds the installed program files. One root, two roles: `<root>/App` is the application,
 * everything else beside it is data.
 */
const PROGRAM_FOLDER = "app";

/** Is this root-relative path the program folder (or inside it)? */
const isProgramPath = (relative) =>
  /^app([\\/]|$)/i.test(String(relative || "").replace(/^[\\/]+/, ""));

/** Path candidates for one canonical folder, canonical name first. */
const candidates = (name) =>
  Object.prototype.hasOwnProperty.call(ALIASES, name) ? [name, ...ALIASES[name]] : null;

/**
 * Legacy aliases. With a folder name: every older path of that folder (a second store such as `data/models` before the
 * spelling `Models`). Without one: the map of the workspace resolver, first segment only, because it is used while
 * nested folders are resolved.
 */
const legacyAliases = (name = null) => {
  if (name) return [...(ALIASES[name] || [])];
  const out = {};
  for (const one of Object.keys(ALIASES)) out[one] = ALIASES[one].filter((a) => !a.includes("/"));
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

/** The map in plain words, written into the FRIDAY folder. */
const FOLDERS_TEXT = "FRIDAY-FOLDERS.txt";

/**
 * THE ONE TABLE: every place of the FRIDAY folder, whose it is and what may happen to it. The longest path that fits a file
 * decides (`classOf`), so each file has exactly one class. All other lists of folders are views of this table: the update,
 * the backup, the folder change, the packing lists, .gitignore, the uninstall phases, the maps in the documents and
 * FRIDAY-FOLDERS.txt.
 *
 *   path    in its real letter case; "/" at the end = a folder and all in it, "*" at the end = every name that starts so
 *   kind    one of KINDS
 *   about   one plain line: what is in it
 *   make    made by setup and at the first start, also while it is empty
 *   by      the file that uses it (every place that is made must name one: nothing is made for nobody)
 *   floor   false = only the rule for names nobody listed: an update may bring a file of FRIDAY's there. Every other place
 *           that is not hers is a named place of the owner, and no package can write there, whatever it says
 *   retired a name of an older FRIDAY: known and protected where it exists, not made any more
 *   pack    a file the build writes that goes into the program all the same
 *   area    the group of a top folder in OWNERSHIP; extra = why an update protects a place outside those groups
 *   other   a program with a Setup of its own
 *   clear   emptied when FRIDAY is uninstalled and the data is kept: it can be made again and costs nothing
 *   move    false = it belongs to this folder: not carried along when he chooses another FRIDAY folder
 *   store   false = too big or too changing for a copy of each file: compared by name, size and time
 *   putBack "missing" = a rollback brings a file back only when it is gone or damaged, so newer work is never replaced
 */
const HERS_AT_ROOT = [
  ".editorconfig",
  ".gitattributes",
  ".gitignore",
  ".gitleaksignore",
  ".npmrc",
  ".prettierignore",
  ".prettierrc",
  "AGENTS.md",
  "ARCHITECTURE.md",
  "AUDIT.md",
  "CHANGELOG.md",
  "CLAUDE.md",
  "CONTRIBUTING.md",
  "FRIDAY_STATE.md",
  "INSTALL.md",
  "LICENSE",
  "README.md",
  "RELEASE.md",
  "SECURITY.md",
  "VERSIONING.md",
  "components.json",
  "electron-builder.yml",
  "eslint.config.js",
  "package-lock.json",
  "package.json",
  "pyrightconfig.json",
  "requirements.txt",
  "ruff.toml",
  "tsconfig.json",
  "vite.config.ts",
  "vite.electron.config.ts",
  "vitest.config.ts",
];
/** What FRIDAY keeps beside the folders: rebuilt when missing. */
const RECORDS_AT_ROOT = [
  "boot.json",
  "friday.json",
  "integrity.json",
  "inventory.json",
  "manifest.json",
  "permissions.json",
  "registry.json",
  "root.json",
  "storage.json",
  "transfers.json",
  "version.json",
  "workspace.json",
];
/** Every shipped name in config/. Any other name there is the owner's setting. */
const SHIPPED_CONFIG = {
  "advisory-allow.json": "known advisories and why they do not apply",
  "agent-toolkit.json": "programs setup installs for the work of an agent",
  "agents-lock.json": "lock of the rulebook",
  "app-profiles.json": "how to drive well-known Windows programs",
  "brain-wiring-ledger.json": "parts of the brain that nothing uses yet",
  "capability-ttl.json": "how long an idle item keeps running",
  "chat-tiers.json": "which model answers which question",
  "cloud-models.json":
    "what follows a cloud model a vendor shut down, and the order of the free cloud models",
  "cmd-chain-lock.json": "lock of setup, Doctor and build",
  "cognitive-baseline.json": "expected results of the brain test",
  "download-hosts.json": "hosts FRIDAY may download from",
  "format-atlas.json": "file formats and what opens them",
  "friday-core.json": "FRIDAY's own language model",
  "friday-runtime-llm.json": "engines that run a language model here",
  "friday-runtime.json": "engines that run speech here",
  "friday-version.json": "the version and What's New",
  "gpu-driver-floors.json": "graphics drivers that are new enough",
  "hinglish-lexicon.json": "Hinglish words",
  "install-extensions.json": "what the Install Manager offers",
  "kernel.yaml": "defaults of the service",
  "local-runners.json": "programs that run models on this PC",
  "mcp-surface.json": "tools other programs may ask FRIDAY for",
  "memory-consolidation.json": "when memory is tidied",
  "memory-cues.json": "words that point to a memory",
  "model-runners.json": "which program runs an added or downloaded model",
  "models.yaml": "defaults of the model choice",
  "net-line-tiers.json": "how fast a line is",
  "production-capability-map.json": "what the installed app must be able to do",
  "project-structure.json": "this table as data (generated)",
  "quarantine-rules.json": "orders in a foreign text that are taken out",
  "runner-matrix.json": "which model runs in which program",
  "sensitive-markers.json": "words that keep a text on this PC",
  "setup-requirements.json": "what setup installs",
  "setup-thresholds.json": "limits of the PC check",
  "test-literals-allow.json": "values a test may write out",
  "toolchain-manifest.json": "programs packed into the EXE",
  "toolchain-versions.json": "which versions of Node, Python and Git fit",
  "tool-sources/": "where the tools are published",
  "training-envs.json": "the training kits",
  "training-envs/": "packages of each training kit",
  "update-flow-lock.json": "lock of the update",
  "version-caps.json": "versions held back, and until when",
  "voice/": "pronunciation and voice test tables",
  "voice-audio-tuning.json": "tuning of the microphone",
  "voice-hardware-validation.json": "voice measurements",
  "wheelhouse.lock.json": "Python packages packed into the EXE",
  "workflow-lock.json": "lock of the GitHub workflows",
};
/** The owner's names in config/ that FRIDAY writes. Unlisted names are his too (`config/` below); these can be explained. */
const OWNER_CONFIG = {
  "build-root.json": "where this PC builds",
  "capabilities.json": "what you switched on and off",
  "capability-packs.json": "packs you installed",
  "companion.json": "your phone",
  "companion-features.json": "what the phone may do",
  "connectors.json": "your connections",
  "dev-changesets.json": "changes FRIDAY proposed",
  "feeds.json": "your news feeds",
  "first-run.json": "that the first start is done",
  "friday.json": "your choices from an older FRIDAY",
  "friday-camera.json": "your camera choice",
  "friday-preferences.json": "how FRIDAY speaks and looks",
  "friday-screen-vision.json": "whether FRIDAY may see the screen",
  "friday-settings.json": "your settings",
  "friday-storage.json": "where the browser part keeps things",
  "github.json": "your GitHub connection",
  "http-collections.json": "your saved requests",
  "install-extensions.user.json": "programs you added to the Install Manager",
  "mcp-servers.json": "other tools you connected",
  "models.json": "your model choices",
  "paths.json": "folders you chose",
  "permissions.json": "what you allowed",
  "provider-access.json": "paid access, on or off",
  "provider-endpoints.json": "addresses of your providers",
  "provider-keys.json": "your API keys, encrypted",
  "providers.json": "your providers",
  "radio-favourites.json": "your radio stations",
  "reading-list.json": "your reading list",
  "services.json": "services you run",
  "voice-ear-usage.json": "how much cloud listening was used",
  "window-layouts.json": "your window layouts",
  "work-setups.json": "your work setups",
};
const TREE_WORDS = {
  agents: "agents",
  skills: "skills",
  tools: "toolkits",
  modules: "modules",
  plugins: "plugins",
  workflows: "workflows",
};
/** The segments of the six trees that ship. A new one gets its name in TREES and here. */
const SHIPPED_SEGMENTS = {
  agents: ["core", "system"],
  skills: ["core", "system"],
  plugins: ["core"],
  workflows: ["core"],
  modules: ["system", "automation", "communication", "developer"],
  tools: TREES.tools.segments.filter((segment) => segment !== "custom"),
};
/** What an owner segment is to him, and the file that puts things there. */
const OWNER_SEGMENT_WORDS = {
  custom: "you made or imported",
  installed: "you added",
  disabled: "you put aside",
  saved: "you saved",
  ai: "FRIDAY set up for you at the first start",
};

const row = (at, kind, about, more = {}) => Object.freeze({ path: at, kind, about, ...more });
const made = (by, more = {}) => ({ make: true, by, ...more });

const HERS = new Set(["source", "shipped"]);

function buildPaths() {
  const program = { area: "program" };
  const shared = { area: "shared" };
  const data = { area: "data" };
  const open = { floor: false };
  const old = { retired: true };
  const rows = [
    /* ------------------------------------------------ hers: replaced by every update, never edited by him */
    ...HERS_AT_ROOT.map((name) => row(name, "source", "document or setting of the project")),
    row(".github/", "source", "workflows, actions and templates of the repository"),
    row("src/", "source", "the window: pages, components and the part of the brain in it", program),
    row("electron/", "source", "the Windows program: windows, files, updates, keys", program),
    row("kernel/", "source", "the service in Python: tools, memory, database, voice", program),
    row("core/", "source", "contracts and tests of the whole project", program),
    row("scripts/", "source", "setup, build, update, Doctor and documents", program),
    row("builder/", "source", "build commands", program),
    row("updater/", "source", "update commands", program),
    row("public/", "source", "static files of the window", program),
    row("docs/", "source", "documents", program),
    row("testing/", "source", "material the tests and measurements read", program),
    row("installer/", "source", "sources of Setup", shared),
    row("installer/build/", "source", "Setup itself and its helpers", { pack: true }),
    row("releases/", "generated", "build output of older commands", { ...program, ...open }),
    row("releases/notes/", "source", "published release notes"),
    row("App/", "program", "the installed FRIDAY; Setup replaces it whole", {
      extra: "an installed copy of the app next to the data",
    }),
    row("TestApp/", "program", "the installed FRIDAY Test; it has an uninstaller of its own", {
      extra: "an installed copy of FRIDAY Test next to the data",
      other: true,
    }),

    /* ------------------------------------------------ config: hers by name, every other name is his */
    row("config/", "settings", "your settings; the files FRIDAY brings lie beside them", {
      ...shared,
      ...open,
      ...made("electron/friday-paths.cjs"),
    }),
    ...Object.entries(SHIPPED_CONFIG).map(([name, about]) =>
      row(`config/${name}`, "shipped", about),
    ),
    ...Object.entries(OWNER_CONFIG).map(([name, about]) =>
      row(`config/${name}`, "settings", about),
    ),
    row(
      "config/user/",
      "settings",
      "your own rules for the build desk",
      made("electron/dev-workflow.cjs"),
    ),
    row(
      "config/security/",
      "settings",
      "what you allowed and trust",
      made("electron/safe-write.cjs"),
    ),
    row("config/connector-imports/", "custom", "connection files you imported", {
      by: "electron/import-classify.cjs",
    }),
    row("config/.seed-state.json", "generated", "which starter items were placed"),
    row("config/builtins-last.json", "generated", "which built-in items the last start saw"),
    row(".env*", "settings", "keys for the command window"),

    /* ------------------------------------------------ resources: hers by name, every other file is his */
    row("resources/", "custom", "pictures, fonts and sounds an older FRIDAY imported here", {
      ...shared,
      ...open,
      store: false,
    }),
    row("resources/icons/", "custom", "icons you imported; FRIDAY's own lie beside them", open),
    row("resources/icons/friday.ico", "shipped", "icon of FRIDAY, in all sizes"),
    row("resources/samples/", "shipped", "files for the Try buttons"),
    row("resources/toolchain/", "shipped", "programs packed into the EXE"),
    row("resources/speech/", "shipped", "speech parts packed into the EXE"),
    row("resources/wake/", "shipped", "place of a wake word model; none ships yet"),
    row("resources/voices/", "custom", "recorded voices (old place)", { sub: true }),
    row("resources/assets/", "custom", "pictures you imported (old place)", { sub: true }),
    row("resources/fonts/", "custom", "fonts you imported (old place)", { sub: true }),
    row("resources/sounds/", "custom", "sounds you imported (old place)", { sub: true }),
    ...["build-channel.json", "build-info.json", "builtins.json"].map((name) =>
      row(`resources/${name}`, "generated", "facts of this build", { pack: true }),
    ),

    /* ------------------------------------------------ settings and memory */
    row("security/", "settings", "encrypted keys, trust and your voiceprint", {
      ...data,
      ...made("electron/credentials.cjs"),
    }),
    row(
      "security/credentials/",
      "settings",
      "your keys, encrypted",
      made("electron/credentials.cjs"),
    ),
    row("preferences/", "settings", "your voice samples and voice privacy", {
      ...data,
      ...made("electron/voice-enroll.cjs"),
      putBack: "missing",
    }),
    row("state/", "data", "your chats, and where each page was left", {
      ...data,
      ...made("electron/state-store.cjs"),
      putBack: "missing",
    }),
    row("database/", "data", "friday.sqlite3: chats, tasks and settings of the service", {
      ...data,
      ...made("electron/friday-paths.cjs"),
    }),
    row(
      "database/backups/",
      "data",
      "database files you imported",
      made("electron/import-classify.cjs"),
    ),
    row("memory/", "data", "what FRIDAY remembers", { ...data, ...made("kernel/main.py") }),
    row("memory/daily/", "data", "memory day by day", made("kernel/memory_mirror.py")),
    row(
      "memory/consolidations/",
      "data",
      "memory, tidied",
      made("electron/memory-consolidation-files.cjs"),
    ),
    row(
      "memory/summaries/",
      "data",
      "short summaries",
      made("electron/memory-consolidation-files.cjs"),
    ),
    row("memory/runbooks/", "data", "how a task was done", made("src/lib/friday/self/runbooks.ts")),
    row("memory/imports/", "data", "chats you imported", made("electron/import-classify.cjs")),
    row(
      "memory/permanent/",
      "data",
      "memory files you imported",
      made("electron/import-classify.cjs"),
    ),
    row("memory/semantic/", "data", "tables you imported", made("electron/import-classify.cjs")),
    row("memory/vectors/", "data", "search index of the memory", { by: "kernel/main.py" }),
    row("brain-data/", "data", "who FRIDAY is for you", { ...data, ...made("electron/main.cjs") }),
    row(
      "brain-data/personality/",
      "data",
      "her character, as you wrote it",
      made("kernel/router.py"),
    ),
    row(
      "brain-data/knowledge/",
      "custom",
      "documents you gave her",
      made("electron/import-classify.cjs"),
    ),
    row("glossary/", "data", "words you corrected", {
      ...data,
      ...made("kernel/glossary_learn.py"),
      putBack: "missing",
    }),
    row("data/", "data", "what modules and tools keep", {
      ...data,
      ...made("electron/module-data.cjs"),
      putBack: "missing",
    }),
    row("data/modules/", "data", "what each module keeps", made("electron/module-data.cjs")),
    row("plugins/data/", "data", "what each plugin keeps", {
      ...made("electron/plugins.cjs"),
      extra: "what the plugins keep",
    }),
    row("browser/", "data", "profile of FRIDAY's browser", {
      ...data,
      ...made("electron/browser-live.cjs"),
      store: false,
    }),
    row("profiles/", "data", "data of FRIDAY Test", {
      ...made("electron/friday-paths.cjs"),
      store: false,
      extra: "browser and tool profiles",
    }),
    row("debug/reports/", "data", "reports and kept voice clips", {
      ...made("electron/voice-privacy.cjs"),
      store: false,
    }),
    row("logs/agent-undo/", "data", "files an agent changed, for Undo", {
      ...made("electron/agent-files.cjs"),
      store: false,
    }),
    row(".friday-trash/", "data", "files FRIDAY put aside, for Undo", {
      ...made("electron/agent-files.cjs"),
      store: false,
      extra: "files FRIDAY put aside",
    }),
    row("Restored/", "data", "files you brought back", {
      ...made("tools/filesystem/recycle-bin/index.cjs"),
      store: false,
      extra: "files the owner brought back",
    }),
    row("voice-eval/", "data", "your labelled recordings for a voice test", {
      by: "kernel/ears_eval.py",
      store: false,
      extra: "the owner's labelled recordings",
    }),
    row("conversations/", "data", "old place of chats; they are in state and database", {
      ...data,
      ...old,
    }),
    row("tasks/", "data", "old place of tasks; they are in database", { ...data, ...old }),
    row("knowledge/", "data", "old place of documents; they are in brain-data/knowledge", {
      ...data,
      ...old,
    }),

    /* ------------------------------------------------ made, added or uploaded by him */
    row("library/", "custom", "files you uploaded and files FRIDAY made for you", {
      ...data,
      ...made("electron/library.cjs"),
      store: false,
    }),
    row("library/items/", "custom", "the files themselves", made("electron/library.cjs")),
    row("library/imported/", "custom", "what you imported", {
      by: "electron/import-classify.cjs",
    }),
    ...["images", "fonts", "sounds"].map((name) =>
      row(
        `library/imported/${name}/`,
        "custom",
        `${name} you imported`,
        made("electron/import-classify.cjs"),
      ),
    ),
    row("projects/", "custom", "your projects", {
      ...data,
      ...made("electron/project-workspaces.cjs"),
      store: false,
    }),
    row("workspace/", "custom", "FRIDAY's work for you", {
      ...data,
      ...made("kernel/main.py"),
      store: false,
    }),
    row("sandbox/", "custom", "experiments", {
      ...data,
      ...made("electron/sandbox-lab.cjs"),
      store: false,
    }),
    row("voices/", "custom", "voices and voice files", {
      ...data,
      ...made("electron/import-classify.cjs"),
      store: false,
    }),
    row("assets/", "custom", "pictures and recordings FRIDAY made for you", {
      ...data,
      ...made("electron/image-generation.cjs"),
      store: false,
    }),
    row("testing/memory-bench/owner*", "custom", "your own memory test", { store: false }),

    /* ------------------------------------------------ downloads and installations */
    row("downloads/", "download", "files you downloaded", {
      ...data,
      ...made("electron/friday-paths.cjs"),
    }),
    row("updates/", "download", "fetched versions and records of updates", {
      ...data,
      ...made("electron/update-safety.cjs"),
    }),
    row(
      "updates/pending/",
      "download",
      "a version that waits for you",
      made("electron/storage-manager.cjs"),
    ),
    row("models/", "download", "models: language, speech, hearing, wake word", {
      ...shared,
      ...made("electron/friday-paths.cjs"),
    }),
    row("models/local/", "download", "models you imported", made("electron/import-classify.cjs")),
    row(
      "models/manifests/",
      "download",
      "facts of the models you imported",
      made("electron/import-classify.cjs"),
    ),
    row("models/chat/", "download", "chat models for llama.cpp, the main runner", {
      by: "electron/chat-files.cjs",
    }),
    row("models/friday-core/", "download", "FRIDAY's own language model", {
      by: "electron/friday-core.cjs",
    }),
    row("models/voice-designer/", "download", "the model that makes new voices", {
      by: "electron/voice-designer.cjs",
    }),
    row("models/huggingface/", "download", "models from Hugging Face", {
      by: "electron/hf-runner.cjs",
    }),
    row("models/ollama/", "download", "models of Ollama that FRIDAY downloads", {
      env: "OLLAMA_MODELS",
      by: "electron/tool-places.cjs",
    }),
    ...["adapters", "embedders", "candidates"].map((name) =>
      row(`models/${name}/`, "data", "trained on your data", {
        by: "electron/finetune.cjs",
        store: false,
      }),
    ),
    row("cache/stt/", "download", "models that hear", made("electron/hardware.cjs")),
    row("runtime/", "install", "Python, engines and tools of FRIDAY", {
      ...data,
      ...made("electron/friday-paths.cjs"),
    }),
    row("runtime/.venv/", "install", "the Python environment of the service", {
      by: "scripts/setup-python.cjs",
    }),
    row("runtime/.venv.*", "install", "an environment while it is changed for a new one"),
    row("runtime/FRIDAY_Python/", "install", "the Python all environments are built on", {
      by: "electron/toolchain.cjs",
    }),
    row("runtime/python-uv/", "install", "a Python uv fetched", {
      by: "scripts/python-runtime.cjs",
    }),
    row("runtime/python/", "install", "the Python packed into the EXE", {
      by: "electron/runtime-layout.cjs",
    }),
    row("runtime/node/", "install", "the Node.js packed into the EXE", {
      by: "electron/runtime-layout.cjs",
    }),
    row(
      "runtime/FRIDAY_Node/",
      "install",
      "Node.js of the Install Manager (old place of runtime/node)",
      old,
    ),
    row(
      "runtime/FRIDAY_Python_embed/",
      "install",
      "Python of the Install Manager (old place of runtime/python)",
      old,
    ),
    row(
      "runtime/engines/",
      "install",
      "engines: llama.cpp, pictures, FFmpeg",
      made("electron/engine-install.cjs"),
    ),
    row("runtime/llama/", "install", "what llama.cpp is told and what it could run", {
      by: "electron/llama-service.cjs",
    }),
    row("runtime/browsers/", "install", "the browser for web tasks", {
      env: "PLAYWRIGHT_BROWSERS_PATH",
    }),
    row("runtime/installers/", "install", "installers and packages that were fetched", {
      by: "electron/engine-install.cjs",
    }),
    row("runtime/Hugging_Face_runner/", "install", "runner for models of Hugging Face", {
      by: "electron/hf-runner.cjs",
    }),
    row("runtime/FRIDAY_Voice_Designer/", "install", "the kit that makes new voices", {
      by: "electron/voice-designer.cjs",
    }),
    row("runtime/logs/", "install", "logs of setup", { by: "scripts/friday-root.cjs" }),
    row("training/", "install", "training kits", {
      ...made("scripts/setup-training.cjs"),
      extra: "local training data",
    }),
    row("engines/", "install", "old place of engines; they are in runtime/engines", {
      ...old,
      extra: "downloaded engines",
    }),
    row("installer/installers/", "install", "the Setup and portable EXE you built", {
      ...made("scripts/place-build.cjs"),
      extra: "downloaded installers",
      move: false,
    }),
    row("installer/manifests/", "install", "which build is the newest", {
      ...made("scripts/place-build.cjs"),
      extra: "installer manifests",
      move: false,
    }),
    row("installer/packs/", "install", "weights packed for another PC", {
      ...made("scripts/place-build.cjs"),
      extra: "weights packed for another PC",
      move: false,
    }),

    /* ------------------------------------------------ can be made again, and safety copies */
    row("cache/", "generated", "cache", {
      ...data,
      ...made("electron/friday-paths.cjs"),
      clear: true,
    }),
    row("cache/wheels/", "download", "Python packages, kept to repair without the net", {
      by: "scripts/setup-training.cjs",
    }),
    row("cache/downloads/", "generated", "downloads that are not finished", {
      by: "electron/storage-manager.cjs",
    }),
    row(".cache/", "generated", "cache of the build", { extra: "tool caches", clear: true }),
    row("temporary/", "generated", "scratch", {
      ...data,
      ...made("electron/friday-paths.cjs"),
      clear: true,
    }),
    row(
      "temporary/downloads/",
      "generated",
      "scratch of downloads",
      made("electron/toolchain.cjs"),
    ),
    row(
      "temporary/processing/",
      "generated",
      "scratch of imports",
      made("electron/capabilities.cjs"),
    ),
    row("samples/", "generated", "copies of the Try files", {
      by: "electron/tool-samples.cjs",
      extra: "copies of the Try files",
    }),
    row("logs/", "generated", "logs", { ...data, ...made("electron/friday-paths.cjs") }),
    row("debug/", "generated", "diagnosis", {
      ...made("scripts/env-registry.cjs"),
      extra: "debug captures",
    }),
    row("debug/diagnostics/", "generated", "results of Doctor", made("scripts/env-registry.cjs")),
    row("reports/", "generated", "results of voice measurements", {
      by: "scripts/voice-bench.cjs",
      extra: "measurements",
    }),
    row("Character/", "generated", "the figure of FRIDAY", {
      by: "electron/character/runtime.cjs",
      extra: "the figure of FRIDAY, unpacked",
    }),
    row("installer/logs/", "generated", "logs of Setup", {
      ...made("electron/storage-manager.cjs"),
      extra: "installer logs",
    }),
    row("system/", "generated", "records of updates", {
      ...shared,
      ...made("electron/update-record.cjs"),
    }),
    row("system/update-record.json", "generated", "record of the last update", {
      extra: "the shared update record",
    }),
    row("system/update-archive.json*", "generated", "what the last update laid down"),
    row("system/update-archive.json", "generated", "what the last update laid down", {
      extra: "the archive baseline",
    }),
    row("system/update.lock*", "generated", "that an update runs"),
    ...RECORDS_AT_ROOT.map((name) =>
      row(
        name,
        "generated",
        "record FRIDAY rebuilds",
        name === "inventory.json"
          ? { extra: "install inventory" }
          : name === "integrity.json"
            ? { extra: "install integrity record" }
            : {},
      ),
    ),
    row(".friday-boot-probe", "generated", "that the folder can be written"),
    row(FOLDERS_TEXT, "generated", "this map in plain words"),
    row("release-notes.md", "generated", "notes of the release being made"),
    ...[
      ["node_modules/", "packages of Node.js"],
      [".venv/", "Python environment of a checkout"],
      [".output/", "build output"],
      [".tanstack/", "build cache"],
      [".ruff_cache/", "check cache"],
      [".friday-dev/", "FRIDAY folder of a developer without one"],
      ["dist/", "build output"],
      ["dist-desktop/", "the window, built"],
      ["release/", "the EXE, built"],
    ].map(([at, about]) => row(at, "generated", about)),
    row(".git/", "backup", "history of the repository"),
    row("backup/", "backup", "copies made before an update or a change", {
      ...data,
      ...made("electron/update-safety.cjs"),
    }),
    row(
      "backup/releases/",
      "backup",
      "settings and memory before each update",
      made("electron/update-safety.cjs"),
    ),
    row("backup/memory/", "backup", "copies of the memory", made("kernel/memory_store.py")),
    row("backups/", "backup", "copies made before an import or a repair", {
      ...data,
      ...made("electron/import-transaction.cjs"),
    }),

    /* ------------------------------------------------ names of an older layout */
    row("frontend/", "data", "empty folder of an older FRIDAY", { ...program, ...old }),
    row("backend/", "data", "empty folder of an older FRIDAY", { ...program, ...old }),
    row("ai/", "data", "empty folder of an older FRIDAY", { ...shared, ...old }),
    row("providers/", "data", "empty folder of an older FRIDAY", { ...shared, ...old }),
    row("experimental/", "data", "empty folder of an older FRIDAY", { ...shared, ...old }),
    ...["config", "services", "orchestrator", "event_bus", "security"].map((name) =>
      row(`core/${name}/`, "data", "empty folder of an older FRIDAY", old),
    ),
  ];
  /* ---------------------------------------------- the six trees: hers in some segments, his in all others */
  for (const [tree, words] of Object.entries(TREE_WORDS)) {
    rows.push(
      row(`${tree}/`, "custom", words, { ...shared, ...open }),
      row(`${tree}/index.ts`, "source", "list of the folder for the tests"),
    );
    for (const segment of SHIPPED_SEGMENTS[tree])
      rows.push(
        row(
          `${tree}/${segment}/`,
          "shipped",
          `built-in ${words}`,
          made("electron/capabilities.cjs"),
        ),
      );
    for (const segment of OWNER_SEGMENTS[tree])
      rows.push(
        row(
          `${tree}/${segment}/`,
          "custom",
          `${words} ${OWNER_SEGMENT_WORDS[segment]}`,
          made("electron/capabilities.cjs"),
        ),
      );
    for (const segment of [...TREES[tree].segments, "manifests"])
      if (!SHIPPED_SEGMENTS[tree].includes(segment) && !OWNER_SEGMENTS[tree].includes(segment))
        rows.push(
          row(`${tree}/${segment}/`, "custom", `${words} of yours from an older FRIDAY`, old),
        );
  }
  rows.push(row("modules/repo-import/", "shipped", "built-in module"));
  // The starter kit of an older FRIDAY lies between the built-in items on some PCs: it is his, never hers.
  for (const item of [
    "tools/developer/log-tailer/",
    "tools/filesystem/fs-archive/",
    "tools/filesystem/fs-search/",
    "tools/network/http-client/",
    "tools/system/clipboard/",
    "modules/system/usage-analytics/",
  ])
    rows.push(row(item, "custom", "starter item FRIDAY placed for you"));
  rows.sort((a, b) => (a.path.toLowerCase() < b.path.toLowerCase() ? -1 : 1));
  // What a folder says about its copies holds for his places inside it too (`library/` for `library/items/`).
  const says = (one, key) =>
    rows.findLast(
      (other) =>
        other !== one &&
        other[key] !== undefined &&
        other.path.endsWith("/") &&
        one.path.startsWith(other.path),
    )?.[key];
  return Object.freeze(
    rows.map((one) => {
      const more = {};
      for (const key of HERS.has(one.kind) ? [] : ["store", "putBack"])
        if (one[key] === undefined && says(one, key) !== undefined) more[key] = says(one, key);
      return Object.keys(more).length ? Object.freeze({ ...one, ...more }) : one;
    }),
  );
}

const PATHS = buildPaths();

/**
 * What a kind is and what happens to it.
 *   hers     FRIDAY brings it and an update replaces it (after a copy of a file he edited); nobody edits it by hand
 *   backup   what the app copies before an update: "files" each file, "stat" name, size and time only, false nothing
 *   putBack  what a rollback may bring back
 *   move     carried by "Change FRIDAY folder, copy my data"
 *   pack     may lie in the EXE (then only by packList, never "all but")
 *   phases   install, update, uninstall-keep, uninstall-erase, reinstall: one word of ACTIONS each
 */
const stays = (first, more = {}) => ({
  install: first,
  update: "keep",
  "uninstall-keep": "keep",
  "uninstall-erase": "remove",
  reinstall: "keep",
  ...more,
});
const KINDS = Object.freeze({
  source: {
    label: "FRIDAY's own",
    group: "hers",
    hers: true,
    backup: false,
    putBack: false,
    move: false,
    pack: true,
    phases: stays("keep", { update: "replace" }),
  },
  shipped: {
    label: "Comes with FRIDAY",
    group: "hers",
    hers: true,
    backup: false,
    putBack: false,
    move: false,
    pack: true,
    phases: stays("keep", { update: "replace" }),
  },
  program: {
    label: "The installed program",
    group: "hers",
    hers: false,
    backup: false,
    putBack: false,
    move: false,
    pack: false,
    phases: stays("unpack", {
      update: "replace",
      "uninstall-keep": "remove",
      reinstall: "replace",
    }),
  },
  settings: {
    label: "Your settings",
    group: "data",
    hers: false,
    backup: "files",
    putBack: true,
    move: true,
    pack: false,
    phases: stays("make"),
  },
  data: {
    label: "Your data",
    group: "data",
    hers: false,
    backup: "files",
    putBack: true,
    move: true,
    pack: false,
    phases: stays("make"),
  },
  custom: {
    label: "Yours",
    group: "custom",
    hers: false,
    backup: "files",
    putBack: true,
    move: true,
    pack: false,
    phases: stays("make"),
  },
  download: {
    label: "Downloaded",
    group: "installed",
    hers: false,
    backup: "stat",
    putBack: false,
    move: true,
    pack: false,
    phases: stays("make"),
  },
  install: {
    label: "Installed on this PC",
    group: "installed",
    hers: false,
    backup: "stat",
    putBack: false,
    move: true,
    pack: false,
    phases: stays("make", { reinstall: "check" }),
  },
  generated: {
    label: "Can be made again",
    group: "other",
    hers: false,
    backup: false,
    putBack: false,
    move: false,
    pack: false,
    phases: stays("make", { update: "rebuild", reinstall: "rebuild" }),
  },
  backup: {
    label: "Safety copies",
    group: "other",
    hers: false,
    backup: false,
    putBack: false,
    move: false,
    pack: false,
    phases: stays("make"),
  },
  /** A name nobody listed is his: it is never written, moved, swept or packed, and he is told its name. */
  unknown: {
    label: "Not known to FRIDAY",
    group: "custom",
    hers: false,
    backup: false,
    putBack: false,
    move: false,
    pack: false,
    phases: stays("keep", { "uninstall-erase": "ask" }),
  },
});
/** The plain words of one action, for a table a person reads. */
const ACTIONS = Object.freeze({
  make: "is made",
  unpack: "is unpacked",
  replace: "is replaced by the new version",
  keep: "stays as it is",
  check: "stays, is checked and repaired",
  rebuild: "is made again when needed",
  clear: "is emptied",
  remove: "is removed",
  ask: "is named, and goes only after a yes of its own",
});
const PHASES = Object.freeze({
  install: "Install into a folder",
  update: "Update",
  "uninstall-keep": "Uninstall, keep my data",
  "uninstall-erase": "Uninstall, erase everything",
  reinstall: "Install again into the same folder",
});

const slashed = (rel) =>
  String(rel || "")
    .replace(/\\/g, "/")
    .replace(/^(?:\.?\/)+/, "")
    .replace(/\/{2,}/g, "/");

/**
 * Copies FRIDAY makes beside a file while she writes it ("root.json.4120.7.tmp", with the numbers of the program and the
 * write), or of a file that was damaged: they are what the file is.
 */
const COPY_SUFFIX = /(?:\.\d+){0,2}\.(?:bak|partial|part|tmp|stale|swap|corrupt-[^/]*)$/i;

/** One lookup over one table (this one, or the table an archive brings). */
function lookup(rows) {
  const exact = new Map();
  const starts = [];
  for (const one of rows) {
    const key = one.path.toLowerCase();
    if (key.endsWith("*")) starts.push([key.slice(0, -1), one]);
    else exact.set(key, one);
  }
  starts.sort((a, b) => b[0].length - a[0].length);
  const find = (name) => {
    const full = name.toLowerCase();
    // The path itself, as a file or as a folder; then each folder above it, the longest first.
    let best = exact.get(full.replace(/\/$/, "")) || exact.get(`${full.replace(/\/$/, "")}/`);
    for (let at = full.replace(/\/$/, ""); !best && at.includes("/");) {
      at = at.slice(0, at.lastIndexOf("/"));
      best = exact.get(`${at}/`);
    }
    for (const [prefix, one] of starts)
      if (full.startsWith(prefix) && (!best || prefix.length > best.path.length)) return one;
    return best || null;
  };
  return (rel) => {
    const name = slashed(rel);
    if (!name) return null;
    const row = find(name);
    if (!COPY_SUFFIX.test(name) || (row && !row.path.endsWith("/"))) return row;
    // `config/kernel.yaml.bak` is what `config/kernel.yaml` is; only a listed file says more than the folder.
    const of = find(name.replace(COPY_SUFFIX, ""));
    return of && !of.path.endsWith("/") ? of : row;
  };
}
const find = lookup(PATHS);

/**
 * What a root-relative path is: { kind, path, about, make, by, floor, ... } of the row that fits best. `path` is the row's,
 * not the file's. "\" and "/" and the letter case make no difference. No row: kind "unknown", which is the owner's.
 */
function classOf(rel) {
  const row = find(rel);
  if (!row)
    return {
      kind: "unknown",
      path: "",
      about: "a file or folder of yours",
      make: false,
      floor: false,
    };
  return { make: false, floor: !HERS.has(row.kind), ...row };
}

/** True when FRIDAY ships this path and an update replaces it. */
const isHers = (rel) => HERS.has(classOf(rel).kind);

/**
 * May an update lay a file of a new package at this path? `incoming` is the package's own config/project-structure.json,
 * read as data (version 3), so a shipped name this version does not know yet still arrives; without it this table decides
 * alone. No package can write into a named place of the owner (`floor`) or out of the folder, whatever its table says.
 * @returns {{ ok: boolean, kind: string, reason: string }}
 */
function mayPlace(rel, incoming = null) {
  const name = slashed(rel);
  const raw = String(rel || "").replace(/\\/g, "/");
  if (
    !name ||
    /^(?:\/|[a-z]:)/i.test(raw) ||
    name.split("/").some((part) => part === ".." || part === ".")
  )
    return { ok: false, kind: "unknown", reason: "outside the FRIDAY folder" };
  const here = classOf(name);
  if (here.floor) return { ok: false, kind: here.kind, reason: `${here.path}: ${here.about}` };
  const rows = Array.isArray(incoming?.paths)
    ? incoming.paths.filter((one) => typeof one?.path === "string" && one.path && KINDS[one.kind])
    : [];
  const kind = rows.length ? lookup(rows)(name)?.kind || "unknown" : here.kind;
  return HERS.has(kind)
    ? { ok: true, kind, reason: "" }
    : { ok: false, kind, reason: "the package does not say that it brings this file" };
}

/** The rows setup and the first start make, also while they are empty; a parent stands before its children. */
const foldersToMake = () => PATHS.filter((one) => one.make);

const GROUPS = Object.freeze({
  hers: "FRIDAY's own: every update replaces it, never edit here",
  data: "Your settings, memory, chats and data: no update writes here",
  custom: "Your own things: put your files here",
  installed: "Downloads and installations",
  other: "Can be made again, and safety copies",
});

/**
 * The map as rows for a reader: "owner" (FRIDAY-FOLDERS.txt, the Folders page and the chat: folders only, no old names, no
 * place that is not his concern) or "docs" (every row).
 */
function folderMap(audience = "owner") {
  const rows = PATHS.filter(
    (one) =>
      audience === "docs" ||
      (one.path.endsWith("/") &&
        !one.retired &&
        !/^(?:\.git|\.output|\.tanstack|\.ruff|dist|node_)/.test(one.path)),
  );
  return rows.map((one) => ({
    ...one,
    label: KINDS[one.kind].label,
    group: KINDS[one.kind].group,
    title: GROUPS[KINDS[one.kind].group],
  }));
}

/**
 * A folder in which both hers and his lie side by side ("skills/", "config/"): { hers, his }, the places of each directly in
 * it, or null for every other path. Its own row alone would say one of the two.
 */
function sharedParts(rel) {
  const row = find(`${slashed(rel).replace(/\/$/, "")}/`);
  if (!row || row.path.toLowerCase() !== `${slashed(rel).replace(/\/$/, "").toLowerCase()}/`)
    return null;
  const within = PATHS.filter(
    (one) => one.path.startsWith(row.path) && /^[^/]+\/?$/.test(one.path.slice(row.path.length)),
  );
  const his = within.filter((one) => one.make && !HERS.has(one.kind));
  const hers = within.filter((one) => HERS.has(one.kind) && !one.path.endsWith("/index.ts"));
  const isTheirs = ["data", "custom", "installed"].includes(KINDS[row.kind].group);
  if (HERS.has(row.kind) ? !his.length : !hers.length || !isTheirs) return null;
  return { hers: hers.map((one) => one.path), his: his.map((one) => one.path) };
}

/**
 * Every runtime, engine, model store and tool: its one place in the FRIDAY folder, the variable that sends a foreign program
 * there, and where the same thing may already lie on the PC. What lies `outside` is found and used where it is, never
 * moved, never downloaded twice and never deleted, because other programs may use it; Doctor and the uninstaller name it.
 */
const RUNTIMES = Object.freeze([
  {
    id: "python",
    name: "Python",
    place: "runtime/FRIDAY_Python/",
    outside: ["%LOCALAPPDATA%\\Programs\\Python"],
  },
  { id: "kernel-env", name: "Python packages of FRIDAY", place: "runtime/.venv/" },
  {
    id: "python-packed",
    name: "Python packed into the EXE",
    place: "runtime/python/",
    was: ["runtime/FRIDAY_Python_embed/"],
  },
  {
    id: "node",
    name: "Node.js",
    place: "runtime/node/",
    was: ["runtime/FRIDAY_Node/"],
    outside: ["%ProgramFiles%\\nodejs"],
  },
  // The GPU parts are Python packages, so their one place is the environment that loads them. One CUDA family in it.
  { id: "gpu", name: "Graphics card parts (CUDA, DirectML)", place: "runtime/.venv/" },
  {
    id: "engines",
    name: "Engines (llama.cpp, pictures)",
    place: "runtime/engines/",
    was: ["engines/"],
  },
  {
    id: "ffmpeg",
    name: "FFmpeg",
    place: "runtime/engines/ffmpeg/",
    outside: ["%LOCALAPPDATA%\\Microsoft\\WinGet"],
  },
  {
    id: "browsers",
    name: "Browser for web tasks",
    place: "runtime/browsers/",
    env: "PLAYWRIGHT_BROWSERS_PATH",
    outside: ["%LOCALAPPDATA%\\ms-playwright"],
  },
  {
    id: "ollama-models",
    name: "Models of Ollama",
    place: "models/ollama/",
    env: "OLLAMA_MODELS",
    outside: ["%USERPROFILE%\\.ollama\\models"],
  },
  {
    id: "huggingface",
    name: "Models from Hugging Face",
    place: "models/huggingface/",
    env: "HF_HOME",
    outside: ["%USERPROFILE%\\.cache\\huggingface"],
  },
  { id: "models", name: "FRIDAY's own models", place: "models/" },
  { id: "speech-models", name: "Models that hear", place: "cache/stt/" },
  { id: "hf-runner", name: "Hugging Face runner", place: "runtime/Hugging_Face_runner/" },
  { id: "voice-designer", name: "Voice designer", place: "runtime/FRIDAY_Voice_Designer/" },
  { id: "training", name: "Training kits", place: "training/" },
  { id: "wheels", name: "Python packages, kept", place: "cache/wheels/" },
  // Programs of the PC: installed for all programs, so FRIDAY only finds them.
  { id: "ollama", name: "Ollama", outside: ["%LOCALAPPDATA%\\Programs\\Ollama"] },
  {
    id: "tesseract",
    name: "Tesseract",
    outside: ["%ProgramFiles%\\Tesseract-OCR"],
    // FRIDAY's own language files for it, in her folder of this Windows user: "erase everything" takes that folder.
    ownOutside: ["%LOCALAPPDATA%\\FRIDAY\\tools\\tessdata"],
  },
  { id: "git", name: "Git", outside: ["%ProgramFiles%\\Git"] },
  { id: "npm-tools", name: "Tools installed with npm", outside: ["%APPDATA%\\npm"] },
]);

/** A folder an older FRIDAY made and never put anything in: with a file in it, it is the owner's. */
const isOnlyMade = (one) => Boolean(one.retired) && one.about.startsWith("empty folder");

/**
 * What one phase does, one line for each place: { path, kind, about, action, words }. The one table behind Setup, the
 * uninstaller's texts, the documents and FRIDAY herself.
 *   source: true   the folder is also the source folder (package.json of FRIDAY in it): the source rows are there
 * The last lines are the names nobody listed ("*") and what lies outside the folder ({ outside: true }): programs of the
 * PC, which stay, and FRIDAY's own files there, which an erase takes.
 */
function phaseTable(phase, { source = false } = {}) {
  if (!Object.prototype.hasOwnProperty.call(PHASES, phase))
    throw new Error(`Unknown phase: ${phase}. One of: ${Object.keys(PHASES).join(", ")}`);
  const line = (one, action) => ({
    path: one.path,
    kind: one.kind,
    about: one.about,
    action,
    words: ACTIONS[action],
  });
  const emptied = (one) => PATHS.some((other) => other.clear && one.path.startsWith(other.path));
  const rows = [];
  for (const one of PATHS) {
    if (!source && one.kind === "source") continue;
    let action = KINDS[one.kind].phases[phase];
    // FRIDAY Test comes, is replaced and goes with its own Setup; only "erase everything" takes the whole folder.
    if (one.other && phase !== "uninstall-erase") action = "keep";
    if (action === "make" && !one.make) action = "keep";
    // Shipped items lie in App; beside it they exist only in a source folder, where Setup does not touch them.
    if (one.kind === "shipped" && !source && phase === "update") action = "keep";
    if (one.kind === "shipped" && phase === "install" && one.make) action = "make";
    if (phase === "uninstall-keep" && one.kind === "generated" && emptied(one)) action = "clear";
    rows.push(line(one, action));
    // The program and the data of FRIDAY Test stay as long as it is installed in this folder.
    if (action === "remove" && (one.other || one.path === "profiles/"))
      rows[rows.length - 1].words = "is removed, unless FRIDAY Test is still installed there";
    if (action === "remove" && isOnlyMade(one))
      rows[rows.length - 1].words = "is removed while it is empty; a file in it is yours";
  }
  rows.push(
    line(
      { path: "*", kind: "unknown", about: "files and folders FRIDAY did not make" },
      KINDS.unknown.phases[phase],
    ),
  );
  const beside = (place, about, action) =>
    rows.push({ ...line({ path: place, kind: "outside", about }, action), outside: true });
  for (const one of RUNTIMES) {
    for (const place of one.outside || [])
      beside(place, `${one.name}, installed on this PC`, "keep");
    for (const place of one.ownOutside || [])
      beside(
        place,
        `${one.name}: FRIDAY's own files`,
        phase === "uninstall-erase" ? "remove" : "keep",
      );
  }
  return rows;
}

/* ------------------------------------------------------------ lists that are written from the table */

const inside = (top) => (one) => one.path !== top && one.path.startsWith(top);
/** The folder row a row lies in. */
function rowAbove(one) {
  let best = null;
  for (const other of PATHS)
    if (
      other !== one &&
      other.path.endsWith("/") &&
      one.path.startsWith(other.path) &&
      (!best || other.path.length > best.path.length)
    )
      best = other;
  return best;
}

/** The lines of .gitignore: Git holds only what is hers. In real letter case: a lower-case line would hide a shipped icon. */
function ignoreList() {
  const own = (one) => HERS.has(one.kind);
  const lines = [];
  for (const top of PATHS.filter((one) => !one.path.slice(0, -1).includes("/"))) {
    if (top.path === ".git/") continue;
    // A folder of his with files of hers in it counts as a turn too: it has to be opened first.
    const holds = (one) =>
      one.path.endsWith("/") &&
      PATHS.some((other) => inside(one.path)(other) && own(other) !== own(one));
    const inner = top.path.endsWith("/")
      ? PATHS.filter(
          (one) =>
            inside(top.path)(one) && (own(one) !== own(rowAbove(one)) || (!own(one) && holds(one))),
        )
      : [];
    if (!own(top)) {
      lines.push(inner.length ? `/${top.path}*` : `/${top.path}`);
      if (!top.path.endsWith("/") && !top.path.endsWith("*")) lines.push(`/${top.path}.*`);
    }
    for (const one of inner) {
      if (own(one)) lines.push(`!/${one.path}`);
      else if (holds(one)) lines.push(`!/${one.path}`, `/${one.path}*`);
      else lines.push(`/${one.path}`);
    }
  }
  return lines;
}

/**
 * The filter of electron-builder for one folder that is packed: a positive list, so what nobody listed is never in the EXE.
 * Paths are relative to `top` ("config", "skills", ...).
 */
function packList(top) {
  const packed = (one) => one.kind === "shipped" || one.pack === true;
  const base = `${top}/`;
  const start = PATHS.find((one) => one.path === base);
  if (!start) throw new Error(`Unknown folder: ${top}`);
  const glob = (one) => one.path.slice(base.length) + (one.path.endsWith("/") ? "**" : "");
  const yes = packed(start) ? ["**/*"] : [];
  const no = [];
  for (const one of PATHS.filter(inside(base))) {
    if (packed(one) === packed(rowAbove(one))) continue;
    (packed(one) ? yes : no).push(packed(one) ? glob(one) : `!${glob(one)}`);
  }
  return [...yes, ...no, "!**/__pycache__/**", "!**/*.pyc"];
}

/* ------------------------------------------------------------ views under the older names */

/** FOLDERS[name] = { aliases, children }: the folders the resolver knows, and what is made inside each. */
const FOLDERS = Object.fromEntries(
  Object.entries(ALIASES).map(([name, aliases]) => [
    name,
    {
      aliases,
      children: foldersToMake()
        .filter(inside(`${name}/`))
        .map((one) => one.path.slice(name.length + 1, -1)),
    },
  ]),
);
const NAMES = Object.keys(FOLDERS);

/** The segments of the capability trees that are made, as root-relative paths. */
function capabilityLayoutFolders() {
  return foldersToMake()
    .map((one) => one.path.slice(0, -1))
    .filter(
      (at) => at.includes("/") && Object.prototype.hasOwnProperty.call(TREES, at.split("/")[0]),
    )
    .sort();
}

/** Every folder a complete FRIDAY folder has, as root-relative paths. */
const requiredFolders = () => foldersToMake().map((one) => one.path.slice(0, -1));

const SOURCE_LAYOUT = {
  version: 3,
  owner: "Devendra Singh Meena (devendrarj25)",
  trees: {
    code: {
      folders: [
        "src/routes",
        "src/components/friday",
        "src/components/ui",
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
        "docs",
        "installer",
        "public",
        "updater",
        "testing",
      ],
    },
    capabilities: {
      folders: capabilityLayoutFolders(),
    },
    data: {
      folders: requiredFolders().filter((at) => !isHers(at) && !TREES[at.split("/")[0]]),
    },
  },
  kinds: KINDS,
  paths: PATHS,
  runtimes: RUNTIMES,
  transient: {
    emptyDirs: ["debug/diagnostics", "temporary/processing"],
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

const TOPS = PATHS.filter((one) => one.area);
const area = (name) => TOPS.filter((one) => one.area === name).map((one) => one.path.slice(0, -1));

/**
 * Who owns each top-level folder, for the code that asks by folder and not by file (views of PATHS):
 *
 *   program   replaced by an update from the new package;
 *   shared    what FRIDAY brings and what the owner added side by side: a package adds or replaces only files of hers;
 *   data      the owner's. A package never replaces a file there and nothing in it is ever deleted;
 *   backedUp  the part that is copied before an update and put back whole by a rollback.
 */
const OWNERSHIP = {
  program: area("program").concat(PROGRAM_FOLDER),
  shared: area("shared"),
  data: area("data"),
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

/** Places of the owner inside a shared folder. */
const DATA_SUBPATHS = PATHS.filter((one) => one.sub).map((one) => one.path.slice(0, -1));

/**
 * Places an update protects that are not OWNERSHIP folders, each with its reason: installations, caches, update state.
 * scripts/update-root.cjs PROTECTED_AREAS = OWNERSHIP.data + backedUp + these; core/__tests__/ownership-contract.test.ts
 * fails when a name is missing from either side.
 */
const UPDATE_EXTRAS = Object.freeze(
  Object.fromEntries(
    PATHS.filter((one) => one.extra).map((one) => [one.path.replace(/\/$/, ""), one.extra]),
  ),
);

/** True when a root-relative path is the owner's data by OWNERSHIP.data or DATA_SUBPATHS (never replaced by an update). */
function isOwnerData(relative) {
  const name = slashed(relative).toLowerCase();
  if (OWNERSHIP.data.includes(name.split("/")[0])) return true;
  return DATA_SUBPATHS.some((p) => name === p || name.startsWith(`${p}/`));
}

/**
 * True when an update archive must never place this root-relative path, whatever the archive says: a named place of the
 * owner (`floor`). Whether a file exists there makes no difference. `mayPlace` asks the archive's own table as well.
 */
const isNeverPlaced = (relative) => classOf(relative).floor;

/** The class of a root-relative path's top folder: program, shared, data, or null when unknown. */
function ownerOf(relative) {
  const top = slashed(relative).split("/")[0].toLowerCase();
  return ["program", "shared", "data"].find((kind) => OWNERSHIP[kind].includes(top)) || null;
}

/** Folders an update, reinstall or normal uninstall must leave in place: everything but the program. */
const NEVER_DELETED = [...new Set([...OWNERSHIP.backedUp, ...OWNERSHIP.shared, ...OWNERSHIP.data])];

module.exports = {
  PATHS,
  KINDS,
  PHASES,
  RUNTIMES,
  FOLDERS_TEXT,
  COPY_SUFFIX,
  classOf,
  isHers,
  isOnlyMade,
  mayPlace,
  foldersToMake,
  folderMap,
  sharedParts,
  phaseTable,
  packList,
  ignoreList,
  OWNER_SEGMENTS,
  isOwnerSegment,
  SHIPPED_HOME,
  FORMER_HOMES,
  shippedIdOf,
  formerIdOf,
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
