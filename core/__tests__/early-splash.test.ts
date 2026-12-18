/**
 * Opening FRIDAY: a window at once, nothing said or heard behind the boot screen, few popups, a bell that opens.
 * The owner's report: the loading window came long after the double click; FRIDAY started talking while the boot
 * screen still said "Restoring your state"; popups kept coming ("config reloaded") in text too dark to read; and the
 * notification bell did nothing.
 */
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import vm from "node:vm";
import { afterAll, describe, expect, it } from "vitest";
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
  splashHtml: (status?: string, options?: { tier?: string }) => string;
  splashSizeFor: (workArea: unknown) => {
    width: number;
    height: number;
    x?: number;
    y?: number;
  };
  placementFor: (screen: unknown, savedBounds: unknown) => { width: number; height: number };
  splashUrl: (html?: string) => string;
  splashScript: () => string;
  scriptHash: (script?: string) => string;
  HARD_FAILSAFE_MS: number;
  create: (o: Record<string, unknown>) => Splash;
  MAX_LIFE_MS: number;
  SHOW_FAILSAFE_MS: number;
  FRAME_MS: number;
  WIDTH: number;
  HEIGHT: number;
  SAVED_BOUNDS_BUDGET_MS: number;
  readSavedBounds: (userDataDir: string) => Promise<unknown>;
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

  it("is one inline page: no network, one hashed inline script, only data fonts and images, and the status text is escaped", () => {
    const html = splash.splashHtml('Opening <b>"x"</b>');
    expect(html).toContain("default-src 'none'");
    expect(html).not.toContain("script-src 'none'");
    expect(html).not.toMatch(/https?:\/\//);
    // Exactly one script, and the CSP allows only that exact text, by its SHA-256.
    expect(html.match(/<script/g)).toHaveLength(1);
    const body = html.slice(html.indexOf("<script>") + 8, html.indexOf("</script>"));
    expect(body).toBe(splash.splashScript());
    const digest = createHash("sha256").update(body, "utf8").digest("base64");
    expect(html).toContain(`script-src 'sha256-${digest}'`);
    expect(splash.scriptHash()).toBe(`'sha256-${digest}'`);
    expect(html).not.toContain("unsafe-eval");
    expect(html).not.toMatch(/script-src[^;"]*'unsafe-inline'/);
    expect(html).toContain("&lt;b&gt;&quot;x&quot;&lt;/b&gt;");
    expect(html).toContain(assets.ORBITRON_700_LATIN_FRIDAY);
    expect(html).toContain(assets.RAJDHANI_500_ASCII);
  });

  it("keeps itself alive while the main process is blocked: an in-page clock and a compositor bar that creeps", () => {
    const html = splash.splashHtml();
    const script = splash.splashScript();
    // The clock and the "still working" line run in the splash's own renderer.
    expect(script).toContain("setInterval(");
    expect(script).toContain("Still working, one moment");
    expect(script).toContain("window.__fs=");
    // The creeping bar is a CSS animation on a transform (compositor only), under the real, discrete progress bar.
    expect(html).toMatch(/\.bar u\{[^}]*animation:c 45s/);
    expect(html).toContain("@keyframes c{from{transform:scaleX(.04)}to{transform:scaleX(.94)}}");
    expect(html).toContain('<u></u><i id="p"></i>');
    expect(html).toContain(".bar u{animation:none");
  });

  it("is encoded once: the data URL is percent-encoded, not base64 on top of base64, and decodes back to the page", () => {
    const html = splash.splashHtml();
    const url = splash.splashUrl(html);
    expect(url.startsWith("data:text/html;charset=utf-8,")).toBe(true);
    expect(url).not.toContain(";base64,<");
    expect(decodeURIComponent(url.slice(url.indexOf(",") + 1))).toBe(html);
    // The old form (base64 of a page that is already mostly base64) was a third larger.
    expect(url.length).toBeLessThan(Buffer.from(html).toString("base64").length * 0.9);
    // The page's own base64 payloads (fonts, logo) are untouched by the encoding.
    expect(url).toContain(assets.SPLASH_LOGO_PNG.slice(0, 200));
  });

  /** A fake Electron window that records what the splash does with it. */
  function fakeSplash(options: { finishLoad?: boolean; create?: Record<string, unknown> } = {}) {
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
      ...options.create,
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

  it("still appears when no paint signal ever comes, but never as an empty frame before the page has loaded", async () => {
    const fake = fakeSplash();
    fake.ready();
    await Promise.resolve();
    const failsafe = fake.timers.find((t) => t.ms === splash.SHOW_FAILSAFE_MS);
    expect(failsafe).toBeDefined();
    expect(splash.SHOW_FAILSAFE_MS).toBeLessThanOrEqual(300);
    // Paint-aware: the page has not loaded yet, so the first look does not show the window.
    failsafe?.fn();
    expect(fake.events).not.toContain("show");
    // A page that never loads is still shown at the hard limit.
    const hard = fake.timers.find((t) => t.ms === splash.HARD_FAILSAFE_MS);
    expect(hard).toBeDefined();
    expect(splash.HARD_FAILSAFE_MS).toBeLessThanOrEqual(1500);
    hard?.fn();
    expect(fake.events).toContain("show");
  });

  it("the first look shows the window once the page has loaded", async () => {
    const fake = fakeSplash({ finishLoad: true });
    fake.ready();
    await Promise.resolve();
    fake.timers.find((t) => t.ms === splash.SHOW_FAILSAFE_MS)?.fn();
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

  it("is live: the clock is in the page, the main process sends only discrete facts, a failed step shows its cause", async () => {
    const fake = fakeSplash({ finishLoad: true });
    fake.ready();
    await Promise.resolve();
    // A static first frame already holds the elapsed and note elements, so the first paint is never blank.
    const html = splash.splashHtml();
    expect(html).toContain('id="t">0s<');
    expect(html).toContain('id="n"');
    // No main-thread clock timer: the seconds are counted by the page itself.
    expect(fake.timers.find((t) => t.ms === 1000)).toBeUndefined();
    fake.handle.status("Opening your FRIDAY folder");
    expect(fake.js[fake.js.length - 1]).toContain("window.__fs.report()");
    fake.handle.fail("The kernel did not answer");
    const last = fake.js[fake.js.length - 1] as string;
    expect(last).toContain("Problem: The kernel did not answer");
    expect(last).toContain('"fail"');
    expect(last).toContain("window.__fs.note(");
    fake.handle.close();
    const after = fake.js.length;
    fake.handle.fail("after close");
    expect(fake.js.length).toBe(after);
  });

  it("is one centred column: the big mark in the exact centre, the word, the line, the live bar and its meta row, and no stage list", () => {
    const html = splash.splashHtml();
    expect(html).toContain("body{display:grid;place-items:center;text-align:center;");
    expect(html).toContain(".logo{display:block;margin:0 auto;width:120px;height:120px;");
    expect(html).toContain(".bar{position:relative;margin:20px auto 0;width:300px;height:5px;");
    expect(html).toContain(".meta{display:flex;justify-content:space-between;");
    // The order down the column: mark, word, status line, bar, then the note and the seconds.
    const order = ['class="logo"', 'class="word"', 'id="s"', 'id="b"', 'class="meta"'].map(
      (needle) => html.indexOf(needle),
    );
    expect(order.every((at) => at > 0)).toBe(true);
    expect([...order].sort((x, y) => x - y)).toEqual(order);
    // The per-stage list lives on the boot screen of the main window, not here.
    expect(html).not.toContain("<li");
    expect(html).not.toContain('id="r-');
    expect(html).not.toContain("grid-template-columns");
    expect(html).not.toContain("Start-up steps");
    expect(html).toContain('aria-label="FRIDAY start-up progress"');
    expect(html.match(/<script/g)).toHaveLength(1);
    expect(html).not.toMatch(/https?:\/\//);
  });

  it("the bar is a live fill: a weighted fill, a creeping ghost bar and a sliding highlight, all on the compositor", () => {
    const html = splash.splashHtml();
    expect(html).toContain('<u></u><i id="p"></i>');
    expect(html).toMatch(/\.bar i::after\{[^}]*animation:s 1\.6s ease-in-out infinite/);
    expect(html).toContain(
      "@keyframes s{from{transform:translateX(-100%)}to{transform:translateX(250%)}}",
    );
    // Only transform and opacity move: no layout or paint property is animated.
    for (const frames of html.matchAll(/@keyframes [a-z]\{([^@]*?\}\})/g)) {
      expect(frames[1]).not.toMatch(
        /(width|height|left|top|margin|background|box-shadow|filter)\s*:/,
      );
    }
    expect(html).toMatch(
      /prefers-reduced-motion:reduce\)\{\.logo,\.bar i::after\{animation:none\}/,
    );
  });

  /** Runs the page script against a tiny fake document: the clock and the note line. */
  function livePage() {
    type Node = { textContent: string; className: string };
    const byId: Record<string, Node> = {
      t: { textContent: "", className: "" },
      n: { textContent: "", className: "" },
    };
    let now = 1_000_000;
    let tick: () => void = () => undefined;
    const context = {
      document: { getElementById: (id: string) => byId[id] },
      Date: { now: () => now },
      setInterval: (fn: () => void) => {
        tick = fn;
        return 1;
      },
      window: {} as { __fs?: Record<string, (...a: unknown[]) => void> },
    };
    vm.runInNewContext(splash.splashScript(), context);
    return {
      fs: context.window.__fs as Record<string, (...a: unknown[]) => void>,
      byId,
      advance: (ms: number) => {
        now += ms;
        tick();
      },
    };
  }

  it("the page ticks its own clock, says it is still working when no fact arrives, and a report or a note clears the line", () => {
    const page = livePage();
    page.advance(3_200);
    expect(page.byId["t"]?.textContent).toBe("3s");
    expect(page.byId["n"]?.textContent).toBe("");
    page.advance(1_500);
    expect(page.byId["n"]?.textContent).toBe("Still working, one moment");
    expect(page.byId["n"]?.className).toBe("slow");
    page.fs["report"]?.();
    page.advance(500);
    expect(page.byId["n"]?.textContent).toBe("");
    // A problem stays until it is cleared, and the clock keeps running.
    page.fs["note"]?.("Problem: x", "fail");
    page.advance(9_000);
    expect(page.byId["n"]?.textContent).toBe("Problem: x");
    expect(page.byId["n"]?.className).toBe("fail");
    page.fs["note"]?.("", "");
    page.advance(500);
    expect(page.byId["n"]?.textContent).toBe("");
    expect(page.byId["t"]?.textContent).toBe("14s");
  });

  it("a small PC (T0) gets no decorative animation; any other tier keeps the look", () => {
    const lean = splash.splashHtml("Starting FRIDAY", { tier: "T0" });
    expect(lean).toContain('<html lang="en" class="lean">');
    expect(lean).toContain("html.lean .logo,html.lean .bar i::after{animation:none}");
    for (const tier of ["T1", "T2", "T3", "", undefined]) {
      const options = tier === undefined ? {} : { tier };
      expect(splash.splashHtml("Starting FRIDAY", options)).toContain('<html lang="en">');
    }
    // The creeping bar is a one-shot, not an infinite loop; the only infinite animations are the logo and the highlight.
    const infinite = [...lean.matchAll(/animation:([^;}]*infinite)/g)].map((m) => m[1]);
    expect(infinite).toHaveLength(2);
  });

  it("is a fixed 480x380 window centred in the work area, never larger than it", () => {
    const size = (width: number, height: number, x = 0, y = 0) =>
      splash.splashSizeFor({ x, y, width, height });
    expect(splash.WIDTH).toBe(480);
    expect(splash.HEIGHT).toBe(380);
    // The same size on a laptop, a 1080p screen, a wide screen and 4K: only the position follows the display.
    expect(size(1366, 728)).toEqual({ width: 480, height: 380, x: 443, y: 174 });
    expect(size(1920, 1040)).toEqual({ width: 480, height: 380, x: 720, y: 330 });
    expect(size(3840, 2120)).toEqual({ width: 480, height: 380, x: 1680, y: 870 });
    // Never larger than the work area, and always inside it.
    expect(size(400, 300)).toMatchObject({ width: 400, height: 300, x: 0, y: 0 });
    const grid = [
      [1366, 728],
      [1440, 860],
      [1600, 860],
      [2560, 1400],
      [3440, 1400],
      [1280, 680],
      [800, 560],
    ] as const;
    for (const [w, h] of grid) {
      const got = size(w, h, -w, 30);
      expect(got.width, `${w}x${h}`).toBe(480);
      expect(got.height, `${w}x${h}`).toBe(380);
      // Centred in the work area, wherever the display sits.
      expect(got.x).toBe(Math.round(-w + (w - got.width) / 2));
      expect(got.y).toBe(Math.round(30 + (h - got.height) / 2));
    }
    // No usable work area: the same size, no position (Electron centres it).
    expect(splash.splashSizeFor(null)).toEqual({ width: 480, height: 380 });
    expect(splash.splashSizeFor({ x: 0, y: 0, width: 0, height: 700 })).toEqual({
      width: 480,
      height: 380,
    });
  });

  it("opens on the display that holds the saved window, else on the primary display, and never throws", async () => {
    const left = { workArea: { x: 0, y: 0, width: 1366, height: 728 } };
    const right = { workArea: { x: 1366, y: 0, width: 2560, height: 1400 } };
    const asked: unknown[] = [];
    const screen = {
      getPrimaryDisplay: () => left,
      getDisplayMatching: (rect: unknown) => {
        asked.push(rect);
        return right;
      },
    };
    const saved = { x: 1500, y: 100, width: 1200, height: 800 };
    expect(splash.placementFor(screen, saved)).toEqual({
      width: 480,
      height: 380,
      x: 1366 + 1040,
      y: 510,
    });
    expect(asked).toEqual([saved]);
    expect(splash.placementFor(screen, null)).toEqual({ width: 480, height: 380, x: 443, y: 174 });
    expect(splash.placementFor(null, saved)).toEqual({ width: 480, height: 380 });
    expect(
      splash.placementFor(
        {
          getPrimaryDisplay: () => {
            throw new Error("no display yet");
          },
        },
        null,
      ),
    ).toEqual({ width: 480, height: 380 });

    const fake = fakeSplash({ create: { screen, savedBounds: saved } });
    fake.ready();
    await Promise.resolve();
    expect(fake.made[0]).toMatchObject({ width: 480, height: 380, x: 1366 + 1040, y: 510 });
    expect(fake.made[0]).not.toHaveProperty("center");
    const plain = fakeSplash();
    plain.ready();
    await Promise.resolve();
    expect(plain.made[0]).toMatchObject({ width: 480, height: 380, center: true });
  });

  describe("resolves the display and the saved window by itself", () => {
    const left = { workArea: { x: 0, y: 0, width: 1366, height: 728 } };
    const right = { workArea: { x: 1366, y: 0, width: 2560, height: 1400 } };
    const saved = { x: 1500, y: 100, width: 1200, height: 800 };
    const fakeScreen = (asked: unknown[] = []) => ({
      getPrimaryDisplay: () => left,
      getDisplayMatching: (rect: unknown) => {
        asked.push(rect);
        return right;
      },
    });
    const dirs: string[] = [];
    const tempDir = () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-splash-"));
      dirs.push(dir);
      return dir;
    };
    afterAll(() => {
      for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
    });
    /** Waits (in real time) for the asynchronous settings read to finish and the window to be made. */
    const settle = async (fake: { made: unknown[] }) => {
      for (let i = 0; i < 200 && fake.made.length === 0; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    };
    const withUserData = (dir: string) => ({
      create: {
        screen: fakeScreen(),
        app: {
          getPath: (name: string) => (name === "userData" ? dir : ""),
          whenReady: () => Promise.resolve(),
        },
      },
    });

    it("reads windowState from the settings file in the user data folder and opens on the display that holds it", async () => {
      const dir = tempDir();
      fs.writeFileSync(
        path.join(dir, "friday-settings.json"),
        JSON.stringify({ windowState: { ...saved, maximized: false }, other: 1 }),
      );
      const asked: unknown[] = [];
      const fake = fakeSplash({
        create: { ...withUserData(dir).create, screen: fakeScreen(asked) },
      });
      fake.ready();
      await settle(fake);
      expect(asked).toEqual([saved]);
      expect(fake.made[0]).toMatchObject({ width: 480, height: 380, x: 1366 + 1040, y: 510 });
      expect(fake.made[0]).not.toHaveProperty("center");
    });

    it("lets the workspace copy of the settings override the user data pointer, as the main process does", async () => {
      const dir = tempDir();
      const workspace = tempDir();
      fs.mkdirSync(path.join(workspace, "config"));
      fs.writeFileSync(
        path.join(dir, "friday-settings.json"),
        JSON.stringify({
          workspaceRoot: workspace,
          windowState: { x: 0, y: 0, width: 800, height: 600 },
        }),
      );
      fs.writeFileSync(
        path.join(workspace, "config", "friday-settings.json"),
        JSON.stringify({ windowState: saved }),
      );
      await expect(splash.readSavedBounds(dir)).resolves.toEqual(saved);
      const asked: unknown[] = [];
      const fake = fakeSplash({
        create: { ...withUserData(dir).create, screen: fakeScreen(asked) },
      });
      fake.ready();
      await settle(fake);
      expect(asked).toEqual([saved]);
    });

    it("falls back to the primary display and never throws when the file is absent, broken or has no usable bounds", async () => {
      const empty = tempDir();
      const broken = tempDir();
      fs.writeFileSync(path.join(broken, "friday-settings.json"), "{ not json");
      const odd = tempDir();
      fs.writeFileSync(
        path.join(odd, "friday-settings.json"),
        JSON.stringify({ windowState: { x: "a", y: 0, width: 0, height: 5 } }),
      );
      for (const dir of [empty, broken, odd, path.join(empty, "missing")]) {
        await expect(splash.readSavedBounds(dir)).resolves.toBeNull();
        const asked: unknown[] = [];
        const fake = fakeSplash({
          create: { ...withUserData(dir).create, screen: fakeScreen(asked) },
        });
        fake.ready();
        await settle(fake);
        expect(asked).toEqual([]);
        expect(fake.made[0]).toMatchObject({ width: 480, height: 380, x: 443, y: 174 });
      }
      await expect(splash.readSavedBounds("")).resolves.toBeNull();
    });

    it("waits for the settings read for a few milliseconds at the most, then uses the fixed size", async () => {
      const dir = tempDir();
      fs.writeFileSync(
        path.join(dir, "friday-settings.json"),
        JSON.stringify({ windowState: saved }),
      );
      expect(splash.SAVED_BOUNDS_BUDGET_MS).toBeLessThanOrEqual(50);
      const fake = fakeSplash(withUserData(dir));
      fake.ready();
      // The read is asynchronous: its budget timer is armed before the window exists.
      await Promise.resolve();
      const budget = fake.timers.find((t) => t.ms === splash.SAVED_BOUNDS_BUDGET_MS);
      expect(budget).toBeDefined();
      budget?.fn();
      await settle(fake);
      expect(fake.made).toHaveLength(1);
    });

    it("a window given as an option is used as it is, with no file read", async () => {
      const asked: unknown[] = [];
      const fake = fakeSplash({
        create: { screen: fakeScreen(asked), savedBounds: saved },
      });
      fake.ready();
      await Promise.resolve();
      expect(asked).toEqual([saved]);
      expect(fake.timers.some((t) => t.ms === splash.SAVED_BOUNDS_BUDGET_MS)).toBe(false);
    });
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
