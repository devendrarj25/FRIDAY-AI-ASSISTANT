// @vitest-environment jsdom
/**
 * The Tasks page, driven by its own buttons: adding, finishing, moving, editing, selecting and ordering to-dos, the
 * ready lists, the queue, the questions that wait, the standing permissions, the timeline and the reviews.
 */
import { act, createElement } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { OwnerQuestionHost } from "../../src/components/friday/OwnerQuestionHost";
import { TasksPage } from "../../src/components/friday/tasks/TasksPage";
import { ShellPresenceContext } from "../../src/components/friday/shell-presence";
import { personalDesk } from "../../src/lib/friday/personal-desk";
import { autonomy } from "../../src/lib/friday/self/autonomy";
import { governance } from "../../src/lib/friday/self/governance";
import { memory } from "../../src/lib/friday/self/memory-engine";
import { taskGraph } from "../../src/lib/friday/self/task-graph";
import { ledger } from "../../src/lib/friday/self/task-ledger";
import { byLabel, click, mountInRouter, settle } from "./helpers/dom-mount";

const HOUR = 3_600_000;
let view: Awaited<ReturnType<typeof mountInRouter>>;
let calls: Record<string, ReturnType<typeof vi.fn>>;

function bridge() {
  calls = {
    invokeToolPack: vi.fn(async (_id: string, input: { action: string }) =>
      input.action === "plan_day"
        ? {
            ok: true,
            value: {
              ok: true,
              answer: "Plan",
              unplaced: [],
              blocks: [
                { from: "09:00", to: "09:30", title: "write", taskId: personalDesk.list()[0]?.id },
              ],
            },
          }
        : input.action === "break_down"
          ? { ok: true, value: { ok: true, steps: [{ title: "Find the paper" }] } }
          : { ok: true, value: { ok: true, answer: "Saved 1 task." } },
    ),
    toolRuns: vi.fn(async (tree: string) =>
      tree === "tools"
        ? [
            {
              at: Date.now(),
              id: "tools/data/pdf-desk",
              action: "merge",
              ok: true,
              ms: 9,
              trigger: "chat",
            },
            {
              at: Date.now(),
              id: "tools/web/web-search",
              action: "search",
              ok: false,
              error: "no internet",
              ms: 3,
              trigger: "voice",
            },
          ]
        : [],
    ),
    toolPolicy: vi.fn(async () => ({ policy: { "shell.run": "deny" } })),
    setToolPolicy: vi.fn(async () => ({ policy: {} })),
    grantPlugin: vi.fn(async () => ({ ok: true })),
  };
  const known: Record<string, unknown> = {
    isDesktop: true,
    memoryVault: undefined,
    listCapabilities: async () => ({ items: [{ id: "tools/data/pdf-desk", name: "PDF Desk" }] }),
    listPlugins: async () => [
      { id: "plugins/x", name: "Day Brief", granted: true, permissionInfo: [{ label: "Notices" }] },
    ],
    ...calls,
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

const text = () => document.body.textContent ?? "";
const button = (name: string | RegExp, root: ParentNode = document) =>
  [...root.querySelectorAll<HTMLElement>("button, [role=menuitem]")].find((one) => {
    const said = one.getAttribute("aria-label") ?? one.textContent?.trim() ?? "";
    return typeof name === "string" ? said === name : name.test(said);
  });
const press = async (name: string | RegExp, root?: ParentNode) => {
  const found = button(name, root);
  if (!found) throw new Error(`no button ${String(name)}`);
  await click(found);
  await settle(4);
};
/** Radix menus open on the pointer. */
const menu = async (name: string) => {
  const found = button(name)!;
  await act(async () => {
    found.dispatchEvent(
      new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 }),
    );
  });
  await settle(3);
};
const type = async (label: string, value: string, enter = false) => {
  const field = byLabel(document, label) as HTMLInputElement;
  const proto = Object.getPrototypeOf(field) as object;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
    field.dispatchEvent(new Event("change", { bubbles: true }));
  });
  if (enter)
    await act(async () => {
      field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
  await settle(3);
};
const tab = (key: string) =>
  click(document.getElementById(`tasks-tab-${key}`)).then(() => settle(8));
const titles = () => personalDesk.list().map((task) => task.title);
const open = async (search = "") => {
  view = await mountInRouter(
    createElement(
      ShellPresenceContext.Provider,
      { value: true },
      createElement(TasksPage),
      createElement(OwnerQuestionHost),
    ),
    `/tasks${search}`,
  );
  await settle(10);
};

beforeAll(() => {
  Element.prototype.scrollIntoView = () => undefined;
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.releasePointerCapture = () => undefined;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  })) as never;
});
beforeEach(() => {
  bridge();
  personalDesk.reset();
  governance.resetForTests();
  taskGraph.clearFinished();
  autonomy.update({ halted: false });
});
afterEach(async () => {
  await view?.unmount();
  document.body.innerHTML = "";
});

describe("to-dos", () => {
  it("a line is read before it is added, and lands where the page counts it", async () => {
    await open();
    expect(text()).toContain("Nothing to do yet");
    await type("New to-do", "kal 5 baje bill bharna #Home zaroori");
    expect(text()).toContain("tomorrow 17:00");
    expect(text()).toContain("List: Home");
    await press("Add");
    expect(personalDesk.list()[0]).toMatchObject({
      title: "bill bharna",
      list: "Home",
      priority: "high",
    });
    expect(
      byLabel(document, "Open to-dos: 1, 0 without a date. Show the open to-dos"),
    ).toBeTruthy();
    await press("Add");
    expect(titles()).toHaveLength(1);
  });

  it("finish, open again, later, plan for today, delete, each with its result", async () => {
    personalDesk.add("call the bank", Date.now() - HOUR);
    await open("?section=todo");
    expect(text()).toContain("Overdue");
    await menu("Move call the bank to another time");
    await press(/^Tomorrow morning/);
    expect(personalDesk.list()[0]!.dueAt!).toBeGreaterThan(Date.now());
    await menu("More for call the bank");
    await press("Plan for today");
    expect(personalDesk.list()[0]!.day).toMatch(/^\d{4}-\d\d-\d\d$/);
    await click(byLabel(document, "Finish call the bank"));
    await settle();
    expect(personalDesk.list()).toEqual([]);
    await click(
      [...document.querySelectorAll("[role=tab]")].find((t) =>
        /^Finished \(1\)/.test(t.textContent ?? ""),
      ),
    );
    await settle(6);
    await click(byLabel(document, "Reopen call the bank"));
    expect(titles()).toEqual(["call the bank"]);
    await settle(4);
    await click(
      [...document.querySelectorAll("[role=tab]")].find((t) =>
        /^Open \(1\)/.test(t.textContent ?? ""),
      ),
    );
    await settle(6);
    await menu("More for call the bank");
    await press("Delete");
    expect(personalDesk.getSnapshot().tasks).toEqual([]);
  });

  it("the details keep every field as it is changed, and steps can be added, split, ticked and removed", async () => {
    personalDesk.add("renew the licence");
    await open("?section=todo");
    await press("Open renew the licence");
    const field = (label: string) =>
      document.getElementById(
        [...document.querySelectorAll("label")].find((l) => l.textContent === label)!.htmlFor,
      ) as HTMLInputElement;
    const set = async (label: string, value: string, event = "change") => {
      const node = field(label);
      await act(async () => {
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node), "value")!.set!.call(
          node,
          value,
        );
        node.dispatchEvent(new Event("input", { bubbles: true }));
        if (event === "change") node.dispatchEvent(new Event("change", { bubbles: true }));
        node.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      });
      await settle(2);
    };
    await set("List", "Papers");
    await set("Project", "Office");
    await set("Waiting for", "Ravi");
    await set("Due", "2031-01-05T10:30");
    await set("Comes back", "year");
    await set("Priority", "high");
    await set("Note", "copy of the old one");
    expect(personalDesk.list()[0]).toMatchObject({
      list: "Papers",
      project: "Office",
      waitingOn: "Ravi",
      dueAt: new Date(2031, 0, 5, 10, 30).getTime(),
      repeat: { every: "month", months: [0], dayOfMonth: 5, hour: 10, minute: 30 },
      priority: "high",
      note: "copy of the old one",
    });
    await click(document.getElementById("todo-tab-steps"));
    await settle(4);
    await type("New step", "photo", true);
    await press(/Split it for me/);
    await settle(6);
    expect(personalDesk.list()[0]!.steps.map((step) => step.title)).toEqual([
      "photo",
      "Find the paper",
    ]);
    await click(byLabel(document, "Tick photo"));
    await press("Remove the step Find the paper");
    expect(personalDesk.list()[0]!.steps).toMatchObject([{ title: "photo", done: true }]);
  });

  it("many at once: select, finish; put on a list through a question", async () => {
    for (const title of ["one", "two", "three"]) personalDesk.add(title);
    await open("?section=todo");
    await press("Select");
    await click(byLabel(document, "Select one"));
    await click(byLabel(document, "Select two"));
    await press("Put on a list");
    await vi.waitFor(() => expect(document.querySelector("[role=dialog] input")).toBeTruthy());
    const box = document.querySelector<HTMLInputElement>("[role=dialog] input")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        box,
        "Office",
      );
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await press("Put on it");
    await settle(6);
    expect(personalDesk.list().map((task) => task.list)).toEqual(["", "Office", "Office"]);
    await press("Select");
    await click(byLabel(document, "Select all shown"));
    await press("Finish");
    expect(personalDesk.list()).toEqual([]);
  });

  it("the owner's own order moves rows, by the menu as by dragging", async () => {
    for (const title of ["a", "b", "c"]) personalDesk.add(title);
    await open("?section=todo");
    const sort = [...document.querySelectorAll("label")].find((l) =>
      l.textContent?.startsWith("Sort"),
    )!;
    const select = sort.querySelector("select")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(
        select,
        "mine",
      );
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await settle(4);
    await menu("More for c");
    await press("Move down");
    expect(titles()).toEqual(["b", "c", "a"]);
    const row = (title: string) => byLabel(document, `Open ${title}`)!.closest("li")!;
    const drag = async (node: Element, name: string) => {
      const event = new Event(name, { bubbles: true, cancelable: true });
      Object.assign(event, { dataTransfer: { setData: () => undefined, effectAllowed: "" } });
      await act(async () => void node.dispatchEvent(event));
    };
    await drag(row("a"), "dragstart");
    await drag(row("b"), "drop");
    expect(titles()).toEqual(["a", "b", "c"]);
  });

  it("a ready list, the calendar file and Clear finished do what they say", async () => {
    await open("?section=todo");
    await press("Ready lists");
    await press("Add Home bills, every month");
    expect(personalDesk.list()).toHaveLength(6);
    expect(personalDesk.list().every((task) => task.list === "Home" && task.repeat)).toBe(true);
    await press("Calendar file");
    expect(calls["invokeToolPack"]).toHaveBeenCalledWith(
      "tools/productivity/task-planner",
      { action: "export_ics" },
      expect.anything(),
    );
    const old = personalDesk.add("old");
    personalDesk.settle(old.id, true);
    await settle(3);
    await press("Clear finished");
    await vi.waitFor(() =>
      expect(document.querySelector("[role=alertdialog], [role=dialog]")).toBeTruthy(),
    );
    await press("Clear finished", document.querySelector("[role=alertdialog], [role=dialog]")!);
    await settle(6);
    expect(personalDesk.getSnapshot().tasks.filter((task) => task.done)).toEqual([]);
  });

  it("Today plans the day through the toolkit and keeps it only when told", async () => {
    personalDesk.add("write", Date.now() + 40 * 24 * HOUR);
    await open();
    await press("Plan my day");
    await settle(6);
    expect(text()).toContain("nothing is changed");
    expect(personalDesk.list()[0]!.day).toBeNull();
    await press("Keep this plan");
    expect(personalDesk.list()[0]!.day).not.toBeNull();
    expect(byLabel(document, "Finish write")).toBeTruthy();
  });

  it("the week beside today counts the days it lists, not today again", async () => {
    await open();
    for (const line of ["pay the bill today", "call the bank tomorrow at 5pm"]) {
      await type("New to-do", line);
      await press("Add");
    }
    const week = [...document.querySelectorAll("section,div")].find((one) =>
      /^Next 7 days\d+ due/.test(one.textContent ?? ""),
    )!;
    expect(week.textContent).toMatch(/^Next 7 days1 due/);
    expect(week.textContent).toContain("call the bank");
    expect(week.textContent).not.toContain("pay the bill");
  });

  it("overdue ones are one press from tomorrow", async () => {
    personalDesk.add("late one", Date.now() - HOUR);
    personalDesk.add("late two", Date.now() - 2 * HOUR);
    await open();
    await press("Move to tomorrow");
    expect(personalDesk.list().every((task) => task.dueAt! > Date.now())).toBe(true);
  });
});

describe("the queue", () => {
  it("a job is queued, opened, held, resumed, cancelled and run again", async () => {
    await open("?section=queue");
    await type("New job for FRIDAY", "check the disk then list the large files", true);
    const job = () => taskGraph.getSnapshot().graphs[0]!;
    expect(job().request).toContain("check the disk");
    await settle(3);
    await click(document.querySelector(`[data-graph="${job().id}"] button[aria-expanded]`));
    await settle(2);
    expect(text()).toContain("Copy request");
    if (["queued", "running"].includes(job().state)) await press("Pause");
    expect(job().state).toBe("paused");
    await press("Resume");
    expect(["queued", "running"]).toContain(job().state);
    await press("Cancel", document.querySelector(`[data-graph="${job().id}"]`)!);
    expect(job().state).toBe("cancelled");
    await press("Run again");
    expect(taskGraph.getSnapshot().graphs).toHaveLength(2);
    await menu("More");
    await press("Cancel all");
    await vi.waitFor(() => expect(button("Keep working")).toBeTruthy());
    await press("Cancel all", document.querySelector("[role=alertdialog], [role=dialog]")!);
    await settle(6);
    expect(taskGraph.getSnapshot().graphs.every((graph) => graph.state === "cancelled")).toBe(true);
    await menu("More");
    await press("Clear history");
    await vi.waitFor(() =>
      expect(document.querySelector("[role=alertdialog], [role=dialog]")).toBeTruthy(),
    );
    await press("Clear history", document.querySelector("[role=alertdialog], [role=dialog]")!);
    await settle(6);
    expect(taskGraph.getSnapshot().graphs).toEqual([]);
  });
});

describe("waiting for your yes", () => {
  it("shows who asks and what changes; Deny and Approve reach the right owner", async () => {
    const apply = vi.fn(async () => ({ ok: true, detail: "" }));
    const settled = governance.submit({
      kind: "system",
      title: "Turn on the night light",
      rationale: "It is late",
      risk: "review",
      evidence: ["Windows setting: night light"],
      apply,
    });
    const run = ledger.run({ kind: "agent", title: "Tidy" }, (ctx) =>
      ctx.approval("Move 3 files?"),
    );
    await open();
    expect(text()).toContain("2 questions wait for your yes.");
    await press("Answer");
    expect(text()).toContain("Setting of this PC");
    expect(text()).toContain("Windows setting: night light");
    await press("Deny: Move 3 files?");
    await expect(run.promise).resolves.toBe(false);
    await press("Approve: Turn on the night light");
    await settled;
    expect(apply).toHaveBeenCalledTimes(1);
    await settle(6);
    expect(text()).toContain("Nothing waits for your yes.");
    expect(text()).toContain("you said yes");
  });

  it("what was allowed for good is listed and taken back after a question", async () => {
    await open("?section=waiting");
    await settle(8);
    expect(text()).toContain("shell.run");
    expect(text()).toContain("Never runs");
    expect(text()).toContain("Day Brief");
    await press("Revoke Day Brief");
    await vi.waitFor(() =>
      expect(document.querySelector("[role=alertdialog], [role=dialog]")).toBeTruthy(),
    );
    expect(calls["grantPlugin"]).not.toHaveBeenCalled();
    await press("Revoke", document.querySelector("[role=alertdialog], [role=dialog]")!);
    await settle(8);
    expect(calls["grantPlugin"]).toHaveBeenCalledWith("plugins/x", false);
  });
});

describe("activity and reports", () => {
  it("one timeline with names, filters and the way to the item", async () => {
    await open("?section=activity");
    await settle(10);
    expect(text()).toContain("PDF Desk");
    expect(text()).toContain("web search");
    await click(
      [...document.querySelectorAll("[role=tab]")].find((t) =>
        /^Failed \(\d+\)/.test(t.textContent ?? ""),
      ),
    );
    await settle(6);
    expect(text()).not.toContain("PDF Desk");
    expect(text()).toContain("no internet");
    await press("Clear filters");
    await settle(4);
    await press("Open PDF Desk");
    expect(view.path()).toBe("/tools");
  });

  it("the review counts the day, a meeting becomes to-dos and a saved note", async () => {
    const paid = personalDesk.add("paid the rent");
    personalDesk.settle(paid.id, true);
    await open("?section=reports");
    expect(text()).toContain("1 finished");
    await click(
      [...document.querySelectorAll("[role=tab]")].find((t) => t.textContent === "Meeting notes"),
    );
    await settle(6);
    await type("Name of the meeting", "Site visit");
    await type("Transcript", "Ravi: I'll send the quote by friday.\nWe decided to use teak.");
    await press("Add actions to to-do");
    expect(personalDesk.list()[0]).toMatchObject({ list: "Meetings", waitingOn: "Ravi" });
    expect((button("Add actions to to-do") as HTMLButtonElement).disabled).toBe(true);
    await press("Save notes");
    expect(memory.getSnapshot().items.some((item) => item.title === "Site visit")).toBe(true);
    expect(text()).toContain("Site visit");
  });

  it("in the browser preview nothing pretends: what needs the desktop app says so", async () => {
    delete (window as unknown as { friday?: unknown }).friday;
    personalDesk.add("a", Date.now() + HOUR);
    await open("?section=waiting");
    expect(text()).toContain("Standing permissions live in the FRIDAY desktop app.");
    await tab("todo");
    expect((button("Calendar file") as HTMLButtonElement).disabled).toBe(true);
    await tab("today");
    expect((button("Plan my day") as HTMLButtonElement).title).toContain("desktop app");
  });
});
