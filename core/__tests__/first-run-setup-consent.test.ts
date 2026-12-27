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
  bootstrapModels: async () => [
    { id: "ollama:gemma4:e4b", tag: "gemma4:e4b", name: "gemma4:e4b, 6 GB", what: "chat model" },
  ],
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

import { FirstRunSetup, FirstRunSetupButton } from "../../src/components/friday/FirstRunSetup";

const button = (root: HTMLElement, label: string) =>
  [...root.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);

afterEach(() => {
  calls.bootstrap.length = 0;
  calls.skipped = 0;
});

const inDialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!;

describe("the Set FRIDAY up dialog", () => {
  it("names the model and the voice engines, and 'Set FRIDAY up' carries the owner's OK", async () => {
    const onDone = vi.fn();
    const view = await mount(createElement(FirstRunSetup, { open: true, onDone }));
    try {
      await settle();
      const text = inDialog().textContent ?? "";
      expect(text).toContain("her chat model (gemma4:e4b, 6 GB)");
      expect(text).toContain("faster-whisper, edge-tts");
      expect(calls.bootstrap).toHaveLength(0);
      await click(button(inDialog(), "Set FRIDAY up"));
      await settle();
      expect(calls.bootstrap).toHaveLength(1);
      expect(calls.bootstrap[0]).toMatchObject({ consent: true, keys: [] });
      // How it went stays on screen until the owner closes it.
      expect(onDone).not.toHaveBeenCalled();
      await click(button(inDialog(), "Done"));
      expect(onDone).toHaveBeenCalledTimes(1);
    } finally {
      await view.unmount();
    }
  });

  it("'Skip for now' runs no install and claims no OK", async () => {
    const onDone = vi.fn();
    const view = await mount(createElement(FirstRunSetup, { open: true, onDone }));
    try {
      await click(button(inDialog(), "Skip for now"));
      await settle();
      expect(calls.bootstrap).toHaveLength(0);
      expect(calls.skipped).toBe(1);
      expect(onDone).toHaveBeenCalledTimes(1);
    } finally {
      await view.unmount();
    }
  });

  it("opens from its button", async () => {
    const view = await mount(createElement(FirstRunSetupButton));
    try {
      expect(inDialog()).toBeNull();
      await click(button(view.container, "Set FRIDAY up"));
      expect(inDialog().textContent).toContain("Skip for now");
    } finally {
      await view.unmount();
    }
  });
});
