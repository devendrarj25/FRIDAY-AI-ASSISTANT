/** `npm run where`: a path or some words lead to the owner, the tests, the documents and the lock, from the live sources. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

type Found = Record<
  | "routes"
  | "nearRoutes"
  | "features"
  | "near"
  | "shipped"
  | "places"
  | "headings"
  | "files"
  | "tests"
  | "code",
  string[]
>;
type At = {
  exists: boolean;
  kind: string;
  usedFrom: string;
  update: string;
  locks: string[];
  code: string[];
  tests: string[];
  documents: string[];
};
type Options = { root?: string };
const where = createRequire(import.meta.url)("../../scripts/where.cjs") as {
  wherePath: (rel: string, options?: Options) => At;
  whereWords: (words: string[], options?: Options) => Found;
  describe: (args: string[], options?: Options) => string;
};

let root = "";
const write = (file: string, text: string) => {
  fs.mkdirSync(path.join(root, path.dirname(file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), text);
};

beforeAll(() => {
  // A small repository of its own: the answers never depend on this checkout or its history.
  root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-where-"));
  write("electron/lamp.cjs", "module.exports = {};\n");
  write("electron/main.cjs", 'require("./lamp.cjs");\n');
  write("electron/lamplight.cjs", "// no word of the other\n");
  write("kernel/dose.py", "x = 1\n");
  write("kernel/main.py", "from kernel.dose import x\n");
  write("kernel/undose.py", "y = 1\n");
  write("core/__tests__/lamp.test.ts", 'import "../../electron/lamp.cjs";\n');
  write("SECURITY.md", "# Layers\n\n## The lamp\n\n`electron/lamp.cjs`\n");
  write("config/cmd-chain-lock.json", '{ "files": { "electron/lamp.cjs": "0" } }\n');
  write(
    "ARCHITECTURE.md",
    "## 3. Which file owns what work\n\n| Signal | Owner |\n| --- | --- |\n| lamp, light | `electron/lamp.cjs` |\n\n" +
      "## Rules\n\n| Rule | Text |\n| --- | --- |\n| lamp rule | no owner |\n",
  );
  write("src/room.ts", 'export const title = "Quiet corner";\n');
  write(
    "tools/home/bulb/tool.json",
    '{ "id": "home.bulb", "actions": { "dim": { "phrases": ["soften {x}"] }, "off": {} } }\n',
  );
  write("tools/home/fan/tool.json", '{ "id": "home.fan", "actions": {} }\n');
  write("core/__tests__/bulb.test.ts", 'use("bulb");\n');
  write("core/__tests__/fan.test.ts", 'read("tool.json"); use("bulbous");\n');
  write(
    "docs/FRIDAY_FEATURES.md",
    "| Feature | File | Test |\n| --- | --- | --- |\n| Quiet room | mentions a lamp | t |\n" +
      "| Lamp switching | `electron/lamp.cjs` | `lamp.test.ts` |\n| lamp idea | ADOPT | because |\n",
  );
  execFileSync("git", ["init", "-q"], { cwd: root });
  execFileSync("git", ["add", "-A"], { cwd: root });
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }));

describe("npm run where", () => {
  it("says of a file who names it, what tests it, what documents it and which lock lists it", () => {
    const at = where.wherePath("electron/lamp.cjs", { root });
    expect(at).toMatchObject({ exists: true, kind: "source", update: "replace" });
    expect(at.code).toEqual(["electron/main.cjs"]);
    expect(at.tests).toEqual(["core/__tests__/lamp.test.ts"]);
    expect(at.documents).toContain("SECURITY.md");
    expect(at.locks).toEqual(["config/cmd-chain-lock.json"]);
    expect(where.wherePath("kernel/dose.py", { root }).code).toEqual(["kernel/main.py"]);
  });

  it("knows a place of the owner that is not in the repository, and searches nothing for it", () => {
    const at = where.wherePath("memory/notes.json", { root });
    expect(at).toMatchObject({ exists: false, kind: "data", update: "keep", code: [], tests: [] });
    expect(at.usedFrom).toBeTruthy();
    expect(where.wherePath("a name nobody listed/x", { root }).kind).toBe("unknown");
  });

  it("finds words in the route table, the features, the headings and the files, the name of a row first", () => {
    const found = where.whereWords(["lamps"], { root });
    // The rules of the same document are no owners.
    expect(found.routes).toEqual(["lamp, light -> `electron/lamp.cjs`"]);
    expect(found.features.map((row) => row.split(" | ")[0])).toEqual([
      "Lamp switching",
      "Quiet room",
    ]);
    expect(found.headings).toEqual(["SECURITY.md:3 ## The lamp"]);
    expect(found.files).toContain("electron/lamp.cjs");
    expect(found.tests).toEqual(["core/__tests__/lamp.test.ts"]);
    expect(where.whereWords(["lamp", "switch"], { root }).features).toHaveLength(1);
  });

  it("calls a near row near, and says plainly when nothing fits", () => {
    const found = where.whereWords(["lamp", "volcano"], { root });
    expect(found.features).toEqual([]);
    expect(found.near[0]).toContain("Lamp switching");
    expect(where.describe(["lamp", "volcano"], { root })).toContain("not all words");
    expect(where.describe(["volcano"], { root })).toMatch(/^Nothing has all these words/);
    expect(found.nearRoutes).toEqual(["lamp, light -> `electron/lamp.cjs`"]);
    expect(where.describe(["lamp"], { root })).toContain(
      "Lamp switching\n    file: electron/lamp.cjs\n    test: lamp.test.ts",
    );
    expect(where.describe([".\\electron\\lamp.cjs"], { root })).toContain(
      "LOCKED:  config/cmd-chain-lock.json",
    );
  });

  it("finds the action of a shipped item, the words in the code, and the tests of one item only", () => {
    for (const words of [["soften"], ["bulb", "soften"]])
      expect(where.whereWords(words, { root }).shipped).toEqual(["tools/home/bulb/tool.json: dim"]);
    expect(where.whereWords(["corner", "quiet"], { root }).code).toEqual(["src/room.ts (1)"]);
    expect(where.wherePath("tools/home/bulb/tool.json", { root }).tests).toEqual([
      "core/__tests__/bulb.test.ts",
    ]);
    // No hash lock is not "free to change".
    expect(where.describe(["kernel/dose.py"], { root })).toContain("locked by the rulebook");
  });

  it("the real route table names only files and folders that are there", () => {
    const repo = path.resolve(import.meta.dirname, "../..");
    const table = fs
      .readFileSync(path.join(repo, "ARCHITECTURE.md"), "utf8")
      .split(/^## 3\. Which file owns what work$/m)[1]!
      .split(/^## /m)[0]!;
    const named = [...table.matchAll(/`([\w.-]+\/[\w./-]+|[\w-]+\.yml)`/g)].map((hit) => hit[1]!);
    expect(named.length).toBeGreaterThan(80);
    expect(named.filter((file) => !fs.existsSync(path.join(repo, file)))).toEqual([]);
    const tests = [...table.matchAll(/^\|.*?tests? (`[^|;]*)/gm)].flatMap((row) =>
      [...row[1]!.matchAll(/`([\w-]+)`/g)].map((hit) => hit[1]!),
    );
    expect(
      tests.filter((name) => !fs.existsSync(path.join(repo, `core/__tests__/${name}.test.ts`))),
    ).toEqual([]);
  });
});
