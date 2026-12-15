/**
 * Idle auto-end and quiet hours inside Auto (no microphone, speaker, model, network or real clock):
 *
 *  - the pure pieces (the last-activity time, the warning and end lines, the wake-line plan) in voice-timing-model;
 *  - the Auto controller on a freshly loaded store with a fake clock: Off by default, one warning, then it ends only the
 *    Auto session; speech, a running task or a reply keeps it going; Mute, pause and Stop everything win; quiet hours keep
 *    the warning and the wake answer off the speaker while the captions stay.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  IDLE_WARN_SEC,
  idleActivityAt,
  idleEndLine,
  idleWarnLine,
  wakeLinePlan,
} from "../../src/components/friday/settings/voice-timing-model";

const root = resolve(import.meta.dirname, "../..");
const modeSource = readFileSync(resolve(root, "src/lib/friday/assistant-mode.ts"), "utf8").replace(
  /\r\n/g,
  "\n",
);
const START = 1_700_000_000_000;

describe("idle activity and lines (pure)", () => {
  const base = { now: START, floorAt: 100, lastOwnerAt: 0, lastHeardAt: 0, lastSpokenAt: null };

  it("takes the newest sign of life, and now while anything is busy", () => {
    expect(idleActivityAt({ ...base, busy: false })).toBe(100);
    expect(
      idleActivityAt({
        ...base,
        lastOwnerAt: 500,
        lastHeardAt: 900,
        lastSpokenAt: 700,
        busy: false,
      }),
    ).toBe(900);
    expect(idleActivityAt({ ...base, lastSpokenAt: 1200, busy: false })).toBe(1200);
    expect(idleActivityAt({ ...base, busy: true })).toBe(START);
  });

  it("says one short warning with the seconds, in English and in Hinglish", () => {
    expect(idleWarnLine(IDLE_WARN_SEC, "en")).toMatch(/30 seconds/);
    expect(idleWarnLine(0, "en")).toMatch(/1 seconds/);
    expect(idleWarnLine(30, "hinglish")).toMatch(/30 second/);
    expect(idleWarnLine(30, "hi")).toBe(idleWarnLine(30, "hinglish"));
    expect(idleEndLine("en")).toMatch(/Auto mode ended/);
    expect(idleEndLine("hinglish").length).toBeGreaterThan(10);
  });

  it("keeps the caption and drops only the voice when alerts are not audible", () => {
    expect(wakeLinePlan("Yes?", true)).toEqual({ caption: "Yes?", say: "Yes?" });
    expect(wakeLinePlan("Yes?", false)).toEqual({ caption: "Yes?", say: null });
  });
});

type Driver = {
  state: Record<string, unknown> & { mode: string; muted: boolean; paused: boolean };
  idleAutoEnd: { tick: () => string };
  lastOwnerAt: number;
  speak: (text: string) => void;
  caption: (who: string, text: string) => void;
  superviseTick: () => void;
  stopped: () => boolean;
};

const g = globalThis as unknown as Record<string, unknown>;

async function load() {
  vi.resetModules();
  const store = new Map<string, string>();
  g["window"] = globalThis;
  g["localStorage"] = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  };
  g["addEventListener"] ??= () => undefined;
  g["removeEventListener"] ??= () => undefined;
  g["document"] ??= {
    hidden: false,
    documentElement: { classList: { toggle: () => undefined } },
    addEventListener: () => undefined,
    hasFocus: () => true,
    head: { appendChild: () => undefined },
    getElementsByTagName: () => [{ appendChild: () => undefined }],
    createElement: () => ({ appendChild: () => undefined, setAttribute: () => undefined }),
    createTextNode: () => ({}),
  };
  g["friday"] = { onVoicePartial: () => () => undefined };
  const { assistantMode } = await import("../../src/lib/friday/assistant-mode");
  const { preferences } = await import("../../src/lib/friday/preferences");
  assistantMode.subscribe(() => undefined);
  const d = assistantMode as unknown as Driver;
  const spoken: string[] = [];
  const shown: string[] = [];
  vi.spyOn(d, "speak").mockImplementation((text: string) => void spoken.push(text));
  const realCaption = d.caption.bind(d);
  vi.spyOn(d, "caption").mockImplementation((who: string, text: string) => {
    shown.push(text);
    realCaption(who, text);
  });
  return { d, preferences, spoken, shown };
}

const advance = (ms: number) => vi.setSystemTime(Date.now() + ms);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(START);
});
afterEach(() => {
  vi.useRealTimers();
  vi.resetModules();
});

describe("idle auto-end in Auto", () => {
  it("is Off by default: a long silence changes nothing", async () => {
    const { d, spoken } = await load();
    expect(d.state.mode).toBe("auto");
    advance(3 * 3600_000);
    expect(d.idleAutoEnd.tick()).toBe("off");
    expect(d.state.mode).toBe("auto");
    expect(spoken).toEqual([]);
  });

  it("warns once, then ends only the Auto session at the limit", async () => {
    const { d, preferences, spoken, shown } = await load();
    preferences.setVoice({ idleAutoEndSec: 300 });
    advance(200_000);
    expect(d.idleAutoEnd.tick()).toBe("active");
    advance(80_000); // 280 s: inside the last 30 s
    expect(d.idleAutoEnd.tick()).toBe("warn");
    expect(d.idleAutoEnd.tick()).toBe("warn");
    expect(spoken).toHaveLength(1);
    expect(spoken[0]).toMatch(/stop listening|sunna band/);
    expect(d.state.mode).toBe("auto");
    // Her own warning, once said, is not a sign of life.
    (d.state as unknown as { tts: { lastSpokenAt: number | null } }).tts.lastSpokenAt = Date.now();
    advance(25_000);
    expect(d.idleAutoEnd.tick()).toBe("end");
    expect(d.state.mode).toBe("manual");
    expect(shown.some((line) => /Auto mode ended|Auto mode band ho gaya/.test(line))).toBe(true);
    expect(spoken).toHaveLength(1);
  });

  it("the owner speaking after the warning keeps Auto on", async () => {
    const { d, preferences } = await load();
    preferences.setVoice({ idleAutoEndSec: 300 });
    advance(285_000);
    expect(d.idleAutoEnd.tick()).toBe("warn");
    d.lastOwnerAt = Date.now();
    advance(10_000);
    expect(d.idleAutoEnd.tick()).toBe("active");
    advance(30_000);
    expect(d.idleAutoEnd.tick()).toBe("active");
    expect(d.state.mode).toBe("auto");
  });

  it("Mute and pause win: no warning, no end, and the clock restarts when she may listen again", async () => {
    const { d, preferences, spoken } = await load();
    preferences.setVoice({ idleAutoEndSec: 300 });
    d.state.muted = true;
    advance(2 * 3600_000);
    expect(d.idleAutoEnd.tick()).toBe("off");
    d.state.muted = false;
    expect(d.idleAutoEnd.tick()).toBe("active");
    d.state.paused = true;
    advance(2 * 3600_000);
    expect(d.idleAutoEnd.tick()).toBe("off");
    d.state.paused = false;
    expect(d.idleAutoEnd.tick()).toBe("active");
    expect(d.state.mode).toBe("auto");
    expect(spoken).toEqual([]);
  });

  it("Stop everything wins too", async () => {
    const { d, preferences } = await load();
    preferences.setVoice({ idleAutoEndSec: 300 });
    vi.spyOn(d, "stopped").mockReturnValue(true);
    advance(2 * 3600_000);
    expect(d.idleAutoEnd.tick()).toBe("off");
    expect(d.state.mode).toBe("auto");
  });

  it("quiet hours keep the warning off the speaker while the caption shows", async () => {
    const { d, preferences, spoken, shown } = await load();
    preferences.setVoice({ idleAutoEndSec: 300 });
    preferences.setToggle("quietHours", true);
    preferences.setField("quietStart", "00:00");
    preferences.setField("quietEnd", "23:59");
    advance(285_000);
    expect(d.idleAutoEnd.tick()).toBe("warn");
    expect(spoken).toEqual([]);
    expect(shown.some((line) => /stop listening|sunna band/.test(line))).toBe(true);
  });

  it("runs from the supervisor beat and from nothing else", () => {
    expect(modeSource).toMatch(/this\.statusLineTick\(now\);\s*this\.idleAutoEnd\.tick\(\);/);
    expect(modeSource.match(/idleAutoEnd\.tick\(/g)).toHaveLength(1);
    expect(modeSource).not.toMatch(/idleAutoEnd[\s\S]{0,200}startRecognition/);
  });
});

describe("quiet hours on the wake path", () => {
  it("the wake answer and the warm-up line go through the plan, so quiet hours keep them off the speaker", () => {
    expect(modeSource).toMatch(/wakeLinePlan\(ready, alertsAudible\(\)\)/);
    expect(modeSource).toMatch(/wakeLinePlan\(line, alertsAudible\(\)\)/);
    expect(modeSource).toMatch(/if \(wakeReady\.say\) this\.speak\(wakeReady\.say\)/);
  });
});
