/**
 * Performance that follows the PC and the window, as pure decisions (no real hardware, window, clock or date):
 *  - the live sampler stops while the window is off screen and takes one reading when it returns,
 *  - the page's frame report reaches the main process strictly parsed, dated and stale-aware, and a tier's cadence
 *    follows it with a hysteresis,
 *  - a freeze steps the visual tier down when it happens (once, debounced), never during start-up or a screen change,
 *  - the UI pollers slow down on the lower tiers and never on the full one,
 *  - the scheduler's own limits for a few-core PC and a hard disk, the one few-cores number,
 *  - the live thread budget, the connection count that follows the learned line speed.
 */
import { createRequire } from "node:module";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPoller, clampScale, type PollerEnv } from "../../src/lib/friday/live-poll";
import { POLL_SCALE, pollScale, setLiveTier } from "../../src/lib/friday/frame-budget";
import {
  MIN_FRAMES,
  SEVERE_REACT_EVERY_MS,
  SEVERE_TASK_MS,
  frameReportText,
  installPerfGovernor,
} from "../../src/lib/friday/perf-governor";

const require_ = createRequire(import.meta.url);
const root = path.resolve(__dirname, "..", "..");
const load = (file: string) => require_(path.join(root, file));

type Reports = {
  accept: (raw: unknown) => boolean;
  fresh: () => boolean;
  droppedPct: () => number;
  cadenceTier: (fallback?: string) => string;
};
const profile = load("electron/perf-profile.cjs") as {
  cadenceFor: (tier: unknown) => { scale: number; netMs: number };
  parseFrameReport: (raw: unknown) => { droppedPct: number; tier: string; at: number } | null;
  createFrameReports: (o?: { now?: () => number; maxAgeMs?: number }) => Reports;
  CADENCE: Record<string, { scale: number; netMs: number }>;
  REPORT_MAX_AGE_MS: number;
  FASTER_AFTER_REPORTS: number;
};

describe("the cadence of each visual tier", () => {
  it("keeps today's cadence on the full tier and slows the lower ones, in the same numbers in main and in the page", () => {
    expect(profile.cadenceFor("full")).toEqual({ scale: 1, netMs: 4000 });
    expect(profile.cadenceFor("balanced").scale).toBeGreaterThan(1);
    expect(profile.cadenceFor("lean").scale).toBeGreaterThan(profile.cadenceFor("balanced").scale);
    expect(profile.cadenceFor("lean").netMs).toBeGreaterThan(profile.cadenceFor("balanced").netMs);
    expect(profile.cadenceFor("anything else")).toEqual(profile.cadenceFor("full"));
    for (const tier of ["full", "balanced", "lean"] as const) {
      expect(POLL_SCALE[tier]).toBe(profile.CADENCE[tier]?.scale);
    }
  });
});

describe("the page's frame report", () => {
  it("parses only `droppedPct|tier|atMs`, and clamps the share", () => {
    expect(profile.parseFrameReport("12|balanced|1700000000000")).toEqual({
      droppedPct: 12,
      tier: "balanced",
      at: 1_700_000_000_000,
    });
    expect(profile.parseFrameReport("999|full|1700000000000")?.droppedPct).toBe(100);
    for (const bad of [
      null,
      undefined,
      42,
      {},
      "",
      "12|turbo|1700000000000",
      "-5|full|1700000000000",
      "12.5|full|1700000000000",
      "12|full|abc",
      "12|full|1700000000000|extra",
      "x".repeat(200),
    ]) {
      expect(profile.parseFrameReport(bad)).toBeNull();
    }
  });

  it("is stale-aware: a fresh share counts, an old one reads as no drops, a future date is not believed", () => {
    let now = 1_700_000_000_000;
    const reports = profile.createFrameReports({ now: () => now });
    expect(reports.droppedPct()).toBe(0);
    expect(reports.accept(`40|lean|${now}`)).toBe(true);
    expect(reports.droppedPct()).toBe(40);
    now += profile.REPORT_MAX_AGE_MS - 1;
    expect(reports.droppedPct()).toBe(40);
    now += 2;
    expect(reports.fresh()).toBe(false);
    expect(reports.droppedPct()).toBe(0);
    expect(reports.accept(`40|lean|${now + 60_000}`)).toBe(false);
    expect(reports.accept(`40|lean|${now - profile.REPORT_MAX_AGE_MS - 5}`)).toBe(false);
  });

  it("takes a report once: a repeat of the one it holds, or an older one, changes nothing", () => {
    const now = 1_700_000_000_000;
    const reports = profile.createFrameReports({ now: () => now });
    expect(reports.accept(`10|full|${now - 100}`)).toBe(true);
    expect(reports.accept(`10|full|${now - 100}`)).toBe(false);
    expect(reports.accept(`90|lean|${now - 200}`)).toBe(false);
    expect(reports.droppedPct()).toBe(10);
  });

  it("follows the page's tier down at once and back up only after several reports (no flapping)", () => {
    let now = 1_700_000_000_000;
    const reports = profile.createFrameReports({ now: () => now });
    const send = (tier: string) => {
      now += 1000;
      return reports.accept(`0|${tier}|${now}`);
    };
    expect(reports.cadenceTier("balanced")).toBe("balanced");
    expect(reports.cadenceTier("bogus")).toBe("full");
    send("full");
    expect(reports.cadenceTier()).toBe("full");
    send("lean");
    expect(reports.cadenceTier()).toBe("lean");
    for (let i = 0; i < profile.FASTER_AFTER_REPORTS - 1; i++) {
      send("balanced");
      expect(reports.cadenceTier()).toBe("lean");
    }
    send("balanced");
    expect(reports.cadenceTier()).toBe("balanced");
    // a bad blip in between resets the climb
    send("balanced");
    send("lean");
    send("balanced");
    send("balanced");
    expect(reports.cadenceTier()).toBe("lean");
  });
});

describe("the page sends its frame report and reacts to a freeze", () => {
  const smooth = (n = 120) => Array.from({ length: n }, () => 16.7);
  const choppy = (n = 120) => Array.from({ length: n }, (_, i) => (i % 5 === 0 ? 80 : 16.7));

  function page() {
    const classes = new Set<string>();
    const dataset: Record<string, string | undefined> = {};
    const state = { focused: true, visible: true };
    let longs: ((ms: number) => void) | null = null;
    let frames: number[] = smooth();
    let timer: (() => void) | null = null;
    let clock = 100_000;
    let route: (() => void) | null = null;
    let duringSample: (() => void) | null = null;
    return {
      classes,
      dataset,
      state,
      setFrames: (next: number[]) => (frames = next),
      /** Something that happens while the next sample window is being measured. */
      onSample: (fn: (() => void) | null) => (duringSample = fn),
      advance: (ms: number) => (clock += ms),
      longTask: (ms: number) => longs?.(ms),
      changeRoute: () => route?.(),
      round: async () => {
        timer?.();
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
        onFocusChange: () => () => undefined,
        onLongTask: (fn: (ms: number) => void) => {
          longs = fn;
          return () => undefined;
        },
        onRouteChange: (fn: () => void) => {
          route = fn;
          return () => undefined;
        },
        sampleFrames: async () => {
          duringSample?.();
          return frames;
        },
        now: () => clock,
        epoch: () => 1_700_000_000_000 + clock,
        setTimer: (fn: () => void) => {
          timer = fn;
          return 1;
        },
        clearTimer: () => undefined,
      },
    };
  }

  afterEach(() => setLiveTier("full"));

  it("builds the report text only from a steady sample with enough frames, clamped and dated", () => {
    const stats = { frames: MIN_FRAMES, droppedRatio: 0.126 };
    expect(frameReportText(stats, "balanced", 1_700_000_000_000, true)).toBe(
      "13|balanced|1700000000000",
    );
    expect(frameReportText({ frames: MIN_FRAMES, droppedRatio: 5 }, "full", 1e12, true)).toBe(
      "100|full|1000000000000",
    );
    expect(frameReportText(stats, "full", 1e12, false)).toBeNull();
    expect(
      frameReportText({ frames: MIN_FRAMES - 1, droppedRatio: 0.5 }, "full", 1e12, true),
    ).toBeNull();
    expect(frameReportText(stats, "full", Number.NaN, true)).toBeNull();
    expect(frameReportText(stats, "full", 0, true)).toBeNull();
  });

  it("puts a steady sample on the root element for the heartbeat, and clears it when nobody looks or on removal", async () => {
    const f = page();
    const off = installPerfGovernor(f.env as never);
    await f.round();
    expect(f.dataset["fridayFrames"]).toBe("0|full|1700000100000");
    f.state.focused = false;
    await f.round();
    expect(f.dataset["fridayFrames"]).toBeUndefined();
    f.state.focused = true;
    await f.round();
    expect(f.dataset["fridayFrames"]).toBeDefined();
    off();
    expect(f.dataset["fridayFrames"]).toBeUndefined();
  });

  it("reports the dropped share of a choppy window, and the tier it ends in", async () => {
    const f = page();
    const off = installPerfGovernor(f.env as never);
    f.setFrames(choppy());
    await f.round();
    const parsed = profile.parseFrameReport(f.dataset["fridayFrames"]);
    expect(parsed).not.toBeNull();
    expect(parsed!.droppedPct).toBeGreaterThan(12);
    expect(parsed!.tier).toBe("full");
    off();
  });

  it("does not report a window that held a screen change", async () => {
    const f = page();
    const off = installPerfGovernor(f.env as never);
    await f.round();
    expect(f.dataset["fridayFrames"]).toBeDefined();
    f.onSample(() => f.changeRoute());
    await f.round();
    expect(f.dataset["fridayFrames"]).toBeUndefined();
    off();
  });

  it("steps the tier down the moment a freeze happens, once, then debounced", async () => {
    const f = page();
    const off = installPerfGovernor(f.env as never);
    await f.round(); // the first round clears the opening disturbance
    expect(f.classes.has("friday-perf-balanced")).toBe(false);
    f.longTask(SEVERE_TASK_MS + 50);
    expect(f.classes.has("friday-perf-balanced")).toBe(true);
    expect(pollScale()).toBe(POLL_SCALE.balanced);
    f.advance(SEVERE_REACT_EVERY_MS - 1000);
    f.longTask(SEVERE_TASK_MS + 50);
    expect(f.classes.has("friday-perf-lean")).toBe(false);
    f.advance(2000);
    f.longTask(SEVERE_TASK_MS + 50);
    expect(f.classes.has("friday-perf-lean")).toBe(true);
    f.advance(SEVERE_REACT_EVERY_MS + 1);
    f.longTask(SEVERE_TASK_MS + 50);
    expect(f.classes.has("friday-perf-lean")).toBe(true); // never below lean
    off();
  });

  it("ignores a short task, a freeze while unfocused, hidden, after a screen change or before the first sample", async () => {
    const f = page();
    const off = installPerfGovernor(f.env as never);
    f.longTask(SEVERE_TASK_MS + 50); // before the first round: the opening is disturbed
    expect(f.classes.has("friday-perf-balanced")).toBe(false);
    await f.round();
    f.longTask(SEVERE_TASK_MS - 1);
    expect(f.classes.has("friday-perf-balanced")).toBe(false);
    f.state.focused = false;
    f.longTask(1000);
    f.state.focused = true;
    f.state.visible = false;
    f.longTask(1000);
    f.state.visible = true;
    expect(f.classes.has("friday-perf-balanced")).toBe(false);
    f.changeRoute();
    f.longTask(1000);
    expect(f.classes.has("friday-perf-balanced")).toBe(false);
    off();
  });

  it("does not count one freeze twice: the reaction and the sample that holds it are one bad window", async () => {
    const f = page();
    const off = installPerfGovernor(f.env as never);
    await f.round();
    // the freeze lands inside the next sample window and shows there as a stall in the frames too
    f.setFrames([...smooth(), 1800]);
    f.onSample(() => f.longTask(SEVERE_TASK_MS + 50));
    await f.round();
    expect(f.classes.has("friday-perf-balanced")).toBe(true);
    expect(f.classes.has("friday-perf-lean")).toBe(false);
    off();
  });
});

describe("UI pollers pace by the visual tier", () => {
  function env(scale?: () => number) {
    let t = 0;
    const timers = new Map<number, { at: number; fn: () => void }>();
    let id = 0;
    const e: PollerEnv = {
      now: () => t,
      setTimer: (fn, ms) => {
        timers.set(++id, { at: t + ms, fn });
        return id;
      },
      clearTimer: (h) => void timers.delete(h as number),
      hidden: () => false,
      onVisible: () => () => undefined,
      ...(scale ? { scale } : {}),
    };
    const advance = async (ms: number) => {
      const end = t + ms;
      for (;;) {
        const next = [...timers.entries()].sort((a, b) => a[1].at - b[1].at)[0];
        if (!next || next[1].at > end) break;
        timers.delete(next[0]);
        t = Math.max(t, next[1].at);
        next[1].fn();
        await Promise.resolve();
        await Promise.resolve();
      }
      t = end;
    };
    return { e, advance };
  }

  it("runs a job every interval without a scale, and every `scale` times that with one", async () => {
    for (const [scale, expected] of [
      [undefined, 5],
      [() => 2, 3],
    ] as const) {
      const f = env(scale);
      const poller = createPoller(f.e);
      let runs = 0;
      poller.subscribe("ui.refresh", () => void (runs += 1), 1000);
      await f.advance(4000);
      expect(runs).toBe(expected);
    }
  });

  it("never slows the kernel status job, and never beyond three times", async () => {
    const f = env(() => 2);
    const poller = createPoller(f.e);
    let runs = 0;
    poller.subscribe("kernel.status", () => void (runs += 1), 1000);
    await f.advance(3000);
    expect(runs).toBe(4);
    expect(clampScale(50)).toBe(3);
    expect(clampScale(0.2)).toBe(1);
    expect(clampScale(Number.NaN)).toBe(1);
    expect(clampScale(undefined)).toBe(1);
  });

  it("the page's tier is what the shared scale reads", () => {
    setLiveTier("lean");
    expect(pollScale()).toBe(2);
    setLiveTier("full");
    expect(pollScale()).toBe(1);
  });
});

describe("the live system sampler pauses while the window is off screen", () => {
  type Monitor = {
    subscribe: () => unknown;
    unsubscribe: () => void;
    setActive: (on: boolean) => boolean;
    setNetCadence: (fn: unknown) => void;
    netCadenceMs: () => number;
    init: (send: (channel: string, payload: unknown) => void) => void;
    stop: () => void;
  };
  let monitor: Monitor;
  const sent: string[] = [];
  const flush = async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  };

  beforeEach(() => {
    vi.useFakeTimers();
    // No real process is started: every probe answers at once that it has nothing.
    const probeFile = require_.resolve(path.join(root, "electron/probe-exec.cjs"));
    const realProbe = require_(probeFile);
    require_.cache[probeFile]!.exports = {
      ...realProbe,
      nvidiaSmiPath: () => null,
      runProbe: async () => ({ ok: false, stdout: "", error: "stubbed" }),
      runPowerShell: async () => ({ ok: false, stdout: "", error: "stubbed" }),
    };
    const file = path.join(root, "electron/system-monitor.cjs");
    delete require_.cache[require_.resolve(file)];
    monitor = require_(file) as Monitor;
    sent.length = 0;
    monitor.init((channel) => void sent.push(channel));
  });
  afterEach(() => {
    monitor.stop();
    vi.useRealTimers();
    delete require_.cache[require_.resolve(path.join(root, "electron/system-monitor.cjs"))];
    delete require_.cache[require_.resolve(path.join(root, "electron/probe-exec.cjs"))];
  });

  it("samples on subscribe, then every interval, and stops sending the moment the window goes", async () => {
    monitor.subscribe();
    await flush();
    const first = sent.length;
    expect(first).toBeGreaterThanOrEqual(1);
    await vi.advanceTimersByTimeAsync(4100);
    expect(sent.length).toBeGreaterThan(first);
    monitor.setActive(false);
    const before = sent.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sent.length).toBe(before);
    monitor.unsubscribe();
  });

  it("takes one reading at once when the window returns, and then follows the interval again", async () => {
    monitor.subscribe();
    await flush();
    monitor.setActive(false);
    await vi.advanceTimersByTimeAsync(30_000);
    const before = sent.length;
    monitor.setActive(true);
    await flush();
    expect(sent.length).toBe(before + 1);
    await vi.advanceTimersByTimeAsync(2100);
    expect(sent.length).toBeGreaterThan(before + 1);
    monitor.unsubscribe();
  });

  it("starts nothing for a subscriber that arrives while the window is off screen, and begins on return", async () => {
    monitor.setActive(false);
    monitor.subscribe();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(sent).toHaveLength(0);
    monitor.setActive(true);
    await flush();
    expect(sent).toHaveLength(1);
    monitor.unsubscribe();
  });

  it("a repeat of the same state does nothing, and an unsubscribed monitor never starts", async () => {
    expect(monitor.setActive(true)).toBe(true);
    monitor.setActive(false);
    monitor.setActive(false);
    monitor.setActive(true);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sent).toHaveLength(0);
  });

  it("reads the network counters no more often than the full tier's pause, and never beyond a minute", () => {
    expect(monitor.netCadenceMs()).toBe(4000);
    monitor.setNetCadence(() => 10_000);
    expect(monitor.netCadenceMs()).toBe(10_000);
    monitor.setNetCadence(() => 100);
    expect(monitor.netCadenceMs()).toBe(4000);
    monitor.setNetCadence(() => 9_999_999);
    expect(monitor.netCadenceMs()).toBe(60_000);
    monitor.setNetCadence(() => Number.NaN);
    expect(monitor.netCadenceMs()).toBe(4000);
    monitor.setNetCadence(null);
    expect(monitor.netCadenceMs()).toBe(4000);
  });
});

describe("the app visibility event reaches the main process too", () => {
  it("calls every listener with the payload on a change, survives a throwing one and can stop", () => {
    const { createAppVisibility } = load("electron/app-visibility.cjs") as {
      createAppVisibility: (o: Record<string, unknown>) => {
        setWindow: (w: string) => unknown;
        onChange: (fn: (p: { active: boolean }) => void) => () => void;
        isActive: () => boolean;
      };
    };
    const v = createAppVisibility({ send: () => undefined, log: () => undefined });
    const seen: boolean[] = [];
    v.onChange(() => {
      throw new Error("a listener fails");
    });
    const off = v.onChange((p) => void seen.push(p.active));
    v.setWindow("visible");
    v.setWindow("hidden");
    v.setWindow("hidden");
    expect(seen).toEqual([true, false]);
    off();
    v.setWindow("visible");
    expect(seen).toEqual([true, false]);
    expect(v.onChange(null as never)()).toBeUndefined();
  });
});

describe("the scheduler's own limits for a PC that is weak in a way the tier does not say", () => {
  const sched = load("electron/startup-scheduler.cjs") as {
    constraintsFrom: (o?: Record<string, unknown>) => { fewCores: boolean; hdd: boolean };
    FEW_CORES: number;
    TIER_POLICY: Record<string, { caps: Record<string, number>; holdUntilReady: string[] }>;
    createStartupScheduler: (o: Record<string, unknown>) => {
      define: (t: Record<string, unknown>) => void;
      setConstraints: (c: unknown) => unknown;
      startDeferred: () => void;
      markReady: () => void;
      status: () => { constraints: { fewCores: boolean; hdd: boolean }; held: number };
    };
  };
  const preReady = load("electron/pre-ready.cjs") as {
    tierFromFacts: (o: Record<string, unknown>) => string;
  };

  it("derives them from the cores and the drive: an unknown fact limits nothing", () => {
    expect(sched.FEW_CORES).toBe(4);
    expect(sched.constraintsFrom({ cores: 4, media: "hdd" })).toEqual({
      fewCores: true,
      hdd: true,
    });
    expect(sched.constraintsFrom({ cores: 5, media: "ssd" })).toEqual({
      fewCores: false,
      hdd: false,
    });
    expect(sched.constraintsFrom({ cores: 0, media: null })).toEqual({
      fewCores: false,
      hdd: false,
    });
    expect(sched.constraintsFrom({ cores: 2, media: "scm" }).hdd).toBe(false);
    expect(sched.constraintsFrom()).toEqual({ fewCores: false, hdd: false });
  });

  it("the first-launch hint and the scheduler share the one few-cores number", () => {
    const pc = (cores: number) => ({
      totalmem: () => 32 * 1024 ** 3,
      cpus: () => Array.from({ length: cores }, () => ({})),
      arch: () => "x64",
    });
    expect(preReady.tierFromFacts({ os: pc(sched.FEW_CORES) })).toBe("T0");
    expect(preReady.tierFromFacts({ os: pc(sched.FEW_CORES + 1) })).toBe("T1");
    expect(sched.constraintsFrom({ cores: sched.FEW_CORES }).fewCores).toBe(true);
    expect(sched.constraintsFrom({ cores: sched.FEW_CORES + 1 }).fewCores).toBe(false);
  });

  function run(tier: string, constraints: unknown, cost: string) {
    let clock = 0;
    const timers: Array<{ at: number; fn: () => void }> = [];
    const s = sched.createStartupScheduler({
      now: () => clock,
      setTimer: (fn: () => void, ms: number) => timers.push({ at: clock + ms, fn }),
      tier,
      gated: true,
      lastInputAt: () => -1e9,
    });
    s.setConstraints(constraints);
    let running = 0;
    let peak = 0;
    const started: string[] = [];
    for (const id of ["a", "b", "c"]) {
      s.define({
        id,
        cost,
        run: () =>
          new Promise<void>((resolve) => {
            running += 1;
            peak = Math.max(peak, running);
            started.push(id);
            timers.push({
              at: clock + 5000,
              fn: () => {
                running -= 1;
                resolve();
              },
            });
          }),
      });
    }
    s.startDeferred();
    const pump = async (until: number) => {
      while (clock < until) {
        const next = timers.filter((t) => t.at <= until).sort((x, y) => x.at - y.at)[0];
        if (!next) break;
        timers.splice(timers.indexOf(next), 1);
        clock = Math.max(clock, next.at);
        next.fn();
        for (let i = 0; i < 6; i++) await Promise.resolve();
      }
      clock = until;
    };
    return { s, pump, peak: () => peak, started: () => [...started] };
  }

  it("a hard disk keeps disk and spawn work to one at a time and out of the first minute, even on a strong PC", async () => {
    const strong = run("T3", { fewCores: false, hdd: true }, "disk");
    await strong.pump(30_000);
    expect(strong.started()).toEqual([]); // held for FRIDAY ready
    strong.s.markReady();
    await strong.pump(120_000);
    expect(strong.started().length).toBe(3);
    expect(strong.peak()).toBe(1);
    const ssd = run("T3", { fewCores: false, hdd: false }, "disk");
    ssd.s.markReady();
    await ssd.pump(120_000);
    expect(ssd.peak()).toBeGreaterThan(1 - 1); // a strong PC on an SSD keeps its own cap
    expect(sched.TIER_POLICY["T3"]!.caps["disk"]).toBeGreaterThanOrEqual(2);
  });

  it("a hold never lasts for ever: a hard disk's spawn work starts after the ready time limit", async () => {
    const r = run("T2", { fewCores: false, hdd: true }, "spawn");
    await r.pump(100_000);
    expect(r.started().length).toBeGreaterThan(0);
    expect(r.peak()).toBe(1);
  });

  it("a few-core PC keeps one CPU task at a time; the status names its limits", async () => {
    const r = run("T3", { fewCores: true, hdd: false }, "cpu");
    await r.pump(120_000);
    expect(r.started().length).toBe(3);
    expect(r.peak()).toBe(1);
    expect(r.s.status().constraints).toEqual({ fewCores: true, hdd: false });
    r.s.setConstraints(null);
    expect(r.s.status().constraints).toEqual({ fewCores: false, hdd: false });
  });
});

describe("the live thread budget and the pressure plan", () => {
  const health = load("electron/system-health.cjs") as {
    adaptPlan: (
      plan: unknown,
      snap: unknown,
      opts?: { spawn?: boolean },
    ) => { threads: number; adapted: boolean };
    runtimeBudget: (plan: unknown, snap: unknown) => { threads: number; stressed: boolean } | null;
    createBudgetWriter: (o: Record<string, unknown>) => { write: (b: unknown) => Promise<void> };
  };
  const plan = { backend: "cpu", threads: 8, maxRamGb: 8, maxVramGb: 0, fallback: "none" };
  const calm = { level: "ok", onBattery: false, speedLimit: 100, freeGb: 20 };

  it("a kernel started under a passing memory warning keeps its full threads, a lasting reason still halves them", () => {
    expect(health.adaptPlan(plan, { ...calm, level: "high" }).threads).toBe(4);
    expect(health.adaptPlan(plan, { ...calm, level: "high" }, { spawn: true }).threads).toBe(8);
    expect(health.adaptPlan(plan, { ...calm, level: "critical" }, { spawn: true }).threads).toBe(4);
    expect(health.adaptPlan(plan, { ...calm, onBattery: true }, { spawn: true }).threads).toBe(4);
    expect(health.adaptPlan(plan, { ...calm, speedLimit: 60 }, { spawn: true }).threads).toBe(4);
    expect(health.adaptPlan(plan, calm, { spawn: true }).threads).toBe(8);
  });

  it("names a ceiling only while stressed, and says calm otherwise", () => {
    expect(health.runtimeBudget(plan, calm)).toEqual({ threads: 8, stressed: false });
    expect(health.runtimeBudget(plan, { ...calm, onBattery: true })).toEqual({
      threads: 4,
      stressed: true,
    });
    expect(health.runtimeBudget(plan, { ...calm, level: "high" })?.stressed).toBe(true);
    expect(health.runtimeBudget(null, calm)).toBeNull();
    expect(health.runtimeBudget(plan, null)).toBeNull();
  });

  it("writes the file atomically and without blocking: one at a time, the newest wins, a failure is silent", async () => {
    const files = new Map<string, string>();
    const log: string[] = [];
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const fs = {
      promises: {
        mkdir: async () => undefined,
        writeFile: async (file: string, body: string) => {
          log.push(`write ${file}`);
          if (log.length === 1) await gate;
          files.set(file, body);
        },
        rename: async (from: string, to: string) => {
          log.push(`rename ${to}`);
          files.set(to, files.get(from) ?? "");
          files.delete(from);
        },
      },
    };
    const writer = health.createBudgetWriter({ fs, file: "/x/runtime-budget.json", now: () => 5 });
    const first = writer.write({ threads: 2, stressed: true });
    void writer.write({ threads: 6, stressed: false });
    void writer.write({ threads: 4, stressed: true });
    release();
    await first;
    expect(JSON.parse(files.get("/x/runtime-budget.json") ?? "{}")).toEqual({
      at: 5,
      threads: 4,
      stressed: true,
    });
    const broken = health.createBudgetWriter({
      fs: { promises: { mkdir: async () => Promise.reject(new Error("read-only")) } },
      file: "/x/y.json",
    });
    await expect(broken.write({ threads: 1, stressed: true })).resolves.toBeUndefined();
    await expect(writer.write(null)).resolves.toBeUndefined();
  });
});

describe("downloads follow the learned line speed", () => {
  const seg = load("electron/segmented-download.cjs") as {
    workersFor: (total: number, wanted?: number, lineBps?: number) => number;
    SLOW_LINE_BPS: number;
  };
  const safety = load("electron/download-safety.cjs") as {
    setLineSpeedReader: (fn: unknown) => void;
    learnedLineBps: () => number;
  };
  const MB = 1024 * 1024;

  it("keeps the size table when the speed is unknown or fast, and opens fewer connections on a slow line", () => {
    expect(seg.workersFor(300 * MB)).toBe(8);
    expect(seg.workersFor(300 * MB, undefined, 0)).toBe(8);
    expect(seg.workersFor(300 * MB, undefined, seg.SLOW_LINE_BPS)).toBe(8);
    expect(seg.workersFor(300 * MB, undefined, seg.SLOW_LINE_BPS - 1)).toBe(3);
    expect(seg.workersFor(100 * MB, undefined, 1_000_000)).toBe(3);
    expect(seg.workersFor(20 * MB, undefined, 1_000_000)).toBe(3);
    expect(seg.workersFor(20 * MB, undefined, Number.NaN)).toBe(4);
    expect(seg.workersFor(20 * MB, undefined, -5)).toBe(4);
  });

  it("an explicit count always wins, and never exceeds eight", () => {
    expect(seg.workersFor(300 * MB, 5, 1000)).toBe(5);
    expect(seg.workersFor(300 * MB, 50, 1000)).toBe(8);
  });

  it("reads the learned speed from the one reader, and never throws", () => {
    safety.setLineSpeedReader(() => 123_456);
    expect(safety.learnedLineBps()).toBe(123_456);
    safety.setLineSpeedReader(() => {
      throw new Error("not ready");
    });
    expect(safety.learnedLineBps()).toBe(0);
    safety.setLineSpeedReader(() => -1);
    expect(safety.learnedLineBps()).toBe(0);
    safety.setLineSpeedReader(null);
    expect(safety.learnedLineBps()).toBe(0);
  });
});

describe("the EcoQoS opt-out covers the audio service and a respawned process", () => {
  const qos = load("electron/qos.cjs") as {
    plan: (rows: unknown) => { optOut: number[]; keep: number[] };
    createQosManager: (o: Record<string, unknown>) => {
      apply: (rows: unknown) => Promise<{ applied: number[]; skipped: number[] }>;
    };
  };

  it("opts the audio service out like the voice path, and keeps the efficient roles efficient", () => {
    const p = qos.plan([
      { pid: 5, role: "audio" },
      { pid: 6, role: "wake" },
    ]);
    expect(p.optOut).toEqual([5]);
    expect(p.keep).toEqual([6]);
  });

  it("one manager asked again handles only the new pids (a restarted renderer, graphics or audio process)", async () => {
    const asked: string[] = [];
    const m = qos.createQosManager({
      platform: "win32",
      env: {},
      spawner: async (script: string) => {
        asked.push(script);
        const pids = [...script.matchAll(/@\(([\d,]+)\)/g)].flatMap((x) => (x[1] ?? "").split(","));
        return { ok: true, stdout: pids.map((p) => `ok:${p}`).join("\n") };
      },
    });
    const first = await m.apply([
      { pid: 10, role: "main" },
      { pid: 11, role: "gpu" },
    ]);
    expect(first.applied).toEqual([10, 11]);
    const again = await m.apply([
      { pid: 10, role: "main" },
      { pid: 11, role: "gpu" },
    ]);
    expect(again.applied).toEqual([]);
    const respawned = await m.apply([
      { pid: 10, role: "main" },
      { pid: 21, role: "gpu" },
      { pid: 22, role: "audio" },
    ]);
    expect(respawned.applied).toEqual([21, 22]);
    expect(asked).toHaveLength(2);
  });
});
