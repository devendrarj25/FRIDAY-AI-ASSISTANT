// @vitest-environment jsdom
/**
 * The owner and his packs, end to end: he types, and every switch is read back from the store. The real preload, main's
 * real handlers, the shipped catalogue and the whole chat brain run together (helpers/owner-desktop.ts).
 */
import fs from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openChat, type OwnerChat } from "./helpers/owner-chat";

let chat: OwnerChat;
const say = (line: string) => chat.say(line);
const switches = async () =>
  new Map((await chat.items()).map((item) => [item.id, item.enabled] as const));
const raw = () =>
  JSON.parse(fs.readFileSync(chat.file("config", "capabilities.json"), "utf8")) as Record<
    string,
    unknown
  >;
const kept = () =>
  JSON.parse(fs.readFileSync(chat.file("config", "capability-packs.json"), "utf8")) as {
    packs: { id: string; name: string; items: string[] }[];
    on: Record<string, { was: Record<string, unknown> }>;
  };
const STUDY = "workflows/saved/study-daily";
const ROOM = "modules/automation/study-room";
const FOCUS = "plugins/installed/focus-guard";
const TOOLS = "skills/core/study-tools";

beforeAll(async () => {
  chat = await openChat("friday-owner-packs-");
}, 90_000);
afterAll(() => chat?.close());

describe("packs by chat", () => {
  it.each([
    ["show my packs", /8 packs, none is on[\s\S]*Business and GST[\s\S]*Travel/],
    ["कौन से पैक हैं", /8 packs/],
    ["study pack me kya hai", /Agents: Researcher, Study Coach|Agents: Study Coach, Researcher/],
    ["पढ़ाई पैक में क्या है", /Study: Revision, notes/],
    ["what is in the pc care pack", /Wait for your permission first|ask before/],
  ])(
    "%s",
    async (line, reads) => {
      expect(await say(line)).toMatch(reads);
    },
    60_000,
  );

  it("leaves every other pack in the world alone", async () => {
    const { parsePackCommand } = await import("../../src/lib/friday/brain/pack-commands");
    for (const line of ["turn on the battery pack", "pack my bags", "is the ice pack cold"])
      expect(parsePackCommand(line), line).toBeNull();
    expect(await say("what is in the lunch pack")).not.toMatch(/No pack is called/);
  }, 60_000);

  it("turns on only after a yes, remembers what stood before and puts exactly that back", async () => {
    // His own choices from before: one of the pack is on already, one he had switched off by hand.
    await say("turn off the study tools skill");
    await say("turn on the exam countdown workflow");
    await chat.settle(/exam countdown/i, true).catch(() => undefined);
    const before = await switches();
    expect(before.get(TOOLS)).toBe(false);
    const beforeRaw = raw();

    expect(await say("study pack on karo")).toMatch(/waits for your yes[\s\S]*Nothing has changed/);
    expect(await switches()).toEqual(before);
    await chat.settle(/^Turn on the Study pack/, true);
    const during = await switches();
    for (const id of [STUDY, ROOM, FOCUS, TOOLS]) expect(during.get(id), id).toBe(true);
    // Nothing outside the pack moved.
    const { PACKS } = await import("../../electron/capability-pack-list.cjs" as string);
    const inside = new Set(
      (PACKS as { id: string; items: string[] }[]).find((p) => p.id === "friday/study")!.items,
    );
    for (const [id, on] of during) if (!inside.has(id)) expect(on, id).toBe(before.get(id));
    expect(await say("show my packs")).toMatch(/on now: Study/);

    expect(await say("turn off the study pack")).toMatch(/Study is off/);
    expect(await switches()).toEqual(before);
    for (const id of inside) expect(raw()[id], id).toEqual(beforeRaw[id]);
    expect(kept().on).toEqual({});
  }, 180_000);

  it("keeps what another pack still needs, and what he switched off himself stays off", async () => {
    const { packs } = await import("../../src/lib/friday/capability-packs");
    const BILL = "plugins/installed/bill-radar";
    const HISAB = "modules/automation/hisab";
    const before = await switches();
    expect((await packs.turnOn("friday/business")).ok).toBe(true);
    expect((await packs.turnOn("friday/daily")).ok).toBe(true);
    expect((await switches()).get(HISAB)).toBe(true);
    const off = await packs.turnOff("friday/business");
    expect(off.kept?.map((row) => row.name)).toContain("Hisab");
    expect((await switches()).get(HISAB)).toBe(true);
    // He turns one off by hand: the pack does not turn it on again.
    await say("turn off the bill and renewal radar plugin");
    expect((await switches()).get(BILL)).toBe(false);
    await packs.turnOff("friday/daily");
    const after = await switches();
    expect(after.get(HISAB)).toBe(before.get(HISAB));
    expect(after.get(BILL)).toBe(false);
    await say("turn on the bill and renewal radar plugin");
  }, 180_000);

  it("turned on twice it still knows the first state", async () => {
    const { packs } = await import("../../src/lib/friday/capability-packs");
    const before = await switches();
    await packs.turnOn("friday/travel");
    await packs.turnOn("friday/travel");
    await packs.turnOff("friday/travel");
    expect(await switches()).toEqual(before);
    expect(await packs.turnOff("friday/travel")).toMatchObject({ ok: true, already: true });
  }, 120_000);

  it("starts nothing while Stop everything is on", async () => {
    const { autonomy } = await import("../../src/lib/friday/self/autonomy");
    const { packs } = await import("../../src/lib/friday/capability-packs");
    await autonomy.stopEverything();
    expect(await packs.turnOn("friday/travel")).toMatchObject({
      ok: false,
      error: expect.stringMatching(/Stop everything is on/),
    });
    autonomy.resume();
  }, 60_000);
});

describe("his own packs", () => {
  it("makes one from names, changes it, turns it on and off, and deletes it with a way back", async () => {
    expect(
      await say(
        "make a pack called My code with Bug hunter, Code review helper, Project Doctor and Moon laser",
      ),
    ).toMatch(
      /Made the pack “My code” with Bug hunter, Code review helper, Project Doctor[\s\S]*do not have: Moon laser/,
    );
    expect(kept().packs[0]!.items).toEqual([
      "skills/custom/bug-hunter",
      "skills/custom/code-review",
      "modules/developer/project-doctor",
    ]);
    expect(await say("add GitHub to my code pack")).toMatch(/Added to “My code”: GitHub/);
    expect(await say("undo")).toMatch(/holds what it held before/);
    expect(kept().packs[0]!.items).toHaveLength(3);
    expect(await say("my code pack se Bug hunter hatao")).toMatch(
      /Taken out of “My code”: Bug hunter/,
    );
    expect(await say("add GitHub to the study pack")).toMatch(/comes with me/);
    expect(await say("copy the travel pack")).toMatch(/Made “My Travel”/);
    expect(await say("delete the My Travel pack")).toMatch(/Deleted the pack/);
    expect(await say("undo")).toMatch(/is back/);
    expect(await say("delete the travel pack")).toMatch(/comes with me|More than one/);
  }, 120_000);

  it("leaves as one file with his own things and prompts in it, and comes back through the engine", async () => {
    const { packs } = await import("../../src/lib/friday/capability-packs");
    const { promptLibrary } = await import("../../src/lib/friday/prompt-library");
    const { listCapabilities } = await import("../../src/lib/friday/capability-trees");
    const made = await chat.desk.friday.duplicateToolPack(
      "skills/core/study-tools",
      "My study tools",
    );
    expect(made).toMatchObject({ ok: true });
    const prompt = await promptLibrary.save({
      name: "Site mail",
      text: "Write a mail about {field:site}.",
    });
    const saved = await packs.save({
      name: "To share",
      items: [made.id, "tools/math/calc-time"],
      prompts: [prompt.id!],
    });
    expect(saved).toMatchObject({ ok: true });
    chat.desk.pick = null;
    expect(await packs.exportFile(saved.id!)).toMatchObject({ ok: false, cancelled: true });
    const file = chat.file("to-share.zip");
    chat.desk.pick = file;
    expect(await packs.exportFile(saved.id!)).toMatchObject({ ok: true, added: 1, left: [] });
    expect(fs.statSync(file).size).toBeGreaterThan(200);

    // As another PC would see it: neither the skill, nor the prompt, nor the pack.
    expect(await chat.desk.friday.uninstallCapability(made.id, { data: "remove" })).toMatchObject({
      ok: true,
    });
    await promptLibrary.remove(prompt.id!);
    await packs.remove(saved.id!);
    const came = await packs.importFile();
    expect(came).toMatchObject({ ok: true, name: "To share", installed: 1, prompts: 1, items: 2 });
    const item = (await listCapabilities())!.items.find((row) => row.id === made.id);
    expect(item).toBeTruthy();
    expect(kept().packs.find((row) => row.name === "To share")!.items).toEqual([
      made.id,
      "tools/math/calc-time",
    ]);
    // A second time his own is kept and the pack gets a name of its own.
    expect(await packs.importFile()).toMatchObject({
      ok: true,
      name: "To share (2)",
      installed: 0,
      left: [{ reason: expect.stringMatching(/yours was kept/) }],
    });
  }, 180_000);

  it("refuses a file that is no pack", async () => {
    const { packs } = await import("../../src/lib/friday/capability-packs");
    const file = chat.file("junk.zip");
    fs.writeFileSync(file, "not a zip");
    chat.desk.pick = file;
    expect((await packs.importFile()).ok).toBe(false);
  }, 60_000);

  it("she knows them, and a damaged file is never replaced by an empty one", async () => {
    const { packPicture, packs, readPacks } = await import("../../src/lib/friday/capability-packs");
    expect(packPicture(await readPacks())).toMatch(/sets behind one switch: Business and GST/);
    const file = chat.file("config", "capability-packs.json");
    const good = fs.readFileSync(file, "utf8");
    fs.rmSync(`${file}.bak`, { force: true });
    fs.writeFileSync(file, "{ broken");
    await expect(readPacks()).rejects.toThrow(/cannot be read/);
    expect((await packs.save({ name: "X", items: ["tools/math/calc-time"] })).ok).toBe(false);
    expect(fs.readFileSync(file, "utf8")).toBe("{ broken");
    fs.writeFileSync(file, good);
    expect((await readPacks()).length).toBeGreaterThan(8);
  }, 60_000);
});
