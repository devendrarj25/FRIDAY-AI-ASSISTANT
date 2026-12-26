/**
 * The Skill library toolkit: the way the model reaches a skill nobody named. It sees only skills that are on, opens a
 * method or the inputs of a calculator, runs what only reads or calculates, and never a script or a skill that changes
 * something.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
type Any = any;
const kit = require("../../tools/productivity/skill-library/index.cjs") as Any;
const skills = require("../../electron/skills.cjs") as Any;
const runs = require("../../electron/capability-runs.cjs") as Any;
const ROOT = path.resolve(__dirname, "../..");
let root = "";

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-skill-shelf-"));
  vi.spyOn(require("../../electron/sandbox-engines.cjs"), "ensureSelected").mockResolvedValue({
    id: "process",
    isolated: false,
  });
});
afterAll(() => {
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});
const run = (action: string, input: Any = {}) => kit.run({ action, ...input }, { root });

describe("the skill library", () => {
  it("finds the few skills that come closest, with one line each", async () => {
    const found = await run("find", { request: "how to split a stair rise into steps", limit: 3 });
    expect(found.ok).toBe(true);
    expect(found.skills[0].id).toBe("site-quantity-estimator");
    expect(found.skills.length).toBeLessThanOrEqual(3);
    expect(JSON.stringify(found).length).toBeLessThan(900);
    expect((await run("find", { request: "zzqq xxyy" })).skills).toEqual([]);
    expect((await run("find", { request: "को का" })).ok).toBe(false);
  });

  it("opens the inputs of a calculator and uses it with the words of the request", async () => {
    const opened = await run("open", { skill: "Site quantity estimator" });
    expect(opened.inputs.map((input: Any) => input.name)).toContain("totalRise");
    const used = await run("use", {
      skill: "con-stair-rise-run",
      request: "stairs for a 3 m floor",
      inputs: { totalRise: 3000 },
    });
    expect(used).toMatchObject({ ok: true, answer: { part: "stairs", risers: 18 } });
    const refused = await run("use", { skill: "con-stair-rise-run", request: "stairs" });
    expect(refused).toMatchObject({ ok: false, invalid: true });
    expect(refused.needsInput).toContain("totalRise");
    // Each run is in the one run log, under the skill and with who started it.
    const [last] = runs.runs(root, "skills/custom/site-quantity-estimator");
    expect(last).toMatchObject({ trigger: "model", ok: false, failure: "input" });
  });

  it("sees no skill that is off, and starts none that changes something", async () => {
    const roots = { appRoot: ROOT, workspaceRoot: root };
    skills.setEnabled(roots, "site-quantity-estimator", false);
    const found = await run("find", { request: "stair rise steps" });
    expect(found.skills.map((row: Any) => row.id)).not.toContain("site-quantity-estimator");
    expect((await run("use", { skill: "con-stair-rise-run", request: "x" })).error).toMatch(/off/);
    expect(await run("use", { skill: "file.organise", request: "sort downloads" })).toMatchObject({
      ok: false,
      denied: true,
    });
    expect((await run("open", { skill: "no-such-skill" })).error).toMatch(/no skill called/);
  });
});
