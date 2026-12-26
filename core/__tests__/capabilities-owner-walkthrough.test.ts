// @vitest-environment jsdom
/**
 * A day with FRIDAY's skills, plugins, agents, workflows and modules, end to end: the owner types, and what he reads
 * back is checked. The real preload bridge, main's real handlers and gate, the shipped folders on a throwaway workspace
 * and the whole chat brain run together (helpers/owner-desktop.ts); only Electron, the message boxes, the internet and
 * the models are scripted. No model can be reached, so every answer here is one FRIDAY gives by herself.
 */
import fs from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AGENT, MODULE, PLUGIN, SKILL, WORKFLOW } from "./helpers/capability-drafts";
import { openChat, type OwnerChat } from "./helpers/owner-chat";

let chat: OwnerChat;
let autonomy: { stopEverything: () => unknown; resume: () => unknown };
const say = (line: string) => chat.say(line);
const settle = (title: RegExp, yes: boolean) => chat.settle(title, yes);
const told = (text: RegExp) => chat.told(text);
const file = (...parts: string[]) => chat.file(...parts);
const listed = (wanted: string) => chat.find(wanted);

beforeAll(async () => {
  chat = await openChat("friday-owner-kinds-");
  autonomy = (await import("../../src/lib/friday/self/autonomy")).autonomy;
}, 90_000);
afterAll(() => chat?.close());

describe("she knows what she has, in three scripts", () => {
  it.each([
    ["what skills do you have", /skills: \d+ on/],
    ["aapke agents kya hain", /agents: \d+ on/],
    ["सभी प्लगइन दिखाओ", /plugins: \d+ on/],
    ["list my workflows", /workflows: \d+ on/],
    ["kaun se modules hain", /modules: \d+ on/],
  ])(
    "%s",
    async (line, reads) => {
      expect(await say(line)).toMatch(reads);
    },
    120_000,
  );

  it("switches one off and on again, and a question changes nothing", async () => {
    const swot = async () =>
      (await chat.items()).find((i) => i.id.endsWith("/math-tools"))?.enabled;
    expect(await swot()).toBe(true);
    expect(await say("math tools skill band karo")).toMatch(/Turning off .*: done/);
    expect(await swot()).toBe(false);
    expect(await say("why is the math tools skill off")).toMatch(/is off/);
    expect(await swot()).toBe(false);
    expect(await say("turn on the math tools skill")).toMatch(/Turning on .*: done/);
    expect(await swot()).toBe(true);
  }, 90_000);
});

describe("she makes them, and uses them on the next turn", () => {
  it("a skill: written, asked once, used, changed, rolled back and removed", async () => {
    chat.desk.coder = () => SKILL(40);
    expect(await say("ek nayi skill banao jo acre ko gunta me badle")).toMatch(/NOT installed yet/);
    // While it waits nothing stands at its place.
    await chat.until(() => expect(chat.waiting().join()).toMatch(/New skill/));
    expect(fs.existsSync(file("skills", "custom", "acre-to-gunta"))).toBe(false);
    await settle(/^New skill/, true);
    await told(/Acre to gunta is installed/);
    expect(await say("run the acre to gunta skill 3 acre")).toMatch(/120/);
    expect(await say("5 acre kitna gunta hai")).toMatch(/200/);

    chat.desk.coder = () => SKILL(41);
    expect(await say("change my acre to gunta skill to count 41 gunta in an acre")).toMatch(
      /Writing a new version/,
    );
    await settle(/^Update skill/, true);
    await told(/is updated to 1\.0\.1/);
    expect(await say("run the acre to gunta skill 2 acre")).toMatch(/82/);
    expect(await say("roll back the acre to gunta skill")).toMatch(/Rolling back|waits/);
    await settle(/^Roll back skill/, true);
    expect(await say("run the acre to gunta skill 2 acre")).toMatch(/80/);

    await say("delete the acre to gunta skill");
    await settle(/^Remove skill/, true);
    expect(fs.existsSync(file("skills", "custom", "acre-to-gunta"))).toBe(false);
  }, 240_000);

  it("a refusal installs nothing", async () => {
    chat.desk.coder = () => WORKFLOW;
    await say("create a workflow that lists my data folder");
    await settle(/^New workflow/, false);
    await told(/did not approve/);
    expect(fs.existsSync(file("workflows", "saved", "folder-look"))).toBe(false);
  }, 120_000);

  it.each([
    ["workflow", "ek workflow banao jo data folder ki list de", () => WORKFLOW, "Folder look"],
    ["agent", "create an agent that finds the notes of a folder", () => AGENT, "Notes finder"],
    ["module", "एक मॉड्यूल बनाओ जो अक्षर गिने", () => MODULE, "Letter count"],
    ["plugin", "create a plugin that notes each turn", () => PLUGIN, "Turn note"],
  ])(
    "a %s",
    async (kind, order, coder, name) => {
      chat.desk.coder = coder;
      expect(await say(order)).toMatch(/NOT installed yet/);
      await settle(new RegExp(`^New ${kind}`), true);
      await told(new RegExp(`${name} is installed`));
      expect((await listed(name))?.origin).toBe("workspace");
      if (kind === "workflow")
        expect(await say("run the folder look workflow")).toMatch(/sales\.csv/);
      if (kind === "module")
        expect(await say("run the letter count module text: hello")).toMatch(/5/);
      if (kind === "agent") expect(await say("run the notes finder agent")).toMatch(/Files · list/);
    },
    180_000,
  );
});

describe("Stop everything", () => {
  it("starts nothing of any kind until it is lifted", async () => {
    await autonomy.stopEverything();
    for (const line of ["run the folder look workflow", "create a skill that counts words"])
      expect(await say(line)).toMatch(/Stop everything is on|stopped/i);
    autonomy.resume();
  }, 60_000);
});
