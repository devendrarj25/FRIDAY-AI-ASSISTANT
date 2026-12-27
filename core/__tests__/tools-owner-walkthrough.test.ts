// @vitest-environment jsdom
/**
 * A day with FRIDAY's tools, end to end: the owner types, and what he reads back is checked. The real preload bridge,
 * main's real tool handlers and gate, the shipped catalogue on a throwaway workspace and the whole chat brain run
 * together (helpers/owner-desktop.ts); only Electron, the message boxes, the internet and the models are scripted.
 * No model can be reached for most of the day, so every answer here is one FRIDAY gives by herself.
 */
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { openDesktop, type Dialog, type OwnerDesktop } from "./helpers/owner-desktop";
import { removeReleased } from "./helpers/released";
import { makeTemp } from "./helpers/temp-dir";

type Message = { role: string; text: string; runId?: string };
type Extras = {
  ownerOnly?: { label: string; text: string }[];
  chips?: { label: string; prompt: string }[];
};
type Brain = {
  send: (line: string, options: { promptOrigin: "typed" }) => { accepted: boolean };
  subscribe: (fn: () => void) => () => void;
  stop: (what: "all") => unknown;
  state: {
    messages: Message[];
    activeRunId: string | null;
    turnExtras: Record<string, Extras>;
  };
};
type Governance = {
  getSnapshot: () => { items: { id: string; title: string; stage: string }[] };
  approve: (id: string) => unknown;
};
type Reply = { text: string; owner: string; asked: string[]; chips: string[] };

const WAIT = { timeout: 30_000, interval: 10 };
let workspace = "";
let desk: OwnerDesktop;
let brain: Brain;
let governance: Governance;
let autonomy: { stopEverything: () => unknown; resume: () => unknown };
/** Whether a model can be reached; the scripted one repeats the tool data it was given. */
let modelUp = false;
const file = (...parts: string[]) => path.join(workspace, ...parts);

/** Starts FRIDAY on the workspace. A second start is a new process: every module is loaded again. */
async function start() {
  vi.restoreAllMocks();
  vi.resetModules();
  desk = openDesktop(workspace);
  (window as unknown as { friday: unknown }).friday = desk.friday;
  const engine = await import("../../src/lib/friday/brain-engine");
  brain = engine.brain as unknown as Brain;
  const { modelRegistry } = await import("../../src/lib/friday/model-registry");
  vi.spyOn(modelRegistry, "getSnapshot").mockImplementation(
    () =>
      ({
        models: [],
        routeMode: "auto",
        selected: [],
        policy: "free-only",
        loading: modelUp,
      }) as never,
  );
  governance = (await import("../../src/lib/friday/self/governance")).governance as never;
  autonomy = (await import("../../src/lib/friday/self/autonomy")).autonomy;
  (await import("../../src/lib/friday/desk-bridge")).attachDeskServices(desk.friday);
  brain.subscribe(() => undefined);
  await vi.waitFor(() => expect(brain.state.messages.length).toBeGreaterThan(0), WAIT);
}

/** One turn: what the owner reads, what only he sees, and what main asked him. */
async function say(line: string, yes = true): Promise<Reply> {
  const questions = desk.dialogs.length;
  desk.answer = () => (yes ? 0 : 1);
  expect(brain.send(line, { promptOrigin: "typed" }).accepted, line).toBe(true);
  await vi.waitFor(() => expect(brain.state.activeRunId, line).toBeNull(), WAIT);
  const last = brain.state.messages[brain.state.messages.length - 1]!;
  expect(last.role, line).toBe("friday");
  const extras = brain.state.turnExtras[last.runId ?? ""] ?? {};
  return {
    text: last.text,
    owner: (extras.ownerOnly ?? []).map((row) => row.text).join("\n"),
    asked: desk.dialogs.slice(questions).map((q: Dialog) => q.message),
    chips: (extras.chips ?? []).map((chip) => chip.prompt),
  };
}

/** The owner says yes to what waits in Self-management, and it is carried out. */
async function approve(title: RegExp) {
  const waiting = () =>
    governance
      .getSnapshot()
      .items.find((i) => title.test(i.title) && i.stage === "waiting-approval");
  await vi.waitFor(() => expect(waiting(), String(title)).toBeTruthy(), WAIT);
  const { id } = waiting()!;
  void governance.approve(id);
  await vi.waitFor(
    () => expect(governance.getSnapshot().items.find((i) => i.id === id)?.stage).toBe("completed"),
    WAIT,
  );
}

/** What FRIDAY says by herself once a tool is ready. */
const told = (text: RegExp) =>
  vi.waitFor(() => expect(brain.state.messages.at(-1)!.text).toMatch(text), WAIT);

const TOOL_CODE = (word: string) => `async function run(input) {
  const vowels = (String(input.text || "").match(/[aeiou]/gi) || []).length;
  return { ok: true, value: vowels, answer: "${word}: " + vowels };
}
module.exports = { run };`;
const VOWELS = {
  name: "Vowel Counter",
  summary: "Count the vowels of a text",
  keywords: ["vowels"],
  permissions: [],
  actions: {
    count: {
      summary: "Count the vowels of a text",
      risk: "safe",
      phrases: ["count the vowels in {text}", "{text} me kitne vowels hain"],
      params: {
        type: "object",
        additionalProperties: false,
        required: ["text"],
        properties: { text: { type: "string", maxLength: 1000 } },
      },
      example: { text: "friday" },
    },
  },
};
const draft = (word: string) =>
  `\`\`\`json\n${JSON.stringify(VOWELS)}\n\`\`\`\n\`\`\`js\n${TOOL_CODE(word)}\n\`\`\``;

const added = (id: string, name: string, version: string, action: Record<string, unknown>) => ({
  schema: 2,
  id,
  name,
  version,
  category: "custom",
  summary: String(action["summary"]),
  description: String(action["summary"]),
  entry: "index.cjs",
  permissions: [],
  risk: "safe",
  actions: { go: { risk: "safe", default: "on", keywords: [], ...action } },
});
const one = (key: string, type: string) => ({
  type: "object",
  additionalProperties: false,
  required: [key],
  properties: { [key]: { type } },
});

beforeAll(async () => {
  workspace = makeTemp("friday-owner-day-");
  fs.mkdirSync(file("data"));
  fs.writeFileSync(file("notes.txt"), "Milk 2 packets\nCall the bank about the loan\n");
  fs.writeFileSync(file("data", "sales.csv"), "city,amount\nPune,120\nDelhi,300\n");
  fs.writeFileSync(file("data", "old.csv"), "city,amount\nPune,120\n");
  await start();
}, 60_000);

afterAll(async () => {
  brain?.stop("all");
  await desk?.close();
  vi.restoreAllMocks();
  await removeReleased(workspace);
});

describe("everyday work, in English, Hinglish and Hindi, with no model to be reached", () => {
  type Job = [line: string, reads: RegExp, more?: { asks?: RegExp; owner?: RegExp }];
  const NET = /needs the internet, and this PC cannot reach it/;
  const jobs: Job[] = [
    // files
    ["create a folder named invoices", /invoices/, { asks: /CREATE the folder “invoices”/ }],
    ["how many words are in notes.txt", /words 9\b/],
    ["notes.txt ka sha256 hash batao", /\b[0-9a-f]{64}\b/],
    ["show me the first rows of data/sales.csv", /Pune/],
    ["data/old.csv ko delete karo", /old\.csv/, { asks: /DELETE “data\/old\.csv”/ }],
    // numbers and words
    ["18% of 2499 kitna hota hai", /449\.82/],
    ["500000 ka loan 9% pe 5 saal EMI kitni hogi", /10,379\.18/],
    ["sip of 5000 a month at 12% for 10 years", /11,61,695\.38/],
    ["convert 5 km to miles", /3\.1069/],
    ["100 fahrenheit in celsius", /37\.7778/],
    ["2+2", /= 4$/],
    ["what day was 15 august 1947", /Friday/],
    ["base64 encode hello world", /aGVsbG8gd29ybGQ=/],
    ["uppercase this: hello friday", /^HELLO FRIDAY$/],
    // codes and secrets: the secret is for his eyes, never in the line a model could read
    ["make a qr code for https://example.com", /qr-/, { asks: /QR code for https:\/\/example/ }],
    ["make a strong password", /private/, { owner: /^\S{16,}$/ }],
    ["20 character ka password banao", /private/, { owner: /^\S{20}$/ }],
    // time
    ["set a timer for 10 minutes", /Timer set/],
    ["10 minute ka timer lagao", /Timer set/],
    ["kitne timer chal rahe hain", /left/],
    ["start a stopwatch", /started/],
    // An alarm needs no subject, and the next order is an order, not the answer to a question.
    ["subah 7 baje ka alarm lagao", /Alarm set/, { asks: /alarm at 07:00/ }],
    ["pomodoro shuru karo", /^Pomodoro started/],
    ["save a note: the wifi code is on the fridge", /wifi code is on the fridge/],
    ["find my notes about wifi", /wifi code is on the fridge/],
    ["what time is it", /\d[:.]\d\d/],
    ["time kya hua hai", /\d[:.]\d\d/],
    // his list and reminders: one list, whoever wrote on it
    ["add buy milk to my tasks", /buy milk/],
    ["buy bread task list me daalo", /buy bread/],
    ["दूध लाना टास्क लिस्ट में डालो", /दूध लाना/],
    ["what are my tasks", /दूध लाना[\s\S]*buy bread[\s\S]*buy milk/],
    ["aaj ke kaam dikhao", /task/i],
    ["mark buy milk as done", /buy milk/, { asks: /DONE/ }],
    ["remind me to call mom tomorrow at 6 pm", /call mom.*(?:6|18)[:.]00/],
    ["remind me tomorrow at 9 am to take medicine", /Reminder set/, { asks: /take medicine/ }],
    ["list my reminders", /take medicine[\s\S]*call mom/],
    ["mere reminders dikhao", /take medicine[\s\S]*call mom/],
    // money and people stay on this PC and are shown to him only
    ["mere 500 rupaye petrol pe kharch hue", /shown to you only/, { asks: /books/, owner: /500/ }],
    ["is mahine kitna kharcha hua", /shown to you only/, { owner: /500/ }],
    ["who owes me money", /shown to you only/, { owner: /Nobody owes/ }],
    [
      "add Ravi to my contacts with number 9876543210",
      /shown to you only/,
      { asks: /ADD Ravi/, owner: /9876543210/ },
    ],
    ["Ravi ka number kya hai", /shown to you only/, { owner: /9876543210/ }],
    ["whose birthday is this week", /shown to you only/, { owner: /birthday/ }],
    // what cannot be done now is said, with the way on
    ["what is the weather in Pune", NET],
    ["पुणे का मौसम कैसा है", NET],
    ["bitcoin price", NET],
    ["dollar to rupee", NET],
    ["empty the recycle bin", /switched off\. Say "turn on the Recycle Bin tool empty all action"/],
    ["merge a.pdf and b.pdf", /a\.pdf was not found/, { asks: /join these PDFs/ }],
    ["can you merge a.pdf and b.pdf", /a\.pdf was not found/, { asks: /join these PDFs/ }],
    ["can you download a video", /Audio & Video Studio › download.*install yt-dlp/],
    ["find duplicate files in the data folder", /No duplicates: 1 file compared/],
    ["kya tum pdf merge kar sakti ho", /PDF Studio › merge \(asks first\)/],
  ];
  it.each(jobs)(
    "%s",
    async (line, reads, more = {}) => {
      const got = await say(line);
      expect(got.text).toMatch(reads);
      // Never a machine's timestamp, a kernel name or an unclosed answer.
      expect(got.text).not.toMatch(/\d{4}-\d\d-\d\dT\d\d:|undefined|\[object/);
      if (more.owner) {
        expect(got.owner).toMatch(more.owner);
        // Never the raw answer of a tool, also when it was cut; a made password may begin with a brace.
        expect(got.owner).not.toMatch(/^\s*\{\s*(?:"[^"]*"\s*:|\}\s*$)/);
        expect(got.text).not.toContain(got.owner);
      } else expect(got.owner).toBe("");
      if (more.asks) expect(got.asked.join("\n")).toMatch(more.asks);
    },
    40_000,
  );

  it("did the work on the disk, not only in words", () => {
    expect(fs.existsSync(file("invoices"))).toBe(true);
    expect(fs.existsSync(file("data", "old.csv"))).toBe(false);
    expect(fs.readdirSync(workspace).filter((name) => /^qr-.*\.svg$/.test(name))).toHaveLength(1);
  });

  it("a no is a no, and the reason follows when he asks", async () => {
    const got = await say("create a folder named secret", false);
    expect(got.asked).toHaveLength(1);
    expect(got.text).toMatch(/^You said no, so I did not run/);
    expect(fs.existsSync(file("secret"))).toBe(false);
    expect((await say("why did it fail")).text).toMatch(/^You said no/);
  }, 40_000);

  it("a yes belongs to the line she asked about", async () => {
    const got = await say("shutdown the computer");
    expect(got.text).toMatch(/Say yes and I go on with “shutdown the computer”/);
    await say("yes");
    expect(brain.state.messages.at(-1)!.text).not.toMatch(/Say yes/);
    // A model now reads the order itself, not the word "yes".
    modelUp = true;
    desk.model = ({ prompt }) => `heard: ${prompt}`;
    await say("shutdown the computer");
    expect((await say("haan")).text).toBe("heard: shutdown the computer");
    modelUp = false;
  }, 40_000);

  it("copies the file into the folder he names, and no file name to the clipboard", async () => {
    const got = await say("copy notes.txt to data folder");
    expect(got.text).not.toMatch(/Started on the desktop|Shuru kar diya/);
    expect(fs.readFileSync(file("data/notes.txt"), "utf8")).toBe(
      fs.readFileSync(file("notes.txt"), "utf8"),
    );
  }, 40_000);
});

describe("with a model", () => {
  it("gets the tool's data, and the answer it was told to mend replaces the first one", async () => {
    modelUp = true;
    desk.model = ({ system }) => (/"words": 9/.test(system) ? "It has 9 words." : "No data came.");
    expect((await say("how many words are in notes.txt")).text).toBe("It has 9 words.");
    // The tool failed and the model talks over it: she sends it back once, and he reads one answer, not both.
    const before = desk.asked.length;
    desk.model = ({ system }) =>
      /REPAIR PASS/.test(system)
        ? "It did not work: a.pdf was not found."
        : "Here is your merged file, all done.";
    const got = await say("merge a.pdf and b.pdf");
    expect(desk.asked).toHaveLength(before + 2);
    expect(desk.asked.at(-1)!.history?.length).toBeGreaterThan(0);
    expect(got.text).toBe("It did not work: a.pdf was not found.");
    modelUp = false;
  }, 40_000);

  it("a model's own tool call goes through main, and its wish to change something is a button", async () => {
    modelUp = true;
    desk.model = () => ({
      tool: "tools/text/text-toolkit#slug",
      args: { text: "Diwali Sale 2027" },
    });
    expect((await say("give me a link name for my page")).text).toMatch(/diwali-sale-2027/);
    desk.model = () => ({ tool: "tools/automation/clipboard-manager#write", args: { text: "x" } });
    const asked = desk.dialogs.length;
    await say("put a nice line on my clipboard maybe");
    expect(desk.dialogs).toHaveLength(asked);
    modelUp = false;
  }, 40_000);
});

describe("he asks about the tools", () => {
  it.each([
    ["what tools do you have", /^\d+ toolkit\(s\)/],
    ["tumhare paas kitne tools hain", /^\d+ toolkit\(s\)/],
    ["what can the pdf studio tool do", /^PDF Studio .*merge/],
    ["files tool kya kar sakta hai", /^Files /],
    ["is the clipboard tool safe", /^Clipboard .*asks/],
    ["what permissions does the files tool have", /^Files /],
    // The list shows ten lines, and what this machine lacks decides which.
    ["which tools need setup", /\d+ things? to look at in \d+ toolkit\(s\):\n.+ needs? /],
    ["why is the pdf tool not working", /PDF Studio needs qpdf/],
    ["test the text toolkit tool", /ready on this PC/],
    ["test the slides studio tool", /not ready yet: Slides Studio needs LibreOffice/],
    ["pdf ke liye kaunsa tool hai", /PDF|pdf/],
    ["how do I add my own tool", /create a tool that/],
    // A file name he mistyped (the merge above) is no failure of the tool.
    ["which tool failed last", /^No tool run failed/],
    ["run the text toolkit tool slug Hello World", /hello-world/],
  ])(
    "%s",
    async (line, reads) => {
      expect((await say(line)).text).toMatch(reads);
    },
    40_000,
  );

  it("a tool he switched off is not used, and she says how to have it back", async () => {
    expect((await say("turn off the weather tool")).text).toMatch(/^Turning off Weather: done/);
    const calls = desk.webCalls.length;
    const got = await say("what is the weather in Pune");
    expect(got.text).toMatch(/switched off\. Say "turn on the Weather tool/);
    expect(got.chips.join()).toMatch(/turn on the Weather tool/);
    expect(desk.webCalls).toHaveLength(calls);
    expect((await say("why is the weather tool off")).text).toMatch(/^Weather is off/);
    expect((await say("turn on the weather tool")).text).toMatch(/^Turning on Weather: done/);
    expect((await say("what is the weather in Pune")).text).toMatch(/needs the internet/);
  }, 60_000);
});

describe("a tool FRIDAY writes for him", () => {
  it("is made, used on the next line, changed, taken back, copied out and deleted", async () => {
    desk.coder = () => draft("Vowels");
    expect((await say("create a tool")).text).toMatch(/^What should the new tool do\?/);
    expect((await say("that counts the vowels in a text")).text).toMatch(
      /^Writing a new tool for "counts the vowels in a text".*NOT installed yet/,
    );
    await approve(/^New tool/);
    await told(/^Vowel Counter is installed\. On: count\.$/);
    expect((await say("count the vowels in good morning")).text).toBe("Vowels: 4");
    expect((await say("umbrella me kitne vowels hain")).text).toBe("Vowels: 3");

    desk.coder = () => draft("Total vowels");
    await say("change my vowel counter tool to say total vowels");
    await approve(/^Update tool/);
    await told(/^Vowel Counter is updated to 1\.0\.1/);
    expect((await say("umbrella me kitne vowels hain")).text).toBe("Total vowels: 3");
    expect((await say("show the versions of my vowel counter tool")).text).toMatch(/1\.0\.0/);
    await say("roll back my vowel counter tool");
    await approve(/^Roll back tool/);
    expect((await say("umbrella me kitne vowels hain")).text).toBe("Vowels: 3");

    // Off and on again by its name: its safe action comes back.
    await say("turn off the vowel counter tool");
    expect((await say("umbrella me kitne vowels hain")).text).not.toMatch(/Vowels: 3/);
    expect((await say("turn on the vowel counter tool")).text).toMatch(/: done/);
    expect((await say("umbrella me kitne vowels hain")).text).toBe("Vowels: 3");

    desk.pick = file("vowels.zip");
    expect((await say("export my vowel counter tool")).text).toMatch(/exported as vowels\.zip/);
    expect(fs.existsSync(file("vowels.zip"))).toBe(true);
    expect((await say("what tools did I add")).text).toMatch(/Vowel Counter/);
    await say("delete the vowel counter tool");
    await approve(/^Remove tool/);
    expect((await say("umbrella me kitne vowels hain")).text).not.toMatch(/Vowels/);
  }, 120_000);
});

describe("a tool he brings himself", () => {
  it("comes as a zip, a folder and an address, is tested, used and updated", async () => {
    desk.pick = file("vowels.zip");
    const zip = await desk.friday.installToolZip();
    expect(zip).toMatchObject({ ok: true, installed: ["tools/custom/vowel-counter"] });

    const folder = file("incoming", "rupee-words");
    fs.mkdirSync(path.join(folder, "lib"), { recursive: true });
    const write = (version: string, unit: string) => {
      const manifest = added("rupee-words", "Rupee Words", version, {
        summary: "Say an amount in lakh and crore",
        phrases: ["say {amount} in lakhs", "{amount} ko lakh me batao"],
        params: one("amount", "number"),
        example: { amount: 250000 },
      });
      fs.writeFileSync(path.join(folder, "tool.json"), JSON.stringify(manifest));
      fs.writeFileSync(path.join(folder, "lib", "unit.cjs"), `module.exports = " ${unit}";`);
      fs.writeFileSync(
        path.join(folder, "index.cjs"),
        'const unit = require("./lib/unit.cjs");\nmodule.exports.run = async (i) => ({ ok: true, answer: Number(i.amount) / 100000 + unit });\n',
      );
    };
    write("1.0.0", "lakh");
    desk.pick = folder;
    expect(await desk.friday.installToolFolder()).toMatchObject({ ok: true, enabled: true });
    expect((await say("say 250000 in lakhs")).text).toBe("2.5 lakh");
    // The new version of the same folder: he is asked, and the new code answers.
    write("1.1.0", "lakh rupees");
    desk.answer = () => 0;
    expect(await desk.friday.installToolFolder()).toMatchObject({ ok: true });
    expect(desk.dialogs.at(-1)!.message).toMatch(/Replace Rupee Words 1\.0\.0 with 1\.1\.0/);
    expect((await say("250000 ko lakh me batao")).text).toBe("2.5 lakh rupees");

    const pack = (version: string, word: string) => ({
      ...added("web-hello", "Web Hello", version, {
        summary: "Greet a name politely",
        phrases: ["greet {name} politely"],
        params: one("name", "string"),
        example: { name: "Ravi" },
      }),
      code: `module.exports.run = async (i) => ({ ok: true, answer: "${word} " + i.name });`,
    });
    let served = pack("1.0.0", "Namaste");
    desk.web = (url) => (url.endsWith("/pack.json") ? served : undefined);
    expect(
      await desk.friday.installCapabilityFromUrl("https://tools.example.com/pack.json", "tools"),
    ).toMatchObject({ ok: true });
    expect((await say("greet Ravi politely")).text).toBe("Namaste Ravi");
    expect((await say("is there an update for the web hello tool")).text).toMatch(/up to date/);
    served = pack("1.1.0", "Pranam");
    expect((await say("is there an update for the web hello tool")).text).toMatch(
      /1\.0\.0 → 1\.1\.0/,
    );
    await say("update the web hello tool");
    await approve(/^Update tool - Web Hello/);
    expect((await say("greet Ravi politely")).text).toBe("Pranam Ravi");
  }, 120_000);
});

describe("Stop everything, and the next morning", () => {
  it("ends what runs, refuses changes and lets a waiting yes change nothing", async () => {
    await say("set a timer for 10 minutes");
    // He presses Stop everything while main's question is still open, then says yes to it.
    const slow = brain.send("create a folder named too-late", { promptOrigin: "typed" });
    let allow: (button: number) => void = () => undefined;
    desk.answer = () => new Promise<number>((resolve) => (allow = resolve));
    expect(slow.accepted).toBe(true);
    const asked = desk.dialogs.length;
    await vi.waitFor(() => expect(desk.dialogs.length).toBeGreaterThan(asked), WAIT);
    autonomy.stopEverything();
    allow(0);
    await vi.waitFor(() => expect(brain.state.activeRunId).toBeNull(), WAIT);
    expect(fs.existsSync(file("too-late"))).toBe(false);

    expect((await say("kitne timer chal rahe hain")).text).toMatch(/No timers running/);
    const got = await say("create a folder named after-stop");
    expect(got.asked).toEqual([]);
    expect(got.text).toMatch(/^Stop everything is on, so I did not run/);
    expect(fs.existsSync(file("after-stop"))).toBe(false);
    expect((await say("create a tool that reverses a text")).text).toMatch(
      /^Stop everything is on/,
    );
    autonomy.resume();
    // The main process trusts the stored state above a resume that is older than two seconds, and a busy PC writes late.
    await vi.waitFor(() => {
      const names = fs.readdirSync(workspace, { recursive: true }).map(String);
      const stored = names.find((name) => /friday\.autonomy\.v1[^/\\]*\.json$/.test(name));
      expect(fs.readFileSync(file(stored ?? "missing"), "utf8")).toMatch(/"halted":\s*false/);
    }, WAIT);
    expect((await say("create a folder named after-resume")).text).toMatch(/^Done: path/);
    expect(fs.existsSync(file("after-resume"))).toBe(true);
  }, 60_000);

  it("remembers the tools, their switches, pins, tasks and reminders in a new process", async () => {
    await say("pin the rupee words tool");
    await say("turn off the web hello tool");
    // The state files are written a moment after the change.
    await vi.waitFor(() => {
      const saved = fs.readdirSync(workspace, { recursive: true }).map(String).join("\n");
      expect(saved).toMatch(/friday\.personal-desk\.v1/);
    }, WAIT);
    await new Promise((resolve) => setTimeout(resolve, 600));
    brain.stop("all");
    await desk.close();
    await start();
    const mine = (await say("what tools did I add")).text;
    for (const name of [/Rupee Words/, /Vowel Counter/, /Web Hello/]) expect(mine).toMatch(name);
    expect((await say("say 250000 in lakhs")).text).toBe("2.5 lakh rupees");
    expect((await say("is the web hello tool on")).text).toMatch(/^Web Hello is off/);
    expect((await say("greet Ravi politely")).text).not.toMatch(/Ravi$/);
    expect((await say("which tools did I pin")).text).toMatch(/Rupee Words/);
    expect((await say("what are my tasks")).text).toMatch(/buy bread/);
    expect((await say("mere reminders dikhao")).text).toMatch(/take medicine/);
    expect((await say("aaj kaun se tools use kiye")).text).toMatch(/Rupee Words/);
    expect((await say("Ravi ka number kya hai")).owner).toMatch(/9876543210/);
  }, 90_000);
});
