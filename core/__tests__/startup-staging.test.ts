/**
 * The staged start: what runs when, and that none of it sits on the first paint or the owner's first clicks.
 * Everything here uses injected clocks and fakes; nothing depends on this PC's speed, GPU or the date.
 */
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { grid, noGpu, nvidia, igpu } from "./helpers/synthetic-pcs";

const require_ = createRequire(import.meta.url);
const root = path.resolve(__dirname, "..", "..");
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");
const main = read("electron/main.cjs");

type Task = { id: string; cost?: string; minTier?: string; run: () => unknown };
type Sched = {
  milestone: (n: string) => void;
  timeline: () => Array<{ name: string; ms: number }>;
  summaryLine: () => string;
  define: (t: Task) => void;
  startDeferred: () => void;
  whenCalm: (o?: { maxMs?: number }) => Promise<boolean>;
  status: () => { doneTasks: number; totalTasks: number; backoffMs: number; tier: string };
  setTier: (t: string) => string;
};
const mod = require_("../../electron/startup-scheduler.cjs") as {
  createStartupScheduler: (o: Record<string, unknown>) => Sched;
  tierFor: (o: Record<string, number | boolean>) => string;
  tierFromHardware: (hw: unknown) => string;
  TIER_POLICY: any;
};

/** A manual clock and timer queue: time only moves when the test says so. */
function clock() {
  let t = 0;
  const timers: Array<{ at: number; fn: () => void; id: number }> = [];
  let next = 1;
  return {
    now: () => t,
    setTimer: (fn: () => void, ms: number) => {
      const timer = { at: t + ms, fn, id: next++ };
      timers.push(timer);
      return { unref() {}, id: timer.id };
    },
    /** Advance by ms, firing due timers in order; `late` delays every fire (a blocked loop). */
    async advance(ms: number, late = 0) {
      const end = t + ms;
      for (;;) {
        timers.sort((a, b) => a.at - b.at);
        const due = timers.find((x) => x.at <= end);
        if (!due) break;
        timers.splice(timers.indexOf(due), 1);
        t = Math.max(t, due.at) + late;
        due.fn();
        await Promise.resolve();
        await Promise.resolve();
      }
      t = Math.max(t, end);
    },
  };
}

describe("tiers", () => {
  it("puts every kind of PC in one tier, small and CPU-only first", () => {
    expect(mod.tierFor({ ramGb: 8, gpu: false })).toBe("T0");
    expect(mod.tierFor({ ramGb: 8, vramGb: 6, gpu: true })).toBe("T0");
    expect(mod.tierFor({ ramGb: 12, gpu: false })).toBe("T0");
    expect(mod.tierFor({ ramGb: 15.8, vramGb: 6, gpu: true })).toBe("T1");
    expect(mod.tierFor({ ramGb: 16, gpu: false })).toBe("T1");
    expect(mod.tierFor({ ramGb: 32, vramGb: 8, gpu: true })).toBe("T2");
    expect(mod.tierFor({ ramGb: 64, vramGb: 24, gpu: true })).toBe("T3");
    expect(
      mod.tierFromHardware({
        memory: { totalGb: 15.8 },
        gpus: [{ vramTotalMb: 6144 }],
        plan: { backend: "gpu" },
      }),
    ).toBe("T1");
    expect(mod.tierFromHardware(null)).toBe("T0");
  });

  it("keeps one order for every tier: only delays, caps and auto-start change", () => {
    const t0 = mod.TIER_POLICY.T0;
    const t3 = mod.TIER_POLICY.T3;
    expect(t0.autoStartEngines).toBe(false);
    expect(t3.autoStartEngines).toBe(true);
    expect(t0.idleMs).toBeGreaterThan(t3.idleMs);
    expect(t0.caps.spawn).toBe(1);
    expect(t3.caps.spawn).toBeGreaterThan(mod.TIER_POLICY.T1.caps.spawn - 1);
  });
});

describe("tiers on the synthetic PCs", () => {
  const probe = (f: any) => ({
    memory: { totalGb: f.ramGb },
    gpus: f.gpus.map((g: any) => ({ vramTotalMb: g.integrated ? 0 : g.vramGb * 1024 })),
    plan: { backend: f.vramGb && !f.gpus[0]?.integrated ? "gpu" : "cpu" },
  });
  const order = ["T0", "T1", "T2", "T3"];

  it("an 8 GB CPU-only PC defers hardest: no engine auto-start, one task per class, the longest quiet wait", () => {
    const tier = mod.tierFromHardware(probe(noGpu(8)));
    expect(tier).toBe("T0");
    const policy = mod.TIER_POLICY[tier];
    expect(policy.autoStartEngines).toBe(false);
    expect(Object.values(policy.caps).every((cap) => cap === 1)).toBe(true);
    expect(policy.idleMs).toBe(Math.max(...order.map((t) => mod.TIER_POLICY[t].idleMs)));
  });

  it("a 64 GB PC with a big card starts engines at once with the widest caps", () => {
    const tier = mod.tierFromHardware(probe(nvidia(24, 23.5, { ramGb: 64 })));
    expect(tier).toBe("T3");
    expect(mod.TIER_POLICY[tier].autoStartEngines).toBe(true);
    expect(mod.TIER_POLICY[tier].idleMs).toBe(
      Math.min(...order.map((t) => mod.TIER_POLICY[t].idleMs)),
    );
  });

  it("shared graphics count as no card, and more RAM or video memory never moves a PC to a slower tier", () => {
    expect(mod.tierFromHardware(probe(igpu(8)))).toBe("T0");
    expect(mod.tierFromHardware(probe(igpu(16)))).toBe("T1");
    const rank = (pc: ReturnType<typeof grid>[number]) =>
      order.indexOf(mod.tierFromHardware(probe(pc.facts)));
    const pcs = grid().filter((pc) => pc.disk === 200);
    for (const a of pcs)
      for (const b of pcs) {
        if (a.vendor !== b.vendor && a.vram && b.vram) continue;
        if (a.vendor === "igpu" || b.vendor === "igpu") continue;
        if (b.ram >= a.ram && b.vram >= a.vram) expect(rank(b)).toBeGreaterThanOrEqual(rank(a));
      }
  });

  it("every PC in the grid gets a tier and the same ordered task list", () => {
    for (const pc of grid()) expect(order).toContain(mod.tierFromHardware(probe(pc.facts)));
  });
});

describe("the scheduler", () => {
  function make(extra: Record<string, unknown> = {}) {
    const c = clock();
    const state = { busy: false, input: -1_000_000 };
    const s = mod.createStartupScheduler({
      now: c.now,
      setTimer: c.setTimer,
      isBusy: () => state.busy,
      lastInputAt: () => state.input,
      tier: "T1",
      ...extra,
    });
    return { c, s, state };
  }

  it("records milestones with the elapsed time and one compact line", async () => {
    const { c, s } = make();
    s.milestone("app-ready");
    await c.advance(300);
    s.milestone("window-shown");
    expect(s.timeline().map((row) => row.name)).toEqual(["app-ready", "window-shown"]);
    expect(s.summaryLine()).toBe("app-ready 0 · window-shown 300");
  });

  it("starts nothing before startDeferred, and one task per calm sample after it, in order", async () => {
    const { c, s } = make();
    const ran: string[] = [];
    for (const id of ["a", "b", "c"]) s.define({ id, cost: "cpu", run: () => ran.push(id) });
    await c.advance(10_000);
    expect(ran).toEqual([]);
    s.startDeferred();
    await c.advance(10_000);
    expect(ran).toEqual(["a", "b", "c"]);
    expect(s.status().doneTasks).toBe(3);
  });

  it("waits while the owner is typing, and backs off 1 s, 2 s, 4 s ... up to 60 s while the PC is busy", async () => {
    const { c, s, state } = make();
    const ran: string[] = [];
    s.define({ id: "scan", cost: "disk", run: () => ran.push("scan") });
    state.busy = true;
    s.startDeferred();
    await c.advance(500);
    expect(s.status().backoffMs).toBe(1000);
    await c.advance(1500);
    expect(s.status().backoffMs).toBe(2000);
    await c.advance(10_000);
    expect(s.status().backoffMs).toBeGreaterThanOrEqual(8000);
    await c.advance(300_000);
    expect(s.status().backoffMs).toBe(60_000);
    expect(ran).toEqual([]);
    state.busy = false;
    await c.advance(120_000);
    expect(ran).toEqual(["scan"]);
  });

  it("holds back for a keystroke and for a lagging loop", async () => {
    const { c, s, state } = make();
    const ran: string[] = [];
    s.define({ id: "x", cost: "cpu", run: () => ran.push("x") });
    s.startDeferred();
    state.input = c.now();
    await c.advance(1000);
    expect(ran).toEqual([]);
    state.input = -1_000_000;
    // Every timer fires 400 ms late: the loop is blocked, so the gate keeps refusing.
    await c.advance(3000, 400);
    expect(ran).toEqual([]);
    await c.advance(10_000);
    expect(ran).toEqual(["x"]);
  });

  it("never runs more tasks of one cost class at once than the tier allows", async () => {
    for (const [tier, cap] of [
      ["T0", 1],
      ["T1", 2],
    ] as const) {
      const { c, s } = make({ tier });
      let live = 0;
      let peak = 0;
      const gates: Array<() => void> = [];
      for (const id of ["a", "b", "c", "d"]) {
        s.define({
          id,
          cost: "spawn",
          run: () =>
            new Promise<void>((resolve) => {
              live += 1;
              peak = Math.max(peak, live);
              gates.push(() => {
                live -= 1;
                resolve();
              });
            }),
        });
      }
      s.startDeferred();
      await c.advance(20_000);
      expect(peak).toBe(cap);
      while (gates.length) {
        gates.shift()!();
        await c.advance(5000);
        await new Promise((resolve) => setImmediate(resolve));
      }
      expect(s.status().doneTasks).toBe(4);
    }
  });

  it("skips a task that needs a stronger tier, and survives a task that throws", async () => {
    const { c, s } = make({ tier: "T0" });
    const ran: string[] = [];
    s.define({ id: "warm", cost: "gpu", minTier: "T2", run: () => ran.push("warm") });
    s.define({ id: "bad", cost: "cpu", run: () => Promise.reject(new Error("boom")) });
    s.define({ id: "ok", cost: "cpu", run: () => ran.push("ok") });
    s.startDeferred();
    await c.advance(60_000);
    expect(ran).toEqual(["ok"]);
    expect(s.status().doneTasks).toBe(3);
  });

  it("whenCalm gives up after maxMs on a busy PC", async () => {
    const { c, s, state } = make();
    state.busy = true;
    const pending = s.whenCalm({ maxMs: 5000 });
    await c.advance(10_000);
    await expect(pending).resolves.toBe(false);
  });
});

describe("the phase runner", () => {
  const tasks = require_("../../electron/startup-tasks.cjs") as {
    createStartupRegistry: () => {
      register: (t: { id: string; phase: string; run: () => void }) => void;
      setGate: (phase: string, fn: (t: { id: string }) => Promise<void>) => void;
      runPhase: (phase: string) => Promise<Array<{ id: string }>>;
    };
  };
  it("waits for the phase gate before every task and hands the thread back between tasks", async () => {
    const reg = tasks.createStartupRegistry();
    const events: string[] = [];
    reg.register({ id: "one", phase: "idle", run: () => events.push("run one") });
    reg.register({ id: "two", phase: "idle", run: () => events.push("run two") });
    reg.setGate("idle", async (task) => {
      events.push(`gate ${task.id}`);
    });
    await reg.runPhase("idle");
    expect(events).toEqual(["gate one", "run one", "gate two", "run two"]);
  });
});

describe("lazy modules", () => {
  const { lazyModule, isLoaded } = require_("../../electron/lazy-module.cjs") as {
    lazyModule: (load: () => unknown, o?: { onLoad?: (ms: number) => void }) => any;
    isLoaded: (x: unknown) => boolean;
  };
  it("loads on the first read, once, and forwards reads, calls and keys", () => {
    let loads = 0;
    let reported = 0;
    const stand = lazyModule(
      () => {
        loads += 1;
        return { add: (a: number, b: number) => a + b, name: "x" };
      },
      { onLoad: () => (reported += 1) },
    );
    expect(isLoaded(stand)).toBe(false);
    expect(loads).toBe(0);
    expect(stand.add(1, 2)).toBe(3);
    expect(stand.name).toBe("x");
    expect("add" in stand).toBe(true);
    expect(Object.keys(stand)).toEqual(["add", "name"]);
    expect(loads).toBe(1);
    expect(reported).toBe(1);
    expect(isLoaded(stand)).toBe(true);
  });

  it("main.cjs keeps the heavy, request-time modules out of the first evaluation", () => {
    for (const name of [
      "importer",
      "sandbox",
      "capability-verify",
      "env-registry",
      "stt",
      "voiceprint",
      "self-maintenance",
      "model-download",
      "connectors",
    ]) {
      const inSet = main.slice(
        main.indexOf("const LAZY_MODULES"),
        main.indexOf("function loadNamed"),
      );
      expect(inSet).toContain(`"${name}"`);
    }
    // The speech engine, the model router and the version identity no longer force a load at the top of main.cjs:
    // their setters run from load hooks (electron/lazy-hooks.cjs) and the health manager is made on first use.
    expect(main).toContain(
      'const fridayVersion = lazyModule(() => require("./friday-version.cjs"))',
    );
    expect(main).toContain('const modelRouter = lazyModule(() => require("./model-router.cjs")');
    expect(main).toContain(
      "const providerHealth = lazyModule(() => new modelRouter.ProviderHealthManager())",
    );
    for (const setter of ["setProgressSink", "setLoadLeases", "setResidency", "setCloudGate"]) {
      expect(main).not.toMatch(new RegExp(`^stt\\.${setter}\\b`, "m"));
      expect(main).toContain(`.${setter}`);
    }
    expect(main).toContain('loadHooks.afterLoad("stt"');
    expect(main).toContain("loadHooks.loaded(name,");
    for (const line of [
      'const toolchain = lazyModule(() => {\n  const loaded = require("./toolchain.cjs");',
      'const diagnostics = lazyModule(() => require("./diagnostics.cjs"))',
      'const localEngines = lazyModule(() => require("./local-engines.cjs"))',
      'const githubRelease = lazyModule(() => require("./github-release.cjs"))',
      'const sandboxLab = lazyModule(() => require("./sandbox-lab.cjs"))',
    ]) {
      expect(main).toContain(line);
    }
    // The readiness run still loads every module in order, so its trace names the one a hang is in.
    expect(main).toContain('LAZY_MODULES.has(name) && process.env.FRIDAY_READINESS !== "1"');
  });

  it("load hooks run once on the first load, in order, and at once for a late registration", () => {
    const { createLoadHooks } = require_("../../electron/lazy-hooks.cjs") as {
      createLoadHooks: (o?: { log?: (l: string) => void }) => {
        afterLoad: (n: string, f: (m: any) => void) => void;
        loaded: (n: string, m: unknown) => unknown;
        isLoaded: (n: string) => boolean;
        pendingCount: (n: string) => number;
      };
    };
    const lines: string[] = [];
    const hooks = createLoadHooks({ log: (l) => lines.push(l) });
    const seen: string[] = [];
    hooks.afterLoad("stt", () => seen.push("first"));
    hooks.afterLoad("stt", () => {
      throw new Error("bad hook");
    });
    hooks.afterLoad("stt", (m) => seen.push(`third ${m.id}`));
    expect(hooks.pendingCount("stt")).toBe(3);
    expect(seen).toEqual([]);
    const exportsOfStt = { id: 7 };
    expect(hooks.loaded("stt", exportsOfStt)).toBe(exportsOfStt);
    expect(seen).toEqual(["first", "third 7"]);
    expect(lines.join("\n")).toContain("lazy hook for stt failed: bad hook");
    // A second load report runs nothing again; a hook registered afterwards runs at once with the same exports.
    hooks.loaded("stt", { id: 9 });
    hooks.afterLoad("stt", (m) => seen.push(`late ${m.id}`));
    expect(seen).toEqual(["first", "third 7", "late 7"]);
    expect(hooks.isLoaded("stt")).toBe(true);
    expect(hooks.isLoaded("other")).toBe(false);
  });

  it("the version identity reads the release engine on first use, not when the file loads", () => {
    const source = fs.readFileSync(
      path.resolve(__dirname, "../../electron/friday-version.cjs"),
      "utf8",
    );
    expect(source).not.toMatch(/^const engine = require\(/m);
    expect(source).toContain("const engine = () => require(");
    const version = require_("../../electron/friday-version.cjs") as {
      displayVersion: () => string;
    };
    expect(version.displayVersion()).toMatch(/^\d+\.\d+\.\d+\.\d+$/);
  });

  const loadNetFetch = (insideElectron: boolean) => {
    const Module = require_("node:module") as { _load: (...a: unknown[]) => unknown };
    const original = Module._load;
    const seen: string[] = [];
    Module._load = function (request: unknown, ...rest: unknown[]) {
      if (request === "undici") seen.push("undici");
      return original.call(this, request, ...rest);
    };
    const versions = process.versions as unknown as Record<string, string>;
    if (insideElectron)
      Object.defineProperty(versions, "electron", { value: "31.0.0", configurable: true });
    try {
      const file = require_.resolve("../../electron/net-fetch.cjs");
      delete require_.cache[file];
      require_(file);
      delete require_.cache[file];
    } finally {
      Module._load = original;
      if (insideElectron) delete versions["electron"];
    }
    return seen;
  };

  it("net-fetch does not read undici until the first network call inside Electron", () => {
    expect(loadNetFetch(true)).toEqual([]);
  });

  it("net-fetch outside Electron records the original undici fetch at load, so a test double is seen", () => {
    expect(loadNetFetch(false)).toEqual(["undici"]);
  });
});

describe("the hardware plan survives to the next start", () => {
  const store = require_("../../electron/hardware-plan-store.cjs") as {
    load: (o: Record<string, unknown>) => unknown;
    save: (o: Record<string, unknown>) => Promise<boolean>;
    MAX_AGE_MS: number;
  };
  const fakeOs = (ramGb = 16, cores = 8) => ({
    totalmem: () => ramGb * 1024 ** 3,
    cpus: () => Array.from({ length: cores }, () => ({})),
    arch: () => "x64",
  });
  const hw = { plan: { backend: "gpu", threads: 6 }, memory: { totalGb: 16 } };

  it("round-trips, and discards a plan from another PC, an old one or a damaged one", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-hw-"));
    const file = path.join(dir, "hardware-plan.json");
    try {
      expect(await store.save({ fs, file, os: fakeOs(), hw })).toBe(true);
      expect(store.load({ fs, file, os: fakeOs() })).toEqual(hw);
      expect(store.load({ fs, file, os: fakeOs(32, 8) })).toBeNull();
      expect(store.load({ fs, file, os: fakeOs(16, 12) })).toBeNull();
      expect(
        store.load({ fs, file, os: fakeOs(), now: () => Date.now() + store.MAX_AGE_MS + 1000 }),
      ).toBeNull();
      fs.writeFileSync(file, "{ broken");
      expect(store.load({ fs, file, os: fakeOs() })).toBeNull();
      expect(store.load({ fs, file: path.join(dir, "none.json"), os: fakeOs() })).toBeNull();
      expect(await store.save({ fs, file, os: fakeOs(), hw: null })).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("main.cjs seeds the plan before the first kernel spawn, so its environment has the thread budget", () => {
    const spawn = main.indexOf("async function startKernelNow(root)");
    const body = main.slice(spawn, main.indexOf("kernel = spawn(", spawn));
    expect(body.indexOf("seedHardwareFromDisk();")).toBeGreaterThan(0);
    const env = main.slice(
      main.indexOf("kernel = spawn(", spawn),
      main.indexOf("windowsHide: true,", spawn),
    );
    expect(env).toContain("FRIDAY_THREADS: String(currentPlan().threads)");
    expect(env).toContain("...systemHealth.threadEnv(currentPlan().threads)");
    // A PC with no saved plan (the first start ever) probes before the spawn instead of after it.
    expect(main).toMatch(
      /if \(!lastHardware && !hardwareBoot\) hardwareBoot = detectHardwareCached\(\)[^;]*;\s*\/\/[^\n]*\n\s*await Promise\.race\(\[\s*secretsPrimed,[^;]*;\s*await startKernel\(root\);/,
    );
  });
});

describe("file changes", () => {
  const { createChangeBatcher } = require_("../../electron/change-batcher.cjs") as {
    createChangeBatcher: (o: Record<string, unknown>) => {
      push: (e: Record<string, unknown>) => void;
    };
  };
  it("turns a burst into one dispatch per window and at most one per gap", async () => {
    const c = clock();
    const sent: any[] = [];
    const batcher = createChangeBatcher({
      dispatch: (p: Record<string, unknown>) => sent.push(p),
      now: c.now,
      setTimer: c.setTimer,
    });
    for (let i = 0; i < 300; i += 1) batcher.push({ relative: `a/${i % 70}.json`, file: `${i}` });
    await c.advance(1600);
    expect(sent).toHaveLength(1);
    expect(sent[0].count).toBe(300);
    expect((sent[0].changes as string[]).length).toBe(50);
    batcher.push({ relative: "b.json" });
    await c.advance(2000);
    expect(sent).toHaveLength(1);
    await c.advance(4000);
    expect(sent).toHaveLength(2);
  });

  it("the watcher ignores what plugins write, so a plugin cannot start itself with its own output", () => {
    const text = read("electron/watcher.cjs");
    const list = text.slice(text.indexOf("const IGNORED"), text.indexOf("const isIgnored"));
    const patterns = [...list.matchAll(/^\s+(\/.*\/i?),/gm)].map((m) => m[1]);
    const rx = patterns.map(
      (p) =>
        new RegExp(
          String(p).slice(1, String(p).lastIndexOf("/")),
          String(p).endsWith("i") ? "i" : "",
        ),
    );
    const ignored = (rel: string) => rx.some((r) => r.test(rel));
    for (const rel of [
      "plugins/data/file-change-hotspots/insight.json",
      "plugins\\data\\burst-change-alert\\times.json",
      "plugins/installed/idle-cycle-yield/data/state.json",
      "plugins/sandbox/run1/out.txt",
    ])
      expect(ignored(rel), rel).toBe(true);
    expect(ignored("plugins/installed/idle-cycle-yield/plugin.json")).toBe(false);
    expect(ignored("agents/helper/agent.json")).toBe(false);
    expect(main).toContain("fileChangeBatcher.push({");
    expect(main).not.toMatch(
      /\.dispatch\(\s*capabilityRoots\(\),\s*"on-file-change",\s*\{\s*component: change\.component/,
    );
  });
});

describe("the window comes back at once", () => {
  it("second-instance restores and focuses before anything else and awaits nothing", () => {
    const at = main.indexOf('app.on("second-instance"');
    const handler = main.slice(at, main.indexOf("});", at));
    expect(handler.indexOf("showFridayWindow()")).toBeGreaterThan(0);
    expect(handler.indexOf("showFridayWindow()")).toBeLessThan(
      handler.indexOf("priority.setUiFocus(true)"),
    );
    expect(handler).not.toMatch(/await|setTimeout|async/);
  });

  it("restore and show raise the window process and keep the page unthrottled", () => {
    expect(main).toContain('win.on("restore", wake)');
    expect(main).toContain('win.on("show", wake)');
    expect(main).toContain("setBackgroundThrottling(false)");
    expect(main).toContain("backgroundThrottling: false");
  });

  it("the Chromium switches keep occlusion and efficiency throttling off for the window", () => {
    const sw = require_("../../electron/chromium-switches.cjs") as {
      disableFeaturesValue: () => string;
      gpuSwitches: (o: Record<string, unknown>) => string[][];
      backgroundSwitches: () => string[][];
    };
    const features = sw.disableFeaturesValue().split(",");
    for (const f of [
      "CalculateNativeWinOcclusion",
      "UseEcoQoSForBackgroundProcess",
      "WinUseBrowserSpellChecker",
      "HardwareMediaKeyHandling",
    ]) {
      expect(features).toContain(f);
    }
    expect(sw.backgroundSwitches().map((x) => x[0])).toContain("disable-renderer-backgrounding");
    // No blanket GPU switch: the blocklist is only lifted by the owner's opt-in, and never in software mode.
    expect(sw.gpuSwitches({ env: {} })).toEqual([]);
    expect(sw.gpuSwitches({ env: { FRIDAY_GPU_IGNORE_BLOCKLIST: "1" } })).toEqual([
      ["ignore-gpu-blocklist"],
    ]);
    expect(
      sw.gpuSwitches({ env: { FRIDAY_GPU_IGNORE_BLOCKLIST: "1" }, softwareMode: true }),
    ).toEqual([]);
    expect(read("electron/pre-ready.cjs")).toContain(
      'app.commandLine.appendSwitch("disable-features", chromiumSwitches.disableFeaturesValue())',
    );
  });

  it("every helper process steps aside from its first instruction, the kernel keeps full speed while it starts", () => {
    const prio = require_("../../electron/process-priority.cjs") as {
      BACKGROUND_ROLES: Set<string>;
    };
    for (const role of ["stt", "wake", "sandbox", "plugin", "runner"])
      expect(prio.BACKGROUND_ROLES.has(role)).toBe(true);
    expect(prio.BACKGROUND_ROLES.has("kernel")).toBe(false);
    expect(prio.BACKGROUND_ROLES.has("tts")).toBe(false);
    const life = require_("../../electron/app-lifecycle.cjs") as {
      onTrackedSpawn: (fn: ((role: string, child: unknown) => void) | null) => void;
      trackOwned: (role: string, child: unknown, command: string) => boolean;
    };
    const seen: string[] = [];
    life.onTrackedSpawn((role) => seen.push(role));
    life.trackOwned("sandbox", { pid: 1 }, "x");
    life.onTrackedSpawn(null);
    expect(seen).toEqual(["sandbox"]);
    expect(main).toContain("appLifecycle.onTrackedSpawn(");
  });

  it("focus changes never read the process list on the caller's turn", () => {
    const prio = require_("../../electron/process-priority.cjs") as {
      createPriorityManager: (o: Record<string, unknown>) => {
        setUiFocus: (f: boolean) => boolean;
      };
    };
    let reads = 0;
    const queued: Array<() => void> = [];
    const m = prio.createPriorityManager({
      platform: "win32",
      env: {},
      osModule: { constants: { priority: {} }, setPriority: () => undefined },
      getMetrics: () => {
        reads += 1;
        return [];
      },
      schedule: (fn: () => void) => queued.push(fn),
    });
    expect(m.setUiFocus(true)).toBe(true);
    expect(m.setUiFocus(false)).toBe(true);
    expect(reads).toBe(0);
    expect(queued).toHaveLength(1);
    queued[0]?.();
    expect(reads).toBe(1);
  });
});

describe("the boot path", () => {
  const body = (from: string, to: string) =>
    main.slice(main.indexOf(from), main.indexOf(to, main.indexOf(from)));

  it("starts the kernel straight after the window: the first-paint phase is not awaited, idle work waits for FRIDAY ready", () => {
    expect(main).toContain(
      'startupTasks.setGate("after-first-paint", () => afterFirstPaint(3000))',
    );
    expect(main).toContain('startupTasks.setGate("idle", async () => {');
    const gate = main.slice(main.indexOf('startupTasks.setGate("idle"'));
    expect(gate.slice(0, 400)).toContain("fridayReady");
    expect(gate.slice(0, 600)).toContain("scheduler.whenCalm(");
    // Not awaited: neither the tray phase nor the first-paint phase holds the folder work or the kernel.
    expect(main).not.toContain('await startupTasks.runPhase("after-first-paint");');
    const phase = main.indexOf('void startupTasks.runPhase("after-first-paint");');
    expect(phase).toBeGreaterThan(0);
    expect(main.indexOf("await startKernel(root);", phase)).toBeGreaterThan(phase);
    expect(main).toContain(
      'if (milestone === "window-shown" || milestone === "renderer-loaded") firstPaintResolve();',
    );
  });

  it("the order after the window: tray, folder work in chunks, secrets (capped), kernel, then the startup flow", () => {
    const handler = main.slice(main.indexOf("await earlySplash.whenPainted(350)"));
    const order = [
      "createWindow();",
      'void startupTasks.runPhase("critical");',
      "await prepareRootAfterWindow(root);",
      "await startKernel(root);",
      'id: "startup-flow"',
      'void startupTasks.runPhase("critical");',
    ];
    let at = -1;
    for (const needle of order) {
      const next = handler.indexOf(needle, at + 1);
      expect(next, needle).toBeGreaterThan(at);
      at = next;
    }
    // The tray and the startup flow are critical (no calm gate); the tray is not an after-first-paint task any more.
    expect(handler).toMatch(/id: "tray",\s*\/\/[^\n]*\n\s*\/\/[^\n]*\n\s*phase: "critical"/);
    expect(handler).toMatch(/id: "startup-flow",\s*phase: "critical"/);
    expect(handler).not.toMatch(/id: "startup-flow",\s*phase: "idle"/);
    // Idle phase has a total budget.
    expect(main).toContain('runPhase("idle", { budgetMs: IDLE_PHASE_BUDGET_MS })');
    // The folder work is not done before the window any more.
    const before = handler.slice(0, handler.indexOf("createWindow();"));
    for (const call of [
      "storageManager.prepare(",
      "ensureCanonicalConfig(",
      "runDataBootSteps(",
      "healStaleBootState(",
      "loginItem.migrate(",
    ]) {
      expect(before, call).not.toContain(call);
    }
    // Every chunk yields to the message loop and names itself on the splash.
    const chunks = main.slice(main.indexOf("async function prepareRootAfterWindow"));
    expect(chunks.slice(0, 4500).match(/await yieldToLoop\(\)/g)?.length).toBeGreaterThanOrEqual(3);
    expect(chunks.slice(0, 4500)).toContain("earlySplash.status(text)");
  });

  it("starts the deferred work as scheduler tasks in order, never inline", () => {
    const fn = body("function startAfterKernel(", "function startPressureMonitor(");
    const order = ["hardware", "workspace", "runtimes", "providers", "plugins"].map((id) =>
      fn.indexOf(`id: "${id}"`),
    );
    expect(order.every((i) => i > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(fn).toContain("scheduler.startDeferred()");
    expect(fn).not.toMatch(/setInterval/);
  });

  it("runs no synchronous process in the start path", () => {
    const start = body("function startAfterKernel(", "function startPressureMonitor(");
    const chain = body("app\n  .whenReady()\n  .then(async () => {", "function startAfterKernel(");
    for (const text of [start, chain])
      expect(text).not.toMatch(/\b(execSync|spawnSync|execFileSync)\b/);
  });

  it("answers repeat kernel waits from the last health answer and runs the ready effects once per instance", () => {
    const fn = body("async function waitForKernel(", "function createCoreWiring(");
    expect(fn).toContain("kernelReadyEffects === kernelInstanceId");
    expect(fn).toContain("if (kernelReadyEffects !== kernelInstanceId) {");
    expect(fn).not.toContain("if (!identity) continue;");
    expect(fn.match(/connectSessionStream\(\)/g)?.length).toBe(1);
    expect(fn.match(/coreWiring\.onKernelReady\(\)/g)?.length).toBe(1);
  });

  it("a small PC starts no engine by itself, and the tier comes from the real hardware", () => {
    expect(main).toContain("autoStartEngines: scheduler.policy().autoStartEngines");
    // The flow hands the tier's switch to the one boot-engine rule (model-residency.cjs bootEngines: none on a T0 PC,
    // only Ollama otherwise), tested against the real function in model-residency.test.ts.
    expect(read("electron/startup.cjs")).toContain(
      "autoStartEngines: ctx.autoStartEngines !== false",
    );
    expect(read("electron/startup.cjs")).toContain("bootEngines(engines");
    expect(main).toContain("applyPcTier(startupScheduler.tierFromHardware(hw))");
    expect(main).toMatch(/function applyPcTier\(tier\) \{\s*scheduler\.setTier\(tier\);/);
  });

  it("records every milestone for every launch, not only in debug runs", () => {
    expect(main).toContain("scheduler.milestone(milestone);");
    expect(main).toContain("log(`startup: ${scheduler.summaryLine()}`)");
    for (const m of ["app-ready", "window-created", "ready-to-show"])
      expect(main).toContain(`scheduler.milestone("${m}")`);
  });
});

describe("the graphics report", () => {
  const gpu = require_("../../electron/gpu-status.cjs") as {
    describeGpu: (s: unknown, i: unknown, o?: Record<string, unknown>) => any;
  };
  const info = {
    gpuDevice: [
      { vendorId: 32902, deviceString: "UHD 630", active: false },
      {
        vendorId: 4318,
        deviceId: 7936,
        deviceString: "GeForce RTX 2060",
        driverVersion: "610.1",
        active: true,
      },
    ],
    auxAttributes: { glImplementationParts: "(gl=egl-angle,angle=d3d11)", optimus: true },
  };
  it("names the adapter, the ANGLE backend, and what is on the card", () => {
    const r = gpu.describeGpu(
      {
        gpu_compositing: "enabled_on",
        rasterization: "enabled_on",
        webgl: "enabled",
        skia_graphite: "disabled_off",
      },
      info,
      { preference: "High performance requested for FRIDAY" },
    );
    expect(r.accelerated).toBe(true);
    expect(r.adapter.vendor).toBe("NVIDIA");
    expect(r.adapter.device).toBe("GeForce RTX 2060");
    expect(r.angle).toContain("d3d11");
    expect(r.hybrid).toBe(true);
    expect(r.text).toContain("card in use");
    expect(r.text).toContain("GeForce RTX 2060");
  });
  it("says why a window is drawn in software, and never throws on missing data", () => {
    const soft = gpu.describeGpu(
      { gpu_compositing: "disabled_software", rasterization: "disabled_software" },
      null,
    );
    expect(soft.accelerated).toBe(false);
    expect(soft.softwareFeatures).toContain("compositing");
    expect(soft.softwareReason).toContain("software");
    expect(gpu.describeGpu(null, undefined).accelerated).toBeNull();
    expect(gpu.describeGpu({}, null, { softwareMode: true }).softwareReason).toContain("crashed");
  });
  it("is reachable: one IPC, a preload entry and a budget row", () => {
    expect(main).toContain('ipcMain.handle("gpu:status"');
    expect(read("electron/preload.cjs")).toContain('ipcRenderer.invoke("gpu:status")');
    expect(read("electron/ipc-budget-table.cjs")).toContain('"gpu:status": "quick"');
  });
});

describe("the idle phase, the boot screen and the taskbar (staged start, part two)", () => {
  const registry = () =>
    (
      require_("../../electron/startup-tasks.cjs") as {
        createStartupRegistry: () => {
          register: (t: { id: string; phase?: string; run: () => unknown }) => string;
          setGate: (phase: string, gate: () => unknown) => void;
          runPhase: (phase: string, opts?: { budgetMs?: number }) => Promise<Array<{ id: string }>>;
        };
      }
    ).createStartupRegistry();

  it("the idle phase has a total budget: past it the rest runs without waiting for the gate", async () => {
    const reg = registry();
    let gated = 0;
    reg.setGate("idle", async () => {
      gated += 1;
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    const ran: string[] = [];
    for (const id of ["a", "b", "c", "d", "e"])
      reg.register({ id, phase: "idle", run: () => void ran.push(id) });
    await reg.runPhase("idle", { budgetMs: 50 });
    expect(ran).toEqual(["a", "b", "c", "d", "e"]);
    // Two gates fit in the budget; the last three ran without one.
    expect(gated).toBeLessThan(5);
    expect(gated).toBeGreaterThanOrEqual(1);
  });

  it("a critical task has no gate: it starts at once whatever the idle gate does", async () => {
    const reg = registry();
    reg.setGate("idle", () => new Promise(() => undefined));
    const ran: string[] = [];
    reg.register({ id: "startup-flow", phase: "critical", run: () => void ran.push("flow") });
    reg.register({ id: "later", phase: "idle", run: () => void ran.push("later") });
    await reg.runPhase("critical");
    expect(ran).toEqual(["flow"]);
  });

  it("deferred work ignores the owner's input while the boot screen shows, and waits for it afterwards", async () => {
    const make = (booting: boolean) => {
      const c = clock();
      const ran: string[] = [];
      const sched = mod.createStartupScheduler({
        now: c.now,
        setTimer: c.setTimer,
        // The owner touched the window this very moment, and keeps doing so.
        lastInputAt: () => c.now(),
        isBooting: () => booting,
        tier: "T1",
      });
      sched.define({ id: "x", cost: "cpu", run: () => void ran.push("x") });
      sched.startDeferred();
      return { c, ran };
    };
    const during = make(true);
    for (let i = 0; i < 12; i += 1) await during.c.advance(300);
    expect(during.ran).toEqual(["x"]);
    // After the boot screen the same fresh input holds the work back (T1 waits 2.5 s of quiet).
    const after = make(false);
    for (let i = 0; i < 6; i += 1) await after.c.advance(300);
    expect(after.ran).toEqual([]);
  });

  it("priority: the same focus state with a fresh process list reads and sets nothing", () => {
    const prio = require_("../../electron/process-priority.cjs") as {
      createPriorityManager: (o: Record<string, unknown>) => {
        setUiFocus: (f: boolean) => boolean;
        refresh: () => void;
      };
    };
    let reads = 0;
    let sets = 0;
    let t = 0;
    const m = prio.createPriorityManager({
      platform: "win32",
      env: {},
      osModule: {
        constants: { priority: {} },
        setPriority: () => {
          sets += 1;
        },
      },
      getMetrics: () => {
        reads += 1;
        return [{ pid: 5, type: "Tab" }];
      },
      schedule: (fn: () => void) => fn(),
      now: () => t,
    });
    m.setUiFocus(true);
    const afterFirst = sets;
    expect(reads).toBe(1);
    for (let i = 0; i < 10; i += 1) m.setUiFocus(true);
    expect(reads).toBe(1);
    expect(sets).toBe(afterFirst);
    // The other state re-uses the cached list (no process read), and applies once.
    m.setUiFocus(false);
    expect(reads).toBe(1);
    expect(sets).toBeGreaterThan(afterFirst);
    // An old list, or a refresh after a process change, is read again.
    t = 60_000;
    m.setUiFocus(true);
    expect(reads).toBe(2);
    m.refresh();
    m.setUiFocus(false);
    expect(reads).toBe(3);
    expect(main).toContain("priority.refresh();");
  });

  it("window events are one trailing call, and a burst arms one timer", () => {
    const vis = require_("../../electron/app-visibility.cjs") as {
      createTrailingCall: (
        run: () => void,
        o: Record<string, unknown>,
      ) => {
        call: () => boolean;
        flush: () => boolean;
        cancel: () => void;
        pending: () => boolean;
      };
      WINDOW_SETTLE_MS: number;
    };
    expect(vis.WINDOW_SETTLE_MS).toBeGreaterThanOrEqual(100);
    expect(vis.WINDOW_SETTLE_MS).toBeLessThanOrEqual(200);
    const armed: Array<{ fn: () => void; ms: number }> = [];
    let runs = 0;
    const call = vis.createTrailingCall(() => (runs += 1), {
      setTimer: (fn: () => void, ms: number) => {
        armed.push({ fn, ms });
        return { unref() {} };
      },
      clearTimer: () => undefined,
    });
    // focus, show, restore, focus again: one timer, one run.
    expect([call.call(), call.call(), call.call(), call.call()]).toEqual([
      true,
      false,
      false,
      false,
    ]);
    expect(armed).toHaveLength(1);
    expect(armed[0]?.ms).toBe(vis.WINDOW_SETTLE_MS);
    armed[0]?.fn();
    expect(runs).toBe(1);
    expect(call.pending()).toBe(false);
    // The next burst arms again, and a flush runs it now.
    call.call();
    expect(call.flush()).toBe(true);
    expect(runs).toBe(2);
    expect(call.flush()).toBe(false);
  });

  it("the window's saved state is written only when it changed, off the event's own turn", () => {
    const save = main.slice(
      main.indexOf("function saveWindowState()"),
      main.indexOf("/** Push maximize"),
    );
    expect(save).toContain("if (key === lastSavedWindowState) return;");
    expect(save).toContain("if (stored === key) return;");
    expect(main).toContain("saveTimer = setTimeout(() => setImmediate(saveWindowState), 400);");
  });

  it("the tray rebuilds its tooltip and menu only when they differ, and is created first (critical)", () => {
    const text = read("electron/tray.cjs");
    expect(text).toContain("if (text !== shownTooltip)");
    expect(text).toContain("if (key !== shownMenuKey)");
    // The menu key now covers every state the menu draws (pause, mute, speaking), so no item is ever stale.
    expect(text).toContain(
      'const key = [s.paused ? 1 : 0, s.muted ? 1 : 0, auto && s.speaking ? 1 : 0].join("");',
    );
    expect(text).toContain("return { tooltip: tooltipText, items, key };");
  });
});
