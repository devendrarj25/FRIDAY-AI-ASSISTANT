/**
 * Custom skill catalog: every big skill beside the tool-rich ones, skills/core/<slug>/skill.json must parse, have a
 * unique id, and show up in the same discovery pass the Skills page uses
 * (electron/capabilities.cjs list) and the skill runtime (electron/skills.cjs).
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { TOOL_RICH } from "./helpers/core-skills-map";

const ROOT = path.resolve(__dirname, "../..");
const CUSTOM = path.join(ROOT, "skills", "core");
const require = createRequire(import.meta.url);
const capabilities = require("../../electron/capabilities.cjs") as {
  list: (roots: { appRoot?: string | null; workspaceRoot?: string | null }) => {
    items: {
      id: string;
      tree: string;
      segment: string;
      name: string;
      summary?: string;
      description?: string;
      category?: string;
      inputs?: string[];
      enabled: boolean;
    }[];
  };
};
const fridaySkills = require("../../electron/skills.cjs") as {
  list: (root: string) => {
    ok: boolean;
    skills: { id: string; name: string; enabled: boolean; aliases?: string[] }[];
  };
};
/** The ids of the 214 small skills FRIDAY shipped before; each still answers, as itself or through the skill that took it over. */
const OLD_IDS = JSON.parse(
  fs.readFileSync(path.join(ROOT, "core/fixtures/skill-old-ids.json"), "utf8"),
) as string[];

/**
 * A skill that asks for a permission (web access, reading files) is never switched on by shipping, except the native ones:
 * they are FRIDAY's own code, always there, and their row is the switch that really turns them off.
 */
const shipsOn = (data: { permissions: unknown[]; native?: boolean }) =>
  data.permissions.length === 0 || data.native === true;

const REQUIRED = [
  "id",
  "name",
  "summary",
  "category",
  "capabilities",
  "risk",
  "inputs",
  "version",
  "author",
  "enabled",
  "permissions",
  "description",
] as const;

type SkillManifestFile = {
  id: string;
  name: string;
  summary: string;
  category: string;
  capabilities: unknown[];
  risk: string;
  inputs: string[];
  version: number;
  author: string;
  enabled: boolean;
  permissions: unknown[];
  description: string;
  native?: boolean;
  kind?: string;
};

function customManifestDirs(): string[] {
  return fs
    .readdirSync(CUSTOM, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() &&
        !TOOL_RICH.includes(entry.name) &&
        fs.existsSync(path.join(CUSTOM, entry.name, "skill.json")),
    )
    .map((entry) => entry.name);
}

describe("custom skill catalog", () => {
  const slugs = customManifestDirs();
  const manifests = slugs.map((slug) => {
    const raw = fs.readFileSync(path.join(CUSTOM, slug, "skill.json"), "utf8");
    return { slug, data: JSON.parse(raw) as SkillManifestFile };
  });

  it("has a unique id per folder, and every small skill of before still answers", () => {
    expect(manifests.length).toBeGreaterThanOrEqual(60);
    const ids = manifests.map((m) => String(m.data.id));
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain("meeting-notes");
    expect(ids).toContain("code-review");
    expect(OLD_IDS).toHaveLength(214);
    const listed = fridaySkills.list(ROOT).skills;
    const lost = OLD_IDS.filter(
      (id) =>
        !listed.some((skill) => skill.id === id || skill.aliases?.includes(`skills/custom/${id}`)),
    );
    expect(lost).toEqual([]);
  });

  it("every manifest matches the existing skill.json shape; skills that need no permission ship enabled, and only native ones may ask for one", () => {
    for (const { slug, data } of manifests) {
      for (const key of REQUIRED) {
        expect(data, `${slug} missing ${key}`).toHaveProperty(key);
      }
      expect(data.id, slug).toBe(slug);
      expect(data.enabled, slug).toBe(shipsOn(data));
      expect(data.risk, slug).toBe("safe");
      expect(String(data.summary).length, `${slug} summary`).toBeGreaterThan(20);
      expect(String(data.description).length, `${slug} description`).toBeGreaterThan(40);
      // A method is its SKILL.md, a calculator its code.
      const main = data.kind === "instructions" ? "SKILL.md" : "skill.mjs";
      expect(fs.existsSync(path.join(CUSTOM, slug, main)), `${slug} ${main}`).toBe(true);
    }
  });

  it("only the four native ones ask for a permission, and nothing else may call itself native", () => {
    const native = manifests.filter((m) => m.data.native).map((m) => m.slug);
    expect(native.sort()).toEqual(["docs.extract", "tender.read", "web.read", "web.search"]);
    expect(
      manifests
        .filter((m) => m.data.permissions.length)
        .map((m) => m.slug)
        .sort(),
    ).toEqual(native);
  });

  it("appears in capabilities.list — the Skills page's real count", () => {
    const report = capabilities.list({ appRoot: ROOT, workspaceRoot: null });
    const skillItems = report.items.filter((item) => item.tree === "skills");
    expect(skillItems.length).toBeGreaterThanOrEqual(manifests.length);
    const byId = new Map(skillItems.map((item) => [item.id, item]));
    for (const { slug, data } of manifests) {
      const item = byId.get(`skills/core/${slug}`);
      expect(item, `capabilities.list missing skills/core/${slug}`).toBeDefined();
      expect(item?.name).toBe(data.name);
      expect(item?.summary).toBe(data.summary);
      expect(item?.inputs).toEqual(data.inputs);
      expect(item?.enabled).toBe(shipsOn(data));
    }
  });

  it("appears in skills.cjs list — the runtime the router invokes", () => {
    const listed = fridaySkills.list(ROOT);
    expect(listed.ok).toBe(true);
    const byId = new Map(listed.skills.map((skill) => [skill.id, skill]));
    for (const { slug, data } of manifests) {
      const skill = byId.get(slug);
      expect(skill, `skills.cjs missing ${slug}`).toBeDefined();
      expect(skill?.name).toBe(data.name);
      expect(skill?.enabled).toBe(shipsOn(data));
    }
  });

  it("covers every field of work of the small skills of before", () => {
    const areas = (id: string) => id.split("-")[0]!;
    expect(new Set(OLD_IDS.map(areas)).size).toBeGreaterThanOrEqual(17);
    const categories = new Set(manifests.map((m) => m.data.category));
    for (const wanted of [
      "markets",
      "construction",
      "coding",
      "reasoning",
      "productivity",
      "developer",
      "office",
      "data",
      "writing",
      "home",
      "health",
      "travel",
      "study",
      "communication",
      "law",
      "security",
      "cooking",
      "career",
    ]) {
      expect(categories.has(wanted), wanted).toBe(true);
    }
  });
});
