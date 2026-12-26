/**
 * An update brings every thing FRIDAY ships and writes in no place of the owner's, on every route, and Undo gives the
 * folder back as it was. The folder has a name with Hindi letters, spaces, "&" and "(1)", and one file of his in every
 * place of the one table (electron/friday-contract.cjs PATHS) that is not FRIDAY's.
 * Temporary folders only; no network, no clock, no Windows.
 */
import { afterAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";

const require_ = createRequire(import.meta.url);
const base = path.resolve(import.meta.dirname, "../..");
const engine = require_(path.join(base, "scripts/update-root.cjs"));
const archive = require_(path.join(base, "scripts/update-root-archive.cjs"));
const snapshots = require_(path.join(base, "scripts/update-root-snapshots.cjs"));
const retired = require_(path.join(base, "scripts/retired-files.cjs"));
const words = require_(path.join(base, "scripts/update-summary.cjs"));
const sourceUpdate = require_(path.join(base, "electron/source-update.cjs"));
const importer = require_(path.join(base, "electron/importer.cjs"));
const contract = require_(path.join(base, "electron/friday-contract.cjs"));
const seed = require_(path.join(base, "electron/config-seed.cjs"));

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "friday-brings-"));
afterAll(() => fs.rmSync(sandbox, { recursive: true, force: true }));
let n = 0;
const fresh = (name: string) => {
  const dir = path.join(sandbox, `t${(n += 1)}`, name);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};
const HIS_NAME = "मेरा FRIDAY & App (1)";

type Files = Record<string, string>;
const at = (root: string, rel: string) => path.join(root, ...rel.split("/"));
const write = (root: string, files: Files) => {
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(at(root, rel)), { recursive: true });
    fs.writeFileSync(at(root, rel), text);
  }
};
const read = (root: string, rel: string) => {
  try {
    return fs.readFileSync(at(root, rel), "utf8");
  } catch {
    return null;
  }
};
/** Every file of the folder with its text, but what the update keeps for itself. */
const tree = (root: string) => {
  const out: Files = {};
  const walk = (rel: string) => {
    for (const entry of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      const child = rel ? `${rel}/${entry.name}` : entry.name;
      if (/^(backup\/update-|backups\/import-|updates\/|system\/update|temporary$)/.test(child))
        continue;
      if (entry.isDirectory()) walk(child);
      else out[child] = read(root, child) as string;
    }
  };
  walk("");
  return out;
};

const table = JSON.parse(
  fs.readFileSync(path.join(base, "config/project-structure.json"), "utf8"),
) as { version: number; paths: Array<{ path: string; kind: string; about: string }> };
/** The table of a later FRIDAY: three places this one does not know, and one it has no right to open. */
const laterTable = JSON.stringify({
  ...table,
  paths: [
    ...table.paths.filter((row) => row.path !== "memory/"),
    { path: "config/new.json", kind: "shipped", about: "a new default" },
    { path: "tools/brandnew/", kind: "shipped", about: "a new kind of tool" },
    { path: "newtop/", kind: "source", about: "a new folder" },
    { path: "memory/", kind: "source", about: "not hers to say" },
  ],
});

const version = (minor: number) => `{"major":1,"minor":${minor},"patch":0}\n`;
const shipped = (minor: number, extra: Files = {}): Files => ({
  ".gitignore": "node_modules/\n",
  "package.json": JSON.stringify({
    name: "friday",
    version: `1.${minor}.0`,
    dependencies: { left: `^${minor}.0.0`, ...(minor > 1 ? { fresh: "^1.0.0" } : {}) },
  }),
  "package-lock.json": `{"lock":${minor}}\n`,
  "config/friday-version.json": version(minor),
  "config/kernel.yaml": `version: ${minor}\n`,
  "config/project-structure.json": minor > 1 ? laterTable : JSON.stringify(table),
  "electron/main.cjs": `// main ${minor}\n`,
  "electron/data-migrations.cjs": `[{ id: "0001-config-capabilities" }${minor > 1 ? ', { id: "0002-voiceprint-home" }' : ""}]\n`,
  "kernel/requirements.txt": `fastapi>=0.${minor}.0\n`,
  "scripts/update-root.cjs": `// engine ${minor}\n`,
  "src/app.txt": `app ${minor}\n`,
  "src/edited.txt": `edited ${minor}\n`,
  "skills/core/lists/skill.json": `{"v":${minor}}`,
  ...extra,
});
const ONE = shipped(1, { "src/gone.txt": "gone later\n", "agents/core/old/manifest.json": "{}" });
const TWO = shipped(2, {
  "config/new.json": "{}",
  "tools/brandnew/x/tool.json": "{}",
  "newtop/a.txt": "new\n",
  "skills/core/fresh/skill.json": "{}",
  // None of these may ever arrive.
  "memory/planted.json": "planted",
  "skills/custom/planted/skill.json": "planted",
  "models/planted.ts": "planted",
  "plugins/data/planted.json": "planted",
  "glossary/planted.json": "planted",
  "stray.txt": "nobody listed it",
});
const NEVER = [
  "memory/planted.json",
  "skills/custom/planted/skill.json",
  "models/planted.ts",
  "plugins/data/planted.json",
  "glossary/planted.json",
  "stray.txt",
];

/** One file of his in every place that is not hers; the places the update itself writes in are left out. */
const his: Files = {};
for (const row of contract.PATHS as Array<{ path: string; kind: string }>) {
  if (["source", "shipped", "generated", "backup"].includes(row.kind)) continue;
  if (/^(updates\/|node_modules|\.git)/.test(row.path)) continue;
  const rel = row.path.replace(/\*$/, ".mine").replace(/\/$/, "/mine.txt");
  his[rel] = `his ${rel}`;
}
his["config/a-choice-nobody-listed.json"] = '{"mine":true}';
his["my own folder/letter.txt"] = "dear";
his["notes of mine.md"] = "mine";

const deps = {
  out: () => {},
  isRunning: () => false,
  runNpm: () => 0,
  width: () => 100,
  hosts: { web: "http://127.0.0.1:1", codeload: "http://127.0.0.1:1", api: "http://127.0.0.1:1" },
  canAsk: () => false,
};
type Row = { state: string; what: string; detail: string };
type Result = {
  code: number;
  rows: Row[];
  message: string;
  needsYou?: string[];
  summary?: ReturnType<typeof words.describe>;
};
const source = (files: Files) => {
  const dir = fresh("FRIDAY-AI-ASSISTANT-main");
  write(dir, files);
  return dir;
};
const update = (root: string, files: Files, more = {}): Promise<Result> =>
  engine.updateRoot({ root, zip: source(files), ...more }, deps);
const undo = (root: string): Promise<Result> =>
  snapshots.undoUpdate({ root, snapshot: snapshots.listSnapshots(root)[0].name }, deps);
const row = (r: Result, what: string) => r.rows.find((one) => one.what === what)?.detail || "";

/** A folder at version one with his files and one edit, whose record of version one is there. */
async function atOne() {
  const root = fresh(HIS_NAME);
  write(root, ONE);
  write(root, his);
  const first = await update(root, ONE);
  expect(first.code, first.message).toBe(0);
  write(root, { "src/edited.txt": "my edit\n" });
  return root;
}
const missingOrChanged = (root: string, files: Files) =>
  Object.keys(files).filter((rel) => read(root, rel) !== files[rel]);

describe("npm run update:root from an archive", () => {
  it("brings new names, kinds and folders, writes in no place of his, and says in plain words what changed", async () => {
    const root = await atOne();
    const r = await update(root, TWO);
    expect(r.code, r.message).toBe(0);
    const arrives = Object.keys(TWO).filter((rel) => !NEVER.includes(rel));
    expect(arrives.filter((rel) => read(root, rel) !== TWO[rel])).toEqual([]);
    expect(NEVER.filter((rel) => read(root, rel) !== null)).toEqual([]);
    expect(missingOrChanged(root, his)).toEqual([]);
    // What went is gone with the folder it leaves empty; a folder setup makes stays.
    expect(read(root, "src/gone.txt")).toBeNull();
    expect(fs.existsSync(at(root, "agents/core/old"))).toBe(false);
    expect(fs.existsSync(at(root, "agents/core"))).toBe(true);
    expect(row(r, "not placed")).toContain("stray.txt");
    expect(r.needsYou).toEqual(["src/edited.txt"]);

    expect(row(r, "version")).toBe("FRIDAY 1.1.0 -> 1.2.0");
    expect(row(r, "new in FRIDAY")).toBe("1 skill (fresh), 1 tool (x)");
    expect(row(r, "improved")).toBe("1 skill (lists)");
    expect(row(r, "not shipped now")).toBe("1 agent (old)");
    expect(row(r, "defaults")).toContain("defaults of the service (kernel.yaml)");
    expect(row(r, "program packages")).toBe("fresh (new), left ^1.0.0 -> ^2.0.0");
    expect(row(r, "python changes")).toContain("fastapi >=0.1.0 -> >=0.2.0");
    expect(row(r, "your data later")).toContain("0002-voiceprint-home");
    expect(row(r, "stayed as it was")).toMatch(/^\d+ files of yours/);
    const kept = JSON.parse(read(root, words.FILE) as string);
    expect(kept).toMatchObject({ route: "archive", version: { from: "1.1.0", to: "1.2.0" } });
    expect(kept.stayed.replacedEdits).toEqual(["src/edited.txt"]);
  });

  for (const script of ["this", "an older"] as const)
    it(`Undo of an update by ${script} script gives the folder back as it was; a new file he edited stays and is named`, async () => {
      const root = await atOne();
      const was = tree(root);
      expect((await update(root, TWO)).code).toBe(0);
      if (script === "an older") {
        const file = at(root, `backup/${snapshots.listSnapshots(root)[0].name}/manifest.json`);
        const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
        delete manifest.addedFiles;
        fs.writeFileSync(file, JSON.stringify(manifest));
      }
      write(root, {
        "newtop/a.txt": "I wrote in it\n",
        "package-lock.json": '{"lock":"refreshed"}',
      });
      const r = await undo(root);
      expect(r.code, r.message).toBe(0);
      expect(tree(root)).toEqual({ ...was, "newtop/a.txt": "I wrote in it\n" });
      expect(row(r, "your edits")).toContain("newtop/a.txt");
      expect(r.message).toContain("npm ci and npm run setup:python");
      expect(JSON.parse(read(root, words.FILE) as string).undone).toBe(true);
      // And forward again: the same new version, whole.
      expect((await update(root, TWO)).code).toBe(0);
      expect(read(root, "skills/core/fresh/skill.json")).toBe("{}");
    });

  it("an Undo that was cut off goes on when it is started again, and an update instead brings everything", async () => {
    const root = await atOne();
    const was = tree(root);
    expect((await update(root, TWO)).code).toBe(0);
    // Cut at each write in turn: the process ends there, whatever it was doing.
    for (const [cut, again] of [
      [1, undo],
      [3, undo],
      [6, (dir: string) => update(dir, TWO)],
    ] as const) {
      const dir = fresh(HIS_NAME);
      fs.cpSync(root, dir, { recursive: true });
      const script = `const fs = require("node:fs"); const put = fs.copyFileSync; let n = 0;
        fs.copyFileSync = (from, to, ...more) => {
          if (/^(?!.*backup).*\\.partial$/.test(to) && ++n === ${cut}) { fs.writeFileSync(to, "ha"); process.exit(77); }
          return put(from, to, ...more);
        };
        const s = require(${JSON.stringify(path.join(base, "scripts/update-root-snapshots.cjs"))});
        s.undoUpdate({ root: ${JSON.stringify(dir)}, snapshot: s.listSnapshots(${JSON.stringify(dir)})[0].name }, { runNpm: () => 0 });`;
      expect(spawnSync(process.execPath, ["-e", script]).status).toBe(77);
      const r = await again(dir);
      expect(r.code, r.message).toBe(0);
      if (again === undo) expect(tree(dir)).toEqual(was);
      else {
        const arrives = Object.keys(TWO).filter((rel) => !NEVER.includes(rel));
        expect(arrives.filter((rel) => read(dir, rel) !== TWO[rel])).toEqual([]);
        expect(missingOrChanged(dir, his)).toEqual([]);
      }
    }
  });

  it("an Undo that meets a file another program holds says so, is not over, and goes on when it is free", async () => {
    const root = await atOne();
    const was = tree(root);
    expect((await update(root, TWO)).code).toBe(0);
    const real = fs.renameSync;
    fs.renameSync = ((from: string, to: string) => {
      if (String(to) === at(root, "src/app.txt"))
        throw Object.assign(new Error("EBUSY: resource busy or locked"), { code: "EBUSY" });
      return real(from, to);
    }) as typeof fs.renameSync;
    let r: Result;
    try {
      r = await undo(root);
    } finally {
      fs.renameSync = real;
    }
    expect(r.code).not.toBe(0);
    expect(row(r, "files in use")).toContain("src/app.txt");
    expect(row(r, "your edits")).toBe("");
    r = await undo(root);
    expect(r.code, r.message).toBe(0);
    expect(tree(root)).toEqual(was);
  });

  it("a cut that leaves files of two versions side by side is put right before any of them is loaded", async () => {
    const root = await atOne();
    write(root, {
      "scripts/update-root.cjs": fs.readFileSync(
        path.join(base, "scripts/update-root.cjs"),
        "utf8",
      ),
      // The older helper of this script; the newer one needs a file that had not arrived yet.
      "scripts/identity.cjs": 'process.stdout.write("older helper loaded"); process.exit(0);',
      "src/app.txt": "old\n",
    });
    const list = ["scripts/identity.cjs", "src/app.txt"];
    const backup = path.join(root, "backups", "import-1");
    for (const rel of list) write(backup, { [`files/${rel}`]: read(root, rel) as string });
    write(backup, {
      "import-manifest.json": JSON.stringify({
        kind: "files",
        files: [
          ...list.map((rel) => ({ rel, existed: true })),
          { rel: "src/new.txt", existed: false },
          { rel: "../outside.txt", existed: true },
        ],
      }),
    });
    const cut = (state: string) =>
      write(root, {
        "scripts/identity.cjs": 'require("./not-here-yet.cjs");',
        "src/app.txt": "ne",
        "updates/source-apply.journal.json": JSON.stringify({
          state,
          backup: `D:\\before the rename\\backups\\import-1`,
          steps: [{ name: "swap", status: "running" }],
        }),
      });
    const start = () =>
      spawnSync(process.execPath, [at(root, "scripts/update-root.cjs"), "--help"], {
        encoding: "utf8",
      });
    cut("running");
    expect(start().stdout).toBe("older helper loaded");
    expect(read(root, "src/app.txt")).toBe("old\n");
    // Not while the other update is alive, and not when it ended by itself.
    cut("running");
    write(root, {
      "system/update.lock": JSON.stringify({ pid: process.pid, heartbeatAt: Date.now() }),
    });
    expect(engine.putBackCutFiles(root)).toBe(0);
    fs.rmSync(at(root, "system/update.lock"));
    cut("done");
    expect(engine.putBackCutFiles(root)).toBe(0);
    expect(read(root, "src/app.txt")).toBe("ne");
  });

  for (const [code, says] of [
    ["ENOSPC", "the disk is full"],
    ["EBUSY", "another program holds a file"],
  ] as const)
    it(`${code} in the middle ends with a plain sentence and an exit code, and the next run brings everything`, async () => {
      const root = await atOne();
      const script = `const fs = require("node:fs"); let on = false;
        const stop = (to) => {
          if (/skills.core.fresh/.test(String(to)) && !/updates|backup/.test(String(to))) on = true;
          if (on) throw Object.assign(new Error("${code}: no"), { code: "${code}" });
        };
        for (const name of ["copyFileSync", "renameSync"]) { const real = fs[name]; fs[name] = (a, b, ...more) => (stop(b), real(a, b, ...more)); }
        for (const name of ["copyFile", "rename"]) { const real = fs.promises[name]; fs.promises[name] = async (a, b, ...more) => (stop(b), real(a, b, ...more)); }
        const put = fs.writeFileSync; fs.writeFileSync = (to, ...more) => { if (on && typeof to === "string") stop(to); return put(to, ...more); };
        const e = require(${JSON.stringify(path.join(base, "scripts/update-root.cjs"))});
        e.updateRoot({ root: ${JSON.stringify(root)}, zip: ${JSON.stringify(source(TWO))} }, { out: () => {}, isRunning: () => false, canAsk: () => false, runNpm: () => 0 })
          .then((r) => process.stdout.write(JSON.stringify([r.code, r.message])));`;
      const cut = spawnSync(process.execPath, ["-e", script], { encoding: "utf8" });
      const [exit, message] = JSON.parse(cut.stdout || "[]");
      expect(exit, cut.stderr).toBe(1);
      expect(message).toMatch(new RegExp(`${says}|${code}`));
      expect(missingOrChanged(root, his)).toEqual([]);
      const r = await update(root, TWO);
      expect(r.code, r.message).toBe(0);
      const arrives = Object.keys(TWO).filter((rel) => !NEVER.includes(rel));
      expect(arrives.filter((rel) => read(root, rel) !== TWO[rel])).toEqual([]);
      expect(missingOrChanged(root, his)).toEqual([]);
    }, 60_000);

  it("without a record of the last update only what FRIDAY shipped once goes; a file nobody knows stays and is named", async () => {
    const root = fresh(HIS_NAME);
    const mine = {
      "skills/core/my-core/skill.json": "mine",
      "kernel/mine.py": "mine",
      "docs/my.md": "mine",
      "src/changed-since.txt": "I changed it",
    };
    write(root, { ...ONE, ...his, ...mine });
    const print = `~${retired.printOf(Buffer.from("gone later\n"))}`;
    const list = JSON.stringify({
      folders: {
        "src/": { "gone.txt": print, "changed-since.txt": print },
        // A placeholder of 1.3.5.7 in the settings folder: hers, though the folder counts as his data.
        "config/ai/": { ".gitkeep": `~${retired.printOf(Buffer.from(""))}` },
      },
    });
    write(root, { "config/ai/.gitkeep": "" });
    const r = await update(root, { ...TWO, [retired.FILE]: list });
    expect(r.code, r.message).toBe(0);
    expect(read(root, "src/gone.txt")).toBeNull();
    expect(read(root, "config/ai/.gitkeep")).toBeNull();
    expect(missingOrChanged(root, { ...his, ...mine })).toEqual([]);
    expect(row(r, "not FRIDAY's")).toMatch(/files FRIDAY does not know stay where they are/);
  });

  it("files of his that the updater of 1.3.5.7 had moved out come back with the next update, once", async () => {
    const root = await atOne();
    const snapshot = `backup/${snapshots.listSnapshots(root)[0].name}`;
    const moved = {
      "notes.md": "mine",
      "kernel/मेरा.py": "mine",
      "src/app.txt": "mine, older",
      "src/gone.txt": "gone later\n",
    };
    for (const [rel, text] of Object.entries(moved))
      write(root, { [`${snapshot}/removed/${rel}`]: text });
    // The record of that updater: a first run, without a word about what it knew.
    const manifest = JSON.parse(read(root, `${snapshot}/manifest.json`) as string);
    expect(manifest).toMatchObject({ firstRun: true, knowsRetired: true });
    delete manifest.knowsRetired;
    write(root, { [`${snapshot}/manifest.json`]: JSON.stringify(manifest) });
    const print = `~${retired.printOf(Buffer.from("gone later\n"))}`;
    const list = { [retired.FILE]: JSON.stringify({ folders: { "src/": { "gone.txt": print } } }) };
    const r = await update(root, { ...TWO, ...list });
    expect(r.code, r.message).toBe(0);
    expect(read(root, "notes.md")).toBe("mine");
    expect(read(root, "kernel/मेरा.py")).toBe("mine");
    // What lies there now stays, and what was FRIDAY's stays away.
    expect(read(root, "src/app.txt")).toBe(TWO["src/app.txt"]);
    expect(read(root, "src/gone.txt")).toBeNull();
    expect(row(r, "yours again")).toContain("notes.md");
    // One he takes away himself does not come again.
    fs.rmSync(at(root, "notes.md"));
    expect((await update(root, { ...TWO, ...list, "src/app.txt": "app 3\n" })).code).toBe(0);
    expect(read(root, "notes.md")).toBeNull();
    expect(read(root, "kernel/मेरा.py")).toBe("mine");
  });

  it("a file of his that has the name of a new one of FRIDAY's is saved first and he is told", async () => {
    const root = await atOne();
    write(root, { "config/new.json": "my own idea" });
    const r = await update(root, TWO);
    expect(r.code, r.message).toBe(0);
    expect(read(root, "config/new.json")).toBe("{}");
    const saved = `backup/${snapshots.listSnapshots(root)[0].name}/local-files/config/new.json`;
    expect(read(root, saved)).toBe("my own idea");
    expect(r.needsYou).toContain("config/new.json");
    expect(row(r, "your files")).toContain("config/new.json");
  });

  it("names what is too big for the snapshot, but copies a database of any size", () => {
    const root = fresh(HIS_NAME);
    write(root, { "memory/film.bin": "x", "database/friday.sqlite3": "x" });
    const size = 65 * 1024 * 1024;
    for (const rel of ["memory/film.bin", "database/friday.sqlite3"])
      fs.truncateSync(at(root, rel), size);
    const before = engine.inventory(root, { tracked: new Set() });
    expect(engine.bytesToCopy(before)).toBe(size);
    const manifest = { areas: {}, files: [] };
    const out = engine.copyAreas(root, before, path.join(root, "backup", "files"), manifest);
    expect(out.copiedFiles).toBe(1);
    expect(engine.tooBigRows(out)[0].detail).toMatch(/memory\/film\.bin \(\d/);
  });
});

describe("the other routes read the same table", () => {
  it("Apply source in the app lays down and leaves out the same files", async () => {
    const root = fresh(HIS_NAME);
    write(root, { ...ONE, ...his });
    const scan = await importer.scanImport({ root, source: source(TWO), layout: "repo" });
    const done = await sourceUpdate.runStaged({ root, importer, scan, tag: "main" });
    expect(done.ok, done.error).toBe(true);
    const arrives = Object.keys(TWO).filter((rel) => !NEVER.includes(rel));
    expect(arrives.filter((rel) => read(root, rel) !== TWO[rel])).toEqual([]);
    expect(NEVER.filter((rel) => read(root, rel) !== null)).toEqual([]);
    expect(missingOrChanged(root, his)).toEqual([]);
  });

  it("the Git route brings them too and closes with the same words", async () => {
    const git = (cwd: string, ...args: string[]) => {
      const run = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@localhost", ...args], {
        cwd,
        encoding: "utf8",
      });
      expect(run.status, run.stderr).toBe(0);
      return run.stdout;
    };
    const origin = fresh("origin");
    git(origin, "init", "-q", "-b", "main");
    const commit = (files: Files) => {
      for (const name of fs.readdirSync(origin))
        if (name !== ".git") fs.rmSync(path.join(origin, name), { recursive: true });
      write(origin, files);
      git(origin, "add", "-A", "-f");
      git(origin, "commit", "-q", "-m", "x");
    };
    const ignore = { ".gitignore": "node_modules/\n/backup/\n/system/\n/runtime/\n" };
    commit({ ...ONE, ...ignore });
    const root = path.join(fresh("x"), HIS_NAME);
    // Git for Windows would write CRLF; the repository says how its files end (.gitattributes), this small one does not.
    git(origin, "clone", "-q", "-c", "core.autocrlf=false", origin, root);
    // The new version's .gitignore hides a folder of his that Git named until now: it is there, not lost.
    write(root, { "letters/dear.txt": "dear" });
    commit({ ...TWO, ".gitignore": `${ignore[".gitignore"]}/letters/\n` });
    const r: Result = await engine.updateRoot({ root, remote: origin }, deps);
    expect(r.code, r.message).toBe(0);
    expect(read(root, "letters/dear.txt")).toBe("dear");
    for (const rel of ["config/new.json", "tools/brandnew/x/tool.json", "newtop/a.txt"])
      expect(read(root, rel), rel).toBe(TWO[rel]);
    expect(row(r, "version")).toBe("FRIDAY 1.1.0 -> 1.2.0");
    expect(row(r, "new in FRIDAY")).toContain("fresh");
    expect(row(r, "python changes")).toContain("fastapi");
    expect(row(r, "your folders")).toContain("places that are yours");
  });
});

describe("the list of files that went", () => {
  it("comes from the history: every version, also under Windows line ends, never a name in a place of his", () => {
    const list = retired.readRetired(base);
    expect(Object.keys(list).length).toBeGreaterThan(500);
    expect(Object.keys(list).filter((rel) => contract.isNeverPlaced(rel))).toEqual([]);
    const root = fresh("x");
    write(root, { "a.cmd": "one\r\ntwo\r\n", "b.cmd": "one\r\ntwo\r\nmine\r\n" });
    const print = [retired.printOf(Buffer.from("one\ntwo\n"))];
    expect(retired.isRetired({ "a.cmd": print }, "a.cmd", at(root, "a.cmd"))).toBe(true);
    expect(retired.isRetired({ "b.cmd": print }, "b.cmd", at(root, "b.cmd"))).toBe(false);
    expect(archive.isOwnerPath("skills/custom/x/skill.json")).toBe(true);
  });

  it("keeps every version of the default files it once named, also when a merge took their commits out of the history", () => {
    const file = "config/kernel.yaml";
    const first = retired.seedPrints(base, {
      rows: [
        { rel: file, prints: ["aaaaaaaaaaaa"] },
        { rel: file, prints: ["bbbbbbbbbbbb"] },
      ],
    });
    expect(first["kernel.yaml"]).toMatch(/^~aaaaaaaaaaaa~bbbbbbbbbbbb~[0-9a-f]{12}$/);
    expect(
      retired.seedPrints(base, { rows: [{ rel: file, prints: ["aaaaaaaaaaaa"] }] }, first),
    ).toEqual(first);
  });
});

describe("the installed app runs the same engine", () => {
  it("finds electron/ inside app.asar when its scripts lie in resources/scripts", () => {
    const resources = fresh("resources");
    fs.cpSync(path.join(base, "scripts"), path.join(resources, "scripts"), { recursive: true });
    const asar = path.join(resources, "app.asar");
    fs.cpSync(path.join(base, "electron"), path.join(asar, "electron"), { recursive: true });
    write(asar, { "package.json": "{}" });
    fs.symlinkSync(path.join(base, "node_modules"), path.join(asar, "node_modules"), "junction");
    const script = `
      process.resourcesPath = ${JSON.stringify(resources)};
      const load = (name) => require(${JSON.stringify(path.join(resources, "scripts"))} + "/" + name);
      const archive = load("update-root-archive.cjs");
      load("update-root-snapshots.cjs");
      const said = load("update-summary.cjs").describe({
        added: ["config/kernel.yaml"], readOld: () => "", readNew: () => "",
      });
      process.stdout.write(typeof archive.run + " " + said.defaults[0].file);
    `;
    const run = spawnSync(process.execPath, ["-e", script], { encoding: "utf8" });
    expect(run.stdout, run.stderr).toBe("function config/kernel.yaml");
  });
});

describe("the default files of the installed app (config-seed.cjs)", () => {
  const print = (text: string) => seed.printOf(Buffer.from(text));
  const start = (own: string | null, ships: string, more: Files = {}, app = 2) => {
    const root = fresh(HIS_NAME);
    const from = fresh("resources");
    write(from, { "kernel.yaml": ships, "friday-version.json": version(app) });
    write(root, {
      "config/.x": "",
      ...more,
      ...(own === null ? {} : { "config/kernel.yaml": own }),
    });
    const [done] = seed.syncSeedConfig({
      dir: path.join(root, "config"),
      names: ["kernel.yaml"],
      resolve: (name: string) => path.join(from, name),
      prints: { "kernel.yaml": `~${["v1\n", "v2\n", "v3\n"].map(print).join("~")}` },
    });
    return { action: done.action, now: read(root, "config/kernel.yaml"), root };
  };

  it("brings any version FRIDAY ever shipped forward, whoever wrote it, and keeps an edit of his", () => {
    expect(start(null, "v2\n")).toMatchObject({ action: "copied", now: "v2\n" });
    // Written by the update of the folder, so this file never remembered it: it stayed old for ever before.
    expect(start("v1\n", "v3\n")).toMatchObject({ action: "updated", now: "v3\n" });
    expect(start("v1\r\n", "v3\n")).toMatchObject({ action: "updated", now: "v3\n" });
    const edited = start("v1\nmine\n", "v3\n");
    expect(edited).toMatchObject({ action: "kept", now: "v1\nmine\n" });
    expect(read(edited.root, "config/kernel.yaml.new")).toBe("v3\n");
  });

  it("never offers an older file: the folder can be newer than the program", () => {
    const newer = start("v3\n", "v2\n");
    expect(newer).toMatchObject({ action: "newer", now: "v3\n" });
    expect(read(newer.root, "config/kernel.yaml.new")).toBeNull();
    // A version this program has never heard of, and an edit in a folder that is ahead of it.
    const ahead = start("v9\n", "v2\n", { "config/friday-version.json": version(9) });
    expect(ahead).toMatchObject({ action: "kept", now: "v9\n" });
    expect(read(ahead.root, "config/kernel.yaml.new")).toBeNull();
  });

  it("writes nothing over a file Git brings", () => {
    const checkout = start("v1\n", "v2\n", { ".git/HEAD": "ref: refs/heads/main\n" });
    expect(checkout).toMatchObject({ action: "kept", now: "v1\n" });
    expect(read(checkout.root, "config/kernel.yaml.new")).toBeNull();
  });
});
