// @vitest-environment jsdom
/**
 * Main window behaviour in a real (jsdom) DOM, not source reading: the notification list's focus and "Show on main
 * screen", the strip's Close, the invisible hit areas, the mode switch before its engine loads, the Restart and
 * Shutdown confirm and the landing page. Every desktop call is a fake; nothing opens a window.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { act, createElement } from "react";
import { byLabel, click, mount, mountInRouter, settle } from "./helpers/dom-mount";

// The toggle stays in flight until the test releases it, so the "one click at a time" check never races a clock
// (a slow runner can take longer than any fixed delay between two clicks).
let releaseToggle: () => void = () => undefined;
const toggle = vi.fn(
  () =>
    new Promise<void>((resolve) => {
      releaseToggle = resolve;
    }),
);
vi.mock("@/lib/friday/assistant-mode", () => ({ assistantMode: { toggle: () => toggle() } }));
// The lazy engine switch never arrives in these tests, so the strip stays on the switch it draws before the load.
vi.mock("@/components/friday/TitleModeSwitch", () => new Promise(() => undefined));
vi.mock("@/lib/friday/notification-wiring", () => ({ wireNotifications: () => undefined }));

// Lets queued microtasks and I/O callbacks run, counted in event-loop turns and never in milliseconds, so a slow
// runner can not make a "nothing else happened" check pass early or fail late.
const drain = (turns = 25) =>
  act(async () => {
    for (let i = 0; i < turns; i += 1) await new Promise<void>((next) => setImmediate(next));
  });

type Win = { friday?: Record<string, unknown> | undefined };
const w = () => window as unknown as Win;

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  toggle.mockClear();
  releaseToggle = () => undefined;
  w().friday = undefined;
});
afterEach(() => {
  document.body.innerHTML = "";
});

describe("title strip", () => {
  it("Close calls the window's own close handler once, and Minimize its own", async () => {
    const closeWindow = vi.fn();
    const minimizeWindow = vi.fn();
    w().friday = { closeWindow, minimizeWindow };
    const { TitleStrip } = await import("@/components/friday/TitleStrip");
    const view = await mountInRouter(createElement(TitleStrip));
    await click(byLabel(view.container, "Close FRIDAY"));
    expect(closeWindow).toHaveBeenCalledTimes(1);
    await click(byLabel(view.container, "Minimize FRIDAY"));
    expect(minimizeWindow).toHaveBeenCalledTimes(1);
    expect(closeWindow).toHaveBeenCalledTimes(1);
    await view.unmount();
  });

  it("draws the saved mode before the engine loads and lets only one click through", async () => {
    localStorage.setItem("friday.assistant.mode", JSON.stringify("manual"));
    const { TitleStrip } = await import("@/components/friday/TitleStrip");
    const view = await mountInRouter(createElement(TitleStrip));
    const sw = view.container.querySelector<HTMLElement>('[role="switch"]');
    expect(sw?.getAttribute("aria-busy")).toBe("true");
    expect(sw?.getAttribute("aria-checked")).toBe("false");
    await click(sw);
    await vi.waitFor(() => expect(toggle).toHaveBeenCalledTimes(1));
    await click(sw);
    await click(sw);
    await drain();
    expect(toggle).toHaveBeenCalledTimes(1);
    // The one in flight is done: the next click is let through again. Clicking inside the retry is safe: once a click
    // is let through the next ones are ignored again (the toggle stays in flight), so the count can only reach 2.
    await act(async () => {
      releaseToggle();
    });
    await vi.waitFor(async () => {
      await click(sw);
      expect(toggle).toHaveBeenCalledTimes(2);
    });
    await drain();
    expect(toggle).toHaveBeenCalledTimes(2);
    await act(async () => {
      releaseToggle();
    });
    await drain();
    await view.unmount();
  });
});

describe("invisible window hit areas", () => {
  it("draw nothing, carry the drag band and send Close and Minimize to the window handlers", async () => {
    const closeWindow = vi.fn();
    const minimizeWindow = vi.fn();
    w().friday = { closeWindow, minimizeWindow };
    const { WindowHitAreas } = await import("@/components/friday/WindowHitAreas");
    const view = await mount(createElement(WindowHitAreas));
    const band = view.container.querySelector<HTMLElement>("[data-window-hit-areas]")!;
    expect(band.textContent).toBe("");
    for (const node of [band, ...Array.from(band.querySelectorAll("button"))]) {
      expect(node.className).not.toMatch(/\b(bg-(?!transparent)|border|text-|ring|shadow)/);
    }
    for (const hit of band.querySelectorAll("button")) {
      expect(hit.tabIndex).toBe(-1);
    }
    await click(byLabel(band, "Close FRIDAY"));
    await click(byLabel(band, "Minimize FRIDAY"));
    expect(closeWindow).toHaveBeenCalledTimes(1);
    expect(minimizeWindow).toHaveBeenCalledTimes(1);
    // jsdom drops the Chromium-only app-region property, so the drag band and the no-drag hit areas are pinned in source.
    const source = readFileSync("src/components/friday/WindowHitAreas.tsx", "utf8");
    expect(source).toContain('WebkitAppRegion: "drag"');
    expect(source).toContain('WebkitAppRegion: "no-drag"');
    await view.unmount();
  });
});

describe("notification list", () => {
  it("moves focus to its heading when it opens, shows ages from the shared clock and goes home with Show on main screen", async () => {
    const { notifications } = await import("@/lib/friday/notifications");
    const { stage } = await import("@/lib/friday/stage");
    notifications.release();
    notifications.setEnabled(true);
    notifications.push({
      id: "t-1",
      level: "warn",
      title: "Disk is nearly full",
      detail: "C: has 2 GB left",
      source: "doctor",
      route: "/doctor",
    });
    const { NotificationCenter } = await import("@/components/friday/NotificationCenter");
    const view = await mountInRouter(createElement(NotificationCenter), "/doctor");
    expect(view.path()).toBe("/doctor");
    const bell = view.container.querySelector<HTMLElement>('[aria-haspopup="dialog"]')!;
    await click(bell);
    await settle();
    const heading = document.getElementById("friday-notifications-heading");
    expect(heading).not.toBeNull();
    expect(document.activeElement).toBe(heading);
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.getAttribute("aria-labelledby")).toBe("friday-notifications-heading");
    expect(dialog.textContent).toContain("Disk is nearly full");
    expect(dialog.textContent).toMatch(/\d+s ago/);
    const show = dialog.querySelector<HTMLElement>('[aria-label="Show on main screen"]');
    await click(show);
    await settle();
    expect(view.path()).toBe("/");
    expect(stage.active()?.title).toBe("Disk is nearly full");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await view.unmount();
  });

  it("Escape closes the list and hands focus back to the bell", async () => {
    const { NotificationCenter } = await import("@/components/friday/NotificationCenter");
    const view = await mountInRouter(createElement(NotificationCenter));
    const bell = view.container.querySelector<HTMLElement>('[aria-haspopup="dialog"]')!;
    await click(bell);
    await settle();
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(bell);
    await view.unmount();
  });
});

describe("Restart and Shutdown confirm", () => {
  async function shell() {
    const { useLifeDialog } = await import("@/components/friday/use-life-dialog");
    let latest!: ReturnType<typeof useLifeDialog>;
    const Probe = () => {
      latest = useLifeDialog();
      return null;
    };
    const view = await mount(createElement(Probe));
    return { get: () => latest, view };
  }

  it("asks once, then a refused call puts the buttons back and keeps the dialog", async () => {
    let release!: () => void;
    const lifecyclePreview = vi.fn(
      () => new Promise<Record<string, unknown>>((r) => (release = () => r({}))),
    );
    const restartApp = vi.fn(async () => ({ ok: false, error: "A task is still saving." }));
    w().friday = { lifecyclePreview, restartApp };
    const { get, view } = await shell();
    await act(async () => {
      void get().askLife("restart");
      void get().askLife("restart");
    });
    expect(lifecyclePreview).toHaveBeenCalledTimes(1);
    expect(get().lifeAsking).toBe(true);
    await act(async () => release());
    expect(get().lifeAsking).toBe(false);
    expect(get().lifeMode).toBe("restart");
    await act(async () => {
      await get().confirmLife();
    });
    expect(restartApp).toHaveBeenCalledTimes(1);
    expect(get().lifeBusy).toBe(false);
    expect(get().lifeMode).toBe("restart");
    await act(async () => get().cancelLife());
    expect(get().lifeMode).toBeNull();
    await view.unmount();
  });

  it("a call that throws also resets the busy state, and a call that works stays busy", async () => {
    const shutdownApp = vi
      .fn()
      .mockRejectedValueOnce(new Error("down"))
      .mockResolvedValue({ ok: true });
    w().friday = { lifecyclePreview: async () => ({}), shutdownApp };
    const { get, view } = await shell();
    await act(async () => get().askLife("shutdown"));
    await act(async () => {
      await get().confirmLife();
    });
    expect(get().lifeBusy).toBe(false);
    await act(async () => {
      await get().confirmLife();
    });
    expect(get().lifeBusy).toBe(true);
    // While the app is closing, Cancel does nothing.
    await act(async () => get().cancelLife());
    expect(get().lifeMode).toBe("shutdown");
    await view.unmount();
  });

  it("without the desktop app it says so and never turns busy", async () => {
    const { get, view } = await shell();
    await act(async () => get().askLife("restart"));
    await act(async () => {
      await get().confirmLife();
    });
    expect(get().lifeBusy).toBe(false);
    await view.unmount();
  });
});

describe("landing page", () => {
  const base = (
    over: Partial<Parameters<typeof import("@/lib/friday/landing-once").applyLandingOnce>[0]> = {},
  ) => {
    const go = vi.fn();
    let path = "/";
    return {
      go,
      setPath: (p: string) => (path = p),
      deps: {
        hydrate: async () => ({ fields: { landingPage: "/doctor" } }),
        storage: sessionStorage,
        currentPath: () => path,
        go,
        ...over,
      },
    };
  };

  it("is applied after the preferences arrive, once", async () => {
    const { applyLandingOnce } = await import("@/lib/friday/landing-once");
    let arrive!: (v: { fields: Record<string, string> }) => void;
    const t = base({ hydrate: () => new Promise((r) => (arrive = r)) });
    const run = applyLandingOnce(t.deps);
    expect(t.go).not.toHaveBeenCalled();
    arrive({ fields: { landingPage: "/doctor" } });
    await run;
    expect(t.go).toHaveBeenCalledWith("/doctor");
    await applyLandingOnce(t.deps);
    expect(t.go).toHaveBeenCalledTimes(1);
  });

  it("does not move an owner who left the home page while the preferences loaded, or after cleanup", async () => {
    const { applyLandingOnce } = await import("@/lib/friday/landing-once");
    const away = base();
    const run = applyLandingOnce(away.deps);
    away.setPath("/memory");
    await run;
    expect(away.go).not.toHaveBeenCalled();
    sessionStorage.clear();
    const gone = base({ alive: () => false });
    await applyLandingOnce(gone.deps);
    expect(gone.go).not.toHaveBeenCalled();
    expect(sessionStorage.getItem("friday.landing.applied")).toBeNull();
  });

  it("the preferences store hands a second caller the saved values, not the defaults", async () => {
    const { preferences } = await import("@/lib/friday/preferences");
    let deliver!: (v: unknown) => void;
    w().friday = {
      getPreferences: () => new Promise((r) => (deliver = r)),
    };
    const first = preferences.hydrate();
    const second = preferences.hydrate();
    deliver({ fields: { landingPage: "/doctor" } });
    expect((await second).fields["landingPage"]).toBe("/doctor");
    expect(await first).toBe(await second);
  });
});
