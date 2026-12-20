import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  BUSY_CLASS,
  installInteractionPause,
  isTypingTarget,
} from "../../src/lib/friday/interaction-pause";

function fake() {
  const classes = new Set<string>();
  const handlers = new Map<string, (e: Event) => void>();
  const timers = new Map<number, { fn: () => void; ms: number }>();
  let id = 0;
  const env = {
    root: {
      classList: {
        add: (c: string) => void classes.add(c),
        remove: (c: string) => void classes.delete(c),
      },
    },
    target: {
      addEventListener: (t: string, fn: (e: Event) => void) => void handlers.set(t, fn),
      removeEventListener: (t: string) => void handlers.delete(t),
    },
    setTimer: (fn: () => void, ms: number) => {
      timers.set(++id, { fn, ms });
      return id;
    },
    clearTimer: (h: unknown) => void timers.delete(h as number),
  };
  return { env, classes, handlers, timers };
}

describe("interaction pause", () => {
  it("knows which targets are text entry", () => {
    expect(isTypingTarget({ tagName: "TEXTAREA" })).toBe(true);
    expect(isTypingTarget({ tagName: "INPUT" })).toBe(true);
    expect(isTypingTarget({ tagName: "DIV", isContentEditable: true })).toBe(true);
    expect(isTypingTarget({ tagName: "BUTTON" })).toBe(false);
    expect(isTypingTarget(null)).toBe(false);
  });

  it("holds while typing, ignores other keys, and resumes by itself", () => {
    const f = fake();
    const off = installInteractionPause(f.env);
    f.handlers.get("keydown")?.({ target: { tagName: "BUTTON" } } as unknown as Event);
    expect(f.classes.has(BUSY_CLASS)).toBe(false);
    f.handlers.get("keydown")?.({ target: { tagName: "TEXTAREA" } } as unknown as Event);
    expect(f.classes.has(BUSY_CLASS)).toBe(true);
    f.handlers.get("keydown")?.({ target: { tagName: "TEXTAREA" } } as unknown as Event);
    expect(f.timers.size).toBe(1); // one timer, restarted
    [...f.timers.values()][0]?.fn();
    expect(f.classes.has(BUSY_CLASS)).toBe(false);
    off();
    expect(f.handlers.size).toBe(0);
  });

  it("holds while scrolling and cleans up on removal", () => {
    const f = fake();
    const off = installInteractionPause(f.env);
    f.handlers.get("wheel")?.({} as Event);
    expect(f.classes.has(BUSY_CLASS)).toBe(true);
    off();
    expect(f.classes.has(BUSY_CLASS)).toBe(false);
    expect(f.timers.size).toBe(0);
    expect(f.handlers.size).toBe(0);
  });

  it("holds only for the owner's scrolling, never for a scroll that code makes", () => {
    const f = fake();
    const off = installInteractionPause(f.env);
    // The fake keeps fired timers; firing one here also drops it, as the real timer does.
    const fire = () => {
      const last = [...f.timers.entries()].at(-1);
      if (!last) throw new Error("no timer");
      f.timers.delete(last[0]);
      last[1].fn();
      return last[1].ms;
    };
    // Captions and the chat follow each new line by setting scrollTop: that fires `scroll`, which is not listened to,
    // so the HUD never freezes while FRIDAY speaks or streams.
    expect(f.handlers.has("scroll")).toBe(false);
    expect([...f.handlers.keys()].sort()).toEqual(["keydown", "touchmove", "wheel"]);
    f.handlers.get("touchmove")?.({} as Event);
    expect(f.classes.has(BUSY_CLASS)).toBe(true);
    expect(fire()).toBe(350);
    expect(f.classes.has(BUSY_CLASS)).toBe(false);
    // The scroll keys hold outside a field, briefly (the scroll pause, not the typing pause).
    f.handlers.get("keydown")?.({
      key: "PageDown",
      target: { tagName: "DIV" },
    } as unknown as Event);
    expect(f.classes.has(BUSY_CLASS)).toBe(true);
    expect(fire()).toBe(350);
    f.handlers.get("keydown")?.({ key: "a", target: { tagName: "DIV" } } as unknown as Event);
    expect(f.classes.has(BUSY_CLASS)).toBe(false);
    off();
    expect(f.timers.size).toBe(0);
  });

  it("is wired in the shell and styled in the sheet", () => {
    const read = (p: string) => readFileSync(resolve(process.cwd(), p), "utf8");
    expect(read("src/components/friday/AppShell.tsx")).toContain("installInteractionPause()");
    const css = read("src/styles.css");
    // Only the ambient light under the glass holds still while typing or scrolling: no selector reaches every element.
    expect(css).not.toMatch(/html\.friday-busy\s*(\*|,|\{)/);
    expect(css).toMatch(
      /html\.friday-busy body::before \{\s*animation-play-state: paused !important;\s*\}/,
    );
    // The HUD never freezes on a wheel step, a click or a keystroke: no busy rule names any of its loops.
    const busy = css.match(/html\.friday-busy[^{]*\{/g) ?? [];
    expect(busy).toEqual(["html.friday-busy body::before {"]);
    for (const hud of [
      ".orb-breathe",
      ".orb-spin-slow",
      ".orb-spin-rev",
      ".orb-halo",
      ".orb-sweep",
      ".pulse-dot",
      ".circuit-flow",
      ".circuit-live",
      ".circuit-flicker",
      ".node-glow",
      ".typing-dot",
      ".animate-spin",
    ])
      expect(css).not.toContain(`html.friday-busy ${hud}`);
  });
});
