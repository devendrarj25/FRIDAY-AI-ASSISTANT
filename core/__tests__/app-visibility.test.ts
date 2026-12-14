/**
 * The window, power and display lifecycle in the main process: one visibility event for the page, instant resume,
 * graphics fallback that tries the card again, shutdown that leaves nothing behind, and no synchronous spawn creeping
 * onto the main loop. Pure modules with injected senders, plus source pins for the wiring in main.cjs.
 */
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const root = path.resolve(__dirname, "..", "..");
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");
const vis = require_("../../electron/app-visibility.cjs") as {
  createAppVisibility: (o: Record<string, unknown>) => {
    setWindow: (s: string) => unknown;
    setPower: (k: string) => unknown;
    attachWindow: (win: unknown, o?: Record<string, unknown>) => void;
    attachPower: (p: unknown) => void;
    get: () => Record<string, unknown>;
    isActive: () => boolean;
  };
  boundsVisibleOn: (displays: unknown[], bounds: unknown) => boolean;
};

type Event = {
  state: string;
  window: string;
  suspended: boolean;
  locked: boolean;
  active: boolean;
  seq: number;
};

function tracker() {
  const events: Event[] = [];
  const v = vis.createAppVisibility({
    send: (channel: string, payload: Event) => {
      expect(channel).toBe("app:visibility");
      events.push(payload);
    },
    now: () => 1000,
  });
  return { v, events };
}

describe("app:visibility", () => {
  it("is not active until the window is shown, and a repeat of the same state sends nothing", () => {
    const { v, events } = tracker();
    expect(v.isActive()).toBe(false);
    v.setWindow("visible");
    v.setWindow("visible");
    expect(events.map((e) => e.state)).toEqual(["visible"]);
    expect(events[0]).toMatchObject({ window: "visible", active: true, seq: 1 });
    v.setWindow("minimized");
    v.setWindow("visible");
    expect(events.map((e) => e.state)).toEqual(["visible", "minimized", "visible"]);
    expect(events.map((e) => e.seq)).toEqual([1, 2, 3]);
  });

  it("sleep, wake, lock and unlock each report, and the page is active again only when all clear", () => {
    const { v, events } = tracker();
    v.setWindow("visible");
    v.setPower("suspend");
    expect(v.get()).toMatchObject({ state: "suspended", suspended: true, active: false });
    v.setPower("lock-screen");
    v.setPower("resume");
    // Awake again but still locked: the page stays paused.
    expect(v.get()).toMatchObject({
      state: "resumed",
      suspended: false,
      locked: true,
      active: false,
    });
    v.setPower("unlock-screen");
    expect(v.get()).toMatchObject({ state: "unlocked", locked: false, active: true });
    expect(events.map((e) => e.state)).toEqual([
      "visible",
      "suspended",
      "locked",
      "resumed",
      "unlocked",
    ]);
    // A power event this module does not know sends nothing.
    expect(v.setPower("thermal-state-change")).toBeNull();
    expect(events).toHaveLength(5);
  });

  it("follows a window's show, hide, minimize and restore, and calls onVisible the moment it is back", () => {
    const handlers: Record<string, () => void> = {};
    let minimized = false;
    let visible = false;
    const win = {
      on: (event: string, fn: () => void) => (handlers[event] = fn),
      isDestroyed: () => false,
      isMinimized: () => minimized,
      isVisible: () => visible,
    };
    const shown: string[] = [];
    const { v, events } = tracker();
    v.attachWindow(win, { onVisible: () => shown.push("visible") });
    expect(events).toHaveLength(0); // created hidden: nothing changed yet
    visible = true;
    handlers["show"]!();
    minimized = true;
    handlers["minimize"]!();
    minimized = false;
    handlers["restore"]!();
    visible = false;
    handlers["hide"]!();
    expect(events.map((e) => e.state)).toEqual(["visible", "minimized", "visible", "hidden"]);
    expect(shown).toEqual(["visible", "visible"]);
  });

  it("follows powerMonitor", () => {
    const listeners = new Map<string, () => void>();
    const { v } = tracker();
    v.attachPower({ on: (event: string, fn: () => void) => listeners.set(event, fn) });
    expect([...listeners.keys()].sort()).toEqual([
      "lock-screen",
      "resume",
      "suspend",
      "unlock-screen",
    ]);
    listeners.get("suspend")!();
    expect(v.get()["suspended"]).toBe(true);
  });

  it("a sender that throws never stops the tracker", () => {
    const v = vis.createAppVisibility({
      send: () => {
        throw new Error("window gone");
      },
    });
    expect(() => v.setWindow("visible")).not.toThrow();
    expect(v.get()["state"]).toBe("visible");
  });
});

describe("a display change never leaves the window off every screen", () => {
  const display = (x: number, y: number, width: number, height: number) => ({
    workArea: { x, y, width, height },
  });
  it("keeps a window that is mostly on a screen, and flags one that is not", () => {
    const one = [display(0, 0, 1920, 1040)];
    expect(vis.boundsVisibleOn(one, { x: 100, y: 100, width: 1200, height: 800 })).toBe(true);
    expect(vis.boundsVisibleOn(one, { x: 1800, y: 100, width: 1200, height: 800 })).toBe(false);
    expect(vis.boundsVisibleOn(one, { x: 2500, y: 100, width: 1200, height: 800 })).toBe(false);
    const two = [display(0, 0, 1920, 1040), display(1920, 0, 1920, 1040)];
    expect(vis.boundsVisibleOn(two, { x: 2500, y: 100, width: 1200, height: 800 })).toBe(true);
    expect(vis.boundsVisibleOn([], { x: 5000, y: 5000, width: 10, height: 10 })).toBe(true);
  });
});

describe("main.cjs wires the lifecycle", () => {
  const main = read("electron/main.cjs");
  it("sends and answers app:visibility, follows the window and the power monitor, and repaints at once", () => {
    expect(main).toContain('ipcMain.handle("app:visibility", () => visibility.get())');
    expect(main).toContain(
      'visibility.attachWindow(win, { onVisible: () => repaintWindow("shown") })',
    );
    expect(main).toContain("visibility.attachPower(powerMonitor)");
    expect(main).toContain("target.webContents.invalidate()");
    const preload = read("electron/preload.cjs");
    expect(preload).toContain('getVisibility: () => ipcRenderer.invoke("app:visibility")');
    expect(preload).toContain('onVisibility: on("app:visibility")');
    expect(read("electron/ipc-budget-table.cjs")).toContain('"app:visibility": "quick"');
  });

  it("recovers after sleep and unlock, and after a display change", () => {
    expect(main).toContain('powerMonitor.on("resume", () => recoverAfterWake("sleep"))');
    expect(main).toContain('powerMonitor.on("unlock-screen", () => recoverAfterWake("unlock"))');
    expect(main).toContain('screen.on("display-metrics-changed", displayChanged)');
    expect(main).toContain("keepWindowOnScreen()");
    expect(main).toContain('interfaceRecovery?.rendererGone?.("crashed-after-sleep")');
  });

  it("keeps the services at full speed: no service module listens to the visibility event", () => {
    for (const file of [
      "electron/stt.cjs",
      "electron/wake-engine.cjs",
      "electron/models.cjs",
      "electron/sandbox.cjs",
    ]) {
      expect(read(file)).not.toContain("app:visibility");
    }
    // The window is not backgrounded: voice, the live task view and PC control keep their pace (chromium-switches.cjs).
    expect(main).toContain("backgroundThrottling: false");
  });

  it("recovers a page that died or stopped answering (existing handlers stay)", () => {
    expect(main).toContain('win.webContents.on("render-process-gone"');
    expect(main).toContain('require("./window-hang.cjs").watchWindowHang');
    expect(main).toContain('win.on("session-end"');
  });
});

describe("shutdown leaves no process behind", () => {
  const main = read("electron/main.cjs");
  it("every long-lived child is tracked by the process registry, which the shutdown steps stop", () => {
    for (const [file, call] of [
      ["electron/stt.cjs", 'trackOwned("stt", child, argv[0])'],
      ["electron/neural-voice.cjs", 'trackOwned("tts", child, exe)'],
      ["electron/wake-engine.cjs", 'trackOwned("wake", child, py[0])'],
      ["electron/llama-runtime.cjs", '"runner", child, bin'],
      ["electron/kernel-tool-run.cjs", 'trackOwned("tool", child, executable)'],
      ["electron/sandbox.cjs", 'trackOwned("sandbox", child'],
      ["electron/terminal.cjs", 'trackOwned("terminal", child, shell)'],
    ] as const) {
      expect(read(file)).toContain(call);
    }
    for (const step of [
      "flush",
      "kernel",
      "stt",
      "tts",
      "wake",
      "sandbox",
      "terminal",
      "lock",
      "windows",
    ]) {
      expect(main).toContain(`lifeSteps.${step} =`);
    }
    // The stores are flushed before anything is killed, and the registry kills what is still alive last.
    const order = require_("../../electron/app-lifecycle.cjs").shutdownPlan().order as string[];
    expect(order.indexOf("flush")).toBeLessThan(order.indexOf("kernel"));
    expect(order.indexOf("lock")).toBeGreaterThan(order.indexOf("kernel"));
    expect(main).toContain("process.on(signal");
    expect(main).toContain('void life.requestShutdown("before-quit")');
  });
});

describe("the main loop is not blocked by a synchronous spawn", () => {
  // Every file that may start a process and wait for it, with the most uses it may have. A new synchronous spawn (a
  // PowerShell probe, a registry query, a version check) freezes the window, the voice pipeline and the boot bar for as
  // long as it runs: use execFile or spawn with a timeout, or add the file here with the reason.
  const ALLOWED: Record<string, { max: number; why: string }> = {
    "app-lifecycle.cjs": {
      max: 8,
      why: "taskkill of owned children while shutting down (stopTreeSync finishes before app.exit) and the process-table reads",
    },
    "bundled-runtime.cjs": { max: 2, why: "runtime extraction on first use" },
    "hidden-process.cjs": {
      max: 8,
      why: "the one hidden-child module: its synchronous wrappers (and their doc comments) have no caller on the main loop",
    },
    "document-extract.cjs": {
      max: 3,
      why: "the OCR the owner asked for; it runs only inside the worker thread of extractAsync",
    },
    "engine-install.cjs": { max: 3, why: "installer probe the owner started" },
    "sense-feed.cjs": {
      max: 2,
      why: "the synchronous reader kept for tests; the feed uses the async one",
    },
    "toolchain.cjs": { max: 2, why: "archive extraction in setup" },
    "voice-weights.cjs": { max: 1, why: "a voice model install the owner started" },
    "windows-path.cjs": {
      max: 2,
      why: "the PATH refresh of setup, Doctor and the build reads the registry once per install job",
    },
  };
  const files = fs
    .readdirSync(path.join(root, "electron"), { withFileTypes: true })
    .flatMap((entry) =>
      entry.isDirectory()
        ? fs
            .readdirSync(path.join(root, "electron", entry.name))
            .filter((f) => f.endsWith(".cjs"))
            .map((f) => `${entry.name}/${f}`)
        : entry.name.endsWith(".cjs")
          ? [entry.name]
          : [],
    );

  it("only the listed modules use execFileSync, spawnSync or execSync, and not more than listed", () => {
    const found: Record<string, number> = {};
    for (const file of files) {
      const count = (read(`electron/${file}`).match(/\b(execFileSync|spawnSync|execSync)\b/g) || [])
        .length;
      if (count) found[file] = count;
    }
    for (const [file, count] of Object.entries(found)) {
      expect(
        ALLOWED[file],
        `${file} uses a synchronous spawn (${count}): ${Object.keys(ALLOWED).join(", ")}`,
      ).toBeDefined();
      expect(count).toBeLessThanOrEqual(ALLOWED[file]!.max);
    }
  });

  it("the boot path, the sense feed and PC awareness use asynchronous process calls", () => {
    expect(read("electron/python.cjs")).not.toMatch(/\bexecFileSync\b/);
    expect(read("electron/python.cjs")).toContain("async function windowsInstalledPythons");
    expect(read("electron/main.cjs")).not.toMatch(/\b(execFileSync|spawnSync|execSync)\b/);
    expect(read("electron/resource-governor.cjs")).not.toMatch(
      /\b(execFileSync|spawnSync|execSync)\b/,
    );
    expect(read("electron/hardware.cjs")).not.toMatch(/\b(execFileSync|spawnSync|execSync)\b/);
    // The probes the owner starts (ollama --version, the install-source registry reads) are asynchronous too.
    for (const file of [
      "installer-catalog.cjs",
      "local-library.cjs",
      "local-sources.cjs",
      "registry-read.cjs",
      "qos.cjs",
    ])
      expect(read(`electron/${file}`)).not.toMatch(/\b(execFileSync|spawnSync|execSync)\b/);
    expect(read("electron/kernel-tool-run.cjs")).toContain("stopProcessTree(child)");
    // The Windows signature check (a certificate chain and revocation lookup, up to a minute offline), the diagram OCR and
    // the Authenticode check of the pin resolver no longer hold the message loop.
    for (const file of ["download-safety.cjs", "pin-resolver.cjs", "diagram-ocr.cjs"]) {
      expect(read(`electron/${file}`), file).not.toMatch(/\b(execFileSync|spawnSync|execSync)\b/);
    }
    expect(read("electron/stall-journal.cjs")).not.toMatch(/\b(execFileSync|spawnSync|execSync)\b/);
  });

  it("nothing on the start path sleeps the thread: a relaunch waits with a timer, the stale-process recovery reads asynchronously", () => {
    // main.cjs keeps one synchronous wait only as the fallback for a start that skipped the bootstrap (it returns at
    // once because the bootstrap already waited); the bootstrap, the splash and the journal never block.
    for (const file of [
      "bootstrap.cjs",
      "early-splash.cjs",
      "pre-ready.cjs",
      "stall-journal.cjs",
    ]) {
      expect(read(`electron/${file}`), file).not.toMatch(/Atomics\.wait\(/);
    }
    const main = read("electron/main.cjs");
    const recover = main.slice(main.indexOf("async function recoverStaleOwned()"));
    expect(recover.slice(0, 1400)).toContain("await registry.stopAllAsync();");
    expect(recover.slice(0, 1400)).not.toContain("registry.stopAll();");
  });
});
