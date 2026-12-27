// @vitest-environment jsdom
/**
 * The size of the graphic while the window's edge is dragged: whatever order the sizes and the timer come in, it ends
 * laid out for the box it stands in. A busy page runs the timer late, so an old size may still be waiting when the
 * newest one is taken.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { NeuralCircuit } from "../../src/components/friday/NeuralCircuit";
import { STAGE_SETTLE_MS } from "../../src/lib/friday/hud-motion";
import { mount, type Mounted } from "./helpers/dom-mount";

const box = { w: 1200, h: 520 };
let observers: { run: () => void; targets: Element[] }[] = [];
let mounted: Mounted;
let now = 0;

const frame = () =>
  mounted.container.querySelector<HTMLElement>("[data-hud-wires]")!.parentElement!;
/** The width the graphic takes on screen. */
const drawn = () => {
  const scale = Number(/scale\(([\d.]+)\)/.exec(frame().style.transform)?.[1] ?? 1);
  return Number.parseFloat(frame().style.width) * scale;
};
const resizeTo = (w: number) =>
  act(async () => {
    box.w = w;
    for (const o of observers) if (o.targets.some((t) => t.matches(".neural-circuit"))) o.run();
  });

beforeEach(async () => {
  now = 1000;
  observers = [];
  box.w = 1200;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.spyOn(performance, "now").mockImplementation(() => now);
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
  vi.spyOn(Element.prototype, "clientWidth", "get").mockImplementation(() => box.w);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockImplementation(() => box.h);
  mounted = await mount(createElement(NeuralCircuit));
});
afterEach(async () => {
  await mounted.unmount();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("an old size that still waits never undoes the newest one", async () => {
  await resizeTo(1100);
  now += 10;
  await resizeTo(900); // waits for the edge to hold still
  now += STAGE_SETTLE_MS + 200; // the page was busy: the timer is due, but has not run yet
  await resizeTo(1500);
  expect(drawn()).toBeCloseTo(1500, -1);
  await act(async () => vi.advanceTimersByTime(STAGE_SETTLE_MS * 2));
  expect(drawn()).toBeCloseTo(1500, -1);
});

it("an edge that comes back to where it was leaves the graphic at its full size", async () => {
  await resizeTo(1100);
  for (const w of [1000, 800, 1000, 1100]) {
    now += 10;
    await resizeTo(w);
    expect(drawn()).toBeCloseTo(w, -1);
  }
  await act(async () => vi.advanceTimersByTime(STAGE_SETTLE_MS * 2));
  expect(drawn()).toBeCloseTo(1100, -1);
});
