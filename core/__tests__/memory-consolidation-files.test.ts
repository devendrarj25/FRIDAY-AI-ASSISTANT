/**
 * The main-process files of the memory consolidator: atomic writes under memory/consolidations and memory/summaries,
 * names that cannot climb out of those folders, and no half-written leftovers. Uses a temporary folder only.
 */
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const files = require_("../../electron/memory-consolidation-files.cjs") as {
  write: (
    folderOf: (kind: string) => string,
    kind: string,
    name: string,
    body: unknown,
  ) => Promise<boolean>;
  read: (folderOf: (kind: string) => string, kind: string, name: string) => Promise<unknown>;
  list: (folderOf: (kind: string) => string, kind: string) => Promise<string[]>;
};

let root = "";
const folderOf = (kind: string) => path.join(root, "memory", kind);

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-consolidation-"));
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe("memory consolidation files", () => {
  it("writes, reads and lists a run file, creating the folder", async () => {
    const body = { runId: "cons-a-b", rows: [{ id: "x", text: "keep हिन्दी" }] };
    expect(await files.write(folderOf, "consolidations", "cons-a-b", body)).toBe(true);
    expect(await files.read(folderOf, "consolidations", "cons-a-b")).toEqual(body);
    expect(await files.write(folderOf, "consolidations", "cons-a-a", { n: 1 })).toBe(true);
    expect(await files.list(folderOf, "consolidations")).toEqual(["cons-a-a", "cons-a-b"]);
    expect(await files.write(folderOf, "summaries", "2026-12-13", { runs: [] })).toBe(true);
    expect(fs.existsSync(path.join(root, "memory", "summaries", "2026-12-13.json"))).toBe(true);
  });

  it("replaces a file whole and leaves no temporary file behind", async () => {
    await files.write(folderOf, "consolidations", "cons-a-b", { v: 1 });
    await files.write(folderOf, "consolidations", "cons-a-b", { v: 2 });
    expect(await files.read(folderOf, "consolidations", "cons-a-b")).toEqual({ v: 2 });
    const left = fs.readdirSync(folderOf("consolidations"));
    expect(left).toEqual(["cons-a-b.json"]);
  });

  it("refuses a kind that is not one of the two, and a name that is a path", async () => {
    expect(await files.write(folderOf, "state", "cons-a-b", {})).toBe(false);
    for (const name of [
      "../escape",
      "..\\escape",
      "a/b",
      "a\\b",
      "",
      ".hidden",
      "x..y",
      "C:evil",
      "a".repeat(120),
    ]) {
      expect(await files.write(folderOf, "consolidations", name, {})).toBe(false);
      expect(await files.read(folderOf, "consolidations", name)).toBeNull();
    }
    expect(fs.existsSync(path.join(root, "escape.json"))).toBe(false);
    expect(await files.list(folderOf, "state")).toEqual([]);
  });

  it("reads a missing or damaged file as null and lists an empty folder as empty", async () => {
    expect(await files.read(folderOf, "consolidations", "cons-none-1")).toBeNull();
    expect(await files.list(folderOf, "consolidations")).toEqual([]);
    fs.mkdirSync(folderOf("consolidations"), { recursive: true });
    fs.writeFileSync(path.join(folderOf("consolidations"), "cons-bad-1.json"), "{not json");
    expect(await files.read(folderOf, "consolidations", "cons-bad-1")).toBeNull();
  });

  it("refuses a body that is not JSON", async () => {
    const loop: Record<string, unknown> = {};
    loop["self"] = loop;
    expect(await files.write(folderOf, "consolidations", "cons-loop-1", loop)).toBe(false);
  });
});
