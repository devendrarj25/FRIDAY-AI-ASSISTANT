// FRIDAY · workflow-pack healer and workflows-only collector.
//
// The Workflows page accepts only workflow-shaped content (workflow.json, or
// a manifest with steps/nodes/schedule). Incomplete packs are healed into the
// same workflows-tree shape installPack() already writes. Non-workflow trees
// (skills, tools, agents, modules, plugins, models) are refused here so they
// stay on their own pages. This module does not write the workspace —
// installPack() in capabilities.cjs remains the single writer. Git clone
// reuses skill-pack.stageGitClone.
const kinds = require("./capability-kinds.cjs");
const packShape = require("./pack-shape.cjs");
const toolPack = require("./tool-pack.cjs");
const workflowModel = require("./workflow-model.cjs");

const { declaredTree } = packShape;
const WORKFLOW_SEGMENTS = new Set(["active", "saved", "templates", "schedules", "history"]);
const STEP_KINDS = new Set(workflowModel.STEP_KINDS);
const RISKS = new Set(["safe", "write", "exec"]);

const DEFAULT_STEPS = [
  {
    id: "inspect",
    label: "Inspect local filenames",
    kind: "note",
    ref: "inspect",
    risk: "safe",
  },
  {
    id: "summarise",
    label: "Summarise findings locally",
    kind: "note",
    ref: "summarise",
    risk: "safe",
  },
  {
    id: "record",
    label: "Keep the plan in a local note — no publish",
    kind: "note",
    ref: "record",
    risk: "safe",
  },
];

function nestedManifest(pack) {
  const extra = pack && pack.manifest && typeof pack.manifest === "object" ? pack.manifest : {};
  return extra;
}

function looksLikeWorkflow(pack) {
  if (!pack || typeof pack !== "object" || Array.isArray(pack)) return false;
  if (packShape.crossSectionMismatch(pack, "workflows")) return false;
  const tree = declaredTree(pack);
  if (tree && tree !== "workflows") return false;
  if (tree === "workflows") return true;
  const manifestName = String(pack.manifestName || pack.filename || "")
    .toLowerCase()
    .split(/[/\\]/)
    .pop();
  if (manifestName === "workflow.json" || manifestName === "workflow") return true;
  if (
    manifestName === "skill.json" ||
    manifestName === "tool.json" ||
    manifestName === "agent.json" ||
    manifestName === "plugin.json" ||
    manifestName === "module.json"
  )
    return false;
  if (packShape.detectPackShape(pack).tree === "workflows") return true;
  const extra = nestedManifest(pack);
  return (
    Array.isArray(pack.steps) ||
    Array.isArray(pack.nodes) ||
    Boolean(pack.schedule) ||
    Array.isArray(extra.steps) ||
    Array.isArray(extra.nodes) ||
    Boolean(extra.schedule) ||
    Boolean(extra.trigger)
  );
}

function pickSegment(pack) {
  const raw = String(pack.segment || "")
    .trim()
    .toLowerCase();
  return WORKFLOW_SEGMENTS.has(raw) ? raw : "saved";
}

/**
 * The steps of an uploaded workflow, whole: everything workflow-model.cjs reads (action, arguments, conditions, error path,
 * nested steps, undo). A kind nobody knows is a note. No steps gives the outline.
 */
function normalizeSteps(raw) {
  if (!Array.isArray(raw) || !raw.length) return DEFAULT_STEPS.map((step) => ({ ...step }));
  return workflowModel.packSteps({ steps: raw }).map((step, index) => ({
    ...step,
    id: step.id.trim() || `s${index + 1}`,
    label: step.label.trim(),
    kind: STEP_KINDS.has(step.kind) ? step.kind : "note",
    ref: step.ref.trim(),
  }));
}

function pickSteps(pack) {
  const extra = nestedManifest(pack);
  if (Array.isArray(pack.steps) && pack.steps.length) return normalizeSteps(pack.steps);
  if (Array.isArray(extra.steps) && extra.steps.length) return normalizeSteps(extra.steps);
  if (Array.isArray(pack.nodes) && pack.nodes.length) return normalizeSteps(pack.nodes);
  if (Array.isArray(extra.nodes) && extra.nodes.length) return normalizeSteps(extra.nodes);
  return DEFAULT_STEPS.map((step) => ({ ...step }));
}

/**
 * Fills the workflows-tree fields and keeps everything the pack brought (inputs with their fields, outputs, permissions).
 * A workflow without a step gets an outline to change and is a draft. Never enables the pack.
 */
function healWorkflowPack(pack) {
  if (!pack || typeof pack !== "object") return { ok: false, error: "not a pack object" };
  // An n8n export becomes real steps; its description names the nodes that have none here.
  if (Array.isArray(pack.nodes) && !Array.isArray(pack.steps)) {
    const converted = require("./workflow-n8n.cjs").fromN8n(pack);
    if (converted.ok) return healWorkflowPack(converted.pack);
  }
  const extra = nestedManifest(pack);
  const slug = toolPack.slugify(pack.slug || pack.id || pack.name || extra.name, "workflow");
  if (!slug) return { ok: false, error: "The pack needs an id." };
  const kept = kinds.carry(pack);
  const name = String(kept.name || slug).trim() || slug;
  const description = String(kept.description || kept.summary || "").trim();
  const missingSteps = ![pack.steps, extra.steps, pack.nodes, extra.nodes].some(
    (list) => Array.isArray(list) && list.length,
  );
  const healed = {
    ...kept,
    tree: "workflows",
    segment: pickSegment(pack),
    slug,
    id: slug,
    name,
    description: description || `FRIDAY workflow ${name} (healed import).`,
    category: String(kept.category || "saved"),
    version: String(kept.version || "1.0.0"),
    author: String(kept.author || "friday-marketplace"),
    permissions: Array.isArray(kept.permissions) ? kept.permissions.map(String) : [],
    risk: RISKS.has(String(kept.risk || "")) ? String(kept.risk) : "safe",
    ...(workflowModel.packSchedule(pack) || !Array.isArray(kept.triggers)
      ? { schedule: workflowModel.packSchedule(pack) || "on demand" }
      : {}),
    steps: pickSteps(pack),
    inputs: Array.isArray(kept.inputs) ? kept.inputs : [],
    enabled: false,
    ...(missingSteps || pack.draft === true ? { draft: true } : {}),
    files: Array.isArray(pack.files) ? pack.files : [],
    healed: Boolean(!description || missingSteps || !pack.tree),
  };
  delete healed.nodes;
  return { ok: true, pack: healed };
}

function prepareWorkflowsOnly(payload, extra = {}) {
  return kinds.preparePacks("workflows", payload, {
    heal: healWorkflowPack,
    looksLike: looksLikeWorkflow,
    needs: "workflow.json, or a manifest with steps/nodes/schedule",
    otherKinds: extra.nonWorkflowKinds || extra.otherKinds,
    otherHint: extra.otherHint,
  });
}

/** Walk a folder (or extracted zip) and return workflow packs plus other kinds seen. */
function collectWorkflowPacksFromDir(dir, options = {}) {
  const { otherKinds, ...found } = kinds.collectPacks("workflows", dir, {
    ...options,
    looksLike: looksLikeWorkflow,
  });
  return { ...found, nonWorkflowKinds: otherKinds };
}

module.exports = {
  looksLikeWorkflow,
  healWorkflowPack,
  prepareWorkflowsOnly,
  collectWorkflowPacksFromDir,
  normalizeSteps,
  DEFAULT_STEPS,
};
