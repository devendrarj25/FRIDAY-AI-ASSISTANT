/**
 * The skill router over the skills that really ship: an ordinary sentence in English, Hinglish or Hindi reaches the skill
 * that does the job, everyday talk reaches none, and no two skills answer to one name.
 * The lines are in core/fixtures/skill-routing/*.json: { requests: [{ say, lang, pick }], talk: [...] }.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import {
  chooseSkills,
  resetSkillIndex,
  type SkillRow,
} from "../../src/lib/friday/brain/skill-router";
import { nearSkills, sureNear } from "../../src/lib/friday/brain/skill-match";

const ROOT = path.resolve(__dirname, "../..");
const require = createRequire(import.meta.url);
const FOLDER = path.join(__dirname, "../fixtures/skill-routing");
type Table = { requests: { say: string; lang: string; pick: string }[]; talk: string[] };
const tables = readdirSync(FOLDER)
  .filter((name) => name.endsWith(".json"))
  .map(
    (name) => [name, JSON.parse(readFileSync(path.join(FOLDER, name), "utf8"))] as [string, Table],
  );

let skills: SkillRow[] = [];
beforeAll(() => {
  skills = (
    require("../../electron/skills.cjs") as { list: (root: string) => { skills: SkillRow[] } }
  ).list(ROOT).skills;
});

/** What the turn would run: the clear matches, else the one near skill it is sure of. */
function picks(line: string): string[] {
  resetSkillIndex();
  const chosen = chooseSkills(line, skills);
  if (chosen.length) return chosen.map((skill) => skill.id);
  const sure = sureNear(nearSkills(line, skills));
  return sure ? [sure.id] : [];
}

describe.each(tables)("%s", (_name, table) => {
  it("leads with the skill that does what is asked", () => {
    const wrong = table.requests.flatMap(({ say, pick }) => {
      const got = picks(say);
      return got[0] === pick ? [] : [`${say} → ${got.join(", ") || "none"} (${pick})`];
    });
    expect(wrong).toEqual([]);
  });

  it("starts none for everyday talk", () => {
    expect(
      table.talk.flatMap((line) => (picks(line).length ? [`${line} → ${picks(line)}`] : [])),
    ).toEqual([]);
  });
});

describe("the shipped skills", () => {
  it("each has sentences in English, Hinglish and Hindi, and no name or alias twice", () => {
    const seen = new Map<string, string>();
    const twice: string[] = [];
    for (const skill of skills)
      for (const name of [skill.name.toLowerCase(), skill.id, ...(skill.aliases ?? [])]) {
        const other = seen.get(name);
        if (other && other !== skill.id) twice.push(`${name}: ${other}, ${skill.id}`);
        seen.set(name, skill.id);
      }
    expect(twice).toEqual([]);
    // The native ones are done by the main process and have no sentences of their own.
    expect(skills.filter((skill) => !skill.builtin).length).toBeGreaterThan(80);
    const thin = skills
      .filter((skill) => !skill.builtin)
      .filter((skill) => {
        const phrases = skill.phrases ?? [];
        const hindi = phrases.filter((one) => /[\u0900-\u097f]/.test(one)).length;
        return hindi < 3 || phrases.length - hindi < 6;
      });
    expect(thin.map((skill) => skill.id)).toEqual([]);
  });
});
