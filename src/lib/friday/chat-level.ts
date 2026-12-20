/**
 * FRIDAY · Manual-mode chat level and Auto-mode voice window level
 *
 * The main window chat has three levels:
 *   1 Compact   — today's layout: the full live graphic, the last 4 messages.
 *   2 Expanded  — the same graphic scaled down, every message in a taller area.
 *   3 Full chat — no graphic, a saved-chats rail and a centred conversation.
 *
 * The level is one small shared store so the main window layout and the chat
 * dock read the same value without polling. It is remembered on this PC under
 * one key; a corrupt or unknown stored value falls back to Compact.
 *
 * The Auto (voice) window has its own three levels on the same rules, saved
 * under a second key:
 *   1 Compact    — the large live graphic, the last two caption lines.
 *   2 Expanded   — the graphic scaled to the room left, the full caption box.
 *   3 Transcript — no graphic: the voice control bar and a centred transcript.
 */
import { useEffect, useState, useSyncExternalStore, type RefObject } from "react";
import { readLocalState, writeState } from "./persist";

export type ChatLevel = 1 | 2 | 3;

export const CHAT_LEVELS: readonly ChatLevel[] = [1, 2, 3];
export const DEFAULT_CHAT_LEVEL: ChatLevel = 1;
export const CHAT_LEVEL_KEY = "friday.chat.level.v1";
export const CHAT_LEVEL_LABELS: Record<ChatLevel, string> = {
  1: "Compact",
  2: "Expanded",
  3: "Full chat",
};
/** Compact shows only the newest few messages; the other levels show all. */
export const COMPACT_MESSAGE_COUNT = 4;

/** Any stored or typed value becomes a valid level. Unknown → Compact. */
export function clampChatLevel(value: unknown): ChatLevel {
  const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  if (n === 1 || n === 2 || n === 3) return n;
  return DEFAULT_CHAT_LEVEL;
}

export function nextChatLevel(level: ChatLevel): ChatLevel {
  return clampChatLevel(Math.min(3, clampChatLevel(level) + 1));
}

export function previousChatLevel(level: ChatLevel): ChatLevel {
  return clampChatLevel(Math.max(1, clampChatLevel(level) - 1));
}

/** Messages a level shows. A search always shows every match. */
export function visibleMessages<T>(list: readonly T[], level: ChatLevel, searching: boolean): T[] {
  if (searching || level !== 1) return [...list];
  return list.slice(-COMPACT_MESSAGE_COUNT);
}

export type TranscriptMark = {
  first?: string | undefined;
  last?: string | undefined;
  lastRole?: string | undefined;
};

/**
 * Should the transcript scroll to the newest message? Yes while the owner is
 * reading the bottom, when a different conversation was loaded, and when the
 * owner just sent a message. Not while they are reading further up.
 */
export function followsLatest(
  pinned: boolean,
  prev: TranscriptMark,
  next: TranscriptMark,
): boolean {
  if (pinned) return true;
  if (next.first !== prev.first) return true;
  return next.last !== prev.last && next.lastRole === "user";
}

/**
 * True while the owner has text selected inside the transcript. A streaming
 * reply then stops pulling the view to the bottom, so the selection they are
 * making (or about to copy) does not slide away; following resumes the moment
 * the selection is released.
 */
export function selectionHeldIn(
  container: { contains(node: unknown): boolean } | null,
  selection: { isCollapsed: boolean; anchorNode: unknown; focusNode: unknown } | null,
): boolean {
  if (!container || !selection || selection.isCollapsed) return false;
  return container.contains(selection.anchorNode) || container.contains(selection.focusNode);
}

/** Never take Alt+digit from someone typing in a field. */
export function isTypingTarget(target: unknown): boolean {
  const el = target as { tagName?: unknown; isContentEditable?: unknown } | null;
  if (!el || typeof el.tagName !== "string") return false;
  return el.isContentEditable === true || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName);
}

/** Alt+1 / Alt+2 / Alt+3 inside the chat region. Anything else is not ours. */
export function levelForKey(event: {
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  key: string;
  code?: string;
}): ChatLevel | null {
  if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return null;
  const digit = /^Digit([123])$/.exec(event.code ?? "")?.[1] ?? event.key;
  return digit === "1" || digit === "2" || digit === "3" ? clampChatLevel(digit) : null;
}

export type ChatLevelIO = { read: () => unknown; write: (level: ChatLevel) => void };

/** Storage for one level key. Reads nothing during server render. */
export function levelIO(key: string): ChatLevelIO {
  return {
    read: () => (typeof window === "undefined" ? null : readLocalState<unknown>(key)),
    write: (level) => writeState(key, level),
  };
}

export function createChatLevelStore(io: ChatLevelIO = levelIO(CHAT_LEVEL_KEY)) {
  let level: ChatLevel = DEFAULT_CHAT_LEVEL;
  let loaded = false;
  const listeners = new Set<() => void>();
  const load = () => {
    if (loaded) return;
    loaded = true;
    try {
      level = clampChatLevel(io.read());
    } catch {
      level = DEFAULT_CHAT_LEVEL;
    }
  };
  const getSnapshot = (): ChatLevel => {
    load();
    return level;
  };
  const set = (value: unknown) => {
    load();
    const next = clampChatLevel(value);
    if (next === level) return;
    level = next;
    io.write(next);
    listeners.forEach((fn) => fn());
  };
  return {
    getSnapshot,
    getServerSnapshot: (): ChatLevel => DEFAULT_CHAT_LEVEL,
    subscribe: (fn: () => void) => {
      load();
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    set,
    next: () => set(nextChatLevel(getSnapshot())),
    previous: () => set(previousChatLevel(getSnapshot())),
  };
}

export const chatLevel = createChatLevelStore();

export const VOICE_LEVEL_KEY = "friday.voice.level.v1";
export const VOICE_LEVEL_LABELS: Record<ChatLevel, string> = {
  1: "Compact",
  2: "Expanded",
  3: "Transcript",
};
export const voiceLevel = createChatLevelStore(levelIO(VOICE_LEVEL_KEY));

export function useVoiceLevel(): ChatLevel {
  return useSyncExternalStore(
    voiceLevel.subscribe,
    voiceLevel.getSnapshot,
    voiceLevel.getServerSnapshot,
  );
}

/**
 * The voice level on screen. The owner's saved choice wins, except that the
 * caption box FRIDAY expands for code, long text or a long list
 * (assistantMode.expanded) lifts Compact to Expanded for that moment without
 * saving it. Transcript is never left by that.
 */
export function voiceDisplayLevel(saved: ChatLevel, expanded: boolean): ChatLevel {
  if (saved === 3) return 3;
  return saved === 2 || expanded ? 2 : 1;
}

export function useChatLevel(): ChatLevel {
  return useSyncExternalStore(
    chatLevel.subscribe,
    chatLevel.getSnapshot,
    chatLevel.getServerSnapshot,
  );
}

/**
 * Toolbar overflow: how many of the secondary items, in order, fit in the
 * width left after the fixed items. The rest go into one "More" menu, which
 * itself needs room once anything overflows.
 */
export function toolbarFit(itemWidths: readonly number[], available: number, moreWidth: number) {
  const total = itemWidths.reduce((sum, w) => sum + w, 0);
  if (total <= available) return itemWidths.length;
  let used = moreWidth;
  let fit = 0;
  for (const width of itemWidths) {
    if (used + width > available) break;
    used += width;
    fit += 1;
  }
  return fit;
}

/* Chat toolbar widths in px, estimated from the rendered buttons at the
   default font size (text-meta, h-7, px-2, gap-1). */
/** Below this toolbar width it shows icons only. styles.css hides the text
 * below a 48rem chat panel, which is this width plus the p-2 padding. */
export const LABELS_MIN_WIDTH = 752;
/** Width of everything in the toolbar that never moves into "More". */
export const FIXED_WIDTH = { labelled: 420, iconOnly: 250 };
/** Secondary buttons in order: Capabilities, Library, Projects, Commands. */
export const SECONDARY_WIDTHS = {
  labelled: [118, 84, 92, 32],
  iconOnly: [44, 44, 44, 32],
};
export const MORE_WIDTH = 34;

export function secondaryFit(width: number): number {
  if (!(width > 0)) return SECONDARY_WIDTHS.labelled.length;
  const labelled = width >= LABELS_MIN_WIDTH;
  const fixed = labelled ? FIXED_WIDTH.labelled : FIXED_WIDTH.iconOnly;
  const widths = labelled ? SECONDARY_WIDTHS.labelled : SECONDARY_WIDTHS.iconOnly;
  return toolbarFit(widths, width - fixed, MORE_WIDTH);
}

/**
 * How many secondary toolbar buttons fit. Measured with one ResizeObserver
 * on the toolbar row (disconnected on unmount); no polling.
 */
export function useToolbarFit(ref: RefObject<HTMLElement | null>): number {
  return secondaryFit(useMeasuredWidth(ref));
}

/**
 * Expanded level: the compact graphic is laid out on a virtual stage big
 * enough for its boxes and mark, then scaled down uniformly so nothing
 * touches. The mark's rings are capped by the viewport height (vh), so the
 * stage it needs depends on it. Never enlarges.
 */
const BOX_HALF_WIDTH_PX = 69; // w-[8.6rem] / 2
const BOX_GAP_PX = 8;
const INNER_BOX_EDGE = 0.31; // the innermost box column sits at 19% / 81%

export function circuitDesignSize(viewportH: number): { width: number; height: number } {
  const vh = viewportH > 0 ? viewportH : 680;
  const ring = Math.min(420, 0.38 * vh);
  const orb = Math.min(220, 0.2 * vh);
  return {
    height: Math.ceil(Math.max(300, ring + 16, orb + 2 * 64 + 16)),
    width: Math.ceil(Math.max(560, (ring / 2 + BOX_HALF_WIDTH_PX + BOX_GAP_PX) / INNER_BOX_EDGE)),
  };
}

export function circuitFitScale(stageW: number, stageH: number, viewportH: number): number {
  if (!(stageW > 0) || !(stageH > 0)) return 1;
  const need = circuitDesignSize(viewportH);
  const scale = Math.min(1, stageH / need.height, stageW / need.width);
  return Math.max(0.3, Math.floor(scale * 1000) / 1000);
}

/**
 * Auto mode's large graphic: readout lines hide first (circuitReadoutLines).
 * When even a box with no readout lines cannot fit its slot, or the mark
 * would reach the boxes, the whole graphic scales down as one piece.
 * Large boxes need ~86px a slot (6 slots over 86% of the height); the mark's
 * rings and logo are capped by the viewport height.
 */
const LARGE_SLOT_PX = 86;
const LARGE_BOX_HALF_WIDTH_PX = 108; // w-[13.5rem] / 2
const LARGE_INNER_BOX_EDGE = 0.38; // the box columns sit at 12% / 88%

export function largeCircuitDesignSize(viewportH: number): { width: number; height: number } {
  const vh = viewportH > 0 ? viewportH : 680;
  const ring = Math.min(600, 0.52 * vh);
  const orb = Math.min(310, 0.27 * vh);
  return {
    height: Math.ceil(Math.max((LARGE_SLOT_PX * 6) / 0.86, ring + 16, orb + 2 * (64 + 50) + 16)),
    width: Math.ceil(
      Math.max(640, (ring / 2 + LARGE_BOX_HALF_WIDTH_PX + BOX_GAP_PX) / LARGE_INNER_BOX_EDGE),
    ),
  };
}

export function largeCircuitFitScale(stageW: number, stageH: number, viewportH: number): number {
  if (!(stageW > 0) || !(stageH > 0)) return 1;
  const need = largeCircuitDesignSize(viewportH);
  const scale = Math.min(1, stageH / need.height, stageW / need.width);
  return Math.max(0.3, Math.floor(scale * 1000) / 1000);
}

/** Below this the large cards' 12px text reads at under ~10px: the compact graphic is used instead when it fits larger. */
export const MIN_READABLE_SCALE = 0.8;
/** The fit scale moves in steps, so a panel that animates its height does not re-scale the graph on every frame. */
const SCALE_STEP = 0.02;

/**
 * Which presentation the circuit uses and at what scale. `fitted` is the scale the chosen presentation needs. The
 * large Auto graph falls back to the compact cards, wires and mark (the ones Manual Expanded uses) when it would
 * shrink below MIN_READABLE_SCALE and the compact graph fits larger, so a stage squeezed by open captions or
 * diagnostics stays readable. At full size nothing changes.
 */
export function circuitLayoutFor(
  large: boolean,
  fitted: number,
  stageW: number,
  stageH: number,
  viewportH: number,
): { large: boolean; scale: number } {
  const step = (v: number) => (v >= 1 ? 1 : Math.max(0.3, Math.floor(v / SCALE_STEP) * SCALE_STEP));
  if (large && fitted < MIN_READABLE_SCALE) {
    const compact = circuitFitScale(stageW, stageH, viewportH);
    if (compact > fitted) return { large: false, scale: step(compact) };
  }
  return { large, scale: step(fitted) };
}

/** One straight piece of a circuit wire, in px of the unscaled graphic, pointing toward the core. */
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

/**
 * The two pieces of each wire: card to the bend, bend to the core at (50%, 50%). The SVG draws the same path in a
 * 0-100 viewBox stretched to the graphic, so a point (x%, y%) is (x * W / 100, y * H / 100) here. The current is
 * drawn on these pieces with transforms only (compositor), never with stroke-dashoffset.
 */
export function wireSegments(
  nodes: ReadonlyArray<{ id: string; side: "left" | "right"; x: number; y: number }>,
  width: number,
  height: number,
): Array<{ id: string; segments: [WireSegment, WireSegment] }> {
  const px = (x: number, y: number) => [(x * width) / 100, (y * height) / 100] as const;
  const piece = (
    key: string,
    from: readonly [number, number],
    to: readonly [number, number],
    phase: number,
  ) => {
    const dx = to[0] - from[0];
    const dy = to[1] - from[1];
    return {
      key,
      left: Math.round(from[0] * 10) / 10,
      top: Math.round(from[1] * 10) / 10,
      length: Math.round(Math.hypot(dx, dy) * 10) / 10,
      angle: Math.round(((Math.atan2(dy, dx) * 180) / Math.PI) * 100) / 100,
      phase,
    };
  };
  return nodes.map((n) => {
    const start = px(n.side === "left" ? n.x + 5 : n.x - 5, n.y);
    const bend = px(n.side === "left" ? 34 : 66, n.y);
    const core = px(50, 50);
    const first = piece(`${n.id}-a`, start, bend, 0);
    const carry = Math.round((first.length % WIRE_PERIOD_PX) * 10) / 10;
    return { id: n.id, segments: [first, piece(`${n.id}-b`, bend, core, carry)] };
  });
}

/* Voice control bar widths in px, estimated from the rendered HUD chips at
   font-mono 10px, h-6, px-2. Below VOICE_LABELS_MIN_WIDTH the buttons show
   icons only (styles.css, the same width as a 48rem container). */
export const VOICE_LABELS_MIN_WIDTH = 768;
/** Never moves into More: mic chip, meter (~46), phase chip (~90), listen and speak buttons, the dial, Stop everything, the level switch. */
export const VOICE_FIXED_WIDTH = { labelled: 900, iconOnly: 560 };
/** Secondary tools in order: Voice flow, Voice settings, Diagnostics, Pipeline, Voice engine. */
export const VOICE_SECONDARY_WIDTHS = {
  labelled: [86, 104, 98, 82, 106],
  iconOnly: [30, 30, 30, 30, 30],
};

/** How many secondary voice tools fit in the bar; the rest go into More. */
export function voiceBarFit(width: number, count: number): number {
  const n = Math.max(0, Math.min(count, VOICE_SECONDARY_WIDTHS.labelled.length));
  if (!(width > 0)) return n;
  const labelled = width >= VOICE_LABELS_MIN_WIDTH;
  // Labelled bars wrap onto a second row (as they always have), so only an
  // icon-only bar that still runs out of room moves tools into More.
  if (labelled) return n;
  const widths = VOICE_SECONDARY_WIDTHS.iconOnly.slice(0, n);
  return toolbarFit(widths, width - VOICE_FIXED_WIDTH.iconOnly, MORE_WIDTH);
}

/**
 * The voice bar's error chip, with one owner per status. A fault the mic chip already states in the same words keeps
 * only the chip's Fix control; while a repair runs the chip shows what it is fixing instead of the stale fault; and a
 * download bar that is showing owns its running repair (percent and Cancel), so the chip steps back.
 */
export function voiceErrorChip(input: {
  error: string | null;
  micLine: string;
  repairRunning: boolean;
  downloadShown: boolean;
  fixable: boolean;
}): { show: boolean; text: string | null } {
  if (!input.error) return { show: false, text: null };
  if (input.repairRunning) return { show: !input.downloadShown, text: null };
  const text = input.error.trim() === input.micLine.trim() ? null : input.error;
  return { show: text !== null || input.fixable, text };
}

/** Measured width of an element, from one ResizeObserver; no polling. */
export function useMeasuredWidth(ref: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([entry]) => {
      const next = Math.round(entry?.contentRect.width ?? 0);
      setWidth((prev) => (prev === next ? prev : next));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return width;
}
