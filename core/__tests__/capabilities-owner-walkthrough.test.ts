// @vitest-environment jsdom
/**
 * A day with FRIDAY's skills, plugins, agents, workflows and modules, end to end: the owner types, and what he reads
 * back is checked. The real preload bridge, main's real handlers and gate, the shipped folders on a throwaway workspace
 * and the whole chat brain run together (helpers/owner-desktop.ts); only Electron, the message boxes, the internet and
 * the models are scripted. No model can be reached, so every answer here is one FRIDAY gives by herself.
 */
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { openDesktop, type OwnerDesktop } from "./helpers/owner-desktop";
import { makeTemp, removeTemp } from "./helpers/temp-dir";

type Message = { role: string; text: string; runId?: string };
const WAIT = { timeout: 90_000, interval: 20 };
let workspace = "";
let desk: OwnerDesktop;
let brain: {
  send: (line: string, options: { promptOrigin: "typed" }) => { accepted: boolean };
  subscribe: (fn: () => void) => () => void;
  stop: (what: "all") => unknown;
  state: { messages: Message[]; activeRunId: string | null };
};
let governance: {
  getSnapshot: () => { items: { id: string; title: string; stage: string; error?: string }[] };
  approve: (id: string) => unknown;
  reject: (id: string) => unknown;
};
let autonomy: { stopEverything: () => unknown; resume: () => unknown };
const file = (...parts: string[]) => path.join(workspace, ...parts);

async function start() {
  vi.restoreAllMocks();
  vi.resetModules();
  desk = openDesktop(workspace);
  (window as unknown as { friday: unknown }).friday = desk.friday;
  brain = (await import("../../src/lib/friday/brain-engine")).brain as never;
  const { modelRegistry } = await import("../../src/lib/friday/model-registry");
  vi.spyOn(modelRegistry, "getSnapshot").mockImplementation(
    () =>
      ({
        models: [],
        routeMode: "auto",
        selected: [],
        policy: "free-only",
        loading: false,
      }) as never,
  );
  governance = (await import("../../src/lib/friday/self/governance")).governance as never;
  autonomy = (await import("../../src/lib/friday/self/autonomy")).autonomy;
  brain.subscribe(() => undefined);
  await vi.waitFor(() => expect(brain.state.messages.length).toBeGreaterThan(0), WAIT);
}

/** One turn, and what the owner reads. */
async function say(line: string, yes = true): Promise<string> {
  desk.answer = () => (yes ? 0 : 1);
  expect(brain.send(line, { promptOrigin: "typed" }).accepted, line).toBe(true);
  await vi.waitFor(() => expect(brain.state.activeRunId, line).toBeNull(), WAIT);
  const last = brain.state.messages[brain.state.messages.length - 1]!;
  expect(last.role, line).toBe("friday");
  return last.text;
}

async function settle(title: RegExp, yes: boolean) {
  const waiting = () =>
    governance
      .getSnapshot()
      .items.find((i) => title.test(i.title) && i.stage === "waiting-approval");
  await vi.waitFor(() => expect(waiting(), String(title)).toBeTruthy(), WAIT);
  const { id } = waiting()!;
  void (yes ? governance.approve(id) : governance.reject(id));
  const stage = yes ? "completed" : "rejected";
  await vi.waitFor(() => {
    const item = governance.getSnapshot().items.find((i) => i.id === id);
    expect(item?.stage, item?.error).toBe(stage);
  }, WAIT);
}
/** What FRIDAY says by herself once it is written. */
const told = (text: RegExp) =>
  vi.waitFor(() => expect(brain.state.messages.at(-1)!.text).toMatch(text), WAIT);

const block = (lang: string, text: string) => `\`\`\`${lang}\n${text}\n\`\`\``;
const SKILL = (factor: number) =>
  [
    block(
      "json",
      JSON.stringify({
        name: "Acre to gunta",
        summary: "Turn acres into gunta",
        description: "Converts land area from acre to gunta.",
        phrases: ["{acre} acre in gunta", "{acre} acre kitna gunta hai"],
        permissions: [],
        params: {
          type: "object",
          additionalProperties: false,
          required: ["acre"],
          properties: { acre: { type: "number" } },
        },
        examples: [{ input: { acre: 2 } }],
      }),
    ),
    block(
      "js",
      `export async function run(input) {\n  const acre = Number(input.acre);\n  if (!Number.isFinite(acre)) return { ok: false, error: "Say how many acres." };\n  return { ok: true, answer: acre + " acre is " + acre * ${factor} + " gunta." };\n}`,
    ),
  ].join("\n");
const PLUGIN = [
  block(
    "json",
    '{"name":"Turn note","summary":"Notes each finished turn","description":"Writes a note for each turn.","api":2,"permissions":[],"hooks":["on-turn-complete"],"samples":{"on-turn-complete":{"ok":true}}}',
  ),
  block(
    "js",
    'module.exports = { register() {}, "on-turn-complete": async (payload, ctx) => { ctx.fs.writeFile("last.json", JSON.stringify({ count: payload.count || 1 })); return { ok: true }; }, selfTest() { return { ok: true }; } };',
  ),
].join("\n");
const AGENT = block(
  "json",
  '{"schema":2,"name":"Notes finder","summary":"Finds the notes of a folder","description":"Lists the files of a folder.","role":"Lists files","goal":"The files of the folder are listed","tools":["tools/filesystem/files#list"],"skills":[],"plan":[{"id":"look","use":"tools/filesystem/files#list","args":{"path":"."}}],"phrases":["find my notes files"],"permissions":[]}',
);
const WORKFLOW = block(
  "json",
  '{"schema":2,"name":"Folder look","summary":"Lists a folder","description":"Lists the data folder.","schedule":"on demand","inputs":[],"steps":[{"id":"s1","label":"List the data folder","kind":"tool","ref":"tools/filesystem/files","action":"list","args":{"path":"data"},"risk":"safe"}]}',
);
const MODULE = [
  block(
    "json",
    '{"schema":2,"name":"letter-count","title":"Letter count","summary":"Counts the letters of a text","description":"Counts letters.","permissions":[],"phrases":["count the letters of {text}"],"actions":{"count":{"title":"Count","summary":"Count the letters","risk":"safe","params":{"type":"object","additionalProperties":false,"required":["text"],"properties":{"text":{"type":"string"}}},"example":{"text":"friday"}}}}',
  ),
  block(
    "js",
    "module.exports = { count: async (tools, args) => ({ ok: true, letters: (String(args.text).match(/[a-z]/gi) || []).length }), self_test: async () => ({ ok: true }) };",
  ),
].join("\n");

beforeAll(async () => {
  workspace = makeTemp("friday-owner-kinds-");
  fs.mkdirSync(file("data"));
  fs.writeFileSync(file("data", "sales.csv"), "city,amount\nPune,120\n");
  await start();
}, 90_000);

afterAll(() => {
  brain?.stop("all");
  desk?.close();
  vi.restoreAllMocks();
  removeTemp(workspace);
});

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
      (await desk.friday.listCapabilities()).items.find((i: { id: string }) =>
        i.id.endsWith("/math-tools"),
      ).enabled;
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
    desk.coder = () => SKILL(40);
    expect(await say("ek nayi skill banao jo acre ko gunta me badle")).toMatch(/NOT installed yet/);
    // While it waits nothing stands at its place.
    await vi.waitFor(
      () =>
        expect(governance.getSnapshot().items.some((i) => /^New skill/.test(i.title))).toBe(true),
      WAIT,
    );
    expect(fs.existsSync(file("skills", "custom", "acre-to-gunta"))).toBe(false);
    await settle(/^New skill/, true);
    await told(/Acre to gunta is installed/);
    expect(await say("run the acre to gunta skill 3 acre")).toMatch(/120/);
    expect(await say("5 acre kitna gunta hai")).toMatch(/200/);

    desk.coder = () => SKILL(41);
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
    desk.coder = () => WORKFLOW;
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
      desk.coder = coder;
      expect(await say(order)).toMatch(/NOT installed yet/);
      await settle(new RegExp(`^New ${kind}`), true);
      await told(new RegExp(`${name} is installed`));
      const listed = (await desk.friday.listCapabilities()).items.find(
        (i: { name: string }) => i.name === name,
      );
      expect(listed.origin).toBe("workspace");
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
