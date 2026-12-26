// @vitest-environment jsdom
/**
 * The owner and his collections, end to end: he types, and what he reads back and what stands on the disk is checked. The
 * real preload, main's real handlers, the real files and the whole chat brain run together (helpers/owner-desktop.ts).
 */
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { openChat, type OwnerChat } from "./helpers/owner-chat";
import { makeTemp, removeTemp } from "./helpers/temp-dir";

let chat: OwnerChat;
let papers = "";
let store: (typeof import("../../src/lib/friday/collections"))["collections"];
let modelUp = false;
const say = (line: string) => chat.say(line);
const put = (name: string, text: string) => fs.writeFileSync(path.join(papers, name), text);
const saved = () =>
  JSON.parse(fs.readFileSync(chat.file("library", "collections.json"), "utf8")).items as {
    name: string;
    private: boolean;
    given: { kind: string; id: string }[];
    sources: { title: string }[];
  }[];
const one = (name: string) => saved().find((row) => row.name === name)!;
const taxId = ["ABCDE", "1234", "F"].join("");

beforeAll(async () => {
  papers = makeTemp("friday-owner-papers-");
  put(
    "electricity.txt",
    "Electricity bill for October. Amount due 2340 rupees, last date 15 November.",
  );
  put("washing.md", "Washing machine. The warranty is two years from May 2025.");
  chat = await openChat("friday-owner-collections-");
  // Without a live model FRIDAY answers alone; while the list is loading, main's router decides and the scripted one answers.
  const { modelRegistry } = await import("../../src/lib/friday/model-registry");
  vi.mocked(modelRegistry.getSnapshot).mockImplementation(
    () =>
      ({
        models: [],
        routeMode: "auto",
        selected: [],
        policy: "free-only",
        loading: modelUp,
      }) as never,
  );
  store = (await import("../../src/lib/friday/collections")).collections;
}, 90_000);
afterAll(async () => {
  await chat?.close();
  removeTemp(papers);
});

describe("collections by chat", () => {
  it("explains, makes, fills, lists and answers with the name of the file, without a model", async () => {
    expect(await say("collections kya hote hain")).toMatch(/named set of your files/);
    expect(await say("mere collections dikhao")).toMatch(/no collection of your own yet/);
    expect(await say("create a collection called Flat papers")).toMatch(
      /Made the collection Flat papers/,
    );
    const added = await say(`add ${papers} to the flat papers collection`);
    expect(added).toMatch(/2 files read/);
    expect(one("Flat papers").sources).toHaveLength(1);
    expect(await say("what is in the flat papers collection?")).toMatch(/1 source, 2 files/);
    const bill = await say("ask my flat papers collection how much the electricity bill is");
    expect(bill).toMatch(/electricity\.txt/);
    expect(bill).toMatch(/2340/);
    expect(
      await say("flat papers collection se batao washing machine ki warranty kab tak hai"),
    ).toMatch(/two years/);
    expect(await say("फ्लैट पेपर्स कलेक्शन दिखाओ")).toMatch(/2 files/);
    expect(await say("ask the flat papers collection about submarines")).toMatch(
      /Nothing in Flat papers speaks of that/,
    );
  }, 120_000);

  it("reads a changed file before it answers", async () => {
    put("electricity.txt", "Electricity bill for October, corrected. Amount due 1999 rupees.");
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 60_000);
    try {
      expect(await say("ask my flat papers collection how much the electricity bill is")).toMatch(
        /1999/,
      );
    } finally {
      vi.mocked(Date.now).mockRestore();
    }
  }, 60_000);

  it("gives it to chat, a project and an agent, takes it back, and undoes the last change", async () => {
    expect(await say("flat papers collection chat ko do")).toMatch(/given to chat/);
    expect(one("Flat papers").given).toEqual([{ kind: "chat", id: "" }]);
    expect(await say("undo")).toMatch(/taken back/);
    expect(one("Flat papers").given).toEqual([]);
    const { projectWorkspaces } = await import("../../src/lib/friday/project-workspace-engine");
    const project = projectWorkspaces.create({ name: "Labour app" });
    expect(await say("give the flat papers collection to the Labour app project")).toMatch(
      /while that project is the active one/,
    );
    expect(one("Flat papers").given).toMatchObject([{ kind: "project", id: project.id }]);
    const agent = (await chat.items()).find((item) => item.id.startsWith("agents/"))!;
    expect(await say(`give the flat papers collection to the ${agent.name} agent`)).toMatch(
      /given to the agent/,
    );
    expect(one("Flat papers").given).toHaveLength(2);
    expect(await say("give the flat papers collection to the Moon rocket agent")).toMatch(
      /no agent called/,
    );
    expect(await say("take the flat papers collection back from the Labour app project")).toMatch(
      /taken back/,
    );
    projectWorkspaces.remove(project.id);
  }, 120_000);

  it("a model gets the passages as data on a plain question when it is given to chat, and private ones keep the turn here", async () => {
    await say("give the flat papers collection to chat");
    // With no model she reads the passage out herself.
    expect(await say("what is the amount of the corrected October bill")).toMatch(
      /From Flat papers:[\s\S]*electricity\.txt[\s\S]*1999/,
    );
    modelUp = true;
    chat.desk.model = ({ system }) =>
      /1999 rupees/.test(system) ? "It is 1999 rupees (electricity.txt)." : "I do not know.";
    expect(await say("what is the last date and amount of the corrected October bill")).toBe(
      "It is 1999 rupees (electricity.txt).",
    );
    const open = chat.desk.asked.at(-1)! as unknown as Record<string, unknown>;
    expect(String(open["system"])).toMatch(/<<<TOOL_DATA/);
    chat.desk.model = () => "Hello.";
    await say("tell me a short poem about the sea");
    expect(chat.desk.asked.at(-1)!.system).not.toMatch(/1999 rupees/);

    modelUp = false;
    put("tax.txt", `The tax id of the house owner is ${taxId}.`);
    expect(await say("refresh the flat papers collection")).toMatch(/3 files/);
    modelUp = true;
    const before = chat.desk.asked.length;
    await say("what is the tax id of the house owner");
    const kept = chat.desk.asked.slice(before) as unknown as Record<string, unknown>[];
    expect(open["routeMode"]).not.toBe("local-only");
    expect(kept.length).toBeGreaterThan(0);
    for (const request of kept)
      expect(request).toMatchObject({ routeMode: "local-only", turnSensitive: true });
    modelUp = false;
  }, 120_000);

  it("marks it private, renames it, and removes it only after a yes, with a way back", async () => {
    expect(await say("make the flat papers collection private")).toMatch(/only a model on this PC/);
    expect(one("Flat papers").private).toBe(true);
    expect(await say("flat papers collection ka naam Ghar rakho")).toMatch(/now called Ghar/);
    expect(await say("delete the Ghar collection")).toMatch(/Say yes to remove it/);
    expect(one("Ghar")).toBeTruthy();
    // Another subject is not a yes.
    await say("what collections do I have");
    await say("yes");
    expect(one("Ghar")).toBeTruthy();
    await say("Ghar collection hatao");
    expect(await say("haan")).toMatch(/is removed/);
    expect(saved().some((row) => row.name === "Ghar")).toBe(false);
    expect(await say("bring the Ghar collection back")).toMatch(/is back/);
    expect(one("Ghar").private).toBe(true);
    expect(fs.existsSync(path.join(papers, "electricity.txt"))).toBe(true);
  }, 120_000);

  it("leaves nothing of a private collection in memory, where a later turn could send it on", async () => {
    put("code.txt", "The locker word for the garage is marigold.");
    await say("refresh the Ghar collection");
    expect(await say("ask the Ghar collection what the locker word for the garage is")).toMatch(
      /marigold/,
    );
    const { memory } = await import("../../src/lib/friday/self/memory-engine");
    expect(JSON.stringify(memory.getSnapshot())).not.toMatch(/marigold/);
    const { brainKnowledge } = await import("../../src/lib/friday/brain/knowledge-base");
    expect(JSON.stringify(brainKnowledge.getSnapshot())).not.toMatch(/marigold/);
    expect(chat.brain.state.messages.at(-1)).toMatchObject({ private: true });
  }, 60_000);

  it("says plainly when there is none by that name or a place cannot be read", async () => {
    expect(await say("ask my tender collection what the EMD is")).toMatch(
      /no collection called tender/i,
    );
    expect(await say(`add ${path.join(papers, "missing.pdf")} to the Ghar collection`)).toMatch(
      /Nothing is there/,
    );
  }, 60_000);

  it("knows them in her own picture, and the backup file carries them", async () => {
    const { collectionPicture } = await import("../../src/lib/friday/collections");
    expect(collectionPicture(await store.ready())).toMatch(
      /1 collection of the owner's files: Ghar/,
    );
    const { restoreOwnerParts, saveOwnerParts } = await import("../../src/lib/friday/owner-backup");
    const file = JSON.parse(JSON.stringify({ collections: saveOwnerParts()["collections"] }));
    expect(JSON.stringify(file)).not.toContain("rupees");
    await store.change("remove", {
      id: store.getSnapshot().items.find((row) => row.name === "Ghar")!.id,
    });
    expect(restoreOwnerParts(file)).toEqual([{ key: "collections", one: "collection", count: 1 }]);
    await chat.until(() => expect(one("Ghar")?.private).toBe(true));
  }, 60_000);
});

describe("an agent and a workflow with a collection of their own", () => {
  it("get its open passages for their work and never a private one", async () => {
    const { givenRows } = await import("../../src/lib/friday/brain/collection-evidence");
    const target = { kind: "agent" as const, id: "agents/system/x" };
    const made = await store.change("create", { name: "Site", sources: [papers], given: [target] });
    expect(made.ok).toBe(true);
    const rows = await givenRows(target, "how much is the electricity bill for October");
    expect(rows[0]!.title).toMatch(/Site: electricity\.txt/);
    expect(JSON.stringify(await givenRows(target, "tax id of the house owner"))).not.toContain(
      taxId,
    );
    expect(
      await givenRows({ kind: "workflow", id: "workflows/x" }, "electricity bill October"),
    ).toEqual([]);
  }, 60_000);
});
