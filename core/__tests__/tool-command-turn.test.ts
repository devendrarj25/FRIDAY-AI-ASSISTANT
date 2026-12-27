/**
 * A tool command through the whole turn: `brain.send` with the real handlers in their real order (queue, runtime,
 * doctor, models, Install Manager, desktop, long task, baseline, confirmation, Core Brain) and a fake desktop bridge
 * under them. It proves who answers, what was changed on the bridge, and that no model is needed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const WEATHER = "tools/knowledge/weather";
const CLIP = "tools/automation/clipboard-manager";
const CSV = "tools/custom/csv-cleaner";
const action = (name: string, extra: Record<string, unknown> = {}) => ({
  name,
  summary: `${name} summary`,
  risk: "safe",
  effectiveRisk: "safe",
  default: "on",
  sensitive: false,
  enabled: true,
  keywords: [name],
  ...extra,
});
const tool = (
  id: string,
  name: string,
  origin: string,
  actions: unknown[],
  keywords: string[],
) => ({
  id,
  name,
  description: name,
  category: id.split("/")[1],
  permissions: [],
  risk: "safe",
  inputs: [],
  enabled: true,
  origin,
  keywords,
  actions,
});
const catalog = () => [
  tool(
    WEATHER,
    "Weather",
    "app",
    [action("current"), action("forecast", { enabled: false })],
    ["weather", "mausam"],
  ),
  tool(CLIP, "Clipboard", "app", [action("read"), action("history")], ["clipboard"]),
  tool(CSV, "CSV Cleaner", "workspace", [action("run", { enabled: false })], ["csv"]),
];

const calls: [string, unknown?][] = [];
const sent: Record<string, unknown>[] = [];
const noop = () => () => undefined;
const globals = globalThis as unknown as Record<string, unknown>;
globals["window"] ??= globalThis;
for (const name of ["addEventListener", "removeEventListener"]) globals[name] ??= () => undefined;
globals["friday"] = {
  isDesktop: true,
  sendChat: (request: Record<string, unknown>) => {
    sent.push(request);
    return String(request["requestId"]);
  },
  abortChat: () => undefined,
  onChatDelta: noop,
  onChatTool: noop,
  onChatDone: noop,
  onChatError: noop,
  listToolPacks: async () => ({ ok: true, tools: catalog() }),
  listCapabilities: async () => ({
    items: [],
    counts: {},
    scannedAt: 1,
    appRoot: null,
    workspaceRoot: null,
  }),
  setCapabilitiesEnabled: async (changes: { id: string }[]) => {
    calls.push(["switch", changes]);
    return { ok: true, applied: changes.map((c) => c.id), refused: [] };
  },
  toolHealth: async () => ({ ok: true, health: {} }),
  toolUsage: async () => ({
    ok: true,
    total: 1,
    today: 1,
    toolkits: {
      [WEATHER]: { runs: 1, ok: 1, okPct: 100, lastAt: Date.now(), avgMs: 1, actions: {} },
    },
    actions: {},
    reliability: {},
  }),
  toolRuns: async () => ({ ok: true, runs: [] }),
  verifyCapability: async (id: string) => {
    calls.push(["verify", id]);
    return { ok: true };
  },
  invokeToolPack: async (id: string, input: unknown) => {
    calls.push(["run", { id, input }]);
    return { ok: true, value: { text: "31 degrees and clear" }, ms: 3 };
  },
};

const { brain } = await import("../../src/lib/friday/brain-engine");
const { modelRegistry } = await import("../../src/lib/friday/model-registry");
const { autonomy } = await import("../../src/lib/friday/self/autonomy");
const { governance } = await import("../../src/lib/friday/self/governance");
const manager = await import("../../src/lib/friday/brain/tool-manager");
const { taskGraph } = await import("../../src/lib/friday/self/task-graph");

type Inner = {
  state: {
    runs: { state: string }[];
    messages: { role: string; text: string; runId?: string }[];
    activeRunId: string | null;
    approval: unknown;
    turnExtras: Record<string, { chips?: { prompt: string }[] }>;
  };
};
const inner = brain as unknown as Inner;

beforeEach(() => {
  calls.length = 0;
  sent.length = 0;
  autonomy.reset();
  governance.resetForTests();
  Object.assign(inner.state, {
    runs: [],
    messages: [],
    activeRunId: null,
    approval: null,
    turnExtras: {},
  });
  // No live model at all: whatever is answered here was answered without one.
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
});
afterEach(() => {
  brain.stop("all");
  vi.restoreAllMocks();
  autonomy.reset();
});

async function turn(line: string, surface: "chat" | "voice" = "chat"): Promise<string> {
  expect(brain.send(line, { routingSurface: surface, promptOrigin: "typed" }).accepted, line).toBe(
    true,
  );
  await vi.waitFor(() => expect(inner.state.activeRunId, line).toBeNull(), {
    timeout: 20_000,
    interval: 5,
  });
  const last = inner.state.messages[inner.state.messages.length - 1]!;
  expect(last.role, line).toBe("friday");
  return last.text;
}

describe("a question about the tools is answered by the tool manager", () => {
  it.each([
    ["what tools do you have", /^3 toolkit\(s\)/],
    ["how many tools do you have", /^3 toolkit\(s\)/],
    ["kitne tools hain", /^3 toolkit\(s\)/],
    ["tumhare paas kaun kaun se tools hain", /^3 toolkit\(s\)/],
    ["कितने टूल हैं", /^3 toolkit\(s\)/],
    ["kitne tools band hain", /Matching "off": 2 toolkit/],
    ["which tools are broken", /^No toolkit is broken or failing\./],
    ["which tools are missing", /^No toolkit is missing anything\./],
    ["kaun se tools kharab hain", /^No toolkit is broken or failing\./],
    ["why is the weather tool off", /^Weather is partly on/],
    ["is the clipboard tool on", /^Clipboard is on\./],
    ["weather tool kyun band hai", /^Weather is partly on/],
    ["what tools did you use today", /^1 tool run today/],
    ["aaj kaun sa tool use kiya", /^1 tool run today/],
    ["which tool failed last", /^No tool run failed/],
    ["is my new tool ready", /^No new tool is being written/],
    ["are my tools ok", /toolkits are ready/],
    ["check the weather tool", /^Weather is partly on/],
    ["fix my tools", /^No tool needs fixing\./],
  ])(
    "%s",
    async (line, want) => {
      const text = await turn(line);
      expect(text).toMatch(want);
      expect(calls).toEqual([]);
      expect(sent).toEqual([]);
    },
    30_000,
  );
});

describe("a tool command is carried out by the tool manager, not by the desktop or a confirmation", () => {
  it("switches on and off in all three ways of speaking, and starts no desktop task", async () => {
    const submit = vi.spyOn(taskGraph, "submit");
    for (const [line, enabled, want] of [
      ["weather tool chalu karo", true, /Turning on Weather: done/],
      ["मौसम टूल चालू करो", true, /Turning on Weather: done/],
      ["clipboard tool band kar do", false, /Turning off Clipboard: done/],
      ["क्लिपबोर्ड टूल बंद कर दो", false, /Turning off Clipboard: done/],
      ["turn off the clipboard tool", false, /Turning off Clipboard: done/],
    ] as const) {
      calls.length = 0;
      expect(await turn(line), line).toMatch(want);
      const changes = calls.flatMap(([, changes]) => changes as { enabled: boolean }[]);
      expect(changes.length, line).toBeGreaterThan(0);
      expect(
        changes.every((c) => c.enabled === enabled),
        line,
      ).toBe(true);
    }
    expect(submit).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
  }, 60_000);

  it("removing files one approval instead of a confirmation that leads nowhere", async () => {
    vi.spyOn(manager.defaultHost, "gate").mockResolvedValue({ state: "waiting", detail: "" });
    for (const line of ["csv cleaner tool hata do", "remove the csv cleaner tool"])
      expect(await turn(line), line).toMatch(/Removing CSV Cleaner: this waits for your approval/);
    expect(calls).toEqual([]);
  }, 30_000);

  it("creates with the owner's own words before any other reading of them", async () => {
    const create = vi
      .spyOn(manager.defaultHost, "create")
      .mockResolvedValue({ ok: true, detail: "started" });
    for (const line of [
      "build me a tool to number Subtitle Lines",
      "create a tool for number Subtitle Lines",
      "can you create a tool that number Subtitle Lines",
    ]) {
      create.mockClear();
      expect(await turn(line), line).toMatch(/It is NOT installed yet/);
      expect(create.mock.calls[0]![0], line).toEqual({ goal: "number Subtitle Lines" });
      // The run it came from travels along, so the finished tool is announced in this chat.
      expect(create.mock.calls[0]![1], line).toEqual({
        runId: inner.state.messages[inner.state.messages.length - 1]!.runId,
      });
    }
  }, 30_000);

  it("a tool that was run answers with its output when no model is reachable", async () => {
    expect(await turn("run the weather tool current")).toMatch(/31 degrees and clear/);
    expect(calls).toEqual([["run", { id: WEATHER, input: { action: "current" } }]]);
  }, 30_000);

  it("offers its next step as a chip on that reply", async () => {
    await turn("why is the csv cleaner tool off");
    const run = inner.state.messages[inner.state.messages.length - 1]!.runId!;
    expect(inner.state.turnExtras[run]?.chips?.[0]?.prompt).toBe("turn on the CSV Cleaner tool");
  }, 30_000);

  it("says a short line by voice", async () => {
    const text = await turn("what tools do you have", "voice");
    expect(text).toMatch(/^3 toolkit\(s\)/);
    expect(text).not.toContain("\n");
    expect(text.length).toBeLessThanOrEqual(260);
  }, 30_000);
});

describe("everything else keeps its own handler", () => {
  it("an app whose name ends in tool is still started on the desktop", async () => {
    const submit = vi
      .spyOn(taskGraph, "submit")
      .mockReturnValue({ id: "g1", position: 1, queued: false } as never);
    expect(await turn("snipping tool chalao")).toMatch(/^Shuru kar diya, 1 step/);
    expect(submit).toHaveBeenCalledTimes(1);
    expect(calls).toEqual([]);
  }, 30_000);

  it("installed programs stay the Install Manager's answer", async () => {
    expect(await turn("what packages and tools are installed")).not.toMatch(/toolkit\(s\)/);
    expect(await turn("which tools are installed")).not.toMatch(/toolkit\(s\)/);
  }, 30_000);

  it("a turn that was stopped while the manager worked says nothing", async () => {
    let open: (value: unknown) => void = () => undefined;
    vi.spyOn(manager.defaultHost, "list").mockReturnValue(
      new Promise((resolve) => (open = resolve)) as never,
    );
    brain.send("what tools do you have", { promptOrigin: "typed" });
    await vi.waitFor(() => expect(manager.defaultHost.list).toHaveBeenCalled(), {
      timeout: 20_000,
    });
    brain.stop("all");
    const before = inner.state.messages.length;
    open([]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(inner.state.messages).toHaveLength(before);
  }, 30_000);
});

describe("what finishes later is said once, in the chat it was asked in", () => {
  it("waits for a running turn, and stays out of another chat", () => {
    inner.state.messages = [{ role: "user", text: "create a tool", runId: "run-1" }];
    inner.state.activeRunId = "run-2";
    brain.followUp("Counter is installed.", { label: "The new tool", ok: true, runId: "run-1" });
    expect(inner.state.messages).toHaveLength(1);
    inner.state.activeRunId = null;
    (brain as unknown as { emit: (persist?: boolean) => void }).emit(false);
    expect(inner.state.messages.map((m) => m.text)).toEqual([
      "create a tool",
      "Counter is installed.",
    ]);
    (brain as unknown as { emit: (persist?: boolean) => void }).emit(false);
    expect(inner.state.messages).toHaveLength(2);
    brain.followUp("Counter is installed.", { label: "The new tool", ok: true, runId: "gone" });
    expect(inner.state.messages).toHaveLength(2);
  });
});
