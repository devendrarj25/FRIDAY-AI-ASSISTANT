/**
 * Bringing a tool in and its next version later (electron/tool-desk.cjs and the toolpacks:* handlers in main.cjs):
 * dropped paths, git and GitHub folders with every helper file, the remembered source, updates with the previous
 * version kept, one change per tool at a time, and FRIDAY's own window as the only caller. The real pack reader,
 * importer and installer run on a throwaway workspace; git, GitHub and the dialogs are stubs.
 */
import { afterAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const read = (file: string) =>
  fs.readFileSync(path.join(root, file), "utf8").replace(/\r\n/g, "\n");
const main = read("electron/main.cjs");
const desk = require_("../../electron/tool-desk.cjs");
const toolPack = require_("../../electron/tool-pack.cjs");
const importer = require_("../../electron/importer.cjs");
const capabilities = require_("../../electron/capabilities.cjs");
const lifecycle = require_("../../electron/tool-lifecycle.cjs");

const made: string[] = [];
const temp = (name = "friday-desk-") => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), name)));
  made.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});

const write = (dir: string, files: Record<string, string>) => {
  for (const [name, text] of Object.entries(files)) {
    const file = path.join(dir, ...name.split("/"));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
};
const toolFiles = (version: string, extra: Record<string, unknown> = {}) => ({
  "tool.json": JSON.stringify({
    schema: 2,
    name: "Shout",
    version,
    description: "Capitals",
    actions: {
      go: { summary: "Shout", risk: "safe", example: { text: "a" } },
      ...extra,
    },
  }),
  "index.cjs":
    'const { up } = require("./lib/index.js");\nasync function run(input) {\n  return { ok: true, value: up(input.text) };\n}\nmodule.exports = { run };\n',
  "lib/index.js": "exports.up = (text) => String(text).toUpperCase();\n",
  "data/words.csv": "a,b\n",
});

function sourcesOn(workspace: string, stage: (url: string) => unknown, remote?: unknown) {
  return desk.createToolSources({
    root: () => workspace,
    stageGit: async (url: string) => stage(url),
    ...(remote ? { stageRemote: remote } : {}),
    scan: (source: string) => importer.scanImport({ root: workspace, source }),
    collect: (dir: string) => toolPack.collectToolPacksFromDir(dir),
    prepare: (packs: unknown, extra: unknown) => toolPack.prepareToolsOnly(packs, extra),
    fetchJson: async () => ({ ok: false, error: "no network in a test" }),
    fileSet: toolPack.packFileSet,
    hash: toolPack.packHash,
  });
}
/** A fake clone: a copy of `repo` below the workspace's updates folder, as git leaves it. */
const cloneOf = (workspace: string, repo: string) => () => {
  const dir = path.join(workspace, "updates", `skill-git-${fs.readdirSync(workspace).length}`);
  fs.cpSync(repo, dir, { recursive: true });
  return { ok: true, dir, via: "git" };
};

describe("dropped paths", () => {
  it("takes a folder, a zip and a tool.json, and nothing that is not there or not a tool's own", () => {
    const dir = temp();
    write(dir, {
      ...toolFiles("1.0.0"),
      "pack.ZIP": "x",
      "photo.png": "x",
      "alone/tool.json": "{}",
    });
    const check = (value: unknown, options = {}) => desk.checkDroppedPath(value, options);
    expect(check(dir)).toMatchObject({ ok: true, type: "folder", path: dir });
    expect(check(path.join(dir, "pack.ZIP"))).toMatchObject({ ok: true, type: "zip" });
    // A manifest stands for its folder, so its code and helpers come along.
    expect(check(path.join(dir, "tool.json"))).toMatchObject({
      ok: true,
      type: "folder",
      path: dir,
    });
    expect(check(path.join(dir, "alone", "tool.json"))).toMatchObject({ ok: true, type: "file" });
    for (const bad of [
      path.join(dir, "photo.png"),
      path.join(dir, "gone"),
      "relative/tool",
      "",
      null,
      42,
      `${dir}\0x`,
      path.parse(dir).root,
    ])
      expect(check(bad).ok, String(bad)).toBe(false);
    expect(check(dir, { workspaceRoot: path.join(dir, "FRIDAY") }).error).toMatch(/own data/);
  });

  it("never opens a network or device path, not even through a link", () => {
    const realpath = vi.spyOn(fs, "realpathSync");
    for (const value of [
      "\\\\server\\share\\tool",
      "//server/share/tool",
      "\\\\?\\C:\\x",
      "\\\\.\\pipe\\x",
    ])
      expect(desk.checkDroppedPath(value).ok, value).toBe(false);
    expect(realpath).not.toHaveBeenCalled();
    realpath.mockRestore();
  });

  it("answers in the shape of a zip import, with every refused item named", async () => {
    const dir = temp();
    write(dir, { "one/tool.json": "{}", "two/tool.json": "{}", "note.txt": "x" });
    const install = vi.fn(async (file: string) =>
      file.endsWith("two")
        ? { ok: false, error: "It has no code." }
        : {
            ok: true,
            installed: ["tools/custom/one"],
            verification: [{ ok: true, id: "tools/custom/one" }],
            skipped: [{ file: "one/a.exe", reason: "programs are not imported with a tool" }],
            drafts: [],
          },
    );
    const paths = ["one", "one", "two", "note.txt"].map((name) => path.join(dir, name));
    const result = await desk.importPaths(paths, { workspaceRoot: "", install });
    expect(install).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({ ok: true, enabled: true, installed: ["tools/custom/one"] });
    expect(result.skipped.map((row: { file: string }) => row.file)).toEqual([
      "one/a.exe",
      "two",
      "note.txt",
    ]);
    const none = await desk.importPaths([path.join(dir, "note.txt")], {
      workspaceRoot: "",
      install,
    });
    expect(none).toMatchObject({ ok: false, installed: [] });
    expect(none.error).toMatch(/zip/);
  });
});

describe("a tool from a repository", () => {
  it("brings the folder the address names, with its helper and data files, and leaves no staged copy", async () => {
    const workspace = temp();
    const repo = temp();
    write(repo, { "README.md": "hi" });
    write(path.join(repo, "packs", "shout"), toolFiles("1.0.0"));
    write(path.join(repo, "packs", "other"), toolFiles("1.0.0"));
    const sources = sourcesOn(workspace, cloneOf(workspace, repo));
    const found = await sources.readGit("https://github.com/o/r/tree/main/packs/shout");
    expect(found).toMatchObject({ ok: true, ref: "main", subfolder: "packs/shout" });
    expect(found.packs).toHaveLength(1);
    expect(found.packs[0].files.map((file: { path: string }) => file.path).sort()).toEqual([
      "data/words.csv",
      "lib/index.js",
    ]);
    const left = fs
      .readdirSync(path.join(workspace, "updates"))
      .filter((name) => !/\.json/.test(name));
    expect(left).toEqual([]);
    const away = await sources.readGit("https://github.com/o/r/tree/main/packs/..%2F..%2F..");
    expect(away.ok).toBe(false);
  });

  it("reads a repository git cannot reach through the connector, whole and bounded", async () => {
    const workspace = temp();
    const files = Object.fromEntries(
      Object.entries(toolFiles("1.0.0")).map(([name, text]) => [`kit/${name}`, text]),
    ) as Record<string, string>;
    files["kit/bad.bin"] = "\uFFFD";
    const list = async (folder: string) => {
      const base = folder ? `${folder}/` : "";
      const names = new Map<string, string>();
      for (const file of Object.keys(files))
        if (file.startsWith(base)) {
          const [head, ...rest] = file.slice(base.length).split("/");
          names.set(head!, rest.length ? "dir" : "file");
        }
      return {
        ok: true,
        entries: [...names].map(([name, type]) => ({ name, path: base + name, type, size: 5 })),
      };
    };
    const remote = (_url: string, place: { subfolder: string }) =>
      desk.stageFromListing({
        root: workspace,
        start: place.subfolder,
        list,
        read: async (file: string) => ({ ok: true, content: files[file] }),
      });
    const sources = sourcesOn(workspace, () => ({ ok: false, error: "clone failed" }), remote);
    const found = await sources.readGit("https://github.com/o/private/tree/main/kit");
    expect(found.ok).toBe(true);
    expect(found.packs[0].files.map((file: { path: string }) => file.path)).toContain(
      "lib/index.js",
    );
    expect(found.skipped).toContainEqual({ file: "bad.bin", reason: "it is not a text file" });

    const evil = await desk.stageFromListing({
      root: workspace,
      list: async () => ({
        ok: true,
        entries: [{ name: "x", path: "../../x", type: "file", size: 1 }],
      }),
      read: async () => ({ ok: true, content: "x" }),
    });
    expect(evil.skipped).toHaveLength(1);
    expect(fs.existsSync(path.join(workspace, "x"))).toBe(false);
  });

  it("remembers where a tool came from, sees a change there, and never one that is not", async () => {
    const workspace = temp();
    const repo = temp();
    write(repo, toolFiles("1.0.0"));
    const sources = sourcesOn(workspace, cloneOf(workspace, repo));
    const url = "https://github.com/o/shout";
    const first = await sources.readGit(url);
    const roots = { appRoot: null, workspaceRoot: workspace };
    const installed = capabilities.installPack(roots, first.packs[0], "tools", {
      source: sources.sourceOf({ type: "github", url, ref: "", subfolder: "" }, first.packs[0]),
    });
    expect(installed.ok, installed.error).toBe(true);
    const now = lifecycle.readPack(installed.id, roots);
    expect(now.source).toMatchObject({ type: "github", url });
    const same = await sources.latest(installed.id, now.source);
    expect(same).toMatchObject({ ok: true, changed: false });

    write(repo, toolFiles("1.0.0", { wipe: { summary: "Wipe", risk: "write", example: {} } }));
    const next = await sources.latest(installed.id, now.source);
    expect(next).toMatchObject({ ok: true, changed: true });
    expect(toolPack.diffPacks(now.manifest, next.pack).addedActions).toEqual(["wipe"]);
    // A helper file alone is a change too.
    write(repo, { ...toolFiles("1.0.0"), "lib/index.js": "exports.up = (text) => text;\n" });
    expect((await sources.latest(installed.id, now.source)).changed).toBe(true);
    for (const source of [null, { type: "zip" }, { type: "dialog" }])
      expect((await sources.latest(installed.id, source)).error).toBe(desk.NO_SOURCE);
  });
});

/* ------------------------------------------------------------------ main.cjs */

function extract(signature: string): string {
  const start = main.indexOf(signature);
  expect(start, signature).toBeGreaterThan(-1);
  return main.slice(start, main.indexOf("\n}\n", start) + 3);
}
function build<T>(source: string, name: string, deps: Record<string, unknown> = {}): T {
  const names = Object.keys(deps);
  return new Function(...names, `${source}\nreturn ${name};`)(
    ...names.map((key) => deps[key]),
  ) as T;
}

const CHANNELS: Record<string, string> = {
  "toolpacks:write": "writeToolPack",
  "toolpacks:read": "readToolPack",
  "toolpacks:versions": "toolPackVersions",
  "toolpacks:restore": "restoreToolPack",
  "toolpacks:export": "exportToolPack",
  "toolpacks:duplicate": "duplicateToolPack",
  "toolpacks:check-update": "checkToolUpdate",
  "toolpacks:update-from-source": "updateToolPackFromSource",
  "toolpacks:import-paths": "importToolPaths",
  "toolpacks:template": "saveToolTemplate",
  "toolpacks:open-folder": "openToolFolder",
  "toolpacks:reliability-reset": "resetToolReliability",
  "toolpacks:warnings-clear": "clearToolWarnings",
  "toolpacks:pack-settings": "toolPackSettings",
  "toolpacks:pack-settings-set": "setToolPackSettings",
  "toolpacks:secret-grant": "grantToolSecret",
};

describe("the lifecycle channels", () => {
  it("are all behind the one handler that checks the window, and named in the preload", () => {
    const preload = read("electron/preload.cjs");
    for (const [channel, name] of Object.entries(CHANNELS)) {
      expect(main, channel).toMatch(
        new RegExp(`ipcMain\\.handle\\(\\s*"${channel}",\\s*toolLifeHandler\\(`),
      );
      expect(preload, name).toMatch(
        new RegExp(`${name}: \\([^)]*\\) =>\\s*ipcRenderer\\.invoke\\(\\s*"${channel}"`),
      );
    }
  });

  it("refuse any other window and turn a throw into a plain answer", async () => {
    const run = vi.fn(() => {
      throw new Error("disk is full");
    });
    const handler = (own: boolean) =>
      build<(fn: unknown) => (...args: unknown[]) => Promise<unknown>>(
        extract("function toolLifeHandler(run) {"),
        "toolLifeHandler",
        { fromMainWindow: () => own, ONLY_TOOLS_PAGE: "no" },
      )(run);
    expect(await handler(false)({}, "x")).toEqual({ ok: false, error: "no" });
    expect(run).not.toHaveBeenCalled();
    expect(await handler(true)({}, "x")).toEqual({ ok: false, error: "disk is full" });
    expect(run).toHaveBeenCalledWith("x");
  });

  it("run one change of a tool at a time, and a failed one does not hold the next", async () => {
    const change = build<(id: string, fn: () => unknown) => Promise<unknown>>(
      extract("function oneToolChange(id, fn) {"),
      "oneToolChange",
      { toolWork: new Map() },
    );
    const order: string[] = [];
    const slow =
      (name: string, fails = false) =>
      async () => {
        order.push(`${name} in`);
        await new Promise((resolve) => setTimeout(resolve, 5));
        order.push(`${name} out`);
        if (fails) throw new Error(name);
        return name;
      };
    const first = change("tools/custom/a", slow("one", true));
    const second = change("tools/custom/A", slow("two"));
    await expect(first).rejects.toThrow("one");
    expect(await second).toBe("two");
    expect(order).toEqual(["one in", "one out", "two in", "two out"]);
  });

  it("call a put-back version a failure and name it; an unsaved result is no pass", async () => {
    const answerOf = build<
      (id: string, tested: unknown, marked: unknown) => Record<string, unknown>
    >(extract("function toolCheckAnswer(id, tested, marked) {"), "toolCheckAnswer");
    const id = "tools/custom/a";
    expect(
      answerOf(
        id,
        { ok: true },
        { ok: true, enabled: true, enabledActions: ["go"], waitingActions: [] },
      ),
    ).toEqual({ ok: true, id, enabled: true, enabledActions: ["go"], waitingActions: [] });
    // Passed and still off is said as such, never as "enabled".
    expect(
      answerOf(
        "skills/custom/a",
        { ok: true },
        { ok: true, enabled: false, waiting: true, reason: "It waits for you." },
      ),
    ).toMatchObject({ ok: true, enabled: false, waiting: true, reason: "It waits for you." });
    const back = { ok: true, restored: { version: "1.0.0" }, enabledActions: ["go"] };
    expect(answerOf(id, { ok: false, error: "x" }, back)).toMatchObject({
      ok: false,
      restored: { version: "1.0.0" },
    });
    expect(answerOf(id, { ok: true }, { ok: false, error: "changed" })).toMatchObject({
      ok: false,
      error: "changed",
    });

    const check = build<(id: string, answer: unknown) => Promise<Record<string, unknown>>>(
      extract("async function checkChangedTool(id, answer) {").replace(
        /^function/,
        "async function",
      ),
      "checkChangedTool",
      {
        send: () => undefined,
        verifyInstalledCapability: async () => ({
          ok: false,
          error: "It broke.",
          restored: { version: "1.0.0" },
        }),
      },
    );
    expect(await check(id, { id, version: "2.0.0", diff: {} })).toMatchObject({
      ok: false,
      restored: true,
      version: "1.0.0",
      error: "It broke. Version 1.0.0 is back in its place.",
    });
  });

  it("asks before an import replaces a tool, and keeps it when nobody answers", async () => {
    const taken = {
      ok: false,
      exists: true,
      id: "tools/custom/shout",
      name: "Shout",
      suggestedId: "tools/custom/shout-2",
    };
    const run = async (choice: string) => {
      const installPack = vi
        .fn()
        .mockReturnValueOnce(taken)
        .mockReturnValueOnce({ ok: true, id: "written" });
      const one = build<
        (pack: unknown, hint: string, options: unknown) => Promise<{ ok: boolean }>
      >(extract("async function installOnePack(pack, hint, options = {}) {"), "installOnePack", {
        capabilityRoots: () => ({}),
        capabilityIndex: { installPack },
        askToolReplace: async () => choice,
      });
      return { result: await one({ name: "Shout" }, "tools", { source: 1 }), installPack };
    };
    const replaced = await run("replace");
    expect(replaced.installPack.mock.calls[1]![3]).toEqual({ source: 1, replace: true });
    const copied = await run("copy");
    expect(copied.installPack.mock.calls[1]![1]).toMatchObject({ id: "shout-2" });
    expect(copied.installPack.mock.calls[1]![3]).toEqual({ source: 1 });
    const kept = await run("keep");
    expect(kept.result.ok).toBe(false);
    expect(kept.installPack).toHaveBeenCalledTimes(1);
    const ask = extract("async function askToolReplace(existing, pack) {");
    expect(ask).toContain('if (!target) return "keep"');
    expect(ask).toMatch(/defaultId: 2,\s*cancelId: 2/);
  });
});

describe("the model's tool catalogue follows the connection", () => {
  function sync() {
    const state = { online: true };
    const pushes = { catalog: 0, states: 0 };
    const toolSync = { states: false, catalog: false, tries: 0, online: null as boolean | null };
    const deps = {
      toolSync,
      TOOL_SYNC_RETRIES: 5,
      isPcOnline: () => state.online,
      scheduleToolCatalogPush: () => (pushes.catalog += 1),
      scheduleKernelToolSync: () => (pushes.states += 1),
    };
    return {
      state,
      pushes,
      toolSync,
      follow: build<() => void>(
        extract("function followOnlineForToolCatalog() {"),
        "followOnlineForToolCatalog",
        deps,
      ),
      retry: build<(method: string) => void>(
        extract("function retryToolSync(method) {"),
        "retryToolSync",
        deps,
      ),
    };
  }

  it("pushes again only when the connection is not the one the last push was built with", () => {
    const { state, pushes, toolSync, follow } = sync();
    follow();
    expect(pushes.catalog).toBe(0);
    toolSync.online = false;
    follow();
    expect(pushes.catalog).toBe(1);
    state.online = false;
    follow();
    expect(pushes.catalog).toBe(1);
    const check = extract("async function checkNetwork(force = false) {");
    expect(check).toContain("followOnlineForToolCatalog();");
  });

  it("sends a failed push again when the kernel answers another call, a bounded number of times", () => {
    const { pushes, toolSync, retry } = sync();
    retry("kernel.status");
    expect(pushes).toEqual({ catalog: 0, states: 0 });
    toolSync.catalog = true;
    retry("tool.sync_catalog");
    expect(pushes.catalog).toBe(0);
    for (let i = 0; i < 9; i += 1) {
      toolSync.catalog = true;
      retry("kernel.status");
    }
    expect(pushes.catalog).toBe(5);
    toolSync.tries = 0;
    toolSync.states = true;
    retry("kernel.status");
    expect(pushes.states).toBe(1);
  });
});
