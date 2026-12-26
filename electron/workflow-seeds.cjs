/**
 * FRIDAY · the empty workflows, agents and modules an older FRIDAY put in the workspace (main process).
 *
 * Its starter kit wrote six workflows that were switched on from the first start and held nothing but notes. The real
 * ones ship with FRIDAY now. A copy the owner never touched goes to <workspace>/backup/capabilities with its switch
 * removed; one he changed in any way, or gave a real step, stays his. The same goes for its six agents, which were a
 * role and a list of names with nothing that could run. The shipped one that took the place of each knows its old id. Its
 * three modules were a name and a sentence, with a program that was never there.
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const SEEDED = {
  "templates/morning-briefing": ["memory.digest", "web.rss", "system.report"],
  "templates/workspace-cleanup": ["file.organise", "files.find-duplicates"],
  "templates/research-brief": ["web.search", "web.readable", "text.summarise"],
  "templates/inbox-triage": ["text.keywords", "text.summarise"],
  "schedules/disk-guard": ["system.disk-usage", "files.find-duplicates"],
  "schedules/model-warmup": ["models.load"],
};

const SEEDED_AGENTS = {
  "installed/research-agent": ["web.search", "web.read", "text.summarise"],
  "installed/writer-agent": ["docs.markdown-outline", "docs.changelog"],
  "installed/planner-agent": ["time.schedule-plan"],
  "installed/monitor-agent": ["web.rss", "net.latency"],
  "installed/learning-agent": ["text.keywords", "memory.digest"],
  "installed/data-agent": ["csv.parse", "data.stats"],
};

const SEEDED_MODULES = {
  "ai/prompt-library": "Reusable prompt templates with variables and versions.",
  "ai/rag-index": "Local embedding index over your documents for grounded answers.",
  "ai/speech-notes": "Transcribe recordings into searchable notes.",
};

/** Is this folder one of the seeds, exactly as it was written? */
function isUntouched(dir, labels) {
  let manifest;
  try {
    const files = fs.readdirSync(dir).filter((name) => !/^readme\.md$/i.test(name));
    if (files.length !== 1 || files[0] !== "workflow.json") return false;
    manifest = JSON.parse(fs.readFileSync(path.join(dir, "workflow.json"), "utf8"));
  } catch {
    return false;
  }
  const steps = Array.isArray(manifest?.steps) ? manifest.steps : [];
  return (
    manifest?.author === "FRIDAY Marketplace" &&
    steps.length === labels.length &&
    steps.every(
      (step, index) =>
        step === labels[index] || (step?.kind === "note" && step.label === labels[index]),
    )
  );
}

/** Is this agent one of the seeded roles, with no code, no goal and no word of the owner's in it? */
function isUntouchedAgent(dir, skills) {
  try {
    const files = fs.readdirSync(dir).filter((name) => !/^readme\.md$/i.test(name));
    if (files.length !== 1 || files[0] !== "manifest.json") return false;
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
    return (
      manifest?.author === "FRIDAY Marketplace" &&
      !manifest.entry &&
      !manifest.goal &&
      !manifest.instructions &&
      manifest.version === "1.0.0" &&
      JSON.stringify(manifest.skills) === JSON.stringify(skills)
    );
  } catch {
    return false;
  }
}

/** Is this module one of the seeded names, its program still missing and its sentence unchanged? */
function isUntouchedModule(dir, description) {
  try {
    const files = fs.readdirSync(dir).filter((name) => !/^readme\.md$/i.test(name));
    if (files.length !== 1 || files[0] !== "manifest.json") return false;
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
    return (
      manifest?.author === "FRIDAY Marketplace" &&
      manifest.version === "1.0.0" &&
      manifest.description === description
    );
  } catch {
    return false;
  }
}

/** `{ moved: [id] }`. `forget(id)` removes the switch of a moved one. Nothing is deleted. */
function retireSeeds(workspaceRoot, forget = () => undefined, now = Date.now) {
  const moved = [];
  const problems = [];
  if (!workspaceRoot) return { moved, problems };
  const stamp = new Date(now()).toISOString().replace(/[-:.]/g, "").replace("Z", "");
  const seeds = [
    ...Object.entries(SEEDED).map(([place, labels]) => [`workflows/${place}`, isUntouched, labels]),
    ...Object.entries(SEEDED_AGENTS).map(([place, skills]) => [
      `agents/${place}`,
      isUntouchedAgent,
      skills,
    ]),
    ...Object.entries(SEEDED_MODULES).map(([place, description]) => [
      `modules/${place}`,
      isUntouchedModule,
      description,
    ]),
  ];
  for (const [id, untouched, parts] of seeds) {
    const dir = path.join(workspaceRoot, ...id.split("/"));
    if (!fs.existsSync(dir) || !untouched(dir, parts)) continue;
    const backup = path.join(
      workspaceRoot,
      "backup",
      "capabilities",
      `${id.replace(/\//g, "__")}-${stamp}`,
    );
    try {
      fs.mkdirSync(path.dirname(backup), { recursive: true });
      const done = require("./archive-safe.cjs").renameWithRetry(dir, backup);
      if (!done.ok) throw done.error || new Error("in use");
      forget(id);
      moved.push(id);
    } catch (error) {
      problems.push({ id, error: String(error?.message || error) });
    }
  }
  return { moved, problems };
}

module.exports = { SEEDED, SEEDED_AGENTS, retireSeeds };
