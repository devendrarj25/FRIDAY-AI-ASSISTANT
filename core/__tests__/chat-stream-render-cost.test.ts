// @vitest-environment jsdom
/**
 * A streaming reply draws the one line that shows its words. The Brain has a text channel for them; the rows above, the
 * header, the composer, the toolbar and the menus hear nothing of a token.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, type ComponentType } from "react";
import { mountInRouter, type Mounted } from "./helpers/dom-mount";

const counts = vi.hoisted(() => ({ Copy: 0, Search: 0, Send: 0, Boxes: 0, Slash: 0 }));
vi.mock("lucide-react", async (importOriginal) => {
  const real = await importOriginal<typeof import("lucide-react")>();
  const react = await import("react");
  const out: Record<string, unknown> = { ...real };
  for (const name of Object.keys(counts) as (keyof typeof counts)[]) {
    const Real = real[name] as unknown as ComponentType<Record<string, unknown>>;
    out[name] = react.forwardRef((props: Record<string, unknown>, ref) => {
      counts[name] += 1;
      return react.createElement(Real, { ...props, ref });
    });
  }
  return out;
});

import { ChatDock } from "../../src/components/friday/ChatDock";
import { brain, type Message } from "../../src/lib/friday/brain-engine";
import { chatLevel } from "../../src/lib/friday/chat-level";

type Store = {
  state: { messages: Message[]; runs: unknown[]; activeRunId: string | null };
  emit: (persist?: boolean) => void;
  emitDelta: (structural?: boolean) => void;
};
const store = brain as unknown as Store;
let mounted: Mounted;
let saved: Store["state"];

const run = {
  id: "run-1",
  prompt: "long answer",
  intent: "chat",
  intentLabel: "Chat",
  stages: [],
  agents: [],
  recalled: [],
  state: "running",
  answer: "",
  startedAt: 1,
  ms: 0,
};
const row = (i: number): Message => ({
  id: `m${i}`,
  role: i % 2 ? "friday" : "user",
  text: `line ${i}`,
  at: i,
  ...(i % 2 ? { runId: `r${i}` } : {}),
});
/** What the desktop's delta handler does with a token: the newest message gets its words, and the channel is told. */
const words = (text: string) => {
  store.state.messages = [
    ...store.state.messages.slice(0, -1),
    { ...store.state.messages.at(-1)!, text },
  ];
  store.emitDelta();
};
const frame = () => new Promise((done) => requestAnimationFrame(() => done(undefined)));

beforeEach(async () => {
  saved = { ...store.state };
  chatLevel.set(2);
  store.state.messages = [
    ...Array.from({ length: 200 }, (_, i) => row(i)),
    { id: "u-last", role: "user", text: "Tell me", at: 201, runId: "run-1" },
    { id: "live", role: "friday", text: "It", at: 202, runId: "run-1" },
  ];
  store.state.runs = [run];
  store.state.activeRunId = "run-1";
  store.emit(false);
  mounted = await mountInRouter(createElement(ChatDock));
  await act(async () => {
    await new Promise((done) => setTimeout(done, 60));
  });
});
afterEach(async () => {
  await mounted.unmount();
  Object.assign(store.state, saved);
  store.emit(false);
  chatLevel.set(1);
});

describe("50 ticks of a streaming reply in a chat of 200 messages", () => {
  it("draw the reply's own words and nothing else", async () => {
    // Between two whole publishes of the state.
    await act(async () => store.emit(false));
    const before = { ...counts };
    expect(before.Copy).toBeGreaterThan(200);
    let clock = Date.now();
    const now = vi.spyOn(Date, "now").mockImplementation(() => clock);
    try {
      let text = "It";
      for (let tick = 0; tick < 50; tick += 1) {
        text += ` word${tick}`;
        // Far enough for the 40 ms burst rule, and never as far as the slow whole publish.
        clock += tick % 10 === 9 ? 0 : 41;
        await act(async () => {
          words(text);
          await frame();
        });
      }
      clock += 41;
      await act(async () => {
        words(text);
        await frame();
        await frame();
      });
      expect(mounted.container.textContent).toContain("word49");
    } finally {
      now.mockRestore();
    }
    // The slow publish (twice a second) may draw the live row's own Copy button again, no other part.
    expect(counts.Copy - before.Copy).toBeLessThanOrEqual(8);
    expect({ ...counts, Copy: 0 }).toEqual({ ...before, Copy: 0 });
  });

  it("keep what is already written: an earlier paragraph is the same element afterwards", async () => {
    await act(async () => {
      store.state.messages = [
        ...store.state.messages.slice(0, -1),
        { ...store.state.messages.at(-1)!, text: "First part.\n\nSecond" },
      ];
      store.emitDelta(true);
      await frame();
    });
    const first = [...mounted.container.querySelectorAll(".chat-answer p")].find(
      (p) => p.textContent === "First part.",
    );
    expect(first).toBeDefined();
    await act(async () => {
      words("First part.\n\nSecond part grows.\n\n- and a list");
      store.emitDelta(true);
      await frame();
    });
    expect(mounted.container.contains(first!)).toBe(true);
    expect(mounted.container.textContent).toContain("Second part grows.");
    expect(mounted.container.querySelector(".chat-answer li")?.textContent).toContain("and a list");
  });
});

describe("the two channels of the Brain", () => {
  it("tells the state listeners of structure at once, of words at most twice a second, and never loses the last word", () => {
    vi.useFakeTimers();
    try {
      let states = 0;
      let texts = 0;
      const offState = brain.subscribe(() => (states += 1));
      const offText = brain.subscribeText(() => (texts += 1));
      store.emit(false);
      states = 0;
      texts = 0;
      for (let ms = 0; ms < 1000; ms += 10) {
        words(`It ${ms}`);
        vi.advanceTimersByTime(10);
      }
      expect(states).toBeLessThanOrEqual(2);
      expect(texts).toBeGreaterThan(15);
      expect(texts).toBeLessThanOrEqual(26);
      // A reader that asks in between has the exact words.
      expect(brain.getText()?.text).toBe("It 990");
      expect(brain.getSnapshot().messages.at(-1)?.text).toBe("It 990");
      expect(brain.getText()).toBe(brain.getText());
      states = 0;
      store.emitDelta(true);
      expect(states).toBe(1);
      offState();
      offText();
    } finally {
      vi.useRealTimers();
    }
  });
});
