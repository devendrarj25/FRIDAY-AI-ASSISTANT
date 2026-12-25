/**
 * A voice turn speaks at most three sentences or about 400 characters, then one short "the rest is on screen" line;
 * the caption and the chat keep the whole reply (the owner's run of 2026-12-21: a 13 KB reply was read aloud whole).
 * What was spoken is tracked by message id, so a replaced or trimmed transcript never replays an old reply.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  VOICE_SPOKEN_MAX_CHARS,
  VOICE_SPOKEN_MAX_SENTENCES,
  cappedSpokenLines,
  freshSpokenCap,
  spokenCapStep,
  spokenTailLine,
} from "../../src/lib/friday/brain/cognitive-route";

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

  it("stops at about 400 characters, but the first sentence is always said", () => {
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
      /const step = spokenCapStep\(this\.spokenCap, sentence\);\s*this\.spokenCap = step\.cap;\s*if \(step\.tail\) \{\s*this\.speak\(spokenTailLine\(socialRegister\(this\.lastOwnerLine\)\), \{ uncapped: true \}\);\s*continue;\s*\}\s*if \(!step\.say\) continue;/,
    );
    expect(am.match(/this\.spokenCap = freshSpokenCap\(\);/g)?.length).toBe(2);
  });

  it("the caption keeps the whole reply", () => {
    expect(am).toContain('this.caption("friday", say);');
  });

  it("a quick answer is capped too", () => {
    expect(am).toContain(
      "const lines = cappedSpokenLines(answer.text, socialRegister(this.lastOwnerLine));",
    );
    expect(am).toContain("else for (const line of lines) this.speak(line, this.asideMeta());");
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
