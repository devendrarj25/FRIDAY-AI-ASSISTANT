// @vitest-environment jsdom
/**
 * Automations in chat, end to end: the owner types, the real handlers of main and the whole chat brain answer, and what
 * is on disk and in the schedules afterwards is checked. No model can be reached, so FRIDAY does all of this herself.
 */
import fs from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openChat, type OwnerChat } from "./helpers/owner-chat";

let chat: OwnerChat;
let host: typeof import("../../src/lib/friday/automations-host");
const say = (line: string) => chat.say(line);
const rows = async () => (await host.loadAutomations()).rows;
const rowOf = async (name: RegExp) => (await rows()).find((row) => name.test(row.name));

beforeAll(async () => {
  chat = await openChat("friday-owner-automations-");
  host = await import("../../src/lib/friday/automations-host");
}, 180_000);
afterAll(() => chat?.close());

describe("automations by chat", () => {
  it("shows the plan first, makes nothing on a no, and sets it up on a yes", async () => {
    const before = (await rows()).length;
    expect(await say("when the internet is back tell me")).toMatch(
      /Starts: When the internet is back[\s\S]*Shall I set it up\?/,
    );
    expect(await say("no")).toMatch(/nothing was changed/);
    expect((await rows()).length).toBe(before);

    await say("internet wapas aaye to mujhe batao");
    await say("jab internet wapas aaye to mujhe batao");
    expect(await say("haan")).toMatch(/set up and on/);
    const made = await rowOf(/internet is back/i);
    expect(made).toMatchObject({ source: "workflow", own: true, on: true, state: "on" });
    expect(fs.existsSync(chat.file(...made!.ref.split("/"), "workflow.json"))).toBe(true);
  }, 240_000);

  it("a time that comes again is a repeating reminder on the owner's own list", async () => {
    expect(await say("create an automation: har somvar 9 baje GST ka kaam yaad dilana")).toMatch(
      /Every Monday at 09:00/,
    );
    expect(await say("yes")).toMatch(/remind you of “GST ka kaam”/);
    expect(await rowOf(/GST ka kaam/)).toMatchObject({
      source: "reminder",
      when: "every monday 09:00",
    });
    expect(await say("change the GST ka kaam automation to every friday 5 pm")).toMatch(/rings/);
    expect((await rowOf(/GST ka kaam/))?.when).toBe("every friday 17:00");
  }, 240_000);

  it("lists them, says when, pauses and takes the pause back", async () => {
    expect(await say("show my automations")).toMatch(/GST ka kaam/);
    expect(await say("GST ka kaam automation kab chalega")).toMatch(/Every Friday at 17:00/);
    expect(await say("pause the GST ka kaam automation")).toMatch(/does not ring/);
    expect((await rowOf(/GST ka kaam/))?.state).toBe("paused");
    expect(await say("undo")).toMatch(/on again/);
    expect((await rowOf(/GST ka kaam/))?.state).toBe("on");
    await say("GST ka kaam automation band karo");
    expect(await say("which automations are paused?")).toMatch(/GST ka kaam/);
    expect(await say("resume the GST ka kaam automation")).toMatch(/rings again/);
    expect(await say("what automations will run this week")).toMatch(/17:00 GST ka kaam/);
  }, 240_000);

  it("switches on one that ships with FRIDAY, and pausing it leaves the workflow on", async () => {
    const wanted = (await rows()).find(
      (row) => row.source === "workflow" && row.state === "ready" && row.byTime,
    )!;
    expect(await say(`turn on the ${wanted.name} automation`)).toMatch(/is on/);
    expect((await rowOf(new RegExp(wanted.name)))?.on).toBe(true);
    await say(`pause the ${wanted.name} automation`);
    const after = (await rows()).find((row) => row.id === wanted.id);
    expect(after).toMatchObject({ on: false, state: "paused" });
    expect((await chat.items()).find((item) => item.id === wanted.ref)?.enabled).toBe(true);
  }, 240_000);

  it("asks before it removes one, and before it pauses all", async () => {
    expect(await say("delete the GST ka kaam automation")).toMatch(/Remove “GST ka kaam”/);
    expect(await say("no")).toMatch(/nothing was changed/);
    expect(await rowOf(/GST ka kaam/)).toBeTruthy();
    await say("GST ka kaam automation hatao");
    expect(await say("yes")).toMatch(/is gone/);
    expect(await rowOf(/GST ka kaam/)).toBeUndefined();
    expect(await say("pause all my automations")).toMatch(/Pause all \d+/);
    expect(await say("nahi")).toMatch(/nothing was changed/);
  }, 240_000);

  it("asks for what is missing and joins the answer", async () => {
    expect(await say("create an automation")).toMatch(/in one sentence/);
    expect(await say("take the medicine yaad dilana")).toMatch(/When should it start/);
    expect(await say("har roz raat 9 baje")).toMatch(/Every day at 21:00[\s\S]*take the medicine/i);
    expect(await say("yes")).toMatch(/remind you/);
  }, 240_000);

  it("adds a ready work setup and sets its parts", async () => {
    chat.desk.answer = () => 0;
    expect(await say("add the ready setup Code")).toMatch(/Code is saved/);
    expect(await say("Code setup me awaaz 40 karo")).toMatch(/keeps quiet, sound 40%/);
    const { listSetups } = await import("../../src/lib/friday/work-setups");
    expect(await listSetups()).toMatchObject([{ name: "Code", with: { quiet: true, volume: 40 } }]);
    expect(await say("every monday 8 am open my Code setup")).toMatch(/Opens the work setup Code/);
    expect(await say("yes")).toMatch(/set up and on/);
    expect(await rowOf(/Open Code/)).toMatchObject({
      asks: true,
      starts: ["Every Monday at 08:00"],
    });
  }, 240_000);
});
