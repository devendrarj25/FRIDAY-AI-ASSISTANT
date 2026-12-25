/**
 * A connection cut in the middle of a large file is resumed in the same run, on the same host, from the kept `.part`
 * (HTTP Range), with a short growing wait, and the whole file is still checked against its SHA-256 before it is moved
 * into place. Before, the one downloader (electron/model-download.cjs `fetchWithFallback`) gave a single source one
 * try: a cut 2 GB torch wheel failed the fetch-ahead and was fetched again from byte 0 later. The first part plays a
 * real local HTTP server that drops the socket mid-body (the https transport of scripts/fetch-file.cjs is pointed at
 * it); the second drives the engine with an injected transfer and sleep. No network, no date, no Windows.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const https = require_("node:https") as { get: (...args: unknown[]) => unknown };
const fetchFile = require_("../../scripts/fetch-file.cjs");
const md = require_("../../electron/model-download.cjs");

const realGet = https.get;
const dirs: string[] = [];
const servers: http.Server[] = [];
afterEach(async () => {
  https.get = realGet;
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const temp = () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "friday-resume-cut-"));
  dirs.push(dir);
  return dir;
};

const MB = 1024 ** 2;
const bytesOf = (size: number) => {
  const buf = Buffer.alloc(size);
  for (let i = 0; i < size; i += 1) buf[i] = (i * 131 + (i >> 10)) & 255;
  return buf;
};

/**
 * A real HTTP server holding `body` with Range support. `cuts` responses (in order of arrival) send `cutAfter` bytes and
 * then destroy the socket; every request's Range header and the bytes really sent are recorded.
 */
async function rangeServer(body: Buffer, { cuts = 1, cutAfter = 2 * MB } = {}) {
  const seen = { ranges: [] as string[], sent: 0, cut: 0 };
  const server = http.createServer((req, res) => {
    const asked = String(req.headers.range || "");
    seen.ranges.push(asked);
    const m = /^bytes=(\d+)-(\d*)$/.exec(asked);
    let start = 0;
    let end = body.length - 1;
    if (m) {
      start = Number(m[1]);
      end = Math.min(end, m[2] ? Number(m[2]) : end);
      res.writeHead(206, {
        "content-range": `bytes ${start}-${end}/${body.length}`,
        "content-length": String(end - start + 1),
      });
    } else res.writeHead(200, { "content-length": String(body.length) });
    const slice = body.subarray(start, end + 1);
    if (seen.cut < cuts && slice.length > cutAfter) {
      seen.cut += 1;
      seen.sent += cutAfter;
      res.write(slice.subarray(0, cutAfter), () => {
        // The line drops mid-body: the client sees the socket close before the length it was promised.
        setTimeout(() => req.socket.destroy(), 30);
      });
      return;
    }
    seen.sent += slice.length;
    res.end(slice);
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const port = (server.address() as AddressInfo).port;
  // The transport only speaks https; here its requests reach the local server over plain TCP (a real socket that a
  // real cut ends), the https agent left out.
  https.get = (...args: unknown[]) => {
    const url = new URL(String(args[0]));
    const { agent: _agent, ...options } = (args[1] || {}) as Record<string, unknown>;
    return http.get(
      `http://127.0.0.1:${port}${url.pathname}${url.search}`,
      options,
      args[2] as (res: http.IncomingMessage) => void,
    );
  };
  return seen;
}

describe("a cut connection resumes the same file (scripts/fetch-file.cjs through the one downloader)", () => {
  it("resumes a large wheel cut mid-body from its kept bytes and checks the SHA-256", async () => {
    const body = bytesOf(20 * MB);
    const sha = createHash("sha256").update(body).digest("hex");
    // The first answer (the opening 8 MB range of the pool, which has no retry of its own) is cut after 2 MB.
    const seen = await rangeServer(body, { cuts: 1, cutAfter: 2 * MB });
    const dir = temp();
    const out = path.join(dir, "torch-2.14.1-cp313-cp313-win_amd64.whl");
    const notices: string[] = [];
    const waits: number[] = [];
    const result = await fetchFile.fetchVia(
      { url: "https://download.pytorch.org/whl/cu130/torch.whl", out, sha256: sha, id: "torch" },
      {
        onNotice: (line: string) => notices.push(line),
        sleep: async (ms: number) => void waits.push(ms),
      },
    );
    expect(result.error).toBeUndefined();
    expect(result.ok).toBe(true);
    expect(result.sha256Ok).toBe(true);
    expect(readFileSync(out).equals(body)).toBe(true);
    expect(existsSync(`${out}.part`)).toBe(false);
    expect(existsSync(`${out}.part.json`)).toBe(false);
    expect(seen.cut).toBe(1);
    expect(waits).toEqual([1000]);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatch(
      /^connection reset after \d+\.\d MB, resuming from download\.pytorch\.org in 1 s \(1\/3\)$/,
    );
    // The kept bytes are asked from where they stopped (a Range that starts past 0 inside the first chunk), and no
    // request asks for the whole file again.
    const resumedHead = seen.ranges.some((r) => {
      const m = /^bytes=(\d+)-(\d+)$/.exec(r);
      return (
        Boolean(m) && Number(m![1]) > 0 && Number(m![1]) < 8 * MB && Number(m![2]) === 8 * MB - 1
      );
    });
    expect(resumedHead).toBe(true);
    expect(seen.ranges).not.toContain("");
    expect(seen.ranges.filter((r) => r.startsWith("bytes=0-")).length).toBeLessThanOrEqual(2);
  });

  it("finishes on a line that drops again and again, as long as each try brings more bytes", async () => {
    const body = bytesOf(20 * MB);
    const sha = createHash("sha256").update(body).digest("hex");
    const seen = await rangeServer(body, { cuts: 8, cutAfter: 1 * MB });
    const dir = temp();
    const out = path.join(dir, "nvidia-cudnn.whl");
    const waits: number[] = [];
    const result = await fetchFile.fetchVia(
      { url: "https://download.pytorch.org/whl/cu130/nvidia-cudnn.whl", out, sha256: sha, id: "n" },
      { sleep: async (ms: number) => void waits.push(ms) },
    );
    expect(result.error).toBeUndefined();
    expect(result.ok).toBe(true);
    expect(seen.cut).toBe(8);
    expect(readFileSync(out).equals(body)).toBe(true);
    expect(waits.length).toBeGreaterThan(0);
  });

  it("a cut pool leaves a range table that claims only bytes already on the disk", async () => {
    const body = bytesOf(20 * MB);
    // Several runs: the race (a request error settling before its pending writes) did not show on every run.
    for (let run = 0; run < 12; run += 1) {
      await rangeServer(body, { cuts: 1, cutAfter: 2 * MB });
      const dir = temp();
      const out = path.join(dir, "big.bin");
      await expect(
        fetchFile.fetchFile("https://example.test/big.bin", out, () => {}, {
          keepPart: true,
          parallel: true,
        }),
      ).rejects.toThrow();
      const table = JSON.parse(readFileSync(`${out}.part.json`, "utf8")) as {
        segments: { start: number; got: number }[];
      };
      const part = readFileSync(`${out}.part`);
      for (const row of table.segments) {
        const claimed = part.subarray(row.start, row.start + row.got);
        expect(claimed.equals(body.subarray(row.start, row.start + row.got))).toBe(true);
      }
      expect(table.segments[0]?.got).toBe(2 * MB);
      https.get = realGet;
    }
  });

  it("gives up after three tries in a row that add no byte, and keeps the part for the next run", async () => {
    const body = bytesOf(12 * MB);
    const sha = createHash("sha256").update(body).digest("hex");
    // Every answer is cut: the first one adds bytes, the next ones are cut before the kept mark moves.
    const seen = await rangeServer(body, { cuts: 1000, cutAfter: 0 });
    const dir = temp();
    const out = path.join(dir, "big.whl");
    // A part from an earlier run on the same host (one plain stream, no range table) stands for the bytes a cut left.
    writeFileSync(`${out}.part`, body.subarray(0, 3 * MB));
    writeFileSync(`${out}.part.src.json`, JSON.stringify({ host: "files.pythonhosted.org" }));
    const waits: number[] = [];
    const result = await fetchFile.fetchVia(
      { url: "https://files.pythonhosted.org/packages/big.whl", out, sha256: sha, id: "big" },
      { sleep: async (ms: number) => void waits.push(ms) },
    );
    expect(result.ok).toBe(false);
    expect(waits).toEqual([1000, 3000, 9000]);
    expect(seen.ranges.every((r) => r === `bytes=${3 * MB}-`)).toBe(true);
    expect(existsSync(out)).toBe(false);
    expect(readFileSync(`${out}.part`).length).toBe(3 * MB);
  });
});

describe("fetchWithFallback: the resume rules of a cut connection", () => {
  const BODY = Buffer.from("the whole file, every byte of it");
  const SHA = createHash("sha256").update(BODY).digest("hex");
  const OFFICIAL = "https://huggingface.co/org/repo/resolve/abc123/model.gguf";
  const SCOPE = "https://modelscope.cn/models/org/repo/resolve/master/model.gguf";
  type Ctx = {
    part: string;
    source: { host: string };
    signal: AbortSignal;
    onBytes: (done: number, total: number) => void;
  };
  const deps = (waits: number[]) => ({
    now: () => 1_000_000,
    sleep: async (ms: number) => void waits.push(ms),
    timers: { set: () => 1, clear: () => {} },
    head: () => ({ ok: true, size: BODY.length, etag: '"e1"', lastModified: "" }),
    assertRoom: () => ({ ok: true }),
    fsync: () => {},
  });
  const cut = (message = "the connection was cut") =>
    Object.assign(new Error(message), { keepPart: true });
  /** Append `n` more bytes of BODY to the part, as a transfer that resumed would. */
  const grow = (ctx: Ctx, n: number) => {
    const have = existsSync(ctx.part) ? readFileSync(ctx.part).length : 0;
    writeFileSync(ctx.part, BODY.subarray(0, Math.min(BODY.length, have + n)));
    ctx.onBytes(Math.min(BODY.length, have + n), BODY.length);
  };

  it("resumes on the same host while each try adds bytes, then checks the whole file", async () => {
    const dir = temp();
    const waits: number[] = [];
    const asked: string[] = [];
    const result = await md.fetchWithFallback(
      {
        id: "m",
        sources: [
          { url: OFFICIAL, kind: "official" },
          { url: SCOPE, kind: "mirror" },
        ],
        sha256: SHA,
        bytes: BODY.length,
        destDir: dir,
      },
      {
        ...deps(waits),
        transfer: async (ctx: Ctx) => {
          asked.push(ctx.source.host);
          grow(ctx, 6);
          if (readFileSync(ctx.part).length < BODY.length) throw cut();
        },
      },
    );
    expect(result.ok).toBe(true);
    expect(result.sha256Ok).toBe(true);
    // Six tries: every cut added bytes, so the count of tries without progress never passed one.
    expect(asked).toEqual(Array(6).fill("huggingface.co"));
    expect(waits).toEqual([1000, 1000, 1000, 1000, 1000]);
    expect(readFileSync(path.join(dir, "model.gguf")).equals(BODY)).toBe(true);
  });

  it("moves on as before when a cut kept no byte, or the error does not keep the part", async () => {
    for (const failure of [cut("socket hang up"), new Error("got 3 of 9 bytes")]) {
      const dir = temp();
      const waits: number[] = [];
      const asked: string[] = [];
      const result = await md.fetchWithFallback(
        {
          id: "m",
          sources: [
            { url: OFFICIAL, kind: "official" },
            { url: SCOPE, kind: "mirror" },
          ],
          sha256: SHA,
          destDir: dir,
        },
        {
          ...deps(waits),
          transfer: async (ctx: Ctx) => {
            asked.push(ctx.source.host);
            if (ctx.source.host === "modelscope.cn") return grow(ctx, BODY.length);
            if (failure.message.startsWith("got")) grow(ctx, 3);
            throw failure;
          },
        },
      );
      expect(result.ok).toBe(true);
      expect(asked).toEqual(["huggingface.co", "modelscope.cn"]);
      expect(waits).toEqual([]);
    }
  });

  it("never resumes a part whose bytes are wrong: the hash still decides and the part is removed", async () => {
    const dir = temp();
    const waits: number[] = [];
    let tries = 0;
    const result = await md.fetchWithFallback(
      { id: "m", sources: [{ url: OFFICIAL, kind: "official" }], sha256: SHA, destDir: dir },
      {
        ...deps(waits),
        transfer: async (ctx: Ctx) => {
          tries += 1;
          if (tries === 1) {
            writeFileSync(ctx.part, Buffer.from("wrong"));
            throw cut();
          }
          const have = readFileSync(ctx.part);
          writeFileSync(ctx.part, Buffer.concat([have, BODY.subarray(have.length)]));
        },
      },
    );
    expect(tries).toBe(2);
    expect(waits).toEqual([1000]);
    expect(result.ok).toBe(false);
    expect(result.triedSources[0].outcome).toBe("hash");
    expect(existsSync(path.join(dir, "model.gguf"))).toBe(false);
    expect(existsSync(path.join(dir, "model.gguf.part"))).toBe(false);
  });

  it("a stop during the wait ends at once and keeps the part", async () => {
    const dir = temp();
    const stop = new AbortController();
    const result = await md.fetchWithFallback(
      {
        id: "m",
        sources: [{ url: OFFICIAL, kind: "official" }],
        sha256: SHA,
        destDir: dir,
        signal: stop.signal,
      },
      {
        ...deps([]),
        sleep: async () => void stop.abort(Object.assign(new Error("stop"), { code: "CANCEL" })),
        transfer: async (ctx: Ctx) => {
          grow(ctx, 4);
          throw cut();
        },
      },
    );
    expect(result.ok).toBe(false);
    expect(result.error).toBe("stopped");
    expect(readFileSync(path.join(dir, "model.gguf.part")).length).toBe(4);
  });

  it("a stop ends a real wait at once, without waiting the backoff out", async () => {
    const dir = temp();
    const stop = new AbortController();
    const started = Date.now();
    const result = await md.fetchWithFallback(
      {
        id: "m",
        sources: [{ url: OFFICIAL, kind: "official" }],
        sha256: SHA,
        destDir: dir,
        signal: stop.signal,
      },
      {
        ...deps([]),
        // A wait that never ends by itself: only the stop can end it.
        sleep: () => {
          setTimeout(() => stop.abort(Object.assign(new Error("stop"), { code: "CANCEL" })), 20);
          return new Promise(() => {});
        },
        transfer: async (ctx: Ctx) => {
          grow(ctx, 4);
          throw cut();
        },
      },
    );
    expect(result.ok).toBe(false);
    expect(result.error).toBe("stopped");
    expect(Date.now() - started).toBeLessThan(5000);
    expect(readFileSync(path.join(dir, "model.gguf.part")).length).toBe(4);
  });

  it("a sparse part with no byte received is no reason to wait: the next host is asked at once", async () => {
    const dir = temp();
    const waits: number[] = [];
    const asked: string[] = [];
    const result = await md.fetchWithFallback(
      {
        id: "m",
        sources: [
          { url: OFFICIAL, kind: "official" },
          { url: SCOPE, kind: "mirror" },
        ],
        sha256: SHA,
        destDir: dir,
      },
      {
        ...deps(waits),
        transfer: async (ctx: Ctx) => {
          asked.push(ctx.source.host);
          if (ctx.source.host === "modelscope.cn") return grow(ctx, BODY.length);
          // The pool sizes its part to the whole file before the first byte comes; its table holds none; then the cut.
          writeFileSync(ctx.part, Buffer.alloc(BODY.length));
          writeFileSync(
            `${ctx.part}.json`,
            JSON.stringify({
              total: BODY.length,
              segments: [{ start: 0, end: BODY.length - 1, got: 0 }],
            }),
          );
          throw cut();
        },
      },
    );
    expect(result.ok).toBe(true);
    expect(asked).toEqual(["huggingface.co", "modelscope.cn"]);
    expect(waits).toEqual([]);
  });
});
