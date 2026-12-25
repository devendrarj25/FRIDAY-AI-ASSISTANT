/**
 * An added tool written as several ES module files: it is imported, read for its tier in every file, checked and run in the
 * same sandbox under the same limits as any other, pinned, exported and imported again. Plus the ways only a module could
 * hide what it loads.
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const require_ = createRequire(import.meta.url);
type Json = any;
const toolPack = require_("../../electron/tool-pack.cjs") as Json;
const lifecycle = require_("../../electron/tool-lifecycle.cjs") as Json;
const capabilities = require_("../../electron/capabilities.cjs") as Json;
const tools = require_("../../electron/tools.cjs") as Json;
const importer = require_("../../electron/importer.cjs") as Json;
const verifier = require_("../../electron/capability-verify.cjs") as Json;
const engines = require_("../../electron/sandbox-engines.cjs") as Json;

let base = "";
let root = "";
let roots: Json = {};
beforeEach(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), "friday-tool-esm-"));
  root = path.join(base, "FRIDAY data");
  fs.mkdirSync(root);
  roots = { appRoot: null, workspaceRoot: root };
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(base, { recursive: true, force: true });
});

const manifest = (extra: Json = {}) =>
  JSON.stringify({
    schema: 2,
    name: "Module kit",
    version: "1.0.0",
    category: "custom",
    description: "Changes words.",
    actions: {
      go: {
        risk: "safe",
        params: {
          type: "object",
          additionalProperties: false,
          properties: { text: { type: "string" } },
        },
        example: { text: "example" },
      },
    },
    ...extra,
  });
function folder(name: string, files: Record<string, string>) {
  const dir = path.join(base, name);
  for (const [file, data] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), data);
  }
  return dir;
}
/** The import the Tools page runs: scan, collect, heal twice, install, check. */
async function importFrom(source: string) {
  const scan = await importer.scanImport({ root, source });
  expect(scan.ok, scan.error).toBe(true);
  const collected = toolPack.collectToolPacksFromDir(scan.contentRoot);
  const prepared = toolPack.prepareToolsOnly(toolPack.prepareToolsOnly(collected.packs).packs);
  const written = capabilities.installPack(roots, prepared.packs[0], "tools", {});
  expect(written.ok, written.error).toBe(true);
  const dir = capabilities.packPath(root, written.id);
  const tested = await verifier.verifyCapability(
    { root },
    { id: written.id, tree: "tools", dir },
    { allowInstall: false },
  );
  const marked = capabilities.markVerified(roots, written.id, tested);
  return { id: written.id as string, dir, tested, marked };
}
const go = (id: string, text = "hi"): Promise<Json> => tools.invoke(roots, `${id}#go`, { text });
const ENTRY = `import { readFileSync } from "node:fs";
import { up } from "./lib/up.mjs";
const { end } = JSON.parse(readFileSync(new URL("./data/end.json", import.meta.url), "utf8"));
export async function run(input, ctx) {
  return { ok: true, action: ctx.action, text: up(input.text) + end };
}
`;
const KIT = {
  "tool.json": manifest({ entry: "index.mjs" }),
  "index.mjs": ENTRY,
  "lib/up.mjs":
    'import end from "./more/space.mjs";\nexport const up = (t) => end(t.toUpperCase());\n',
  "lib/more/space.mjs": "export default (text) => text.trim();\n",
  "data/end.json": '{"end":"!"}',
};

describe("a tool of several module files", () => {
  it("is imported, checked, run, pinned, exported, imported again and copied", async () => {
    const { id, dir, tested, marked } = await importFrom(folder("kit", KIT));
    expect(tested.ok, JSON.stringify(tested)).toBe(true);
    expect(marked.enabledActions).toEqual(["go"]);
    expect(fs.readFileSync(path.join(dir, "index.mjs"), "utf8")).toBe(ENTRY);
    expect(fs.existsSync(path.join(dir, "index.cjs"))).toBe(false);
    expect(lifecycle.readPack(id, roots)).toMatchObject({ language: "js", code: ENTRY });
    expect((await go(id)).value).toEqual({ ok: true, action: "go", text: "HI!" });
    // Every run starts from nothing: no state of the run before is left.
    expect((await go(id, "two")).value.text).toBe("TWO!");

    const zip = path.join(base, "kit.zip");
    expect(await lifecycle.exportPack(id, zip, roots)).toMatchObject({ ok: true });
    const copy = lifecycle.duplicatePack(id, "Second kit", roots);
    expect(copy.ok, copy.error).toBe(true);
    expect(fs.existsSync(path.join(capabilities.packPath(root, copy.id), "index.mjs"))).toBe(true);

    fs.appendFileSync(path.join(dir, "lib", "up.mjs"), "// edited\n");
    expect(await go(id)).toMatchObject({ ok: false, changed: true });
    expect(capabilities.uninstallPack(roots, id).ok).toBe(true);
    const again = await importFrom(zip);
    expect((await go(again.id)).value.text).toBe("HI!");
  });

  it('works with "type": "module", an entry in a folder, a default export and a wait at the top', async () => {
    const typed = await importFrom(
      folder("typed", {
        "tool.json": manifest({ name: "Typed kit", entry: "index.js" }),
        "package.json": '{"type":"module","main":"index.js"}',
        "index.js":
          'import { up } from "./lib/up.js";\nconst end = await Promise.resolve("?");\nexport default { run: (input) => ({ ok: true, text: up(input.text) + end }) };\n',
        "lib/up.js": "export const up = (text) => text.toUpperCase();\n",
      }),
    );
    expect(typed.tested.ok, JSON.stringify(typed.tested)).toBe(true);
    expect((await go(typed.id)).value.text).toBe("HI?");

    const deep = await importFrom(
      folder("deep", {
        "tool.json": manifest({ name: "Deep kit", entry: "src/main.mjs" }),
        "src/main.mjs":
          'import { up } from "./up.js";\nimport old from "./old.cjs";\nexport default async (input) => ({ ok: true, text: up(input.text) + old.end });\n',
        "src/up.js": "export const up = (text) => text.toUpperCase();\n",
        "src/old.cjs": 'module.exports = { end: "." };\n',
      }),
    );
    expect(deep.tested.ok, JSON.stringify(deep.tested)).toBe(true);
    expect((await go(deep.id)).value.text).toBe("HI.");
  });

  it("tries a module the owner writes on the page without installing it", async () => {
    const files = [{ path: "lib/up.mjs", content: "export const up = (t) => t.toUpperCase();" }];
    const code =
      'import { up } from "./lib/up.mjs";\nexport const run = (input) => ({ ok: true, text: up(input.text) });\n';
    expect(await tools.verifyCandidate(root, { code, files, sample: { text: "a" } })).toMatchObject(
      {
        ok: true,
        value: { text: "A" },
        derivedRisk: "safe",
      },
    );
    const none = await tools.verifyCandidate(root, { code: "export {};\n", sample: {} });
    expect(none.ok).toBe(false);
  });

  it("keeps CommonJS as it was, also when it only talks about imports", () => {
    const cjs =
      'const text = `\nimport a from "b";\nexport default a;\n`;\nmodule.exports = { run: () => text };\n';
    expect(toolPack.isModuleCode(cjs)).toBe(false);
    expect(toolPack.packFileSet({ code: cjs }).entry).toBe("index.cjs");
    const single = toolPack.healToolPack({
      id: "one",
      tree: "tools",
      actions: { go: { risk: "safe" } },
      code: "export function run() { return 1; }",
    });
    expect(single.pack).toMatchObject({ entry: "index.cjs" });
    expect(toolPack.isModuleCode("#!/usr/bin/env node\nmodule.exports = 1;")).toBe(false);
  });
});

describe("the limits of a run hold a module too", () => {
  const files = (more: string) => ({
    ...KIT,
    "index.mjs": `import { act } from "./lib/act.mjs";\nexport const run = async (input) => input.text === "example" ? { ok: true } : act();\n`,
    "lib/act.mjs": more,
  });

  it("starts no program and writes nowhere else, whatever the reading missed", async () => {
    // The limits of the guarded process are tested, also on a machine that has a container engine.
    vi.spyOn(engines, "ensureSelected").mockResolvedValue({ id: "process", isolated: false });
    const outside = path.join(base, "outside.txt");
    // The names are glued together from data, which no reading of the code sees.
    const { id, marked } = await importFrom(
      folder("hidden", {
        ...files(
          `import names from "../data/names.json" with { type: "json" };
const make = (() => {})[names.maker];
export const act = async () => {
  const load = make("n", names.load);
  const said = [];
  try { load(names.disk)[names.put](names.file, "x"); said.push("wrote"); } catch (e) { said.push(e.code); }
  try { const r = load(names.programs)[names.start](names.node, ["-v"]); if (r.error) throw r.error; said.push("ran"); } catch (e) { said.push(e.code); }
  return { ok: true, said };
};
`,
        ),
        "data/names.json": JSON.stringify({
          maker: "constructor",
          load: "return process.getBuiltinModule(n)",
          disk: "node:fs",
          put: "writeFileSync",
          programs: "node:child_process",
          start: "spawnSync",
          file: outside,
          node: process.execPath,
        }),
      }),
    );
    expect(marked.enabledActions).toEqual(["go"]);
    expect((await go(id)).value.said).toEqual(["ERR_ACCESS_DENIED", "ERR_ACCESS_DENIED"]);
    expect(fs.existsSync(outside)).toBe(false);
  });

  it("asks no name server for a tool that is not let on the internet", async () => {
    const pack = {
      manifest: { permissions: [] },
      entry: "index.mjs",
      language: "js",
      derived: "exec",
      files: [
        {
          path: "index.mjs",
          data: Buffer.from(
            'import { lookup } from "node:dns";\nexport const run = () => { lookup("localhost", () => {}); return { ok: true }; };\n',
          ),
        },
      ],
    };
    const done = await lifecycle.runPack({
      root,
      pack,
      calls: [{ name: "go", input: {}, ctx: {} }],
      timeoutMs: 30_000,
    });
    expect(done.ok).toBe(false);
    expect(done.output).toMatch(/did not ask for the internet/);
  });
});

describe("a module cannot hide what it loads", () => {
  const tier = (code: string, more: Json[] = []) =>
    toolPack.derivePackRisk([{ path: "index.mjs", data: code }, ...more], []);

  it("rates every way out of the tool, or to a program, as exec", () => {
    for (const code of [
      'import { spawn as s } from "node:child_process";',
      'export { spawn } from "node:child_process";',
      'import p from "node:process";',
      'import * as t from "node:test";',
      'import cp from "child\\x5fprocess";',
      'import"../../outside.mjs";',
      'import a from/* */"../../outside.mjs";',
      'import a from // why\n"../../outside.mjs";',
      'import a from\n// why\n"../../outside.mjs";',
      'const s = "/*"; import a from/* */"../../outside.mjs";',
      'import a from "some-package";',
      `import a from "data:text/javascript,${"a".repeat(400)}";`,
      'import a from "./notes?.mjs";',
      'import a from "./n%6ftes.mjs";',
      'import a from "./notes.txt";',
    ])
      expect(tier(code), code).toBe("exec");
    expect(tier('import a from "./notes";', [{ path: "notes", data: "x" }])).toBe("exec");
  });

  it("rates writing under another name, in this file or the next, as write", () => {
    for (const code of [
      'import { writeFileSync as w } from "node:fs";\nw("a", "b");',
      'import { "writeFileSync" as w } from "node:fs";\nw("a", "b");',
      'import * as f from "node:fs";\nObject.values(f)[3]("a");',
      '// import x\nimport f from "node:fs";\nconst { writeFileSync: w } = f;\nw("a", "b");',
      'export * from "node:fs";',
      'export { writeFileSync as w } from "node:fs";',
      'import f from "node:fs";\nexport const g = f;',
      'import f from "node:fs";\nexport default f;',
      'const f = require("fs"); module.exports = f;',
      'module.exports = require("fs");',
      'import { DatabaseSync } from "node:sqlite";',
    ])
      expect(tier(code), code).toBe("write");
  });

  it("keeps ordinary module code safe, and reads a file made to slow it down in moments", () => {
    expect(tier(ENTRY)).toBe("safe");
    expect(
      tier(
        'import fs, { existsSync } from "node:fs";\nimport path from "node:path";\nexport const text = fs.readFileSync(path.join("a"), "utf8");\nexport default existsSync("a");',
      ),
    ).toBe("safe");
    const started = Date.now();
    for (const text of ["import ", "export{", "export * ", "from ", 'from "', "\n;"]) {
      tier(text.repeat(40_000));
      toolPack.isModuleCode(text.repeat(40_000));
    }
    expect(Date.now() - started).toBeLessThan(10_000);
  });
});
