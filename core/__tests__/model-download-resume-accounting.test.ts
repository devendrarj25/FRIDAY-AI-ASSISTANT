/**
 * The download engine's accounting on a resumed or restarted file: the disk check counts the bytes the `.part` already
 * holds, the first speed after a resume is the real one (not the resumed bytes over 0.4 s), a transport that restarts
 * below its old high-water mark is not a stall, a retry without Range support starts the count again, and the
 * long-path prefix leaves room for the side files of a part. Loopback servers and injected clocks only.
 */
import { afterEach, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const md = require_("../../electron/model-download.cjs");
const nodeFs = require_("node:fs") as { statfsSync: (dir: string) => unknown };

const servers: Server[] = [];
const dirs: string[] = [];
const restores: Array<() => void> = [];
afterEach(() => {
  for (const restore of restores.splice(0)) restore();
  for (const server of servers.splice(0)) {
    server.closeAllConnections?.();
    server.close();
  }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const tempDir = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "friday-resume-acct-"));
  dirs.push(dir);
  return dir;
};

/** A ranged file server that sends `chunk` bytes every `everyMs` (about 1 MB/s by default). */
async function rangedServer(total: number, chunk = 100_000, everyMs = 100) {
  const server = createServer((req, res) => {
    const m = /bytes=(\d+)-(\d+)?/.exec(String(req.headers.range || ""));
    const start = m ? Number(m[1]) : 0;
    const end = m?.[2] ? Number(m[2]) : total - 1;
    const hdr: Record<string, string> = {
      "accept-ranges": "bytes",
      "content-length": String(end - start + 1),
    };
    if (m) hdr["content-range"] = `bytes ${start}-${end}/${total}`;
    res.writeHead(m ? 206 : 200, hdr);
    if (req.method === "HEAD") return void res.end();
    let pos = start;
    const t = setInterval(() => {
      const n = Math.min(chunk, end + 1 - pos);
      if (n <= 0) {
        clearInterval(t);
        return void res.end();
      }
      res.write(Buffer.alloc(n));
      pos += n;
    }, everyMs);
    res.on("close", () => clearInterval(t));
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as { port: number }).port}/m.bin`;
}

describe("a resumed download", () => {
  it("checks the disk for the bytes still missing, not the whole file (A4-3)", async () => {
    const TOTAL = 200_000;
    const url = await rangedServer(TOTAL, 50_000, 5);
    const dir = tempDir();
    const dest = path.join(dir, "m.bin");
    writeFileSync(`${dest}.part`, Buffer.alloc(150_000));
    writeFileSync(
      `${dest}.part.json`,
      JSON.stringify({ total: TOTAL, segments: [{ start: 0, end: TOTAL - 1, got: 150_000 }] }),
    );
    const real = nodeFs.statfsSync;
    // 100 KB free: enough for the 50 KB left, not for the whole 200 KB.
    nodeFs.statfsSync = () => ({ bavail: 100, bsize: 1000 });
    restores.push(() => (nodeFs.statfsSync = real));
    await expect(md.downloadUrl(url, dest, { needBytes: TOTAL })).resolves.toBe(TOTAL);
  });

  it("reports the real speed from the first event, not the resumed bytes (A4-4)", async () => {
    const TOTAL = 10_000_000;
    const HAVE = 9_000_000;
    const url = await rangedServer(TOTAL);
    const dir = tempDir();
    const dest = path.join(dir, "m.bin");
    writeFileSync(`${dest}.part`, Buffer.alloc(HAVE));
    writeFileSync(
      `${dest}.part.json`,
      JSON.stringify({ total: TOTAL, segments: [{ start: 0, end: TOTAL - 1, got: HAVE }] }),
    );
    const events: Array<{ speedMbps: number; etaSeconds: number }> = [];
    await md.downloadUrl(url, dest, {
      onEvent: (e: { status: string; speedMbps: number; etaSeconds: number }) => {
        if (e.status === "downloading") events.push(e);
      },
    });
    expect(events.length).toBeGreaterThan(0);
    // The line gives about 1 MB/s; the resumed 9 MB once showed as tens of MB/s with no time left.
    for (const event of events.slice(0, 2)) expect(event.speedMbps).toBeLessThan(8);
    expect(events[0]?.etaSeconds).toBeGreaterThan(0);
  }, 20_000);

  it("fetchWithFallback measures speed from the first report, not from zero (A4-4)", async () => {
    const dir = tempDir();
    const clock = { t: 0 };
    const speeds: number[] = [];
    await md.fetchWithFallback(
      {
        id: "x",
        sources: [{ url: "https://example.com/a.bin", kind: "official" }],
        destDir: dir,
        fileName: "a.bin",
        officialOffList: true,
        onProgress: (e: { phase: string; speedBps: number }) => {
          if (e.phase === "downloading") speeds.push(e.speedBps);
        },
      },
      {
        now: () => clock.t,
        timers: { set: () => 1, clear: () => {} },
        head: () => ({ ok: true, size: 0, selfValidating: true }),
        assertRoom: () => ({ ok: true }),
        transfer: async (ctx: { onBytes: (got: number, size: number) => void; part: string }) => {
          ctx.onBytes(9_000_000, 10_000_000); // resumed bytes, reported at once
          for (let i = 1; i <= 4; i += 1) {
            clock.t += 1000;
            ctx.onBytes(9_000_000 + i * 100_000, 10_000_000);
          }
          writeFileSync(ctx.part, Buffer.alloc(10));
        },
      },
    );
    expect(Math.max(...speeds)).toBeLessThanOrEqual(100_000);
  });
});

describe("a transport that restarts inside one attempt", () => {
  it("is not a stall while bytes keep coming below the old high-water mark (A4-7)", async () => {
    const dir = tempDir();
    const clock = { t: 0 };
    let tick: () => void = () => {};
    const res = await md.fetchWithFallback(
      {
        id: "x",
        sources: [{ url: "https://example.com/a.bin", kind: "official" }],
        destDir: dir,
        fileName: "a.bin",
        officialOffList: true,
        stallMs: 400,
      },
      {
        now: () => clock.t,
        timers: {
          set: (fn: () => void) => {
            tick = fn;
            return 1;
          },
          clear: () => {},
        },
        head: () => ({ ok: true, size: 0, selfValidating: true }),
        assertRoom: () => ({ ok: true }),
        transfer: async (ctx: {
          onBytes: (got: number, size: number) => void;
          signal: AbortSignal;
          part: string;
        }) => {
          ctx.onBytes(900, 1000); // the accelerator reached 90 % and failed
          let got = 0;
          for (let i = 0; i < 40; i += 1) {
            clock.t += 50;
            got += 20; // the next engine starts again from 0 and is healthy
            ctx.onBytes(got, 1000);
            tick();
            if (ctx.signal.aborted) throw ctx.signal.reason;
          }
          writeFileSync(ctx.part, Buffer.alloc(800));
        },
      },
    );
    expect(res.triedSources[0]?.outcome).not.toBe("stall");
    expect(res.ok).toBe(true);
  });
});

describe("a server without Range support", () => {
  it("starts the count again on a retry, so done never passes the total (A4-8)", async () => {
    const TOTAL = 300_000;
    let gets = 0;
    const server = createServer((req, res) => {
      res.writeHead(200, { "content-length": String(TOTAL) });
      if (req.method === "HEAD") return void res.end();
      gets += 1;
      if (gets === 1) {
        res.write(Buffer.alloc(200_000));
        setTimeout(() => res.destroy(), 20);
        return;
      }
      res.end(Buffer.alloc(TOTAL));
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/m.bin`;
    const dir = tempDir();
    const seen: number[] = [];
    const real = Date.now;
    let fake = real();
    // Every progress check sees a later clock, so each chunk is reported.
    Date.now = () => (fake += 500);
    restores.push(() => (Date.now = real));
    const size = await md.downloadUrl(url, path.join(dir, "m.bin"), {
      onEvent: (e: { status: string; bytesDone: number }) => {
        if (e.status === "downloading") seen.push(e.bytesDone);
      },
    });
    expect(size).toBe(TOTAL);
    expect(gets).toBe(2);
    expect(Math.max(...seen)).toBeLessThanOrEqual(TOTAL);
  }, 20_000);
});

describe("long paths and file names", () => {
  it("prefixes a Windows path whose .part.src.json side file would pass 259 characters (A4-16)", () => {
    const at = (length: number) => `C:\\F\\${"m".repeat(length - 5)}`;
    expect(at(246)).toHaveLength(246);
    expect(md.longPath(at(246), "win32")).toBe(`\\\\?\\${at(246)}`);
    expect(md.longPath(at(245), "win32")).toBe(at(245));
  });

  it("encodes every path segment of a repo file, # ? & + included (A4-14)", () => {
    expect(md.encodeRepoPath("onnx/model #1?&+.onnx")).toBe("onnx/model%20%231%3F%26%2B.onnx");
    expect(md.encodeRepoPath("a/b/c.bin")).toBe("a/b/c.bin");
  });
});
