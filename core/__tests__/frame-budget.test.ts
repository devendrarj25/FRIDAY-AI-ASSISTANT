/**
 * The frame budget: p95 frame time and dropped-frame ratio on the shared frame clock, the GPU-aware starting tier,
 * hysteresis in the governor, and the reason line the title strip shows.
 */
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  DROPPED_RATIO_BAD,
  MIN_FRAMES,
  RESUME_GAP_MS,
  canvasPixelRatio,
  frameStats,
  getHardwareProfile,
  hitchLineMs,
  judgeFrames,
  lowerQuality,
  profileFrameCapHz,
  resetHardwareProfile,
  sampleFrameGaps,
  setHardwareProfile,
  startPlanFromGpu,
  subscribeHardwareProfile,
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
      ".circuit-flicker",
      ".orb-halo",
      ".orb-sweep",
      ".react-flow__edge.animated",
    ])
      expect(block).toContain(name);
    // The owner keeps the HUD current running in balanced (a transform-only layer); lean still stops it. An active
    // card's glow is status (an opacity layer) and keeps breathing too.
    expect(block.slice(0, block.indexOf("{"))).not.toContain(".circuit-flow");
    expect(block.slice(0, block.indexOf("{"))).not.toContain(".node-glow");
  });
});

describe("the hardware profile from the main process", () => {
  afterEach(() => resetHardwareProfile());
  const profile = (over: Record<string, unknown> = {}) => ({
    id: "small-pc",
    tier: "balanced" as const,
    floor: "full" as const,
    frameCapHz: 60,
    blur: "reduced" as const,
    dprCap: 1.5,
    character: "balanced" as const,
    reason: "small PC",
    ...over,
  });

  it("is preferred over the page's own guess, with its own floor and reason", () => {
    expect(startPlanFromGpu({ accelerated: true, profile: profile() }, { cores: 16 })).toEqual({
      tier: "balanced",
      floor: "full",
      reason: "small PC",
      software: false,
    });
    expect(
      startPlanFromGpu({ profile: profile({ tier: "full", id: "high" }) }, { cores: 2 }),
    ).toMatchObject({
      tier: "full",
    });
  });

  it("falls back to today's logic for an absent, unreadable or knowledge-free profile", () => {
    for (const bad of [undefined, null, {}, { tier: "huge" }, { tier: 3 }, "lean"]) {
      expect(
        startPlanFromGpu({ accelerated: true, profile: bad as never }, { cores: 2 }).tier,
      ).toBe("lean");
    }
    // "measured" means the main process knew nothing: the page's hint still decides, so no PC gets slower.
    expect(
      startPlanFromGpu(
        { profile: profile({ id: "measured", tier: "full", reason: "measured" }) },
        { cores: 2 },
      ).tier,
    ).toBe("lean");
    expect(startPlanFromGpu({ profile: profile({ tier: "full", id: "standard" }) }).tier).toBe(
      "full",
    );
  });

  it("fills a missing floor and reason from the graphics report, and never demotes on unknown facts", () => {
    const plan = startPlanFromGpu({ profile: { tier: "balanced" } });
    expect(plan).toMatchObject({ tier: "balanced", floor: "full", reason: "measured" });
    expect(startPlanFromGpu({ accelerated: true, profile: { tier: "full" } })).toMatchObject({
      tier: "full",
      reason: "graphics card in use",
    });
  });

  it("flags software drawing from the profile id, the report, or the early compositing state", () => {
    expect(
      startPlanFromGpu({ profile: profile({ id: "driver-fault", tier: "lean", floor: "lean" }) })
        .software,
    ).toBe(true);
    expect(startPlanFromGpu({ profile: profile({ id: "standard", tier: "full" }) }).software).toBe(
      false,
    );
    const early = startPlanFromGpu({ accelerated: true, drawing: "software" });
    expect(early).toMatchObject({ tier: "lean", floor: "lean", software: true });
    // The existing wording stays; the compositing note is only added to it.
    expect(early.reason).toBe("graphics card not used (window drawn in software)");
    expect(startPlanFromGpu({ accelerated: false, drawing: "software" }).reason).toBe(
      "graphics card not used",
    );
    // An unknown compositing state is never read as software.
    const unknown = startPlanFromGpu({ accelerated: null, drawing: "unknown" });
    expect(unknown.tier).toBe("full");
    expect(unknown.software).toBeUndefined();
  });

  it("keeps a store that tells subscribers once per change and ignores an absent profile", () => {
    let calls = 0;
    const off = subscribeHardwareProfile(() => (calls += 1));
    setHardwareProfile(undefined);
    setHardwareProfile(null);
    expect(getHardwareProfile()).toBeNull();
    setHardwareProfile(profile());
    setHardwareProfile(profile());
    expect(calls).toBe(1);
    setHardwareProfile(profile({ frameCapHz: 30 }));
    expect(calls).toBe(2);
    setHardwareProfile(undefined);
    expect(getHardwareProfile()?.frameCapHz).toBe(30);
    off();
    setHardwareProfile(profile({ frameCapHz: 144 }));
    expect(calls).toBe(2);
  });

  it("reads the frame cap, the pixel ratio and the character quality, treating every field as optional", () => {
    expect(profileFrameCapHz(profile())).toBe(60);
    expect(profileFrameCapHz(profile({ frameCapHz: 0 }))).toBe(0);
    expect(profileFrameCapHz(null)).toBe(0);
    expect(profileFrameCapHz(profile({ frameCapHz: "fast" as never }))).toBe(0);

    expect(canvasPixelRatio(3, null)).toBe(2);
    expect(canvasPixelRatio(1.25, profile({ dprCap: 0 }))).toBe(1.25);
    expect(canvasPixelRatio(2, profile({ dprCap: 1.5 }))).toBe(1.5);
    expect(canvasPixelRatio(1, profile({ dprCap: 1.5 }))).toBe(1);
    expect(canvasPixelRatio(Number.NaN, profile({ dprCap: 1 }))).toBe(1);

    expect(lowerQuality("high", profile({ character: "battery" }))).toBe("battery");
    expect(lowerQuality("battery", profile({ character: "high" }))).toBe("battery");
    expect(lowerQuality("balanced", profile({ character: "high" }))).toBe("balanced");
    expect(lowerQuality("high", profile({ character: undefined }))).toBe("high");
    expect(lowerQuality("high", null)).toBe("high");
    expect(lowerQuality("high", profile({ character: "turbo" as never }))).toBe("high");
  });
});

describe("every glass blur surface has a lean rule", () => {
  const css = fs
    .readFileSync(path.join(__dirname, "..", "..", "src", "styles.css"), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "");
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
    selectors: (m[1] as string)
      .split(",")
      .map((x) => x.trim().replace(/\s+/g, " "))
      .filter(Boolean),
    body: m[2] as string,
  }));
  /** The last compound of a selector: the thing the rule styles. */
  const target = (sel: string) =>
    sel
      .replace(/^@utility\s+/, ".")
      .split(/[\s>+~]+/)
      .pop() as string;

  const blurred = rules
    .filter((r) => /(^|;|\s)backdrop-filter\s*:\s*blur\(/.test(r.body))
    .flatMap((r) => r.selectors.map(target));
  const lean = new Set(
    rules
      .filter((r) => /(^|;|\s)backdrop-filter\s*:\s*none/.test(r.body))
      .flatMap((r) => r.selectors.filter((x) => x.startsWith("html.friday-perf-lean")).map(target)),
  );

  it("finds the blur surfaces it is meant to guard", () => {
    expect(blurred).toEqual(
      expect.arrayContaining([
        ".friday-sidebar",
        ".friday-titlestrip",
        ".friday-chat-full",
        ".voice-glass",
      ]),
    );
  });

  it("switches off every one of them in the lean tier, by name or through the backdrop-blur class", () => {
    const uncovered = blurred.filter((t) => !t.includes("backdrop-blur") && !lean.has(t));
    expect(uncovered).toEqual([]);
    expect(css).toMatch(
      /html\.friday-perf-lean \[class\*="backdrop-blur"\][\s\S]*?backdrop-filter: none !important/,
    );
  });

  it("pairs the lean tier's floating surfaces with a solid fill, and only shrinks the blur in the balanced tier", () => {
    expect(css).toMatch(
      /html\.friday-perf-lean\[data-ui-style="glass"\]\s*:is\((?=[^)]*\.friday-sidebar)(?=[^)]*\.glass-menu)[^)]*\)\s*\{\s*background: var\(--color-card\)/,
    );
    expect(css).toMatch(/html\.friday-perf-lean\[data-ui-style="glass"\] \[data-sonner-toast\]/);
    expect(css).toMatch(
      /html\.friday-perf-balanced\[data-ui-style="glass"\]:not\(\[data-friday-settling\]\)\s*\{\s*--friday-glass-blur: 8px;/,
    );
    // The full tier is not touched: no rule of the full look names a tier class.
    expect(css).not.toMatch(/html\.friday-perf-full/);
  });
});
