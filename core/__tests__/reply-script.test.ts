/**
 * One rule for the language and the letters of an answer (brain/turn-hints.ts replyScript), for the ear's hints, a typed
 * line and every pinned language: Hinglish first, English for English, Roman on the screen, two scripts for the voice.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { typedLanguageLine } from "../../src/lib/friday/chat-turn";
import { identity } from "../../src/lib/friday/brain/identity";
import {
  asksForDevanagari,
  replyScript,
  type ReplyPin,
  type ReplySurface,
  type TurnHintLang,
} from "../../src/lib/friday/brain/turn-hints";
import { styleContract, voiceModeBlock } from "../../src/lib/friday/conversation-style";

const DEVA = /[\u0900-\u097F]/;

describe("what he used decides the answer, the surface its letters", () => {
  const table: Array<[TurnHintLang, ReplySurface, string | null, string | null]> = [
    ["hi-en", "chat", "hinglish", "latin"],
    ["hi", "chat", "hinglish", "latin"],
    ["en", "chat", "english", "latin"],
    ["", "chat", null, null],
    ["hi-en", "voice", "hinglish", "mixed"],
    ["hi", "voice", "hinglish", "mixed"],
    ["en", "voice", "english", "latin"],
    ["", "voice", null, null],
  ];
  it.each(table)("%s on %s gives %s in %s letters", (lang, surface, language, letters) => {
    const got = replyScript(surface, lang);
    expect(got ? [got.language, got.letters] : [null, null]).toEqual([language, letters]);
  });

  it("a pinned language wins over every line, and only pinned Hindi puts Devanagari on the screen", () => {
    for (const lang of ["hi", "hi-en", "en", ""] as TurnHintLang[]) {
      const at = (surface: ReplySurface, pin: ReplyPin) => replyScript(surface, lang, pin)!.letters;
      expect(at("chat", "hinglish")).toBe("latin");
      expect(at("chat", "hindi")).toBe("devanagari");
      expect(at("chat", "english")).toBe("latin");
      expect(at("voice", "hinglish")).toBe("mixed");
      expect(at("voice", "hindi")).toBe("mixed");
      expect(at("voice", "english")).toBe("latin");
    }
  });

  it("the sample in a rule is written the way the rule asks", () => {
    expect(replyScript("chat", "hi-en")!.line).not.toMatch(DEVA);
    expect(replyScript("voice", "hi-en")!.line).toMatch(/हाँ, ये idea मुझे पसंद आया।/);
    // A small model repeats a sample: it may never claim that something was done.
    for (const surface of ["chat", "voice"] as ReplySurface[])
      for (const pin of ["hinglish", "hindi", "english"] as ReplyPin[]) {
        const { line, turnLine } = replyScript(surface, "", pin)!;
        expect(`${line} ${turnLine}`).not.toMatch(/हो गया|कर दिया|ho gaya|kar diya|\bdone\b/i);
      }
  });
});

describe("a typed line", () => {
  it("is read by the same rule, and short lines only when they surely are Hinglish", () => {
    expect(typedLanguageLine("kal ka plan batao na")).toContain("Hinglish, only in Latin letters");
    expect(typedLanguageLine("मेरी फ़ाइल खोलो")).toContain("Hinglish, only in Latin letters");
    expect(typedLanguageLine("theek hai")).toContain("Hinglish");
    expect(typedLanguageLine("what is the weather today")).toContain("English.");
    expect(typedLanguageLine("open chrome")).toBe("");
  });

  it("that asks for Hindi letters or a translation gets no rule against them", () => {
    for (const line of [
      "ye hindi me likho",
      "write it in Hindi please",
      "देवनागरी में लिखो",
      "is line ka anuvad karo",
      "translate this paragraph",
    ]) {
      expect(asksForDevanagari(line), line).toBe(true);
      expect(typedLanguageLine(line), line).toBe("");
    }
    for (const line of ["hindi songs chalao", "kal ka plan batao", "transfer the file"])
      expect(asksForDevanagari(line), line).toBe(false);
  });
});

describe("the standing prompt says the same thing for its surface", () => {
  afterEach(() => {
    identity.updateProfile({ replyLanguage: "follow-user" });
    vi.restoreAllMocks();
  });

  const language = (text: string) => text.split("\n").find((row) => row.startsWith("Language:"))!;

  it("typed chat is told Roman, speech is told two scripts, and neither prompt holds the other rule", () => {
    const chat = language(identity.compile());
    expect(chat).toContain("Never use Devanagari letters.");
    const voice = language(identity.compile(undefined, { lean: true }));
    expect(voice).toContain("Hindi words in Devanagari, English words in Latin letters");
    expect(voice).not.toContain("Never use Devanagari letters");
  });

  it("a pinned language stands in both", () => {
    identity.updateProfile({ replyLanguage: "english" });
    expect(language(identity.compile())).toContain("simple Indian English");
    expect(language(identity.compile(undefined, { lean: true }))).toContain(
      "simple Indian English",
    );
    identity.updateProfile({ replyLanguage: "hindi" });
    expect(language(identity.compile())).toContain("Hindi written in Devanagari");
  });

  it("she is one person in chat and voice: sweet, playful, friendly, feminine, never human", () => {
    expect(styleContract()).toMatch(
      /same sweet, playful, friendly young woman in chat and by voice/,
    );
    expect(styleContract()).toMatch(/Never claim to be human/);
    for (const brief of [false, true]) {
      expect(voiceModeBlock({ brief })).toMatch(/sweet, warm, polite young woman's voice/);
      expect(voiceModeBlock({ brief })).toMatch(/feminine/);
      expect(voiceModeBlock({ brief })).toMatch(/never claim to be human/i);
    }
    expect(voiceModeBlock({ brief: true }).length).toBeLessThan(voiceModeBlock().length * 0.75);
  });
});
