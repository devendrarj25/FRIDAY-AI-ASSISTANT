/**
 * The frame budget: p95 frame time and dropped-frame ratio on the shared frame clock, the GPU-aware starting tier,
 * hysteresis in the governor, and the reason line the title strip shows.
 */
import { describe, expect, it } from "vitest";
import {
  DROPPED_RATIO_BAD,
  MIN_FRAMES,
  RESUME_GAP_MS,
  frameStats,
  judgeFrames,
  sampleFrameGaps,
  startPlanFromGpu,
} from "../../src/lib/friday/frame-budget";
import {
  BAD_TO_STEP_DOWN,
  GOOD_TO_STEP_UP,
  createGovernor,
  getPerfStatus,
  installPerfGovernor,
  perfStatusText,
  subscribePerfStatus,
} from "../../src/lib/friday/perf-governor";
import {
  pumpFrameClock,
  resetFrameClock,
  setFrameClockHidden,
} from "../../src/lib/friday/frame-clock";

const smooth = (n = 120) => Array.from({ length: n }, () => 16.7);

describe("frame statistics", () => {
  it("reports median, p95 and the dropped share, and ignores the gap of a wake from hidden", () => {
    const gaps = [...smooth(90), ...Array.from({ length: 10 }, () => 60), RESUME_GAP_MS + 500];
    const stats = frameStats(gaps);
    expect(stats.frames).toBe(100);
    expect(stats.medianMs).toBeCloseTo(16.7, 1);
    expect(stats.p95Ms).toBe(60);
    expect(stats.droppedRatio).toBeCloseTo(0.1, 5);
  });

  it("is bad on a dropped share over budget even when the p95 stays under the slow line", () => {
    const gaps = [...smooth(80), ...Array.from({ length: 20 }, () => 41)];
    const stats = frameStats(gaps);
    expect(stats.droppedRatio).toBeGreaterThan(DROPPED_RATIO_BAD);
    expect(judgeFrames(stats)).toBe("bad");
    expect(judgeFrames(frameStats(smooth()))).toBe("good");
    expect(judgeFrames(frameStats(smooth(MIN_FRAMES - 1)))).toBe("idle");
  });
});

describe("sampling on the shared frame clock", () => {
  it("collects gaps while visible and gets nothing while the window is hidden", async () => {
    resetFrameClock();
    let release: (() => void) | null = null;
    const visible = sampleFrameGaps(2000, { setTimer: (fn) => (release = fn) });
    for (let t = 16; t <= 176; t += 16) pumpFrameClock(t);
    (release as (() => void) | null)?.();
    expect((await visible).length).toBe(10);

    resetFrameClock();
    setFrameClockHidden(() => true);
    let release2: (() => void) | null = null;
    const hidden = sampleFrameGaps(2000, { setTimer: (fn) => (release2 = fn) });
    for (let t = 16; t <= 176; t += 16) pumpFrameClock(t);
    (release2 as (() => void) | null)?.();
    expect(await hidden).toEqual([]);
    resetFrameClock();
  });
});

describe("the starting tier from the graphics card", () => {
  it("starts lean, and never climbs back, when the window is drawn in software", () => {
    const plan = startPlanFromGpu({ accelerated: false });
    expect(plan).toMatchObject({ tier: "lean", floor: "lean" });
    expect(startPlanFromGpu({ accelerated: false, guardSoftwareMode: true }).reason).toMatch(
      /driver fault/,
    );
    const g = createGovernor("full");
    g.setFloor(plan.floor);
    g.force(plan.tier);
    for (let i = 0; i < GOOD_TO_STEP_UP * 3; i++) g.push("good");
    expect(g.tier()).toBe("lean");
  });

  it("starts full on a real card or when nothing has reported, and steps down only on measured frames", () => {
    expect(startPlanFromGpu({ accelerated: true }).tier).toBe("full");
    expect(startPlanFromGpu(null).tier).toBe("full");
    expect(startPlanFromGpu({ accelerated: null }).tier).toBe("full");
    const g = createGovernor("full");
    for (let i = 0; i < BAD_TO_STEP_DOWN; i++) g.push("bad");
    expect(g.tier()).toBe("balanced");
  });

  it("does not flap: a single good or bad window never changes the tier", () => {
    const g = createGovernor("balanced");
    for (let i = 0; i < 20; i++) g.push(i % 2 ? "good" : "bad");
    expect(g.tier()).toBe("balanced");
  });
});

describe("the reason line", () => {
  function envWith(report: unknown) {
    const classes = new Set<string>();
    const timers: Array<() => void> = [];
    return {
      classes,
      env: {
        root: {
          classList: {
            add: (c: string) => void classes.add(c),
            remove: (c: string) => void classes.delete(c),
          },
          dataset: {} as Record<string, string | undefined>,
        },
        focused: () => true,
        visible: () => true,
        onFocusChange: () => () => undefined,
        onLongTask: () => () => undefined,
        sampleFrames: async () => smooth(),
        probeGpu: async () => report as never,
        setTimer: (fn: () => void) => timers.push(fn),
        clearTimer: () => undefined,
      },
    };
  }

  it("says lean and why when the card is not used, and tells subscribers", async () => {
    const seen: string[] = [];
    const off = subscribePerfStatus(() => seen.push(getPerfStatus().text));
    const f = envWith({ accelerated: false });
    const stop = installPerfGovernor(f.env, 0);
    await new Promise((r) => setTimeout(r, 0));
    expect(f.classes.has("friday-perf-lean")).toBe(true);
    expect(getPerfStatus().text).toBe(perfStatusText("lean", "graphics card not used"));
    expect(seen.length).toBeGreaterThan(0);
    stop();
    off();
    expect(getPerfStatus().tier).toBe("full");
  });

  it("stays full with a real card", async () => {
    const f = envWith({ accelerated: true });
    const stop = installPerfGovernor(f.env, 0);
    await new Promise((r) => setTimeout(r, 0));
    expect(f.classes.has("friday-perf-lean")).toBe(false);
    expect(getPerfStatus().text).toMatch(/^Visual effects: full \(graphics card in use/);
    stop();
  });
});
