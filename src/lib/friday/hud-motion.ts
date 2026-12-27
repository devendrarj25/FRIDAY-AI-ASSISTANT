/**
 * The HUD's motion that the style sheet cannot carry alone: one clock for every endless loop, and the glide from one
 * arrangement to the next. Transforms and opacity only, so the compositor draws all of it while the page works.
 */
import type { HudLayout } from "./hud-layout";

/** Where the arrangement stands on screen: design px times `scale`, moved by x and y. */
export type HudView = { layout: HudLayout; scale: number; x: number; y: number };
export const viewOf = (layout: HudLayout): HudView => ({
  layout,
  scale: layout.scale,
  x: 0,
  y: 0,
});
/** The old arrangement fitted as one piece into a box that is still being dragged. */
export function fitView(layout: HudLayout, w: number, h: number): HudView {
  const scale = Math.min(w / layout.frame.w, h / layout.frame.h);
  return {
    layout,
    scale,
    x: (w - layout.frame.w * scale) / 2,
    y: (h - layout.frame.h * scale) / 2,
  };
}
export const viewTransform = (view: HudView): string =>
  view.x || view.y || view.scale !== 1
    ? `translate(${view.x}px, ${view.y}px) scale(${view.scale})`
    : "none";

type Spot = { x: number; y: number; size: number };
/** What must be put on a part at `to` so that it stands where `from` stood on screen. Pure. */
export function glideFrom(from: Spot, old: HudView, to: Spot, now: HudView) {
  return {
    x: (old.x + old.scale * from.x - now.x) / now.scale - to.x,
    y: (old.y + old.scale * from.y - now.y) / now.scale - to.y,
    scale: (old.scale * from.size) / (now.scale * to.size),
  };
}

export const GLIDE_MS = 240;
export const GLIDE_EASE = "cubic-bezier(0.22, 1, 0.36, 1)";
const GLIDE_ID = "hud-glide";

const glidesOf = (el: Element) => el.getAnimations().filter((a) => a.id === GLIDE_ID);

/** Whether the owner (or Windows) switched motion off. */
export function motionOff(): boolean {
  return (
    document.documentElement.classList.contains("no-motion") ||
    (typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches)
  );
}

/**
 * Moves every card and the mark from where they stood to where they stand now; the wires, whose shape changes, come
 * back in the second half. A glide that is under way is taken over from where it is. The elements stay, so the loops
 * inside them (rings, currents, the logo) never restart.
 */
export function glideHud(frame: HTMLElement, old: HudView, now: HudView): void {
  if (typeof frame.animate !== "function") return;
  const move = (el: Element, from: Spot, to: Spot) => {
    const running = glidesOf(el);
    const at = running.length ? new DOMMatrixReadOnly(getComputedStyle(el).transform) : null;
    const start = glideFrom(
      at ? { x: from.x + at.e, y: from.y + at.f, size: from.size * at.a } : from,
      old,
      to,
      now,
    );
    for (const glide of running) glide.cancel();
    if (Math.hypot(start.x, start.y) < 0.5 && Math.abs(start.scale - 1) < 0.005) return;
    el.animate(
      [
        { transform: `translate(${start.x}px, ${start.y}px) scale(${start.scale})` },
        { transform: "none" },
      ],
      { id: GLIDE_ID, duration: GLIDE_MS, easing: GLIDE_EASE },
    );
  };
  frame.querySelectorAll("[data-hud-card]").forEach((el, i) => {
    const from = old.layout.cards[i];
    const to = now.layout.cards[i];
    if (from && to) move(el, { ...from, size: from.w }, { ...to, size: to.w });
  });
  const mark = frame.querySelector("[data-hud-mark]");
  if (mark)
    move(
      mark,
      { ...old.layout.core, size: old.layout.orb },
      { ...now.layout.core, size: now.layout.orb },
    );
  const wires = frame.querySelector("[data-hud-wires]");
  if (!wires) return;
  for (const glide of glidesOf(wires)) glide.cancel();
  wires.animate([{ opacity: 0 }, { opacity: 0, offset: 0.4 }, { opacity: 1 }], {
    id: GLIDE_ID,
    duration: GLIDE_MS,
  });
}

/**
 * The stage size the graph lays out from, committed only once it has settled. A panel that animates its height (the
 * window's edge under the mouse) reports a new size on every frame; laying the whole graph out again for each would re-render
 * every card and wire about sixty times per transition on a 240 Hz panel. The first size commits at once; later ones
 * wait until the size has held for `settleMs`.
 */
export function createSettledSize<T>(
  commit: (size: T) => void,
  timers: {
    setTimer: (fn: () => void, ms: number) => unknown;
    clearTimer: (h: unknown) => void;
  },
  settleMs = STAGE_SETTLE_MS,
): { push: (size: T) => void; stop: () => void } {
  let first = true;
  let handle: unknown = null;
  let pending: T | null = null;
  return {
    push(size: T) {
      if (first) {
        first = false;
        commit(size);
        return;
      }
      pending = size;
      if (handle !== null) timers.clearTimer(handle);
      handle = timers.setTimer(() => {
        handle = null;
        if (pending !== null) commit(pending);
        pending = null;
      }, settleMs);
    },
    stop() {
      if (handle !== null) timers.clearTimer(handle);
      handle = null;
      pending = null;
    },
  };
}
/** How long a stage size must hold before the graph lays out for it (one frame plus the tail of a transition). */
export const STAGE_SETTLE_MS = 140;

/** Loops that already run on the shared clock. */
const locked = new WeakSet<Animation>();
/** The document time every HUD loop counts from: 0 until a pause moved all of them together. */
let origin: number = 0;

/**
 * Puts every endless loop under `root` on one clock. A loop that begins later (a wire that wakes up, a HUD that comes
 * back) then stands where it would be had it never stopped, so nothing jumps; and the stepped loops of a window that
 * draws less change on the same frames, which is what makes the stepping save work. Loops that wait (the window hidden,
 * the service down) are left alone: they were stopped together and go on together.
 */
export function lockHudPhase(root: Element): void {
  if (typeof root.getAnimations !== "function") return;
  const loops = root
    .getAnimations({ subtree: true })
    .filter(
      (a) =>
        ((a as CSSAnimation).animationName ?? "").startsWith("friday-") &&
        a.effect?.getTiming().iterations === Infinity,
    );
  const running = loops.find((a) => locked.has(a) && a.playState === "running");
  if (typeof running?.startTime === "number") origin = running.startTime;
  for (const loop of loops) {
    if (locked.has(loop)) continue;
    locked.add(loop);
    if (loop.playState !== "paused") loop.startTime = origin;
  }
}

/**
 * A staircase of the CSS `ease-in-out` curve with `treads` steps, for a loop that eases and must be stepped: drawn at
 * the middle of each tread, so the stepped loop runs neither ahead nor behind.
 */
export function easeStairs(treads: number): string {
  const at = (n: number) => easeInOut((n + 0.5) / treads);
  return stairs(treads, at);
}
/** The sweep's fade: up to its peak in the first fifth, back to nothing until the end. */
export function sweepStairs(treads: number): string {
  return stairs(treads, (n) => {
    const t = (n + 0.5) / treads;
    return t < 0.2 ? t / 0.2 : (1 - t) / 0.8;
  });
}
function stairs(treads: number, value: (n: number) => number): string {
  const pct = (n: number) => `${Math.round((n / treads) * 1e5) / 1e3}%`;
  const parts = Array.from(
    { length: treads },
    (_, n) => `${Math.round(value(n) * 1e4) / 1e4} ${pct(n)} ${pct(n + 1)}`,
  );
  return `linear(${parts.join(", ")})`;
}
/** cubic-bezier(0.42, 0, 0.58, 1) at time `x`. */
function easeInOut(x: number): number {
  let lo = 0;
  let hi = 1;
  const axis = (t: number, a: number, b: number) =>
    3 * (1 - t) ** 2 * t * a + 3 * (1 - t) * t ** 2 * b + t ** 3;
  for (let i = 0; i < 30; i += 1) {
    const mid = (lo + hi) / 2;
    if (axis(mid, 0.42, 0.58) < x) lo = mid;
    else hi = mid;
  }
  return axis((lo + hi) / 2, 0, 1);
}
