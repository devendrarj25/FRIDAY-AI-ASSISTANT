/**
 * Settings > Voice: the health row, the one Fix button, Reset voice defaults, and the FRIDAY voice card's rules. Pure:
 * plain facts in, plain words out; no window, no microphone, no clock.
 */
import { describe, expect, it } from "vitest";
import {
  fixEverythingState,
  healthRows,
  resetVoiceConfirmText,
  resetVoicePatch,
  RESET_VOICE_KEEPS,
  type HealthInput,
} from "../../src/components/friday/settings/voice-settings-model";
import {
  engineVoiceOf,
  engineVoicePatch,
  loudnessLine,
  mapEngines,
  MOOD_IDS,
  offlineFallback,
  voicesForLanguage,
} from "../../src/components/friday/settings/voice-identity-model";
import { DEFAULT_PREFERENCES } from "../../src/lib/friday/preferences";
import { listeningFromKey } from "../../src/lib/friday/listening-view";

const input = (over: Partial<HealthInput> = {}): HealthInput => ({
  listening: listeningFromKey("1|0|0|0|1|ready|local|none||", "en"),
  mic: { available: true, reason: null, deviceLabel: "Headset" },
  voice: { line: "Speaking now with: FRIDAY local voice.", spokenYet: true, lastError: null },
  wake: { ready: true, engine: "transcript", reason: null, wakeWord: "friday", needed: true },
  ...over,
});

describe("health rows", () => {
  it("are ear, voice, microphone, wake in that order", () => {
    expect(healthRows(input()).map((row) => row.id)).toEqual(["ear", "voice", "mic", "wake"]);
  });

  it("a healthy session is all ok", () => {
    for (const row of healthRows(input())) expect(row.tone, row.id).toBe("ok");
  });

  it("a missing microphone and a failed speech are problems with the cause in the line", () => {
    const rows = healthRows(
      input({
        mic: { available: false, reason: "Windows blocks the microphone", deviceLabel: null },
        voice: { line: "", spokenYet: false, lastError: "no engine could speak" },
      }),
    );
    expect(rows.find((row) => row.id === "mic")).toMatchObject({ tone: "problem" });
    expect(rows.find((row) => row.id === "mic")?.line).toMatch(/blocks the microphone/);
    expect(rows.find((row) => row.id === "voice")?.tone).toBe("problem");
    expect(rows.find((row) => row.id === "voice")?.line).toMatch(/no engine could speak/);
  });

  it("hands-free says no wake word is needed instead of a problem", () => {
    const wake = healthRows(
      input({
        wake: { ready: false, engine: "", reason: null, wakeWord: "friday", needed: false },
      }),
    ).find((row) => row.id === "wake");
    expect(wake?.tone).toBe("idle");
  });
});

describe("the Fix everything button", () => {
  it("runs only in Auto and only once at a time", () => {
    expect(
      fixEverythingState({ auto: false, running: false, step: "", problems: 2 }).disabled,
    ).toBe(true);
    expect(
      fixEverythingState({ auto: true, running: true, step: "the speech model", problems: 2 }),
    ).toMatchObject({
      disabled: true,
      label: "Fixing…",
    });
    const ready = fixEverythingState({ auto: true, running: false, step: "", problems: 2 });
    expect(ready.disabled).toBe(false);
    expect(ready.hint).toMatch(/2 things/);
  });
});

describe("Reset voice defaults", () => {
  const patch = resetVoicePatch(DEFAULT_PREFERENCES.voice) as Record<string, unknown>;

  it("puts the voice choices back, including the new ones, from the stored defaults", () => {
    expect(patch["wakeWord"]).toBe("friday");
    expect(patch["speakingEngine"]).toBe("auto");
    expect(patch["engineVoices"]).toEqual({});
    expect(patch["loudnessTrimDb"]).toBe(0);
    expect(patch["idleAutoEndSec"]).toBe(0);
    expect(patch["approvalTtlSec"]).toBe(DEFAULT_PREFERENCES.voice.approvalTtlSec);
    expect(patch["addressWindowSec"]).toBe(DEFAULT_PREFERENCES.voice.addressWindowSec);
  });

  it("never touches privacy, the library, cloud permissions or the voiceprint choices, and never turns hands-free on", () => {
    for (const key of [
      "privacyMode",
      "allowAmbientCloud",
      "cloudVoice",
      "recogniseMyVoice",
      "ownerVoiceOnly",
      "personalWake",
      "models",
      "activeId",
      "pronunciations",
      "vocabulary",
      "notesRetentionDays",
      "handsFree",
    ]) {
      expect(Object.keys(patch), key).not.toContain(key);
    }
  });

  it("the confirm text names what is reset and what is kept", () => {
    const text = resetVoiceConfirmText();
    expect(text).toMatch(/puts back/);
    expect(text).toMatch(/keeps/);
    for (const kept of RESET_VOICE_KEEPS) expect(text).toContain(kept);
    expect(text).toMatch(/Hands-free stays off/);
  });
});

describe("FRIDAY voice card rules", () => {
  it("the mood list is the identity's own list plus Auto", () => {
    expect(MOOD_IDS[0]).toBe("");
    expect(MOOD_IDS.length).toBeGreaterThan(1);
  });

  it("a voice pick writes the per-engine map; the online Neural voice keeps the older rows in step", () => {
    const base = { engineVoices: {}, hindiVoice: "a", englishVoice: "b" };
    const edge = engineVoicePatch(base, "edge", "hi", "hi-IN-SwaraNeural");
    expect(engineVoiceOf(edge.engineVoices, "edge", "hi")).toBe("hi-IN-SwaraNeural");
    expect(edge.hindiVoice).toBe("hi-IN-SwaraNeural");
    expect(edge.englishVoice).toBeUndefined();
    const kokoro = engineVoicePatch(base, "kokoro", "hi", "hf_alpha");
    expect(kokoro.hindiVoice).toBeUndefined();
    expect(engineVoiceOf(kokoro.engineVoices, "kokoro", "hi")).toBe("hf_alpha");
  });

  it("lists only the voices that can speak a language", () => {
    const voices = [
      { id: "h", label: "H", language: "hi", gender: "f", styles: [] },
      { id: "e", label: "E", language: "en", gender: "f", styles: [] },
      { id: "any", label: "Any", language: "", gender: "f", styles: [] },
    ];
    expect(voicesForLanguage(voices, "hi").map((v) => v.id)).toEqual(["h", "any"]);
    expect(voicesForLanguage(voices, "en").map((v) => v.id)).toEqual(["e", "any"]);
  });

  it("names the loudness trim in plain words", () => {
    expect(loudnessLine(0)).toMatch(/shared level/);
    expect(loudnessLine(2)).toBe("+2.0 dB");
    expect(loudnessLine(-1.5)).toBe("-1.5 dB");
  });

  it("the offline line names a voice on this PC, never an online one, or says captions carry the reply", () => {
    const facts = {
      desktop: true,
      online: true,
      privacyMode: false,
      mode: "auto",
      billingAllowsPaid: false,
      localReady: true,
      kokoroReady: false,
      hindiLightReady: false,
      systemVoices: 1,
      browserSpeech: true,
      keys: {},
      cloud: { cloudEnabled: false, allowedProviders: [] },
    };
    const some = offlineFallback(facts);
    expect(some.line).toMatch(/^If offline: /);
    expect(some.engine).not.toBeNull();
    const none = offlineFallback({
      ...facts,
      localReady: false,
      systemVoices: 0,
      browserSpeech: false,
    });
    expect(none.line).toMatch(/captions/);
    expect(mapEngines([])).toEqual([]);
  });
});
