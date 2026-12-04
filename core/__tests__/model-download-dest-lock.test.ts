/**
 * One destination, one downloader: an exclusive lock file next to the `.part` (pid and start time), a second download
 * of the same target waits instead of writing into the same part, a lock of a dead process is taken over, and a sweep
 * before a download removes `.part`, `.part.json`, `.part.src.json`, `.part.aria2` and `.unpack-*` leftovers older
 * than seven days, never one a live lock holds. Real temp folders, injected clock, pid check and sleep.
 */
import { afterEach, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const md = require_("../../electron/model-download.cjs");

const dirs: string[] = [];
const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections?.();
    server.close();
  }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const temp = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "friday-lock-"));
  dirs.push(dir);
  return dir;
};
const DAY = 24 * 3600 * 1000;
const age = (file: string, ms: number, now: number) => {
  const at = new Date(now - ms);
  utimesSync(file, at, at);
};
const noBeat = { set: () => 0, clear: () => {} };

describe("acquireDestLock", () => {
  it("writes the pid and the start time next to the part and removes the file on release", async () => {
    const dest = path.join(temp(), "m.gguf");
    const lock = await md.acquireDestLock(dest, { now: () => 5000, pid: 4242, timers: noBeat });
    const file = `${dest}.part.lock`;
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ pid: 4242, startedAt: 5000 });
    lock.release();
    expect(existsSync(file)).toBe(false);
  });

  it("makes a second download of the same target wait for the first", async () => {
    const dest = path.join(temp(), "m.gguf");
    const first = await md.acquireDestLock(dest, { pid: 1, isAlive: () => true, timers: noBeat });
    let sleeps = 0;
    const second = await md.acquireDestLock(dest, {
      pid: 2,
      isAlive: () => true,
      timers: noBeat,
      sleep: async () => {
        sleeps += 1;
        if (sleeps === 2) first.release();
      },
    });
    expect(sleeps).toBe(2);
    expect(second.waited).toBe(true);
    expect(JSON.parse(readFileSync(`${dest}.part.lock`, "utf8")).pid).toBe(2);
    second.release();
  });

  it("takes over the lock of a process that is gone", async () => {
    const dest = path.join(temp(), "m.gguf");
    writeFileSync(`${dest}.part.lock`, JSON.stringify({ pid: 777, startedAt: Date.now() }));
    const lock = await md.acquireDestLock(dest, {
      pid: 8,
      isAlive: (pid: number) => pid !== 777,
      timers: noBeat,
    });
    expect(lock.waited).toBe(false);
    expect(JSON.parse(readFileSync(`${dest}.part.lock`, "utf8")).pid).toBe(8);
    lock.release();
  });

  it("takes over a lock nobody has touched for five minutes even when its pid answers (a reused pid)", async () => {
    const dest = path.join(temp(), "m.gguf");
    const file = `${dest}.part.lock`;
    writeFileSync(file, JSON.stringify({ pid: 777, startedAt: 1 }));
    const now = Date.now();
    age(file, 6 * 60 * 1000, now);
    const lock = await md.acquireDestLock(dest, {
      pid: 8,
      now: () => now,
      isAlive: () => true,
      timers: noBeat,
    });
    expect(lock.waited).toBe(false);
    lock.release();
  });

  it("gives up after the wait limit with a LOCKED error naming the holder", async () => {
    const dest = path.join(temp(), "m.gguf");
    const first = await md.acquireDestLock(dest, { pid: 1, isAlive: () => true, timers: noBeat });
    let t = 0;
    await expect(
      md.acquireDestLock(dest, {
        pid: 2,
        isAlive: () => true,
        timers: noBeat,
        now: () => t,
        waitMs: 1000,
        sleep: async () => {
          t += 600;
        },
      }),
    ).rejects.toMatchObject({ code: "LOCKED", message: expect.stringContaining("pid 1") });
    first.release();
  });

  it("never blocks a download on a folder it cannot write a lock into", async () => {
    const lock = await md.acquireDestLock(path.join(temp(), "missing", "m.gguf"), {
      timers: noBeat,
    });
    expect(lock.waited).toBe(false);
    lock.release();
  });
});

describe("sweepStaleLeftovers", () => {
  it("removes leftovers older than seven days and keeps everything else", () => {
    const dir = temp();
    const now = Date.now();
    const old = ["a.gguf.part", "a.gguf.part.json", "a.gguf.part.src.json", "a.gguf.part.aria2"];
    for (const name of old) {
      writeFileSync(path.join(dir, name), "x");
      age(path.join(dir, name), 8 * DAY, now);
    }
    mkdirSync(path.join(dir, ".data.unpack-abc123"));
    writeFileSync(path.join(dir, ".data.unpack-abc123", "f"), "x");
    age(path.join(dir, ".data.unpack-abc123"), 9 * DAY, now);
    writeFileSync(path.join(dir, "young.gguf.part"), "x");
    age(path.join(dir, "young.gguf.part"), 6 * DAY, now);
    writeFileSync(path.join(dir, "model.gguf"), "x");
    age(path.join(dir, "model.gguf"), 90 * DAY, now);
    const out = md.sweepStaleLeftovers(dir, { now: () => now, isAlive: () => false });
    expect(readdirSync(dir).sort()).toEqual(["model.gguf", "young.gguf.part"]);
    expect(out.removed.length).toBe(5);
  });

  it("keeps the part and side files a live lock holds", () => {
    const dir = temp();
    const now = Date.now();
    for (const name of ["b.gguf.part", "b.gguf.part.json", "b.gguf.part.src.json"]) {
      writeFileSync(path.join(dir, name), "x");
      age(path.join(dir, name), 20 * DAY, now);
    }
    writeFileSync(path.join(dir, "b.gguf.part.lock"), JSON.stringify({ pid: 5, startedAt: now }));
    const out = md.sweepStaleLeftovers(dir, { now: () => now, isAlive: () => true });
    expect(out.removed).toEqual([]);
    expect(readdirSync(dir).length).toBe(4);
  });

  it("removes the part of a lock whose process is gone, and the stale lock itself", () => {
    const dir = temp();
    const now = Date.now();
    writeFileSync(path.join(dir, "c.gguf.part"), "x");
    age(path.join(dir, "c.gguf.part"), 20 * DAY, now);
    writeFileSync(path.join(dir, "c.gguf.part.lock"), JSON.stringify({ pid: 5, startedAt: 1 }));
    age(path.join(dir, "c.gguf.part.lock"), 20 * DAY, now);
    md.sweepStaleLeftovers(dir, { now: () => now, isAlive: () => false });
    expect(readdirSync(dir)).toEqual([]);
  });

  it("never throws on a missing folder", () => {
    expect(md.sweepStaleLeftovers(path.join(temp(), "none"), {}).removed).toEqual([]);
  });
});

describe("downloadUrl on one target", () => {
  async function fileServer(body: Buffer) {
    const seen = { gets: 0 };
    const server = createServer((req, res) => {
      if (req.method === "HEAD") {
        res.writeHead(200, { "content-length": String(body.length) });
        return void res.end();
      }
      seen.gets += 1;
      res.writeHead(200, { "content-length": String(body.length) });
      setTimeout(() => res.end(body), 150);
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}/m.bin`, seen };
  }

  it("two downloads of one target at once finish with the right bytes and leave no lock", async () => {
    const dir = temp();
    const body = Buffer.alloc(200_000, 7);
    const { url } = await fileServer(body);
    const dest = path.join(dir, "m.bin");
    const [a, b] = await Promise.all([
      md.downloadUrl(url, dest, {}),
      md.downloadUrl(url, dest, {}),
    ]);
    expect([a, b]).toEqual([body.length, body.length]);
    expect(readFileSync(dest).equals(body)).toBe(true);
    expect(readdirSync(dir)).toEqual(["m.bin"]);
  });

  it("sweeps a week-old leftover of another file in the folder before it starts", async () => {
    const dir = temp();
    const stale = path.join(dir, "other.gguf.part");
    writeFileSync(stale, "x");
    age(stale, 8 * DAY, Date.now());
    const { url } = await fileServer(Buffer.alloc(1000, 1));
    await md.downloadUrl(url, path.join(dir, "m.bin"), {});
    expect(existsSync(stale)).toBe(false);
  });
});
