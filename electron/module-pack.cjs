// FRIDAY · module-pack healer and modules-only collector.
//
// The Modules page accepts only module-shaped content (manifest.json with
// entry + permissions, optional ui, no plan()/run() and no tool-style
// risk+approvalPrompt pair, or module.json). Incomplete packs are healed
// into the same modules-tree shape installPack() already writes. Non-module
// trees (skills, tools, agents, plugins, workflows, models) are refused here
// so they stay on their own pages. This module does not write the workspace
// — installPack() in capabilities.cjs remains the single writer. Git clone
// reuses skill-pack.stageGitClone.
const kinds = require("./capability-kinds.cjs");
const packShape = require("./pack-shape.cjs");
const toolPack = require("./tool-pack.cjs");

const { declaredTree } = packShape;
const MODULE_SEGMENTS = new Set([
  "ai",
  "system",
  "automation",
  "communication",
  "developer",
  "ui",
  "custom",
  "installed",
]);

const DEFAULT_MODULE_CODE = `"""FRIDAY module (healed import). Dry-run inspect of a folder via fs.read."""
MANIFEST = None


def register(manifest):
    global MANIFEST
    MANIFEST = manifest


async def run(tools, folder="."):
    listing = await tools.execute("fs.read", {"path": folder})
    if not listing.get("ok"):
        return listing
    return {"ok": True, "dryRun": True, "folder": folder, "entries": listing.get("entries", [])}


def self_test(payload=None):
    return {"ok": True, "loaded": True, "name": (MANIFEST or {}).get("name")}
`;

function nestedManifest(pack) {
  const extra = pack && pack.manifest && typeof pack.manifest === "object" ? pack.manifest : {};
  return extra;
}

function looksLikeModule(pack) {
  if (!pack || typeof pack !== "object" || Array.isArray(pack)) return false;
  if (packShape.crossSectionMismatch(pack, "modules")) return false;
  const tree = declaredTree(pack);
  if (tree && tree !== "modules") return false;
  if (tree === "modules") return true;
  const manifestName = String(pack.manifestName || "").toLowerCase();
  if (manifestName === "module" || manifestName === "modules") return true;
  if (manifestName === "skill" || manifestName === "tool" || manifestName === "agent") return false;
  if (packShape.detectPackShape(pack).tree === "modules") return true;
  return Boolean(packShape.isModuleish(pack));
}

function pickSegment(pack) {
  const raw = String(pack.segment || pack.category || "")
    .trim()
    .toLowerCase();
  return MODULE_SEGMENTS.has(raw) ? raw : "custom";
}

/** The entry a module says it has, or the usual name for the code it brings. Never a path outside the pack. */
function pickEntry(pack) {
  const extra = nestedManifest(pack);
  const said = kinds.safeEntry(pack.entry || extra.entry);
  if (said) return said;
  const code = String(pack.code || extra.code || "");
  if (toolPack.isModuleCode(code)) return "index.mjs";
  if (code.includes("module.exports") || /exports\.\w+\s*=/.test(code)) return "index.cjs";
  return "main.py";
}

/**
 * Fills the modules-tree fields and keeps everything the pack brought (actions, params, data, views, inputs, risk). A
 * module without code gets a starting point to change and is a draft. Never enables the pack.
 */
function healModulePack(pack) {
  if (!looksLikeModule(pack)) {
    const tree = declaredTree(pack);
    const label = tree && tree !== "modules" ? tree : "this file";
    return {
      ok: false,
      error: `Modules page only accepts module packs. ${label} belongs on its own page.`,
    };
  }
  const extra = nestedManifest(pack);
  const slug = toolPack.slugify(pack.id || pack.slug || pack.name, "module");
  if (!slug) return { ok: false, error: "The pack needs an id." };
  const bad = kinds.entryProblem(pack.entry || extra.entry);
  if (bad) return { ok: false, refused: "entry", error: bad };
  const kept = kinds.carry(pack);
  const segment = pickSegment(pack);
  const code = String(pack.code || extra.code || "");
  const files = Array.isArray(pack.files) ? pack.files : [];
  const entry = pickEntry(pack);
  // Files but not the one it names: nothing is invented, the install says which one is missing.
  const missingCode = !code.trim();
  const draft =
    missingCode && !files.some((file) => /\.(?:[cm]?js|pyw?)$/i.test(String(file?.path)));
  const described = String(pack.description || pack.summary || extra.description || "").trim();
  const healed = {
    ...kept,
    tree: "modules",
    segment,
    slug,
    id: slug,
    name: String(kept.name || slug),
    description: described || String(kept.name || slug),
    category: String(kept.category || segment),
    permissions: Array.isArray(kept.permissions) ? kept.permissions.map(String) : [],
    entry: draft ? "main.py" : entry,
    author: String(kept.author || "imported"),
    enabled: false,
    ...(draft
      ? { code: DEFAULT_MODULE_CODE, draft: true }
      : missingCode
        ? {}
        : { code, ...(code.trim() === DEFAULT_MODULE_CODE.trim() ? { draft: true } : {}) }),
    files,
    healed: Boolean(!described || missingCode || !pack.tree || !pack.entry),
  };
  return { ok: true, pack: healed };
}

function prepareModulesOnly(payload, extra = {}) {
  return kinds.preparePacks("modules", payload, {
    heal: healModulePack,
    looksLike: looksLikeModule,
    needs: 'manifest.json with entry and permissions, optional ui, or JSON with tree "modules"',
    otherKinds: extra.nonModuleKinds || extra.otherKinds,
    otherHint: extra.otherHint,
  });
}

/** Walk a folder (or extracted zip) and return module packs plus other kinds seen. */
function collectModulePacksFromDir(dir, options = {}) {
  const { otherKinds, ...found } = kinds.collectPacks("modules", dir, {
    ...options,
    looksLike: looksLikeModule,
  });
  return { ...found, nonModuleKinds: otherKinds };
}

module.exports = {
  looksLikeModule,
  healModulePack,
  prepareModulesOnly,
  collectModulePacksFromDir,
  DEFAULT_MODULE_CODE,
};
