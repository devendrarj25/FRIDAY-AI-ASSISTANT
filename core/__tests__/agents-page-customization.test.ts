// @vitest-environment jsdom
/**
 * The Agents page, pressed: the shared page with the agents' own sections on it. An agent runs on the real runtime here
 * (task graph, run store, memory) with a made-up main process behind it, so what a button does is what happened to the
 * run, not what the source says.
 */
import { act, createElement, type ComponentType } from "react";
import { createRequire } from "node:module";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  countRuns,
  mayBeCopied,
  memorySpace,
  partLabel,
  reportText,
  sortRuns,
} from "../../src/components/friday/agents/agent-view";
import { ShellPresenceContext } from "../../src/components/friday/shell-presence";
import {
  AGENTS_ADDRESS,
  agentRunRoute,
  parseAgentsSearch,
} from "../../src/lib/friday/agents-sections";
import { capabilityCards, capabilityList } from "../../src/lib/friday/capability-trees";
import { PAGE_ADDRESSES } from "../../src/lib/friday/page-addresses";
import { agentMemory, resetAgentMemory } from "../../src/lib/friday/self/agent-memory";
import {
  agentRuns,
  resetAgentRuns,
  type AgentRunRecord,
} from "../../src/lib/friday/self/agent-run-store";
import { resetAgentTasks } from "../../src/lib/friday/self/agent-task";
import { autonomy } from "../../src/lib/friday/self/autonomy";
import { Route } from "../../src/routes/agents";
import { click, mountInRouter, settle } from "./helpers/dom-mount";

const require = createRequire(import.meta.url);
const { readSpec } = require("../../electron/agent-spec.cjs") as {
  readSpec: (manifest: unknown, options?: { hasCode?: boolean }) => { spec: object };
};

const FOLDER = "D:\\Work";
const FILES = ["one.tmp", "two.tmp", "three.tmp"].map((name) => `${FOLDER}\\${name}`);

const listed = (over: Record<string, unknown>) => ({
  id: "agents/system/tidy",
  tree: "agents",
  segment: "system",
  origin: "app",
  name: "Tidy",
  version: "2.0.0",
  summary: "Clears leftovers.",
  description: "Clears leftovers.",
  category: "files",
  path: "",
  manifestFile: null,
  entry: "index.cjs",
  permissions: [],
  inputs: ["folder", "dryRun"],
  approvalPrompt: "Move these?",
  risk: "write",
  enabled: false,
  configured: true,
  updatedAt: 0,
  phrases: ["clear leftovers", "फालतू फाइल हटाओ"],
  aliases: ["agents/core/old-tidy"],
  needs: [],
  ...over,
});
const WATCH_ID = "agents/system/watch";
const WATCH_MANIFEST = {
  schema: 2,
  goal: "Say what is new",
  tools: ["tools/web/feeds#read", "agents/system/tidy"],
  plan: [{ id: "a", use: "tools/web/feeds#read", title: "Read the feeds" }],
  memory: { namespace: "news", keep: 7 },
  schedule: "daily 9am",
  folders: { default: "Downloads" },
};
const ITEMS = [
  listed({}),
  listed({
    id: WATCH_ID,
    name: "Watch",
    summary: "Says what is new.",
    description: "Says what is new.",
    category: "news",
    risk: "safe",
    enabled: true,
    entry: null,
    phrases: ["what is new"],
    aliases: [],
  }),
];
const AGENTS = [
  { ...ITEMS[0], kind: "code", runnable: true, spec: readSpec({}, { hasCode: true }).spec },
  { ...ITEMS[1], kind: "goal", runnable: true, spec: readSpec(WATCH_MANIFEST).spec },
];

type Fake = ReturnType<typeof vi.fn>;
let calls: Record<string, Fake>;

function bridge(over: Record<string, unknown> = {}) {
  calls = {
    planAgent: vi.fn(async (_id: string, input: { folder?: string }) => ({
      ok: true,
      planHash: "h1",
      ms: 3,
      value: {
        ok: true,
        actionable: true,
        folder: input.folder,
        candidates: FILES.map((path) => ({ path, size: "1 KB" })),
      },
    })),
    runAgent: vi.fn(async (_id: string, input: { dryRun?: boolean }) =>
      input.dryRun === false
        ? {
            ok: true,
            changed: true,
            ms: 5,
            value: {
              ok: true,
              moved: FILES.slice(1).map((path) => ({ path, dest: `${path}.old` })),
              undo: { id: "u1", count: 2 },
            },
          }
        : { ok: true, ms: 1, value: { ok: true } },
    ),
    recordAgentRun: vi.fn(async () => ({ ok: true })),
    undoAgentRun: vi.fn(async () => ({ ok: true, restored: 2 })),
    setCapabilitiesEnabled: vi.fn(async (changes: { id: string }[]) => ({
      ok: true,
      applied: changes.map((change) => change.id),
      refused: [],
    })),
    pickFolder: vi.fn(async () => FOLDER),
    toolRuns: vi.fn(async () => [
      { at: Date.now(), id: WATCH_ID, action: "run", decision: "allow", ok: true, ms: 4 },
    ]),
    toolUsage: vi.fn(async () => ({
      toolkits: { [WATCH_ID]: { runs: 4, ok: 3, okPct: 75, lastAt: 1, avgMs: 4, actions: {} } },
      today: 1,
    })),
    readToolPack: vi.fn(async (id: string) => ({
      ok: true,
      id,
      name: "Watch",
      version: "2.0.0",
      origin: "app",
      editable: false,
      manifest: WATCH_MANIFEST,
      code: "",
      language: "js",
      files: [],
    })),
    verifyToolPack: vi.fn(async () => ({
      ok: true,
      ms: 9,
      checks: [{ name: "Manifest", ok: true, detail: "it reads" }],
    })),
  };
  const known: Record<string, unknown> = {
    isDesktop: true,
    listCapabilities: async () => ({ items: ITEMS, counts: {}, scannedAt: 1 }),
    listAgents: async () => ({ ok: true, agents: AGENTS }),
    ...calls,
    ...over,
  };
  (window as unknown as { friday?: unknown }).friday = new Proxy(known, {
    get: (target, key) => {
      if (typeof key !== "string") return undefined;
      if (key in target) return target[key];
      return /^on[A-Z]/.test(key) ? () => () => undefined : async () => null;
    },
    has: () => true,
  });
}

const Page = Route.options.component as unknown as ComponentType & {
  preload?: () => Promise<void>;
};
beforeAll(async () => {
  // The chunk of the route is lazy: loaded once, so the tests measure the page and not the loader.
  await Page.preload?.();
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  window.scrollTo = () => undefined;
});
beforeEach(() => {
  resetAgentRuns();
  resetAgentTasks();
  resetAgentMemory();
  autonomy.update({ halted: false });
  // The page keeps the last list it read; every test starts from none.
  capabilityList.reset();
  capabilityCards.reset();
});
afterEach(() => {
  agentMemory.choose("agents/system/tidy", { folder: "", schedule: "" });
  agentMemory.forget("shared/news");
  agentMemory.forget("agents/system/tidy");
  document.body.innerHTML = "";
  delete (window as unknown as { friday?: unknown }).friday;
});

const body = () => (document.body.textContent ?? "").replace(/\s+/g, " ");
const button = (text: string | RegExp, root: ParentNode = document.body) =>
  [...root.querySelectorAll("button")].find((node) => {
    const own = (node.textContent ?? "").replace(/\s+/g, " ").trim();
    return typeof text === "string" ? own === text : text.test(own);
  }) ?? null;
const named = (label: string) => document.querySelector<HTMLElement>(`[aria-label="${label}"]`);
const card = () => document.querySelector<HTMLElement>("article")!;
const until = async (test: () => boolean) => {
  for (let i = 0; i < 200 && !test(); i += 1)
    await act(async () => {
      await new Promise((next) => setTimeout(next, 10));
    });
  expect(test()).toBe(true);
};
const fill = async (node: Element | null, value: string) => {
  await act(async () => {
    const proto =
      node instanceof HTMLSelectElement
        ? HTMLSelectElement
        : node instanceof HTMLTextAreaElement
          ? HTMLTextAreaElement
          : HTMLInputElement;
    Object.getOwnPropertyDescriptor(proto.prototype, "value")!.set!.call(node, value);
    node!.dispatchEvent(
      new Event(node instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }),
    );
  });
};

async function open(search: Record<string, string> = {}, over?: Record<string, unknown> | null) {
  if (over !== null) bridge(over);
  const view = await mountInRouter(
    createElement(ShellPresenceContext.Provider, { value: true }, createElement(Page)),
    "/agents",
  );
  if (Object.keys(search).length) await view.go("/agents", search);
  if (over !== null) await until(() => body().includes("On1"));
  await settle(4);
  return view;
}
/** Gives Tidy work from the Work section and waits until it asks for its yes. */
async function startTidy() {
  await fill(named("Agent to run"), "agents/system/tidy");
  await fill(named("What it should do"), "clear leftovers");
  await click(button(/Choose a folder/) ?? named("Choose a folder"));
  await settle(4);
  await click(button("Run agent"));
  await until(() => agentRuns.list()[0]?.status === "waiting");
  await settle(4);
}

describe("Agents: the list", () => {
  it("shows every agent with what it does now and how well it went, and finds one by its older name", async () => {
    const view = await open();
    expect(named("Agents at a glance")?.textContent).toMatch(/Work now0.*On1.*Off1.*Runs today/);
    expect(body()).toContain("75% went well");
    expect(
      [...document.querySelectorAll('[role="tab"][id^="agents-tab-"]')].map((t) => t.id.slice(11)),
    ).toEqual(["agents", "work", "team", "create", "activity"]);
    await fill(named("Search agents"), "old-tidy");
    await until(() => document.querySelectorAll("#agents-panel tbody tr").length === 1);
    expect(document.querySelector("#agents-panel tbody")?.textContent).toContain("Tidy");
    await view.unmount();
  });

  it("switches one on through the one switch call, after a question because it changes files", async () => {
    const view = await open();
    await click(named("Turn on Tidy"));
    await settle(4);
    expect(calls["setCapabilitiesEnabled"]).not.toHaveBeenCalled();
    await click(button("Turn on", document.querySelector('[role="alertdialog"]')!));
    await until(() => calls["setCapabilitiesEnabled"]!.mock.calls.length === 1);
    expect(calls["setCapabilitiesEnabled"]).toHaveBeenCalledWith([
      { id: "agents/system/tidy", enabled: true },
    ]);
    // What ships with FRIDAY is switched off, never removed.
    expect(named("Remove Tidy")).toBeNull();
    await view.unmount();
  });

  it("says where it works without the desktop app, and offers Retry when the list fails", async () => {
    const preview = await open({}, null);
    expect(body()).toContain("Agents run in the desktop app");
    await click(document.getElementById("agents-tab-work"));
    expect(body()).toContain("Agents work in the desktop app");
    await click(document.getElementById("agents-tab-team"));
    expect(body()).toContain("The team works in the desktop app");
    await preview.unmount();
    bridge({ listCapabilities: async () => Promise.reject(new Error("disk is gone")) });
    const failed = await mountInRouter(
      createElement(ShellPresenceContext.Provider, { value: true }, createElement(Page)),
      "/agents",
    );
    await until(() => body().includes("Your agents could not be listed"));
    expect(button(/Retry/)).not.toBeNull();
    await failed.unmount();
  });
});

describe("Agents: a run from the page", () => {
  it("looks first, shows every file with a tick, does only what is ticked, and puts it back", async () => {
    const view = await open({ section: "work" });
    await startTidy();
    // An agent that is off may work for the owner here; it looked in the folder he picked and changed nothing.
    expect(calls["planAgent"]!.mock.calls[0]).toMatchObject([
      "agents/system/tidy",
      { folder: FOLDER },
      { allowDisabled: true },
    ]);
    expect(calls["runAgent"]!.mock.calls.filter((c) => c[1].dryRun === false)).toHaveLength(0);
    expect(card().textContent).toContain("waits for you");
    expect(card().textContent).toContain(`in ${FOLDER}`);
    const ticks = [...card().querySelectorAll<HTMLElement>('li [role="checkbox"]')];
    expect(ticks).toHaveLength(3);
    await click(ticks[0]);
    expect(card().textContent).toContain("2 of 3 ticked");
    await click(button("Do it for 2", card()));
    await until(() => agentRuns.list()[0]?.status === "done");
    const act_ = calls["runAgent"]!.mock.calls.find((c) => c[1].dryRun === false)!;
    expect(act_[2]).toMatchObject({ planHash: "h1", only: FILES.slice(1), allowDisabled: true });
    await settle(4);
    for (const word of ["Report", "Plan", "Checked afterwards", "Files (2)", "Undo (2)"])
      expect(card().textContent, word).toContain(word);
    await click(button("Undo (2)", card()));
    await until(() => !agentRuns.list()[0]?.undo);
    expect(calls["undoAgentRun"]).toHaveBeenCalledWith("u1");
    // One row in the run log for the whole run.
    expect(calls["recordAgentRun"]).toHaveBeenCalledTimes(1);
    await view.unmount();
  });

  it("changes nothing after a no, and nothing without a tick", async () => {
    const view = await open({ section: "work" });
    await startTidy();
    await click(button("Untick all", card()));
    expect((button("Do it for 0", card()) as HTMLButtonElement).disabled).toBe(true);
    await click(button("No, change nothing", card()));
    await until(() => agentRuns.list()[0]?.status === "partial");
    expect(calls["runAgent"]!.mock.calls.filter((c) => c[1].dryRun === false)).toHaveLength(0);
    await view.unmount();
  });

  it("stops a run, runs it again, and clears the finished ones after a question", async () => {
    const view = await open({ section: "work" });
    await startTidy();
    await click(button("Stop", card()));
    await until(() => agentRuns.list()[0]?.status === "cancelled");
    await settle(4);
    await click(button("Run again", card()));
    await until(() => agentRuns.list().length === 2 && agentRuns.list()[0]?.status === "waiting");
    await settle(4);
    const tabs = [...document.querySelectorAll('#agents-panel [role="tab"]')].map(
      (tab) => tab.textContent,
    );
    expect(tabs).toEqual([
      "All (2)",
      "Waits for you (1)",
      "Working (0)",
      "Paused (0)",
      "Finished (1)",
    ]);
    await click(button("Clear finished"));
    await click(button("Clear finished", document.querySelector('[role="alertdialog"]')!));
    await settle(4);
    expect(agentRuns.list().map((run) => run.status)).toEqual(["waiting"]);
    await view.unmount();
  });

  it("asks for the folder it misses, and pauses and resumes", async () => {
    const view = await open({ section: "work" });
    const run = {
      id: "agent-x-1",
      graphId: "g1",
      agentId: "agents/system/tidy",
      agentName: "Tidy",
      goal: "clear",
      trigger: "chat",
      mode: "look",
      status: "waiting",
      phase: "plan",
      input: {},
      steps: [],
      plannedBy: "",
      rounds: 0,
      progress: { done: 0, total: 0, line: "" },
      waiting: {
        reason: "input",
        field: "folder",
        question: "Which folder should Tidy work in?",
        lines: [],
        steps: [],
        hash: "",
      },
      checks: [],
      report: "",
      evidence: [],
      files: [],
      usage: { steps: 0, modelCalls: 0, ms: 0 },
      startedAt: Date.now(),
    } as AgentRunRecord;
    const { waiting: _asked, ...going } = run;
    await act(async () => agentRuns.put(run));
    expect(card().textContent).toContain("Which folder should Tidy work in?");
    const goOn = () => button("Go on", card()) as HTMLButtonElement;
    expect(goOn().disabled).toBe(true);
    await click(button("Downloads", card()));
    expect(goOn().disabled).toBe(false);
    await act(async () => agentRuns.put({ ...going, status: "running" }));
    expect(button("Pause", card())).not.toBeNull();
    expect(button("Go on", card())).toBeNull();
    await act(async () => agentRuns.put({ ...going, status: "paused" }));
    expect(button("Resume", card())).not.toBeNull();
    await view.unmount();
  });

  it("starts nothing while Stop everything is on", async () => {
    const view = await open({ section: "work" });
    await act(async () => autonomy.update({ halted: true }));
    await settle(4);
    expect(body()).toContain("Stop everything is on, so no agent runs.");
    expect((button("Run agent") as HTMLButtonElement).disabled).toBe(true);
    await view.unmount();
  });

  it("brings a waiting run to the owner from any section and from an address", async () => {
    const view = await open({ section: "work" });
    await startTidy();
    const id = agentRuns.list()[0]!.id;
    await click(document.getElementById("agents-tab-agents"));
    await settle(4);
    expect(named("Needs attention")?.textContent).toContain("Let Tidy do this?");
    await click(button("Answer"));
    await settle(4);
    expect(document.activeElement?.id).toBe(`run-${id}`);
    await click(document.getElementById("agents-tab-team"));
    await view.go("/agents", { run: id });
    await settle(4);
    expect(document.getElementById(`run-${id}`)).not.toBeNull();
    await view.unmount();
  });
});

describe("Agents: one agent and the team", () => {
  it("shows its goal, its steps and the only things it may use, and checks a copy of it", async () => {
    const view = await open({ item: WATCH_ID });
    await until(() => body().includes("The only things it may use"));
    const sheet = named("Details of Watch")!;
    for (const words of ["Say what is new", "Read the feeds", "in 1 fixed steps", "what is new"])
      expect(sheet.textContent, words).toContain(words);
    await click(document.getElementById("agent-details-tab-test"));
    await click(button("Run its check"));
    await until(() => body().includes("passed"));
    expect(calls["verifyToolPack"]!.mock.calls[0]![0]).toMatchObject({
      tree: "agents",
      pack: { goal: "Say what is new", id: WATCH_ID, enabled: false },
    });
    await view.unmount();
  });

  it("keeps the owner's folder and time, refuses a time it cannot read, and goes back", async () => {
    const view = await open({ item: "agents/system/tidy" });
    await click(document.getElementById("agent-details-tab-settings"));
    await settle(4);
    const time = () => document.querySelector<HTMLInputElement>('[id$="-time"]');
    await fill(time(), "whenever you like it");
    expect(body()).toContain("FRIDAY cannot read");
    expect((button("Save") as HTMLButtonElement).disabled).toBe(true);
    await fill(time(), "daily 9am");
    expect(body()).toContain("off: it will not start");
    await click(button("Choose a folder"));
    await settle(4);
    await click(button("Save"));
    expect(agentMemory.choice("agents/system/tidy")).toEqual({
      folder: FOLDER,
      schedule: "daily 9am",
    });
    await click(button("Back to its own"));
    expect(agentMemory.choice("agents/system/tidy")).toEqual({});
    await view.unmount();
  });

  it("names the team with what each may use and remembers, and forgets after a question", async () => {
    agentMemory.remember("shared/news", { at: 1, goal: "feeds", line: "two new posts" });
    const view = await open({ section: "team" });
    await until(() => body().includes("feeds: read"));
    expect(body()).toContain("calls Tidy");
    expect(named("Memory of Watch")?.textContent).toBe("Memory (1)");
    await click(button("Remembers something (1)"));
    expect(document.querySelectorAll("#agents-panel tbody tr")).toHaveLength(1);
    await click(named("Memory of Watch"));
    await settle(4);
    expect(body()).toContain("two new posts");
    await click(button("Forget notes"));
    await click(button("Forget", document.querySelector('[role="alertdialog"]')!));
    expect(agentMemory.recall("shared/news")).toEqual([]);
    await view.unmount();
  });
});

describe("Agents: what the parts read", () => {
  const run = (over: Partial<AgentRunRecord>) =>
    ({ status: "done", startedAt: 1, steps: [], checks: [], files: [], ...over }) as AgentRunRecord;

  it("puts what waits first and counts every run once", () => {
    const runs = [
      run({ id: "old", startedAt: 1 }),
      run({ id: "busy", status: "running", startedAt: 2 }),
      run({ id: "asks", status: "waiting", startedAt: 1 }),
      run({ id: "cut", status: "interrupted", startedAt: 9 }),
      run({ id: "new", status: "failed", startedAt: 5 }),
    ];
    expect(sortRuns(runs).map((one) => one.id)).toEqual(["asks", "busy", "cut", "new", "old"]);
    expect(countRuns(runs)).toEqual({ all: 5, waiting: 1, working: 1, paused: 1, ended: 2 });
  });

  it("reads an address: a section, an item, a run, and nothing that is not one", () => {
    expect(parseAgentsSearch({ run: "agent-abc-1", section: "team" })).toMatchObject({
      section: "work",
      run: "agent-abc-1",
    });
    expect(parseAgentsSearch({ run: "../x", section: "nope", item: "tools/a/b" })).toEqual({
      section: undefined,
      item: undefined,
      action: undefined,
      status: undefined,
      run: undefined,
    });
    expect(agentRunRoute("agent-abc-1")).toBe("/agents?run=agent-abc-1");
    expect(PAGE_ADDRESSES).toContain(AGENTS_ADDRESS);
  });

  it("says a use, a memory space and a copy in plain terms", () => {
    expect(partLabel("tools/filesystem/files#find_duplicates")).toBe("files: find duplicates");
    expect(partLabel("category:health")).toBe("health skills");
    expect(memorySpace({ id: "agents/a/b", spec: { memory: null } as never })).toBe("agents/a/b");
    expect(mayBeCopied({ origin: "app", kind: "code" })).toBe(false);
    expect(mayBeCopied({ origin: "workspace", kind: "code" })).toBe(true);
    const text = reportText(
      run({ agentName: "Tidy", goal: "clear", report: "All clear.", files: ["a.txt"] }),
    );
    expect(text).toContain("Tidy: clear");
    expect(text).toContain("- a.txt");
  });
});
