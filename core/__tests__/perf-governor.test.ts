/**
 * FRIDAY must stay smooth beside a game and on any PC, without a smaller workload:
 *  - decorative loops hold still while another window is in use (the occlusion check is off for the voice timers), and
 *    the HUD goes on there with fewer frames,
 *  - the page steps its decoration down only after it measured itself missing frames, and back up slowly,
 *  - the AI service runs below normal priority and the window above normal while it is in use,
 *  - the graphics state and the main loop's delay are reported, so "it lags" has a number behind it.
 */
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  getHardwareProfile,
  hudRate,
  resetHardwareProfile,
  setHardwareProfile,
  setOnBattery,
  type HardwareProfile,
} from "../../src/lib/friday/frame-budget";
import { appearanceState } from "../../src/lib/friday/appearance";
import { preferences } from "../../src/lib/friday/preferences";
import { onVisibleFrame, pumpFrameClock, resetFrameClock } from "../../src/lib/friday/frame-clock";
import {
  BAD_TO_STEP_DOWN,
  EARLY_EVERY_MS,
  EARLY_WINDOW_MS,
  GOOD_TO_STEP_UP,
  GOOD_TO_STEP_UP_AFTER_FREEZE,
  MIN_FRAMES,
  UNFOCUSED_CEILING_HZ,
  UNFOCUSED_CLASS,
  createGovernor,
  getPerfStatus,
  hudEasing,
  installPerfGovernor,
  isWorkInFlight,
  setWorkInFlight,
  judgeSample,
} from "../../src/lib/friday/perf-governor";

const require_ = createRequire(import.meta.url);
const root = path.resolve(__dirname, "..", "..");
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");

const smooth = (n = 120) => Array.from({ length: n }, () => 16.7);
const choppy = (n = 120) => Array.from({ length: n }, (_, i) => (i % 5 === 0 ? 80 : 16.7));

describe("judging a frame sample", () => {
  it("calls smooth frames good, hitching frames bad, and too few frames idle", () => {
    expect(judgeSample({ frameMs: smooth(), longTaskMs: [] })).toBe("good");
    expect(judgeSample({ frameMs: choppy(), longTaskMs: [] })).toBe("bad");
    expect(judgeSample({ frameMs: smooth(MIN_FRAMES - 1), longTaskMs: [900] })).toBe("idle");
  });

  it("counts blocking tasks even when the frames look fine", () => {
    expect(judgeSample({ frameMs: smooth(), longTaskMs: [130, 150, 200] })).toBe("bad");
    expect(judgeSample({ frameMs: smooth(), longTaskMs: [450] })).toBe("bad");
    expect(judgeSample({ frameMs: smooth(), longTaskMs: [60, 90] })).toBe("good");
  });
});

describe("the quality tier", () => {
  it("steps down after repeated bad windows, one tier at a time, and never below lean", () => {
    const g = createGovernor();
    for (let i = 0; i < BAD_TO_STEP_DOWN - 1; i++) expect(g.push("bad")).toBe("full");
    expect(g.push("bad")).toBe("balanced");
    for (let i = 0; i < BAD_TO_STEP_DOWN; i++) g.push("bad");
    expect(g.tier()).toBe("lean");
    for (let i = 0; i < 10; i++) g.push("bad");
    expect(g.tier()).toBe("lean");
  });

  it("comes back only after a long smooth stretch, and a blip resets the count; idle changes nothing", () => {
    const g = createGovernor("lean");
    for (let i = 0; i < GOOD_TO_STEP_UP - 1; i++) g.push("good");
    g.push("bad");
    for (let i = 0; i < GOOD_TO_STEP_UP - 1; i++) g.push("good");
    expect(g.tier()).toBe("lean");
    expect(g.push("idle")).toBe("lean");
    expect(g.push("good")).toBe("balanced");
  });

  it("comes back after a short smooth stretch when one freeze alone stepped it down", () => {
    const g = createGovernor();
    expect(g.push("bad", true)).toBe("balanced");
    expect(GOOD_TO_STEP_UP_AFTER_FREEZE).toBeLessThan(GOOD_TO_STEP_UP);
    for (let i = 0; i < GOOD_TO_STEP_UP_AFTER_FREEZE - 1; i++)
      expect(g.push("good")).toBe("balanced");
    expect(g.push("good")).toBe("full");
    // Two slow windows in a row are not a moment: the long return applies.
    g.push("bad");
    expect(g.push("bad")).toBe("balanced");
    for (let i = 0; i < GOOD_TO_STEP_UP - 1; i++) expect(g.push("good")).toBe("balanced");
    expect(g.push("good")).toBe("full");
  });

  it("a PC that copes never leaves the full look", () => {
    const g = createGovernor();
    for (let i = 0; i < 50; i++) g.push(judgeSample({ frameMs: smooth(), longTaskMs: [] }));
    expect(g.tier()).toBe("full");
  });
});

describe("installing it in the page", () => {
  function fakeEnv() {
    const classes = new Set<string>();
    const state = { focused: true, visible: true };
    const listeners: Array<() => void> = [];
    let timer: (() => void) | null = null;
    let sample: number[] = smooth();
    let longs: ((ms: number) => void) | null = null;
    return {
      classes,
      state,
      env: {
        root: {
          classList: {
            add: (c: string) => void classes.add(c),
            remove: (c: string) => void classes.delete(c),
          },
          dataset: {} as Record<string, string | undefined>,
        },
        focused: () => state.focused,
        visible: () => state.visible,
        onFocusChange: (fn: () => void) => {
          listeners.push(fn);
          return () => undefined;
        },
        onLongTask: (fn: (ms: number) => void) => {
          longs = fn;
          return () => undefined;
        },
        sampleFrames: async () => sample,
        setTimer: (fn: () => void) => {
          timer = fn;
          return 1;
        },
        clearTimer: () => undefined,
      },
      focusChanged: () => listeners.forEach((fn) => fn()),
      tick: async () => {
        timer?.();
        await new Promise((r) => setTimeout(r, 0));
      },
      setSample: (frames: number[]) => (sample = frames),
      longTask: (ms: number) => longs?.(ms),
    };
  }

  it("holds the infinite decorative loops while another window is in use and releases them on return", () => {
    const f = fakeEnv();
    const off = installPerfGovernor(f.env);
    expect(f.classes.has(UNFOCUSED_CLASS)).toBe(false);
    f.state.focused = false;
    f.focusChanged();
    expect(f.classes.has(UNFOCUSED_CLASS)).toBe(true);
    f.state.focused = true;
    f.focusChanged();
    expect(f.classes.has(UNFOCUSED_CLASS)).toBe(false);
    off();
  });

  it("steps the decoration down after the page measures itself choppy, and restores everything when removed", async () => {
    const f = fakeEnv();
    const off = installPerfGovernor(f.env);
    f.setSample(choppy());
    for (let i = 0; i < BAD_TO_STEP_DOWN; i++) await f.tick();
    expect(f.classes.has("friday-perf-balanced")).toBe(true);
    off();
    expect(f.classes.has("friday-perf-balanced")).toBe(false);
  });

  it("opens in the balanced tier while the page settles, then returns to the full look", () => {
    const classes = new Set<string>();
    const timers: Array<{ fn: () => void; ms: number }> = [];
    const off = installPerfGovernor(
      {
        root: {
          classList: {
            add: (c: string) => void classes.add(c),
            remove: (c: string) => void classes.delete(c),
          },
          dataset: {},
        },
        focused: () => true,
        visible: () => true,
        onFocusChange: () => () => undefined,
        onLongTask: () => () => undefined,
        sampleFrames: async () => smooth(),
        setTimer: (fn: () => void, ms: number) => timers.push({ fn, ms }),
        clearTimer: () => undefined,
      },
      6000,
    );
    expect(classes.has("friday-perf-balanced")).toBe(true);
    const settle = timers.find((t) => t.ms === 6000);
    expect(settle).toBeTruthy();
    settle?.fn();
    expect(classes.has("friday-perf-balanced")).toBe(false);
    off();
  });

  it("starts lean on a two-core PC and balanced on a four-core PC, before any card report", () => {
    const two = fakeEnv();
    const offTwo = installPerfGovernor({ ...two.env, hardware: () => ({ cores: 2 }) });
    expect(two.classes.has("friday-perf-lean")).toBe(true);
    offTwo();
    const four = fakeEnv();
    const offFour = installPerfGovernor({ ...four.env, hardware: () => ({ cores: 4 }) });
    expect(four.classes.has("friday-perf-balanced")).toBe(true);
    offFour();
  });

  it("steps down on the first freeze of a visible window, not after two", async () => {
    const f = fakeEnv();
    const off = installPerfGovernor(f.env);
    f.setSample([...smooth(), 1800]);
    await f.tick();
    expect(f.classes.has("friday-perf-balanced")).toBe(true);
    off();
  });

  it("does not step down at once for a long task while a run is in flight, and does after it", async () => {
    const f = fakeEnv();
    let working = true;
    const off = installPerfGovernor({ ...f.env, working: () => working, now: () => 100_000 });
    await f.tick();
    f.longTask(900);
    expect(f.classes.has("friday-perf-balanced")).toBe(false);
    working = false;
    f.longTask(900);
    expect(f.classes.has("friday-perf-balanced")).toBe(true);
    off();
  });

  it("the page reads the run flag the live model sets", () => {
    setWorkInFlight(true);
    expect(isWorkInFlight()).toBe(true);
    setWorkInFlight(false);
    expect(isWorkInFlight()).toBe(false);
    const src = fs.readFileSync(path.resolve("src/lib/friday/perf-governor.ts"), "utf8");
    expect(src).toContain("working: isWorkInFlight,");
    const live = fs.readFileSync(path.resolve("src/lib/friday/use-friday-live.ts"), "utf8");
    expect(live).toMatch(/setWorkInFlight\(/);
    // Cleared by the one store when its last reader leaves: two readers can never clear each other's flag.
    expect(live.match(/setWorkInFlight\(/g)).toHaveLength(2);
    expect(live).toMatch(/The last reader left[^\n]*\n\s*setWorkInFlight\(false\);/);
  });

  it("pauses longer between samples in the first minute after boot (12 s) than after it (10 s)", async () => {
    const delays: number[] = [];
    const fns: Array<() => void> = [];
    let clock = 0;
    const f = fakeEnv();
    const off = installPerfGovernor({
      ...f.env,
      now: () => clock,
      setTimer: (fn: () => void, ms: number) => {
        delays.push(ms);
        fns.push(fn);
        return 1;
      },
    });
    expect(delays[0]).toBe(EARLY_EVERY_MS);
    expect(EARLY_EVERY_MS).toBeGreaterThan(10_000);
    clock = EARLY_WINDOW_MS + 1000;
    fns[0]?.();
    await new Promise((r) => setTimeout(r, 0));
    expect(delays[1]).toBe(10_000);
    off();
  });

  it("steps the HUD to 30 while another window is in use or the PC is on battery, and gives the panel its rate back", () => {
    const f = fakeEnv();
    const style = new Map<string, string>();
    const root = {
      ...f.env.root,
      style: {
        setProperty: (k: string, v: string) => void style.set(k, v),
        removeProperty: (k: string) => style.delete(k),
      },
    };
    const off = installPerfGovernor({ ...f.env, root });
    expect(root.dataset["hudRate"]).toBeUndefined();
    f.state.focused = false;
    f.focusChanged();
    expect(root.dataset["hudRate"]).toBe("30");
    for (const name of ["breathe", "glow", "dot", "sweep"])
      expect(style.get(`--hud-ease-${name}`)).toMatch(/^linear\(/);
    f.state.focused = true;
    f.focusChanged();
    expect(root.dataset["hudRate"]).toBeUndefined();
    setOnBattery(true);
    expect(root.dataset["hudRate"]).toBe("30");
    setOnBattery(false);
    expect(root.dataset["hudRate"]).toBeUndefined();
    setOnBattery(true);
    off();
    expect(root.dataset["hudRate"]).toBeUndefined();
    setOnBattery(false);
  });

  it("changes no tier for slow frames that a busy page explains, and does for the same frames without it", async () => {
    // Every fifth frame is 80 ms late; `ends` places them on the clock.
    const frames = choppy();
    let at = 0;
    const times = frames.map((ms) => (at += ms));
    const page = (tasks: boolean) => {
      const f = fakeEnv();
      let long: (ms: number, start?: number) => void = () => undefined;
      const env = {
        ...f.env,
        onLongTask: (fn: (ms: number, start?: number) => void) => ((long = fn), () => undefined),
        sampleFrames: async (_ms: number, ends: number[]) => {
          ends.push(...times);
          if (tasks) frames.forEach((ms, i) => ms > 40 && long(70, (times[i] as number) - 75));
          return frames;
        },
      };
      return { f, env };
    };
    const busy = page(true);
    const offBusy = installPerfGovernor(busy.env);
    for (let i = 0; i < BAD_TO_STEP_DOWN + 2; i++) await busy.f.tick();
    expect(busy.f.classes.size).toBe(0);
    offBusy();
    const slow = page(false);
    const offSlow = installPerfGovernor(slow.env);
    for (let i = 0; i < BAD_TO_STEP_DOWN; i++) await slow.f.tick();
    expect(slow.f.classes.has("friday-perf-balanced")).toBe(true);
    offSlow();
  });

  it("holds the look during a run, whatever the window measures, and judges again after it", async () => {
    const f = fakeEnv();
    let working = true;
    const off = installPerfGovernor({ ...f.env, working: () => working });
    f.setSample(choppy());
    for (let i = 0; i < BAD_TO_STEP_DOWN + 3; i++) await f.tick();
    expect(f.classes.size).toBe(0);
    working = false;
    for (let i = 0; i < BAD_TO_STEP_DOWN; i++) await f.tick();
    expect(f.classes.has("friday-perf-balanced")).toBe(true);
    off();
  });

  it("draws the HUD 15 times a second where the processor draws the window, 30 on a lean page", () => {
    const now = { software: false, focused: true, onBattery: false, tier: "full" as const };
    expect(hudRate(now)).toBe(0);
    expect(hudRate({ ...now, tier: "balanced" })).toBe(0);
    expect(hudRate({ ...now, tier: "lean" })).toBe(30);
    expect(hudRate({ ...now, focused: false })).toBe(30);
    expect(hudRate({ ...now, software: true, focused: false })).toBe(15);
    // The eased loops get one tread per frame of half a period.
    const treads = (rate: 15 | 30) =>
      Object.values(hudEasing(rate)).map((css) => css.split(", ").length);
    expect(treads(30)).toEqual([64, 42, 30, 102]);
    expect(treads(15)).toEqual([32, 21, 15, 51]);
  });

  it("does not measure a window nobody is looking at", async () => {
    const f = fakeEnv();
    installPerfGovernor(f.env);
    f.state.focused = false;
    f.setSample(choppy());
    for (let i = 0; i < 6; i++) await f.tick();
    expect(f.classes.has("friday-perf-balanced")).toBe(false);
  });
});

describe("the hardware profile, the first minute and the frame ceilings", () => {
  function pageLike(over: Record<string, unknown> = {}) {
    const classes = new Set<string>();
    const dataset: Record<string, string | undefined> = {};
    const state = { focused: true, visible: true };
    const focusListeners: Array<() => void> = [];
    const timers: Array<() => void> = [];
    const sampled: number[] = [];
    let frames: number[] = smooth();
    let boot: (() => void) | null = null;
    let route: (() => void) | null = null;
    let routeInSample = false;
    return {
      classes,
      dataset,
      state,
      sampled,
      timers,
      setFrames: (next: number[]) => (frames = next),
      finishBoot: () => boot?.(),
      /** A screen change that lands inside the next sample windows. */
      changeRouteDuringSamples: (on: boolean) => (routeInSample = on),
      blur: () => {
        state.focused = false;
        focusListeners.forEach((fn) => fn());
      },
      focus: () => {
        state.focused = true;
        focusListeners.forEach((fn) => fn());
      },
      round: async () => {
        timers.at(-1)?.();
        await new Promise((r) => setTimeout(r, 0));
      },
      env: {
        root: {
          classList: {
            add: (c: string) => void classes.add(c),
            remove: (c: string) => void classes.delete(c),
          },
          dataset,
        },
        focused: () => state.focused,
        visible: () => state.visible,
        onFocusChange: (fn: () => void) => {
          focusListeners.push(fn);
          return () => undefined;
        },
        onLongTask: () => () => undefined,
        sampleFrames: async () => {
          sampled.push(1);
          if (routeInSample) route?.();
          return frames;
        },
        whenBootDone: (fn: () => void) => {
          boot = fn;
          return () => undefined;
        },
        onRouteChange: (fn: () => void) => {
          route = fn;
          return () => undefined;
        },
        setTimer: (fn: () => void) => timers.push(fn),
        clearTimer: () => undefined,
        ...over,
      },
    };
  }
  const profile = (over: Record<string, unknown> = {}): NonNullable<HardwareProfile> =>
    ({
      id: "small-pc",
      tier: "balanced",
      floor: "full",
      frameCapHz: 60,
      blur: "reduced",
      dprCap: 1.5,
      character: "balanced",
      reason: "small PC",
      ...over,
    }) as NonNullable<HardwareProfile>;
  const settled = () => new Promise((r) => setTimeout(r, 0));

  afterEach(() => {
    resetHardwareProfile();
    resetFrameClock();
  });

  it("starts in the profile's tier with its reason and applies its frame cap to the decorative jobs", async () => {
    const f = pageLike({ probeGpu: async () => ({ accelerated: true, profile: profile() }) });
    const off = installPerfGovernor(f.env as never, 0);
    await settled();
    expect(f.classes.has("friday-perf-balanced")).toBe(true);
    expect(getPerfStatus().text).toBe("Visual effects: balanced (small PC)");
    expect(getHardwareProfile()?.frameCapHz).toBe(60);
    let decorative = 0;
    onVisibleFrame(() => (decorative += 1), { decorative: true });
    for (let i = 1; i <= 240; i++) pumpFrameClock(1000 + (i * 1000) / 240);
    expect(decorative).toBeGreaterThanOrEqual(59);
    expect(decorative).toBeLessThanOrEqual(61);
    off();
  });

  it("follows a later push: lean when the PC goes weaker, and back to full when the profile says so", async () => {
    const f = pageLike({
      probeGpu: async () => ({
        accelerated: true,
        profile: profile({ tier: "full", id: "high", reason: "graphics card in use" }),
      }),
    });
    const off = installPerfGovernor(f.env as never, 0);
    await settled();
    expect(f.classes.has("friday-perf-balanced")).toBe(false);
    setHardwareProfile(profile({ id: "battery-saver", tier: "balanced", reason: "battery saver" }));
    expect(f.classes.has("friday-perf-balanced")).toBe(true);
    expect(getPerfStatus().reason).toBe("battery saver");
    setHardwareProfile(
      profile({ id: "software", tier: "lean", floor: "lean", reason: "graphics card not used" }),
    );
    expect(f.classes.has("friday-perf-lean")).toBe(true);
    setHardwareProfile(profile({ tier: "full", id: "high", reason: "graphics card in use" }));
    expect(f.classes.has("friday-perf-lean")).toBe(false);
    expect(f.classes.has("friday-perf-balanced")).toBe(false);
    off();
  });

  it("releases only the tier the profile held: a tier the page measured itself stays", async () => {
    const f = pageLike({ probeGpu: async () => ({ accelerated: true, profile: profile() }) });
    const off = installPerfGovernor(f.env as never, 0);
    await settled();
    f.finishBoot();
    f.setFrames(choppy());
    for (let i = 0; i < BAD_TO_STEP_DOWN; i++) await f.round();
    expect(f.classes.has("friday-perf-lean")).toBe(true);
    setHardwareProfile(profile({ tier: "full", id: "high", reason: "graphics card in use" }));
    expect(f.classes.has("friday-perf-lean")).toBe(true);
    off();
  });

  it("makes the window follow software drawing as well as the stored toggle, and gives it back when removed", async () => {
    const f = pageLike({
      probeGpu: async () => ({
        accelerated: true,
        drawing: "software",
        profile: profile({
          id: "software",
          tier: "lean",
          floor: "lean",
          reason: "graphics card not used",
        }),
      }),
    });
    const off = installPerfGovernor(f.env as never, 0);
    await settled();
    const prefs = preferences.getSnapshot();
    expect(appearanceState(prefs).classes["no-gpu"]).toBe(true);
    expect(prefs.toggles["gpuRender"]).not.toBe(false);
    off();
    expect(appearanceState(preferences.getSnapshot()).classes["no-gpu"]).toBe(false);
  });

  it("does not measure the page before the boot screen has gone, then samples once it has", async () => {
    const f = pageLike();
    const off = installPerfGovernor(f.env as never, 0);
    f.setFrames(choppy());
    for (let i = 0; i < 4; i++) await f.round();
    expect(f.sampled.length).toBe(0);
    expect(f.classes.has("friday-perf-balanced")).toBe(false);
    f.finishBoot();
    await f.round();
    expect(f.sampled.length).toBe(1);
    off();
  });

  it("counts a window that held a screen change as neither bad nor good", async () => {
    const f = pageLike();
    const off = installPerfGovernor(f.env as never, 0);
    f.finishBoot();
    f.setFrames(choppy());
    f.changeRouteDuringSamples(true);
    for (let i = 0; i < BAD_TO_STEP_DOWN + 2; i++) await f.round();
    expect(f.classes.has("friday-perf-balanced")).toBe(false);
    f.changeRouteDuringSamples(false);
    // The same choppy page, measured in windows without a screen change, still steps down: thresholds are unchanged.
    for (let i = 0; i < BAD_TO_STEP_DOWN; i++) await f.round();
    expect(f.classes.has("friday-perf-balanced")).toBe(true);
    off();
  });

  it("lowers the decorative frame ceiling while another window is in use, and never touches the samplers", () => {
    const f = pageLike();
    const off = installPerfGovernor(f.env as never, 0);
    let decorative = 0;
    let free = 0;
    onVisibleFrame(() => (decorative += 1), { decorative: true });
    onVisibleFrame(() => (free += 1));
    f.blur();
    for (let i = 1; i <= 240; i++) pumpFrameClock(1000 + (i * 1000) / 240);
    expect(free).toBe(240);
    expect(decorative).toBeGreaterThanOrEqual(UNFOCUSED_CEILING_HZ - 1);
    expect(decorative).toBeLessThanOrEqual(UNFOCUSED_CEILING_HZ + 1);
    f.focus();
    decorative = 0;
    for (let i = 1; i <= 240; i++) pumpFrameClock(5000 + (i * 1000) / 240);
    expect(decorative).toBe(240);
    f.blur();
    off();
    decorative = 0;
    for (let i = 1; i <= 240; i++) pumpFrameClock(9000 + (i * 1000) / 240);
    expect(decorative).toBe(240);
  });

  it("keeps the blur steady while the page settles, and only then lets the balanced tier shrink it", () => {
    const f = pageLike();
    const off = installPerfGovernor(f.env as never, 6000);
    expect(f.classes.has("friday-perf-balanced")).toBe(true);
    expect(f.dataset["fridaySettling"]).toBe("on");
    f.timers.find(Boolean)?.();
    off();
    expect(f.dataset["fridaySettling"]).toBeUndefined();
  });
});

describe("the style rules", () => {
  const css = read("src/styles.css");

  it("pauses only loops that never end when another window is in use, so a reveal is never left half-drawn", () => {
    const block = css.slice(css.indexOf("html.friday-unfocused body::before"));
    const selectors = block.slice(0, block.indexOf("{"));
    expect(selectors).toContain(".animate-spin");
    // FRIDAY may be at work in full view on the second screen: the HUD keeps moving there, stepped.
    expect(selectors).not.toMatch(/\.(?:orb-|circuit-(?:flow|live)|node-glow|pulse-dot)/);
    expect(css).not.toMatch(/html\.friday-unfocused \*[,\s{]/);
  });

  it("only steps the decoration down under the tier classes, and keeps spinners alive", () => {
    expect(css).toContain("html.friday-perf-balanced body::before");
    expect(css).toContain("html.friday-perf-lean *:not(.animate-spin)");
    expect(read("src/components/friday/AppShell.tsx")).toContain("installPerfGovernor()");
  });
});

describe("process priority", () => {
  const prio = require_("../../electron/process-priority.cjs") as {
    createPriorityManager: (o: Record<string, unknown>) => {
      enabled: boolean;
      lowerKernel: (pid: number) => boolean;
      setUiFocus: (f: boolean) => boolean;
    };
    uiPids: (m: unknown, own?: number) => number[];
  };
  const fakeOs = (calls: Array<[number, number]>, fail = false) => ({
    constants: {
      priority: { PRIORITY_BELOW_NORMAL: 10, PRIORITY_NORMAL: 0, PRIORITY_ABOVE_NORMAL: -7 },
    },
    setPriority: (pid: number, level: number) => {
      if (fail) throw new Error("access denied");
      calls.push([pid, level]);
    },
  });
  const metrics = [
    { pid: 11, type: "Browser" },
    { pid: 12, type: "GPU" },
    { pid: 13, type: "Tab" },
    { pid: 14, type: "Utility" },
  ];

  it("runs the AI service below normal and the window above normal only while it is in use (Windows)", () => {
    const calls: Array<[number, number]> = [];
    const m = prio.createPriorityManager({
      osModule: fakeOs(calls),
      platform: "win32",
      env: {},
      getMetrics: () => metrics,
      schedule: (fn: () => void) => fn(),
    });
    expect(m.lowerKernel(99)).toBe(true);
    expect(calls).toContainEqual([99, 10]);
    m.setUiFocus(true);
    for (const pid of [11, 12, 13]) expect(calls).toContainEqual([pid, -7]);
    expect(calls.some(([pid]) => pid === 14)).toBe(false);
    calls.length = 0;
    m.setUiFocus(false);
    for (const pid of [11, 12, 13]) expect(calls).toContainEqual([pid, 0]);
  });

  it("leaves the CI harnesses alone (readiness and boot self-test) so the gate stays deterministic", () => {
    const calls: Array<[number, number]> = [];
    for (const env of [{ FRIDAY_READINESS: "1" }, { FRIDAY_BOOT_SELFTEST: "1" }]) {
      const m = prio.createPriorityManager({
        osModule: fakeOs(calls),
        platform: "win32",
        env,
        getMetrics: () => metrics,
      });
      expect(m.enabled).toBe(false);
      expect(m.lowerKernel(9)).toBe(false);
      expect(m.setUiFocus(true)).toBe(false);
    }
    expect(calls).toEqual([]);
  });

  it("does nothing off Windows or when FRIDAY_PRIORITY=0, and survives a refused call", () => {
    const calls: Array<[number, number]> = [];
    const linux = prio.createPriorityManager({
      osModule: fakeOs(calls),
      platform: "linux",
      env: {},
    });
    expect(linux.lowerKernel(1)).toBe(false);
    const off = prio.createPriorityManager({
      osModule: fakeOs(calls),
      platform: "win32",
      env: { FRIDAY_PRIORITY: "0" },
    });
    expect(off.lowerKernel(1)).toBe(false);
    expect(calls).toEqual([]);
    const denied = prio.createPriorityManager({
      osModule: fakeOs([], true),
      platform: "win32",
      env: {},
      getMetrics: () => metrics,
      schedule: (fn: () => void) => fn(),
    });
    expect(denied.lowerKernel(5)).toBe(false);
    expect(denied.setUiFocus(true)).toBe(false);
  });

  it("is wired: kernel lowered after it starts, window focus raises it, nothing else is touched", () => {
    const main = read("electron/main.cjs");
    expect(main).toContain("priority.lowerKernel(kernel.pid)");
    // From the spawn, before any /health answer: its imports are the heaviest part of the boot and must not take a core
    // from the window; an adopted kernel gets the same idempotent call once it answers.
    expect(main.indexOf("priority.lowerKernel(kernel.pid)")).toBeLessThan(
      main.indexOf('noteStartup("kernel-ready")'),
    );
    expect(main.lastIndexOf("priority.lowerKernel(kernel.pid)")).toBeGreaterThan(
      main.indexOf('noteStartup("kernel-ready")'),
    );
    // Focus, blur, show and restore are one settled call (appVisibility.createTrailingCall) that raises or lowers the
    // window from the state it is in when the burst is over.
    expect(main).toContain('win.on("focus", () => settleWindow.call())');
    expect(main).toContain('win.on("blur", () => settleWindow.call())');
    expect(main).toContain("priority.setUiFocus(active);");
    expect(main).toContain("active = win.isVisible() && !win.isMinimized() && win.isFocused();");
    expect(prio.uiPids(metrics, 7).sort((a, b) => a - b)).toEqual([7, 11, 12, 13]);
  });
});

describe("graphics state and loop delay", () => {
  const gpu = require_("../../electron/gpu-status.cjs") as {
    summarizeGpu: (
      s: unknown,
      o?: { softwareMode?: boolean },
    ) => { accelerated: boolean | null; text: string };
  };
  const lag = require_("../../electron/loop-lag.cjs") as {
    createLoopLag: (o: Record<string, unknown>) => {
      start: (ms?: number) => boolean;
      read: () => { p99Ms: number; maxMs: number };
      stop: () => void;
    };
  };

  it("says in plain words whether the card draws the window, and why not", () => {
    const on = gpu.summarizeGpu({ gpu_compositing: "enabled_on", rasterization: "enabled_on" });
    expect(on.accelerated).toBe(true);
    expect(on.text).toContain("card in use");
    const soft = gpu.summarizeGpu({ gpu_compositing: "disabled_software" });
    expect(soft.accelerated).toBe(false);
    expect(soft.text).toContain("software");
    const held = gpu.summarizeGpu({}, { softwareMode: true });
    expect(held.accelerated).toBe(false);
    expect(held.text).toContain("software drawing");
    expect(held.text).toContain("tries the card again");
    expect(gpu.summarizeGpu(null).accelerated).toBeNull();
    expect(read("electron/main.cjs")).toContain("gpuStatus.describeGpu(app.getGPUFeatureStatus()");
  });

  it("reports the main loop's delay in milliseconds and is published with the system metrics", () => {
    const histogram = {
      enable: () => undefined,
      disable: () => undefined,
      reset: () => undefined,
      percentile: () => 180e6,
      max: 400e6,
    };
    const l = lag.createLoopLag({ perfHooks: { monitorEventLoopDelay: () => histogram } });
    expect(l.read()).toEqual({ p99Ms: 0, maxMs: 0 });
    expect(l.start(1_000_000)).toBe(true);
    expect(l.read()).toEqual({ p99Ms: 180, maxMs: 400 });
    l.stop();
    expect(read("electron/system-monitor.cjs")).toContain("loopLagP99Ms");
  });
});

describe("hybrid graphics: the adapter in use is reported and a sleeping discrete card is named", () => {
  const gpu = require_("../../electron/gpu-status.cjs") as {
    hybridVerdict: (a: unknown[], active?: unknown) => { integratedActive: boolean; note: string };
    describeGpu: (
      s: unknown,
      i: unknown,
      o?: unknown,
    ) => { integratedActive: boolean; discreteAvailable: string; text: string };
  };
  const intel = { vendor: "Intel", device: "UHD Graphics 630", active: true };
  const nvidia = { vendor: "NVIDIA", device: "GeForce RTX 3060", active: false };

  it("flags integrated graphics drawing while a discrete NVIDIA card is present", () => {
    const v = gpu.hybridVerdict([intel, nvidia]);
    expect(v.integratedActive).toBe(true);
    expect(String(v.note)).toContain("NVIDIA GeForce RTX 3060");
    expect(
      gpu.hybridVerdict([
        { ...nvidia, active: true },
        { ...intel, active: false },
      ]).integratedActive,
    ).toBe(false);
    expect(gpu.hybridVerdict([intel]).integratedActive).toBe(false);
    expect(
      gpu.hybridVerdict([intel, { vendor: "Microsoft", device: "Basic Render Driver" }])
        .integratedActive,
    ).toBe(false);
  });

  it("the Window graphics report carries it, and says nothing new on a single-card PC", () => {
    const status = { gpu_compositing: "enabled" };
    const two = gpu.describeGpu(status, {
      gpuDevice: [
        { vendorId: 32902, deviceString: "UHD Graphics 630", active: true },
        { vendorId: 4318, deviceString: "GeForce RTX 3060" },
      ],
    });
    expect(two.integratedActive).toBe(true);
    expect(two.discreteAvailable).toBe("NVIDIA GeForce RTX 3060");
    expect(String(two.text)).toContain("not used for the window");
    const one = gpu.describeGpu(status, {
      gpuDevice: [{ vendorId: 4318, deviceString: "RTX", active: true }],
    });
    expect(one.integratedActive).toBe(false);
    expect(String(one.text)).not.toContain("not used for the window");
  });
});
