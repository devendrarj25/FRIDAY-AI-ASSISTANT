/**
 * Manual chat levels: Compact (1), Expanded (2), Full chat (3). Pure rules
 * plus the shared store with an injected reader/writer — no window, no date.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  CHAT_LEVEL_KEY,
  COMPACT_MESSAGE_COUNT,
  DEFAULT_CHAT_LEVEL,
  circuitDesignSize,
  circuitFitScale,
  clampChatLevel,
  createChatLevelStore,
  followsLatest,
  isTypingTarget,
  CAPTION_DROP_OF_ORB,
  CARD_GAP_PX,
  COMPACT_CARD,
  LARGE_CARD,
  STAGE_SETTLE_MS,
  compactCardPx,
  compactCardRows,
  circuitLayoutFor,
  compactDenseAt,
  compactFit,
  createSettledSize,
  largeCardPx,
  largeCardRows,
  largeReadoutLinesAt,
  orbBoxPx,
  largeCircuitDesignSize,
  largeCircuitFitScale,
  levelForKey,
  levelIO,
  nextChatLevel,
  previousChatLevel,
  secondaryFit,
  toolbarFit,
  visibleMessages,
  VOICE_FIXED_WIDTH,
  VOICE_LEVEL_KEY,
  VOICE_LEVEL_LABELS,
  voiceBarFit,
  voiceDisplayLevel,
  type ChatLevel,
} from "../../src/lib/friday/chat-level";

const key = (over: Partial<Parameters<typeof levelForKey>[0]>) => ({
  altKey: true,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  key: "1",
  ...over,
});

describe("chat level rules", () => {
  it("defaults to Compact under its own versioned key", () => {
    expect(DEFAULT_CHAT_LEVEL).toBe(1);
    expect(CHAT_LEVEL_KEY).toBe("friday.chat.level.v1");
  });

  it("clamps every stored value to 1, 2 or 3", () => {
    expect(clampChatLevel(1)).toBe(1);
    expect(clampChatLevel(2)).toBe(2);
    expect(clampChatLevel(3)).toBe(3);
    expect(clampChatLevel("2")).toBe(2);
    for (const bad of [
      0,
      4,
      -1,
      2.5,
      NaN,
      Infinity,
      "",
      "x",
      "3x",
      null,
      undefined,
      {},
      [2],
      true,
    ]) {
      expect(clampChatLevel(bad)).toBe(1);
    }
  });

  it("steps next and previous without wrapping", () => {
    expect(nextChatLevel(1)).toBe(2);
    expect(nextChatLevel(2)).toBe(3);
    expect(nextChatLevel(3)).toBe(3);
    expect(previousChatLevel(3)).toBe(2);
    expect(previousChatLevel(2)).toBe(1);
    expect(previousChatLevel(1)).toBe(1);
    expect(nextChatLevel(9 as ChatLevel)).toBe(2);
  });

  it("shows the last four at Compact, everything at Expanded, Full chat and in a search", () => {
    const list = Array.from({ length: 500 }, (_, i) => i);
    expect(visibleMessages(list, 1, false)).toEqual([496, 497, 498, 499]);
    expect(visibleMessages(list, 1, false)).toHaveLength(COMPACT_MESSAGE_COUNT);
    expect(visibleMessages(list, 2, false)).toHaveLength(500);
    expect(visibleMessages(list, 3, false)).toHaveLength(500);
    expect(visibleMessages(list, 1, true)).toHaveLength(500);
    expect(visibleMessages([], 1, false)).toEqual([]);
  });

  it("maps only Alt+1/2/3 to a level, never Ctrl or Shift combinations", () => {
    expect(levelForKey(key({ key: "1" }))).toBe(1);
    expect(levelForKey(key({ key: "2" }))).toBe(2);
    expect(levelForKey(key({ key: "¡", code: "Digit3" }))).toBe(3);
    expect(levelForKey(key({ key: "4" }))).toBeNull();
    expect(levelForKey(key({ altKey: false }))).toBeNull();
    expect(levelForKey(key({ ctrlKey: true }))).toBeNull();
    expect(levelForKey(key({ shiftKey: true }))).toBeNull();
    expect(levelForKey(key({ metaKey: true }))).toBeNull();
    expect(levelForKey(key({ key: " ", code: "Space" }))).toBeNull();
  });
});

describe("chat level store", () => {
  const io = (initial: unknown) => {
    const writes: ChatLevel[] = [];
    let stored = initial;
    return {
      writes,
      io: {
        read: () => stored,
        write: (level: ChatLevel) => {
          stored = level;
          writes.push(level);
        },
      },
    };
  };

  it("loads the remembered level, so it survives a restart", () => {
    const disk = io(3);
    expect(createChatLevelStore(disk.io).getSnapshot()).toBe(3);
    const first = io(1);
    const store = createChatLevelStore(first.io);
    store.set(2);
    // A new store on the same storage is the next app start.
    expect(createChatLevelStore(first.io).getSnapshot()).toBe(2);
  });

  it("falls back to Compact on a corrupt value or a reader that throws", () => {
    expect(createChatLevelStore(io("{broken").io).getSnapshot()).toBe(1);
    expect(createChatLevelStore(io({ level: 3 }).io).getSnapshot()).toBe(1);
    const throwing = createChatLevelStore({
      read: () => {
        throw new Error("corrupt");
      },
      write: () => undefined,
    });
    expect(throwing.getSnapshot()).toBe(1);
  });

  it("notifies subscribers once per real change and writes only real changes", () => {
    const disk = io(null);
    const store = createChatLevelStore(disk.io);
    let calls = 0;
    const off = store.subscribe(() => (calls += 1));
    store.set(1);
    expect(calls).toBe(0);
    store.next();
    store.next();
    store.next();
    expect(store.getSnapshot()).toBe(3);
    store.previous();
    store.set("bogus");
    expect(store.getSnapshot()).toBe(1);
    expect(disk.writes).toEqual([2, 3, 2, 1]);
    expect(calls).toBe(4);
    off();
    store.set(3);
    expect(calls).toBe(4);
    expect(store.getServerSnapshot()).toBe(1);
  });
});

describe("transcript follows the newest message only when it should", () => {
  it("keeps following at the bottom, stops when the owner scrolls up", () => {
    const prev = { first: "a", last: "b", lastRole: "friday" };
    expect(followsLatest(true, prev, { ...prev, last: "c" })).toBe(true);
    expect(followsLatest(false, prev, { ...prev, last: "c", lastRole: "friday" })).toBe(false);
    expect(followsLatest(false, prev, prev)).toBe(false);
  });

  it("jumps for a sent message or a different conversation", () => {
    const prev = { first: "a", last: "b", lastRole: "friday" };
    expect(followsLatest(false, prev, { first: "a", last: "u1", lastRole: "user" })).toBe(true);
    expect(followsLatest(false, prev, { first: "z", last: "y", lastRole: "friday" })).toBe(true);
  });
});

describe("toolbar overflow decision", () => {
  it("keeps everything when it fits and reserves room for More otherwise", () => {
    expect(toolbarFit([50, 50, 50], 150, 30)).toBe(3);
    expect(toolbarFit([50, 50, 50], 149, 30)).toBe(2);
    expect(toolbarFit([50, 50, 50], 79, 30)).toBe(0);
    expect(toolbarFit([], 0, 30)).toBe(0);
  });

  it("shows every secondary button on a wide chat and moves the last ones first", () => {
    expect(secondaryFit(0)).toBe(4);
    expect(secondaryFit(1000)).toBe(4);
    // With labels on, everything fits, so labels never push a button into More.
    expect(secondaryFit(752)).toBe(4);
    const narrow = secondaryFit(360);
    expect(narrow).toBeLessThan(4);
    expect(narrow).toBeGreaterThanOrEqual(0);
    // Within one label mode, a wider toolbar never shows fewer buttons.
    for (const [from, to] of [
      [200, 751],
      [752, 1400],
    ] as const) {
      let last = secondaryFit(from);
      for (let w = from; w <= to; w += 7) {
        expect(secondaryFit(w)).toBeGreaterThanOrEqual(last);
        last = secondaryFit(w);
      }
    }
  });
});

describe("Expanded graphic scale", () => {
  it("never enlarges and is 1 when the stage is big enough", () => {
    expect(circuitFitScale(0, 0, 680)).toBe(1);
    expect(circuitFitScale(2000, 2000, 680)).toBe(1);
    const need = circuitDesignSize(680);
    expect(circuitFitScale(need.width, need.height, 680)).toBe(1);
  });

  it("scales down with the shorter side and keeps the scaled graphic inside the stage", () => {
    for (const [w, h, vh] of [
      [900, 220, 680],
      [1000, 180, 680],
      [600, 400, 1080],
      [1200, 260, 1440],
    ] as const) {
      const scale = circuitFitScale(w, h, vh);
      const need = circuitDesignSize(vh);
      expect(scale).toBeLessThan(1);
      expect(need.height * scale).toBeLessThanOrEqual(h + 0.5);
      expect(need.width * scale).toBeLessThanOrEqual(w + 0.5);
    }
  });

  it("needs room for seven box rows and the vh-capped mark", () => {
    // 7 boxes per side spread evenly, each a measured card with clear space between and inside the edges.
    for (const dense of [false, true]) {
      const h = circuitDesignSize(680, dense).height;
      const card = compactCardPx(dense);
      expect((h - 2 * (card / 2 + 4)) / 6).toBeGreaterThanOrEqual(card + COMPACT_CARD.gap);
    }
    const tall = circuitDesignSize(1600);
    expect(tall.height).toBeGreaterThanOrEqual(420 + 16);
  });
});

const noOverlap = (centres: number[], card: number, h: number) => {
  for (let i = 1; i < centres.length; i++)
    if ((centres[i] as number) - (centres[i - 1] as number) < card + COMPACT_CARD.gap - 0.01)
      return false;
  return (
    (centres[0] as number) - card / 2 >= 3.99 && h - ((centres.at(-1) as number) + card / 2) >= 3.99
  );
};

describe("the graph's cards never overlap", () => {
  it("measures each card once, from the same rem lengths the cards use", () => {
    expect(largeCardPx(0)).toBe(LARGE_CARD.base);
    expect(largeCardPx(1)).toBe(LARGE_CARD.oneLineBase + LARGE_CARD.block + LARGE_CARD.line);
    expect(largeCardPx(2, 20)).toBeCloseTo(
      ((LARGE_CARD.oneLineBase + LARGE_CARD.block + 2 * LARGE_CARD.line) * 20) / 16,
    );
    // The measured numbers (Chromium, 16 px root): a card never measures taller than its budget.
    expect(LARGE_CARD).toEqual({ base: 93, oneLineBase: 78, block: 7, line: 17 });
    expect(COMPACT_CARD).toEqual({ twoLine: 70, oneLine: 52, gap: 6 });
    // The classes those numbers were measured on.
    const circuit = readFileSync(
      resolve(process.cwd(), "src/components/friday/NeuralCircuit.tsx"),
      "utf8",
    );
    for (const cls of [
      '"w-[13.5rem] px-2.5 py-2"',
      '"w-[8.6rem] px-2 py-1.5"',
      "text-[0.75rem] leading-tight",
    ])
      expect(circuit).toContain(cls);
    expect(circuit).toContain('"line-clamp-1 break-words font-mono leading-tight"');
    expect(circuit).toContain("dense || (large && maxDetails > 0)");
    expect(compactCardPx(true)).toBe(COMPACT_CARD.oneLine);
    expect(compactCardPx(false)).toBe(COMPACT_CARD.twoLine);
  });

  it("keeps the compact cards apart at every stage height, in both variants (the voice Expanded stage)", () => {
    for (const vh of [680, 768, 1080, 1440])
      for (const stageH of [180, 260, 320, 386, 420, 520, 788, 1000])
        for (const stageW of [700, 1200, 1642]) {
          const { scale, dense } = compactFit(stageW, stageH, vh);
          const frameH = stageH / scale;
          const card = compactCardPx(dense);
          // Laid out on the unscaled frame, the cards and their edges stay apart.
          const centres = compactCardRows(frameH, dense).map((y) => (y / 100) * frameH);
          expect(noOverlap(centres, card, frameH), `${stageW}x${stageH}@${vh}`).toBe(true);
          expect(circuitLayoutFor(false, scale, stageW, stageH, vh, 16, true).dense).toBe(
            dense && frameH < 7 * COMPACT_CARD.twoLine + 6 * COMPACT_CARD.gap + 8,
          );
          // The orb, its tracery and the caption fit too.
          expect(circuitDesignSize(vh, dense).height * scale).toBeLessThanOrEqual(stageH + 0.5);
        }
  });

  it("uses the dense one-line cards only when two-line cards would shrink below the readable scale", () => {
    // A roomy fitted stage keeps two-line cards.
    expect(compactFit(1642, 520, 1080).dense).toBe(false);
    // The voice Expanded stage on a 1080p window: two-line cards would read at 0.72, dense ones at 0.88.
    const expanded = compactFit(1642, 386, 1080);
    expect(expanded.dense).toBe(true);
    expect(expanded.scale).toBeGreaterThanOrEqual(0.88);
    // A 768 px window with captions open: the dense cards keep the graph larger.
    const short = compactFit(1642, 260, 768);
    expect(short.dense).toBe(true);
    expect(short.scale).toBeGreaterThan(circuitFitScale(1642, 260, 768, false));
    // Not fitted (Compact chat, fixed 13% pitch): dense whenever two-line cards would touch at scale 1.
    expect(compactDenseAt(300)).toBe(true);
    expect(compactDenseAt(752)).toBe(false);
    for (const h of [400, 500, 600, 752, 900]) {
      const card = compactCardPx(compactDenseAt(h));
      if (h * 0.13 >= compactCardPx(true) + COMPACT_CARD.gap)
        expect(h * 0.13, `${h}`).toBeGreaterThanOrEqual(card + COMPACT_CARD.gap);
    }
  });

  it("places the large cards evenly inside the stage with clear space at every height", () => {
    for (const vh of [768, 1080, 1440])
      for (const stageH of [520, 600, 700, 788, 900, 1000, 1200]) {
        const lines = largeReadoutLinesAt(stageH);
        const fit = lines === 0 ? largeCircuitFitScale(1600, stageH, vh) : 1;
        const frameH = stageH / Math.max(0.3, fit);
        const card = largeCardPx(lines);
        const centres = largeCardRows(frameH, lines).map((y) => (y / 100) * frameH);
        expect(centres).toHaveLength(7);
        for (let i = 1; i < 7; i++)
          expect(
            (centres[i] as number) - (centres[i - 1] as number),
            `${stageH}@${vh}`,
          ).toBeGreaterThanOrEqual(card + CARD_GAP_PX - 0.01);
        expect((centres[0] as number) - card / 2).toBeGreaterThanOrEqual(3.99);
        expect(frameH - ((centres[6] as number) + card / 2)).toBeGreaterThanOrEqual(3.99);
      }
    // The owner's 1080p voice stage (788 px) keeps at least one readout line, and a tall one shows more.
    expect(largeReadoutLinesAt(788)).toBeGreaterThanOrEqual(1);
    expect(largeReadoutLinesAt(1000)).toBeGreaterThan(largeReadoutLinesAt(788));
  });

  it("sizes the stage for the bigger mark and the caption under it", () => {
    for (const vh of [680, 1080, 1440]) {
      for (const large of [false, true]) {
        const orb = orbBoxPx(vh, large);
        const need = large ? largeCircuitDesignSize(vh) : circuitDesignSize(vh);
        // The tracery and the caption below the centre, mirrored above it.
        expect(need.height / 2).toBeGreaterThanOrEqual(orb * CAPTION_DROP_OF_ORB + 8 + 56);
      }
    }
    expect(orbBoxPx(1080, true)).toBeCloseTo(442.8);
    expect(orbBoxPx(2000, true)).toBe(470);
    expect(orbBoxPx(1080, false)).toBe(324);
  });
});

describe("the stage size settles before the graph lays out", () => {
  it("lays out once for a caption box that animates its height, and at once for the first size", () => {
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
    // Ten frames of a 260 ms height transition.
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
    const circuit = readFileSync(
      resolve(process.cwd(), "src/components/friday/NeuralCircuit.tsx"),
      "utf8",
    );
    expect(circuit).toContain("createSettledSize<StageSize>(");
    expect(circuit).toContain("settled.push({");
    expect(circuit).toContain("settled.stop();");
  });
});

describe("voice window level", () => {
  it("is saved under its own key, separate from the chat level", () => {
    expect(VOICE_LEVEL_KEY).toBe("friday.voice.level.v1");
    expect(VOICE_LEVEL_KEY).not.toBe(CHAT_LEVEL_KEY);
    expect(VOICE_LEVEL_LABELS).toEqual({ 1: "Compact", 2: "Expanded", 3: "Transcript" });
    // Server render: no window, nothing is read.
    expect(levelIO(VOICE_LEVEL_KEY).read()).toBeNull();
  });

  it("keeps the two stores independent on shared storage", () => {
    const disk = new Map<string, unknown>();
    const io = (key: string) => ({
      read: () => disk.get(key),
      write: (level: ChatLevel) => void disk.set(key, level),
    });
    const chat = createChatLevelStore(io(CHAT_LEVEL_KEY));
    const voice = createChatLevelStore(io(VOICE_LEVEL_KEY));
    voice.set(3);
    expect(chat.getSnapshot()).toBe(1);
    chat.set(2);
    expect(createChatLevelStore(io(VOICE_LEVEL_KEY)).getSnapshot()).toBe(3);
    expect(createChatLevelStore(io(CHAT_LEVEL_KEY)).getSnapshot()).toBe(2);
    disk.set(VOICE_LEVEL_KEY, "garbage");
    expect(createChatLevelStore(io(VOICE_LEVEL_KEY)).getSnapshot()).toBe(1);
  });

  it("lets FRIDAY lift Compact to Expanded for a moment, never out of Transcript", () => {
    expect(voiceDisplayLevel(1, false)).toBe(1);
    expect(voiceDisplayLevel(1, true)).toBe(2);
    expect(voiceDisplayLevel(2, false)).toBe(2);
    expect(voiceDisplayLevel(2, true)).toBe(2);
    expect(voiceDisplayLevel(3, false)).toBe(3);
    expect(voiceDisplayLevel(3, true)).toBe(3);
  });

  it("never takes Alt+digit from a text field", () => {
    expect(isTypingTarget({ tagName: "INPUT" })).toBe(true);
    expect(isTypingTarget({ tagName: "TEXTAREA" })).toBe(true);
    expect(isTypingTarget({ tagName: "SELECT" })).toBe(true);
    expect(isTypingTarget({ tagName: "DIV", isContentEditable: true })).toBe(true);
    expect(isTypingTarget({ tagName: "BUTTON" })).toBe(false);
    expect(isTypingTarget(null)).toBe(false);
    expect(isTypingTarget({})).toBe(false);
  });

  it("moves voice tools into More only when an icon-only bar runs out of room", () => {
    expect(voiceBarFit(0, 4)).toBe(4);
    expect(voiceBarFit(1200, 4)).toBe(4);
    expect(voiceBarFit(768, 2)).toBe(2);
    expect(voiceBarFit(700, 4)).toBe(4);
    expect(voiceBarFit(480, 4)).toBeLessThan(4);
    expect(voiceBarFit(300, 4)).toBe(0);
    // Meter and phase chip are fixed: 560 px reserved, so 4 tools need 560 + 120 px.
    expect(VOICE_FIXED_WIDTH.iconOnly).toBe(560);
    expect(voiceBarFit(679, 4)).toBeLessThan(4);
    expect(voiceBarFit(700, 4)).toBe(4);
    let last = voiceBarFit(300, 4);
    for (let w = 300; w < 768; w += 9) {
      expect(voiceBarFit(w, 4)).toBeGreaterThanOrEqual(last);
      last = voiceBarFit(w, 4);
    }
  });

  it("scales Auto's large graphic only when a bare box cannot fit, keeping it inside the stage", () => {
    const need = largeCircuitDesignSize(680);
    // Six slots of 86px over 86% of the height.
    expect(need.height).toBeGreaterThanOrEqual(600);
    expect(largeCircuitFitScale(need.width, need.height, 680)).toBe(1);
    expect(largeCircuitFitScale(2000, 1200, 680)).toBe(1);
    expect(largeCircuitFitScale(0, 0, 680)).toBe(1);
    for (const [w, h, vh] of [
      [1000, 260, 680],
      [900, 420, 680],
      [700, 500, 1080],
    ] as const) {
      const scale = largeCircuitFitScale(w, h, vh);
      const size = largeCircuitDesignSize(vh);
      expect(scale).toBeLessThan(1);
      expect(size.height * scale).toBeLessThanOrEqual(h + 0.5);
      expect(size.width * scale).toBeLessThanOrEqual(w + 0.5);
    }
  });
});
