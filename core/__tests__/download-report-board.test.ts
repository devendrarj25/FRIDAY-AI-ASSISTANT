/**
 * The one finished-download line of setup, Doctor and the build (scripts/download-board.cjs): a downloaded and checked
 * file shows its size, elapsed time, average speed and `sha256 ok`; a file that was already on disk shows no speed and no
 * `in 0s`; a file this PC does not need draws nothing (no row, no word, no reason: that is plan data) and a failed file
 * wraps its reason. Pure functions and fake streams only.
 */
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const board = require_("../../scripts/download-board.cjs") as {
  DownloadBoard: new (options: Record<string, unknown>) => {
    start: (planned: Array<{ id: string; approxBytes: number }>) => void;
    update: (id: string, event: Record<string, unknown>) => void;
    finish: (id: string, outcome: Record<string, unknown>) => void;
    total: () => Record<string, number>;
    stop: () => void;
    draw: (force?: boolean) => void;
  };
  renderRow: (row: Record<string, unknown>, idWidth?: number, width?: number) => string;
  renderOverall: (total: Record<string, number>) => string;
  reportDownloadDone: (
    row: Record<string, unknown>,
    options: { stream: Record<string, unknown>; env?: Record<string, string> },
  ) => void;
  paint: (line: string, state?: string) => string;
};

const MB = 1000 ** 2;
const strip = (text: string) => text.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
const clockAt = (() => {
  let t = 0;
  const fn = () => t;
  fn.set = (v: number) => (t = v);
  return fn;
})();

describe("a finished download row", () => {
  it("shows size, elapsed time, average speed and sha256 ok for a downloaded and verified file", () => {
    const line = board.renderRow({
      id: "stt-small",
      state: "done",
      bytesTotal: 300 * MB,
      seconds: 40,
      sha: true,
    });
    expect(line).toContain("[########################] DONE  300.0 MB in 40s  7.5 MB/s  sha256 ok");
    expect(line.split("\n")).toHaveLength(1);
  });

  it("uses an explicit speed when the downloader measured one, and leaves sha256 off when nothing was checked", () => {
    const line = board.renderRow({
      id: "x",
      state: "done",
      bytesTotal: 1.62e9,
      seconds: 206,
      speed: 8.1,
    });
    expect(line).toContain("1.6 GB in 3m26s  8.1 MB/s");
    expect(line).not.toContain("sha256");
  });

  it("a file that was already on disk shows ready and its size, never a speed or `in 0s`", () => {
    const line = board.renderRow({
      id: "wake-embed",
      state: "done",
      present: true,
      bytesTotal: 17.5 * MB,
      seconds: 0,
      speed: 1.2,
      sha: true,
    });
    expect(line).toContain("KEPT  17.5 MB  already on disk");
    expect(line).not.toMatch(/MB\/s|in 0s|sha256/);
  });

  it("shows `<1s` and no speed for a download that took less than a second", () => {
    const line = board.renderRow({ id: "x", state: "done", bytesTotal: 5 * MB, seconds: 0.4 });
    expect(line).toContain("5.0 MB in <1s");
  });

  it("keeps the older words: a note alone, a note with a time, a caller's own speed text once", () => {
    expect(board.renderRow({ id: "x", state: "done", note: "ready", seconds: 75 })).toContain(
      "DONE  ready  in 1m15s",
    );
    const worded = board.renderRow({
      id: "x",
      state: "done",
      note: "8.0 MB/s average",
      bytesTotal: 100 * MB,
      seconds: 12,
    });
    expect(worded.match(/MB\/s/g)).toHaveLength(1);
  });

  it("a group row says how many files it holds, live and finished", () => {
    const live = board.renderRow({
      id: "python wheels",
      state: "running",
      percent: 50,
      items: "37/74",
      bytesDone: 212 * MB,
      bytesTotal: 388 * MB,
      speed: 5.2,
      eta: 62,
    });
    expect(live).toContain(" 50%  37/74  212.0 MB/388.0 MB  5.2 MB/s  1m02s left");
    const done = board.renderRow({
      id: "python wheels",
      state: "done",
      items: "74 wheels",
      bytesTotal: 388 * MB,
      seconds: 72,
      sha: true,
    });
    expect(done).toContain("DONE  74 wheels  388.0 MB in 1m12s  5.4 MB/s  sha256 ok");
  });

  it("a skipped row draws nothing at all: no word, no bar, no percent, no reason", () => {
    const reason =
      "needs a verified GPU (cuBLAS 12, cuDNN 9) and 16 GB of RAM, which this PC does not have right now";
    expect(board.renderRow({ id: "stt-medium", state: "skipped", note: reason }, 16, 80)).toBe("");
  });

  it("a failed row wraps its reason on the lines under the word and cuts none of it", () => {
    const reason =
      "needs a verified GPU (cuBLAS 12, cuDNN 9) and 16 GB of RAM, which this PC does not have right now";
    const text = board.renderRow({ id: "stt-medium", state: "failed", note: reason }, 16, 60);
    const lines = text.split("\n");
    expect(lines.length).toBeGreaterThan(1);
    for (const line of lines) expect(line.length).toBeLessThanOrEqual(59);
    expect(lines.join(" ").replace(/\s+/g, " ")).toContain("FAILED");
    expect(
      lines
        .join(" ")
        .replace(/^.*?FAILED\s+/, "")
        .replace(/\s+/g, " "),
    ).toBe(reason);
  });

  it("a failed row stays red and says why", () => {
    const failed = board.renderRow({ id: "x", state: "failed", note: "offline" });
    expect(failed).toContain("FAILED  offline");
    expect(board.paint(failed, "failed")).toContain("\x1b[31m");
  });

  it("paints sha256 ok green, and the plain words stay the same", () => {
    const done = board.renderRow({
      id: "x",
      state: "done",
      bytesTotal: 10 * MB,
      seconds: 2,
      sha: true,
    });
    const painted = board.paint(done, "done");
    expect(painted).toContain("\x1b[32msha256 ok");
    expect(strip(painted)).toBe(done.replace(/\[#+\]/, "▬".repeat(24)));
    // nothing a PC does not get is ever painted
    expect(
      board.paint(board.renderRow({ id: "y", state: "skipped", note: "no" }), "skipped"),
    ).not.toMatch(/SKIPPED/);
  });
});

describe("the board and its finish()", () => {
  const plainBoard = (lines: string[]) =>
    new board.DownloadBoard({
      tty: false,
      now: clockAt,
      log: (line: string) => void lines.push(line),
    });

  it("prints the finished line with size, elapsed, speed and sha, and the overall line keeps `N/N ready  size`", () => {
    const lines: string[] = [];
    clockAt.set(0);
    const ui = plainBoard(lines);
    ui.start([{ id: "a", approxBytes: 100 * MB }]);
    clockAt.set(1000);
    ui.update("a", { progress: 10, bytesDone: 10 * MB, bytesTotal: 100 * MB, speedMbps: 10 });
    clockAt.set(11_000);
    ui.finish("a", { ok: true, bytes: 100 * MB, sha: true });
    ui.stop();
    const text = lines.join("\n");
    expect(text).toContain("DONE  100.0 MB in 10s  10.0 MB/s  sha256 ok");
    expect(text).toMatch(/ALL\s+\[#+\] 100% {2}1\/1 ready {2}100\.0 MB {2}elapsed 11s/);
    expect(text).not.toContain("100.0 MB/100.0 MB");
  });

  it("the downloader's final verified event is what makes finish() print sha256 ok", () => {
    const lines: string[] = [];
    clockAt.set(0);
    const ui = plainBoard(lines);
    ui.start([{ id: "a", approxBytes: 50 * MB }]);
    ui.update("a", { progress: 50, bytesDone: 25 * MB, bytesTotal: 50 * MB, speedMbps: 5 });
    ui.update("a", { verified: true, seconds: 20, bytes: 50 * MB, speed: 2.5 });
    ui.finish("a", { ok: true });
    expect(lines.join("\n")).toContain("50.0 MB in 20s  2.5 MB/s  sha256 ok");
  });

  it("without a verified event or a sha flag the row never claims sha256 ok", () => {
    const lines: string[] = [];
    clockAt.set(0);
    const ui = plainBoard(lines);
    ui.start([{ id: "a", approxBytes: 50 * MB }]);
    ui.update("a", { progress: 50, bytesDone: 25 * MB, bytesTotal: 50 * MB, speedMbps: 5 });
    clockAt.set(10_000);
    ui.finish("a", { ok: true, bytes: 50 * MB });
    expect(lines.join("\n")).not.toContain("sha256");
  });

  it("a present file and a skipped file count as ready, a skipped one adds no bytes and prints no line", () => {
    const lines: string[] = [];
    clockAt.set(0);
    const ui = plainBoard(lines);
    ui.start([
      { id: "a", approxBytes: 100 * MB },
      { id: "b", approxBytes: 900 * MB },
    ]);
    ui.finish("a", { ok: true, present: true, bytes: 100 * MB });
    ui.finish("b", { ok: true, skipped: true, note: "needs a GPU" });
    const total = ui.total();
    expect(total).toMatchObject({ done: 2, count: 2, bytesDone: 100 * MB, bytesTotal: 100 * MB });
    const text = lines.join("\n");
    expect(text).toContain("KEPT  100.0 MB  already on disk");
    expect(text).not.toMatch(/SKIPPED|needs a GPU/);
    expect(lines.every((line) => line.trim() !== "")).toBe(true);
    expect(text).toContain("2/2 ready  100.0 MB");
  });

  it("kept rows print one ALL line when the board is whole, not one after each kept row", () => {
    const lines: string[] = [];
    clockAt.set(0);
    const ui = plainBoard(lines);
    ui.start([
      { id: "a", approxBytes: 100 * MB },
      { id: "b", approxBytes: 100 * MB },
      { id: "c", approxBytes: 100 * MB },
    ]);
    for (const id of ["a", "b", "c"]) ui.finish(id, { ok: true, present: true, bytes: 100 * MB });
    const all = lines.filter((line) => /ALL .*ready/.test(line));
    expect(all).toHaveLength(1);
    expect(all[0]).toContain("3/3 ready");
    expect(lines.filter((line) => line.includes("KEPT"))).toHaveLength(3);
  });

  it("a failed row takes more than one terminal line and the redraw counts every one of them, a skipped row none", () => {
    let out = "";
    const stream = { isTTY: true, columns: 60, rows: 40, write: (t: string) => void (out += t) };
    clockAt.set(0);
    const ui = new board.DownloadBoard({
      stream,
      tty: true,
      now: clockAt,
      intervalMs: 0,
      color: false,
    });
    ui.start([
      { id: "a", approxBytes: 1 * MB },
      { id: "b", approxBytes: 1 * MB },
      { id: "c", approxBytes: 1 * MB },
    ]);
    ui.finish("c", { ok: true, skipped: true, note: "needs a GPU" });
    ui.finish("b", {
      ok: false,
      note: "this reason is long enough to need a second and a third line on a narrow console",
    });
    out = "";
    ui.draw(true);
    const rows = out
      .replace(/\x1b\[[0-9]*[AK]/g, "")
      .trimEnd()
      .split("\n");
    // a, b (failed, 3 lines or more), ALL; c (skipped) has no line
    expect(rows.length).toBeGreaterThanOrEqual(4);
    expect(rows.join("\n")).not.toMatch(/SKIPPED|needs a GPU/);
    for (const line of rows) expect(line.length).toBeLessThanOrEqual(59);
    expect(out).toContain(`\x1b[${rows.length}A`);
    ui.stop();
  });

  it("a colour console gets a green bar and the same words, NO_COLOR gets none", () => {
    const lines = (env: Record<string, string>) => {
      let out = "";
      const stream = { isTTY: true, columns: 120, rows: 40, write: (t: string) => void (out += t) };
      clockAt.set(0);
      const ui = new board.DownloadBoard({ stream, tty: true, now: clockAt, intervalMs: 0, env });
      ui.start([{ id: "a", approxBytes: 10 * MB }]);
      ui.finish("a", { ok: true, bytes: 10 * MB, seconds: 2, sha: true });
      ui.stop();
      return out;
    };
    const coloured = lines({});
    expect(coloured).toContain("\x1b[32m" + "▬".repeat(12));
    expect(strip(coloured)).toContain("10.0 MB in 2s  5.0 MB/s  sha256 ok");
    expect(lines({ NO_COLOR: "1" })).not.toMatch(/\x1b\[(1|2|3[0-9])m/);
  });
});

describe("reportDownloadDone", () => {
  const sink = (isTTY: boolean) => {
    const chunks: string[] = [];
    return { isTTY, columns: 120, write: (t: string) => void chunks.push(t), chunks };
  };

  it("writes the plain finished line to a log and the coloured one to a colour console", () => {
    const log = sink(false);
    board.reportDownloadDone(
      { id: "electron zip", bytesTotal: 110 * MB, seconds: 22, sha: true },
      { stream: log, env: {} },
    );
    expect(log.chunks.join("")).toBe(
      "electron zip     [############] DONE  110.0 MB in 22s  5.0 MB/s  sha256 ok\n",
    );
    const tty = sink(true);
    board.reportDownloadDone(
      { id: "electron zip", bytesTotal: 110 * MB, seconds: 22, sha: true },
      { stream: tty, env: {} },
    );
    expect(tty.chunks.join("")).toContain("\x1b[32m" + "▬".repeat(12));
    const mono = sink(true);
    board.reportDownloadDone(
      { id: "electron zip", bytesTotal: 110 * MB, seconds: 22 },
      { stream: mono, env: { NO_COLOR: "1" } },
    );
    expect(mono.chunks.join("")).not.toContain("\x1b[");
  });
});
