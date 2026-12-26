/** One sentence that becomes an automation, and every command about automations, in English, Hinglish and Hindi. */
import { describe, expect, it } from "vitest";
import { namedIn, readAutomationLine, reminderText } from "../../src/lib/friday/automation-words";
import { scheduleTextOf } from "../../src/lib/friday/automations";
import { parseAutomationCommand } from "../../src/lib/friday/brain/automation-commands";
import { sectionNamed } from "../../src/lib/friday/brain/section-managers";
import { parseRecurrence } from "../../src/lib/friday/speech-parse";

// A Tuesday, ten in the morning.
const NOW = new Date(2027, 0, 5, 10, 0).getTime();
const read = (line: string) => readAutomationLine(line, NOW);

describe("what starts it", () => {
  it.each([
    [
      "every Monday 8 am open my Office setup",
      { kind: "schedule", when: "every monday 08:00" },
      "open my Office setup",
    ],
    [
      "har roz subah 8 baje mausam batao",
      { kind: "schedule", when: "daily 08:00" },
      "mausam batao",
    ],
    [
      "last working day of the month at 5pm run the salary report",
      { kind: "schedule", when: "last working day of the month 17:00" },
      "run the salary report",
    ],
    [
      "jab Downloads me PDF aaye to Bill guard workflow chalao",
      { kind: "download", pattern: "*.pdf" },
      "Bill guard workflow chalao",
    ],
    [
      "जब डाउनलोड्स में पीडीएफ आए तो बिल वर्कफ़्लो चलाओ",
      { kind: "download", pattern: "*.pdf" },
      "बिल workflow chalao",
    ],
    [
      "when a new invoice is added to the Client Work folder run the sorter",
      { kind: "file", folder: "Client Work", pattern: "invoice" },
      "run the sorter",
    ],
    [
      "when my battery is below 20% remind me to plug in the charger",
      { kind: "battery", below: 20 },
      "remind me to plug in the charger",
    ],
    ["बैटरी 20 प्रतिशत से कम हो तो मुझे बताना", { kind: "battery", below: 20 }, "मुझे batao"],
    [
      "when the internet is gone for 10 minutes tell me",
      { kind: "network", on: "offline", minutes: 10 },
      "tell me",
    ],
    [
      "meeting se 5 minute pehle yaad dilana",
      { kind: "calendar", minutesBefore: 5 },
      "yaad dilana",
    ],
    [
      "when I open Excel, open the Office setup",
      { kind: "app", matching: "Excel" },
      "open the Office setup",
    ],
    [
      "when I unlock the PC tell me the news once a day",
      { kind: "unlock", oncePerDay: true },
      "tell me the news",
    ],
    ["jab main wapas aau to news sunao", { kind: "return" }, "news sunao"],
    ["when friday starts open my Morning setup", { kind: "app-start" }, "open my Morning setup"],
    [
      "after the Backup workflow fails tell me",
      { kind: "workflow", ref: "Backup", on: "failed" },
      "tell me",
    ],
    [
      'when I say "movie time", turn the volume up',
      { kind: "phrase", say: ["movie time"] },
      "turn the volume up",
    ],
    [
      "when I copy a link save it to my notes",
      { kind: "clipboard", like: "link" },
      "save it to my notes",
    ],
  ])("%s", (line, trigger, action) => {
    expect(read(line)).toMatchObject({ trigger, action });
  });

  it("a moment that comes once has no trigger, and a line without a time says so", () => {
    expect(read("tomorrow 5 pm run the backup workflow")).toMatchObject({
      trigger: null,
      at: new Date(2027, 0, 6, 17, 0).getTime(),
      action: "run the backup workflow",
    });
    expect(read("backup my notes")).toMatchObject({ trigger: null, at: null });
  });

  it("tells a reminder from something to look up", () => {
    expect(read("remind me every friday at 5pm to send the invoice").remind).toBe(true);
    expect(read("battery 25% se kam ho to mujhe batao").remind).toBe(true);
    expect(read("when I unlock the PC tell me the news").remind).toBe(false);
    expect(reminderText("remind me to drink water")).toBe("drink water");
    expect(reminderText("GST return bharne ki yaad dilana")).toBe("GST return bharne");
  });

  it("every rule becomes a text the one parser reads back to the same rule", () => {
    for (const line of [
      "daily 21:05",
      "every weekday at 6:30 pm",
      "har somvar aur guruvar 8 baje",
      "every 15 minutes",
      "every 2 days 8am",
      "every 3 weeks",
      "monthly on the 1st 7am",
      "monthly on the 22nd",
      "quarterly",
      "last day of every quarter 5pm",
      "yearly on 1 april 10am",
      "last working day of the month 17:00",
      "last day of the month 6pm",
    ]) {
      const rule = parseRecurrence(line)!;
      expect(parseRecurrence(scheduleTextOf(rule)), line).toEqual(rule);
    }
  });

  it("finds an item by the longest name the line says", () => {
    const rows = [{ name: "Backup" }, { name: "Backup to my drive" }, { name: "PC" }];
    expect(namedIn("run the backup to my drive workflow", rows)?.name).toBe("Backup to my drive");
    expect(namedIn("pcb design", rows)).toBeNull();
  });
});

describe("commands about automations", () => {
  const cmd = (line: string) => parseAutomationCommand(line, NOW);
  it.each([
    ["show my automations", { kind: "list", status: "all" }],
    ["which automations are paused?", { kind: "list", status: "paused" }],
    ["mere automation dikhao", { kind: "list", status: "all" }],
    ["कौन से ऑटोमेशन चालू हैं", { kind: "list", status: "on" }],
    ["what do you run on your own?", { kind: "list", status: "on" }],
    ["what automations will run tomorrow", { kind: "week", day: "tomorrow" }],
    ["aaj kya kya apne aap chalega", { kind: "week", day: "today" }],
    ["what ran by itself today", { kind: "ran" }],
    ["why did the morning brief automation fail", { kind: "about", target: "morning brief" }],
    ["morning brief automation kab chalega", { kind: "about", target: "morning brief" }],
    ["pause the morning brief automation", { kind: "switch", target: "morning brief", on: false }],
    ["morning brief automation band karo", { kind: "switch", target: "morning brief", on: false }],
    ["मॉर्निंग ब्रीफ ऑटोमेशन चालू करो", { kind: "switch", target: "मॉर्निंग ब्रीफ", on: true }],
    ["resume the morning brief automation", { kind: "switch", target: "morning brief", on: true }],
    ["pause all my automations", { kind: "switch-all", on: false }],
    ["pause all scheduled workflows", { kind: "switch-all", on: false, source: "workflow" }],
    ["resume all my scheduled agents", { kind: "switch-all", on: true, source: "agent" }],
    ["saare scheduled workflows band karo", { kind: "switch-all", on: false, source: "workflow" }],
    ["run the morning brief automation now", { kind: "run", target: "morning brief" }],
    ["morning brief automation chalao", { kind: "run", target: "morning brief" }],
    [
      "change the medicine automation to every day 10 pm",
      { kind: "time", target: "medicine", words: "every day 10 pm" },
    ],
    ["delete the medicine automation", { kind: "remove", target: "medicine" }],
    ["medicine automation hatao", { kind: "remove", target: "medicine" }],
    ["open the automations page", { kind: "open" }],
    ["create an automation", { kind: "create-ask" }],
    ["show the ready setups", { kind: "setups-ready" }],
    ["add the ready setup Study", { kind: "setup-add", name: "Study" }],
    ["make my Study setup quiet", { kind: "setup-part", setup: "Study", quiet: true }],
    ["Study setup me awaaz 40 karo", { kind: "setup-part", setup: "Study", volume: 40 }],
  ])("%s", (line, command) => {
    expect(cmd(line)).toEqual(command);
    expect(sectionNamed(line)).toBe(true);
  });

  it.each([
    "every day at 7 am tell me the weather",
    "har roz subah 8 baje khabar sunao",
    "jab battery 20% se kam ho to mujhe batao",
    "create an automation that tells me the weather every day at 7",
    "ek naya automation banao jo har roz 8 baje mausam bataye",
  ])("offers a plan for: %s", (line) => {
    expect(cmd(line)?.kind).toBe("create");
    expect(sectionNamed(line)).toBe(true);
  });

  it.each([
    "do not pause the morning brief automation",
    "what do I do every monday",
    "every day I feel tired",
    "I go to office every monday at 9",
    "remind me every monday to call Ravi",
    "schedule the backup workflow every monday 9am",
    "how do I set up a new printer",
    "when is the next holiday",
    "every day at 7 the shop opens, right?",
  ])("leaves this to others: %s", (line) => {
    expect(cmd(line)).toBeNull();
  });
});
