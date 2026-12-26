#!/usr/bin/env node
/**
 * FRIDAY - documentation engine.
 *
 * ONE registry, ONE index, ZERO hand-maintained document maps.
 *
 * Every Markdown document FRIDAY ships is declared exactly once, below, with
 * its canonical path, its title, who it is for and the single question it
 * answers. From that registry this script:
 *
 *   * regenerates the full documentation index (`docs/README.md`);
 *   * regenerates the short documentation map in `README.md` (topic -> file),
 *     so the two can never disagree or drift into two different write-ups;
 *   * fails when a Markdown file exists on disk but is not registered, or a
 *     registered document is missing, thin, or carries the wrong title;
 *   * fails when the same paragraph is copy-pasted into two documents;
 *   * fails when a document points at something that is not there: a link, a
 *     heading, a section number, a file or folder of the repository, an npm
 *     script, a test. Each finding names file and line and says what to do;
 *   * fails when there are more documents than the agreed set (MOST_DOCUMENTS);
 *   * fails when the skill / tool / agent / plugin / workflow / module counts
 *     stated in FRIDAY_STATE.md or docs/FRIDAY_FEATURES.md differ from the disk
 *     (`--fix` rewrites them, so adding a skill never leaves a stale number).
 *
 * It never rewrites a document body except generated blocks: the index, the
 * map, the kernel routes, the capability counts, the MCP surface index
 * in docs/FRIDAY_MCP.md plus config/mcp-surface.json, and the maps of the
 * folders: from PATHS in electron/friday-contract.cjs the folder map and what
 * each phase does to a folder (docs/FRIDAY_STORAGE_CONTRACT.md), the source
 * map (ARCHITECTURE.md) and, from electron-builder.yml,
 * what the EXE unpacks (docs/FRIDAY_BUILD_AND_RELEASE.md). Version
 * declarations stay owned by `scripts/release-engine.cjs` (`syncDocs`), which
 * calls this engine on every release so documentation is future-proof - a new
 * release, upgrade or new document keeps the whole set synchronised without
 * anyone editing an index by hand.
 *
 *   node scripts/docs-engine.cjs            report only (exit 1 on drift)
 *   node scripts/docs-engine.cjs --fix      regenerate the generated blocks
 */
const fs = require("node:fs");
const path = require("node:path");
const contract = require("../electron/friday-contract.cjs");

const ROOT = path.resolve(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const exists = (rel) => fs.existsSync(path.join(ROOT, rel));

/* ------------------------------------------------------------- registry --- */

/**
 * Document sections, in reading order. `id` is referenced by each document.
 */
const SECTIONS = [
  { id: "start", title: "1. Start here" },
  { id: "architecture", title: "2. Architecture and data" },
  { id: "release", title: "3. Build, version, release and update" },
  { id: "governance", title: "4. Repository governance" },
  { id: "sessions", title: "5. Working rules and state" },
];

/**
 * The canonical document registry.
 *
 * file      - canonical path, relative to the repository root.
 * title     - the exact H1 the document must carry (a trailing "(vX.Y.Z)" is
 *             allowed and kept in step by the release engine).
 * section   - which index section it belongs to.
 * audience  - who reads it.
 * answers   - the single question it answers (used verbatim in the index).
 * topic     - short label for the README documentation map.
 * inMap     - include in the short README map (false = index only).
 * role      - document class (default `canonical`):
 *             canonical | history | developer | session | legal
 */
const DOC_ROLES = ["canonical", "history", "developer", "session", "legal"];
const DOCUMENTS = [
  {
    file: "README.md",
    title: "FRIDAY — Personal AI Assistant",
    section: "start",
    audience: "everyone",
    answers: "What FRIDAY is, who owns it, how to get it, and which document to open next",
    topic: "Project overview and entry point",
    inMap: false,
  },
  {
    file: "INSTALL.md",
    title: "FRIDAY — Windows Install and Build Guide",
    section: "start",
    audience: "owner",
    answers:
      "From zero to a running FRIDAY: install the published Setup or build the EXE with CMD, open her, add models and keys, check that it works, update, move, reinstall and uninstall; with every command, every switch, the logs and the quick fixes",
    topic: "Install, CMD setup, doctor and build, first-launch, CMD and in-app update, uninstall",
  },
  {
    file: "docs/FRIDAY_USER_GUIDE.md",
    title: "FRIDAY — User Guide",
    section: "start",
    audience: "owner",
    answers: "How to use the running desktop app, section by section, plus troubleshooting",
    topic: "Using Chat, Voice, Models, and every sidebar section",
  },
  {
    file: "docs/FRIDAY_FEATURES.md",
    title: "FRIDAY — Features",
    section: "start",
    audience: "owner, contributors",
    answers:
      "Every feature, the files that do it, the tests that hold it, every page, and the research decisions",
    topic: "Feature catalog with implementation and test map",
  },
  {
    file: "docs/FRIDAY_CAPABILITIES.md",
    title: "FRIDAY — Capabilities",
    section: "start",
    audience: "owner, contributors",
    answers:
      "Skills, tools, agents, plugins, workflows and modules: how each kind works, the manifest and import format, how a new one ships or is added, and the list of everything that ships",
    topic:
      "Skills, tools, agents, plugins, workflows and modules: how they work, how to add one, the full list",
  },
  {
    file: "ARCHITECTURE.md",
    title: "FRIDAY — Map and Architecture",
    section: "architecture",
    audience: "owner, developers, contributors",
    answers:
      "The map and tree (which document and file owns what, whose each folder is, what is locked, every folder and file), and how FRIDAY works: layers, IPC, start and close, the operating loop, models, capabilities, memory, performance",
    topic: "Map and tree of the repository and the root folder; how FRIDAY works",
  },
  {
    file: "docs/FRIDAY_STORAGE_CONTRACT.md",
    title: "FRIDAY — Storage, Installation, Update & Uninstall Contract",
    section: "architecture",
    audience: "developers, contributors",
    answers:
      "Where every folder and file lies, whose it is and which file uses it (generated map), and what install, update, rollback and uninstall do with each",
    topic: "Map of every folder; storage root, install, update, uninstall",
  },
  {
    file: "docs/FRIDAY_PROVIDERS_AND_SECRETS.md",
    title: "FRIDAY — Providers, Models & Secrets",
    section: "architecture",
    audience: "owner, developers",
    answers:
      "Local engines, cloud providers, keys, firewalls, what is free, routing, the hardware plan, memory and downloads",
    topic: "Providers, credentials, billing and privacy firewalls",
  },
  {
    file: "docs/FRIDAY_BRAIN.md",
    title: "FRIDAY — Brain",
    section: "architecture",
    audience: "owner, developers",
    answers:
      "What the Brain is made of and who owns each part, what it can do and what it lacks, how it is measured, the research decisions with sources, and the plan",
    topic: "Brain: parts, abilities and gaps, measurement, research decisions, plan",
  },
  {
    file: "docs/FRIDAY_VOICE_ENGINE.md",
    title: "FRIDAY — Voice Engine",
    section: "architecture",
    audience: "owner, developers",
    answers:
      "How she hears, understands, speaks and wakes; cloud lanes, plan for each PC, model origins and licences, privacy, checks, research, what is not built",
    topic: "Voice: ears, wake word, speaking, Auto mode, cloud lanes, model licences",
  },
  {
    file: "docs/FRIDAY_MASTER_ROADMAP.md",
    title: "FRIDAY — Master Roadmap",
    section: "architecture",
    audience: "owner, developers",
    answers:
      "Where FRIDAY is going: the target, one contract for every engine, the hardware ladder, the models chosen or refused by ability with licences, cloud services, what is still to come, open decisions of the owner and research decisions",
    topic:
      "Roadmap: target, hardware ladder, model decisions, cloud services, what is still to come",
  },
  {
    file: "docs/FRIDAY_MCP.md",
    title: "FRIDAY — Model Context Protocol",
    section: "architecture",
    audience: "owner, developers",
    answers:
      "How FRIDAY speaks MCP as a local server and as a client, including pairing, scopes, and the exposed tools",
    topic: "MCP server, MCP client, pairing, and scopes",
  },
  {
    file: "docs/FRIDAY_BUILD_AND_RELEASE.md",
    title: "FRIDAY — Build, Release, Version & Update Guide",
    section: "release",
    audience: "owner",
    answers:
      "How a Windows pack is made and what it holds, TEST beside Official, signing, how setup and Doctor work inside, where every tool, model and library comes from, how each update road works, and the research decisions behind it",
    topic: "Build, setup and Doctor inside, updates, TEST identity, toolchain sources",
  },
  {
    file: "VERSIONING.md",
    title: "FRIDAY — Versioning Policy",
    section: "release",
    audience: "owner, contributors",
    answers:
      "The one public version, the npm encoding, counters that keep counting, and when a failed or auto run keeps its number",
    topic: "Version scheme and bump rules",
  },
  {
    file: "RELEASE.md",
    title: "FRIDAY — Release Runbook",
    section: "release",
    audience: "owner",
    answers: "Click-by-click Official, TEST, and local CMD release steps with pre-flight checks",
    topic: "Release runbook",
  },
  {
    file: "docs/FRIDAY_GITHUB_ACTIONS.md",
    title: "FRIDAY — GitHub Actions Catalog (Repository Automation)",
    section: "release",
    audience: "owner, contributors",
    answers: "Every repository workflow: filename, trigger, inputs, permissions, how to run it",
    topic: "GitHub Actions catalog",
  },
  {
    file: "docs/FRIDAY_MERGE_FLOW.md",
    title: "FRIDAY — Repository Workflow",
    section: "governance",
    audience: "owner, contributors",
    answers:
      "How a change reaches main, how Safe Merge, cleanup, and Repository Control behave, and why an official release stays a separate step",
    topic: "Repository workflow: branch, merge, cleanup, and revert",
    role: "developer",
  },
  {
    file: "docs/FRIDAY_CHANGE_CONTROL.md",
    title: "FRIDAY — Change Control",
    section: "governance",
    audience: "owner, contributors",
    answers:
      "How a change is classified, bounded, tested, and recorded, and which product module owns each development contract",
    topic: "Change control, task packet, and development contracts",
    role: "developer",
  },
  {
    file: "CONTRIBUTING.md",
    title: "Contributing to FRIDAY",
    section: "governance",
    audience: "developers, contributors",
    answers: "How a human contributor branches, verifies, and updates documents in the same PR",
    topic: "Contributor workflow and documentation contract",
    role: "developer",
  },
  {
    file: "SECURITY.md",
    title: "FRIDAY — Security Policy",
    section: "governance",
    audience: "owner, developers",
    answers: "Threat model, GitHub Secrets, workflow least privilege, and how to report a flaw",
    topic: "Security policy and reporting",
  },
  {
    file: "LICENSE",
    title: null,
    section: "governance",
    audience: "everyone",
    answers:
      "Ownership, personal-use rights, contribution, no-redistribution and attribution terms",
    topic: "Licence and ownership terms",
    role: "legal",
  },
  {
    file: "CHANGELOG.md",
    title: "FRIDAY — Changelog",
    section: "governance",
    audience: "everyone",
    answers: "Published What's New for each version, in plain language, on the current public line",
    topic: "Changelog of published versions",
    role: "history",
  },
  {
    file: "AUDIT.md",
    title: "FRIDAY — Project Audit",
    section: "governance",
    audience: "owner, contributors",
    answers: "What is verified versus not, with the command or release that is the evidence",
    topic: "Verification evidence and open limitations",
    role: "developer",
  },
  {
    file: "FRIDAY_STATE.md",
    title: "FRIDAY — Project State",
    section: "sessions",
    audience: "contributors (current facts, after the working rules)",
    answers:
      "What FRIDAY is today: snapshot, counts, binding decisions, the owner's runs, what is unverified, gaps, next work",
    topic: "Cross-session project state briefing",
    role: "session",
  },
  {
    file: "AGENTS.md",
    title: "AGENTS.md — instructions for AI tools working on FRIDAY",
    section: "sessions",
    audience: "contributors and automation",
    answers:
      "Working rules: one pull request, the owner merges and starts workflows by hand, keep what works, same-change tests and docs",
    topic: "Working rules and landing bar",
    role: "session",
  },
];

/** The agreed set. A new fact goes into the document that owns its subject; one more document is the owner's decision. */
const MOST_DOCUMENTS = 25;

/** Markdown outside the registry that is generated or historical, not indexed. */
const UNREGISTERED_OK = [
  /^docs\/README\.md$/, // the index itself, generated from this registry
  /^releases\/notes\/v[\d.]+(-test\.\d+)?\.md$/, // per-release notes, generated
  /^release-notes\.md$/, // transient What's New staged by the release workflow (copied into releases/notes/), never committed
  /^\.github\//, // issue/PR templates
  /^node_modules\//,
  /^\.friday-dev\//,
  /^\.workspace\//,
  /^\.lovable\//,
  /^dist/,
  /^\.pytest_cache\//,
  /^skills\/core\/[^/]+\/(?:SKILL|references\/[^/]+)\.md$/, // what a skill reads at work: part of its pack, listed in docs/FRIDAY_CAPABILITIES.md
  /^CLAUDE\.md$/, // one-line `@AGENTS.md` import, never a second copy of AGENTS.md
  /^recovery\/[^/]+\.md$/, // Main Safety Recovery preservation records, not product documentation
];

/* -------------------------------------------------------------- helpers --- */

const byFile = new Map(DOCUMENTS.map((d) => [d.file, d]));

/** Every file of the project that physically exists in the checkout, tracked or not. */
function projectFiles(dir = ROOT, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const rel = path.relative(ROOT, full).split(path.sep).join("/");
    if (entry.isDirectory()) {
      // The owner's folders: what lies there is his (or was left behind by an update), never a document of the project.
      if (contract.classOf(`${rel}/`).floor) continue;
      if (
        [
          "node_modules",
          ".git",
          "dist",
          "dist-desktop",
          "release",
          ".output",
          ".wrangler",
          ".cache",
          ".workspace",
          ".lovable",
          ".tanstack",
          ".venv",
          ".friday-dev",
          "venv",
          "python-runtime",
          ".pytest_cache",
          "__pycache__",
          ".cursor",
        ].includes(entry.name)
      )
        continue;
      projectFiles(full, out);
    } else if (entry.isFile()) {
      out.push(rel);
    }
  }
  return out;
}

/** Every Markdown file that physically exists in the checkout. */
const markdownFiles = () => projectFiles().filter((rel) => rel.endsWith(".md"));

const heading = (rel) => /^#\s+(.+)$/m.exec(read(rel))?.[1]?.trim() ?? "";

/** A document title matches when it is the declared one, optionally version-stamped. */
function titleMatches(actual, declared) {
  if (!declared) return true;
  return actual === declared || new RegExp(`^${escape(declared)}\\s*\\(v[\\d.]+\\)$`).test(actual);
}

const escape = (v) => v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/* ------------------------------------------------- generated index block --- */

const INDEX_START =
  "<!-- docs-engine: generated index. Edit scripts/docs-engine.cjs, not this. -->";
const INDEX_END = "<!-- docs-engine: end generated index -->";
const MAP_START = "<!-- docs-engine: generated map. Edit scripts/docs-engine.cjs, not this. -->";
const MAP_END = "<!-- docs-engine: end generated map -->";
const ROUTE_START =
  "<!-- docs-engine: generated kernel routes. Edit scripts/docs-engine.cjs, not this. -->";
const ROUTE_END = "<!-- docs-engine: end generated kernel routes -->";
const MCP_START =
  "<!-- docs-engine: generated mcp surface. Edit scripts/docs-engine.cjs, not this. -->";
const MCP_END = "<!-- docs-engine: end generated mcp surface -->";
const CAPABILITIES = "docs/FRIDAY_CAPABILITIES.md";
const LIST_START =
  "<!-- docs-engine: generated capability list. Edit scripts/docs-engine.cjs, not this. -->";
const LIST_END = "<!-- docs-engine: end generated capability list -->";
const PROVIDER_STATUS_START =
  "<!-- docs-engine: generated provider status. Edit scripts/docs-engine.cjs, not this. -->";
const PROVIDER_STATUS_END = "<!-- docs-engine: end generated provider status -->";

const generatedMarks = (name) => [
  `<!-- docs-engine: generated ${name}. Edit scripts/docs-engine.cjs, not this. -->`,
  `<!-- docs-engine: end generated ${name} -->`,
];

/* ------------------------------------------------- the maps of the folders --- */

const code = (at) => `\`${at}\``;
const table = (head, rows) => [
  `| ${head.join(" | ")} |`,
  `| ${head.map(() => "---").join(" | ")} |`,
  ...rows.map((row) => `| ${row.join(" | ")} |`),
];

/** Every row of PATHS: the folder or file, what it is, whose it is, and the file that makes or uses it. */
function folderMapBlock() {
  const [start, end] = generatedMarks("folder map");
  const rows = contract.folderMap("docs");
  const lines = [
    start,
    "",
    "Made from `PATHS` in `electron/friday-contract.cjs`. A name ending with `*` stands for every name that begins so. **Made** = setup and the first start make the folder, also when it is empty. **File** = the code that makes or uses it.",
  ];
  const cells = (row) => [
    code(row.path),
    row.about,
    row.label,
    row.make ? "made" : "",
    row.by ? code(row.by) : "",
  ];
  const now = rows.filter((row) => !row.retired);
  for (const group of ["hers", "data", "custom", "installed", "other"]) {
    const own = now.filter((row) => row.group === group);
    lines.push(
      "",
      `**${own[0].title}**`,
      "",
      ...table(["Place", "What", "Whose", "Made", "File"], own.map(cells)),
    );
  }
  lines.push(
    "",
    "**Old places.** Not made any more, still known and protected; what lies there stays.",
    "",
    ...table(
      ["Place", "What", "Whose"],
      rows.filter((row) => row.retired).map((row) => cells(row).slice(0, 3)),
    ),
    "",
    end,
  );
  return lines.join("\n");
}

/**
 * What each phase does to each place, from phaseTable() for a root that is also the source folder: all rows are in it. A place
 * inside another is named only when something else happens to it, and long rows of files of one sort by their sort.
 */
function phaseBlock() {
  const [start, end] = generatedMarks("phase tables");
  const lines = [
    start,
    "",
    "Made from `phaseTable()` in `electron/friday-contract.cjs`. A place inside another is named only when something else happens to it than to the place around it.",
  ];
  const sorts = [
    [
      (row) => row.kind === "source" && !row.path.includes("/"),
      "the files of the project in the root (documents, `package.json`, tool settings)",
    ],
    [
      (row) => row.kind === "shipped" && row.path.startsWith("config/"),
      "every file and folder in `config/` that comes with FRIDAY",
    ],
    [
      (row) => row.kind === "settings" && /^config\/[^/]+$/.test(row.path),
      "your settings files in `config/`",
    ],
    [
      (row) => row.kind === "generated" && /^[^/]+\.json$/.test(row.path),
      "the records in the root (`root.json`, `inventory.json` and the like)",
    ],
  ];
  for (const [phase, title] of Object.entries(contract.PHASES)) {
    const groups = new Map();
    const said = new Map();
    const lined = contract.phaseTable(phase, { source: true });
    const outcomeOf = (row) => `${row.outside ? "outside the root: " : ""}${row.words}`;
    // A sort is named as one only when the same happens to every place of it.
    const whole = sorts.filter(([is]) => new Set(lined.filter(is).map(outcomeOf)).size === 1);
    for (const row of lined) {
      const outcome = outcomeOf(row);
      said.set(row.path, outcome);
      const parts = row.path.split("/").filter(Boolean);
      let around = null;
      for (let n = parts.length - 1; n > 0 && !around && !row.outside; n--)
        around = said.get(`${parts.slice(0, n).join("/")}/`) ?? null;
      if (around === outcome) continue;
      const name =
        row.path === "*"
          ? "every name FRIDAY does not know"
          : (whole.find(([is]) => is(row))?.[1] ?? code(row.path));
      groups.set(outcome, (groups.get(outcome) ?? new Set()).add(name));
    }
    lines.push(
      "",
      `**${title}**`,
      "",
      ...table(
        ["What happens", "Places"],
        [...groups].map(([outcome, names]) => [outcome, [...names].join(", ")]),
      ),
    );
  }
  lines.push("", end);
  return lines.join("\n");
}

/**
 * Where the code lies: each source folder with the folders in it. No file counts on purpose: a pull request of the repository's
 * own automation must never fail on a number.
 */
function sourceMapBlock() {
  const [start, end] = generatedMarks("source map");
  const inside = (rel, deep) => {
    const dir = path.join(ROOT, rel);
    if (!fs.existsSync(dir)) return [];
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !/^(?:__pycache__|node_modules|\.)/.test(e.name))
      .map((e) => `${rel}${e.name}/`)
      .filter((at) => contract.isHers(at) && holdsFile(path.join(ROOT, at)))
      .sort()
      .flatMap((at) => (deep.includes(at) ? [at, ...inside(at, deep)] : [at]));
  };
  const deep = ["src/lib/", "src/lib/friday/", "src/components/", "src/components/friday/"];
  const rows = contract
    .folderMap("docs")
    .filter((row) => row.kind === "source" && row.path.endsWith("/"))
    .map((row) => [
      code(row.path),
      row.about,
      inside(row.path, deep)
        .map((at) => code(at.slice(row.path.length)))
        .join(", "),
    ]);
  return [start, "", ...table(["Folder", "What", "Folders in it"], rows), "", end].join("\n");
}

/** Whether a file lies in the folder or below: Git keeps no empty folder, so a map must not name one. */
function holdsFile(dir) {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .some((e) =>
      e.isDirectory() ? e.name !== "__pycache__" && holdsFile(path.join(dir, e.name)) : e.isFile(),
    );
}

/** The generated maps: the document, the marks around the block, and what stands between them. */
const MAPS = [
  {
    file: "ARCHITECTURE.md",
    marks: generatedMarks("folder map"),
    block: folderMapBlock,
  },
  {
    file: "docs/FRIDAY_STORAGE_CONTRACT.md",
    marks: generatedMarks("phase tables"),
    block: phaseBlock,
  },
  {
    file: "ARCHITECTURE.md",
    marks: generatedMarks("source map"),
    block: sourceMapBlock,
  },
  {
    file: "docs/FRIDAY_BUILD_AND_RELEASE.md",
    marks: ["<!-- pack-table:start -->", "<!-- pack-table:end -->"],
    block: () => require("./pack-plan.cjs").tableMarkdown().trim(),
  },
];

/**
 * The maps this machine can draw. The table of the package reads electron-builder.yml with an npm package, and the hosted
 * kernel jobs repair the documents in a checkout without node_modules: there it stays as it is, and the jobs that have the
 * packages hold it. Any other error is a fault and is thrown.
 */
const drawnMaps = () =>
  MAPS.flatMap(({ file, marks, block }) => {
    try {
      return [{ file, marks, text: block() }];
    } catch (error) {
      if (error.code === "MODULE_NOT_FOUND" && !fs.existsSync(path.join(ROOT, "node_modules")))
        return [];
      throw error;
    }
  });

/** The documents whose generated map differs from the contract, or is gone. */
const staleMaps = () => [
  ...new Set(
    drawnMaps()
      .filter(({ file, text }) => !exists(file) || !read(file).includes(text))
      .map(({ file }) => file),
  ),
];

function providerStatusBlock() {
  const rows = require("../electron/provider-status.cjs").matrixRows();
  const lines = [
    PROVIDER_STATUS_START,
    "",
    "| Provider | Adapter | Discovery | Metadata normalised | Pricing verified | Entitlement verified | Request/response tested | Live verified |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const row of rows) {
    lines.push(
      `| \`${row.id}\` | ${row.adapter} | ${row.discovery} | ${row.metadataNormalised} | ${row.pricingVerified} | ${row.entitlementVerified} | ${row.requestResponseTested} | ${row.liveVerified} |`,
    );
  }
  lines.push("", PROVIDER_STATUS_END);
  return `${lines.join("\n")}\n`;
}

/** Every item FRIDAY ships, read from the manifests on disk. What the owner added is not hers and is left out. */
function capabilityListBlock() {
  const folder = (file) => file.slice(0, file.lastIndexOf("/"));
  const items = (dir, name, by) =>
    manifestsNamed(dir, name)
      .map((file) => ({ ...JSON.parse(read(file)), folder: folder(file) }))
      .sort((a, b) => by(a).localeCompare(by(b), "en"));
  const cell = (text) =>
    String(text ?? "")
      .replace(/\|/g, "/")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/\.$/, "");
  const table = (title, intro, head, rows) => [
    `### ${title}`,
    "",
    intro,
    "",
    `| ${head.join(" | ")} |`,
    `| ${head.map(() => "---").join(" | ")} |`,
    ...rows.map((row) => `| ${row.map((text) => text || "none").join(" | ")} |`),
    "",
  ];
  const inFolder = (item) => item.folder;
  const skills = items("skills", "skill.json", (skill) => `${skill.category}/${skill.id}`);
  const tools = items("tools", "tool.json", inFolder);
  const agents = items("agents", "manifest.json", inFolder);
  const plugins = items("plugins", "plugin.json", inFolder);
  const flows = items("workflows", "workflow.json", (flow) => `${flow.category}/${flow.id}`);
  const modules = items("modules", "manifest.json", inFolder);
  const form = (skill) =>
    skill.native ? "native" : skill.kind === "instructions" ? "instructions" : "code";
  const actions = (tool, on) =>
    Object.entries(tool.actions)
      .filter(([, action]) => action.default === on)
      .map(([name, action]) => `\`${name}\`${action.sensitive ? " (sensitive)" : ""}`)
      .join(", ");
  const first = (item) => (item.enabled ? "on" : "off");
  const lines = [
    LIST_START,
    "",
    ...table(
      `Skills (${skills.length})`,
      `Folder: \`skills/core/<id>\`, the native ones of the PC \`skills/system/<id>\`. Off in a new FRIDAY: ${skills
        .filter((skill) => !skill.enabled)
        .map((skill) => `\`${skill.id}\``)
        .join(", ")}.`,
      ["Skill", "Id", "Field", "Form", "What it does", "Tools inside", "Say it like"],
      skills.map((skill) => [
        cell(skill.name),
        `\`${skill.id}\``,
        cell(skill.category),
        form(skill),
        cell(skill.summary),
        cell((skill.parts || []).map((part) => part.name).join(", ")),
        cell(skill.phrases?.[0]),
      ]),
    ),
    ...table(
      `Toolkits (${tools.length}, ${tools.flatMap((tool) => Object.keys(tool.actions)).length} actions)`,
      "The folder is the id. An action that asks waits for the owner's yes; one that is off waits for its switch, and then asks.",
      ["Toolkit", "Folder", "What it does", "On", "Asks", "Off"],
      tools.map((tool) => [
        cell(tool.name),
        `\`${tool.folder}\``,
        cell(tool.summary),
        actions(tool, "on"),
        actions(tool, "ask"),
        actions(tool, "off"),
      ]),
    ),
    ...table(
      `Agents (${agents.length})`,
      "Changes speaks of the agent's own plan; a tool that writes asks in any case.",
      ["Agent", "Folder", "New FRIDAY", "What it does", "Changes"],
      agents.map((agent) => [
        `${cell(agent.name)}${agent.hidden ? " (hidden)" : ""}`,
        `\`${agent.folder}\``,
        first(agent),
        cell(agent.summary),
        agent.risk === "safe" ? "reads only" : "after a yes",
      ]),
    ),
    ...table(
      `Plugins (${plugins.length})`,
      "Folder: `plugins/core/<id>`.",
      ["Plugin", "Id", "New FRIDAY", "What it does", "Permissions"],
      plugins.map((plugin) => [
        cell(plugin.name),
        `\`${plugin.id}\``,
        first(plugin),
        cell(plugin.summary),
        plugin.permissions.map((name) => `\`${name}\``).join(", "),
      ]),
    ),
    ...table(
      `Workflows (${flows.length})`,
      "Folder: `workflows/core/<id>`. All are off until the owner turns one on.",
      ["Workflow", "Id", "Shelf", "What it does"],
      flows.map((flow) => [
        cell(flow.name),
        `\`${flow.id}\``,
        cell(flow.category),
        cell(flow.summary),
      ]),
    ),
    ...table(
      `Modules (${modules.length})`,
      "All are off until the owner turns one on.",
      ["Module", "Folder", "What it does", "Actions"],
      modules.map((item) => [
        cell(item.title),
        `\`${item.folder}\``,
        cell(item.summary),
        (Array.isArray(item.actions)
          ? item.actions.map((one) => one.id)
          : Object.keys(item.actions)
        )
          .map((name) => `\`${name}\``)
          .join(", "),
      ]),
    ),
    LIST_END,
  ];
  return `${lines.join("\n")}\n`;
}

function capabilityListStale() {
  if (!exists(CAPABILITIES)) return true;
  return !read(CAPABILITIES).includes(capabilityListBlock().trimEnd());
}

function providerStatusStale() {
  const file = "docs/FRIDAY_PROVIDERS_AND_SECRETS.md";
  if (!exists(file)) return true;
  return !read(file).includes(providerStatusBlock().trimEnd());
}

function mcpSurfaceJson() {
  const catalog = require("../electron/mcp-catalog.cjs");
  return catalog.surfaceManifest(ROOT);
}

function mcpSurfaceBlock() {
  const surface = mcpSurfaceJson();
  const lines = [
    MCP_START,
    "",
    "Protocol `" +
      surface.protocol +
      "`. Kernel tools in the risk table: " +
      surface.kernelTools +
      ".",
    "",
    "| Tool | Risk | Scopes |",
    "| --- | --- | --- |",
  ];
  for (const tool of surface.exposedTools) {
    lines.push(`| \`${tool.name}\` | ${tool.risk} | ${tool.scopes.join(", ")} |`);
  }
  lines.push("", "Resources:", "");
  for (const uri of surface.resources) lines.push(`- \`${uri}\``);
  lines.push("", "Prompts:", "");
  for (const name of surface.prompts) lines.push(`- \`${name}\``);
  lines.push("", "Withheld kernel tools stay on the desktop:", "");
  for (const row of surface.withheld) lines.push(`- \`${row.kernel}\` — ${row.reason}`);
  lines.push("", MCP_END);
  return `${lines.join("\n")}\n`;
}

function mcpSurfaceStale() {
  if (!exists("docs/FRIDAY_MCP.md")) return true;
  if (!read("docs/FRIDAY_MCP.md").includes(mcpSurfaceBlock().trimEnd())) return true;
  const expected = `${JSON.stringify(mcpSurfaceJson(), null, 2)}\n`;
  if (!exists("config/mcp-surface.json")) return true;
  return read("config/mcp-surface.json") !== expected;
}

const linkFrom = (fromDir, rel) => {
  const target = path.relative(fromDir, path.join(ROOT, rel)).split(path.sep).join("/");
  return target.startsWith(".") ? target : target;
};

/** The full index body used inside docs/README.md. */
function indexBlock() {
  const dir = path.join(ROOT, "docs");
  const lines = [INDEX_START, ""];
  for (const section of SECTIONS) {
    const docs = DOCUMENTS.filter((d) => d.section === section.id);
    if (!docs.length) continue;
    lines.push(`## ${section.title}`, "");
    lines.push("| Document | Answers | For |", "| --- | --- | --- |");
    for (const doc of docs) {
      lines.push(
        `| [${doc.file}](${linkFrom(dir, doc.file)}) | ${doc.answers} | ${doc.audience} |`,
      );
    }
    lines.push("");
  }
  lines.push(
    `## ${SECTIONS.length + 1}. Document roles`,
    "",
    "Every registered document is the **canonical** write-up for its topic unless",
    "the table below says otherwise. Generated files are not registered. Per-release",
    "notes keep the version they were published with.",
    "",
    "| Role | Meaning | Documents |",
    "| --- | --- | --- |",
  );
  for (const role of DOC_ROLES.filter((role) => role !== "canonical")) {
    const files = DOCUMENTS.filter((d) => (d.role || "canonical") === role).map((d) => d.file);
    if (!files.length) continue;
    const meaning =
      role === "history"
        ? "Published What's New, in plain language, on the current public line; once published, a section is not rewritten"
        : role === "developer"
          ? "Contributor, audit, and repository-governance procedure"
          : role === "session"
            ? "Working rules and the live project briefing"
            : "Licence and ownership terms";
    lines.push(`| ${role} | ${meaning} | ${files.map((file) => `\`${file}\``).join(", ")} |`);
  }
  lines.push(
    "",
    "Generated (not registered): `docs/README.md` (this index) and",
    "`releases/notes/vX.Y.Z.md` (per-release What's New). Transient:",
    "`release-notes.md` at the repo root during publish — never a committed document.",
    "",
    `## ${SECTIONS.length + 2}. Release notes`,
    "",
    "`releases/notes/vX.Y.Z.md` holds the published What's New for each release; the",
    "same body is prepended to [../CHANGELOG.md](../CHANGELOG.md) by the release",
    "workflow. These files are generated per release and are deliberately not part",
    "of the registry.",
    "",
    `## ${SECTIONS.length + 3}. How this index stays true`,
    "",
    "This section and the documentation map in [../README.md](../README.md) are both",
    "generated from the single registry in `scripts/docs-engine.cjs`. Adding, renaming",
    "or removing a document means editing that registry and running `npm run docs:sync`;",
    "`npm run docs:check` (and `core/__tests__/docs-registry.test.ts`) fail when a",
    "Markdown file is unregistered, missing, thin, wrongly titled, or duplicated across",
    "two documents, and when a document points at a link, heading, section, file, npm",
    "script or test that is not there. The set is agreed (`MOST_DOCUMENTS`): a new fact",
    "goes into the document that owns its subject. Version declarations are kept in step by",
    "`scripts/release-engine.cjs`, which runs this engine on every release.",
    "",
    INDEX_END,
  );
  return lines.join("\n");
}

/** The short topic -> document map used inside README.md. */
function mapBlock() {
  const lines = [MAP_START, "", "| Topic | Document |", "| --- | --- |"];
  lines.push(
    "| Full documentation index (every document, what it answers) | [docs/README.md](docs/README.md) |",
  );
  for (const doc of DOCUMENTS) {
    if (doc.inMap === false) continue;
    lines.push(`| ${doc.topic} | [${doc.file}](${doc.file}) |`);
  }
  lines.push("", MAP_END);
  return lines.join("\n");
}

/** Route index from kernel/openapi.snapshot.json. The HTTP test owns that file. */
function kernelRouteBlock() {
  const raw = JSON.parse(read("kernel/openapi.snapshot.json"));
  const paths = raw.openapi && raw.openapi.paths ? raw.openapi.paths : {};
  const lines = [ROUTE_START, "", "| Method | Path |", "| --- | --- |"];
  for (const route of Object.keys(paths).sort()) {
    const item = paths[route] || {};
    const methods = Object.keys(item)
      .filter((method) => method !== "parameters" && !method.startsWith("x-"))
      .sort();
    for (const method of methods) lines.push(`| ${method.toUpperCase()} | \`${route}\` |`);
  }
  for (const socket of raw.websockets || []) lines.push(`| WEBSOCKET | \`${socket}\` |`);
  lines.push("", ROUTE_END);
  return lines.join("\n");
}

/** Replace a generated block, or append it when the markers are absent. */
function writeBlock(rel, start, end, body, { anchor } = {}) {
  const file = path.join(ROOT, rel);
  const before = fs.readFileSync(file, "utf8");
  const rx = new RegExp(`${escape(start)}[\\s\\S]*?${escape(end)}`);
  let after;
  if (rx.test(before)) {
    after = before.replace(rx, body);
  } else if (anchor && anchor.test(before)) {
    after = before.replace(anchor, (match) => `${match}\n${body}\n`);
  } else {
    after = `${before.trimEnd()}\n\n${body}\n`;
  }
  if (after === before) return false;
  fs.writeFileSync(file, after);
  return true;
}

/** Write a generated text file. Kept above inspect() so inspect never writes. */
function writeUtf8(rel, text) {
  fs.writeFileSync(path.join(ROOT, rel), text);
}

/* ---------------------------------------------------- capability counts --- */

/**
 * Capability counts are stated in two documents. They are facts about the disk,
 * so they are counted here and checked (`docs:check`) or rewritten (`docs:sync`,
 * and every release) rather than trusted to whoever last added a skill.
 */
const COUNT_KINDS = [
  { label: "Skills", dir: "skills", file: "skill.json" },
  { label: "Tools", dir: "tools", file: "tool.json" },
  { label: "Agents", dir: "agents", file: "manifest.json" },
  { label: "Plugins", dir: "plugins", file: "plugin.json" },
  { label: "Workflows", dir: "workflows", file: "workflow.json" },
  { label: "Modules", dir: "modules", file: "manifest.json" },
];

/** Where each count is written: [document, pattern builder]. Group 2 is the number. */
const COUNT_SITES = [
  {
    file: "FRIDAY_STATE.md",
    pattern: (k) => new RegExp(`(\\|\\s*${k.label}\\s*\\|\\s*)(\\d+)(\\s*\`${k.file}\`)`),
  },
  {
    file: "README.md",
    pattern: (k) => new RegExp(`(\\|\\s*${k.label}\\s*\\|\\s*)(\\d+)(\\s*\`${k.file}\`)`),
  },
  {
    file: "docs/FRIDAY_FEATURES.md",
    pattern: (k) => new RegExp(`(${k.label} \\*\\*)(\\d+)(\\*\\* \`${k.file}\`)`),
  },
];

/** Every manifest of one name in a tree that is FRIDAY's own; what the owner added in a checkout he lives in is not. */
function manifestsNamed(dir, name) {
  const { classOf } = require("../electron/friday-contract.cjs");
  const found = [];
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(ROOT, rel), { withFileTypes: true })) {
      if (e.name === "node_modules") continue;
      if (e.isDirectory()) walk(`${rel}/${e.name}`);
      else if (e.name === name && classOf(rel).kind === "shipped") found.push(`${rel}/${e.name}`);
    }
  };
  if (exists(dir)) walk(dir);
  return found;
}

/** Counted from disk: { Skills: 214, ... }. */
function capabilityCounts() {
  return Object.fromEntries(
    COUNT_KINDS.map((k) => [k.label, manifestsNamed(k.dir, k.file).length]),
  );
}

/** Every stated count that disagrees with the disk (or whose sentence is gone). */
function countDrift() {
  const actual = capabilityCounts();
  const drift = [];
  for (const site of COUNT_SITES) {
    if (!exists(site.file)) continue;
    const text = read(site.file);
    for (const k of COUNT_KINDS) {
      const m = text.match(site.pattern(k));
      if (!m) drift.push({ file: site.file, kind: k.label, stated: null, actual: actual[k.label] });
      else if (Number(m[2]) !== actual[k.label])
        drift.push({
          file: site.file,
          kind: k.label,
          stated: Number(m[2]),
          actual: actual[k.label],
        });
    }
  }
  return drift;
}

/** Rewrite stale numbers in place. Returns touched files. */
function syncCounts() {
  const actual = capabilityCounts();
  const touched = [];
  for (const site of COUNT_SITES) {
    if (!exists(site.file)) continue;
    const before = read(site.file);
    let text = before;
    for (const k of COUNT_KINDS)
      text = text.replace(site.pattern(k), (_, a, _n, c) => `${a}${actual[k.label]}${c}`);
    if (text !== before) {
      fs.writeFileSync(path.join(ROOT, site.file), text);
      touched.push(site.file);
    }
  }
  return touched;
}

/* ----------------------------------------------------------- duplication --- */

/** Normalised paragraph blocks of a document, long enough to matter. */
function paragraphs(text) {
  return text
    .split(/\n\s*\n/)
    .map((block) =>
      block
        .split("\n")
        .map((l) => l.trim())
        .join(" ")
        .replace(/\s+/g, " ")
        .trim(),
    )
    .filter((block) => block.length >= 200 && !block.startsWith("|") && !block.startsWith("```"));
}

/** The same paragraph living in two registered documents is duplication. */
function duplicates() {
  const seen = new Map();
  for (const doc of DOCUMENTS) {
    if (!doc.file.endsWith(".md") || !exists(doc.file)) continue;
    for (const block of new Set(paragraphs(read(doc.file)))) {
      const list = seen.get(block) ?? [];
      list.push(doc.file);
      seen.set(block, list);
    }
  }
  return [...seen.entries()]
    .filter(([, files]) => files.length > 1)
    .map(([block, files]) => ({ files, excerpt: `${block.slice(0, 90)}...` }));
}

/* ------------------------------------------------------- what points nowhere --- */

/** Not judged: published history is what it was, and nobody repairs it later. */
const HISTORY = new Set(["CHANGELOG.md"]);
/** A name without a folder is judged only when it can be nothing but a file of the code. */
const CODE_NAME = /^\w(?:[\w.-]*\w)?\.(?:tsx?|cjs|py|ps1|nsh)$/;
/** Program files of others that a document names: they lie in a package or a tool, not in this repository. */
const FILES_OF_OTHERS = new Set([
  "convert_lora_to_gguf.py", // llama.cpp
  "converter.py", // LLaMA-Factory
  "finetuning_args.py", // LLaMA-Factory
  "transcribe.py", // faster-whisper
]);
/** `<id>`, `*`, `{a,b}`, `vX.Y.Z` and the like stand for many names. */
const PLACEHOLDER = /[*<>{}$%?=|\u2026]|\.\.\.|(?:^|[/.v])X(?:[/.]|$)/;

/**
 * The lines of a document that are written by hand, each with its number: [{ n, text, fence }]. Left out are the generated
 * blocks (their engine checks them) and "What is new" in README.md, which the release engine writes before the file of the
 * notes is there.
 */
function handWritten(text) {
  const out = [];
  let fence = "";
  let block = false;
  let news = false;
  text.split("\n").forEach((line, i) => {
    const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1] ?? "";
    if (mark && !fence) fence = mark;
    else if (mark && mark.startsWith(fence)) fence = "";
    else if (!fence) {
      if (/^## /.test(line)) news = /^##\s*\d+\.\s*What is new in/.test(line);
      if (/^<!-- (?:docs-engine: generated |pack-table:start)/.test(line)) block = true;
      if (/^<!-- (?:docs-engine: end |pack-table:end)/.test(line)) block = false;
    }
    if (!block && !news) out.push({ n: i + 1, text: line, fence: Boolean(fence || mark) });
  });
  return out;
}

/** The headings of a document as GitHub names them in a link, and the numbers they begin with. */
function headingsOf(text) {
  const anchors = new Set([...text.matchAll(/<a (?:id|name)="([^"]+)"/g)].map((hit) => hit[1]));
  const numbers = new Set();
  let fence = "";
  for (const line of text.split("\n")) {
    const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1] ?? "";
    if (mark) fence = fence ? (mark.startsWith(fence) ? "" : fence) : mark;
    const title = fence ? null : /^#{1,6}\s+(.+?)\s*#*$/.exec(line)?.[1];
    if (!title) continue;
    const number = /^(\d+(?:\.\d+)*)[.\s]/.exec(title)?.[1];
    if (number) numbers.add(number);
    const slug = title
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}_\- ]/gu, "")
      .replace(/ /g, "-");
    let own = slug;
    for (let n = 1; anchors.has(own); n += 1) own = `${slug}-${n}`;
    anchors.add(own);
  }
  return { anchors, numbers };
}

/** The document a "section 4.2" speaks of: the one linked or named just before or after it, or null for its own. */
function sectionOwner(line, from, to) {
  const target = String.raw`(?:\]\(([^)#\s]*)[^)]*\)|\x60([\w./-]+\.md)\x60)`;
  const before = new RegExp(`${target}[,\\s(]*$`).exec(line.slice(0, from));
  const after = new RegExp(`^(?: (?:of|in) (?:the )?)?(?:\\[[^\\]]*)?${target}`).exec(
    line.slice(to),
  );
  const hit = before || after;
  return hit ? { link: hit[1], name: hit[2] } : null;
}

/**
 * Everything a document points at that is not there: [{ file, line, say }]. Only names are looked up, on this disk: no network,
 * no date, no Git, no version number, so a release or a dependency update cannot make it fail.
 */
function deadReferences(texts = null) {
  const out = [];
  const files = projectFiles();
  const names = new Set(files.map((rel) => path.posix.basename(rel)));
  const scripts = JSON.parse(read("package.json")).scripts;
  const documents =
    texts ??
    [
      ...DOCUMENTS.map((doc) => doc.file).filter((rel) => rel.endsWith(".md") && !HISTORY.has(rel)),
      "docs/README.md",
      ".github/pull_request_template.md",
    ].flatMap((rel) => (exists(rel) ? [[rel, read(rel)]] : []));
  const headings = new Map();
  const headingsIn = (rel, text) => {
    if (!headings.has(rel)) headings.set(rel, headingsOf(text ?? read(rel)));
    return headings.get(rel);
  };
  const from = (file, target) =>
    path.posix.normalize(path.posix.join(path.posix.dirname(file), decodeURIComponent(target)));

  for (const [file, text] of documents) headingsIn(file, text);
  for (const [file, text] of documents) {
    const add = (line, say) => out.push({ file, line, say });
    for (const { n, text: line, fence } of handWritten(text)) {
      for (const [, name] of line.matchAll(/\bnpm run ([\w:.-]*\w)/g))
        if (!Object.hasOwn(scripts, name))
          add(n, `package.json has no script "${name}": write the name it has now`);
      if (fence) continue;

      const plain = line.replace(/`[^`]*`/g, "");
      for (const hit of plain.matchAll(/\]\(<?([^)\s>]+)>?[^)]*\)|(?:href|src)="([^"]+)"/g)) {
        const link = hit[1] ?? hit[2];
        if (/^[a-z][a-z\d+.-]*:|^\/\//i.test(link)) continue;
        const [, target, anchor] = /^([^#?]*)[^#]*#?(.*)$/.exec(link);
        const to = target ? from(file, target) : file;
        if (to !== file && !exists(to))
          add(n, `the link "${link}" leads to no file: name the file where the subject stands now`);
        else if (anchor && to.endsWith(".md") && !headingsIn(to).anchors.has(anchor))
          add(n, `${to} has no heading "#${anchor}": take the anchor of the heading it has now`);
      }

      for (const hit of line.matchAll(
        /\bsections? (\d+(?:\.\d+)*(?:(?:, | and | to |-|, and )\d+(?:\.\d+)*)*)/gi,
      )) {
        const owner = sectionOwner(line, hit.index, hit.index + hit[0].length);
        const named = DOCUMENTS.find((doc) => path.posix.basename(doc.file) === owner?.name)?.file;
        const to = owner?.link ? from(file, owner.link) : (owner && (named ?? owner.name)) || file;
        if (!to.endsWith(".md") || (to !== file && !exists(to))) continue;
        for (const number of hit[1].match(/\d+(?:\.\d+)*/g))
          if (!headingsIn(to).numbers.has(number))
            add(n, `${to} has no section ${number}: name the section where the subject stands now`);
      }

      for (const [, span] of line.matchAll(/`([^`]+)`/g))
        for (const word of span.split(/[\s,;]+/)) {
          const at = word
            .replace(/^["'([]+|["')\].:]+$/g, "")
            .replace(/\\/g, "/")
            .replace(/^\.\//, "")
            .replace(/:\d+(?:-\d+)?$|#.*$/, "");
          if (
            !at ||
            PLACEHOLDER.test(at) ||
            contract.COPY_SUFFIX.test(at) ||
            /:\/\/|^\/|^[a-z]:/i.test(at)
          )
            continue;
          if (at.includes("/")) {
            // A folder of the repository; what PATHS says is made on the PC, or lists as a place, needs no file here.
            if (!exists(at.split("/")[0]) || exists(at)) continue;
            const place = contract.classOf(at);
            if (place.path === at || !(contract.isHers(at) || place.kind === "unknown")) continue;
            add(n, `${at} does not exist: write the path it has now, or take the sentence out`);
          } else if (CODE_NAME.test(at) && !names.has(at) && !FILES_OF_OTHERS.has(at))
            add(
              n,
              `no file is named ${at}: write the name it has now; a file of another project goes into FILES_OF_OTHERS (scripts/docs-engine.cjs)`,
            );
        }
    }
  }
  if (texts) return out;

  // The code points at documents too, in comments and messages.
  for (const file of files.filter((rel) => /^[^/]+\/.*\.(?:tsx?|cjs|py|ps1|cmd|ya?ml)$/.test(rel)))
    read(file)
      .split("\n")
      .forEach((line, i) => {
        for (const [name] of line.matchAll(/\bFRIDAY_[A-Z_]+\.md\b/g))
          if (!names.has(name))
            out.push({
              file,
              line: i + 1,
              say: `no document is named ${name}: name the one that owns the subject now (docs/README.md)`,
            });
      });
  return out;
}

/* --------------------------------------------------------------- report --- */

function inspect() {
  const registered = DOCUMENTS.map((d) => d.file);
  const onDisk = markdownFiles();

  const missing = registered.filter((rel) => !exists(rel));
  const unregistered = onDisk.filter(
    (rel) => !registered.includes(rel) && !UNREGISTERED_OK.some((rx) => rx.test(rel)),
  );
  const thin = registered
    .filter((rel) => exists(rel) && read(rel).trim().length < 400)
    .map((rel) => rel);
  const mistitled = DOCUMENTS.filter(
    (d) => d.file.endsWith(".md") && exists(d.file) && !titleMatches(heading(d.file), d.title),
  ).map((d) => ({ file: d.file, found: heading(d.file), expected: d.title }));

  const indexStale = !read("docs/README.md").includes(indexBlock());
  const mapStale = !read("README.md").includes(mapBlock());
  const kernelRoutesStale = !read("ARCHITECTURE.md").includes(kernelRouteBlock());
  let flowStale = false;
  try {
    flowStale = require("./flow-registry.cjs").registryStale();
  } catch {
    flowStale = true;
  }

  return {
    missing,
    unregistered,
    thin,
    mistitled,
    duplicates: duplicates(),
    indexStale,
    mapStale,
    kernelRoutesStale,
    flowStale,
    mcpSurfaceStale: mcpSurfaceStale(),
    providerStatusStale: providerStatusStale(),
    capabilityListStale: capabilityListStale(),
    staleMaps: staleMaps(),
    countDrift: countDrift(),
    dead: deadReferences(),
    tooMany: Math.max(0, DOCUMENTS.length - MOST_DOCUMENTS),
    get ok() {
      return (
        !this.missing.length &&
        !this.unregistered.length &&
        !this.thin.length &&
        !this.mistitled.length &&
        !this.duplicates.length &&
        !this.indexStale &&
        !this.mapStale &&
        !this.kernelRoutesStale &&
        !this.flowStale &&
        !this.mcpSurfaceStale &&
        !this.providerStatusStale &&
        !this.capabilityListStale &&
        !this.staleMaps.length &&
        !this.countDrift.length &&
        !this.dead.length &&
        !this.tooMany
      );
    },
  };
}

/** Regenerate every generated documentation block. Returns touched files. */
function sync({ root = ROOT } = {}) {
  void root;
  const touched = [];
  const flow = require("./flow-registry.cjs");
  if (flow.registryStale()) {
    flow.writeRegistry();
    touched.push(flow.OUT);
  }
  if (
    writeBlock("docs/README.md", INDEX_START, INDEX_END, indexBlock(), {
      anchor: /^---$/m,
    })
  )
    touched.push("docs/README.md");
  if (
    writeBlock("README.md", MAP_START, MAP_END, mapBlock(), {
      anchor: /^### Documentation map \(one canonical document per topic\)$/m,
    })
  )
    touched.push("README.md");
  if (
    writeBlock("ARCHITECTURE.md", ROUTE_START, ROUTE_END, kernelRouteBlock(), {
      anchor: /^`kernel\/main\.py` mounts .+$/m,
    })
  )
    touched.push("ARCHITECTURE.md");
  for (const rel of syncCounts()) if (!touched.includes(rel)) touched.push(rel);
  for (const { file, marks, text } of drawnMaps())
    if (exists(file) && writeBlock(file, ...marks, text) && !touched.includes(file))
      touched.push(file);
  if (exists("docs/FRIDAY_PROVIDERS_AND_SECRETS.md")) {
    if (
      writeBlock(
        "docs/FRIDAY_PROVIDERS_AND_SECRETS.md",
        PROVIDER_STATUS_START,
        PROVIDER_STATUS_END,
        providerStatusBlock().trimEnd(),
      )
    ) {
      touched.push("docs/FRIDAY_PROVIDERS_AND_SECRETS.md");
    }
  }
  if (
    exists(CAPABILITIES) &&
    writeBlock(CAPABILITIES, LIST_START, LIST_END, capabilityListBlock().trimEnd())
  )
    touched.push(CAPABILITIES);
  if (exists("docs/FRIDAY_MCP.md")) {
    if (writeBlock("docs/FRIDAY_MCP.md", MCP_START, MCP_END, mcpSurfaceBlock().trimEnd())) {
      touched.push("docs/FRIDAY_MCP.md");
    }
    const surfaceFile = path.join(ROOT, "config/mcp-surface.json");
    const surfaceText = `${JSON.stringify(mcpSurfaceJson(), null, 2)}\n`;
    const prior = fs.existsSync(surfaceFile) ? fs.readFileSync(surfaceFile, "utf8") : "";
    if (prior !== surfaceText) {
      writeUtf8("config/mcp-surface.json", surfaceText);
      touched.push("config/mcp-surface.json");
    }
  }
  return touched;
}

function main() {
  const fix = process.argv.slice(2).includes("--fix");
  if (fix) {
    const touched = sync();
    console.log(
      touched.length ? `regenerated: ${touched.join(", ")}` : "generated blocks: in sync",
    );
  }
  const report = inspect();
  console.log(`documents registered : ${DOCUMENTS.length}`);
  console.log(`missing              : ${report.missing.length}`);
  console.log(`unregistered         : ${report.unregistered.length}`);
  console.log(`thin                 : ${report.thin.length}`);
  console.log(`wrong title          : ${report.mistitled.length}`);
  console.log(`duplicated blocks    : ${report.duplicates.length}`);
  console.log(`index/map stale      : ${report.indexStale || report.mapStale}`);
  console.log(`kernel routes stale  : ${report.kernelRoutesStale}`);
  console.log(`flow registry stale  : ${report.flowStale}`);
  console.log(`capability counts off: ${report.countDrift.length}`);
  console.log(`mcp surface stale    : ${report.mcpSurfaceStale}`);
  console.log(`provider status stale: ${report.providerStatusStale}`);
  console.log(`shipped list stale   : ${report.capabilityListStale}`);
  console.log(`folder maps stale    : ${report.staleMaps.length}`);
  console.log(`points nowhere       : ${report.dead.length}`);
  for (const rel of report.missing) console.log(`  missing        ${rel}`);
  for (const rel of report.unregistered)
    console.log(`  unregistered   ${rel} -> add it to scripts/docs-engine.cjs`);
  for (const rel of report.thin) console.log(`  thin           ${rel}`);
  for (const rel of report.staleMaps) console.log(`  stale map      ${rel}`);
  for (const m of report.mistitled)
    console.log(`  wrong title    ${m.file}: "${m.found}" != "${m.expected}"`);
  for (const c of report.countDrift)
    console.log(
      `  count drift    ${c.file}: ${c.kind} states ${c.stated ?? "(sentence missing)"}, disk has ${c.actual}`,
    );
  for (const d of report.duplicates)
    console.log(`  duplicated     ${d.files.join(" == ")} :: ${d.excerpt}`);
  for (const d of report.dead) console.log(`  points nowhere ${d.file}:${d.line}  ${d.say}`);
  if (report.tooMany)
    console.log(
      `  too many       ${DOCUMENTS.length} documents, agreed are ${MOST_DOCUMENTS}: put the text into the document that owns the subject`,
    );
  console.log(
    report.ok
      ? "documentation: arranged and synced"
      : "documentation: run `npm run docs:sync`, then repair by hand what is still named above",
  );
  if (!report.ok) process.exitCode = 1;
}

if (require.main === module) main();

module.exports = {
  ROOT,
  SECTIONS,
  DOCUMENTS,
  DOC_ROLES,
  UNREGISTERED_OK,
  byFile,
  MOST_DOCUMENTS,
  markdownFiles,
  deadReferences,
  indexBlock,
  mapBlock,
  kernelRouteBlock,
  folderMapBlock,
  phaseBlock,
  sourceMapBlock,
  duplicates,
  capabilityCounts,
  countDrift,
  syncCounts,
  inspect,
  sync,
};
