/**
 * The live voice UX wiring: the mic test names the ear and its RTF, the voice test speaks the three fixed lines and
 * says what the front end is doing, the ear list covers every ear and never offers an English-only ear for Hindi,
 * and the sources keep every state (loading, empty, error with Retry, offline). Pure functions and source contracts:
 * no audio, no network, no clock.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  EAR_PICKS,
  SPEAK_TEST_LINES,
  captionMetaWords,
  earAnswered,
  earPickRows,
  earRtf,
  frontendLine,
  micTestEarLine,
  scriptLabel,
  speakTestReport,
} from "../../src/lib/friday/voice-engine/voice-test-plan";
import { modelCatalog } from "../../src/lib/friday/model-catalog";
import { voiceEngineById } from "../../src/lib/friday/voice-engine/voice-engine-registry";
import { LOCAL_VOICE_STYLES } from "../../src/lib/friday/preferences";
import { herVoiceRows } from "../../src/lib/friday/her-voice";
import { LOCAL_VOICE_CHOICES } from "../../src/lib/friday/voice-engine/friday-voice-profile";
import { voiceSettingsSource } from "./helpers/voice-settings-source";

const read = (file: string) => readFileSync(resolve(__dirname, "../..", file), "utf8");

describe("mic test: which ear answered, and RTF", () => {
  it("computes RTF from the timed read and the clip length", () => {
    expect(earRtf(1500, 3000)).toBe(0.5);
    expect(earRtf(4500, 3000)).toBe(1.5);
    expect(earRtf(0, 3000)).toBeNull();
    expect(earRtf(1000, 0)).toBeNull();
  });

  it("names the ear, the language and the RTF, and says when one is not reported", () => {
    const line = micTestEarLine({
      engine: "friday-ear-apex",
      model: "hinglish-ear-pro",
      language: "hi",
      elapsedMs: 1200,
      clipMs: 3000,
    });
    expect(line).toContain("ear friday-ear-apex (hinglish-ear-pro)");
    expect(line).toContain("language hi");
    expect(line).toContain("RTF 0.40 (faster than real time)");
    expect(micTestEarLine({ elapsedMs: 0, clipMs: 3000 })).toBe(
      "ear not reported · language not reported · RTF not measured",
    );
    expect(earAnswered({ engine: "whisper", model: "whisper" })).toBe("whisper");
  });

  it("is wired from the real transcribe result and the 3 second clip", () => {
    const source = read("src/lib/friday/assistant-mode.ts");
    expect(source).toContain("micTestEarLine({");
    expect(source).toMatch(/clipMs: MIC_TEST_MS/);
    expect(source).toMatch(/engine: result\?\.engine/);
    expect(read("src/lib/friday/voice-hearing.ts")).toContain("MIC_TEST_MS = 3000");
  });
});

describe("voice test: three fixed lines and the front end", () => {
  it("has one Roman Hinglish line, the same sentence in Devanagari, and one English line", () => {
    expect(SPEAK_TEST_LINES.map((line) => line.id)).toEqual([
      "roman-hinglish",
      "devanagari",
      "english",
    ]);
    expect(scriptLabel(SPEAK_TEST_LINES[0]!.text)).toBe("Roman");
    expect(scriptLabel(SPEAK_TEST_LINES[1]!.text)).toBe("mixed");
    expect(SPEAK_TEST_LINES[1]!.text).toMatch(/[ऀ-ॿ]/);
    expect(SPEAK_TEST_LINES[2]!.text).not.toMatch(/[ऀ-ॿ]/);
  });

  it("shows missing-data and an unreported front end instead of hiding them", () => {
    expect(frontendLine("ready")).toBe("front end ready");
    expect(frontendLine("missing-data")).toContain("missing-data");
    expect(frontendLine("missing-data")).toContain("stay as written");
    expect(frontendLine("")).toBe("front end not reported");
    expect(frontendLine(undefined)).toBe("front end not reported");
  });

  it("reports each line with its engine, a failed line with its reason, then the front end", () => {
    const [roman, deva, english] = SPEAK_TEST_LINES;
    const lines = speakTestReport(
      [
        { line: roman!, ok: true, engine: "supertonic-3", detail: "" },
        { line: deva!, ok: true, engine: "supertonic-3", detail: "" },
        { line: english!, ok: false, engine: "none", detail: "no speech engine could speak" },
      ],
      "missing-data",
    );
    expect(lines[0]).toBe("Roman Hinglish: supertonic-3 spoke");
    expect(lines[1]).toBe("Devanagari: supertonic-3 spoke");
    expect(lines[2]).toBe("English: not spoken (no speech engine could speak)");
    expect(lines[3]).toContain("missing-data");
  });

  it("reads the front end state from the speech runtime through the main process", () => {
    expect(read("kernel/voice_runtime.py")).toContain(
      '"voiceFrontend": tts_chain.frontend_state()',
    );
    expect(read("electron/neural-voice.cjs")).toContain("frontend: cleanToken(raw?.voiceFrontend)");
    expect(read("src/lib/friday/desktop.ts")).toMatch(/frontend\?: string;/);
    const source = read("src/lib/friday/assistant-mode.ts");
    expect(source).toContain("for (const line of SPEAK_TEST_LINES)");
    expect(source).toContain("status?.local?.tts?.frontend");
  });
});

describe("ear list", () => {
  it("covers Apex, Swift, turbo, IndicConformer, Vaani, Trelis, Parakeet v2 and Moonshine", () => {
    expect(EAR_PICKS.map((ear) => ear.label)).toEqual([
      "Apex (Hinglish Pro)",
      "Swift (Hinglish, small)",
      "Large turbo",
      "IndicConformer",
      "Vaani",
      "Trelis (opt-in)",
      "Parakeet v2",
      "Moonshine",
    ]);
  });

  it("names catalog models only, and English-only ears are the ones the registry says have no Hindi", () => {
    const ids = new Set(modelCatalog.map((model) => model.id));
    for (const ear of EAR_PICKS) {
      expect(ids.has(ear.id), ear.id).toBe(true);
      const row = voiceEngineById.get(ear.id);
      if (row) {
        const noHindi = row.languages.hi === "no" && row.languages.hinglish === "no";
        expect(ear.englishOnly, ear.id).toBe(noHindi);
      }
    }
    expect(EAR_PICKS.filter((ear) => ear.englishOnly).map((ear) => ear.id)).toEqual([
      "parakeet-ear",
      "moonshine-en",
    ]);
  });

  it("reports installed, not read, and which ear is answering, without inventing a state", () => {
    const unread = earPickRows({ installed: null });
    expect(unread.every((row) => row.installed === null && !row.inUse)).toBe(true);
    expect(unread[0]!.detail).toContain("not read yet");
    const rows = earPickRows({
      installed: { "hinglish-ear-pro": "1", "hindi-ear": "1" },
      engine: "friday-ear",
      model: "hinglish-ear-pro",
    });
    expect(rows.find((row) => row.id === "hinglish-ear-pro")).toMatchObject({
      installed: true,
      inUse: true,
    });
    expect(rows.find((row) => row.id === "hindi-ear")).toMatchObject({
      installed: true,
      inUse: false,
    });
    expect(rows.find((row) => row.id === "parakeet-ear")?.detail).toContain(
      "never asked for Hindi or Hinglish",
    );
    expect(rows.find((row) => row.id === "vaani")).toBeUndefined();
  });

  it("is on the Settings voice page and keeps the device hot-plug watcher", () => {
    const pickers = read("src/components/friday/settings/VoiceAudioPickers.tsx");
    expect(pickers).toContain("<VoiceEarList");
    expect(pickers).toContain('addEventListener?.("devicechange"');
    expect(pickers).toContain('removeEventListener?.("devicechange"');
    const list = read("src/components/friday/settings/VoiceEarList.tsx");
    expect(list).toContain("StatusPill");
    expect(list).not.toMatch(/setInterval|setTimeout/);
  });

  it("lists no cloud engine of its own (the billing firewall hides them in the mode status)", () => {
    const list = read("src/components/friday/settings/VoiceEarList.tsx");
    expect(list).not.toMatch(/sarvam|azure|groq|openai/i);
    expect(read("electron/voice-mode.cjs")).toMatch(/costs && !paid/);
  });

  it("keeps every local voice style in the local voice picker", () => {
    const source = voiceSettingsSource();
    expect(source).toContain("herVoiceRows(");
    // The one list both the first page and Voices & words draw; the two moods of her own voice are the mood row's.
    const listed = herVoiceRows([], []).map((row) => row.value);
    const moods = ["friday-bright", "friday-calm"];
    expect(listed).toEqual(
      LOCAL_VOICE_CHOICES.map((row) => row.id).filter((id) => !moods.includes(id)),
    );
    for (const style of LOCAL_VOICE_STYLES.filter(Boolean)) {
      expect(
        read("src/lib/friday/voice-library.ts") +
          read("src/lib/friday/voice-engine/friday-voice-profile.ts"),
      ).toContain(style);
    }
  });
});

describe("live transcript", () => {
  it("says hearing or heard and the script, only on what the ear heard", () => {
    expect(captionMetaWords({ who: "user", text: "kal meeting hai", partial: true })).toEqual([
      "hearing",
      "Roman",
    ]);
    expect(captionMetaWords({ who: "user", text: "कल meeting है", language: "hi" })).toEqual([
      "heard",
      "mixed",
      "hi",
    ]);
    expect(captionMetaWords({ who: "friday", text: "ठीक है" })).toEqual([]);
    expect(scriptLabel("12")).toBe("digits");
    expect(scriptLabel("")).toBe("");
  });

  it("is used by the caption row", () => {
    expect(read("src/components/friday/VoiceTranscript.tsx")).toContain(
      "captionMetaWords(caption)",
    );
  });
});

describe("states and controls", () => {
  it("the voice test has an error state with Retry and a result list", () => {
    const source = read("src/components/friday/VoiceDiagnostics.tsx");
    expect(source).toContain('aria-label="Voice test result"');
    expect(source).toContain("Voice test failed");
    expect(source).toMatch(/Retry\s*<\/Button>/);
  });

  it("the live meter, the stop-speaking button and the barge-in rows stay", () => {
    expect(read("src/components/friday/VoiceLevelMeter.tsx")).toContain("voiceGate.subscribe");
    expect(read("src/components/friday/AutoMode.tsx")).toContain('label="Stop speaking"');
    expect(read("src/components/friday/settings/VoiceEarsSettings.tsx")).toContain("bargeInRow");
  });
});
