/**
 * Agents on the task graph: several at once beside the queue, pause, cancel, the owner's yes, Stop everything, a restart,
 * one agent working for another, and one row in the run log for each run.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import type { AgentItem, AgentSpec } from "../../src/lib/friday/agent-runtime";
import type { AgentDoors } from "../../src/lib/friday/self/agent-host";
import { agentMemory, resetAgentMemory } from "../../src/lib/friday/self/agent-memory";
import {
  agentRuns,
  resetAgentRuns,
  type AgentRunRecord,
} from "../../src/lib/friday/self/agent-run-store";
import {
  approveAgentRun,
  cancelAgentRun,
  declineAgentRun,
  answerAgentRun,
  onAgentRunFinished,
  pauseAgentRun,
  resetAgentTasks,
  resumeAgentRun,
  runAgentAsTool,
  setAgentDoors,
  startAgentRun,
  waitForAgentRun,
} from "../../src/lib/friday/self/agent-task";
import { autonomy } from "../../src/lib/friday/self/autonomy";
import { taskGraph } from "../../src/lib/friday/self/task-graph";
import type { ToolPackManifest } from "../../src/lib/friday/brain/tool-forge";

const require = createRequire(import.meta.url);
const { readSpec } = require("../../electron/agent-spec.cjs") as {
  readSpec: (manifest: unknown, options?: { hasCode?: boolean }) => { spec: AgentSpec };
};

const KIT = "tools/filesystem/kit";
const kit = (): ToolPackManifest =>
  ({
    id: KIT,
    name: "Kit",
    description: "files",
    category: "filesystem",
    permissions: [],
    risk: "write",
    inputs: [],
    enabled: true,
    keywords: [],
    actions: [
      { name: "find", summary: "find", risk: "safe", effectiveRisk: "safe", enabled: true },
      { name: "drop", summary: "drop", risk: "write", effectiveRisk: "write", enabled: true },
      { name: "wipe", summary: "wipe", risk: "exec", effectiveRisk: "exec", enabled: false },
    ].map((action) => ({
      ...action,
      default: "on",
      sensitive: false,
      keywords: [],
      params: {
        type: "object",
        properties: { folder: { type: "string" }, paths: { type: "array" } },
      },
    })),
  }) as unknown as ToolPackManifest;

const agent = (slug: string, manifest: object, extra: Partial<AgentItem> = {}): AgentItem => ({
  id: `agents/system/${slug}`,
  name: slug.replace(/-/g, " "),
  risk: "safe",
  enabled: true,
  origin: "app",
  runnable: true,
  spec: readSpec({ schema: 2, goal: "test", tools: [KIT], ...manifest }).spec,
  ...extra,
});
const LOOK = { plan: [{ id: "a", use: `${KIT}#find`, title: "Find" }] };
const CHANGE = {
  plan: [
    { id: "a", use: `${KIT}#find`, title: "Find", args: { folder: "{{input.folder}}" } },
    {
      id: "b",
      use: `${KIT}#drop`,
      title: "Drop",
      args: { paths: "{{steps.a.files}}" },
      after: ["a"],
    },
  ],
};

let calls: { action: string; args: Record<string, unknown> }[] = [];
let items: AgentItem[] = [];
let answer: (action: string) => Promise<object> | object;
let doors: Partial<AgentDoors>;
const rows: Record<string, unknown>[] = [];
const stored = new Map<string, string>();
const until = async (test: () => boolean) => {
  for (let i = 0; i < 400 && !test(); i += 1)
    await new Promise((resolve) => setTimeout(resolve, 5));
  expect(test()).toBe(true);
};
const run = (id: string | undefined) => agentRuns.get(id!) as AgentRunRecord;
const start = async (slug: string, extra: object = {}) => {
  const started = await startAgentRun({
    agentId: `agents/system/${slug}`,
    goal: "tidy up",
    trigger: "page",
    ...extra,
  });
  expect(started).toMatchObject({ ok: true });
  return started.runId!;
};

beforeEach(() => {
  resetAgentRuns();
  resetAgentTasks();
  resetAgentMemory();
  autonomy.update({ halted: false });
  calls = [];
  rows.length = 0;
  items = [agent("finder", LOOK), agent("cleaner", CHANGE)];
  answer = (action) => ({
    ok: true,
    value: action === "find" ? { files: ["/x/a", "/x/b"], text: "2 files" } : { text: "dropped" },
  });
  doors = {};
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => void stored.set(key, value),
      removeItem: (key: string) => void stored.delete(key),
    },
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    friday: {
      isDesktop: true,
      listAgents: async () => ({ ok: true, agents: items }),
      recordAgentRun: async (row: Record<string, unknown>) => {
        rows.push(row);
        return { ok: true };
      },
    },
  });
  setAgentDoors(
    () =>
      ({
        agents: async () => items,
        listTools: async () => [kit()],
        invokeTool: async (_id: string, input: Record<string, unknown>) => {
          const { action, ...args } = input;
          calls.push({ action: String(action), args });
          return answer(String(action));
        },
        listSkills: async () => [],
        listModules: async () => [],
        listWorkflows: async () => [],
        plan: async () => ({ ok: false }),
        run: async () => ({ ok: false }),
        ...doors,
      }) as unknown as AgentDoors,
  );
});
afterEach(() => {
  setAgentDoors(null);
  vi.unstubAllGlobals();
});

describe("a run on the graph", () => {
  it("goes through its four steps and writes one row in the run log", async () => {
    const heard: string[] = [];
    const off = onAgentRunFinished((done) => heard.push(done.id));
    const id = await start("finder");
    const done = await waitForAgentRun(id, 5000);
    off();
    expect(done).toMatchObject({ status: "done", phase: "report", plannedBy: "fixed" });
    expect(done.report).toContain("2 files");
    expect(taskGraph.get(done.graphId)?.nodes.map((node) => node.title)).toEqual([
      "Plan",
      "Work",
      "Check",
      "Report",
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: "agents/system/finder", trigger: "page", ok: true });
    expect(heard).toEqual([id]);
    expect(agentMemory.recall("agents/system/finder")[0]?.line).toContain("2 files");
  });

  it("works beside another agent, three at the most", async () => {
    items = ["one", "two", "three", "four"].map((slug) => agent(slug, LOOK));
    let now = 0;
    let most = 0;
    answer = async () => {
      most = Math.max(most, (now += 1));
      await new Promise((resolve) => setTimeout(resolve, 30));
      now -= 1;
      return { ok: true, value: { text: "x" } };
    };
    const ids = await Promise.all(["one", "two", "three", "four"].map((slug) => start(slug)));
    await Promise.all(ids.map((id) => waitForAgentRun(id, 5000)));
    expect(most).toBe(3);
    expect(ids.map((id) => run(id).status)).toEqual(["done", "done", "done", "done"]);
  });

  it("does not wait behind a long task of the owner", async () => {
    let free = () => undefined as void;
    taskGraph.registerRunner("test-long", () => new Promise((resolve) => (free = () => resolve())));
    const long = taskGraph.submit("a long job", {
      nodes: [{ title: "Long", instruction: "x", kind: "test-long" }],
    });
    const done = await waitForAgentRun(await start("finder"), 5000);
    expect(done.status).toBe("done");
    expect(taskGraph.get(long.id)?.state).toBe("running");
    taskGraph.cancel(long.id);
    free();
  });

  it("refuses an agent that is off, unknown or incomplete, with the reason", async () => {
    items = [
      agent("off-one", LOOK, { enabled: false }),
      agent("bad-one", LOOK, { specErrors: ["it names no tool"] }),
    ];
    const ask = (agentId: string) => startAgentRun({ agentId, goal: "x", trigger: "chat" });
    expect(await ask("off-one")).toMatchObject({
      ok: false,
      error: expect.stringContaining("off"),
    });
    expect(await ask("bad-one")).toMatchObject({ error: expect.stringContaining("no tool") });
    expect(await ask("nobody")).toMatchObject({ error: expect.stringContaining("not on this PC") });
  });
});

describe("the owner's yes", () => {
  it("waits with the exact change, goes on after it, and asks main once", async () => {
    const approve = vi.fn(async () => ({ allowed: true }));
    doors = { approve };
    const id = await start("cleaner", { goal: "tidy up D:\\Work" });
    await waitForAgentRun(id, 5000);
    expect(run(id)).toMatchObject({
      status: "waiting",
      waiting: { reason: "approval", steps: ["b"] },
    });
    expect(taskGraph.get(run(id).graphId)?.state).toBe("paused");
    expect(calls).toEqual([{ action: "find", args: { folder: "D:\\Work" } }]);
    expect(approve).not.toHaveBeenCalled();
    expect(await approveAgentRun(id)).toEqual({ ok: true });
    const done = await waitForAgentRun(id, 5000);
    expect(done.status).toBe("done");
    expect(approve).toHaveBeenCalledTimes(1);
    expect(calls[1]).toEqual({ action: "drop", args: { paths: ["/x/a", "/x/b"] } });
    expect(await approveAgentRun(id)).toMatchObject({ ok: false });
  });

  it("changes nothing after a no and keeps what was found", async () => {
    const id = await start("cleaner");
    await waitForAgentRun(id, 5000);
    await declineAgentRun(id);
    const done = await waitForAgentRun(id, 5000);
    expect(calls).toHaveLength(1);
    expect(done).toMatchObject({ status: "partial" });
    expect(done.report).toContain("2 files");
    expect(done.report).toContain("you said no");
    expect(rows[0]).toMatchObject({ ok: false, failure: "denied" });
  });

  it("an agent with code of its own: the list, a part of it ticked, one call bound to it", async () => {
    const seen: { input: object; options: object }[] = [];
    items = [
      {
        ...agent("sweeper", {}, { risk: "write" }),
        spec: readSpec({ name: "sweeper" }, { hasCode: true }).spec,
      },
    ];
    doors = {
      plan: async () => ({
        ok: true,
        planHash: "h1",
        value: { ok: true, actionable: true, candidates: [{ path: "/x/a" }, { path: "/x/b" }] },
      }),
      run: async (_id, input = {}, options = {}) => {
        seen.push({ input, options });
        return { ok: true, value: { deleted: ["b"], undo: { id: "u1", count: 1 } } };
      },
    };
    const id = await start("sweeper");
    await waitForAgentRun(id, 5000);
    expect(run(id).waiting).toMatchObject({ paths: ["/x/a", "/x/b"], lines: ["/x/a", "/x/b"] });
    expect(await approveAgentRun(id, { only: ["/etc/passwd"] })).toMatchObject({ ok: false });
    await approveAgentRun(id, { only: ["/x/b"] });
    const done = await waitForAgentRun(id, 5000);
    expect(done).toMatchObject({ status: "done", undo: { id: "u1", count: 1 } });
    expect(seen).toEqual([
      {
        input: { dryRun: false },
        options: { trigger: "page", partOf: id, planHash: "h1", only: ["/x/b"] },
      },
    ]);
  });

  it("goes on with the folder it asked for", async () => {
    items = [agent("asker", { ...CHANGE, folders: { ask: true } })];
    const id = await start("asker");
    await waitForAgentRun(id, 5000);
    expect(run(id).waiting).toMatchObject({ reason: "input", field: "folder" });
    await answerAgentRun(id, { folder: "/tenders" });
    await waitForAgentRun(id, 5000);
    expect(calls[0]?.args).toEqual({ folder: "/tenders" });
  });

  it("the folder the owner chose for an agent is used when his words name none", async () => {
    agentMemory.choose("agents/system/cleaner", { folder: "/bills" });
    await waitForAgentRun(await start("cleaner"), 5000);
    await waitForAgentRun(await start("cleaner", { goal: "tidy up D:\\Work" }), 5000);
    expect(calls.map((call) => call.args["folder"])).toEqual(["/bills", "D:\\Work"]);
  });
});

describe("pause, cancel, stop, restart", () => {
  const TWO = {
    plan: [
      { id: "a", use: `${KIT}#find` },
      { id: "b", use: `${KIT}#find`, after: ["a"] },
    ],
  };
  /** The second call hangs until it is let go. */
  const hang = () => {
    let n = 0;
    let free: () => void = () => undefined;
    answer = () => {
      n += 1;
      if (n === 2)
        return new Promise((resolve) => (free = () => resolve({ ok: true, value: "late" })));
      return { ok: true, value: { text: `call ${n}` } };
    };
    return () => free();
  };

  it("pauses in the middle and goes on from the last finished step", async () => {
    items = [agent("two", TWO)];
    hang();
    const id = await start("two");
    await until(() => calls.length === 2);
    pauseAgentRun(id);
    await until(() => run(id).status === "paused");
    expect(run(id).steps.map((step) => step.state)).toEqual(["done", "pending"]);
    await resumeAgentRun(id);
    const done = await waitForAgentRun(id, 5000);
    expect(done.status).toBe("done");
    expect(calls).toHaveLength(3);
  });

  it("cancels for good", async () => {
    items = [agent("two", TWO)];
    hang();
    const id = await start("two");
    await until(() => calls.length === 2);
    cancelAgentRun(id);
    expect(run(id).status).toBe("cancelled");
    expect(await resumeAgentRun(id)).toMatchObject({ ok: false });
    expect(rows[0]).toMatchObject({ ok: false, failure: "cancelled" });
  });

  it("Stop everything parks it, and nothing starts until the owner goes on", async () => {
    items = [agent("two", TWO)];
    hang();
    const id = await start("two");
    await until(() => calls.length === 2);
    autonomy.stopEverything();
    await until(() => run(id).status === "paused");
    expect(await startAgentRun({ agentId: "two", goal: "x", trigger: "chat" })).toMatchObject({
      ok: false,
      error: expect.stringContaining("Stop everything"),
    });
    expect(await resumeAgentRun(id)).toMatchObject({ ok: false });
    autonomy.resume();
    await resumeAgentRun(id);
    expect((await waitForAgentRun(id, 5000)).status).toBe("done");
  });

  it("goes on after a restart from its record, without doing a finished step again", async () => {
    const id = await start("cleaner");
    await waitForAgentRun(id, 5000);
    // The app closes: only what is stored is left.
    resetAgentTasks();
    resetAgentRuns({ keepStored: true });
    expect(run(id)).toMatchObject({ status: "waiting" });
    doors = { approve: async () => ({ allowed: true }) };
    await approveAgentRun(id);
    expect((await waitForAgentRun(id, 5000)).status).toBe("done");
    expect(calls.map((call) => call.action)).toEqual(["find", "drop"]);
  });

  it("an agent that is off keeps working for the owner who started it, after a restart too, and nobody else gets through", async () => {
    const { spec } = readSpec({ name: "coder", risk: "write" }, { hasCode: true });
    const coded = agent("coder", {}, { enabled: false, kind: "code", risk: "write", spec });
    items = [coded];
    const asked: { id: string; allowDisabled: unknown }[] = [];
    const seen = (id: string, _input: unknown, options: { allowDisabled?: boolean } = {}) => {
      asked.push({ id, allowDisabled: options.allowDisabled });
      return options.allowDisabled
        ? { ok: true, value: { candidates: [{ path: "/x/a" }] }, planHash: "h" }
        : { ok: false, disabled: true, error: "Agent is disabled." };
    };
    doors = { plan: seen, run: seen } as unknown as Partial<AgentDoors>;
    expect(await startAgentRun({ agentId: coded.id, goal: "", trigger: "chat" })).toMatchObject({
      ok: false,
    });
    const id = await start("coder", { allowDisabled: true });
    await waitForAgentRun(id, 5000);
    expect(asked.length).toBeGreaterThan(0);
    expect(run(id).allowDisabled).toBe(true);
    expect(run(id).status).toBe("waiting");
    const before = asked.length;
    resetAgentTasks();
    resetAgentRuns({ keepStored: true });
    await approveAgentRun(id);
    await waitForAgentRun(id, 5000);
    expect(asked.length).toBeGreaterThan(before);
    expect(asked.every((call) => call.allowDisabled === true)).toBe(true);
    expect(run(id).error ?? "").not.toMatch(/disabled/);
  });

  it("a change that was under way when the app closed is never repeated", async () => {
    const base = await waitForAgentRun(await start("finder"), 5000);
    agentRuns.put({
      ...base,
      id: "agent-old",
      status: "running",
      steps: [
        { ...base.steps[0]!, state: "running", risk: "write" },
        { ...base.steps[0]!, id: "z", state: "running", risk: "safe" },
      ],
    });
    resetAgentRuns({ keepStored: true });
    expect(run("agent-old").status).toBe("interrupted");
    expect(run("agent-old").steps.map((step) => step.state)).toEqual(["unknown", "pending"]);
  });
});

describe("agents as tools", () => {
  it("gives the caller a result, and stops when the caller stops", async () => {
    const done = await runAgentAsTool("agents/system/finder", "x", { trigger: "chat" });
    expect(done).toMatchObject({ status: "done" });
    const stop = new AbortController();
    answer = () => new Promise(() => undefined);
    const work = runAgentAsTool("agents/system/finder", "x", {
      trigger: "chat",
      signal: stop.signal,
    });
    await until(() => calls.length === 2);
    stop.abort();
    expect((await work).status).toBe("cancelled");
  });

  it("an agent uses another one: that one only looks, and starts no third", async () => {
    items = [
      agent("lead", {
        tools: ["agents/system/helper"],
        plan: [{ id: "a", use: "agents/system/helper", args: { goal: "tidy" }, title: "Ask" }],
      }),
      agent("helper", {
        tools: [KIT, "agents/system/lead"],
        plan: [...CHANGE.plan, { id: "c", use: "agents/system/lead", args: { goal: "x" } }],
      }),
    ];
    const done = await runAgentAsTool("agents/system/lead", "tidy", { trigger: "chat" });
    expect(done.status).toBe("done");
    expect(calls.map((call) => call.action)).toEqual(["find"]);
    const helper = agentRuns.list().find((row) => row.agentId.endsWith("/helper"))!;
    expect(helper.trigger).toBe("agent");
    expect(helper.steps.find((step) => step.id === "c")?.detail).toContain("no third");
  });
});
