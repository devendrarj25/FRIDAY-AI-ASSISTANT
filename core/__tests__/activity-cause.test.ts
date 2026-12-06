/**
 * A log has no moving line, so every 15 s it says why a silent step is believed alive: `disk +12 MB`, `child output`,
 * or `waiting for antivirus?` after 30 s without growth. Fake clocks and timers only.
 */
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const activity = require_("../../electron/activity.cjs") as {
  activityCause: (o: Record<string, unknown>) => string;
  startTicker: (o: Record<string, unknown>) => { stop: () => void };
};
const withActivity = require_("../../scripts/with-activity.cjs") as {
  limitArgs: (t: Record<string, unknown>) => string[];
};
const MB = 1024 ** 2;

describe("activityCause", () => {
  it("names the last sign of life", () => {
    expect(activity.activityCause({ recentBytes: 12 * MB })).toBe("disk +12.6 MB");
    expect(activity.activityCause({ sinceOutputMs: 2_000 })).toBe("child output");
    expect(activity.activityCause({ sinceGrowthMs: 31_000, watching: true })).toBe(
      "waiting for antivirus?",
    );
  });

  it("says nothing it does not know", () => {
    expect(activity.activityCause({})).toBe("");
    expect(activity.activityCause({ sinceGrowthMs: 60_000, watching: false })).toBe("");
    expect(activity.activityCause({ sinceGrowthMs: 20_000, watching: true })).toBe("");
  });
});

describe("the ticker with causes", () => {
  function run(options: Record<string, unknown>, steps: Array<[number, number]>) {
    let clock = 0;
    let bytes = 0;
    const lines: string[] = [];
    const timers: Array<() => void> = [];
    const ticker = activity.startTicker({
      boardActive: () => false,
      label: "pip",
      watch: ["x"],
      first: 15_000,
      every: 15_000,
      now: () => clock,
      size: () => bytes,
      write: (line: string) => lines.push(line),
      setTimer: (fn: () => void) => {
        timers.push(fn);
        return 0;
      },
      clearTimer: () => undefined,
      ...options,
    });
    for (const [at, size] of steps) {
      clock = at;
      bytes = size;
      timers.pop()?.();
    }
    ticker.stop();
    return lines;
  }

  it("adds `disk +N MB` while the folders grow, then the child's output, then the antivirus hint", () => {
    let outputAt: number | null = null;
    const lines = run({ cause: true, lastOutputAt: () => outputAt }, [
      [15_000, 12 * MB],
      [30_000, 12 * MB],
      [45_000, 12 * MB],
    ]);
    expect(lines[0]).toMatch(/still working · 15s · 12.6 MB so far.* · disk \+12.6 MB$/);
    // 15 s without growth is not yet worth a hint; 30 s is.
    expect(lines[1]).toMatch(/419\.4 KB\/s$/);
    expect(lines[2]).toMatch(/waiting for antivirus\?$/);
    outputAt = 44_000;
    const chatty = run({ cause: true, lastOutputAt: () => outputAt }, [[45_000, 0]]);
    expect(chatty[0]).toMatch(/child output$/);
  });

  it("leaves the line as it was when causes are not asked for", () => {
    const lines = run({}, [[15_000, 12 * MB]]);
    expect(lines[0]).not.toContain("disk +");
    expect(lines[0]).toContain("still working · 15s · 12.6 MB so far");
  });

  it("the live line only gets the antivirus hint, never a duplicate of the size", () => {
    const lines = run({ cause: "stall", lastOutputAt: () => 14_000 }, [
      [15_000, 5 * MB],
      [45_000, 5 * MB],
    ]);
    expect(lines[0]).not.toContain(" · disk");
    expect(lines[0]).not.toContain("child output");
    expect(lines[1]).toMatch(/waiting for antivirus\?$/);
  });
});

describe("with-activity passes the limits to the host", () => {
  it("turns limit, idle and hard options into host arguments", () => {
    expect(withActivity.limitArgs({})).toEqual([]);
    expect(
      withActivity.limitArgs({
        limit: "npm-ci",
        idleMs: 90_000,
        hardMs: 1_200_000,
        indeterminate: true,
      }),
    ).toEqual([
      "--limit",
      "npm-ci",
      "--idle-ms",
      "90000",
      "--hard-ms",
      "1200000",
      "--indeterminate",
    ]);
  });
});
