// @vitest-environment jsdom
/**
 * A running Fix voice can be cancelled from the app: one Cancel beside the busy button calls the existing
 * cancelVoiceRepair bridge once, a missing bridge makes it a no-op, and the busy button and Fix voice keep
 * their text and order. Every desktop call is a fake.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { assistantMode, EMPTY_VOICE_REPAIR } from "../../src/lib/friday/assistant-mode";
import { VoiceDiagnostics } from "../../src/components/friday/VoiceDiagnostics";
import { byLabel, click, mount, type Mounted } from "./helpers/dom-mount";

type Win = { friday?: Record<string, unknown> | undefined };
const w = () => window as unknown as Win;
const CANCEL = "Cancel voice repair";

const state = (repair: Partial<typeof EMPTY_VOICE_REPAIR>) => ({
  ...assistantMode.getSnapshot(),
  repair: { ...EMPTY_VOICE_REPAIR, ...repair },
});

let mounted: Mounted | null = null;
beforeEach(() => {
  w().friday = undefined;
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  w().friday = undefined;
});

const buttonTexts = (root: HTMLElement) =>
  [...root.querySelectorAll("button")].map((b) => (b.textContent ?? "").trim());

describe("Cancel beside the busy Fix voice button", () => {
  it("renders Cancel while a repair runs and one click calls the bridge once", async () => {
    const cancelVoiceRepair = vi.fn().mockResolvedValue({ ok: true, running: false });
    w().friday = { isDesktop: true, cancelVoiceRepair };
    mounted = await mount(
      createElement(VoiceDiagnostics, {
        voice: state({ running: true, step: "the speech model" }),
      }),
    );
    const cancel = byLabel(mounted.container, CANCEL);
    expect(cancel).not.toBeNull();
    await click(cancel);
    expect(cancelVoiceRepair).toHaveBeenCalledTimes(1);
  });

  it("is a no-op when the bridge has no cancelVoiceRepair", async () => {
    w().friday = { isDesktop: true };
    mounted = await mount(
      createElement(VoiceDiagnostics, { voice: state({ running: true, step: "voice" }) }),
    );
    await expect(click(byLabel(mounted.container, CANCEL))).resolves.toBeUndefined();
  });

  it("keeps the busy button, then Cancel; shows no Cancel when no repair runs", async () => {
    mounted = await mount(
      createElement(VoiceDiagnostics, {
        voice: state({ running: true, step: "the speech model" }),
      }),
    );
    const texts = buttonTexts(mounted.container);
    const busy = texts.indexOf("Fixing the speech model");
    expect(busy).toBeGreaterThan(-1);
    expect(texts[busy + 1]).toBe("Cancel");
    await mounted.unmount();
    mounted = await mount(
      createElement(VoiceDiagnostics, { voice: state({ running: false, fixable: true }) }),
    );
    expect(byLabel(mounted.container, CANCEL)).toBeNull();
    expect(buttonTexts(mounted.container)).toContain("Fix voice");
  });

  it("source: the Cancel uses the shared Button and the existing bridge, never the mic", () => {
    const src = readFileSync(
      path.resolve(import.meta.dirname, "../../src/components/friday/VoiceDiagnostics.tsx"),
      "utf8",
    ).replace(/\r\n/g, "\n");
    expect(src).toContain('aria-label="Cancel voice repair"');
    expect(src).toMatch(/desktopApi\(\)\s*\?\.cancelVoiceRepair\?\.\(\)/);
    expect(src).toContain("Fixing {voice.repair.step");
    expect(src).toContain("Fix voice");
  });
});
