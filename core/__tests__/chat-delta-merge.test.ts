import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const { createDeltaMerger } = createRequire(import.meta.url)("../../electron/chat-delta-merge.cjs");

function fakeTimers() {
  let fn: (() => void) | null = null;
  return {
    timers: {
      set: (f: () => void) => {
        fn = f;
        return 1;
      },
      clear: () => {
        fn = null;
      },
    },
    fire: () => fn?.(),
    armed: () => fn !== null,
  };
}

describe("words of one reply are joined within a frame", () => {
  it("sends many frames as one message, in order", () => {
    const sent: unknown[] = [];
    const t = fakeTimers();
    const m = createDeltaMerger((d: unknown) => sent.push(d), 16, t.timers);
    for (const w of ["a", "b", "c"]) m.push({ requestId: "r", modelId: "x", text: w });
    expect(sent).toHaveLength(0);
    t.fire();
    expect(sent).toEqual([{ requestId: "r", modelId: "x", text: "abc" }]);
    expect(t.armed()).toBe(false);
  });

  it("flushes the held words before another request or model, and on demand", () => {
    const sent: Array<{ text: string }> = [];
    const t = fakeTimers();
    const m = createDeltaMerger((d: { text: string }) => sent.push(d), 16, t.timers);
    m.push({ requestId: "r", modelId: "x", text: "one" });
    m.push({ requestId: "r", modelId: "y", text: "two" });
    expect(sent.map((d) => d.text)).toEqual(["one"]);
    m.flush();
    expect(sent.map((d) => d.text)).toEqual(["one", "two"]);
    expect(m.pending()).toBe(0);
  });
});
