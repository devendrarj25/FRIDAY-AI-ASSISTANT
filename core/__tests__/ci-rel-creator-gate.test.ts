import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const root = path.resolve(__dirname, "..", "..");
const engine = require("../../scripts/orchestrator-engine.cjs") as {
  checksVerdict: (input: Record<string, unknown>) => {
    ready: boolean;
    failed: boolean;
    reason: string;
  };
};

const head = "abc123";
const green = (creator?: string) => ({
  name: "PR Validation",
  status: "completed",
  conclusion: "success",
  head_sha: head,
  ...(creator === undefined ? {} : { creator }),
});

describe("FRIDAY Release only trusts PR Validation reported by github-actions", () => {
  it("accepts the status posted by the workflow token", () => {
    expect(
      engine.checksVerdict({
        headSha: head,
        checks: [green("github-actions[bot]")],
        requireCreator: true,
      }).ready,
    ).toBe(true);
  });

  it("refuses a same-name status posted by any other account", () => {
    const verdict = engine.checksVerdict({
      headSha: head,
      checks: [green("some-other-user")],
      requireCreator: true,
    });
    expect(verdict.ready).toBe(false);
  });

  it("refuses a check that names no creator when a creator is required", () => {
    expect(
      engine.checksVerdict({ headSha: head, checks: [green()], requireCreator: true }).ready,
    ).toBe(false);
  });

  it("keeps the lenient default for callers that do not ask", () => {
    expect(engine.checksVerdict({ headSha: head, checks: [green()] }).ready).toBe(true);
  });

  it("release.yml reads the creator of every check and status and requires it", () => {
    const text = fs.readFileSync(path.join(root, ".github", "workflows", "release.yml"), "utf8");
    const gates = [...text.matchAll(/orchestrator-engine\.cjs checks\s*\\\n\s*([^\n]*)/g)].map(
      (m) => m[1],
    );
    expect(gates.length).toBeGreaterThanOrEqual(2);
    for (const gate of gates) expect(gate).toContain("--require-creator");
    expect(text.match(/creator: \(\.app\.slug \/\/ ""\)/g)?.length).toBeGreaterThanOrEqual(2);
    expect(text.match(/creator: \(\.creator\.login \/\/ ""\)/g)?.length).toBeGreaterThanOrEqual(2);
  });

  it("release.yml reads the status LIST (the combined reply has no creator) in both evidence steps", () => {
    const text = fs.readFileSync(path.join(root, ".github", "workflows", "release.yml"), "utf8");
    expect(text).not.toMatch(/commits\/\$pinned\/status"/);
    expect(text.match(/commits\/\$pinned\/statuses\?per_page=100" --paginate/g)?.length).toBe(2);
    expect(text.match(/unique_by\(\.name\)/g)?.length).toBe(2);
  });
});
