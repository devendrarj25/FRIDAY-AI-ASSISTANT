import { describe, expect, it } from "vitest";

import { isSelfEchoTranscript, isWakeToken, matchWakeWord } from "../../src/lib/friday/wake-word";

describe("wake word spellings an ear really writes", () => {
  it("accepts the Devanagari variants, the nukta form included", () => {
    for (const spelling of ["फ्रीडे", "फ़्राइडे", "फ्राइडे", "फ़्राईडे", "फ्रायडे"]) {
      expect(isWakeToken(spelling, "friday"), spelling).toBe(true);
    }
    expect(isWakeToken("फ्राइ", "friday")).toBe(false);
  });

  it("wakes on a Devanagari name inside a Hindi command", () => {
    const hit = matchWakeWord("फ्रीडे यूट्यूब खोलो", "friday");
    expect(hit.matched).toBe(true);
    expect(hit.leading).toBe(true);
    expect(hit.command).toBe("यूट्यूब खोलो");
  });

  it("joins two tokens that the ear split: 'fry day', 'फ्राई डे'", () => {
    const hit = matchWakeWord("hey fry day open notepad", "friday");
    expect(hit.matched).toBe(true);
    expect(hit.leading).toBe(true);
    expect(hit.command).toBe("open notepad");
    expect(matchWakeWord("फ्राई डे समय क्या है", "friday").command).toBe("समय क्या है");
    // ordinary words that do not make the name stay ordinary
    expect(matchWakeWord("fry the rice today", "friday").matched).toBe(false);
  });

  it("keeps the real tolerance: one slip wakes, two do not", () => {
    for (const ok of ["fridey", "frday", "fridy", "Friday,"])
      expect(isWakeToken(ok, "friday")).toBe(true);
    for (const no of ["freeday", "frydey", "fraidy"]) expect(isWakeToken(no, "friday")).toBe(false);
  });
});

describe("Hindi and Hinglish call words and spellings (owner run of 2026-12-20)", () => {
  it("strips the call word in front of her name: suno, oye, arey, ऐ, सुनो", () => {
    const hit = matchWakeWord("suno friday lights band karo", "friday");
    expect(hit).toMatchObject({ matched: true, leading: true, command: "lights band karo" });
    expect(matchWakeWord("oye fraide", "friday")).toMatchObject({
      matched: true,
      leading: true,
      command: "",
    });
    expect(matchWakeWord("ऐ फ्राइडे", "friday")).toMatchObject({ matched: true, leading: true });
    expect(matchWakeWord("सुनो फ्राइडे टाइम बताओ", "friday").command).toBe("टाइम बताओ");
    expect(matchWakeWord("arey friday sun na", "friday").leading).toBe(true);
    expect(matchWakeWord("hey fryday", "friday")).toMatchObject({ matched: true, leading: true });
  });

  it("knows the two-edit Hinglish spellings by name, and nothing near them", () => {
    for (const ok of ["fraide", "fraidey", "fryday", "frayday", "phriday"])
      expect(isWakeToken(ok, "friday"), ok).toBe(true);
    for (const no of ["afraid", "fried", "fraidy", "frydey", "freeday"])
      expect(isWakeToken(no, "friday"), no).toBe(false);
  });
});

describe("her own voice coming back through the microphone, in either script", () => {
  it("Roman Hindi spoken, Devanagari heard", () => {
    expect(
      isSelfEchoTranscript("ठीक है मैं अभी करती हूँ", "theek hai main abhi karti hoon", {
        speaking: true,
      }),
    ).toBe(true);
  });

  it("Devanagari spoken, Roman heard", () => {
    expect(
      isSelfEchoTranscript("kya aap mujhe sun rahe hain", "क्या आप मुझे सुन रहे हैं", {
        speaking: true,
      }),
    ).toBe(true);
  });

  it("her voice from the loudspeaker, written down wrong, is still hers while she speaks", () => {
    const hers = "Har raat woh chhat par jaati aur unhe ginti thi.";
    for (const heard of ["Harat", "हा रात वह छत आरो जाती", "हर रात वो छत पर"]) {
      expect(isSelfEchoTranscript(heard, hers, { speaking: true }), heard).toBe(true);
      if (heard === "Harat")
        expect(isSelfEchoTranscript(heard, hers, { speaking: false })).toBe(false);
    }
    for (const his of [
      "भारत की राजधानी क्या है",
      "stop",
      "ruko",
      "haan",
      "open the calculator",
      "नोटपैड खोल दो",
      "मुझे कुछ और बताओ",
    ])
      expect(isSelfEchoTranscript(his, hers, { speaking: true }), his).toBe(false);
  });

  it("the owner's different words in the other script are not an echo", () => {
    expect(
      isSelfEchoTranscript("मुझे संगीत बजाओ", "theek hai main abhi karti hoon", { speaking: true }),
    ).toBe(false);
  });

  it("the existing same-script rules still hold", () => {
    expect(isSelfEchoTranscript("open it now", "Do you want me to open it now?", {})).toBe(true);
    expect(
      isSelfEchoTranscript("open it", "Do you want me to open it now?", { speaking: false }),
    ).toBe(false);
  });
});

describe("the slips of the Hindi ear on her name", () => {
  it.each(["फ्रादे", "फ्राडे", "फ्रईदे", "फ़्रिदय", "फ्राईद", "फ्राइदए", "फ्राइडए", "फ्रायद्य"])(
    "%s wakes her",
    (word) => {
      expect(matchWakeWord(`${word} अभी टाइम क्या हुआ है`)).toMatchObject({
        matched: true,
        command: "अभी टाइम क्या हुआ है",
      });
    },
  );
  it.each(["फ्रा नहीं", "फ्र नहीं", "फ्राई नई"])("and split in two: %s", (words) => {
    expect(matchWakeWord(`${words} कल का मौसम कैसा रहेगा`).command).toBe("कल का मौसम कैसा रहेगा");
    expect(matchWakeWord(`आज ${words} बनाओ`).matched).toBe(false);
  });
  it("and with only its first half, at the head of a real line", () => {
    expect(matchWakeWord("फ्रई अभी टाइम क्या हुआ है").command).toBe("अभी टाइम क्या हुआ है");
    for (const line of [
      "फ्रई करो",
      "फ्री में क्या क्या मिलता है",
      "फ्राई पैन गरम कर दो ज़रा",
      "अभी फ्रई टाइम क्या हुआ",
    ])
      expect(matchWakeWord(line).matched, line).toBe(false);
  });
  it.each(["फ्राइड राइस बनाओ", "फ्री में दे दो", "फायदा क्या है", "प्राइवेट फाइल खोलो"])(
    "%s does not",
    (line) => expect(matchWakeWord(line).matched).toBe(false),
  );
});
