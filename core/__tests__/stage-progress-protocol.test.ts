/**
 * The pack stager under the three console modes: a real console redraws its row, a child under the live host sends
 * FRIDAYPROG and FRIDAYDONE records (the host draws one in-place row), and a log gets a line at each 25% and the closing
 * row, never a line per percent. Also the empty board: it writes no blank line.
 */
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const stage = require_("../../scripts/stage-toolchain.cjs");
const board = require_("../../scripts/download-board.cjs");
const MB = 1_000_000;

function sink(isTTY = false) {
  const chunks: string[] = [];
  return { isTTY, columns: 100, write: (t: string) => void chunks.push(t), chunks };
}
type Event = Record<string, unknown>;
function pack(env: Record<string, string>, stream = sink(), clock = { at: 0 }) {
  const reporter = stage.createStageReporter({ stream, env, now: () => clock.at });
  const onEvent = reporter.download({ id: "node-win", sha256: "a".repeat(64) }) as (
    e: Event,
  ) => void;
  for (let percent = 1; percent <= 99; percent += 1) {
    clock.at += 400;
    onEvent({
      progress: percent,
      bytesDone: (percent * 30 * MB) / 100,
      bytesTotal: 30 * MB,
      speedMbps: 1,
    });
  }
  onEvent({ progress: 100, verified: true, bytes: 30 * MB, seconds: 40, speed: 0.75 });
  return stream.chunks.join("").split("\n").filter(Boolean);
}

describe("the stager in a log", () => {
  it("prints a line at 25, 50 and 75 percent and one closing row, not a line per percent", () => {
    const lines = pack({});
    const running = lines.filter((l) => /\s(25|50|75)%/.test(l));
    expect(running).toHaveLength(3);
    expect(lines.filter((l) => /%/.test(l) && !/DONE/.test(l))).toHaveLength(3);
    expect(lines.filter((l) => l.includes("DONE"))).toHaveLength(1);
    expect(lines.length).toBeLessThanOrEqual(5);
  });
});

describe("the stager under the live host", () => {
  const LIVE = { FRIDAY_LIVE_TTY: "1" };

  it("sends records only: no row text, no cursor frame, a closing record for the file", () => {
    const lines = pack(LIVE);
    expect(lines.every((l) => l.startsWith("FRIDAYPROG\t") || l.startsWith("FRIDAYDONE\t"))).toBe(
      true,
    );
    // 40 seconds of events, one record a second at most (plus the last).
    expect(lines.filter((l) => l.startsWith("FRIDAYPROG\t")).length).toBeLessThanOrEqual(42);
    const done = lines.filter((l) => l.startsWith("FRIDAYDONE\t"));
    expect(done).toHaveLength(1);
    const record = board.decodeProgress(done[0]);
    expect(record).toMatchObject({ type: "done", id: "node-win" });
    expect(record.fields).toMatchObject({ ok: true, bytes: 30 * MB, seconds: 40, sha: true });
  });

  it("the wheels are one id, `python wheels`, and close with one record", () => {
    const stream = sink();
    const clock = { at: 0 };
    const reporter = stage.createStageReporter({ stream, env: LIVE, now: () => clock.at });
    reporter.progress({ kind: "plan", count: 4, bytes: 40 * MB });
    for (let i = 1; i <= 4; i += 1) {
      clock.at += 2000;
      reporter.progress({
        kind: "wheel",
        index: i,
        count: 4,
        name: "x",
        bytes: 10 * MB,
        cached: false,
      });
    }
    reporter.progress({
      kind: "done",
      count: 4,
      bytes: 40 * MB,
      downloaded: 4,
      downloadedBytes: 40 * MB,
      seconds: 8,
    });
    const lines = stream.chunks.join("").split("\n").filter(Boolean);
    expect(lines.every((l) => /^FRIDAY(PROG|DONE)\tpython wheels\t/.test(l))).toBe(true);
    expect(lines.filter((l) => l.startsWith("FRIDAYDONE"))).toHaveLength(1);
  });
});

describe("an empty board writes no blank line", () => {
  it("a console board whose only row was skipped erases and writes nothing new", () => {
    const out = sink(true);
    const b = new board.DownloadBoard({
      stream: out,
      tty: true,
      color: false,
      overall: false,
      intervalMs: 0,
      now: () => 1,
      env: { FRIDAY_COLUMNS: "100" },
    });
    b.draw(true);
    expect(out.chunks.join("")).not.toMatch(/^\n+$/);
    expect(b.drawn).toBe(0);
  });
});
