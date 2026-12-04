/**
 * The download engine's last event says the file was checked: `{ verified: true, seconds, bytes, speed }` after the
 * SHA-256 passed (electron/model-download.cjs), and the download board prints `sha256 ok` from it. A loopback server
 * only: no network.
 */
import { afterEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const download = require_("../../electron/model-download.cjs") as {
  downloadUrl: (url: string, dest: string, options?: Record<string, unknown>) => Promise<number>;
};
const board = require_("../../scripts/download-board.cjs") as {
  DownloadBoard: new (options: Record<string, unknown>) => {
    start: (planned: Array<{ id: string; approxBytes: number }>) => void;
    update: (id: string, event: Record<string, unknown>) => void;
    finish: (id: string, outcome: Record<string, unknown>) => void;
  };
};

const body = Buffer.alloc(96 * 1024);
for (let i = 0; i < body.length; i += 1) body[i] = (i * 31 + (i >> 7)) & 0xff;
const sha = createHash("sha256").update(body).digest("hex");

const servers: Server[] = [];
let dir = "";

async function serve() {
  const server = createServer((req, res) => {
    if (req.method === "HEAD") {
      res.writeHead(200, { "content-length": body.length, "accept-ranges": "bytes" });
      res.end();
      return;
    }
    const range = /bytes=(\d+)-(\d+)?/.exec(String(req.headers.range || ""));
    const start = range ? Number(range[1]) : 0;
    const end = range?.[2] ? Number(range[2]) : body.length - 1;
    res.writeHead(206, {
      "content-length": end - start + 1,
      "content-range": `bytes ${start}-${end}/${body.length}`,
    });
    res.end(body.subarray(start, end + 1));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  servers.push(server);
  return `http://127.0.0.1:${(server.address() as { port: number }).port}/file.bin`;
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
  dir = mkdtempSync(path.join(tmpdir(), "friday-report-"));
  return path.join(dir, "file.bin");
};
const small = { segmentThreshold: 1000, maxSegments: 4, stallMs: 250, headersMs: 400 };

describe("the downloader's final event", () => {
  it("is verified with the size, the time and the speed once the SHA-256 passed", async () => {
    const url = await serve();
    const events: Array<Record<string, unknown>> = [];
    await download.downloadUrl(url, target(), {
      ...small,
      sha256: sha,
      onEvent: (event: Record<string, unknown>) => void events.push(event),
    });
    const last = events.at(-1)!;
    expect(last).toMatchObject({ status: "downloaded", progress: 100, verified: true });
    expect(last["bytes"]).toBe(body.length);
    expect(Number(last["seconds"])).toBeGreaterThanOrEqual(0);
    expect(Number(last["speed"])).toBeGreaterThanOrEqual(0);
    // Only the last event carries the proof.
    expect(events.slice(0, -1).some((event) => event["verified"] === true)).toBe(false);
  });

  it("is not verified when the caller gave no SHA-256 to check", async () => {
    const url = await serve();
    const events: Array<Record<string, unknown>> = [];
    await download.downloadUrl(url, target(), {
      ...small,
      onEvent: (event: Record<string, unknown>) => void events.push(event),
    });
    expect(events.at(-1)).toMatchObject({ status: "downloaded", verified: false });
  });

  it("makes the download board print sha256 ok, with the size and the time the downloader measured", async () => {
    const url = await serve();
    const lines: string[] = [];
    const ui = new board.DownloadBoard({
      tty: false,
      log: (line: string) => void lines.push(line),
    });
    ui.start([{ id: "pack", approxBytes: body.length }]);
    await download.downloadUrl(url, target(), {
      ...small,
      sha256: sha,
      onEvent: (event: Record<string, unknown>) => ui.update("pack", event),
    });
    ui.finish("pack", { ok: true });
    expect(lines.join("\n")).toMatch(/pack\s+\[#+\] DONE {2}98\.3 KB in (<1s|\d+s)\b.*sha256 ok/);
  });
});
