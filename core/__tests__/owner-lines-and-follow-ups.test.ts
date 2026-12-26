// @vitest-environment jsdom
/**
 * The owner's own way of asking: spelling slips, the verb first or last, a kind named after the item, and the lines that
 * point back ("usko band karo", "dusra wala"). First the readers alone, then a talk with the real chat brain and no model.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  asksOfAll,
  OPENS_PAGE,
  saysNotTo,
  WHERE_ACTIVITY,
} from "../../src/lib/friday/brain/capability-words";
import { isConsequential } from "../../src/lib/friday/brain/action-risk";
import { parseAutomationCommand } from "../../src/lib/friday/brain/automation-commands";
import { convert, dayAhead } from "../../src/lib/friday/brain/baseline-responder";
import { ownerLine, verbLast } from "../../src/lib/friday/brain/owner-line";
import { parsePackCommand } from "../../src/lib/friday/brain/pack-commands";
import { pageOrder } from "../../src/lib/friday/brain/page-order";
import { parseProjectCommand } from "../../src/lib/friday/brain/project-commands";
import { parsePromptCommand } from "../../src/lib/friday/brain/prompt-commands";
import { parseRuleCommand } from "../../src/lib/friday/brain/rule-commands";
import { readSettingsIntent } from "../../src/lib/friday/brain/settings-intents";
import { meant, resetTalk, talkAbout, talkGoesOn } from "../../src/lib/friday/brain/talk-focus";
import { keepsTask, parseTaskCommand } from "../../src/lib/friday/brain/task-commands";
import { parseCapabilityCommand } from "../../src/lib/friday/brain/tool-commands";
import { resultLine } from "../../src/lib/friday/brain/tool-proposals";
import { openChat } from "./helpers/owner-chat";

const kind = (line: string) => {
  const found = parseCapabilityCommand(line);
  return found ? `${found.tree} ${found.command.kind}` : null;
};

describe("the line as every grammar reads it", () => {
  it.each([
    ["unit converter band kr do", "unit converter band kar do"],
    ["meri skils dikhao", "meri skills dikhao"],
    ["konse tool band pade hai", "kaunse tool band hai"],
    ["turn of the invoice skill", "turn off the invoice skill"],
    ["kaun se agent chalu h", "kaun se agent chalu hai"],
  ])("%s", (said, read) => {
    expect(ownerLine(said)).toBe(read);
    expect(ownerLine(read)).toBe(read);
  });

  it.each([
    "the turn of the century",
    'save the note "kr do ye kaam"',
    "new prompt: vo skil bta do",
    "https://example.com/konsa/kr",
    "rename konsa.txt",
    "speed in km/h",
  ])("leaves names, quotes and ordinary words alone: %s", (said) =>
    expect(ownerLine(said)).toBe(said),
  );

  it("puts the verb behind the name", () => {
    expect(verbLast("band kar do business pack")).toBe("business pack band kar do");
    expect(verbLast("project delete karo Ram Nagar ghar")).toBe(
      "Ram Nagar ghar project delete karo",
    );
    expect(verbLast("rule hata do hindi wala")).toBe("hindi rule hata do");
    for (const line of [
      "project band karo",
      "tool ko test karo jo csv padhta hai",
      "open the weather tool",
      "chrome band karo",
    ])
      expect(verbLast(line), line).toBeNull();
  });
});

describe("what a line points at", () => {
  beforeEach(() => resetTalk());
  const line = (text: string) => {
    const found = meant(text);
    return found && ("line" in found ? found.line : `? ${found.ask}`);
  };

  it("puts the one name in place of the pointing word", () => {
    talkAbout([{ one: "agent", name: "Downloads cleanup" }]);
    expect(line("usko chalu karo")).toBe("Downloads cleanup agent chalu karo");
    expect(line("turn it off")).toBe("turn off the Downloads cleanup agent");
    expect(line("kya wo agent mere files delete karega")).toBe(
      "kya Downloads cleanup agent mere files delete karega",
    );
    expect(line("will that agent delete my files")).toBe(
      "will the Downloads cleanup agent delete my files",
    );
    talkAbout([{ one: "task", name: "pay rent", say: "pay rent" }]);
    expect(line("usko 20 minute kar do")).toBe("pay rent 20 minute kar do");
    talkAbout([{ one: "agent", name: "Downloads cleanup" }]);
    expect(line("actually 8 baje kar do")).toBe("Downloads cleanup agent ko roz 8 baje chalao");
  });

  it("picks by the order they were named in, and asks when it could be several", () => {
    talkAbout([
      { one: "pack", name: "Study" },
      { one: "pack", name: "Travel" },
    ]);
    expect(line("dusra wala chalu karo")).toBe("Travel pack chalu karo");
    expect(line("tell me about the second one")).toBe("tell me about Travel pack");
    expect(line("usko band karo")).toMatch(/^\? Which one do you mean: Study, Travel/);
  });

  it("guesses nothing when nothing was named, and forgets after a while", () => {
    expect(line("usko band karo")).toBeNull();
    expect(line("wo automation band karo")).toMatch(/^\? Which automation/);
    // The to-do list knows itself which one was added last.
    expect(line("cancel that reminder")).toBeNull();
    talkAbout([{ one: "tool", name: "Weather" }]);
    for (let turn = 0; turn < 3; turn++) talkGoesOn();
    expect(line("usko band karo")).toBeNull();
  });

  it("leaves talk that only holds such a word", () => {
    talkAbout([{ one: "tool", name: "Weather" }]);
    for (const text of [
      "is it raining in Udaipur",
      "it is late",
      "ye bahut mushkil hai",
      "this movie was good",
      "open this folder D:\\Work",
      "why is it so hot today",
    ])
      expect(line(text), text).toBeNull();
  });
});

describe("the grammars", () => {
  it.each([
    ["टूल्स की लिस्ट दिखाओ", "tools list"],
    ["sabse zyada use hone wala tool", "tools history"],
    ["kaunsa plugin mail ke liye hai", "plugins can-do"],
    ["exam ke liye kaunsi skill achi rahegi", "skills can-do"],
    ["downloads saaf karne wala agent", "agents can-do"],
    ["कौन सा मॉड्यूल बैटरी देखता है", "modules can-do"],
    ["kya koi plugin toota hua hai", "plugins list"],
    ["plugin update hai kya", "plugins update-all"],
    ["which agent should I use for bills", "agents can-do"],
    ["what tool should I use to cut wood", null],
    ["last workflow run ka result kya tha", "workflows history"],
    ["workflow rokna hai", "workflows stop"],
    ["workflow jo invoice folder check kare bana do", "workflows create"],
    // Of the world, not of FRIDAY.
    ["agent ka commission kitna hota hai property me", null],
    ["insurance agent se kaise bache", null],
    ["skill development ke liye kya karu", null],
    ["module 3 of my course is hard", null],
    ["workflow of a construction site explain karo", null],
    ["run karne se vajan kam hota hai kya", null],
  ])("%s", (line, want) => expect(kind(line)).toBe(want));

  it("reads what is asked of all kinds at once, and nothing near it", () => {
    for (const line of [
      "what can you do",
      "kya kya kar sakti ho tum",
      "tum mere liye kya kar sakti ho",
      "kitni capabilities hai total",
      "kuch bhi band hai kya",
      "what broke today",
      "aaj kya kya chala",
    ])
      expect(asksOfAll(line), line).toBe(true);
    for (const line of ["what broke the window", "kuch bhi bana do", "what can you do about it"])
      expect(asksOfAll(line), line).toBe(false);
    expect(WHERE_ACTIVITY.test("where do I see what friday did")).toBe(true);
  });

  it("knows an order not to start something", () => {
    for (const line of [
      "money keeper ko mat chalao roz",
      "don't run the backup agent",
      "इसे मत चलाओ",
    ])
      expect(saysNotTo(line), line).toBe(true);
    for (const line of ["money keeper chalao", "do not forget the milk", "material list banao"])
      expect(saysNotTo(line), line).toBe(false);
  });

  it("packs, prompts, projects and rules", () => {
    expect(parsePackCommand("kaunsa pack dukan ke liye sahi rahega")).toEqual({
      kind: "suggest",
      about: "dukan",
    });
    expect(parsePromptCommand("new prompt: likho ek offer {shop} ke liye")).toEqual({
      kind: "save",
      name: "",
      text: "likho ek offer {shop} ke liye",
    });
    expect(parsePromptCommand("reply prompt khol do")).toMatchObject({ kind: "describe" });
    const projects = [{ id: "p1", name: "Ram Nagar ghar" }];
    expect(parseProjectCommand("naya project Ram Nagar ghar", [])).toEqual({
      op: "create",
      name: "Ram Nagar ghar",
    });
    expect(parseProjectCommand("naya project kaise banaye", [])).toBeNull();
    expect(parseProjectCommand("project banao Dukaan renovation", [])).toEqual({
      op: "create",
      name: "Dukaan renovation",
    });
    expect(parseProjectCommand("project ka naam badlo Dukaan Naya", projects)).toEqual({
      op: "rename-active",
      name: "Dukaan Naya",
    });
    expect(parseProjectCommand("sab project dikhao", projects)).toEqual({ op: "list" });
    expect(
      parseProjectCommand("Ram Nagar ghar ka naam badal ke Ram Nagar Villa karo", projects),
    ).toEqual({ op: "rename", id: "p1", name: "Ram Nagar Villa" });
    expect(
      parseProjectCommand(
        "Ram Nagar ghar project me note add karo: plumber ko 5000 diya",
        projects,
      ),
    ).toEqual({ op: "note", id: "p1", text: "plumber ko 5000 diya" });
    // "The first rule" is his first, never a built-in one.
    expect(parseRuleCommand("pehla rule band karo")).toEqual({
      kind: "disable",
      target: { number: 1, own: true },
    });
    expect(parseRuleCommand("mere rules")).toEqual({ kind: "list", filter: "mine" });
    expect(parseRuleCommand("kaunse rule abhi lag rahe hai")).toEqual({
      kind: "list",
      filter: "on",
    });
    expect(parseRuleCommand("cricket ke rules batao")).toBeNull();
  });

  it("his to-do list", () => {
    const titles = ["atta", "chawal", "bijli bill", "delete old photos"];
    const read = (line: string) => parseTaskCommand(line, titles);
    expect(read("do cheezein likh lo atta aur chawal")).toMatchObject({
      kind: "add",
      items: ["atta", "chawal"],
    });
    expect(read("sabzi lana hai yaad rakhna")).toMatchObject({
      kind: "add",
      items: ["sabzi lana"],
    });
    expect(keepsTask("mera wifi password yaad rakhna")).toBe(false);
    expect(read("doodh wale ko 1200 dena hai parso")).toMatchObject({ kind: "offer", told: true });
    expect(read("रविवार को मम्मी को डॉक्टर के पास ले जाना है")).toMatchObject({ kind: "offer" });
    expect(read("mujhe photos ko pdf banana hai")).toBeNull();
    expect(read("kal kya karna hai")).toBeNull();
    expect(read("bijli wala reminder hata do")).toEqual({ kind: "remove", title: "bijli bill" });
    expect(read("cancel that reminder")).toEqual({ kind: "remove", title: "" });
    // Without a word of the list only the whole title counts.
    expect(read("delete old photos")).toBeNull();
    expect(read("exam 15 january ko hai yaad dilana ek din pehle")).toEqual({
      kind: "before",
      text: "exam 15 january",
      days: 1,
    });
    expect(read("sab reminder hata do")).toEqual({ kind: "remove-reminders" });
    expect(read("doodh aur bread list me daal do")).toMatchObject({ kind: "add", list: "" });
    expect(read("ye gaana playlist me daal do")).toBeNull();
    expect(read("har ghante pani pine ko bolo")).toMatchObject({ kind: "remind" });
    expect(read("meri list me kya hai")).toEqual({ kind: "left", range: "all" });
  });

  it("automations and work setups", () => {
    const read = (line: string) => parseAutomationCommand(line, Date.UTC(2026, 0, 5, 6));
    expect(read("kaunsi automation chal rahi hai")).toMatchObject({ kind: "list" });
    expect(read("kal kaun sa workflow chalega")).toEqual({ kind: "week", day: "tomorrow" });
    expect(read("when does the next one run")).toEqual({ kind: "next" });
    expect(read("startup pe friday apne aap khulti hai kya")).toBeNull();
    expect(read("subah ka setup chalao")).toEqual({ kind: "setup-open", name: "subah" });
    expect(read("mera office setup banao: chrome aur excel khole")).toEqual({
      kind: "setup-make",
      name: "office",
      open: ["chrome", "excel"],
    });
    expect(read("setup list")).toEqual({ kind: "setups" });
    expect(read("setup friday on new pc kaise karu")).toBeNull();
    expect(read("windows setup chalao")).toBeNull();
  });

  it("a page or a tab by its name", () => {
    for (const [line, route] of [
      ["module page", "/modules"],
      ["brain wala page", "/brain"],
      ["packs ka tab kholo", "/plugins?section=packs"],
      ["voice settings kholo", "/settings?section=voice"],
      ["model page kholo", "/models"],
    ] as const) {
      expect(OPENS_PAGE.test(line), line).toBe(true);
      expect(pageOrder(line)?.route, line).toBe(route);
    }
    for (const line of ["facebook page", "open model", "next page", "chrome kholo"])
      expect(pageOrder(line), line).toBeNull();
  });
});

describe("small answers without a model", () => {
  it("adds two parts of one amount", () => {
    expect(convert("5 feet 7 inch in cm")).toBe("5 ft 7 in is 170.18 cm.");
    expect(convert("2 hours 30 min to min")).toBe("2 h 30 min is 150 min.");
    expect(convert("7 inch in cm")).toBe("7 in is 17.78 cm.");
  });
  it("counts days ahead and back", () => {
    const now = new Date(2026, 0, 5, 12).getTime();
    expect(dayAhead("teen din baad kaunsa din hai", now)).toMatch(/^Thursday,? 8 January 2026\.$/);
    expect(dayAhead("2 hafte baad kya date hogi", now)).toMatch(/^Monday,? 19 January 2026\.$/);
    expect(dayAhead("what day was it 3 days ago", now)).toMatch(/^Friday,? 2 January 2026\.$/);
    expect(dayAhead("do din baad exam hai", now)).toBeNull();
  });
  it("says sizes and shares for reading", () => {
    expect(resultLine({ path: "C:\\", totalBytes: 270553174016, usedPct: 85 })).toBe(
      "Done: path C:\\, total 252 GB, used 85%.",
    );
  });
  it("text to write and a question about an update change nothing on the PC", () => {
    expect(isConsequential("write a leave application for 2 days fever")).toBe(false);
    expect(isConsequential("update aaya hai kya")).toBe(false);
    expect(isConsequential("write file notes.txt")).toBe(true);
    expect(isConsequential("update chrome")).toBe(true);
  });
  it("reads language, wake word, microphone and autonomy", () => {
    const said = (line: string) => {
      const found = readSettingsIntent(line);
      return found ? `${found.kind}: ${found.message}` : "";
    };
    expect(said("hindi me baat karo")).toMatch(/^staged: .*reply in hindi/);
    expect(said("wake word kya hai")).toMatch(/^ask: My wake word is "/);
    expect(said("wake word badal do to jarvis")).toMatch(/^staged: .*"jarvis"/);
    expect(said("mic band karo")).toMatch(/^ask: .*only in Auto mode/);
    // The dial is his: a sentence changes nothing.
    expect(said("full autonomy on karo")).toMatch(/^ask: Autonomy is set to Balanced/);
    expect(said("cancel")).toBeDefined();
  });
});

describe("a talk with FRIDAY and no model", () => {
  let chat: Awaited<ReturnType<typeof openChat>>;
  beforeAll(async () => {
    chat = await openChat("owner-lines-");
  }, 120_000);
  afterAll(() => chat.close());
  const say = (line: string) => chat.say(line);

  it("follows what was just talked about", async () => {
    expect(await say("turn of the invoice skill")).toMatch(/Turning off GST and invoice.*done/);
    expect(await say("usko wapas on karo")).toMatch(/Turning on GST and invoice.*done/);
    expect(await say("downloads saaf karne wala agent")).toContain("Downloads cleanup");
    expect(await say("kya vo agent mere files delete karega")).toMatch(/^Downloads cleanup:/);
    expect(await say("konsa pack dukan ke liye sahi rahega")).toContain("Business and GST");
    expect(await say("isme kya kya hai")).toMatch(/^Business and GST:[\s\S]*Inside:/);
    expect(await say("naya project Ram Nagar ghar")).toContain("Made the project Ram Nagar ghar");
    expect(await say("note add karo isme: plumber ko 5000 advance diya")).toContain(
      "Noted in Ram Nagar ghar",
    );
  }, 180_000);

  it("keeps a plan as he changes it, and drops it when he says no", async () => {
    expect(await say("money keeper roz raat 9 baje chalao")).toContain("Every day at 21:00");
    expect(await say("actually 8 baje kar do")).toMatch(/Every day at (?:08|20):00/);
    expect(await say("money keeper ko mat chalao roz")).toBe("All right, nothing was changed.");
  }, 120_000);

  it("his first rule is his own, never a built-in one", async () => {
    expect(await say("rule bana do: mujhe hamesha hindi me jawab do")).toContain("is on");
    expect(await say("mere rules")).toContain("mujhe hamesha hindi me jawab do");
    expect(await say("pehla rule band karo")).toMatch(/Switched off: .*mujhe hamesha hindi/);
    expect(await say("wo wapas on karo")).toMatch(/Switched on: .*mujhe hamesha hindi/);
  }, 120_000);

  it("counts what came with her as hers, and names the part made for a subject", async () => {
    expect(await say("modules list")).toMatch(/ship with FRIDAY, 0 were added/);
    expect(await say("which agent works for exam prep")).toContain("Exam war plan");
  }, 120_000);

  it("a question about what is off starts nothing, and a short word of assent claims nothing", async () => {
    expect(await say("kuch bhi band pada hai kya")).toMatch(/^Switched off now:/);
    expect(await say("kitni capabilities hai total")).toMatch(/\d+ parts: \d+ skills/);
    // What it was is not a new sum: no value is asked for.
    expect(await say("bijli bill kitna tha")).not.toMatch(/What is (?:it|the)\b/);
    expect(await say("hmm")).not.toMatch(/AI model|done|on it/i);
  }, 120_000);

  it("an order to switch off, stop or remove runs nothing, by any name of the part", async () => {
    const { toolRuns } = await import("../../src/lib/friday/brain/tool-forge");
    const runs = async () =>
      (await toolRuns("", 500))
        .map((run) => `${run.id}#${run.action}`)
        // What a plugin notes by itself on a turn is no run anybody ordered.
        .filter((run) => !/^plugins\/.*#on-/.test(run));
    const before = await runs();
    for (const [line, name] of [
      ["turn off workflows/saved/meal-week-plan", "Weekly meal plan"],
      ["disable monthly-bills", "Monthly bills"],
      ["Morning briefing band karo", "Morning briefing"],
      ["workflows/core/tender-check बंद करो", "Tender check"],
      ["turn off skills/core/math-tools", "Math tools"],
      ["agents/core/money-keeper ko off kar do", "Money Keeper"],
      ["turn off Text Toolkit", "Text Toolkit"],
    ] as const) {
      const said = await say(line);
      expect(said, line).toMatch(new RegExp(`${name} is already off|Turning off ${name}.*done`));
      expect((await chat.find(name))?.enabled, line).toBe(false);
    }
    expect(await say("stop workflows/core/focus-block")).toContain("is not running");
    expect(await say("turn off weather")).toContain('Do you mean my Weather tool? Say "turn off');
    expect(await runs()).toEqual(before);
  }, 180_000);

  it("knows her folder: whose a thing is, where it goes, tidies it after a yes and takes it back", async () => {
    const file = chat.file;
    const { mkdirSync, writeFileSync, existsSync, readFileSync } = await import("node:fs");
    const mine = JSON.stringify({ id: "mera-kaam", name: "Mera kaam", version: 1 });
    mkdirSync(file("skills", "core", "mera-kaam"), { recursive: true });
    writeFileSync(file("skills", "core", "mera-kaam", "skill.json"), mine);
    mkdirSync(file("mere-papers"), { recursive: true });
    writeFileSync(file("mere-papers", "a.txt"), "mine");
    expect(await say("skills/core/mera-kaam kiska hai")).toMatch(
      /tumhari hai[\s\S]*sahi jagah skills\/custom/,
    );
    expect(await say("whose is the state folder")).toMatch(
      /^state is yours\. Your data: your chats/,
    );
    expect(await say("whose is Focus block workflow")).toMatch(/^Focus block is mine/);
    expect(await say("meri chats kahan hai")).toMatch(/state \(your chats/);
    expect(await say("where do I put a skill")).toMatch(/skills.custom; that folder is yours/);
    expect(await say("which skills did I add myself?")).not.toContain("Focus block");
    expect(await say("is anything missing or misplaced in your folder")).toMatch(
      /Yours, but between my own files \(1\)[\s\S]*Not mine, so yours[\s\S]*mere-papers/,
    );
    expect(await say("update ke baad kya badla")).toMatch(/Ye version 1\.3\.5\.7 hai/);
    expect(await say("apna folder saaf karo")).toMatch(/Main ye 1 hataungi[\s\S]*haan ka intezar/);
    expect(existsSync(file("skills", "core", "mera-kaam"))).toBe(true);
    await chat.settle(/^Tidy the FRIDAY folder: 1 thing$/);
    expect(readFileSync(file("skills", "custom", "mera-kaam", "skill.json"), "utf8")).toBe(mine);
    expect(await say("safai wapas karo")).toContain("skills/core/mera-kaam");
    expect(readFileSync(file("skills", "core", "mera-kaam", "skill.json"), "utf8")).toBe(mine);
    expect(existsSync(file("skills", "custom", "mera-kaam"))).toBe(false);
    expect(await say("repair your files")).toContain("I run from the source folder here");
  }, 180_000);
});
