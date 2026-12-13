/**
 * A desktop graph step that is paused or aborted while its kernel task is still running must never start a second
 * kernel task when it resumes: the late result is adopted (or cancelled with the graph), the node idempotency key
 * goes to the kernel as `idempotency_key`, and a failed approve call keeps the waiting task so the next attempt
 * adopts it. `kernelApi.tasks.startedIds()` lists the kernel tasks seen and not finished. No kernel runs: the bridge
 * is a fake.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import kernelApi from "../../src/lib/friday/kernel-api";
import { autonomy } from "../../src/lib/friday/self/autonomy";
import { ledger } from "../../src/lib/friday/self/task-ledger";
import {
  resetTaskGraphStore,
  taskGraph,
  type Checkpoint,
} from "../../src/lib/friday/self/task-graph";
import type { KernelStepResult, KernelTask } from "../../src/lib/friday/kernel-api";
import {
  configureTaskRunners,
  mapKernelOutcome,
  registerTaskRunners,
  type KernelTaskOutcome,
} from "../../src/lib/friday/self/task-runners";

const taught = vi.hoisted(() => ({ calls: [] as Array<{ promptAuthor: string }> }));
vi.mock("../../src/lib/friday/self/runbooks", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/lib/friday/self/runbooks")>();
  return {
    ...actual,
    learnFromDesktopRun: (run: { promptAuthor: string }, ...rest: unknown[]) => {
      taught.calls.push(run);
      return (actual.learnFromDesktopRun as (...args: unknown[]) => unknown)(run, ...rest);
    },
  };
});
vi.mock("../../src/lib/friday/self/computer-use", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/lib/friday/self/computer-use")>();
  return {
    ...actual,
    runComputerUse: async () => ({
      ok: true,
      needsOwner: false,
      summary: "done",
      evidence: [{ evidenceId: "e1", done: "launch Notepad", checked: true, postcondition: "" }],
    }),
  };
});

const g = globalThis as unknown as { window?: { friday?: Record<string, unknown> } };
g.window ??= globalThis as never;

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
async function until(check: () => boolean, ms = 1500): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return;
    await tick();
  }
}

const WAITING = {
  done: false,
  state: "waiting-approval",
  taskId: "k-1",
  results: [],
  events: 4,
  pendingApproval: { stepId: "s2", tool: "fs.write", risk: "write", args: { path: "notes.txt" } },
};
const DONE = {
  done: true,
  state: "done",
  taskId: "k-1",
  results: [{ stepId: "s1" }, { stepId: "s2" }],
  events: 6,
};

type Outcome = Record<string, unknown>;
let runCalls: Array<[string, string[] | undefined, Record<string, unknown> | undefined]> = [];
let approveCalls: Array<[string, string, boolean]> = [];
let cancelCalls: string[] = [];
let release: (outcome: Outcome) => void = () => undefined;
/** Replies the fake kernel answers at once, in order, before it goes back to answering late. */
let queued: Array<Outcome | null> = [];
/** What the fake task list answers for a re-check, and how often the runner asked and waited. */
let listReply: () => Promise<unknown> = async () => ({ tasks: [] });
let listCalls = 0;
let waits: number[] = [];
let recheckWait: (ms: number, signal: AbortSignal) => Promise<void> = async (ms) => {
  waits.push(ms);
};
let approveReply: () => Promise<unknown> = async () => ({ ok: true, resumed: true, ...DONE });

beforeEach(() => {
  resetTaskGraphStore();
  autonomy.reset();
  for (const graph of taskGraph.list()) taskGraph.cancel(graph.id);
  taskGraph.clearFinished();
  runCalls = [];
  approveCalls = [];
  cancelCalls = [];
  queued = [];
  listCalls = 0;
  waits = [];
  listReply = async () => ({ tasks: [] });
  recheckWait = async (ms) => {
    waits.push(ms);
  };
  approveReply = async () => ({ ok: true, resumed: true, ...DONE });
  g.window!.friday = {};
  // The kernel run answers late: it resolves only when the test says so.
  vi.spyOn(kernelApi.tasks, "run").mockImplementation(((
    goal: string,
    modelIds?: string[],
    options?: Record<string, unknown>,
  ) => {
    runCalls.push([goal, modelIds, options]);
    if (queued.length) return Promise.resolve(queued.shift() as Outcome | null);
    return new Promise<Outcome>((resolve) => {
      release = resolve;
    });
  }) as never);
  vi.spyOn(kernelApi.tasks, "approve").mockImplementation((async (
    taskId: string,
    stepId: string,
    allow: boolean,
  ) => {
    approveCalls.push([taskId, stepId, allow]);
    return approveReply();
  }) as never);
  vi.spyOn(kernelApi.tasks, "cancel").mockImplementation((async (taskId: string) => {
    cancelCalls.push(taskId);
    return { ok: true, taskId, state: "cancelled" };
  }) as never);
  vi.spyOn(kernelApi.tasks, "pending").mockResolvedValue({ tasks: [] } as never);
  vi.spyOn(kernelApi.tasks, "list").mockImplementation((async () => {
    listCalls += 1;
    return listReply();
  }) as never);
  configureTaskRunners({
    approvalWaitMs: 60_000,
    recheckWait: (ms, signal) => recheckWait(ms, signal),
  });
  registerTaskRunners();
});

afterEach(() => {
  for (const row of [...ledger.getSnapshot().approvals]) ledger.answerApproval(row.taskId, false);
  for (const graph of taskGraph.list()) taskGraph.cancel(graph.id);
  autonomy.reset();
  vi.restoreAllMocks();
  delete g.window!.friday;
});

const submit = () =>
  taskGraph.submit("Send the report to the team", {
    nodes: [{ title: "send report", instruction: "send the report" }],
  });

describe("one kernel task per node across a pause and a resume", () => {
  it("starts one kernel task per node across abort and resume, and adopts the late result", async () => {
    const { id } = submit();
    await until(() => runCalls.length === 1);
    taskGraph.pause(id);
    await until(() => taskGraph.get(id)?.nodes[0]?.state === "paused");
    release(DONE);
    await tick();
    taskGraph.resume(id);
    await until(() => taskGraph.get(id)?.state === "completed");
    expect(runCalls).toHaveLength(1);
    const node = taskGraph.get(id)!.nodes[0]!;
    expect(["completed", "verified"]).toContain(node.state);
    expect(node.checkpoint?.kernelTaskId).toBe("k-1");
    expect(node.checkpoint?.checked).toBe(true);
  });

  it("a resume before the late answer waits on the same run instead of starting another", async () => {
    const { id } = submit();
    await until(() => runCalls.length === 1);
    taskGraph.pause(id);
    await until(() => taskGraph.get(id)?.nodes[0]?.state === "paused");
    taskGraph.resume(id);
    await tick();
    expect(runCalls).toHaveLength(1);
    release(DONE);
    await until(() => taskGraph.get(id)?.state === "completed");
    expect(runCalls).toHaveLength(1);
  });

  it("adopts the late task: a late approval gate is recorded on the node and asked again on resume", async () => {
    const { id } = submit();
    await until(() => runCalls.length === 1);
    taskGraph.pause(id);
    await until(() => taskGraph.get(id)?.nodes[0]?.state === "paused");
    release(WAITING);
    await until(() => taskGraph.get(id)?.nodes[0]?.checkpoint?.kernelTaskId === "k-1");
    expect(taskGraph.get(id)!.nodes[0]!.checkpoint?.pendingApproval?.stepId).toBe("s2");
    taskGraph.resume(id);
    await until(() => ledger.getSnapshot().approvals.length > 0);
    expect(runCalls).toHaveLength(1);
    ledger.answerApproval(ledger.getSnapshot().approvals[0]!.taskId, true);
    await until(() => taskGraph.get(id)?.state === "completed");
    expect(approveCalls).toEqual([["k-1", "s2", true]]);
    expect(runCalls).toHaveLength(1);
  });

  it("cancels the late task when the graph was cancelled meanwhile, but not one that already finished", async () => {
    const first = submit();
    await until(() => runCalls.length === 1);
    taskGraph.pause(first.id);
    await until(() => taskGraph.get(first.id)?.nodes[0]?.state === "paused");
    taskGraph.cancel(first.id);
    release({ done: false, state: "running", taskId: "k-late" });
    await until(() => cancelCalls.length > 0);
    expect(cancelCalls).toEqual(["k-late"]);

    cancelCalls = [];
    runCalls = [];
    const second = submit();
    await until(() => runCalls.length === 1);
    taskGraph.cancel(second.id);
    release(DONE);
    await tick();
    await tick();
    expect(cancelCalls).toEqual([]);
  });
});

describe("a failed approve call keeps the waiting kernel task", () => {
  it("keeps kernelTaskId and pendingApproval when approve fails, and the next attempt adopts that task", async () => {
    approveReply = async () => null;
    const { id } = submit();
    await until(() => runCalls.length === 1);
    release(WAITING);
    await until(() => ledger.getSnapshot().approvals.length > 0);
    ledger.answerApproval(ledger.getSnapshot().approvals[0]!.taskId, true);
    await until(() => approveCalls.length === 1);
    await until(() => taskGraph.get(id)?.nodes[0]?.state !== "running");
    const node = taskGraph.get(id)!.nodes[0]!;
    expect(node.checkpoint?.kernelTaskId).toBe("k-1");
    expect(node.checkpoint?.pendingApproval?.stepId).toBe("s2");
    expect(node.state).not.toBe("completed");

    // The next attempt adopts the waiting task: no second run, the same step is asked again.
    approveReply = async () => ({ ok: true, resumed: true, ...DONE });
    taskGraph.resume(id);
    await until(() => ledger.getSnapshot().approvals.length > 0);
    ledger.answerApproval(ledger.getSnapshot().approvals[0]!.taskId, true);
    await until(() => taskGraph.get(id)?.state === "completed");
    expect(runCalls).toHaveLength(1);
    expect(approveCalls).toEqual([
      ["k-1", "s2", true],
      ["k-1", "s2", true],
    ]);
  });
});

describe("the node idempotency key reaches the kernel", () => {
  it("tasks.run is called with the node idempotencyKey", async () => {
    const { id } = submit();
    await until(() => runCalls.length === 1);
    const node = taskGraph.get(id)!.nodes[0]!;
    expect(runCalls[0]![2]).toEqual({ idempotencyKey: `${node.id}:a1` });
  });

  it("kernel-api sends it as idempotency_key and omits it when none is given", async () => {
    vi.restoreAllMocks();
    const calls: Array<[string, Record<string, unknown> | undefined]> = [];
    g.window!.friday = {
      kernel: async (method: string, params?: Record<string, unknown>) => {
        calls.push([method, params]);
        return { done: true, state: "done", taskId: "k-9" };
      },
    };
    await kernelApi.tasks.run("do it", undefined, { idempotencyKey: "g:1:t" });
    await kernelApi.tasks.run("do it again", undefined, { priority: 1 });
    expect(calls[0]![1]).toMatchObject({ goal: "do it", idempotency_key: "g:1:t" });
    expect(calls[0]![1]).not.toHaveProperty("idempotencyKey");
    expect(calls[1]![1]).not.toHaveProperty("idempotency_key");
    expect(calls[1]![1]).toMatchObject({ priority: 1 });
  });
});

describe("one idempotency key per attempt", () => {
  it("a resume of the same attempt keeps its key", async () => {
    const { id } = submit();
    await until(() => runCalls.length === 1);
    taskGraph.pause(id);
    await until(() => taskGraph.get(id)?.nodes[0]?.state === "paused");
    release(WAITING);
    await until(() => taskGraph.get(id)?.nodes[0]?.checkpoint?.kernelTaskId === "k-1");
    taskGraph.resume(id);
    await until(() => ledger.getSnapshot().approvals.length > 0);
    expect(runCalls).toHaveLength(1);
    expect(runCalls[0]![2]).toEqual({ idempotencyKey: `${taskGraph.get(id)!.nodes[0]!.id}:a1` });
  });

  it("a retry after a failed kernel task gets a new key", async () => {
    vi.useFakeTimers();
    try {
      queued = [
        { done: false, state: "failed", taskId: "k-1", error: "tool exploded" },
        { ...DONE, taskId: "k-2" },
      ];
      const { id } = taskGraph.submit("Check the report", {
        maxAttempts: 3,
        nodes: [{ title: "check report", instruction: "check the report" }],
      });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(runCalls).toHaveLength(2);
      const keys = runCalls.map((call) => call[2]?.["idempotencyKey"]);
      const nodeId = taskGraph.get(id)!.nodes[0]!.id;
      expect(keys).toEqual([`${nodeId}:a1`, `${nodeId}:a2`]);
      expect(taskGraph.get(id)!.state).toBe("completed");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("an existing task answered for the same key starts nothing", () => {
  it("a done task is adopted and a still-running one is waited for, with no second kernel task", async () => {
    queued = [{ ...DONE, existing: true }];
    const done = submit();
    await until(() => taskGraph.get(done.id)?.state === "completed");
    expect(runCalls).toHaveLength(1);

    runCalls = [];
    queued = [{ done: false, state: "running", taskId: "k-7", existing: true }];
    const running = submit();
    await until(() => taskGraph.get(running.id)?.nodes[0]?.state === "waiting");
    expect(runCalls).toHaveLength(1);
    const node = taskGraph.get(running.id)!.nodes[0]!;
    expect(node.state).toBe("waiting");
    expect(node.checkpoint?.kernelTaskId).toBe("k-7");
    expect(node.checkpoint?.checked).toBe(false);
    expect(node.checkpoint?.result).toMatch(/still working/);
    expect(node.error).toBeUndefined();
    expect(approveCalls).toEqual([]);
    expect(cancelCalls).toEqual([]);
  });

  it("kernel-api passes existing and state through and records the task as started", async () => {
    vi.restoreAllMocks();
    g.window!.friday = {
      kernel: async () => ({ done: false, state: "running", taskId: "k-8", existing: true }),
    };
    const reply = await kernelApi.tasks.run("again", undefined, { idempotencyKey: "n:a1" });
    expect(reply).toMatchObject({ existing: true, state: "running", taskId: "k-8" });
    expect(kernelApi.tasks.startedIds()).toContain("k-8");
  });
});

const keysOf = () => runCalls.map((call) => call[2]?.["idempotencyKey"]);
const runnerNodeId = (id: string) => taskGraph.get(id)!.nodes[0]!.id;
/** A plain read step: with no kernel risk and no side-effect wording, a dead key may be replaced. */
const submitRead = () =>
  taskGraph.submit("Check the report", {
    nodes: [{ title: "check report", instruction: "check the report" }],
  });

describe("a dead kernel task never keeps the retry key", () => {
  it("asks once more with the same key when run returns null", async () => {
    queued = [null, { ...DONE, existing: true }];
    const { id } = submit();
    await until(() => taskGraph.get(id)?.state === "completed");
    const nodeId = runnerNodeId(id);
    expect(keysOf()).toEqual([`${nodeId}:a1`, `${nodeId}:a1`]);
  });

  it("answers the kernel did not answer after the one extra ask, never a third", async () => {
    queued = [null, null];
    const { id } = taskGraph.submit("Check the report", {
      maxAttempts: 1,
      nodes: [{ title: "check report", instruction: "check the report" }],
    });
    await until(() => taskGraph.get(id)?.nodes[0]?.state === "failed");
    expect(runCalls).toHaveLength(2);
    expect(taskGraph.get(id)!.nodes[0]!.error ?? "").toMatch(/did not answer/);
  });

  it("rotates the key and starts one new run when the kernel replies existing interrupted", async () => {
    queued = [
      { done: false, state: "interrupted", taskId: "k-old", existing: true },
      { ...DONE, taskId: "k-new" },
    ];
    const { id } = submitRead();
    await until(() => taskGraph.get(id)?.state === "completed");
    const nodeId = runnerNodeId(id);
    expect(keysOf()).toEqual([`${nodeId}:a1`, `${nodeId}:a2`]);
    const node = taskGraph.get(id)!.nodes[0]!;
    expect(node.checkpoint?.kernelTaskId).toBe("k-new");
    expect(node.checkpoint?.runSeq).toBe(1);
    expect(node.attempts).toBe(1);
  });

  it.each(["failed", "cancelled"])("rotates on existing %s too", async (state) => {
    queued = [
      { done: false, state, taskId: "k-old", existing: true },
      { ...DONE, taskId: "k-new" },
    ];
    const { id } = submitRead();
    await until(() => taskGraph.get(id)?.state === "completed");
    const nodeId = runnerNodeId(id);
    expect(keysOf()).toEqual([`${nodeId}:a1`, `${nodeId}:a2`]);
  });

  it("rotates only once inside one runner call", async () => {
    queued = [
      { done: false, state: "interrupted", taskId: "k-1", existing: true },
      { done: false, state: "interrupted", taskId: "k-2", existing: true },
    ];
    const { id } = taskGraph.submit("Check the report", {
      maxAttempts: 1,
      nodes: [{ title: "check report", instruction: "check the report" }],
    });
    await until(() => taskGraph.get(id)?.nodes[0]?.state === "failed");
    expect(runCalls).toHaveLength(2);
    expect(taskGraph.get(id)!.nodes[0]!.checkpoint?.runSeq).toBe(2);
  });

  it("keeps waiting without rotating on existing running", async () => {
    queued = [{ done: false, state: "running", taskId: "k-7", existing: true }];
    const { id } = submit();
    await until(() => taskGraph.get(id)?.nodes[0]?.state === "waiting");
    expect(runCalls).toHaveLength(1);
    expect(keysOf()).toEqual([`${runnerNodeId(id)}:a1`]);
  });

  it("never calls tasks.resume for a dead key", async () => {
    const resume = vi.spyOn(kernelApi.tasks, "resume");
    queued = [
      { done: false, state: "interrupted", taskId: "k-old", existing: true },
      { ...DONE, taskId: "k-new" },
    ];
    const { id } = submitRead();
    await until(() => taskGraph.get(id)?.state === "completed");
    expect(resume).not.toHaveBeenCalled();
  });
});

describe("a dead kernel task with a write already done is not replayed", () => {
  const WRITE_ROW = { stepId: "s1", tool: "fs.write", risk: "write", result: { ok: true } };
  const REASON = "uncertain side effect needs reconciliation";
  const submitTitled = (title: string) =>
    taskGraph.submit(title, { nodes: [{ title, instruction: title.toLowerCase() }] });

  async function expectParked(title: string, reply: Outcome): Promise<void> {
    queued = [reply];
    const { id } = submitTitled(title);
    await until(() => taskGraph.get(id)?.nodes[0]?.state === "waiting");
    const node = taskGraph.get(id)!.nodes[0]!;
    expect(runCalls).toHaveLength(1);
    expect(keysOf()).toEqual([`${runnerNodeId(id)}:a1`]);
    expect(keysOf().some((key) => String(key).endsWith(":a2"))).toBe(false);
    expect(node.state).toBe("waiting");
    expect(node.checkpoint?.kernelTaskId).toBe("t1");
    expect(node.checkpoint?.result).toBe(REASON);
    expect(node.checkpoint?.checked).toBe(false);
    expect(node.checkpoint?.runSeq ?? 0).toBe(0);
    expect(node.error).toBeUndefined();
    expect(approveCalls).toEqual([]);
  }

  it.each(["interrupted", "failed", "cancelled"])(
    "an existing %s reply with a write-risk row starts no second run",
    async (state) => {
      await expectParked("Save the note", {
        done: false,
        state,
        taskId: "t1",
        existing: true,
        results: [WRITE_ROW],
      });
    },
  );

  it.each(["interrupted", "failed", "cancelled"])(
    "an in-flight write step of an existing %s reply blocks the replay",
    async (state) => {
      await expectParked("Save the note", {
        done: false,
        state,
        taskId: "t1",
        existing: true,
        results: [],
        inFlight: { stepId: "s1", tool: "fs.write", risk: "write" },
      });
    },
  );

  it("an in-flight exec step blocks the replay too", async () => {
    await expectParked("Tidy the notes", {
      done: false,
      state: "interrupted",
      taskId: "t1",
      existing: true,
      results: [],
      inFlight: { stepId: "s1", tool: "shell.run", risk: "exec" },
    });
  });

  it("a send-mail title with no risk information is not replayed", async () => {
    await expectParked("Send the report", {
      done: false,
      state: "interrupted",
      taskId: "t1",
      existing: true,
      results: [],
    });
  });

  it("an executed step titled like a side effect, with no risk word, is not replayed either", async () => {
    await expectParked("Check the report", {
      done: false,
      state: "interrupted",
      taskId: "t1",
      existing: true,
      results: [{ stepId: "s1", tool: "mail.send" }],
      executedSteps: ["Email the invoice"],
    });
  });

  it("a reply with only safe rows and a plain read title still rotates once", async () => {
    queued = [
      {
        done: false,
        state: "interrupted",
        taskId: "t1",
        existing: true,
        results: [{ stepId: "s1", tool: "fs.read", risk: "safe" }],
      },
      { ...DONE, taskId: "t2" },
    ];
    const { id } = submitTitled("Read the note");
    await until(() => taskGraph.get(id)?.state === "completed");
    const nodeId = runnerNodeId(id);
    expect(keysOf()).toEqual([`${nodeId}:a1`, `${nodeId}:a2`]);
    expect(taskGraph.get(id)!.nodes[0]!.checkpoint?.runSeq).toBe(1);
  });

  it("a safe row beats a risky title: the kernel knows the step only read", async () => {
    queued = [
      {
        done: false,
        state: "failed",
        taskId: "t1",
        existing: true,
        results: [{ stepId: "s1", tool: "fs.read", risk: "safe" }],
      },
      { ...DONE, taskId: "t2" },
    ];
    const { id } = submitTitled("Send the report");
    await until(() => taskGraph.get(id)?.state === "completed");
    expect(keysOf()).toHaveLength(2);
  });
});

describe("an existing task that is still running is re-checked, bounded", () => {
  const RUNNING = { done: false, state: "running", taskId: "k-7", existing: true };

  it("re-checks an existing running task and returns its outcome when it finishes", async () => {
    const states = ["running", "running", "done"];
    listReply = async () => ({ tasks: [{ taskId: "k-7", state: states.shift() ?? "done" }] });
    queued = [RUNNING, { ...DONE, taskId: "k-7", existing: true }];
    const { id } = submit();
    await until(() => taskGraph.get(id)?.state === "completed");
    expect(listCalls).toBe(3);
    expect(waits).toEqual([2000, 2000, 2000]);
    expect(runCalls).toHaveLength(2);
    expect(keysOf()[0]).toBe(keysOf()[1]);
    expect(taskGraph.get(id)!.nodes[0]!.checkpoint?.checked).toBe(true);
  });

  it("returns the waiting-approval outcome with its pendingApproval when the task reached the gate", async () => {
    listReply = async () => ({ tasks: [{ taskId: "k-7", state: "waiting-approval" }] });
    queued = [RUNNING, { ...WAITING, taskId: "k-7", existing: true }];
    const { id } = submit();
    await until(() => ledger.getSnapshot().approvals.length > 0);
    expect(taskGraph.get(id)!.nodes[0]!.state).toBe("running");
    ledger.answerApproval(ledger.getSnapshot().approvals[0]!.taskId, true);
    await until(() => taskGraph.get(id)?.state === "completed");
    expect(approveCalls).toEqual([["k-7", "s2", true]]);
  });

  it("stops re-checking when the signal aborts", async () => {
    recheckWait = (ms) => {
      waits.push(ms);
      return new Promise<void>(() => undefined);
    };
    queued = [RUNNING];
    const { id } = submit();
    await until(() => waits.length === 1);
    taskGraph.pause(id);
    await until(() => taskGraph.get(id)?.nodes[0]?.state === "paused");
    await tick();
    expect(waits).toHaveLength(1);
    expect(listCalls).toBe(0);
    expect(runCalls).toHaveLength(1);
  });

  it("returns waiting after 5 re-checks as before", async () => {
    listReply = async () => ({ tasks: [{ taskId: "k-7", state: "running" }] });
    queued = [RUNNING];
    const { id } = submit();
    await until(() => taskGraph.get(id)?.nodes[0]?.state === "waiting");
    expect(waits).toHaveLength(5);
    expect(listCalls).toBe(5);
    expect(runCalls).toHaveLength(1);
    expect(taskGraph.get(id)!.nodes[0]!.checkpoint?.result).toMatch(/still working/);
  });
});

describe("the kernel risk words meet the tool risk at one boundary", () => {
  const pendingWith = (risk: unknown) => ({
    done: false,
    state: "waiting-approval",
    taskId: "k-1",
    pendingApproval: { stepId: "s1", tool: "t", risk },
  });

  it.each([
    ["safe", "read"],
    ["write", "write"],
    ["exec", "exec"],
    ["banana", undefined],
    ["read", undefined],
    [undefined, undefined],
  ])("maps the kernel risk %s to %s at the boundary", (word, expected) => {
    expect(mapKernelOutcome("t", pendingWith(word) as never).toolRisk).toBe(expected);
    const done = mapKernelOutcome("t", {
      done: true,
      state: "done",
      taskId: "k-1",
      results: [{ stepId: "s1", risk: word }],
    });
    expect(done.toolRisk).toBe(expected);
  });
});

describe("the step result risk is recorded on the checkpoint", () => {
  const results = (...risks: unknown[]) =>
    risks.map((risk, i) => ({ stepId: `s${i + 1}`, risk: risk as string | undefined }));

  it.each([
    [["safe", "write"], "write"],
    [["safe"], "read"],
    [["safe", "exec", "write"], "exec"],
    [[], undefined],
  ])(
    "records the highest kernel result risk as toolRisk on done and failed replies %j",
    (risks, expected) => {
      for (const state of ["done", "failed", "cancelled"]) {
        const mapped = mapKernelOutcome("t", {
          done: state === "done",
          state,
          taskId: "k-1",
          results: results(...risks),
        });
        expect(mapped.toolRisk, state).toBe(expected);
      }
    },
  );

  it("takes the pending approval risk into the highest", () => {
    const mapped = mapKernelOutcome("t", {
      done: false,
      state: "waiting-approval",
      taskId: "k-1",
      results: results("safe"),
      pendingApproval: { stepId: "s2", tool: "t", risk: "exec" },
    });
    expect(mapped.toolRisk).toBe("exec");
  });

  it("a failed write step is not replayed blind, whatever its wording", async () => {
    queued = [
      { done: false, state: "failed", taskId: "k-1", error: "boom", results: results("write") },
    ];
    const { id } = taskGraph.submit("Tidy the notes", {
      maxAttempts: 3,
      nodes: [{ title: "tidy notes", instruction: "tidy the notes" }],
    });
    await until(() => taskGraph.get(id)?.nodes[0]?.state === "waiting");
    expect(runCalls).toHaveLength(1);
    expect(taskGraph.get(id)!.nodes[0]!.checkpoint?.toolRisk).toBe("write");
  });
});

describe("a graph cancel reaches a kernel task whose run reply has not arrived", () => {
  it("a graph cancel cancels a kernel task whose run reply has not arrived", async () => {
    const { id } = submit();
    await until(() => runCalls.length === 1);
    vi.spyOn(kernelApi.tasks, "pending").mockResolvedValue({
      tasks: [{ taskId: "k-new", state: "planning", goal: "send the report" }],
    } as never);
    taskGraph.cancel(id);
    await until(() => cancelCalls.length > 0);
    expect(cancelCalls).toEqual(["k-new"]);
  });

  it("never cancels the task of another graph", async () => {
    vi.spyOn(kernelApi.tasks, "startedIds").mockReturnValue(["k-seen"]);
    const first = submit();
    const second = taskGraph.submit("Archive the logs", {
      nodes: [{ title: "archive logs", instruction: "archive the logs" }],
    });
    await until(() => runCalls.length >= 1);
    vi.spyOn(kernelApi.tasks, "pending").mockResolvedValue({
      tasks: [
        { taskId: "k-seen", state: "running", goal: "send the report" },
        { taskId: "k-other", state: "planning", goal: "archive the logs" },
        { taskId: "k-done", state: "done", goal: "send the report" },
        { taskId: "k-mine", state: "planning", goal: "send the report" },
      ],
    } as never);
    taskGraph.cancel(first.id);
    await until(() => cancelCalls.length > 0);
    await tick();
    await tick();
    expect(cancelCalls).toEqual(["k-mine"]);
    expect(taskGraph.get(second.id)?.state).not.toBe("cancelled");
  });

  it("cancels nothing from the list once the run reply has arrived without a task to find", async () => {
    const { id } = submit();
    await until(() => runCalls.length === 1);
    release({ ...DONE, taskId: "k-1" });
    await until(() => taskGraph.get(id)?.state === "completed");
    const pending = vi.spyOn(kernelApi.tasks, "pending");
    taskGraph.cancel(id);
    await tick();
    expect(pending).not.toHaveBeenCalled();
  });
});

describe("kernelApi.tasks.startedIds", () => {
  it("records ids from run, pending and list replies and drops finished ones", async () => {
    vi.restoreAllMocks();
    const replies: Record<string, unknown> = {
      "task.run": { done: false, state: "waiting-approval", taskId: "t-run" },
      "task.pending": {
        tasks: [
          { id: "t-p1", state: "running" },
          { id: "t-p2", state: "paused" },
        ],
      },
      "task.list": {
        tasks: [
          { id: "t-p1", state: "done" },
          { id: "t-old", state: "failed" },
          { id: "t-l", state: "planning" },
        ],
      },
      "task.approve": { ok: true, resumed: true, done: true, state: "done", taskId: "t-run" },
      "task.resume": { done: false, state: "running", taskId: "t-p2" },
      "task.cancel": { ok: true, taskId: "t-l", state: "cancelled" },
    };
    g.window!.friday = {
      kernel: async (method: string) => replies[method] ?? null,
    };
    await kernelApi.tasks.run("goal one");
    expect(kernelApi.tasks.startedIds()).toContain("t-run");
    await kernelApi.tasks.pending();
    expect(kernelApi.tasks.startedIds()).toEqual(expect.arrayContaining(["t-run", "t-p1", "t-p2"]));
    await kernelApi.tasks.list();
    const afterList = kernelApi.tasks.startedIds();
    expect(afterList).toEqual(expect.arrayContaining(["t-run", "t-p2", "t-l"]));
    expect(afterList).not.toContain("t-p1");
    expect(afterList).not.toContain("t-old");
    await kernelApi.tasks.approve("t-run", "s2", true);
    expect(kernelApi.tasks.startedIds()).not.toContain("t-run");
    await kernelApi.tasks.cancel("t-l");
    expect(kernelApi.tasks.startedIds()).not.toContain("t-l");
    await kernelApi.tasks.resume("t-p2");
    expect(kernelApi.tasks.startedIds()).toContain("t-p2");
  });

  it("startedIds drops interrupted ids", async () => {
    vi.restoreAllMocks();
    const replies: Record<string, unknown> = {
      "task.run": { done: false, state: "running", taskId: "t-int" },
      "task.list": { tasks: [{ id: "t-int", state: "interrupted" }] },
    };
    g.window!.friday = { kernel: async (method: string) => replies[method] ?? null };
    await kernelApi.tasks.run("goal int");
    expect(kernelApi.tasks.startedIds()).toContain("t-int");
    await kernelApi.tasks.list();
    expect(kernelApi.tasks.startedIds()).not.toContain("t-int");
    replies["task.run"] = { done: false, state: "interrupted", taskId: "t-int2", existing: true };
    await kernelApi.tasks.run("goal int again", undefined, { idempotencyKey: "n:a1" });
    expect(kernelApi.tasks.startedIds()).not.toContain("t-int2");
  });

  it("is bounded", async () => {
    vi.restoreAllMocks();
    let n = 0;
    g.window!.friday = {
      kernel: async () => ({ done: false, state: "running", taskId: `bound-${(n += 1)}` }),
    };
    for (let i = 0; i < 230; i += 1) await kernelApi.tasks.run(`goal ${i}`);
    const ids = kernelApi.tasks.startedIds();
    expect(ids.length).toBeLessThanOrEqual(200);
    expect(ids).toContain("bound-230");
  });
});

describe("a graph cancel reaches only its own kernel task", () => {
  const pending = (tasks: unknown[]) =>
    vi.spyOn(kernelApi.tasks, "pending").mockResolvedValue({ tasks } as never);
  const submitPlan = () =>
    taskGraph.submit("Plan the trip", {
      nodes: [{ title: "plan trip", instruction: "Plan the trip" }],
    });

  it("pending rows that carry taskId enter startedIds", async () => {
    vi.restoreAllMocks();
    g.window!.friday = {
      kernel: async () => ({
        tasks: [
          { taskId: "row-task-9", state: "running" },
          { id: "row-id-only", state: "planning" },
          { taskId: "row-task-done", state: "done" },
        ],
      }),
    };
    await kernelApi.tasks.pending();
    const ids = kernelApi.tasks.startedIds();
    expect(ids).toContain("row-task-9");
    expect(ids).toContain("row-id-only");
    expect(ids).not.toContain("row-task-done");
  });

  it("pending rows stay bounded at 200 ids", async () => {
    vi.restoreAllMocks();
    const rows = Array.from({ length: 230 }, (_, i) => ({
      taskId: `row-b-${i}`,
      state: "running",
    }));
    g.window!.friday = { kernel: async () => ({ tasks: rows }) };
    await kernelApi.tasks.pending();
    const ids = kernelApi.tasks.startedIds();
    expect(ids.length).toBeLessThanOrEqual(200);
    expect(ids).toContain("row-b-229");
  });

  it("cancelling graph A leaves graph B with the same goal alone", async () => {
    const a = submitPlan();
    const b = submitPlan();
    await until(() => runCalls.length === 1);
    const nodeA = runnerNodeId(a.id);
    const nodeB = runnerNodeId(b.id);
    pending([
      { taskId: "t-b", state: "planning", goal: "Plan the trip", idempotency_key: `${nodeB}:a1` },
      { taskId: "t-a", state: "planning", goal: "Plan the trip", idempotency_key: `${nodeA}:a1` },
    ]);
    taskGraph.cancel(a.id);
    await until(() => cancelCalls.length > 0);
    await tick();
    expect(cancelCalls).toEqual(["t-a"]);
    expect(cancelCalls).not.toContain("t-b");
  });

  it("no cancel when two rows match one node", async () => {
    const a = submitPlan();
    await until(() => runCalls.length === 1);
    const nodeA = runnerNodeId(a.id);
    const pendingSpy = pending([
      { taskId: "t-1", state: "planning", goal: "Plan the trip", idempotency_key: `${nodeA}:a1` },
      { taskId: "t-2", state: "running", goal: "Plan the trip", idempotency_key: `${nodeA}:a2` },
    ]);
    taskGraph.cancel(a.id);
    await until(() => pendingSpy.mock.calls.length > 0);
    await tick();
    await tick();
    expect(cancelCalls).toEqual([]);
  });

  it("no cancel when no row matches", async () => {
    const a = submitPlan();
    await until(() => runCalls.length === 1);
    const pendingSpy = pending([
      { taskId: "t-x", state: "planning", goal: "Plan the trip", idempotency_key: "other-n1:a1" },
    ]);
    taskGraph.cancel(a.id);
    await until(() => pendingSpy.mock.calls.length > 0);
    await tick();
    await tick();
    expect(cancelCalls).toEqual([]);
  });

  it("a keyed row of another node is never taken by the goal match", async () => {
    const a = submitPlan();
    await until(() => runCalls.length === 1);
    const pendingSpy = pending([
      { taskId: "t-b", state: "planning", goal: "Plan the trip", idempotency_key: "gB-n1:a1" },
    ]);
    taskGraph.cancel(a.id);
    await until(() => pendingSpy.mock.calls.length > 0);
    await tick();
    await tick();
    expect(cancelCalls).toEqual([]);
  });

  it("rows without idempotency_key keep the goal match only when exactly one open row matches", async () => {
    const a = submitPlan();
    await until(() => runCalls.length === 1);
    const pendingSpy = pending([
      { taskId: "t-1", state: "planning", goal: "Plan the trip" },
      { taskId: "t-2", state: "planning", goal: "Plan the trip", idempotency_key: null },
    ]);
    taskGraph.cancel(a.id);
    await until(() => pendingSpy.mock.calls.length > 0);
    await tick();
    await tick();
    expect(cancelCalls).toEqual([]);

    const b = submitPlan();
    await until(() => runCalls.length === 2);
    pending([{ taskId: "t-only", state: "planning", goal: "Plan the trip" }]);
    taskGraph.cancel(b.id);
    await until(() => cancelCalls.length > 0);
    expect(cancelCalls).toEqual(["t-only"]);
  });

  it("a rotated key still belongs to its node and not to a longer id", async () => {
    const a = parkTitled("Plan the trip");
    await until(() => runCalls.length === 1);
    const nodeA = runnerNodeId(a.id);
    const pendingSpy = vi.spyOn(kernelApi.tasks, "pending").mockResolvedValue({
      tasks: [
        {
          taskId: "t-long",
          state: "planning",
          goal: "plan the trip",
          idempotency_key: `${nodeA}0:a1`,
        },
      ],
    } as never);
    taskGraph.cancel(a.id);
    await until(() => pendingSpy.mock.calls.length > 0);
    await tick();
    await tick();
    expect(cancelCalls).toEqual([]);
  });

  it("the second attempt key of the node does match it", async () => {
    const a = parkTitled("Plan the trip");
    await until(() => runCalls.length === 1);
    const nodeA = runnerNodeId(a.id);
    vi.spyOn(kernelApi.tasks, "pending").mockResolvedValue({
      tasks: [
        {
          taskId: "t-a2",
          state: "planning",
          goal: "plan the trip",
          idempotency_key: `${nodeA}:a2`,
        },
      ],
    } as never);
    taskGraph.cancel(a.id);
    await until(() => cancelCalls.length > 0);
    expect(cancelCalls).toEqual(["t-a2"]);
  });
});

describe("a waiting-approval reply shows the kernel risk word as the owner reads it", () => {
  const gate = (risk: unknown) => ({
    done: false,
    state: "waiting-approval",
    taskId: "k-1",
    pendingApproval: { stepId: "s2", tool: "fs.read", ...(risk === undefined ? {} : { risk }) },
  });

  it.each([
    ["safe", "read"],
    ["write", "write"],
    ["exec", "exec"],
    [undefined, "write"],
    ["banana", "write"],
  ])("a pendingApproval risk %s is shown as %s", (word, shown) => {
    expect(mapKernelOutcome("t", gate(word) as never).pendingApproval?.risk).toBe(shown);
  });

  it("a waiting-approval reply with risk safe shows read to the owner", async () => {
    queued = [{ ...gate("safe"), taskId: "k-1" }];
    const { id } = taskGraph.submit("Check the report", {
      nodes: [{ title: "check report", instruction: "check the report" }],
    });
    await until(() => ledger.getSnapshot().approvals.length > 0);
    expect(ledger.getSnapshot().approvals[0]!.question).toBe(
      'Allow fs.read (read) for "check report"?',
    );
    ledger.answerApproval(ledger.getSnapshot().approvals[0]!.taskId, false);
    await until(() => taskGraph.get(id)?.state === "cancelled");
  });

  it.each([
    ["write", "write"],
    ["exec", "exec"],
    ["banana", "write"],
  ])("the owner prompt for the kernel risk %s says %s", async (word, shown) => {
    queued = [{ ...gate(word), taskId: "k-1" }];
    const { id } = taskGraph.submit("Check the report", {
      nodes: [{ title: "check report", instruction: "check the report" }],
    });
    await until(() => ledger.getSnapshot().approvals.length > 0);
    expect(ledger.getSnapshot().approvals[0]!.question).toBe(
      `Allow fs.read (${shown}) for "check report"?`,
    );
    ledger.answerApproval(ledger.getSnapshot().approvals[0]!.taskId, false);
    await until(() => taskGraph.get(id)?.state === "cancelled");
  });
});

describe("the kernel reply types carry the new optional fields", () => {
  it("accepts one literal of each new field and compiles under strict optional types", () => {
    const row: KernelStepResult = {
      stepId: "s1",
      tool: "fs.read",
      result: { ok: true },
      risk: "safe",
      truncated: true,
      bytes: 120000,
    };
    const reply: NonNullable<KernelTaskOutcome> = {
      done: false,
      state: "interrupted",
      taskId: "t1",
      existing: true,
      results: [row],
      executedSteps: ["Read the note"],
      inFlight: { stepId: "s2", tool: "fs.write", risk: "write" },
      truncatedSteps: 3,
    };
    const pendingRow: KernelTask = {
      taskId: "t1",
      state: "planning",
      idempotency_key: "n:a1",
    };
    expect(reply.inFlight?.risk).toBe("write");
    expect(pendingRow.idempotency_key).toBe("n:a1");
    expect(mapKernelOutcome("Read the note", reply).ok).toBe(false);
  });
});

/* ---------------------------------------------------- a parked dead task (wave 1d) */

const RECONCILE_REASON = "uncertain side effect needs reconciliation";
const PARK_ROW = { stepId: "s1", tool: "fs.write", risk: "write", result: { ok: true } };
const DEAD_STATES = ["interrupted", "failed", "cancelled"] as const;
const parkTitled = (title: string) =>
  taskGraph.submit(title, { nodes: [{ title, instruction: title.toLowerCase() }] });
const approvalQuestions = () =>
  vi
    .mocked(ledger.run)
    .mock.calls.map((call) => call[0] as { kind?: string; title?: string })
    .filter((spec) => spec.kind === "approval")
    .map((spec) => spec.title);

/** Parks a node under a dead key and waits until the graph is idle on it. */
async function parkNode(title: string, reply: Outcome): Promise<string> {
  vi.spyOn(ledger, "run");
  queued = [reply];
  const { id } = parkTitled(title);
  await until(() => taskGraph.get(id)?.nodes[0]?.state === "waiting");
  await until(() => taskGraph.get(id)?.state === "paused");
  return id;
}
const deadReply = (state: string, extra: Outcome = {}): Outcome => ({
  done: false,
  state,
  taskId: "t1",
  existing: true,
  results: [PARK_ROW],
  ...extra,
});

describe("a parked dead task reaches the owner", () => {
  it.each(DEAD_STATES)(
    "a parked %s node carries a reconcile approval with the reconciliation text",
    async (state) => {
      const id = await parkNode("Save the note", deadReply(state));
      const node = taskGraph.get(id)!.nodes[0]!;
      expect(node.checkpoint?.pendingApproval).toEqual({
        stepId: "s1",
        tool: "fs.write",
        risk: "write",
        reconcile: true,
      });
      expect(node.checkpoint?.result).toBe(RECONCILE_REASON);
      expect(node.checkpoint?.kernelTaskId).toBe("t1");
      expect(node.checkpoint?.runSeq ?? 0).toBe(0);
      expect(keysOf()).toEqual([`${runnerNodeId(id)}:a1`]);
      expect(approvalQuestions()).toEqual([]);
      expect(ledger.getSnapshot().approvals).toHaveLength(0);
      expect(approveCalls).toEqual([]);
    },
  );

  it("an in-flight exec step names its own step, tool and risk", async () => {
    const id = await parkNode("Tidy the notes", {
      done: false,
      state: "interrupted",
      taskId: "t1",
      existing: true,
      results: [],
      inFlight: { stepId: "s2", tool: "shell.run", risk: "exec" },
    });
    expect(taskGraph.get(id)!.nodes[0]!.checkpoint?.pendingApproval).toEqual({
      stepId: "s2",
      tool: "shell.run",
      risk: "exec",
      reconcile: true,
    });
    expect(runCalls).toHaveLength(1);
  });

  it("a keyword-only park (no rows) gets a step id that is never empty", async () => {
    const id = await parkNode("Send the report", {
      done: false,
      state: "interrupted",
      taskId: "t1",
      existing: true,
      results: [],
    });
    const node = taskGraph.get(id)!.nodes[0]!;
    expect(node.checkpoint?.pendingApproval).toEqual({
      stepId: "s1",
      tool: "a step",
      risk: "write",
      reconcile: true,
    });
    expect(node.checkpoint?.result).toBe(RECONCILE_REASON);
    expect(approveCalls).toEqual([]);
  });

  it.each(
    DEAD_STATES.flatMap((state) => [
      [state, "resume"],
      [state, "retry"],
    ]),
  )(
    "the owner resuming or retrying a parked %s node is asked once, and a yes starts one run under the next key (%s)",
    async (state, how) => {
      const id = await parkNode("Save the note", deadReply(state));
      queued = [{ ...DONE, taskId: "t2" }];
      if (how === "resume") taskGraph.resume(id);
      else expect(taskGraph.retry(id)).toBe(true);
      await until(() => ledger.getSnapshot().approvals.length > 0);
      expect(ledger.getSnapshot().approvals[0]!.question).toBe(
        'Allow fs.write (write) for "Save the note"?',
      );
      expect(runCalls).toHaveLength(1);
      ledger.answerApproval(ledger.getSnapshot().approvals[0]!.taskId, true);
      await until(() => taskGraph.get(id)?.state === "completed");
      const nodeId = runnerNodeId(id);
      expect(keysOf()).toEqual([`${nodeId}:a1`, `${nodeId}:a2`]);
      expect(approveCalls).toEqual([]);
      expect(approvalQuestions()).toEqual(['Allow fs.write (write) for "Save the note"?']);
      const node = taskGraph.get(id)!.nodes[0]!;
      expect(node.checkpoint?.runSeq).toBe(1);
      expect(node.checkpoint?.pendingApproval ?? null).toBeNull();
      expect(node.checkpoint?.kernelTaskId).toBe("t2");
    },
  );

  it("a no from the owner fails the parked node and replays nothing", async () => {
    const id = await parkNode("Save the note", deadReply("interrupted"));
    taskGraph.resume(id);
    await until(() => ledger.getSnapshot().approvals.length > 0);
    ledger.answerApproval(ledger.getSnapshot().approvals[0]!.taskId, false);
    await until(() => taskGraph.get(id)?.state === "cancelled");
    await tick();
    const node = taskGraph.get(id)!.nodes[0]!;
    expect(node.state).not.toBe("waiting");
    expect(node.checkpoint?.result).toBe("you declined fs.write");
    expect(node.checkpoint?.pendingApproval ?? null).toBeNull();
    expect(keysOf()).toEqual([`${runnerNodeId(id)}:a1`]);
    expect(keysOf().some((key) => String(key).endsWith(":a2"))).toBe(false);
    expect(approveCalls).toEqual([]);
    expect(approvalQuestions()).toHaveLength(1);
  });

  it("no answer in time leaves the node parked", async () => {
    const id = await parkNode("Save the note", deadReply("failed"));
    configureTaskRunners({ approvalWaitMs: 25 });
    taskGraph.resume(id);
    await until(() => ledger.getSnapshot().approvals.length > 0);
    await until(() => taskGraph.get(id)?.nodes[0]?.state === "waiting");
    await until(() => ledger.getSnapshot().approvals.length === 0);
    const node = taskGraph.get(id)!.nodes[0]!;
    expect(node.state).toBe("waiting");
    expect(node.checkpoint?.pendingApproval).toEqual({
      stepId: "s1",
      tool: "fs.write",
      risk: "write",
      reconcile: true,
    });
    expect(node.checkpoint?.runSeq ?? 0).toBe(0);
    expect(keysOf()).toEqual([`${runnerNodeId(id)}:a1`]);
    expect(approveCalls).toEqual([]);
  });

  it("the question is asked on every dial, Full included", async () => {
    const id = await parkNode("Save the note", deadReply("cancelled"));
    autonomy.update({ approvalLevel: "full" });
    queued = [{ ...DONE, taskId: "t2" }];
    taskGraph.resume(id);
    await until(() => ledger.getSnapshot().approvals.length > 0);
    expect(approvalQuestions()).toEqual(['Allow fs.write (write) for "Save the note"?']);
    expect(runCalls).toHaveLength(1);
    ledger.answerApproval(ledger.getSnapshot().approvals[0]!.taskId, true);
    await until(() => taskGraph.get(id)?.state === "completed");
    expect(keysOf()).toEqual([`${runnerNodeId(id)}:a1`, `${runnerNodeId(id)}:a2`]);
  });

  it("Stop everything while parked asks nothing and runs nothing", async () => {
    const id = await parkNode("Save the note", deadReply("interrupted"));
    autonomy.update({ halted: true });
    taskGraph.resume(id);
    await tick();
    await tick();
    expect(approvalQuestions()).toEqual([]);
    expect(runCalls).toHaveLength(1);
    expect(approveCalls).toEqual([]);
    const node = taskGraph.get(id)!.nodes[0]!;
    expect(node.checkpoint?.pendingApproval?.reconcile).toBe(true);
  });

  it("a pause while the question is open keeps the reconcile approval for the next resume", async () => {
    const id = await parkNode("Save the note", deadReply("interrupted"));
    taskGraph.resume(id);
    await until(() => ledger.getSnapshot().approvals.length > 0);
    taskGraph.pause(id);
    await until(() => taskGraph.get(id)?.nodes[0]?.state === "paused");
    const node = taskGraph.get(id)!.nodes[0]!;
    expect(node.checkpoint?.pendingApproval?.reconcile).toBe(true);
    expect(runCalls).toHaveLength(1);
    expect(approveCalls).toEqual([]);
  });

  it("a checkpoint with the reconcile flag assigns without a cast", () => {
    const held: Pick<Checkpoint, "pendingApproval"> = {
      pendingApproval: { stepId: "s1", tool: "fs.write", risk: "write", reconcile: true },
    };
    expect(held.pendingApproval?.reconcile).toBe(true);
  });
});

describe("executed step titles are judged one by one", () => {
  const read = (extra: Outcome) => ({
    done: false,
    taskId: "t1",
    existing: true,
    ...extra,
  });

  it.each(DEAD_STATES)(
    "a risk-less read row with a title that only holds a noun still rotates once (%s)",
    async (state) => {
      queued = [
        read({
          state,
          executedSteps: ["Check the order"],
          results: [{ stepId: "s1", tool: "web.read", result: { ok: true } }],
        }),
        { ...DONE, taskId: "t2" },
      ];
      const { id } = parkTitled("Tidy the notes");
      await until(() => taskGraph.get(id)?.state === "completed");
      const nodeId = runnerNodeId(id);
      expect(keysOf()).toEqual([`${nodeId}:a1`, `${nodeId}:a2`]);
    },
  );

  it("an executed step titled like a side effect and with no risk row is parked", async () => {
    const id = await parkNode(
      "Tidy the notes",
      read({
        state: "interrupted",
        executedSteps: ["Send the report"],
        results: [{ stepId: "s1", tool: "web.read", result: { ok: true } }],
      }),
    );
    const node = taskGraph.get(id)!.nodes[0]!;
    expect(node.checkpoint?.pendingApproval?.reconcile).toBe(true);
    expect(node.checkpoint?.pendingApproval?.stepId).toBe("s1");
    expect(runCalls).toHaveLength(1);
  });

  it("the kernel risk beats the wording of a step that has a row", async () => {
    queued = [
      read({
        state: "interrupted",
        executedSteps: ["Send the report"],
        results: [{ stepId: "s1", tool: "fs.read", risk: "safe", result: { ok: true } }],
      }),
      { ...DONE, taskId: "t2" },
    ];
    const { id } = parkTitled("Tidy the notes");
    await until(() => taskGraph.get(id)?.state === "completed");
    expect(keysOf()).toEqual([`${runnerNodeId(id)}:a1`, `${runnerNodeId(id)}:a2`]);
  });

  it("a risk-less title still counts next to a safe row", async () => {
    const id = await parkNode(
      "Tidy the notes",
      read({
        state: "interrupted",
        executedSteps: ["Read the note", "Send the report"],
        results: [
          { stepId: "s1", tool: "fs.read", risk: "safe", result: { ok: true } },
          { stepId: "s2", tool: "web.read", result: { ok: true } },
        ],
      }),
    );
    const node = taskGraph.get(id)!.nodes[0]!;
    expect(node.checkpoint?.pendingApproval).toEqual({
      stepId: "s2",
      tool: "a step",
      risk: "write",
      reconcile: true,
    });
    expect(runCalls).toHaveLength(1);
  });

  it("each title is judged on its own, so a step that opens with a verb is not hidden behind the node title", async () => {
    const id = await parkNode(
      "Tidy the notes",
      read({
        state: "interrupted",
        executedSteps: ["Post the update"],
        results: [{ stepId: "s1", tool: "web.read", result: { ok: true } }],
      }),
    );
    expect(taskGraph.get(id)!.nodes[0]!.checkpoint?.pendingApproval?.reconcile).toBe(true);
    expect(runCalls).toHaveLength(1);
  });
});

describe("a desktop step teaches a runbook only from a verified owner prompt", () => {
  const run = async (options: Record<string, unknown>) => {
    taught.calls.length = 0;
    const { id } = taskGraph.submit("launch Notepad", {
      nodes: [{ title: "open", instruction: "launch Notepad", kind: "desktop" }],
      ...options,
    });
    await until(() => taught.calls.length > 0);
    taskGraph.cancel(id);
    return taught.calls[0]?.promptAuthor;
  };

  it("an unset origin is not the owner", async () => {
    expect(await run({})).toBe("tool");
  });
  it("an unknown origin is not the owner", async () => {
    expect(await run({ promptOrigin: "email" })).toBe("tool");
  });
  it("a typed or owner-voice origin is the owner", async () => {
    expect(await run({ promptOrigin: "typed" })).toBe("owner");
    expect(await run({ promptOrigin: "owner-voice" })).toBe("owner");
  });
});
