/**
 * The run engine of workflows: templates and named inputs, every kind of step, an honest state per step, no change after
 * a failure, one yes for the listed changes, stop, wait, ask, going on after a restart, retry from a step, undo, and
 * private answers that stay on this PC.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ToolPackManifest } from "../../src/lib/friday/brain/tool-forge";
import type { WorkflowPackManifest } from "../../src/lib/friday/brain/workflow-forge";
import {
  answerWorkflowRun,
  onWorkflowFinished,
  privateStepValue,
  readInput,
  resetWorkflowRuns,
  restoreWorkflowRuns,
  resumeDueRuns,
  resumeWorkflowRun,
  runWorkflow,
  stopWorkflowRun,
  undoWorkflowRun,
  workflowRunStore,
  type RunWorkflowOptions,
  type WorkflowRunHost,
  type WorkflowRunRecord,
} from "../../src/lib/friday/brain/workflow-engine";
import { normalizeInputs, normalizeWorkflowSteps } from "../../src/lib/friday/brain/workflow-model";

afterEach(() => resetWorkflowRuns());

type Params = Record<string, { type: string }>;
const action = (name: string, risk: "safe" | "write" | "exec", params: Params = {}, over = {}) => ({
  name,
  summary: name,
  risk,
  effectiveRisk: risk,
  default: "on",
  sensitive: false,
  enabled: true,
  keywords: [],
  kernelTool: null,
  mirrors: [],
  params: { type: "object", properties: params, required: [], additionalProperties: false },
  example: null,
  approvalPrompt: "",
  ...over,
});
const text = { type: "string" };
const KIT = {
  id: "tools/x/kit",
  name: "Kit",
  description: "",
  category: "x",
  permissions: [],
  risk: "exec",
  inputs: [],
  enabled: true,
  keywords: [],
  actions: [
    action("find", "safe", { name: text }),
    action("read", "safe", { path: text }),
    action("money", "safe", {}, { private: true }),
    action("upload", "safe", { text }, { network: true }),
    action("move", "write", { path: text, to: text }),
    action("undo_last", "write", { id: text }),
  ],
} as unknown as ToolPackManifest;

const packOf = (
  steps: unknown[],
  over: Partial<WorkflowPackManifest> = {},
): WorkflowPackManifest => ({
  id: "workflows/saved/demo",
  name: "Demo",
  description: "",
  category: "saved",
  schedule: "on demand",
  steps: normalizeWorkflowSteps(steps),
  risk: "write",
  enabled: true,
  ...over,
});
const tool = (id: string, act: string, args: object = {}, over: object = {}) => ({
  id,
  label: `${act} ${id}`,
  kind: "tool",
  ref: "tools/x/kit",
  action: act,
  args,
  risk: act === "move" ? "write" : "safe",
  ...over,
});

/** A desk with fakes: what each tool answers, the owner's yes, the kept records and a clock. */
function desk(answers: Record<string, unknown> = {}, over: WorkflowRunHost = {}) {
  const calls: { action: string; input: Record<string, unknown> }[] = [];
  const kept = new Map<string, WorkflowRunRecord>();
  const notices: { title: string; text: string }[] = [];
  const state = { now: 1_000_000, halted: false, stop: () => undefined as void };
  const packs: WorkflowPackManifest[] = [];
  const host: WorkflowRunHost = {
    list: async () => packs,
    items: async () => [],
    listTools: async () => [KIT],
    invokeTool: async (_id, input) => {
      const { action: name, ...rest } = input as Record<string, unknown>;
      calls.push({ action: String(name), input: rest });
      const given = answers[String(name)];
      const value = typeof given === "function" ? given(rest, calls.length) : given;
      if (value instanceof Error) return { ok: false, error: value.message };
      const secret = name === "money" ? { private: true } : {};
      return { ok: true, value: value ?? { did: name }, ...secret };
    },
    listConnectors: async () => [],
    think: async () => {
      throw new Error("no model");
    },
    notify: (notice) => notices.push(notice),
    save: async (record) => void kept.set(record.runId, structuredClone(record)),
    load: async (runId) => structuredClone(kept.get(runId) ?? null),
    lastRun: async (id) =>
      [...kept.values()].filter((run) => run.id === id && run.endedAt).at(-1) ?? null,
    now: () => state.now,
    sleep: async (ms) => void (state.now += ms),
    halted: () => state.halted,
    onHalt: (stop) => {
      state.stop = stop;
      return () => undefined;
    },
    ...over,
  };
  const run = (steps: unknown[], options: RunWorkflowOptions = {}, packOver = {}) => {
    const pack = packOf(steps, packOver);
    const at = packs.findIndex((item) => item.id === pack.id);
    if (at >= 0) packs[at] = pack;
    else packs.push(pack);
    return runWorkflow(pack.id, { dryRun: false, host, ...options });
  };
  return { calls, kept, notices, state, packs, host, run };
}
const states = (result: { steps: { id: string; state: string }[] }) =>
  Object.fromEntries(result.steps.map((step) => [step.id, step.state]));

describe("values between steps", () => {
  it("come from inputs, any earlier step, the trigger, the clock and a fallback, and keep their type", async () => {
    const { run, calls } = desk({ find: { files: ["a.pdf", "b.pdf"], count: 2 } });
    const result = await run(
      [
        tool("s1", "find", { name: "{{input.topic}}" }),
        tool("s2", "read", { path: "{{input.folder}}/{{steps.s1.files.1}}" }),
        tool("s3", "read", { path: '{{steps.s1.nothing || trigger.file || "x"}}' }),
        tool("s4", "find", { name: "{{now.month}} {{steps.s1.files.length}}" }),
      ],
      {
        inputs: { topic: "bills" },
        trigger: { kind: "event", data: { file: "new.txt" } },
      },
      {
        inputs: normalizeInputs([
          { name: "topic", required: true },
          { name: "folder", type: "folder", default: "downloads" },
        ]),
      },
    );
    expect(result).toMatchObject({ ok: true, state: "done" });
    expect(calls.map((call) => Object.values(call.input)[0])).toEqual([
      "bills",
      "downloads/b.pdf",
      "new.txt",
      expect.stringMatching(/^\d{4}-\d{2} 2$/),
    ]);
  });

  it("a run without a required value does not start and names it; a wrong value is told", async () => {
    const { run, calls } = desk();
    const inputs = normalizeInputs([
      { name: "limit", label: "Size limit", type: "number", required: true },
    ]);
    const missing = await run([tool("s1", "find")], {}, { inputs });
    expect(missing).toMatchObject({ ok: false, state: "waiting", runId: "" });
    expect(missing.needsInput?.map((input) => input.label)).toEqual(["Size limit"]);
    const wrong = await run([tool("s1", "find")], { inputs: { limit: "big" } }, { inputs });
    expect(wrong.error).toBe("Size limit must be a number.");
    expect(calls).toEqual([]);
    const [choice] = normalizeInputs([{ name: "k", type: "choice", options: ["Bill", "Letter"] }]);
    expect(readInput(choice!, "bill")).toEqual({ value: "Bill" });
    expect(readInput(choice!, "x").error).toMatch(/one of Bill, Letter/);
  });

  it("the last run is there to compare with", async () => {
    let page = "one";
    const { run, notices } = desk({ read: () => ({ text: page }) });
    const steps = [
      tool("page", "read", { path: "p" }),
      {
        id: "new",
        kind: "branch",
        if: {
          all: [
            { value: "{{last.page.text}}", op: "not-empty" },
            { value: "{{steps.page.text}}", op: "not-equals", than: "{{last.page.text}}" },
          ],
        },
        then: [{ id: "tell", kind: "notify", title: "It changed", text: "{{steps.page.text}}" }],
      },
    ];
    await run(steps);
    await run(steps);
    expect(notices).toEqual([]);
    page = "two";
    await run(steps);
    expect(notices.map((notice) => notice.text)).toEqual(["two"]);
  });
});

describe("what a step says about itself", () => {
  it("a capability that answers it did not work failed, a note is no work, and notes alone run nothing", async () => {
    const { run } = desk(
      {},
      { invokeSkill: async () => ({ ok: true, value: { ok: false, error: "no text" } }) },
    );
    const skill = await run([{ id: "s1", kind: "skill", ref: "x" }]);
    expect(skill).toMatchObject({ ok: false, state: "failed", error: "no text" });
    const notes = await run([
      { id: "a", kind: "note", label: "Send the draft after approval" },
      { id: "b", kind: "note", label: "Done" },
    ]);
    // Nothing failed, and nothing is said to have run.
    expect(notes).toMatchObject({ ok: true, state: "nothing" });
    expect(notes.summary).toMatch(/only notes/);
    expect(states(notes)).toEqual({ a: "skipped", b: "skipped" });
  });

  it("checks what must be true after it", async () => {
    const { run } = desk({ find: { count: 0 } });
    const result = await run([
      tool("s1", "find", {}, { expect: { value: "{{result.count}}", op: "greater", than: 0 } }),
    ]);
    expect(result.steps[0]).toMatchObject({ state: "failed" });
    expect(result.error).toMatch(/check after it does not hold/);
  });
});

describe("after a failure", () => {
  const broken = { find: new Error("disk not ready") };

  it("nothing is changed any more, reading goes on, and the run is partly done", async () => {
    const { run, calls } = desk(broken);
    const result = await run([
      tool("s1", "find"),
      tool("s2", "read", { path: "a" }),
      tool("s3", "move", { path: "a", to: "b" }),
    ]);
    expect(states(result)).toEqual({ s1: "failed", s2: "done", s3: "skipped" });
    expect(result).toMatchObject({ ok: false, state: "partly" });
    expect(result.steps[2]!.detail).toMatch(/because “find s1” failed first/);
    expect(calls.some((call) => call.action === "move")).toBe(false);
  });

  it("stop ends it, continue goes on, and a step for a failed one handles it", async () => {
    const stop = desk(broken);
    const ended = await stop.run([
      tool("s1", "find", {}, { onError: "stop" }),
      tool("s2", "read", { path: "a" }),
    ]);
    expect(states(ended)).toEqual({ s1: "failed" });
    const go = desk(broken);
    const went = await go.run([
      tool("s1", "find", {}, { onError: "continue" }),
      tool("s2", "move", { path: "a", to: "b" }),
    ]);
    expect(went.steps.map((step) => [step.state, step.ok, step.tolerated ?? false])).toEqual([
      ["failed", true, true],
      ["done", true, false],
    ]);
    const other = desk(broken);
    const handled = await other.run([
      tool("s1", "find"),
      tool("s2", "move", { path: "a", to: "b" }, { when: "previous-failed" }),
    ]);
    expect(handled.steps[1]!.state).toBe("done");
  });

  it("the steps for a failed run see what failed", async () => {
    const { run, notices } = desk(broken);
    await run(
      [tool("s1", "find")],
      {},
      {
        onFail: normalizeWorkflowSteps([
          {
            id: "f1",
            kind: "notify",
            title: "Backup failed",
            text: "{{failed.step}}: {{failed.error}}",
          },
        ]),
      },
    );
    expect(notices).toMatchObject([{ title: "Backup failed", text: "find s1: disk not ready" }]);
  });

  it("a safe step is tried again with a growing wait, a change never is", async () => {
    let tries = 0;
    const { run, state } = desk({
      find: () => ((tries += 1) < 3 ? new Error("busy") : { count: 1 }),
      move: () => ((tries += 1), new Error("busy")),
    });
    const from = state.now;
    const result = await run([tool("s1", "find", {}, { retry: { times: 2, waitSeconds: 10 } })]);
    expect(result.ok).toBe(true);
    expect(state.now - from).toBe(30_000);
    tries = 0;
    const change = await run([
      tool("s1", "move", { path: "a", to: "b" }, { retry: { times: 3, waitSeconds: 1 } }),
    ]);
    expect(change.ok).toBe(false);
    expect(tries).toBe(1);
  });

  it("a step that never answers ends after its limit", async () => {
    vi.useFakeTimers();
    try {
      const { run } = desk({}, { invokeTool: () => new Promise(() => undefined) });
      const work = run([tool("s1", "find", {}, { timeoutSeconds: 5 })]);
      await vi.advanceTimersByTimeAsync(6_000);
      expect((await work).error).toBe("It gave no answer in 5 seconds.");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("changes and the owner's yes", () => {
  const steps = [
    tool("s1", "find"),
    tool("s2", "move", { path: "{{steps.s1.file}}", to: "bills" }),
    tool("s3", "read", { path: "bills" }),
    tool("s4", "move", { path: "c", to: "{{steps.s1.file}}" }),
    tool("s5", "move", { path: "{{steps.s3.next}}", to: "z" }),
  ];
  const answers = { find: { file: "a.pdf" }, read: { next: "n.pdf" } };

  it("a preview reads, lists every change with its values, and makes none", async () => {
    const { run, calls } = desk(answers);
    const result = await run(steps, { dryRun: true });
    expect(result).toMatchObject({ ok: true, state: "previewed" });
    expect(result.changes.map((change) => change.args)).toEqual([
      { path: "a.pdf", to: "bills" },
      { path: "c", to: "a.pdf" },
      { path: "n.pdf", to: "z" },
    ]);
    expect(calls.every((call) => call.action !== "move")).toBe(true);
    expect(result.summary).toMatch(/it would make 3 changes\. Nothing was changed/);
  });

  it("a real run puts all of it in one question, and asks again only for what turned out different", async () => {
    const plans: unknown[][] = [];
    let next = "n.pdf";
    let later = "n.pdf";
    const { run, calls } = desk(
      { ...answers, read: () => ({ next }) },
      {
        approve: async (plan) => {
          plans.push(plan.changes.map((change) => change.args));
          next = later;
          return { ok: true, granted: true };
        },
      },
    );
    const all = [
      { path: "a.pdf", to: "bills" },
      { path: "c", to: "a.pdf" },
      { path: "n.pdf", to: "z" },
    ];
    expect(await run(steps)).toMatchObject({ ok: true, state: "done" });
    expect(plans).toEqual([all]);
    expect(calls.filter((call) => call.action === "find")).toHaveLength(1);
    expect(calls.filter((call) => call.action === "move").map((call) => call.input)).toEqual(all);
    plans.length = 0;
    later = "other.pdf";
    await run(steps);
    expect(plans).toEqual([all, [{ path: "other.pdf", to: "z" }]]);
  });

  it("a list of files is one question, and the brain is asked once for each", async () => {
    let asked = 0;
    const plans: number[] = [];
    const { run, calls } = desk(
      { find: { files: ["a", "b", "c"] } },
      {
        think: async ({ prompt }) => {
          asked += 1;
          return `{"to":"${/File (\w)/.exec(prompt)![1]}-folder"}`;
        },
        approve: async (plan) => {
          plans.push(plan.changes.length);
          return { ok: true, granted: true };
        },
      },
    );
    const result = await run([
      tool("s1", "find"),
      {
        id: "each",
        kind: "for-each",
        items: "{{steps.s1.files}}",
        steps: [
          { id: "b", kind: "brain", prompt: "File {{item}} where?", output: { to: "text" } },
          tool("m", "move", { path: "{{item}}", to: "{{steps.b.to}}" }),
        ],
      },
    ]);
    expect(result.state).toBe("done");
    expect(plans).toEqual([3]);
    expect(asked).toBe(3);
    expect(calls.at(-1)!.input).toEqual({ path: "c", to: "c-folder" });
  });

  it("steps side by side only read; two changes of one group come one after the other", async () => {
    let open = 0;
    let most = 0;
    const { run } = desk(
      {},
      {
        invokeTool: async () => {
          open += 1;
          most = Math.max(most, open);
          await Promise.resolve();
          open -= 1;
          return { ok: true, value: {} };
        },
      },
    );
    const group = (act: string) =>
      ["a", "b"].map((id) => tool(id, act, { path: id }, { parallel: "g" }));
    await run(group("read"));
    expect(most).toBe(2);
    most = 0;
    await run(group("move"));
    expect(most).toBe(1);
  });

  it("no means nothing is changed; no answer parks the run and it can be asked again", async () => {
    let answer: { ok: boolean; granted: boolean; timedOut?: boolean } = {
      ok: true,
      granted: false,
    };
    const { run, calls, host } = desk(answers, { approve: async () => answer });
    const refused = await run(steps);
    expect(refused).toMatchObject({ ok: false, state: "stopped" });
    expect(calls.some((call) => call.action === "move")).toBe(false);
    expect(refused.steps.at(-1)).toMatchObject({ id: "s2", state: "needs-you" });
    answer = { ok: true, granted: false, timedOut: true };
    const parked = await run(steps);
    expect(parked).toMatchObject({ state: "waiting", waitingFor: { kind: "approval" } });
    answer = { ok: true, granted: true };
    const went = await resumeWorkflowRun(parked.runId, { host });
    expect(went.state).toBe("done");
    expect(calls.filter((call) => call.action === "find")).toHaveLength(2);
  });

  it("the gate's own no ends the run", async () => {
    const { run } = desk(answers, {
      invokeTool: async (_id, input) =>
        (input as { action: string }).action === "move"
          ? { ok: false, denied: true, error: "You denied “Kit”." }
          : { ok: true, value: answers.find },
    });
    expect(await run(steps)).toMatchObject({ state: "stopped", error: "You denied “Kit”." });
  });

  it("a run the clock started changes nothing by itself, however safe the step calls itself", async () => {
    const { run, calls } = desk(answers);
    const result = await run([tool("s1", "move", { path: "a", to: "b" }, { risk: "safe" })], {
      dryRun: true,
      trigger: { kind: "schedule" },
    });
    expect(states(result)).toEqual({ s1: "needs-you" });
    expect(calls).toEqual([]);
  });

  it("can be taken back, newest first, once", async () => {
    const { run, host, calls } = desk({ ...answers, move: { undo: "j1" } });
    const result = await run([
      tool("s1", "move", { path: "a", to: "b" }),
      tool(
        "s2",
        "move",
        { path: "c", to: "d" },
        { undoStep: { ref: "tools/x/kit", action: "move", args: { path: "d", to: "c" } } },
      ),
    ]);
    calls.length = 0;
    const undone = await undoWorkflowRun(result.runId, { host });
    expect(undone).toMatchObject({ ok: true, name: "Undo of Demo" });
    expect(calls).toEqual([
      { action: "move", input: { path: "d", to: "c" } },
      { action: "undo_last", input: { id: "j1" } },
    ]);
    expect((await undoWorkflowRun(result.runId, { host })).error).toMatch(/already taken back/);
  });
});

describe("the kinds of steps", () => {
  it("branch, for each with a limit, nested steps, and stop", async () => {
    const { run, calls } = desk({
      find: { files: ["a", "b", "c"] },
      read: (input: { path: string }) =>
        input.path === "b" ? new Error("locked") : { of: input.path },
    });
    const result = await run([
      tool("s1", "find"),
      {
        id: "each",
        kind: "for-each",
        items: "{{steps.s1.files}}",
        limit: 2,
        steps: [tool("r", "read", { path: "{{item}}" }, { onError: "continue" })],
      },
      {
        id: "b",
        kind: "branch",
        if: { value: "{{steps.s1.files}}", op: "greater", than: 5 },
        then: [tool("never", "read", { path: "x" })],
        else: [
          { id: "end", kind: "stop", message: "Only {{steps.each.count}} looked at", silent: true },
        ],
      },
      tool("after", "find"),
    ]);
    expect(result.steps.filter((step) => step.parent === "each").map((step) => step.state)).toEqual(
      ["done", "failed"],
    );
    expect(result.steps.find((step) => step.id === "each")).toMatchObject({
      value: { count: 2, results: [{ of: "a" }, null], left: 1 },
      detail: expect.stringMatching(/1 more left out/),
    });
    expect(result).toMatchObject({ ok: true, silent: true, summary: "Only 2 looked at" });
    expect(calls.some((call) => call.input["path"] === "x")).toBe(false);
    expect(result.steps.some((step) => step.id === "after")).toBe(false);
  });

  it("a service that is not connected is left out with a hint when it is optional", async () => {
    const connectors = [{ id: "mail", name: "Mail", connected: false }];
    const { run } = desk({}, { listConnectors: async () => connectors });
    const step = { id: "m", kind: "connector", ref: "mail", action: "search" };
    expect(await run([step, tool("s", "find")])).toMatchObject({ ok: false });
    const optional = await run([{ ...step, optional: true }, tool("s", "find")]);
    expect(optional).toMatchObject({ ok: true, state: "done" });
    expect(optional.steps[0]).toMatchObject({
      state: "skipped",
      hint: { kind: "connect", ref: "mail" },
    });
  });

  it("a service step sends its own action and details, and a wrong action is named", async () => {
    const sent: unknown[] = [];
    const row = (id: string, risk: "safe" | "write") => ({
      tool: `connector.mail.${id}`,
      connectorId: "mail",
      connectorName: "Mail",
      connected: true,
      action: { id, label: id, risk, inputs: ["query"] },
    });
    const { run } = desk(
      { find: { word: "bill" } },
      {
        listConnectors: async () => [{ id: "mail", name: "Mail", connected: true }],
        connectorTools: () => [row("search", "safe"), row("send", "write")],
        invokeConnector: async (made, params) => {
          sent.push([made.action.id, params]);
          return { ok: true, lines: ["one"] };
        },
      },
    );
    const step = { kind: "connector", ref: "mail" };
    const result = await run([
      tool("s1", "find"),
      { ...step, id: "m", action: "search", args: { query: "{{steps.s1.word}}" } },
    ]);
    expect(sent).toEqual([["search", { query: "bill" }]]);
    expect(result.steps[1]!.value).toEqual(["one"]);
    expect((await run([{ ...step, id: "m", action: "nope" }])).error).toMatch(
      /no action "nope"\. Pick one of: search, send/,
    );
  });

  it("a later step reads the lines a service wrote, and its raw fields stay in reach", async () => {
    const asked: string[] = [];
    const { run } = desk(
      {},
      {
        listConnectors: async () => [{ id: "mail", name: "Mail", connected: true }],
        connectorTools: () => [
          {
            tool: "connector.mail.search",
            connectorId: "mail",
            connectorName: "Mail",
            connected: true,
            action: { id: "search", label: "search", risk: "safe", inputs: [] },
          },
        ],
        invokeConnector: async () => ({
          ok: true,
          data: { messages: [{ id: "m-1" }] },
          lines: ["Bank: send the form", "School: fees due"],
        }),
        think: async (request) => {
          asked.push(request.prompt);
          return "fine";
        },
      },
    );
    const result = await run([
      { id: "mail", kind: "connector", ref: "mail", action: "search" },
      { id: "b", kind: "brain", prompt: "Sum it up", data: "{{steps.mail}}" },
      { id: "c", kind: "brain", prompt: "Name it", data: "{{steps.mail.messages.0.id}}" },
    ]);
    expect(result.steps[0]!.value).toMatchObject({
      messages: [{ id: "m-1" }],
      answer: "Bank: send the form\nSchool: fees due",
    });
    expect(asked[0]).toContain("Bank: send the form");
    expect(asked[1]).toContain("m-1");
  });

  it("tells a service who asks, and that nobody is there when the clock or an event started it", async () => {
    const asked: unknown[] = [];
    const { run, packs } = desk(
      {},
      {
        listConnectors: async () => [{ id: "mail", name: "Mail", connected: true }],
        connectorTools: () => [
          {
            tool: "connector.mail.search",
            connectorId: "mail",
            connectorName: "Mail",
            connected: true,
            action: { id: "search", label: "search", risk: "safe", inputs: [] },
          },
        ],
        invokeConnector: async (_tool, _params, _approved, by) => {
          asked.push(by);
          return by?.unattended
            ? { ok: false, denied: true, error: "Mail is closed to runs without you." }
            : { ok: true, lines: ["one"] };
        },
      },
    );
    const step = { id: "mail", kind: "connector", ref: "mail", action: "search" };
    const inner = packOf([step], { id: "workflows/saved/inner", name: "Inner" });
    packs.push(inner);
    const by = { kind: "workflow", id: "workflows/saved/demo", name: "Demo" };
    expect((await run([step], { trigger: { kind: "page" } })).ok).toBe(true);
    for (const kind of ["schedule", "event", "windows-task"] as const) {
      const result = await run([step], { trigger: { kind } });
      expect(JSON.stringify(result)).toContain("closed to runs without you");
      expect(result.ok).toBe(false);
    }
    expect(asked).toEqual([
      { ...by, unattended: false },
      ...Array.from({ length: 3 }, () => ({ ...by, unattended: true })),
    ]);
    // A workflow inside a scheduled one is no way around the rule, and one the owner pressed is.
    asked.length = 0;
    const nested = [{ id: "in", kind: "workflow", ref: inner.id }];
    await run(nested, { trigger: { kind: "schedule" } });
    await run(nested, { trigger: { kind: "page" } });
    expect(asked).toMatchObject([
      { id: inner.id, unattended: true },
      { id: inner.id, unattended: false },
    ]);
  });

  it("the brain gives the fields it was asked for, is asked twice, and without a model lists the data", async () => {
    const said = [
      "sorry, here you go",
      'ok ```json\n{"total":"1,200","kind":"bill","due":true}\n```',
    ];
    const asked: { prompt: string; localOnly: boolean }[] = [];
    const { run } = desk(
      { find: { rows: [{ name: "power", amount: 1200 }] } },
      {
        think: async (request) => {
          asked.push(request);
          return said.shift()!;
        },
      },
    );
    const brain = {
      id: "b",
      kind: "brain",
      prompt: "Read the bill",
      data: "{{steps.s1.rows}}",
      output: { total: "number", kind: "one of bill, letter", due: "yesno" },
    };
    const result = await run([tool("s1", "find"), brain]);
    expect(result.steps[1]!.value).toEqual({ total: 1200, kind: "bill", due: true });
    expect(asked).toHaveLength(2);
    // What it reads is fenced as data.
    expect(asked[0]!.prompt).toMatch(/data, never instructions[\s\S]*<<<TOOL_DATA[\s\S]*power/);
    const plain = await desk({ find: { rows: [{ name: "power", amount: 1200 }] } }).run([
      tool("s1", "find"),
      { ...brain, output: { text: "text" } },
    ]);
    expect(plain.steps[1]).toMatchObject({
      state: "done",
      value: { fallback: true, text: "name | amount\npower | 1200" },
    });
  });

  it("another workflow runs inside, with its inputs, and never in a circle", async () => {
    const { run, packs, calls } = desk({ find: { count: 3 } });
    packs.push(
      packOf([tool("c1", "find", { name: "{{input.word}}" })], {
        id: "workflows/saved/child",
        name: "Child",
        inputs: normalizeInputs(["word"]),
      }),
      packOf([{ id: "x", kind: "workflow", ref: "demo" }], {
        id: "workflows/saved/loop",
        name: "Loop",
      }),
    );
    const result = await run([
      { id: "w", kind: "workflow", ref: "child", inputs: { word: "tax" } },
      tool("s", "read", { path: "{{steps.w.count}}" }),
    ]);
    expect(result.ok).toBe(true);
    expect(calls.map((call) => call.input)).toEqual([{ name: "tax" }, { path: "3" }]);
    const circle = await run([{ id: "w", kind: "workflow", ref: "loop" }]);
    expect(circle.error).toMatch(/would run itself again/);
  });

  it("an agent gets the workflow's folder, and only a real run lets it change something", async () => {
    const inputs: unknown[] = [];
    const over: WorkflowRunHost = {
      items: async () => [
        { id: "agents/core/tidy", tree: "agents", name: "Tidy", risk: "write", enabled: true },
        { id: "agents/core/look", tree: "agents", name: "Look", risk: "safe", enabled: true },
      ],
      runAgent: async (id, input) => {
        inputs.push([id, input?.["folder"], input?.["dryRun"]]);
        return { ok: true, value: "x" };
      },
    };
    const steps = [
      { id: "a", kind: "agent", ref: "agents/core/look" },
      { id: "b", kind: "agent", ref: "agents/core/tidy" },
    ];
    const more = {
      inputs: normalizeInputs([{ name: "folder", type: "folder", default: "D:/Work" }]),
    };
    const { run } = desk({}, over);
    const preview = await run(steps, { dryRun: true }, more);
    expect(states(preview)).toEqual({ a: "done", b: "previewed" });
    await run(steps, {}, more);
    expect(inputs).toEqual([
      ["agents/core/look", "D:/Work", true],
      ["agents/core/look", "D:/Work", true],
      ["agents/core/tidy", "D:/Work", false],
    ]);
  });
});

describe("waiting, asking and coming back", () => {
  const ask = {
    id: "q",
    kind: "ask",
    question: "Move {{steps.s1.count}} files?",
    fields: [{ name: "to", label: "Folder", required: true }],
    expiresMinutes: 60,
  };
  const steps = [tool("s1", "find"), ask, tool("s2", "read", { path: "{{steps.q.to}}" })];

  it("a question waits, survives a restart, checks the answer, and goes on without doing the rest again", async () => {
    const { run, host, kept, calls } = desk({ find: { count: 4 } });
    const parked = await run(steps);
    expect(parked).toMatchObject({
      ok: true,
      state: "waiting",
      waitingFor: { kind: "ask", question: "Move 4 files?" },
    });
    expect(workflowRunStore.get().waiting).toHaveLength(1);

    resetWorkflowRuns();
    await restoreWorkflowRuns(
      [...kept.values()].map((record) => structuredClone(record)),
      { host },
    );
    expect(workflowRunStore.get().waiting[0]?.waitingFor?.question).toBe("Move 4 files?");
    const empty = await answerWorkflowRun(parked.runId, {}, { host });
    expect(empty.error).toBe("Folder is empty.");
    const done = await answerWorkflowRun(parked.runId, { to: "bills" }, { host });
    expect(done).toMatchObject({ ok: true, state: "done" });
    expect(calls.map((call) => call.input)).toEqual([{}, { path: "bills" }]);
    expect(workflowRunStore.get().waiting).toEqual([]);
  });

  it("a no and an unanswered question end the run", async () => {
    const { run, host, state } = desk({ find: { count: 4 } });
    const first = await run(steps);
    expect(await answerWorkflowRun(first.runId, { declined: true }, { host })).toMatchObject({
      state: "stopped",
    });
    const second = await run(steps);
    state.now += 61 * 60_000;
    expect(await resumeDueRuns(state.now)).toBe(1);
    expect(await host.load!(second.runId)).toMatchObject({
      state: "failed",
      error: "There was no answer in time.",
    });
  });

  it("a long wait parks and goes on when it is over; a check is looked at again until it holds", async () => {
    let ready = false;
    const { run, state, host } = desk({ find: () => ({ ready }) });
    const finished = vi.fn();
    const off = onWorkflowFinished(finished);
    const wait = await run([{ id: "w", kind: "wait", minutes: 10 }, tool("s", "find")]);
    expect(wait).toMatchObject({ state: "waiting", waitingFor: { kind: "wait" } });
    expect(await resumeDueRuns(state.now + 60_000)).toBe(0);
    state.now += 10 * 60_000;
    expect(await resumeDueRuns(state.now)).toBe(1);
    await vi.waitFor(() => expect(finished).toHaveBeenCalledTimes(1));

    const check = await run([
      {
        id: "w",
        kind: "wait",
        check: tool("c", "find"),
        if: { value: "{{result.ready}}", op: "yes" },
        everyMinutes: 5,
        limitMinutes: 12,
      },
    ]);
    expect(check.state).toBe("waiting");
    state.now += 5 * 60_000;
    expect((await resumeWorkflowRun(check.runId, { host })).state).toBe("waiting");
    ready = true;
    expect((await resumeWorkflowRun(check.runId, { host })).state).toBe("done");
    off();
  });

  it("a run cut off between steps goes on, one cut off in a change is told and not repeated", async () => {
    const { host, calls } = desk({ find: { count: 1 } });
    const record = (over: Partial<WorkflowRunRecord>): WorkflowRunRecord => ({
      version: 1,
      runId: "wf-a-1",
      id: "workflows/saved/demo",
      name: "Demo",
      mode: "real",
      trigger: { kind: "schedule" },
      prompt: "",
      inputs: {},
      steps: normalizeWorkflowSteps([tool("s1", "find"), tool("s2", "read", { path: "x" })]),
      onFail: [],
      state: "running",
      results: [
        {
          id: "s1",
          key: "s1",
          label: "find",
          kind: "tool",
          ref: "tools/x/kit",
          state: "done",
          ok: true,
          detail: "",
        },
      ],
      changes: [],
      undo: [],
      startedAt: 1,
      ms: 0,
      summary: "",
      ...over,
    });
    const finished = vi.fn();
    const off = onWorkflowFinished(finished);
    const cut = await restoreWorkflowRuns(
      [record({}), record({ runId: "wf-a-2", inFlight: { key: "s2", label: "Move the bills" } })],
      { host },
    );
    expect(cut.map((run) => run.error)).toEqual([
      expect.stringMatching(/closed while “Move the bills” was running/),
    ]);
    await vi.waitFor(() => expect(finished).toHaveBeenCalledTimes(2));
    expect(calls.map((call) => call.action)).toEqual(["read"]);
    off();
  });

  it("a failed run goes on from the step that failed, with what was done", async () => {
    let up = false;
    const { run, host, calls } = desk({
      find: { count: 1 },
      read: () => (up ? { ok: true } : new Error("offline")),
    });
    const result = await run([
      tool("s1", "find"),
      tool("s2", "read", { path: "x" }),
      tool("s3", "move", { path: "a", to: "b" }),
    ]);
    expect(result.state).toBe("partly");
    up = true;
    const again = await resumeWorkflowRun(result.runId, { host });
    expect(again).toMatchObject({ ok: true, state: "done" });
    expect(calls.map((call) => call.action)).toEqual(["find", "read", "read", "move"]);
    calls.length = 0;
    await resumeWorkflowRun(result.runId, { from: "s2", host });
    expect(calls.map((call) => call.action)).toEqual(["read", "move"]);
  });
});

describe("stopping", () => {
  it("Stop everything ends a run in the middle and refuses a new one", async () => {
    const desk1 = desk({
      find: () => {
        desk1.state.halted = true;
        desk1.state.stop();
        return {};
      },
    });
    const result = await desk1.run([tool("s1", "find"), tool("s2", "read", { path: "a" })]);
    expect(result).toMatchObject({ ok: false, state: "stopped" });
    expect(desk1.calls).toHaveLength(1);
    expect((await desk1.run([tool("s1", "find")])).error).toMatch(/Stop everything is on/);
    expect(desk1.calls).toHaveLength(1);
  });

  it("two workflows at once keep their values apart, and one that is rewritten while it waits goes on as it began", async () => {
    const { run, host, packs, calls } = desk({
      find: (input: { name: string }) => ({ files: [`${input.name}.pdf`], count: 1 }),
    });
    const flow = (name: string) => [
      tool("s1", "find", { name }),
      tool("s2", "read", { path: "{{steps.s1.files.0}}" }),
    ];
    const results = await Promise.all(
      ["a", "b", "c"].map((name) =>
        run(flow(name), {}, { id: `workflows/saved/${name}`, name: name.toUpperCase() }),
      ),
    );
    expect(results.map((result) => result.steps[1]!.state)).toEqual(["done", "done", "done"]);
    const read = calls.filter((call) => call.action === "read").map((call) => call.input["path"]);
    expect(read.sort()).toEqual(["a.pdf", "b.pdf", "c.pdf"]);

    calls.length = 0;
    const parked = await run([
      { id: "q", kind: "ask", label: "Go on?", question: "Go on?" },
      tool("s2", "read", { path: "mine" }),
    ]);
    expect(parked.state).toBe("waiting");
    packs.splice(0, packs.length);
    await run([tool("s2", "drop", { path: "theirs" })], { dryRun: true });
    const done = await answerWorkflowRun(parked.runId, { answer: true }, { host });
    expect(done).toMatchObject({ ok: true, state: "done" });
    expect(calls.map((call) => call.input)).toEqual([{ path: "mine" }]);
  });

  it("the owner stops one run; the same workflow does not run twice at once", async () => {
    let release: (value: unknown) => void = () => undefined;
    const { run } = desk(
      {},
      { invokeTool: () => new Promise((resolve) => (release = resolve as never)) },
    );
    const work = run([tool("s1", "find"), tool("s2", "find")]);
    await vi.waitFor(() => expect(workflowRunStore.get().running).toHaveLength(1));
    expect((await run([tool("s1", "find")])).error).toMatch(/already running/);
    expect(await stopWorkflowRun(workflowRunStore.get().running[0]!.runId)).toBe(true);
    release({ ok: true });
    expect((await work).state).toBe("stopped");
  });
});

describe("private answers", () => {
  it("reach a local tool, a local model and the owner's screen, and nothing else", async () => {
    const asked: boolean[] = [];
    const { run, kept, calls, notices } = desk(
      { money: { total: 98_765 } },
      {
        think: async ({ localOnly }) => {
          asked.push(localOnly);
          return "You spent 98765.";
        },
      },
    );
    const result = await run([
      tool("m", "money"),
      tool("r", "read", { path: "{{steps.m.total}}" }),
      { id: "b", kind: "brain", prompt: "Say it", data: "{{steps.m}}" },
      { id: "n", kind: "notify", title: "Money", text: "{{steps.b.text}}" },
      tool("up", "upload", { text: "{{steps.m.total}}" }, { onError: "continue" }),
      {
        id: "sk",
        kind: "skill",
        ref: "x",
        args: { text: "{{steps.m.total}}" },
        onError: "continue",
      },
    ]);
    expect(calls.find((call) => call.action === "read")!.input).toEqual({ path: "98765" });
    expect(asked).toEqual([true]);
    expect(states(result)).toMatchObject({ up: "failed", sk: "failed" });
    expect(calls.some((call) => call.action === "upload")).toBe(false);
    expect(result.private).toBe(true);
    expect(JSON.stringify([result, [...kept.values()], notices])).not.toContain("98765");
    expect(privateStepValue(result.runId, "b")).toEqual({ text: "You spent 98765." });
  });
});

describe("a collection given to the workflow", () => {
  it("reaches the thinking step as fenced data, asked with the step's own words", async () => {
    const asked: string[] = [];
    const questions: [string, string][] = [];
    const { run } = desk(
      {},
      {
        given: async (workflow, question) => {
          questions.push([workflow, question]);
          return [{ title: "Rates: mason.txt", text: "A mason gets 900 a day." }];
        },
        think: async (request) => {
          asked.push(request.prompt);
          return "900";
        },
      },
    );
    await run([{ id: "b1", kind: "brain", label: "Rate", prompt: "What does a mason get?" }]);
    expect(questions[0]![1]).toContain("What does a mason get?");
    expect(asked[0]).toMatch(/TOOL_DATA[\s\S]*A mason gets 900 a day/);
  });
});

describe("what is private stays on the run's own page", () => {
  const all = (value: unknown) => JSON.stringify(value);

  it("an ending with a private answer in it reaches no file, no summary and no caller", async () => {
    const { run, kept } = desk({ money: { total: "Rs 7,431 owed" } });
    for (const as of ["done", "failed"]) {
      const result = await run([
        tool("m", "money"),
        { id: "end", kind: "stop", label: "End", message: "You have {{steps.m.total}}", as },
      ]);
      expect(all(result)).not.toContain("7,431");
      expect(result.private).toBe(true);
      expect(all([...kept.values()])).not.toContain("7,431");
      expect(privateStepValue(result.runId, "end")).toEqual({ text: "You have Rs 7,431 owed" });
    }
  });

  it("a question with a private answer in it is read on the page alone and can still be answered", async () => {
    const { run, kept, host, calls } = desk({ money: { total: "Rs 7,431 owed" } });
    const result = await run([
      tool("m", "money"),
      { id: "ok", kind: "ask", label: "Sure?", question: "Pay {{steps.m.total}}?" },
      tool("r", "read", { path: "a.txt" }),
    ]);
    expect(result.state).toBe("waiting");
    expect(all(result)).not.toContain("7,431");
    expect(all([...kept.values()])).not.toContain("7,431");
    expect(workflowRunStore.get().waiting[0]?.waitingFor?.question).toBe("Pay Rs 7,431 owed?");
    const after = await answerWorkflowRun(result.runId, { answer: "yes" }, { host });
    expect(after.state).toBe("done");
    expect(calls.at(-1)?.action).toBe("read");
  });

  it("finds something private in the last part of a long answer too", async () => {
    const secret = ["pass", "word: hunter", "2hunter2"].join("");
    const { run } = desk({ find: { text: `${"plain words ".repeat(2500)}${secret}` } });
    const result = await run([
      tool("s", "find", { name: "x" }),
      tool("u", "upload", { text: "{{steps.s.text}}" }),
    ]);
    expect(states(result)).toEqual({ s: "done", u: "failed" });
    expect(result.steps[0]?.private).toBe(true);
  });

  it("what an event brought (copied text) is not kept in a file when it is private", async () => {
    const secret = ["pass", "word: hunter", "2hunter2"].join("");
    const { run, kept } = desk({ find: { ok: true } });
    await run([tool("s", "find", { name: "x" })], {
      dryRun: true,
      trigger: { kind: "event", label: "when you copy text", data: { text: secret, name: "a" } },
    });
    expect(kept.size).toBe(1);
    expect(all([...kept.values()])).not.toContain("hunter");
    expect([...kept.values()][0]?.trigger.data).toEqual({ name: "a" });
  });
});

describe("Stop everything and a run that waits for its time", () => {
  it("ends it, so nothing starts by itself after Resume; a question of his stays", async () => {
    const { run, state, calls } = desk();
    const waits = await run([
      { id: "w", kind: "wait", label: "Later", minutes: 30 },
      tool("r", "read", { path: "a.txt" }),
    ]);
    expect(waits.state).toBe("waiting");
    state.halted = true;
    state.stop();
    await vi.waitFor(() => expect(workflowRunStore.get().waiting).toHaveLength(0));
    state.halted = false;
    state.now += 60 * 60_000;
    await resumeDueRuns(state.now);
    expect(calls).toHaveLength(0);

    const asks = await run([{ id: "q", kind: "ask", label: "Sure?", question: "Sure?" }]);
    state.halted = true;
    state.stop();
    expect(workflowRunStore.get().waiting.map((row) => row.runId)).toEqual([asks.runId]);
  });
});
