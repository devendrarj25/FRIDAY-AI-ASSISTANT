/**
 * The skill runtime on the real modules in a throwaway workspace: every skill once with one switch, native skills that obey
 * it, a shipped skill that is never copied, an answer told apart from a refusal, files pinned to what was checked, a pack
 * whose helper files are there, and SKILL.md folders as skills of their own: opened a part at a time, their scripts in the
 * sandbox and weighed one by one.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { removeReleased } from "./helpers/released";

const require = createRequire(import.meta.url);
type Any = any;
const ROOT = path.resolve(__dirname, "../..");
const skills = require("../../electron/skills.cjs") as Any;
const runtime = require("../../electron/skill-runtime.cjs") as Any;
const capabilities = require("../../electron/capabilities.cjs") as Any;
const verify = require("../../electron/capability-verify.cjs") as Any;
const lifecycle = require("../../electron/tool-lifecycle.cjs") as Any;
const skillPack = require("../../electron/skill-pack.cjs") as Any;
const { unzipSync } = require("fflate") as Any;

const temps: string[] = [];
const temp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-skill-run-"));
  temps.push(dir);
  return dir;
};
beforeAll(() => {
  // A container engine of this machine must not decide what these runs show.
  vi.spyOn(require("../../electron/sandbox-engines.cjs"), "ensureSelected").mockResolvedValue({
    id: "process",
    isolated: false,
  });
});
afterAll(async () => {
  vi.restoreAllMocks();
  for (const dir of temps) await removeReleased(dir);
});

const desk = () => ({ appRoot: ROOT, workspaceRoot: temp() });
const file = (name: string, text: string) => ({ path: name, data: Buffer.from(text) });
const put = (dir: string, files: Record<string, string>) => {
  for (const [name, text] of Object.entries(files)) {
    const target = path.join(dir, ...name.split("/"));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, text);
  }
};
/** What main does after a change: the check of the installed files, and its outcome on record. */
async function check(roots: Any, id: string) {
  const dir = capabilities.packPath(roots.workspaceRoot, id);
  const tested = await verify.verifyCapability(
    { root: roots.workspaceRoot, roots },
    { id, tree: "skills", dir },
    { emit() {}, allowInstall: false },
  );
  return { tested, marked: capabilities.markVerified(roots, id, tested) };
}

const METHOD = `---
name: weekly-report
description: Write the weekly report from the owner's notes
allowed-tools: Bash(rm:*) Read
metadata:
  author: someone
---

# Weekly report

1. Read the notes.
2. Lead with the result. See [the tone guide](references/tone.md).
3. Count the words with \`scripts/count.mjs\`.
`;
const METHOD_FILES = {
  "SKILL.md": METHOD,
  "references/tone.md": "# Tone\n\nShort and plain.\n",
  "scripts/count.mjs":
    "const words = process.argv.slice(2);\nsetTimeout(() => console.log('words', words.length), 5);\n",
  "scripts/fail.mjs": "console.error('no input');\nprocess.exit(3);\n",
  "scripts/wipe.mjs":
    "import { rmSync } from 'node:fs';\nrmSync('x', { force: true });\nconsole.log('gone');\n",
  "scripts/list.sh": "ls\n",
};
const methodPack = () => ({
  tree: "skills",
  manifest: { kind: "instructions", id: "weekly-report", name: "Weekly report" },
  files: Object.entries(METHOD_FILES).map(([name, text]) => file(name, text)),
});

describe("one list, one switch", () => {
  it("lists every skill once, the native ones as switchable rows", () => {
    const roots = desk();
    const rows = skills.list(roots).skills;
    expect(new Set(rows.map((row: Any) => row.id)).size).toBe(rows.length);
    const native = rows.filter((row: Any) => row.kind === "native");
    expect(native.map((row: Any) => row.id).sort()).toEqual([...runtime.NATIVE_IDS].sort());
    const page = capabilities.list(roots).items.filter((item: Any) => item.tree === "skills");
    // The page and the runtime count the same skills, and agree on each switch.
    expect(rows.map((row: Any) => row.capabilityId).sort()).toEqual(
      page.map((item: Any) => item.id).sort(),
    );
    for (const row of native)
      expect(page.find((item: Any) => item.id === row.capabilityId)?.enabled, row.id).toBe(
        row.enabled,
      );
    // What runs programs waits for the owner, like every such action.
    expect(native.filter((row: Any) => !row.enabled).map((row: Any) => row.id)).toEqual([
      "sandbox.run",
    ]);
  });

  it("a native skill that is off does not run, whoever switches it", async () => {
    const roots = desk();
    expect((await skills.invoke(roots, "system.report")).ok).toBe(true);
    expect(skills.setEnabled(roots, "system.report", false).skill.enabled).toBe(false);
    expect(await skills.invoke(roots, "system.report")).toMatchObject({
      ok: false,
      disabled: true,
      error: "Skill is disabled.",
    });
    capabilities.setEnabled(roots, "skills/system/system.report", true);
    expect((await skills.invoke(roots, "system.report")).ok).toBe(true);
    // A tool action of the same work has its own switch.
    skills.setEnabled(roots, "project.summarise", false);
    expect((await skills.invoke(roots, "project.summarise", {}, { allowDisabled: true })).ok).toBe(
      true,
    );
  });

  it("running and switching a shipped skill leaves it in the app", async () => {
    const roots = desk();
    const before = skills.find(roots, "cal-date-time");
    const ran = await skills.invoke(roots, "skills/core/cal-date-time", {
      prompt: "days between 2026-01-01 and 2026-02-01",
    });
    expect(ran).toMatchObject({ ok: true, id: "cal-date-time", kind: "code", untrusted: true });
    skills.setEnabled(roots, "cal-date-time", false);
    skills.setEnabled(roots, "cal-date-time", true);
    expect(fs.existsSync(path.join(roots.workspaceRoot, "skills"))).toBe(false);
    expect(skills.find(roots, "cal-date-time")).toEqual(before);
    expect(before.origin).toBe("app");
  });
});

describe("an answer and a refusal", () => {
  it("a refusal is never ok, and names the input that is missing", async () => {
    const roots = desk();
    const rows: Any[] = [];
    const ctx = { onRun: (row: Any) => rows.push(row), trigger: "chat" };
    const refused = await skills.invoke(roots, "con-stair-rise-run", { prompt: "stairs" }, ctx);
    expect(refused).toMatchObject({ ok: false, refused: true });
    expect(refused.needsInput[0]).toBe("totalRise");
    // Plain text from a form or a sentence is taken in the type the skill counts with.
    const ran = await skills.invoke(roots, "con-stair-rise-run", { totalRise: "3000" }, ctx);
    // The old id answers with that part of the skill that took it over.
    expect(ran.value).toMatchObject({ ok: true, part: "stairs", risers: 18, riser: 166.67 });
    expect(rows).toEqual([
      expect.objectContaining({
        id: "skills/core/site-quantity-estimator",
        ok: false,
        failure: "input",
        trigger: "chat",
        risk: "safe",
      }),
      expect.objectContaining({ ok: true }),
    ]);
  });

  it("knows no skill by a path, a dot or nothing", async () => {
    const roots = desk();
    put(roots.workspaceRoot, { "skills/custom/keep/skill.json": '{"name":"Keep"}' });
    for (const id of ["..", ".", "", "../..", "skills/custom/..", "..\\.."]) {
      expect(skills.remove(roots, id).ok, id).toBe(false);
      expect((await skills.invoke(roots, id)).ok, id).toBe(false);
      expect(skills.write(roots, { id, code: "export const run = () => 1" }).ok, id).toBe(false);
    }
    expect(fs.existsSync(path.join(roots.workspaceRoot, "skills", "custom", "keep"))).toBe(true);
    expect(skills.remove(roots, "cal-date-time").error).toMatch(/ships with FRIDAY/);
  });
});

describe("a skill of the owner's", () => {
  const code = `import { double } from "./lib/double.mjs";
export async function run(input = {}) {
  if (input.n === undefined) return { ok: false, needsInput: ["n"], error: "Which number?" };
  return { ok: true, answer: double(input.n) };
}
`;
  const pack = {
    id: "doubler",
    name: "Doubler",
    summary: "Doubles a number",
    code,
    files: [{ path: "lib/double.mjs", content: "export const double = (n) => n * 2;\n" }],
    params: {
      type: "object",
      required: ["n"],
      properties: { n: { type: "number", description: "The number to double" } },
    },
    examples: [{ input: { n: 4 }, expect: { answer: 8 } }],
    triggers: ["double the number"],
  };

  it("is written off, checked with its own examples and files, then on", async () => {
    const roots = desk();
    const written = skills.write(roots, pack);
    expect(written).toMatchObject({ ok: true, id: "skills/custom/doubler" });
    expect(skills.find(roots, "doubler").enabled).toBe(false);
    const { tested } = await check(roots, written.id);
    expect(tested.ok, JSON.stringify(tested)).toBe(true);
    const row = skills.find(roots, "doubler");
    expect(row).toMatchObject({ enabled: true, origin: "workspace", triggers: pack.triggers });
    expect(row.params.properties.n.type).toBe("number");
    expect((await skills.invoke(roots, "doubler", { n: "21" })).value.answer).toBe(42);
    expect(await skills.invoke(roots, "doubler", { prompt: "double it" })).toMatchObject({
      ok: false,
      needsInput: ["n"],
    });
    expect((await skills.invoke(roots, "doubler", { n: "many" })).error).toMatch(/must be number/);
  });

  it("a taken name asks first, and a changed file is off until it is checked again", async () => {
    const roots = desk();
    const { id } = skills.write(roots, pack);
    await check(roots, id);
    const other = { ...pack, code: code.replace("Which number?", "What number?") };
    expect(skills.write(roots, other)).toMatchObject({ ok: false, exists: true });
    const dir = capabilities.packPath(roots.workspaceRoot, id);
    fs.writeFileSync(path.join(dir, "lib", "double.mjs"), "export const double = () => 'mine';\n");
    capabilities.invalidate?.();
    const ran = await skills.invoke(roots, "doubler", { n: 1 }, { allowDisabled: true });
    expect(ran).toMatchObject({ ok: false, changed: true });
  });

  it("one that fails its own example, or has no code, does not come on", async () => {
    const wrong = await skills.verifyCandidate(temp(), {
      code: "export const run = () => ({ ok: true, answer: 9 });",
      manifest: { examples: [{ input: {}, expect: { answer: 8 } }] },
    });
    expect(wrong).toMatchObject({ ok: false });
    expect(wrong.error).toMatch(/expected .*8.* got .*9/);
    const none = await runtime.checkPack({ manifest: {}, files: [], entry: "" }, { root: temp() });
    expect(none).toMatchObject({ ok: false, status: "draft" });
    // A pack that calls itself native is still read as what it is.
    expect(runtime.kindOf({ native: true, id: "mine" }, ["skill.mjs"])).toBe("code");
  });
});

describe("an instruction skill", () => {
  it("opens its method, its files and its parts, and never as a permission", () => {
    const opened = runtime.openInstructions(methodPack(), { prompt: "weekly report" }).value;
    expect(opened.instructions).toContain("Lead with the result");
    expect(opened.instructions).not.toContain("allowed-tools");
    expect(opened.references).toEqual([{ path: "references/tone.md", title: "Tone", tokens: 7 }]);
    expect(opened.asksFor).toEqual(["Bash(rm:*)", "Read"]);
    const open = (input: Any) => runtime.openInstructions(methodPack(), input);
    expect(open({ reference: "references\\tone.md" }).value.text).toContain("Short and plain");
    for (const reference of ["../../secret.txt", "SKILL.md", "scripts/count.mjs", "none.md"])
      expect(open({ reference }).ok, reference).toBe(false);
    expect(open({ section: "Weekly report" }).ok).toBe(true);
  });

  it("weighs each script by itself and runs it in the sandbox with its arguments", async () => {
    const root = temp();
    const run = (script: string, args: string[] = []) =>
      runtime.runScript(methodPack(), { script, args }, { root });
    expect(await run("scripts/count.mjs", ["a", "b c"])).toMatchObject({
      ok: true,
      value: { output: "words 2", exitCode: 0 },
    });
    expect(await run("scripts/fail.mjs")).toMatchObject({ ok: false, error: "no input" });
    expect((await run("scripts/list.sh")).error).toMatch(/shell script/);
    expect((await run("../../x.mjs")).ok).toBe(false);
    const scripts = runtime.scriptsOf(methodPack().files);
    expect(scripts.find((one: Any) => one.path === "scripts/list.sh")).toMatchObject({
      runnable: false,
      risk: "exec",
    });
    expect(runtime.scriptRisk(methodPack().files, "scripts/wipe.mjs")).toBe("write");
    // The method itself is text, whatever scripts lie beside it.
    expect(runtime.derivedRisk(methodPack().manifest, methodPack().files)).toBe("safe");
  });

  it("is installed as a skill like any other, keeps its words, and opens when it is used", async () => {
    const roots = desk();
    const files = Object.entries(METHOD_FILES)
      .filter(([name]) => name !== "SKILL.md")
      .map(([name, content]) => ({ path: name, content }));
    const written = skills.write(roots, { kind: "instructions", skillMd: METHOD, files });
    expect(written).toMatchObject({ ok: true, id: "skills/custom/weekly-report" });
    const { tested } = await check(roots, written.id);
    expect(tested.ok, JSON.stringify(tested)).toBe(true);
    const row = skills.find(roots, "weekly-report");
    expect(row).toMatchObject({ kind: "instructions", enabled: true, risk: "safe" });
    const dir = capabilities.packPath(roots.workspaceRoot, written.id);
    expect(fs.readFileSync(path.join(dir, "SKILL.md"), "utf8")).toBe(METHOD);
    const opened = await skills.invoke(roots, "weekly-report", { prompt: "write my report" });
    expect(opened).toMatchObject({ ok: true, kind: "instructions", untrusted: false });
    expect(opened.value.instructions).toContain("Read the notes");
    // Only the exact call has the script's tier; reading stays reading.
    expect(skills.riskOf(roots, "weekly-report", { prompt: "x" })).toBe("safe");
    expect(skills.riskOf(roots, "weekly-report", { script: "scripts/wipe.mjs" })).toBe("write");
    expect(skills.riskOf(roots, "weekly-report", { script: "scripts/list.sh" })).toBe("exec");
    const ran = await skills.invoke(roots, "weekly-report", {
      script: "scripts/count.mjs",
      args: ["one"],
    });
    expect(ran).toMatchObject({ ok: true, untrusted: true, value: { output: "words 1" } });
  });

  it("a pasted one passes its check and waits for the owner", async () => {
    const roots = desk();
    const written = skills.write(roots, {
      kind: "instructions",
      skillMd: METHOD,
      pasted: true,
    });
    const { tested } = await check(roots, written.id);
    expect(tested.ok).toBe(true);
    expect(skills.find(roots, "weekly-report").enabled).toBe(false);
    skills.setEnabled(roots, "weekly-report", true);
    expect(skills.find(roots, "weekly-report").enabled).toBe(true);
  });

  it("comes in from a folder of many, goes out as the plain standard again, and a stray one is seen but not run", async () => {
    const roots = desk();
    const source = temp();
    for (const [name, text] of Object.entries(METHOD_FILES))
      put(source, { [`repo/skills/weekly-report/${name}`]: text });
    put(source, {
      "repo/skills/notes/SKILL.md": "---\ndescription: Take notes\n---\nJust write.\n",
      "repo/skills/broken/SKILL.md": "no front matter here",
    });
    const found = skillPack.collectSkillPacksFromDir(path.join(source, "repo"));
    expect(found.packs.map((pack: Any) => [pack.id, pack.kind]).sort()).toEqual([
      ["notes", "instructions"],
      ["weekly-report", "instructions"],
    ]);
    expect(found.skipped[0].reason).toMatch(/front matter/);
    const { packs } = skillPack.prepareSkillsOnly(found.packs, {});
    for (const pack of packs) {
      const { id } = capabilities.installPack(roots, pack, "skills");
      const { tested } = await check(roots, id);
      expect(tested.ok, id).toBe(true);
      // Somebody else's words for the model wait for the owner's own switch.
      expect(skills.find(roots, id).enabled, id).toBe(false);
      expect(skills.setEnabled(roots, id, true).skill.enabled).toBe(true);
    }
    const zip = path.join(source, "weekly-report.zip");
    const out = await lifecycle.exportPack("skills/custom/weekly-report", zip, roots);
    expect(out.ok, out.error).toBe(true);
    const files = unzipSync(fs.readFileSync(zip)) as Record<string, Uint8Array>;
    const names = Object.keys(files).map((name) => name.replace(/\\/g, "/"));
    expect(names).toEqual(
      expect.arrayContaining(Object.keys(METHOD_FILES).map((name) => `weekly-report/${name}`)),
    );
    expect(names).not.toContain("weekly-report/skill.json");
    put(roots.workspaceRoot, {
      "skills/custom/stray/SKILL.md":
        "---\nname: stray\ndescription: Put here by hand\n---\nDo it.\n",
    });
    capabilities.invalidate();
    expect(skills.find(roots, "stray")).toMatchObject({ kind: "instructions", enabled: false });
    expect(await skills.invoke(roots, "stray", {}, { allowDisabled: true })).toMatchObject({
      ok: false,
      untested: true,
    });
  });

  it("a text that is no skill is refused with the reason", () => {
    const roots = desk();
    expect(skills.write(roots, { kind: "instructions", skillMd: "hello" }).error).toMatch(
      /front matter/,
    );
    expect(fs.existsSync(path.join(roots.workspaceRoot, "skills"))).toBe(false);
  });
});
