// @vitest-environment jsdom
/**
 * An agent in the owner's chat, end to end: his ordinary words find it, it looks and lists, nothing is changed until he
 * says yes (in words on the next line, or with the button that stays under the reply), a no ends it, a question about the
 * folder is answered on the next line, and a run that outlives its turn tells its end by itself.
 */
import fs from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openChat, type OwnerChat } from "./helpers/owner-chat";

const block = (value: unknown) => `\`\`\`json\n${JSON.stringify(value)}\n\`\`\``;
const agent = (name: string, over: Record<string, unknown>) =>
  block({
    schema: 2,
    name,
    summary: `${name} for a folder`,
    description: `${name} works in the data folder.`,
    role: "Keeps a folder in order",
    goal: "The list is written down",
    skills: [],
    permissions: [],
    check: "rules",
    ...over,
  });
const KEEPER = agent("List keeper", {
  tools: ["tools/filesystem/files#list", "tools/filesystem/files#write"],
  plan: [
    { id: "look", use: "tools/filesystem/files#list", args: { path: "data" } },
    {
      id: "note",
      use: "tools/filesystem/files#write",
      args: { path: "data/list.txt", content: "sales.csv" },
      after: ["look"],
    },
  ],
  phrases: ["write down the sales list", "sales ki list likh do", "सेल्स की सूची लिखो"],
  evals: [
    {
      name: "writes after a look",
      prompt: "write down the sales list",
      answers: {
        "tools/filesystem/files#list": { value: { entries: [{ name: "sales.csv" }] } },
        "tools/filesystem/files#write": { value: { ok: true }, risk: "write" },
      },
      expect: {
        status: "done",
        uses: ["tools/filesystem/files#list", "tools/filesystem/files#write"],
      },
    },
  ],
});
const ASKER = agent("Folder counter", {
  goal: "The files of the folder are listed",
  tools: ["tools/filesystem/files#list"],
  folders: { ask: true },
  plan: [{ id: "look", use: "tools/filesystem/files#list", args: { path: "{{input.folder}}" } }],
  phrases: ["count up my shelf", "shelf gin do"],
});

let chat: OwnerChat;
const list = () => chat.file("data", "list.txt");
const say = (line: string, yes = true) => chat.say(line, yes);

async function install(order: string, draft: string, name: string) {
  chat.desk.coder = () => draft;
  expect(await say(order)).toMatch(/NOT installed yet/);
  await chat.settle(/^New agent/);
  await chat.told(new RegExp(`${name} is installed`));
}

beforeAll(async () => {
  chat = await openChat("friday-agents-chat-");
}, 90_000);
afterAll(() => chat?.close());

describe("an agent that would change something", () => {
  it("passes its own examples before it is offered at all", async () => {
    chat.desk.coder = () =>
      KEEPER.replace('"value":{"ok":true}', '"ok":false,"error":"disk is full"');
    await say("create an agent that writes down the sales list");
    await chat.told(/was not installed: .*writes after a look/);
    expect(chat.waiting()).toEqual([]);
    expect(await chat.find("List keeper")).toBeUndefined();
  }, 180_000);

  it("shows what it would do for ordinary words, and a yes on the next line does exactly that", async () => {
    await install("create an agent that writes down the sales list", KEEPER, "List keeper");
    await say("turn on the list keeper agent");
    if (chat.waiting().length) await chat.settle(/^Turn on agent/);
    expect((await chat.find("List keeper"))?.enabled).toBe(true);
    for (const [ask, yes] of [
      ["write down the sales list", "yes, do it"],
      ["sales ki list likh do", "haan kar do"],
      ["सेल्स की सूची लिखो", "हाँ करो"],
    ] as const) {
      fs.rmSync(list(), { force: true });
      expect(await say(ask), ask).toMatch(/list\.txt[\s\S]*Say yes and I do it/);
      expect(fs.existsSync(list()), "it only looked").toBe(false);
      expect(chat.offers()).toMatchObject([{ label: "List keeper", state: "waiting" }]);
      const asked = chat.desk.dialogs.length;
      await say(yes);
      await chat.until(() => expect(fs.existsSync(list()), yes).toBe(true));
      // The yes in the chat approves nothing by itself: main showed its own question, with the exact file.
      expect(chat.desk.dialogs.length).toBeGreaterThan(asked);
      expect(JSON.stringify(chat.desk.dialogs.slice(asked))).toContain("list.txt");
    }
  }, 240_000);

  it("the button still works some lines later, and works once", async () => {
    fs.rmSync(list(), { force: true });
    await say("write down the sales list");
    const { runId } = chat.last();
    const [offer] = chat.offers();
    await say("list my agents");
    chat.desk.answer = () => 0;
    await chat.brain.runOffer(runId!, offer!.key);
    await chat.until(() => expect(fs.existsSync(list())).toBe(true));
    expect(chat.brain.state.turnExtras[runId!]!.offers).toMatchObject([{ state: "done" }]);
    fs.rmSync(list());
    await chat.brain.runOffer(runId!, offer!.key);
    expect(fs.existsSync(list())).toBe(false);
  }, 180_000);

  it("a no, in words or in main's own question, changes nothing", async () => {
    fs.rmSync(list(), { force: true });
    await say("write down the sales list");
    await say("nahi, rehne do");
    await say("yes, do it");
    expect(fs.existsSync(list())).toBe(false);
    await say("write down the sales list");
    await say("yes, do it", false);
    await chat.until(() => expect(chat.last().text).not.toMatch(/is doing it/));
    expect(fs.existsSync(list())).toBe(false);
  }, 180_000);

  it("a yes to something else is no yes to an older list", async () => {
    await say("write down the sales list");
    await say("list my agents");
    await say("yes, do it");
    expect(fs.existsSync(list())).toBe(false);
  }, 120_000);
});

describe("an agent that needs a folder", () => {
  it("asks for it, and the next line is the answer", async () => {
    await install("create an agent that counts a shelf", ASKER, "Folder counter");
    expect(await say("count up my shelf")).toMatch(/Which folder should Folder counter work in\?/);
    expect(await say("data folder")).toMatch(/sales\.csv|Files · list/);
    expect(await say("shelf gin do")).toMatch(/Which folder/);
    // Another order is not taken for a folder.
    expect(await say("list my workflows")).toMatch(/workflows: \d+ on/);
  }, 180_000);
});
