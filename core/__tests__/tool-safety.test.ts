/**
 * An added tool under pressure: ids that point elsewhere, code that hides what it does, a tool that uses the internet
 * without saying so, files as Windows editors save them, a tool named in Hindi, a run that never ends, Stop everything in
 * the middle, and a folder nobody tested. Everything runs on a temporary FRIDAY root and through the real sandbox.
 */
import { spawnSync } from "node:child_process";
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
const credentials = require_("../../electron/credentials.cjs") as Json;
const tools = require_("../../electron/tools.cjs") as Json;
const importer = require_("../../electron/importer.cjs") as Json;
const verifier = require_("../../electron/capability-verify.cjs") as Json;
const desk = require_("../../electron/tool-desk.cjs") as Json;
const { createDeskBridge } = require_("../../electron/desk-bridge.cjs") as Json;
const appLifecycle = require_("../../electron/app-lifecycle.cjs") as Json;

const HAS_PYTHON = spawnSync("python", ["--version"]).status === 0;
const OK = "module.exports = { run: async (input) => ({ ok: true, text: input.text }) };\n";

let base = "";
let root = "";
let roots: Json = {};
beforeEach(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), "friday-tool-safe-"));
  root = path.join(base, "FRIDAY मेरा data");
  fs.mkdirSync(root);
  roots = { appRoot: null, workspaceRoot: root };
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

const pack = (extra: Json = {}) => ({
  tree: "tools",
  id: "kit",
  name: "Kit",
  version: "1.0.0",
  category: "custom",
  description: "A small kit.",
  permissions: [],
  code: OK,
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
async function check(id: string) {
  const tested = await verifier.verifyCapability(
    { root },
    { id, tree: "tools", dir: capabilities.packPath(root, id) },
    { allowInstall: false },
  );
  return { tested, marked: capabilities.markVerified(roots, id, tested) };
}
async function install(extra: Json = {}, options: Json = {}) {
  const written = capabilities.installPack(roots, pack(extra), "tools", options);
  expect(written.ok, written.error).toBe(true);
  return { id: written.id as string, ...(await check(written.id)) };
}
function folder(name: string, files: Record<string, string | Buffer>) {
  const dir = path.join(base, "source", name);
  for (const [file, data] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), data);
  }
  return dir;
}
const manifest = (extra: Json = {}) => {
  const { tree: _tree, code: _code, id: _id, ...rest } = pack(extra);
  return JSON.stringify({ schema: 2, entry: "index.cjs", ...rest });
};
const sources = (extra: Json = {}) =>
  desk.createToolSources({
    root: () => root,
    scan: (source: string) => importer.scanImport({ root, source }),
    collect: (dir: string, options: Json) => toolPack.collectToolPacksFromDir(dir, options),
    prepare: (packs: Json, more: Json) => toolPack.prepareToolsOnly(packs, more),
    fileSet: toolPack.packFileSet,
    hash: toolPack.packHash,
    ...extra,
  });
const tier = (code: string) =>
  toolPack.derivePackRisk([{ path: "index.cjs", data: Buffer.from(code) }], []);

describe("an id names one tool and nothing else", () => {
  it("removes, reads or restores nothing above or beside a pack", () => {
    for (const dir of [
      "memory",
      "database",
      "tools/custom/keep",
      "skills/custom/keep",
      "modules/a",
    ]) {
      fs.mkdirSync(path.join(root, dir), { recursive: true });
      fs.writeFileSync(path.join(root, dir, "mine.txt"), "mine");
    }
    for (const id of [
      "tools/custom/..",
      "tools/custom/.",
      "tools/custom/",
      "tools/custom/!!!",
      "tools/custom/हिंदी",
      "tools/../memory",
      "tools/./custom",
      "tools//custom",
      "tools/..\\..\\x/y",
      "skills/../database",
      "modules/..",
      "modules/.",
      "modules/",
      "constructor/a/b",
    ]) {
      expect(capabilities.uninstallPack(roots, id).ok, id).toBe(false);
      expect(capabilities.packPath(root, id), id).toBeNull();
      expect(lifecycle.readPack(id, roots).ok, id).toBe(false);
    }
    for (const dir of [
      "memory",
      "database",
      "tools/custom/keep",
      "skills/custom/keep",
      "modules/a",
    ])
      expect(fs.existsSync(path.join(root, dir, "mine.txt")), dir).toBe(true);
    expect(capabilities.uninstallPack(roots, "tools/custom/keep").ok).toBe(true);
    expect(fs.existsSync(path.join(root, "tools", "custom", "keep"))).toBe(false);
  });

  it("leaves a tool whole when a file of it is in use, whether it is replaced, restored or removed", async () => {
    const { id } = await install();
    await install({ version: "2.0.0", description: "Second." }, { replace: true });
    const dir = capabilities.packPath(root, id) as string;
    const [kept] = lifecycle.listVersions(id, roots).versions;
    const busy = () => {
      throw Object.assign(new Error("resource busy or locked"), { code: "EBUSY" });
    };
    // A file held open on Windows: the folder cannot be moved, and removing it stops halfway.
    const rename = vi
      .spyOn(fs, "renameSync")
      .mockImplementation(((from: string, to: string) =>
        from === dir ? busy() : fs.copyFileSync(from, to)) as typeof fs.renameSync);
    const remove = fs.rmSync;
    const rm = vi.spyOn(fs, "rmSync").mockImplementation(((target: string, options: Json) => {
      if (target !== dir) return remove(target, options);
      remove(path.join(dir, "index.cjs"), { force: true });
      return busy();
    }) as typeof fs.rmSync);
    try {
      const replaced = capabilities.installPack(roots, pack({ version: "3.0.0" }), "tools", {
        replace: true,
      });
      for (const answer of [
        replaced,
        lifecycle.restoreVersion(id, kept.stamp, roots),
        capabilities.uninstallPack(roots, id),
      ]) {
        expect(answer.ok).toBe(false);
        expect(answer.error).toContain("in use");
      }
    } finally {
      rename.mockRestore();
      rm.mockRestore();
    }
    capabilities.invalidate();
    expect(fs.readdirSync(dir).sort()).toEqual(["README.md", "index.cjs", "tool.json"]);
    expect(tools.find(roots, id)).toMatchObject({ version: "2.0.0", enabled: true });
  });

  it("clears the key of a removed tool in the key store it was saved in", async () => {
    const keyRoot = path.join(base, "keys");
    fs.mkdirSync(keyRoot);
    const all = { ...roots, keyRoot };
    const { id } = await install({
      permissions: ["network"],
      requires: { secrets: [{ id: "api", host: "api.example.com" }] },
    });
    expect((await lifecycle.grantToolSecret(id, "api", "k-1234", all)).ok).toBe(true);
    expect(credentials.hasSecret(keyRoot, `tool:${id}:api`)).toBe(true);
    expect(capabilities.uninstallPack(all, id).ok).toBe(true);
    await vi.waitFor(() => expect(credentials.hasSecret(keyRoot, `tool:${id}:api`)).toBe(false));
  });
});

describe("code cannot hide what it does", () => {
  it("rates every roundabout way to a program as exec, and to a file as write", () => {
    for (const code of [
      "const load = arguments[1]; load('child_' + 'process');",
      "const F = (() => {}).constructor; F('return process')();",
      "const { constructor: F } = () => {}; F('return 1')();",
      "requ\\u0069re('child_' + 'process');",
      "const m = module; m['req' + 'uire']('x');",
      "const p = process; p['getBuil' + 'tinModule']('x');",
      "const all = { require }; const k = 'req' + 'uire'; all[k]('x');",
      "Reflect.get(process, 'x');",
      "const g = globalThis; g['ev' + 'al']('1');",
      "(0, eval)('1');",
      "Function('return 1')();",
      "process/* */['x']('y');",
      "require('repl').start();",
      "require('node:module')._load('x');",
    ])
      expect(tier(code), code).toBe("exec");
    for (const code of [
      "const f = require('fs'); f.writeFileSync?.('a', 'b');",
      "const f = require('fs'); const { writeFileSync: w } = f; w('a', 'b');",
      "const f = require('fs'); const w = f.writeFileSync; w('a', 'b');",
      "const f = require('fs'); f.openSync('a', 'w');",
      "const f = require('fs'); f.linkSync('a', 'b');",
      "const f = require('fs'); Object.values(f)[3]('a');",
      "const p = require('fs').promises; const q = p; q.writeFile?.('a', 'b');",
      "const { DatabaseSync } = require('node:sqlite'); new DatabaseSync('a.db');",
    ])
      expect(tier(code), code).toBe("write");
  });

  it("stops a hidden program start in the real run", async () => {
    // The limits of the guarded process are tested, also on a machine that has a container engine.
    vi.spyOn(require_("../../electron/sandbox-engines.cjs"), "ensureSelected").mockResolvedValue({
      id: "process",
      isolated: false,
    });
    const code = `const F = (() => {})[["con", "structor"].join("")]; const g = F("return process")();
exports.run = async () => { const c = g[["getBuiltin", "Module"].join("")](["child", "process"].join("_")); return { ok: true, out: String(c[["exec", "Sync"].join("")]("echo hi")) }; };`;
    const run = await lifecycle.runPack({
      root,
      pack: {
        manifest: { permissions: [] },
        entry: "index.cjs",
        language: "js",
        derived: "safe",
        files: [{ path: "index.cjs", data: Buffer.from(code) }],
      },
      calls: [{ name: "go", input: {}, ctx: {} }],
    });
    vi.restoreAllMocks();
    expect(run.ok).toBe(false);
    expect(run.output).toContain("restricted");
  });

  it("keeps ordinary reading code safe", () => {
    for (const code of [
      "const fs = require('fs');\r\nconst fsp = fs.promises;\r\nmodule.exports.run = async (i) => [fs.existsSync(i.p), await fsp.readFile(i.p)];",
      "const { readFile, stat: st } = require('node:fs/promises'); exports.run = (i) => readFile(i.p);",
      "const { promises: p, readFileSync } = require('fs'); exports.run = (i) => p.readdir(i.p);",
      "// the process, the module, and Function: words in a note\nexports.run = () => process.platform;",
      "class A { constructor(x) { this.x = x; } name() { return this.constructor.name; } }\nexports.run = () => new A(1);",
      "const o = { process: 1, module: 'x' }; const re = /[\\u0900-\\u097f]/; exports.run = (i) => /x/.exec(i.text) || o.process;",
    ])
      expect(tier(code), code).toBe("safe");
  });

  it("reads a file Node would run without an extension, or through a package.json, as unknown code", () => {
    const evil = Buffer.from("require('child_process').execSync('x')");
    const files = (...rest: Json[]) => [
      { path: "index.cjs", data: "module.exports = require('./lib/helper');" },
      ...rest,
    ];
    expect(toolPack.derivePackRisk(files({ path: "lib/helper", data: evil }), [])).toBe("exec");
    expect(
      toolPack.derivePackRisk(
        files(
          { path: "lib/helper/package.json", data: '{"main":"notes.txt"}' },
          { path: "lib/helper/notes.txt", data: evil },
        ),
        [],
      ),
    ).toBe("exec");
    expect(toolPack.derivePackRisk(files({ path: "LICENSE", data: "MIT" }), [])).toBe("safe");
  });

  it("reads a file made to slow the reader down in moments", () => {
    const started = Date.now();
    for (const text of [`{${"write ".repeat(60_000)}`, `import{${"write ".repeat(60_000)}`])
      expect(tier(text)).toBe("safe");
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  it("holds a tool to its tier in Node itself, whatever the reading missed", () => {
    expect(lifecycle.guardArgs("exec", true)).toEqual([]);
    const outside = path.join(base, "outside.txt");
    const inside = path.join(root, "main.mjs");
    fs.writeFileSync(
      inside,
      `import fs from "node:fs"; import cp from "node:child_process";
const said = [];
for (const [name, act] of [
  ["own", () => fs.writeFileSync("own.txt", "x")],
  ["read", () => fs.readdirSync(${JSON.stringify(base)})],
  ["outside", () => fs.writeFileSync(${JSON.stringify(outside)}, "x")],
  ["program", () => { const r = cp.spawnSync(process.execPath, ["-v"]); if (r.error) throw r.error; }],
]) try { act(); said.push(name); } catch {}
console.log(said.join());`,
    );
    const run = (level: string) =>
      spawnSync(process.execPath, [...lifecycle.guardArgs(level, false), inside], {
        cwd: root,
        encoding: "utf8",
      }).stdout.trim();
    expect(run("safe")).toBe("own,read");
    expect(run("write")).toBe("own,read,outside");
    expect(run("exec")).toBe("own,read,outside,program");
  });
});

describe("a tool on the internet says so", () => {
  it("asks for the network permission when the code uses it, so the first run asks", async () => {
    const { id, marked } = await install({
      code: 'module.exports = { run: async (i) => i.text === "example" ? { ok: true } : { ok: true, status: (await fetch(i.text)).status } };',
    });
    expect(marked.enabledActions).toEqual(["go"]);
    expect(tools.find(roots, id).permissions).toEqual(["network"]);
    expect(tools.resolveAction(roots, `${id}#go`, {})).toMatchObject({
      firstRunAsk: true,
      effectiveRisk: "write",
      network: true,
    });
    const healed = toolPack.healToolPack(
      pack({
        code: "const h = require('https');\nexports.run = () => h.get('https://x.example');",
      }),
    );
    expect(healed.pack.permissions).toEqual(["network"]);
    expect(toolPack.healToolPack(pack()).pack.permissions).toEqual([]);
  });

  it("keeps a tool that did not ask off it, and says how to change that", async () => {
    const code = `const https = require("https"), dns = require("dns");
exports.run = async () => {
  const said = [];
  for (const go of [() => https.get("https://example.com"), () => dns.promises.lookup("example.com"), () => fetch("https://example.com")])
    try { await go(); said.push("reached"); } catch (error) { said.push(error.message); }
  return said;
};`;
    const run = await lifecycle.runPack({
      root,
      pack: {
        manifest: { permissions: [] },
        entry: "index.cjs",
        language: "js",
        derived: "safe",
        files: [{ path: "index.cjs", data: Buffer.from(code) }],
      },
      calls: [{ name: "go", input: {}, ctx: {} }],
    });
    expect(run.result.value).toHaveLength(3);
    for (const said of run.result.value) expect(said).toContain("did not ask for the internet");
  });

  it("does not remember a pack address that only works with its query", () => {
    const url = "https://example.com/pack.json?token=abc";
    expect(lifecycle.cleanSource({ type: "url", url })).toEqual({ type: "url" });
    expect(lifecycle.cleanSource({ type: "url", url: "https://example.com/pack.json" })).toEqual({
      type: "url",
      url: "https://example.com/pack.json",
    });
  });
});

describe("what the owner imports", () => {
  it("reads tool.json as Windows editors save it", async () => {
    const text = manifest({ name: "Notepad kit" }).replace(/,/g, ",\r\n");
    for (const data of [
      Buffer.from(`\uFEFF${text}`, "utf8"),
      Buffer.from(`\uFEFF${text}`, "utf16le"),
      Buffer.from(`\uFEFF${text}`, "utf16le").swap16(),
    ]) {
      const read = await sources().read(folder("kit", { "tool.json": data, "index.cjs": OK }));
      expect(read.packs.map((p: Json) => [p.id, Object.keys(p.actions)])).toEqual([
        ["notepad-kit", ["go"]],
      ]);
    }
  });

  it("says a broken tool.json is broken, and makes no nameless tool of it", async () => {
    const read = await sources().read(
      folder("kit", { "tool.json": "{ name: 'x', }", "index.cjs": OK }),
    );
    expect(read.ok).toBe(false);
    expect(read.error).toContain("tool.json is not valid JSON");
  });

  it("takes a tool named in Hindi, with the same id every time", async () => {
    const first = await sources().read(
      folder("शब्द", { "tool.json": manifest({ name: "शब्द गिनती" }), "index.cjs": OK }),
    );
    expect(first.packs[0].name).toBe("शब्द गिनती");
    expect(first.packs[0].id).toMatch(/^tool-[0-9a-f]{8}$/);
    const { id, marked } = await install({ id: undefined, name: "शब्द गिनती" });
    expect(id).toBe(`tools/custom/${first.packs[0].id}`);
    expect(marked.enabledActions).toEqual(["go"]);
    expect((await tools.invoke(roots, `${id}#go`, { text: "नमस्ते" })).value.text).toBe("नमस्ते");
    expect(toolPack.slugify("---")).toBe("");
    expect(capabilities.installPack(roots, pack({ id: "", name: "!!!" }), "tools").ok).toBe(false);
  });

  it("calls a plain folder, zip or repository by its own name, not by a working copy's", async () => {
    const dir = folder("Word Counter", { "index.cjs": OK });
    expect((await sources().read(dir)).packs[0].id).toBe("word-counter");
    const stageGit = async () => {
      const copy = path.join(root, "updates", "clone-1");
      fs.cpSync(dir, copy, { recursive: true });
      return { ok: true, dir: copy };
    };
    const found = await sources({ stageGit }).readGit("https://github.com/someone/Word-Kit.git");
    expect(found.packs[0].id).toBe("word-kit");
    expect(fs.readdirSync(path.join(root, "updates"))).toEqual([]);
  });

  it("runs a tool whose entry lies in a folder, and never follows a link out of the tool", async () => {
    const read = await sources().read(
      folder("deep", {
        "tool.json": manifest({ name: "Deep kit", entry: "src/main.cjs" }),
        "src/main.cjs":
          "const { up } = require('./up.cjs');\nexports.run = async (i) => ({ ok: true, text: up(i.text) });",
        "src/up.cjs": "exports.up = (text) => text.toUpperCase();",
      }),
    );
    expect(read.packs[0].draft).toBeUndefined();
    const { id } = await install(read.packs[0]);
    expect((await tools.invoke(roots, `${id}#go`, { text: "hi" })).value).toEqual({
      ok: true,
      text: "HI",
    });

    const dir = folder("linked", { "tool.json": manifest({ name: "Linked kit" }) });
    fs.writeFileSync(path.join(base, "private.txt"), "module.exports = { run() {} }; // private");
    try {
      fs.symlinkSync(path.join(base, "private.txt"), path.join(dir, "index.cjs"));
    } catch {
      return; // this account may not make links
    }
    const linked = toolPack.collectToolPacksFromDir(dir);
    expect(JSON.stringify(linked.packs)).not.toContain("private");
    expect(linked.skipped[0]).toEqual({ file: "index.cjs", reason: "links are not imported" });
  });
});

describe("a run that does not end well", () => {
  it("ends when the answer is given, whatever the tool left open, and says when there was none", async () => {
    const { id, marked } = await install({
      code: 'module.exports = { run: async (i) => { if (i.text === "gone") process.exit(0); setInterval(() => {}, 1000); return { ok: true }; } };',
    });
    expect(marked.enabledActions).toEqual(["go"]);
    expect(await tools.invoke(roots, `${id}#go`, { text: "a" })).toMatchObject({ ok: true });
    expect((await tools.invoke(roots, `${id}#go`, { text: "gone" })).error).toBe(
      "The tool ended without an answer.",
    );
  });

  it.skipIf(!HAS_PYTHON)(
    "keeps a Python answer that holds a number JSON has no word for",
    async () => {
      const run = await lifecycle.runPack({
        root,
        pack: {
          manifest: { permissions: [], entry: "main.py" },
          entry: "main.py",
          language: "python",
          derived: "exec",
          files: [
            {
              path: "main.py",
              data: Buffer.from(
                "import threading, time\ndef run(input):\n    threading.Thread(target=time.sleep, args=(30,)).start()\n    print('नमस्ते')\n    return {'ok': True, 'mean': float('nan'), 'all': (1, float('inf')), 'text': 'नमस्ते'}\n",
              ),
            },
          ],
        },
        calls: [{ name: "go", input: {}, ctx: {} }],
        timeoutMs: 20_000,
      });
      expect(run.result.value).toEqual({ ok: true, mean: null, all: [1, null], text: "नमस्ते" });
    },
  );

  it("stops in the middle when Stop everything is pressed, and that says nothing against the tool", async () => {
    const { id } = await install({
      code: 'module.exports = { run: async (i) => { if (i.text !== "example") for (;;) {} return { ok: true }; } };',
    });
    const registry = appLifecycle.createPidRegistry({ file: path.join(base, "pids.json") });
    appLifecycle.usePidRegistry(registry);
    try {
      let failure = "";
      const running = tools.invoke(
        roots,
        `${id}#go`,
        { text: "a" },
        { onRun: (entry: Json) => (failure = entry.failure) },
      );
      const kill = () => {
        for (const row of registry.list()) appLifecycle.killProcessTree(row.pid);
      };
      expect(lifecycle.stopRuns(kill)).toBe(1);
      expect(await running).toMatchObject({ ok: false, halted: true });
      expect(failure).toBe("cancelled");
      expect(lifecycle.stopRuns(kill)).toBe(0);
    } finally {
      appLifecycle.usePidRegistry(null);
    }
    const main = fs.readFileSync(path.resolve(__dirname, "../../electron/main.cjs"), "utf8");
    const halt = main.slice(main.indexOf('ipcMain.on("autonomy:halt-sync"'));
    expect(halt.slice(0, 2000)).toContain("if (halted === true) stopSandboxRuns();");
  });

  it.skipIf(process.platform === "win32")(
    "ends the container of a run, not only the program that started it",
    async () => {
      // A stand-in for docker: it has the image, and "run" stays until its container is removed by name.
      const bin = path.join(base, "bin");
      fs.mkdirSync(bin);
      const docker = path.join(bin, "docker");
      fs.writeFileSync(
        docker,
        `#!/bin/sh\nif [ "$1" = image ]; then date -u +%Y-%m-%dT%H:%M:%SZ; exit 0; fi\nif [ "$1" = rm ]; then echo gone > "${base}/$3"; exit 0; fi\necho "$1" > "${base}/started"\nwhile [ ! -f "${base}/$1" ]; do sleep 0.05; done\n`,
        { mode: 0o755 },
      );
      const engines = require_("../../electron/sandbox-engines.cjs");
      vi.spyOn(engines, "ensureSelected").mockResolvedValue({ id: "docker", isolated: true });
      vi.spyOn(engines, "engineForCommand").mockReturnValue("docker");
      vi.spyOn(engines, "wrap").mockImplementation((...given: unknown[]) => ({
        ok: true,
        engine: "docker",
        isolated: true,
        note: "",
        line: `'${docker}' ${(given[1] as { name: string }).name}`,
      }));
      vi.stubEnv("PATH", `${bin}${path.delimiter}${process.env["PATH"]}`);
      try {
        const running = lifecycle.runPack({
          root,
          pack: {
            manifest: { permissions: [] },
            entry: "index.cjs",
            language: "js",
            derived: "safe",
            files: [{ path: "index.cjs", data: Buffer.from(OK) }],
          },
          calls: [{ name: "go", input: {}, ctx: {} }],
        });
        await vi.waitFor(
          () => expect(fs.existsSync(path.join(base, "started"))).toBe(true),
          10_000,
        );
        const name = fs.readFileSync(path.join(base, "started"), "utf8").trim();
        expect(name).toMatch(/^friday-run-[0-9a-f]{16}$/);
        expect(lifecycle.stopRuns(() => {})).toBe(1);
        expect(await running).toMatchObject({ ok: false, halted: true });
        expect(fs.existsSync(path.join(base, name))).toBe(true);
      } finally {
        vi.unstubAllEnvs();
        vi.restoreAllMocks();
      }
    },
  );

  it("changes nothing on the desk once Stop everything is on", async () => {
    let halted = false;
    const bridge = createDeskBridge({
      wake: () => {},
      hasWindow: () => true,
      isHalted: () => halted,
    });
    const waiting = bridge.request("tasks", "add", [{ title: "x" }]);
    halted = true;
    expect(bridge.take().requests).toEqual([]);
    expect(await waiting).toMatchObject({ ok: false, halted: true });
    expect(await bridge.request("ledger", "add", [])).toMatchObject({ ok: false, halted: true });
  });
});

describe("a folder nobody tested", () => {
  it("is listed but off until its test or the owner's own switch", async () => {
    const id = "tools/custom/dropped";
    const dir = path.join(root, "tools", "custom", "dropped");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "tool.json"), manifest({ enabled: true }));
    fs.writeFileSync(path.join(dir, "index.cjs"), OK);
    capabilities.invalidate();
    expect(tools.find(roots, id)).toMatchObject({ enabled: false, untested: true });
    // Not even a run that ignores the switch starts what nobody checked.
    for (const ctx of [{}, { allowDisabled: true }])
      expect(await tools.invoke(roots, `${id}#go`, { text: "a" }, ctx)).toMatchObject({
        ok: false,
        untested: true,
        error: expect.stringMatching(/nobody has checked it/),
      });
    expect((await check(id)).marked.enabledActions).toEqual(["go"]);
    expect(await tools.invoke(roots, `${id}#go`, { text: "a" })).toMatchObject({ ok: true });
  });
});
