import { describe, expect, it, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const archIndex = require("../../electron/architecture-index.cjs");
const impact = require("../../electron/impact.cjs");
const selfMaintenance = require("../../electron/self-maintenance.cjs");

let root: string;

const write = (rel: string, body: string) => {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, body);
  return full;
};

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-self-"));
  write("package.json", JSON.stringify({ name: "friday", dependencies: { react: "19.0.0" } }));
  write("src/lib/helper.ts", "export const value = 1;\n");
  write("src/routes/index.tsx", "import { value } from '@/lib/helper';\nexport default value;\n");
  write(
    "electron/main.cjs",
    "const { value } = require('./helper.cjs');\nmodule.exports = value;\n",
  );
  write("electron/helper.cjs", "module.exports = { value: 1 };\n");
  write("kernel/main.py", "from tools import run\n");
  write("kernel/tools.py", "def run():\n    return 1\n");
  write("plugins/demo/index.cjs", "module.exports = {};\n");
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe("architecture index", () => {
  it("maps real dependency edges across TypeScript, CommonJS and Python", () => {
    const index = archIndex.buildIndex(root);
    expect(index.edges["src/routes/index.tsx"]).toContain("src/lib/helper.ts");
    expect(index.edges["electron/main.cjs"]).toContain("electron/helper.cjs");
    expect(index.edges["kernel/main.py"]).toContain("kernel/tools.py");
    expect(index.reverse["src/lib/helper.ts"]).toContain("src/routes/index.tsx");
    expect(index.entryPoints).toContain("electron/main.cjs");
  });

  it("persists and reloads without rebuilding", async () => {
    const index = archIndex.buildIndex(root);
    expect(await archIndex.saveIndex(index)).toBeTruthy();
    const loaded = archIndex.loadIndex(root);
    expect(loaded?.totals.files).toBe(index.totals.files);
  });

  it("detects added, changed and deleted files incrementally", () => {
    const index = archIndex.buildIndex(root);
    write("src/lib/helper.ts", "export const value = 2;\n");
    // The same size in the same millisecond must still read as a change: move the time like a real edit does.
    fs.utimesSync(path.join(root, "src/lib/helper.ts"), new Date(), new Date(Date.now() + 5000));
    write("plugins/demo/extra.cjs", "module.exports = 1;\n");
    fs.rmSync(path.join(root, "kernel/tools.py"));

    const { changes } = archIndex.updateIndex(index, [
      "src/lib/helper.ts",
      "plugins/demo/extra.cjs",
      "kernel/tools.py",
    ]);
    const byPath = Object.fromEntries(changes.map((c: { path: string }) => [c.path, c]));
    expect(byPath["src/lib/helper.ts"].state).toBe("changed");
    expect(byPath["plugins/demo/extra.cjs"].state).toBe("added");
    expect(byPath["kernel/tools.py"].state).toBe("deleted");
  });

  it("counts Python relative imports by their dots and ignores installed code", () => {
    write("kernel/pkg/__init__.py", "");
    write("kernel/pkg/util.py", "def go():\n    return 1\n");
    write("kernel/pkg/sub/__init__.py", "");
    write(
      "kernel/pkg/sub/deep.py",
      "from . import sibling\nfrom .. import util\nfrom ..util import go\n",
    );
    write("kernel/pkg/sub/bad.py", "from ..nothere import x\n");
    write(
      "runtime/python-embed/Lib/vendor/mod.py",
      "from . import other\nfrom .missing import y\n",
    );
    const index = archIndex.buildIndex(root);
    expect(index.edges["kernel/pkg/sub/deep.py"]).toContain("kernel/pkg/util.py");
    expect(index.broken).toEqual([{ file: "kernel/pkg/sub/bad.py", specifier: "..nothere" }]);
  });

  it("reports an unchanged file as no change", () => {
    const index = archIndex.buildIndex(root);
    const { changes } = archIndex.updateIndex(index, ["src/lib/helper.ts"]);
    expect(changes).toHaveLength(0);
  });
});

describe("impact verdicts", () => {
  const assess = (paths: { path: string; area: string; state?: string }[]) => {
    const index = archIndex.buildIndex(root);
    return impact.assess({
      index,
      root,
      changes: paths.map((p) => ({ state: "changed", ...p })),
    });
  };

  it("hot-reloads workspace content", () => {
    expect(assess([{ path: "plugins/demo/index.cjs", area: "plugins" }]).verdict).toBe(
      "hot-reload",
    );
  });

  it("requires a restart for kernel and config changes", () => {
    expect(assess([{ path: "kernel/tools.py", area: "kernel" }]).verdict).toBe("restart");
  });

  it("requires a rebuild for renderer sources and manifests", () => {
    expect(assess([{ path: "src/lib/helper.ts", area: "renderer" }]).verdict).toBe("rebuild");
    expect(assess([{ path: "package.json", area: "other" }]).verdict).toBe("rebuild");
  });

  it("blocks a change that references something unresolved", () => {
    write("src/routes/index.tsx", "import { gone } from '@/lib/missing';\nexport default gone;\n");
    const result = assess([{ path: "src/routes/index.tsx", area: "renderer" }]);
    expect(result.verdict).toBe("blocked");
    expect(result.blockers[0].reason).toContain("unresolved import");
  });

  it("escalates when a dependent entry point is affected", () => {
    const result = assess([{ path: "electron/helper.cjs", area: "shell" }]);
    expect(result.dependents).toContain("electron/main.cjs");
    expect(result.verdict).toBe("restart");
  });
});

describe("the bounded walk", () => {
  const listed = (found: { files: { rel: string }[] }) => found.files.map((f) => f.rel);

  it("skips runtime, the installed program, models and the owner's data, and keeps real source", () => {
    write("App/resources/app.asar", "x");
    write("runtime/python-embed/Lib/mod.py", "x = 1\n");
    write("memory/daily/note.json", "{}");
    write("database/old.json", "{}");
    write("models/weights/big.gguf", "x");
    write("models/index.ts", "export {};\n");
    write("node_modules/dep/index.js", "x");
    write(".friday-dev/root.json", "{}");
    write(".github/workflows/ci.yml", "name: ci\n");
    write("src/lib/friday/memory/store.ts", "export const store = 1;\n");
    write("src/lib/friday/App/helper.ts", "export const app = 1;\n");
    const names = listed(archIndex.walkSource(root));
    for (const gone of [
      "App/resources/app.asar",
      "runtime/python-embed/Lib/mod.py",
      "memory/daily/note.json",
      "database/old.json",
      "models/weights/big.gguf",
      "node_modules/dep/index.js",
      ".friday-dev/root.json",
    ]) {
      expect(names).not.toContain(gone);
    }
    // Only the top level of the root is skipped by name: a source folder of the same name is source.
    for (const kept of [
      "models/index.ts",
      ".github/workflows/ci.yml",
      "src/lib/friday/memory/store.ts",
      "src/lib/friday/App/helper.ts",
      "src/routes/index.tsx",
    ]) {
      expect(names).toContain(kept);
    }
  });

  it("lists files in a stable order and says which cap ended the walk", () => {
    const all = listed(archIndex.walkSource(root));
    // A folder's own files first, then its sub-folders by name, depth first: the same on every machine.
    expect(all).toEqual([
      "package.json",
      "electron/helper.cjs",
      "electron/main.cjs",
      "kernel/main.py",
      "kernel/tools.py",
      "plugins/demo/index.cjs",
      "src/lib/helper.ts",
      "src/routes/index.tsx",
    ]);
    expect(listed(archIndex.walkSource(root))).toEqual(all);
    expect(archIndex.walkSource(root).truncated).toBeNull();

    const byFiles = archIndex.walkSource(root, { caps: { files: 3 } });
    expect(byFiles.files).toHaveLength(3);
    expect(byFiles.truncated).toBe("files");

    const byDirs = archIndex.walkSource(root, { caps: { dirs: 2 } });
    expect(byDirs.truncated).toBe("dirs");

    let tick = 0;
    const byTime = archIndex.walkSource(root, { caps: { ms: 10 }, now: () => (tick += 7) });
    expect(byTime.truncated).toBe("time");
  });

  it("builds a truncated index that says so, and the summary reports it", () => {
    const index = archIndex.buildIndex(root, { caps: { files: 4 } });
    expect(index.truncated).toBe("files");
    expect(index.totals.files).toBe(4);
    expect(archIndex.summarizeIndex(index).truncated).toBe("files");
    expect(archIndex.summarizeIndex(archIndex.buildIndex(root)).truncated).toBeNull();
  });

  it("walks the real default caps: 60000 files, 4000 folders, 20 seconds", () => {
    expect(archIndex.WALK_CAPS).toEqual({ files: 60000, dirs: 4000, ms: 20000 });
  });
});

describe("reading each file once and only when it moved", () => {
  const reads = () => {
    const spy = vi.spyOn(fs, "readFileSync");
    return spy;
  };
  afterEach(() => vi.restoreAllMocks());

  it("rebuilds an unchanged tree without reading one file", () => {
    const first = archIndex.buildIndex(root);
    const spy = reads();
    const again = archIndex.buildIndex(root, { previous: first });
    expect(spy).not.toHaveBeenCalled();
    expect(again.files).toEqual(first.files);
    expect(again.edges).toEqual(first.edges);
    expect(again.broken).toEqual(first.broken);
    expect(again.externals).toEqual(first.externals);
  });

  it("reads only the file that moved on a rebuild, and keeps every other edge", () => {
    const first = archIndex.buildIndex(root);
    write("src/lib/helper.ts", "export const value = 22;\n");
    fs.utimesSync(path.join(root, "src/lib/helper.ts"), new Date(), new Date(Date.now() + 9000));
    const spy = reads();
    const again = archIndex.buildIndex(root, { previous: first });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(again.files["src/lib/helper.ts"].hash).not.toBe(first.files["src/lib/helper.ts"].hash);
    expect(again.edges["src/routes/index.tsx"]).toContain("src/lib/helper.ts");
  });

  it("reads a parsed file once for its hash and its edges", () => {
    const spy = reads();
    archIndex.buildIndex(root);
    const wanted = path.join(root, "src/routes/index.tsx");
    expect(spy.mock.calls.filter((call) => call[0] === wanted)).toHaveLength(1);
  });

  it("updateIndex does not read a path whose size and time are unchanged", () => {
    const index = archIndex.buildIndex(root);
    const spy = reads();
    expect(
      archIndex.updateIndex(index, ["src/lib/helper.ts", "electron/main.cjs"]).changes,
    ).toEqual([]);
    expect(spy).not.toHaveBeenCalled();
  });

  it("records a moved time with the same content, so the next boot does not read it again", () => {
    const index = archIndex.buildIndex(root);
    const file = path.join(root, "src/lib/helper.ts");
    fs.utimesSync(file, new Date(), new Date(Date.now() + 7000));
    const first = archIndex.updateIndex(index, ["src/lib/helper.ts"]);
    expect(first.changes).toEqual([]);
    expect(first.refreshed).toBe(1);
    const spy = reads();
    expect(archIndex.updateIndex(index, ["src/lib/helper.ts"]).refreshed).toBe(0);
    expect(spy).not.toHaveBeenCalled();
  });

  it("keeps the broken list and externals right when a file is edited or deleted", () => {
    const index = archIndex.buildIndex(root);
    write("src/lib/helper.ts", "import { gone } from './missing';\nimport x from 'left-pad';\n");
    fs.utimesSync(path.join(root, "src/lib/helper.ts"), new Date(), new Date(Date.now() + 5000));
    archIndex.updateIndex(index, ["src/lib/helper.ts"]);
    expect(index.broken).toContainEqual({ file: "src/lib/helper.ts", specifier: "./missing" });
    expect(index.externals).toContain("left-pad");
    expect(index.totals.broken).toBe(1);
    fs.rmSync(path.join(root, "src/lib/helper.ts"));
    archIndex.updateIndex(index, ["src/lib/helper.ts"]);
    expect(index.broken).toEqual([]);
    expect(index.externals).not.toContain("left-pad");
  });
});

describe("the stored index", () => {
  it("is rejected when it is a schema-4 file or belongs to another root", () => {
    const index = archIndex.buildIndex(root);
    fs.mkdirSync(path.join(root, "database"), { recursive: true });
    fs.writeFileSync(archIndex.indexPath(root), JSON.stringify({ ...index, schema: 4 }));
    expect(archIndex.loadIndex(root)).toBeNull();
    fs.writeFileSync(archIndex.indexPath(root), JSON.stringify({ ...index, root: "/elsewhere" }));
    expect(archIndex.loadIndex(root)).toBeNull();
  });

  it("is written through a temporary file and a rename, and only when it changed", async () => {
    const index = archIndex.buildIndex(root);
    const write_ = vi.spyOn(fs.promises, "writeFile");
    const rename = vi.spyOn(fs.promises, "rename");
    const file = await archIndex.saveIndex(index);
    expect(file).toBe(archIndex.indexPath(root));
    expect(write_).toHaveBeenCalledTimes(1);
    expect(String(write_.mock.calls[0]?.[0])).toMatch(/\.tmp$/);
    expect(rename).toHaveBeenCalledTimes(1);
    expect(fs.readdirSync(path.dirname(file)).filter((name) => name.endsWith(".tmp"))).toEqual([]);

    await archIndex.saveIndex(index);
    expect(write_).toHaveBeenCalledTimes(1);

    write("src/lib/helper.ts", "export const value = 3;\n");
    fs.utimesSync(path.join(root, "src/lib/helper.ts"), new Date(), new Date(Date.now() + 5000));
    archIndex.updateIndex(index, ["src/lib/helper.ts"]);
    await archIndex.saveIndex(index);
    expect(write_).toHaveBeenCalledTimes(2);
    expect(archIndex.loadIndex(root)?.files["src/lib/helper.ts"].hash).toBe(
      index.files["src/lib/helper.ts"].hash,
    );
    vi.restoreAllMocks();
  });

  it("does not save an index it just loaded", async () => {
    await archIndex.saveIndex(archIndex.buildIndex(root));
    const loaded = await archIndex.loadIndexAsync(root);
    expect(loaded).not.toBeNull();
    const write_ = vi.spyOn(fs.promises, "writeFile");
    await archIndex.saveIndex(loaded);
    expect(write_).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });
});

describe("the boot diff", () => {
  it("finds nothing, and reads nothing, when no file moved", () => {
    const stored = archIndex.buildIndex(root);
    const spy = vi.spyOn(fs, "readFileSync");
    const result = archIndex.diffIndex(stored, root);
    expect(result).toMatchObject({ changes: [], dirty: false });
    expect(spy).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it("patches an edited file, and rebuilds with the right edges when a file came or went", () => {
    const stored = archIndex.buildIndex(root);
    write("src/lib/helper.ts", "export const value = 5;\n");
    fs.utimesSync(path.join(root, "src/lib/helper.ts"), new Date(), new Date(Date.now() + 6000));
    const edited = archIndex.diffIndex(stored, root);
    expect(edited.changes.map((c: { path: string; state: string }) => [c.path, c.state])).toEqual([
      ["src/lib/helper.ts", "changed"],
    ]);
    expect(edited.dirty).toBe(true);

    write("src/lib/extra.ts", "import { value } from './helper';\nexport default value;\n");
    fs.rmSync(path.join(root, "kernel/tools.py"));
    const moved = archIndex.diffIndex(edited.index, root);
    const states = Object.fromEntries(
      moved.changes.map((c: { path: string; state: string }) => [c.path, c.state]),
    );
    expect(states).toEqual({ "src/lib/extra.ts": "added", "kernel/tools.py": "deleted" });
    expect(moved.index.edges["src/lib/extra.ts"]).toContain("src/lib/helper.ts");
    // main.py's import of tools.py is now unresolved: a rebuild sees it, a patch would not.
    expect(moved.index.edges["kernel/main.py"]).toBeUndefined();
    expect(moved.index.totals.files).toBe(Object.keys(moved.index.files).length);
  });

  it("does not call a file deleted when the walk was cut short", () => {
    const stored = archIndex.buildIndex(root);
    const result = archIndex.diffIndex(stored, root, { caps: { files: 3 } });
    expect(result.changes.filter((c: { state: string }) => c.state === "deleted")).toEqual([]);
    expect(result.index.truncated).toBe("files");
  });
});

describe("self-maintenance index", () => {
  const sent: { channel: string; payload: unknown }[] = [];
  const start = (extra: Record<string, unknown> = {}) =>
    selfMaintenance.init({
      root,
      send: (channel: string, payload: unknown) => sent.push({ channel, payload }),
      log: () => {},
      ...extra,
    });
  beforeEach(() => {
    sent.length = 0;
  });

  it("answers requestIndex at once with building:true, then pushes the finished summary", async () => {
    let finish: (value: unknown) => void = () => {};
    const gate = new Promise((resolve) => {
      finish = resolve;
    });
    start({
      buildIndex: async (dir: string) => {
        await gate;
        return archIndex.buildIndex(dir);
      },
    });
    const first = selfMaintenance.requestIndex({ root });
    expect(first).toMatchObject({
      building: true,
      totals: { files: 0, edges: 0, broken: 0 },
      areas: {},
    });
    finish(null);
    await selfMaintenance.ensureIndex({ root });
    const pushed = sent.filter((entry) => entry.channel === "self:index").pop()?.payload as {
      building: boolean;
      totals: { files: number };
    };
    expect(pushed.building).toBe(false);
    expect(pushed.totals.files).toBeGreaterThan(0);
    expect(selfMaintenance.requestIndex({ root })).toMatchObject({ building: false });
  });

  it("starts a rebuild behind the current summary on request and says it is building", async () => {
    start();
    await selfMaintenance.ensureIndex({ root });
    const during = selfMaintenance.requestIndex({ root, rebuild: true });
    expect(during.building).toBe(true);
    expect(during.totals.files).toBeGreaterThan(0);
    // The background rebuild reads the temp tree: let it finish before the temp root is removed.
    await vi.waitFor(() => expect(selfMaintenance.requestIndex({ root })?.building).toBe(false));
  });

  it("tries again after the builder failed instead of staying stuck on indexing", async () => {
    const builder = vi
      .fn()
      .mockRejectedValueOnce(new Error("worker stopped"))
      .mockImplementation(async (dir: string) => archIndex.buildIndex(dir));
    start({ buildIndex: builder });
    await expect(selfMaintenance.ensureIndex({ root })).rejects.toThrow("worker stopped");
    const index = await selfMaintenance.ensureIndex({ root });
    expect(index?.totals.files).toBeGreaterThan(0);
    expect(builder).toHaveBeenCalledTimes(2);
  });

  it("logs a failed background build and lets the next request start it again", async () => {
    const logged: string[] = [];
    const builder = vi
      .fn()
      .mockRejectedValueOnce(new Error("disk gone"))
      .mockImplementation(async (dir: string) => archIndex.buildIndex(dir));
    start({ buildIndex: builder, log: (line: string) => logged.push(line) });
    expect(selfMaintenance.requestIndex({ root })?.building).toBe(true);
    await vi.waitFor(() => expect(logged.join("\n")).toContain("disk gone"));
    expect(selfMaintenance.requestIndex({ root })?.building).toBe(true);
    await vi.waitFor(() => expect(sent.some((entry) => entry.channel === "self:index")).toBe(true));
  });

  it("does not hand a new root the build that was running for the old one", async () => {
    const other = fs.mkdtempSync(path.join(os.tmpdir(), "friday-self-other-"));
    try {
      fs.writeFileSync(path.join(other, "package.json"), "{}");
      let release: () => void = () => {};
      const slow = new Promise<void>((resolve) => {
        release = resolve;
      });
      start({
        buildIndex: async (dir: string) => {
          if (dir === root) await slow;
          return archIndex.buildIndex(dir);
        },
      });
      const old = selfMaintenance.ensureIndex({ root });
      selfMaintenance.init({ root: other });
      const fresh = await selfMaintenance.ensureIndex({ root: other });
      expect(fresh?.root).toBe(other);
      release();
      await old;
      // The old root's result did not replace the new root's index.
      expect(selfMaintenance.summarizeIndex()?.root).toBe(other);
    } finally {
      fs.rmSync(other, { recursive: true, force: true });
    }
  });

  it("finds an edit made while closed through the worker and assesses it", async () => {
    start();
    await selfMaintenance.ensureIndex({ root });
    selfMaintenance.init({ root, send: () => {}, log: () => {} });
    write("kernel/tools.py", "def run():\n    return 2\n");
    fs.utimesSync(path.join(root, "kernel/tools.py"), new Date(), new Date(Date.now() + 8000));
    const changes = await selfMaintenance.detectOfflineChanges(root);
    expect(changes.map((c: { path: string; state: string }) => [c.path, c.state])).toEqual([
      ["kernel/tools.py", "changed"],
    ]);
    const entry = await selfMaintenance.assessBatch(changes);
    expect(entry?.verdict).toBe("restart");
    expect(entry?.files.map((f: { path: string }) => f.path)).toContain("kernel/tools.py");
    // Nothing left to find the second time.
    expect(await selfMaintenance.detectOfflineChanges(root)).toEqual([]);
  });

  it("asks once for a file that changes again, and never for the copy a safe write leaves", async () => {
    start();
    await selfMaintenance.ensureIndex({ root });
    const edit = (rel: string, state = "changed") => ({ path: rel, state, area: "config" });
    const first = await selfMaintenance.assessBatch([edit("config/a.json")]);
    const other = await selfMaintenance.assessBatch([edit("config/b.json")]);
    const again = await selfMaintenance.assessBatch([
      edit("config/a.json"),
      edit("config/a.json.bak", "added"),
    ]);
    expect(again.files.map((file: { path: string }) => file.path)).toEqual(["config/a.json"]);
    const waiting = selfMaintenance.snapshot().pending.map((entry: { id: string }) => entry.id);
    expect(waiting).toContain(other.id);
    expect(waiting).toContain(again.id);
    expect(waiting).not.toContain(first.id);
    expect(await selfMaintenance.assessBatch([edit("config/a.json.bak")])).toBeNull();
  });

  it("does not ask the owner to adopt what FRIDAY wrote down herself", async () => {
    start();
    await selfMaintenance.ensureIndex({ root });
    const edit = (rel: string) => ({ path: rel, state: "changed", area: "other" });
    const own = [
      "boot.json",
      "integrity.json",
      "workspace.json",
      "state/friday.brain.v1.json",
      "data/workspace-index.json",
      "plugins/data/break-coach/state.json",
      "config/github.json",
      "config/security/plugin-schedule.json",
    ];
    expect(await selfMaintenance.assessBatch(own.map(edit))).toBeNull();
    // A real change beside them is still asked for, alone.
    const entry = await selfMaintenance.assessBatch(
      [...own, "config/kernel.yaml", "plugins/demo/index.cjs"].map(edit),
    );
    expect(entry.files.map((file: { path: string }) => file.path)).toEqual([
      "config/kernel.yaml",
      "plugins/demo/index.cjs",
    ]);
  });
});
