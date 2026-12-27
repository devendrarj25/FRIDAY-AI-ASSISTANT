import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_ENGLISH_VOICE,
  DEFAULT_HINDI_VOICE,
  INDIAN_FEMALE_VOICES,
  PREVIEW_LINES,
  VOICE_PRESETS,
  bestVoiceFields,
  AUTO_MOOD,
  NEUTRAL_DELIVERY,
  PITCH_LIMIT_ST,
  VOICE_PRESET_VERSION,
  pitchFactor,
  pitchLine,
  pitchOffsetHz,
  pitchSemitones,
  presetFields,
  upgradeVoiceDefaults,
} from "../../src/lib/friday/voice-presets";
import { VOICE_MOODS } from "../../src/lib/friday/voice-engine/identity-prefs";
import { applyVoicePreset, neuralVoiceFor } from "../../src/lib/friday/voice-library";
import { preferences, DEFAULT_PREFERENCES } from "../../src/lib/friday/preferences";
import {
  assessTone,
  resetToneBaseline,
  seedToneBaseline,
  TONE_WARMUP,
} from "../../src/lib/friday/voice-tone";
import { voiceSettingsSource } from "./helpers/voice-settings-source";

/* eslint-disable @typescript-eslint/no-require-imports */
const neural = require("../../electron/neural-voice.cjs") as {
  PREFERRED: { id: string; lang: string }[];
  pitchOffsetHz: (pitch: number) => number;
};

const ROOT = path.resolve(__dirname, "..", "..");
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), "utf8");

describe("FRIDAY's shipped voice", () => {
  it("is a female Indian voice for Hindi and one for English, both real online neural voices", () => {
    expect(DEFAULT_HINDI_VOICE).toBe("hi-IN-SwaraNeural");
    expect(DEFAULT_ENGLISH_VOICE).toBe("en-IN-NeerjaNeural");
    expect(DEFAULT_PREFERENCES.voice.hindiVoice).toBe(DEFAULT_HINDI_VOICE);
    expect(DEFAULT_PREFERENCES.voice.englishVoice).toBe(DEFAULT_ENGLISH_VOICE);
    for (const row of INDIAN_FEMALE_VOICES) {
      expect(row.id).toMatch(/^(hi|en)-IN-\w+Neural$/);
      expect(row.id.startsWith(row.lang.slice(0, 2))).toBe(true);
      // the voices the service lists as female for these locales; no male voice is offered as FRIDAY's own
      expect(row.id).not.toMatch(/Madhur|Prabhat/);
    }
    expect(INDIAN_FEMALE_VOICES.some((row) => row.lang === "hi-IN")).toBe(true);
    expect(
      INDIAN_FEMALE_VOICES.filter((row) => row.lang === "en-IN").length,
    ).toBeGreaterThanOrEqual(2);
    // every voice she offers is one the desktop can actually speak with
    const known = new Set(neural.PREFERRED.map((row) => row.id));
    for (const row of INDIAN_FEMALE_VOICES) expect(known.has(row.id), row.id).toBe(true);
  });

  it("starts on the voice's own pitch, a touch slower than its own pace, and on Auto mood", () => {
    expect(NEUTRAL_DELIVERY.pitch).toBe(1);
    expect(NEUTRAL_DELIVERY.rate).toBeGreaterThanOrEqual(0.9);
    expect(NEUTRAL_DELIVERY.rate).toBeLessThanOrEqual(1);
    expect(DEFAULT_PREFERENCES.voice).toMatchObject({
      rate: NEUTRAL_DELIVERY.rate,
      pitch: NEUTRAL_DELIVERY.pitch,
      volume: NEUTRAL_DELIVERY.volume,
      voiceMood: "",
      replyLength: "short",
    });
  });

  it("offers one mood list: the Delivery buttons are the moods the voice knows, with Auto beside them", () => {
    expect(VOICE_PRESETS.map((p) => p.id)).toEqual([...VOICE_MOODS]);
    expect([AUTO_MOOD, ...VOICE_PRESETS].map((p) => p.label)).toEqual([
      "Auto",
      "Playful",
      "Cheerful",
      "Gentle",
      "Calm",
      "Natural",
    ]);
  });

  it("a mood press sets the mood and puts the sliders back, so two controls never add up", () => {
    for (const preset of [AUTO_MOOD, ...VOICE_PRESETS])
      expect(presetFields(preset.id)).toMatchObject({
        voiceMood: preset.id,
        rate: NEUTRAL_DELIVERY.rate,
        pitch: 1,
        volume: 1,
      });
    preferences.setVoice({ rate: 1.4, pitch: 1.1 });
    applyVoicePreset("gentle");
    expect(preferences.getSnapshot().voice).toMatchObject({
      voiceMood: "gentle",
      rate: 0.97,
      pitch: 1,
    });
    applyVoicePreset("");
    expect(preferences.getSnapshot().voice.voiceMood).toBe("");
    expect(bestVoiceFields()).toMatchObject({
      hindiVoice: DEFAULT_HINDI_VOICE,
      englishVoice: DEFAULT_ENGLISH_VOICE,
      voiceMood: "",
      voicePreset: "auto",
      speakReplies: true,
      hinglish: true,
    });
  });

  it("the pitch slider shows only what the voice can do: two semitones each way", () => {
    expect(pitchSemitones(1)).toBe(0);
    expect(pitchLine(1)).toBe("her own pitch");
    for (const st of [-2, -0.75, 0.25, 1, 2]) expect(pitchSemitones(pitchFactor(st))).toBe(st);
    expect(pitchLine(pitchFactor(1))).toBe("+1 semitone");
    // an old value from beyond the range (the slider once went to 1.3) shows at the end it is spoken at
    expect(pitchSemitones(1.3)).toBe(PITCH_LIMIT_ST);
    expect(pitchSemitones(0.7)).toBe(-PITCH_LIMIT_ST);
    expect(pitchSemitones(Number.NaN)).toBe(0);
  });

  it("has a preview line for Hindi, English and Hinglish", () => {
    expect(PREVIEW_LINES.hi).toMatch(/[ऀ-ॿ]/);
    expect(PREVIEW_LINES.en).not.toMatch(/[ऀ-ॿ]/);
    expect(PREVIEW_LINES.hinglish).toMatch(/[A-Za-z]/);
    expect(PREVIEW_LINES.hinglish).not.toMatch(/[ऀ-ॿ]/);
  });
});

describe("an install that never chose its voice numbers", () => {
  const old = { rate: 0.96, pitch: 1.12, volume: 1 };

  it("moves exactly the first shipped numbers to the neutral ones, once", () => {
    const moved = upgradeVoiceDefaults({ ...old });
    expect(moved.changed).toBe(true);
    expect(moved.voice).toMatchObject({
      rate: 0.97,
      pitch: 1,
      volume: 1,
      voicePresetVersion: VOICE_PRESET_VERSION,
    });
    expect(upgradeVoiceDefaults(moved.voice).changed).toBe(false);
  });

  it("leaves anything the owner changed exactly as it is", () => {
    for (const mine of [
      { rate: 0.96, pitch: 1.12, volume: 0.8 },
      { rate: 1.1, pitch: 1.12, volume: 1 },
      { rate: 0.96, pitch: 1.2, volume: 1 },
    ]) {
      const result = upgradeVoiceDefaults({ ...mine });
      expect(result.voice).toMatchObject(mine);
      expect((result.voice as { voicePresetVersion?: number }).voicePresetVersion).toBe(
        VOICE_PRESET_VERSION,
      );
    }
    // an install that made the first step keeps those numbers: there they are its own choice
    expect(upgradeVoiceDefaults({ ...old, voicePresetVersion: 1 }).voice).toMatchObject(old);
    expect(upgradeVoiceDefaults({ ...old, voicePresetVersion: VOICE_PRESET_VERSION }).changed).toBe(
      false,
    );
  });

  it("a pressed Delivery button or a bright or calm local style becomes the mood it meant", () => {
    const from = (voice: object) => upgradeVoiceDefaults({ voicePresetVersion: 1, ...voice }).voice;
    expect(from({ rate: 1.06, pitch: 1.04, volume: 1 })).toMatchObject({
      voiceMood: "cheerful",
      rate: 0.97,
      pitch: 1,
    });
    expect(from({ rate: 0.93, pitch: 1.04, volume: 0.95 })).toMatchObject({ voiceMood: "gentle" });
    expect(from({ localVoiceStyle: "friday-calm", rate: 1.2 })).toMatchObject({
      voiceMood: "calm",
      localVoiceStyle: "",
      rate: 1.2,
    });
    // a real voice stays, and a mood he chose himself wins
    expect(from({ localVoiceStyle: "F3" })).toMatchObject({ localVoiceStyle: "F3" });
    expect(from({ localVoiceStyle: "friday-bright", voiceMood: "calm" })).toMatchObject({
      voiceMood: "calm",
    });
  });
});

describe("the pitch setting is audible and safe", () => {
  it("maps the multiplier to a real Hz offset, zero at the voice's own pitch, clamped", () => {
    expect(pitchOffsetHz(1)).toBe(0);
    expect(pitchOffsetHz(1.04)).toBe(6);
    expect(pitchOffsetHz(0.96)).toBe(-6);
    expect(pitchOffsetHz(1.3)).toBe(40);
    expect(pitchOffsetHz(5)).toBe(40);
    expect(pitchOffsetHz(-5)).toBe(-40);
    expect(pitchOffsetHz(Number.NaN)).toBe(0);
    // the old mapping moved the whole slider by about 6 Hz; the first preset step is now that much by itself
    expect(Math.abs(pitchOffsetHz(1.3))).toBeGreaterThan(6);
  });

  it("is the same on the desktop side that sends it to the service", () => {
    for (const pitch of [0.7, 0.96, 1, 1.04, 1.12, 1.3, 2, Number.NaN]) {
      expect(neural.pitchOffsetHz(pitch)).toBe(pitchOffsetHz(pitch));
    }
    expect(read("electron/neural-voice.cjs")).toContain("offsetHz >= 0");
    expect(read("electron/neural-voice.cjs")).not.toContain("(Number(pitch) - 1) * 12");
  });
});

describe("which voice speaks a language", () => {
  it("uses the owner's own Hindi and English pick, then the shipped one", () => {
    preferences.setVoice({
      hindiVoice: DEFAULT_HINDI_VOICE,
      englishVoice: "en-IN-NeerjaExpressiveNeural",
    });
    expect(neuralVoiceFor("en-IN")).toBe("en-IN-NeerjaExpressiveNeural");
    expect(neuralVoiceFor("hi-IN")).toBe("hi-IN-SwaraNeural");
    // an explicit voice for that language still wins; one for the other language is ignored
    expect(neuralVoiceFor("en-IN", "en-IN-NeerjaNeural")).toBe("en-IN-NeerjaNeural");
    expect(neuralVoiceFor("hi-IN", "en-IN-NeerjaNeural")).toBe("hi-IN-SwaraNeural");
    // a bad value falls back to the shipped voice
    preferences.setVoice({ englishVoice: "hi-IN-SwaraNeural" });
    expect(neuralVoiceFor("en-IN")).toBe("en-IN-NeerjaNeural");
    preferences.setVoice({ hindiVoice: DEFAULT_HINDI_VOICE, englishVoice: DEFAULT_ENGLISH_VOICE });
  });
});

describe("the tone reading starts from the owner's own recordings", () => {
  it("reads the first sentence against the saved baseline instead of calling it steady", () => {
    resetToneBaseline();
    const loud = {
      ok: true,
      pitchHz: 260,
      energyDbfs: -12,
      pitchSpreadSemitones: 6,
      voicedShare: 0.8,
    };
    // no baseline yet: the first reading is only "still learning"
    expect(assessTone(loud)?.label).toBe("steady");
    resetToneBaseline();
    expect(seedToneBaseline({ pitchHz: 190, energyDbfs: -30, pitchSpreadSemitones: 3 })).toBe(true);
    const first = assessTone(loud);
    expect(first?.label).toBe("tense");
    expect(first?.line).not.toContain("still learning");
    expect(first?.samples).toBeGreaterThanOrEqual(TONE_WARMUP);
  });

  it("never replaces a baseline already learned from live speech, and ignores a bad seed", () => {
    resetToneBaseline();
    for (let i = 0; i < TONE_WARMUP + 1; i += 1) {
      assessTone({
        ok: true,
        pitchHz: 200,
        energyDbfs: -25,
        pitchSpreadSemitones: 3,
        voicedShare: 0.8,
      });
    }
    expect(seedToneBaseline({ pitchHz: 100, energyDbfs: -50, pitchSpreadSemitones: 1 })).toBe(
      false,
    );
    resetToneBaseline();
    expect(seedToneBaseline({ pitchHz: 0, energyDbfs: -30, pitchSpreadSemitones: 3 })).toBe(false);
    expect(
      seedToneBaseline({ pitchHz: 190, energyDbfs: Number.NaN, pitchSpreadSemitones: 3 }),
    ).toBe(false);
    resetToneBaseline();
  });
});

describe("the Settings screen", () => {
  it("shows FRIDAY's voice first and keeps one set of sliders, not two", () => {
    const page = voiceSettingsSource();
    expect(page.split("<FridayVoice />")).toHaveLength(2);
    // On the first page, before the switches.
    expect(page.indexOf("<FridayVoice />")).toBeLessThan(page.indexOf('title="Voice now"'));
    const panel = read("src/components/friday/settings/FridayVoice.tsx");
    for (const label of [
      "Local voice",
      "How she sounds (mood)",
      "Spoken answers",
      "Speaking rate",
      "Pitch",
      "Volume",
      "Hear Hindi",
      "Hear English",
      "Hear Hinglish",
      "Reset to the best voice",
    ]) {
      expect(panel, label).toContain(label);
    }
    // The online voices are not hers: they stand under Cloud voice, each with its own Hear button.
    expect(panel).not.toContain("Hindi voice");
    for (const label of ["Hindi voice", "English voice"])
      expect(read("src/components/friday/settings/voice/OnlineVoices.tsx")).toContain(label);
    // the sliders moved into the new panel; the old section no longer carries a second copy
    expect(page).not.toContain('label="Speaking rate"');
    expect(page).toContain("resetToBestVoice()");
    expect(page).not.toContain("pitch: 1.12");
  });

  it("writes a slider into the active library voice too, or it would change nothing", () => {
    const library = read("src/lib/friday/voice-library.ts");
    expect(library).toContain("export function setVoiceDelivery");
    expect(library).toMatch(/if \(voice\.activeId\) updateVoiceModel\(voice\.activeId, patch\)/);
    expect(library).toContain("export function applyVoicePreset");
    expect(library).toContain("export function resetToBestVoice");
  });

  it("moves an old install once at load", () => {
    expect(read("src/lib/friday/preferences.ts")).toContain(
      "upgradeVoiceDefaults({ ...stored.voice })",
    );
  });
});
