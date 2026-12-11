/**
 * The bootstrap entry puts the splash up before the main process graph loads, and everything Chromium must hear before
 * `ready` (switches, graphics fallback, portable folders, the page scheme) lives in electron/pre-ready.cjs, which both
 * the bootstrap and main.cjs apply (once per process). Fake apps, temp folders, no window.
 */
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { TEMP_RM_OPTIONS } from "./helpers/temp-dir";

const require_ = createRequire(import.meta.url);
const root = path.resolve(__dirname, "..", "..");
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");
type Switch = [string, string | undefined];
const preReady = require_("../../electron/pre-ready.cjs") as {
  applyLaunchArgs: (argv: string[], env: Record<string, string>) => void;
  isHarness: (env: Record<string, string>) => boolean;
  apply: (o: Record<string, unknown>) => {
    portableMode: { portable: boolean };
    gpuGuard: { softwareMode: () => boolean };
    attachLog: (fn: (m: string) => void) => void;
  };
  reset: () => void;
  anotherInstanceRunning: (file: string, argv?: string[]) => boolean;
};

function fakeApp(userData: string) {
  const switches: Switch[] = [];
  let softwareDrawing = 0;
  return {
    app: {
      getPath: () => userData,
      setPath: () => undefined,
      commandLine: { appendSwitch: (name: string, value?: string) => switches.push([name, value]) },
      disableHardwareAcceleration: () => (softwareDrawing += 1),
    },
    switches,
    software: () => softwareDrawing,
  };
}

describe("package.json starts the bootstrap entry", () => {
  it("main points at electron/bootstrap.cjs, which is packed with the rest of electron/", () => {
    const pkg = JSON.parse(read("package.json"));
    expect(pkg.main).toBe("electron/bootstrap.cjs");
    expect(read("electron-builder.yml")).toContain("electron/**");
    expect(fs.existsSync(path.join(root, "electron/bootstrap.cjs"))).toBe(true);
    // The dev command and the harness still start main.cjs directly.
    expect(pkg.scripts["desktop:start"]).toBe("electron electron/main.cjs");
  });
});

describe("pre-ready", () => {
  it("turns launch arguments into the environment, the way the installer smoke passes them", () => {
    const env: Record<string, string> = {};
    preReady.applyLaunchArgs(
      [
        "FRIDAY.exe",
        "--friday-boot-selftest",
        '--friday-workspace="C:\\FRIDAY Data"',
        "friday-python=py",
        "--friday-progress=C:\\p.jsonl",
        "--friday-kernel-port=8766",
      ],
      env,
    );
    expect(env).toMatchObject({
      FRIDAY_BOOT_SELFTEST: "1",
      FRIDAY_WORKSPACE_ROOT: "C:\\FRIDAY Data",
      FRIDAY_PYTHON: "py",
      FRIDAY_READINESS_PROGRESS: "C:\\p.jsonl",
      FRIDAY_KERNEL_PORT: "8766",
    });
    expect(preReady.isHarness(env)).toBe(true);
    expect(preReady.isHarness({})).toBe(false);
    expect(preReady.isHarness({ FRIDAY_READINESS: "1" })).toBe(true);
  });

  it("sets the Chromium switches once, and draws in software for the restart after a driver fault only", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-preready-"));
    try {
      const normal = fakeApp(dir);
      preReady.reset();
      const first = preReady.apply({ app: normal.app, env: {} });
      const names = normal.switches.map((s) => s[0]);
      expect(names).toContain("disable-features");
      expect(names).toContain("disable-renderer-backgrounding");
      expect(normal.software()).toBe(0);
      // A second call (main.cjs after the bootstrap) is the same answer and sets nothing again.
      expect(preReady.apply({ app: normal.app, env: {} })).toBe(first);
      expect(normal.switches.length).toBe(names.length);

      // A strike was recorded: the next start draws in software once (before ready), the one after tries the card.
      fs.writeFileSync(
        path.join(dir, "gpu-fallback.json"),
        JSON.stringify({
          softwareSince: Date.now(),
          reason: "crashed",
          strikes: 1,
          applied: false,
        }),
      );
      const after = fakeApp(dir);
      preReady.reset();
      preReady.apply({ app: after.app, env: {} });
      expect(after.software()).toBe(1);
      const probe = fakeApp(dir);
      preReady.reset();
      preReady.apply({ app: probe.app, env: {} });
      expect(probe.software()).toBe(0);
      // The harness runs keep the defaults and never take the software path from the marker.
      fs.writeFileSync(
        path.join(dir, "gpu-fallback.json"),
        JSON.stringify({
          softwareSince: Date.now(),
          reason: "crashed",
          strikes: 1,
          applied: false,
        }),
      );
      const harness = fakeApp(dir);
      preReady.reset();
      preReady.apply({ app: harness.app, env: { FRIDAY_READINESS: "1" } });
      expect(harness.software()).toBe(0);
      expect(harness.switches.map((s) => s[0])).not.toContain("disable-renderer-backgrounding");
    } finally {
      preReady.reset();
      fs.rmSync(dir, TEMP_RM_OPTIONS);
    }
  });

  it("declares the privileged page scheme before ready (it cannot be declared afterwards)", () => {
    const source = read("electron/pre-ready.cjs");
    expect(source).toContain('require("./renderer.cjs").registerScheme()');
    expect(source.indexOf("registerScheme()")).toBeGreaterThan(source.indexOf("disable-features"));
    expect(read("electron/renderer.cjs")).toContain("registerSchemesAsPrivileged");
  });
});

describe("bootstrap.cjs", () => {
  const source = read("electron/bootstrap.cjs");

  it("shows the splash first and loads main.cjs after ready, only for a normal interactive start", () => {
    expect(source).toContain("preReady.apply({ app })");
    expect(source).toContain("early.shouldShow(");
    expect(source).toContain("!preReady.isHarness(env)");
    // The first frame is waited for (not only the page load), with a cap, before the big synchronous load.
    expect(source).toContain("await splash.whenPainted(PAINT_CAP_MS)");
    expect(source).toContain("const PAINT_CAP_MS = 1500;");
    // main.cjs is required in the harness / no-splash branch right away and in the splash branch after ready.
    const straight = source.indexOf('require("./main.cjs")');
    const deferred = source.lastIndexOf("loadMain(splash);");
    expect(straight).toBeGreaterThan(-1);
    expect(deferred).toBeGreaterThan(source.indexOf("app.whenReady()"));
    expect(deferred).toBeGreaterThan(source.indexOf("await splash.whenPainted("));
    expect(source.lastIndexOf('require("./main.cjs");')).toBeLessThan(
      source.indexOf("early.create("),
    );
    // A load failure is shown and exits instead of leaving a splash on screen.
    expect(source).toContain("splash.close()");
    expect(source).toContain('showErrorBox(\n        "FRIDAY failed to start"');
  });

  it("turns the compile cache on before main.cjs loads, arms the stall journal, and waits for a previous FRIDAY without blocking", () => {
    // main.cjs (the biggest compile of the start) and everything it requires load from V8's code cache.
    expect(source).toContain("enableCompileCache?.(");
    expect(source).toContain('"compile-cache"');
    const cache = source.indexOf("enableCompileCache(app, env);");
    const arm = source.indexOf("armStallJournal(app, env);");
    expect(cache).toBeGreaterThan(source.indexOf("preReady.apply({ app })"));
    expect(arm).toBeGreaterThan(cache);
    expect(arm).toBeLessThan(source.indexOf("early.create("));
    // A relaunch waits with a timer on the paint-then-load path, not with a blocking sleep.
    expect(source).toContain("waitForPreviousInstanceAsync");
    expect(source.indexOf("await waitForPreviousFriday(app, splash);")).toBeLessThan(
      source.lastIndexOf("loadMain(splash);"),
    );
    expect(source).not.toMatch(/Atomics\.wait/);
  });

  it("main.cjs takes the splash the bootstrap made and notes its marks in the timeline", () => {
    const main = read("electron/main.cjs");
    expect(main).toContain("globalThis.__fridayBootstrap && globalThis.__fridayBootstrap.splash");
    expect(main).toContain("scheduler.milestone(name, undefined, at)");
    expect(main).toContain('require("./pre-ready.cjs").applyLaunchArgs()');
    expect(main).toContain("preReady.apply({ app })");
    // The harness blocks stay in main.cjs (they run before ready in the same order as before).
    expect(main.indexOf("preReady.apply({ app })")).toBeLessThan(
      main.indexOf("if (process.env.FRIDAY_BOOT_SELFTEST) {\n  app.disableHardwareAcceleration()"),
    );
  });

  it("a second launch while FRIDAY runs does not flash a splash, a restart does", () => {
    const { anotherInstanceRunning } = require_("../../electron/pre-ready.cjs") as {
      anotherInstanceRunning: (file: string, argv?: string[]) => boolean;
    };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-boot-"));
    try {
      const file = path.join(dir, "lifecycle.json");
      expect(anotherInstanceRunning(file, [])).toBe(false); // no record
      fs.writeFileSync(file, JSON.stringify({ pid: process.ppid }));
      expect(anotherInstanceRunning(file, [])).toBe(true); // a live other process
      expect(anotherInstanceRunning(file, ["--friday-restart=1"])).toBe(false); // waits for it, with the splash
      fs.writeFileSync(file, JSON.stringify({ pid: process.pid }));
      expect(anotherInstanceRunning(file, [])).toBe(false); // this very process
      fs.writeFileSync(file, JSON.stringify({ pid: 2 ** 22 + 12345 }));
      expect(anotherInstanceRunning(file, [])).toBe(false); // a dead pid
      fs.writeFileSync(file, "{not json");
      expect(anotherInstanceRunning(file, [])).toBe(false);
    } finally {
      fs.rmSync(dir, TEMP_RM_OPTIONS);
    }
  });
});

describe("the timeline records the bootstrap and the sync steps", () => {
  it("milestones noted before the scheduler existed land in order", () => {
    const sched = require_("../../electron/startup-scheduler.cjs") as {
      createStartupScheduler: (o: Record<string, unknown>) => {
        milestone: (name: string, extra?: unknown, at?: number) => { ms: number };
        timeline: () => Array<{ name: string; ms: number }>;
        summaryLine: () => string;
      };
      MILESTONES: string[];
    };
    let t = 1_000_500;
    const s = sched.createStartupScheduler({ now: () => t, startedAt: 1_000_000 });
    s.milestone("process-start");
    s.milestone("bootstrap", undefined, 1_000_030);
    s.milestone("splash-created", undefined, 1_000_045);
    t = 1_000_900;
    s.milestone("window-shown");
    expect(s.timeline().map((row) => row.name)).toEqual([
      "bootstrap",
      "splash-created",
      "process-start",
      "window-shown",
    ]);
    for (const name of ["bootstrap", "splash-created", "secrets-ready", "boot-sync-done"]) {
      expect(sched.MILESTONES).toContain(name);
    }
  });
});

describe("the graphics fallback can be tried again", () => {
  const main = read("electron/main.cjs");
  it("gpu:retry clears the strikes, restarts only a start that draws in software, and gpu:status reports the fallback", () => {
    expect(main).toContain('ipcMain.handle("gpu:retry"');
    expect(main).toContain("gpuGuard.reset()");
    expect(main).toContain('before.mode === "software"');
    expect(main).toContain('life.requestRestart("gpu-retry")');
    expect(main).toContain("fallback: gpuGuard.status()");
    expect(main).toContain("systemHealth.GPU_CLEAN_MS");
    expect(main).toContain("gpuGuard.markHealthy()");
    expect(read("electron/preload.cjs")).toContain(
      'retryGpu: () => ipcRenderer.invoke("gpu:retry")',
    );
    expect(read("electron/ipc-budget-table.cjs")).toContain('"gpu:retry": "quick"');
    const gpu = require_("../../electron/gpu-status.cjs") as {
      describeGpu: (
        s: unknown,
        i: unknown,
        o: Record<string, unknown>,
      ) => { text: string; fallback: unknown };
    };
    const probing = gpu.describeGpu({ gpu_compositing: "enabled_on" }, null, {
      fallback: { mode: "probing", strikes: 1 },
    });
    expect(probing.text).toContain("card tried again after an earlier driver fault");
    const held = gpu.describeGpu({ gpu_compositing: "disabled_software" }, null, {
      softwareMode: true,
      fallback: { mode: "software", held: true, strikes: 3 },
    });
    expect(held.text).toContain("Try the graphics card again");
    expect(held.fallback).toMatchObject({ held: true });
  });
});

describe("state:getMany answers several stores in one round trip", () => {
  it("is registered with a bridge entry, a budget and a cap of 32 names", () => {
    const main = read("electron/main.cjs");
    expect(main).toContain('ipcMain.handle("state:getMany"');
    expect(main).toContain(".slice(0, 32)");
    expect(main).toContain(
      'ipcMain.handle("state:get", (_e, namespace) => readStateNamespace(namespace))',
    );
    expect(read("electron/preload.cjs")).toContain(
      'getStateMany: (namespaces) => ipcRenderer.invoke("state:getMany", namespaces)',
    );
    expect(read("electron/ipc-budget-table.cjs")).toContain('"state:getMany": "quick"');
  });
});
