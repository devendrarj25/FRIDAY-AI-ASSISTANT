/**
 * Where everything of the HUD stands: one pure answer for a box of this size, in every mode.
 *
 * The graphic is drawn in design pixels (`frame`) and fitted into its box by one `scale`, so text, cards, wires and the
 * mark keep their proportions. The arrangement is chosen by space alone, the richest one that still reads (MIN_SCALE):
 *   full     two columns of seven wide cards, three to no readout lines
 *   compact  two staggered columns of seven small cards, two lines of text
 *   dense    the same with one line of text
 *   dense-4  four columns (four and three cards on each side), one line of text
 *   chip-4   the same four columns as chips on one line, for the lowest stage
 * No two cards touch, none leaves the box and none reaches the mark or its caption, in any of them. A stage may be lower
 * than HUD_MIN_H only for a moment; the graphic then shrinks as a whole instead of overlapping.
 */

export type HudVariant = "full" | "compact" | "dense" | "dense-4" | "chip-4";

export type HudCardBox = {
  side: "left" | "right";
  /** Centre, in design px. */
  x: number;
  y: number;
  w: number;
  h: number;
};

export type HudLayout = {
  variant: HudVariant;
  /** Readout lines under a full card's summary (0-3); 0 in every other variant. */
  lines: number;
  /** The design box: the stage divided by the scale. */
  frame: { w: number; h: number };
  scale: number;
  /** The orb box (the accent ring around the logo) and the centre every wire runs to. */
  orb: number;
  core: { x: number; y: number };
  /** Whether FRIDAY / ACTION / EMOTION stand under the mark; if not, the status row carries them. */
  caption: boolean;
  /** Where a wire leaves the horizontal and turns to the core, on each side. */
  bend: { left: number; right: number };
  /** Seven left cards from top to bottom, then seven right ones (use-friday-live.ts CARD_IDS). */
  cards: HudCardBox[];
};

/** The graphic never gets less height than this from the page (px at 16 px root text). */
export const HUD_MIN_H = 132;
export const hudMinHeight = (rem = 16): number => Math.ceil(HUD_MIN_H * remScale(rem));

/** Below this the 12 px text of a card reads at about 10 px: the next arrangement is taken instead. */
export const MIN_SCALE = 0.85;
/** The outer and the inner ring as shares of the orb box. */
export const HUD_RINGS = { outer: 600 / 470, inner: 340 / 470 } as const;

/**
 * The HUD mark. The logo's main ring spans LOGO_RING_SPAN of its 1024 px artwork; on the HUD it is scaled so the ring
 * fills HUD_RING_OF_ORB of the orb box, and the orb box is the middle (accent) ring around it. The artwork's circuit
 * tracery reaches CAPTION_DROP_OF_ORB of the box below the centre at the breathing peak, so the FRIDAY / ACTION /
 * EMOTION caption sits just under it, never on it.
 */
export const LOGO_RING_SPAN = 0.56;
export const HUD_RING_OF_ORB = 0.82;
export const HUD_LOGO_SCALE = Math.round((HUD_RING_OF_ORB / LOGO_RING_SPAN) * 1000) / 1000;
export const CAPTION_DROP_OF_ORB = 0.47;
export const CAPTION_GAP_PX = 8;
/** The caption's top edge below the orb's centre, as CSS over `--hud-orb` (set on the mark). */
export const CAPTION_TOP_CSS = `calc(50% + var(--hud-orb) * ${CAPTION_DROP_OF_ORB} + ${CAPTION_GAP_PX}px)`;
/** The caption block's height (px at 16 px root text): FRIDAY plus the ACTION and EMOTION lines. */
const CAPTION = { full: 60, small: 56 } as const;
const CAPTION_HALF_W = 128;
/** A stage lower than this has no room for the caption under the mark. */
const CAPTION_FROM_H = 200;

const ROWS = 7;
const EDGE = 4;
/** Clear space between a card and the ring or the caption. */
const CORE_GAP = 14;
/** The way from the innermost card edge to the bend. */
const BEND_GAP = 12;
const COLUMN_GAP = 10;
/** Card sizes in px at 16 px root text, measured in Chromium; every length on a card is in rem. */
export const HUD_CARD: Record<HudVariant, { w: number; maxW: number; h: number; gap: number }> = {
  full: { w: 216, maxW: 216, h: 98, gap: 8 },
  compact: { w: 137.6, maxW: 137.6, h: 70, gap: 6 },
  dense: { w: 137.6, maxW: 137.6, h: 52, gap: 6 },
  "dense-4": { w: 137.6, maxW: 176, h: 52, gap: 6 },
  "chip-4": { w: 137.6, maxW: 216, h: 26, gap: 6 },
};
/** A full card with readout lines: one line of summary, the progress bar, a rule and the lines. */
const FULL_LINES = { base: 81, block: 7, line: 17 } as const;
/** How far each small card of a side steps in from the outer edge, in percent of the width (the staggered look). */
const STAGGER = [8, 1, 7, 0, 7, 1, 10] as const;
const SMALL_AT = 9; // the outermost small card is centred at 9 % of the width
const FULL_AT = 12;
const BEND_AT = 0.34;

const remScale = (rem: number) => (rem > 0 && Number.isFinite(rem) ? rem / 16 : 1);
const round1 = (v: number) => Math.round(v * 10) / 10;

export function hudCardHeight(variant: HudVariant, lines: number, rem = 16): number {
  const px =
    variant === "full" && lines > 0
      ? FULL_LINES.base + FULL_LINES.block + FULL_LINES.line * Math.min(3, lines)
      : HUD_CARD[variant].h;
  return px * remScale(rem);
}

type Plan = { variant: HudVariant; lines: number; min: number };
/**
 * The richest first, each with the smallest scale it is worth: a readout line more is not worth smaller text, two lines
 * of words only just, and the four columns are taken before the two would read badly.
 */
const PLANS: readonly Plan[] = [
  { variant: "full", lines: 3, min: 0.97 },
  { variant: "full", lines: 2, min: 0.97 },
  { variant: "full", lines: 1, min: 0.97 },
  { variant: "full", lines: 0, min: 0.9 },
  { variant: "compact", lines: 0, min: 0.95 },
  { variant: "dense", lines: 0, min: 0.9 },
  { variant: "dense-4", lines: 0, min: MIN_SCALE },
  { variant: "chip-4", lines: 0, min: MIN_SCALE },
];

/** `n` centres spread evenly from the first card at the top edge to the last at the bottom edge. */
const spread = (n: number, card: number, height: number): number[] => {
  const pad = card / 2 + EDGE;
  return Array.from({ length: n }, (_, i) => pad + (i * (height - 2 * pad)) / (n - 1));
};

/** The arrangement `plan` in a frame of this size, or null when something would touch. */
function place(plan: Plan, w: number, h: number, k: number): Omit<HudLayout, "scale"> | null {
  const { variant, lines } = plan;
  const size = HUD_CARD[variant];
  const cardH = hudCardHeight(variant, lines, 16 * k);
  const four = variant === "dense-4" || variant === "chip-4";
  const rows = four ? 4 : ROWS;
  if (h < rows * cardH + (rows - 1) * size.gap + 2 * EDGE) return null;

  const caption = h >= CAPTION_FROM_H * k;
  const captionH = caption
    ? CAPTION_GAP_PX + CAPTION[variant === "full" ? "full" : "small"] * k
    : 0;
  const ringHalf = HUD_RINGS.outer / 2;
  const columns = four ? 2 : 1;
  const minCard = size.w * k;
  // What the cards of one side need beside the core: edge, columns, the gap to the core.
  const sideNeeds = EDGE + columns * minCard + (columns - 1) * COLUMN_GAP + CORE_GAP;
  const roomHalf = w / 2 - sideNeeds;
  const orb = Math.floor(
    Math.min(
      470,
      0.62 * h,
      0.34 * w,
      roomHalf / ringHalf,
      (h - EDGE - captionH) / (ringHalf + (caption ? CAPTION_DROP_OF_ORB : ringHalf)),
    ),
  );
  if (orb < Math.min(110, 0.45 * h)) return null;
  const coreHalf = Math.max(ringHalf * orb, caption ? CAPTION_HALF_W * k : 0);
  if (w / 2 - coreHalf < sideNeeds) return null;

  const cx = w / 2;
  const cy = caption
    ? Math.max(ringHalf * orb, Math.min(h / 2, h - EDGE - captionH - CAPTION_DROP_OF_ORB * orb))
    : h / 2;
  // The innermost edge a card may reach.
  const inner = cx - coreHalf - CORE_GAP;
  // [centre x, centre y, width] of the seven cards of the left side, top to bottom; the right side mirrors them.
  let left: Array<readonly [number, number, number]>;
  if (four) {
    const free = inner - EDGE - COLUMN_GAP;
    const cardW = Math.min(size.maxW * k, free / 2);
    const slack = Math.max(0, free - 2 * cardW);
    const outerX = EDGE + slack * 0.3 + cardW / 2;
    const innerX = outerX + cardW + COLUMN_GAP + slack * 0.2;
    const outerY = spread(4, cardH, h);
    left = Array.from({ length: ROWS }, (_, i) => {
      const row = i >> 1;
      const y = outerY[row] as number;
      return i % 2 === 0
        ? ([outerX, y, cardW] as const)
        : // An inner card stands in the gap between two outer ones, so the wires of both pass each other.
          ([innerX, (y + (outerY[row + 1] as number)) / 2, cardW] as const);
    });
  } else {
    const ys = spread(ROWS, cardH, h);
    const most = inner - minCard / 2;
    left = ys.map((y, i) => {
      const at = variant === "full" ? FULL_AT : SMALL_AT + (STAGGER[i] as number);
      const x = Math.max(EDGE + minCard / 2, Math.min((at / 100) * w, most));
      return [x, y, minCard] as const;
    });
  }
  const reach = Math.max(...left.map(([x, , cardW]) => x + cardW / 2));
  const bend = Math.min(cx - 1, Math.max(reach + BEND_GAP, BEND_AT * w));
  const card =
    (side: "left" | "right") =>
    ([x, y, cardW]: readonly [number, number, number]) => ({
      side,
      x: round1(side === "left" ? x : w - x),
      y: round1(y),
      w: round1(cardW),
      h: round1(cardH),
    });
  return {
    variant,
    lines,
    frame: { w, h },
    orb,
    core: { x: round1(cx), y: round1(cy) },
    caption,
    bend: { left: round1(bend), right: round1(w - bend) },
    cards: [...left.map(card("left")), ...left.map(card("right"))],
  };
}

const STEP = 0.01;
/** The plan at the largest scale from `from` down to `to` at which it fits, or null. */
function fit(plan: Plan, w: number, h: number, k: number, from: number, to: number) {
  for (let i = 0; ; i += 1) {
    const scale = Math.round((from - i * STEP) * 100) / 100;
    if (scale < to) return null;
    const placed = place(plan, Math.round(w / scale), Math.round(h / scale), k);
    if (placed) return { ...placed, scale };
  }
}

const planIndex = (key: string): number =>
  PLANS.findIndex((plan) => `${plan.variant}:${plan.lines}` === key);
/** Names the arrangement, for the `held` argument of the next call. */
export const hudPlanKey = (layout: Pick<HudLayout, "variant" | "lines">): string =>
  `${layout.variant}:${layout.lines}`;

function choose(w: number, h: number, k: number): { index: number; layout: HudLayout } {
  for (const [index, plan] of PLANS.entries()) {
    const layout = fit(plan, w, h, k, 1, plan.min);
    if (layout) return { index, layout };
  }
  // Lower or narrower than the page promises: whatever stays largest, as one piece.
  let best: { index: number; layout: HudLayout } | null = null;
  for (const [index, plan] of PLANS.entries()) {
    const layout = fit(plan, w, h, k, MIN_SCALE, 0.05);
    if (layout && (!best || layout.scale > best.layout.scale)) best = { index, layout };
  }
  return (
    best ?? {
      index: PLANS.length - 1,
      layout: {
        ...(place(PLANS[PLANS.length - 1] as Plan, 900, 200, 1) as HudLayout),
        scale: 0.05,
      },
    }
  );
}

/** A richer arrangement is taken only once the stage is this much larger than it needs, so a border never flips. */
const HOLD_PX = 8;
/** The size drawn before the stage was measured. */
const UNMEASURED = { w: 1160, h: 585 };

/**
 * The HUD for a box of w x h px at this root text size. `held` is the key of the arrangement on screen (hudPlanKey):
 * with it a stage that sits on a border keeps what it shows.
 */
export function hudLayout(w: number, h: number, rem = 16, held?: string): HudLayout {
  const k = remScale(rem);
  if (!(w > 0) || !(h > 0)) return choose(UNMEASURED.w, UNMEASURED.h, k).layout;
  const now = choose(w, h, k);
  const before = held === undefined ? -1 : planIndex(held);
  if (before <= now.index) return now.layout;
  const smaller = choose(Math.max(1, w - HOLD_PX), Math.max(1, h - HOLD_PX), k);
  if (smaller.index < before) return now.layout;
  const plan = PLANS[before] as Plan;
  return fit(plan, w, h, k, 1, plan.min) ?? now.layout;
}

/** One straight piece of a circuit wire, in design px, pointing toward the core. */
export type WireSegment = {
  key: string;
  left: number;
  top: number;
  length: number;
  /** Rotation in degrees (0 = pointing right). */
  angle: number;
  /** Pattern offset in px, so the current runs on through the bend without a jump. */
  phase: number;
};
/** One period of the current's dash pattern, in px (CSS: .wire-current). */
export const WIRE_PERIOD_PX = 36;

export type HudWire = {
  side: "left" | "right";
  /** The still trace, as an SVG path in design px. */
  path: string;
  /** Card edge to the bend, then the bend to the core. */
  segments: [WireSegment, WireSegment];
};

/**
 * The wire of each card, in the order of `cards`: from the card's own edge along the horizontal to the bend, then
 * straight to the core. The SVG trace and the moving current are drawn from the same points, so they never part.
 */
export function hudWires(layout: HudLayout): HudWire[] {
  const { core, bend } = layout;
  const piece = (
    key: string,
    from: readonly [number, number],
    to: readonly [number, number],
    phase: number,
  ): WireSegment => {
    const dx = to[0] - from[0];
    const dy = to[1] - from[1];
    return {
      key,
      left: round1(from[0]),
      top: round1(from[1]),
      length: round1(Math.hypot(dx, dy)),
      angle: Math.round(((Math.atan2(dy, dx) * 180) / Math.PI) * 100) / 100,
      phase,
    };
  };
  return layout.cards.map((card, i) => {
    const start = [round1(card.x + (card.side === "left" ? card.w : -card.w) / 2), card.y] as const;
    const turn = [bend[card.side], card.y] as const;
    const first = piece(`${i}-a`, start, turn, 0);
    return {
      side: card.side,
      path: `M ${start[0]} ${start[1]} H ${turn[0]} L ${core.x} ${core.y}`,
      segments: [
        first,
        piece(`${i}-b`, turn, [core.x, core.y], round1(first.length % WIRE_PERIOD_PX)),
      ],
    };
  });
}

/** The two still boxes that clip the slanted pieces: from the bend to the core, whole px. */
export function hudLanes(
  layout: HudLayout,
): Record<"left" | "right", { left: number; width: number }> {
  const { core, bend } = layout;
  const box = (from: number, to: number) => ({
    left: Math.round(from),
    width: Math.round(to) - Math.round(from),
  });
  return { left: box(bend.left, core.x), right: box(core.x, bend.right) };
}
