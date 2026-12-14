/**
 * The download engine measures every official host of a file, gives the next chunk to the fastest one, asks another
 * host at once (no wait) when one fails, and moves the rest of a chunk off a host that crawls. Loopback servers that
 * honour Range: no network, no Windows.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const download = require_("../../electron/model-download.cjs") as {
  downloadUrl: (url: string, dest: string, options?: Record<string, unknown>) => Promise<number>;
  hostBoard: (urls: string[]) => {
    hosts: { url: string; rate: number | null; asked: number }[];
    pick: () => number;
    next: (at: number) => number;
    betterThan: (at: number, rate: number) => boolean;
  };
};

const body = Buffer.alloc(1024 * 1024);
for (let i = 0; i < body.length; i += 1) body[i] = (i * 29 + (i >> 8)) & 0xff;
const sha = createHash("sha256").update(body).digest("hex");

type Mode = { trickleMs?: number; broken?: boolean };
const servers: Server[] = [];
let dir = "";

async function serve(mode: Mode = {}) {
  const stats = { gets: 0, bytes: 0, cut: 0 };
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    if (mode.broken) {
      res.writeHead(500);
      res.end();
      return;
    }
    if (req.method === "HEAD") {
      res.writeHead(200, { "content-length": body.length, "accept-ranges": "bytes" });
      res.end();
      return;
    }
    stats.gets += 1;
    const range = /bytes=(\d+)-(\d+)?/.exec(String(req.headers.range || ""));
    const start = range ? Number(range[1]) : 0;
    const end = range?.[2] ? Number(range[2]) : body.length - 1;
    const slice = body.subarray(start, end + 1);
    res.writeHead(206, {
      "content-length": slice.length,
      "content-range": `bytes ${start}-${end}/${body.length}`,
    });
    if (!mode.trickleMs) {
      stats.bytes += slice.length;
      res.end(slice);
      return;
    }
    // A host that moves but crawls: 4 KB every trickleMs.
    let sent = 0;
    const tick = setInterval(() => {
      if (res.destroyed || sent >= slice.length) {
        clearInterval(tick);
        if (!res.destroyed) res.end();
        return;
      }
      const piece = slice.subarray(sent, sent + 4096);
      sent += piece.length;
      stats.bytes += piece.length;
      res.write(piece);
    }, mode.trickleMs);
    res.on("close", () => {
      clearInterval(tick);
      // A response the client dropped before the last byte: the engine moved off this host mid-chunk.
      if (sent < slice.length) stats.cut += 1;
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  servers.push(server);
  const { port } = server.address() as { port: number };
  return { url: `http://127.0.0.1:${port}/file.bin`, stats };
}

afterEach(() => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections?.();
    server.close();
  }
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = "";
});

const target = () => {
  dir = mkdtempSync(path.join(tmpdir(), "friday-race-"));
  return path.join(dir, "file.bin");
};
const small = { segmentThreshold: 1000, maxSegments: 4, stallMs: 2000, headersMs: 2000 };

describe("host board", () => {
  it("keeps one host as it was and measures every host before it prefers one", () => {
    const one = download.hostBoard(["a"]);
    expect([one.pick(), one.pick(), one.pick()]).toEqual([0, 0, 0]);

    const board = download.hostBoard(["a", "b", "c"]);
    expect([board.pick(), board.pick(), board.pick()]).toEqual([0, 1, 2]);
    board.hosts[0]!.rate = 100;
    board.hosts[1]!.rate = 5000;
    board.hosts[2]!.rate = 900;
    expect(board.pick()).toBe(1);
    expect(board.next(2)).toBe(0);
  });

  it("gives one chunk in eight to the runner-up only when it is worth a look", () => {
    const board = download.hostBoard(["a", "b"]);
    board.pick();
    board.pick();
    board.hosts[0]!.rate = 1000;
    board.hosts[1]!.rate = 600;
    const picks = Array.from({ length: 16 }, () => board.pick());
    expect(picks.filter((at) => at === 1).length).toBe(2);
    board.hosts[1]!.rate = 10;
    const slowPicks = Array.from({ length: 16 }, () => board.pick());
    expect(slowPicks.every((at) => at === 0)).toBe(true);
  });

  it("knows a faster or unmeasured host exists for a crawling connection", () => {
    const board = download.hostBoard(["a", "b"]);
    expect(board.betterThan(0, 100)).toBe(true); // b is unmeasured
    board.hosts[1]!.rate = 200;
    expect(board.betterThan(0, 100)).toBe(false);
    board.hosts[1]!.rate = 5000;
    expect(board.betterThan(0, 100)).toBe(true);
  });
});

describe("download from several official hosts", () => {
  it("asks the next host at once when the first one fails, with no wait, and checks the digest", async () => {
    const bad = await serve({ broken: true });
    const good = await serve();
    const dest = target();
    // The old rule slept 800 ms before the second host. Order, not milliseconds: no retry wait may be scheduled.
    const waits: number[] = [];
    const realSetTimeout = globalThis.setTimeout;
    const spy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((
      fn: never,
      ms?: number,
      ...rest: never[]
    ) => {
      if (typeof ms === "number" && ms >= 800 && ms % 800 === 0 && ms / 800 <= 5) waits.push(ms);
      return realSetTimeout(fn, ms, ...rest);
    }) as typeof setTimeout);
    try {
      await download.downloadUrl(bad.url, dest, { ...small, alternates: [good.url], sha256: sha });
    } finally {
      spy.mockRestore();
    }
    expect(waits).toEqual([]);
    expect(createHash("sha256").update(readFileSync(dest)).digest("hex")).toBe(sha);
    expect(good.stats.bytes).toBe(body.length);
  });

  it("moves the rest of a chunk off a host that crawls and fetches it from the fast one", async () => {
    const slow = await serve({ trickleMs: 40 }); // about 100 KB/s
    const fast = await serve();
    const dest = target();
    await download.downloadUrl(slow.url, dest, {
      ...small,
      alternates: [fast.url],
      sha256: sha,
      slowAfterMs: 300,
      slowBps: 500_000,
    });
    expect(createHash("sha256").update(readFileSync(dest)).digest("hex")).toBe(sha);
    // The crawling host would need about 10 s for the whole file. No stopwatch: what proves the engine did not wait for
    // it is the count of bytes and the count of chunks it cut off, and neither depends on how busy this machine is.
    expect(slow.stats.cut).toBeGreaterThanOrEqual(1);
    expect(fast.stats.bytes).toBeGreaterThan(body.length / 2);
    expect(slow.stats.bytes).toBeLessThan(body.length / 2);
  });

  it("a single host still finishes at its own speed, no move away from it", async () => {
    const only = await serve({ trickleMs: 5 });
    const dest = target();
    await download.downloadUrl(only.url, dest, {
      ...small,
      sha256: sha,
      slowAfterMs: 100,
      slowBps: 10_000_000,
    });
    expect(createHash("sha256").update(readFileSync(dest)).digest("hex")).toBe(sha);
  });
});
