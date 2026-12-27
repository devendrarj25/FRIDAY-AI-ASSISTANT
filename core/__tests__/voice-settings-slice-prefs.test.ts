/**
 * The stored voice keys of the Settings > Voice page: engine voices, mood, loudness trim, speaking engine, ear picks,
 * follow-up window, idle end, pause media, and the two stored copies of the early-draft switch. Defaults are safe, wrong
 * types are repaired key by key, and an older file keeps what the owner had.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_PREFERENCES,
  FOLLOW_UP_MAX_SEC,
  FOLLOW_UP_OFF_SEC,
  sanitizeEarEngines,
  sanitizeFollowUpSec,
  sanitizeIdleAutoEndSec,
} from "../../src/lib/friday/preferences";
import { collapseEagerTurn, eagerTurnPatch } from "../../src/lib/friday/voice-duplicates";

const store = new Map<string, string>();

beforeEach(() => {
  store.clear();
  vi.resetModules();
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
    },
  });
});
afterEach(() => vi.unstubAllGlobals());

async function load(voice: Record<string, unknown>) {
  store.set("friday.preferences", JSON.stringify({ voice }));
  const mod = await import("../../src/lib/friday/preferences");
  return mod.preferences.hydrate();
}

describe("defaults", () => {
  it("are the safe, unchanged behaviour", () => {
    const voice = DEFAULT_PREFERENCES.voice;
    expect(voice.speakingEngine).toBe("auto");
    expect(voice.engineVoices).toEqual({});
    expect(voice.voiceMood).toBe("");
    expect(voice.loudnessTrimDb).toBe(0);
    expect(voice.earEngines).toEqual({});
    expect(voice.idleAutoEndSec).toBe(0);
    expect(voice.pauseMediaWhileSpeaking).toBe(false);
    expect(voice.addressWindowSec).toBe(8);
    expect(voice.duckOthers).toBe(true);
    // Finished features an older install gets once (`voice-defaults-rev.test.ts`).
    expect(voice.eagerTurn).toBe(true);
  });
});

describe("sanitisers", () => {
  it("the follow-up window reads Off as a tiny positive value and junk as the 8 s default", () => {
    expect(sanitizeFollowUpSec(0)).toBe(8);
    expect(sanitizeFollowUpSec(-3)).toBe(8);
    expect(sanitizeFollowUpSec("x")).toBe(8);
    expect(sanitizeFollowUpSec(FOLLOW_UP_OFF_SEC)).toBe(FOLLOW_UP_OFF_SEC);
    expect(sanitizeFollowUpSec(9999)).toBe(FOLLOW_UP_MAX_SEC);
    expect(sanitizeFollowUpSec(15)).toBe(15);
  });

  it("the idle end is off or between 30 s and 2 h", () => {
    expect(sanitizeIdleAutoEndSec(0)).toBe(0);
    expect(sanitizeIdleAutoEndSec(-5)).toBe(0);
    expect(sanitizeIdleAutoEndSec("soon")).toBe(0);
    expect(sanitizeIdleAutoEndSec(5)).toBe(30);
    expect(sanitizeIdleAutoEndSec(10_000)).toBe(7200);
    expect(sanitizeIdleAutoEndSec(300)).toBe(300);
  });

  it("ear picks keep only the three languages and id-shaped values, never auto", () => {
    expect(
      sanitizeEarEngines({ hi: "hinglish-ear", en: "auto", fr: "x", hinglish: "../bad" }),
    ).toEqual({
      hi: "hinglish-ear",
    });
    expect(sanitizeEarEngines(null)).toEqual({});
    expect(sanitizeEarEngines([])).toEqual({});
  });
});

describe("loading an older or hand-edited file", () => {
  it("fills the new keys with defaults and repairs wrong types", async () => {
    const prefs = await load({
      wakeWord: "jarvis",
      speakingEngine: 42,
      engineVoices: "oops",
      voiceMood: "angry-robot",
      loudnessTrimDb: "loud",
      earEngines: { hi: 7 },
      idleAutoEndSec: "never",
      pauseMediaWhileSpeaking: "yes",
      addressWindowSec: -1,
    });
    const voice = prefs.voice;
    expect(voice.wakeWord).toBe("jarvis");
    expect(voice.speakingEngine).toBe("auto");
    expect(voice.engineVoices).toEqual({});
    expect(voice.voiceMood).toBe("");
    expect(voice.loudnessTrimDb).toBe(0);
    expect(voice.earEngines).toEqual({});
    expect(voice.idleAutoEndSec).toBe(0);
    expect(voice.pauseMediaWhileSpeaking).toBe(false);
    expect(voice.addressWindowSec).toBe(8);
  });

  it("keeps good stored values", async () => {
    const prefs = await load({
      speakingEngine: "kokoro",
      loudnessTrimDb: -3,
      idleAutoEndSec: 900,
      addressWindowSec: 15,
      earEngines: { en: "whisper-base" },
    });
    expect(prefs.voice.speakingEngine).toBe("kokoro");
    expect(prefs.voice.loudnessTrimDb).toBe(-3);
    expect(prefs.voice.idleAutoEndSec).toBe(900);
    expect(prefs.voice.addressWindowSec).toBe(15);
    expect(prefs.voice.earEngines).toEqual({ en: "whisper-base" });
  });

  it("an install with the two copies of the draft switch disagreeing keeps the owner's on and writes both", async () => {
    const prefs = await load({ eagerTurn: false, ears: { eagerTurn: true } });
    expect(prefs.voice.eagerTurn).toBe(true);
    expect(prefs.voice.ears.eagerTurn).toBe(true);
  });
});

describe("one setting for the early draft", () => {
  it("collapses a disagreeing pair to on and says it changed", () => {
    expect(collapseEagerTurn({ eagerTurn: true, ears: { eagerTurn: false } })).toEqual({
      eagerTurn: true,
      changed: true,
    });
    expect(collapseEagerTurn({ eagerTurn: false, ears: { eagerTurn: false } })).toEqual({
      eagerTurn: false,
      changed: false,
    });
    expect(collapseEagerTurn({})).toEqual({ eagerTurn: false, changed: false });
  });

  it("the patch writes both keys and keeps the other ear settings", () => {
    expect(eagerTurnPatch(true, { vad: "silero" })).toEqual({
      eagerTurn: true,
      ears: { vad: "silero", eagerTurn: true },
    });
    expect(eagerTurnPatch(false, undefined).ears).toEqual({ eagerTurn: false });
  });
});
