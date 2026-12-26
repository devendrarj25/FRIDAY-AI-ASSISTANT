// @vitest-environment jsdom
/**
 * The Workflows page as the owner uses it: every section, a preview, a real run with its question, its record, going on
 * from the failed step, a trigger's switch, and a workflow built, saved and approved in the Builder. The run engine is
 * the real one; only the desktop bridge is a stand-in.
 */
import { act, createElement } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@xyflow/react/dist/style.css", () => ({}));

import { CapabilityPage } from "../../src/components/friday/capability/CapabilityPage";
import { ShellPresenceContext } from "../../src/components/friday/shell-presence";
import { workflowsConfig } from "../../src/components/friday/workflows/workflows-config";
import { resetWorkflowRuns } from "../../src/lib/friday/brain/workflow-engine";
import { flowStudio } from "../../src/lib/friday/flow-studio-store";
import { workflowBuilder } from "../../src/lib/friday/workflow-builder-store";
import { clearTriggerSwitches } from "../../src/lib/friday/workflow-trigger-switches";
import { click, mountInRouter, settle } from "./helpers/dom-mount";

type Row = Record<string, unknown>;
const item = (over: Row): Row => ({
  tree: "workflows",
  segment: "saved",
  origin: "app",
  version: "1.0.0",
  description: "",
  category: "home",
  path: "",
  permissions: [],
  inputs: [],
  risk: "safe",
  enabled: false,
  configured: true,
  updatedAt: 0,
  phrases: [],
  aliases: [],
  schedule: "on demand",
  needs: [],
  ...over,
});

const ASK = "workflows/saved/ask-first";
const TIMED = "workflows/saved/timed";
let items: Row[];
let runs: Map<string, Row>;
let tool: ReturnType<typeof vi.fn<(...args: unknown[]) => Promise<unknown>>>;
let writes: Row[];

function bridge() {
  items = [
    item({
      id: ASK,
      name: "Ask first",
      summary: "Asks, then tells.",
      steps: [
        { id: "a", label: "Go on?", kind: "ask", ref: "ask", risk: "safe", question: "Go on?" },
        { id: "t", label: "Look", kind: "tool", ref: "tools/x/kit", action: "look", risk: "safe" },
      ],
    }),
    item({
      id: TIMED,
      name: "Timed one",
      summary: "Every day.",
      enabled: true,
      schedule: "daily 9am",
      inputs: ["who"],
      inputSpecs: [{ name: "who", label: "Who", type: "text", required: true }],
      steps: [{ id: "n", label: "Say", kind: "notify", ref: "notify", risk: "safe", title: "Hi" }],
    }),
  ];
  runs = new Map();
  writes = [];
  tool = vi.fn(async () => ({ ok: true, value: { found: 3 } }));
  const kit = {
    id: "tools/x/kit",
    tree: "tools",
    name: "Kit",
    risk: "safe",
    enabled: true,
    actions: [
      {
        name: "look",
        summary: "Looks around",
        risk: "safe",
        enabled: true,
        params: { type: "object", properties: {} },
      },
    ],
  };
  const known: Row = {
    isDesktop: true,
    listCapabilities: async () => ({ items, counts: {}, scannedAt: 1 }),
    listToolPacks: async () => ({ ok: true, tools: [kit] }),
    invokeToolPack: (...args: unknown[]) => tool(...args),
    saveWorkflowRun: async (run: Row) => {
      runs.set(String(run["runId"]), structuredClone(run));
      return { ok: true };
    },
    workflowRuns: async () => ({
      ok: true,
      runs: [...runs.values()].sort((a, b) => Number(b["startedAt"]) - Number(a["startedAt"])),
    }),
    workflowRunRecord: async (id: string) => ({ ok: runs.has(id), run: runs.get(id) }),
    checkWorkflow: async () => ({ ok: true, checks: [{ name: "Steps", ok: true, detail: "" }] }),
    verifyToolPack: async () => ({ ok: true, checks: [] }),
    verifyCapability: async () => ({ ok: true }),
    writeToolPack: async (pack: Row) => {
      writes.push(pack);
      const id = `workflows/saved/${pack["slug"] as string}`;
      items = [...items, item({ ...pack, id, origin: "workspace" })];
      return { ok: true, id };
    },
    toolRuns: async () => [],
    toolJobs: async () => ({ jobs: [] }),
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

beforeAll(() => {
  const holder = globalThis as { ResizeObserver?: unknown };
  holder.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  window.scrollTo = () => undefined;
  Element.prototype.scrollIntoView ??= () => undefined;
});

afterEach(() => {
  resetWorkflowRuns();
  workflowBuilder.close();
  clearTriggerSwitches(TIMED);
  flowStudio.close();
  document.body.innerHTML = "";
  delete (window as unknown as { friday?: unknown }).friday;
});

const text = (node: Element | null) => (node?.textContent ?? "").replace(/\s+/g, " ").trim();
const body = () => text(document.body);
const button = (name: string | RegExp, root: ParentNode = document) =>
  [...root.querySelectorAll("button")].find((b) => {
    const names = [text(b), b.getAttribute("aria-label") ?? ""];
    return names.some((n) => (typeof name === "string" ? n === name : name.test(n)));
  }) ?? null;
const panel = () => document.getElementById("workflows-panel")!;
async function until(ready: () => unknown, what: string) {
  for (let i = 0; i < 150; i += 1) {
    if (ready()) return;
    await act(async () => {
      await new Promise((next) => setTimeout(next, 20));
    });
  }
  throw new Error(`${what} did not happen: ${body().slice(0, 1500)}`);
}
const tab = async (key: string) => {
  await click(document.getElementById(`workflows-tab-${key}`));
  await settle(3);
};
async function type(field: Element | null, value: string) {
  if (!field) throw new Error("no field");
  const proto = Object.getPrototypeOf(field) as object;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
    field.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

async function open(search: Record<string, string> = {}, desktop = true) {
  if (desktop) bridge();
  const view = await mountInRouter(
    createElement(
      ShellPresenceContext.Provider,
      { value: true },
      createElement(CapabilityPage<never>, { config: workflowsConfig as never }),
    ),
    "/workflows",
  );
  if (Object.keys(search).length) await view.go("/workflows", search);
  if (desktop) await until(() => body().includes("Timed one") || search["section"], "the list");
  await settle(4);
  return view;
}

describe("the Workflows page", () => {
  it("has its six sections, a Run beside Test, and tiles that open what they count", async () => {
    const view = await open();
    const tabs = [...document.querySelectorAll('[id^="workflows-tab-"]')].map((t) =>
      t.id.slice(14),
    );
    expect(tabs).toEqual(["list", "running", "schedule", "builder", "create", "activity"]);
    expect(button("Run Ask first")).toBeTruthy();
    expect(button("Test Ask first")).toBeTruthy();
    expect(text(panel())).toMatch(/Starts.*next/);
    const tile = [...document.querySelectorAll('[aria-label="Workflows at a glance"] button')].find(
      (b) => text(b).startsWith("Running"),
    );
    await click(tile);
    await settle(3);
    expect(text(panel())).toContain("Nothing is running");
    await view.unmount();
  });

  it("previews without running anything, then runs, asks, goes on and keeps the record", async () => {
    const view = await open();
    await click(button("Test Ask first"));
    await settle(3);
    const sheet = () => document.querySelector('[role="dialog"]')!;
    await click(button("Preview", sheet()));
    await until(() => text(sheet()).includes("It asks: Go on?"), "the preview");
    expect(runs.size).toBe(0);
    // A preview does the looking steps, and nothing else.
    tool.mockClear();

    // The tab above is called Run too: this is the button.
    await click(document.getElementById("tool-test-input"));
    await until(() => sheet().querySelector('form[aria-label="Answer Ask first"]'), "the question");
    expect(tool).not.toHaveBeenCalled();
    await click(button("Yes", sheet()));
    await until(() => text(sheet()).includes("Ask first finished"), "the end");
    expect(tool).toHaveBeenCalledTimes(1);
    expect(text(sheet())).toContain("found: 3");
    expect([...runs.values()].map((run) => run["state"])).toEqual(["done"]);
    await view.unmount();
  });

  it("answers a waiting run under Running now, and goes on from the step that failed", async () => {
    const view = await open();
    tool.mockResolvedValueOnce({ ok: false, error: "The disk is asleep." });
    await click(button("Run Ask first"));
    await until(
      () => document.querySelector('form[aria-label="Answer Ask first"]'),
      "the question",
    );
    await click(
      document.querySelector('[role="dialog"] button[aria-label="Close"]') ?? button("Close"),
    );
    await until(() => button("Answer"), "the strip");
    await click(button("Answer"));
    await settle(3);
    await click(button("Yes", panel()));
    await until(() => button("Retry from the failed step", panel()), "the failure");
    expect(text(panel())).toContain("The disk is asleep.");
    await click(button("Retry from the failed step", panel()));
    await until(() => text(panel()).includes("Nothing to pick up"), "the retry");
    // Only the step that failed was done again: the question was not asked twice.
    expect(tool).toHaveBeenCalledTimes(2);
    expect(runs.size).toBe(1);
    await view.unmount();
  });

  it("opens a linked run in Activity, and hands it to Flow Studio", async () => {
    bridge();
    runs.set("wf-link1-1", {
      version: 1,
      runId: "wf-link1-1",
      id: ASK,
      name: "Ask first",
      mode: "real",
      trigger: { kind: "schedule", label: "daily 9am" },
      inputs: {},
      steps: items[0]!["steps"],
      onFail: [],
      state: "failed",
      results: [
        {
          id: "t",
          key: "t",
          label: "Look",
          kind: "tool",
          ref: "tools/x/kit",
          state: "failed",
          ok: false,
          detail: "No disk.",
        },
      ],
      changes: [],
      undo: [],
      startedAt: Date.now() - 60_000,
      endedAt: Date.now(),
      ms: 1200,
      summary: "Ask first failed: No disk.",
    });
    const kept = runs;
    const real = (window as unknown as { friday: unknown }).friday;
    const view = await mountInRouter(
      createElement(
        ShellPresenceContext.Provider,
        { value: true },
        createElement(CapabilityPage<never>, { config: workflowsConfig as never }),
      ),
      "/workflows",
    );
    expect((window as unknown as { friday: unknown }).friday).toBe(real);
    await view.go("/workflows", { section: "activity", run: "wf-link1-1" });
    await until(() => button("Run again from Look"), "the linked run");
    expect(kept.size).toBe(1);
    expect(text(panel())).toContain("by its schedule (daily 9am)");
    await click(button("See it in Flow Studio"));
    expect(flowStudio.getSnapshot()).toMatchObject({ open: true, feature: `workflow:${ASK}` });
    expect(flowStudio.getSnapshot().events.map((e) => [e.nodeId, e.status])).toEqual([
      ["t", "failed"],
    ]);
    await view.unmount();
  });

  it("lists the week and switches one trigger off without writing the workflow", async () => {
    const view = await open();
    await tab("schedule");
    expect(text(document.querySelector('[aria-label="Tomorrow"]'))).toContain("09:00");
    const toggle = () =>
      panel().querySelector<HTMLElement>('[role="switch"][aria-label="Every day at 09:00"]')!;
    expect(toggle().getAttribute("aria-checked")).toBe("true");
    await click(toggle());
    await until(() => toggle().getAttribute("aria-checked") === "false", "the switch");
    expect(document.querySelector('[aria-label="Tomorrow"]')).toBeNull();
    expect(writes).toEqual([]);
    await click(toggle());
    await until(() => document.querySelector('[aria-label="Tomorrow"]'), "the switch back");
    await view.unmount();
  });

  it("builds one from a template: problems, undo, a preview of the draft, and a save after the yes", async () => {
    const view = await open({ section: "builder" });
    await until(() => button(/^Ask me, then act/), "the templates");
    await click(button(/^Ask me, then act/));
    await until(() => document.querySelector('[data-testid="workflow-editor"]'), "the form");
    const name = [...panel().querySelectorAll("label")].find((l) => text(l) === "Name")!;
    await type(name.querySelector("input"), "My asker");
    await click(button("Open step Go on?"));
    const question = [...panel().querySelectorAll("label")].find((l) => text(l) === "Question")!;
    await type(document.getElementById(question.getAttribute("for")!), "");
    await until(() => text(panel()).includes("to settle before it can be saved"), "the problem");
    expect(button("Save")!.disabled).toBe(true);
    await click(button("Undo"));
    await until(() => !text(panel()).includes("to settle before"), "the undo");
    await until(() => !button("Save")!.disabled, "Save");

    await click(button("Preview", panel()));
    await until(() => text(panel()).includes("It asks: Shall I go on?"), "the draft's preview");
    await click(button("Save"));
    await until(() => button("Yes, save it"), "the approval");
    expect(writes).toEqual([]);
    await click(button("Yes, save it"));
    await until(() => writes.length === 1, "the write");
    expect(writes[0]).toMatchObject({ name: "My asker", enabled: false });
    await until(() => !workflowBuilder.dirty(), "the saved mark");
    await view.unmount();
  });

  it("copies, moves and removes a step from its own buttons", async () => {
    const view = await open({ section: "builder" });
    await until(() => button(/^Ask me, then act/), "the templates");
    await click(button(/^Ask me, then act/));
    await until(() => button("Copy: Go on?"), "the steps");
    await click(button("Copy: Go on?"));
    expect(workflowBuilder.get().draft!.steps).toHaveLength(3);
    await click(button("Move down: Go on?"));
    expect(workflowBuilder.get().draft!.steps.map((s) => s.label)).toEqual([
      "Go on?",
      "Go on?",
      "Yes or no",
    ]);
    await click(button("Remove: Go on?"));
    expect(workflowBuilder.get().draft!.steps).toHaveLength(2);
    await view.unmount();
  });

  it("says in the browser preview that runs belong to the desktop app", async () => {
    const view = await open({}, false);
    expect(text(panel())).toContain("Workflows run in the desktop app");
    for (const [key, words] of [
      ["running", "Runs go on in the desktop app"],
      ["schedule", "kept by the desktop app"],
      ["activity", "kept by the desktop app"],
    ] as const) {
      await tab(key);
      expect(text(panel())).toContain(words);
    }
    await view.unmount();
  });
});
