import { beforeEach, describe, expect, it } from "vitest";
import fixture from "./fixtures/intent-eval/intent-eval.json";
import { analyseIntent } from "../../src/lib/friday/brain-catalog";
import { isConsequentialAnyScript } from "../../src/lib/friday/brain/consequential-script";
import { decompose, understand } from "../../src/lib/friday/brain/intent-engine";
import { INTENT_EXAMPLES, rankByExamples } from "../../src/lib/friday/brain/intent-examples";
import { readSlots, resetSlotMemory } from "../../src/lib/friday/brain/slot-understanding";

type Row = { text: string; lang: string; intent: string };
const DEV = fixture.intents as Row[];
const HELD = (fixture as unknown as { heldout: Row[] }).heldout;

function score(rows: Row[]) {
  let rules = 0;
  let full = 0;
  let asked = 0;
  let examples = 0;
  let examplesRight = 0;
  const byLang: Record<string, { n: number; right: number }> = {};
  for (const row of rows) {
    const u = understand(row.text);
    if (analyseIntent(row.text).rule.id === row.intent) rules += 1;
    const right = u.catalogId === row.intent;
    if (right) full += 1;
    if (u.needsClarification) asked += 1;
    if (u.routing?.tier === "examples") {
      examples += 1;
      if (right) examplesRight += 1;
    }
    const lang = (byLang[row.lang] ??= { n: 0, right: 0 });
    lang.n += 1;
    if (right) lang.right += 1;
  }
  return { n: rows.length, rules, full, asked, examples, examplesRight, byLang };
}

beforeEach(() => resetSlotMemory());

describe("intent replay: the development set", () => {
  const s = score(DEV);

  it("is large enough and covers all three scripts", () => {
    expect(s.n).toBeGreaterThanOrEqual(100);
    expect(Object.keys(s.byLang).sort()).toEqual(["en", "hi", "hinglish"]);
  });

  it("keeps accuracy above the floor, with the example tier never worse than the rules alone", () => {
    expect(s.full / s.n).toBeGreaterThanOrEqual(0.95);
    expect(s.full).toBeGreaterThanOrEqual(s.rules);
    for (const [lang, row] of Object.entries(s.byLang))
      expect(row.right / row.n, lang).toBeGreaterThanOrEqual(0.9);
  });

  it("does not ask a question for a plain statement of what the owner wants", () => {
    expect(s.asked / s.n).toBeLessThanOrEqual(0.05);
  });

  it("every example tier decision on this set was right", () => {
    expect(s.examplesRight).toBe(s.examples);
  });
});

describe("intent replay: the held-out set (phrases never used to write a rule or an example)", () => {
  const s = score(HELD);

  it("is reported, not tuned: a floor that a regression would cross", () => {
    expect(s.n).toBeGreaterThanOrEqual(20);
    // Measured once on this set: 16 of 23 right with rules alone and with the example tier. Do not raise the floor by
    // adding these phrases to a rule or an example; real owner phrasing is still unmeasured.
    expect(s.full / s.n).toBeGreaterThanOrEqual(0.65);
  });

  it("no held-out phrase is an example sentence", () => {
    const all = new Set(
      Object.values(INTENT_EXAMPLES)
        .flat()
        .map((line) => line.toLowerCase()),
    );
    for (const row of [...HELD, ...DEV])
      expect(all.has(row.text.toLowerCase()), row.text).toBe(false);
  });

  it("small talk and thanks stay with no opinion", () => {
    for (const row of [...DEV, ...HELD].filter((r) => r.intent === "chat")) {
      expect(understand(row.text).catalogId, row.text).toBe("chat");
    }
  });
});

describe("intent replay: calibration", () => {
  it("the word rules are right when they decide, and the example tier is only used where they have no opinion or tie", () => {
    const rows = [...DEV, ...HELD].map((row) => {
      const u = understand(row.text);
      return { tier: u.routing?.tier, right: u.catalogId === row.intent };
    });
    const ruled = rows.filter((row) => row.tier === "rules");
    expect(ruled.length).toBeGreaterThan(rows.length / 2);
    expect(ruled.filter((row) => row.right).length / ruled.length).toBeGreaterThanOrEqual(0.9);
    // Whatever the example tier decides, it is counted: a regression that makes it adopt everything shows here.
    const adopted = rows.filter((row) => row.tier === "examples");
    expect(adopted.length).toBeLessThan(rows.length / 3);
  });

  it("the example look-alike ranking is deterministic and local", () => {
    const a = rankByExamples("mere pc me kitni ram hai");
    expect(rankByExamples("mere pc me kitni ram hai")).toEqual(a);
    expect(a[0]?.id).toBe("pc-hardware");
  });
});

describe("intent replay: decomposition, slots, consequential", () => {
  it("steps and dependencies come out as written", () => {
    for (const row of fixture.decompositions) {
      const steps = decompose(row.text);
      expect(
        steps.map((s) => s.text),
        row.text,
      ).toEqual(row.steps);
      expect(
        steps.map((s) => s.dependsOn),
        row.text,
      ).toEqual(row.deps);
    }
  });

  it("the action and its pieces are read", () => {
    for (const row of fixture.slots as {
      text: string;
      action: string;
      slots?: Record<string, string>;
      missing?: string[];
    }[]) {
      resetSlotMemory();
      const read = readSlots(row.text);
      expect(read.action, row.text).toBe(row.action);
      for (const [name, value] of Object.entries(row.slots ?? {}))
        expect((read.slots as Record<string, string>)[name], `${row.text}/${name}`).toBe(value);
      if (row.missing) expect(read.missing, row.text).toEqual(row.missing);
    }
  });

  it("consequential lines in any script ask first, and questions about them do not", () => {
    for (const row of fixture.consequential)
      expect(isConsequentialAnyScript(row.text), row.text).toBe(row.consequential);
  });
});
