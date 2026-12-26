/**
 * The records of the owner's own choices (settings and keys of added items, his yes to a plugin, a plugin's times) lie in
 * config/security, which git and the installer leave out. A file an earlier FRIDAY wrote to config/ moves there once, the
 * newer of two stays, and one that another program holds is used where it is. The settings of a shipped item are kept
 * there as well, and its own folder is never written to.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const require_ = createRequire(import.meta.url);
type Any = any;
const load = (file: string) => require_(path.resolve("electron", file)) as Any;
const safeWrite = load("safe-write.cjs");
const store = load("plugin-store.cjs");
const lifecycle = load("tool-lifecycle.cjs");

let root = "";
const config = (...parts: string[]) => path.join(root, "config", ...parts);
const put = (file: string, value: unknown, at?: number) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value));
  if (at) fs.utimesSync(file, at, at);
};
const read = (file: string) => JSON.parse(fs.readFileSync(file, "utf8"));

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-private-"));
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

describe("a record that moved", () => {
  it("is found where an earlier FRIDAY left it, once, and nothing is left in config/", () => {
    put(config("tool-settings.json"), { schema: 1, tools: { "tools/custom/a": { settings: {} } } });
    put(config("tool-settings.json.bak"), { schema: 1, tools: {} });
    const file = safeWrite.privateFile(root, "tool-settings.json");
    expect(file).toBe(config("security", "tool-settings.json"));
    expect(read(file).tools).toHaveProperty("tools/custom/a");
    expect(fs.readdirSync(config())).toEqual(["security"]);
    expect(safeWrite.privateFile(root, "tool-settings.json")).toBe(file);
  });

  it("keeps the newer of two and the other as its backup", () => {
    put(config("x.json"), { from: "old place, newer" }, 2_000);
    put(config("security", "x.json"), { from: "new place" }, 1_000);
    const x = safeWrite.privateFile(root, "x.json");
    expect(read(x)).toEqual({ from: "old place, newer" });
    expect(read(`${x}.bak`)).toEqual({ from: "new place" });
    put(config("y.json"), { from: "old place" }, 1_000);
    put(config("security", "y.json"), { from: "new place, newer" }, 2_000);
    const y = safeWrite.privateFile(root, "y.json");
    expect(read(y)).toEqual({ from: "new place, newer" });
    expect(read(`${y}.bak`)).toEqual({ from: "old place" });
    expect(fs.existsSync(config("y.json"))).toBe(false);
  });

  it("reads a record another program holds where it is, and moves it the next time", () => {
    put(config("z.json"), { kept: true });
    const copy = vi.spyOn(fs, "copyFileSync").mockImplementation(() => {
      throw Object.assign(new Error("held"), { code: "ENOSPC" });
    });
    expect(safeWrite.privateFile(root, "z.json")).toBe(config("z.json"));
    copy.mockRestore();
    expect(read(safeWrite.privateFile(root, "z.json"))).toEqual({ kept: true });
    expect(fs.existsSync(config("z.json"))).toBe(false);
  });

  it("a plugin's yes of before still holds, for exactly what was allowed", () => {
    const manifest = { permissions: ["desk"], uses: [] };
    const id = "plugins/installed/a";
    expect(store.grant(root, id, manifest, "hash-1").ok).toBe(true);
    // Back to where the older FRIDAY kept it.
    fs.renameSync(config("security", "plugin-grants.json"), config("plugin-grants.json"));
    const other = fs.mkdtempSync(path.join(os.tmpdir(), "friday-private-"));
    try {
      fs.cpSync(path.join(root, "config"), path.join(other, "config"), { recursive: true });
      expect(store.isGranted(other, id, manifest, "hash-1")).toBe(true);
      expect(store.isGranted(other, id, manifest, "hash-2")).toBe(false);
      expect(fs.existsSync(path.join(other, "config", "plugin-grants.json"))).toBe(false);
    } finally {
      fs.rmSync(other, { recursive: true, force: true });
    }
  });

  it.skipIf(!fs.existsSync(".git"))("is never committed", () => {
    const files = ["tool-settings", "plugin-grants", "plugin-schedule", "capability-trust"].map(
      (name) => `config/security/${name}.json`,
    );
    const out = spawnSync("git", ["check-ignore", ...files], { encoding: "utf8" });
    expect(out.stdout.trim().split(/\r?\n/)).toEqual(files);
  });
});

describe("the settings of a shipped item", () => {
  const id = "plugins/installed/rest";
  const setup = () => {
    const appRoot = path.join(root, "app");
    const workspaceRoot = path.join(root, "FRIDAY");
    put(path.join(appRoot, ...id.split("/"), "plugin.json"), {
      id: "rest",
      name: "Rest",
      version: "1.0.0",
      entry: "index.cjs",
      settings: { minutes: { type: "number", label: "Minutes", default: 50, min: 5, max: 240 } },
    });
    put(path.join(appRoot, "tools", "x", "kit", "tool.json"), { name: "Kit", settings: {} });
    fs.mkdirSync(workspaceRoot);
    return { appRoot, workspaceRoot };
  };

  it("are shown, checked, kept in the workspace and given to its run", () => {
    const roots = setup();
    expect(lifecycle.toolSettings(id, roots)).toMatchObject({ ok: true, values: { minutes: 50 } });
    expect(lifecycle.setToolSettings(id, { minutes: 1 }, roots).ok).toBe(false);
    expect(lifecycle.setToolSettings(id, { nope: 1 }, roots).ok).toBe(false);
    expect(lifecycle.setToolSettings(id, { minutes: 30 }, roots)).toMatchObject({
      ok: true,
      values: { minutes: 30 },
    });
    const file = path.join(roots.workspaceRoot, "config", "security", "tool-settings.json");
    expect(read(file).tools[id]).toEqual({ settings: { minutes: 30 } });
    const manifest = read(path.join(roots.appRoot, ...id.split("/"), "plugin.json"));
    expect(lifecycle.runContext(manifest, roots.workspaceRoot, id)).toEqual({
      settings: { minutes: 30 },
    });
    expect(fs.readdirSync(path.join(roots.appRoot, ...id.split("/")))).toEqual(["plugin.json"]);
    expect(fs.existsSync(path.join(roots.workspaceRoot, "plugins"))).toBe(false);
    // Back to its default: nothing of it is kept.
    expect(lifecycle.setToolSettings(id, { minutes: null }, roots).values).toEqual({ minutes: 50 });
    expect(read(file).tools).toEqual({});
  });

  it("a shipped toolkit keeps its settings in the app's preferences, and an unknown id has none", () => {
    const roots = setup();
    for (const other of ["tools/x/kit", "plugins/installed/none", "plugins/../rest"])
      expect(lifecycle.toolSettings(other, roots), other).toMatchObject({ ok: false, fields: [] });
  });
});
