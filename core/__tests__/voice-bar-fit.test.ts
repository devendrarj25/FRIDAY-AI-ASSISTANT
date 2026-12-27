// @vitest-environment jsdom
/**
 * The one row of the voice bar never reaches out of the window: the controls that always stay on it lose their labels
 * where they would not fit with them, whatever the size of the voice window and whatever she is doing, and the
 * microphone chip gives way before a button does.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { BarItem, BarRowBox, NoticeRow } from "../../src/components/friday/VoiceControlBar";
import { mount, type Mounted } from "./helpers/dom-mount";

let room = 1200;
let observers: { run: () => void; targets: Element[] }[] = [];
let mounted: Mounted;
/** [with its label, as an icon] */
const WIDTHS: Record<string, [number, number]> = {
  mic: [90, 90],
  phase: [80, 80],
  pause: [120, 34],
  mute: [110, 34],
  dial: [210, 210],
  size: [230, 230],
  replay: [80, 34],
  stop: [120, 34],
};
const RANK: Record<string, number> = { replay: 3 };

const bar = () => mounted.container.querySelector<HTMLElement>(".voice-bar")!;
const shown = () =>
  [...bar().querySelectorAll<HTMLElement>("[data-bar-item]")].map((e) => e.dataset["barItem"]!);
/** What stands on the row, with the gaps, the More button and the microphone chip at its full width. */
const used = () => {
  const icons = bar().hasAttribute("data-icons") ? 1 : 0;
  return shown().reduce((sum, id) => sum + WIDTHS[id]![icons] + 6, 34);
};
const render = (ids: string[]) =>
  mount(
    createElement(
      BarRowBox,
      { keep: "stop", children: null },
      ids.map((id) =>
        createElement(
          BarItem,
          {
            key: id,
            id,
            rank: RANK[id] ?? 0,
            ...(id === "mic" ? { wish: 5 } : {}),
            children: null,
          },
          createElement("button", null, id),
        ),
      ),
    ),
  );
const resize = (w: number) =>
  act(async () => {
    room = w;
    for (const o of observers) if (o.targets.length) o.run();
  });

beforeEach(() => {
  room = 1200;
  observers = [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      entry = { run: () => undefined as void, targets: [] as Element[] };
      constructor(cb: ResizeObserverCallback) {
        this.entry.run = () => cb([], this as unknown as ResizeObserver);
        observers.push(this.entry);
      }
      observe(el: Element) {
        this.entry.targets.push(el);
      }
      unobserve() {}
      disconnect() {
        this.entry.targets = [];
      }
    },
  );
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(() => room);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    const pair = WIDTHS[this.dataset["barItem"] ?? ""];
    return pair ? pair[this.closest("[data-icons]") ? 1 : 0] : 0;
  });
});
afterEach(async () => {
  await mounted.unmount();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const ALWAYS = ["mic", "phase", "pause", "mute", "dial", "size"];

it("keeps its labels while the fixed controls fit with them", async () => {
  mounted = await render([...ALWAYS, "replay"]);
  expect(bar().hasAttribute("data-icons")).toBe(false);
  expect(used()).toBeLessThanOrEqual(room);
});

it("shows icons on a wide bar whose fixed controls would not fit with their labels, and nothing leaves the row", async () => {
  mounted = await render([...ALWAYS, "replay"]);
  // Above 60rem, but too narrow for the six with labels and the place that is kept for Stop.
  await resize(970);
  expect(bar().hasAttribute("data-icons")).toBe(true);
  expect(shown()).toEqual(expect.arrayContaining(ALWAYS));
  expect(used()).toBeLessThanOrEqual(room);
  await resize(1200);
  expect(bar().hasAttribute("data-icons")).toBe(false);
  expect(used()).toBeLessThanOrEqual(room);
});

it("asks again when Stop comes, without flipping: its place was counted before", async () => {
  mounted = await render(ALWAYS);
  await resize(1016);
  const before = bar().hasAttribute("data-icons");
  await mounted.unmount();
  mounted = await render([...ALWAYS, "stop"]);
  await resize(1016);
  expect(bar().hasAttribute("data-icons")).toBe(before);
  expect(used()).toBeLessThanOrEqual(room);
});

it("counts the microphone chip at the width it wants, so its shrinking never hides that the row is full", async () => {
  WIDTHS["mic"] = [10, 10]; // squeezed by the row
  try {
    mounted = await render(ALWAYS);
    await resize(970);
    // 80 px wanted, not the 10 it was left with.
    expect(bar().hasAttribute("data-icons")).toBe(true);
  } finally {
    WIDTHS["mic"] = [90, 90];
  }
});

it("a folded notice row ends with its first line, so nothing of the next one is seen half", async () => {
  // Two notices of 32 px under each other, the first in a panel with 8 px above it.
  const boxes: Record<string, [number, number]> = {
    all: [0, 80],
    panel: [0, 40],
    a: [8, 40],
    b: [46, 78],
  };
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const [top, bottom] = boxes[(this as HTMLElement).dataset["at"] ?? "all"]!;
    return { top, bottom, height: bottom - top } as DOMRect;
  });
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(80);
  mounted = await mount(
    createElement(
      NoticeRow,
      null,
      createElement("div", { "data-at": "panel" }, createElement("p", { "data-at": "a" }, "one")),
      createElement("p", { "data-at": "b" }, "two"),
    ),
  );
  await act(async () => observers.forEach((o) => o.targets.length && o.run()));
  const row = mounted.container.querySelector<HTMLElement>("[data-voice-notices] > div")!;
  expect(row.style.maxHeight).toBe("40px");
  const press = mounted.container.querySelector("button")!;
  expect(press.textContent).toContain("All notices");
  await act(async () => press.click());
  expect(row.style.maxHeight).toBe("");
  expect(press.textContent).toContain("Less");
});
