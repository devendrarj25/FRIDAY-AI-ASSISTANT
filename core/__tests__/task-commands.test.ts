/** What the owner says about his to-do list without calling it a task, and what is left to the rest of FRIDAY. */
import { describe, expect, it } from "vitest";
import {
  itemsIn,
  parseTaskCommand,
  titleSaid,
  type TaskCommand,
} from "../../src/lib/friday/brain/task-commands";
import { readTaskLine, withoutWhen } from "../../src/lib/friday/task-words";

const TITLES = ["buy paint", "call plumber", "steel", "बिजली का बिल भरना"];
const LISTS = ["site", "साइट"];
const read = (line: string) => parseTaskCommand(line, TITLES, LISTS);

const KNOWN: [line: string, command: TaskCommand][] = [
  [
    "add buy tiles, call the mason and pay rent to my list",
    { kind: "add", items: ["buy tiles", "call the mason", "pay rent"], list: "", when: "" },
  ],
  ["add milk to my shopping list", { kind: "add", items: ["milk"], list: "shopping", when: "" }],
  ["meri list me chai patti daalo", { kind: "add", items: ["chai patti"], list: "", when: "" }],
  [
    "मेरी साइट लिस्ट में बोर्ड लगाना जोड़ो",
    { kind: "add", items: ["बोर्ड लगाना"], list: "साइट", when: "" },
  ],
  [
    "kal tak ka kaam: cement order karna, high priority",
    { kind: "add", items: ["cement order karna high priority"], list: "", when: "kal tak" },
  ],
  [
    "call the electrician tomorrow at 10 am",
    { kind: "add", items: ["call the electrician tomorrow at 10 am"], list: "", when: "" },
  ],
  ["mark buy paint done", { kind: "done", title: "buy paint" }],
  ["plumber wala kaam ho gaya", { kind: "done", title: "call plumber" }],
  ["steel aa gaya, tick it off", { kind: "done", title: "steel" }],
  ["mark it done", { kind: "done", title: "" }],
  ["move call plumber to friday", { kind: "move", title: "call plumber", to: "friday" }],
  ["steel ko parso kar do", { kind: "move", title: "steel", to: "parso" }],
  ["push all my tasks to monday", { kind: "move-all", to: "monday" }],
  ["steel is waiting for Ravi", { kind: "wait", title: "steel", who: "Ravi" }],
  ["steel Ravi par atka hai", { kind: "wait", title: "steel", who: "Ravi" }],
  ["what should I do first today", { kind: "first" }],
  ["mera sabse zaroori kaam kya hai", { kind: "first" }],
  ["मुझे सबसे पहले क्या करना चाहिए", { kind: "first" }],
  ["shaam ko kya kya bacha hai", { kind: "left", range: "today" }],
  ["mere paas aaj kitna kaam hai", { kind: "left", range: "today" }],
  ["क्या क्या बाकी है", { kind: "left", range: "all" }],
  ["kal ke kaam kya hain", { kind: "day", day: "tomorrow" }],
  ["is hafte ke tasks dikhao", { kind: "day", day: "week" }],
  ["site list me kya hai", { kind: "list", list: "site" }],
  ["साइट लिस्ट दिखाओ", { kind: "list", list: "साइट" }],
  ["kitne kaam pure hue is hafte", { kind: "finished", range: "week" }],
  ["what did I finish today", { kind: "finished", range: "today" }],
  ["which tasks wait for somebody", { kind: "waiting" }],
  ["what is overdue", { kind: "overdue" }],
  ["delete all done tasks", { kind: "clear-done" }],
  ["call mummy", { kind: "offer", text: "call mummy" }],
  ["kal 11 baje client call hai", { kind: "offer", text: "kal 11 baje client call", told: true }],
  ["steel le liya", { kind: "done", title: "steel" }],
  ["move steel to my shopping list", { kind: "to-list", title: "steel", list: "shopping" }],
  ["task steel me note likho: 12 mm", { kind: "note", title: "steel", text: "12 mm" }],
  ["high priority kaam dikhao", { kind: "priority", level: "high" }],
  ["meri list saaf karo", { kind: "clear-done" }],
  ["what did I do yesterday", { kind: "finished", range: "yesterday" }],
  ["aaj ka sabse pehla kaam", { kind: "first" }],
  [
    "har 2 ghante me paani peene ki yaad dilao",
    { kind: "remind", text: "har 2 ghante me paani peene ki yaad dilao" },
  ],
  ["remind Ravi to send the bill", { kind: "offer", text: "remind Ravi to send the bill" }],
];

describe("the to-do list in the owner's words", () => {
  it.each(KNOWN)("reads %s", (line, command) => {
    expect(read(line)).toEqual(command);
  });

  it.each([
    // Things of the PC and of the world with the same words.
    "move my car to the garage",
    "sofa ko kal saaf karo",
    "mark this file as read",
    "call me Boss",
    "call the api function in main.py",
    "buy or sell this share?",
    "what is left join in sql",
    "list my files",
    "make a list of 5 fruits",
    "add a column to the sales sheet",
    "add this song to my play list",
    "shopping list dikhao",
    "remind me to drink water",
    "pehle kaun prime minister tha",
    // The planner toolkit's own.
    "add a task call the contractor tomorrow",
    "plan my day",
    "what did I finish this week",
  ])("leaves %s to the rest of FRIDAY", (line) => {
    expect(read(line)).toBeNull();
  });

  it("splits several things and keeps one thing whole", () => {
    expect(itemsIn("buy milk and fruit")).toEqual(["buy milk and fruit"]);
    expect(itemsIn("cement, sand and steel")).toEqual(["cement", "sand", "steel"]);
    expect(itemsIn("send the bill, urgent")).toEqual(["send the bill urgent"]);
  });

  it("names a task only when one is meant", () => {
    expect(titleSaid("the plumber", TITLES)).toBe("call plumber");
    expect(titleSaid("bill", ["pay the gas bill", "pay the water bill"])).toBeNull();
  });

  it("reads every few hours as a repeat, whichever way it is said", () => {
    const now = new Date(2026, 5, 3, 9, 0).getTime();
    for (const [line, title] of [
      ["har 2 ghante me paani peena yaad dilana", "paani peena"],
      ["remind me every 2 hours to drink water", "drink water"],
      ["हर 2 घंटे में पानी पीना याद दिलाना", "पानी पीना"],
    ])
      expect(readTaskLine(line!, now), line).toMatchObject({
        title,
        repeat: { every: "interval", minutes: 120 },
      });
    expect(readTaskLine("har maheene ki 1 tarikh ko rent dena", now)).toMatchObject({
      title: "rent dena",
      repeat: { every: "month", dayOfMonth: 1 },
    });
  });

  it("keeps how often a thing comes in its name when the time stands beside it", () => {
    const now = new Date(2026, 5, 3, 9, 0).getTime();
    expect(withoutWhen("har hafte sunday ko weekly report", now)).toBe("weekly report");
    expect(withoutWhen("pay the maid weekly", now)).toBe("pay the maid");
  });
});
