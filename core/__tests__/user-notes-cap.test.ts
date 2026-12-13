/**
 * The standing notes keep the NEWEST fact when they pass the cap: the oldest lines are dropped and reported, and
 * a stored set that is already over the cap is trimmed the same way when it loads.
 */
import { beforeEach, describe, expect, it } from "vitest";

import {
  appendUserNotes,
  dropUserNotesMatching,
  fitNotes,
  NOTES_CAP,
  userProfile,
} from "../../src/lib/friday/brain/user-profile";

const line = (n: number) => `fact ${n} ` + "x".repeat(290);

describe("standing notes cap", () => {
  beforeEach(() => userProfile.resetForTests());

  it("fitNotes drops the oldest lines and never the newest", () => {
    const lines = Array.from({ length: 8 }, (_, i) => line(i)); // 8 x ~299 chars is past 2000
    const fitted = fitNotes(lines);
    expect(fitted.text.length).toBeLessThanOrEqual(NOTES_CAP);
    expect(fitted.kept.at(-1)).toBe(line(7));
    expect(fitted.dropped[0]).toBe(line(0));
    expect(fitted.kept.length + fitted.dropped.length).toBe(8);
  });

  it("appendUserNotes keeps the new fact and reports what it dropped", () => {
    let dropped: string[] = [];
    for (let i = 0; i < 8; i += 1) dropped = dropped.concat(appendUserNotes(line(i)).dropped);
    const notes = userProfile.getSnapshot().notes;
    expect(notes.length).toBeLessThanOrEqual(NOTES_CAP);
    expect(notes).toContain(line(7));
    expect(notes).not.toContain(line(0));
    expect(dropped).toContain(line(0));
  });

  it("a 2100 character set from storage keeps its newest line", () => {
    const stored = [
      line(1),
      line(2),
      line(3),
      line(4),
      line(5),
      line(6),
      "the newest fact " + "y".repeat(120),
    ];
    userProfile.update({ notes: stored.join("\n") });
    const notes = userProfile.getSnapshot().notes;
    expect(notes.length).toBeLessThanOrEqual(NOTES_CAP);
    expect(notes.endsWith("y".repeat(120))).toBe(true);
  });

  it("a repeated fact is kept as it is, and one line over the cap is shortened, not lost", () => {
    expect(appendUserNotes("I keep receipts in the blue folder")).toEqual({
      kept: true,
      dropped: [],
    });
    expect(appendUserNotes("i keep receipts in the BLUE folder")).toEqual({
      kept: true,
      dropped: [],
    });
    expect(userProfile.getSnapshot().notes.split("\n")).toHaveLength(1);
    expect(fitNotes(["z".repeat(2500)]).text).toHaveLength(NOTES_CAP);
  });

  it("forgetting a fact removes the same sentence from the notes", () => {
    appendUserNotes("I keep receipts in the blue folder");
    appendUserNotes("I water the plants on sunday");
    expect(dropUserNotesMatching(["i keep receipts in the blue folder."])).toBe(1);
    expect(userProfile.getSnapshot().notes).toBe("I water the plants on sunday");
    expect(dropUserNotesMatching([])).toBe(0);
  });
});
