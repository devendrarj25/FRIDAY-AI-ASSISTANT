/**
 * Roman, Devanagari and Hinglish spellings of one question find one row: "mera naam kya hai" finds a fact stored in
 * Devanagari and the reverse. The pairs come from config/hinglish-lexicon.json, the file the voice engine and the
 * kernel read; recall keeps no copy.
 */
import { beforeEach, describe, expect, it } from "vitest";

import { expandQuery, expandScripts, retrievalTerms } from "../../src/lib/friday/brain/retrieval";
import { recallMemoryNow } from "../../src/lib/friday/brain/memory-recall";
import { memory } from "../../src/lib/friday/self/memory-engine";

const DEV_NAME = "मेरा नाम देव है";
const ROMAN_CITY = "mera sheher jaipur hai";

/** What a question recalls of the rows this test taught (the seeded identity rows are not its subject). */
function ownerRows(prompt: string): string[] {
  return recallMemoryNow({ prompt, record: false })
    .hits.filter((hit) => hit.item.source === "user")
    .map((hit) => hit.item.text);
}

function teach(title: string, text: string) {
  memory.remember({
    tier: "semantic",
    kind: "semantic",
    title,
    text,
    source: "user",
    verified: true,
    confidence: 0.9,
  });
}

describe("script variants", () => {
  beforeEach(() => memory.resetForTests());

  it("maps Roman Hindi to Devanagari and back from the shared lexicon", () => {
    const toDevanagari = expandScripts("mera naam kya hai");
    expect(toDevanagari).toContain("मेरा नाम");
    const toRoman = expandScripts("मेरा नाम क्या है");
    expect(toRoman.some((variant) => variant.includes("mera") && variant.includes("naam"))).toBe(
      true,
    );
    // A function word is left out of the other script: it would match every row.
    expect(toDevanagari.join(" ")).not.toMatch(/क्या|है/);
    expect(toRoman.join(" ")).not.toMatch(/\bkya\b|\bhai\b/);
  });

  it("returns nothing for text with no lexicon word, and nothing for empty text", () => {
    expect(expandScripts("the quarterly invoice")).toEqual([]);
    expect(expandScripts("   ")).toEqual([]);
    expect(expandQuery("the quarterly invoice")).toEqual(["the quarterly invoice"]);
  });

  it("offers each Roman spelling the lexicon lists for one Devanagari word", () => {
    const variants = expandScripts("आज");
    expect(variants).toContain("aaj");
    expect(variants).toContain("aj");
  });

  it("is part of the query expansion, so the ranker sees both scripts", () => {
    const variants = expandQuery("mera naam");
    expect(variants).toContain("मेरा नाम");
    expect(retrievalTerms(variants.join(" "))).toContain("नाम");
  });

  it("finds a Devanagari fact from a Roman question", () => {
    teach("Naam", DEV_NAME);
    teach("Shehar", ROMAN_CITY);
    expect(ownerRows("mera naam kya hai")[0]).toBe(DEV_NAME);
  });

  it("finds a Roman fact from a Devanagari question", () => {
    teach("Naam", "mera naam dev hai");
    teach("Tea", "mujhe chai pasand hai");
    expect(ownerRows("मेरा नाम क्या है")[0]).toBe("mera naam dev hai");
  });

  it("recalls nothing for a question made only of Hindi function words", () => {
    teach("Naam", DEV_NAME);
    teach("Tea", "मुझे चाय पसंद है");
    for (const prompt of ["क्या है", "है और से", "मैं को से"]) {
      expect(ownerRows(prompt)).toEqual([]);
    }
  });

  it("keeps an unrelated Devanagari fact out of an unrelated Roman question", () => {
    teach("Tea", "मुझे चाय पसंद है");
    expect(ownerRows("mera naam kya hai")).toEqual([]);
  });
});
