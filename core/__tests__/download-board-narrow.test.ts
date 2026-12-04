/**
 * A narrow console keeps what the owner needs on a download row (the percent, the speed, the time left, `sha256 ok`)
 * and drops the extras first; it never cuts the row by code units. A row drawn with no width is unchanged.
 */
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const board = require_("../../scripts/download-board.cjs") as {
  renderRow: (row: Record<string, unknown>, idWidth?: number, width?: number) => string;
  renderOverall: (total: Record<string, number>, width?: number) => string;
};
const table = require_("../../scripts/console-table.cjs") as {
  displayWidth: (text: string) => number;
  lineWidth: (env?: Record<string, string>, stream?: { columns?: number } | null) => number;
};
const MB = 1000 ** 2;

const running = {
  id: "stt-medium-int8",
  state: "running",
  percent: 40,
  bytesDone: 38 * MB,
  bytesTotal: 95 * MB,
  speed: 4.1,
  eta: 14,
  connections: 8,
  phase: "verifying",
  source: "huggingface",
  items: "3 files",
};
const done = {
  id: "stt-medium-int8",
  state: "done",
  bytesTotal: 95 * MB,
  seconds: 23,
  sha: true,
  note: "from the mirror",
  items: "3 files",
};

describe("a download row on a narrow console", () => {
  it("is unchanged when no width is given (the full row)", () => {
    const text = board.renderRow(running);
    expect(text).toContain("38.0 MB/95.0 MB");
    expect(text).toContain("8 conn");
    expect(text).toContain("via huggingface");
    expect(text).toContain("4.1 MB/s");
  });

  it("keeps the speed and the time left at 80 and 60 columns, and fits", () => {
    for (const width of [80, 60]) {
      const text = board.renderRow(running, 16, width);
      expect(table.displayWidth(text), `width ${width}`).toBeLessThanOrEqual(width - 1);
      expect(text, `width ${width}`).toContain("4.1 MB/s");
      expect(text, `width ${width}`).toContain("14s left");
      expect(text, `width ${width}`).toContain(" 40%");
    }
  });

  it("keeps the speed, the time and sha256 ok of a finished row", () => {
    for (const width of [80, 64]) {
      const text = board.renderRow(done, 16, width);
      expect(table.displayWidth(text), `width ${width}`).toBeLessThanOrEqual(width - 1);
      expect(text, `width ${width}`).toContain("sha256 ok");
      expect(text, `width ${width}`).toContain("95.0 MB in 23s");
      expect(text, `width ${width}`).toContain("4.1 MB/s");
    }
  });

  it("a wide console gets the full row", () => {
    expect(board.renderRow(running, 16, 200)).toBe(board.renderRow(running));
    expect(board.renderRow(done, 16, 200)).toBe(board.renderRow(done));
  });
});

const GB = 1000 ** 3;
const bigTotal = {
  done: 5,
  count: 19,
  bytesDone: 2 * GB,
  bytesTotal: 7.27 * GB,
  speed: 4.1,
  elapsed: 330,
};
const barOf = (line: string) => /\[[#!-]+\]/.exec(line)!;
const FAILED_WHY =
  "HTTP 503 from huggingface.co after 3 tries while reading the tree of the repository";

describe("the ALL line and the rows of one console width", () => {
  it("the ALL line fits every console width and keeps the percent, the count and the time left", () => {
    for (const columns of [61, 70, 80, 81, 100]) {
      const width = table.lineWidth({ FRIDAY_COLUMNS: String(columns) }, {}) + 1;
      const text = board.renderOverall(bigTotal, width);
      expect(table.displayWidth(text), `columns ${columns}`).toBeLessThanOrEqual(width - 1);
      expect(text, `columns ${columns}`).toContain("28%");
      expect(text, `columns ${columns}`).toContain("5/19 ready");
      expect(text, `columns ${columns}`).toContain("left");
    }
    for (const width of [60, 80, 100]) {
      expect(table.displayWidth(board.renderOverall(bigTotal, width))).toBeLessThanOrEqual(
        width - 1,
      );
    }
  });

  it("the ALL line without a width is the full line, and narrower consoles drop the extras first", () => {
    const full = board.renderOverall(bigTotal);
    expect(full).toContain("elapsed 5m30s");
    expect(full).toContain("2.0 GB/7.3 GB");
    const mid = board.renderOverall(bigTotal, 80);
    expect(mid).not.toContain("elapsed");
    expect(mid).toContain("4.1 MB/s");
  });

  it("every row of a console width has the same bar size and the bars start in the same column", () => {
    const rows = [
      { id: "stt-medium-int8", state: "queued" },
      running,
      done,
      { id: "qwen3.5:9b", state: "failed", note: "HTTP 503" },
      { id: "hinglish-ear-large-v3-extra", state: "running", percent: 7, speed: 1.1, eta: 90 },
    ];
    for (const width of [61, 70, 80]) {
      const texts = rows.map((row) => board.renderRow(row, 16, width).split("\n")[0]!);
      const bars = texts.map((text) => barOf(text));
      expect(new Set(bars.map((m) => m[0].length)).size, `width ${width}`).toBe(1);
      expect(new Set(bars.map((m) => m.index)).size, `width ${width}`).toBe(1);
      const total = board.renderOverall(bigTotal, width);
      expect(barOf(total)[0].length, `width ${width}`).toBe(bars[0]![0].length);
    }
  });

  it("an id longer than its column is cut in the middle, never at the end", () => {
    const text = board.renderRow({ id: "hinglish-ear-large-v3-extra", state: "queued" }, 16, 80);
    expect(text.split("[")[0]).toMatch(
      /^hinglis….*xtra\s*$|^hingli….*extra\s*$|^hinglish….*xtra\s*$/,
    );
    expect(text).toContain("…");
  });

  it("sha256 ok and the whole FAILED reason are never cut, at any width", () => {
    const finished = {
      id: "qwen3.5:9b",
      state: "done",
      bytesTotal: 820_000_000,
      seconds: 412,
      speed: 16.4,
      sha: true,
    };
    for (const width of [60, 61, 70, 80]) {
      const text = board.renderRow(finished, 16, width);
      expect(text, `width ${width}`).toContain("sha256 ok");
      expect(text, `width ${width}`).toContain("820.0 MB in 6m52s");
      expect(text, `width ${width}`).toContain("16.4 MB/s");
      for (const line of text.split("\n")) {
        expect(table.displayWidth(line), `width ${width}`).toBeLessThanOrEqual(width - 1);
      }
      const failed = board.renderRow(
        { id: "hinglish-ear-large", state: "failed", note: FAILED_WHY },
        16,
        width,
      );
      for (const line of failed.split("\n")) {
        expect(table.displayWidth(line), `width ${width}`).toBeLessThanOrEqual(width - 1);
      }
      expect(failed.split("\n").join(" ").replace(/\s+/g, " ")).toContain(
        FAILED_WHY.split(" ").slice(-3).join(" "),
      );
      expect(failed.replace(/\s+/g, " ")).toContain("FAILED HTTP 503");
    }
  });

  it("one state vocabulary: DONE, KEPT, FAILED, SKIPPED, and no row carries a tag", () => {
    expect(board.renderRow(done, 16, 80)).toMatch(/\] DONE {2}/);
    expect(board.renderRow({ ...done, present: true, note: "" }, 16, 80)).toMatch(
      /\] KEPT {2}.*already on disk/,
    );
    expect(board.renderRow({ id: "x", state: "failed", note: "no" }, 16, 80)).toContain("FAILED");
    expect(board.renderRow({ id: "x", state: "skipped", note: "no" }, 16, 80)).toMatch(
      /^x +SKIPPED/,
    );
    for (const row of [
      running,
      done,
      { id: "q", state: "queued" },
      { id: "s", state: "skipped" },
    ]) {
      expect(board.renderRow(row, 16, 80)).not.toMatch(/^\[(friday|FRIDAY)\]/i);
      expect(board.renderRow(row)).not.toMatch(/^\[(friday|FRIDAY)\]/i);
    }
    expect(board.renderOverall(bigTotal, 80)).not.toMatch(/^\[(friday|FRIDAY)\]/i);
  });

  it("a size is decimal with one decimal, the same as the helper prints it", () => {
    const text = board.renderRow(
      { id: "p", state: "done", bytesTotal: 1_400_000_000, seconds: 10, sha: true },
      16,
      80,
    );
    expect(text).toContain("1.4 GB in 10s");
    expect(text).not.toMatch(/\d{2,}\.\d{2} GB/);
  });
});
