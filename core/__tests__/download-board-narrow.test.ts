/**
 * A narrow console keeps what the owner needs on a download row (the percent, the speed, the time left, `sha256 ok`)
 * and drops the extras first; it never cuts the row by code units. A row drawn with no width is unchanged.
 */
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const board = require_("../../scripts/download-board.cjs") as {
  renderRow: (row: Record<string, unknown>, idWidth?: number, width?: number) => string;
};
const table = require_("../../scripts/console-table.cjs") as {
  displayWidth: (text: string) => number;
};
const MB = 1024 ** 2;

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
    expect(text).toContain("38 MB/95 MB");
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
      expect(text, `width ${width}`).toContain("95 MB in 23s");
      expect(text, `width ${width}`).toContain("4.1 MB/s");
    }
  });

  it("a wide console gets the full row", () => {
    expect(board.renderRow(running, 16, 200)).toBe(board.renderRow(running));
    expect(board.renderRow(done, 16, 200)).toBe(board.renderRow(done));
  });
});
