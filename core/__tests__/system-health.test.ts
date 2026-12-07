import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);

type Snap = {
  level: string;
  lite: boolean;
  freeGb: number;
  appMemMb: number;
  appCpuPercent: number;
  onBattery: boolean;
  speedLimit: number;
};
type Plan = {
  backend: string;
  threads: number;
  maxRamGb: number;
  maxVramGb: number;
  adapted?: boolean;
};
const health = require_("../../electron/system-health.cjs") as {
  createGpuGuard: (o: Record<string, unknown>) => {
    softwareMode: () => boolean;
    recordChildGone: (d: unknown) => { action: string; count?: number };
    requestSoftware: (reason: string) => boolean;
    status: () => Record<string, unknown>;
    markHealthy: () => boolean;
    reset: () => boolean;
  };
  createPressureMonitor: (o: Record<string, unknown>) => {
    sample: () => Snap;
    snapshot: () => Snap;
    onChange: (fn: (s: Snap) => void) => () => void;
    start: () => void;
    stop: () => void;
  };
  adaptPlan: (plan: Plan, snap: Partial<Snap>) => Plan;
  memoryLevel: (free: number, total: number) => string;
  rootHealth: (o: Record<string, unknown>) => {
    ok: boolean;
    writable: boolean;
    freeGb: number | null;
    problems: string[];
  };
};

const GB = 1024 ** 3;

function memFs() {
  const files = new Map<string, string>();
  return {
    files,
    readFileSync: (f: string) => {
      const v = files.get(f);
      if (v === undefined) throw new Error("ENOENT");
      return v;
    },
    writeFileSync: (f: string, v: string) => void files.set(f, v),
    rmSync: (f: string) => void files.delete(f),
  };
}

describe("a graphics driver that keeps crashing gets software drawing, and the card is tried again", () => {
  const gpu = { type: "GPU", reason: "crashed", exitCode: 101 };
  const DAY = 24 * 60 * 60 * 1000;

  it("leaves one crash alone and falls back on the second inside ten minutes", () => {
    const fs = memFs();
    let t = 1_000_000;
    const guard = health.createGpuGuard({ fs, file: "gpu.json", now: () => t });
    expect(guard.softwareMode()).toBe(false);
    expect(guard.recordChildGone(gpu).action).toBe("noted");
    t += 60_000;
    expect(guard.recordChildGone(gpu).action).toBe("fallback");
    // This run keeps what it started with (Chromium decides before ready); the restart draws in software once.
    expect(guard.softwareMode()).toBe(false);
    expect(health.createGpuGuard({ fs, file: "gpu.json", now: () => t }).softwareMode()).toBe(true);
  });

  it("does not count crashes that are far apart, other processes, or clean exits", () => {
    const fs = memFs();
    let t = 0;
    const guard = health.createGpuGuard({ fs, file: "gpu.json", now: () => t });
    expect(guard.recordChildGone(gpu).action).toBe("noted");
    t += 11 * 60_000;
    expect(guard.recordChildGone(gpu).action).toBe("noted");
    expect(guard.recordChildGone({ type: "Utility", reason: "crashed" }).action).toBe("ignore");
    expect(guard.recordChildGone({ type: "GPU", reason: "clean-exit" }).action).toBe("ignore");
    expect(guard.softwareMode()).toBe(false);
  });

  it("draws in software only for the restart, then tries the card again on every start", () => {
    const fs = memFs();
    const t = 5_000_000;
    const make = (env: Record<string, string> = {}) =>
      health.createGpuGuard({ fs, file: "gpu.json", now: () => t, env });
    const crashed = make();
    crashed.recordChildGone(gpu);
    crashed.recordChildGone(gpu);
    const restart = make();
    expect(restart.softwareMode()).toBe(true);
    expect(restart.status()).toMatchObject({ mode: "software", strikes: 1, held: false });
    // The start after that re-probes the card; FRIDAY_FORCE_GPU=1 skips even the one software start.
    const probe = make();
    expect(probe.softwareMode()).toBe(false);
    expect(probe.status()).toMatchObject({ mode: "probing", strikes: 1 });
    expect(fs.files.has("gpu.json")).toBe(true);
    expect(make({ FRIDAY_FORCE_GPU: "1" }).softwareMode()).toBe(false);
  });

  it("clears the strike after a clean session on the card, and on Try again", () => {
    const fs = memFs();
    const t = 9_000_000;
    const make = () => health.createGpuGuard({ fs, file: "gpu.json", now: () => t });
    const crashed = make();
    crashed.recordChildGone(gpu);
    crashed.recordChildGone(gpu);
    expect(make().softwareMode()).toBe(true); // the software restart
    const probe = make();
    expect(probe.softwareMode()).toBe(false);
    expect(probe.markHealthy()).toBe(true);
    expect(fs.files.has("gpu.json")).toBe(false);
    // A start that was not probing has nothing to clear.
    expect(make().markHealthy()).toBe(false);
    // Try again forgets a held fallback at once.
    const again = make();
    again.requestSoftware("no page");
    expect(again.reset()).toBe(true);
    expect(make().softwareMode()).toBe(false);
  });

  it("holds software drawing only after three strikes inside a day, and forgets them after the day", () => {
    const fs = memFs();
    let t = 20_000_000;
    const make = () => health.createGpuGuard({ fs, file: "gpu.json", now: () => t });
    for (let strike = 1; strike <= 3; strike += 1) {
      const guard = make();
      guard.recordChildGone(gpu);
      guard.recordChildGone(gpu);
      t += 60 * 60 * 1000;
      if (strike < 3) {
        make().softwareMode(); // the one software start
        expect(make().softwareMode()).toBe(false); // then the card is tried again
      }
    }
    const held = make();
    expect(held.softwareMode()).toBe(true);
    expect(make().softwareMode()).toBe(true); // every start while held
    expect(held.status()).toMatchObject({ mode: "software", held: true, strikes: 3 });
    t += DAY;
    expect(make().softwareMode()).toBe(false);
    expect(fs.files.has("gpu.json")).toBe(false);
  });

  it("draws in software on request when the interface would not load, once, and never against FRIDAY_FORCE_GPU", () => {
    const fs = memFs();
    const t = 7_000_000;
    const make = (env: Record<string, string> = {}) =>
      health.createGpuGuard({ fs, file: "gpu.json", now: () => t, env });
    // FRIDAY_FORCE_GPU=1 is the owner's way to keep the graphics card: nothing is written.
    expect(make({ FRIDAY_FORCE_GPU: "1" }).requestSoftware("no page")).toBe(false);
    expect(fs.files.has("gpu.json")).toBe(false);
    // First request writes the marker, so the next start draws in software.
    expect(make().requestSoftware("no page")).toBe(true);
    expect(JSON.parse(fs.files.get("gpu.json") as string).reason).toBe("no page");
    // A start that already draws in software is not asked to restart again (no restart loop).
    const software = make();
    expect(software.softwareMode()).toBe(true);
    expect(software.requestSoftware("no page")).toBe(false);
  });

  it("reports false when the software marker cannot be saved, so no pointless restart follows", () => {
    const broken = {
      readFileSync: () => "{}",
      writeFileSync: () => {
        throw new Error("EACCES");
      },
      rmSync: () => undefined,
    };
    expect(health.createGpuGuard({ fs: broken, file: "gpu.json" }).requestSoftware("x")).toBe(
      false,
    );
  });

  it("survives a marker it cannot read or write", () => {
    const broken = {
      readFileSync: () => "{not json",
      writeFileSync: () => {
        throw new Error("EACCES");
      },
      rmSync: () => undefined,
    };
    const guard = health.createGpuGuard({ fs: broken, file: "gpu.json" });
    expect(guard.softwareMode()).toBe(false);
    guard.recordChildGone({ type: "GPU", reason: "crashed" });
    expect(guard.recordChildGone({ type: "GPU", reason: "crashed" }).action).toBe("fallback");
  });
});

describe("memory pressure has a level with a margin", () => {
  it("maps free memory to ok, high and critical", () => {
    expect(health.memoryLevel(8 * GB, 16 * GB)).toBe("ok");
    expect(health.memoryLevel(1 * GB, 16 * GB)).toBe("high");
    expect(health.memoryLevel(0.4 * GB, 16 * GB)).toBe("critical");
    expect(health.memoryLevel(1.4 * GB, 64 * GB)).toBe("high");
    expect(health.memoryLevel(2.6 * GB, 64 * GB)).toBe("high");
    expect(health.memoryLevel(4 * GB, 64 * GB)).toBe("ok");
  });

  function monitor(state: { free: number; battery: boolean; limit: number }) {
    const events: Snap[] = [];
    const m = health.createPressureMonitor({
      os: { totalmem: () => 16 * GB, freemem: () => state.free },
      getMetrics: () => [
        { memory: { workingSetSize: 512 * 1024 }, cpu: { percentCPUUsage: 3.2 } },
        { memory: { workingSetSize: 256 * 1024 }, cpu: { percentCPUUsage: 1.1 } },
      ],
      isOnBattery: () => state.battery,
      speedLimit: () => state.limit,
      now: () => 42,
    });
    m.onChange((s) => events.push(s));
    return { m, events };
  }

  it("goes up at once and comes down only after two calm readings", () => {
    const state = { free: 8 * GB, battery: false, limit: 100 };
    const { m, events } = monitor(state);
    expect(m.sample().level).toBe("ok");
    state.free = 0.3 * GB;
    expect(m.sample().level).toBe("critical");
    state.free = 8 * GB;
    expect(m.sample().level).toBe("critical");
    expect(m.sample().level).toBe("ok");
    expect(events.map((e) => e.level)).toEqual(["critical", "ok"]);
  });

  it("reports FRIDAY's own memory and CPU, and turns lite on for battery or an OS speed limit", () => {
    const state = { free: 8 * GB, battery: false, limit: 100 };
    const { m } = monitor(state);
    const first = m.sample();
    expect(first.appMemMb).toBe(768);
    expect(first.appCpuPercent).toBe(4.3);
    expect(first.lite).toBe(false);
    state.battery = true;
    expect(m.sample().lite).toBe(true);
    state.battery = false;
    state.limit = 60;
    expect(m.sample().lite).toBe(true);
  });

  it("starts and stops one timer, and a failing listener does not stop the rest", () => {
    const state = { free: 8 * GB, battery: false, limit: 100 };
    const timers: unknown[] = [];
    const cleared: unknown[] = [];
    const m = health.createPressureMonitor({
      os: { totalmem: () => 16 * GB, freemem: () => state.free },
      setTimer: (fn: () => void, ms: number) => {
        const t = { fn, ms };
        timers.push(t);
        return t;
      },
      clearTimer: (t: unknown) => cleared.push(t),
    });
    const seen: string[] = [];
    m.onChange(() => {
      throw new Error("bad listener");
    });
    m.onChange((s) => seen.push(String(s.level)));
    m.start();
    m.start();
    expect(timers).toHaveLength(1);
    state.free = 0.2 * GB;
    (timers[0] as { fn: () => void }).fn();
    expect(seen).toEqual(["critical"]);
    m.stop();
    expect(cleared).toHaveLength(1);
  });
});

describe("the worker plan follows what is free now", () => {
  const plan = { backend: "gpu", threads: 6, maxRamGb: 11.2, maxVramGb: 4 };

  it("leaves a comfortable PC alone", () => {
    const out = health.adaptPlan(plan, {
      level: "ok",
      onBattery: false,
      speedLimit: 100,
      freeGb: 14,
    });
    expect(out.threads).toBe(6);
    expect(out.maxRamGb).toBe(8.4);
    expect(out.backend).toBe("gpu");
  });

  it("halves the threads and the memory budget under pressure, never below one", () => {
    const out = health.adaptPlan(plan, {
      level: "high",
      onBattery: false,
      speedLimit: 100,
      freeGb: 1.2,
    });
    expect(out.threads).toBe(3);
    expect(out.maxRamGb).toBe(1);
    expect(out.adapted).toBe(true);
    expect(
      health.adaptPlan(
        { ...plan, threads: 1 },
        { level: "critical", onBattery: true, speedLimit: 50, freeGb: 0.3 },
      ).threads,
    ).toBe(1);
  });
});

describe("the FRIDAY folder is checked when FRIDAY starts", () => {
  const okFs = (freeGb: number) => ({
    writeFileSync: () => undefined,
    rmSync: () => undefined,
    statfsSync: () => ({ bavail: freeGb * 1024, bsize: 1024 * 1024 }),
  });

  it("passes a writable folder with room, and reports the free space", () => {
    const out = health.rootHealth({ fs: okFs(40), root: "C:/FRIDAY" });
    expect(out).toMatchObject({ ok: true, writable: true, freeGb: 40, problems: [] });
  });

  it("says so when the folder cannot be written, with the reason code", () => {
    const fs = {
      ...okFs(40),
      writeFileSync: () => {
        throw Object.assign(new Error("denied"), { code: "EPERM" });
      },
    };
    const out = health.rootHealth({ fs, root: "C:/FRIDAY" });
    expect(out.ok).toBe(false);
    expect(out.writable).toBe(false);
    expect(out.problems[0]).toContain("EPERM");
  });

  it("warns about a nearly full drive, and stays quiet when the drive cannot report", () => {
    expect(health.rootHealth({ fs: okFs(0.5), root: "C:/FRIDAY" }).problems[0]).toContain("0.5 GB");
    const quiet = {
      ...okFs(40),
      statfsSync: () => {
        throw new Error("no statfs");
      },
    };
    expect(health.rootHealth({ fs: quiet, root: "C:/FRIDAY" })).toMatchObject({
      ok: true,
      freeGb: null,
    });
    expect(health.rootHealth({ fs: okFs(1), root: null }).ok).toBe(true);
  });

  it("is shown in the boot list", () => {
    const main = require_("node:fs").readFileSync("electron/main.cjs", "utf8") as string;
    expect(main).toContain('"Checking folder"');
    expect(main).toContain("systemHealth.rootHealth({ fs, root })");
  });
});
