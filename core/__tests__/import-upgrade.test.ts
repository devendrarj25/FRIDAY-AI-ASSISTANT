/** What an import really goes through: where its files land, which faults are found, repaired and tested. */
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { makeTemp, removeTemp } from "./helpers/temp-dir";

const require_ = createRequire(import.meta.url);
// Electron modules answer loose JSON.
type Any = any;
const importer = require_("../../electron/importer.cjs") as Any;
const upgrade = require_("../../electron/import-upgrade.cjs") as Any;
const sandbox = require_("../../electron/sandbox.cjs") as Any;
const hubLab = require_("../../electron/hub-lab.cjs") as Any;

const temps: string[] = [];
const temp = () => {
  const dir = makeTemp("friday-import-upgrade-");
  temps.push(dir);
  return dir;
};
const put = (dir: string, files: Record<string, string>) => {
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  return dir;
};
afterEach(() => {
  while (temps.length) removeTemp(temps.pop()!);
});

const SKILL = {
  "skill.json": JSON.stringify({
    name: "word-tally",
    version: "1.0.0",
    kind: "skill",
    description: "Counts words.",
    entry: "index.mjs",
    capabilities: ["count words"],
  }),
  "index.mjs": "export async function run() { return { ok: true }; }\n",
};

describe("where an import lands", () => {
  it("puts a skill package under skills, exactly where the preview said, also after a restart", async () => {
    const root = temp();
    const source = put(path.join(temp(), "word-tally"), SKILL);
    const scan = await importer.scanImport({ root, source });
    const said = scan.files.map((f: Any) => f.dest).sort();
    expect(said).toEqual([
      "skills/custom/word-tally/index.mjs",
      "skills/custom/word-tally/skill.json",
    ]);
    // What an older FRIDAY kept of a scan had neither the kind nor the name of the manifest.
    const { manifestKind: _kind, manifestName: _name, ...kept } = scan;
    expect(
      importer
        .stagedPlacements(kept)
        .map((f: Any) => f.dest)
        .sort(),
    ).toEqual(said);
    const done = await importer.applyImport({ root, scan: kept });
    expect(done.ok).toBe(true);
    expect(done.placed).toEqual([{ dir: "skills/custom", files: 2 }]);
    expect(done.capabilities).toEqual(["skills/custom/word-tally"]);
    expect(fs.existsSync(path.join(root, "modules", "custom", "word-tally"))).toBe(false);
    expect(importer.rollbackImport({ root, backup: done.backup }).ok).toBe(true);
    expect(fs.existsSync(path.join(root, "skills/custom/word-tally/skill.json"))).toBe(false);
  });

  it("names what the Hub's Install selected brought, so it is tested like any other item", async () => {
    const root = temp();
    const dir = put(path.join(temp(), "word-tally"), SKILL);
    const done = hubLab.extract({ root, dir, groups: ["skills/custom/word-tally"] });
    expect(done).toMatchObject({ ok: true, capabilities: ["skills/custom/word-tally"] });
  });
});

describe("faults of a staged import", () => {
  it("finds real faults, repairs only what needs no guess, and says the rest", async () => {
    const root = temp();
    const source = put(path.join(temp(), "mixed"), {
      "a.json": '\uFEFF{ // why\n "a": "x // y, }", "b": [1, 2,],\n}',
      "b.json": "{a:}",
      ".env": "NAME=1\n",
      ".env.example": "NAME=\n",
      "module.js": 'import x from "y";\nexport default x;\n',
      "broken.cjs": "const a = ;\n",
      "run.sh": "echo 1\r\n",
      "setup.exe": "MZ",
    });
    const scan = await importer.scanImport({ root, source });
    const read = () => upgrade.inspectStaged({ files: importer.stagedPlacements(scan) });
    const first = await read();
    const by = (file: string) => first.findings.filter((f: Any) => f.file === file);
    expect(by("a.json")[0]).toMatchObject({ level: "error", repair: "json" });
    expect(by("b.json")[0].repair).toBeUndefined();
    expect(by(".env")[0]).toMatchObject({ level: "error", repair: "leave-out" });
    expect(by(".env.example")).toEqual([]);
    expect(by("module.js")).toEqual([]);
    expect(by("broken.cjs")[0].message).toMatch(/^SyntaxError: .*line 1/);
    expect(by("run.sh")[0]).toMatchObject({ level: "warn", repair: "line-ends" });
    expect(by("setup.exe")[0].level).toBe("warn");

    const outside = path.join(root, "outside.json");
    fs.writeFileSync(outside, "{a:1,}");
    const done = upgrade.repairStaged({
      dir: scan.contentRoot,
      wanted: [
        ...first.findings.filter((f: Any) => f.repair),
        { id: "out", repair: "leave-out", file: "../../outside.json" },
        { id: "odd", repair: "constructor", file: "b.json" },
      ],
    });
    expect(done.fixed).toHaveLength(3);
    expect(done.failed.map((f: Any) => f.id)).toEqual(["out", "odd"]);
    expect(fs.existsSync(outside)).toBe(true);
    expect(JSON.parse(fs.readFileSync(path.join(scan.contentRoot, "a.json"), "utf8"))).toEqual({
      a: "x // y, }",
      b: [1, 2],
    });
    expect(fs.readFileSync(path.join(source, "a.json"), "utf8")).toContain("// why");
    const second = await read();
    expect(second.findings.map((f: Any) => f.file).sort()).toEqual([
      "b.json",
      "broken.cjs",
      "setup.exe",
    ]);
  });

  it("says when two files would land on the same place, and when a key stands in plain text", async () => {
    const dir = put(temp(), {
      "one/x.md": "1",
      "two/x.md": `${["gh", "p"].join("")}_${"a1B2".repeat(9)}`,
    });
    const files = ["one/x.md", "two/x.md"].map((name) => ({
      path: name,
      full: path.join(dir, name),
      size: 40,
      dest: "brain-data/knowledge/x.md",
    }));
    const { findings } = await upgrade.inspectStaged({ files });
    expect(findings.map((f: Any) => f.message)).toEqual([
      "It holds a key or token in plain text",
      "2 files would land on brain-data/knowledge/x.md, so only one would stay",
    ]);
  });
});

describe("FRIDAY's own tests of an import", () => {
  it("run on a copy with the import in place, and leave the real files alone", async () => {
    const root = put(temp(), { "package.json": '{"name":"x"}', "src/a.txt": "old" });
    const from = path.join(temp(), "a.txt");
    fs.writeFileSync(from, "new");
    const result = await sandbox.verify({
      root,
      overlay: [
        { full: from, dest: "src/a.txt" },
        { full: from, dest: "../escape.txt" },
      ],
    });
    const laid = result.checks.find((c: Any) => c.id === "overlay");
    expect(laid).toMatchObject({
      ok: false,
      detail: "1 of 2 file(s) of the import put into the copy",
    });
    expect(result.ok).toBe(false);
    expect(fs.readFileSync(path.join(root, "src/a.txt"), "utf8")).toBe("old");
    expect(fs.existsSync(path.join(root, "temporary", "escape.txt"))).toBe(false);
  });
});
