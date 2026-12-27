// @vitest-environment jsdom
/**
 * Route smoke: every destination of the navigation registry (and Settings) mounts in a real (jsdom) DOM in the four
 * states a page can be shown in without a desktop (calls that never answer, calls that answer nothing, calls that fail,
 * no bridge at all), on fake timers, with no console error, a heading, and the controls the page keeps in every state.
 * The controls are pinned by name and must also be in core/fixtures/ui-control-baseline.json, so a rename has to pass
 * ui-control-parity.test.ts too. Test-only: the page is mounted without the window chrome (ShellPresenceContext).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { act, createElement, useEffect } from "react";
import baseline from "../fixtures/ui-control-baseline.json";
import { ShellPresenceContext } from "../../src/components/friday/shell-presence";
import { ALL_NAV_ITEMS, SETTINGS_NAV } from "../../src/lib/friday/navigation";
import {
  BRIDGE_FAILURE,
  clearBridge,
  mount,
  mountInRouter,
  stubBridge,
  visibleNames,
  type BridgeState,
} from "./helpers/dom-mount";

const STATES: BridgeState[] = ["loading", "empty", "error", "offline"];

/**
 * Names each page keeps in all four states. A label here that is renamed or removed fails this test and the parity test.
 * The main window ("/") has no heading: it is the voice console, pinned by its autonomy dial and the stop control.
 */
const KEEPS: Record<string, string[]> = {
  "/": ["Stop everything", "Ask every time", "Balanced", "Full autonomy"],
  "/brain": ["Brain", "Brain core", "Personality", "Knowledge"],
  "/memory": ["Memory"],
  "/library": ["Library", "Upload", "Reveal folder"],
  "/self-management": ["Self-Management", "Last diagnosis", "Diagnose now", "Copy report"],
  "/status": ["FRIDAY Status", "System Overview", "Detailed Status"],
  "/system": ["Hardware", "Hardware Overview", "VRAM"],
  "/skills": ["Skills", "All Skills", "Refresh", "Activity"],
  "/plugins": ["Plugins", "All Plugins", "Check updates", "Refresh", "Activity"],
  "/modules": ["Modules", "Refresh", "Activity"],
  "/agents": ["Agents", "All Agents", "Refresh", "Activity"],
  "/workflows": ["Workflows", "Refresh", "Activity"],
  "/automations": ["Automations", "New automation", "Refresh"],
  "/models": ["Models Manager", "Chat", "Voice", "Local", "Cloud", "Detect models"],
  "/tools": ["Tools & Runtimes", "Tool permissions", "Activity"],
  "/browser": ["FRIDAY Browser", "New tab", "Back"],
  "/connectors": ["Connectors", "Connected", "Refresh", "Activity"],
  "/devices": ["Devices", "Phone by cable", "Bluetooth"],
  "/n8n": ["n8n Automation", "Connection", "Workflows"],
  "/hub": ["Friday Hub", "Bring in a capability", "Folder"],
  "/import": ["Import, Upgrade & Build", "Imports", "New import"],
  "/doctor": ["Setup & Doctor", "Healthy", "Warnings"],
  "/install-manager": ["Install Manager", "Update all", "Catalog"],
  "/tasks": ["Tasks", "Queue", "Pause all", "Resume paused"],
  "/projects": ["Projects & Workspaces", "New project", "Projects"],
  "/workspace": ["Primary folder"],
  "/sandbox": ["Sandbox", "Projects", "Applied upgrades"],
  "/terminal": ["Terminal", "Console", "Shell profile"],
  "/logs": ["Logs", "Files", "Refresh", "Copy", "Pause follow"],
  "/settings": ["Settings", "General", "Appearance"],
};

const ROUTES = [...ALL_NAV_ITEMS.map((item) => item.to), SETTINGS_NAV.to] as string[];
const routeFile = (path: string) => (path === "/" ? "index" : path.slice(1));

// A desktop call that fails must be caught by the page: an unhandled rejection of any kind fails the route. The stub
// answers with a real rejected promise, so a chain with no catch is reported like it is in the app, and the stub's
// failure carries the call that made it, so the failing message names the line.
const unhandled: unknown[] = [];
const onUnhandled = (reason: unknown) => {
  unhandled.push(reason);
};
beforeAll(() => {
  process.on("unhandledRejection", onUnhandled);
});
afterAll(() => {
  process.off("unhandledRejection", onUnhandled);
});
afterEach(() => {
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.restoreAllMocks();
  clearBridge();
});

describe("route smoke: the registry and the pins agree", () => {
  it("pins controls for every registered route and for nothing else", () => {
    expect(new Set(Object.keys(KEEPS))).toEqual(new Set(ROUTES));
    expect(ROUTES.length).toBeGreaterThanOrEqual(29);
    expect(new Set(ROUTES).size).toBe(ROUTES.length);
  });

  it("every pinned name is a control label of the parity baseline", () => {
    const known = new Set(baseline.labels as string[]);
    const missing = Object.entries(KEEPS).flatMap(([path, names]) =>
      names.filter((name) => !known.has(name)).map((name) => `${path}: ${name}`),
    );
    expect(missing).toEqual([]);
  });
});

describe("route smoke: the main window and its lazy Auto mode", () => {
  const source = readFileSync(
    path.resolve(__dirname, "..", "..", "src", "components", "friday", "MainWindow.tsx"),
    "utf8",
  );

  it("starts loading the Auto mode chunk right after the first frame, in either mode", () => {
    expect(source).toMatch(/useEffect\(\(\) => afterFirstPaint\(preloadAutoMode\), \[\]\)/);
    expect(source).toContain('import("@/components/friday/AutoMode")');
    expect(source).not.toMatch(/import \{[^}]*\bAutoMode\b[^}]*\} from/);
  });

  it("keeps the shared waiting view while the chunk is not there", () => {
    // In the place of the caption box; the graphic over it is on screen already.
    expect(source).toMatch(/fallback=\{\s*<DockBox>\s*<RoutePending \/>\s*<\/DockBox>\s*\}/);
  });

  it("drops a failed load silently and builds a fresh lazy component for the retry", () => {
    expect(source).toMatch(
      /\.catch\(\(\) => \{[^}]*autoModeLoad = null;[^}]*AutoMode = lazy\(loadAutoMode\);/s,
    );
  });
});

describe("route smoke: the unhandled-rejection guard bites", () => {
  type Bridge = { friday: { readThing: () => Promise<unknown> } };
  const mountReader = async (handled: boolean) => {
    stubBridge("error");
    const Reader = () => {
      useEffect(() => {
        const read = (window as unknown as Bridge).friday.readThing();
        if (handled) read.catch(() => undefined);
      }, []);
      return null;
    };
    const view = await mount(createElement(Reader));
    await new Promise<void>((next) => setImmediate(next));
    await view.unmount();
    return unhandled.splice(0);
  };

  it("sees a failing call that has no handler", async () => {
    const loose = await mountReader(false);
    expect(loose).toHaveLength(1);
    expect(loose[0]).toBeInstanceOf(Error);
    expect((loose[0] as Error).message).toBe(BRIDGE_FAILURE);
  });

  it("stays quiet when the page catches the failure", async () => {
    expect(await mountReader(true)).toEqual([]);
  });
});

describe("route smoke: every route in four states", () => {
  for (const path of ROUTES) {
    it(`${path} mounts in loading, empty, error and offline with no console error`, async () => {
      const mod = (await import(/* @vite-ignore */ `../../src/routes/${routeFile(path)}.tsx`)) as {
        Route: { options: { component: React.ComponentType & { preload?: () => Promise<void> } } };
      };
      const Page = mod.Route.options.component;
      // The route chunk is lazy: wait for it once, so the states below measure the page, not the loader.
      await Page.preload?.();
      // The main window loads the Auto mode chunk through lazy(): wait for it once as well.
      if (path === "/") await import("../../src/components/friday/AutoMode");
      // Which folder FRIDAY lives in is asked once per window and kept: here none is chosen, so the page is its setup.
      if (path === "/workspace") {
        stubBridge("offline");
        const first = await mountInRouter(
          createElement(ShellPresenceContext.Provider, { value: true }, createElement(Page)),
          path,
        );
        await first.unmount();
      }
      for (const state of STATES) {
        const logged: string[] = [];
        vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
          logged.push(args.map(String).join(" ").slice(0, 300));
        });
        stubBridge(state);
        vi.useFakeTimers({
          toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
        });
        try {
          const view = await mountInRouter(
            createElement(ShellPresenceContext.Provider, { value: true }, createElement(Page)),
            path,
          );
          await act(async () => {
            await vi.advanceTimersByTimeAsync(3000);
          });
          // Let a lazy chunk that is already loaded resolve (real timers' setImmediate is not faked above).
          await act(async () => {
            await new Promise<void>((next) => setImmediate(next));
          });
          const where = `${path} (${state})`;
          expect(logged, `console.error on ${where}`).toEqual([]);
          if (path !== "/") {
            const headings = view.container.querySelectorAll("h1,h2,h3,[role='heading']");
            expect(headings.length, `a heading on ${where}`).toBeGreaterThan(0);
          }
          const names = visibleNames(view.container);
          for (const name of KEEPS[path]!) {
            expect(names.includes(name), `${where} keeps "${name}"`).toBe(true);
          }
          await view.unmount();
        } finally {
          vi.useRealTimers();
          vi.restoreAllMocks();
        }
      }
      // Let a rejection with no handler reach the listener: none is allowed, the stub's own failure included.
      await new Promise<void>((next) => setImmediate(next));
      const loose = unhandled
        .splice(0)
        .map((reason) =>
          reason instanceof Error ? (reason.stack ?? reason.message) : String(reason),
        );
      expect(loose, `${path}: an unhandled rejection`).toEqual([]);
    }, 60_000);
  }
});
