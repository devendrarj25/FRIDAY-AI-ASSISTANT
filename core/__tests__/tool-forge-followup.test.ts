/**
 * A tool written or changed from chat reports back once, in that chat, with its summary or its plain error; a second
 * request while one is being written is refused, and one that only waits for approval blocks nothing. The forge is a
 * fake: no model, no sandbox, no desktop.
 */
import { beforeEach, expect, it, vi } from "vitest";

type Run = import("../../src/lib/friday/brain/tool-forge").ToolForgeRun;
const forge = vi.hoisted(() => ({
  running: false,
  specs: [] as Record<string, unknown>[],
  listeners: new Set<() => void>(),
  finish: (_run: unknown) => undefined as void,
}));
vi.mock("../../src/lib/friday/brain/tool-forge", async (original) => ({
  ...(await original<typeof import("../../src/lib/friday/brain/tool-forge")>()),
  forgeTool: vi.fn((spec: Record<string, unknown>) => {
    forge.specs.push(spec);
    forge.running = true;
    for (const fn of forge.listeners) fn();
    return new Promise((resolve) => {
      forge.finish = (run) => {
        forge.running = false;
        resolve(run);
      };
    });
  }),
  toolForgeStore: {
    get: () => null,
    list: () => [],
    running: () => forge.running,
    subscribe: (fn: () => void) => {
      forge.listeners.add(fn);
      return () => forge.listeners.delete(fn);
    },
  },
}));

const { defaultHost } = await import("../../src/lib/friday/brain/tool-manager");
const { brain } = await import("../../src/lib/friday/brain-engine");
const inner = brain as unknown as {
  state: { messages: { role: string; text: string; runId?: string }[]; activeRunId: string | null };
};
const run = (over: Partial<Run>): Run => ({
  id: "f",
  goal: "count words",
  stage: "done",
  attempts: 1,
  pipeline: null,
  toolId: null,
  log: [],
  ...over,
});
const said = () => inner.state.messages.filter((m) => m.role === "friday").map((m) => m.text);

beforeEach(() => {
  forge.specs.length = 0;
  inner.state.activeRunId = null;
  inner.state.messages = [{ role: "user", text: "create a tool", runId: "run-1" }];
});

it("says the summary once, in the chat that asked", async () => {
  expect((await defaultHost.create({ goal: "count words" }, { runId: "run-1" })).ok).toBe(true);
  const second = await defaultHost.create({ goal: "count lines" }, { runId: "run-1" });
  expect(second.ok).toBe(false);
  expect(second.detail).toMatch(/still being written/);
  expect(forge.specs).toEqual([
    { tree: "tools", goal: "count words", origin: "chat:run-1" },
  ]);
  forge.finish(run({ summary: "Word Counter is installed. On: count." }));
  await vi.waitFor(() => expect(said()).toEqual(["Word Counter is installed. On: count."]));
});

it("says the plain error, and a change names the tool it changes", async () => {
  const tool = { id: "tools/custom/csv", name: "CSV Cleaner" } as never;
  expect((await defaultHost.edit!(tool, "keep the header", { runId: "run-1" })).ok).toBe(true);
  expect(forge.specs[0]).toEqual({
    tree: "tools",
    goal: "keep the header",
    change: "keep the header",
    repairOf: { id: "tools/custom/csv" },
    origin: "chat:run-1",
  });
  forge.finish(run({ stage: "failed", error: "the coder model did not answer" }));
  await vi.waitFor(() =>
    expect(said()).toEqual([
      "The new version of CSV Cleaner was not installed: the coder model did not answer",
    ]),
  );
});

it("a draft that only waits for approval does not block the next one", async () => {
  await defaultHost.create({ goal: "count words" }, { runId: "run-1" });
  forge.running = false;
  expect((await defaultHost.create({ goal: "count lines" }, { runId: "run-1" })).ok).toBe(true);
  expect(forge.specs).toHaveLength(2);
});
