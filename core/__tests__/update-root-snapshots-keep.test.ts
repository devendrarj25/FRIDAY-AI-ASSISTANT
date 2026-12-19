import { afterAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const snapshots = require_(path.resolve(process.cwd(), "scripts/update-root-snapshots.cjs"));

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "friday-snapkeep-"));
afterAll(() => fs.rmSync(sandbox, { recursive: true, force: true }));

let n = 0;
const write = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

/** A snapshot folder as an update leaves it: manifest, a files/ data copy, and the given extra groups. */
const snap = (
  root: string,
  name: string,
  manifest: Record<string, unknown>,
  groups: Record<string, string> = {},
) => {
  const dir = path.join(root, "backup", name);
  write(
    path.join(dir, "manifest.json"),
    JSON.stringify({
      created: "2026-01-01T00:00:00.000Z",
      route: "archive",
      exitCode: 0,
      ...manifest,
    }),
  );
  write(path.join(dir, "files", "memory", "m.json"), '{"m":1}');
  for (const [rel, text] of Object.entries(groups)) write(path.join(dir, ...rel.split("/")), text);
  return dir;
};

const newRoot = () => {
  const root = path.join(sandbox, `r${(n += 1)}`);
  fs.mkdirSync(path.join(root, "backup"), { recursive: true });
  return root;
};

describe("pruning keeps the snapshots that hold the owner's only copies", () => {
  it("keeps the newest few, never an unfinished one, and keeps (trimmed) the first run and any snapshot with local-files", () => {
    const root = newRoot();
    const first = snap(
      root,
      "update-20260101T000000Z",
      { finished: true, firstRun: true },
      {
        "replaced/src/app.txt": "first-run copy",
      },
    );
    const edits = snap(
      root,
      "update-20260102T000000Z",
      { finished: true },
      {
        "local-files/src/app.txt": "MY EDIT",
      },
    );
    const plain = snap(root, "update-20260103T000000Z", { finished: true });
    const unfinished = snap(root, "update-20260104T000000Z", { finished: false });
    const keepA = snap(root, "update-20260105T000000Z", { finished: true });
    const keepB = snap(root, "update-20260106T000000Z", { finished: true });
    const newest = snap(root, "update-20260107T000000Z", { finished: true });

    const result = snapshots.pruneSnapshots(root, { keep: 3 });

    expect(result.removed).toEqual(["update-20260103T000000Z"]);
    expect([...result.trimmed].sort()).toEqual([
      "update-20260101T000000Z",
      "update-20260102T000000Z",
    ]);
    expect(fs.existsSync(plain)).toBe(false);
    // The owner's only copies stay; the redundant data copy of the kept old ones goes.
    expect(fs.readFileSync(path.join(first, "replaced", "src", "app.txt"), "utf8")).toBe(
      "first-run copy",
    );
    expect(fs.readFileSync(path.join(edits, "local-files", "src", "app.txt"), "utf8")).toBe(
      "MY EDIT",
    );
    expect(fs.existsSync(path.join(first, "files"))).toBe(false);
    expect(fs.existsSync(path.join(edits, "files"))).toBe(false);
    // The newest few and an unfinished one are untouched, data copies included.
    for (const dir of [unfinished, keepA, keepB, newest]) {
      expect(fs.existsSync(path.join(dir, "files", "memory", "m.json")), dir).toBe(true);
    }
  });

  it("an empty local-files/ does not keep a snapshot, and keep below 1 still keeps the newest", () => {
    const root = newRoot();
    const old = snap(root, "update-20260101T000000Z", { finished: true });
    fs.mkdirSync(path.join(old, "local-files"), { recursive: true });
    const newest = snap(root, "update-20260102T000000Z", { finished: true });
    const result = snapshots.pruneSnapshots(root, { keep: 0 });
    expect(result.removed).toEqual(["update-20260101T000000Z"]);
    expect(result.trimmed).toEqual([]);
    expect(fs.existsSync(newest)).toBe(true);
  });
});

describe("SQLite working files come back only together with their database", () => {
  const MAIN = "database/friday.sqlite3";
  const live = (root: string, rel: string) => path.join(root, ...rel.split("/"));
  /** A snapshot that copied a database and its -wal/-shm, as step 2 of an update leaves it. */
  const dbSnap = (root: string) => {
    const dir = path.join(root, "backup", "update-20260101T000000Z");
    for (const [rel, text] of [
      [MAIN, "old db"],
      [`${MAIN}-wal`, "old wal"],
      [`${MAIN}-shm`, "old shm"],
      ["conversations/a.json", "chat"],
    ]) {
      write(path.join(dir, "files", ...rel!.split("/")), text!);
    }
    const items = [MAIN, `${MAIN}-wal`, `${MAIN}-shm`, "conversations/a.json"].map((p) => ({
      path: p,
      copied: true,
      size: 6,
    }));
    return { dir, items };
  };
  const missing = (root: string) => (item: { path: string }) =>
    !fs.existsSync(path.join(root, ...item.path.split("/")));

  it("names the sidecars and their database", () => {
    for (const rel of [`${MAIN}-wal`, `${MAIN}-shm`, `${MAIN}-journal`, "memory/m.sqlite3-WAL"]) {
      expect(snapshots.isSqliteSidecar(rel), rel).toBe(true);
    }
    for (const rel of [MAIN, "memory/wal.json", "conversations/journal.md", ""]) {
      expect(snapshots.isSqliteSidecar(rel), rel).toBe(false);
    }
    expect(snapshots.sqliteDatabaseOf(`${MAIN}-wal`)).toBe(MAIN);
    expect(snapshots.SQLITE_SIDECAR.test(`${MAIN}-shm`)).toBe(true);
  });

  it("a -wal/-shm that SQLite removed while the database is there is never put back on its own", () => {
    const root = newRoot();
    const { dir, items } = dbSnap(root);
    write(live(root, MAIN), "newer db"); // closed cleanly: SQLite folded the WAL in and removed -wal and -shm
    const out = snapshots.restoreDataSets({
      root,
      snapshotDir: dir,
      items,
      needs: missing(root),
    });
    expect(fs.existsSync(live(root, `${MAIN}-wal`))).toBe(false);
    expect(fs.existsSync(live(root, `${MAIN}-shm`))).toBe(false);
    expect(fs.readFileSync(live(root, MAIN), "utf8")).toBe("newer db");
    expect([...out.sidecarsLeft].sort()).toEqual([`${MAIN}-shm`, `${MAIN}-wal`]);
    // A plain data file that went missing still comes back.
    expect(fs.readFileSync(live(root, "conversations/a.json"), "utf8")).toBe("chat");
    expect(out.restored).toEqual(["conversations/a.json"]);
    expect(out.failed).toEqual([]);
  });

  it("a truncated -wal next to a live database is left as SQLite wrote it, even when the caller asks for it", () => {
    const root = newRoot();
    const { dir, items } = dbSnap(root);
    write(live(root, MAIN), "newer db");
    write(live(root, `${MAIN}-wal`), ""); // a TRUNCATE checkpoint
    const out = snapshots.restoreDataSets({
      root,
      snapshotDir: dir,
      items,
      needs: (item: { path: string }) =>
        missing(root)(item) || fs.statSync(live(root, item.path)).size === 0,
    });
    expect(fs.statSync(live(root, `${MAIN}-wal`)).size).toBe(0);
    expect(fs.readFileSync(live(root, MAIN), "utf8")).toBe("newer db");
    expect(out.sidecarsLeft).toContain(`${MAIN}-wal`);
    expect(out.restored).not.toContain(`${MAIN}-wal`);
  });

  it("a missing database comes back with its own sidecars; a working file of another moment is set aside, not deleted", () => {
    const root = newRoot();
    const { dir, items } = dbSnap(root);
    write(live(root, `${MAIN}-wal`), "stray wal");
    write(live(root, `${MAIN}-journal`), "stray journal");
    const out = snapshots.restoreDataSets({
      root,
      snapshotDir: dir,
      items,
      needs: missing(root),
    });
    expect(fs.readFileSync(live(root, MAIN), "utf8")).toBe("old db");
    expect(fs.readFileSync(live(root, `${MAIN}-wal`), "utf8")).toBe("old wal");
    expect(fs.readFileSync(live(root, `${MAIN}-shm`), "utf8")).toBe("old shm");
    expect(fs.existsSync(live(root, `${MAIN}-journal`))).toBe(false);
    expect(
      fs.readFileSync(path.join(dir, "set-aside", "database", "friday.sqlite3-wal"), "utf8"),
    ).toBe("stray wal");
    expect(
      fs.readFileSync(path.join(dir, "set-aside", "database", "friday.sqlite3-journal"), "utf8"),
    ).toBe("stray journal");
    expect([...out.setAside].sort()).toEqual([`${MAIN}-journal`, `${MAIN}-wal`]);
    expect(out.sidecarsLeft).toEqual([]);
  });

  it("an owner's file that only ends in -journal/-wal, with no database beside it, comes back like any data file", () => {
    const root = newRoot();
    const dir = path.join(root, "backup", "update-20260101T000000Z");
    const names = ["projects/trip-journal", "workspace/notes-wal"];
    for (const rel of names) write(path.join(dir, "files", ...rel.split("/")), `kept ${rel}`);
    const out = snapshots.restoreDataSets({
      root,
      snapshotDir: dir,
      items: names.map((p) => ({ path: p, copied: true, size: 6 })),
      needs: missing(root),
    });
    for (const rel of names) {
      expect(fs.readFileSync(live(root, rel), "utf8"), rel).toBe(`kept ${rel}`);
    }
    expect([...out.restored].sort()).toEqual([...names].sort());
    expect(out.sidecarsLeft).toEqual([]);
    expect(out.failed).toEqual([]);
  });

  it("a database too big to copy is not put back, and neither are its sidecars", () => {
    const root = newRoot();
    const { dir, items } = dbSnap(root);
    const notCopied = items.map((item) => (item.path === MAIN ? { ...item, copied: false } : item));
    const out = snapshots.restoreDataSets({
      root,
      snapshotDir: dir,
      items: notCopied,
      needs: missing(root),
    });
    for (const rel of [MAIN, `${MAIN}-wal`, `${MAIN}-shm`]) {
      expect(fs.existsSync(live(root, rel)), rel).toBe(false);
    }
    expect([...out.sidecarsLeft].sort()).toEqual([`${MAIN}-shm`, `${MAIN}-wal`]);
  });
});
