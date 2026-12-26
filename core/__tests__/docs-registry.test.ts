/**
 * FRIDAY - documentation registry contract.
 *
 * Every Markdown document is declared exactly once in `scripts/docs-engine.cjs`,
 * carries the title its name promises, is indexed in `docs/README.md`, appears in
 * the README documentation map, and never repeats another document's paragraph.
 * The index and the map are generated, so this test is what keeps them true after
 * any future upgrade.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "../..");

type DocsEngine = {
  DOCUMENTS: Array<{
    file: string;
    title: string | null;
    section: string;
    audience: string;
    answers: string;
    topic: string;
    inMap?: boolean;
    role?: string;
  }>;
  SECTIONS: Array<{ id: string; title: string }>;
  UNREGISTERED_OK: RegExp[];
  DOC_ROLES: string[];
  indexBlock: () => string;
  mapBlock: () => string;
  folderMapBlock: () => string;
  phaseBlock: () => string;
  sourceMapBlock: () => string;
  MOST_DOCUMENTS: number;
  markdownFiles: () => string[];
  deadReferences: (
    texts?: Array<[string, string]>,
  ) => Array<{ file: string; line: number; say: string }>;
  duplicates: () => Array<{ files: string[]; excerpt: string }>;
  inspect: () => {
    missing: string[];
    unregistered: string[];
    thin: string[];
    mistitled: Array<{ file: string; found: string; expected: string | null }>;
    duplicates: Array<{ files: string[]; excerpt: string }>;
    indexStale: boolean;
    mapStale: boolean;
    staleMaps: string[];
    countDrift: Array<{ file: string; kind: string; stated: number | null; actual: number }>;
    dead: Array<{ file: string; line: number; say: string }>;
    tooMany: number;
    ok: boolean;
  };
  capabilityCounts: () => Record<string, number>;
  countDrift: () => Array<{ file: string; kind: string; stated: number | null; actual: number }>;
  sync: () => string[];
};

const docs = require("../../scripts/docs-engine.cjs") as DocsEngine;
const contract = require("../../electron/friday-contract.cjs") as {
  PATHS: { path: string; kind: string; by?: string; floor?: boolean; retired?: boolean }[];
  classOf: (at: string) => { kind: string };
  PHASES: Record<string, string>;
  phaseTable: (
    phase: string,
    options: { source: boolean },
  ) => { path: string; kind: string; words: string; outside?: boolean }[];
};
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("documentation registry", () => {
  const report = docs.inspect();

  it("registers every Markdown document that exists in the checkout", () => {
    expect(report.unregistered, "unregistered documents").toEqual([]);
    expect(report.missing, "registered documents that do not exist").toEqual([]);
  });

  /**
   * Regression (v1.8.0 release): prepare/publish stage a transient
   * `release-notes.md` at the repo root, then run `npm test`. That scratch file
   * is not a registered document, so inspect() must ignore it.
   *
   * The file is also the GitHub Release body. This test must NEVER create or
   * overwrite that live path — doing so is what leaked `v0.0.0` into the
   * published v1.8.0 GitHub release.
   */
  it("ignores Main Safety Recovery records merged onto main", () => {
    // An earlier run: merging recovery/main-* brought
    // recovery/<timestamp>.md onto main and prepare's npm test failed this
    // registry. Those records stay in the tree; they are not product docs.
    expect(docs.UNREGISTERED_OK.some((rx) => rx.test("recovery/20261004T054914Z.md"))).toBe(true);
    expect(docs.UNREGISTERED_OK.some((rx) => rx.test("recovery/not-a-record.txt"))).toBe(false);
    expect(report.unregistered).not.toContain("recovery/20261004T054914Z.md");
  });

  it("does not flag a repo-root release-notes.md and never writes one", () => {
    expect(docs.UNREGISTERED_OK.some((rx) => rx.test("release-notes.md"))).toBe(true);
    const inspectSrc = read("scripts/docs-engine.cjs");
    const start = inspectSrc.indexOf("function inspect(");
    const end = inspectSrc.indexOf("function main(", start);
    expect(inspectSrc.slice(start, end)).not.toContain("writeFileSync");
    expect(read("core/__tests__/docs-registry.test.ts")).not.toMatch(
      /writeFileSync\(\s*scratch,\s*[\s\S]{0,160}v0\.0\.0/,
    );
    const fresh = docs.inspect();
    expect(fresh.unregistered, "transient release-notes.md must be ignored").not.toContain(
      "release-notes.md",
    );
  });

  it("keeps every registered document real, titled and non-trivial", () => {
    expect(report.thin, "documents below 400 characters").toEqual([]);
    expect(report.mistitled.map((m) => `${m.file}: ${m.found}`)).toEqual([]);
  });

  it("declares a unique purpose, topic and known section for each document", () => {
    const sections = new Set(docs.SECTIONS.map((s) => s.id));
    const answers = new Set<string>();
    const files = new Set<string>();
    for (const doc of docs.DOCUMENTS) {
      expect(sections.has(doc.section), `${doc.file}: unknown section`).toBe(true);
      expect(doc.answers.length, `${doc.file}: empty purpose`).toBeGreaterThan(20);
      expect(doc.topic.length, `${doc.file}: empty topic`).toBeGreaterThan(5);
      expect(answers.has(doc.answers), `${doc.file}: duplicate purpose`).toBe(false);
      expect(files.has(doc.file), `${doc.file}: registered twice`).toBe(false);
      const role = doc.role || "canonical";
      expect(docs.DOC_ROLES.includes(role), `${doc.file}: unknown role ${role}`).toBe(true);
      answers.add(doc.answers);
      files.add(doc.file);
    }
  });

  it("never repeats the same paragraph in two documents", () => {
    expect(report.duplicates.map((d) => `${d.files.join(" == ")} :: ${d.excerpt}`)).toEqual([]);
  });

  it("keeps the generated index and README map in sync with the registry", () => {
    expect(report.indexStale, "docs/README.md is stale - run `npm run docs:sync`").toBe(false);
    expect(report.mapStale, "README.md map is stale - run `npm run docs:sync`").toBe(false);
    expect(read("docs/README.md")).toContain(docs.indexBlock());
    expect(read("README.md")).toContain(docs.mapBlock());
  });

  it("regenerates idempotently, so a second sync changes nothing", () => {
    expect(docs.sync()).toEqual([]);
  });

  it("links every registered document from the generated index", () => {
    const index = read("docs/README.md");
    for (const doc of docs.DOCUMENTS) {
      if (doc.file === "README.md") continue;
      const target = path
        .relative(path.join(ROOT, "docs"), path.join(ROOT, doc.file))
        .split(path.sep)
        .join("/");
      expect(index, `${doc.file} is not linked from docs/README.md`).toContain(`(${target})`);
    }
  });

  it("names every registered document in the map of ARCHITECTURE.md, the list a reader is sent to", () => {
    const map = read("ARCHITECTURE.md").split("\n## 2. ")[1]?.split("\n## ")[0] ?? "";
    // The rulebook sends a reader here, and the map does not list the pages he comes from or the licence.
    const start = ["AGENTS.md", "README.md", "ARCHITECTURE.md", "LICENSE"];
    const absent = docs.DOCUMENTS.map((doc) => doc.file).filter(
      (file) => !start.includes(file) && !map.includes(`](${file})`),
    );
    expect(absent, "add a row to ARCHITECTURE.md, section 2").toEqual([]);
  });

  it("exposes the sync entry points the owner and the release engine use", () => {
    const pkg = JSON.parse(read("package.json")) as { scripts: Record<string, string> };
    expect(pkg.scripts["docs:sync"]).toContain("docs-engine.cjs");
    expect(pkg.scripts["docs:check"]).toContain("docs-engine.cjs");
    expect(read("scripts/release-engine.cjs")).toContain("docs-engine.cjs");
  });

  it("keeps the stated skill / tool / agent / plugin / workflow / module counts equal to the disk", () => {
    const counts = docs.capabilityCounts();
    for (const kind of ["Skills", "Tools", "Agents", "Plugins", "Workflows", "Modules"]) {
      expect(counts[kind], `${kind} counted from disk`).toBeGreaterThan(0);
    }
    // A stale number (or a reworded sentence the guard can no longer find) fails here.
    // Fix with `npm run docs:sync`; it also runs on every release.
    expect(docs.countDrift(), "stated counts that differ from the disk").toEqual([]);
    expect(report.countDrift).toEqual([]);
  });

  it("gives Claude Code a one-line import of AGENTS.md instead of a second copy", () => {
    expect(read("CLAUDE.md").trim()).toBe("@AGENTS.md");
    expect(read("AGENTS.md")).toContain("`CLAUDE.md`");
    const registered = new Set(docs.DOCUMENTS.map((doc) => doc.file));
    expect(registered.has("READMEFIRST.md")).toBe(false);
    expect(registered.has("AGENTS.md")).toBe(true);
  });

  it("AGENTS.md only points at repository paths that exist", () => {
    const text = read("AGENTS.md");
    const roots = "src|core|electron|kernel|scripts|config|docs|installer|builder|modules|agents";
    const refs = [...text.matchAll(new RegExp("`((?:" + roots + ")/[A-Za-z0-9_./-]+)`", "g"))]
      .map((m) => (m[1] ?? "").replace(/[.,]+$/, ""))
      .filter((rel) => !/[*<>{}]/.test(rel));
    const missing = refs.filter((rel) => !fs.existsSync(path.join(ROOT, rel)));
    expect(missing, "AGENTS.md references that do not exist").toEqual([]);
  });
});

/**
 * Where everything lies, for people and for tools: one table (PATHS), drawn into the documents. A reader must be able to
 * trust every line of it, so the maps are generated and nothing of the table is left out of them.
 */
describe("the maps of the folders", () => {
  const cellsOf = (line: string) =>
    line
      .split("|")
      .slice(1, -1)
      .map((cell) => cell.trim());

  it("stand in their documents as the contract says it", () => {
    expect(docs.inspect().staleMaps, "run `npm run docs:sync`").toEqual([]);
    expect(read("ARCHITECTURE.md")).toContain(docs.folderMapBlock());
    expect(read("docs/FRIDAY_STORAGE_CONTRACT.md")).toContain(docs.phaseBlock());
    expect(read("ARCHITECTURE.md")).toContain(docs.sourceMapBlock());
  });

  // The hosted kernel jobs repair the documents in a checkout without node_modules (scripts/heal-workspace.cjs).
  it("can be checked without node_modules, and an npm package missing beside the others is still a fault", () => {
    const run = (packages: boolean) =>
      spawnSync(
        process.execPath,
        [
          "-e",
          `const Module = require("node:module"), fs = require("node:fs"), load = Module._load;
           Module._load = function (name, ...rest) {
             if (/^[a-z@]/.test(name) && !Module.isBuiltin(name))
               throw Object.assign(new Error("Cannot find module " + name), { code: "MODULE_NOT_FOUND" });
             return load.call(this, name, ...rest);
           };
           const real = fs.existsSync;
           if (!${packages}) fs.existsSync = (at) => !/[\\\\/]node_modules$/.test(String(at)) && real(at);
           console.log(JSON.stringify(require("./scripts/docs-engine.cjs").inspect().staleMaps));`,
        ],
        { cwd: ROOT, encoding: "utf8" },
      );
    const without = run(false);
    expect(without.stdout.trim().split("\n").at(-1), without.stderr).toBe("[]");
    expect(run(true).stderr).toContain("Cannot find module js-yaml");
  });

  it("name every place of the table once, with the file that makes or uses it", () => {
    const rows = docs
      .folderMapBlock()
      .split("\n")
      .filter((line) => line.startsWith("| `"))
      .map(cellsOf);
    expect(rows.map(([place]) => place).sort()).toEqual(
      contract.PATHS.map((row) => `\`${row.path}\``).sort(),
    );
    const files = Object.fromEntries(rows.map((cells) => [cells[0], cells[4]]));
    for (const row of contract.PATHS)
      if (row.by) expect(files[`\`${row.path}\``], row.path).toBe(`\`${row.by}\``);
  });

  /** An AI tool reads the Repo map right after the rulebook: a folder it does not find there it would look for, or make again. */
  it("name in the Repo map every top folder that ships or that setup makes, and no other", () => {
    const map = read("ARCHITECTURE.md").split("Repo map\n")[1]?.split("\n## ")[0] ?? "";
    const rows = map
      .split("\n")
      .filter((line) => line.startsWith("| `"))
      .map(cellsOf)
      .map(([places = "", owns = ""]) => ({
        folders: [...places.matchAll(/`([^`/]+)\/`/g)].map((hit) => `${hit[1]}/`),
        owns,
      }));
    const named = rows.flatMap((row) => row.folders);
    const table = contract.PATHS.filter((row) => row.path.includes("/") && !row.retired);
    const top = (at: string) => `${at.split("/")[0]}/`;
    expect(new Set(named).size, "a folder stands twice").toBe(named.length);
    expect(named.filter((folder) => !table.some((row) => top(row.path) === folder))).toEqual([]);
    const needed = table.filter(
      (row) => ["source", "shipped", "program"].includes(row.kind) || row.floor,
    );
    expect(
      [...new Set(needed.map((row) => top(row.path)))].filter((at) => !named.includes(at)),
    ).toEqual([]);
    // The first word is the class: what the map calls his, no update may write.
    for (const { folders, owns } of rows)
      for (const folder of folders) {
        const { kind } = contract.classOf(`${folder}x`);
        const his = ["settings", "data", "custom", "download", "install"].includes(kind);
        if (owns.startsWith("His")) expect(his, folder).toBe(true);
        else if (owns.startsWith("Hers.")) expect(his, folder).toBe(false);
        if (owns.startsWith("Hers"))
          expect(
            needed.some((row) => top(row.path) === folder && !row.floor),
            folder,
          ).toBe(true);
      }
  });

  /** What the phase table of the document says about a place: its own line, a sort it belongs to, or the place around it. */
  it("say for each phase what happens to every place, and nothing the contract does not", () => {
    const sorts: Record<string, (row: { path: string; kind: string }) => boolean> = {
      "the files of the project in the root": (row) =>
        row.kind === "source" && !row.path.includes("/"),
      "every file and folder in `config/`": (row) =>
        row.kind === "shipped" && row.path.startsWith("config/"),
      "your settings files in `config/`": (row) =>
        row.kind === "settings" && /^config\/[^/]+$/.test(row.path),
      "the records in the root": (row) =>
        row.kind === "generated" && /^[^/]+\.json$/.test(row.path),
    };
    const parts = docs.phaseBlock().split(/^\*\*(.+)\*\*$/m);
    for (const [phase, title] of Object.entries(contract.PHASES)) {
      const text = parts[parts.indexOf(title) + 1] ?? "";
      const said = text
        .split("\n")
        .filter((line) => line.startsWith("| ") && !/^\| (?:---|What happens)/.test(line))
        .map(cellsOf) as [string, string][];
      const lineOf = (row: { path: string; kind: string; outside?: boolean }) =>
        said
          .filter(
            ([, places]) =>
              places.split(", ").includes(`\`${row.path}\``) ||
              (row.path === "*" && places.includes("every name FRIDAY does not know")) ||
              Object.entries(sorts).some(
                ([words, is]) => !row.outside && is(row) && places.includes(words),
              ),
          )
          .map(([outcome]) => outcome);
      for (const row of contract.phaseTable(phase, { source: true })) {
        let found = lineOf(row);
        const names = row.path.split("/").filter(Boolean);
        for (let n = names.length - 1; n > 0 && !found.length && !row.outside; n -= 1)
          found = lineOf({ path: `${names.slice(0, n).join("/")}/`, kind: "" });
        expect(found, `${phase}: ${row.path}`).toEqual([
          `${row.outside ? "outside the root: " : ""}${row.words}`,
        ]);
      }
    }
  });

  it("leaves the owner's own notes alone: a Markdown file in a folder of his is no document of the project", () => {
    const files = docs.markdownFiles();
    expect(files).toContain("docs/FRIDAY_STORAGE_CONTRACT.md");
    expect(
      files.filter((rel) => /^(?:projects|library|memory|models|runtime|cache)\//.test(rel)),
    ).toEqual([]);
  });
});

/** A document that names something which is gone sends a reader, and every AI tool, the wrong way. */
describe("what the documents point at", () => {
  const found = (text: string, file = "docs/FRIDAY_MCP.md") =>
    docs.deadReferences([[file, text]]).map(({ line, say }) => `${line}: ${say}`);

  it("is there: every link, heading, section, file, npm script and test", () => {
    expect(docs.inspect().dead.map((d) => `${d.file}:${d.line} ${d.say}`)).toEqual([]);
  });

  it("is named with its line and what to do when it is not there", () => {
    const text = [
      "# One",
      "## 1. First",
      "[gone](GONE.md) and [no heading](../INSTALL.md#nowhere) and [none here](#second)",
      "see section 7, and [install](../INSTALL.md), section 99.9",
      "`electron/gone.cjs`, `electron\\also-gone.cjs:12` and `core/__tests__/gone.test.ts`",
      "`gone-by-name.test.ts`",
      "```",
      "npm run gone:script",
      "```",
    ].join("\n");
    const said = found(text);
    expect(said).toHaveLength(10);
    for (const part of [
      '3: the link "GONE.md" leads to no file',
      '3: INSTALL.md has no heading "#nowhere"',
      '3: docs/FRIDAY_MCP.md has no heading "#second"',
      "4: docs/FRIDAY_MCP.md has no section 7",
      "4: INSTALL.md has no section 99.9",
      "5: electron/gone.cjs does not exist",
      "5: electron/also-gone.cjs does not exist",
      "5: core/__tests__/gone.test.ts does not exist",
      "6: no file is named gone-by-name.test.ts",
      '8: package.json has no script "gone:script"',
    ])
      expect(
        said.filter((line) => line.startsWith(part)),
        part,
      ).toHaveLength(1);
  });

  it("is left alone when it is an example, a place on the owner's PC, or written by the release", () => {
    const text = [
      "# One",
      "## \u{1F9ED} The `main.cjs` part & more",
      "## Twice",
      "## Twice",
      "[a](#-the-maincjs-part--more) [b](#twice-1) [c](https://example.org/x#y) [d](FRIDAY_MCP.md)",
      "`skills/<id>/skill.json`, `releases/notes/vX.Y.Z.md`, `scripts/*.cjs`, `npm run <name>`",
      "`logs/main.log`, `cache\\stt`, `config/kernel.yaml.bak`, `runtime/readiness.json`, `index.mjs`",
      "```",
      "electron/gone.cjs, section 9 and [x](gone.md) in a code block",
      "```",
      "<!-- docs-engine: generated map. Edit scripts/docs-engine.cjs, not this. -->",
      "| `electron/gone.cjs` | [x](gone.md) |",
      "<!-- docs-engine: end generated map -->",
      "## 9. What is new in 9.9.9.9",
      "[notes](releases/notes/v9.9.9.9.md) for `electron/gone.cjs`",
    ].join("\n");
    expect(found(text)).toEqual([]);
  });

  it("does not change with a version: the release engine and the bots can write a new one at any time", () => {
    const now = JSON.parse(read("config/friday-version.json")) as {
      major: number;
      minor: number;
      patch: number;
      revision: number;
    };
    const version = [now.major, now.minor, now.patch, now.revision].join(".");
    const next = docs.DOCUMENTS.filter(
      (doc) => doc.file.endsWith(".md") && doc.file !== "CHANGELOG.md",
    ).map((doc): [string, string] => [doc.file, read(doc.file).replaceAll(version, "97.98.99.96")]);
    expect(next.some(([, text]) => text.includes("97.98.99.96"))).toBe(true);
    expect(docs.deadReferences(next).map((d) => `${d.file}:${d.line} ${d.say}`)).toEqual([]);
  });

  it("holds the agreed set: one more document is the owner's decision, not a side effect", () => {
    expect(docs.DOCUMENTS.length).toBeLessThanOrEqual(docs.MOST_DOCUMENTS);
    expect(docs.inspect().tooMany).toBe(0);
    expect(docs.MOST_DOCUMENTS).toBe(25);
  });
});
