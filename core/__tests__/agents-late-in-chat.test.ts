// @vitest-environment jsdom
/**
 * An agent that is still at work when its turn is answered: the reply says so, its end is one line of its own later, a
 * list it then has to show comes with the button and the yes of any other, and Stop everything ends it silently.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AgentRunRecord } from "../../src/lib/friday/self/agent-run-store";
import { openChat, type OwnerChat } from "./helpers/owner-chat";

const AGENT = "agents/installed/shelf";
let chat: OwnerChat;
let store: typeof import("../../src/lib/friday/self/agent-run-store").agentRuns;
let autonomy: { stopEverything: () => unknown; resume: () => unknown };
let runId = "";
const routed = vi.fn();

const record = (over: Partial<AgentRunRecord>): AgentRunRecord => ({
  id: runId,
  graphId: "g",
  agentId: AGENT,
  agentName: "Shelf",
  goal: "sort the shelf",
  trigger: "chat",
  mode: "look",
  status: "running",
  phase: "act",
  input: {},
  steps: [],
  plannedBy: "fixed",
  rounds: 0,
  progress: { done: 0, total: 1, line: "Reading" },
  checks: [],
  report: "",
  evidence: [],
  files: [],
  usage: { steps: 0, modelCalls: 0, ms: 1 },
  startedAt: Date.now(),
  ...over,
});
/** A turn whose agent goes on after it, and the words of the reply. */
async function start(id: string) {
  runId = id;
  store.put(record({}));
  return chat.say("sort my shelf quietly");
}

beforeAll(async () => {
  chat = await openChat("friday-agents-late-");
  const router = await import("../../src/lib/friday/brain/agent-router");
  routed.mockImplementation(async (prompt: string) =>
    /shelf/.test(prompt)
      ? [
          {
            id: AGENT,
            name: "Shelf",
            ok: true,
            running: true,
            untrusted: true,
            detail: "still at work (Reading)",
            value: { status: "running", now: "Reading" },
            runId,
          },
        ]
      : [],
  );
  vi.spyOn(router, "routeAgents").mockImplementation(routed);
  store = (await import("../../src/lib/friday/self/agent-run-store")).agentRuns;
  autonomy = (await import("../../src/lib/friday/self/autonomy")).autonomy;
}, 90_000);
afterAll(() => chat?.close());

describe("an agent that outlives its turn", () => {
  it("tells its end by itself, in the chat it was asked in", async () => {
    const reply = await start("late-1");
    expect(reply).not.toContain("3 boxes");
    store.put(record({ status: "done", report: "3 boxes are sorted.", endedAt: Date.now() }));
    await chat.told(/^Shelf is done: 3 boxes are sorted\.$/);
    // Once: a later change of the record says nothing more.
    const said = chat.brain.state.messages.length;
    store.put(record({ status: "done", report: "3 boxes are sorted.", files: ["a"] }));
    expect(chat.brain.state.messages).toHaveLength(said);
  }, 60_000);

  it("a private end is named and not told", async () => {
    await start("late-2");
    store.put(record({ status: "done", report: "salary 50000", private: true }));
    await chat.told(/Its report is private/);
    expect(chat.last().text).not.toContain("50000");
  }, 60_000);

  it("a list it has to show then brings its button", async () => {
    await start("late-3");
    store.put(
      record({
        status: "waiting",
        waiting: {
          reason: "approval",
          question: "Move 2 boxes?",
          lines: ["box a", "box b"],
          steps: ["do"],
          hash: "h",
        },
      }),
    );
    await chat.told(/Shelf needs you: Move 2 boxes\?\nbox a\nbox b\nSay yes and I do it\./);
    await chat.until(() =>
      expect(chat.offers()).toMatchObject([
        { label: "Shelf", prompt: "Move 2 boxes?", args: { would_do: "box a\nbox b" } },
      ]),
    );
    // The list is over (another window answered it): the button says so and starts nothing.
    store.put(record({ status: "done", report: "Nothing was moved." }));
    const { runId: bubble } = chat.last();
    await chat.brain.runOffer(bubble!, chat.offers()[0]!.key);
    expect(chat.brain.state.turnExtras[bubble!]!.offers).toMatchObject([
      { state: "failed", note: expect.stringMatching(/no longer waits/) },
    ]);
  }, 60_000);

  it("Stop everything ends it silently", async () => {
    await start("late-4");
    const said = chat.brain.state.messages.length;
    await autonomy.stopEverything();
    store.put(record({ status: "cancelled", report: "" }));
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(chat.brain.state.messages).toHaveLength(said);
    autonomy.resume();
  }, 60_000);
});
