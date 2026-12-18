/**
 * The download board takes the downloader's own progress payload (id, source, done, total or null, speedBps, etaS, phase):
 * a known total gives the usual bar, an unknown total a bouncing bar with the size so far, the mirror and the phase follow
 * the bar, and a log gets a line at least every 15 s. The existing row shapes do not change.
 */
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const board = require_("../../scripts/download-board.cjs") as {
  DownloadBoard: new (o: Record<string, unknown>) => {
    start: (p: Array<Record<string, unknown>>) => void;
    update: (id: string, e: Record<string, unknown>) => void;
    finish: (id: string, o: Record<string, unknown>) => void;
    frame: () => string[];
    stop: () => void;
  };
  fromDownloadProgress: (e: Record<string, unknown>) => Record<string, unknown>;
  renderRow: (row: Record<string, unknown>, idWidth?: number, width?: number) => string;
};
const MB = 1000 ** 2;
const plain = (text: string) => text.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");

describe("the downloader's payload", () => {
  it("becomes the event the board reads, with a percent only when the total is known", () => {
    expect(
      board.fromDownloadProgress({
        id: "m",
        source: "huggingface",
        done: 50 * MB,
        total: 200 * MB,
        speedBps: 5 * MB,
        etaS: 30,
        phase: "downloading",
      }),
    ).toMatchObject({
      bytesDone: 50 * MB,
      bytesTotal: 200 * MB,
      progress: 25,
      speedMbps: 5,
      etaSeconds: 30,
      source: "huggingface",
      unknownTotal: false,
    });
    expect(board.fromDownloadProgress({ done: 7, total: null })).toMatchObject({
      progress: null,
      unknownTotal: true,
    });
    const old = { progress: 10, bytesDone: 1 };
    expect(board.fromDownloadProgress(old)).toBe(old);
  });
});

describe("rows of the board", () => {
  const make = (now = () => 0) => {
    const lines: string[] = [];
    const b = new board.DownloadBoard({ tty: false, now, log: (l: string) => lines.push(l) });
    b.start([{ id: "model", approxBytes: 200 * MB }]);
    lines.length = 0;
    return { b, lines };
  };

  it("promises no time left from the first kilobytes, then does once a megabyte or three seconds are in", () => {
    let t = 0;
    const { b, lines } = make(() => t);
    // 0% prints nothing in a log: the first line of a file is its 25% step.
    b.update("model", { progress: 0, bytesDone: 1100, bytesTotal: 135 * MB, speedMbps: 0.0004 });
    expect(lines).toEqual([]);
    b.update("model", { progress: 26, bytesDone: 1200, bytesTotal: 135 * MB, speedMbps: 0.0004 });
    expect(lines[0]).not.toMatch(/left/);
    t = 4000;
    b.update("model", { progress: 51, bytesDone: 27 * MB, bytesTotal: 135 * MB, speedMbps: 6 });
    expect(lines.at(-1)).toMatch(/left/);
    const early = make(() => 0);
    early.b.update("model", {
      progress: 30,
      bytesDone: 27 * MB,
      bytesTotal: 135 * MB,
      speedMbps: 6,
    });
    expect(early.lines[0]).toMatch(/left/);
  });

  it("keeps the old row of a known total byte for byte", () => {
    const { b, lines } = make();
    b.update("model", { progress: 50, bytesDone: 100 * MB, bytesTotal: 200 * MB, speedMbps: 4 });
    // A row carries no tag; the bar is 12 cells on an 80-column console and the sizes are decimal.
    // No time left from the downloader: the board works it out from the speed and what remains (100 MB at 4 MB/s).
    expect(lines[0]).toBe(
      "model            [######------]  50%  100.0 MB/200.0 MB  4.0 MB/s  25s left",
    );
    expect(
      board.renderRow({
        id: "model",
        state: "running",
        percent: 50,
        bytesDone: 100 * MB,
        bytesTotal: 200 * MB,
        speed: 4,
      }),
    ).toBe("model            [############------------]  50%  100.0 MB/200.0 MB  4.0 MB/s");
  });

  it("shows the mirror and the phase beside the bar", () => {
    const { b, lines } = make();
    b.update("model", {
      source: "mirror-b",
      done: 100 * MB,
      total: 200 * MB,
      speedBps: 4 * MB,
      etaS: 25,
      phase: "downloading",
    });
    expect(lines[0]).toContain("50%");
    // On an 80-column log the mirror is one of the extras that go first; a row with room shows it.
    expect(lines[0]).not.toContain("via mirror-b");
    expect(
      board.renderRow(
        { id: "model", state: "running", percent: 50, source: "mirror-b", speed: 4, eta: 25 },
        16,
        100,
      ),
    ).toContain("via mirror-b");
    b.update("model", { source: "mirror-b", done: 200 * MB, total: 200 * MB, phase: "verifying" });
    expect(lines[1]).toContain("verifying");
  });

  it("bounces a bar and shows the size so far when there is no total", () => {
    const a = board.renderRow({
      id: "npm",
      state: "running",
      indeterminate: true,
      bytesDone: 30 * MB,
      tick: 0,
      phase: "downloading",
    });
    const c = board.renderRow({
      id: "npm",
      state: "running",
      indeterminate: true,
      bytesDone: 30 * MB,
      tick: 5,
      phase: "downloading",
    });
    expect(a).toContain("[####--------------------]");
    expect(c).toContain("[-----####---------------]");
    expect(a).toContain("30.0 MB");
    expect(a).not.toBe(c);
  });

  it("draws the bounce as one lit window on a colour console", () => {
    const lines: string[] = [];
    const out = { isTTY: true, columns: 120, write: (t: string) => void lines.push(t) };
    const b = new board.DownloadBoard({ stream: out, tty: true, color: true, now: () => 1000 });
    b.start([{ id: "npm", approxBytes: 0 }]);
    b.update("npm", { done: 3 * MB, total: null, phase: "downloading" });
    b.update("npm", { done: 4 * MB, total: null, phase: "downloading" });
    const shown = b.frame().join("\n");
    b.stop();
    expect(shown).toContain("▬");
    expect(shown).toContain("\x1b[90m");
    expect(plain(shown)).toContain("4.0 MB");
  });

  it("prints a heartbeat line after 60 s in a log only when bytes arrived, never at 0%", () => {
    let now = 0;
    const { b, lines } = make(() => now);
    b.update("model", { done: 10 * MB, total: 200 * MB, phase: "downloading" });
    expect(lines).toHaveLength(0); // 5%: no line at the start of a file
    now = 59_000;
    b.update("model", { done: 11 * MB, total: 200 * MB, phase: "downloading" });
    expect(lines).toHaveLength(0);
    now = 61_000;
    b.update("model", { done: 12 * MB, total: 200 * MB, phase: "downloading" });
    expect(lines).toHaveLength(1);
    now = 125_000;
    // A stall (no new byte) prints nothing, however long it lasts.
    b.update("model", { done: 12 * MB, total: 200 * MB, phase: "downloading" });
    expect(lines).toHaveLength(1);
    now = 126_000;
    b.update("model", { done: 13 * MB, total: 200 * MB, phase: "downloading" });
    expect(lines).toHaveLength(2);
  });

  it("falls back to lines on a console that cannot move the cursor", () => {
    const out = { isTTY: true, columns: 100, write: () => undefined };
    const dumb = new board.DownloadBoard({ stream: out, env: { TERM: "dumb" } }) as unknown as {
      tty: boolean;
    };
    const real = new board.DownloadBoard({ stream: out, env: {} }) as unknown as { tty: boolean };
    expect(dumb.tty).toBe(false);
    expect(real.tty).toBe(true);
  });
});
