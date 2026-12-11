/**
 * The frame budget: p95 frame time and dropped-frame ratio on the shared frame clock, the GPU-aware starting tier,
 * hysteresis in the governor, and the reason line the title strip shows.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  DROPPED_RATIO_BAD,
  MIN_FRAMES,
  RESUME_GAP_MS,
  frameStats,
  hitchLineMs,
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
  isSevereSample,
  judgeSample,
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

describe("the governor sees the worst slowdowns (steady windows, freezes, relative hitch line)", () => {
  it("judges a visible window with too few frames as bad, and a window that may have been hidden as idle", () => {
    const slow = Array.from({ length: 20 }, () => 100);
    expect(judgeFrames(frameStats(slow, { steady: true }), { steady: true, windowMs: 2000 })).toBe(
      "bad",
    );
    expect(judgeFrames(frameStats(slow))).toBe("idle");
    expect(judgeFrames(frameStats([]), { steady: true, windowMs: 2000 })).toBe("idle");
  });

  it("keeps a 1-5 s freeze as a stall on a steady window and still drops it as a resume otherwise", () => {
    const gaps = [...smooth(100), 3000];
    expect(frameStats(gaps).stalls).toBe(0);
    expect(frameStats(gaps).maxMs).toBeLessThan(RESUME_GAP_MS);
    const steady = frameStats(gaps, { steady: true });
    expect(steady.stalls).toBe(1);
    expect(steady.maxMs).toBe(3000);
    expect(judgeFrames(steady, { steady: true, windowMs: 2000 })).toBe("bad");
    expect(judgeFrames(frameStats(gaps))).toBe("good");
  });

  it("uses a relative hitch line: 30 fps frames are a hitch on a fast display but the 40 ms line stays at 60 Hz", () => {
    expect(hitchLineMs(4.2)).toBe(33);
    expect(hitchLineMs(16.7)).toBe(40);
    const dips = [
      ...Array.from({ length: 100 }, () => 4.2),
      ...Array.from({ length: 20 }, () => 36),
    ];
    expect(judgeFrames(frameStats(dips, { steady: true }), { steady: true, windowMs: 2000 })).toBe(
      "bad",
    );
    expect(judgeFrames(frameStats(dips))).toBe("good");
  });

  it("calls 240 Hz dropping to 40 fps bad against the rate this display has shown", () => {
    const forty = Array.from({ length: 80 }, () => 25);
    const stats = frameStats(forty, { steady: true });
    expect(judgeFrames(stats, { steady: true, windowMs: 2000 })).toBe("good");
    expect(judgeFrames(stats, { steady: true, windowMs: 2000, refMedianMs: 4.2 })).toBe("bad");
    expect(
      judgeFrames(frameStats(smooth(), { steady: true }), {
        steady: true,
        windowMs: 2000,
        refMedianMs: 16.7,
      }),
    ).toBe("good");
  });

  it("steps down at once on a severe window and judges a long task of 250 ms as severe", () => {
    const g = createGovernor();
    expect(g.push("bad", true)).toBe("balanced");
    expect(g.push("bad", true)).toBe("lean");
    const h = createGovernor();
    expect(h.push("bad")).toBe("full");
    expect(isSevereSample({ frameMs: smooth(), longTaskMs: [260] })).toBe(true);
    expect(isSevereSample({ frameMs: smooth(), longTaskMs: [200] })).toBe(false);
    expect(isSevereSample({ frameMs: [...smooth(), 800], longTaskMs: [], steady: true })).toBe(
      true,
    );
    expect(isSevereSample({ frameMs: [...smooth(), 800], longTaskMs: [] })).toBe(false);
    expect(judgeSample({ frameMs: [], longTaskMs: [500], steady: true })).toBe("bad");
  });
});

describe("the start plan uses the PC, not only the graphics card", () => {
  it("starts lean on two cores, balanced on four cores, little memory or battery saver, full otherwise", () => {
    expect(startPlanFromGpu(null, { cores: 2 }).tier).toBe("lean");
    expect(startPlanFromGpu(null, { cores: 4 })).toMatchObject({ tier: "balanced", floor: "full" });
    expect(startPlanFromGpu(null, { memoryGb: 4 }).tier).toBe("balanced");
    expect(startPlanFromGpu(null, { powerSaver: true }).tier).toBe("balanced");
    expect(startPlanFromGpu(null, { cores: 12, memoryGb: 16 }).tier).toBe("full");
    expect(startPlanFromGpu({ accelerated: false }, { cores: 16 }).floor).toBe("lean");
    expect(startPlanFromGpu({ accelerated: true }, { cores: 2 }).tier).toBe("lean");
  });

  it("the decorative loops stop in the balanced tier, not only in lean", () => {
    const css = fs.readFileSync(path.join(__dirname, "..", "..", "src", "styles.css"), "utf8");
    const block = css.slice(
      css.indexOf("html.friday-perf-balanced body::before"),
      css.indexOf("html.friday-perf-lean"),
    );
    for (const name of [
      ".circuit-flow",
      ".circuit-flicker",
      ".node-glow",
      ".react-flow__edge.animated",
    ])
      expect(block).toContain(name);
  });
});
