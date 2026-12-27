/**
 * As shipped a voice turn speaks at most three sentences or about 320 characters (Settings, Spoken answers), then one short "the rest is on screen" line;
 * the caption and the chat keep the whole reply (the owner's run of 2026-12-21: a 13 KB reply was read aloud whole).
 * What was spoken is tracked by message id, so a replaced or trimmed transcript never replays an old reply.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
  VOICE_SPOKEN_MAX_CHARS,
  VOICE_SPOKEN_MAX_SENTENCES,
  cappedSpokenLines,
  freshSpokenCap,
  spokenCapStep,
  spokenTailLine,
} from "../../src/lib/friday/brain/cognitive-route";
import { voiceModeBlock } from "../../src/lib/friday/conversation-style";
import {
  autoMoodFor,
  cleanReplyLength,
  noteSpokenTurn,
  resetSpokenManner,
  spokenManner,
} from "../../src/lib/friday/voice-engine/spoken-manner";

const source = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");

function run(sentences: string[]) {
  let cap = freshSpokenCap();
  const said: string[] = [];
  let tails = 0;
  for (const sentence of sentences) {
    const step = spokenCapStep(cap, sentence);
    cap = step.cap;
    if (step.say) said.push(sentence);
    if (step.tail) tails += 1;
  }
  return { said, tails };
}

describe("spokenCapStep", () => {
  it("says at most three sentences, then the tail exactly once", () => {
    const out = run(["One.", "Two.", "Three.", "Four.", "Five."]);
    expect(VOICE_SPOKEN_MAX_SENTENCES).toBe(3);
    expect(out.said).toEqual(["One.", "Two.", "Three."]);
    expect(out.tails).toBe(1);
  });

  it("stops at the character limit, but the first sentence is always said", () => {
    const long = "x".repeat(VOICE_SPOKEN_MAX_CHARS + 200);
    const first = run([long, "Short."]);
    expect(first.said).toEqual([long]);
    expect(first.tails).toBe(1);
    const mid = run(["a".repeat(250) + ".", "b".repeat(200) + ".", "c."]);
    expect(mid.said).toHaveLength(1);
    expect(mid.tails).toBe(1);
  });

  it("a short reply is said whole with no tail; blank pieces count for nothing", () => {
    const out = run(["Done.", "  ", "The file is saved."]);
    expect(out.said).toEqual(["Done.", "The file is saved."]);
    expect(out.tails).toBe(0);
  });
});

describe("the owner's Spoken answers setting", () => {
  beforeEach(() => resetSpokenManner());
  const eight = "One. Two. Three. Four. Five. Six. Seven. Eight.";

  it("holds each length one sentence above what the prompt asks for, so a good answer is never cut", () => {
    const said = (length: "short" | "normal" | "long") =>
      cappedSpokenLines(eight, "en", length)[0]!.split(". ").length;
    expect([said("short"), said("normal"), said("long")]).toEqual([3, 4, 7]);
    expect(cleanReplyLength("banana")).toBe("short");
  });

  it("one line that asks for detail gets the long answer, and the next one is short again", () => {
    const voice = { replyLength: "short", voiceMood: "" };
    for (const text of ["Newton ke niyam detail mein samjhao", "explain gravity", "और बताओ"]) {
      noteSpokenTurn({ text });
      expect(spokenManner(voice).length, text).toBe("long");
    }
    noteSpokenTurn({ text: "time kya hua hai" });
    expect(spokenManner(voice).length).toBe("short");
  });

  it("Auto mood is playful in small talk, natural at work, gentle after a failure or a tense voice", () => {
    expect(spokenManner({}).mood).toBe("playful");
    expect(autoMoodFor({ text: "kaise ho Friday" })).toBe("playful");
    expect(autoMoodFor({ text: "ek joke sunao" })).toBe("playful");
    expect(autoMoodFor({ text: "downloads folder kholo" })).toBe("natural");
    expect(autoMoodFor({ text: "ek joke sunao", tone: "tense" })).toBe("gentle");
    expect(autoMoodFor({ text: "phir se karo", failed: true })).toBe("gentle");
    noteSpokenTurn({ text: "downloads folder kholo" });
    expect(spokenManner({ voiceMood: "calm" }).mood).toBe("calm");
    expect(spokenManner({ voiceMood: "" }).mood).toBe("natural");
  });

  it("the prompt asks for the same length and mood the voice will use", () => {
    expect(voiceModeBlock()).toContain("then at most one more.");
    expect(voiceModeBlock({ length: "normal" })).toContain("then at most two more.");
    expect(voiceModeBlock({ length: "long" })).toContain("up to five more short ones");
    expect(voiceModeBlock({ mood: "calm" })).toContain("unhurried");
    expect(voiceModeBlock({ mood: "playful" })).toBe(voiceModeBlock());
    for (const mood of ["playful", "cheerful", "gentle", "calm", "natural"] as const)
      expect(voiceModeBlock({ mood, deliveryTags: true, length: "long" }).length).toBeLessThan(960);
  });
});

describe("cappedSpokenLines and the tail line", () => {
  it("caps a fixed or quick answer the same way", () => {
    const text = "One. Two. Three. Four. Five.";
    expect(cappedSpokenLines(text, "en")).toEqual(["One. Two. Three.", "The rest is on screen."]);
    expect(cappedSpokenLines("Done.", "en")).toEqual(["Done."]);
    expect(cappedSpokenLines("", "en")).toEqual([]);
  });

  it("speaks the tail in the owner's line language", () => {
    expect(spokenTailLine("hinglish")).toBe("Baaki screen par hai.");
    expect(spokenTailLine("hi")).toBe("बाक़ी स्क्रीन पर है।");
    expect(spokenTailLine("en")).toBe("The rest is on screen.");
    expect(cappedSpokenLines("एक। दो। तीन। चार।", "hi")).toEqual([
      "एक। दो। तीन।",
      "बाक़ी स्क्रीन पर है।",
    ]);
  });
});

describe("Auto mode wiring", () => {
  const am = source("src/lib/friday/assistant-mode.ts");

  it("every streamed reply sentence passes the cap, and the cap starts afresh for each reply", () => {
    expect(am).toMatch(
      /const step = spokenCapStep\(this\.spokenCap, sentence, spokenLength\(\)\);\s*this\.spokenCap = step\.cap;\s*if \(step\.tail\) \{\s*const row = this\.speechRows\.forRun\(runId\);\s*this\.speak\(spokenTailLine\(socialRegister\(this\.lastOwnerLine\)\), \{\s*uncapped: true,\s*\.\.\.\(row \? \{ row \} : \{\}\),\s*\}\);\s*continue;\s*\}\s*if \(!step\.say\) continue;/,
    );
    expect(am.match(/this\.spokenCap = freshSpokenCap\(\);/g)?.length).toBe(2);
  });

  it("the caption shows the whole reply once she has said her part of it", () => {
    // The order is run for real in voice-caption-sound.test.ts.
    expect(am).toContain('this.showWhole(runId || "reply", say, this.answerNeedsRoom(say));');
  });

  it("a quick answer is capped too", () => {
    expect(am).toMatch(
      /const lines = cappedSpokenLines\(\s*answer\.text,\s*socialRegister\(this\.lastOwnerLine\),\s*spokenLength\(\),\s*\);/,
    );
    expect(am).toContain(
      "for (const line of lines) this.speak(line, { ...this.asideMeta(), row });",
    );
  });

  it("spoken messages are tracked by id, not by index", () => {
    expect(am).not.toContain("spokenUpTo");
    expect(am).toContain(
      "const everything = messages.filter((message) => !this.spokenIds.has(message.id));",
    );
    expect(am).toContain(
      "const pending = messages.filter((message) => !this.spokenIds.has(message.id));",
    );
  });
});
