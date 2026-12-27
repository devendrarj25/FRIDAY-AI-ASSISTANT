/**
 * The boot screen shows real work: the stages the main process names (electron/boot-plan.cjs), a bar that follows what
 * is finished, and it leaves when FRIDAY reports ready, not after a fixed time. Pure functions, no window.
 */
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BOOT_BLOCKED_LINGER_MS,
  BOOT_GIVE_UP_MS,
  BOOT_LIMITS_BY_TIER,
  BOOT_MIN_SHOWN_MS,
  BOOT_STUCK_MS,
  DEFAULT_BOOT_PLAN,
  bootGate,
  bootIsLean,
  computeBootProgress,
  creepPercent,
  groupStages,
  type BootPlan,
  type BootStepLike,
} from "../../src/lib/friday/boot-progress";

const require_ = createRequire(import.meta.url);
const root = path.resolve(__dirname, "..", "..");
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");
const plan = require_("../../electron/boot-plan.cjs") as {
  STAGES: Array<{ id: string; match: RegExp }>;
  stageFor: (label: string) => string | null;
  bootModeFor: (o: { argv?: string[]; firstRun?: boolean; loginArg?: string }) => string;
  planFor: (mode: string) => BootPlan;
  RUNNING_TEXT: Record<string, string>;
};

let clock = 1000;
const step = (label: string, status: BootStepLike["status"] = "ok", detail = ""): BootStepLike => ({
  label,
  status,
  detail,
  at: (clock += 10),
  stage: plan.stageFor(label),
});

describe("boot plan", () => {
  it("names every piece of start-up work once and maps the reported labels to stages", () => {
    expect(plan.stageFor("Loading program")).toBe("program");
    expect(plan.stageFor("Detecting installation")).toBe("install");
    expect(plan.stageFor("Starting services")).toBe("services");
    expect(plan.stageFor("Reading workspace.json")).toBe("workspace");
    expect(plan.stageFor("Detecting workspace")).toBe("workspace");
    expect(plan.stageFor("Scanning folders")).toBe("scan");
    expect(plan.stageFor("Loading workflows")).toBe("capabilities");
    expect(plan.stageFor("FRIDAY ready")).toBe("ready");
    // A detail line (one of five "Loading ..." lines) belongs to no stage of its own.
    expect(plan.stageFor("Loading agents")).toBeNull();
    expect(plan.stageFor("something else")).toBeNull();
    const ids = plan.planFor("start").stages.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.at(-1)).toBe("ready");
  });

  it("says why this launch is a launch", () => {
    expect(plan.bootModeFor({ firstRun: true })).toBe("first-run");
    expect(plan.bootModeFor({ argv: ["x", "--friday-restart=1"] })).toBe("restart");
    expect(plan.bootModeFor({ argv: ["x", "--friday-login"] })).toBe("sign-in");
    expect(plan.bootModeFor({ argv: ["x"] })).toBe("start");
    // The first start wins over a restart flag.
    expect(plan.bootModeFor({ firstRun: true, argv: ["--friday-restart=1"] })).toBe("first-run");
    expect(plan.planFor("first-run").title).toMatch(/first time/i);
    expect(plan.planFor("nonsense").mode).toBe("start");
  });
});

describe("the plan the screen starts with", () => {
  it("is the main process plan, stage for stage, so the list is complete before anything is reported", () => {
    const sent = plan.planFor("start");
    // Same stages in the same order, with the same labels, weights, groups and working words.
    expect(DEFAULT_BOOT_PLAN.stages).toEqual(
      sent.stages.map((stage) => ({ ...stage, running: plan.RUNNING_TEXT[stage.id] })),
    );
    expect(DEFAULT_BOOT_PLAN.stages.map((stage) => stage.id)).toEqual(
      plan.STAGES.map((stage) => stage.id),
    );
    expect(DEFAULT_BOOT_PLAN.stages[0]!.id).toBe("program");
    expect(DEFAULT_BOOT_PLAN.mode).toBe(sent.mode);
    expect(DEFAULT_BOOT_PLAN.title).toBe(sent.title);
    expect(DEFAULT_BOOT_PLAN.detail).toBe(sent.detail);
  });

  it("shows every stage waiting, the first one working, before the main process has said anything", () => {
    const first = computeBootProgress(DEFAULT_BOOT_PLAN, []);
    expect(first.stages).toHaveLength(DEFAULT_BOOT_PLAN.stages.length);
    expect(first.stages.map((row) => row.state)).toEqual(
      DEFAULT_BOOT_PLAN.stages.map((_, index) => (index === 0 ? "active" : "waiting")),
    );
    expect(first.currentLabel).toBe("Loading the program");
    expect(first.percent).toBe(0);
  });

  it("splits the rows into the essential stages and the background ones, order kept", () => {
    const { essential, background } = groupStages(
      computeBootProgress(DEFAULT_BOOT_PLAN, []).stages,
    );
    expect(essential.map((row) => row.id)).toEqual([
      "program",
      "install",
      "storage",
      "services",
      "workspace",
      "state",
      "verify",
      "ready",
    ]);
    expect(background.map((row) => row.id)).toEqual([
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
    ]);
    expect(essential.length + background.length).toBe(DEFAULT_BOOT_PLAN.stages.length);
  });

  it("draws no endless decoration on a small PC, and falls back to the core count only without a tier", () => {
    expect(bootIsLean("T0", 16, false)).toBe(true);
    expect(bootIsLean("T1", 2, false)).toBe(false);
    expect(bootIsLean("T3", 32, false)).toBe(false);
    expect(bootIsLean(undefined, 4, false)).toBe(true);
    expect(bootIsLean(undefined, 12, false)).toBe(false);
    expect(bootIsLean(undefined, undefined, false)).toBe(false);
    expect(bootIsLean("T3", 32, true)).toBe(true);
  });
});

describe("boot progress", () => {
  const thePlan = plan.planFor("start");

  it("follows what is really finished and never reaches 100 before FRIDAY is ready", () => {
    const none = computeBootProgress(thePlan, []);
    expect(none.percent).toBe(0);
    expect(none.currentLabel).toBe(thePlan.stages[0]!.label);
    const some = computeBootProgress(thePlan, [
      step("Loading program"),
      step("Detecting installation"),
      step("Checking storage"),
      step("Starting services", "ok", "AI service answered on 127.0.0.1:8765"),
    ]);
    expect(some.percent).toBeGreaterThan(0);
    expect(some.percent).toBeLessThan(100);
    expect(some.stages.find((s) => s.id === "services")?.state).toBe("done");
    expect(some.stages.find((s) => s.id === "workspace")?.state).toBe("active");
    // The line under the bar names the work in progress; a finished stage keeps its own detail on its row.
    expect(some.currentDetail).toBe("Opening your FRIDAY folder");
    expect(some.stages.find((s) => s.id === "services")?.detail).toContain("127.0.0.1");
    const all = computeBootProgress(thePlan, [
      ...thePlan.stages.slice(0, -1).map((s) => step(s.label)),
    ]);
    expect(all.percent).toBeLessThanOrEqual(99);
    expect(all.ready).toBe(false);
  });

  it("is 100 and ready when 'FRIDAY ready' arrives, and does not wait for a stage that never reported", () => {
    const done = computeBootProgress(thePlan, [
      step("Detecting installation"),
      step("FRIDAY ready"),
    ]);
    expect(done.ready).toBe(true);
    expect(done.readyOk).toBe(true);
    expect(done.percent).toBe(100);
    // An essential stage that never reported is not waited for ...
    expect(done.stages.find((s) => s.id === "workspace")?.state).toBe("skipped");
    // ... but a background stage is still on its way: it is never flipped to skipped, and it is not in the bar.
    const providers = done.stages.find((s) => s.id === "providers");
    expect(providers?.state).toBe("waiting");
    expect(providers?.background).toBe(true);
    expect(done.backgroundDone).toBe(0);
    expect(done.backgroundTotal).toBeGreaterThan(0);
  });

  it("keeps the background stages out of the bar's total and the stage list, and counts them in one line", () => {
    const behind = thePlan.stages.filter((stage) => stage.background);
    expect(behind.length).toBeGreaterThan(0);
    // Every essential stage done: the bar is full (capped below 100 until ready) whatever the background stages do.
    const bar = computeBootProgress(thePlan, [
      step("Loading program"),
      step("Detecting installation"),
      step("Checking storage"),
      step("Starting services"),
      step("Detecting workspace"),
      step("Loading persistent state"),
      step("Verifying kernel"),
    ]);
    // Everything but "FRIDAY ready" (3 of 17 weight) is done: 14 of 17.
    expect(bar.percent).toBe(82);
    // A finished or skipped background stage counts as ended; a working one is named, and is never "the current stage".
    const mixed = computeBootProgress(thePlan, [
      step("Detecting installation"),
      step("Detecting AI providers", "ok"),
      step(
        "Starting local services",
        "skipped",
        "on demand: starts with the first chat that needs it",
      ),
      step("Detecting runtimes", "running"),
    ]);
    expect(mixed.backgroundDone).toBe(2);
    expect(mixed.backgroundTotal).toBe(behind.length);
    expect(mixed.backgroundActive).toBe("Detecting runtimes");
    expect(mixed.concurrent).toBe(0);
    expect(mixed.currentLabel).not.toBe("Detecting runtimes");
    expect(mixed.stages.find((s) => s.id === "engines")).toMatchObject({
      state: "skipped",
      detail: "on demand: starts with the first chat that needs it",
    });
    // The bar total does not move when a background stage ends.
    const before = computeBootProgress(thePlan, [step("Detecting installation")]).percent;
    expect(
      computeBootProgress(thePlan, [step("Detecting installation"), step("Detecting runtimes")])
        .percent,
    ).toBe(before);
  });

  it("skips the workspace stages when no FRIDAY folder is chosen, and reports a blocked start", () => {
    const noFolder = computeBootProgress(thePlan, [
      step("Detecting workspace", "missing", "Choose your FRIDAY folder to continue"),
    ]);
    expect(noFolder.stages.find((s) => s.id === "scan")?.state).toBe("skipped");
    expect(noFolder.stages.find((s) => s.id === "capabilities")?.state).toBe("skipped");
    const blocked = computeBootProgress(thePlan, [
      step("FRIDAY ready", "missing", "no /health response"),
    ]);
    expect(blocked.ready).toBe(true);
    expect(blocked.readyOk).toBe(false);
    expect(blocked.blockers).toBe("no /health response");
  });

  it("lets the bar creep inside the stage being worked on, never into the next one", () => {
    const p = computeBootProgress(thePlan, [step("Detecting installation")]);
    expect(creepPercent(p, 0)).toBe(p.percent);
    const later = creepPercent(p, 12_000);
    expect(later).toBeGreaterThan(p.percent);
    expect(later).toBeLessThan(p.percent + p.headroom);
    expect(creepPercent(computeBootProgress(thePlan, [step("FRIDAY ready")]), 0)).toBe(100);
  });
});

describe("when the boot screen leaves", () => {
  const thePlan = plan.planFor("start");
  const working = computeBootProgress(thePlan, [step("Detecting installation")]);
  const ready = computeBootProgress(thePlan, [step("FRIDAY ready")]);
  const blocked = computeBootProgress(thePlan, [step("FRIDAY ready", "missing", "kernel down")]);

  it("leaves on ready (after a moment so it never flashes), not on a timer", () => {
    expect(bootGate(working, 5_000, 0)).toBe("wait");
    expect(bootGate(ready, BOOT_MIN_SHOWN_MS - 1, 0)).toBe("wait");
    expect(bootGate(ready, BOOT_MIN_SHOWN_MS, 0)).toBe("leave");
  });

  it("shows a blocked start's reason for a few seconds, offers to continue when slow, and gives up in the end", () => {
    expect(bootGate(blocked, 10_000, 100)).toBe("wait");
    expect(bootGate(blocked, 10_000, BOOT_BLOCKED_LINGER_MS)).toBe("leave");
    expect(bootGate(working, BOOT_STUCK_MS, 0)).toBe("stuck");
    expect(bootGate(working, BOOT_GIVE_UP_MS, 0)).toBe("leave");
  });

  it("never gives up before the kernel follower does: the limits follow the tier's start budget", () => {
    const wait = require_("../../electron/kernel-wait.cjs") as {
      startBudgetMs: (tier: string) => number;
    };
    for (const tier of ["T0", "T1", "T2", "T3"]) {
      const limits = BOOT_LIMITS_BY_TIER[tier]!;
      expect(limits.giveUpMs, tier).toBeGreaterThanOrEqual(wait.startBudgetMs(tier) + 15_000);
      expect(limits.stuckMs, tier).toBeLessThan(limits.giveUpMs);
      // A start still waiting for the kernel just before the follower's budget is waited for, not given up on.
      expect(bootGate(working, wait.startBudgetMs(tier) - 1, 0, tier), tier).not.toBe("leave");
      expect(bootGate(working, limits.giveUpMs, 0, tier), tier).toBe("leave");
      expect(bootGate(working, limits.stuckMs, 0, tier), tier).toBe("stuck");
    }
    // The default limits are unchanged for a caller with no tier, and an unknown tier uses them too.
    expect(bootGate(working, BOOT_STUCK_MS - 1, 0)).toBe("wait");
    expect(bootGate(working, BOOT_GIVE_UP_MS, 0, "T9")).toBe("leave");
    expect(bootGate(working, BOOT_GIVE_UP_MS, 0, undefined)).toBe("leave");
    // A ready start still leaves after the moment it must be shown, on every tier.
    expect(bootGate(ready, BOOT_MIN_SHOWN_MS, 0, "T0")).toBe("leave");
  });
});

describe("what is on screen before and during the boot", () => {
  it("has a static splash in index.html: a centred column with the boot screen's mark size, no script, handed over by BootScreen", () => {
    const html = read("src/renderer/index.html");
    expect(html).toContain('id="friday-splash"');
    expect(html).toContain("splash-logo.png");
    expect(html).toMatch(/place-items:\s*center/);
    // The same big mark and the same offset as the boot screen, so nothing jumps when React replaces it.
    expect(html).toContain("width: clamp(120px, 22vh, 220px);");
    expect(html).toContain("padding-top: 8vh;");
    expect(html).not.toMatch(/https?:\/\//);
    expect(html).not.toMatch(/<script(?![^>]*src=)/);
    expect(fs.statSync(path.join(root, "src/renderer/splash-logo.png")).size).toBeLessThan(150_000);
    expect(read("src/components/friday/BootScreen.tsx")).toContain("friday-splash");
    expect(read("src/renderer/main.tsx")).toContain("friday-splash");
  });

  it("is fed by the main process: a plan, stage ids on every step, no fixed 2.6 s timer when a plan exists", () => {
    expect(read("electron/main.cjs")).toMatch(/ipcMain\.handle\(\s*"boot:plan"/);
    expect(read("electron/main.cjs")).toContain("stage: bootPlan.stageFor(label)");
    expect(read("electron/preload.cjs")).toContain(
      'getBootPlan: () => ipcRenderer.invoke("boot:plan")',
    );
    const screen = read("src/components/friday/BootScreen.tsx");
    expect(screen).toContain('role="progressbar"');
    expect(screen).not.toContain("backdrop-blur");
  });
});

describe("the boot screen window", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  const screen = read("src/components/friday/BootScreen.tsx");

  it("is one centred column: the big live mark first, the buttons, then every stage in a grid that fills left to right and down", () => {
    expect(screen).not.toContain("max-w-md px-6");
    expect(screen).not.toMatch(/\bmax-h-56\b/);
    // No two-column page and no inner scroll box: the list is as tall as its rows and the page scrolls as a whole.
    expect(screen).not.toContain("lg:grid-cols-[");
    expect(screen).not.toMatch(/lg:max-h-/);
    expect(screen).toContain("overflow-y-auto");
    expect(screen).toContain("flex-col items-center");
    // The mark is big and follows the window height; a short window drops it instead of scrolling for it.
    expect(screen).toContain('size="clamp(120px, 22vh, 220px)"');
    expect(screen).toContain("[@media(max-height:560px)]:hidden");
    expect(screen).not.toContain("size={120}");
    // The stages are a responsive grid in reading order: one column, two, then three.
    expect(screen).toContain("grid gap-x-6 gap-y-0.5 sm:grid-cols-2 lg:grid-cols-3");
    // Order in the page: mark, word, bar, buttons, then the list (so the buttons are always reachable).
    const at = (needle: string) => screen.indexOf(needle);
    expect(at("<FridayOrb")).toBeLessThan(at("font-display text-[2.125rem]"));
    expect(at("<FridayOrb")).toBeLessThan(at('role="progressbar"'));
    expect(at('role="progressbar"')).toBeLessThan(at("Open logs"));
    expect(at("Open logs")).toBeLessThan(at('aria-label="Start-up steps"'));
    for (const label of ["Retry", "Open logs", "Continue"]) expect(screen).toContain(label);
  });

  it("holds the covered page's decorative loops while it is up, and lets them go when it leaves", () => {
    expect(screen).toContain('root.classList.add("friday-booting")');
    expect(screen).toContain('root.classList.remove("friday-booting")');
    expect(screen).toContain("useBootingClass(!done)");
    expect(screen).toContain("friday-boot fixed inset-0");
    const css = read("src/styles.css");
    const block = css.slice(css.indexOf("html.friday-booting body::before"));
    const rule = block.slice(0, block.indexOf("}") + 1);
    expect(rule).toContain(".orb-halo");
    expect(rule).toContain(":not(.friday-boot *)");
    expect(rule).toContain("animation-play-state: paused");
    // Paused, never removed: nothing about the look after the boot changes.
    expect(rule).not.toMatch(/animation:|display:/);
  });

  it("sizes the mark from a CSS length too, so the boot screen can follow the window", () => {
    const orb = read("src/components/friday/FridayOrb.tsx");
    expect(orb).toContain("size?: number | string;");
    expect(orb).toContain("style={{ width: size, height: size }}");
  });

  it("keeps a small PC still: no spinning icons and a still mark when the screen is lean", () => {
    expect(screen).toContain("still={lean}");
    expect(screen).toContain('stage.state === "active" && !lean && "animate-spin"');
    expect(screen).not.toContain("friday-boot-indeterminate");
    expect(screen).not.toContain("backdrop-blur");
  });

  it("lists every stage of the plan, in two groups, on the very first render", async () => {
    vi.resetModules();
    vi.stubGlobal("window", { friday: { isDesktop: true } });
    const { BootScreen } = await import("../../src/components/friday/BootScreen");
    const html = renderToStaticMarkup(createElement(BootScreen));
    for (const stage of DEFAULT_BOOT_PLAN.stages) {
      expect(html, stage.label).toContain(`data-stage="${stage.id}"`);
      expect(html, stage.label).toContain(stage.label);
    }
    // The group headings carry how many of their stages have ended.
    expect(html).toContain("Essential");
    expect(html).toContain("Background");
    expect(html).toMatch(/data-testid="boot-background"[^>]*>0 of 11</);
    // Everything is waiting except the first stage, which is the one working.
    expect(html.match(/data-state="waiting"/g)).toHaveLength(DEFAULT_BOOT_PLAN.stages.length - 1);
    expect(html.match(/data-state="active"/g)).toHaveLength(1);
    // The window keeps its words and its progress bar.
    expect(html).toContain("Starting FRIDAY");
    expect(html).toContain('role="progressbar"');
  });

  it("is not drawn at all in the browser preview", async () => {
    vi.resetModules();
    vi.stubGlobal("window", {});
    const { BootScreen } = await import("../../src/components/friday/BootScreen");
    expect(renderToStaticMarkup(createElement(BootScreen))).toBe("");
  });
});

describe("the first-frame signal", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("is sent once, through the bridge, and never throws without one", async () => {
    vi.resetModules();
    const send = vi.fn();
    vi.stubGlobal("window", { friday: { uiFirstFrame: send } });
    const { sendFirstFrame } = await import("../../src/lib/friday/desktop");
    sendFirstFrame();
    sendFirstFrame();
    expect(send).toHaveBeenCalledTimes(1);

    vi.resetModules();
    vi.stubGlobal("window", {});
    const preview = await import("../../src/lib/friday/desktop");
    expect(() => preview.sendFirstFrame()).not.toThrow();

    vi.resetModules();
    vi.stubGlobal("window", {
      friday: {
        uiFirstFrame: () => {
          throw new Error("window is closing");
        },
      },
    });
    const closing = await import("../../src/lib/friday/desktop");
    expect(() => closing.sendFirstFrame()).not.toThrow();
  });

  it("is sent from the entry after two visible frames, so the static splash has been presented first", () => {
    const entry = read("src/renderer/main.tsx");
    expect(entry).toContain("onVisibleFrame(() => {");
    expect(entry).toContain("if (frames < 2) return;");
    expect(entry).not.toContain("requestAnimationFrame");
    // After the interface is handed to React, before the fail-safe that removes the static splash.
    expect(entry.indexOf("sendFirstFrame();")).toBeGreaterThan(entry.indexOf(".render("));
    expect(entry.indexOf("sendFirstFrame();")).toBeLessThan(entry.indexOf("setTimeout"));
    expect(read("src/lib/friday/desktop.ts")).toContain("uiFirstFrame?: () => void;");
  });

  it("keeps the static splash still and in the same colours as the first window", () => {
    const html = read("src/renderer/index.html");
    expect(html).not.toMatch(/animation\s*:/);
    expect(html).not.toContain("@keyframes");
    expect(html).toContain("#030b1a");
    expect(html).toContain("#00d4ff");
    expect(html).toContain("#e8edf5");
  });
});
