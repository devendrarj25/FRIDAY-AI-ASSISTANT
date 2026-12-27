import { describe, expect, it } from "vitest";
import {
  detectTurnLanguage,
  ROMAN_HINGLISH_SHARE,
  SHORT_TURN_WORDS,
} from "../../src/lib/friday/voice-engine/hinglish-lexicon";
import { buildTurnRecord, languageMix } from "../../src/lib/friday/voice-engine/stream-session";
import { cleanTurnHints, replyLanguageLine } from "../../src/lib/friday/brain/turn-hints";

describe("one turn-language detector for the Brain hint and her own lines", () => {
  it("names its thresholds", () => {
    expect(ROMAN_HINGLISH_SHARE).toBe(0.3);
    expect(SHORT_TURN_WORDS).toBe(3);
  });

  const roman = [
    "kal subah meeting hai, mujhe yaad dilana",
    "mujhe kal ka schedule batao",
    "abhi kya kar rahe ho",
    "mujhe ek second dekho abhi",
    "mera phone kahan hai",
    "yaar ye report kal tak chahiye",
    "aaj ka mausam kaisa hai",
    "tum mujhe bata sakte ho kya",
  ];
  for (const line of roman) {
    it(`romanised Hinglish is hi-en: ${line}`, () => {
      const got = detectTurnLanguage(line, "en");
      expect(got.lang).toBe("hi-en");
      expect(got.romanised).toBe(true);
    });
  }

  const english = [
    "open the quarterly report please",
    "what is the weather like tomorrow",
    "remind me about the meeting at nine",
    "send the invoice to Rahul Sharma",
    "play some music while I work",
    "do you know where the main file is",
  ];
  for (const line of english) {
    it(`plain English stays en: ${line}`, () => {
      const got = detectTurnLanguage(line, "en");
      expect(got.lang).toBe("en");
      expect(got.romanised).toBe(false);
    });
  }

  it("Devanagari is hi and not romanised", () => {
    expect(detectTurnLanguage("कल सुबह मीटिंग है", "en")).toEqual({ lang: "hi", romanised: false });
    expect(detectTurnLanguage("हाँ", "")).toEqual({ lang: "hi", romanised: false });
  });

  it("mixed scripts are hi-en", () => {
    expect(detectTurnLanguage("कल की meeting cancel करो", "en")).toEqual({
      lang: "hi-en",
      romanised: false,
    });
  });

  it("very short lines and digits keep the declared language", () => {
    expect(detectTurnLanguage("ruko", "en").lang).toBe("en");
    expect(detectTurnLanguage("kya hai", "en").lang).toBe("en");
    expect(detectTurnLanguage("kya hai", "hi").lang).toBe("hi");
    expect(detectTurnLanguage("12 34", "en").lang).toBe("en");
    expect(detectTurnLanguage("12 34 56", "hi").lang).toBe("hi");
    expect(detectTurnLanguage("", "").lang).toBe("");
  });

  it("an English line with a Hindi name stays English", () => {
    expect(detectTurnLanguage("call Kabir about the project plan", "en").lang).toBe("en");
  });

  it("a declared Hindi or Hinglish ear is kept for romanised text", () => {
    expect(detectTurnLanguage("kal ki meeting", "hi").lang).toBe("hi");
    expect(detectTurnLanguage("kal subah meeting hai", "hi-en").lang).toBe("hi-en");
  });

  it("the Brain's turn record uses it", () => {
    expect(languageMix("kal subah meeting hai, mujhe yaad dilana", "en").lang).toBe("hi-en");
    expect(languageMix("open the report", "en").lang).toBe("en");
  });
});

/** The ear reads Hindi from Devanagari, so a spoken answer to a Roman Hinglish line is Hinglish in both scripts. */
const SPOKEN_HINGLISH =
  'Reply language for this turn: Hinglish, Hindi words in Devanagari, English words in Latin letters, e.g. "अरे, tension मत लो!"';
/** On the screen the owner reads the letters he types. */
const TYPED_HINGLISH =
  "Reply language for this turn: Hinglish, only in Latin letters (no Devanagari).";

describe("a Roman Hinglish line gets a Hinglish reply line, in the letters of its surface", () => {
  for (const line of [
    "kya haal hai aaj mausam kaisa hai",
    "aaj ka weather kaisa hai batao",
    "kal subah meeting hai, mujhe yaad dilana",
  ]) {
    it(`"${line}" reads as romanised Hinglish with no script mix and asks for Hinglish`, () => {
      const detected = detectTurnLanguage(line, "en");
      const { lang, mix } = languageMix(line, "en");
      expect(lang).toBe("hi-en");
      expect(mix).toBe(0);
      expect(detected.romanised).toBe(true);
      const hints = cleanTurnHints({ lang, mix, romanised: detected.romanised });
      expect(replyLanguageLine(hints, false)).toBe(SPOKEN_HINGLISH);
      expect(replyLanguageLine(hints, false, "chat")).toBe(TYPED_HINGLISH);
    });
  }

  // The hint the Brain gets, built as assistant-mode turnHints() builds it from a heard turn record.
  const heardHints = (text: string, declaredLanguage: string) => {
    const t = buildTurnRecord({ text, declaredLanguage, facts: null });
    return cleanTurnHints({
      lang: t.lang,
      mix: t.mix,
      romanised: t.romanised && detectTurnLanguage(t.text).romanised,
    });
  };

  it("a heard Roman Hinglish turn reaches the reply line as Hinglish", () => {
    expect(replyLanguageLine(heardHints("kya haal hai aaj mausam kaisa hai", ""), false)).toBe(
      SPOKEN_HINGLISH,
    );
  });

  it("an English line with one borrowed Hindi word on a Hinglish ear is not told to answer in Hinglish", () => {
    const line = "remind me about the meeting kal at nine";
    // The record flags the one Roman Hindi word for speech, but the line is English.
    expect(buildTurnRecord({ text: line, declaredLanguage: "hi-en", facts: null }).romanised).toBe(
      true,
    );
    const reply = replyLanguageLine(heardHints(line, "hi-en"), false);
    expect(reply).toContain("main language: English, or");
    expect(reply).not.toBe(SPOKEN_HINGLISH);
  });

  it("an English line with one Devanagari word and one Roman Hindi word keeps the main-language line", () => {
    const reply = replyLanguageLine(
      heardHints("please remind me kal about the मीटिंग in office tomorrow morning", ""),
      false,
    );
    expect(reply).toContain("main language: English, or");
    expect(reply).not.toBe(SPOKEN_HINGLISH);
  });

  it("a plain English line is still answered in English", () => {
    const line = "open the report";
    const { lang, mix } = languageMix(line, "en");
    const detected = detectTurnLanguage(line, "en");
    expect(
      replyLanguageLine(cleanTurnHints({ lang, mix, romanised: detected.romanised }), false),
    ).toBe("Reply language for this turn: English.");
  });
});
