/**
 * config/memory-cues.json is the one table of memory cue words (English, Roman Hinglish, Devanagari). The TypeScript
 * readers compile it, every cue matches its own words, and the credential markers stay in their own table.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { considerMemory } from "../../src/lib/friday/brain/memory-policy";
import {
  classifyPersonalSensitivity,
  compileCues,
  cueRegexes,
  cueVersion,
  hasCue,
  relationFor,
  relationWords,
} from "../../src/lib/friday/self/memory-cues";
import { classifyMemoryKind, meaningsDisagree } from "../../src/lib/friday/self/memory-engine";

const ROOT = resolve(__dirname, "../..");
const raw = readFileSync(resolve(ROOT, "config/memory-cues.json"), "utf8");
const table = JSON.parse(raw) as {
  version: string;
  durable: string[];
  standing: string[];
  preference: string[];
  like: string[];
  oneOff: string[];
  negation: string[];
  remember: string[];
  relations: Record<string, string>;
  personal: Record<string, string[]>;
  sensitive: Record<string, string[]>;
  untrustedOrigins: string[];
};
const read = (rel: string) => readFileSync(resolve(ROOT, rel), "utf8");

/** A sample word for a cue: the cue itself with a `*` given a suffix and a space kept as one space. */
const sample = (cue: string) => cue.replace(/\*/g, "xyz");

describe("the cue table", () => {
  it("is plain ASCII: Devanagari is written as escapes, like the other tables", () => {
    expect(/[^\x00-\x7f]/.test(raw)).toBe(false);
    expect(raw).toMatch(/\\u0[9a]/);
  });

  it("is read by the TypeScript readers, and the version matches", () => {
    expect(cueVersion).toBe(table.version);
    for (const file of ["src/lib/friday/self/memory-cues.ts"]) {
      expect(read(file)).toContain('config/memory-cues.json"');
    }
    for (const file of [
      "src/lib/friday/self/memory-engine.ts",
      "src/lib/friday/brain/memory-extract.ts",
      "src/lib/friday/brain/memory-policy.ts",
    ]) {
      expect(read(file)).toContain('/memory-cues"');
    }
  });

  it("compiles every list, and every cue matches itself in a sentence", () => {
    const lists: Record<string, string[]> = {
      durable: table.durable,
      standing: table.standing,
      preference: table.preference,
      like: table.like,
      oneOff: table.oneOff,
      negation: table.negation,
      remember: table.remember,
      ...Object.fromEntries(
        Object.entries(table.sensitive).map(([name, words]) => [`sensitive.${name}`, words]),
      ),
      ...Object.fromEntries(
        Object.entries(table.personal).map(([name, words]) => [`personal.${name}`, words]),
      ),
    };
    for (const [name, words] of Object.entries(lists)) {
      expect(cueRegexes[name], name).toBeInstanceOf(RegExp);
      expect(words.length, name).toBeGreaterThan(0);
      for (const word of words) {
        const re = compileCues([word]);
        expect(re.test(`so ${sample(word)} here`), `${name}: ${word}`).toBe(true);
        expect(re.test(`so ${sample(word)}`), `${name}: ${word} at the end`).toBe(true);
      }
    }
    expect(compileCues([]).test("anything")).toBe(false);
  });

  it("a cue is bounded by letters, in Roman and in Devanagari", () => {
    expect(hasCue("standing", "roz subah")).toBe(true);
    expect(hasCue("standing", "rose garden")).toBe(false);
    expect(hasCue("negation", "kuch nahi")).toBe(true);
    expect(hasCue("negation", "nahiin")).toBe(false);
    expect(hasCue("durable", "मुझे पसंद है")).toBe(true);
    expect(hasCue("durable", "अपसंदगी")).toBe(false);
  });

  it("has every relation word mapped, longest first, with Devanagari forms", () => {
    expect(relationFor("bhai")).toBe("brother");
    expect(relationFor("भाई")).toBe("brother");
    expect(relationFor("nobody")).toBeNull();
    const words = relationWords();
    expect(words).toHaveLength(Object.keys(table.relations).length);
    expect(words[0]!.length).toBeGreaterThanOrEqual(words.at(-1)!.length);
  });
});

describe("the readers use it", () => {
  it("Hinglish and Devanagari standing words make a preference; English is unchanged", () => {
    expect(classifyMemoryKind("mujhe chai pasand hai")).toBe("preference");
    expect(classifyMemoryKind("hamesha dark mode")).toBe("preference");
    expect(classifyMemoryKind("मुझे चाय पसंद है")).toBe("preference");
    expect(classifyMemoryKind("I prefer the quiet room")).toBe("preference");
    expect(classifyMemoryKind("my favorite colour is teal and green and blue")).toBe("episodic");
    expect(classifyMemoryKind("short")).toBe("working");
  });

  it("a Hinglish negation is a disagreement", () => {
    expect(meaningsDisagree("mujhe chai pasand hai", "mujhe chai pasand nahi")).toBe(true);
    expect(meaningsDisagree("mujhe chai pasand hai", "mujhe coffee pasand nahi")).toBe(false);
    expect(meaningsDisagree("मुझे चाय पसंद है", "मुझे चाय पसंद नहीं")).toBe(true);
    expect(meaningsDisagree("I prefer tea", "I do not prefer tea")).toBe(false);
  });

  it("the standing words keep a line durable in the policy, in all three scripts", () => {
    for (const text of [
      "mera naam Dev hai aur main Jaipur mein hoon",
      "hamesha subah chai peeta hoon main",
      "मेरा नाम देव है और मैं काम करता हूँ",
    ]) {
      expect(considerMemory({ text }).tier, text).toBe("permanent");
    }
  });

  it("private subjects are classed in every script and relationships are only personal", () => {
    expect(classifyPersonalSensitivity("mujhe diabetes hai")).toEqual({
      sensitivity: "sensitive",
      category: "health",
    });
    expect(classifyPersonalSensitivity("meri tankhwah kam hai").category).toBe("money");
    expect(classifyPersonalSensitivity("मेरा धर्म").sensitivity).toBe("sensitive");
    expect(classifyPersonalSensitivity("mera bhai Rahul hai")).toEqual({
      sensitivity: "personal",
      category: "relationships",
    });
    expect(classifyPersonalSensitivity("mujhe chai pasand hai").sensitivity).toBe("public");
  });
});

describe("the credential markers stay apart", () => {
  it("the privacy firewall readers do not read this table, and this table holds no credential marker", () => {
    expect(read("electron/privacy-firewall.cjs")).not.toContain("memory-cues");
    expect(read("kernel/privacy.py")).not.toContain("memory-cues");
    const everything = JSON.stringify(table).toLowerCase();
    for (const marker of ["password", "otp", "cvv", "api key", "aadhaar"]) {
      expect(everything).not.toContain(marker);
    }
  });
});
