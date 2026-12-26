/**
 * A learned skill the owner can use for good: a candidate becomes active from real trials he reports, and an active one is
 * kept as an instruction skill through the desktop's one installer, in text the installer reads back.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import { memory } from "../../src/lib/friday/self/memory-engine";
import { getSkill, recordTrial, trialsOf, writeSkill } from "../../src/lib/friday/self/skill-loop";
import { bringSkillMd, keepLearnedSkill } from "../../src/lib/friday/self/skill-keep";

const std = createRequire(import.meta.url)("../../electron/skill-standard.cjs") as {
  parseSkillMd: (text: string) => { ok: boolean; name: string; description: string; body: string };
};
type Written = { skill: { skillMd: string; pasted?: boolean }; options: { replace?: boolean } };
let written: Written[] = [];

const steps = [
  { title: "Open the sheet", instruction: "Open the sales sheet of the week" },
  { title: "Copy totals", instruction: "Copy the totals: one line for each branch" },
];
const learn = (candidate = false) =>
  writeSkill({
    goal: "Build the weekly sales report",
    steps,
    origin: "owner-correction",
    verified: true,
    asCandidate: candidate,
  }).id!;

beforeEach(() => {
  written = [];
  const held = new Map<string, string>();
  const localStorage = {
    getItem: (key: string) => held.get(key) ?? null,
    setItem: (key: string, value: string) => void held.set(key, value),
    removeItem: (key: string) => void held.delete(key),
  };
  vi.stubGlobal("localStorage", localStorage);
  vi.stubGlobal("window", { localStorage, setTimeout, clearTimeout, addEventListener() {} });
  memory.resetForTests();
  (window as unknown as { friday: unknown }).friday = {
    writeSkill: async (skill: Written["skill"], options: Written["options"]) => {
      written.push({ skill, options });
      return written.length > 1 && !options.replace
        ? { ok: false, exists: true, suggestedId: "build-the-weekly-sales-report-2" }
        : { ok: true, id: "skills/custom/build-the-weekly-sales-report" };
    },
  };
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("trying a candidate", () => {
  it("comes into use after two different cases that worked, and forgets the trials then", () => {
    const id = learn(true);
    expect(recordTrial(id, { goal: "report for the north branch", passed: true })).toMatchObject({
      promoted: false,
      cases: 1,
    });
    // The same case again proves nothing new.
    expect(recordTrial(id, { goal: "Report for the North branch", passed: true }).cases).toBe(1);
    expect(getSkill(id)?.meta.status).toBe("candidate");
    expect(trialsOf(id)).toHaveLength(1);
    expect(recordTrial(id, { goal: "report for march", passed: true }).promoted).toBe(true);
    expect(getSkill(id)?.meta.status).toBe("active");
    expect(trialsOf(id)).toEqual([]);
  });

  it("stays a candidate when half of the cases failed, with the reason", () => {
    const id = learn(true);
    recordTrial(id, { goal: "report for the north branch", passed: false });
    const second = recordTrial(id, { goal: "report for march", passed: true });
    expect(second).toMatchObject({ promoted: false, cases: 2, passRate: 0.5 });
    expect(second.reason).toMatch(/50%/);
    expect(getSkill(id)?.meta.status).toBe("candidate");
  });
});

describe("keeping a learned skill", () => {
  it("writes a SKILL.md the installer reads, as the owner's own words", async () => {
    const id = learn();
    expect(await keepLearnedSkill(id)).toMatchObject({ ok: true });
    const said = std.parseSkillMd(written[0]!.skill.skillMd);
    expect(said).toMatchObject({ ok: true, name: "build-the-weekly-sales-report" });
    expect(said.description).toMatch(/^Build the weekly sales report/);
    expect(said.body).toContain("2. Copy the totals: one line for each branch");
    expect(written[0]!.skill.pasted).toBeUndefined();
  });

  it("asks when the name is taken, and can keep both", async () => {
    const id = learn();
    await keepLearnedSkill(id);
    const taken = await keepLearnedSkill(id);
    expect(taken).toMatchObject({ ok: false, exists: true });
    await keepLearnedSkill(id, { keepBothAs: taken.suggestedId! });
    expect(std.parseSkillMd(written[2]!.skill.skillMd).name).toBe(taken.suggestedId);
    await keepLearnedSkill(id, { replace: true });
    expect(written[3]!.options.replace).toBe(true);
  });

  it("refuses one that has not proved itself, or without the desktop app", async () => {
    expect((await keepLearnedSkill(learn(true))).error).toMatch(/still a candidate/);
    expect((await keepLearnedSkill("nothing")).error).toMatch(/no longer there/);
    const id = learn();
    delete (window as unknown as { friday?: unknown }).friday;
    expect((await keepLearnedSkill(id)).error).toMatch(/desktop app/);
    expect(written).toEqual([]);
  });

  it("hands a pasted SKILL.md over whole, marked as text from outside", async () => {
    const text = "---\nname: a\ndescription: b\n---\nNo list of steps here, just prose.";
    expect((await bringSkillMd(text)).ok).toBe(true);
    expect(written[0]!.skill).toMatchObject({ skillMd: text, pasted: true });
    expect((await bringSkillMd("  ")).ok).toBe(false);
  });
});
