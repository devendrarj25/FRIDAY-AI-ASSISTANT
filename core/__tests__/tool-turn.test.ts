/**
 * What a chat turn asks about the toolkits (src/lib/friday/brain/tool-turn.ts): whether one does what was ordered, what
 * the tools that ran said when no model can phrase it, and how a private result reads. With them, the lines that are
 * the owner's own list and not a question, and the pointing words that point at nothing said before.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { ownerView, toolkitTakes, toolRunsText } from "../../src/lib/friday/brain/tool-turn";
import type { ToolRun } from "../../src/lib/friday/brain/tool-router";
import { baselineRespond } from "../../src/lib/friday/brain/baseline-responder";
import { referringWords } from "../../src/lib/friday/brain/reference-resolver";
import { parseToolCommand } from "../../src/lib/friday/brain/tool-commands";
import { readSlots, resetSlotMemory } from "../../src/lib/friday/brain/slot-understanding";
import { personalDesk } from "../../src/lib/friday/personal-desk";

const run = (extra: Partial<ToolRun>): ToolRun => ({
  id: "tools/filesystem/files",
  name: "Files · mkdir",
  ok: false,
  detail: "",
  value: null,
  ...extra,
});

describe("the tools' own words, for a reply no model wrote", () => {
  it("says the result, a list, an empty list and a failure in plain lines", () => {
    expect(toolRunsText([run({ ok: true, value: { ok: true, answer: "It is 4." } })])).toBe(
      "It is 4.",
    );
    expect(
      toolRunsText([
        run({ ok: true, value: { ok: true, items: [{ text: "one" }, { text: "two" }] } }),
      ]),
    ).toBe("2 items: one; two.");
    expect(toolRunsText([run({ ok: true, value: { ok: true, count: 0, items: [] } })])).toBe(
      "Nothing found.",
    );
    expect(toolRunsText([run({ detail: "No such folder." })])).toBe(
      "Files · mkdir did not work: No such folder.",
    );
  });

  it("a no, Stop everything and an unanswered question are not a broken tool", () => {
    expect(toolRunsText([run({ detail: "You denied “fs.mkdir”." })])).toBe(
      "You said no, so I did not run Files · mkdir.",
    );
    expect(
      toolRunsText([run({ detail: "Stop everything is on, so “fs.mkdir” was not run. Resume." })]),
    ).toMatch(/^Stop everything is on, so I did not run Files · mkdir\./);
    expect(toolRunsText([run({ detail: "No answer in time, so “x” was not run." })])).toMatch(
      /^I had no answer from you in time/,
    );
  });

  it("names the way on: a program, the switch, the internet, what was not said", () => {
    expect(toolRunsText([run({ needsInstall: { catalogId: "qpdf", name: "qpdf" } })])).toMatch(
      /Say "install qpdf"/,
    );
    // Only the action that was wanted, not everything the toolkit can do.
    expect(toolRunsText([run({ skipped: true, off: true, action: "empty_all" })])).toMatch(
      /switched off\. Say "turn on the Files tool empty all action"/,
    );
    expect(toolRunsText([run({ offline: true })])).toMatch(/needs the internet/);
    const guess = run({ skipped: true, detail: "not run: it needs path" });
    expect(toolRunsText([guess])).toBe("I did not run Files · mkdir: it needs path.");
    // Beside a real answer, a tool that was only guessed at is not worth a line.
    expect(toolRunsText([run({ ok: true, value: "done" }), guess])).toBe("done");
    expect(toolRunsText([])).toBe("");
  });

  it("never puts a private result in the line", () => {
    const secret = run({ ok: true, private: true, value: { password: "Zq8!x" } });
    expect(toolRunsText([secret])).toMatch(/shown to you only/);
    expect(toolRunsText([secret])).not.toContain("Zq8!x");
  });

  it("shows a private result as its sentence and rows, and a password by itself", () => {
    expect(ownerView({ ok: true, password: "Zq8!x", length: 5, answer: "Zq8!x (5)" })).toBe(
      "Zq8!x",
    );
    expect(
      ownerView({
        ok: true,
        mark: "FRIDAY_LEDGER",
        answer: "One contact.",
        contacts: [{ id: "person-1", name: "Ravi", phones: [{ kind: "mobile", number: "+9198" }] }],
      }),
    ).toBe("One contact.\n• Ravi, mobile +9198");
    expect(ownerView({ ok: true, answer: "Nobody owes anybody.", people: [] })).toBe(
      "Nobody owes anybody.",
    );
    expect(ownerView("plain")).toBe("plain");
  });

  it("a file to copy is never words for the clipboard", async () => {
    expect(await toolkitTakes("copy notes.txt to backup")).toBe(true);
    expect(await toolkitTakes("copy hello world to the clipboard")).toBe(false);
  });
});

describe("the owner's list", () => {
  beforeEach(() => personalDesk.reset());

  it("takes a new line in the three ways of speaking instead of reading the list out", () => {
    for (const [line, title] of [
      ["add buy milk to my tasks", "buy milk"],
      ["buy bread task list me daalo", "buy bread"],
      ["दूध लाना टास्क लिस्ट में डालो", "दूध लाना"],
    ]) {
      expect(baselineRespond(line!).text, line).toContain(title!);
      expect(personalDesk.list()[0]?.title, line).toBe(title);
    }
    expect(baselineRespond("what are my tasks").text).toMatch(/buy milk/);
    // Not a thing to write down, and not a question either: the planner's work.
    baselineRespond("add this to my tasks");
    expect(personalDesk.list()).toHaveLength(3);
    expect(baselineRespond("delete my buy milk task").text).not.toMatch(/•/);
  });

  it("says when in his own time, and lists every reminder whoever set it", async () => {
    const said = baselineRespond("remind me to call mom tomorrow at 6 pm").text;
    expect(said).toMatch(/call mom/);
    expect(said).not.toMatch(/T\d\d:\d\d|Z\./);
    for (const line of ["list my reminders", "mere reminders dikhao", "मेरे रिमाइंडर दिखाओ"]) {
      const reply = baselineRespond(line);
      expect(reply.handled, line).toBe(true);
      expect(await reply.resolve!(), line).toMatch(/call mom/);
    }
  });

  it("a birthday is no payee, and work on a file is not the table of formats", () => {
    expect(baselineRespond("whose birthday is this week").text).not.toMatch(/books|rows/i);
    expect(baselineRespond("kya tum pdf merge kar sakti ho").text).not.toMatch(/Padhna|Read:/);
    expect(baselineRespond("can you read a pdf").text).toMatch(/PDF/);
  });
});

describe("a question that waits for a word", () => {
  beforeEach(() => resetSlotMemory());

  it("asks an alarm for no subject, and a reminder that is there for no time", () => {
    expect(readSlots("subah 7 baje ka alarm lagao").missing).toEqual([]);
    expect(readSlots("remind me about the bill").missing).toEqual(["when"]);
    for (const line of ["delete the reminder to take medicine", "show my alarms"])
      expect(readSlots(line).action, line).not.toBe("remind");
  });
});

describe("words that point at nothing said before", () => {
  const points = (line: string) => /\b(?:it|this|that|these)\b/i.test(referringWords(line));
  it.each([
    "uppercase this: hello friday",
    'count the words in this "a b c"',
    "what time is it",
    "is it raining in Pune",
    "how much did I spend this month",
    "how hot is it",
  ])("%s", (line) => expect(points(line)).toBe(false));
  it.each(["open it", "uppercase that", "is it done", "send this to Ravi"])("%s", (line) =>
    expect(points(line)).toBe(true),
  );
});

describe("questions about a tool", () => {
  it.each([
    ["what can the pdf studio tool do", { kind: "describe", target: "pdf studio" }],
    ["files tool kya kar sakta hai", { kind: "describe", target: "files" }],
    ["is the clipboard tool safe", { kind: "describe", target: "clipboard" }],
    ["what permissions does the files tool have", { kind: "describe", target: "files" }],
    ["which tools did I pin", { kind: "list", filter: "pinned" }],
    ["what tools did I add", { kind: "list", filter: "installed" }],
    ["how do I add my own tool", { kind: "create-help" }],
    ["apna tool kaise banau", { kind: "create-help" }],
    [
      "what tool can convert pdf to word",
      { kind: "can-do", ask: "convert pdf to word", explicit: true },
    ],
    ["pdf ke liye kaunsa tool hai", { kind: "can-do", ask: "pdf", explicit: true }],
  ])("%s", (line, command) => expect(parseToolCommand(line)).toEqual(command));
  it("leaves the workshop and the garden alone", () => {
    for (const line of ["what tool should I use to cut wood", "is the power tool heavy"])
      expect(parseToolCommand(line), line).toBeNull();
  });
});
