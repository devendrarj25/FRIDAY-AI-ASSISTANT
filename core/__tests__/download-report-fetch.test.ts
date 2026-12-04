/**
 * scripts/fetch-file.cjs closes its row like every other download: size, elapsed time, average speed and `sha256 ok`
 * only when the SHA-256 was really checked (`--sha256`). A fake `https.get` serves the bytes: no network.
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
  makeReporter: (
    label: string,
    stream: unknown,
    env: Record<string, string>,
    now: () => number,
  ) => (
    p: { bytesDone: number; bytesTotal: number },
    state?: string,
    extra?: { sha?: boolean },
  ) => void;
  reportDownloadDone: (row: Record<string, unknown>, o: { stream: unknown; env: object }) => void;
  main: (argv: string[]) => Promise<number>;
};

const MB = 1e6;
const strip = (text: string) => text.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
const realGet = https.get;
const roots: string[] = [];
afterEach(() => {
  https.get = realGet;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function serve(body: Buffer) {
  https.get = (...args: unknown[]) => {
    const callback = args[2] as (res: unknown) => void;
    const req = new EventEmitter() as EventEmitter & { destroy: () => void };
    req.destroy = () => undefined;
    setImmediate(() => {
      const res = new PassThrough() as PassThrough & {
        statusCode: number;
        headers: Record<string, string>;
        setTimeout: () => void;
      };
      res.statusCode = 200;
      res.headers = { "content-length": String(body.length) };
      res.setTimeout = () => undefined;
      callback(res);
      res.end(body);
    });
    return req;
  };
}

describe("the closing row of fetch-file", () => {
  it("prints size, elapsed time, speed and sha256 ok on a log, and never a bar of old tenths after it", () => {
    const lines: string[] = [];
    let clock = 0;
    const log = { isTTY: false, write: (text: string) => void lines.push(text) };
    const draw = fetchFile.makeReporter("node.msi", log, {}, () => clock);
    draw({ bytesDone: 0, bytesTotal: 40 * MB });
    clock = 8000;
    draw({ bytesDone: 40 * MB, bytesTotal: 40 * MB }, "done", { sha: true });
    expect(lines.at(-1)).toBe("node.msi [############] DONE  40.0 MB in 8s  5.0 MB/s  sha256 ok\n");
  });

  it("paints the closing row green on a colour console, replacing the live row, with the same words", () => {
    const out: string[] = [];
    let clock = 0;
    const tty = { isTTY: true, write: (text: string) => void out.push(text) };
    const draw = fetchFile.makeReporter("node.msi", tty, { FORCE_COLOR: "1" }, () => clock);
    draw({ bytesDone: 0, bytesTotal: 10 * MB });
    clock = 2000;
    draw({ bytesDone: 10 * MB, bytesTotal: 10 * MB }, "done");
    const last = out.slice(out.indexOf("\r\x1b[K"));
    expect(last.join("")).toContain("\x1b[32m" + "▬".repeat(12));
    expect(last.join("")).toContain("\x1b[32mDONE\x1b[0m");
    expect(strip(last.join(""))).toContain("DONE  10.0 MB in 2s  5.0 MB/s");
    expect(strip(last.join(""))).not.toContain("sha256");
  });

  it("reportDownloadDone is the helper other scripts call, and NO_COLOR keeps it plain", () => {
    const out: string[] = [];
    const tty = { isTTY: true, write: (text: string) => void out.push(text) };
    fetchFile.reportDownloadDone(
      { id: "ollama-update", bytesTotal: 1.73 * 1024 ** 3, seconds: 232, sha: true },
      { stream: tty, env: { NO_COLOR: "1" } },
    );
    expect(out.join("")).toBe(
      "ollama-update    [############] DONE  1.9 GB in 3m52s  8.0 MB/s  sha256 ok\n",
    );
  });
});

describe("--sha256", () => {
  const run = async (body: Buffer, argv: string[]) => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-fetch-sha-"));
    roots.push(dir);
    const out = path.join(dir, "file.bin");
    serve(body);
    const saved = { ...process.env };
    for (const name of ["HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"])
      delete process.env[name];
    const written: string[] = [];
    const realWrite = process.stderr.write.bind(process.stderr);
    process.stderr.write = ((text: string) => void written.push(String(text))) as never;
    try {
      const code = await fetchFile.main([
        "--url",
        "https://example.invalid/f",
        "--out",
        out,
        ...argv,
      ]);
      return { code, out, text: written.join("") };
    } finally {
      process.stderr.write = realWrite;
      process.env = saved;
    }
  };

  it("checks the finished file and says sha256 ok", async () => {
    const body = Buffer.alloc(300_000, 7);
    const sha = createHash("sha256").update(body).digest("hex");
    const result = await run(body, ["--label", "tool.zip", "--sha256", sha]);
    expect(result.code).toBe(0);
    expect(readFileSync(result.out).equals(body)).toBe(true);
    expect(strip(result.text)).toContain("sha256 ok");
  });

  it("removes the file and fails on a digest that does not match", async () => {
    const result = await run(Buffer.alloc(1000, 1), ["--sha256", "0".repeat(64)]);
    expect(result.code).toBe(1);
    expect(existsSync(result.out)).toBe(false);
    expect(result.text).toContain("SHA-256 does not match");
    expect(result.text).not.toContain("sha256 ok");
  });

  it("without --sha256 it never claims one", async () => {
    const result = await run(Buffer.alloc(1000, 1), []);
    expect(result.code).toBe(0);
    expect(result.text).not.toContain("sha256");
  });

  it("refuses a digest that is not 64 hex characters", async () => {
    const result = await run(Buffer.alloc(10, 1), ["--sha256", "abc"]);
    expect(result.code).toBe(2);
  });
});
