/**
 * What the FPS chip shows and what the page draws on a high-refresh panel:
 *  - the chip's number is the frames really drawn (the median frame time of the governor's one sample), toned against
 *    this display's own rate, so 120 fps on a 240 Hz panel is not "good" and 60 fps on a 60 Hz panel is;
 *  - the governor's round is the only writer, a window nobody looks at publishes nothing, and slow frames while a model
 *    loads hold the tier instead of stepping the HUD down;
 *  - the page root carries the decorative frame cap, and the ambient drift steps under it with the same path;
 *  - the microphone analyser is read at most every ANALYSER_MIN_GAP_MS, so a 240 Hz panel does not read it 240 times;
 *  - the title strip's clock is its own child, so a tick does not re-render the strip.
 * Pure or simulated: no display, no GPU, no microphone, no date.
 */
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  fpsReading,
  profileDisplayHz,
  frameStats,
  getFrameReading,
  publishFrameReading,
  resetFrameReading,
  resetHardwareProfile,
  setHardwareProfile,
  subscribeFrameReading,
  type HardwareProfile,
} from "../../src/lib/friday/frame-budget";
import { resetFrameClock } from "../../src/lib/friday/frame-clock";
import {
  BAD_TO_STEP_DOWN,
  installPerfGovernor,
  modelLoadRunning,
} from "../../src/lib/friday/perf-governor";
import { ANALYSER_MIN_GAP_MS, analyserReadDue } from "../../src/lib/friday/voice-audio";

const root = path.resolve(__dirname, "..", "..");
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");
const gaps = (ms: number, n = 240) => Array.from({ length: n }, () => ms);
const steady = (list: number[]) => frameStats(list, { steady: true });

afterEach(() => {
  resetFrameReading();
  resetFrameClock();
  resetHardwareProfile();
});

describe("the FPS reading", () => {
  it("shows the display's own rate as good when every frame lands", () => {
    expect(fpsReading(steady(gaps(1000 / 240)), 1000 / 240)).toMatchObject({
      fps: 240,
      displayHz: 240,
      droppedPct: 0,
      tone: "good",
    });
    expect(fpsReading(steady(gaps(1000 / 60)), 1000 / 60)).toMatchObject({
      fps: 60,
      displayHz: 60,
      tone: "good",
    });
  });

  it("is not good when a 240 Hz page draws only half its frames, though 120 fps is over the old green line", () => {
    const half = Array.from({ length: 240 }, (_, i) => (i % 2 ? 1000 / 120 : 1000 / 240));
    const reading = fpsReading(steady(half), 1000 / 240);
    expect(reading?.displayHz).toBe(240);
    expect(reading?.tone).not.toBe("good");
    // A page at a quarter of the display is bad.
    expect(fpsReading(steady(gaps(1000 / 60)), 1000 / 240)?.tone).toBe("bad");
  });

  it("judges a steadily slow page against the panel the profile names, never against its own slow frames", () => {
    // 25 ms every frame: no faster frame is ever seen, so without the profile the page looks like a 40 Hz display.
    const slow = steady(gaps(25));
    expect(fpsReading(slow)?.tone).toBe("good");
    const honest = fpsReading(slow, 0, 0, 0, 240);
    expect(honest).toMatchObject({ fps: 40, displayHz: 240, tone: "bad" });
    expect(fpsReading(steady(gaps(1000 / 240)), 0, 0, 0, 240)).toMatchObject({
      fps: 240,
      tone: "good",
    });
    // A malformed rate is no rate: the measured reference stands in.
    expect(fpsReading(slow, 0, 0, 0, Number.NaN)?.displayHz).toBe(40);
    expect(profileDisplayHz({ displayHz: 239.76 })).toBe(240);
    expect(profileDisplayHz({ displayHz: -1 })).toBe(0);
    expect(profileDisplayHz(null)).toBe(0);
  });

  it("knows its display from the window's own fast frames when it has no reference yet", () => {
    const mixed = Array.from({ length: 200 }, (_, i) => (i < 100 ? 1000 / 144 : 1000 / 48));
    const reading = fpsReading(steady(mixed));
    expect(reading?.displayHz).toBe(144);
    expect(reading?.tone).toBe("bad");
  });

  it("says nothing for a window with too few frames, and calls a stall or a slow page bad", () => {
    expect(fpsReading(steady(gaps(16.7, 10)))).toBeNull();
    expect(fpsReading(steady([...gaps(16.7, 100), 900]))?.tone).toBe("bad");
    expect(fpsReading(steady(gaps(60, 60)))?.tone).toBe("bad");
  });

  it("carries the decorative cap, and a listener hears each published reading once", () => {
    let heard = 0;
    const off = subscribeFrameReading(() => (heard += 1));
    publishFrameReading(fpsReading(steady(gaps(1000 / 240)), 0, 5, 120));
    publishFrameReading(null);
    expect(heard).toBe(1);
    expect(getFrameReading()).toMatchObject({ capHz: 120, at: 5 });
    off();
  });
});

describe("the governor is the one sampler", () => {
  function env(over: Record<string, unknown> = {}) {
    const classes = new Set<string>();
    const timers: Array<() => void> = [];
    const state = { focused: true, frames: gaps(1000 / 60, 120) };
    return {
      classes,
      state,
      tick: async () => {
        timers.shift()?.();
        await new Promise((r) => setTimeout(r, 0));
      },
      env: {
        root: {
          classList: {
            add: (c: string) => void classes.add(c),
            remove: (c: string) => void classes.delete(c),
          },
          dataset: {} as Record<string, string | undefined>,
        },
        focused: () => state.focused,
        visible: () => true,
        onFocusChange: () => () => undefined,
        onLongTask: () => () => undefined,
        sampleFrames: async () => state.frames,
        setTimer: (fn: () => void) => {
          timers.push(fn);
          return 1;
        },
        clearTimer: () => undefined,
        ...over,
      },
    };
  }

  it("publishes one reading per round, and none for a window nobody is looking at", async () => {
    const f = env();
    let heard = 0;
    const off = subscribeFrameReading(() => (heard += 1));
    const stop = installPerfGovernor(f.env, 0);
    await f.tick();
    expect(heard).toBe(1);
    expect(getFrameReading()?.fps).toBe(60);
    f.state.focused = false;
    await f.tick();
    await f.tick();
    expect(heard).toBe(1);
    stop();
    off();
  });

  it("holds the tier while a model loads, and steps down for the same frames when nothing loads", async () => {
    const choppy = Array.from({ length: 120 }, (_, i) => (i % 5 === 0 ? 80 : 16.7));
    const loading = env({ heavyWork: async () => true });
    loading.state.frames = choppy;
    const stopLoading = installPerfGovernor(loading.env, 0);
    for (let i = 0; i < BAD_TO_STEP_DOWN + 1; i++) await loading.tick();
    expect(loading.classes.has("friday-perf-balanced")).toBe(false);
    stopLoading();

    const idle = env({ heavyWork: async () => false });
    idle.state.frames = choppy;
    const stopIdle = installPerfGovernor(idle.env, 0);
    for (let i = 0; i < BAD_TO_STEP_DOWN; i++) await idle.tick();
    expect(idle.classes.has("friday-perf-balanced")).toBe(true);
    stopIdle();
  });

  it("forgets the learned display rate when the hardware profile changes (the window moved to another panel)", async () => {
    const f = env();
    f.state.frames = gaps(1000 / 240, 240);
    const stop = installPerfGovernor(f.env, 0);
    await f.tick();
    expect(getFrameReading()?.displayHz).toBe(240);
    f.state.frames = gaps(1000 / 60, 120);
    setHardwareProfile({ id: "moved-to-60", tier: "full", floor: "full", frameCapHz: 0 });
    await f.tick();
    expect(getFrameReading()).toMatchObject({ fps: 60, displayHz: 60, tone: "good" });
    for (let i = 0; i < BAD_TO_STEP_DOWN; i++) await f.tick();
    expect(f.classes.has("friday-perf-balanced")).toBe(false);
    stop();
  });

  it("reads the analyser on the frame's own time, so callback jitter never skips a read", () => {
    const loop = read("src/lib/friday/voice-audio.ts");
    expect(loop).toContain("private loop = (vsyncAt?: number) => {");
    expect(loop).toMatch(
      /const readAt = typeof vsyncAt === "number" && vsyncAt > 0 \? vsyncAt : performance\.now\(\);/,
    );
  });

  it("reads a running model load from governor:status and nothing else", () => {
    expect(modelLoadRunning({ jobs: { modelLoad: { running: 1 } } })).toBe(true);
    expect(
      modelLoadRunning({ jobs: { modelLoad: { running: 0 }, download: { running: 2 } } }),
    ).toBe(false);
    expect(modelLoadRunning(null)).toBe(false);
    expect(modelLoadRunning({})).toBe(false);
  });
});

describe("the decorative frame cap on the page root", () => {
  const profile = (frameCapHz: number) =>
    ({
      id: `cap-${frameCapHz}`,
      tier: "full",
      floor: "full",
      frameCapHz,
      blur: "full",
      dprCap: 2,
      character: "high",
      reason: "test",
    }) as NonNullable<HardwareProfile>;

  it("is set while the profile caps the decoration and removed when it does not", () => {
    const dataset: Record<string, string | undefined> = {};
    const g = globalThis as { document?: unknown };
    const before = g.document;
    g.document = { documentElement: { dataset } };
    try {
      setHardwareProfile(profile(120));
      expect(dataset["fridayFrameCap"]).toBe("120");
      setHardwareProfile(profile(0));
      expect(dataset["fridayFrameCap"]).toBeUndefined();
    } finally {
      g.document = before;
    }
  });

  it("leaves a root without a dataset alone and still takes the profile", () => {
    const g = globalThis as { document?: unknown };
    const before = g.document;
    g.document = { documentElement: {} };
    try {
      expect(() => setHardwareProfile(profile(144))).not.toThrow();
      expect(() => setHardwareProfile(profile(0))).not.toThrow();
    } finally {
      g.document = before;
    }
  });

  it("steps the ambient drift under the cap, with the same path, duration and easing as the free rule", () => {
    const css = read("src/styles.css");
    const free = css.match(/@keyframes friday-ambient-drift \{[\s\S]*?\n\}/)?.[0] ?? "";
    expect(free).toContain("translate3d(-1.5%, -1%, 0) scale(1)");
    expect(free).toContain("translate3d(1.5%, 1%, 0) scale(1.04)");
    expect(css).toContain("animation: friday-ambient-drift 48s ease-in-out infinite alternate;");
    const stepped = css.match(/@keyframes friday-ambient-drift-stepped \{[\s\S]*?\n\}/)?.[0] ?? "";
    expect(stepped).toContain("0% { transform: translate3d(-1.500%, -1.000%, 0) scale(1.0000); }");
    expect(stepped).toContain("50% { transform: translate3d(0.000%, 0.000%, 0) scale(1.0200); }");
    expect(stepped).toContain("100% { transform: translate3d(1.500%, 1.000%, 0) scale(1.0400); }");
    // The sampled points follow CSS ease-in-out (cubic-bezier(0.42, 0, 0.58, 1)).
    const ease = (x: number) => {
      let lo = 0;
      let hi = 1;
      for (let i = 0; i < 60; i++) {
        const t = (lo + hi) / 2;
        const bx = 3 * (1 - t) ** 2 * t * 0.42 + 3 * (1 - t) * t ** 2 * 0.58 + t ** 3;
        if (bx < x) lo = t;
        else hi = t;
      }
      const t = (lo + hi) / 2;
      return 3 * (1 - t) * t ** 2 + t ** 3;
    };
    for (const [, pct, x] of stepped.matchAll(/(\d+)% \{ transform: translate3d\((-?[\d.]+)%/g)) {
      expect(Number(x)).toBeCloseTo(-1.5 + 3 * ease(Number(pct) / 100), 2);
    }
    const rule = css.slice(css.indexOf("[data-friday-frame-cap]:not(.no-motion)"));
    expect(rule).toMatch(
      /animation-name: friday-ambient-drift-stepped;\s*animation-timing-function: steps\(72\);/,
    );
  });
});

describe("the microphone analyser on a high-refresh panel", () => {
  const reads = (hz: number) => {
    let last = 0;
    let count = 0;
    for (let i = 1; i <= hz; i++) {
      const now = 1000 + (i * 1000) / hz;
      if (analyserReadDue(last, now)) {
        last = now;
        count += 1;
      }
    }
    return count;
  };

  it("reads at most about 1000 / ANALYSER_MIN_GAP_MS times a second, and on every frame of a 60 or 75 Hz display", () => {
    expect(reads(60)).toBe(60);
    expect(reads(75)).toBe(75);
    expect(reads(240)).toBeLessThanOrEqual(Math.ceil(1000 / ANALYSER_MIN_GAP_MS));
    expect(reads(240)).toBeGreaterThanOrEqual(60);
    expect(reads(144)).toBeLessThanOrEqual(Math.ceil(1000 / ANALYSER_MIN_GAP_MS));
    // A clock that went backwards (a restarted context) reads at once.
    expect(analyserReadDue(5000, 10)).toBe(true);
  });

  it("keeps the watchdogs on every frame and only skips the read", () => {
    const voice = read("src/lib/friday/voice-audio.ts");
    const loop = voice.slice(voice.indexOf("private loop = (vsyncAt?: number) => {"));
    expect(loop.indexOf("this.watchFrames();")).toBeLessThan(loop.indexOf("analyserReadDue("));
    expect(loop.indexOf("analyserReadDue(")).toBeLessThan(loop.indexOf("getFloatTimeDomainData"));
  });
});

describe("the title strip", () => {
  const strip = read("src/components/friday/TitleStrip.tsx");

  it("keeps the one-second clock in its own memo child, so a tick re-renders only the clock", () => {
    expect(strip).toContain("const TitleClock = memo(function TitleClock()");
    const body = strip.slice(strip.indexOf("export function TitleStrip()"));
    expect(body).not.toContain("onVisibleSecond");
    expect(body).not.toContain("useState");
    expect(body).toContain("<TitleClock />");
  });

  it("shows a live GPU chip beside FPS from the one shared sampler, and none on a PC with no reading", () => {
    const chip = read("src/components/friday/TitleGpuChip.tsx");
    expect(chip).toContain("const TitleGpuChip = memo(function TitleGpuChip()");
    expect(chip).toContain("const gpu = useGpuLive();");
    expect(chip).toContain("if (!gpu.name && gpu.util === null) return null;");
    expect(chip).not.toMatch(/setInterval|onVisibleSecond|onVisibleFrame|systemMetrics/);
    expect(chip).toContain('"title-chip hidden rounded-ctl px-1.5');
    // Loaded after the first paint, like the mode switch, and drawn right after the FPS chip.
    expect(strip).toContain('lazy(() => import("@/components/friday/TitleGpuChip"))');
    expect(strip).not.toContain("use-live-metrics");
    expect(strip.indexOf("<FpsChip />")).toBeLessThan(strip.indexOf("<TitleGpuChip />"));
  });

  it("tones the FPS chip by the reading with the three existing tone classes", () => {
    expect(strip).toContain("const FpsChip = memo(function FpsChip()");
    for (const tone of ["text-accent", "text-warning", "text-destructive"])
      expect(strip).toContain(tone);
    expect(strip).not.toMatch(/fps >= 50/);
  });
});
