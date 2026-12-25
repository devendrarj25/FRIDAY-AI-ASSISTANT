import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { parseDueAt } from "../../src/lib/friday/owner-work-logic";
import {
  dueFromText,
  lastOccurrence,
  nextOccurrence,
  parseRecurrence,
} from "../../src/lib/friday/speech-parse";

const require = createRequire(import.meta.url);
const reminder = require("../../electron/reminder-engine.cjs") as {
  dueFromText: (text: string, now: number, defaultHour: number) => number | null;
  parseDue: (value: unknown, now?: number) => number | null;
};
const when = require("../../electron/when-text.cjs") as {
  readWhen: (
    text: string,
    now: number,
  ) => { at: number | null; repeat: unknown; unclear: string | null };
  parseRecurrence: (text: string) => unknown;
};

// Saturday 12 December 2026, 10:00 local time. Every check below is relative to this clock.
const NOW = new Date(2026, 11, 12, 10, 0, 0).getTime();
const at = (y: number, m: number, d: number, h = 0, min = 0) =>
  new Date(y, m - 1, d, h, min).getTime();

describe("one due-date reading", () => {
  it.each([
    ["kal 5 baje", at(2026, 12, 13, 17)],
    ["kal subah 8 baje", at(2026, 12, 13, 8)],
    ["parso shaam 6 baje", at(2026, 12, 14, 18)],
    ["aaj shaam 5 baje", at(2026, 12, 12, 17)],
    ["tomorrow 5pm", at(2026, 12, 13, 17)],
    ["tomorrow at 9:30am", at(2026, 12, 13, 9, 30)],
    ["day after tomorrow 7pm", at(2026, 12, 14, 19)],
    ["tonight", at(2026, 12, 12, 21)],
    ["tomorrow", at(2026, 12, 13, 9)],
    ["in 90 minutes", NOW + 90 * 60_000],
    ["in 2 hours", NOW + 2 * 3_600_000],
    ["agle somvar 8 baje", at(2026, 12, 14, 8)],
    ["on friday 6pm", at(2026, 12, 18, 18)],
    ["saade chaar baje kal", at(2026, 12, 13, 16, 30)],
    ["paune teen baje parso", at(2026, 12, 14, 14, 45)],
  ])("%s", (text, want) => {
    expect(dueFromText(text, NOW)).toBe(want);
  });

  it("reads minutes by name, seconds, and months that end early", () => {
    for (const [text, minutes] of [
      ["pandrah minute baad", 15],
      ["बीस मिनट बाद", 20],
      ["pachees minute baad", 25],
      ["in thirty minutes", 30],
      ["पैंतालीस मिनट बाद", 45],
      ["in 30 sec", 0.5],
    ] as const)
      expect(dueFromText(text, NOW), text).toBe(NOW + minutes * 60_000);
    expect(dueFromText("in 2 months", NOW)).toBe(at(2027, 2, 12, 9));
    expect(dueFromText("2 mahine baad", at(2026, 12, 31, 10))).toBe(at(2027, 2, 28, 9));
  });

  it("a bare clock reading means the next time it comes round", () => {
    expect(dueFromText("5pm", NOW)).toBe(at(2026, 12, 12, 17));
    expect(dueFromText("9am", NOW)).toBe(at(2026, 12, 13, 9));
  });

  it("saves no date that no calendar has", () => {
    const read = when.readWhen("call him in 9999999999 days", NOW);
    expect(read.at).toBeNull();
    expect(read.unclear).toBeTruthy();
  });

  it("returns null when the words name no day or time", () => {
    expect(dueFromText("call the accountant", NOW)).toBeNull();
    expect(dueFromText("", NOW)).toBeNull();
    expect(dueFromText("the office is on the 3rd floor", NOW)).toBeNull();
  });

  it("the desk parser delegates, keeping its older answers", () => {
    expect(parseDueAt("call him tomorrow", NOW)).toBe(at(2026, 12, 13, 12));
    expect(parseDueAt("pay rent tonight", NOW)).toBe(at(2026, 12, 12, 21));
    expect(parseDueAt("x in 3 days", NOW)).toBe(NOW + 3 * 86_400_000);
    expect(parseDueAt("x on 2027-01-05 10:30", NOW)).toBe(Date.parse("2027-01-05T10:30:00"));
    expect(parseDueAt("kal 5 baje meeting", NOW)).toBe(at(2026, 12, 13, 17));
    expect(parseDueAt("nothing to say", NOW)).toBeNull();
  });
});

describe("main-process twin agrees with the renderer reading", () => {
  const phrases = [
    "kal 5 baje",
    "kal subah 8 baje",
    "parso shaam 6 baje",
    "aaj shaam 5 baje",
    "tomorrow 5pm",
    "tomorrow at 9:30am",
    "day after tomorrow 7pm",
    "tonight",
    "in 90 minutes",
    "in 2 hours",
    "5pm",
    "9am",
    "teen baje kal",
    "saade chaar baje kal",
    "paune teen baje parso",
    "agle somvar 8 baje",
    "on friday 6pm",
    "tomorrow at 5",
    "18:30",
    "call the accountant",
    // Minutes beside baje, the hours after midnight, a part of the day without a clock, and calendar dates.
    "5:30 baje",
    "aaj shaam 5:30 baje",
    "17:30 baje",
    "raat 12 baje",
    "raat 1 baje",
    "kal raat 2 baje",
    "raat 12:30",
    "raat 9:30",
    "raat 9 baje",
    "kal shaam",
    "kal raat",
    "kal dopahar",
    "parso shaam",
    "shaam ko",
    "this evening",
    "5 January",
    "Jan 5",
    "5 january shaam 6 baje",
    "Feb 3rd at 2 pm",
    "20 tarikh ko",
    "5 tarikh subah 8 baje",
    "on the 3rd",
    "10 January 2028",
    "30 feb",
    "29 Feb",
    "31 tarikh",
    "buy milk 2",
    // Minutes by name, seconds, and whole months, in both scripts.
    ...["pandrah", "bees", "pachees", "tees", "paintalis"].map((n) => `${n} minute baad`),
    ...["पंद्रह", "बीस", "पच्चीस", "तीस", "पैंतालीस"].map((n) => `${n} मिनट बाद`),
    ...["fifteen", "twenty", "thirty", "ten"].map((n) => `in ${n} minutes`),
    "bees minute mein",
    "bees minute ke baad",
    "after 10 minutes",
    "in half an hour",
    "dedh minute baad",
    "in 30 sec",
    "in 45 seconds",
    "30 second baad",
    "तीस सेकंड बाद",
    "in 2 months",
    "in two months",
    "in a month",
    "2 mahine baad",
    "दो महीने बाद",
    "in 2 months at 5 pm",
    "in 9999 months",
    "5 जनवरी को",
    "bees baje",
    "the bees are here",
    "2 months of rent",
  ];
  it.each(phrases)("%s", (text) => {
    expect(reminder.dueFromText(text, NOW, 9)).toBe(dueFromText(text, NOW));
  });

  it("parseDue keeps numbers, ISO text and days, and reads the shared shapes", () => {
    expect(reminder.parseDue(12345, NOW)).toBe(12345);
    expect(reminder.parseDue("in 2 days", NOW)).toBe(NOW + 2 * 86_400_000);
    expect(reminder.parseDue("kal 5 baje", NOW)).toBe(at(2026, 12, 13, 17));
    expect(reminder.parseDue("no time here", NOW)).toBeNull();
  });
});

describe("the reminder reader never invents a date", () => {
  it.each([
    "buy milk 2",
    "call shop no 12",
    "bill 1200",
    "bill 98-76-54",
    "march past practice shoes",
    "12",
    "may 2nd hand phone",
  ])("%s has no time or a real one, never 2001", (text) => {
    const at = reminder.parseDue(text, NOW);
    if (at !== null) expect(at).toBeGreaterThan(NOW);
    if (!/may/.test(text)) expect(at).toBeNull();
  });

  it.each([
    ["pay bill on 5 January", at(2027, 1, 5, 9)],
    ["doctor 10 Jan 11am", at(2027, 1, 10, 11)],
    ["exam Feb 3rd at 2 pm", at(2027, 2, 3, 14)],
    ["renew 5/1/2027 at 4", at(2027, 1, 5, 16)],
    ["renew 25/12/26", at(2026, 12, 25, 9)],
    ["meeting on monday at 5pm", at(2026, 12, 14, 17)],
    ["aaj shaam 5:30 baje", at(2026, 12, 12, 17, 30)],
    ["dedh baje chai", at(2026, 12, 12, 13, 30)],
    ["kal shaam doodh", at(2026, 12, 13, 18)],
    ["raat 12 baje dawa", at(2026, 12, 13)],
    ["20 tarikh ko kiraya", at(2026, 12, 20, 9)],
    ["2 ghante baad call", NOW + 2 * 3_600_000],
    ["in 2 days at 5 pm", at(2026, 12, 14, 17)],
    ["कल शाम ५ बजे दूध लाना", at(2026, 12, 13, 17)],
    ["५ जनवरी को बिल", at(2027, 1, 5, 9)],
    ["2027-01-05", at(2027, 1, 5, 9)],
    ["2027-01-05T10:30:00Z", Date.parse("2027-01-05T10:30:00Z")],
    ["29 Feb", at(2028, 2, 29, 9)],
  ])("%s", (text, want) => {
    expect(reminder.parseDue(text, NOW)).toBe(want);
  });

  it("reads a repeat, and names what it cannot read instead of guessing", () => {
    expect(when.readWhen("take the pill every day at 9 pm", NOW)).toEqual({
      at: at(2026, 12, 12, 21),
      repeat: { every: "day", hour: 21, minute: 0 },
      unclear: null,
    });
    expect(when.readWhen("har somvar subah 8 baje", NOW).at).toBe(at(2026, 12, 14, 8));
    expect(when.readWhen("every day from tomorrow at 9 pm", NOW).at).toBe(at(2026, 12, 13, 21));
    expect(when.readWhen("har saal 5 january ko", NOW)).toMatchObject({
      at: at(2027, 1, 5, 9),
      repeat: { every: "year", month: 0, dayOfMonth: 5 },
    });
    expect(when.readWhen("send the daily report tomorrow", NOW)).toMatchObject({
      at: at(2026, 12, 13, 9),
      repeat: null,
    });
    for (const text of [
      "pay on 30 feb",
      "rent at the end of the month",
      "every 2 days",
      "call in a few days",
    ])
      expect(when.readWhen(text, NOW), text).toMatchObject({
        at: null,
        unclear: expect.any(String),
      });
  });

  it("agrees with the renderer on every shared schedule", () => {
    for (const text of [
      "daily 9am",
      "har roz shaam 6 baje",
      "every monday at 8:30am",
      "weekdays at 7pm",
      "monthly on the 5th at 10am",
      "har mahine 3 tarikh",
      "weekly",
      "hourly",
      "every month on the 31st",
      "every month on 31st at 6pm",
      "har mahine 31 tarikh",
      "every month on the last day",
      "har mahine ke aakhri din",
    ])
      expect(when.parseRecurrence(text), text).toEqual(parseRecurrence(text));
  });
});

describe("recurrence", () => {
  it.each([
    ["daily 9am", { every: "day", hour: 9, minute: 0 }],
    ["har roz shaam 6 baje", { every: "day", hour: 18, minute: 0 }],
    ["every monday at 8:30am", { every: "week", weekdays: [1], hour: 8, minute: 30 }],
    ["har somvar subah 8 baje", { every: "week", weekdays: [1], hour: 8, minute: 0 }],
    ["weekdays at 7pm", { every: "week", weekdays: [1, 2, 3, 4, 5], hour: 19, minute: 0 }],
    ["monthly on the 5th at 10am", { every: "month", dayOfMonth: 5, hour: 10, minute: 0 }],
    ["har mahine 3 tarikh", { every: "month", dayOfMonth: 3, hour: 9, minute: 0 }],
    ["weekly", { every: "week", weekdays: [1], hour: 9, minute: 0 }],
    ["hourly", { every: "hour", hour: 9, minute: 0 }],
  ])("%s", (text, want) => {
    expect(parseRecurrence(text)).toEqual(want);
  });

  it("fires on the 31st, or on the last day of a shorter month", () => {
    const twin = when as unknown as { nextOccurrence: typeof nextOccurrence };
    const rule = parseRecurrence("every month on the 31st")!;
    expect(rule).toMatchObject({ every: "month", dayOfMonth: 31 });
    for (const next of [nextOccurrence, twin.nextOccurrence]) {
      let now = NOW;
      const days: string[] = [];
      for (let i = 0; i < 5; i += 1) {
        now = next(rule, now)!;
        const d = new Date(now);
        days.push(`${d.getMonth() + 1}/${d.getDate()}`);
      }
      expect(days).toEqual(["12/31", "1/31", "2/28", "3/31", "4/30"]);
      expect(next(rule, at(2028, 2, 1))).toBe(at(2028, 2, 29, 9));
      expect(next({ ...rule, dayOfMonth: 30 }, at(2027, 2, 1))).toBe(at(2027, 2, 28, 9));
    }
    expect(lastOccurrence(rule, at(2027, 3, 15))).toBe(at(2027, 2, 28, 9));
  });

  it("on demand and unknown words are not schedules", () => {
    for (const text of ["on demand", "manual", "", "when I say so", "webhook"]) {
      expect(parseRecurrence(text)).toBeNull();
    }
  });

  it("finds the last and next moment from a fixed clock", () => {
    const daily = parseRecurrence("daily 9am")!;
    expect(lastOccurrence(daily, NOW)).toBe(at(2026, 12, 12, 9));
    expect(nextOccurrence(daily, NOW)).toBe(at(2026, 12, 13, 9));
    const monday = parseRecurrence("every monday 8am")!;
    expect(lastOccurrence(monday, NOW)).toBe(at(2026, 12, 7, 8));
    expect(nextOccurrence(monday, NOW)).toBe(at(2026, 12, 14, 8));
    const month = parseRecurrence("monthly on the 5th at 10am")!;
    expect(lastOccurrence(month, NOW)).toBe(at(2026, 12, 5, 10));
    expect(nextOccurrence(month, NOW)).toBe(at(2027, 1, 5, 10));
    const hourly = parseRecurrence("hourly")!;
    expect(lastOccurrence(hourly, NOW)).toBe(at(2026, 12, 12, 10));
    expect(nextOccurrence(hourly, NOW)).toBe(at(2026, 12, 12, 11));
  });
});
