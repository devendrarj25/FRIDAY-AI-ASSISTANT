/**
 * The window's visibility: one answer for minimise, hide, cover, sleep and lock, and UI-only work that follows it.
 * The window runs without background throttling, so `document.hidden` alone never says the window left the screen.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  frameClockJobCount,
  onVisibleFrame,
  pumpFrameClock,
  resetFrameClock,
} from "../../src/lib/friday/frame-clock";
import {
  isUiVisible,
  onUiVisibility,
  resetVisibilityStore,
  visibilityStore,
  visibleInterval,
  whenUiVisible,
} from "../../src/lib/friday/visibility-store";

type Listener = (event?: unknown) => void;

function fakeDom(initialHidden = false) {
  const docListeners = new Map<string, Set<Listener>>();
  const doc = {
    hidden: initialHidden,
    visibilityState: initialHidden ? "hidden" : "visible",
    head: { appendChild: vi.fn() },
    documentElement: { dataset: {} as Record<string, string> },
    createElement: () => ({ setAttribute: vi.fn(), textContent: "", remove: vi.fn() }),
    addEventListener: (name: string, fn: Listener) => {
      if (!docListeners.has(name)) docListeners.set(name, new Set());
      docListeners.get(name)!.add(fn);
    },
    removeEventListener: (name: string, fn: Listener) => docListeners.get(name)?.delete(fn),
    dispatchEvent: (event: { type: string }) => {
      for (const fn of [...(docListeners.get(event.type) ?? [])]) fn(event);
      return true;
    },
  };
  return { doc, docListeners };
}

let visibilityCb: ((payload: unknown) => void) | null = null;
let initialPayload: unknown = null;
let windowStateCb: ((state: { minimized?: boolean }) => void) | null = null;

function install(opts: { channel?: boolean; windowState?: boolean; hidden?: boolean } = {}) {
  const { doc } = fakeDom(opts.hidden ?? false);
  const friday: Record<string, unknown> = {};
  if (opts.channel) {
    friday["onVisibility"] = (cb: (payload: unknown) => void) => {
      visibilityCb = cb;
      return () => {
        visibilityCb = null;
      };
    };
  }
  if (opts.windowState) {
    friday["onWindowState"] = (cb: (state: { minimized?: boolean }) => void) => {
      windowStateCb = cb;
      return () => {
        windowStateCb = null;
      };
    };
    friday["getWindowState"] = () => Promise.resolve({ minimized: false });
  }
  if (opts.channel) {
    friday["getVisibility"] = () => Promise.resolve(initialPayload);
  }
  vi.stubGlobal("document", doc);
  vi.stubGlobal("window", { friday });
  vi.stubGlobal(
    "Event",
    class {
      constructor(public type: string) {}
    },
  );
  return doc;
}

beforeEach(() => {
  visibilityCb = null;
  windowStateCb = null;
  initialPayload = null;
});

afterEach(() => {
  resetVisibilityStore();
  resetFrameClock();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("app:visibility from the main process", () => {
  it("is visible until the main process says otherwise, and follows every reason", () => {
    install({ channel: true });
    expect(isUiVisible()).toBe(true);
    const seen: string[] = [];
    visibilityStore.subscribe(() =>
      seen.push(`${visibilityStore.get().visible}:${visibilityStore.get().reason}`),
    );

    visibilityCb?.({ visible: false, reason: "minimized" });
    expect(isUiVisible()).toBe(false);
    visibilityCb?.({ visible: false, reason: "suspended" });
    visibilityCb?.(true);
    expect(isUiVisible()).toBe(true);
    visibilityCb?.({ visible: false, reason: "no-such-reason" });
    expect(visibilityStore.get().reason).toBe("hidden");
    expect(seen).toEqual(["false:minimized", "false:suspended", "true:visible", "false:hidden"]);
  });

  it("reads the real main-process payload: active, window, suspended and locked", () => {
    install({ channel: true });
    isUiVisible();
    visibilityCb?.({
      state: "minimized",
      window: "minimized",
      suspended: false,
      locked: false,
      active: false,
    });
    expect(visibilityStore.get()).toMatchObject({ visible: false, reason: "minimized" });
    visibilityCb?.({
      state: "suspend",
      window: "visible",
      suspended: true,
      locked: false,
      active: false,
    });
    expect(visibilityStore.get()).toMatchObject({ visible: false, reason: "suspended" });
    visibilityCb?.({
      state: "lock",
      window: "visible",
      suspended: false,
      locked: true,
      active: false,
    });
    expect(visibilityStore.get()).toMatchObject({ visible: false, reason: "locked" });
    visibilityCb?.({
      state: "occluded",
      window: "occluded",
      suspended: false,
      locked: false,
      active: false,
    });
    expect(visibilityStore.get()).toMatchObject({ visible: false, reason: "occluded" });
    visibilityCb?.({
      state: "visible",
      window: "visible",
      suspended: false,
      locked: false,
      active: true,
    });
    expect(visibilityStore.get()).toMatchObject({ visible: true, reason: "visible" });
  });

  it("reads the first state through getVisibility, the name the preload exposes", async () => {
    initialPayload = {
      state: "lock",
      window: "visible",
      suspended: false,
      locked: true,
      active: false,
    };
    install({ channel: true });
    isUiVisible();
    await Promise.resolve();
    await Promise.resolve();
    expect(visibilityStore.get()).toMatchObject({ visible: false, reason: "locked" });
  });

  it("marks the root element so animations pause in CSS", () => {
    const doc = install({ channel: true });
    isUiVisible();
    expect(doc.documentElement.dataset["uiVisible"]).toBe("1");
    visibilityCb?.(false);
    expect(doc.documentElement.dataset["uiVisible"]).toBe("0");
    visibilityCb?.(true);
    expect(doc.documentElement.dataset["uiVisible"]).toBe("1");
  });

  it("falls back to the window-state events of an older shell", () => {
    install({ windowState: true });
    expect(isUiVisible()).toBe(true);
    windowStateCb?.({ minimized: true });
    expect(isUiVisible()).toBe(false);
    windowStateCb?.({ minimized: false });
    expect(isUiVisible()).toBe(true);
  });

  it("falls back to document.hidden in a plain browser", () => {
    const doc = install({ hidden: true });
    expect(isUiVisible()).toBe(false);
    doc.hidden = false;
    doc.dispatchEvent({ type: "visibilitychange" });
    expect(isUiVisible()).toBe(true);
  });

  it("stays hidden while either source says hidden", () => {
    const doc = install({ channel: true });
    isUiVisible();
    visibilityCb?.(false);
    doc.hidden = false;
    doc.dispatchEvent({ type: "visibilitychange" });
    expect(isUiVisible()).toBe(false);
    visibilityCb?.(true);
    expect(isUiVisible()).toBe(true);
  });
});

describe("UI work follows the visibility, services do not", () => {
  it("stops the shared frame clock on minimise and resumes it on restore", () => {
    install({ channel: true });
    isUiVisible();
    const frames: number[] = [];
    const off = onVisibleFrame((t) => frames.push(t));
    expect(frameClockJobCount()).toBe(1);
    expect(pumpFrameClock(1)).toBe(1);
    visibilityCb?.({ visible: false, reason: "minimized" });
    expect(pumpFrameClock(2)).toBe(0);
    visibilityCb?.(true);
    expect(pumpFrameClock(3)).toBe(1);
    expect(frames).toEqual([1, 3]);
    off();
  });

  it("visibleInterval pauses while hidden and runs once at once on restore", () => {
    vi.useFakeTimers();
    install({ channel: true });
    let runs = 0;
    const stop = visibleInterval(() => (runs += 1), 1000);
    vi.advanceTimersByTime(3000);
    expect(runs).toBe(3);
    visibilityCb?.({ visible: false, reason: "occluded" });
    vi.advanceTimersByTime(10_000);
    expect(runs).toBe(3);
    visibilityCb?.(true);
    expect(runs).toBe(4);
    vi.advanceTimersByTime(2000);
    expect(runs).toBe(6);
    stop();
    vi.advanceTimersByTime(5000);
    expect(runs).toBe(6);
  });

  it("visibleInterval does not run once on restore when nothing was missed", () => {
    vi.useFakeTimers();
    install({ channel: true });
    let runs = 0;
    const stop = visibleInterval(() => (runs += 1), 1000);
    visibilityCb?.(true);
    expect(runs).toBe(0);
    stop();
  });

  it("whenUiVisible runs at once when visible and on the first visible moment otherwise", async () => {
    install({ channel: true });
    isUiVisible();
    const early = vi.fn();
    whenUiVisible(early);
    expect(early).toHaveBeenCalledTimes(1);
    visibilityCb?.(false);
    const late = vi.fn();
    const cancel = whenUiVisible(late);
    expect(late).not.toHaveBeenCalled();
    visibilityCb?.(true);
    expect(late).toHaveBeenCalledTimes(1);
    const cancelled = vi.fn();
    visibilityCb?.(false);
    whenUiVisible(cancelled)();
    visibilityCb?.(true);
    expect(cancelled).not.toHaveBeenCalled();
    cancel();
  });

  it("onUiVisibility reports changes only", () => {
    install({ channel: true });
    const seen: boolean[] = [];
    const off = onUiVisibility((visible) => seen.push(visible));
    visibilityCb?.(true);
    visibilityCb?.(false);
    visibilityCb?.({ visible: false, reason: "locked" });
    visibilityCb?.(true);
    expect(seen).toEqual([false, true]);
    off();
  });
});

describe("the bridge names the store reads exist in the preload", () => {
  const readText = (file: string) =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    (require("node:fs") as typeof import("node:fs")).readFileSync(
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      (require("node:path") as typeof import("node:path")).resolve(__dirname, "..", "..", file),
      "utf8",
    );

  it("every optional bridge method typed in visibility-store.ts is a key in electron/preload.cjs", () => {
    const store = readText("src/lib/friday/visibility-store.ts");
    const block = /type Bridge = \{([\s\S]*?)\n\};/.exec(store)?.[1] ?? "";
    const names = [...block.matchAll(/^\s+(\w+)\?:/gm)].map((m) => m[1] as string);
    expect(names.length).toBeGreaterThanOrEqual(4);
    const preload = readText("electron/preload.cjs");
    for (const name of names) {
      expect(preload, name).toMatch(new RegExp(`^\\s+${name}:`, "m"));
    }
    expect(names).toEqual(expect.arrayContaining(["onVisibility", "getVisibility"]));
  });

  it("no renderer module under src/lib/friday reads the drifted names", () => {
    const fs = require("node:fs") as typeof import("node:fs"); // eslint-disable-line @typescript-eslint/no-require-imports
    const path = require("node:path") as typeof import("node:path"); // eslint-disable-line @typescript-eslint/no-require-imports
    const dir = path.resolve(__dirname, "..", "..", "src", "lib", "friday");
    for (const f of fs.readdirSync(dir).filter((n) => n.endsWith(".ts"))) {
      const text = fs.readFileSync(path.join(dir, f), "utf8");
      expect(text, f).not.toMatch(/onAppVisibility|getAppVisibility/);
    }
  });
});

describe("what must not follow the visibility", () => {
  const read = (file: string) =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    (require("node:fs") as typeof import("node:fs")).readFileSync(
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      (require("node:path") as typeof import("node:path")).resolve(__dirname, "..", "..", file),
      "utf8",
    );

  it("keeps the voice, the agents and the kernel link off the visibility store", () => {
    for (const file of [
      "src/lib/friday/assistant-mode.ts",
      "src/lib/friday/voice-stt.ts",
      "src/lib/friday/voice-audio.ts",
      "src/lib/friday/brain-engine.ts",
      "src/lib/friday/self/background-tasks.ts",
      "src/lib/friday/self/autonomous-core.ts",
    ]) {
      expect(read(file), file).not.toContain("visibility-store");
    }
  });

  it("puts the UI-only tickers on the store", () => {
    for (const file of [
      "src/components/friday/TurnTrace.tsx",
      "src/components/friday/settings/ReleaseControls.tsx",
      "src/components/friday/settings/VoiceEngineSettings.tsx",
      "src/lib/friday/use-live-metrics.ts",
      "src/lib/friday/network.ts",
      "src/lib/friday/live-poll.ts",
      "src/components/friday/log-view/use-logs.ts",
      "src/lib/friday/persist.ts",
    ]) {
      expect(read(file), file).toContain("visibility-store");
    }
    expect(read("src/renderer/main.tsx")).toContain("isUiVisible()");
  });
});
