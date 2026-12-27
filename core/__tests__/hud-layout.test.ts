/**
 * Where everything of the HUD stands, for every size a window can have: nothing touches, nothing is cut, the text stays
 * readable, and Chat and Voice cannot differ because the answer knows only the box. Pure numbers, no window.
 */
import { describe, expect, it } from "vitest";
import {
  HUD_MIN_H,
  HUD_RINGS,
  MIN_SCALE,
  WIRE_PERIOD_PX,
  hudCardHeight,
  hudLanes,
  hudLayout,
  hudMinHeight,
  hudPlanKey,
  hudWires,
  type HudCardBox,
  type HudLayout,
} from "../../src/lib/friday/hud-layout";

const REMS = [14, 16, 18, 20];
const edges = (c: HudCardBox) => ({
  l: c.x - c.w / 2,
  r: c.x + c.w / 2,
  t: c.y - c.h / 2,
  b: c.y + c.h / 2,
});
/** What stands on what, in words; empty when the arrangement is right. */
function faults(layout: HudLayout, rem: number): string[] {
  const out: string[] = [];
  const { frame, core, orb, cards } = layout;
  const k = rem / 16;
  const boxes = cards.map(edges);
  boxes.forEach((a, i) => {
    if (a.l < -0.1 || a.t < -0.1 || a.r > frame.w + 0.1 || a.b > frame.h + 0.1)
      out.push(`card ${i} is cut`);
    for (let j = i + 1; j < boxes.length; j += 1) {
      const b = boxes[j] as typeof a;
      if (a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b) out.push(`card ${i} on card ${j}`);
    }
    // The widest ring around the mark, and the caption under it.
    const ring = (HUD_RINGS.outer * orb) / 2;
    if (a.l < core.x + ring && a.r > core.x - ring) out.push(`card ${i} on the rings`);
    if (layout.caption && a.l < core.x + 128 * k && a.r > core.x - 128 * k)
      out.push(`card ${i} on the caption`);
  });
  const ring = (HUD_RINGS.outer * orb) / 2;
  if (core.y - ring < -0.6 || core.y + ring > frame.h + (layout.caption ? 0.6 : 1))
    if (!layout.caption || core.y - ring < -0.6) out.push("the rings are cut");
  if (layout.caption && core.y + 0.47 * orb + 8 + 56 * k > frame.h + 0.6)
    out.push("the caption is cut");
  return out;
}

describe("the HUD's one layout rule", () => {
  it("never lets two parts touch or be cut, at any size and text size a window can have", () => {
    for (const rem of REMS)
      for (let w = 900; w <= 2600; w += 85)
        for (let h = hudMinHeight(rem); h <= 1400; h += 37) {
          const layout = hudLayout(w, h, rem);
          expect(faults(layout, rem), `${w}x${h} @${rem} ${layout.variant}`).toEqual([]);
          // The frame fills the box, so no edge of it is lost to rounding.
          expect(Math.abs(layout.frame.w * layout.scale - w)).toBeLessThan(1.1);
          expect(Math.abs(layout.frame.h * layout.scale - h)).toBeLessThan(1.1);
        }
  });

  it("keeps the text readable wherever the page keeps its promise of a least height", () => {
    for (let w = 934; w <= 2600; w += 41)
      for (let h = HUD_MIN_H; h <= 1400; h += 23)
        expect(hudLayout(w, h).scale, `${w}x${h}`).toBeGreaterThanOrEqual(MIN_SCALE);
  });

  it("shrinks as one piece, still without a touch, in a box smaller than promised", () => {
    for (const [w, h] of [
      [500, 90],
      [420, 700],
      [300, 80],
      [120, 40],
    ] as const) {
      const layout = hudLayout(w, h);
      expect(faults(layout, 16), `${w}x${h}`).toEqual([]);
      expect(layout.scale).toBeGreaterThan(0);
      expect(layout.scale).toBeLessThan(MIN_SCALE);
    }
  });

  it("takes the richest arrangement that fits", () => {
    const of = (w: number, h: number) => hudPlanKey(hudLayout(w, h));
    // The owner's window sizes, as the graphic's box in them.
    expect(of(2282, 1067)).toBe("full:3");
    expect(of(1642, 740)).toMatch(/^full:/);
    expect(of(1162, 560)).toBe("compact:0");
    expect(of(1162, 420)).toBe("dense:0");
    expect(of(978, 280)).toBe("dense-4:0");
    expect(of(934, 140)).toBe("chip-4:0");
    // Without a measure it draws a sound picture, not nothing.
    expect(hudLayout(0, 0).cards).toHaveLength(14);
  });

  it("does not flip between two arrangements on a border", () => {
    let border = 0;
    for (let h = 400; h < 700 && !border; h += 1)
      if (hudLayout(1162, h).variant === "dense" && hudLayout(1162, h + 1).variant === "compact")
        border = h + 1;
    expect(border).toBeGreaterThan(0);
    const held = hudPlanKey(hudLayout(1162, border - 1));
    expect(hudPlanKey(hudLayout(1162, border, 16, held))).toBe(held);
    expect(hudPlanKey(hudLayout(1162, border + 12, 16, held))).toBe("compact:0");
    // Down it goes at once: what no longer fits is never held.
    const rich = hudPlanKey(hudLayout(1162, border));
    expect(hudPlanKey(hudLayout(1162, border - 1, 16, rich))).toBe(held);
    expect(faults(hudLayout(1162, border, 16, held), 16)).toEqual([]);
  });

  it("gives a full card its measured height with each readout line, and scales it with the text", () => {
    expect([0, 1, 2, 3].map((n) => hudCardHeight("full", n))).toEqual([98, 105, 122, 139]);
    expect(hudCardHeight("dense", 0, 20)).toBeCloseTo(65);
    expect(hudMinHeight(20)).toBe(165);
  });
});

describe("the wires", () => {
  const layout = hudLayout(1642, 900);
  const wires = hudWires(layout);

  it("begin on the card's own edge and end at the core, in every arrangement", () => {
    for (const [w, h] of [
      [2282, 1067],
      [1162, 560],
      [978, 280],
      [934, 140],
    ] as const) {
      const at = hudLayout(w, h);
      hudWires(at).forEach((wire, i) => {
        const card = at.cards[i] as HudCardBox;
        const [first, second] = wire.segments;
        const edge = card.x + (card.side === "left" ? card.w : -card.w) / 2;
        expect(first.left).toBeCloseTo(edge, 0);
        expect(first.top).toBeCloseTo(card.y, 1);
        expect(first.length).toBeGreaterThan(8);
        expect(first.angle).toBe(card.side === "left" ? 0 : 180);
        const rad = (second.angle * Math.PI) / 180;
        expect(second.left + Math.cos(rad) * second.length).toBeCloseTo(at.core.x, 0);
        expect(second.top + Math.sin(rad) * second.length).toBeCloseTo(at.core.y, 0);
      });
    }
  });

  it("draw the still trace through the same points as the current", () => {
    const card = layout.cards[0] as HudCardBox;
    expect(wires[0]?.path).toBe(
      `M ${card.x + card.w / 2} ${card.y} H ${layout.bend.left} L ${layout.core.x} ${layout.core.y}`,
    );
  });

  it("carry the pattern on through the bend", () => {
    for (const wire of wires) {
      const [first, second] = wire.segments;
      expect(first.phase).toBe(0);
      expect(second.phase).toBeCloseTo(first.length % WIRE_PERIOD_PX, 1);
    }
  });

  it("pass a card of the inner column without crossing it", () => {
    for (const [w, h] of [
      [978, 280],
      [934, 140],
      [1400, 200],
    ] as const) {
      const at = hudLayout(w, h);
      at.cards.forEach((card, i) => {
        at.cards.forEach((other, j) => {
          if (i === j || card.side !== other.side) return;
          const between =
            card.side === "left"
              ? other.x > card.x && other.x < at.bend.left
              : other.x < card.x && other.x > at.bend.right;
          if (between) expect(Math.abs(card.y - other.y)).toBeGreaterThan(other.h / 2);
        });
      });
    }
  });

  it("clip their slanted pieces in two upright lanes that reach from the bends to the core", () => {
    const lanes = hudLanes(layout);
    expect(lanes.left.left).toBe(Math.round(layout.bend.left));
    expect(lanes.left.left + lanes.left.width).toBe(lanes.right.left);
    expect(lanes.right.left + lanes.right.width).toBe(Math.round(layout.bend.right));
  });
});
