/**
 * What the Hugging Face client fetched before it dropped is not thrown away: the longest `.incomplete` prefix of a file
 * becomes the `.part` FRIDAY's own downloader resumes from (a Range request from that byte, not from zero), a client cut off
 * for a quiet window is not asked again, a slow or crawling line never starts the client, and the client's environment follows
 * the line tier. Loopback servers and temporary folders only.
 */
import { afterEach, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const md = require_("../../electron/model-download.cjs");
const hub = require_("../../electron/hf-hub-download.cjs");
const netLine = require_("../../electron/net-line.cjs");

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
  const dir = mkdtempSync(path.join(tmpdir(), "friday-adopt-"));
  dirs.push(dir);
  return dir;
};

/** The client's cache layout: `<dest>/.cache/huggingface/download/<name>.<hash>.incomplete`. */
function leaveIncomplete(dest: string, name: string, bytes: Buffer) {
  const dir = path.join(dest, ".cache", "huggingface", "download", path.dirname(name));
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${path.basename(name)}.abc123.incomplete`);
  writeFileSync(file, bytes);
  return file;
}

const payload = (n: number) => Buffer.from(Array.from({ length: n }, (_, i) => (i * 7 + 3) % 251));

describe("adopting the client's partial file", () => {
  it("names the longest part that is shorter than the file, and no part as long as the file", () => {
    const dest = temp();
    leaveIncomplete(dest, "a.bin", Buffer.alloc(40));
    expect(hub.incompleteOf(dest, "a.bin", 100)?.size).toBe(40);
    // A part as long as the file may be a space reserved up front: nothing to resume from.
    expect(hub.incompleteOf(dest, "a.bin", 40)).toBeNull();
    // A file with no listed size says nothing about its prefix.
    expect(hub.incompleteOf(dest, "a.bin", 0)).toBeNull();
    expect(hub.incompleteOf(dest, "missing.bin", 100)).toBeNull();
  });

  it("moves the prefix to <file>.part and keeps a longer part of its own", () => {
    const dest = temp();
    leaveIncomplete(dest, "sub/w.bin", Buffer.alloc(60, 1));
    expect(hub.takeIncomplete(dest, "sub/w.bin", 100)).toBe(60);
    expect(readFileSync(path.join(dest, "sub", "w.bin.part")).length).toBe(60);
    // The client's prefix is gone from its cache (it was moved, not copied twice).
    expect(hub.incompleteOf(dest, "sub/w.bin", 100)).toBeNull();
    // An own part that is already longer is left alone.
    leaveIncomplete(dest, "sub/w.bin", Buffer.alloc(30, 2));
    expect(hub.takeIncomplete(dest, "sub/w.bin", 100)).toBe(0);
    expect(readFileSync(path.join(dest, "sub", "w.bin.part")).length).toBe(60);
  });

  it("the own downloader asks for the bytes after the prefix and fetches only those", async () => {
    const TOTAL = 300_000;
    const HELD = 120_000;
    const body = payload(TOTAL);
    const ranges: string[] = [];
    const server = createServer((req, res) => {
      const m = /bytes=(\d+)-(\d+)?/.exec(String(req.headers.range || ""));
      if (req.method !== "HEAD") ranges.push(String(req.headers.range || "none"));
      const start = m ? Number(m[1]) : 0;
      const end = m?.[2] ? Number(m[2]) : TOTAL - 1;
      const headers: Record<string, string> = {
        "accept-ranges": "bytes",
        "content-length": String(end - start + 1),
      };
      if (m) headers["content-range"] = `bytes ${start}-${end}/${TOTAL}`;
      res.writeHead(m ? 206 : 200, headers);
      if (req.method === "HEAD") return void res.end();
      res.end(body.subarray(start, end + 1));
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/w.bin`;
    const dest = temp();
    leaveIncomplete(dest, "w.bin", body.subarray(0, HELD));
    expect(hub.takeIncomplete(dest, "w.bin", TOTAL)).toBe(HELD);
    md.writeAdoptedTables(dest, ["w.bin"], () => TOTAL, { connections: 4 });
    const table = JSON.parse(readFileSync(path.join(dest, "w.bin.part.json"), "utf8"));
    const held = table.segments.reduce((sum: number, row: { got: number }) => sum + row.got, 0);
    expect(held).toBe(HELD);

    // The set's speed sample counts what was fetched now: the file minus the prefix, never the whole size.
    const fetchedSink = { bytes: 0 };
    const written = await md.downloadUrl(url, path.join(dest, "w.bin"), {
      sha256: require_("node:crypto").createHash("sha256").update(body).digest("hex"),
      needBytes: TOTAL,
      maxSegments: 4,
      noSample: true,
      fetchedSink,
    });
    expect(written).toBe(TOTAL);
    expect(fetchedSink.bytes).toBe(TOTAL - HELD);
    expect(readFileSync(path.join(dest, "w.bin")).equals(body)).toBe(true);
    // Not one byte below the prefix was asked for, and the bytes fetched are the file minus the prefix.
    const starts = ranges.map((r) => Number(/bytes=(\d+)-/.exec(r)?.[1] ?? 0));
    expect(Math.min(...starts)).toBeGreaterThanOrEqual(HELD);
    expect(existsSync(path.join(dest, "w.bin.part"))).toBe(false);
  });

  it("writes a table only for a file the client's prefix replaced, never over an own part's table", () => {
    const source = readFileSync(
      path.join(__dirname, "..", "..", "electron", "model-download.cjs"),
      "utf8",
    );
    expect(source).toContain("if (got > 0) taken.push(file);");
    expect(source).toContain("if (taken.length) writeAdoptedTables(dest, taken, sizeOf, line);");
    expect(source).not.toMatch(/if \(adopted > 0\) writeAdoptedTables\(dest, todo/);
    // takeIncomplete leaves an own part that is already longer alone, and says so with 0: that file gets no new table.
    const dest = temp();
    writeFileSync(path.join(dest, "own.bin.part"), Buffer.alloc(80, 3));
    leaveIncomplete(dest, "own.bin", Buffer.alloc(30, 2));
    expect(hub.takeIncomplete(dest, "own.bin", 100)).toBe(0);
  });

  it("keeps a file the client finished and removes one whose size is wrong", async () => {
    const dest = temp();
    writeFileSync(path.join(dest, "good.bin"), Buffer.alloc(10, 1));
    writeFileSync(path.join(dest, "short.bin"), Buffer.alloc(4, 1));
    const meta = { "good.bin": { size: 10 }, "short.bin": { size: 10 }, "none.bin": { size: 10 } };
    const rest = await md.filesStillMissing(dest, ["good.bin", "short.bin", "none.bin"], meta);
    expect(rest).toEqual(["short.bin", "none.bin"]);
    expect(existsSync(path.join(dest, "short.bin"))).toBe(false);
    expect(existsSync(path.join(dest, "good.bin"))).toBe(true);
  });
});

describe("the client follows the line tier", () => {
  const dest = path.join(tmpdir(), "friday-hf-tier");
  const tier = (name: string) => netLine.profileOf(name);

  it("takes every core only on the fast tier, and the caller's own value always wins", () => {
    expect(hub.downloadEnv(dest, {}, "", tier("fast")).HF_XET_HIGH_PERFORMANCE).toBe("1");
    for (const name of ["ok", "slow", "crawl"])
      expect(hub.downloadEnv(dest, {}, "", tier(name)).HF_XET_HIGH_PERFORMANCE).toBe("0");
    expect(
      hub.downloadEnv(dest, { HF_XET_HIGH_PERFORMANCE: "1" }, "", tier("crawl"))
        .HF_XET_HIGH_PERFORMANCE,
    ).toBe("1");
    // No line profile: the long-standing default.
    expect(hub.downloadEnv(dest, {}).HF_XET_HIGH_PERFORMANCE).toBe("1");
  });

  it("gives a slow line a longer read timeout, and keeps the owner's own value", () => {
    expect(hub.downloadEnv(dest, {}, "", tier("fast")).HF_HUB_DOWNLOAD_TIMEOUT).toBe("60");
    expect(hub.downloadEnv(dest, {}, "", tier("slow")).HF_HUB_DOWNLOAD_TIMEOUT).toBe("120");
    expect(
      hub.downloadEnv(dest, { HF_HUB_DOWNLOAD_TIMEOUT: "15" }, "", tier("slow"))
        .HF_HUB_DOWNLOAD_TIMEOUT,
    ).toBe("15");
  });

  it("the own downloader gets the tier's waits, retries and connections unless the caller set them", () => {
    const crawl = { ...tier("crawl"), measured: true };
    expect(md.lineOptions(crawl)).toMatchObject({
      stallMs: crawl.stallMs,
      headersMs: crawl.headersMs,
      retries: crawl.retries,
      maxSegments: crawl.connections,
    });
    expect(md.lineOptions(crawl, { stallMs: 5 }).stallMs).toBeUndefined();
    expect(md.lineOptions(null)).toEqual({});
    // A line nobody measured keeps the waits made for an ordinary line.
    expect(md.lineOptions({ ...crawl, measured: false })).toEqual({});
    // The owner's pinned tier is the owner's word: the own downloader follows it.
    const pinned = netLine.lineProfile("", { env: { FRIDAY_LINE_TIER: "crawl" } });
    expect(pinned.measured).toBe(false);
    expect(md.lineOptions(pinned)).toMatchObject({ stallMs: 180_000, maxSegments: 4 });
  });

  it("an unmeasured line keeps high-performance Xet on; a measured or pinned slow one turns it off", () => {
    const unknown = netLine.lineProfile("", { env: {}, samples: [], probe: null });
    expect(unknown.measured).toBe(false);
    expect(hub.downloadEnv(dest, {}, "", unknown).HF_XET_HIGH_PERFORMANCE).toBe("1");
    const pinned = netLine.lineProfile("", { env: { FRIDAY_LINE_TIER: "slow" } });
    expect(hub.downloadEnv(dest, {}, "", pinned).HF_XET_HIGH_PERFORMANCE).toBe("0");
  });
});

describe("the model downloader's use of the client (source pins)", () => {
  const source = readFileSync(
    path.join(__dirname, "..", "..", "electron", "model-download.cjs"),
    "utf8",
  );
  it("never starts the client on a slow line, and does not ask it again after a quiet window", () => {
    expect(source).toContain("line.useHubClient === false");
    expect(source).toContain("!slowLine");
    expect(source).toMatch(/res\.stalled === true/);
    expect(source).toContain("hub.takeIncomplete(dest, file, sizeOf(file))");
  });
});
