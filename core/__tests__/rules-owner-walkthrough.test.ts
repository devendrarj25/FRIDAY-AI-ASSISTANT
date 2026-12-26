// @vitest-environment jsdom
/**
 * The owner manages his rule book in the real chat brain, in English, Hinglish and Hindi: write, use, change, undo,
 * switch, remove. FRIDAY says what happened, "undo" takes the last change back, the line after her question is the rule,
 * and such a command is never kept as something she learned.
 */
import { afterAll, beforeAll, expect, it } from "vitest";
import { openChat } from "./helpers/owner-chat";

let chat: Awaited<ReturnType<typeof openChat>>;
let identity: (typeof import("../../src/lib/friday/brain/identity"))["identity"];
let memory: (typeof import("../../src/lib/friday/self/memory-engine"))["memory"];
const own = () => identity.getSnapshot().rules.filter((rule) => rule.source !== "seed");

beforeAll(async () => {
  chat = await openChat("rules-walk");
  ({ identity } = await import("../../src/lib/friday/brain/identity"));
  ({ memory } = await import("../../src/lib/friday/self/memory-engine"));
}, 120_000);
afterAll(() => chat?.close());

it("walks the rule book in chat", async () => {
  expect(await chat.say("coding ke liye ek rule banao ki pehle test likho")).toMatch(/is on/);
  expect(own()[0]).toMatchObject({ text: "pehle test likho", scope: { work: "coding" } });
  expect(await chat.say("undo")).toMatch(/Taken back/);
  expect(own()).toHaveLength(0);

  expect(await chat.say("ek rule banao")).toMatch(/What should the rule say/);
  expect(await chat.say("jawab ke end me agla kadam batao")).toMatch(/is on/);
  // The line is the rule as he said it, never an order to make a tool.
  expect(own()[0]!.text).toBe("jawab ke end me agla kadam batao");

  expect(await chat.say("मेरे नियम दिखाओ")).toContain("agla kadam batao");
  expect(await chat.say("agla kadam wala rule band karo")).toMatch(/Switched off/);
  expect(own()[0]!.enabled).toBe(false);
  expect(await chat.say("delete the kadam rule")).toMatch(/Removed/);
  expect(own()).toHaveLength(0);

  const kept = memory.getSnapshot().items.map((item) => `${item.title} ${item.text}`);
  expect(kept.filter((line) => /kadam|undo/i.test(line))).toEqual([]);
}, 240_000);
