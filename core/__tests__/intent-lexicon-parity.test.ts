import { describe, expect, it } from "vitest";
import {
  CONSEQUENTIAL_GROUPS,
  LEXICON,
  VERB_GROUPS,
  consequentialGroup,
  foldScript,
  hasCorrection,
  hasPointer,
  lexFindWord,
  lexHas,
  looksLikeQuestion,
  opensWithQuestion,
  routable,
  splitConnected,
  stripParallel,
  verbGroupsIn,
} from "../../src/lib/friday/brain/lexicon";

describe("the shared lexicon: every group exists in English, Hinglish and Devanagari", () => {
  it.each(Object.keys(LEXICON))("%s has all three scripts", (id) => {
    const entry = LEXICON[id as keyof typeof LEXICON];
    expect(entry.en.length, `${id} en`).toBeGreaterThan(0);
    expect(entry.hinglish.length, `${id} hinglish`).toBeGreaterThan(0);
    expect(entry.hi.length, `${id} hi`).toBeGreaterThan(0);
  });

  it("every verb group matches at least one of its own terms in each script", () => {
    for (const id of VERB_GROUPS) {
      const entry = LEXICON[id];
      for (const script of ["en", "hinglish", "hi"] as const) {
        const term = entry[script][0]!.replace(/\*$/, "");
        expect(lexHas(id, term, [script]), `${id}/${script}: ${term}`).toBe(true);
      }
    }
  });

  it("the consequential groups are verb groups", () => {
    for (const id of CONSEQUENTIAL_GROUPS) expect(VERB_GROUPS).toContain(id);
  });
});

describe("script-aware matching", () => {
  it("does not cut Devanagari in the middle of a word (no \\b)", () => {
    expect(lexHas("delete", "फाइल हटाओ")).toBe(true);
    expect(lexHas("delete", "सब फ़ाइलें हटा दो")).toBe(true);
    // a stem is allowed more letters, a whole word is not
    expect(lexHas("open", "kholo")).toBe(true);
    expect(lexHas("open", "openness")).toBe(false);
    expect(lexHas("close", "disclose")).toBe(false);
  });

  it("finds the whole word a stem matched", () => {
    expect(lexFindWord("open", "नोटपैड खोलो")).toBe("खोलो");
    expect(lexFindWord("open", "chrome kholo")).toBe("kholo");
  });

  it("reads questions, pointers and corrections in all three scripts", () => {
    for (const line of ["what is this", "kya hai ye", "क्या है ये", "is it ready?"])
      expect(looksLikeQuestion(line), line).toBe(true);
    expect(opensWithQuestion("कैसे करते हैं")).toBe(true);
    expect(opensWithQuestion("फाइल हटाओ")).toBe(false);
    expect(hasPointer("usko khol do")).toBe(true);
    expect(hasPointer("उसको खोल दो")).toBe(true);
    expect(hasCorrection("nahi wo nahi")).toBe(true);
    expect(hasCorrection("नहीं वो नहीं")).toBe(true);
    expect(hasCorrection("open the file")).toBe(false);
  });

  it("names the consequential group of a line", () => {
    expect(consequentialGroup("सब फाइलें हटा दो")).toBe("delete");
    expect(consequentialGroup("restart kar do")).toBe("shutdown");
    expect(consequentialGroup("what time is it")).toBeNull();
    expect(verbGroupsIn("chrome kholo", ["hinglish"])).toContain("open");
  });

  it("folds Devanagari words the voice tables know into Roman, and leaves the rest", () => {
    expect(foldScript("कल सुबह")).toBe("kal subah");
    expect(foldScript("नोटपैड")).toBe("नोटपैड");
  });
});

describe("what the routers read", () => {
  it("leaves an English prompt exactly as it was", () => {
    const text = "Open Chrome and then play music";
    expect(routable(text)).toBe(text);
  });

  it("adds the English verb for a Hinglish or Devanagari one, once", () => {
    expect(routable("chrome kholo")).toContain("open");
    expect(routable("रिपोर्ट बनाओ फिर राहुल को भेज दो")).toMatch(/create/);
    expect(routable("रिपोर्ट बनाओ फिर राहुल को भेज दो")).toMatch(/then/);
    const once = routable("chrome kholo");
    expect(routable(once)).toBe(once);
  });
});

describe("the one splitter", () => {
  it("splits on then-connectors in every script, and on a list", () => {
    expect(splitConnected("open chrome and then play music").map((s) => s.text)).toEqual([
      "open chrome",
      "play music",
    ]);
    expect(splitConnected("report banao, uske baad Rahul ko bhej do").length).toBe(2);
    expect(splitConnected("रिपोर्ट बनाओ फिर राहुल को भेज दो").length).toBe(2);
    expect(splitConnected("1. check disk 2. clean temp").map((s) => s.connector)).toEqual([
      "start",
      "list",
    ]);
  });

  it("a single clause, or a date phrase with next, stays one step", () => {
    expect(splitConnected("meeting next week with the team")).toHaveLength(1);
    expect(splitConnected("what is the weather")).toHaveLength(1);
    expect(splitConnected("")).toEqual([]);
  });

  it("removes the at-the-same-time marker", () => {
    expect(stripParallel("open notepad and open chrome at the same time")).toBe(
      "open notepad and open chrome",
    );
  });
});
