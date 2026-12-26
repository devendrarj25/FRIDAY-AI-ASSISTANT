// @vitest-environment jsdom
/**
 * The HUD's glide and its one clock: a change of size starts exactly where each part stood, a glide can be taken over,
 * and every endless loop counts from the same moment. The browser's animations are faked; no window, no date.
 */
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hudLayout } from "../../src/lib/friday/hud-layout";
import {
  STAGE_SETTLE_MS,
  createSettledSize,
  easeStairs,
  fitView,
  glideFrom,
  glideHud,
  lockHudPhase,
  sweepStairs,
  viewOf,
  viewTransform,
} from "../../src/lib/friday/hud-motion";

const wide = hudLayout(1642, 900);
const low = hudLayout(1642, 300);

describe("the glide from one arrangement to the next", () => {
  it("starts each part exactly where it stood on screen, with the size it had", () => {
    const old = fitView(wide, 1200, 700);
    const now = viewOf(low);
    wide.cards.forEach((from, i) => {
      const to = low.cards[i]!;
      const start = glideFrom({ ...from, size: from.w }, old, { ...to, size: to.w }, now);
      const screen = (v: { x: number; scale: number }, p: number) => v.x + v.scale * p;
      expect(screen(now, to.x + start.x)).toBeCloseTo(screen(old, from.x), 6);
      expect(now.y + now.scale * (to.y + start.y)).toBeCloseTo(old.y + old.scale * from.y, 6);
      expect(start.scale * to.w * now.scale).toBeCloseTo(from.w * old.scale, 6);
    });
  });

  it("carries the old picture as one centred piece while the window is dragged", () => {
    const view = fitView(wide, 821, 900);
    expect(view.scale * wide.frame.w).toBeCloseTo(821);
    expect(view.x).toBeCloseTo(0);
    expect(view.y).toBeGreaterThan(0);
    expect(viewTransform(view)).toMatch(/^translate\(0px, [\d.]+px\) scale\(0\.\d+\)$/);
    expect(viewTransform({ layout: wide, scale: 1, x: 0, y: 0 })).toBe("none");
  });

  it("moves every card and the mark with transforms, fades the wires, and rebuilds nothing", () => {
    const frame = document.createElement("div");
    frame.innerHTML =
      wide.cards.map(() => "<div data-hud-card></div>").join("") +
      "<div data-hud-mark></div><div data-hud-wires></div>";
    const calls: Array<{ el: Element; frames: Keyframe[] }> = [];
    const proto = Element.prototype as unknown as Record<string, unknown>;
    const saved = [proto["animate"], proto["getAnimations"]];
    proto["animate"] = function (this: Element, frames: Keyframe[]) {
      calls.push({ el: this, frames });
      return { cancel: () => undefined };
    };
    proto["getAnimations"] = () => [];
    try {
      const before = [...frame.children];
      glideHud(frame, viewOf(wide), viewOf(low));
      expect([...frame.children]).toEqual(before);
    } finally {
      [proto["animate"], proto["getAnimations"]] = saved;
    }
    expect(calls).toHaveLength(wide.cards.length + 2);
    for (const { el, frames } of calls) {
      const props = new Set(frames.flatMap((f) => Object.keys(f)).filter((k) => k !== "offset"));
      expect([...props]).toEqual([el.hasAttribute("data-hud-wires") ? "opacity" : "transform"]);
    }
  });
});

describe("one clock for every endless loop", () => {
  type Loop = {
    animationName: string;
    playState: string;
    startTime: number | null;
    effect: { getTiming: () => { iterations: number } };
  };
  const loop = (name: string, over: Partial<Loop> = {}): Loop => ({
    animationName: name,
    playState: "running",
    startTime: null,
    effect: { getTiming: () => ({ iterations: Infinity }) },
    ...over,
  });
  const root = (loops: Loop[]) =>
    ({ getAnimations: () => loops }) as unknown as Parameters<typeof lockHudPhase>[0];
  afterEach(() => vi.restoreAllMocks());

  it("puts a loop that begins later on the clock of the others", () => {
    const first = [loop("friday-spin"), loop("friday-breathe")];
    lockHudPhase(root(first));
    expect(first.map((l) => l.startTime)).toEqual([0, 0]);
    // A pause (the window was hidden) moved all of them together: the next one joins where they are.
    for (const l of first) l.startTime = 5000;
    const late = loop("friday-current");
    lockHudPhase(root([...first, late]));
    expect(late.startTime).toBe(5000);
    expect(first.map((l) => l.startTime)).toEqual([5000, 5000]);
  });

  it("leaves a waiting loop, a one-time fade and the animations of others alone", () => {
    const waiting = loop("friday-halo", { playState: "paused" });
    const fade = loop("friday-current-in", { effect: { getTiming: () => ({ iterations: 1 }) } });
    const other = loop("spin");
    lockHudPhase(root([waiting, fade, other]));
    expect([waiting.startTime, fade.startTime, other.startTime]).toEqual([null, null, null]);
    expect(() => lockHudPhase({} as Element)).not.toThrow();
  });
});

describe("the staircases of the stepped loops", () => {
  const treads = (css: string) =>
    css
      .replace(/^linear\(|\)$/g, "")
      .split(", ")
      .map((part) => {
        const [v, a, b] = part.split(" ").map((x) => Number.parseFloat(x));
        return { v: v as number, a: a as number, b: b as number };
      });

  it("follow ease-in-out in level treads without a gap", () => {
    const steps = treads(easeStairs(64));
    expect(steps).toHaveLength(64);
    expect(steps[0]!.a).toBe(0);
    expect(steps[63]!.b).toBe(100);
    steps.forEach((s, i) => {
      if (i) {
        expect(s.a).toBeCloseTo(steps[i - 1]!.b, 5);
        expect(s.v).toBeGreaterThanOrEqual(steps[i - 1]!.v);
      }
      // The curve is symmetric about its middle.
      expect(s.v + steps[63 - i]!.v).toBeCloseTo(1, 3);
    });
    // cubic-bezier(0.42, 0, 0.58, 1) is at 0.129 after a quarter of the time.
    expect(steps[16]!.v).toBeCloseTo(0.133, 2);
  });

  it("raise the sweep's light in the first fifth and let it go until the end", () => {
    const steps = treads(sweepStairs(100));
    const peak = steps.reduce((a, b) => (b.v > a.v ? b : a));
    expect(peak.b).toBeGreaterThanOrEqual(19);
    expect(peak.b).toBeLessThanOrEqual(21);
    expect(steps[0]!.v).toBeLessThan(0.05);
    expect(steps[99]!.v).toBeLessThan(0.05);
  });
});

describe("the stage size settles before the graph lays out", () => {
  it("lays out once for a box that keeps changing, and at once for the first size", () => {
    const commits: number[] = [];
    let timer: (() => void) | null = null;
    let created = 0;
    const settled = createSettledSize<number>((h) => commits.push(h), {
      setTimer: (fn) => {
        created += 1;
        timer = fn;
        return created;
      },
      clearTimer: () => {
        timer = null;
      },
    });
    settled.push(738);
    expect(commits).toEqual([738]);
    // Ten sizes of an edge under the mouse.
    for (const h of [700, 640, 590, 520, 461, 410, 380, 349, 338, 336]) settled.push(h);
    expect(commits).toEqual([738]);
    (timer as (() => void) | null)?.();
    expect(commits).toEqual([738, 336]);
    expect(STAGE_SETTLE_MS).toBeGreaterThanOrEqual(100);
    expect(STAGE_SETTLE_MS).toBeLessThanOrEqual(250);
    settled.push(500);
    settled.stop();
    expect(timer).toBeNull();
  });

  it("is what the graph's stage observer uses", () => {
    const circuit = readFileSync("src/components/friday/NeuralCircuit.tsx", "utf8");
    expect(circuit).toContain("createSettledSize<StageSize>(");
    expect(circuit).toContain("settled.push(next);");
    expect(circuit).toContain("settled.stop();");
    // The first size is taken before the first paint, not from a callback after it.
    expect(circuit).toMatch(/const first = measure\(\);\s*if \(first\) settled\.push\(first\);/);
  });
});
