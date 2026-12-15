import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const visible = vi.hoisted(() => ({ value: true }));
vi.mock("../../src/lib/friday/visibility-store", () => ({
  isUiVisible: () => visible.value,
  visibilityStore: { subscribe: () => () => undefined },
}));

import {
  scheduleTitleCut,
  TITLE_PASS_LIMIT,
  titleCutLabels,
  titleIfCut,
} from "../../src/lib/friday/truncate-titles";

type Fake = {
  title: string;
  textContent: string;
  readonly scrollWidth: number;
  clientWidth: number;
  closest: (selector: string) => unknown;
};

/** An element that counts how often its width is measured (each read is a layout in the browser). */
function fake(text: string, cut: boolean, named = false) {
  const reads = { n: 0 };
  const el: Fake = {
    title: "",
    textContent: text,
    get scrollWidth() {
      reads.n += 1;
      return cut ? 200 : 50;
    },
    clientWidth: 100,
    closest: () => (named ? {} : null),
  };
  return { el, reads };
}

const rootOf = (elements: Fake[]) =>
  ({ querySelectorAll: () => elements }) as unknown as ParentNode;

describe("a cut label gets its full text as a tooltip", () => {
  it("titles a label that is cut, with collapsed whitespace", () => {
    const { el } = fake("  A long\n  name  ", true);
    expect(titleIfCut(el)).toBe(true);
    expect(el.title).toBe("A long name");
  });

  it("leaves a label that fits, or already has a name, alone", () => {
    const fits = fake("short", false);
    expect(titleIfCut(fits.el)).toBe(false);
    const named = fake("named", true, true);
    expect(titleIfCut(named.el)).toBe(false);
    expect(named.el.title).toBe("");
  });

  it("does not measure a label that already has a name", () => {
    const named = fake("named", true, true);
    titleIfCut(named.el);
    expect(named.reads.n).toBe(0);
  });
});

describe("a pass over the page is bounded", () => {
  it("measures at most TITLE_PASS_LIMIT labels and does not measure named ones", () => {
    const named = Array.from({ length: 50 }, (_, i) => fake(`named ${i}`, true, true));
    const open = Array.from({ length: TITLE_PASS_LIMIT + 200 }, (_, i) => fake(`cut ${i}`, true));
    const all = [...named, ...open];
    const titled = titleCutLabels(rootOf(all.map((entry) => entry.el)));
    expect(titled).toBe(TITLE_PASS_LIMIT);
    expect(all.reduce((sum, entry) => sum + entry.reads.n, 0)).toBe(TITLE_PASS_LIMIT);
    expect(open[TITLE_PASS_LIMIT]?.el.title).toBe("");
  });

  it("goes on where it stopped, because what was titled is not measured again", () => {
    const items = Array.from({ length: 2 * TITLE_PASS_LIMIT }, (_, i) => fake(`cut ${i}`, true));
    const root = rootOf(items.map((entry) => entry.el));
    // A titled element has a tooltip, so closest("[title]") finds it on the next pass.
    for (const { el } of items) {
      el.closest = () => (el.title ? {} : null);
    }
    expect(titleCutLabels(root)).toBe(TITLE_PASS_LIMIT);
    expect(titleCutLabels(root)).toBe(TITLE_PASS_LIMIT);
    expect(titleCutLabels(root)).toBe(0);
    expect(items.every((entry) => entry.el.title !== "")).toBe(true);
  });
});

describe("the pass for a new page runs late and idle", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    visible.value = true;
  });
  afterEach(() => {
    vi.useRealTimers();
    delete (globalThis as { requestIdleCallback?: unknown }).requestIdleCallback;
    delete (globalThis as { cancelIdleCallback?: unknown }).cancelIdleCallback;
  });

  it("waits for the delay, then an idle slot", () => {
    const idle: Array<() => void> = [];
    (globalThis as { requestIdleCallback?: unknown }).requestIdleCallback = (cb: () => void) =>
      idle.push(cb);
    const run = vi.fn();
    scheduleTitleCut(600, run);
    vi.advanceTimersByTime(599);
    expect(idle).toHaveLength(0);
    vi.advanceTimersByTime(1);
    expect(idle).toHaveLength(1);
    expect(run).not.toHaveBeenCalled();
    idle[0]?.();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("does nothing while the window is hidden", () => {
    const run = vi.fn();
    visible.value = false;
    scheduleTitleCut(10, run);
    vi.advanceTimersByTime(20);
    expect(run).not.toHaveBeenCalled();
  });

  it("cancels both the timer and the idle request when the page changes again", () => {
    const cancelled: number[] = [];
    (globalThis as { requestIdleCallback?: unknown }).requestIdleCallback = () => 7;
    (globalThis as { cancelIdleCallback?: unknown }).cancelIdleCallback = (h: number) =>
      void cancelled.push(h);
    const run = vi.fn();
    const stopEarly = scheduleTitleCut(600, run);
    stopEarly();
    vi.advanceTimersByTime(1000);
    expect(run).not.toHaveBeenCalled();
    const stopLate = scheduleTitleCut(10, run);
    vi.advanceTimersByTime(10);
    stopLate();
    expect(cancelled).toEqual([7]);
  });
});
