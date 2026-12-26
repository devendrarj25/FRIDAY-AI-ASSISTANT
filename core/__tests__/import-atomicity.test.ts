import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";

const require_ = createRequire(import.meta.url);
const importer = require_(path.resolve(process.cwd(), "electron/importer.cjs"));
const { localTar } = require_(path.resolve(process.cwd(), "scripts/win-spawn.cjs"));
const transaction = require_(path.resolve(process.cwd(), "electron/import-transaction.cjs"));
const roots: string[] = [];
const temp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-import-atomic-"));
  roots.push(dir);
  return dir;
};
afterEach(() =>
  roots.splice(0).forEach((root) => fs.rmSync(root, { recursive: true, force: true })),
);

describe("import transactions", () => {
  it("restores changed content and removes a top-level area that was newly created", () => {
    const root = temp();
    fs.mkdirSync(path.join(root, "config"), { recursive: true });
    fs.writeFileSync(path.join(root, "config", "settings.json"), "before");
    const saved = transaction.createBackup({
      root,
      prefix: "import",
      tops: ["config", "electron"],
    });
    fs.writeFileSync(path.join(root, "config", "settings.json"), "after");
    fs.mkdirSync(path.join(root, "electron"), { recursive: true });
    fs.writeFileSync(path.join(root, "electron", "main.cjs"), "new");

    expect(transaction.restoreBackup({ root, backup: saved.backup }).ok).toBe(true);
    expect(fs.readFileSync(path.join(root, "config", "settings.json"), "utf8")).toBe("before");
    expect(fs.existsSync(path.join(root, "electron"))).toBe(false);
  });

  it("rejects a backup outside this workspace and a backup from another root", () => {
    const root = temp();
    const other = temp();
    const saved = transaction.createBackup({ root: other, prefix: "import", tops: ["config"] });
    expect(transaction.restoreBackup({ root, backup: saved.backup }).ok).toBe(false);
    expect(transaction.restoreBackup({ root, backup: root }).ok).toBe(false);
  });

  it("persists only validated staged scans and reloads them after a restart", () => {
    const root = temp();
    const contentRoot = path.join(root, "updates", "import-safe");
    fs.mkdirSync(contentRoot, { recursive: true });
    const scan = { ok: true, id: "safe", contentRoot, files: [], areas: [] };
    expect(importer.saveScan(root, scan)).toBe(true);
    expect(importer.loadScans(root).map((item: { id: string }) => item.id)).toEqual(["safe"]);
    expect(importer.saveScan(root, { ...scan, id: "outside", contentRoot: otherPath(root) })).toBe(
      false,
    );
  });
});

function otherPath(root: string) {
  return path.join(path.dirname(root), "outside-import");
}

describe("per-file import backup", () => {
  it("restores only the replaced files, removes what the import created, and never removes a live top folder", () => {
    const root = temp();
    fs.mkdirSync(path.join(root, "config"), { recursive: true });
    fs.writeFileSync(path.join(root, "config", "a.json"), "before");
    fs.writeFileSync(path.join(root, "config", "owner.txt"), "owner file");
    const saved = transaction.createFileBackup({
      root,
      prefix: "import",
      files: ["config/a.json", "config/new/b.json", "../escape.txt"],
    });
    expect(saved.entries.map((e: { rel: string }) => e.rel)).toEqual([
      "config/a.json",
      "config/new/b.json",
    ]);
    fs.writeFileSync(path.join(root, "config", "a.json"), "after");
    fs.mkdirSync(path.join(root, "config", "new"), { recursive: true });
    fs.writeFileSync(path.join(root, "config", "new", "b.json"), "created");
    // A file the owner added during the apply is not the import's and stays.
    fs.writeFileSync(path.join(root, "config", "later.txt"), "later");

    expect(transaction.restoreBackup({ root, backup: saved.backup }).ok).toBe(true);
    expect(fs.readFileSync(path.join(root, "config", "a.json"), "utf8")).toBe("before");
    expect(fs.existsSync(path.join(root, "config", "new"))).toBe(false);
    expect(fs.readFileSync(path.join(root, "config", "owner.txt"), "utf8")).toBe("owner file");
    expect(fs.readFileSync(path.join(root, "config", "later.txt"), "utf8")).toBe("later");
  });

  it("keeps a created folder that is no longer empty", () => {
    const root = temp();
    const saved = transaction.createFileBackup({ root, prefix: "import", files: ["pkg/x.txt"] });
    fs.mkdirSync(path.join(root, "pkg"));
    fs.writeFileSync(path.join(root, "pkg", "x.txt"), "x");
    fs.writeFileSync(path.join(root, "pkg", "mine.txt"), "mine");
    expect(transaction.restoreBackup({ root, backup: saved.backup }).ok).toBe(true);
    expect(fs.existsSync(path.join(root, "pkg", "x.txt"))).toBe(false);
    expect(fs.readFileSync(path.join(root, "pkg", "mine.txt"), "utf8")).toBe("mine");
  });

  it("stops before anything is copied when the free space is too small, and passes when it cannot be read", () => {
    const root = temp();
    const small = transaction.freeSpaceProblem({
      root,
      replaceBytes: 40 * 1048576,
      incomingBytes: 40 * 1048576,
      statfs: () => ({ bavail: 100, bsize: 1048576 }),
    });
    expect(small.ok).toBe(true);
    const tight = transaction.freeSpaceProblem({
      root,
      replaceBytes: 90 * 1048576,
      incomingBytes: 20 * 1048576,
      statfs: () => ({ bavail: 100, bsize: 1048576 }),
    });
    expect(tight.ok).toBe(false);
    expect(tight.error).toMatch(/free disk space/);
    const unknown = transaction.freeSpaceProblem({
      root,
      replaceBytes: 1e15,
      statfs: () => {
        throw new Error("unsupported");
      },
    });
    expect(unknown.ok).toBe(true);
  });

  it("his own Roll back keeps what he changed since in the backup before anything goes", async () => {
    const root = temp();
    const stage = temp();
    const put = (at: string, rel: string, text: string) => {
      fs.mkdirSync(path.dirname(path.join(at, rel)), { recursive: true });
      fs.writeFileSync(path.join(at, rel), text);
    };
    put(root, "kernel/a.py", "old");
    put(stage, "kernel/a.py", "new");
    put(stage, "kernel/b.py", "added");
    const scan = { id: "t", mode: "loose", contentRoot: stage, layout: "repo", githubRef: "v1" };
    const { backup, ...applied } = await importer.applyImport({ root, scan, builtins: null });
    expect(applied.ok).toBe(true);
    put(root, "kernel/a.py", "I wrote in it");
    put(root, "kernel/b.py", "a week of work");
    expect(importer.rollbackImport({ root, backup, keepCurrent: true }).ok).toBe(true);
    const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");
    expect(read("kernel/a.py")).toBe("old");
    expect(fs.existsSync(path.join(root, "kernel", "b.py"))).toBe(false);
    const undone = path.relative(root, path.join(backup, "undone"));
    expect(read(`${undone}/kernel/a.py`)).toBe("I wrote in it");
    expect(read(`${undone}/kernel/b.py`)).toBe("a week of work");
    // The page asks for it this way.
    const main = fs.readFileSync(path.resolve(__dirname, "../../electron/main.cjs"), "utf8");
    expect(main).toMatch(/"import:rollback"[\s\S]{0,220}keepCurrent: true/);
  });

  it("applyImport rolls back per file, and stops on low space before a backup folder is made", async () => {
    const root = temp();
    const stage = temp();
    fs.mkdirSync(path.join(root, "kernel"), { recursive: true });
    fs.writeFileSync(path.join(root, "kernel", "keep.py"), "keep");
    fs.writeFileSync(path.join(root, "kernel", "a.py"), "old");
    fs.mkdirSync(path.join(stage, "kernel"), { recursive: true });
    fs.writeFileSync(path.join(stage, "kernel", "a.py"), "new");
    fs.writeFileSync(path.join(stage, "kernel", "b.py"), "added");
    const scan = { id: "t", mode: "loose", contentRoot: stage, layout: "repo", githubRef: "v1" };
    const applied = await importer.applyImport({ root, scan, builtins: null });
    expect(applied.ok).toBe(true);
    expect(fs.readFileSync(path.join(root, "kernel", "a.py"), "utf8")).toBe("new");
    expect(importer.rollbackImport({ root, backup: applied.backup }).ok).toBe(true);
    expect(fs.readFileSync(path.join(root, "kernel", "a.py"), "utf8")).toBe("old");
    expect(fs.readFileSync(path.join(root, "kernel", "keep.py"), "utf8")).toBe("keep");
    expect(fs.existsSync(path.join(root, "kernel", "b.py"))).toBe(false);

    const real = transaction.freeSpaceProblem;
    transaction.freeSpaceProblem = () => ({
      ok: false,
      error: "Not enough free disk space",
      requiredBytes: 9,
    });
    try {
      const before = fs.readdirSync(path.join(root, "backups")).length;
      const stopped = await importer.applyImport({ root, scan, builtins: null });
      expect(stopped.ok).toBe(false);
      expect(stopped.error).toMatch(/free disk space/);
      expect(fs.readdirSync(path.join(root, "backups")).length).toBe(before);
      expect(fs.readFileSync(path.join(root, "kernel", "a.py"), "utf8")).toBe("old");
    } finally {
      transaction.freeSpaceProblem = real;
    }
  });
});

const HAS_TAR = spawnSync("tar", ["--version"]).status === 0;

describe("createArchive", () => {
  it.skipIf(!HAS_TAR)(
    "archives a folder whose name starts with a dash as that folder, never as a tar option",
    async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-archive-"));
      try {
        const source = path.join(dir, "-v");
        fs.mkdirSync(source);
        fs.writeFileSync(path.join(source, "a.txt"), "hello");
        const out = path.join(dir, "out", "snap.tar.gz");
        const result = await importer.createArchive(source, out);
        expect(result).toMatchObject({ ok: true, via: "tar" });
        // GNU tar (first on PATH on the Windows runner) reads "D:\..." as a remote host and lists nothing, so the
        // listing goes through the same local-archive helper the importer uses.
        const listSpec = localTar(out, ["-tzf", out]);
        const listed = spawnSync("tar", listSpec.args, {
          cwd: listSpec.cwd,
          encoding: "utf8",
        });
        expect(listed.status, listed.stderr).toBe(0);
        expect(listed.stdout).toContain("-v/a.txt");
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it("writes a real zip for a .zip name, reads both formats back, and never replaces a file unasked", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-archive-"));
    try {
      const source = path.join(dir, "pack");
      fs.mkdirSync(path.join(source, "sub"), { recursive: true });
      fs.writeFileSync(path.join(source, "a.txt"), "hello ".repeat(500));
      fs.writeFileSync(path.join(source, "sub", "ü.bin"), Buffer.from([0, 1, 2, 255]));
      fs.writeFileSync(path.join(source, "zeros.txt"), "0".repeat(200_000));
      const zip = path.join(dir, "out", "pack.zip");
      expect(await importer.createArchive(source, zip)).toMatchObject({ ok: true, via: "zip" });
      expect(fs.readFileSync(zip).subarray(0, 4).toString("latin1")).toBe("PK\x03\x04");
      const listed = importer.listArchive(zip);
      expect(listed.entries.map((entry: { name: string }) => entry.name).sort()).toEqual([
        "pack/a.txt",
        "pack/sub/ü.bin",
        "pack/zeros.txt",
      ]);
      const back = path.join(dir, "back");
      expect(await importer.extractZipDetailed(zip, back)).toMatchObject({
        ok: true,
        via: "archive-safe",
      });
      expect([...fs.readFileSync(path.join(back, "pack", "sub", "ü.bin"))]).toEqual([0, 1, 2, 255]);
      const size = fs.statSync(zip).size;
      expect(await importer.createArchive(path.join(source, "a.txt"), zip)).toMatchObject({
        ok: false,
        exists: true,
      });
      expect(fs.statSync(zip).size).toBe(size);
      expect(
        (await importer.createArchive(path.join(source, "a.txt"), zip, { overwrite: true })).ok,
      ).toBe(true);
      expect(importer.listArchive(zip).entries).toEqual([{ name: "a.txt", bytes: 3000 }]);
      expect((await importer.createArchive(source, path.join(dir, "x.7z"))).ok).toBe(false);
      expect(fs.readdirSync(path.join(dir, "out"))).toEqual(["pack.zip"]);
      if (HAS_TAR) {
        const tgz = path.join(dir, "pack.tar.gz");
        expect((await importer.createArchive(source, tgz)).ok).toBe(true);
        expect(importer.listArchive(tgz).entries).toHaveLength(3);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("extracting into a folder that already holds the owner's files", () => {
  const setup = async () => {
    const dir = temp();
    const source = path.join(dir, "src");
    fs.mkdirSync(source);
    fs.writeFileSync(path.join(source, "sample.txt"), "old");
    const zip = path.join(dir, "a.zip");
    expect((await importer.createArchive(source, zip)).ok).toBe(true);
    const dest = path.join(dir, "dest");
    fs.mkdirSync(path.join(dest, "src"), { recursive: true });
    fs.writeFileSync(path.join(dest, "important.txt"), "keep me");
    return { dir, zip, dest };
  };

  it("an archive nothing can read leaves the folder exactly as it was", async () => {
    const { dir, zip, dest } = await setup();
    const bytes = fs.readFileSync(zip);
    // Compression method 14 (LZMA) with no LZMA data: the guarded reader gives up, and no external tool can read it.
    bytes.writeUInt16LE(14, bytes.indexOf("PK\x01\x02") + 10);
    bytes.writeUInt16LE(14, 8);
    const odd = path.join(dir, "odd.zip");
    fs.writeFileSync(odd, bytes);
    const result = await importer.extractZipDetailed(odd, dest);
    expect(result.ok).toBe(false);
    expect(fs.readFileSync(path.join(dest, "important.txt"), "utf8")).toBe("keep me");
    expect(fs.readdirSync(dir).sort()).toEqual(["a.zip", "dest", "odd.zip", "src"]);
  });

  it("does not take an external tool's word: half a file is no unpacked archive", async () => {
    const { dir, zip } = await setup();
    const work = path.join(dir, "work");
    fs.mkdirSync(path.join(work, "src"), { recursive: true });
    fs.writeFileSync(path.join(work, "src", "sample.txt"), "");
    expect(importer.unlikeItsList(zip, work)).toMatch(/not what the archive lists/);
    fs.writeFileSync(path.join(work, "src", "sample.txt"), "OLD");
    expect(importer.unlikeItsList(zip, work)).toMatch(/not what the archive lists/);
    fs.writeFileSync(path.join(work, "src", "sample.txt"), "old");
    expect(importer.unlikeItsList(zip, work)).toBeNull();
  });

  it("refuses to replace a file unless asked, and never touches the others", async () => {
    const { zip, dest } = await setup();
    const mine = path.join(dest, "src", "sample.txt");
    fs.writeFileSync(mine, "MY EDITS");
    const refused = await importer.extractZipDetailed(zip, dest);
    expect(refused).toMatchObject({ ok: false, exists: true, conflicts: ["src/sample.txt"] });
    expect(fs.readFileSync(mine, "utf8")).toBe("MY EDITS");
    expect(await importer.extractZipDetailed(zip, dest, { overwrite: true })).toMatchObject({
      ok: true,
      files: 1,
    });
    expect(fs.readFileSync(mine, "utf8")).toBe("old");
    expect(fs.readFileSync(path.join(dest, "important.txt"), "utf8")).toBe("keep me");
  });
});
