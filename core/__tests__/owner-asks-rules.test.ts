/** The rules behind the owner's everyday lines: what is a command, which part of the line says what, and what is offered. */
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { joinCapabilityRun } from "@/lib/friday/brain/capability-results";
import { chooseOff, type ChoosableItem } from "@/lib/friday/brain/capability-choice";
import { helpSubject, OPENS_PAGE, OWN_PART_START } from "@/lib/friday/brain/capability-words";
import { pageOrder } from "@/lib/friday/brain/page-order";
import { parseAutomationCommand } from "@/lib/friday/brain/automation-commands";
import { resolveContext } from "@/lib/friday/brain/context-engine";
import { sectionNamed } from "@/lib/friday/brain/section-managers";
import { readSlots } from "@/lib/friday/brain/slot-understanding";
import { parseCapabilityCommand } from "@/lib/friday/brain/tool-commands";
import {
  dayReport,
  plainTime,
  resolveTool,
  type ManagedTool,
} from "@/lib/friday/brain/tool-manager";
import { extractArgs } from "@/lib/friday/brain/tool-router";
import { desktopAsk } from "@/lib/friday/self/computer-use";
import { parseRecurrence } from "@/lib/friday/speech-parse";
import { looksLikeShellCommand } from "@/lib/friday/terminal-command";

const INVOICE = pathToFileURL(
  path.resolve(__dirname, "../../skills/core/in-tax-invoice/skill.mjs"),
).href;
const invoice = async (input: { prompt: string }) =>
  (
    (await import(/* @vite-ignore */ INVOICE)) as {
      run: (input: object) => Promise<{ answer?: string }>;
    }
  ).run(input);

const command = (line: string) => parseCapabilityCommand(line)?.command ?? null;

describe("a wish or a command line", () => {
  it.each([
    "make 5 flashcards about beam design",
    "sort my photos by year please",
    "type of cement for slab",
    "copy the notes from yesterday",
    "go through my tasks with me",
  ])("%s is a wish", (line) => expect(looksLikeShellCommand(line)).toBe(false));
  it.each([
    "make install",
    "make -j4 all check",
    "make build test CC=gcc lint",
    "copy a.txt b.txt",
    "sort /r names.txt",
    "git status",
    "net user",
    "type src\\main.ts",
  ])("%s is a command", (line) => expect(looksLikeShellCommand(line)).toBe(true));
});

describe("the grammar of the parts", () => {
  it.each([
    ["which plugins are recommended", "plugins"],
    ["recommended workflows kaunse hain", "workflows"],
    ["what agents do you recommend", "agents"],
    ["what plugins should i turn on first", "plugins"],
  ])("%s", (line, tree) => {
    expect(parseCapabilityCommand(line)).toEqual({
      tree,
      command: { kind: "list", filter: "recommended" },
    });
  });
  it("leaves the workshop alone", () => {
    for (const line of [
      "what tool should i use to cut wood",
      "which agent should i call for the flat",
    ])
      expect(command(line), line).toBeNull();
  });
  it("keeps friday when it is the day, and drops it when it is her name", () => {
    expect(command("make a workflow that backs up my data folder every friday")).toMatchObject({
      goal: "backs up my data folder every friday",
    });
    expect(command("friday turn off the weather tool")).toMatchObject({
      kind: "disable",
      target: "weather",
    });
  });
  it("reads a time for an agent, and never takes a change for one", () => {
    expect(command("make the study coach agent run every morning at 7")).toEqual({
      kind: "schedule",
      target: "study coach",
      when: "every morning at 7",
    });
    expect(command("make my csv cleaner agent keep the header")).toMatchObject({ kind: "edit" });
    const at = (words: string) => parseRecurrence(plainTime(words)) ?? parseRecurrence(words);
    expect(parseRecurrence("har shaam 6 baje")).toMatchObject({ every: "day", hour: 18 });
    expect(parseRecurrence("every evening at 6:30")).toMatchObject({ hour: 18, minute: 30 });
    expect(at("every morning at 7")).toMatchObject({ every: "day", hour: 7, minute: 0 });
    expect(at("every evening at 6:30")).toMatchObject({ every: "day", hour: 18, minute: 30 });
  });
  it.each([
    ["mere banaye hue tools dikhao", { kind: "list", filter: "installed" }],
    ["tools ki history dikhao", { kind: "history" }],
    ["is everything ok with my tools", { kind: "health" }],
    ["meri nayi skill ready hai kya", { kind: "forge-status" }],
    ["what is the use of the backup centre module", { kind: "describe", target: "backup centre" }],
    ["प्लगइन बैकअप वॉचर चालू करो", { kind: "enable", target: "बैकअप वॉचर" }],
  ])("%s", (line, wanted) => expect(command(line)).toMatchObject(wanted));
  it("finds a name said in Hindi letters by its sound", () => {
    const tool = (id: string, name: string) =>
      ({
        id,
        name,
        category: "",
        summary: "",
        shipped: true,
        actions: [],
        aliases: {},
        keywords: [],
      }) as ManagedTool;
    const all = [
      tool("plugins/a/backup-watcher", "Backup Watcher"),
      tool("plugins/a/day-brief", "Day Brief"),
    ];
    expect(resolveTool("बैकअप वॉचर", all, true)).toMatchObject({ tool: { name: "Backup Watcher" } });
    // "Hisab" is the module where there is one, and the sums toolkit where there is none.
    const hisab = tool("modules/a/hisab", "Hisab");
    expect(
      resolveTool("hisab", [hisab, tool("tools/math/math-units", "Math, Units")], true),
    ).toEqual({
      tool: hisab,
    });
  });
  it("her own part is started, never a program of that name", () => {
    for (const line of [
      "मासिक बिल वर्कफ़्लो चलाओ",
      "प्लगइन बैकअप वॉचर चालू करो",
      "hisab module chalu karo",
    ]) {
      expect(OWN_PART_START.test(line), line).toBe(true);
      expect(desktopAsk(line), line).toBe(false);
    }
    expect(desktopAsk("notepad chalao")).toBe(true);
    expect(desktopAsk("snipping tool chalao")).toBe(true);
  });
  it("takes the subject out of an ask for help, and nothing out of a plain one", () => {
    expect(helpSubject("what can you do for my gst work")).toBe("gst work");
    expect(helpSubject("जीएसटी के लिए क्या क्या कर सकती हो")).toBe("जीएसटी");
    for (const line of ["what can you do for me", "what can you do", "mere liye kya kar sakti ho"])
      expect(helpSubject(line), line).toBe("");
  });
});

describe("her own pages", () => {
  it.each([
    ["open settings", "/settings"],
    ["open connectors", "/connectors"],
    ["कनेक्टर्स खोलो", "/connectors"],
    ["tasks page kholo", "/tasks"],
    ["go to the models page", "/models"],
    ["install manager kholo", "/install-manager"],
    ["take me to the logs", "/logs"],
    ["open the terminal page", "/terminal"],
    ["open next 7 days", "/automations?section=week"],
    ["show me the packs tab", "/plugins?section=packs"],
    ["show the tasks page", "/tasks"],
  ])("%s", (line, route) => {
    expect(OPENS_PAGE.test(line)).toBe(true);
    expect(pageOrder(line)?.route).toBe(route);
  });
  it.each([
    "open chrome",
    "open terminal",
    "open browser",
    "notepad kholo",
    "open windows settings",
    "open report.pdf",
    "show my tasks",
    "tasks dikhao",
    "open the files in the data folder",
    "settings are fine",
  ])("%s is another matter", (line) => expect(pageOrder(line)).toBeNull());
});

describe("which part of a line says what", () => {
  it("what stands behind a colon is worked on, not ordered", () => {
    expect(readSlots("hindi me translate karo: please send the invoice today").action).toBeNull();
    expect(readSlots("send this to Ravi: the meeting is at five").action).toBe("send");
    expect(readSlots("reminder: send the invoice to Ravi today").action).toBe("send");
  });
  it("“this message:” means the words that follow it", () => {
    const history = [
      { role: "user", text: "compare the two plans" },
      { role: "assistant", text: "1. The small plan\n2. The big plan" },
    ];
    const read = resolveContext("check this message: your KYC expired click here", history, {
      observe: false,
    });
    expect(read.ambiguous).toBe(false);
    expect(read.resolved).toBe("check this message: your KYC expired click here");
  });
  it("a file is looked for in the folder he names, and D drive is D:\\", () => {
    const files = JSON.parse(
      fs.readFileSync(path.resolve(__dirname, "../../tools/filesystem/files/tool.json"), "utf8"),
    ).actions;
    const read = (line: string, action = "read") =>
      extractArgs(line, files[action].params, { phrases: files[action].phrases });
    expect(read("read sales.csv in the data folder")).toMatchObject({ path: "data/sales.csv" });
    expect(read("bills folder me may.txt padho")).toMatchObject({ path: "bills/may.txt" });
    expect(read("read notes.txt in hindi")).toMatchObject({ path: "notes.txt" });
    expect(read("find big files in D drive", "search")).toMatchObject({ folder: "D:\\" });
    expect(JSON.stringify(read("find big files on my drive", "search"))).not.toMatch(/:\\\\/);
  });
});

describe("a reminder said in one line", () => {
  const add = JSON.parse(
    fs.readFileSync(path.resolve(__dirname, "../../tools/time/reminders/tool.json"), "utf8"),
  ).actions.add;
  const read = (line: string) => extractArgs(line, add.params, { phrases: add.phrases });
  it.each([
    ["remind me every day at 9 pm to take medicine", "daily 21:00", "take medicine"],
    ["har subah 9 baje mujhe paani peene ko bolna", "daily 09:00", "paani peene"],
    [
      "har somvar 10 baje team ko report bhejna yaad dilana",
      "every monday 10:00",
      "team ko report bhejna",
    ],
    ["हर रोज़ रात 9 बजे दवाई याद दिलाना", "daily 21:00", "दवाई"],
    ["roz subah 6 baje uthna yaad dilana", "daily 06:00", "uthna"],
  ])("%s repeats", (line, dueAt, text) => {
    expect(read(line)).toEqual({ text, dueAt });
    // What the reminder engine reads from it is a rule, not one moment.
    expect(parseRecurrence(dueAt)).not.toBeNull();
  });
  it("one moment stays one moment", () => {
    const once = read("kal subah 7 baje doodh lena yaad dilana");
    expect(once["text"]).toBe("doodh lena");
    expect(once["dueAt"]).toMatch(/^\d{4}-\d{2}-\d{2}T07:00$/);
  });
  it("a refusal is no reminder and no sending", () => {
    for (const line of ["break mat yaad dilana 20 minute", "don't remind me about it"])
      expect(readSlots(line).action, line).toBeNull();
  });
});

describe("asked of everything at once", () => {
  it.each([
    ["aaj kya kya schedule par hai", "today"],
    ["kya kya schedule hai mere workflows ka", "week"],
    ["next 7 days me kya chalega", "week"],
    ["what is scheduled for tomorrow", "tomorrow"],
  ])("%s", (line, day) => {
    expect(sectionNamed(line)).toBe(true);
    expect(parseAutomationCommand(line)).toEqual({ kind: "week", day });
  });
  it("lists what is on, and leaves an order to schedule one workflow to the kinds", () => {
    expect(parseAutomationCommand("what automations are running")).toEqual({
      kind: "list",
      status: "on",
    });
    expect(
      parseAutomationCommand("schedule the morning briefing workflow every day at 8 am"),
    ).toBeNull();
  });
});

describe("the sums of an invoice", () => {
  const ask = async (prompt: string) => String((await invoice({ prompt })).answer);
  it("a count and the price of one are multiplied", async () => {
    expect(await ask("invoice banao Sharma Traders 10 cement bag 380 rate 28% gst")).toMatch(
      /₹4,864\.00/,
    );
    expect(await ask("5 chairs at 1200 each gst 18%")).toMatch(/₹7,080\.00/);
  });
  it("thousand and lakh are part of the number", async () => {
    expect(await ask("gst 18% on 25 हजार")).toMatch(/total ₹29,500\.00/);
    expect(await ask("18% gst on 2 lakh 50 thousand")).toMatch(/total ₹2,95,000\.00/);
    expect(await ask("18% gst on 25k")).toMatch(/total ₹29,500\.00/);
  });
  it("two numbers without a price word stay as they were", async () => {
    expect(await ask("gst 5% on 1200 for 3 people")).toMatch(/On ₹1,200\.00/);
  });
});

describe("what is offered and said without a model", () => {
  const item = (over: Partial<ChoosableItem>): ChoosableItem => ({
    id: "modules/a/bills",
    tree: "modules",
    name: "Bills",
    description: "Bills and renewals",
    category: "money",
    enabled: false,
    risk: "safe",
    phrases: ["show the bills that are due"],
    ...over,
  });
  it("offers what is off only for its own sentence, never a changed or an unfinished one", () => {
    const line = "show the bills that are due";
    expect(chooseOff(line, [item({})])).toMatchObject({ id: "modules/a/bills" });
    expect(chooseOff("the birds are nice today", [item({})])).toBeNull();
    expect(chooseOff(line, [item({ changedOnDisk: true })])).toBeNull();
    expect(chooseOff(line, [item({ draft: true })])).toBeNull();
    expect(chooseOff(line, [item({ enabled: true })])).toBeNull();
  });

  const method = (computed: unknown, isPrivate = false) =>
    joinCapabilityRun("skill", {
      id: "skills/custom/letter",
      name: "Letter",
      ok: true,
      kind: "instructions",
      detail: "",
      ...(isPrivate ? { private: true } : {}),
      value: {
        kind: "instructions",
        instructions:
          "# Letter\n\n## Steps\n\n1. **Ask** who it is for.\n2. Run `scripts/a.mjs` with it.\n3. Keep it short.\n\n## More\n\nx",
        ...(computed ? { computed } : {}),
      },
    } as never);
  it("a method gives its steps without its script, or what the script worked out in full", () => {
    const steps = method(null).line;
    expect(steps).toContain("1. Ask who it is for.\n2. Keep it short.");
    expect(steps).not.toContain("scripts/");
    const letter = `To the office,\n${"Please repair the road. ".repeat(12)}`;
    const done = method({
      ok: true,
      result: { answer: "Ready.", letter, dates: [{ day: "1 Jan", answerDue: "30 days" }] },
    }).line;
    expect(done).toContain(letter.trim());
    expect(done).toContain("- 1 Jan, answer due 30 days");
  });
  it("private figures stand under the answer, not in it", () => {
    const out = method({ ok: true, result: { answer: "In hand 52,300 a month." } }, true);
    expect(out.line).not.toContain("52,300");
    expect(out.ownerOnly?.text).toContain("52,300");
  });

  it("the day is told by name and count, without what plugins note on every turn", async () => {
    const now = Date.now();
    const row = (id: string, ok = true, at = now) => ({ id, ok, at }) as never;
    const out = await dayReport(
      async () => [
        row("tools/a/files"),
        row("tools/a/files", false),
        row("skills/a/letter"),
        row("plugins/a/note"),
        row("tools/a/old", true, now - 3 * 86_400_000),
      ],
      async () => ({ items: [{ id: "tools/a/files", name: "Files" }] }) as never,
    );
    expect(out.text).toContain("Today I used 2 of my parts:");
    expect(out.text).toContain("Files (tool): 2 times, 1 did not work");
    expect(out.text).not.toMatch(/note|old/);
  });
});
