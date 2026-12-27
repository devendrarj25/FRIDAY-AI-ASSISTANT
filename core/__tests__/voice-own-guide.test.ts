// @vitest-environment jsdom
/**
 * The guided recording of the owner's voice (Settings, Voice, My voice): consent first, one line at a time, the next
 * line follows by itself, a line nobody spoke stays, and when there is enough the voice is built. The microphone and
 * the desktop are stand-ins.
 */
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { click, mount, type Mounted } from "./helpers/dom-mount";

type RecordOptions = {
  onAutoStop: (recording: { wavBytes: Uint8Array; durationMs: number; peakLevel: number }) => void;
  onNobody: () => void;
};
const mic = vi.hoisted(() => ({ open: [] as unknown[], cancelled: 0, refuse: "" }));
vi.mock("../../src/lib/friday/voice-enroll-recorder", () => ({
  startEnrollRecording: vi.fn(async (options: unknown) => {
    if (mic.refuse) return { ok: false, error: mic.refuse };
    mic.open.push(options);
    return { ok: true, recorder: { stop: vi.fn(), cancel: () => (mic.cancelled += 1) } };
  }),
}));
const saved = vi.hoisted(() => ({ lines: [] as string[] }));
vi.mock("../../src/lib/friday/voice-profile", async (original) => ({
  ...(await original<typeof import("../../src/lib/friday/voice-profile")>()),
  saveSample: vi.fn(async (input: { prompt: { id: string } }) => {
    saved.lines.push(input.prompt.id);
    return { ok: true, message: "Saved." };
  }),
}));

import { OwnVoiceGuide } from "../../src/components/friday/settings/voice/OwnVoiceGuide";
import { GUIDE_PROMPTS, promptText } from "../../src/lib/friday/voice-profile";

let view: Mounted | null = null;
const agree = vi.fn(async () => true);
const build = vi.fn(async () => {});

const show = async (over: { consented?: boolean; recorded?: string[]; built?: boolean } = {}) => {
  view = await mount(
    createElement(OwnVoiceGuide, {
      desktop: true,
      consented: over.consented ?? true,
      busy: false,
      recorded: new Set(over.recorded ?? []),
      built: over.built ?? false,
      wakeWord: "Friday",
      deviceId: null,
      onAgree: agree,
      onBuild: build,
      onSaved: () => {},
    }),
  );
  return view.container;
};
const text = (root: Element) => root.textContent ?? "";
const button = (root: Element, name: RegExp) =>
  [...root.querySelectorAll("button")].find((b) => name.test(text(b))) ?? null;
const last = () => mic.open.at(-1) as RecordOptions;
const spoken = { wavBytes: new Uint8Array(10), durationMs: 2000, peakLevel: 0.4 };
const step = async (ms = 2000) => {
  const { act } = await import("react");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

beforeEach(() => {
  vi.useFakeTimers();
  mic.open = [];
  mic.cancelled = 0;
  mic.refuse = "";
  saved.lines = [];
  agree.mockClear();
  build.mockClear();
});
afterEach(async () => {
  await view?.unmount();
  view = null;
  vi.useRealTimers();
});

describe("the guided recording", () => {
  it("asks for the agreement first and opens no microphone without it", async () => {
    const root = await show({ consented: false });
    agree.mockResolvedValueOnce(false);
    await click(button(root, /I agree/));
    await step();
    expect(agree).toHaveBeenCalledTimes(1);
    expect(mic.open).toHaveLength(0);
  });

  it("walks through every line by itself and builds the voice at the end", async () => {
    const root = await show();
    await click(button(root, /Set up my voice/));
    for (const [index, prompt] of GUIDE_PROMPTS.entries()) {
      expect(text(root)).toContain(`${index + 1} of ${GUIDE_PROMPTS.length}`);
      expect(text(root)).toContain(promptText(prompt, "Friday"));
      await step();
      expect(mic.open).toHaveLength(index + 1);
      last().onAutoStop(spoken);
      await step(0);
    }
    expect(saved.lines).toEqual(GUIDE_PROMPTS.map((prompt) => prompt.id));
    expect(build).toHaveBeenCalledTimes(1);
  });

  it("stays on a line nobody spoke, says so, and goes on from there", async () => {
    const root = await show({ recorded: [GUIDE_PROMPTS[0]!.id] });
    await click(button(root, /Go on recording/));
    await step();
    last().onNobody();
    await step(0);
    expect(text(root)).toContain("I did not hear you");
    expect(saved.lines).toEqual([]);
    expect(text(root)).toContain(promptText(GUIDE_PROMPTS[1]!, "Friday"));
  });

  it("Stop lets go of the microphone, and a closed one says why", async () => {
    const root = await show();
    await click(button(root, /Set up my voice/));
    await step();
    await click(button(root, /Stop recording/));
    expect(mic.cancelled).toBe(1);
    mic.refuse = "Unmute or Resume first; the microphone is closed on purpose.";
    await click(button(root, /Set up my voice/));
    await step();
    expect(text(root)).toContain("Unmute or Resume first");
    expect(button(root, /Set up my voice/)).not.toBeNull();
  });

  it("is gone once the voice is built and every line has a recording", async () => {
    const root = await show({ built: true, recorded: GUIDE_PROMPTS.map((prompt) => prompt.id) });
    expect(text(root)).toBe("");
  });
});
