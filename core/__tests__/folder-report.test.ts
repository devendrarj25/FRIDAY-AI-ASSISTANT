/**
 * What FRIDAY knows of her folder (electron/folder-report.cjs): her own files against the record of the build, the owner's
 * things by the one table, what is misplaced, left over or there twice, a repair only from a proven copy, and a tidying
 * that is taken back byte for byte. In a folder with a name as the owner may give one.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeTemp } from "./helpers/temp-dir";

const load = createRequire(import.meta.url);
// The electron side answers loose JSON.
type Any = any;
const folder = load("../../electron/folder-report.cjs") as Any;
const contract = load("../../electron/friday-contract.cjs") as Any;
const capabilities = load("../../electron/capabilities.cjs") as Any;
const registry = load("../../electron/root-registry.cjs") as Any;
const { itemHash } = load("../../electron/builtins-sync.cjs") as Any;

const REPO = path.resolve(__dirname, "../..");
const sha = (text: string) => crypto.createHash("sha256").update(text).digest("hex");
const DAY = 86_400_000;
let base = "";
let root = "";
let app = "";
const write = (home: string, rel: string, text: string, age = 0) => {
  const file = path.join(home, ...rel.split("/"));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  if (age) fs.utimesSync(file, new Date(Date.now() - age), new Date(Date.now() - age));
};
const skill = (name: string, version = 1) =>
  JSON.stringify({ name, version, description: name, risk: "safe" });
/** The installed app: two built-in skills and two files of the service, with the record of its build. */
function build(files: Record<string, string>, { perFile = true, release = "1.3.5.7" } = {}) {
  fs.rmSync(app, { recursive: true, force: true });
  for (const [rel, text] of Object.entries(files)) write(app, rel, text);
  const skills = [...new Set(Object.keys(files).filter((f) => f.startsWith("skills/")))].map(
    (rel) => rel.split("/").slice(0, 3).join("/"),
  );
  write(
    app,
    "builtins.json",
    JSON.stringify({
      schema: 1,
      release,
      trees: {
        skills: [...new Set(skills)].map((id) => ({
          id,
          segment: "core",
          path: id,
          version: "1",
          sha256: itemHash(path.join(app, id)),
        })),
      },
      ...(perFile
        ? {
            files: Object.fromEntries(
              Object.entries(files).map(([rel, text]) => [
                rel,
                `${Buffer.byteLength(text)} ${sha(text)}`,
              ]),
            ),
          }
        : {}),
    }),
  );
}
const SHIPPED = {
  "skills/core/math-tools/skill.json": skill("Math tools"),
  "skills/core/json-tools/skill.json": skill("JSON tools"),
  "kernel/main.py": "print('friday')\n",
  "character/friday.glb": "figure",
};
const look = (more: Any = {}) => folder.report({ root, appRoot: app, version: "1.3.5.7", ...more });
const states = (seen: Any) =>
  Object.fromEntries(seen.rows.map((row: Any) => [row.path, `${row.state} ${row.fix}`]));
const tree = (dir: string): Record<string, string> =>
  Object.fromEntries(
    (fs.readdirSync(dir, { recursive: true, withFileTypes: true }) as fs.Dirent[])
      .filter((one) => one.isFile())
      .map((one) => {
        const full = path.join(one.parentPath, one.name);
        return [path.relative(dir, full), sha(fs.readFileSync(full, "latin1"))] as const;
      })
      .filter(([name]) => !/^(?:backup|system|integrity\.json|config.capabilities)/.test(name))
      .sort(),
  );

beforeEach(() => {
  base = makeTemp("folder-report-");
  root = path.join(base, "मेरा FRIDAY & App (1)");
  app = path.join(root, "App", "resources");
  fs.mkdirSync(root, { recursive: true });
  build(SHIPPED);
  capabilities.resetIndex();
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

describe("her own files", () => {
  it("are all there, and a second look reads only what moved", () => {
    const seen = look();
    expect(seen).toMatchObject({ ok: true, how: "files", rows: [], counts: { checked: 4 } });
    // Changed without a trace in size and time: only a full look sees it.
    const file = path.join(app, "kernel", "main.py");
    const { mtime } = fs.statSync(file);
    fs.writeFileSync(file, "print('fridaX')\n");
    fs.utimesSync(file, mtime, mtime);
    expect(look().ok).toBe(true);
    expect(states(look({ deep: true }))).toEqual({ "kernel/main.py": "changed repair" });
  });

  it("missing and damaged ones are named, in Doctor too, and never called healthy", () => {
    fs.rmSync(path.join(app, "skills/core/json-tools"), { recursive: true });
    fs.appendFileSync(path.join(app, "skills/core/math-tools/skill.json"), "\n// damaged");
    // The same skill whole in the source folder does not hide the damaged one that runs.
    write(root, "skills/core/math-tools/skill.json", SHIPPED["skills/core/math-tools/skill.json"]);
    const seen = look();
    expect(states(seen)).toEqual({
      "skills/core/json-tools/skill.json": "missing repair",
      "skills/core/math-tools/skill.json": "changed repair",
    });
    expect(folder.doctorRow(seen)).toMatchObject({
      ok: false,
      detail: expect.stringMatching(/^1 missing, 1 changed of 4: .*Say "repair your files"$/),
    });
    expect(folder.doctorRow(null)).toMatchObject({ ok: true, detail: "not checked yet" });
  });

  it("a build without the list of files is still checked item by item", () => {
    build(SHIPPED, { perFile: false });
    expect(look()).toMatchObject({ ok: true, how: "items", counts: { checked: 2 } });
    fs.rmSync(path.join(app, "skills/core/json-tools"), { recursive: true });
    expect(states(look())).toEqual({ "skills/core/json-tools": "missing repair" });
    expect(folder.repair({ root, appRoot: app })).toMatchObject({ ok: false, repaired: [] });
  });

  it("are put back only from a copy with the right checksum, and a changed one is kept", () => {
    write(app, "kernel/main.py", "damaged");
    fs.rmSync(path.join(app, "character/friday.glb"));
    write(root, "kernel/main.py", "a newer source\n");
    write(root, "public/character/friday.glb", "figure");
    write(root, "installer/installers/FRIDAY-Setup-1.3.5.7.exe", "setup");
    const first = folder.repair({ root, appRoot: app, version: "1.3.5.7", now: 0 });
    expect(first).toMatchObject({
      ok: false,
      repaired: ["character/friday.glb"],
      left: [{ path: "kernel/main.py" }],
      setup: "installer/installers/FRIDAY-Setup-1.3.5.7.exe",
    });
    expect(fs.readFileSync(path.join(app, "kernel/main.py"), "utf8")).toBe("damaged");
    write(root, "kernel/main.py", SHIPPED["kernel/main.py"]);
    expect(folder.repair({ root, appRoot: app, now: 0 })).toMatchObject({
      ok: true,
      repaired: ["kernel/main.py"],
    });
    expect(
      fs.readFileSync(path.join(root, "backup/repair-19700101-000000/kernel/main.py"), "utf8"),
    ).toBe("damaged");
    expect(look({ deep: true }).ok).toBe(true);
  });

  it("says what an update brought, changed and took away", () => {
    look();
    build(
      {
        ...SHIPPED,
        "skills/core/math-tools/skill.json": skill("Math tools", 2),
        "skills/core/api-builder/skill.json": skill("API builder"),
      },
      { release: "1.3.5.8" },
    );
    fs.rmSync(path.join(app, "skills/core/json-tools"), { recursive: true });
    const text = fs.readFileSync(path.join(app, "builtins.json"), "utf8");
    const manifest = JSON.parse(text);
    manifest.trees.skills = manifest.trees.skills.filter((row: Any) => !/json/.test(row.id));
    delete manifest.files["skills/core/json-tools/skill.json"];
    fs.writeFileSync(path.join(app, "builtins.json"), JSON.stringify(manifest));
    const seen = look({ version: "1.3.5.8" });
    expect(seen.update).toMatchObject({
      from: "1.3.5.7",
      to: "1.3.5.8",
      added: [{ id: "skills/core/api-builder", name: "API builder" }],
      updated: [{ id: "skills/core/math-tools", name: "Math tools" }],
      removed: [{ id: "skills/core/json-tools", name: "JSON tools" }],
    });
    expect(seen.deep).toBe(true);
    // The CMD update of the folder is told too, until it is taken back.
    const summary = {
      at: "2026-12-26T10:00:00.000Z",
      version: { from: "1.3.5.7", to: "1.3.5.8" },
      files: { added: 3, changed: 2, removed: 1 },
      items: { added: ["skills/core/new-one"], changed: [], removed: [] },
      stayed: { edits: ["src/a.ts"], replacedEdits: [], sameName: ["config/x.json"] },
    };
    write(root, "system/update-summary.json", JSON.stringify(summary));
    expect(look().folderUpdate).toMatchObject({
      from: "1.3.5.7",
      to: "1.3.5.8",
      added: ["new-one"],
      edits: 1,
      replacedEdits: ["config/x.json"],
    });
    write(root, "system/update-summary.json", JSON.stringify({ ...summary, undone: true }));
    expect(look().folderUpdate).toBeUndefined();
    // It stays to be told until the next update.
    expect(look({ version: "1.3.5.8" }).update.to).toBe("1.3.5.8");
  });
});

describe("the owner's folder", () => {
  /** One thing of each sort, and things of his that must never be named as a fault. */
  function mess() {
    write(root, "electron/main.cjs", "source");
    write(root, "electron/legacy-items.json", '{"shipped":{"skills/core":{"math-tools":"~x"}}}');
    write(root, "skills/core/math-tools/skill.json", skill("Math tools", 9));
    write(root, "skills/core/mera/skill.json", skill("Mera"));
    write(root, "skills/custom/apna/skill.json", skill("Apna"));
    write(root, "downloads/big.zip.partial", "cut", 30 * DAY);
    write(root, "downloads/now.zip.partial", "running");
    write(root, "library/imported/images/a.png", "p".repeat(4000), 9 * DAY);
    write(root, "downloads/a (1).png", "p".repeat(4000));
    write(root, "projects/kaam/notes.partial", "his", 90 * DAY);
    write(root, "projects/kaam/a.png", "p".repeat(4000));
    write(root, "config/kernel.yaml", "edited: by him");
    write(root, "Mere papers/list.txt", "his");
    write(root, "plugins/data/gone-plugin/notes.json", "{}");
    write(root, "updates/unsorted/pack/x.bin", "?");
    fs.mkdirSync(path.join(root, "frontend"), { recursive: true });
  }

  it("is read by the one table: his edits are no fault, and every loose end is named once", () => {
    mess();
    const seen = look();
    expect(seen.ok).toBe(true);
    expect(states(seen)).toEqual({
      "skills/core/mera": "misplaced tidy",
      "downloads/big.zip.partial": "stale tidy",
      frontend: "stale tidy",
      "downloads/a (1).png": "duplicate tidy",
      "plugins/data/gone-plugin": "stray name",
      "updates/unsorted": "stray name",
      "Mere papers": "unknown name",
    });
    expect(folder.doctorRow(seen).detail).toMatch(/4 things to tidy$/);
  });

  it("is tidied by moves alone, and Undo brings back every byte and switch", () => {
    mess();
    write(root, "config/capabilities.json", '{"schema":2,"skills/core/mera":true}');
    const before = tree(root);
    const items: string[][] = [];
    const onItem = (from: string, to: string) => items.push([from, to]);
    const done = folder.tidy({ root, appRoot: app, onItem });
    expect(done).toMatchObject({ ok: true });
    expect(done.moved).toHaveLength(4);
    expect(items).toEqual([["skills/core/mera", "skills/custom/mera"]]);
    expect(states(look())).not.toHaveProperty("downloads/a (1).png");
    expect(fs.existsSync(path.join(root, "library/imported/images/a.png"))).toBe(true);
    expect(look().lastTidy).toMatchObject({ id: done.id, moved: 4 });
    expect(folder.undoTidy({ root, onItem })).toMatchObject({ ok: true, id: done.id });
    expect(tree(root)).toEqual(before);
    expect(items[1]).toEqual(["skills/custom/mera", "skills/core/mera"]);
    expect(folder.undoTidy({ root })).toMatchObject({ ok: false, back: [] });
  });

  it("moves only what he said yes to, and only while its reason still holds", () => {
    mess();
    const one = folder.tidy({
      root,
      appRoot: app,
      paths: ["frontend", "projects/kaam/a.png", "Mere papers", "../outside"],
    });
    expect(one.moved.map((row: Any) => row.from)).toEqual(["frontend"]);
    expect(one.left).toHaveLength(3);
    expect(fs.existsSync(path.join(root, "Mere papers/list.txt"))).toBe(true);
    // A look compares pieces, a move every byte: two files that differ in between are both his.
    const body = "q".repeat(400_000);
    write(root, "downloads/v1.bin", body);
    write(root, "downloads/v2.bin", `${body.slice(0, 100_000)}X${body.slice(100_001)}`);
    expect(states(look())["downloads/v2.bin"]).toBe("duplicate tidy");
    const two = folder.tidy({ root, appRoot: app, paths: ["downloads/v2.bin"] });
    expect(two).toMatchObject({
      moved: [],
      left: [{ why: "it is not the same as downloads/v1.bin" }],
    });
  });

  it("a tidying that was cut in the middle is taken back, and nothing new is written over", () => {
    mess();
    const before = tree(root);
    const done = folder.tidy({ root, appRoot: app });
    // The power went after the first two moves: the journal names four, the disk holds two of them moved.
    for (const move of done.moved.slice(2))
      fs.renameSync(path.join(root, move.to), path.join(root, move.from));
    expect(folder.undoTidy({ root })).toMatchObject({ ok: true, back: expect.any(Array) });
    expect(tree(root)).toEqual(before);
    const again = folder.tidy({ root, appRoot: app, paths: ["downloads/a (1).png"], now: 0 });
    write(root, "downloads/a (1).png", "new");
    expect(folder.undoTidy({ root, id: again.id })).toMatchObject({ ok: false, back: [] });
    expect(fs.readFileSync(path.join(root, "downloads/a (1).png"), "utf8")).toBe("new");
    // A journal never leads out of the folder.
    write(
      root,
      "backup/tidy-20260101-000000/journal.json",
      JSON.stringify({ at: 1, moves: [{ from: "../../x", to: "skills" }] }),
    );
    folder.undoTidy({ root, id: "tidy-20260101-000000" });
    expect(fs.existsSync(path.join(root, "skills"))).toBe(true);
  });

  it("never takes a part out of a voice or an unpacked archive, nor the only copy behind a link", () => {
    const same = "s".repeat(3000);
    for (const file of ["voices/hindi/config.json", "voices/english/config.json"])
      write(root, file, same);
    for (const file of ["downloads/a/LICENSE", "downloads/b/LICENSE"]) write(root, file, same);
    write(root, "assets/one.png", "o".repeat(3000));
    fs.symlinkSync(path.join(root, "assets"), path.join(root, "resources"), "junction");
    expect(look().rows.filter((row: Any) => row.state === "duplicate")).toEqual([]);
  });

  it("a tidying whose copies he deleted himself does not hold up the Undo of the one before", () => {
    write(root, "library/imported/images/a.png", "p".repeat(4000), 9 * DAY);
    write(root, "downloads/a.png", "p".repeat(4000));
    write(root, "downloads/old.zip.partial", "cut", 30 * DAY);
    const at = Date.now();
    const first = folder.tidy({ root, paths: ["downloads/a.png"], now: at });
    const second = folder.tidy({ root, paths: ["downloads/old.zip.partial"], now: at + 5000 });
    fs.rmSync(path.join(root, "backup", second.id, "files"), { recursive: true });
    expect(folder.undoTidy({ root })).toMatchObject({ ok: false, id: second.id, back: [] });
    expect(folder.undoTidy({ root })).toMatchObject({
      ok: true,
      id: first.id,
      back: ["downloads/a.png"],
    });
  });

  it("a move onto another drive that is cut leaves nothing half in its place", () => {
    write(root, "skills/core/mera/skill.json", skill("Mera"));
    write(root, "electron/main.cjs", "source");
    write(root, "electron/legacy-items.json", '{"shipped":{"skills/core":{}}}');
    const nodeFs = load("node:fs");
    const real = { renameSync: nodeFs.renameSync, cpSync: nodeFs.cpSync };
    const from = path.join(root, "skills/core/mera");
    nodeFs.renameSync = (a: string, b: string) => {
      if (a === from) throw Object.assign(new Error("another drive"), { code: "EXDEV" });
      return real.renameSync(a, b);
    };
    nodeFs.cpSync = (_a: string, b: string) => {
      fs.mkdirSync(b, { recursive: true });
      fs.writeFileSync(path.join(b, "half"), "x");
      throw new Error("the power went");
    };
    try {
      expect(folder.tidy({ root })).toMatchObject({ ok: false, moved: [] });
      expect(fs.existsSync(path.join(root, "skills/custom/mera"))).toBe(false);
      expect(folder.undoTidy({ root })).toMatchObject({ ok: true });
      nodeFs.cpSync = real.cpSync;
      expect(folder.tidy({ root, now: Date.now() + 5000 })).toMatchObject({ ok: true });
    } finally {
      Object.assign(nodeFs, real);
    }
    expect(fs.existsSync(from)).toBe(false);
    expect(fs.readdirSync(path.join(root, "skills/custom"))).toEqual(["mera"]);
  });

  it("says of one path whose it is and what happens to it", () => {
    mess();
    const whose = (name: string) => folder.whoseIs({ root, appRoot: app }, name);
    expect(whose("config/kernel.yaml")).toMatchObject({
      hers: true,
      kind: "shipped",
      exists: true,
    });
    expect(whose("config/mine.json")).toMatchObject({
      hers: false,
      kind: "settings",
      exists: false,
    });
    expect(whose(path.join(root, "state"))).toMatchObject({ kind: "data", path: "state" });
    expect(whose("skills/core/mera")).toMatchObject({
      hers: false,
      note: "misplaced:skills/custom",
      update: "stays as it is",
    });
    expect(whose("skills/core/math-tools")).toMatchObject({ hers: true });
    // A folder with both in it is said to be both, in an answer and on the page.
    expect(whose("skills").both).toEqual({
      hers: ["skills/core/", "skills/system/"],
      his: ["skills/custom/", "skills/installed/"],
    });
    expect(whose("skills/custom").both).toBeUndefined();
    expect(whose("state").both).toBeUndefined();
    const labels = Object.fromEntries(
      folder.mapOf(root).map((row: { path: string; label: string }) => [row.path, row.label]),
    );
    expect(labels).toMatchObject({
      "config/": "FRIDAY's and yours",
      "state/": "Your data",
      "skills/core/": "Comes with FRIDAY",
    });
    expect(whose("Mere papers")).toMatchObject({ kind: "unknown", hers: false });
    expect(whose("../elsewhere")).toMatchObject({ inside: false });
    expect(whose("C:\\Users\\x\\a.txt")).toMatchObject({ inside: false });
  });

  it("a folder an update laid down brings no pending change of its own", () => {
    write(root, "src/a.ts", "new");
    write(root, "src/b.ts", "edited by him");
    write(
      root,
      "system/update-archive.json",
      JSON.stringify({ files: { "src/a.ts": sha("new"), "src/b.ts": sha("as it came") } }),
    );
    expect(
      folder.notFromUpdate(root, [
        { path: "src/a.ts" },
        { path: "src/b.ts" },
        { path: "src/c.ts" },
      ]),
    ).toEqual([{ path: "src/b.ts" }, { path: "src/c.ts" }]);
  });
});

describe("the list of capabilities after an update of the folder", () => {
  it("an item the app does not have yet is FRIDAY's own, off, and never added by the owner", () => {
    write(root, "electron/legacy-items.json", '{"shipped":{"skills/core":{"brand-new":"~x"}}}');
    write(root, "skills/core/brand-new/skill.json", skill("Brand new"));
    write(root, "skills/core/mera/skill.json", skill("Mera"));
    write(root, "config/capabilities.json", '{"schema":2,"skills/core/brand-new":true}');
    const roots = { appRoot: app, workspaceRoot: root };
    const item = (id: string) => capabilities.list(roots).items.find((one: Any) => one.id === id);
    expect(item("skills/core/brand-new")).toMatchObject({
      status: "unbuilt",
      enabled: false,
      provenance: null,
    });
    expect(item("skills/core/mera")).toMatchObject({ status: "custom", provenance: "user" });
    const shown = capabilities
      .withRuns(capabilities.list(roots), root)
      .items.find((one: Any) => one.id === "skills/core/brand-new");
    expect(shown).toMatchObject({ origin: "app", editable: false, runnable: false });
    expect(capabilities.setEnabled(roots, "skills/core/brand-new", true)).toMatchObject({
      ok: false,
      error: expect.stringContaining("after the next build"),
    });
  });

  it("a newer copy of a built-in in the source folder is no old copy of his", () => {
    write(root, "electron/legacy-items.json", '{"shipped":{"skills/core":{"math-tools":"~x"}}}');
    write(root, "skills/core/math-tools/skill.json", skill("Math tools", 5));
    const item = capabilities
      .list({ appRoot: app, workspaceRoot: root })
      .items.find((one: Any) => one.id === "skills/core/math-tools");
    expect(item).toMatchObject({ origin: "app", status: "builtin" });
    expect(item).not.toHaveProperty("untestedCopy");
    expect(item).not.toHaveProperty("staleOverride");
  });

  it("every item that ships today is on the list of releases", () => {
    const ids = capabilities
      .list({ appRoot: REPO, workspaceRoot: null })
      .items.filter((one: Any) => one.tree !== "models")
      .map((one: Any) => one.id);
    expect(ids.length).toBeGreaterThan(300);
    expect(ids.filter((id: string) => !folder.isReleased("", id))).toEqual([]);
    for (const [name, segment] of Object.entries(folder.HOME))
      expect(contract.classOf(`${name}/${segment}/x`).kind).toBe("custom");
  });
});

describe("the record of the look", () => {
  it("is kept in integrity.json beside the structure, and one look serves every caller", async () => {
    registry.writeIntegrity(root, ["config"], { version: "1.3.5.7" });
    let runs = 0;
    const run = async (data: Any) => {
      runs += 1;
      await Promise.resolve();
      return folder.report(data);
    };
    const options = { root, appRoot: app, version: "1.3.5.7" };
    const [one, two] = await Promise.all([
      registry.folderReport(options, { run }),
      registry.folderReport(options, { run }),
    ]);
    expect(runs).toBe(1);
    expect(one).toBe(two);
    expect(folder.noticeOf(one.news)).toBeNull();
    // What is new is told once; the next look is quiet about it.
    write(app, "kernel/main.py", "damaged");
    fs.mkdirSync(path.join(root, "frontend"));
    const told = folder.noticeOf((await registry.folderReport(options, { run })).news);
    expect(told).toMatchObject({ title: "1 of my own files is missing or changed" });
    expect(folder.noticeOf((await registry.folderReport(options, { run })).news)).toBeNull();
    expect(registry.lastFolderReport(root)).toMatchObject({ how: "files", counts: { checked: 4 } });
    // The next start writes the structure again and keeps what was seen.
    registry.writeIntegrity(root, ["config"], { version: "1.3.5.7" });
    const kept = JSON.parse(fs.readFileSync(path.join(root, "integrity.json"), "utf8"));
    expect(kept).toMatchObject({ schemaVersion: 2, folders: {}, own: { how: "files" } });
  });
});
