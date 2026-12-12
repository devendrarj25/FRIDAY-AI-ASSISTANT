import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const helper = require("../../scripts/atomic-json.cjs");
const stamp = require("../../scripts/verified-stamp.cjs");

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-atomic-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const leftovers = (d: string) => fs.readdirSync(d).filter((n) => n.endsWith(".tmp"));

describe("atomic-json", () => {
  it("writes and reads back, leaving no temp file", () => {
    const file = path.join(dir, "a", "r.json");
    helper.atomicWriteJson(file, { x: 1 });
    expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual({ x: 1 });
    expect(leftovers(path.dirname(file))).toEqual([]);
  });

  it("removes the temp file when the rename fails and keeps the old file", () => {
    const file = path.join(dir, "r.json");
    helper.atomicWriteJson(file, { old: true });
    const failing = {
      ...fs,
      renameSync: () => {
        throw Object.assign(new Error("denied"), { code: "EXDEV" });
      },
    };
    expect(() => helper.atomicWriteJson(file, { n: 1 }, { fsApi: failing })).toThrow();
    expect(leftovers(dir)).toEqual([]);
    expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual({ old: true });
  });

  it("recovers from a truncated file through the last good copy", () => {
    const file = path.join(dir, "r.json");
    helper.updateJson(file, (c: any) => ({ ...c, a: 1 }));
    helper.updateJson(file, (c: any) => ({ ...c, b: 2 }));
    fs.writeFileSync(file, '{"a":1,"b"');
    expect(helper.readJsonSafe(file, {})).toEqual({ a: 1, b: 2 });
    helper.updateJson(file, (c: any) => ({ ...c, c: 3 }));
    expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual({ a: 1, b: 2, c: 3 });
  });

  it("a corrupt stamp file does not wipe the other stages", () => {
    stamp.record("one", { root: dir, by: "t", fingerprint: "fp" });
    stamp.record("two", { root: dir, by: "t", fingerprint: "fp" });
    const file = stamp.stampFile(dir);
    fs.writeFileSync(file, "{ trunc");
    stamp.record("three", { root: dir, by: "t", fingerprint: "fp" });
    const all = JSON.parse(fs.readFileSync(file, "utf8"));
    expect(Object.keys(all).sort()).toEqual(["one", "three", "two"]);
  });

  it("a lock held by a live process is never run through unlocked: it throws ELOCKED (R6)", () => {
    const file = path.join(dir, "held.json");
    fs.mkdirSync(`${file}.lock`);
    let ran = false;
    expect(() =>
      helper.withFileLock(file, () => (ran = true), { waitMs: 60, staleMs: 60_000 }),
    ).toThrow(expect.objectContaining({ code: "ELOCKED" }));
    expect(ran).toBe(false);
    expect(fs.existsSync(`${file}.lock`)).toBe(true);
  });

  it("takes over a stale lock once, and never removes a fresh lock another process made meanwhile (R6)", () => {
    const file = path.join(dir, "stale.json");
    const lock = `${file}.lock`;
    fs.mkdirSync(lock);
    const old = new Date(Date.now() - 60_000);
    fs.utimesSync(lock, old, old);
    expect(helper.withFileLock(file, () => "ok", { staleMs: 10_000 })).toBe("ok");
    expect(fs.existsSync(lock)).toBe(false);
    expect(fs.readdirSync(dir).filter((n) => n.includes(".stale."))).toEqual([]);
    // The race: B judged the lock stale, A took it over and made a new one; B's takeover must put A's lock back.
    fs.mkdirSync(lock);
    const spy = fs.statSync(lock);
    const staleSeen = `${spy.ino + 1}:${spy.mtimeMs - 60_000}`; // what B saw: an older, different folder
    helper.takeOverStale(lock, staleSeen, 10_000);
    expect(fs.existsSync(lock)).toBe(true);
    expect(fs.readdirSync(dir).filter((n) => n.includes(".stale."))).toEqual([]);
  });

  it("two tally writers at once lose nothing", async () => {
    const script = path.join(dir, "w.cjs");
    fs.writeFileSync(
      script,
      `const s=require(${JSON.stringify(path.resolve("scripts/verified-stamp.cjs"))});
for(let i=0;i<15;i++) s.tally(process.argv[2]+i,{installed:1},{root:process.argv[3]});`,
    );
    const run = (tag: string) =>
      new Promise<number>((res) =>
        spawn(process.execPath, [script, tag, dir]).on("exit", (c) => res(c ?? 1)),
      );
    const codes = await Promise.all([run("a"), run("b"), run("c")]);
    expect(codes).toEqual([0, 0, 0]);
    const file = path.join(dir, "runtime", "setup-run.json");
    expect(Object.keys(JSON.parse(fs.readFileSync(file, "utf8")).stages)).toHaveLength(45);
    expect(leftovers(path.join(dir, "runtime"))).toEqual([]);
    expect(fs.existsSync(`${file}.lock`)).toBe(false);
  }, 60000);
  it("a Windows delete-pending lock (EPERM, EACCES, EBUSY on mkdir) is waited out, never run unlocked", () => {
    const file = path.join(dir, "runtime", "r.json");
    const lock = `${file}.lock`;
    const real = fs.mkdirSync;
    let refused = 0;
    const spy = vi.spyOn(fs, "mkdirSync").mockImplementation(((p: fs.PathLike, o?: unknown) => {
      if (String(p) === lock && refused < 3) {
        refused += 1;
        throw Object.assign(new Error("delete pending"), {
          code: ["EPERM", "EACCES", "EBUSY"][refused - 1],
        });
      }
      return real(p, o as fs.MakeDirectoryOptions);
    }) as typeof fs.mkdirSync);
    try {
      let lockedInside = false;
      helper.withFileLock(file, () => {
        lockedInside = fs.existsSync(lock);
      });
      expect(refused).toBe(3);
      expect(lockedInside).toBe(true);
    } finally {
      spy.mockRestore();
    }
    expect(fs.existsSync(lock)).toBe(false);
  });
});
