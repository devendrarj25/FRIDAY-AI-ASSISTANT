// FRIDAY · plugin-pack healer and plugins-only collector.
//
// The Plugins page accepts only plugin-shaped content (plugin.json, or
// manifest.json with a hooks array and CJS entry). Incomplete packs are healed
// into the same plugins-tree shape installPack() already writes. Non-plugin
// trees (skills, tools, agents, modules, workflows, models) are refused here
// so they stay on their own pages. This module does not write the workspace
// — installPack() in capabilities.cjs remains the single writer. Git clone
// reuses skill-pack.stageGitClone.
const kinds = require("./capability-kinds.cjs");
const packShape = require("./pack-shape.cjs");
const toolPack = require("./tool-pack.cjs");

const { declaredTree } = packShape;
const PLUGIN_SEGMENTS = new Set(["installed", "marketplace", "disabled", "sandbox", "updates"]);

const DEFAULT_PLUGIN_CODE = `module.exports = {
  register() {},
  "on-turn-complete": async function (payload, ctx) {
    ctx.fs.writeFile(
      "last-hook.json",
      JSON.stringify({ at: Date.now(), hook: "on-turn-complete", dryRun: true, payload }, null, 2),
    );
    return { ok: true, dryRun: true };
  },
  selfTest() {
    return { ok: true, loaded: true };
  },
};
`;

function nestedManifest(pack) {
  const extra = pack && pack.manifest && typeof pack.manifest === "object" ? pack.manifest : {};
  return extra;
}

function looksLikePlugin(pack) {
  if (!pack || typeof pack !== "object" || Array.isArray(pack)) return false;
  if (packShape.crossSectionMismatch(pack, "plugins")) return false;
  const tree = declaredTree(pack);
  if (tree && tree !== "plugins") return false;
  if (tree === "plugins") return true;
  const manifestName = String(pack.manifestName || pack.filename || "")
    .toLowerCase()
    .split(/[/\\]/)
    .pop();
  if (manifestName === "plugin.json" || manifestName === "plugin") return true;
  if (
    manifestName === "skill.json" ||
    manifestName === "tool.json" ||
    manifestName === "agent.json"
  )
    return false;
  if (packShape.detectPackShape(pack).tree === "plugins") return true;
  return Array.isArray(pack.hooks) || Array.isArray(nestedManifest(pack).hooks);
}

function pickSegment(pack) {
  const raw = String(pack.segment || pack.category || "")
    .trim()
    .toLowerCase();
  return PLUGIN_SEGMENTS.has(raw) ? raw : "installed";
}

/**
 * The hooks of a plugin as it declares them: a name, or `{ hook, when }` with the filter that says when it wakes. Neither
 * form is changed.
 */
function pickHooks(raw) {
  return (Array.isArray(raw) ? raw : []).filter((entry) =>
    typeof entry === "string"
      ? entry.trim()
      : entry && typeof entry === "object" && typeof entry.hook === "string" && entry.hook.trim(),
  );
}

/**
 * Fills the plugins-tree fields and keeps the whole manifest (hook filters, tools, commands, time limits, address). A
 * plugin without any code is a draft; one whose entry is missing from its files is refused at the install, never given
 * code it did not have. Never enables the pack.
 */
function healPluginPack(pack) {
  if (!pack || typeof pack !== "object") return { ok: false, error: "not a pack object" };
  const extra = nestedManifest(pack);
  const slug = toolPack.slugify(pack.slug || pack.id || pack.name || extra.name, "plugin");
  if (!slug) return { ok: false, error: "The pack needs an id." };
  const bad = kinds.entryProblem(pack.entry || extra.entry);
  if (bad) return { ok: false, refused: "entry", error: bad };
  const kept = kinds.carry(pack);
  const name = String(kept.name || slug).trim() || slug;
  const description = String(kept.description || kept.summary || "").trim();
  const code = String(pack.code || extra.code || "");
  const files = Array.isArray(pack.files) ? pack.files : [];
  const missingCode = !code.trim();
  const draft =
    (missingCode && !files.some((file) => /\.[cm]?js$/i.test(String(file?.path)))) ||
    code.trim() === DEFAULT_PLUGIN_CODE.trim();
  const hooks = pickHooks(kept.hooks);
  const listens = hooks.length || kept.tools || kept.commands || kept.hooks || !draft;
  const healed = {
    ...kept,
    tree: "plugins",
    segment: pickSegment(pack),
    slug,
    id: slug,
    name,
    description: description || `FRIDAY plugin ${name} (healed import).`,
    category: String(kept.category || "installed"),
    version: String(kept.version || "1.0.0"),
    author: String(kept.author || "friday-marketplace"),
    permissions: Array.isArray(kept.permissions) ? kept.permissions.map(String) : [],
    hooks: listens ? hooks : ["on-turn-complete"],
    entry:
      kinds.safeEntry(pack.entry || extra.entry) ||
      (toolPack.isModuleCode(code) ? "index.mjs" : "index.cjs"),
    enabled: false,
    ...(missingCode ? (draft ? { code: DEFAULT_PLUGIN_CODE } : {}) : { code }),
    ...(draft ? { draft: true } : {}),
    ...(draft && !kept.selfTest ? { selfTest: { export: "selfTest", input: {} } } : {}),
    files,
    healed: Boolean(!description || missingCode || !pack.tree || !pack.entry),
  };
  return { ok: true, pack: healed };
}

function preparePluginsOnly(payload, extra = {}) {
  return kinds.preparePacks("plugins", payload, {
    heal: healPluginPack,
    looksLike: looksLikePlugin,
    needs: "plugin.json, or a manifest with a hooks array and CJS entry",
    otherKinds: extra.nonPluginKinds || extra.otherKinds,
    otherHint: extra.otherHint,
  });
}

/** Walk a folder (or extracted zip) and return plugin packs plus other kinds seen. */
function collectPluginPacksFromDir(dir, options = {}) {
  const { otherKinds, ...found } = kinds.collectPacks("plugins", dir, {
    ...options,
    looksLike: looksLikePlugin,
  });
  return { ...found, nonPluginKinds: otherKinds };
}

module.exports = {
  looksLikePlugin,
  healPluginPack,
  preparePluginsOnly,
  collectPluginPacksFromDir,
  DEFAULT_PLUGIN_CODE,
};
