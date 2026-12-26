/**
 * Source-zip update: journal, crash recovery, tree audit, local-file protection, dependency gate, retention.
 * A real importer on a temporary workspace; the archive is built in the test. No network, no clock.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const base = path.resolve(import.meta.dirname, "../..");
const su = require_(path.join(base, "electron/source-update.cjs"));
const importer = require_(path.join(base, "electron/importer.cjs"));

let root = "";
let work = "";
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-su-root-"));
  work = fs.mkdtempSync(path.join(os.tmpdir(), "friday-su-work-"));
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(work, { recursive: true, force: true });
});

/** A zip of stored entries (method 0). `mode` marks a symlink the way unzip does. */
function makeZip(entries: { name: string; data?: string; link?: boolean }[]) {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name);
    const data = Buffer.from(entry.data ?? "");
    const crc = zlib.crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc >>> 0, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc >>> 0, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(((entry.link ? 0o120777 : 0o100644) << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += 30 + name.length + data.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBuf, end]);
}

const put = (rel: string, text: string) => {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

const zipFile = (entries: Parameters<typeof makeZip>[0]) => {
  const file = path.join(work, "repo.zip");
  fs.writeFileSync(file, makeZip(entries));
  return file;
};

describe("applySourceZip", () => {
  it("applies the archive, keeps the owner's data and local files, and reports the packages that changed", async () => {
    put("memory/note.txt", "mine");
    put(".env", "SECRET=1");
    put("package.json", '{"name":"friday","version":"1.0.0"}');
    put("src/old.txt", "old");
    const file = zipFile([
      { name: "FRIDAY-abc/package.json", data: '{"name":"friday","version":"2.0.0"}' },
      { name: "FRIDAY-abc/src/app.txt", data: "new" },
      { name: "FRIDAY-abc/memory/note.txt", data: "overwrite?" },
      { name: "FRIDAY-abc/.env", data: "SECRET=evil" },
    ]);
    const recorded: any[] = [];
    const result = await su.applySourceZip({
      root,
      importer,
      tag: "v2.0.0",
      download: async () => ({ ok: true, file, bytes: fs.statSync(file).size }),
      record: (r: any) => recorded.push(r),
      archiveProblem: () => "",
    });
    expect(result.ok).toBe(true);
    expect(result.applied).toBe(true);
    expect(result.needsSetup).toBe(true);
    expect(result.dependencyChanges.map((d: any) => d.file)).toContain("package.json");
    expect(fs.readFileSync(path.join(root, "src/app.txt"), "utf8")).toBe("new");
    expect(fs.readFileSync(path.join(root, "memory/note.txt"), "utf8")).toBe("mine");
    expect(fs.readFileSync(path.join(root, ".env"), "utf8")).toBe("SECRET=1");
    expect(fs.readFileSync(path.join(root, "src/old.txt"), "utf8")).toBe("old");
    expect(result.backup && fs.existsSync(result.backup)).toBe(true);
    expect(recorded[0].ref).toBe("v2.0.0");
    const journal = su.readJournal(root);
    expect(journal.state).toBe("done");
    expect(journal.steps.map((s: any) => s.status)).toEqual(Array(7).fill("done"));
  });

  it("refuses an archive that links outside the folder and leaves the tree alone", async () => {
    put("src/keep.txt", "keep");
    const file = zipFile([
      { name: "FRIDAY-abc/src/app.txt", data: "new" },
      { name: "FRIDAY-abc/src/evil", data: "../../outside/target", link: true },
    ]);
    const result = await su.applySourceZip({
      root,
      importer,
      tag: "v2",
      download: async () => ({ ok: true, file }),
      archiveProblem: () => "",
    });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/unsafe archive entry/);
    expect(fs.existsSync(path.join(root, "src/app.txt"))).toBe(false);
    expect(su.readJournal(root).state).toBe("failed");
  });

  it("refuses a path that climbs out of the folder", async () => {
    const file = zipFile([{ name: "FRIDAY-abc/../../escape.txt", data: "x" }]);
    const result = await su.applySourceZip({
      root,
      importer,
      tag: "v2",
      download: async () => ({ ok: true, file }),
      archiveProblem: () => "",
    });
    expect(result.ok).toBe(false);
    expect(fs.existsSync(path.join(path.dirname(root), "escape.txt"))).toBe(false);
  });

  it("stops on a checksum that disagrees with the published one", async () => {
    const file = zipFile([{ name: "FRIDAY-abc/src/a.txt", data: "a" }]);
    const result = await su.applySourceZip({
      root,
      importer,
      tag: "v2",
      expectedSha256: "0".repeat(64),
      download: async () => ({ ok: true, file }),
      archiveProblem: () => "",
    });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/checksum/i);
    expect(fs.existsSync(file)).toBe(false);
  });

  it("passes a failed download through, with its cancel flag", async () => {
    const result = await su.applySourceZip({
      root,
      importer,
      tag: "v2",
      download: async () => ({ ok: false, error: "Cancelled.", cancelled: true }),
    });
    expect(result).toMatchObject({ ok: false, applied: false, needsSetup: false, cancelled: true });
  });

  it("never applies on its own when the packages would change", async () => {
    put("package-lock.json", "{}");
    const file = zipFile([
      { name: "FRIDAY-abc/package-lock.json", data: '{"lock":2}' },
      { name: "FRIDAY-abc/src/a.txt", data: "a" },
    ]);
    const scan = await importer.scanImport({ root, source: file, layout: "repo" });
    const result = await su.applyStaged({
      root,
      importer,
      scan,
      tag: "v3",
      blockOnDependencies: true,
    });
    expect(result).toMatchObject({ ok: true, applied: false, needsSetup: true, blocked: true });
    expect(fs.existsSync(path.join(root, "src/a.txt"))).toBe(false);
    expect(fs.existsSync(scan.staging)).toBe(false);
  });

  it("runs one source update at a time", async () => {
    const file = zipFile([{ name: "FRIDAY-abc/src/a.txt", data: "a" }]);
    let release: (v: any) => void = () => {};
    const slow = new Promise((resolve) => {
      release = resolve;
    });
    const first = su.applySourceZip({
      root,
      importer,
      tag: "v1",
      download: () => slow,
      archiveProblem: () => "",
    });
    const second = await su.applySourceZip({
      root,
      importer,
      tag: "v2",
      download: async () => ({ ok: true, file }),
    });
    expect(second.ok).toBe(false);
    expect(second.error).toMatch(/already running/);
    release({ ok: false, error: "stop" });
    await first;
  });
});

describe("recoverSourceApply", () => {
  const journal = (steps: Record<string, string>, extra: Record<string, unknown> = {}) => {
    const rows = su.STEPS.map((name: string) => ({
      name,
      status: steps[name] || "pending",
      at: 1,
    }));
    fs.mkdirSync(path.join(root, "updates"), { recursive: true });
    fs.writeFileSync(
      su.journalFile(root),
      JSON.stringify({ v: 1, id: "x", tag: "v9", state: "running", steps: rows, ...extra }),
    );
  };

  it("rolls an interrupted swap back from the journaled backup", () => {
    journal(
      {
        download: "done",
        verify: "done",
        extract: "done",
        scan: "done",
        backup: "done",
        swap: "running",
      },
      { backup: path.join(root, "backups", "import-1") },
    );
    const calls: string[] = [];
    const out = su.recoverSourceApply({
      root,
      importer: { rollbackImport: ({ backup }: any) => (calls.push(backup), { ok: true }) },
    });
    expect(out.recovered).toBe("rolled-back");
    expect(calls).toEqual([path.join(root, "backups", "import-1")]);
    expect(su.readJournal(root).state).toBe("rolled-back");
  });

  it("drops a half-extracted staging folder and changes nothing else", () => {
    const staging = path.join(root, "updates", "import-abc");
    fs.mkdirSync(staging, { recursive: true });
    fs.writeFileSync(path.join(staging, "x.txt"), "x");
    journal({ download: "done", verify: "done", extract: "running" }, { staging });
    const out = su.recoverSourceApply({ root, importer: {} });
    expect(out.recovered).toBe("abandoned");
    expect(fs.existsSync(staging)).toBe(false);
  });

  it("finishes the record when the swap was done but the ref was not stored", () => {
    journal(
      {
        download: "done",
        verify: "done",
        extract: "done",
        scan: "done",
        backup: "done",
        swap: "done",
        record: "running",
      },
      { backup: "b" },
    );
    const stored: any[] = [];
    const out = su.recoverSourceApply({ root, importer: {}, record: (r: any) => stored.push(r) });
    expect(out.recovered).toBe("recorded");
    expect(stored[0].ref).toBe("v9");
  });

  it("leaves a finished or missing journal alone, and a live run untouched", () => {
    expect(su.recoverSourceApply({ root, importer: {} }).recovered).toBe("none");
    journal({ swap: "running" });
    expect(su.recoverSourceApply({ root, importer: {}, alive: () => true })).toEqual({
      pending: true,
    });
  });

  it("while another process holds the update lock the journal is pending and nothing is rolled back", () => {
    const shared = require_(path.join(base, "electron/update-record.cjs"));
    journal({ download: "done", backup: "done", swap: "running" }, { backup: "b1" });
    const calls: string[] = [];
    const rollbackImport = ({ backup }: any) => (calls.push(backup), { ok: true });
    const lock = shared.acquireUpdateLock(root, "update-root");
    try {
      expect(lock.ok).toBe(true);
      expect(su.recoverSourceApply({ root, importer: { rollbackImport } })).toEqual({
        pending: true,
      });
      expect(calls).toEqual([]);
      expect(su.readJournal(root).state).toBe("running");
    } finally {
      lock.release();
    }
    // the lock is gone (the run ended or died): the same journal is now recovered as before
    const out = su.recoverSourceApply({ root, importer: { rollbackImport } });
    expect(out.recovered).toBe("rolled-back");
    expect(calls).toEqual(["b1"]);
  });
});

describe("auditTree and dependency changes", () => {
  it("flags a link, too many entries and a member over the cap", () => {
    const dir = path.join(work, "tree");
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "a.txt"), "a");
    expect(su.auditTree(dir).ok).toBe(true);
    fs.symlinkSync(work, path.join(dir, "link"), "junction");
    expect(su.auditTree(dir).problem).toMatch(/link/);
    fs.rmSync(path.join(dir, "link"));
    expect(su.auditTree(dir, { maxEntries: 0 }).ok).toBe(false);
    expect(su.auditTree(dir, { maxMemberBytes: 0 }).problem).toMatch(/cap/);
  });

  it("refuses names a Windows disk cannot hold and two names that differ only in case", () => {
    const dir = path.join(work, "names");
    // The legal names are written to the real disk. The refused names cannot be created on every disk (NTFS folds
    // case, strips a trailing dot or space, and rejects ? and control characters), so the refusals walk an
    // in-memory tree that lists the exact names, the same on Linux and on Windows.
    const tree = (...files: string[]) => {
      fs.rmSync(dir, { recursive: true, force: true });
      for (const file of files) {
        fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
        fs.writeFileSync(path.join(dir, file), "x");
      }
      return su.auditTree(dir);
    };
    const fakeTree = (...files: string[]) => {
      const base = path.resolve(dir);
      const dirs = new Map<string, string[]>([[base, []]]);
      const regular = new Set<string>();
      for (const file of files) {
        const parts = file.split("/");
        let at = base;
        parts.forEach((part, index) => {
          const next = path.join(at, part);
          if (!dirs.get(at)!.includes(part)) dirs.get(at)!.push(part);
          if (index < parts.length - 1) {
            if (!dirs.has(next)) dirs.set(next, []);
          } else {
            regular.add(next);
          }
          at = next;
        });
      }
      const fakeFs = {
        readdirSync: (p: string) => {
          const found = dirs.get(p);
          if (!found) throw new Error(`ENOENT: ${p}`);
          return [...found];
        },
        lstatSync: (p: string) => {
          if (!dirs.has(p) && !regular.has(p)) throw new Error(`ENOENT: ${p}`);
          return { isSymbolicLink: () => false, isDirectory: () => dirs.has(p), size: 1 };
        },
      };
      return su.auditTree(dir, {}, fakeFs);
    };
    const real = tree("top/.github/ci.yml", "top/.editorconfig", "top/a b/c d.txt", "top/[id].tsx");
    expect(real.ok).toBe(true);
    expect(
      fakeTree("top/.github/ci.yml", "top/.editorconfig", "top/a b/c d.txt", "top/[id].tsx").ok,
    ).toBe(true);
    expect(fakeTree("top/A.txt", "top/a.TXT").problem).toMatch(/^unsafe archive entry/);
    expect(fakeTree("top/Src/a.txt", "top/src/b.txt").problem).toMatch(/^unsafe archive entry/);
    expect(fakeTree("top/f.txt:stream").problem).toMatch(/^unsafe archive entry: .*f\.txt:stream/);
    expect(fakeTree("top/dir./f.txt").problem).toMatch(/^unsafe archive entry/);
    expect(fakeTree("top/f.txt ").problem).toMatch(/^unsafe archive entry/);
    expect(fakeTree("top/we?ird.txt").problem).toMatch(/^unsafe archive entry/);
    expect(fakeTree("top/co\u0001n.txt").problem).toMatch(/^unsafe archive entry/);
    expect(fakeTree("top/NUL.txt").problem).toMatch(/^unsafe archive entry/);
  });

  it("compares by content, not by name", () => {
    const content = path.join(work, "c");
    fs.mkdirSync(path.join(content, "kernel"), { recursive: true });
    fs.writeFileSync(path.join(content, "package.json"), "same");
    fs.writeFileSync(path.join(content, "kernel", "requirements.txt"), "fastapi==2");
    put("package.json", "same");
    put("kernel/requirements.txt", "fastapi==1");
    const found = su.detectDependencyChanges({ root, contentRoot: content });
    expect(found.map((f: any) => f.file)).toEqual(["kernel/requirements.txt"]);
    expect(found[0].command).toBe("npm run setup:python");
  });

  it("protects local config and .env but not program files", () => {
    for (const keep of [
      ".env",
      ".env.local",
      "config/app.local.yaml",
      ".git/config",
      "node_modules/x/y.js",
    ]) {
      expect(su.isProtectedLocal(keep)).toBe(true);
    }
    for (const gone of ["src/app.ts", "package.json", "config/kernel.yaml"]) {
      expect(su.isProtectedLocal(gone)).toBe(false);
    }
  });
});

describe("pruneUpdates", () => {
  it("never removes a backup that holds the only copy of something of his", () => {
    const put = (rel: string, text: string) => {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.writeFileSync(path.join(root, rel), text);
    };
    const files = (rel: string, existed = true) => JSON.stringify({ files: [{ rel, existed }] });
    put("backups/import-1/import-manifest.json", files("library/letter.txt"));
    put("backups/import-2/import-manifest.json", files("src/app.txt"));
    put("backups/import-3/import-manifest.json", files("library/new.txt", false));
    put("backups/import-4/import-manifest.json", files("src/app.txt"));
    put("backups/import-4/undone/src/app.txt", "his work");
    put("backups/import-5/import-manifest.json", files("src/app.txt"));
    for (let i = 1; i <= 5; i += 1) {
      const at = new Date(Date.now() - (9 - i) * 1000);
      fs.utimesSync(path.join(root, `backups/import-${i}`), at, at);
    }
    su.pruneUpdates({ root, keep: 1 });
    expect(fs.readdirSync(path.join(root, "backups")).sort()).toEqual([
      "import-1",
      "import-4",
      "import-5",
    ]);
  });

  it("keeps the newest two of each kind and the rollback backup, and touches nothing else", () => {
    const mk = (rel: string, age: number, isDir = true) => {
      const full = path.join(root, rel);
      if (isDir) fs.mkdirSync(full, { recursive: true });
      else {
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, "x");
      }
      const t = new Date(Date.now() - age * 1000);
      fs.utimesSync(full, t, t);
    };
    for (let i = 1; i <= 4; i += 1) {
      mk(`updates/import-a${i}`, i);
      mk(`backups/import-${i}`, i);
      mk(`updates/${i}-repo.zip`, i, false);
    }
    mk("memory/keep.txt", 99, false);
    mk("backups/releases/x", 99);
    const out = su.pruneUpdates({ root, keep: 2, keepNames: new Set(["import-4"]) });
    expect(fs.existsSync(path.join(root, "updates/import-a1"))).toBe(true);
    expect(fs.existsSync(path.join(root, "updates/import-a2"))).toBe(true);
    expect(fs.existsSync(path.join(root, "updates/import-a3"))).toBe(false);
    expect(fs.existsSync(path.join(root, "backups/import-4"))).toBe(true);
    expect(fs.existsSync(path.join(root, "backups/import-3"))).toBe(false);
    expect(fs.existsSync(path.join(root, "updates/3-repo.zip"))).toBe(false);
    expect(fs.existsSync(path.join(root, "memory/keep.txt"))).toBe(true);
    expect(fs.existsSync(path.join(root, "backups/releases/x"))).toBe(true);
    expect(out.removed.length).toBeGreaterThan(0);
  });
});
