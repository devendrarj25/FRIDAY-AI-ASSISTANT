/**
 * FRIDAY · the empty workflows an older FRIDAY put in the workspace (main process).
 *
 * Its starter kit wrote six workflows that were switched on from the first start and held nothing but notes. The real
 * ones ship with FRIDAY now. A copy the owner never touched goes to <workspace>/backup/capabilities with its switch
 * removed; one he changed in any way, or gave a real step, stays his.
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

/** `{ moved: [id] }`. `forget(id)` removes the switch of a moved one. Nothing is deleted. */
function retireSeeds(workspaceRoot, forget = () => undefined, now = Date.now) {
  const moved = [];
  const problems = [];
  if (!workspaceRoot) return { moved, problems };
  const stamp = new Date(now()).toISOString().replace(/[-:.]/g, "").replace("Z", "");
  for (const [place, labels] of Object.entries(SEEDED)) {
    const id = `workflows/${place}`;
    const dir = path.join(workspaceRoot, ...id.split("/"));
    if (!fs.existsSync(dir) || !isUntouched(dir, labels)) continue;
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

module.exports = { SEEDED, retireSeeds };
