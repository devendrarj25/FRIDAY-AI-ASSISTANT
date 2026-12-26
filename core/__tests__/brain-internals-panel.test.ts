import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import ledger from "../../config/brain-wiring-ledger.json";

const panel = readFileSync("src/components/friday/BrainInternalsPanel.tsx", "utf8");
const source = readFileSync("src/components/friday/self/SourceBrowser.tsx", "utf8");
const page = readFileSync("src/components/friday/self/SelfPage.tsx", "utf8");
const tasks = readFileSync("src/components/friday/tasks/GraphRow.tsx", "utf8");

describe("Brain internals are shown, not hidden", () => {
  it("the Self-management page mounts the panel", () => {
    expect(page).toContain("<BrainInternalsPanel />");
    expect(page).toContain("<SourceBrowser />");
  });

  it("the panel reads every accessor the ledger used to list as unused", () => {
    for (const name of [
      "recentAgentGapDrafts",
      "recentModuleGapDrafts",
      "recentPluginGapDrafts",
      "recentWorkflowGapDrafts",
      "pluginForgeAvailable",
      "workflowForgeAvailable",
      "baselineAlreadyInstalled",
      "lastMark",
      "lastModuleScoredCount",
      "lastToolScoredCount",
      "lastSourceHealth",
      "routeSkill",
      "devBaseline",
    ]) {
      expect(panel, name).toContain(name);
    }
    for (const name of ["listSource", "readSource", "searchSource"])
      expect(source, name).toContain(name);
  });

  it("the blocker box on My tasks goes through the horizon helper", () => {
    expect(tasks).toContain("noteHorizonBlocker(graph.id, reason)");
    expect(tasks).not.toContain("taskGraph.replanBlocked");
  });

  it("nothing is pending in the ledger any more: every export is used or pinned", () => {
    expect(ledger.pending).toEqual({});
  });
});
