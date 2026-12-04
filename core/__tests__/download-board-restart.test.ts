/**
 * A download that starts again from zero (a source without Range support, a failed resume) is shown at zero bytes, not
 * at 0% with the old byte count beside it.
 */
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const board = require_("../../scripts/download-board.cjs") as {
  DownloadBoard: new (o: Record<string, unknown>) => {
    start: (p: Array<Record<string, unknown>>) => void;
    update: (id: string, e: Record<string, unknown>) => void;
    rows: Map<string, { bytesDone: number; percent: number }>;
  };
};
const MB = 1024 ** 2;

describe("a restart event on the board", () => {
  it("resets the byte count together with the percent", () => {
    const b = new board.DownloadBoard({ tty: false, now: () => 0, log: () => {} });
    b.start([{ id: "model", approxBytes: 200 * MB }]);
    b.update("model", { progress: 50, bytesDone: 100 * MB, bytesTotal: 200 * MB, speedMbps: 4 });
    b.update("model", { progress: 0, bytesDone: 0, bytesTotal: 200 * MB, speedMbps: 0 });
    expect(b.rows.get("model")).toMatchObject({ bytesDone: 0, percent: 0 });
  });

  it("keeps the byte count of an event that carries none", () => {
    const b = new board.DownloadBoard({ tty: false, now: () => 0, log: () => {} });
    b.start([{ id: "model", approxBytes: 200 * MB }]);
    b.update("model", { progress: 50, bytesDone: 100 * MB, bytesTotal: 200 * MB });
    b.update("model", { progress: 55 });
    expect(b.rows.get("model")?.bytesDone).toBe(100 * MB);
  });
});
