// @vitest-environment jsdom
/**
 * The n8n page: one connection that is set up in Connectors, workflows with a switch and a run that ask first, runs,
 * templates that are sent whole, files read and turned into a workflow of FRIDAY, and settings that are kept.
 */
import { act, createElement } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { N8nPage } from "../../src/components/friday/n8n/N8nPage";
import { ShellPresenceContext } from "../../src/components/friday/shell-presence";
import { N8N_TEMPLATES } from "../../src/lib/friday/n8n";
import { oldN8nState, readN8nFile } from "../../src/lib/friday/n8n-page";
import { n8nSettings, setN8nSetting } from "../../src/lib/friday/n8n-settings";
import { workflowBuilder } from "../../src/lib/friday/workflow-builder-store";
import { writeState } from "../../src/lib/friday/persist";
import { click, mountInRouter, settle } from "./helpers/dom-mount";

const ACTIONS = [
  ["workflows", "safe"],
  ["executions", "safe"],
  ["activate", "write"],
  ["deactivate", "write"],
  ["run", "write"],
  ["import", "write"],
].map(([id, risk]) => ({ id, label: id, risk, inputs: [] }));

let calls: [string, unknown][];
let connector: Record<string, unknown>;
let answers: Record<string, () => unknown>;

function bridge(over: Record<string, unknown> = {}) {
  calls = [];
  connector = {
    id: "n8n",
    name: "n8n",
    category: "custom",
    description: "",
    help: "",
    fields: [
      { id: "site", label: "Instance URL", secret: false, value: "http://localhost:5678" },
      { id: "token", label: "API key", secret: true, value: "" },
    ],
    actions: ACTIONS,
    configured: true,
    connected: true,
    account: "n8n",
    lastVerifiedAt: 0,
    lastError: "",
    ...over,
  };
  answers = {
    workflows: () => ({
      ok: true,
      data: {
        data: [
          { id: "1", name: "Morning", active: true, updatedAt: "2026-01-02T00:00:00Z" },
          { id: "2", name: "Backup", active: false },
        ],
      },
    }),
    executions: () => ({
      ok: true,
      data: {
        data: [
          {
            id: "9",
            workflowId: "1",
            status: "error",
            startedAt: "2026-01-02T08:00:00Z",
            stoppedAt: "2026-01-02T08:00:04Z",
          },
        ],
      },
    }),
  };
  const known: Record<string, unknown> = {
    isDesktop: true,
    listConnectors: async () => ({ connectors: [connector] }),
    verifyConnector: async () => {
      connector = { ...connector, connected: true, lastError: "" };
      return { ok: true };
    },
    callConnector: async (_id: string, action: string, params: unknown) => {
      calls.push([action, params]);
      return answers[action]?.() ?? { ok: true, lines: [`${action} done`] };
    },
    workflowFromN8n: async (source: { name: string }) => ({
      ok: true,
      pack: { name: source.name, steps: [{ id: "a", kind: "note", label: "Odd" }] },
      mapped: 1,
      unmapped: [{ name: "Odd", type: "x" }],
    }),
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
});
afterEach(() => {
  vi.restoreAllMocks();
  workflowBuilder.close();
  setN8nSetting("logRuns", true);
  writeState("friday.n8n.runs.v1", []);
  document.body.innerHTML = "";
  delete (window as unknown as { friday?: unknown }).friday;
});

const text = (node: Element | null) => (node?.textContent ?? "").replace(/\s+/g, " ").trim();
const panel = () => document.getElementById("n8n-panel")!;
const button = (name: string | RegExp, root: ParentNode = document) =>
  [...root.querySelectorAll("button")].find((b) =>
    [text(b), b.getAttribute("aria-label") ?? ""].some((n) =>
      typeof name === "string" ? n === name : name.test(n),
    ),
  ) ?? null;
async function until(ready: () => unknown, what: string) {
  for (let i = 0; i < 150; i += 1) {
    if (ready()) return;
    await act(async () => {
      await new Promise((next) => setTimeout(next, 20));
    });
  }
  throw new Error(`${what} did not happen: ${text(document.body).slice(0, 1200)}`);
}
const open = async (section = "") => {
  const view = await mountInRouter(
    createElement(ShellPresenceContext.Provider, { value: true }, createElement(N8nPage)),
    "/n8n",
  );
  if (section) await view.go("/n8n", { section });
  await settle(4);
  return view;
};

describe("the n8n page", () => {
  it("has no field for the key, and leads to Connectors to set it up", async () => {
    bridge({ configured: false, connected: false });
    const view = await open();
    await until(() => button("Set it up in Connectors"), "the way on");
    expect(document.querySelector('input[type="password"]')).toBeNull();
    await click(button("Set it up in Connectors"));
    await settle(3);
    expect(view.path()).toBe("/connectors");
    await view.unmount();
  });

  it("says when n8n does not answer, and tries again", async () => {
    setN8nSetting("autoConnect", false);
    bridge({ connected: false, lastError: "refused" });
    const view = await open();
    await until(() => text(document.body).includes("n8n does not answer: refused"), "the fault");
    await click(button("Try again"));
    await until(() => button("Check now"), "the connection");
    expect(calls.map(([action]) => action)).toContain("workflows");
    setN8nSetting("autoConnect", true);
    await view.unmount();
  });

  it("lists, switches and runs a workflow, each change after a yes", async () => {
    bridge();
    const view = await open("workflows");
    await until(() => button("Run Morning"), "the list");
    // n8n runs only one that is on.
    expect(button("Run Backup")!.disabled).toBe(true);
    await click(panel().querySelector('[aria-label="Backup is on in n8n"]'));
    await until(() => button("Yes, do it"), "the question");
    expect(calls.some(([action]) => action === "activate")).toBe(false);
    await click(button("Yes, do it"));
    await until(() => calls.some(([action]) => action === "activate"), "the switch");
    await until(() => !button("Run Morning")!.disabled, "the list again");

    await click(button("Run Morning"));
    const box = document.querySelector<HTMLTextAreaElement>(
      '[aria-label="Data for this run (JSON)"]',
    )!;
    const write = async (value: string) =>
      act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
          box,
          value,
        );
        box.dispatchEvent(new Event("input", { bubbles: true }));
      });
    await write("{oops");
    await click(button("Run it"));
    expect(text(panel())).toContain("This is not JSON yet");
    await write('{"who":"me"}');
    await click(button("Run it"));
    await until(() => button("Yes, do it"), "the question");
    await click(button("Yes, do it"));
    await until(() => calls.some(([action]) => action === "run"), "the run");
    expect(calls.find(([action]) => action === "run")![1]).toEqual({
      id: "1",
      payload: { who: "me" },
    });
    await view.go("/n8n", { section: "runs" });
    await until(() => text(panel()).includes("run done"), "the kept run");
    // The run of n8n itself, by the workflow's name.
    expect(text(panel())).toMatch(/Morning ?error ?4\.0 s/);
    await view.unmount();
  });

  it("sends a template whole, and makes a file a workflow of FRIDAY in the Builder", async () => {
    bridge();
    const view = await open("templates");
    const [first] = N8N_TEMPLATES;
    await until(() => button(`Add ${first!.name} to n8n`)?.disabled === false, "the templates");
    await click(button(`Add ${first!.name} to n8n`));
    await until(() => button("Yes, do it"), "the question");
    await click(button("Yes, do it"));
    await until(() => calls.some(([action]) => action === "import"), "the import");
    expect(calls.find(([action]) => action === "import")![1]).toEqual({
      workflow: first!.workflow,
    });

    const field = document.querySelector<HTMLInputElement>('[aria-label="n8n workflow files"]')!;
    const file = new File(
      [JSON.stringify({ name: "Mine", nodes: [{ name: "Odd", type: "x" }] })],
      "mine.json",
    );
    Object.defineProperty(field, "files", { configurable: true, value: [file] });
    await act(async () => {
      field.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await until(() => button("Make Mine a workflow of FRIDAY")?.disabled === false, "the file");
    await click(button("Make Mine a workflow of FRIDAY"));
    await until(() => workflowBuilder.get().draft, "the draft");
    expect(workflowBuilder.get()).toMatchObject({ saved: null, draft: { name: "Mine" } });
    expect(workflowBuilder.get().note).toContain("Odd");
    expect(view.path()).toBe("/workflows");
    await view.unmount();
  });

  it("keeps every switch it shows, and says who decides about asking", async () => {
    bridge();
    const view = await open("settings");
    const toggle = document.querySelector<HTMLElement>('[aria-label="Keep a list of the runs"]')!;
    await click(toggle);
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(n8nSettings().logRuns).toBe(false);
    expect(text(panel())).toContain("waits for your yes");
    await view.unmount();
  });
});

describe("what the page reads", () => {
  it("takes only n8n workflows from a file, with or without a byte order mark", () => {
    const one = { name: "A", nodes: [{ type: "x" }, { type: "y" }] };
    expect(readN8nFile(`\uFEFF${JSON.stringify([one, { a: 1 }])}`, "all.json")).toMatchObject([
      { name: "A", nodes: 2, from: "all.json" },
    ]);
    expect(readN8nFile("{", "x.json")).toEqual([]);
    expect(readN8nFile('{"nodes":"no"}', "x.json")).toEqual([]);
  });

  it("shows the older address, and takes out a key an older page wrote", () => {
    writeState("friday.n8n", { base: "http://old:5678", key: "x".repeat(6), hook: "" });
    expect(oldN8nState().site).toBe("http://old:5678");
    writeState("friday.n8n.local", [{ id: "f", name: "Old one", source: "file" }]);
    expect(oldN8nState().rows).toEqual([{ id: "f", name: "Old one" }]);
  });
});
