/**
 * Segmented parallel download: a fake GitHub API host redirects to a fake signed
 * storage host that honours Range. No network, no clock.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const seg = require_(path.join(import.meta.dirname, "../../electron/segmented-download.cjs"));

const MB = 1048576;
const payload = Buffer.alloc(24 * MB);
for (let i = 0; i < payload.length; i += 1) payload[i] = (i * 31 + 7) % 251;
const sha = (b: Buffer) => crypto.createHash("sha256").update(b).digest("hex");

let dir = "";
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-seg-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

type Opts = {
  ranges?: boolean;
  expire?: boolean;
  dropOnce?: boolean;
  body?: Buffer;
};

function fakeServer(opts: Opts = {}) {
  const body = opts.body || payload;
  const calls: { url: string; range: string; auth: string }[] = [];
  let signed = 1;
  let dropped = false;
  const fetchImpl = async (url: string, init: any = {}) => {
    const headers = new Headers(init.headers || {});
    const range = headers.get("range") || "";
    calls.push({ url, range, auth: headers.get("authorization") || "" });
    const u = new URL(url);
    if (u.hostname === "api.github.com") {
      return new Response(null, {
        status: 302,
        headers: { location: `https://objects.githubusercontent.com/f?sig=${signed}` },
      });
    }
    if (opts.expire && u.searchParams.get("sig") === "1" && calls.length > 4) {
      signed = 2;
      return new Response("expired", { status: 403 });
    }
    const hit = /^bytes=(\d+)-(\d*)$/.exec(range);
    if (!opts.ranges && opts.ranges !== undefined) {
      return new Response(new Uint8Array(body), { status: 200 });
    }
    if (!hit) return new Response(new Uint8Array(body), { status: 200 });
    const start = Number(hit[1]);
    const end = hit[2] ? Math.min(Number(hit[2]), body.length - 1) : body.length - 1;
    let slice = body.subarray(start, end + 1);
    if (opts.dropOnce && !dropped && end - start > MB) {
      dropped = true;
      slice = slice.subarray(0, Math.floor(slice.length / 2));
    }
    return new Response(new Uint8Array(slice), {
      status: 206,
      headers: {
        "content-range": `bytes ${start}-${start + slice.length - 1}/${body.length}`,
        etag: '"v1"',
      },
    });
  };
  return { fetchImpl, calls };
}

const base = () => ({
  url: "https://api.github.com/repos/o/r/releases/assets/9",
  token: "SECRET-TOKEN",
  pace: async () => {},
  freeSpace: async () => null,
  sleep: async () => {},
  minPieceBytes: MB,
});

describe("downloadSegmented", () => {
  it("joins pieces into one verified file and never sends the token to the storage host", async () => {
    const s = fakeServer();
    const dest = path.join(dir, "FRIDAY-Setup.exe");
    const events: any[] = [];
    const got = await seg.downloadSegmented({
      ...base(),
      dest,
      fetchImpl: s.fetchImpl,
      onProgress: (p: any) => events.push(p),
      validate: async (file: string) =>
        sha(fs.readFileSync(file)) === sha(payload) ? "" : "bad hash",
    });
    expect(got.ok).toBe(true);
    expect(got.segmented).toBe(true);
    expect(got.workers).toBeGreaterThanOrEqual(4);
    expect(got.workers).toBeLessThanOrEqual(8);
    expect(sha(fs.readFileSync(dest))).toBe(sha(payload));
    expect(fs.existsSync(`${dest}.segments.part`)).toBe(false);
    expect(fs.existsSync(`${dest}.segments.part.json`)).toBe(false);
    for (const call of s.calls) {
      if (call.url.includes("objects.githubusercontent.com")) expect(call.auth).toBe("");
    }
    expect(s.calls.some((c) => c.auth === "Bearer SECRET-TOKEN")).toBe(true);
    // The API host is asked once (the probe); every segment goes straight to the signed address.
    expect(s.calls.filter((c) => c.url.startsWith("https://api.github.com")).length).toBe(1);
    const last = events.at(-1);
    expect(last.received).toBe(payload.length);
    expect(last.total).toBe(payload.length);
    expect(last.percent).toBe(100);
    for (let i = 1; i < events.length; i += 1) {
      expect(events[i].received).toBeGreaterThanOrEqual(events[i - 1].received);
    }
  });

  it("asks for a single stream when the server ignores Range or the file is small", async () => {
    const plain = fakeServer({ ranges: false });
    const a = await seg.downloadSegmented({
      ...base(),
      dest: path.join(dir, "a.exe"),
      fetchImpl: plain.fetchImpl,
    });
    expect(a).toMatchObject({ ok: false, fallback: true });
    const small = fakeServer({ body: Buffer.alloc(2 * MB, 1) });
    const b = await seg.downloadSegmented({
      ...base(),
      dest: path.join(dir, "b.exe"),
      fetchImpl: small.fetchImpl,
    });
    expect(b).toMatchObject({ ok: false, fallback: true, reason: "small" });
  });

  it("retries a piece that was cut short and renews an expired signed address", async () => {
    const s = fakeServer({ dropOnce: true, expire: true });
    const dest = path.join(dir, "x.exe");
    const got = await seg.downloadSegmented({ ...base(), dest, fetchImpl: s.fetchImpl });
    expect(got.ok).toBe(true);
    expect(sha(fs.readFileSync(dest))).toBe(sha(payload));
  });

  it("continues from the part table after a cancel", async () => {
    const s = fakeServer();
    const dest = path.join(dir, "r.exe");
    const controller = new AbortController();
    let seen = 0;
    const first = await seg.downloadSegmented({
      ...base(),
      dest,
      fetchImpl: s.fetchImpl,
      signal: controller.signal,
      tableEveryMs: 0,
      now: (() => {
        let t = 0;
        return () => (t += 300);
      })(),
      onProgress: () => {
        seen += 1;
        if (seen === 3) controller.abort();
      },
    });
    expect(first.cancelled).toBe(true);
    expect(fs.existsSync(`${dest}.segments.part.json`)).toBe(true);
    const table = JSON.parse(fs.readFileSync(`${dest}.segments.part.json`, "utf8"));
    const have = table.pieces.reduce((n: number, p: any) => n + p.done, 0);
    expect(have).toBeGreaterThan(0);
    const again = fakeServer();
    const done = await seg.downloadSegmented({ ...base(), dest, fetchImpl: again.fetchImpl });
    expect(done.ok).toBe(true);
    expect(done.resumed).toBe(true);
    expect(sha(fs.readFileSync(dest))).toBe(sha(payload));
    const fetchedBytes = again.calls.filter((c) => c.range && c.range !== "bytes=0-0").length;
    expect(fetchedBytes).toBeGreaterThan(0);
  });

  it("falls back, keeping nothing half-written, when the checksum check fails", async () => {
    const s = fakeServer();
    const dest = path.join(dir, "h.exe");
    const got = await seg.downloadSegmented({
      ...base(),
      dest,
      fetchImpl: s.fetchImpl,
      validate: async () => "Checksum mismatch",
    });
    expect(got).toMatchObject({ ok: false, fallback: true, reason: "invalid" });
    expect(fs.existsSync(dest)).toBe(false);
    expect(fs.existsSync(`${dest}.segments.part`)).toBe(false);
  });

  it("plans pieces that cover the file exactly", () => {
    const pieces = seg.planPieces(10 * MB + 5, 4, MB);
    expect(pieces[0].start).toBe(0);
    expect(pieces.at(-1).end).toBe(10 * MB + 4);
    for (let i = 1; i < pieces.length; i += 1) {
      expect(pieces[i].start).toBe(pieces[i - 1].end + 1);
    }
    expect(seg.workersFor(300 * MB)).toBe(8);
    expect(seg.workersFor(100 * MB)).toBe(6);
    expect(seg.workersFor(20 * MB)).toBe(4);
  });
});
