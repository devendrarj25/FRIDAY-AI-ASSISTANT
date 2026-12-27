/**
 * Settings > Voice: the new rows are on the page, wired to a real handler, and cover their states. Source checks only:
 * no window, no microphone. The rules themselves are in `voice-timing-model`, `voice-engines-model`,
 * `voice-identity-model` and `voice-settings-model` and are tested there.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { voiceSettingsSource } from "./helpers/voice-settings-source";

const root = resolve(import.meta.dirname, "../..");
const read = (rel: string) => readFileSync(resolve(root, rel), "utf8").replace(/\r\n/g, "\n");
const dir = "src/components/friday/settings/";
const page = voiceSettingsSource();

describe("the page", () => {
  it("draws the health row first of all, and each card once, in the tab of its job", () => {
    const tab = (name: string) => read(`${dir}voice/Voice${name}Tab.tsx`);
    const panels = (name: string) =>
      [...tab(name).matchAll(/^ {6}<(\w+)/gm)].map((hit) => hit[1] ?? "");
    expect(panels("Overview")[0]).toBe("VoiceHealthRow");
    // The simple first page: is it working, where it runs, how she sounds, whose voice.
    expect(panels("Overview").slice(1, 4)).toEqual(["HudPanel", "FridayVoice", "MyVoiceLine"]);
    expect(panels("Speaking")).toEqual(["VoiceIdentityCard", "HudPanel"]);
    expect(panels("Turns")[0]).toBe("VoiceTimingCard");
    expect(panels("Engines")[0]).toBe("VoiceEnginesManual");
    for (const card of [
      "VoiceHealthRow",
      "FridayVoice",
      "VoiceIdentityCard",
      "VoiceEnginesManual",
      "VoiceTimingCard",
      "VoiceAudioPlanCard",
    ])
      expect(page.split(`<${card} />`), card).toHaveLength(2);
  });

  it("the reply language is a select (Auto, Hindi, English, Hinglish), not a free-text field", () => {
    expect(page).not.toContain('label="Reply language"');
    const card = read(`${dir}VoiceIdentityCard.tsx`);
    expect(card).toContain("Reply language");
    expect(card).toContain("REPLY_LANGUAGES");
  });

  it("Test voice reports the engine that really spoke and is disabled outside Auto with a hint", () => {
    expect(page).toContain("assistantMode\n                .speakTest()");
    expect(page).toContain('disabled={testing || voice.mode !== "auto" || voice.muted}');
    expect(page).toContain("Test voice runs in Auto mode only");
  });

  it("the neural voice list has an error with Retry, and the realtime notes read real facts", () => {
    expect(page).toContain("onRetry={loadNeural}");
    expect(page).toContain("detectHardware");
    expect(page).toContain("voiceCloudKeyStatus");
    expect(page).not.toContain("gpuVramGb: 0,");
  });
});

describe("every new card covers its states and starts no timer", () => {
  const files = [
    "VoiceHealthRow.tsx",
    "VoiceIdentityCard.tsx",
    "VoiceTimingCard.tsx",
    "VoiceEnginesManual.tsx",
    "VoiceRecognitionPack.tsx",
  ];
  for (const file of files) {
    it(`${file} has no timer and no raw colour`, () => {
      const source = read(`${dir}${file}`);
      expect(source).not.toMatch(/setInterval|setTimeout/);
      expect(source).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    });
  }

  it("the manual engines section has loading, offline and error with Retry, and never opens the microphone", () => {
    const source = read(`${dir}VoiceEnginesManual.tsx`);
    expect(source).toContain("LoadingState");
    expect(source).toContain("ErrorState");
    expect(source).toContain("onRetry");
    expect(source).toMatch(/offline/i);
    expect(source).not.toMatch(/getUserMedia/);
  });

  it("the voice map has loading, an error with Retry and a note for an engine with a single voice", () => {
    const source = read(`${dir}VoiceIdentityCard.tsx`);
    expect(source).toContain("LoadingState");
    expect(source).toContain("onRetry={load}");
    expect(source).toContain("single voice");
    expect(source).toContain("aria-label={`Choose the voices of ${label}`}");
  });

  it("the health row has one Fix button that uses the single repair path", () => {
    const source = read(`${dir}VoiceHealthRow.tsx`);
    expect(source).toContain("assistantMode.fixVoice()");
    expect(source.match(/onClick=\{\(\) => assistantMode\.fixVoice\(\)\}/g)?.length).toBe(1);
    expect(source.match(/<Button\b/g)?.length).toBe(1);
  });

  it("timing keeps the old label of the duck switch as the name of the three-way row", () => {
    const source = read(`${dir}VoiceTimingCard.tsx`);
    expect(source).toContain('aria-label="Lower other audio while FRIDAY speaks"');
    expect(source).toContain("otherAudioPatch(");
  });
});

describe("the older pickers keep one choice per behaviour", () => {
  it("a pick in the older Voice engine picker hands the turn back to the manual speaking pick", () => {
    const source = read(`${dir}VoiceAudioPickers.tsx`);
    expect(source).toMatch(/ttsEngine: sanitizeTtsEngine\(e\.target\.value\)/);
    expect(source).toContain('speakingEngine: "auto"');
    expect(source).toContain("Auto uses:");
    expect(source).toContain("assistantMode.retryEar(");
  });

  it("the ear list downloads a missing ear and only removes one the voice stack does not own", () => {
    const source = read(`${dir}VoiceEarList.tsx`);
    expect(source).toContain("models.install(row.id)");
    expect(source).toContain("models.remove(row.id)");
    expect(source).toContain("VOICE_MODEL_IDS");
  });
});
