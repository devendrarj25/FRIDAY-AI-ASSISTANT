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
  drawStream: (proc: { stdout?: unknown; stderr?: unknown }) => unknown;
  failLine: (text: string, proc: { stdout?: unknown; stderr: unknown }, env: object) => void;
  fetchList: (
    rows: Array<Record<string, string>>,
    o: { slots: number; stream: unknown },
  ) => Promise<number>;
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

/**
 * Doctor's repair engine pipes a child's stderr (it keeps the tail for the failure cause) and leaves stdout on the
 * console. fetch-file then draws its live rows on stdout, so the board stays green and in place, and still writes every
 * failure cause to stderr, after the board has closed.
 */
describe("the console fetch-file draws on", () => {
  const sink = (isTTY: boolean) => {
    const out: string[] = [];
    return { out, stream: { isTTY, columns: 120, write: (t: string) => void out.push(String(t)) } };
  };

  it("drawStream picks stderr on a console, stdout when only stdout is one, and stderr on two pipes", () => {
    const ttyErr = sink(true).stream;
    const ttyOut = sink(true).stream;
    const pipeErr = sink(false).stream;
    const pipeOut = sink(false).stream;
    expect(fetchFile.drawStream({ stdout: ttyOut, stderr: ttyErr })).toBe(ttyErr);
    expect(fetchFile.drawStream({ stdout: ttyOut, stderr: pipeErr })).toBe(ttyOut);
    expect(fetchFile.drawStream({ stdout: pipeOut, stderr: pipeErr })).toBe(pipeErr);
  });

  it("a failure erases the open row on the stdout console, then writes the plain cause to the piped stderr", () => {
    const out = sink(true);
    const err = sink(false);
    fetchFile.failLine("[FRIDAY] torch: HTTP 503", { stdout: out.stream, stderr: err.stream }, {});
    expect(out.out.join("")).toContain("\r\x1b[K");
    expect(out.out.join("")).not.toContain("HTTP 503");
    expect(err.out).toEqual(["[FRIDAY] torch: HTTP 503\n"]);
  });

  it("two pipes keep the old shape: the failure line on stderr alone", () => {
    const out = sink(false);
    const err = sink(false);
    fetchFile.failLine("[FRIDAY] torch: HTTP 503", { stdout: out.stream, stderr: err.stream }, {});
    expect(out.out).toEqual([]);
    expect(err.out).toEqual(["[FRIDAY] torch: HTTP 503\n"]);
  });

  it("a board on the stdout console draws live rows, no # log rows, and a failed row's cause reaches stderr once, after the board", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-fetch-board-"));
    roots.push(dir);
    const body = Buffer.alloc(300_000, 5);
    const sha = createHash("sha256").update(body).digest("hex");
    serve(body);
    const saved = { ...process.env };
    for (const name of ["HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"])
      delete process.env[name];
    // The board's flag goes to a stamp of this test alone, never the shared one another file may read.
    process.env["FRIDAY_BOARD_ID"] = `fetchboard-${process.pid}`;
    const order: string[] = [];
    const console_ = {
      isTTY: true,
      columns: 120,
      write: (t: string) => void order.push(`out:${String(t)}`),
    };
    const realWrite = process.stderr.write.bind(process.stderr);
    process.stderr.write = ((t: string) => void order.push(`err:${String(t)}`)) as never;
    let code: number;
    try {
      code = await fetchFile.fetchList(
        [
          {
            url: "https://example.invalid/good",
            out: path.join(dir, "good.whl"),
            sha256: sha,
            label: "good.whl",
          },
          {
            url: "https://example.invalid/bad",
            out: path.join(dir, "bad.whl"),
            sha256: "0".repeat(64),
            label: "bad.whl",
          },
        ],
        { slots: 2, stream: console_ },
      );
    } finally {
      process.stderr.write = realWrite;
      process.env = saved;
    }
    expect(code).toBe(1);
    const drawn = order.filter((t) => t.startsWith("out:")).join("");
    expect(drawn).not.toMatch(/\[#+-*\]/);
    expect(drawn).toContain("\x1b[");
    const causes = order.filter((t) => t.startsWith("err:") && t.includes("[FRIDAY] bad.whl:"));
    expect(causes).toHaveLength(1);
    expect(causes[0]).not.toContain("\r");
    const lastDraw = order.map((t) => t.startsWith("out:")).lastIndexOf(true);
    expect(order.indexOf(causes[0]!)).toBeGreaterThan(lastDraw);
    expect(order.some((t) => t.startsWith("err:") && t.includes("good.whl"))).toBe(false);
  });
});

describe("the single live row and the step's ticker", () => {
  const activity = require_("../../electron/activity.cjs") as {
    clearBoardActive: () => void;
    boardIsActive: (maxAgeMs?: number) => boolean;
  };

  it("a row redrawn on a console marks the board flag, so the plain 'still working' lines hold back; a log row does not", () => {
    const was = process.env["FRIDAY_BOARD_ID"];
    process.env["FRIDAY_BOARD_ID"] = `fetchrow-${process.pid}`;
    try {
      activity.clearBoardActive();
      let clock = 1000;
      const log = { isTTY: false, write: () => undefined };
      const logged = fetchFile.makeReporter("torch.whl", log, {}, () => clock);
      logged({ bytesDone: 0, bytesTotal: 40 * MB });
      clock = 2000;
      logged({ bytesDone: 20 * MB, bytesTotal: 40 * MB });
      expect(activity.boardIsActive(1500)).toBe(false);

      const out: string[] = [];
      const tty = { isTTY: true, columns: 120, write: (t: string) => void out.push(String(t)) };
      const live = fetchFile.makeReporter("torch.whl", tty, {}, () => clock);
      live({ bytesDone: 0, bytesTotal: 40 * MB });
      clock = 3000;
      live({ bytesDone: 20 * MB, bytesTotal: 40 * MB });
      expect(out.some((t) => t.startsWith("\r") && t.endsWith("\x1b[K"))).toBe(true);
      expect(activity.boardIsActive(1500)).toBe(true);
    } finally {
      activity.clearBoardActive();
      if (was === undefined) delete process.env["FRIDAY_BOARD_ID"];
      else process.env["FRIDAY_BOARD_ID"] = was;
    }
  });
});
