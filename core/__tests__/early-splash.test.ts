/**
 * Opening FRIDAY: a window at once, nothing said or heard behind the boot screen, few popups, a bell that opens.
 * The owner's report: the loading window came long after the double click; FRIDAY started talking while the boot
 * screen still said "Restoring your state"; popups kept coming ("config reloaded") in text too dark to read; and the
 * notification bell did nothing.
 */
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  ACTION_WINDOW_MS,
  BURST_LIMIT,
  REPEAT_MS,
  SETTLE_MS,
  decidePopup,
  type PopupInput,
} from "../../src/lib/friday/toast-bridge";

const require_ = createRequire(import.meta.url);
const root = path.resolve(__dirname, "..", "..");
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");

type Splash = {
  shown: boolean;
  shownAt: number;
  status: (t: string) => void;
  close: () => void;
  fail: (cause: string) => void;
  whenPainted: (ms?: number) => Promise<unknown>;
};
const splash = require_("../../electron/early-splash.cjs") as {
  shouldShow: (o: { env?: Record<string, string>; argv?: string[]; loginArg?: string }) => boolean;
  splashHtml: (status?: string) => string;
  create: (o: Record<string, unknown>) => Splash;
  MAX_LIFE_MS: number;
  SHOW_FAILSAFE_MS: number;
  FRAME_MS: number;
};
const assets = require_("../../electron/splash-assets.cjs") as {
  ORBITRON_700_LATIN_FRIDAY: string;
  RAJDHANI_500_ASCII: string;
  SPLASH_LOGO_PNG: string;
  SPLASH_BACKGROUND: string;
};

describe("the first window", () => {
  it("is shown for an ordinary start and a restart, not for a start at sign-in, CI or when switched off", () => {
    expect(splash.shouldShow({ env: {}, argv: ["FRIDAY.exe"] })).toBe(true);
    expect(splash.shouldShow({ env: {}, argv: ["FRIDAY.exe", "--friday-restart=1"] })).toBe(true);
    expect(splash.shouldShow({ env: {}, argv: ["FRIDAY.exe", "--friday-login"] })).toBe(false);
    expect(splash.shouldShow({ env: { FRIDAY_BOOT_SELFTEST: "1" }, argv: [] })).toBe(false);
    expect(splash.shouldShow({ env: { FRIDAY_READINESS: "1" }, argv: [] })).toBe(false);
    expect(splash.shouldShow({ env: {}, argv: ["--friday-boot-selftest"] })).toBe(false);
    expect(splash.shouldShow({ env: { FRIDAY_NO_SPLASH: "1" }, argv: [] })).toBe(false);
  });

  it("is one inline page: no script, no network, only data fonts and images, and the status text is escaped", () => {
    const html = splash.splashHtml('Opening <b>"x"</b>');
    expect(html).toContain("script-src 'none'");
    expect(html).toContain("default-src 'none'");
    expect(html).not.toMatch(/https?:\/\//);
    expect(html).not.toContain("<script");
    expect(html).toContain("&lt;b&gt;&quot;x&quot;&lt;/b&gt;");
    expect(html).toContain(assets.ORBITRON_700_LATIN_FRIDAY);
    expect(html).toContain(assets.RAJDHANI_500_ASCII);
  });

  /** A fake Electron window that records what the splash does with it. */
  function fakeSplash(options: { finishLoad?: boolean } = {}) {
    const made: Record<string, unknown>[] = [];
    const js: string[] = [];
    const events: string[] = [];
    const windowHandlers: Record<string, () => void> = {};
    const loadHandlers: Record<string, () => void> = {};
    let destroyed = false;
    let ready: () => void = () => undefined;
    const app = { whenReady: () => new Promise<void>((resolve) => (ready = resolve)) };
    class FakeWindow {
      webContents = {
        once: (event: string, fn: () => void) => {
          loadHandlers[event] = fn;
        },
        on: () => undefined,
        setWindowOpenHandler: () => undefined,
        executeJavaScript: (code: string) => {
          js.push(code);
          return Promise.resolve();
        },
      };
      constructor(opts: Record<string, unknown>) {
        made.push(opts);
      }
      once(event: string, fn: () => void) {
        windowHandlers[event] = fn;
      }
      show() {
        events.push("show");
      }
      setMenuBarVisibility() {}
      loadURL() {
        events.push("loadURL");
        if (options.finishLoad) loadHandlers["did-finish-load"]?.();
        return Promise.resolve();
      }
      isDestroyed() {
        return destroyed;
      }
      destroy() {
        destroyed = true;
      }
    }
    const timers: Array<{ fn: () => void; ms: number }> = [];
    const handle = splash.create({
      app,
      BrowserWindow: FakeWindow,
      env: {},
      argv: [],
      setTimer: (fn: () => void, ms: number) => {
        timers.push({ fn, ms });
        return { unref() {} };
      },
      clearTimer: () => undefined,
    });
    return {
      handle,
      made,
      js,
      events,
      timers,
      windowHandlers,
      loadHandlers,
      ready: () => ready(),
      isDestroyed: () => destroyed,
    };
  }

  it("is made the moment Electron is ready, names the stage being worked on and goes away on request", async () => {
    const fake = fakeSplash();
    expect(fake.made).toHaveLength(0);
    fake.ready();
    await Promise.resolve();
    expect(fake.made).toHaveLength(1);
    expect(fake.made[0]).toMatchObject({ frame: false, skipTaskbar: true, resizable: false });
    expect(fake.made[0]?.["webPreferences"]).toMatchObject({
      sandbox: true,
      nodeIntegration: false,
    });
    fake.handle.status("Opening your FRIDAY folder");
    expect(fake.js[0]).toContain("Opening your FRIDAY folder");
    fake.handle.close();
    expect(fake.isDestroyed()).toBe(true);
    fake.handle.status("after close");
    expect(fake.js).toHaveLength(1);
  });

  it("is created hidden with the boot background and shown only when its first frame is painted, never blank", async () => {
    const fake = fakeSplash();
    fake.ready();
    await Promise.resolve();
    // Hidden at first: an empty dark window (the "FRIDAY (Not Responding)" the owner saw) is never put on screen.
    expect(fake.made[0]).toMatchObject({ show: false, backgroundColor: assets.SPLASH_BACKGROUND });
    expect(fake.events).toEqual(["loadURL"]);
    expect(fake.handle.shown).toBe(true);
    expect(fake.handle.shownAt).toBe(0);
    // Electron's ready-to-show is the paint signal: the window is shown on it, once.
    fake.windowHandlers["ready-to-show"]?.();
    fake.windowHandlers["ready-to-show"]?.();
    expect(fake.events).toEqual(["loadURL", "show"]);
    expect(fake.handle.shownAt).toBeGreaterThan(0);
  });

  it("still appears when no paint signal ever comes: a short fail-safe shows it", async () => {
    const fake = fakeSplash();
    fake.ready();
    await Promise.resolve();
    const failsafe = fake.timers.find((t) => t.ms === splash.SHOW_FAILSAFE_MS);
    expect(failsafe).toBeDefined();
    expect(splash.SHOW_FAILSAFE_MS).toBeLessThanOrEqual(300);
    failsafe?.fn();
    expect(fake.events).toContain("show");
  });

  it("whenPainted waits for the painted frame, not for the page load, and then gives the loop one turn", async () => {
    const fake = fakeSplash({ finishLoad: true });
    fake.ready();
    await Promise.resolve();
    let resolved = false;
    void fake.handle.whenPainted(10_000).then(() => (resolved = true));
    // The page finished loading, but nothing was painted yet: the main process must not start its long load.
    await new Promise((resolve) => setImmediate(resolve));
    expect(resolved).toBe(false);
    fake.windowHandlers["ready-to-show"]?.();
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    // After the paint it still waits one frame (a timer), so the frame is presented first.
    const frame = fake.timers.find((t) => t.ms === splash.FRAME_MS);
    expect(frame).toBeDefined();
    expect(resolved).toBe(false);
    frame?.fn();
    await new Promise((resolve) => setImmediate(resolve));
    expect(resolved).toBe(true);
  });

  it("is live: elapsed seconds tick, a quiet start says it is still working, a failed step shows its cause", async () => {
    const fake = fakeSplash({ finishLoad: true });
    fake.ready();
    await Promise.resolve();
    // A static first frame already holds the elapsed and note elements, so the first paint is never blank.
    const html = splash.splashHtml();
    expect(html).toContain('id="t">0s<');
    expect(html).toContain('id="n"');
    const tick = fake.timers.find((t) => t.ms === 1000);
    expect(tick).toBeDefined();
    const before = fake.js.length;
    tick?.fn();
    expect(fake.js.length).toBeGreaterThan(before);
    expect(fake.js[fake.js.length - 1]).toContain('getElementById("t")');
    fake.handle.fail("The kernel did not answer");
    const last = fake.js[fake.js.length - 1] as string;
    expect(last).toContain("Problem: The kernel did not answer");
    expect(last).toContain('"fail"');
    fake.handle.close();
    const after = fake.js.length;
    fake.timers.filter((t) => t.ms === 1000).forEach((t) => t.fn());
    expect(fake.js.length).toBe(after);
  });

  it("only a step that cannot go on turns the splash line red, and the line clears when it passes", () => {
    const main = read("electron/main.cjs");
    // "missing" also means "nothing to restore yet" on a first start: that is not a problem to show.
    expect(main).toContain(
      'const SPLASH_BLOCKER_STEPS = new Set(["Verifying kernel", "FRIDAY ready", "Background start-up"]);',
    );
    expect(main).toContain("if (step && SPLASH_BLOCKER_STEPS.has(step.label)) {");
    expect(main).toContain(
      'if (step.status === "missing" && step.detail) earlySplash.fail(step.detail);',
    );
    expect(main).toContain('earlySplash.note("", "");');
    expect(main).not.toContain(
      '(step.status === "missing" || step.status === "failed") && step.detail',
    );
  });

  it("whenPainted is capped: a splash that never paints does not hold the start", async () => {
    const fake = fakeSplash();
    fake.ready();
    await Promise.resolve();
    let resolved = false;
    void fake.handle.whenPainted(321).then(() => (resolved = true));
    fake.timers.find((t) => t.ms === 321)?.fn();
    await Promise.resolve();
    await Promise.resolve();
    expect(resolved).toBe(true);
  });

  it("does not outlive its fail-safe timer, and a start that does not show it costs nothing", async () => {
    expect(splash.MAX_LIFE_MS).toBeLessThanOrEqual(120_000);
    const quiet = splash.create({
      app: { whenReady: () => Promise.resolve() },
      BrowserWindow: class {},
      env: { FRIDAY_READINESS: "1" },
      argv: [],
    });
    expect(quiet.shown).toBe(false);
    await expect(quiet.whenPainted(5)).resolves.toBeUndefined();
  });

  it("looks like the boot screen that follows: the same background, and the same two fonts in the static page", () => {
    expect(assets.SPLASH_BACKGROUND).toBe("#030b1a");
    const page = read("src/renderer/index.html");
    expect(page).toContain(assets.ORBITRON_700_LATIN_FRIDAY);
    expect(page).toContain(assets.RAJDHANI_500_ASCII);
    expect(page).toContain(assets.SPLASH_BACKGROUND);
    expect(page).not.toContain("#141821");
    expect(page).toContain('font: 700 34px "FridaySplashDisplay"');
  });
});

describe("how the main process uses it", () => {
  const main = read("electron/main.cjs");

  it("loads from the code cache, shows the splash first, lets it load, and closes it with the real window", () => {
    expect(main).toContain("enableCompileCache");
    const cache = main.indexOf("enableCompileCache");
    const early = main.indexOf('require("./early-splash.cjs")');
    expect(cache).toBeGreaterThan(-1);
    expect(early).toBeGreaterThan(cache);
    // Before every other module is loaded.
    expect(early).toBeLessThan(main.indexOf('require("./system-health.cjs")'));
    expect(main).toContain("await earlySplash.whenPainted(350)");
    const reveal = main.slice(main.indexOf("const reveal = () =>"));
    expect(reveal.slice(0, 1500).match(/earlySplash\.close\(\)/g)?.length).toBeGreaterThanOrEqual(
      3,
    );
    // The first window shows the weighted percent and the working line of every report.
    expect(main).toContain("earlySplash.progress(percent, progress.detail || progress.label)");
  });
});

describe("nothing is heard or said behind the boot screen", () => {
  it("Auto waits for the boot screen, and a reply is not spoken while it is up", () => {
    const mode = read("src/lib/friday/assistant-mode.ts");
    expect(mode).toContain("private enterAutoWhenStarted()");
    expect(mode).toContain("this.enterAutoWhenStarted();");
    expect(mode).toContain("whenBootDone(");
    const speak = mode.slice(mode.indexOf("private speak(text: string, meta: SpeakMeta = {})"));
    expect(speak.slice(0, 600)).toContain("isBootHolding()");
    const streamed = mode.slice(mode.indexOf("private speakStreamed("));
    expect(streamed.slice(0, 300)).toContain("isBootHolding()");
    const leave = mode.slice(mode.indexOf("private leaveAuto()"));
    expect(leave.slice(0, 300)).toContain("this.bootWait?.()");
    const desktop = read("src/lib/friday/desktop.ts");
    expect(desktop).toContain("export function isBootHolding()");
    expect(desktop).toContain("export function whenBootDone(");
  });
});

describe("popups", () => {
  const base: PopupInput = {
    level: "success",
    hasAction: false,
    sinceInputMs: 1000,
    booting: false,
    sinceBootMs: SETTLE_MS + 1000,
    sinceSameMs: Number.POSITIVE_INFINITY,
    recentBurst: 0,
  };
  const pop = (change: Partial<PopupInput>) => decidePopup({ ...base, ...change });

  it("a failure, a warning and a toast with a button pop up; the answer to what the owner just did pops up", () => {
    expect(pop({ level: "error", sinceInputMs: Infinity })).toBe(true);
    expect(pop({ level: "warn", sinceInputMs: Infinity })).toBe(true);
    expect(pop({ level: "info", hasAction: true, sinceInputMs: Infinity })).toBe(true);
    expect(pop({ level: "success" })).toBe(true);
    expect(pop({ level: "info", sinceInputMs: ACTION_WINDOW_MS - 1 })).toBe(true);
  });

  it("system chatter stays in the notification centre: nothing the owner did, nothing at start-up", () => {
    // "config reloaded", a background refresh, a status the watcher noticed
    expect(pop({ level: "success", sinceInputMs: Infinity })).toBe(false);
    expect(pop({ level: "info", sinceInputMs: ACTION_WINDOW_MS + 1 })).toBe(false);
    // while the boot screen is up, and for a while after it
    expect(pop({ level: "success", booting: true })).toBe(false);
    expect(pop({ level: "success", sinceBootMs: SETTLE_MS - 1 })).toBe(false);
    expect(pop({ level: "warn", booting: true })).toBe(false);
    expect(pop({ level: "info", hasAction: true, booting: true })).toBe(false);
    // a failure is held too: the boot screen has its own Retry, and a fault still there after start-up is raised once
    expect(pop({ level: "error", booting: true })).toBe(false);
    expect(pop({ level: "error", booting: false })).toBe(true);
  });

  it("the same popup is not raised again soon, and a burst is capped", () => {
    expect(pop({ level: "error", sinceSameMs: REPEAT_MS - 1 })).toBe(false);
    expect(pop({ level: "error", sinceSameMs: REPEAT_MS + 1 })).toBe(true);
    expect(pop({ recentBurst: BURST_LIMIT - 1 })).toBe(true);
    expect(pop({ recentBurst: BURST_LIMIT })).toBe(false);
    // the cap never holds back a failure
    expect(pop({ level: "error", recentBurst: 99 })).toBe(true);
  });

  it("source: the policy lives in the one bridge every toast goes through and keeps the toast's id", () => {
    const text = read("src/lib/friday/toast-bridge.ts");
    expect(text).toContain("shouldPopUp(level, message, options)");
    expect(text).toContain("return id;");
    expect(text).toContain("quietIds.has(id) && !failure");
  });
});

describe("the bell and the readable popup", () => {
  it("the list is drawn on the page, not inside the title strip that clips it; the bell is 32 px", () => {
    const bell = read("src/components/friday/NotificationCenter.tsx");
    expect(bell).toContain("createPortal(");
    expect(bell).toContain("document.body");
    expect(bell).toContain("fixed z-[80]");
    expect(bell).toContain("relative grid size-8 place-items-center");
    expect(bell).toContain("panelRef.current?.contains(target)");
  });

  it("the second line of a popup is body text, not the muted grey that vanished on the dark glass", () => {
    const css = read("src/styles.css");
    const rule = css.slice(css.indexOf("[data-sonner-toast] [data-description]"));
    expect(rule.slice(0, 200)).toContain("color-mix(in oklab, var(--foreground) 82%, transparent)");
    expect(read("src/components/ui/sonner.tsx")).toContain("visibleToasts={2}");
  });

  it("small glass text is 13 px and one weight heavier", () => {
    const css = read("src/styles.css");
    for (const token of [
      "text-meta",
      "text-meta-sm",
      "text-note",
      "text-note-sm",
      "text-data",
      "text-data-sm",
    ]) {
      const at = css.indexOf(`html[data-ui-style="glass"] .${token} {`);
      expect(at, token).toBeGreaterThan(-1);
      const body = css.slice(at, css.indexOf("}", at));
      expect(body, token).toContain("font-size: 0.8125rem;");
      expect(body, token).toContain("font-weight: 500;");
    }
  });
});
