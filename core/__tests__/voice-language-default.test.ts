/**
 * The owner's recognition language defaults to Auto everywhere the renderer falls back (1.3): a fixed "hi-IN" fallback
 * sent every unset turn to the Hindi path. The dictation reads the language for every turn, so a change in Settings
 * applies to the next utterance. A line spoken with no turn language follows the reply's own script.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { speakingLanguageFor } from "../../src/lib/friday/assistant-mode";
import { DesktopDictation } from "../../src/lib/friday/voice-stt";

const source = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");

describe("the fallback language is auto", () => {
  it("no renderer fallback pins hi-IN for the recognition language", () => {
    for (const file of ["src/lib/friday/assistant-mode.ts", "src/lib/friday/doctor-engine.ts"]) {
      const text = source(file);
      expect(text).not.toMatch(/recognitionLang \|\| "hi-IN"/);
      expect(text).toMatch(/recognitionLang \|\| "auto"/);
    }
  });

  it("the dictation is given a reader, not a value fixed at construction", () => {
    expect(source("src/lib/friday/assistant-mode.ts")).toContain(
      'language: () => preferences.getSnapshot().voice.recognitionLang || "auto",',
    );
    let lang = "en-IN";
    const dictation = new DesktopDictation({
      language: () => lang,
      onFinal: () => undefined,
    } as never);
    const read = () => (dictation as unknown as { lang: () => string }).lang();
    expect(read()).toBe("en-IN");
    lang = "hi-IN";
    expect(read()).toBe("hi-IN");
    const fixed = new DesktopDictation({ language: "auto", onFinal: () => undefined } as never);
    expect((fixed as unknown as { lang: () => string }).lang()).toBe("auto");
  });
});

describe("speakingLanguageFor", () => {
  it("an explicit speaking or recognition language is kept", () => {
    expect(speakingLanguageFor("hello", { speechLang: "hi-IN" })).toBe("hi-IN");
    expect(speakingLanguageFor("नमस्ते", { speechLang: "en-US" })).toBe("en-US");
    expect(speakingLanguageFor("hello", { speechLang: "", recognitionLang: "en-IN" })).toBe(
      "en-IN",
    );
  });

  it("Auto, mixed or unset follows the reply's script", () => {
    expect(speakingLanguageFor("आपका काम हो गया", { speechLang: "auto" })).toBe("hi-IN");
    expect(speakingLanguageFor("Your task is done", { speechLang: "auto" })).toBe("en-IN");
    expect(speakingLanguageFor("Kaam ho gaya", { recognitionLang: "mixed" })).toBe("en-IN");
    expect(speakingLanguageFor("ठीक है", {})).toBe("hi-IN");
  });

  it("the speaker plan uses it", () => {
    expect(source("src/lib/friday/assistant-mode.ts")).toContain(
      'this.turnSpeaksHindi() ? "hi-IN" : speakingLanguageFor(spoken, voicePrefs),',
    );
  });
});
