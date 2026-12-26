/**
 * One line becomes a to-do: on the page, in chat and in the task-planner toolkit it is read the same way, in English,
 * Hinglish and Hindi.
 */
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { nextOccurrence } from "../../src/lib/friday/speech-parse";
import { readTaskLine, repeatWords } from "../../src/lib/friday/task-words";

const require = createRequire(import.meta.url);
const kit = require("../../tools/productivity/task-planner/lib/when.cjs") as {
  hintsOf: (text: string) => { text: string; priority?: string; list?: string; project?: string };
  dueOf: (text: string, now: number) => { at?: number | null; error?: string };
  withoutWhen: (text: string, now: number) => string;
};

/** Saturday 26 December 2026, 14:00. */
const NOW = new Date(2026, 11, 26, 14, 0).getTime();
const at = (month: number, day: number, hour: number, minute = 0, year = 2026) =>
  new Date(year, month - 1, day, hour, minute).getTime();

describe("a line of the owner", () => {
  it.each([
    ["kal 5 baje bill bharna", "bill bharna", at(12, 27, 17)],
    ["कल 5 बजे बिल भरना", "बिल भरना", at(12, 27, 17)],
    ["call the bank tomorrow at 5pm", "call the bank", at(12, 27, 17)],
    ["kal 5 baje bill bharna yaad dilana", "bill bharna", at(12, 27, 17)],
    ["parso shaam ko dentist", "dentist", at(12, 28, 18)],
    ["5 january ko GST return", "GST return", at(1, 5, 9, 0, 2027)],
    ["aaj GST file karna", "GST file karna", at(12, 26, 18)],
    ["remind me to put milk in the fridge", "put milk in the fridge", null],
    ["todo: renew the licence", "renew the licence", null],
    ["todo me doodh lana add karo", "doodh lana", null],
    ["buy 2 kg sugar", "buy 2 kg sugar", null],
  ])("%s", (line, title, dueAt) => {
    expect(readTaskLine(line, NOW)).toMatchObject({ title, dueAt, repeat: null });
  });

  it("reads priority, list, project, person and length, and leaves none of them in the title", () => {
    expect(
      readTaskLine("call Ravi on friday urgent #Office +Tender @Ravi takes 30 min", NOW),
    ).toMatchObject({
      title: "call Ravi",
      dueAt: at(1, 1, 9, 0, 2027),
      priority: "high",
      list: "Office",
      project: "Tender",
      waitingOn: "Ravi",
      estimateMin: 30,
    });
    expect(readTaskLine('plan the roof +"New house"', NOW).project).toBe("New house");
  });

  it.each([
    ["har somvar subah 8 baje report bhejna", "report bhejna", "every Monday", at(12, 28, 8)],
    ["हर रोज़ दवाई लेना रात 9 बजे", "दवाई लेना", "every day", at(12, 26, 21)],
    ["har mahine 5 tarikh ko rent dena", "rent dena", "every month on day 5", at(1, 5, 9, 0, 2027)],
    ["every 2 days water plants", "water plants", "every 2 days", null],
    [
      "last working day of the month salary",
      "salary",
      "every month on the last working day",
      at(12, 31, 9),
    ],
  ])("%s comes back", (line, title, repeats, dueAt) => {
    const read = readTaskLine(line, NOW);
    expect(read.title).toBe(title);
    expect(repeatWords(read.repeat!)).toBe(repeats);
    expect(read.dueAt).toBe(dueAt ?? nextOccurrence(read.repeat!, NOW));
    expect(read.dueAt!).toBeGreaterThan(NOW);
  });

  it("a time that has passed today is no date, and the words stay", () => {
    const read = readTaskLine("aaj subah 8 baje dawai", NOW);
    expect(read.dueAt).toBeNull();
    expect(read.title).toContain("dawai");
  });

  it("the toolkit reads the same line the same way", () => {
    for (const line of [
      "kal 5 baje bill bharna #Home",
      "कल 5 बजे बिल भरना",
      "har somvar subah 8 baje report bhejna +Office",
      "call Ravi on friday urgent @Ravi",
      "aaj GST file karna",
      "buy milk",
    ]) {
      const mine = readTaskLine(line, NOW);
      const hints = kit.hintsOf(line);
      const due = kit.dueOf(hints.text, NOW);
      expect(due.at ?? null, line).toBe(mine.dueAt);
      expect(due.at ? kit.withoutWhen(hints.text, NOW) : hints.text, line).toBe(mine.title);
      expect(hints.list ?? "", line).toBe(mine.list);
      expect(hints.project ?? "", line).toBe(mine.project);
      expect(hints.priority ?? "normal", line).toBe(mine.priority);
    }
  });
});
