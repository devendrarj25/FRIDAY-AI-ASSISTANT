// @vitest-environment jsdom
/**
 * Flow Studio and workflows, by its buttons: "Run from here" goes on with a real run, "Open in Builder" opens the
 * workflow behind a drawing or makes steps of any other one, and every row of buttons and tabs has room to be pressed.
 */
import { act, createElement } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@xyflow/react/dist/style.css", () => ({}));

import { FlowStudioHost } from "../../src/components/friday/FlowStudio";
import { resetWorkflowRuns } from "../../src/lib/friday/brain/workflow-engine";
import type { WorkflowPackManifest } from "../../src/lib/friday/brain/workflow-forge";
import { normalizeWorkflowSteps } from "../../src/lib/friday/brain/workflow-model";
import { importMermaid } from "../../src/lib/friday/flow-graph";
import { flowStudio } from "../../src/lib/friday/flow-studio-store";
import { workflowGraph } from "../../src/lib/friday/flow-workflow";
import { workflowBuilder } from "../../src/lib/friday/workflow-builder-store";
import { click, mountInRouter, settle } from "./helpers/dom-mount";

const pack: WorkflowPackManifest = {
  id: "workflows/saved/two",
  name: "Two steps",
  description: "",
  category: "saved",
  schedule: "on demand",
  risk: "safe",
  enabled: true,
  steps: normalizeWorkflowSteps([
    { id: "a", label: "First", kind: "notify", title: "One" },
    { id: "b", label: "Second", kind: "notify", title: "Two" },
  ]),
};
let saved: Record<string, unknown>[];

beforeAll(() => {
  const holder = globalThis as { ResizeObserver?: unknown; DOMMatrixReadOnly?: unknown };
  holder.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  holder.DOMMatrixReadOnly ??= class {
    m22 = 1;
  };
});
afterEach(() => {
  resetWorkflowRuns();
  workflowBuilder.close();
  flowStudio.close();
  flowStudio.setView("graph");
  document.body.innerHTML = "";
  delete (window as unknown as { friday?: unknown }).friday;
});

function bridge(runs: Record<string, unknown>[] = []) {
  saved = [];
  const known: Record<string, unknown> = {
    isDesktop: true,
    listCapabilities: async () => ({ items: [{ ...pack, tree: "workflows", segment: "saved" }] }),
    listToolPacks: async () => ({ ok: true, tools: [] }),
    workflowRuns: async () => ({ ok: true, runs }),
    workflowRunRecord: async () => ({ ok: true, run: structuredClone(runs[0]) }),
    saveWorkflowRun: async (run: Record<string, unknown>) => {
      saved.push(structuredClone(run));
      return { ok: true };
    },
  };
  (window as unknown as { friday?: unknown }).friday = new Proxy(known, {
    get: (target, key) =>
      typeof key !== "string"
        ? undefined
        : key in target
          ? target[key]
          : /^on[A-Z]/.test(key)
            ? () => () => undefined
            : async () => null,
    has: () => true,
  });
}
const text = (node: Element | null) => (node?.textContent ?? "").replace(/\s+/g, " ").trim();
const button = (name: string) =>
  [...document.querySelectorAll("button")].find((b) => text(b) === name) ?? null;
async function until(ready: () => unknown, what: string) {
  for (let i = 0; i < 150; i += 1) {
    if (ready()) return;
    await act(async () => {
      await new Promise((next) => setTimeout(next, 20));
    });
  }
  throw new Error(`${what} did not happen: ${text(document.body).slice(0, 1200)}`);
}
async function open(graph: Parameters<typeof flowStudio.openBoard>[0]) {
  flowStudio.setView("list");
  flowStudio.openBoard(graph);
  const view = await mountInRouter(createElement(FlowStudioHost), "/");
  await until(() => document.querySelector('[aria-label="Flow boxes"]'), "the studio");
  return view;
}
const box = (label: string) =>
  [...document.querySelectorAll('[aria-label="Flow boxes"] button')].find((b) =>
    text(b).startsWith(label),
  );

describe("a workflow in Flow Studio", () => {
  it("goes on with the run that ended part way, from the chosen step", async () => {
    bridge([
      {
        version: 1,
        runId: "wf-half1-1",
        id: pack.id,
        name: pack.name,
        mode: "real",
        trigger: { kind: "page" },
        prompt: "",
        inputs: {},
        steps: pack.steps,
        onFail: [],
        state: "failed",
        results: [
          {
            id: "a",
            key: "a",
            label: "First",
            kind: "notify",
            ref: "notify",
            state: "done",
            ok: true,
            detail: "One",
          },
          {
            id: "b",
            key: "b",
            label: "Second",
            kind: "notify",
            ref: "notify",
            state: "failed",
            ok: false,
            detail: "no",
          },
        ],
        changes: [],
        undo: [],
        startedAt: 1,
        endedAt: 2,
        ms: 1,
        summary: "",
      },
    ]);
    const view = await open(workflowGraph(pack));
    await click(box("Second"));
    await click(button("Run from here"));
    await until(() => saved.some((run) => run["state"] === "done"), "the run");
    expect(text(document.body)).toContain("Two steps finished");
    await view.unmount();
  });

  it("says so when there is nothing to go on with", async () => {
    bridge();
    const view = await open(workflowGraph(pack));
    await click(box("First"));
    await click(button("Run from here"));
    await until(() => text(document.body).includes("nothing to go on with"), "the answer");
    await view.unmount();
  });

  it("opens the workflow itself in the Builder, saved as it is", async () => {
    bridge();
    const view = await open(workflowGraph(pack));
    await click(button("Open in Builder"));
    await until(() => workflowBuilder.get().draft, "the draft");
    await settle(4);
    expect(workflowBuilder.get().draft).toMatchObject({ id: pack.id, name: "Two steps" });
    expect(workflowBuilder.dirty()).toBe(false);
    expect(flowStudio.getSnapshot().open).toBe(false);
    expect(view.path()).toBe("/workflows");
    await view.unmount();
  });
});

describe("any other drawing", () => {
  it("becomes the steps of a new workflow, with the boxes no tool fits named", async () => {
    bridge();
    const { graph } = importMermaid(
      "flowchart TD\nA[Polish the moon] --> B{Shiny?}\nB -->|yes| C[Clap]\nB -->|no| D[Sigh]",
    );
    const view = await open(graph);
    await click(box("Polish"));
    // Nothing behind it can run, so it offers no run.
    expect(button("Run from here")).toBeNull();
    await click(button("Open in Builder"));
    await until(() => workflowBuilder.get().draft, "the draft");
    const { draft, note } = workflowBuilder.get();
    expect(draft!.id).toBeUndefined();
    expect(draft!.steps.map((step) => step.kind)).toContain("branch");
    expect(note).toContain("Polish the moon");
    expect(workflowBuilder.dirty()).toBe(true);
    await view.unmount();
  });

  it("keeps its rows at their height in the dialog, each with its name", async () => {
    bridge();
    const view = await open(workflowGraph(pack));
    // Squeezed rows (a tab row four pixels high) could not be pressed.
    expect(document.querySelector('[role="dialog"]')!.className).toContain("[&>*]:shrink-0");
    for (const name of ["Edit", "Look", "Understand", "Export"])
      expect(document.querySelector(`[role="group"][aria-label="${name}"] button`)).toBeTruthy();
    const keep = button("Keep 200")!;
    await click(keep);
    expect(button("Keep 40")).toBeTruthy();
    await click(button("Keep 40"));
    await view.unmount();
  });
});
