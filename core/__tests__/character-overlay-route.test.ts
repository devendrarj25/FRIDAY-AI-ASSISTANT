// @vitest-environment jsdom
/**
 * The companion's overlay route draws only the companion: no side bar, no title strip, a transparent body. It opens
 * without the desktop bridge too, and it gives the body back as it was when it closes.
 */
import { createElement, Suspense, type ComponentType } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Route } from "../../src/routes/character";
import { mount, settle } from "./helpers/dom-mount";

const Overlay = Route.options.component as ComponentType;

beforeAll(() => {
  const holder = globalThis as { ResizeObserver?: unknown };
  holder.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  // jsdom draws nothing: the stage has to cope with a PC that gives it no graphics.
  HTMLCanvasElement.prototype.getContext = (() => null) as never;
});
afterEach(() => vi.restoreAllMocks());

describe("the companion's overlay window", () => {
  it("draws the companion alone on a transparent body, and restores the body when it closes", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    document.body.style.background = "red";
    const view = await mount(createElement(Suspense, null, createElement(Overlay)));
    // The route's own chunk loads first.
    await vi.waitFor(
      async () => {
        await settle(1);
        expect(view.container.querySelector("canvas")).not.toBeNull();
      },
      { timeout: 4000 },
    );
    // jsdom writes a transparent background back as "none".
    expect(document.body.style.background).toMatch(/^(transparent|none)$/);
    expect(document.body.classList.contains("friday-overlay-body")).toBe(true);
    expect(view.container.querySelector("nav, main, .friday-page")).toBeNull();
    await view.unmount();
    expect(document.body.style.background).toBe("red");
    expect(document.body.classList.contains("friday-overlay-body")).toBe(false);
    // React's note about a chunk that loaded outside act() is the test's, not the page's.
    const real = errors.mock.calls.map((call) => String(call[0])).filter((m) => !/act\(/.test(m));
    expect(real).toEqual([]);
  });
});
