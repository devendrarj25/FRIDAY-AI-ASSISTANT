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
