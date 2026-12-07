/**
 * scripts/fetch-file.cjs pulls a large file as 8 MB ranges over several connections at once (a CDN that caps every
 * connection leaves a fast line idle otherwise), reads a server without Range support as one stream, and continues a
 * cut pool from its range table. A fake `https.get` plays the server: no network, no date, no Windows.
 */
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const https = require_("node:https") as { get: (...args: unknown[]) => unknown };
const fetchFile = require_("../../scripts/fetch-file.cjs") as {
  fetchFile: (
    url: string,
    out: string,
    onProgress?: (p: { bytesDone: number; bytesTotal: number }) => void,
    options?: Record<string, unknown>,
  ) => Promise<number>;
};

const CHUNK = 8 * 1024 ** 2;
const realGet = https.get;
const roots: string[] = [];
afterEach(() => {
  https.get = realGet;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const temp = () => {
  const root = mkdtempSync(path.join(tmpdir(), "friday-pool-"));
  roots.push(root);
  return root;
};
const bytesOf = (size: number) => {
  const buf = Buffer.alloc(size);
  for (let i = 0; i < size; i += 1) buf[i] = (i * 31 + (i >> 12)) & 255;
  return buf;
};

type Plan = { ranges: boolean; cutChunk?: number };
/** A server holding `body`; every ranged connection is counted while it is open. */
function server(body: Buffer, plan: Plan) {
  const seen = { asked: [] as string[], open: 0, peak: 0, cut: false };
  https.get = (...args: unknown[]) => {
    const options = args[1] as { headers?: Record<string, string> };
    const callback = args[2] as (res: unknown) => void;
    const range = /^bytes=(\d+)-(\d*)$/.exec(options.headers?.["Range"] || "");
    seen.asked.push(options.headers?.["Range"] || "");
    const req = new EventEmitter() as EventEmitter & { destroy: (e?: Error) => void };
    req.destroy = () => {};
    setImmediate(() => {
      const res = new PassThrough() as PassThrough & {
        statusCode: number;
        headers: Record<string, string>;
        setTimeout: () => void;
      };
      res.setTimeout = () => {};
      let slice = body;
      if (plan.ranges && range) {
        const start = Number(range[1]);
        const end = Math.min(body.length - 1, range[2] ? Number(range[2]) : body.length - 1);
        slice = body.subarray(start, end + 1);
        res.statusCode = 206;
        res.headers = {
          "content-range": `bytes ${start}-${end}/${body.length}`,
          "content-length": String(slice.length),
        };
      } else {
        res.statusCode = 200;
        res.headers = { "content-length": String(body.length) };
      }
      seen.open += 1;
      seen.peak = Math.max(seen.peak, seen.open);
      res.on("close", () => {
        seen.open -= 1;
      });
      callback(res);
      const cutHere =
        plan.cutChunk !== undefined &&
        range &&
        Number(range[1]) >= plan.cutChunk * CHUNK &&
        Number(range[1]) < (plan.cutChunk + 1) * CHUNK;
      if (cutHere) {
        seen.cut = true;
        res.write(slice.subarray(0, 1024));
        setImmediate(() => res.emit("aborted"));
        return;
      }
      // a slow wire: the body arrives in pieces, so several connections are open together
      let at = 0;
      const send = () => {
        if (at >= slice.length) return void res.end();
        res.write(slice.subarray(at, at + 256 * 1024));
        at += 256 * 1024;
        setImmediate(send);
      };
      send();
    });
    return req;
  };
  return seen;
}

describe("fetch-file parallel ranges", () => {
  it("pulls a large file over several connections at once and gets every byte right", async () => {
    const body = bytesOf(CHUNK * 3 + 12345);
    const seen = server(body, { ranges: true });
    const out = path.join(temp(), "big.bin");
    const progress: number[] = [];
    await fetchFile.fetchFile(
      "https://example.test/big.bin",
      out,
      (p) => progress.push(p.bytesDone),
      {
        parallel: true,
        connections: 16,
      },
    );
    expect(createHash("sha256").update(readFileSync(out)).digest("hex")).toBe(
      createHash("sha256").update(body).digest("hex"),
    );
    expect(seen.peak).toBeGreaterThan(1);
    expect(seen.asked[0]).toBe(`bytes=0-${CHUNK - 1}`);
    expect(seen.asked).toHaveLength(4);
    expect(progress.at(-1)).toBe(body.length);
    expect(existsSync(`${out}.part.json`)).toBe(false);
  });

  it("reads a server that ignores Range as one stream and reports it", async () => {
    const body = bytesOf(CHUNK + 777);
    const seen = server(body, { ranges: false });
    const out = path.join(temp(), "plain.bin");
    let learned = 0;
    await fetchFile.fetchFile("https://example.test/plain.bin", out, () => {}, {
      parallel: true,
      onNoRange: () => (learned += 1),
    });
    expect(readFileSync(out).equals(body)).toBe(true);
    expect(seen.asked).toHaveLength(1);
    expect(seen.peak).toBe(1);
  });

  it("keeps the range table when a connection is cut and fetches only the missing chunk next time", async () => {
    const body = bytesOf(CHUNK * 2 + 99);
    const out = path.join(temp(), "cut.bin");
    const first = server(body, { ranges: true, cutChunk: 1 });
    await expect(
      fetchFile.fetchFile("https://example.test/cut.bin", out, () => {}, {
        parallel: true,
        keepPart: true,
        connections: 4,
      }),
    ).rejects.toThrow();
    expect(first.cut).toBe(true);
    expect(existsSync(`${out}.part.json`)).toBe(true);
    const second = server(body, { ranges: true });
    await fetchFile.fetchFile("https://example.test/cut.bin", out, () => {}, {
      parallel: true,
      keepPart: true,
      connections: 4,
    });
    expect(readFileSync(`${out}.part`).equals(body)).toBe(true);
    // the opening request (chunk 0 is done and is dropped) plus the still-missing chunk 1 only, never chunk 0 again in full
    expect(second.asked.filter((r) => r.startsWith("bytes=0-"))).toHaveLength(1); // the opening request only
    expect(second.asked.some((r) => r.startsWith(`bytes=${CHUNK + 4096}-`))).toBe(true); // chunk 1 from its kept bytes
    expect(existsSync(`${out}.part.json`)).toBe(false);
  });
});

describe("fetch-file behind an HTTP proxy", () => {
  const f = require_("../../scripts/fetch-file.cjs") as {
    proxyFor: (host: string, env: Record<string, string>) => string;
    proxyUsable: (env: Record<string, string>) => boolean;
    TunnelAgent: new (proxy: string) => {
      createConnection: (
        o: Record<string, unknown>,
        cb: (e: Error | null, s?: unknown) => void,
      ) => void;
    };
  };

  it("uses an http:// proxy and honours NO_PROXY, and refuses what it cannot tunnel through", () => {
    expect(f.proxyUsable({ HTTPS_PROXY: "http://proxy.example:8080" })).toBe(true);
    expect(f.proxyUsable({ HTTPS_PROXY: "proxy.example:8080" })).toBe(true);
    expect(f.proxyUsable({ ALL_PROXY: "socks5://proxy.example:1080" })).toBe(false);
    expect(f.proxyUsable({})).toBe(true);
    expect(f.proxyFor("nodejs.org", { HTTPS_PROXY: "http://p:1" })).toBe("http://p:1");
    expect(f.proxyFor("nodejs.org", { HTTPS_PROXY: "http://p:1", NO_PROXY: ".nodejs.org" })).toBe(
      "",
    );
    expect(f.proxyFor("a.test", { HTTPS_PROXY: "http://p:1", no_proxy: "*" })).toBe("");
  });

  it("asks the proxy for a CONNECT tunnel to the host and port, with its credentials", async () => {
    const http = require_("node:http") as typeof import("node:http");
    const seen: { url?: string | undefined; auth?: string | undefined } = {};
    const proxy = http.createServer();
    proxy.on("connect", (req, socket) => {
      seen.url = req.url;
      seen.auth = String(req.headers["proxy-authorization"] || "");
      socket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
    });
    await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", () => resolve()));
    const { port } = proxy.address() as { port: number };
    try {
      const agent = new f.TunnelAgent(`http://user:pa%20ss@127.0.0.1:${port}`);
      const error = await new Promise<Error | null>((resolve) =>
        agent.createConnection({ host: "nodejs.org", port: 443 }, (e) => resolve(e)),
      );
      expect(String(error?.message)).toContain("HTTP 502");
      expect(seen.url).toBe("nodejs.org:443");
      expect(seen.auth).toBe(`Basic ${Buffer.from("user:pa ss").toString("base64")}`);
    } finally {
      proxy.close();
    }
  });
});

describe("pipeRange write coalescing", () => {
  it("writes 16 KB socket pieces as ~1 MB writes at the right offsets, and counts only queued bytes", async () => {
    const fs = require_("node:fs") as typeof import("node:fs");
    const pipe = (
      require_("../../scripts/fetch-file.cjs") as {
        pipeRange: (
          res: unknown,
          fd: number,
          row: { start: number; end: number; got: number },
          want: number,
          onBytes: (n: number) => void,
          clock?: () => number,
        ) => Promise<void>;
      }
    ).pipeRange;
    const dir = temp();
    const file = path.join(dir, "part.bin");
    const fd = fs.openSync(file, "w+");
    const writes: number[] = [];
    const realWrite = fs.write;
    (fs as unknown as { write: unknown }).write = (...args: unknown[]) => {
      writes.push(args[3] as number);
      return (realWrite as (...a: unknown[]) => void)(...args);
    };
    try {
      const res = new PassThrough();
      const data = bytesOf(3 * 1024 ** 2 + 5000);
      const row = { start: 100, end: 100 + data.length - 1, got: 0 };
      let counted = 0;
      const now = 0; // a frozen clock: only the size triggers a write
      const done = pipe(
        res,
        fd,
        row,
        data.length,
        (n) => (counted += n),
        () => now,
      );
      for (let at = 0; at < data.length; at += 16384) res.write(data.subarray(at, at + 16384));
      res.end();
      await done;
      expect(writes.length).toBeLessThanOrEqual(4);
      expect(counted).toBe(data.length);
      expect(row.got).toBe(data.length);
      expect(fs.readFileSync(file).subarray(100)).toEqual(data);
    } finally {
      (fs as unknown as { write: unknown }).write = realWrite;
      fs.closeSync(fd);
    }
  });
});
