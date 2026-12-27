/**
 * The boot screen is live: the main process reports when a stage starts and when it ends, with weights and real
 * times (`boot:progress`), the first window shows the same weighted bar, and the renderer eases toward the target
 * without ever going backwards and without a new poller. Pure functions, injected clocks, no window.
 */
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import {
  computeBootProgress,
  type BootPlan,
  type BootStepLike,
} from "../../src/lib/friday/boot-progress";

const require_ = createRequire(import.meta.url);
const root = path.resolve(__dirname, "..", "..");
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");
const bootPlan = require_("../../electron/boot-plan.cjs") as {
  STAGES: Array<{ id: string; weight: number; needsWorkspace?: boolean; background?: boolean }>;
  createTracker: (o: { now: () => number; startedAt: number }) => {
    begin: (label: string, detail?: string) => { event: Event; at: number; id: string } | null;
    finish: (label: string, status?: string, detail?: string) => { event: Event; at: number };
  };
  planFor: (mode: string, o?: { startedAt?: number }) => BootPlan;
  stageFor: (label: string) => string | null;
};
type Event = {
  stage: string | null;
  state: string;
  doneSteps: number;
  totalSteps: number;
  weightDone: number;
  weightTotal: number;
  elapsedMs: number;
  ms: number;
  detail: string;
  background: boolean;
  backgroundDone: number;
  backgroundTotal: number;
};

function clocked(startedAt = 1_000) {
  let t = startedAt;
  const tracker = bootPlan.createTracker({ now: () => t, startedAt });
  return { tracker, tick: (ms: number) => (t += ms) };
}

describe("boot:progress from the main process", () => {
  it("is weighted, monotonic and counts from the process start", () => {
    const { tracker, tick } = clocked();
    const seen: Event[] = [];
    tick(120);
    seen.push(tracker.finish("Detecting installation").event);
    tick(80);
    seen.push(tracker.begin("Activating plugins")!.event);
    tick(5_000);
    seen.push(tracker.finish("Activating plugins", "ok", "20/20 loaded").event);
    const done = seen.map((e) => e.weightDone);
    expect(done).toEqual([...done].sort((a, b) => a - b));
    expect(seen[0]!.elapsedMs).toBe(120);
    expect(seen[1]).toMatchObject({ state: "running", stage: "plugins" });
    expect(seen[2]).toMatchObject({ state: "ok", ms: 5_000, detail: "20/20 loaded" });
    // The bar is the essential stages only; plugins are a background stage and are counted apart.
    expect(seen[2]!.weightTotal).toBe(
      bootPlan.STAGES.filter((s) => !s.background).reduce((s, x) => s + x.weight, 0),
    );
    expect(seen[2]!.doneSteps).toBe(1);
    expect(seen[2]).toMatchObject({ background: true, backgroundDone: 1 });
    expect(seen[0]).toMatchObject({ background: false, backgroundDone: 0 });
  });

  it("reaches the whole bar on the essential stages: FRIDAY ready does not wait for plugins or engines", () => {
    const { tracker, tick } = clocked();
    const essential = bootPlan.STAGES.filter((s) => !s.background && !s.needsWorkspace);
    expect(essential.map((s) => s.id)).toEqual(
      expect.arrayContaining([
        "program",
        "install",
        "storage",
        "services",
        "workspace",
        "state",
        "verify",
        "ready",
      ]),
    );
    for (const stage of bootPlan.STAGES.filter((s) => s.background)) {
      expect([
        "scan",
        "capabilities",
        "runtimes",
        "providers",
        "acceleration",
        "plugins",
        "engines",
        "models",
        "voice",
        "speaker",
        "warm-model",
      ]).toContain(stage.id);
    }
    const labels = [
      "Loading program",
      "Detecting installation",
      "Checking storage",
      "Starting services",
      "Detecting workspace",
      "Loading persistent state",
      "Verifying kernel",
      "FRIDAY ready",
    ];
    let last: Event | null = null;
    for (const label of labels) {
      tick(100);
      last = tracker.finish(label).event;
    }
    expect(last!.weightDone).toBe(last!.weightTotal);
    expect(last!.backgroundDone).toBe(0);
    expect(last!.backgroundTotal).toBeGreaterThan(0);
    // A background stage that finishes afterwards moves the small line, never the bar.
    tick(5_000);
    const after = tracker.finish("Activating plugins", "ok", "3/3 loaded").event;
    expect(after.weightDone).toBe(last!.weightDone);
    expect(after).toMatchObject({ background: true, backgroundDone: 1 });
  });

  it("starts with the program stage: it weighs 2, ends before the install is detected and is not a background stage", () => {
    const first = bootPlan.STAGES[0]!;
    expect(first).toMatchObject({ id: "program", weight: 2 });
    expect(first.background).toBeUndefined();
    expect(first.needsWorkspace).toBeUndefined();
    expect(bootPlan.stageFor("Loading program")).toBe("program");
    // Only the program's own label belongs to it: the "Loading ..." detail lines and stages keep theirs.
    expect(bootPlan.stageFor("Loading agents")).toBeNull();
    expect(bootPlan.stageFor("Loading persistent state")).toBe("state");
    expect(bootPlan.stageFor("Loading configuration")).toBe("storage");
    const { tracker, tick } = clocked();
    const running = tracker.begin("Loading program")!;
    expect(running.event).toMatchObject({ stage: "program", state: "running", weightDone: 0 });
    tick(900);
    const done = tracker.finish("Loading program").event;
    expect(done).toMatchObject({ stage: "program", state: "ok", ms: 900, doneSteps: 1 });
    expect(done.weightDone).toBe(2);
    expect(bootPlan.planFor("start").stages[0]).toMatchObject({
      id: "program",
      label: "Loading the program",
      running: "Loading the FRIDAY program",
      weight: 2,
    });
  });

  it("times a step from its start, and from the previous report when it never announced one", () => {
    const { tracker, tick } = clocked();
    tick(300);
    tracker.finish("Detecting installation");
    tick(700);
    expect(tracker.finish("Checking storage").event.ms).toBe(700);
    tracker.begin("Starting local services");
    tick(2_500);
    expect(tracker.finish("Starting local services").event.ms).toBe(2_500);
  });

  it("leaves the workspace stages out of the weights when there is no FRIDAY folder", () => {
    const { tracker } = clocked();
    const event = tracker.finish("Detecting workspace", "missing").event;
    const skipped = bootPlan.STAGES.filter((s) => s.needsWorkspace);
    expect(skipped.length).toBeGreaterThan(0);
    const essential = bootPlan.STAGES.filter((s) => !s.background);
    expect(event.totalSteps).toBe(essential.filter((s) => !s.needsWorkspace).length);
    expect(event.weightTotal).toBe(
      essential.filter((s) => !s.needsWorkspace).reduce((sum, s) => sum + s.weight, 0),
    );
  });

  it("does not announce a stage twice or after it finished", () => {
    const { tracker } = clocked();
    expect(tracker.begin("Verifying kernel")).not.toBeNull();
    expect(tracker.begin("Verifying kernel")).toBeNull();
    tracker.finish("Verifying kernel");
    expect(tracker.begin("Verifying kernel")).toBeNull();
    expect(tracker.begin("Loading agents")).toBeNull();
  });

  it("maps every label the main process and the startup flow report to a stage (or to a detail line)", () => {
    const sources = [read("electron/main.cjs"), read("electron/startup.cjs")].join("\n");
    const labels = [...sources.matchAll(/\bboot\(\s*"([^"]+)"/g)].map((m) => m[1]!);
    expect(labels.length).toBeGreaterThan(15);
    const details = new Set([
      "Reading workspace config files",
      "Loading plugins",
      "Loading modules",
      "Loading agents",
      "Loading skills",
      "Watching for changes",
      "Background start-up",
      // A detail line of the folder scan: only "Scanning folders" finishes that stage (it is done when the scan is).
      "Rebuilding registry",
    ]);
    const unmapped = [...new Set(labels)].filter(
      (label) => !bootPlan.stageFor(label) && !details.has(label),
    );
    expect(unmapped).toEqual([]);
    // The slow work that used to move no bar now has stages of its own.
    for (const label of [
      "Activating plugins",
      "Starting local services",
      "Checking storage",
      "Checking folder",
      "Loading configuration",
      "Scanning capabilities",
    ]) {
      expect(bootPlan.stageFor(label)).not.toBeNull();
    }
  });

  it("is wired: begin before the slow stages, one snapshot call, the event on its own channel", () => {
    const main = read("electron/main.cjs");
    expect(main).toContain('send("boot:progress", progress)');
    expect(main).toContain('ipcMain.handle("boot:snapshot"');
    expect(main).toContain('bootBegin("Activating plugins")');
    expect(main).toContain("process.uptime()");
    const startup = read("electron/startup.cjs");
    for (const label of ["Starting local services", "Verifying kernel", "Restoring models"]) {
      expect(startup).toContain(`begin("${label}")`);
    }
    expect(read("electron/preload.cjs")).toContain(
      'getBootSnapshot: () => ipcRenderer.invoke("boot:snapshot")',
    );
    expect(read("electron/preload.cjs")).toContain('onBootProgress: on("boot:progress")');
    expect(read("electron/ipc-budget-table.cjs")).toContain('"boot:snapshot": "quick"');
  });
});

describe("the boot screen's view of running stages", () => {
  const plan = bootPlan.planFor("start", { startedAt: 500 });
  let seq = 0;
  const report = (
    label: string,
    status: BootStepLike["status"],
    at: number,
    detail = "",
    ms?: number,
  ): BootStepLike => ({
    label,
    status,
    detail,
    at,
    seq: (seq += 1),
    stage: bootPlan.stageFor(label),
    ...(ms !== undefined ? { ms } : {}),
  });

  it("names the stage that is really running and its own detail, not the last finished stage's", () => {
    const p = computeBootProgress(plan, [
      report("Detecting installation", "ok", 10, "C:\\Program Files\\FRIDAY", 5),
      report("Verifying kernel", "running", 20, "Verifying the AI service"),
    ]);
    expect(p.currentLabel).toBe("Verifying the AI service");
    expect(p.currentDetail).toBe("Verifying the AI service");
    expect(p.currentDetail).not.toContain("Program Files");
    expect(p.stages.find((s) => s.id === "verify")).toMatchObject({
      state: "active",
      startedAt: 20,
    });
    expect(p.stages.find((s) => s.id === "install")).toMatchObject({ state: "done", ms: 5 });
    expect(p.currentStartedAt).toBe(20);
  });

  it("counts concurrent stages and does not count a running stage as finished", () => {
    const done = computeBootProgress(plan, [report("Detecting installation", "ok", 10)]).percent;
    const p = computeBootProgress(plan, [
      report("Detecting installation", "ok", 10),
      report("Loading persistent state", "running", 20),
      report("Verifying kernel", "running", 21),
      report("Starting services", "running", 22),
    ]);
    expect(p.percent).toBe(done);
    expect(p.concurrent).toBe(3);
    expect(p.currentLabel).toBe("Starting the local AI service");
    expect(p.headroom).toBeGreaterThan(0);
    // The runtimes, providers and acceleration run in the background: they are one line, not part of the headline.
    const behind = computeBootProgress(plan, [
      report("Detecting installation", "ok", 10),
      report("Detecting runtimes", "running", 20),
      report("Detecting AI providers", "running", 21),
      report("Checking acceleration", "running", 22),
    ]);
    expect(behind.percent).toBe(done);
    expect(behind.concurrent).toBe(0);
    expect(behind.currentLabel).not.toBe("Detecting runtimes");
    expect(behind.backgroundActive).toBe("Detecting runtimes");
  });

  it("a finish replaces its start, even in the same millisecond, and keeps the failure reason", () => {
    const start = report("Verifying kernel", "running", 50);
    const end = report("Verifying kernel", "missing", 50, "no /health response", 3_000);
    const p = computeBootProgress(plan, [end, start]);
    expect(p.stages.find((s) => s.id === "verify")).toMatchObject({
      state: "missing",
      detail: "no /health response",
      ms: 3_000,
    });
  });
});

describe("the first window shows the same bar", () => {
  const splash = require_("../../electron/early-splash.cjs") as {
    create: (o: Record<string, unknown>) => {
      progress: (percent: number, text?: string) => void;
      close: () => void;
    };
    splashHtml: () => string;
  };

  it("is determinate, never goes backwards and is capped below 100", async () => {
    const js: string[] = [];
    let ready: () => void = () => undefined;
    class FakeWindow {
      webContents = {
        once: () => undefined,
        on: () => undefined,
        setWindowOpenHandler: () => undefined,
        executeJavaScript: (code: string) => {
          js.push(code);
          return Promise.resolve();
        },
      };
      setMenuBarVisibility() {}
      loadURL() {
        return Promise.resolve();
      }
      isDestroyed() {
        return false;
      }
      destroy() {}
    }
    const handle = splash.create({
      app: { whenReady: () => new Promise<void>((r) => (ready = r)) },
      BrowserWindow: FakeWindow,
      env: {},
      argv: [],
      setTimer: () => ({ unref() {} }),
      clearTimer: () => undefined,
    });
    ready();
    await Promise.resolve();
    handle.progress(30, "Opening your FRIDAY folder");
    handle.progress(10);
    handle.progress(250);
    const widths = js
      .map((code) => /scaleX\(([\d.]+)\)/.exec(code)?.[1])
      .filter(Boolean)
      .map(Number);
    expect(widths).toEqual([0.3, 0.3, 0.99]);
    expect(splash.splashHtml()).toContain('role="progressbar"');
    // The fill's width is the real percent (an indeterminate 34% sweep is not the bar); a transform-only highlight
    // slides on top of it so the bar visibly moves even when the percent holds still.
    expect(splash.splashHtml()).not.toContain("width:34%");
    expect(splash.splashHtml()).toContain(".bar i::after{");
    handle.close();
  });
});

describe("the renderer adds no poller at mount", () => {
  it("draws the bar from one frame loop, ticks the clocks once a second, and plays the backlog out", () => {
    const screen = read("src/components/friday/BootScreen.tsx");
    expect(screen).toContain("onVisibleFrame(tick, { maxHz: 60 })");
    expect(screen).not.toContain("requestAnimationFrame");
    expect(screen).not.toMatch(/setInterval\(/);
    expect(screen).toContain("Math.max(eased, shown +");
    expect(screen).not.toContain("transition-transform");
    const store = read("src/lib/friday/desktop.ts");
    expect(store).toContain("tick = setInterval(emit, 1000)");
    expect(store).toContain("getBootSnapshot");
    expect(store).toContain("shownMax = Math.max(shownMax");
    expect(screen).toContain("Retry");
    expect(screen).toContain("Continue");
  });
});

describe("the services row shows the kernel start step that is running", () => {
  const main = read("electron/main.cjs");
  /** bootDetail of main.cjs, run with the boot plan and a recording `send` and splash. */
  function bootDetailWith(steps: Array<Record<string, unknown>>, shown = true) {
    const at = main.indexOf("function bootDetail(");
    expect(at).toBeGreaterThan(0);
    const sent: Array<[string, Record<string, unknown>]> = [];
    const splash: string[] = [];
    const context = vm.createContext({
      bootPlan,
      bootSteps: steps,
      send: (channel: string, payload: Record<string, unknown>) => sent.push([channel, payload]),
      earlySplash: { shown, status: (text: string) => splash.push(text) },
    });
    vm.runInContext(
      `${main.slice(at, main.indexOf("\n}\n", at) + 2)}\nthis.run = bootDetail;`,
      context,
    );
    return {
      run: (label: string, detail: string) =>
        (context as { run: (l: string, d: string) => Record<string, unknown> | null }).run(
          label,
          detail,
        ),
      sent,
      splash,
    };
  }
  const running = () => ({
    label: "Starting services",
    status: "running",
    detail: "waiting for the AI service",
    at: 5_000,
    stage: "services",
    seq: 7,
  });

  it("replaces the running report in place: same start, same order, no new row", () => {
    const steps: Array<Record<string, unknown>> = [
      {
        label: "Detecting installation",
        status: "ok",
        detail: "",
        at: 4_000,
        stage: "install",
        seq: 5,
      },
      running(),
    ];
    const { run, sent, splash } = bootDetailWith(steps);
    const next = run("Starting services", "Importing the AI service 12 s");
    expect(next).toMatchObject({ status: "running", at: 5_000, seq: 7, stage: "services" });
    expect(steps).toHaveLength(2);
    expect(steps[1]).toBe(next);
    expect(sent).toEqual([["boot:step", next]]);
    // The preload page keeps the live sub-step on its status line under the logo.
    expect(splash).toEqual(["Importing the AI service 12 s"]);
    // The renderer keeps the report with the later (or equal) order, so the new line wins and the clock keeps its start.
    const plan = bootPlan.planFor("start");
    const view = computeBootProgress(plan, steps as BootStepLike[]);
    const row = view.stages.find((r) => r.id === "services");
    expect(row).toMatchObject({
      state: "active",
      startedAt: 5_000,
      detail: "Importing the AI service 12 s",
    });
  });

  it("leaves a stage alone when it has not begun, has finished, or already shows the line", () => {
    const none = bootDetailWith([]);
    expect(none.run("Starting services", "Importing the AI service")).toBeNull();
    expect(none.sent).toEqual([]);
    const done = bootDetailWith([{ ...running(), status: "ok", detail: "answered", ms: 900 }]);
    expect(done.run("Starting services", "Waiting for /health 2 s")).toBeNull();
    expect(done.sent).toEqual([]);
    const same = bootDetailWith([{ ...running(), detail: "Importing the AI service" }]);
    expect(same.run("Starting services", "Importing the AI service")).toBeNull();
    expect(same.sent).toEqual([]);
    // A label that belongs to no stage (a detail line) never touches another stage's report.
    const other = bootDetailWith([running()]);
    expect(other.run("Rebuilding registry", "x")).toBeNull();
    expect(other.sent).toEqual([]);
  });

  it("does not draw on a splash that is not shown", () => {
    const { run, splash, sent } = bootDetailWith([running()], false);
    run("Starting services", "Waiting for /health 1 s");
    expect(splash).toEqual([]);
    expect(sent).toHaveLength(1);
  });
});
