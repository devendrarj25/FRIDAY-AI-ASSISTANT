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
 *   1 Compact    — the live graphic, the last two caption lines.
 *   2 Expanded   — the graphic in the room left, the full caption box.
 *   3 Transcript — no graphic: the voice control bar and a centred transcript.
 *
 * `mainLayout` turns a mode, a level and the size of the window into the place
 * of the graphic and of the chat or caption box, for both modes with one rule.
 */
import { useEffect, useState, useSyncExternalStore, type RefObject } from "react";
import { HUD_MIN_H } from "./hud-layout";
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

/* ------------------------------------------------- where the parts of the main window stand */

/** Lengths of the main window in px at 16 px root text; a larger text size scales them. */
export const HUD_STATUS_H = 28;
/** One line of the chat or of the captions: the least a box keeps when other rows take its room. */
export const DOCK_LINE_H = 28;
/** The space between the graphic's panel and the caption box. The chat is docked right under its panel. */
export const VOICE_GAP = 8;

const remScale = (rem: number) => (rem > 0 ? rem / 16 : 1);

export type MainMode = "manual" | "auto";
export type MainLayoutInput = {
  mode: MainMode;
  level: ChatLevel;
  /** The room of the main window, in px. */
  w: number;
  h: number;
  /** The root font size in px. */
  rem: number;
  /** What stands over the graphic: the voice bar and its one notice row (0 in the chat). */
  top: number;
  /** The fixed rows of the box below: its header, and in the chat the composer with one line and the toolbar. */
  chrome: number;
  /** What the box needs with every row that is open now (an approval, a search) and one line of text. */
  need?: number;
};
export type MainLayout = {
  /** The panel the graphic stands in, from the top of the window. */
  stage: { h: number };
  hud: { x: number; y: number; w: number; h: number };
  status: { y: number; h: number };
  dock: { y: number; h: number };
  /** Level 3: the graphic is out of sight and stands still; it is never taken apart. */
  parked: boolean;
};

/** How tall the text of the box wants to be: Compact shows a few lines, Expanded about a third of the window. */
function dockWish(mode: MainMode, level: ChatLevel, h: number, s: number): number {
  if (mode === "auto") return level === 1 ? 60 * s : 0.36 * h;
  return level === 1 ? 120 * s : Math.min(352 * s, 0.34 * h);
}

/**
 * The one layout rule of the main window. The graphic keeps its least height first and the text gets the rest, so at
 * levels 1 and 2 the two can only share the room, never overlap: the graphic's box ends where the other one begins.
 * The box has one height per level and window size, whatever is typed or streamed into it.
 */
export function mainLayout(input: MainLayoutInput): MainLayout {
  const { mode, level } = input;
  const w = Math.max(0, input.w);
  const h = Math.max(0, input.h);
  const s = remScale(input.rem);
  const gap = mode === "auto" ? VOICE_GAP : 0;
  const top = Math.min(h, Math.max(0, input.top));
  const place = (dockH: number, statusH: number): MainLayout => {
    const dock = Math.round(Math.max(0, Math.min(h, dockH)));
    const edge = Math.max(top, h - dock - gap);
    const hudH = Math.max(0, edge - top - statusH);
    return {
      stage: { h: edge },
      hud: { x: 0, y: top, w, h: hudH },
      status: { y: top + hudH, h: Math.min(statusH, edge - top) },
      dock: { y: h - dock, h: dock },
      parked: false,
    };
  };
  if (level === 3) {
    // The graphic keeps the place it has at Expanded, so leaving this level builds nothing again.
    const behind = mainLayout({ ...input, level: 2 });
    const dockY = mode === "auto" ? Math.min(h, top + gap) : 0;
    return {
      ...behind,
      stage: { h: mode === "auto" ? top : 0 },
      dock: { y: dockY, h: h - dockY },
      parked: true,
    };
  }
  const line = DOCK_LINE_H * s;
  const least = input.chrome + line;
  const want = Math.max(input.chrome + dockWish(mode, level, h, s), input.need ?? 0, least);
  const hudMin = HUD_MIN_H * s;
  let statusH = Math.round(HUD_STATUS_H * s);
  let room = h - top - gap - statusH - hudMin;
  // On a very short window the row of numbers goes first, then the graphic gives way to one line of text.
  if (room < least) {
    room += statusH;
    statusH = 0;
  }
  // A row that is open (a question that waits for yes or no) is never cut: the graphic gives way to it.
  return place(Math.min(want, Math.max(room, least, input.need ?? 0)), statusH);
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
 * The voice bar is one row at every width. `items` are its controls with their measured widths; rank 0 never leaves the
 * bar (the microphone, the phase, Pause, Mute, Stop, the dial with Stop everything, the size switch), and of the others
 * the lowest rank stays longest. Returns the ids that go into More. Pure.
 */
export function barOverflow(
  items: ReadonlyArray<{ id: string; rank: number; width: number }>,
  available: number,
  gap: number,
  moreWidth: number,
): string[] {
  if (!(available > 0)) return [];
  const total = items.reduce((sum, item) => sum + item.width + gap, -gap);
  if (total <= available) return [];
  let used = moreWidth;
  for (const item of items) if (item.rank === 0) used += item.width + gap;
  const out: string[] = [];
  let full = false;
  for (const item of [...items].filter((i) => i.rank > 0).sort((a, b) => a.rank - b.rank)) {
    full ||= used + item.width + gap > available;
    if (full) out.push(item.id);
    else used += item.width + gap;
  }
  return out;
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
