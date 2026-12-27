/**
 * One value for which voice she speaks with, over three stored places from three generations: whatever he picked last is
 * what is shown and what is heard. And the plain lines of where hearing, thinking and speaking run, each with one press
 * when a part he asked the cloud for stays on this PC.
 */
import { beforeEach, describe, expect, it } from "vitest";
import {
  herVoiceRows,
  herVoiceValue,
  pickHerVoice,
  type HerVoice,
} from "../../src/lib/friday/her-voice";
import { engineVoicePatch } from "../../src/components/friday/settings/voice-identity-model";
import {
  partLines,
  partLineText,
  partRepairFor,
} from "../../src/components/friday/settings/voice-parts-model";
import { DEFAULT_PREFERENCES, preferences } from "../../src/lib/friday/preferences";
import type { OwnVoice } from "../../src/lib/friday/own-voices";
import {
  activeLocalStyle,
  activeVoiceSettings,
  resetToBestVoice,
} from "../../src/lib/friday/voice-library";
import { applyVoiceSetup } from "../../src/lib/friday/voice-engine/voice-setup";

const mine: OwnVoice = {
  id: "meri-1",
  style: "own:meri-1",
  label: "Meri awaaz",
  seconds: 9,
  createdAt: "2026-01-01",
  consent: "own-voice",
  origin: "made",
};
const rowsNow = () => herVoiceRows(preferences.getSnapshot().voice.models ?? [], [mine]);
const row = (value: string): HerVoice => rowsNow().find((one) => one.value === value)!;
const value = () => herVoiceValue(preferences.getSnapshot().voice);

beforeEach(() => {
  preferences.setVoice({
    models: [],
    activeId: "",
    localVoiceStyle: "",
    engineVoices: {},
    voiceMood: "",
    speechLang: "hi-IN",
  });
});

describe("the list", () => {
  it("starts with her own voice and her sisters, then his, then the other engines", () => {
    const rows = rowsNow();
    expect(rows[0]).toMatchObject({ value: "", group: "friday" });
    expect(rows.filter((one) => one.group === "friday")).toHaveLength(7);
    expect(rows.find((one) => one.own)).toMatchObject({ label: "Meri awaaz", origin: "Made" });
    const order = rows.map((one) => one.group);
    expect(order.indexOf("mine")).toBeGreaterThan(order.lastIndexOf("friday"));
    expect(order.indexOf("other")).toBeGreaterThan(order.lastIndexOf("mine"));
    // Bright and calm are moods of one voice, not voices of their own.
    expect(rows.some((one) => /bright|calm/.test(one.value))).toBe(false);
  });

  it("an own voice of this PC and its library entry are one row", () => {
    pickHerVoice(row("own:meri-1"));
    expect(rowsNow().filter((one) => one.value === "own:meri-1")).toHaveLength(1);
    expect(row("own:meri-1").model).toBeDefined();
  });
});

describe("the last pick is the voice that speaks", () => {
  it("whatever was picked before, and wherever", () => {
    pickHerVoice(row("own:meri-1"));
    expect(value()).toBe("own:meri-1");
    expect(activeLocalStyle()).toBe("own:meri-1");
    pickHerVoice(row("sister-c"));
    expect(value()).toBe("sister-c");
    expect(activeLocalStyle()).toBe("sister-c");
    // A pick for her engine in the engine map, made after it, wins too.
    const voice = preferences.getSnapshot().voice;
    preferences.setVoice(engineVoicePatch(voice, "supertonic", "hi", "F2"));
    expect(value()).toBe("F2");
    pickHerVoice(row(""));
    expect(value()).toBe("");
    expect(activeLocalStyle()).not.toBe("F2");
  });

  it("a mood does not hide a voice he picked", () => {
    pickHerVoice(row("sister-d"));
    preferences.setVoice({ voiceMood: "cheerful" });
    expect(activeLocalStyle()).toBe("sister-d");
  });

  it("Reset goes back to her own voice from every one of them and keeps his library", () => {
    pickHerVoice(row("own:meri-1"));
    preferences.setVoice({
      engineVoices: { supertonic: { hi: "F3" }, edge: { hi: "hi-IN-SwaraNeural" } },
    });
    resetToBestVoice();
    const voice = preferences.getSnapshot().voice;
    expect(value()).toBe("");
    expect(voice.models).toHaveLength(1);
    expect(voice.engineVoices).toEqual({ edge: { hi: "hi-IN-SwaraNeural" } });
  });

  it("his own voice speaks in the reply language he set later, not the one of the day it was made", () => {
    pickHerVoice(row("own:meri-1"));
    preferences.setVoice({ speechLang: "en-IN" });
    expect(activeVoiceSettings().lang).toBe("en-IN");
  });
});

describe("where each part runs", () => {
  const facts = { keys: {}, online: true, billingAllowsPaid: false, liveReady: false };
  const here = {
    ear: "FRIDAY Ear",
    brain: "qwen3.5:4b",
    speaker: "FRIDAY Voice Live",
    brainLocal: true,
  };
  const cloud = (keys: Record<string, boolean>) => {
    const made = applyVoiceSetup(
      DEFAULT_PREFERENCES.voice,
      { mode: "cloud" },
      { consent: true, keys },
    );
    if (!made.ok) throw new Error("asked again");
    return { ...DEFAULT_PREFERENCES.voice, ...made.patch };
  };

  it("on a fresh install everything is here and nothing is wrong", () => {
    const lines = partLines(DEFAULT_PREFERENCES.voice, facts, here);
    expect(lines.map(partLineText)).toEqual([
      "Hearing: FRIDAY Ear (PC)",
      "Thinking: qwen3.5:4b (PC)",
      "Speaking: FRIDAY Voice Live (PC)",
    ]);
    expect(lines.every((line) => line.why === "" && line.repair === null)).toBe(true);
  });

  it("Cloud with a key says who; Cloud without one says why each part stayed and offers the key", () => {
    const withKey = partLines(cloud({ gemini: true }), { ...facts, keys: { gemini: true } }, here);
    expect(partLineText(withKey[0]!)).toBe("Hearing: Gemini (cloud)");
    const without = partLines(cloud({}), facts, here);
    expect(without[0]).toMatchObject({ place: "PC", why: "no key is saved for it" });
    expect(without[2]!.repair).toMatchObject({ action: "add-key" });
    expect(without[1]!.repair).toMatchObject({ label: "Open cloud models" });
  });

  it("every reason has a press; one that only a wait repairs offers this PC", () => {
    expect(partRepairFor("no key saved")?.action).toBe("add-key");
    expect(partRepairFor("cloud AI is switched off")?.action).toBe("turn-on");
    expect(partRepairFor("no network")).toEqual({ action: "use-pc", label: "Use this PC" });
    expect(partRepairFor("")).toBeNull();
  });
});
