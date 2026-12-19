// @vitest-environment jsdom
/**
 * The setup screen names what it installs (the offline chat model and the voice engines) before "Set FRIDAY up". That
 * click is the owner's OK for those installs: the bootstrap runs with `consent: true`, so Balanced does not stop each
 * voice install at "Needs OK" again. "Skip for now" installs nothing and claims no OK.
 */
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { click, mount, settle } from "./helpers/dom-mount";

const calls = vi.hoisted(() => ({
  bootstrap: [] as Array<Record<string, unknown>>,
  skipped: 0,
}));

vi.mock("../../src/lib/friday/first-run", () => ({
  BOOTSTRAP_MODEL_ID: "llama3.2-3b",
  BOOTSTRAP_VOICE_PACKAGES: ["faster-whisper", "edge-tts"],
  FREE_TIER_PROVIDERS: [],
  runFirstRunBootstrap: async (options: Record<string, unknown>) => {
    calls.bootstrap.push(options);
    return { completed: true, steps: [] };
  },
  skipFirstRun: async () => {
    calls.skipped += 1;
  },
}));
vi.mock("../../src/components/friday/FridayOrb", () => ({ FridayOrb: () => null }));
vi.mock("../../src/components/friday/TitleStrip", () => ({ TitleStrip: () => null }));

import { FirstRunSetup } from "../../src/components/friday/FirstRunSetup";

const button = (root: HTMLElement, label: string) =>
  [...root.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);

afterEach(() => {
  calls.bootstrap.length = 0;
  calls.skipped = 0;
});

describe("first-run setup screen", () => {
  it("names the model and the voice engines, and 'Set FRIDAY up' carries the owner's OK", async () => {
    const onDone = vi.fn();
    const view = await mount(createElement(FirstRunSetup, { onDone }));
    try {
      const text = view.container.textContent ?? "";
      expect(text).toContain("llama3.2-3b");
      expect(text).toContain("faster-whisper, edge-tts");
      await click(button(view.container, "Set FRIDAY up"));
      await settle();
      expect(calls.bootstrap).toHaveLength(1);
      expect(calls.bootstrap[0]).toMatchObject({ consent: true, keys: [] });
      expect(onDone).toHaveBeenCalledTimes(1);
    } finally {
      await view.unmount();
    }
  });

  it("'Skip for now' runs no install and claims no OK", async () => {
    const onDone = vi.fn();
    const view = await mount(createElement(FirstRunSetup, { onDone }));
    try {
      await click(button(view.container, "Skip for now"));
      await settle();
      expect(calls.bootstrap).toHaveLength(0);
      expect(calls.skipped).toBe(1);
      expect(onDone).toHaveBeenCalledTimes(1);
    } finally {
      await view.unmount();
    }
  });
});
