/**
 * The agents that move or remove files never lose one: only whole-file twins count as duplicates, a move never lands on
 * a file, empty marker files stay, and what is removed can be brought back.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
type Result = {
  ok: boolean;
  candidates: { name: string; path: string; reason?: string }[];
  deleted?: string[];
  moved?: { name: string; from: string; dest: string }[];
  copied?: string[];
  already?: string[];
  failed?: { name: string; error: string }[];
  undo?: { id: string; count: number };
  freed?: string;
};
type Agent = {
  plan: (input: object, ctx?: object) => Promise<Result> | Result;
  run: (input: object, ctx?: object) => Promise<Result>;
};
const agent = (slug: string) => require(`../../agents/core/${slug}/index.cjs`) as Agent;
const files = require("../../electron/agent-files.cjs") as {
  undo: (root: string, id: string) => Promise<{ ok: boolean; restored: number; error?: string }>;
  moveToFree: (from: string, to: string) => Promise<string>;
  recycle: (file: string, ctx: object) => Promise<string>;
};
const backups = require("../../tools/filesystem/recycle-bin/lib/backups.cjs") as {
  listBackups: (root: string) => { name: string; from: string | null; kind: string }[];
};

let base = "";
let folder = "";
let root = "";
const ctx = () => ({ workspaceRoot: root, agentId: "agents/core/test" });
const put = (name: string, data: string | Buffer, daysOld = 0) => {
  const file = path.join(folder, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
  if (daysOld) {
    const at = new Date(Date.now() - daysOld * 86_400_000);
    fs.utimesSync(file, at, at);
  }
  return file;
};
const act = (slug: string, extra: object = {}) =>
  agent(slug).run({ folder, dryRun: false, approved: true, ...extra }, ctx());
const everyFile = (dir: string): string[] =>
  fs
    .readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) =>
      entry.isDirectory() ? everyFile(path.join(dir, entry.name)) : [path.join(dir, entry.name)],
    );

beforeEach(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), "friday-agent-files-"));
  folder = path.join(base, "owner");
  root = path.join(base, "FRIDAY");
  fs.mkdirSync(folder);
  fs.mkdirSync(root);
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

describe("duplicates are the same to the last byte", () => {
  const start = Buffer.alloc(300 * 1024, 7);
  const like = (tail: string) => Buffer.concat([start, Buffer.from(tail)]);

  for (const [slug, ext] of [
    ["duplicate-file-cleaner", "pdf"],
    ["duplicate-file-cleaner", "jpg"],
    ["downloads-cleanup", "pdf"],
  ] as const)
    it(`${slug} keeps two files that only begin the same`, async () => {
      const one = put(`one.${ext}`, like("A"));
      const two = put(`two.${ext}`, like("B"));
      const plan = await agent(slug).plan({ folder });
      expect(plan.candidates).toEqual([]);
      await act(slug);
      expect(fs.existsSync(one) && fs.existsSync(two)).toBe(true);
    });

  for (const [slug, ext] of [
    ["duplicate-file-cleaner", "pdf"],
    ["duplicate-file-cleaner", "jpg"],
  ] as const)
    it(`${slug} removes a real twin into a place it can come back from`, async () => {
      put(`a/one.${ext}`, like("A"));
      put(`b/one.${ext}`, like("A"));
      const done = await act(slug);
      expect(done.deleted).toHaveLength(1);
      expect(done.failed).toEqual([]);
      expect(done.freed).toBe("300 KB");
      expect(everyFile(folder)).toHaveLength(1);
      const [kept] = backups.listBackups(root);
      expect(kept?.kind).toBe("deleted");
      expect(kept?.from).toContain(folder);
    });

  it("without Documents, Downloads and Pictures it does not go through what programs keep in the home folder", async () => {
    put(".config/program/one.bin", like("A"));
    put(".config/program/two.bin", like("A"));
    vi.stubEnv("HOME", folder);
    vi.stubEnv("USERPROFILE", folder);
    try {
      expect((await agent("duplicate-file-cleaner").plan({})).candidates).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("downloads-cleanup keeps the fresh copy when the old one is stale", async () => {
    put("old.zip", like("A"), 200);
    const fresh = put("new.zip", like("A"));
    const done = await act("downloads-cleanup");
    expect(done.deleted).toEqual(["old.zip"]);
    expect(fs.existsSync(fresh)).toBe(true);
  });

  it("a duplicate stays when its other copy went away after the plan", async () => {
    const first = put("a/one.pdf", like("A"));
    const second = put("b/one.pdf", like("A"));
    const { removeAll } = require("../../electron/agent-files.cjs") as {
      removeAll: (rows: object[], input: object, ctx: object) => Promise<Result>;
    };
    const { candidates } = await agent("duplicate-file-cleaner").plan({ folder });
    fs.rmSync(candidates[0]!.path === second ? first : second);
    const done = await removeAll(candidates, {}, ctx());
    expect(done.deleted).toEqual([]);
    expect(done.failed?.[0]?.error).toContain("kept");
    expect(everyFile(folder)).toHaveLength(1);
  });
});

describe("a move never lands on a file", () => {
  it.each([
    ["loose-file-sorter", "report.pdf", {}],
    ["loose-file-sorter", "Screenshot 1.png", {}],
    ["photo-year-sorter", "a.jpg", {}],
  ])("%s keeps every same-named file", async (slug, name, extra) => {
    put(name, "first");
    const dest = path.join(base, "sorted");
    await act(slug, { ...extra, dest });
    put(name, "second");
    const second = await act(slug, { ...extra, dest });
    put(name, "third");
    await act(slug, { ...extra, dest });
    expect(second.moved?.[0]?.dest).toContain("(2)");
    expect(
      everyFile(dest)
        .map((file) => fs.readFileSync(file, "utf8"))
        .sort(),
    ).toEqual(["first", "second", "third"]);
  });

  it("the sorters leave the folders the owner made alone", async () => {
    const inside = put("Tender 2026/report.pdf", "x");
    const shot = put("Trip/Screenshot 2.png", "x");
    for (const slug of ["loose-file-sorter", "photo-year-sorter"])
      expect((await agent(slug).plan({ folder })).candidates).toEqual([]);
    expect(fs.existsSync(inside) && fs.existsSync(shot)).toBe(true);
  });

  it("puts everything back with undo, and only once", async () => {
    put("report.pdf", "mine");
    put("photo.png", "pic");
    const before = everyFile(folder).sort();
    const done = await act("loose-file-sorter");
    expect(done.undo?.count).toBe(2);
    expect(everyFile(folder).sort()).not.toEqual(before);
    const back = await files.undo(root, done.undo!.id);
    expect(back).toMatchObject({ ok: true, restored: 2 });
    expect(everyFile(folder).sort()).toEqual(before);
    expect(await files.undo(root, done.undo!.id)).toMatchObject({ ok: false });
    expect(await files.undo(root, "../../config/x")).toMatchObject({ ok: false });
  });

  it("a backup copy never overwrites an older backup and is not made twice", async () => {
    const dest = path.join(base, "copies");
    put("notes.txt", "monday");
    await act("folder-backup-copier", { dest });
    put("notes.txt", "tuesday, longer");
    const second = await act("folder-backup-copier", { dest });
    expect(second.copied).toEqual(["notes.txt"]);
    expect(fs.readFileSync(path.join(dest, "notes.txt"), "utf8")).toBe("monday");
    expect(everyFile(dest)).toHaveLength(2);
  });

  it("does not copy the same file again", async () => {
    const dest = path.join(base, "copies");
    put("notes.txt", "monday");
    await act("folder-backup-copier", { dest });
    const again = await act("folder-backup-copier", { dest });
    expect(again.copied).toEqual([]);
    expect(again.already).toEqual(["notes.txt"]);
  });
});

describe("what looks like rubbish but is not", () => {
  it("junk-cleaner keeps marker files", async () => {
    for (const name of ["pkg/__init__.py", ".gitkeep", ".nojekyll", "py.typed", "app.lock"])
      put(name, "");
    put("failed-download.bin", "");
    const done = await act("junk-cleaner", { olderThanDays: 0 });
    expect(done.deleted).toEqual(["failed-download.bin"]);
    expect(everyFile(folder)).toHaveLength(5);
  });

  it("junk-cleaner never takes a folder that got a file after the plan", async () => {
    fs.mkdirSync(path.join(folder, "empty"));
    fs.mkdirSync(path.join(folder, "filled"));
    const { removeAll } = require("../../electron/agent-files.cjs") as {
      removeAll: (rows: object[], input: object, ctx: object) => Promise<Result>;
    };
    const { candidates } = await agent("junk-cleaner").plan({ folder });
    const saved = put("filled/late.txt", "x");
    const done = await removeAll(candidates, {}, ctx());
    expect(done.deleted).toEqual(["empty"]);
    expect(fs.existsSync(saved)).toBe(true);
  });
});

describe("removing", () => {
  it("touches only the files the owner said yes to", async () => {
    const no = put("no.pdf", "same");
    put("yes.pdf", "same");
    put("zz.pdf", "same");
    const { candidates } = await agent("duplicate-file-cleaner").plan({ folder });
    const only = candidates.map((row) => row.path).filter((file) => !file.endsWith("zz.pdf"));
    await act("duplicate-file-cleaner", { only });
    expect(
      everyFile(folder)
        .map((file) => path.basename(file))
        .sort(),
    ).toEqual(["no.pdf", "zz.pdf"]);
    expect(fs.existsSync(no)).toBe(true);
  });

  it("leaves a file alone when the Recycle Bin refuses it", async () => {
    const file = put("old.zip", "x", 200);
    const done = await agent("downloads-cleanup").run(
      { folder, dryRun: false, approved: true },
      {
        trashItem: async () => {
          throw new Error("the bin is full");
        },
      },
    );
    expect(done.deleted).toEqual([]);
    expect(done.failed?.[0]?.error).toBe("the bin is full");
    expect(fs.existsSync(file)).toBe(true);
  });

  it("stops between two files when it is stopped", async () => {
    for (const name of ["1.zip", "2.zip", "3.zip"]) put(name, name, 200);
    const stop = new AbortController();
    const seen: string[] = [];
    await agent("downloads-cleanup").run(
      { folder, dryRun: false, approved: true },
      {
        signal: stop.signal,
        trashItem: async (file: string) => {
          seen.push(file);
          stop.abort();
        },
      },
    );
    expect(seen).toHaveLength(1);
  });

  it("no agent removes for good or moves by itself", () => {
    const dir = path.resolve(__dirname, "../../agents/core");
    for (const slug of fs.readdirSync(dir)) {
      const file = path.join(dir, slug, slug === "shared" ? "file-job.cjs" : "index.cjs");
      if (!fs.existsSync(file)) continue;
      const code = fs.readFileSync(file, "utf8");
      expect(code, slug).not.toMatch(
        /\b(?:rm|rmSync|unlink|unlinkSync|rename|renameSync|copyFile|copyFileSync)\(/,
      );
      expect(code, slug).not.toMatch(/DEFAULT_FOLDER = process\.cwd/);
    }
  });
});
