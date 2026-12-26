/**
 * Workflows on the canvas and drawings as workflows: every step and side drawn, a run replayed without its private
 * answers, a diagram's decisions kept, and an n8n export turned into steps with what could not be turned named.
 */
import { afterEach, describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { importMermaid, validateFlowGraph } from "../../src/lib/friday/flow-graph";
import {
  describeDiagram,
  openWorkflowInStudio,
  runWorkflowFrom,
  stepsFromDiagram,
  workflowGraph,
  workflowOfGraph,
} from "../../src/lib/friday/flow-workflow";
import { flowStudio } from "../../src/lib/friday/flow-studio-store";
import {
  checkSteps,
  insertStep,
  mapStep,
  moveStep,
  normalizeTriggers,
  normalizeWorkflowSteps,
  removeStep,
  STEP_FORMS,
  STEP_KINDS,
  workflowForgeGuide,
} from "../../src/lib/friday/brain/workflow-model";
import type { WorkflowPackManifest } from "../../src/lib/friday/brain/workflow-forge";
import type { WorkflowRunRecord } from "../../src/lib/friday/brain/workflow-engine";
import { KIND_ICON, stepsToFlow } from "../../src/lib/friday/workflow-visual-model";

const { fromN8n } = createRequire(import.meta.url)("../../electron/workflow-n8n.cjs") as {
  fromN8n: (source: unknown) => {
    ok: boolean;
    error?: string;
    pack: { steps: unknown[]; triggers?: unknown; description: string };
    mapped: number;
    unmapped: { name: string }[];
  };
};
afterEach(() => flowStudio.close());

const pack: WorkflowPackManifest = {
  id: "workflows/saved/bills",
  name: "Bills",
  description: "",
  category: "saved",
  schedule: "daily 9am",
  risk: "write",
  enabled: true,
  triggers: normalizeTriggers([{ kind: "file", folder: "Bills", enabled: false }]),
  steps: normalizeWorkflowSteps([
    { id: "a", label: "Find", kind: "tool", ref: "tools/x/kit", action: "find" },
    {
      id: "b",
      label: "Any?",
      kind: "branch",
      if: { value: "{{steps.a.count}}", op: "greater", than: 0 },
      then: [
        {
          id: "e",
          kind: "for-each",
          items: "{{steps.a.files}}",
          steps: [{ id: "i", label: "Move", kind: "tool", ref: "tools/x/kit", risk: "write" }],
        },
      ],
      else: [{ id: "s", kind: "stop", message: "Nothing" }],
    },
    { id: "n", kind: "notify", title: "Done" },
  ]),
};

describe("a workflow on the canvas", () => {
  it("draws its triggers, both sides, the inside of a loop, and what follows them", () => {
    const graph = workflowGraph(pack);
    expect(workflowOfGraph(graph)).toBe(pack.id);
    expect(graph.nodes.map((node) => [node.id, node.kind])).toEqual([
      ["trigger-1", "trigger"],
      ["trigger-2", "trigger"],
      ["a", "tool"],
      ["b", "condition"],
      ["e", "loop"],
      ["i", "tool"],
      ["s", "error"],
      ["n", "note"],
    ]);
    expect(graph.edges.map((edge) => `${edge.source}>${edge.target}:${edge.label ?? ""}`)).toEqual([
      "trigger-1>a:",
      "trigger-2>a:",
      "a>b:",
      "b>e:yes",
      "e>i:each",
      "b>s:no",
      "e>n:",
    ]);
    expect(validateFlowGraph(graph)).toEqual([]);
    const { nodes, edges } = stepsToFlow(pack.steps);
    expect(nodes.map((node) => node.id)).toEqual(["a", "b", "e", "i", "s", "n"]);
    expect(edges.find((edge) => edge.target === "s")?.label).toBe("no");
  });

  it("replays a run with what each step did, never a private answer", async () => {
    const step = (id: string, state: string, over = {}) => ({
      id,
      key: id,
      label: id,
      kind: "tool",
      ref: "x",
      state,
      ok: true,
      detail: `${id} said this`,
      ...over,
    });
    openWorkflowInStudio(pack, {
      runId: "wf-1-1",
      startedAt: 5,
      results: [step("a", "done"), step("i", "failed"), step("n", "done", { private: true })],
    } as unknown as WorkflowRunRecord);
    const studio = flowStudio.getSnapshot();
    expect(studio.board?.title).toBe("Bills");
    expect(studio.events.map((event) => [event.nodeId, event.status, event.detail])).toEqual([
      ["a", "ok", "a said this"],
      ["i", "failed", "i said this"],
      ["n", "ok", undefined],
    ]);
    expect(await runWorkflowFrom({ id: "master" }, "a")).toMatchObject({ ok: false });
    expect((await runWorkflowFrom(workflowGraph(pack), "a")).detail).toMatch(
      /nothing to go on with/,
    );
  });
});

describe("a drawing as a workflow", () => {
  const drawn = importMermaid(
    'flowchart TD\nA["Read the bill"] --> B{Is it paid?}\nB -->|yes| C["File it"]\nB -- no --> D["Remind me"]\nC --> E["Tell me"]\nD --> E',
  );
  it("keeps the order, the decision and what comes after both sides, in words and in steps", async () => {
    expect(drawn.issues).toEqual([]);
    expect(describeDiagram(drawn.graph)).toBe(
      [
        "1. Read the bill",
        "2. Is it paid?",
        "   If yes:",
        "      1. File it",
        "   If no:",
        "      1. Remind me",
        "3. Tell me",
      ].join("\n"),
    );
    const { steps, open } = await stepsFromDiagram(drawn.graph, (label) =>
      label === "File it"
        ? { kind: "tool", ref: "tools/x/kit", action: "move", risk: "write" }
        : null,
    );
    expect(steps.map((step) => step.kind)).toEqual(["note", "ask", "branch", "note"]);
    expect(steps[2]).toMatchObject({
      then: [{ kind: "tool", action: "move", risk: "write" }],
      else: [{ label: "Remind me" }],
    });
    expect(open).toEqual(["Read the bill", "Remind me", "Tell me"]);
    expect(checkSteps(steps)).toEqual([]);
  });
});

describe("the form and the edits of a step", () => {
  it("every kind has a form, an icon and a line for the writer", () => {
    for (const kind of STEP_KINDS) {
      expect(STEP_FORMS[kind].kind).toBe(kind);
      expect(KIND_ICON[kind]).toBeTruthy();
      if (kind !== "note") expect(workflowForgeGuide()).toContain(`- ${kind}:`);
    }
  });

  it("changes, moves, adds and removes a step wherever it is", () => {
    const [a, b, n] = pack.steps;
    const ids = (steps: { id: string }[]) => steps.map((step) => step.id);
    expect(ids(moveStep(pack.steps, "n", -1))).toEqual(["a", "n", "b"]);
    const added = insertStep(pack.steps, { ...a!, id: "x" }, { into: { id: "b", list: "else" } });
    expect(ids(added[1]!.else!)).toEqual(["s", "x"]);
    expect(ids(moveStep(added, "x", -1)[1]!.else!)).toEqual(["x", "s"]);
    expect(ids(insertStep(pack.steps, { ...a!, id: "x" }, { afterId: "a" }))).toEqual([
      "a",
      "x",
      "b",
      "n",
    ]);
    expect(removeStep(added, "x")).toEqual(pack.steps);
    expect(
      mapStep(pack.steps, "i", (step) => ({ ...step, label: "Go" }))[1]!.then![0]!.steps![0]!.label,
    ).toBe("Go");
    expect(pack.steps).toEqual([a, b, n]);
  });

  it("says what is wrong while it is written", () => {
    const wrong = checkSteps(
      normalizeWorkflowSteps([
        {
          id: "a",
          label: "First",
          kind: "tool",
          ref: "tools/x/kit",
          args: { p: "{{steps.b.x}} {{input.gone}}" },
        },
        { id: "b", label: "Second", kind: "branch" },
        { id: "b", label: "Third", kind: "notify", title: "{{item}}" },
      ]),
    );
    expect(wrong.map((row) => `${row.label}: ${row.problem}`)).toEqual([
      "First: {{steps.b}} runs after this step.",
      "First: {{input.gone}} is not an input of this workflow.",
      "Second: The condition is missing.",
      'Third: Two steps are called "b".',
      "Third: {{item}} only works inside a For each.",
    ]);
  });
});

describe("an n8n export", () => {
  const node = (name: string, type: string, parameters = {}) => ({
    name,
    type: `n8n-nodes-base.${type}`,
    parameters,
  });
  const to = (...names: string[]) => names.map((name) => ({ node: name, type: "main", index: 0 }));
  const source = {
    name: "Order check",
    nodes: [
      node("Each morning", "scheduleTrigger", {
        rule: { interval: [{ field: "days", triggerAtHour: 7, triggerAtMinute: 30 }] },
      }),
      node("Get orders", "httpRequest", { url: "https://example.com/orders" }),
      node("Many?", "if", {
        conditions: {
          conditions: [
            {
              leftValue: "={{ $json.total }}",
              rightValue: 5,
              operator: { type: "number", operation: "gt" },
            },
          ],
        },
      }),
      node("Post it", "slack", { operation: "post" }),
      node("Crunch", "code", { jsCode: "return process.env" }),
      node("Pause", "wait", { amount: 2, unit: "minutes" }),
    ],
    connections: {
      "Each morning": { main: [to("Get orders")] },
      "Get orders": { main: [to("Many?")] },
      "Many?": { main: [to("Post it"), to("Crunch")] },
      "Post it": { main: [to("Pause")] },
      Crunch: { main: [to("Pause")] },
    },
  };
  it("becomes real steps in order, with both sides, and names what has no step here", () => {
    const answer = fromN8n(JSON.stringify(source));
    expect(answer).toMatchObject({ ok: true, mapped: 5, unmapped: [{ name: "Crunch" }] });
    expect(answer.pack.triggers).toEqual([{ kind: "schedule", when: "daily 07:30" }]);
    expect(answer.pack.steps).toMatchObject([
      {
        kind: "tool",
        ref: "tools/data/http-client",
        action: "get",
        args: { url: "https://example.com/orders" },
      },
      {
        kind: "branch",
        if: { value: "{{previous.total}}", op: "greater", than: 5 },
        then: [{ kind: "connector", ref: "slack", action: "post", risk: "write" }],
        else: [{ kind: "note", label: "Crunch (n8n step code, not converted)" }],
      },
      { kind: "wait", minutes: 2 },
    ]);
    expect(JSON.stringify(answer)).not.toContain("process.env");
    expect(checkSteps(normalizeWorkflowSteps(answer.pack.steps))).toEqual([]);
    // The page's own import takes the same way.
    const { healWorkflowPack } = createRequire(import.meta.url)("../../electron/workflow-pack.cjs");
    const healed = healWorkflowPack(source).pack;
    expect(healed.steps.map((step: { kind: string }) => step.kind)).toEqual([
      "tool",
      "branch",
      "wait",
    ]);
    expect(healed.triggers).toHaveLength(1);
    expect(healed.description).toMatch(/Still to do by hand: Crunch/);
    expect(fromN8n({ name: "x" }).ok).toBe(false);
    expect(fromN8n("not json").error).toMatch(/not JSON/);
  });
});
