// FRIDAY · the one table of what each kind of capability is (tools, plugins, skills, agents, workflows, modules).
//
// The life cycle (capabilities.cjs, tool-lifecycle.cjs, capability-verify.cjs, tool-desk.cjs) is the same for all six
// trees; what differs between them stands here and nowhere else: the name of the manifest file, where the code is, which
// fields a manifest carries, what "it uses the internet" looks like, what needs no code, how a folder is read as a pack,
// and a working template. Nothing here writes the workspace.
const fs = require("node:fs");
const path = require("node:path");

const { TREES } = require("./friday-contract.cjs");
const { lazyModule } = require("./lazy-module.cjs");
const packShape = require("./pack-shape.cjs");
const toolPack = require("./tool-pack.cjs");
const workflowModel = require("./workflow-model.cjs");

const skillStandard = lazyModule(() => require("./skill-standard.cjs"));

const RISKS = ["safe", "write", "exec"];
const isPlain = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const own = (object, key) => Object.prototype.hasOwnProperty.call(object || {}, key);
const tierOf = (value) =>
  value == null || value === "" ? "safe" : RISKS.includes(String(value)) ? String(value) : "exec";
const NETWORK = /^(?:network|net|web|http|https|internet)(?:[.:]|$)/i;

/** Does a manifest ask for the internet, in any of the words the kinds use for it? */
const asksForNetwork = (manifest) =>
  manifest?.allowNetwork === true ||
  manifest?.network === true ||
  [manifest?.permissions, manifest?.capabilities].some(
    (list) => Array.isArray(list) && list.some((name) => NETWORK.test(String(name))),
  );

/**
 * One row per tree. `write` is the manifest name an install writes, `entries` the usual names of the code, `hasWork` what
 * makes a pack without code more than an empty draft, `runtime` the file whose `checkPack` runs the real thing.
 */
const KINDS = Object.freeze({
  tools: {
    noun: "tool",
    title: "tool",
    write: "tool.json",
    entries: ["index.cjs", "index.js", "index.mjs", "tool.cjs", "main.py"],
    segment: "custom",
    network: (manifest) =>
      Array.isArray(manifest?.permissions) && manifest.permissions.map(String).includes("network"),
    hasWork: () => false,
    noCode: "This tool has no code yet. Open Edit and add its run().",
  },
  skills: {
    noun: "skill",
    title: "skill",
    write: "skill.json",
    entries: [
      "skill.mjs",
      "skill.js",
      "skill.cjs",
      "index.mjs",
      "index.js",
      "index.cjs",
      "main.py",
    ],
    segment: "custom",
    network: asksForNetwork,
    hasWork: (_manifest, files) => files.some((file) => isSkillText(file.path)),
    noCode: "This skill has no code and no instructions yet. Open Edit and add its run().",
    runtime: "./skill-runtime.cjs",
  },
  plugins: {
    noun: "plugin",
    title: "plugin",
    write: "plugin.json",
    entries: ["index.cjs", "index.js", "plugin.cjs", "index.mjs"],
    segment: "installed",
    network: asksForNetwork,
    hasWork: () => false,
    noCode: "This plugin has no code yet. Open Edit and write what it does.",
    runtime: "./plugins.cjs",
  },
  agents: {
    noun: "agent",
    title: "agent",
    write: "manifest.json",
    entries: ["index.cjs", "index.js", "agent.cjs", "index.mjs", "main.py"],
    segment: "installed",
    network: asksForNetwork,
    // A goal with something to reach it with is work for the agent runner; a list of names is not.
    hasWork: (manifest) =>
      Boolean(String(manifest?.goal || "").trim()) &&
      [manifest?.tools, manifest?.skills, manifest?.agents, manifest?.workflows].some(
        (list) => Array.isArray(list) && list.length > 0,
      ),
    noCode: "This agent has nothing to run yet: no code, and no goal with the tools to reach it.",
    runtime: "./agents.cjs",
  },
  modules: {
    noun: "module",
    title: "module",
    write: "manifest.json",
    entries: ["main.py", "module.py", "index.py", "index.cjs", "index.js", "index.mjs"],
    segment: "custom",
    network: asksForNetwork,
    hasWork: () => false,
    noCode: "This module has no code yet. Open Edit and write what it does.",
    runtime: "./modules.cjs",
  },
  workflows: {
    noun: "workflow",
    title: "workflow",
    write: "workflow.json",
    entries: [],
    segment: "saved",
    network: () => false,
    hasWork: (manifest) => Array.isArray(manifest?.steps) && manifest.steps.length > 0,
    noCode: "This workflow has no steps yet. Open Edit and add one.",
    runtime: "./workflows.cjs",
  },
});

const isSkillText = (name) => /^skill\.md$/i.test(String(name || ""));

/** "tools" for `tools/text/x#run`, null for anything that names no kind. */
const treeOf = (id) => {
  const tree = String(id || "").split("/")[0];
  return own(KINDS, tree) ? tree : null;
};
const kindOf = (idOrTree) => KINDS[treeOf(idOrTree)] || null;
const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const PACK_ID =
  /^(?:tools|plugins|skills|agents|modules|workflows)\/[a-z0-9_-]+\/[a-z0-9_][a-z0-9._-]*$|^modules\/[a-z0-9_][a-z0-9._-]*$/;
/** An id that can belong to an item the owner added: three plain names, or `modules/<name>`. */
const isPackId = (id) =>
  PACK_ID.test(String(id || "")) &&
  !String(id)
    .split("/")
    .some((part) => part.includes("..") || UNSAFE_KEYS.has(part));

/** Where an item keeps the owner's data, relative to the workspace, or "" when it has none. */
function dataPath(id) {
  const [tree, segment, slug] = String(id || "").split("/");
  if (!isPackId(id)) return "";
  // Two plugins of one name in different places never share a folder: one would read, or remove, what the other saved. One
  // that ships keeps the folder it had when it lay in plugins/installed; plugins.cjs dataDirFor steps aside for an own one.
  if (tree === "plugins")
    return path.join(
      "plugins",
      "data",
      ["installed", "core"].includes(segment) ? slug : `${segment}__${slug}`,
    );
  // The file module-data.cjs keeps the records in.
  if (tree === "modules")
    return path.join("data", "modules", `${String(id).split("/").slice(1).join("-")}.json`);
  return "";
}

/* -------------------------------------------------------------- manifest */

/** Names discovery looks for in an item folder, in its order. A skill may be a plain SKILL.md folder. */
const manifestNames = (tree) => [
  ...(TREES[tree]?.names || []),
  ...(tree === "skills" ? ["SKILL.md"] : []),
];

function parseManifest(raw, name, dir) {
  if (!isSkillText(name)) {
    const value = JSON.parse(String(raw).replace(/^\uFEFF/, ""));
    return isPlain(value) ? value : null;
  }
  const said = skillStandard.parseSkillMd(raw, { fallbackName: path.basename(dir) });
  if (!said.name) return null;
  return {
    id: said.name,
    name: said.name,
    summary: said.description,
    description: said.description,
    kind: "instructions",
    category: "custom",
    permissions: [],
    ...(said.license ? { license: said.license } : {}),
    ...(said.compatibility ? { compatibility: said.compatibility } : {}),
    ...(Object.keys(said.metadata).length ? { metadata: said.metadata } : {}),
    ...(said.allowedTools.length ? { allowedTools: said.allowedTools } : {}),
  };
}

/** The manifest of an item folder (or of a flat manifest file): `{ file, name, manifest, raw }`, nulls without one. */
function manifestIn(target, tree) {
  const none = { file: null, name: "", manifest: null, raw: "" };
  try {
    if (fs.statSync(target).isFile()) {
      const raw = fs.readFileSync(target, "utf8");
      return { file: target, name: "", manifest: parseManifest(raw, target, target), raw };
    }
  } catch {
    return none;
  }
  for (const name of manifestNames(tree)) {
    const file = path.join(target, name);
    try {
      const raw = fs.readFileSync(file, "utf8");
      const manifest = parseManifest(raw, name, target);
      if (manifest) return { file, name, manifest, raw };
    } catch {
      /* not there, or not readable: the next name */
    }
  }
  return none;
}

/**
 * Where a pack's code is, as a plain relative path inside the pack, or "". The value comes from a manifest anyone can
 * write: an absolute path, a drive, a `..`, a network path or a name Windows cannot hold is no entry.
 */
const safeEntry = (value) => {
  const text = String(value ?? "").trim();
  if (!text || /[\0#?*<>|"]/.test(text)) return "";
  return toolPack.packRelative(text);
};

/** Why an entry is refused, or "" when it is fine (a missing one is fine: the usual names are used). */
function entryProblem(value) {
  if (value == null || String(value).trim() === "") return "";
  return safeEntry(value)
    ? ""
    : `Its entry "${String(value).slice(0, 120)}" is not a plain path inside the pack, so nothing was written.`;
}

/** The script that runs, among the files of a pack: the one the manifest names, else the first usual name. */
function entryOf(tree, manifest, names) {
  const kind = KINDS[tree];
  if (!kind) return "";
  return (
    [safeEntry(manifest?.entry), ...kind.entries]
      .filter(Boolean)
      .find((name) => names.has(name) && /\.(?:[cm]?js|pyw?)$/i.test(name)) || ""
  );
}

/** What belongs to FRIDAY or to the way a pack travelled, never to the manifest it says about itself. */
const NOT_CARRIED = new Set([
  "tree",
  "type",
  "slug",
  "segment",
  "code",
  "files",
  "filename",
  "file",
  "manifest",
  "manifestName",
  "manifestFile",
  "healed",
  "healedReason",
  "draft",
  "enabled",
  "verification",
  "provenance",
  "releaseSha256",
  "installedAt",
  "updatedAt",
  "createdAt",
  "runs",
  "failures",
  "source",
  "shadowedSwitches",
  "riskDerived",
  "builtin",
  "skillMd",
  "origin",
  "path",
]);
/** Every field a pack says about itself (its nested `manifest` first), as plain JSON, without FRIDAY's own marks. */
function carry(pack) {
  const out = {};
  for (const from of [isPlain(pack?.manifest) ? pack.manifest : {}, pack || {}])
    for (const [key, value] of Object.entries(from)) {
      if (NOT_CARRIED.has(key) || UNSAFE_KEYS.has(key) || value === undefined) continue;
      if (key === "kind" && packShape.canonicalTree(value)) continue;
      let plain;
      try {
        plain = JSON.parse(JSON.stringify(value));
      } catch {
        continue;
      }
      if (plain !== undefined) out[key] = plain;
    }
  // An address the pack gives as its `source` is kept as its home; where it really came from is FRIDAY's to say.
  const said = isPlain(pack?.manifest) ? pack.manifest.source : null;
  const home = [pack?.source, said].find((value) => typeof value === "string" && value.trim());
  if (home && !out.repository) out.repository = home.trim();
  return out;
}

const names = (value) => (Array.isArray(value) ? value.map(String) : []);

/**
 * The manifest an install writes for any kind but a tool (capabilities.installTool has its own, stricter shape): every
 * field the pack said, the fields every kind has, and the derived tier. `facts` is `{ segment, slug, provenance, entry,
 * risk, permissions, draft, steps, now }`.
 */
function buildManifest(tree, pack, facts) {
  const { segment, slug, provenance, entry, risk, permissions, draft, steps, now } = facts;
  const base = carry(pack);
  const name = String(base.name || slug);
  const description = String(base.description || base.summary || "").trim();
  const usual = KINDS[tree].entries[0];
  const manifest = {
    ...base,
    name,
    version:
      tree === "skills" && typeof base.version === "number"
        ? base.version
        : String(base.version || "1.0.0"),
    description,
    category: String(base.category || segment),
    permissions,
    risk,
    author: String(base.author || "friday-marketplace"),
    provenance,
    enabled: false,
    verification: { status: "pending", at: now },
    installedAt: now,
    ...(draft ? { draft: true } : {}),
  };
  delete manifest.id;
  delete manifest.entry;
  if (tree === "agents") manifest.id = `${tree}/${segment}/${slug}`;
  else if (tree !== "modules") manifest.id = slug;
  if (tree === "skills") {
    manifest.summary = String(base.summary || base.description || "").trim();
    manifest.capabilities = names(base.capabilities || base.permissions);
    manifest.inputs = Array.isArray(base.inputs) ? base.inputs : [];
    if (entry && entry !== usual) manifest.entry = entry;
  } else if (tree === "workflows") {
    delete manifest.nodes;
    delete manifest.trigger;
    const said = workflowModel.packSchedule(base);
    if (said || !Array.isArray(base.triggers)) manifest.schedule = said || "on demand";
    else delete manifest.schedule;
    manifest.steps = steps;
    manifest.inputs = Array.isArray(base.inputs) ? base.inputs : [];
  } else manifest.entry = entry || null;
  if (tree === "agents") {
    if (!entry) delete manifest.entry;
    manifest.role = String(base.role || slug);
    manifest.tags = names(base.tags);
  }
  if (tree === "plugins") manifest.hooks = Array.isArray(base.hooks) ? base.hooks : [];
  if (tree === "modules" && isPlain(base.ui))
    manifest.ui = {
      ...base.ui,
      page: String(base.ui.page || ""),
      icon: String(base.ui.icon || ""),
    };
  if (Array.isArray(base.keywords)) manifest.keywords = names(base.keywords).slice(0, 24);
  return manifest;
}

/* ------------------------------------------------------------------ risk */

/**
 * The tier the code of a pack calls for, over every file. A plugin's `ctx.fs` writes only in its own data folder, so it is
 * not read as changing the owner's files (its run may write there and nowhere else).
 */
function deriveRisk(tree, files, manifest) {
  // A method in the open form is text: each script beside it is weighed, and asked about, when it is run by itself.
  if (tree === "skills" && manifest?.kind === "instructions") return "safe";
  const list =
    tree === "plugins"
      ? files.map((file) =>
          /\.[cm]?js$/i.test(file.path)
            ? {
                path: file.path,
                data: file.data
                  .toString("utf8")
                  .replace(/\bctx\s*\.\s*(?:fs|config)\s*\.\s*\w+/g, "ctx.own"),
              }
            : file,
        )
      : files;
  return toolPack.derivePackRisk(list, [
    ...names(manifest?.permissions),
    ...(tree === "skills" ? names(manifest?.capabilities) : []),
  ]);
}

/* ------------------------------------------------------ a folder as packs */

/** Is this file one the walk may read: not a link, and really there. */
const plainFile = (dir, rel) => {
  const parts = rel.split("/");
  for (let n = 1; n <= parts.length; n += 1) {
    const stat = fs.lstatSync(path.join(dir, ...parts.slice(0, n)), { throwIfNoEntry: false });
    if (!stat || stat.isSymbolicLink()) return false;
    if (n === parts.length) return stat.isFile();
  }
  return false;
};

/** The code of a pack folder: `{ entry, code }`, both "" when there is none. */
function codeIn(tree, folder, data) {
  const declared = safeEntry(data?.entry);
  for (const name of [declared, ...KINDS[tree].entries].filter(Boolean))
    if (/\.(?:[cm]?js|pyw?)$/i.test(name) && plainFile(folder, name))
      return {
        entry: name,
        code: toolPack.readText(path.join(folder, ...name.split("/")), toolPack.MAX_FILE_BYTES),
      };
  return { entry: "", code: "" };
}

/**
 * Every pack of one kind in a folder (or extracted zip), whole: `{ packs, otherKinds, skipped, problem? }`. A pack keeps
 * all its fields and files (binary ones in base64); what cannot come along is named in `skipped`. `otherKinds` are the
 * kinds this page does not take. `sourceName` names a pack at the top that has no name of its own.
 */
function collectPacks(tree, dir, { sourceName = "", looksLike = () => false } = {}) {
  const kind = KINDS[tree];
  const packs = [];
  const otherKinds = new Set();
  const skipped = [];
  const seen = new Set();
  let problem = "";
  if (!dir || !fs.existsSync(dir)) return { packs, otherKinds: [], skipped };
  const files = toolPack.walkFiles(dir, dir, [], toolPack.ignoredFor(tree));
  const ownNames = new Set(TREES[tree].names);
  const folderName = (folder) =>
    path.resolve(folder) === path.resolve(dir) && sourceName ? sourceName : path.basename(folder);
  const labelOf = (folder) => path.relative(dir, folder).replace(/\\/g, "/");
  const taken = [];
  const inside = (folder) =>
    taken.some((base) => {
      const rel = path.relative(base, folder);
      return !rel || (!rel.startsWith("..") && !path.isAbsolute(rel));
    });
  const add = (
    folder,
    data,
    { entry = "", code = "", whole = true, manifestName, fallback = "" },
  ) => {
    const slug = toolPack.slugify(
      data.id || data.slug || data.name || fallback || folderName(folder),
      kind.noun,
    );
    if (!slug || seen.has(slug)) return;
    seen.add(slug);
    if (whole) taken.push(folder);
    packs.push({
      ...data,
      // The usual name of a skill's code is never written down: an entry would read as another kind.
      ...(entry && !data.code && !(tree === "skills" && entry === kind.entries[0])
        ? { entry }
        : {}),
      ...(data.code || code ? { code: data.code || code } : {}),
      files: whole
        ? toolPack.extraFiles(folder, [...ownNames, ...(entry ? [entry] : [])], {
            skipped,
            label: labelOf(folder),
            tree,
          })
        : Array.isArray(data.files)
          ? data.files
          : [],
      tree: data.tree || tree,
      ...(manifestName ? { manifestName } : {}),
      id: slug,
      name: data.name || (/[^\x00-\x7f]/.test(folderName(folder)) ? folderName(folder) : slug),
    });
  };
  const shapeOf = (data, name, code) =>
    packShape.detectPackShape({ ...data, filename: name, code: data.code || code });

  for (const file of files) {
    const name = file.name.toLowerCase();
    const other = toolPack.KIND_FILES[name];
    if (other && other !== tree) otherKinds.add(other);
    if (name === "manifest.json") {
      const data = toolPack.readJson(file.full) || {};
      const said =
        packShape.declaredTree(data) ||
        shapeOf(data, file.name, codeIn(tree, path.dirname(file.full), data).code).tree;
      if (said && said !== tree) otherKinds.add(said);
    }
  }
  const order = [...TREES[tree].names].reverse();
  for (const wanted of order)
    for (const file of files) {
      if (file.name.toLowerCase() !== wanted) continue;
      const folder = path.dirname(file.full);
      if (inside(folder)) continue;
      const data = toolPack.readJson(file.full);
      if (!isPlain(data)) {
        problem ||= `${file.rel} is not valid JSON, so FRIDAY cannot read what it is. Correct it and import again.`;
        skipped.push({ file: file.rel, reason: "it is not valid JSON" });
        continue;
      }
      const { entry, code } = codeIn(tree, folder, data);
      const generic = wanted === "manifest.json";
      const shape = shapeOf(data, file.name, tree === "workflows" ? "" : code);
      if (shape.tree && shape.tree !== tree) {
        otherKinds.add(shape.tree);
        continue;
      }
      if (generic && !looksLike({ ...data, filename: file.name, code: data.code || code }))
        continue;
      add(folder, data, { entry, code, manifestName: generic ? undefined : kind.noun });
    }
  if (tree === "skills") {
    // The open standard: a folder whose SKILL.md says what it is. Then a folder that holds only the code.
    for (const file of files) {
      if (!isSkillText(file.name)) continue;
      const folder = path.dirname(file.full);
      if (inside(folder)) continue;
      const text = toolPack.readText(file.full);
      const said = skillStandard.parseSkillMd(text, { fallbackName: folderName(folder) });
      if (!said.name || !said.description) {
        problem ||= `${file.rel}: ${said.errors[0] || "it does not say what it is"}`;
        skipped.push({ file: file.rel, reason: said.errors[0] || "it does not say what it is" });
        continue;
      }
      const data = parseManifest(text, file.name, folder);
      add(folder, { ...data, kind: "instructions", skillMd: text }, { manifestName: "skill" });
    }
    for (const file of files) {
      if (!/^skill\.[mc]?js$/i.test(file.name)) continue;
      const folder = path.dirname(file.full);
      if (inside(folder)) continue;
      add(
        folder,
        { category: "custom" },
        { entry: file.name, code: toolPack.readText(file.full, toolPack.MAX_FILE_BYTES) },
      );
    }
  }
  for (const file of files) {
    const name = file.name.toLowerCase();
    if (!name.endsWith(".json") || toolPack.MANIFEST_NAMES.has(name) || NOT_A_PACK.has(name))
      continue;
    const folder = path.dirname(file.full);
    if (inside(folder)) continue;
    const data = toolPack.readJson(file.full);
    if (!isPlain(data)) continue;
    const { entry, code } =
      tree === "workflows" ? { entry: "", code: "" } : codeIn(tree, folder, data);
    const shape = shapeOf(data, file.name, code);
    if (shape.tree && shape.tree !== tree) {
      otherKinds.add(shape.tree);
      continue;
    }
    if (!looksLike({ ...data, filename: file.name, code: data.code || code })) continue;
    add(folder, data, { entry, code, whole: false, fallback: file.name.replace(/\.json$/i, "") });
  }
  return { packs, otherKinds: [...otherKinds], skipped, ...(problem ? { problem } : {}) };
}

const NOT_A_PACK = new Set([
  "package.json",
  "package-lock.json",
  "npm-shrinkwrap.json",
  "tsconfig.json",
  "jsconfig.json",
  "friday-version.json",
  "capabilities.json",
  "components.json",
]);

/**
 * The page's own gate over a list of packs: heals the ones of this kind (`heal(pack)`), counts the rest, and says what was
 * found instead when nothing fits. `needs` is the sentence about what the page takes.
 */
function preparePacks(tree, payload, { heal, looksLike, needs, otherKinds = [], otherHint = "" }) {
  const list = Array.isArray(payload)
    ? payload
    : Array.isArray(payload?.packs)
      ? payload.packs
      : [payload];
  const others = new Set(otherKinds);
  const packs = [];
  const refused = [];
  let skipped = 0;
  for (const item of list.filter((entry) => entry && typeof entry === "object")) {
    const mismatch = packShape.crossSectionMismatch(item, tree);
    const said =
      mismatch?.tree ||
      (looksLike(item)
        ? null
        : packShape.declaredTree(item) || packShape.detectPackShape(item).tree || "");
    if (said !== null) {
      skipped += 1;
      if (said) others.add(said);
      continue;
    }
    const healed = heal(item);
    if (healed.ok) packs.push(healed.pack);
    else {
      skipped += 1;
      if (healed.refused) refused.push(healed.error);
    }
  }
  if (packs.length)
    return {
      ok: true,
      packs,
      skipped,
      healed: packs.filter((pack) => pack.healed).length,
      ...(refused.length ? { refused } : {}),
    };
  if (refused.length) return { ok: false, error: refused[0], skipped };
  const mismatch = packShape.kindListMismatch(others, tree);
  if (mismatch) return { ok: false, error: packShape.refuseError(tree, mismatch), skipped };
  const named = [...others].filter((kind) => kind !== tree);
  const page = packShape.PAGE[tree];
  const what = named.length ? named.join(", ") : otherHint || `non-${KINDS[tree].noun} files`;
  return {
    ok: false,
    error: `${page} page only accepts ${KINDS[tree].noun} packs (${needs}). ${what} belong on their own pages.`,
    skipped,
  };
}

/* ------------------------------------------------------------- templates */

const TEMPLATES = {
  skills: () => [
    {
      path: "skill.json",
      json: {
        id: "sample-skill",
        name: "Sample skill",
        version: "1.0.0",
        summary: "Counts the words of a text",
        description: "A small skill to copy and change: it counts the words of a text.",
        category: "custom",
        risk: "safe",
        permissions: [],
        inputs: ["text"],
        triggers: ["count my words"],
        phrases: ["count the words of this text", "is text ke shabd gino", "इस टेक्स्ट के शब्द गिनो"],
        selfTest: { input: { text: "one two three" } },
      },
    },
    {
      path: "skill.mjs",
      text: `// run(input) gets what the owner said or filled in and answers plain data.
export async function run(input = {}) {
  const text = String(input.text || input.prompt || "");
  if (!text.trim()) return { ok: false, needsInput: ["text"], error: "Which text shall I count?" };
  return { ok: true, words: text.trim().split(/\\s+/).length };
}
`,
    },
  ],
  plugins: () => [
    {
      path: "plugin.json",
      json: {
        id: "sample-plugin",
        name: "Sample plugin",
        version: "1.0.0",
        description: "A small plugin to copy and change: it remembers when the last turn ended.",
        category: "custom",
        permissions: [],
        hooks: ["on-turn-complete"],
        entry: "index.cjs",
        commands: ["last-turn"],
        selfTest: { export: "selfTest", input: {} },
      },
    },
    {
      path: "index.cjs",
      text: `// register(ctx) adds commands; a function named like a hook is called when that happens.
// ctx.fs writes only in this plugin's own data folder.
module.exports = {
  register(ctx) {
    ctx.ipc.register("last-turn", () => {
      try {
        return { ok: true, ...JSON.parse(ctx.fs.readFile("last-turn.json")) };
      } catch {
        return { ok: true, at: null, note: "No turn has ended yet." };
      }
    });
  },
  "on-turn-complete": async (payload, ctx) => {
    ctx.fs.writeFile("last-turn.json", JSON.stringify({ at: Date.now() }));
    return { ok: true };
  },
  selfTest: () => ({ ok: true }),
};
`,
    },
  ],
  agents: () => [
    {
      path: "manifest.json",
      json: {
        name: "Sample agent",
        version: "1.0.0",
        description:
          "A small agent to copy and change: it plans, then reports, and changes nothing.",
        category: "custom",
        role: "sample",
        entry: "index.cjs",
        permissions: [],
        risk: "safe",
        inputs: ["names"],
        approvalPrompt: "FRIDAY wants to run the sample agent. Allow this?",
        selfTest: { input: { names: ["b", "a"] } },
      },
    },
    {
      path: "index.cjs",
      text: `// plan(input) only looks and says what would happen. run(input) does it when input.dryRun is false.
async function plan(input = {}) {
  const names = Array.isArray(input.names) ? input.names.map(String) : [];
  return { ok: true, steps: names.sort().map((name) => "Greet " + name) };
}
async function run(input = {}) {
  const { steps } = await plan(input);
  return { ok: true, dryRun: input.dryRun !== false, done: input.dryRun === false ? steps : [], steps };
}
module.exports = { plan, run };
`,
    },
  ],
  modules: () => [
    {
      path: "manifest.json",
      json: {
        schema: 2,
        name: "sample-module",
        title: "Sample module",
        version: "1.0.0",
        summary: "Counts the lines and words of a text",
        description:
          "A small module to copy and change: give it a text and it shows a short report.",
        category: "custom",
        entry: "main.py",
        permissions: [],
        actions: {
          run: {
            title: "Show report",
            summary: "Count the lines and words",
            risk: "safe",
            params: {
              type: "object",
              additionalProperties: false,
              required: ["text"],
              properties: {
                text: { type: "string", format: "multiline", description: "The text" },
              },
            },
            example: { text: "one two\nthree" },
          },
        },
        views: [
          {
            id: "sum",
            type: "tiles",
            title: "Summary",
            action: "run",
            tiles: [
              { label: "Lines", value: "lines" },
              { label: "Words", value: "words" },
            ],
          },
        ],
        selfTest: { export: "self_test", input: {} },
      },
    },
    {
      path: "main.py",
      text: `"""One function per action of manifest.json. Every action answers a dict; the views show it."""


async def run(tools, text=""):
    lines = [line for line in str(text).splitlines() if line.strip()]
    return {"ok": True, "lines": len(lines), "words": sum(len(line.split()) for line in lines)}


def self_test(payload=None):
    return {"ok": True}
`,
    },
  ],
  workflows: () => [
    {
      path: "workflow.json",
      json: {
        id: "sample-workflow",
        name: "Sample workflow",
        version: "1.0.0",
        description:
          "A small workflow to copy and change: it counts the words of a text, then keeps a note.",
        category: "custom",
        schedule: "on demand",
        permissions: [],
        inputs: [],
        steps: [
          {
            id: "count",
            label: "Count the words",
            kind: "tool",
            ref: "tools/text/text-toolkit",
            action: "count",
            args: { text: "one two three" },
            risk: "safe",
          },
          { id: "note", label: "Say that it is done", kind: "note", ref: "done", risk: "safe" },
        ],
      },
    },
  ],
};

const TEMPLATE_HELP = {
  skills: "skill.json says what it is and how to ask for it; skill.mjs holds run(input).",
  plugins: "plugin.json names the hooks and commands; index.cjs holds them.",
  agents: "manifest.json says what it is; index.cjs holds plan(input) and run(input).",
  modules:
    "manifest.json holds the actions, their fields and the report; main.py holds one function per action.",
  workflows: "workflow.json holds the steps: a tool action, an agent, a skill, a module or a note.",
};

/** The files of a working sample of any kind: `[{ path, content }]`. Only a tool comes in two languages. */
function templateFiles(tree, language = "js") {
  if (tree === "tools") return toolPack.sampleFiles(language);
  const kind = KINDS[tree];
  const files = TEMPLATES[tree]().map(({ path: name, json, text }) => ({
    path: name,
    content: json ? `${JSON.stringify(json, null, 2)}\n` : text,
  }));
  return [
    ...files,
    {
      path: "README.md",
      content: `# Sample ${kind.noun}\n\n${TEMPLATE_HELP[tree]}\n\nChange it, then import this folder (or a zip of it) on the ${packShape.PAGE[tree]} page. FRIDAY tests it first; what only reads turns on when the test passes, and what writes or runs programs waits for you.\n`,
    },
  ];
}

/** How a kind is read and healed from outside: `{ collect(dir, options), prepare(packs, extra) }` of its *-pack.cjs. */
function readersOf(tree) {
  const from = {
    tools: () => {
      const pack = toolPack;
      return [pack.collectToolPacksFromDir, pack.prepareToolsOnly];
    },
    skills: () => {
      const pack = require("./skill-pack.cjs");
      return [pack.collectSkillPacksFromDir, pack.prepareSkillsOnly];
    },
    plugins: () => {
      const pack = require("./plugin-pack.cjs");
      return [pack.collectPluginPacksFromDir, pack.preparePluginsOnly];
    },
    agents: () => {
      const pack = require("./agent-pack.cjs");
      return [pack.collectAgentPacksFromDir, pack.prepareAgentsOnly];
    },
    modules: () => {
      const pack = require("./module-pack.cjs");
      return [pack.collectModulePacksFromDir, pack.prepareModulesOnly];
    },
    workflows: () => {
      const pack = require("./workflow-pack.cjs");
      return [pack.collectWorkflowPacksFromDir, pack.prepareWorkflowsOnly];
    },
  }[tree];
  if (!from) return null;
  const [collect, prepare] = from();
  return { collect, prepare };
}

/** The runtime's own check of a kind (`checkPack`), or null while it has none. */
function checkerOf(tree) {
  const file = KINDS[tree]?.runtime;
  if (!file || !fs.existsSync(path.join(__dirname, file))) return null;
  const runtime = require(file);
  return typeof runtime.checkPack === "function" ? runtime.checkPack : null;
}

module.exports = {
  KINDS,
  RESERVED_FILES: toolPack.MANIFEST_NAMES,
  treeOf,
  kindOf,
  isPackId,
  dataPath,
  manifestNames,
  manifestIn,
  isSkillText,
  safeEntry,
  entryProblem,
  entryOf,
  carry,
  buildManifest,
  deriveRisk,
  collectPacks,
  preparePacks,
  templateFiles,
  readersOf,
  checkerOf,
  tierOf,
};
