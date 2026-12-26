/**
 * Runtime guards for the main thread (the thread Windows watches for "Not Responding"): no new synchronous child process
 * outside the reviewed list, no new synchronous renderer IPC, no JSON.stringify of a reply in the IPC wrapper, and the
 * hidden-window throttle policy. Fake clocks and fake windows only. Unverified on Windows.
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const root = path.resolve(__dirname, "..", "..");
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");

/** Code without comments, so a mention in a doc comment is not a use. */
const code = (text: string) =>
  text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

/**
 * Reviewed uses of a synchronous child process in electron/*.cjs. Each is either a default that production replaces by
 * an asynchronous twin (the sync one stays as an injected dependency), a setup-time or install-time step that runs off
 * the window path, or a bounded probe. A new use anywhere else fails here: use probe-exec.cjs (asynchronous) instead.
 */
const REVIEWED_SYNC_PROCESS: Record<string, number> = {
  "app-lifecycle.cjs": 8,
  "bundled-runtime.cjs": 4,
  "document-extract.cjs": 6,
  "engine-install.cjs": 4,
  // the hidden-window wrappers themselves: a thin pass-through (definition, the child_process call, the export); every
  // caller of a wrapper is counted in its own file above.
  "hidden-process.cjs": 6,
  "sense-feed.cjs": 4,
  "toolchain.cjs": 4,
  "voice-weights.cjs": 2,
  "windows-path.cjs": 4,
};

describe("no new synchronous child process on the main thread", () => {
  const dir = path.join(root, "electron");
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".cjs"));

  it("keeps every use of execFileSync, spawnSync or execSync inside the reviewed list and its budget", () => {
    const found: Record<string, number> = {};
    for (const file of files) {
      const hits = code(read(`electron/${file}`)).match(/\b(execFileSync|spawnSync|execSync)\b/g);
      if (hits) found[file] = hits.length;
    }
    for (const [file, count] of Object.entries(found)) {
      expect(REVIEWED_SYNC_PROCESS[file], `${file} uses a synchronous child process`).toBeDefined();
      expect(count, `${file} grew its synchronous child process use`).toBeLessThanOrEqual(
        REVIEWED_SYNC_PROCESS[file] ?? 0,
      );
    }
  });

  it("the reviewed list has no stale entry", () => {
    for (const file of Object.keys(REVIEWED_SYNC_PROCESS)) expect(files).toContain(file);
  });
});

describe("synchronous renderer IPC stays on three reviewed channels", () => {
  it("only state:identity (read once at load), state:all (when the browser copy is not this folder's) and autonomy:halt-sync", () => {
    const channels = [
      ...code(read("electron/preload.cjs")).matchAll(/sendSync\(\s*"([^"]+)"/g),
    ].map((m) => m[1]);
    expect(new Set(channels)).toEqual(
      new Set(["state:identity", "state:all", "autonomy:halt-sync"]),
    );
    // The identity is read once while the bridge is built, never inside a function the page calls again.
    expect(read("electron/preload.cjs")).toContain("storageIdentity: storageIdentity(),");
    // The whole store is read synchronously in one place only: after the check that the stamp is another folder's.
    const persist = read("src/lib/friday/persist.ts");
    expect(persist.match(/readAllState\?\.\(\)/g)).toHaveLength(1);
    expect(persist.indexOf("getItem(IDENTITY_KEY) === identity.id) return")).toBeLessThan(
      persist.indexOf("readAllState?.()"),
    );
  });
});

describe("the IPC wrapper does no per-call serialisation", () => {
  it("counts bytes without JSON.stringify and the telemetry rows only leave in batches", () => {
    const main = read("electron/main.cjs");
    const wrapper = main.slice(
      main.indexOf("ipcMain.handle = (channel, handler)"),
      main.indexOf("ipcMain.handle = (channel, handler)") + 1100,
    );
    expect(wrapper).not.toContain("JSON.stringify");
    const telemetry = read("electron/telemetry.cjs");
    expect(telemetry).toContain("function sizeOf");
    expect(
      telemetry.slice(
        telemetry.indexOf("function sizeOf"),
        telemetry.indexOf("function samplePerformance"),
      ),
    ).not.toContain("JSON.stringify(");
  });
});

describe("the hidden-window throttle policy", () => {
  const { createBackgroundThrottle, voiceNeedsAwake } = require_(
    "../../electron/background-throttle.cjs",
  ) as {
    createBackgroundThrottle: (d: { apply: (on: boolean) => void }) => {
      setShown: (v: boolean) => boolean;
      setKeepAwake: (v: boolean) => boolean;
      isThrottled: () => boolean;
    };
    voiceNeedsAwake: (s: unknown) => boolean;
  };

  it("never throttles before the page has reported, while shown, or while an Auto session listens", () => {
    const calls: boolean[] = [];
    const t = createBackgroundThrottle({ apply: (on) => calls.push(on) });
    expect(t.setShown(false)).toBe(false);
    expect(t.setKeepAwake(true)).toBe(false);
    expect(t.setKeepAwake(false)).toBe(true);
    expect(calls).toEqual([true]);
    expect(t.setShown(true)).toBe(false);
    expect(calls).toEqual([true, false]);
  });

  it("lifts the throttle at once when a voice session starts in a hidden window", () => {
    const calls: boolean[] = [];
    const t = createBackgroundThrottle({ apply: (on) => calls.push(on) });
    t.setShown(false);
    t.setKeepAwake(voiceNeedsAwake({ mode: "manual" }));
    expect(t.isThrottled()).toBe(true);
    t.setKeepAwake(voiceNeedsAwake({ mode: "auto", paused: false }));
    expect(t.isThrottled()).toBe(false);
    expect(voiceNeedsAwake({ mode: "auto", paused: true })).toBe(false);
    expect(calls).toEqual([true, false]);
  });

  it("is wired to the window events and the voice state, with a safe default", () => {
    const main = read("electron/main.cjs");
    expect(main).toContain("createBackgroundThrottle");
    expect(main).toContain("backgroundThrottle?.setKeepAwake(");
    // Hide and minimize follow at once; show and restore are part of the settled call that ends a burst of window
    // events (focus, show, restore), which calls followShown() with the window as it then is.
    expect(main).toContain('for (const event of ["hide", "minimize"]) win.on(event, followShown);');
    const settled = main.slice(
      main.indexOf("const settleWindow = "),
      main.indexOf('win.on("focus"'),
    );
    expect(settled).toContain("followShown();");
    expect(main).toContain('win.on("show", wake);');
    expect(main).toContain('win.on("restore", wake);');
  });
});

describe("the Status page opens its reads one after another", () => {
  it("staggers the four refreshes 150 ms apart, skips fresh data and cancels cleanly", async () => {
    const { staggerEffects } = await import("../../src/lib/friday/defer-effect");
    const ran: string[] = [];
    const timers: Array<{ fn: () => void; ms: number }> = [];
    const off = staggerEffects(
      [
        { run: () => ran.push("caps") },
        { run: () => ran.push("env"), lastAt: () => 9_000 },
        { run: () => ran.push("map") },
      ],
      { now: () => 10_000, schedule: (fn, ms) => timers.push({ fn, ms }) },
    );
    expect(timers.map((t) => t.ms)).toEqual([150, 300, 450]);
    expect(ran).toEqual([]);
    for (const t of timers) t.fn();
    expect(ran).toEqual(["caps", "map"]);
    ran.length = 0;
    off();
    for (const t of timers) t.fn();
    expect(ran).toEqual([]);
    const page = read("src/components/friday/status/StatusPage.tsx");
    expect(page).toContain("staggerEffects([");
    expect(page).not.toMatch(/useEffect\(\(\) => \{\s*void refreshCaps\(\);/);
  });
});
