/**
 * Where the parts of the main window stand (chat-level.ts mainLayout): one rule for Chat and Voice. Swept over every
 * window from the smallest FRIDAY allows to a large monitor, at four text sizes: the graphic and the box under it never
 * share a pixel, the graphic keeps its least height, and nothing the owner types changes the box.
 */
import { describe, expect, it } from "vitest";
import {
  barOverflow,
  DOCK_LINE_H,
  HUD_STATUS_H,
  mainLayout,
  VOICE_GAP,
  type ChatLevel,
  type MainMode,
} from "../../src/lib/friday/chat-level";
import { partsAt } from "../../src/components/friday/main-frame";
import { HUD_MIN_H, hudLayout, MIN_SCALE } from "../../src/lib/friday/hud-layout";

const MODES: MainMode[] = ["manual", "auto"];
/** The fixed rows as they are measured in the app at 16 px root text. */
const rows = (mode: MainMode, rem: number) => {
  const s = rem / 16;
  return mode === "auto" ? { top: 45 * s, chrome: 36 * s } : { top: 0, chrome: 145 * s };
};
const at = (mode: MainMode, level: ChatLevel, w: number, h: number, rem = 16, more = {}) =>
  mainLayout({ mode, level, w, h, rem, ...rows(mode, rem), ...more });

describe("the main window's one layout rule", () => {
  it("never lets the graphic and the box meet, and loses no room between them", () => {
    for (const mode of MODES)
      for (const level of [1, 2] as const)
        for (const rem of [14, 16, 18, 20])
          for (let w = 900; w <= 2600; w += 340)
            for (let h = 420; h <= 1400; h += 35) {
              const l = at(mode, level, w, h, rem);
              const name = `${mode} ${level} ${w}x${h} @${rem}`;
              const gap = mode === "auto" ? VOICE_GAP : 0;
              expect(l.hud.y + l.hud.h, name).toBeLessThanOrEqual(l.dock.y - gap);
              expect(l.status.y, name).toBe(l.hud.y + l.hud.h);
              expect(l.status.y + l.status.h, name).toBeLessThanOrEqual(l.dock.y - gap + 0.01);
              expect(l.stage.h, name).toBeCloseTo(l.dock.y - gap, 5);
              expect(l.dock.y + l.dock.h, name).toBe(h);
              expect(l.hud.w, name).toBe(w);
              expect(l.parked, name).toBe(false);
              // One line of text always stands.
              expect(l.dock.h, name).toBeGreaterThanOrEqual(
                Math.floor(rows(mode, rem).chrome + (DOCK_LINE_H * rem) / 16),
              );
            }
  });

  it("keeps the graphic's least height wherever the window has room for it and one line of text", () => {
    for (const mode of MODES)
      for (const level of [1, 2] as const)
        for (const rem of [14, 16, 18, 20])
          for (let h = 420; h <= 1400; h += 20) {
            const s = rem / 16;
            const { top, chrome } = rows(mode, rem);
            const needs = top + chrome + (DOCK_LINE_H + HUD_MIN_H) * s + VOICE_GAP;
            if (h < needs) continue;
            const l = at(mode, level, 1200, h, rem);
            expect(l.hud.h, `${mode} ${level} ${h} @${rem}`).toBeGreaterThanOrEqual(
              HUD_MIN_H * s - 1,
            );
          }
  });

  it("gives the graphic a box in which it reads, from the smallest window to a large monitor", () => {
    // The room of the main window at 960 x 600, 1080 x 680, 1366 x 768, 1440 x 900, 1920 x 1080 and 2560 x 1440.
    for (const [w, h] of [
      [934, 505],
      [978, 585],
      [1088, 673],
      [1162, 805],
      [1642, 985],
      [2282, 1345],
    ] as const)
      for (const mode of MODES)
        for (const level of [1, 2] as const) {
          const l = at(mode, level, w, h);
          const hud = hudLayout(l.hud.w, l.hud.h);
          expect(hud.scale, `${mode} ${level} ${w}x${h}`).toBeGreaterThanOrEqual(MIN_SCALE);
        }
  });

  it("gives Expanded more text and the graphic less, and Compact the other way round", () => {
    for (const mode of MODES) {
      const compact = at(mode, 1, 1600, 1000);
      const expanded = at(mode, 2, 1600, 1000);
      expect(expanded.dock.h).toBeGreaterThan(compact.dock.h + 100);
      expect(expanded.hud.h).toBeLessThan(compact.hud.h - 100);
    }
  });

  it("covers the graphic at level 3 and keeps its place, so coming back lays nothing out", () => {
    const chat = at("manual", 3, 1600, 1000);
    expect(chat).toMatchObject({ parked: true, stage: { h: 0 }, dock: { y: 0, h: 1000 } });
    expect(chat.hud).toEqual(at("manual", 2, 1600, 1000).hud);
    const voice = at("auto", 3, 1600, 1000);
    // The voice bar stays over the transcript.
    expect(voice.stage.h).toBe(45);
    expect(voice.dock).toEqual({ y: 45 + VOICE_GAP, h: 1000 - 45 - VOICE_GAP });
    expect(voice.parked).toBe(true);
  });

  it("does not move for rows that take their room from the text, and gives way to one that must be seen", () => {
    const quiet = at("manual", 1, 1200, 760);
    // A search row and two rows of chips: the transcript is 120 px, they fit in it.
    expect(at("manual", 1, 1200, 760, 16, { need: 145 + 90 })).toEqual(quiet);
    const asked = at("manual", 1, 1200, 760, 16, { need: 145 + 220 });
    expect(asked.dock.h).toBe(365);
    // Even where that costs the graphic its least height: a question is never cut off.
    const small = at("manual", 1, 900, 420, 16, { need: 380 });
    expect(small.dock.h).toBe(380);
    expect(small.hud.h).toBeGreaterThanOrEqual(0);
  });

  it("drops the row of numbers first on a very short window", () => {
    expect(at("manual", 1, 1200, 760).status.h).toBe(HUD_STATUS_H);
    expect(at("manual", 1, 1200, 310).status.h).toBe(0);
  });
});

describe("the voice bar is one row at every width", () => {
  const items = [
    { id: "mic", rank: 0, width: 120 },
    { id: "pause", rank: 0, width: 110 },
    { id: "hands", rank: 2, width: 100 },
    { id: "mode", rank: 4, width: 80 },
    { id: "flow", rank: 15, width: 90 },
  ];
  it("keeps everything while it fits, then moves the highest ranks into More", () => {
    const all = 120 + 110 + 100 + 80 + 90 + 4 * 6;
    expect(barOverflow(items, all, 6, 34)).toEqual([]);
    expect(barOverflow(items, all - 1, 6, 34)).toEqual(["flow"]);
    expect(barOverflow(items, 390, 6, 34)).toEqual(["mode", "flow"]);
    expect(barOverflow(items, 0, 6, 34)).toEqual([]);
  });
  it("never moves a rank 0 control, however narrow, and a later one never jumps over an earlier one", () => {
    for (let w = 40; w < 600; w += 7) {
      const out = barOverflow(items, w, 6, 34);
      expect(out).not.toContain("mic");
      expect(out).not.toContain("pause");
      const ranked = ["hands", "mode", "flow"];
      const first = ranked.findIndex((id) => out.includes(id));
      if (first >= 0) expect(out).toEqual(ranked.slice(first));
    }
  });
});

describe("the way from one voice size to the next", () => {
  // Measured in the app: the strip is 41 px, the composer 67; the transcript has no strip over the captions but one
  // under the composer, so its rows need as much.
  const top = 52;
  const chromes = [43, 110] as const;
  const measured = {
    1: { top, chrome: 43, need: 71, measuredAt: 1, chromes },
    2: { top, chrome: 110, need: 138, measuredAt: 2, chromes },
    3: { top, chrome: 69, need: 138, measuredAt: 3, chromes },
  } as const;
  const place = (level: ChatLevel, from: ChatLevel) =>
    mainLayout({
      mode: "auto",
      level,
      w: 1090,
      h: 690,
      rem: 16,
      ...partsAt(measured[from], level),
    });

  it("aims at the place the box will have there, so it moves once and not twice", () => {
    for (const from of [1, 2, 3] as const)
      for (const to of [1, 2] as const)
        expect(place(to, from), `${from}->${to}`).toEqual(place(to, to));
  });
  it("leaves the graphic where it is behind the transcript", () => {
    expect(place(3, 2).hud).toEqual(place(2, 2).hud);
    expect(place(3, 3).hud).toEqual(place(2, 2).hud);
  });
  it("keeps the room of a row that is open, and changes nothing in the chat, whose rows are the same at every size", () => {
    const tall = { ...measured[3], need: measured[3].need + 300 };
    expect(partsAt(tall, 2).need).toBe(138 + 300 + 41);
    const chat = { top: 0, chrome: 157, need: 420 };
    expect(partsAt(chat, 1)).toBe(chat);
  });
});
