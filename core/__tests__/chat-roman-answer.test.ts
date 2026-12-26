/**
 * Typed chat in Hinglish is read in Roman letters. A small model that wrote its Hindi in Devanagari anyway is shown the
 * way he types, and the talk before a typed turn reaches the model in the same letters. What he typed, what he asked for
 * in Hindi letters, a quoted word and a spoken run stay as they are.
 */
import { afterEach, describe, expect, it } from "vitest";
import { brain } from "../../src/lib/friday/brain-engine";
import { identity } from "../../src/lib/friday/brain/identity";

type Message = { id: string; role: "user" | "friday"; text: string; at: number; runId?: string };
type Inner = {
  onScreen(run: { id: string; prompt: string }, text: string): string;
  historyForModel(runId: string): Array<{ role: string; text: string }>;
  voiceRuns: Set<string>;
  state: { messages: Message[]; runs: Array<{ id: string; prompt: string; state: string }> };
};
const inner = brain as unknown as Inner;

afterEach(() => {
  identity.updateProfile({ replyLanguage: "follow-user" });
  inner.voiceRuns.delete("spoken");
  inner.state.messages = [];
  inner.state.runs = [];
});

const HINDI = "हाँ, हो गया। अब next step देखते हैं।";
const ROMAN = "Haan, ho gaya. Ab next step dekhte hain.";

describe("an answer on the screen", () => {
  const typed = { id: "typed", prompt: "file khol do" };

  it("turns Roman when a model wrote Devanagari to a typed line", () => {
    expect(inner.onScreen(typed, HINDI)).toBe(ROMAN);
    expect(inner.onScreen(typed, ROMAN)).toBe(ROMAN);
  });

  it("stays as written when he asked for Hindi letters, pinned Hindi, or only one word is quoted", () => {
    expect(inner.onScreen({ id: "a", prompt: "ye hindi me likho" }, HINDI)).toBe(HINDI);
    const quoted = 'The word "नमस्ते" is a greeting that people in India use every day.';
    expect(inner.onScreen(typed, quoted)).toBe(quoted);
    identity.updateProfile({ replyLanguage: "hindi" });
    expect(inner.onScreen(typed, HINDI)).toBe(HINDI);
  });

  it("a spoken run keeps the text the voice needs; its caption is the caption's own work", () => {
    inner.voiceRuns.add("spoken");
    expect(inner.onScreen({ id: "spoken", prompt: "file khol do" }, HINDI)).toBe(HINDI);
  });
});

describe("the talk before, as the model reads it", () => {
  const talk = () => {
    inner.state.runs = [
      { id: "r1", prompt: "file khol do", state: "done" },
      { id: "r2", prompt: "isko hindi me likho", state: "done" },
    ];
    inner.state.messages = [
      { id: "1", role: "user", text: "मेरी फ़ाइल खोलो", at: 1 },
      { id: "2", role: "friday", text: HINDI, at: 2, runId: "r1" },
      { id: "3", role: "friday", text: "नमस्ते दुनिया", at: 3, runId: "r2" },
    ];
  };

  it("a typed turn reads her spoken lines in Roman, his own words and an asked-for Hindi text untouched", () => {
    talk();
    expect(inner.historyForModel("typed").map((m) => m.text)).toEqual([
      "मेरी फ़ाइल खोलो",
      ROMAN,
      "नमस्ते दुनिया",
    ]);
  });

  it("a spoken turn reads them as they were said", () => {
    talk();
    inner.voiceRuns.add("spoken");
    expect(inner.historyForModel("spoken")[1]!.text).toBe(HINDI);
  });
});
