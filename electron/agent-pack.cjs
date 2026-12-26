// FRIDAY · agent-pack healer and agents-only collector.
//
// The Agents page accepts only agent-shaped content (manifest.json with
// agents/goal/persona/role, agent.json, or JSON with tree/kind "agents").
// Incomplete packs are healed into the same agents-tree shape installPack()
// already writes. Non-agent trees (skills, tools, plugins, modules,
// workflows, models) are refused here so they stay on their own pages. This
// module does not write the workspace — installPack() in capabilities.cjs
// remains the single writer. Git clone reuses skill-pack.stageGitClone.
const kinds = require("./capability-kinds.cjs");
const packShape = require("./pack-shape.cjs");
const toolPack = require("./tool-pack.cjs");

const { declaredTree } = packShape;
const AGENT_SEGMENTS = new Set(["system", "core", "custom", "installed"]);

function nestedManifest(pack) {
  const extra = pack && pack.manifest && typeof pack.manifest === "object" ? pack.manifest : {};
  return extra;
}

function looksLikeAgent(pack) {
  if (!pack || typeof pack !== "object" || Array.isArray(pack)) return false;
  if (packShape.crossSectionMismatch(pack, "agents")) return false;
  const tree = declaredTree(pack);
  if (tree && tree !== "agents") return false;
  if (tree === "agents") return true;
  const manifestName = String(pack.manifestName || "").toLowerCase();
  if (manifestName === "agent" || manifestName === "agents") return true;
  if (manifestName === "skill" || manifestName === "tool" || manifestName === "plugin")
    return false;
  if (packShape.detectPackShape(pack).tree === "agents") return true;
  const extra = nestedManifest(pack);
  if (Array.isArray(pack.agents) || Array.isArray(extra.agents)) return true;
  if (pack.goal || extra.goal) return true;
  if (pack.persona || extra.persona) return true;
  if (pack.role || extra.role) return true;
  return false;
}

function pickSegment(pack) {
  const raw = String(pack.segment || pack.category || "")
    .trim()
    .toLowerCase();
  return AGENT_SEGMENTS.has(raw) ? raw : "installed";
}

/**
 * Fills the agents-tree fields and keeps everything the pack brought: its code and entry, goal, persona, tools, inputs,
 * workflows and approval question. An agent with nothing to run (no code, and no goal with something to reach it with)
 * is a draft. Never enables the pack.
 */
function healAgentPack(pack) {
  if (!looksLikeAgent(pack)) {
    const tree = declaredTree(pack);
    const label = tree && tree !== "agents" ? tree : "this file";
    return {
      ok: false,
      error: `Agents page only accepts agent packs. ${label} belongs on its own page.`,
    };
  }
  const extra = nestedManifest(pack);
  const slug = toolPack.slugify(pack.id || pack.slug || pack.name, "agent");
  if (!slug) return { ok: false, error: "The pack needs an id." };
  const entry = pack.entry || extra.entry;
  const bad = kinds.entryProblem(entry);
  if (bad) return { ok: false, refused: "entry", error: bad };
  const kept = kinds.carry(pack);
  const code = String(pack.code || extra.code || "");
  const role = String(kept.role || slug).trim() || slug;
  const skills = Array.isArray(kept.skills) ? kept.skills.map(String) : [];
  const files = Array.isArray(pack.files) ? pack.files : [];
  const described = String(pack.description || pack.summary || extra.description || "").trim();
  const healed = {
    ...kept,
    tree: "agents",
    segment: pickSegment(pack),
    slug,
    id: slug,
    name: String(kept.name || slug),
    description: described || String(kept.name || slug),
    category: String(kept.category || "agent"),
    permissions: Array.isArray(kept.permissions) ? kept.permissions.map(String) : [],
    risk: ["safe", "write", "exec"].includes(kept.risk) ? kept.risk : "safe",
    author: String(kept.author || "imported"),
    enabled: false,
    role,
    ...(skills.length ? { skills } : {}),
    tags: Array.isArray(kept.tags) ? kept.tags.map(String) : [],
    ...(code.trim() ? { code } : {}),
    ...(entry ? { entry: kinds.safeEntry(entry) } : {}),
    ...(!code.trim() && !entry && !kinds.KINDS.agents.hasWork(kept) ? { draft: true } : {}),
    files,
    healed: Boolean(!kept.role || !described || !pack.tree),
  };
  if (!skills.length) delete healed.skills;
  return { ok: true, pack: healed };
}

function prepareAgentsOnly(payload, extra = {}) {
  return kinds.preparePacks("agents", payload, {
    heal: healAgentPack,
    looksLike: looksLikeAgent,
    needs: 'manifest.json with code, goal, persona or role, or JSON with tree "agents"',
    otherKinds: extra.nonAgentKinds || extra.otherKinds,
    otherHint: extra.otherHint,
  });
}

/** Walk a folder (or extracted zip) and return agent packs plus other kinds seen. */
function collectAgentPacksFromDir(dir, options = {}) {
  const { otherKinds, ...found } = kinds.collectPacks("agents", dir, {
    ...options,
    looksLike: looksLikeAgent,
  });
  return { ...found, nonAgentKinds: otherKinds };
}

module.exports = {
  looksLikeAgent,
  healAgentPack,
  prepareAgentsOnly,
  collectAgentPacksFromDir,
};
