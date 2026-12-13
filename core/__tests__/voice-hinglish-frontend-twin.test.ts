import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { fixScript } from "../../src/lib/friday/voice-engine/hinglish-lexicon";
import {
  englishNumber,
  hindiNumber,
  spellNumbers,
} from "../../src/lib/friday/voice-engine/text-normalizer";

/** The same rows `kernel/tests/test_hinglish_frontend_twin.py` reads: the two front ends must agree on every one. */
const vectors = JSON.parse(
  readFileSync(
    path.join(__dirname, "../fixtures/voice-eval/hinglish-frontend-vectors.json"),
    "utf8",
  ),
) as {
  words: [string, string][];
  numbers: { n: number; hi: string; en: string }[];
  divergences: Record<string, [string, string]>;
  mixed: [string, string][];
};

describe("Hinglish front end: the TypeScript twin of the kernel", () => {
  it("has 100 distinct lexicon words", () => {
    expect(new Set(vectors.words.map(([w]) => w)).size).toBe(100);
  });

  it.each(vectors.words)("lexicon word %s is written %s", (roman, devanagari) => {
    expect(fixScript(roman, "codemix")).toBe(devanagari);
  });

  it.each(vectors.mixed)(
    "a word both languages use beside a Hindi word: %s",
    (roman, devanagari) => {
      expect(fixScript(roman, "codemix")).toBe(devanagari);
    },
  );

  it("leaves a plain English sentence alone", () => {
    expect(fixScript("to be or not to be", "codemix")).toBe("to be or not to be");
  });

  it("agrees with the kernel on every number row (Indian grouping up to 99 crore)", () => {
    for (const row of vectors.numbers) {
      expect(hindiNumber(row.n), `hi ${row.n}`).toBe(row.hi);
      expect(englishNumber(row.n), `en ${row.n}`).toBe(row.en);
    }
  });

  it("reads Indian-grouped digits in a Hindi span", () => {
    expect(spellNumbers("10,01,420", "hi")).toBe(hindiNumber(1001420));
    expect(spellNumbers("4,04,00,000", "hi")).toBe(hindiNumber(40400000));
  });

  it("keeps the words that the spoken reading spells on purpose apart from the lexicon", () => {
    // The voice writes यह and वह where the lexicon (used for transcripts) writes ये and वो; kaha is "said" there.
    for (const [roman, [lexicon]] of Object.entries(vectors.divergences)) {
      expect(fixScript(roman, "codemix"), roman).toBe(lexicon);
    }
  });

  it("does not invent words above 99 crore", () => {
    expect(hindiNumber(1_000_000_000)).toBe("1000000000");
    expect(englishNumber(1_000_000_000)).toBe("1000000000");
  });
});
