// @vitest-environment jsdom
/**
 * Every order the owner has for a skill, a plugin, an agent, a workflow and a module, in English, Hinglish and Hindi, end
 * to end: list, what can, on, off, run, test, create, change, versions, back to an old version, why failed, history,
 * remove and undo. The same walk for each kind, so none of them knows fewer words than another. The real bridge, main's
 * real handlers and gate, the shipped folders and the whole chat brain run (helpers/owner-chat.ts).
 */
import fs from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AGENT, MODULE, PLUGIN, SKILL, WORKFLOW } from "./helpers/capability-drafts";
import { openChat, type OwnerChat } from "./helpers/owner-chat";

type Kind = {
  kind: string;
  hindi: string;
  mine: string;
  /** Its order in one of the three ways of speaking. */
  create: string;
  draft: () => string;
  next: () => string;
  /** The words after "run", and what the answer holds; a plugin that listens is not run by hand. */
  words: string;
  gives: RegExp;
  needs?: string;
};
const KINDS: Kind[] = [
  {
    kind: "skill",
    hindi: "स्किल",
    mine: "Acre to gunta",
    create: "ek nayi skill banao jo acre ko gunta me badle",
    draft: () => SKILL(40),
    next: () => SKILL(41),
    words: "3 acre",
    gives: /120/,
    needs: "acre",
  },
  {
    kind: "agent",
    hindi: "एजेंट",
    mine: "Notes finder",
    create: "create an agent that finds the notes of a folder",
    draft: () => AGENT,
    next: () => AGENT.replace("Lists the files of a folder", "Lists all files of a folder"),
    words: "",
    gives: /Files · list/,
  },
  {
    kind: "workflow",
    hindi: "वर्कफ़्लो",
    mine: "Folder look",
    create: "ek workflow banao jo data folder ki list de",
    draft: () => WORKFLOW,
    next: () => WORKFLOW.replace("Lists the data folder", "Lists the whole data folder"),
    words: "",
    gives: /sales\.csv|1 step done/,
  },
  {
    kind: "module",
    hindi: "मॉड्यूल",
    mine: "Letter count",
    create: "एक मॉड्यूल बनाओ जो अक्षर गिने",
    draft: () => MODULE,
    next: () => MODULE.replace("Counts letters.", "Counts all letters."),
    words: "text: hello",
    gives: /letters:? 5/,
  },
  {
    kind: "plugin",
    hindi: "प्लगइन",
    mine: "Turn note",
    create: "create a plugin that notes each turn",
    draft: () => PLUGIN,
    next: () => PLUGIN.replace("Writes a note for each turn", "Writes one note for each turn"),
    words: "",
    gives: /works by itself on on-turn-complete/,
  },
];

let chat: OwnerChat;
beforeAll(async () => {
  chat = await openChat("friday-owner-orders-");
}, 90_000);
afterAll(() => chat?.close());

describe.each(KINDS)("$kind", ({ kind, hindi, mine, create, draft, next, words, gives, needs }) => {
  const on = async (name: string) => (await chat.find(name))?.enabled;
  /** Each line in turn, and what it must read. */
  const each = async (lines: string[], reads: RegExp) => {
    for (const line of lines) expect(await chat.say(line), line).toMatch(reads);
  };

  it("is written on his order and installed after his yes", async () => {
    chat.desk.coder = draft;
    expect(await chat.say(create)).toMatch(/NOT installed yet/);
    await chat.settle(new RegExp(`^New ${kind}`));
    await chat.told(new RegExp(`${mine} is installed`));
    expect((await chat.find(mine))?.origin).toBe("workspace");
  }, 120_000);

  it("is listed, and says what it does", async () => {
    await each(
      [`list my ${kind}s`, `mere ${kind}s dikhao`, `मेरे ${hindi} दिखाओ`],
      new RegExp(`^\\d+ ${kind}s: \\d+ on`),
    );
    await each(
      [
        `what can the ${mine} ${kind} do`,
        `${mine} ${kind} kya karta hai`,
        `${mine} ${hindi} क्या करता है`,
      ],
      new RegExp(`^${mine}: `),
    );
    await each(
      [`which ${kind}s are off`, `kaun se ${kind} band hain`, `कौन से ${hindi} बंद हैं`],
      / off/,
    );
  }, 120_000);

  it("is switched off and on, and an undo right after takes it back", async () => {
    await chat.say(`turn on the ${mine} ${kind}`);
    for (const [off, back] of [
      [`turn off the ${mine} ${kind}`, `turn on the ${mine} ${kind}`],
      [`${mine} ${kind} band karo`, `${mine} ${kind} chalu karo`],
      [`${mine} ${hindi} बंद करो`, `${mine} ${hindi} चालू करो`],
    ] as const) {
      expect(await chat.say(off), off).toMatch(/Turning off .*: done/);
      expect(await on(mine), off).toBe(false);
      expect(await chat.say(back), back).toMatch(/Turning on .*: done/);
      expect(await on(mine), back).toBe(true);
    }
    expect(await chat.say(`turn on the ${mine} ${kind}`)).toBe(
      `${mine} is already on. Nothing changed.`,
    );
    // His own name for it is enough; the word "skill" or "agent" is not needed.
    expect(await chat.say(`disable ${mine}`)).toMatch(/Turning off .*: done/);
    expect(await on(mine)).toBe(false);
    expect(await chat.say(`${mine} ko chalu karo`)).toMatch(/Turning on .*: done/);
    expect(await on(mine)).toBe(true);
    expect(await chat.say(`${mine} kya karta hai`)).toMatch(new RegExp(`^${mine}: `));
    expect(await chat.say(`pin the ${mine} ${kind}`)).toMatch(/is pinned at the top of the /);
    for (const undo of ["undo", "wapas karo", "वापस करो"]) {
      await chat.say(`turn off the ${mine} ${kind}`);
      expect(await on(mine)).toBe(false);
      expect(await chat.say(undo), undo).toMatch(new RegExp(`Turning on ${mine} again: done`));
      expect(await on(mine), undo).toBe(true);
    }
  }, 120_000);

  it("runs, is tested and looked at, and shows how its runs ended", async () => {
    await each(
      [
        `run the ${mine} ${kind} ${words}`,
        `${mine} ${kind} chalao ${words}`,
        `${mine} ${hindi} चलाओ ${words}`,
      ],
      gives,
    );
    await each(
      [`test the ${mine} ${kind}`, `${mine} ${kind} test karo`, `${mine} ${hindi} टेस्ट करो`],
      /passed its sandbox test/,
    );
    await each(
      [`check the ${mine} ${kind}`, `${mine} ${kind} ko check karo`, `${mine} ${hindi} की जांच करो`],
      new RegExp(`^${mine} is on`),
    );
    if (needs) {
      expect(await chat.say(`run the ${mine} ${kind}`)).toMatch(new RegExp(needs));
      expect(await chat.say(`why did the ${mine} ${kind} fail`)).toMatch(/needed more to go on/);
      await chat.say(`run the ${mine} ${kind} ${words}`);
    }
    await each(
      [
        `why did the ${mine} ${kind} fail`,
        `${mine} ${kind} kyun fail hua`,
        `${mine} ${hindi} क्यों फेल हुआ`,
      ],
      /Its last run .*worked/,
    );
    await each(
      [
        `show the history of the ${mine} ${kind}`,
        `${mine} ${kind} ki history dikhao`,
        `${mine} ${hindi} का इतिहास दिखाओ`,
      ],
      new RegExp(`The last \\d+ run\\(s\\) of ${mine}`),
    );
  }, 180_000);

  it("is changed in three ways of speaking, keeps its versions and goes back", async () => {
    await each(
      [`show the versions of the ${mine} ${kind}`, `${mine} ${hindi} के वर्शन दिखाओ`],
      /No earlier version/,
    );
    chat.desk.coder = next;
    const changes = [
      `change the ${mine} ${kind} to be clearer`,
      `${mine} ${kind} me badlav karo taaki aur saaf ho`,
      `${mine} ${hindi} को बदलो ताकि और साफ हो`,
    ];
    for (const [at, line] of changes.entries()) {
      expect(await chat.say(line), line).toMatch(/Writing a new version/);
      await chat.settle(new RegExp(`^Update ${kind}`));
      await chat.told(new RegExp(`is updated to 1\\.0\\.${at + 1}`));
    }
    await each(
      [
        `show the versions of the ${mine} ${kind}`,
        `${mine} ${kind} ke versions dikhao`,
        `${mine} ${hindi} के वर्शन दिखाओ`,
      ],
      /Kept versions of [\s\S]*version 1\.0\.0/,
    );
    for (const line of [
      `roll back the ${mine} ${kind}`,
      `${mine} ${kind} ko purane version par le jao`,
      `${mine} ${hindi} को पुराने वर्शन पर ले जाओ`,
    ]) {
      const before = (await chat.find(mine))!.version;
      expect(await chat.say(line), line).toMatch(/Rolling back/);
      await chat.settle(new RegExp(`^Roll back ${kind}`));
      expect((await chat.find(mine))!.version, line).not.toBe(before);
    }
    const old = (await chat.find(mine))!.version;
    expect(await chat.say("undo that")).toMatch(/is at version 1\.0\.\d again/);
    expect((await chat.find(mine))!.version).not.toBe(old);
  }, 300_000);

  it("is taken away after his yes, and comes back as it was; a shipped one stays", async () => {
    // One that ships, whatever it is called today: a plain name.
    const shipped = (await chat.items()).find(
      (row) =>
        row.id.startsWith(`${kind}s/`) &&
        row.origin === "app" &&
        /^[A-Za-z][A-Za-z -]{4,}$/.test(row.name),
    )!.name;
    await each(
      [`remove the ${shipped} ${kind}`, `${shipped} ${kind} hatao`, `${shipped} ${hindi} हटाओ`],
      /ships with FRIDAY, so it cannot be removed/,
    );
    for (const [away, back] of [
      [`remove the ${mine} ${kind}`, "undo"],
      [`${mine} ${kind} hatao`, `bring the ${mine} ${kind} back`],
      [`${mine} ${hindi} हटाओ`, "वापस लाओ"],
    ] as const) {
      expect(await chat.say(away), away).toMatch(/Removing/);
      expect(await chat.find(mine), "nothing before his yes").toBeTruthy();
      await chat.settle(new RegExp(`^Remove ${kind}`));
      expect(await chat.find(mine), away).toBeUndefined();
      expect(await chat.say(back), back).toBe(`${mine} is back, as it was.`);
      expect(await on(mine), back).toBe(true);
    }
    await chat.say(`remove the ${mine} ${kind}`);
    await chat.settle(new RegExp(`^Remove ${kind}`));
    expect(await chat.say(`delete the ${mine} ${kind}`)).toMatch(/is removed already/);
  }, 180_000);
});

describe("a switch of a whole kind", () => {
  it("is taken back by the undo after it, and by no older one", async () => {
    const on = async () =>
      (await chat.items()).filter((i) => i.id.startsWith("plugins/") && i.enabled).map((i) => i.id);
    const before = await on();
    expect(before.length).toBeGreaterThan(1);
    await chat.say("turn off all plugins");
    expect(await on()).toEqual([]);
    expect(await chat.say("undo")).toMatch(/Turning on what was on again: done/);
    expect(await on()).toEqual(before);
    await chat.say("turn off all plugins");
    await chat.say("sare plugins band kar do");
    expect(await chat.say("undo that")).toMatch(/^There is nothing to take back/);
    expect(await on()).toEqual([]);
  }, 60_000);
});

describe("an undo with nothing to take back", () => {
  it("changes nothing, and neither does one some lines later", async () => {
    await chat.say("turn off the Everyday Helper agent");
    await chat.say("list my agents");
    await chat.say("undo");
    expect((await chat.find("Everyday Helper"))?.enabled).toBe(false);
    expect(fs.existsSync(chat.file("agents", "system", "everyday-helper"))).toBe(false);
  }, 60_000);
});
