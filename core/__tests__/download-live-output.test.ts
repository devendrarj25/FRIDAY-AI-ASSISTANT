/**
 * The live download output tells the truth once: a row never reads 100% before it is DONE, no line is printed twice for
 * one state, the speed is smoothed, a plan names no `0 B`, the spinner is not redrawn into a log, several files run at
 * once, and the segmented engine writes in large pieces. A fake console and a fake clock: no network, no real time.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const board = require_("../../scripts/download-board.cjs");
const live = require_("../../scripts/live-console.cjs");
const fetchFile = require_("../../scripts/fetch-file.cjs");
const seg = require_("../../electron/segmented-download.cjs");

const MB = 1_000_000;
const plain = (text: string) => text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");

function logBoard(approx = 200 * MB) {
  let at = 1_000;
  const lines: string[] = [];
  const b = new board.DownloadBoard({
    tty: false,
    now: () => at,
    log: (line: string) => void lines.push(line),
  });
  b.start([{ id: "model", approxBytes: approx }]);
  return { b, lines, advance: (ms: number) => void (at += ms) };
}

describe("a fresh download is not called a resumed one", () => {
  const closing = (kept: number | null, first: number) => {
    const lines: string[] = [];
    let clock = 0;
    const log = { isTTY: false, write: (text: string) => void lines.push(text) };
    const draw = fetchFile.makeReporter("big.bin", log, {}, () => clock, kept);
    draw({ bytesDone: first, bytesTotal: 40 * MB });
    clock = 8000;
    draw({ bytesDone: 40 * MB, bytesTotal: 40 * MB }, "done");
    return lines.at(-1) as string;
  };

  it("a part of 0 bytes at the start says no 'new' even when the first report already holds 1 MB", () => {
    expect(closing(0, MB)).toBe("big.bin  [############] DONE  40.0 MB in 8s  5.0 MB/s\n");
  });

  it("a part of 10 MB at the start says how much was fetched now, and a caller that cannot tell keeps the first report", () => {
    expect(closing(10 * MB, 10 * MB)).toContain("40.0 MB (30.0 MB new)");
    expect(closing(null, 10 * MB)).toContain("40.0 MB (30.0 MB new)");
  });
});

describe("the board in a log", () => {
  it("names no size when none is known: no `0 B` in the plan", () => {
    const { lines } = logBoard(0);
    expect(lines[0]).toContain("download plan (1): model");
    expect(lines[0]).not.toMatch(/0 B/);
  });

  it("never prints a running row at 100%, and the DONE row is the only closing row of a file", () => {
    const { b, lines } = logBoard();
    b.update("model", { progress: 50, bytesDone: 100 * MB, bytesTotal: 200 * MB, speedMbps: 4 });
    b.update("model", { progress: 100, bytesDone: 200 * MB, bytesTotal: 200 * MB, speedMbps: 4 });
    b.finish("model", { ok: true, bytes: 200 * MB, seconds: 50, speed: 4, sha: true });
    b.stop();
    expect(lines.filter((l) => /model\s+\[[^\]]*\]\s+100%/.test(l))).toEqual([]);
    expect(lines.filter((l) => /model\s+\[#+\] DONE/.test(l))).toHaveLength(1);
  });

  it("prints the ALL line once per state, not again at stop()", () => {
    const { b, lines } = logBoard();
    b.update("model", { progress: 10, bytesDone: 20 * MB, bytesTotal: 200 * MB, speedMbps: 4 });
    b.finish("model", { ok: true, bytes: 200 * MB, seconds: 50, speed: 4 });
    b.stop();
    b.stop();
    const all = lines.filter((l) => l.startsWith("ALL"));
    expect(all).toHaveLength(1);
    expect(all[0]).toMatch(/100%\s+1\/1 ready/);
    expect(new Set(lines).size).toBe(lines.length);
  });

  it("says 100% on the overall line only when every file is ready; a failed file keeps it at 99%", () => {
    const lines: string[] = [];
    const b = new board.DownloadBoard({
      tty: false,
      now: () => 1_000,
      log: (l: string) => void lines.push(l),
    });
    b.start([
      { id: "a", approxBytes: 10 * MB },
      { id: "b", approxBytes: 10 * MB },
    ]);
    b.finish("a", { ok: true, bytes: 10 * MB, seconds: 2, speed: 5 });
    b.finish("b", { ok: false, note: "no source answered" });
    b.stop();
    const all = lines.filter((l) => l.startsWith("ALL"));
    expect(all.at(-1)).toMatch(/\s99%\s+1\/2 ready, 1 failed/);
    expect(all.some((l) => /100%/.test(l))).toBe(false);
  });

  it("the same heartbeat text is not printed twice", () => {
    const { b, lines, advance } = logBoard();
    // 30% is the first quarter step; the same reading a heartbeat later is not a new line.
    const event = { progress: 30, bytesDone: 60 * MB, bytesTotal: 200 * MB, speedMbps: 4 };
    b.update("model", event);
    advance(16_000);
    b.update("model", event);
    expect(lines.filter((l) => l.startsWith("model"))).toHaveLength(1);
  });

  it("renders a small closing row with its size and time but no speed", () => {
    const row = board.renderRow({
      id: "script",
      state: "done",
      bytesTotal: 600_000,
      seconds: 6,
      speed: 0.1,
      sha: true,
    });
    expect(row).toMatch(/600\.0 KB in 6s/);
    expect(row).not.toMatch(/MB\/s|KB\/s/);
  });
});

describe("the speed and the time left", () => {
  it("smooths one reading in three and reads a stop as 0", () => {
    expect(board.smoothSpeed(0, 10)).toBe(10);
    expect(board.smoothSpeed(10, 20)).toBeCloseTo(13, 5);
    expect(board.smoothSpeed(10, 0)).toBe(0);
  });

  it("the row speed follows the smoothed value and the time left follows that speed", () => {
    const { b, lines } = logBoard();
    b.update("model", { progress: 10, bytesDone: 20 * MB, bytesTotal: 200 * MB, speedMbps: 10 });
    b.update("model", { progress: 30, bytesDone: 60 * MB, bytesTotal: 200 * MB, speedMbps: 20 });
    const row = b.rows.get("model");
    expect(row.speed).toBeCloseTo(13, 5);
    expect(row.eta).toBeCloseTo((140 * MB) / (13 * 1e6), 3);
    expect(lines.at(-1)).toContain("13.0 MB/s");
  });
});

describe("a console board", () => {
  function tty() {
    let at = 1_000;
    const out: string[] = [];
    const stream = { isTTY: true, columns: 100, rows: 40, write: (t: string) => void out.push(t) };
    const b = new board.DownloadBoard({
      stream,
      tty: true,
      color: false,
      intervalMs: 50,
      now: () => at,
      env: { FRIDAY_COLUMNS: "100" },
    });
    return { b, out, advance: (ms: number) => void (at += ms) };
  }

  it("writes nothing when the frame is the same as the one on screen", () => {
    const { b, out, advance } = tty();
    b.start([{ id: "model", approxBytes: 100 * MB }]);
    b.stop = b.stop.bind(b);
    const before = out.length;
    advance(100);
    b.draw();
    advance(100);
    b.draw();
    // Two timer ticks with nothing new between them write nothing.
    expect(out.length - before).toBe(0);
    clearInterval(b.timer);
  });

  it("a running row stays under 100% on a console too", () => {
    const { b, out, advance } = tty();
    b.start([{ id: "model", approxBytes: 100 * MB }]);
    b.update("model", { progress: 100, bytesDone: 100 * MB, bytesTotal: 100 * MB, speedMbps: 3 });
    advance(500);
    b.draw();
    const text = plain(out.join(""));
    expect(text).not.toMatch(/model\s+\[[^\]]*\]\s+100%/);
    clearInterval(b.timer);
  });
});

describe("the spinner line", () => {
  it("is never redrawn into a pipe: the label once, plain lines after", () => {
    const out: string[] = [];
    let at = 0;
    const stream = { write: (t: string) => void out.push(t) };
    const line = new live.LiveLine({ stream, env: {}, now: () => at });
    line.start("npm ci");
    line.setDetail("42 MB so far");
    line.draw();
    at += 20_000;
    line.draw();
    line.draw();
    line.stop("");
    const text = out.join("");
    expect(text).not.toMatch(/\r|\x1b\[/);
    expect(text.split("\n").filter(Boolean)).toEqual(["npm ci", "npm ci · 42 MB so far"]);
  });

  it("does not write a frame that is the same as the one on a console", () => {
    const out: string[] = [];
    const stream = { isTTY: true, columns: 100, write: (t: string) => void out.push(t) };
    const line = new live.LiveLine({ stream, env: { FRIDAY_ASCII: "1" }, frames: ["-"] });
    line.start("x");
    line.setDetail("5s");
    const first = out.length;
    // The label shimmer moves with the tick, so a one-letter label with one frame repeats exactly.
    line.draw();
    line.draw();
    expect(out.length - first).toBeLessThanOrEqual(2);
    line.stop("");
  });
});

describe("several files at once", () => {
  it("downloadSlots follows the PC, and FRIDAY_DOWNLOAD_FILES sets it", () => {
    expect(fetchFile.downloadSlots({}, { cpus: 16, memGb: 15.8 })).toBe(3);
    expect(fetchFile.downloadSlots({}, { cpus: 4, memGb: 8 })).toBe(2);
    expect(fetchFile.downloadSlots({}, { cpus: 2, memGb: 4 })).toBe(1);
    expect(fetchFile.downloadSlots({ FRIDAY_DOWNLOAD_FILES: "5" }, { cpus: 2, memGb: 4 })).toBe(5);
    expect(fetchFile.downloadSlots({ FRIDAY_DOWNLOAD_FILES: "99" }, { cpus: 2, memGb: 4 })).toBe(6);
  });

  const rows = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      url: `https://x/${i}`,
      out: `/tmp/f${i}`,
      label: `f${i}`,
    }));
  const quiet = { isTTY: false, write: () => true };

  it("runs up to `slots` files side by side and answers 0 when all are fine", async () => {
    let active = 0;
    let peak = 0;
    const run = async (row: { label: string }, { board: b }: { board?: any } = {}) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 5));
      b?.finish(row.label, { ok: true, bytes: 5 * MB, seconds: 1 });
      active -= 1;
      return 0;
    };
    expect(await fetchFile.fetchList(rows(7), { slots: 3, stream: quiet, run })).toBe(0);
    expect(peak).toBe(3);
  });

  it("one file at a time keeps the old single-row path", async () => {
    let peak = 0;
    let active = 0;
    const run = async () => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 2));
      active -= 1;
      return 0;
    };
    expect(await fetchFile.fetchList(rows(3), { slots: 1, stream: quiet, run })).toBe(0);
    expect(peak).toBe(1);
  });

  it("a failed file starts no new file and the answer is 1", async () => {
    const started: string[] = [];
    const run = async (row: { label: string }) => {
      started.push(row.label);
      await new Promise((r) => setTimeout(r, 2));
      return row.label === "f1" ? 1 : 0;
    };
    expect(await fetchFile.fetchList(rows(9), { slots: 2, stream: quiet, run })).toBe(1);
    expect(started.length).toBeLessThan(9);
  });
});

describe("segmented writes", () => {
  let dir = "";
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-live-"));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("gathers 16 KB network chunks into large writes and still joins the exact file", async () => {
    const body = Buffer.alloc(20 * 1048576);
    for (let i = 0; i < body.length; i += 1) body[i] = (i * 13 + 5) % 253;
    const fetchImpl = async (_url: string, init: any = {}) => {
      const range = new Headers(init.headers).get("range") || "";
      const hit = /^bytes=(\d+)-(\d*)$/.exec(range)!;
      const start = Number(hit[1]);
      const end = hit[2] ? Math.min(Number(hit[2]), body.length - 1) : body.length - 1;
      const slice = body.subarray(start, end + 1);
      const stream = new ReadableStream({
        start(controller) {
          for (let at = 0; at < slice.length; at += 16384)
            controller.enqueue(
              new Uint8Array(slice.subarray(at, Math.min(slice.length, at + 16384))),
            );
          controller.close();
        },
      });
      return new Response(stream, {
        status: 206,
        headers: { "content-range": `bytes ${start}-${end}/${body.length}` },
      });
    };
    const fsp = fs.promises;
    const realOpen = fsp.open;
    let writes = 0;
    (fsp as any).open = async (...args: any[]) => {
      const handle = await (realOpen as any).apply(fsp, args);
      const write = handle.write.bind(handle);
      handle.write = (...a: any[]) => {
        writes += 1;
        return write(...a);
      };
      return handle;
    };
    const dest = path.join(dir, "big.bin");
    const events: any[] = [];
    try {
      const got = await seg.downloadSegmented({
        url: "https://example.org/big.bin",
        dest,
        fetchImpl,
        pace: async () => {},
        freeSpace: async () => null,
        sleep: async () => {},
        minPieceBytes: 1048576,
        onProgress: (p: any) => events.push(p),
      });
      expect(got.ok).toBe(true);
    } finally {
      (fsp as any).open = realOpen;
    }
    expect(fs.readFileSync(dest).equals(body)).toBe(true);
    // 20 MB in 16 KB chunks is 1,280 reads; written in pieces of about 1 MB it is a few dozen writes.
    expect(writes).toBeLessThan(120);
    expect(events.at(-1).received).toBe(body.length);
  });
});
