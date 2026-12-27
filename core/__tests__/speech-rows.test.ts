/** The caption rows of her voice (speech-rows.ts): what is shown while a line plays, pauses, is cut or ends. Pure. */
import { describe, expect, it } from "vitest";
import {
  SpeechRows,
  wordSpans,
  type SpeechRowView,
} from "../../src/lib/friday/voice-engine/speech-rows";

const at = (text: string) => text.split(" ");

function table() {
  const seen: SpeechRowView[] = [];
  const rows = new SpeechRows((view) => void seen.push(view));
  return { rows, seen, last: () => seen.at(-1)! };
}
const line = (raw: string, spoken = raw) => ({ raw, spoken, script: "roman" as const });

describe("which spoken words a shown word stands for", () => {
  it("the same words are one to one", () => {
    expect(wordSpans(at("Haan, ho gaya."), at("haan ho gaya"))).toEqual([
      { from: 0, to: 1 },
      { from: 1, to: 2 },
      { from: 2, to: 3 },
    ]);
  });

  it("an amount waits for its first spoken word and is over after its last", () => {
    expect(wordSpans(at("Total ₹500 hai"), at("Total paanch sau rupaye hai"))).toEqual([
      { from: 0, to: 1 },
      { from: 1, to: 4 },
      { from: 4, to: 5 },
    ]);
  });

  it("two shown words share what stands for both, in order, and a sign nobody says goes with its neighbour", () => {
    expect(wordSpans(at("5 km door"), at("paanch kilo meter door"))).toEqual([
      { from: 0, to: 1 },
      { from: 1, to: 3 },
      { from: 3, to: 4 },
    ]);
    expect(wordSpans(at("Aaj - kal"), at("Aaj kal"))).toEqual([
      { from: 0, to: 1 },
      { from: 0, to: 1 },
      { from: 1, to: 2 },
    ]);
    // Even as the first thing it is not there before a sound.
    expect(wordSpans(["-"], [])).toEqual([{ from: 0, to: 1 }]);
  });

  it("a text too long to compare word by word still ends with its last word", () => {
    const shown = Array.from({ length: 300 }, (_, i) => `w${i}`);
    const spoken = Array.from({ length: 330 }, (_, i) => `s${i}`);
    const spans = wordSpans(shown, spoken);
    expect(spans).toHaveLength(300);
    expect(spans.at(-1)!.to).toBe(330);
    expect(spans.every((span, i) => i === 0 || span.from >= spans[i - 1]!.from)).toBe(true);
  });
});

describe("a row while she speaks", () => {
  it("shows nothing before the first sound, then word by word, never fewer again", () => {
    const { rows, last } = table();
    rows.begin("a", "run");
    rows.add("a", "l1", line("Haan ji, bolo."));
    expect(last()).toMatchObject({ text: "", live: true });
    rows.reach("l1", 1, 0);
    expect(last().text).toBe("Haan");
    rows.reach("l1", 2, 1);
    rows.reach("l1", 0, 0); // a clock that jumps back
    expect(last().text).toBe("Haan ji,");
  });

  it("shows Roman letters of a Devanagari line and keeps the answer's own words for memory", () => {
    const { rows, last } = table();
    rows.begin("a", "run");
    rows.add("a", "l1", line("मैं ठीक हूँ।"));
    rows.reach("l1", 2, 2);
    expect(last().text).toMatch(/^Main /);
    expect(last().text.split(" ")).toHaveLength(2);
    expect(rows.heardOf("run")).toBe("मैं ठीक");
  });

  it("the next sentence joins the same row, and the whole answer comes when the last one is over", () => {
    const { rows, last } = table();
    rows.begin("a", "run");
    rows.add("a", "l1", line("Ek do."));
    rows.ended("l1");
    expect(last()).toMatchObject({ text: "Ek do.", live: true });
    rows.add("a", "l2", line("Teen chaar."));
    rows.finish("a", "Ek do. Teen chaar. Paanch chhe.");
    expect(last().text).toBe("Ek do.");
    rows.reach("l2", 1, 0);
    expect(last().text).toBe("Ek do. Teen");
    rows.ended("l2");
    expect(last()).toEqual({
      id: "a",
      runId: "run",
      text: "Ek do. Teen chaar. Paanch chhe.",
      live: false,
      settled: true,
    });
    expect(rows.has("a")).toBe(false);
  });

  it("a line no voice could say is shown as text", () => {
    const { rows, last } = table();
    rows.begin("a", "run");
    rows.add("a", "l1", line("Ek do."));
    rows.add("a", "l2", line("Teen."));
    rows.ended("l1", false);
    expect(last().text).toBe("Ek do. Teen.");
  });

  it("a line the queue let go of is read instead of being lost", () => {
    const { rows, last } = table();
    rows.begin("a");
    rows.add("a", "l1", line("Dekh rahi hoon."));
    rows.sweep(new Set(["l1"]));
    expect(last().text).toBe("");
    rows.sweep(new Set());
    expect(last()).toMatchObject({ text: "Dekh rahi hoon.", live: false });
  });
});

describe("a row that is interrupted", () => {
  const speaking = () => {
    const t = table();
    t.rows.begin("a", "run");
    t.rows.add("a", "l1", line("Pehla vaakya yahan."));
    t.rows.add("a", "l2", line("Doosra vaakya yahan."));
    t.rows.ended("l1");
    t.rows.reach("l2", 2, 1);
    return t;
  };

  it("a cut leaves the words heard to their end, on the screen and for memory", () => {
    const { rows, last } = speaking();
    rows.hold();
    expect(last().text).toBe("Pehla vaakya yahan. Doosra");
    expect(rows.heardOf("run")).toBe(last().text);
    rows.cut();
    expect(last()).toMatchObject({
      text: "Pehla vaakya yahan. Doosra",
      live: false,
      settled: false,
    });
  });

  it("a nod goes on in the same row: what he read stays while the sentence is said again", () => {
    const { rows, last } = speaking();
    rows.hold();
    const id = rows.heldRow();
    rows.add(id, "l3", line("ignored", "Doosra vaakya yahan."), true);
    expect(last().text).toBe("Pehla vaakya yahan. Doosra");
    rows.reach("l3", 1, 0);
    expect(last().text).toBe("Pehla vaakya yahan. Doosra");
    rows.reach("l3", 3, 2);
    expect(last().text).toBe("Pehla vaakya yahan. Doosra vaakya yahan.");
    rows.finish("a", "Pehla vaakya yahan. Doosra vaakya yahan.");
    rows.ended("l3");
    expect(last().settled).toBe(true);
  });

  it("what sounded lowered under his voice does not count when the words were his", () => {
    const { rows, last } = speaking();
    rows.noteVoiceOver(true);
    rows.reach("l2", 3, 3);
    rows.hold();
    expect(last().text).toBe("Pehla vaakya yahan. Doosra");
  });

  it("a reply cut before its first word leaves no row, a note of its own stays readable", () => {
    const { rows, seen } = table();
    rows.begin("reply", "run");
    rows.add("reply", "l1", line("Haan."));
    rows.begin("note");
    rows.add("note", "l2", line("Kaam ho gaya."));
    rows.finish("note", "Kaam ho gaya.");
    rows.cut();
    expect(seen.filter((v) => v.id === "reply").at(-1)).toMatchObject({ text: "", live: false });
    expect(seen.filter((v) => v.id === "note").at(-1)).toMatchObject({
      text: "Kaam ho gaya.",
      live: false,
    });
  });

  it("an open question the queue keeps waits for its turn", () => {
    const { rows, last } = table();
    rows.begin("ask");
    rows.add("ask", "l1", line("Delete karun?"));
    rows.finish("ask", "Delete karun?");
    rows.cut(new Set(["l1"]));
    expect(rows.has("ask")).toBe(true);
    rows.ended("l1");
    expect(last().text).toBe("Delete karun?");
  });

  it("what the clock never followed is not claimed as heard", () => {
    const { rows } = table();
    rows.begin("a", "run");
    rows.add("a", "l1", line("Haan."));
    expect(rows.heardOf("run")).toBeNull();
    expect(rows.heardOf("other")).toBeNull();
  });
});
