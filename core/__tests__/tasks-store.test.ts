/**
 * The to-do list and what stands around it: repeats, the owner's order, the reminder store that keeps in step, the
 * ready lists, the filters, the reviews, the one list of open questions, the one timeline, and the words for them.
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  migrateTask,
  personalDesk,
  settleTask,
  type DeskTask,
} from "../../src/lib/friday/personal-desk";
import { READY_LISTS, missingOf, startReadyList } from "../../src/lib/friday/ready-lists";
import { identity } from "../../src/lib/friday/brain/identity";
import { governance } from "../../src/lib/friday/self/governance";
import { ledger, type TaskRecord } from "../../src/lib/friday/self/task-ledger";
import {
  countTasks,
  filterTasks,
  groupTasks,
  reviewOf,
  reviewText,
  sortTasks,
} from "../../src/lib/friday/task-view";
import { actionWords, activityRows, filterActivity } from "../../src/lib/friday/tasks-activity";
import { tasksChat } from "../../src/lib/friday/tasks-chat";
import { decisions, readWaiting, registerWaitingSource } from "../../src/lib/friday/waiting";
import {
  waitingOfChannels,
  waitingOfMcp,
  waitingOfRules,
  waitingOfWorkflows,
} from "../../src/lib/friday/waiting-sources";

const require = createRequire(import.meta.url);
type Row = { id: string; done?: boolean; dueAt: number | null; text: string };
const engine = require("../../electron/reminder-engine.cjs") as {
  run: (input: Record<string, unknown>) => { ok: boolean; item: Row };
  pull: (root: string) => { ok: boolean; items: Row[]; closed: string[] };
  settle: (root: string, id: string, change: unknown) => { ok: boolean };
  load: (root: string) => Row[];
};

/** Saturday 26 December 2026, 14:00. */
const NOW = new Date(2026, 11, 26, 14, 0).getTime();
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const task = (over: Partial<DeskTask>): DeskTask => ({
  ...migrateTask({ id: "t", title: "t", createdAt: NOW - DAY })!,
  ...over,
});
const row = (id: string) => personalDesk.getSnapshot().tasks.find((one) => one.id === id);

beforeEach(() => {
  personalDesk.reset();
  governance.resetForTests();
});
afterEach(() => vi.unstubAllGlobals());

describe("a to-do that comes back", () => {
  const rent = task({
    id: "rent",
    title: "rent",
    dueAt: NOW - 2 * DAY,
    repeat: { every: "month", dayOfMonth: 5, hour: 10, minute: 0 },
    steps: [{ id: "s", title: "pay", done: true }],
    remindedAt: NOW,
    day: "2026-12-24",
  });

  it("finishing opens the next one in the future, fresh; opening it again takes that one away", () => {
    const [next, old] = settleTask([rent], "rent", true, NOW);
    expect(next).toMatchObject({
      title: "rent",
      done: false,
      dueAt: new Date(2027, 0, 5, 10, 0).getTime(),
      remindedAt: null,
      day: null,
      steps: [{ title: "pay", done: false }],
    });
    expect(old).toMatchObject({ id: "rent", done: true, doneAt: NOW, repeat: null });
    expect(old!.nextId).toBe(next!.id);
    const again = settleTask([next!, old!], "rent", false, NOW);
    expect(again).toHaveLength(1);
    expect(again[0]).toMatchObject({ id: "rent", done: false, repeat: rent.repeat });
  });

  it("the desk does the same from the page, the chat and a toolkit", () => {
    const one = personalDesk.add("report", NOW, { repeat: { every: "day", hour: 9, minute: 0 } });
    expect(personalDesk.complete("report")?.done).toBe(true);
    expect(personalDesk.list()).toHaveLength(1);
    expect(personalDesk.toggle(one.id)?.done).toBe(false);
    expect(personalDesk.getSnapshot().tasks).toHaveLength(1);
  });

  it("a backup brings back what is gone and leaves what is there", async () => {
    const { OWNER_BACKUP_PARTS } = await import("../../src/lib/friday/owner-backup");
    const part = OWNER_BACKUP_PARTS.find((one) => one.key === "todos")!;
    const kept = personalDesk.add("kept");
    const lost = personalDesk.add("lost", NOW, { repeat: rent.repeat, list: "Home" });
    const file = JSON.parse(JSON.stringify(part.save()));
    personalDesk.remove(lost.id);
    personalDesk.edit(kept.id, { title: "kept, changed" });
    expect(part.restore(file)).toBe(1);
    expect(row(lost.id)).toMatchObject({ title: "lost", list: "Home", repeat: rent.repeat });
    expect(row(kept.id)?.title).toBe("kept, changed");
    expect(part.restore("nonsense")).toBe(0);
  });

  it("an old stored to-do gets the new fields, and a broken rule is dropped", () => {
    expect(migrateTask({ id: "a", title: "old" })).toMatchObject({
      project: "",
      waitingOn: "",
      day: null,
      repeat: null,
      steps: [],
    });
    expect(
      migrateTask({
        id: "a",
        title: "x",
        repeat: { every: "blue" },
        day: "soon",
        steps: [null, {}],
      }),
    ).toMatchObject({ repeat: null, day: null, steps: [] });
  });
});

describe("the owner's order and Undo", () => {
  it("moves a row before another and to the end, and puts back what was deleted or changed", () => {
    const [a, b, c] = ["a", "b", "c"].map((title) => personalDesk.add(title));
    const order = () => personalDesk.list().map((one) => one.title);
    expect(order()).toEqual(["c", "b", "a"]);
    expect(personalDesk.move(a!.id, c!.id)).toBe(true);
    expect(order()).toEqual(["a", "c", "b"]);
    expect(personalDesk.move(a!.id, null)).toBe(true);
    expect(order()).toEqual(["c", "b", "a"]);
    expect(personalDesk.move(a!.id, a!.id)).toBe(false);
    personalDesk.remove(b!.id);
    personalDesk.edit(c!.id, { priority: "high" });
    personalDesk.put([b!, c!]);
    expect(order()).toEqual(["b", "c", "a"]);
    expect(row(c!.id)?.priority).toBe("normal");
  });

  it("a new time is told again when it comes", () => {
    const one = personalDesk.add("call", NOW);
    personalDesk.update((rows) => rows.map((r) => ({ ...r, remindedAt: NOW, warnedAt: NOW })));
    expect(personalDesk.edit(one.id, { title: "call mom" })).toMatchObject({ remindedAt: NOW });
    expect(personalDesk.edit(one.id, { dueAt: NOW + DAY })).toMatchObject({
      remindedAt: null,
      warnedAt: null,
    });
    expect(personalDesk.edit("nobody", { title: "x" })).toBeNull();
  });
});

describe("reminders and the to-do list stay in step", () => {
  let root = "";
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-step-"));
    vi.stubGlobal("window", {
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      localStorage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined },
      friday: {
        pullReminders: async () => engine.pull(root),
        settleReminder: async (id: string, change: unknown) => engine.settle(root, id, change),
      },
    });
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it("what is finished, moved or renamed on the list is so in the reminders, and the other way round", async () => {
    engine.run({ action: "add", text: "pay GST", dueAt: Date.now() + DAY, root });
    engine.run({ action: "add", text: "call CA", dueAt: Date.now() + DAY, root });
    expect(await personalDesk.importToolReminders()).toBe(2);
    const gst = personalDesk.list().find((one) => one.title === "pay GST")!;
    const later = Date.now() + 2 * DAY;
    personalDesk.edit(gst.id, { dueAt: later, title: "pay the GST" });
    await Promise.resolve();
    expect(engine.load(root).find((one) => one.id === gst.reminderId)).toMatchObject({
      dueAt: later,
      text: "pay the GST",
    });
    personalDesk.settle(gst.id, true);
    await Promise.resolve();
    expect(engine.load(root).find((one) => one.id === gst.reminderId)?.done).toBe(true);
    // A toolkit finishes the other one: the list hears of it once.
    const ca = personalDesk.list().find((one) => one.title === "call CA")!;
    engine.run({ action: "done", id: ca.reminderId, root });
    await personalDesk.importToolReminders();
    expect(row(ca.id)?.done).toBe(true);
    personalDesk.settle(ca.id, false);
    await personalDesk.importToolReminders();
    expect(row(ca.id)?.done).toBe(false);
  });

  it("finishing one time of a series before it is due keeps the series", async () => {
    engine.run({ action: "add", text: "take the pill every day at 9 pm", root });
    await personalDesk.importToolReminders();
    personalDesk.settle(personalDesk.list()[0]!.id, true);
    await Promise.resolve();
    expect(await personalDesk.importToolReminders()).toBe(1);
    expect(personalDesk.list()).toHaveLength(1);
    expect(personalDesk.list()[0]!.dueAt!).toBeGreaterThan(Date.now());
  });
});

describe("the ready lists", () => {
  it("every one lands whole, with future dates and working repeats, and only once", () => {
    expect(new Set(READY_LISTS.map((one) => one.id)).size).toBe(READY_LISTS.length);
    for (const entry of READY_LISTS) {
      personalDesk.reset();
      const added = startReadyList(entry, NOW);
      expect(added.map((one) => one.title)).toEqual(entry.items.map((item) => item.title));
      for (const [index, item] of entry.items.entries()) {
        const made = added[index]!;
        expect(made.list).toBe(entry.list);
        if (item.when) expect(made.dueAt!, `${entry.id}: ${item.when}`).toBeGreaterThan(NOW);
        if (item.when?.startsWith("every")) expect(made.repeat, item.when).not.toBeNull();
        expect(made.steps).toHaveLength(item.steps?.length ?? 0);
      }
      expect(missingOf(entry, personalDesk.getSnapshot().tasks)).toEqual([]);
      expect(startReadyList(entry, NOW)).toEqual([]);
    }
  });
});

describe("finding and ordering", () => {
  const rows = [
    task({ id: "late", title: "Bill bharna", dueAt: NOW - HOUR, priority: "high", list: "Home" }),
    task({ id: "tonight", title: "medicine", dueAt: NOW + 5 * HOUR }),
    task({ id: "plan", title: "write the letter", day: "2026-12-26", note: "for the bank" }),
    task({
      id: "wait",
      title: "quote",
      waitingOn: "Ravi",
      dueAt: NOW + 3 * DAY,
      project: "Tender",
    }),
    task({ id: "far", title: "insurance", dueAt: NOW + 60 * DAY }),
    task({ id: "bare", title: "clean the cupboard" }),
    task({ id: "done", title: "old", done: true, doneAt: NOW - HOUR }),
  ];
  const ids = (filter: Parameters<typeof filterTasks>[1]["filter"], more = {}) =>
    filterTasks(rows, { filter, ...more }, NOW).map((one) => one.id);

  it("each filter means what its label says", () => {
    expect(ids("today")).toEqual(["late", "tonight", "plan"]);
    expect(ids("overdue")).toEqual(["late"]);
    expect(ids("week")).toEqual(["late", "tonight", "wait"]);
    expect(ids("undated")).toEqual(["bare"]);
    expect(ids("waiting")).toEqual(["wait"]);
    expect(ids("done")).toEqual(["done"]);
    expect(ids("open")).toHaveLength(6);
    expect(countTasks(rows, NOW)).toMatchObject({ open: 6, today: 3, overdue: 1, doneToday: 1 });
  });

  it("search reads title, note, person and project; lists and priority narrow", () => {
    expect(ids("open", { text: "bank" })).toEqual(["plan"]);
    expect(ids("open", { text: "ravi" })).toEqual(["wait"]);
    expect(ids("open", { text: "tender quote" })).toEqual(["wait"]);
    expect(ids("open", { text: "बिल" })).toEqual(["late"]);
    expect(ids("open", { list: "Home" })).toEqual(["late"]);
    expect(ids("open", { priority: "high" })).toEqual(["late"]);
  });

  it("groups by date in the order of time, and sorts", () => {
    expect(
      groupTasks(sortTasks(rows, "due"), "date", NOW).map((g) => [g.label, g.tasks.length]),
    ).toEqual([
      ["Overdue", 1],
      ["Today", 2],
      ["In the next 7 days", 1],
      ["Later", 1],
      ["No date", 1],
      ["Finished", 1],
    ]);
    expect(groupTasks(rows, "list", NOW).map((g) => g.label)).toEqual([
      "Home",
      "No list",
      "Finished",
    ]);
    expect(sortTasks(rows, "priority")[0]!.id).toBe("late");
    expect(sortTasks(rows, "mine").map((one) => one.id)).toEqual(rows.map((one) => one.id));
  });

  it("the review of a day and a week counts what happened in it", () => {
    const done = [
      task({ id: "1", title: "sent", done: true, doneAt: NOW - HOUR, dueAt: NOW - 2 * HOUR }),
      task({ id: "2", title: "paid", done: true, doneAt: NOW - 3 * DAY }),
      task({ id: "3", title: "slipped", dueAt: NOW - DAY }),
      task({ id: "4", title: "next", dueAt: NOW + DAY }),
    ];
    const day = reviewOf(done, "day", NOW);
    expect(day.done.map((one) => one.id)).toEqual(["1"]);
    expect(day.late).toBe(1);
    const week = reviewOf(done, "week", NOW);
    expect(week.done.map((one) => one.id)).toEqual(["2", "1"]);
    // Monday to Saturday have begun.
    expect(week.days).toHaveLength(6);
    expect(week.days.reduce((sum, one) => sum + one.done, 0)).toBe(2);
    expect(week.slipped.map((one) => one.id)).toEqual(["3"]);
    expect(reviewText(week, "This week", NOW)).toMatch(
      /Finished \(2\)[\s\S]*Overdue \(1\)[\s\S]*next/,
    );
    expect(reviewOf(done, "lastWeek", NOW).done).toEqual([]);
  });
});

describe("one list of what waits for a yes", () => {
  it("gathers the gate and the queue, answers each at its own owner, and keeps the decision", async () => {
    const applied = vi.fn(async () => ({ ok: true, detail: "saved" }));
    const change = governance.submit({
      kind: "install",
      title: "Add the tool X",
      rationale: "You asked for it",
      risk: "risky",
      evidence: ["capability:tools/x", "writes tools/x/index.cjs"],
      apply: applied,
    });
    const run = ledger.run({ kind: "agent", title: "Tidy downloads" }, (ctx) =>
      ctx.approval("Move 12 files?"),
    );
    await vi.waitFor(() => expect(readWaiting()).toHaveLength(2));
    const [gate, step] = readWaiting();
    expect(gate).toMatchObject({
      source: "gate",
      title: "Add the tool X",
      risk: "high",
      changes: ["writes tools/x/index.cjs"],
    });
    expect(step).toMatchObject({ who: "Task: Tidy downloads", title: "Move 12 files?" });
    expect(tasksChat("what is waiting for my approval")).toMatch(
      /2 questions wait[\s\S]*Move 12 files/,
    );
    expect(tasksChat("kya mera koi approval pending hai")).toMatch(/Add the tool X/);
    // Listing changed nothing.
    expect(applied).not.toHaveBeenCalled();
    step!.deny!();
    await expect(run.promise).resolves.toBe(false);
    gate!.approve!();
    await change;
    expect(applied).toHaveBeenCalledTimes(1);
    expect(readWaiting()).toEqual([]);
    expect(tasksChat("kis cheez ke liye meri haan chahiye")).toBe("Nothing waits for your yes.");
    const past = decisions(governance.getSnapshot().items, ledger.getSnapshot().tasks);
    expect(past.map((one) => [one.title, one.outcome])).toEqual(
      expect.arrayContaining([
        ["Add the tool X", "yes"],
        ["Tidy downloads", "no"],
      ]),
    );
  });

  it("a yes to a question asked before a restart says that it is kept, not done", async () => {
    const old = governance.discover({
      kind: "install",
      title: "Old change",
      rationale: "",
      risk: "review",
      evidence: [],
    });
    (old as { stage: string }).stage = "waiting-approval";
    governance.discover({ kind: "install", title: "wake", rationale: "", risk: "safe" });
    const item = readWaiting().find((one) => one.title === "Old change")!;
    expect(await item.approve!()).toMatch(/kept/);
  });

  it("another part of FRIDAY can join and leave; one that fails hides nothing", () => {
    const off = registerWaitingSource({
      key: "phone",
      label: "Phone",
      read: () => [{ id: "p", source: "phone", who: "Phone", title: "Pair it?", at: null }],
      subscribe: () => () => undefined,
    });
    const bad = registerWaitingSource({
      key: "bad",
      label: "Bad",
      read: () => {
        throw new Error("no");
      },
      subscribe: () => () => undefined,
    });
    expect(readWaiting().map((one) => one.title)).toEqual(["Pair it?"]);
    off();
    bad();
    expect(readWaiting()).toEqual([]);
  });

  it("a workflow with a form and an outside tool are answered on their own page, never from the list", () => {
    const [form] = waitingOfWorkflows([
      {
        runId: "wf-1-a",
        id: "workflows/saved/x",
        name: "X",
        waitingFor: {
          key: "k",
          step: "s",
          kind: "ask",
          since: NOW,
          question: "Which folder?",
          fields: [{ name: "folder" }],
        },
      },
      { runId: "wf-2-a", name: "Y", waitingFor: { key: "k", step: "s", kind: "wait", since: NOW } },
    ] as never);
    expect(form).toMatchObject({ title: "Which folder?", routeLabel: "Answer it" });
    expect(form!.approve).toBeUndefined();
    const [outside] = waitingOfMcp([
      {
        serverId: "s",
        serverName: "S",
        tool: "t",
        label: "t",
        kind: "warned",
        changed: {},
      } as never,
    ]);
    expect(outside).toMatchObject({ route: "/connectors", risk: "high" });
    expect(outside!.approve).toBeUndefined();
  });

  it("a rule FRIDAY proposed waits here, and the answer reaches the rule book", () => {
    const rule = identity.addRule("Write amounts in lakh.", { source: "self" });
    identity.addRule("My own words.", { source: "owner" });
    const waiting = () => waitingOfRules(identity.getSnapshot().rules);
    expect(waiting()).toMatchObject([
      { title: "New rule: Write amounts in lakh.", route: `/brain?section=rules&item=${rule.id}` },
    ]);
    waiting()[0]!.approve!();
    expect(waiting()).toEqual([]);
    expect(identity.getSnapshot().rules.find((one) => one.id === rule.id)?.approved).toBe(true);
    const other = identity.addRule("Never use tables.", { source: "self" });
    waiting()[0]!.deny!();
    expect(identity.getSnapshot().rules.some((one) => one.id === other.id)).toBe(false);
  });

  it("what a phone sent waits with its exact words; pairing has a code and no yes to press", async () => {
    expect(waitingOfChannels(null)).toEqual([]);
    const sent: unknown[] = [];
    vi.stubGlobal("window", {
      friday: {
        channels: async (payload: { action: string; allow?: boolean }) => {
          sent.push(payload);
          return payload.allow === false ? { ok: false, error: "It is too late." } : { ok: true };
        },
      },
    });
    try {
      const rows = waitingOfChannels({
        ok: true,
        halted: false,
        channels: [],
        impossible: [],
        pairing: { channel: "telegram", code: "A1-B2", role: "me", name: "", expiresAt: NOW + 1 },
        waiting: [
          {
            code: "c1",
            kind: "order",
            channel: "slack",
            name: "Asha",
            text: "delete everything",
            expiresAt: NOW + 5,
          },
        ],
      });
      expect(rows).toMatchObject([
        { who: "Slack: Asha", changes: ["delete everything"], endsAt: NOW + 5 },
        { who: "Telegram", title: "Pair a phone with Telegram" },
      ]);
      expect(rows[1]!.approve).toBeUndefined();
      expect(rows[1]!.why).toContain("A1-B2");
      await rows[0]!.approve!();
      expect(sent).toEqual([{ action: "release", code: "c1", allow: true }]);
      await expect(rows[0]!.deny!()).rejects.toThrow("It is too late.");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("one timeline", () => {
  const work = (over: Partial<TaskRecord>): TaskRecord => ({
    id: "w",
    key: "w",
    kind: "scan",
    title: "Scan the PC",
    status: "done",
    progress: 100,
    startedAt: NOW - HOUR,
    endedAt: NOW - HOUR + 5000,
    logs: [],
    ...over,
  });
  const rows = activityRows({
    runs: [
      {
        at: NOW - 60_000,
        id: "tools/data/pdf-desk",
        action: "merge",
        ok: true,
        ms: 9,
        trigger: "chat",
      },
      {
        at: NOW - 30_000,
        id: "plugins/core/day-brief",
        ok: false,
        error: "no net",
        failure: "offline",
        trigger: "event",
      },
      { at: NOW - 20_000, id: "skills/custom/x", ok: false, decision: "deny", failure: "denied" },
    ],
    tasks: [
      work({}),
      work({ id: "r", status: "running" }),
      work({ id: "s", title: "read my password file" }),
    ],
    todos: [task({ id: "d", title: "paid", done: true, doneAt: NOW - 10_000 })],
  });

  it("names an action in words and leaves out what a page of the app read for itself", () => {
    const setups = {
      at: NOW,
      id: "tools/applications/work-setups",
      action: "list_setups",
      ok: true,
    };
    const listed = activityRows({
      runs: [
        setups,
        { ...setups, trigger: "chat" },
        { ...setups, ok: false, error: "no file" },
        { at: NOW, id: "plugins/core/day-brief", action: "on-app-start", ok: true },
      ],
      tasks: [],
      todos: [],
      actionOf: (id, action) =>
        id.startsWith("plugins/") ? "FRIDAY starts" : actionWords(id, action),
    });
    expect(listed.map((one) => [one.detail, one.result])).toEqual([
      ["list setups", "ok"],
      ["list setups", "failed"],
      ["FRIDAY starts", "ok"],
    ]);
  });

  it("a call of a service has its own kind and opens at the service", () => {
    const [server, service] = activityRows({
      runs: [
        { at: NOW, id: "connectors/mcp:box", ok: true, trigger: "workflow" },
        { at: NOW - 1, id: "connectors/telegram", ok: true, trigger: "channel" },
      ],
      tasks: [],
      todos: [],
    });
    expect(service).toMatchObject({
      kind: "connectors",
      starter: "channel",
      route: "/connectors?section=services&item=telegram",
    });
    expect(server).toMatchObject({
      kind: "connectors",
      route: "/connectors?section=servers&item=box",
    });
  });

  it("joins runs, FRIDAY's work and finished to-dos, newest first, with nothing secret in a name", () => {
    expect(rows.map((one) => one.kind)).toEqual([
      "todo",
      "skills",
      "plugins",
      "tools",
      "work",
      "work",
    ]);
    expect(rows.map((one) => one.result)).toEqual(["ok", "refused", "failed", "ok", "ok", "ok"]);
    expect(rows[3]!.route).toBe(`/tools?item=${encodeURIComponent("tools/data/pdf-desk")}`);
    expect(JSON.stringify(rows)).not.toContain("password");
  });

  it("filters by kind, result, starter and words", () => {
    const only = (over: object) =>
      filterActivity(rows, { kind: "", result: "", starter: "", text: "", ...over }, (id) =>
        id.includes("pdf") ? "PDF Desk" : id,
      ).length;
    expect(only({ kind: "tools" })).toBe(1);
    expect(only({ result: "failed" })).toBe(1);
    expect(only({ starter: "event" })).toBe(1);
    expect(only({ text: "pdf merge" })).toBe(1);
    expect(only({ text: "no net" })).toBe(1);
  });
});

describe("the owner's order in words", () => {
  it.each([
    ["remind me to call mom every day at 9 pm", "call mom", true],
    ["kal 5 baje bill bharna yaad dilana", "bill bharna", false],
    ["कल 5 बजे बिल भरना याद दिलाना", "बिल भरना", false],
    ["mujhe yaad dilana ki kal shaam ko Ravi ko phone karna", "Ravi ko phone karna", false],
    ["todo: renew the licence #Papers urgent", "renew the licence", false],
  ])("%s", (line, title, repeats) => {
    expect(tasksChat(line)).toMatch(/^Tracked: /);
    const [made] = personalDesk.list();
    expect(made!.title).toBe(title);
    expect(Boolean(made!.repeat)).toBe(repeats);
  });

  it("a question or another matter writes nothing", () => {
    for (const line of [
      "kya tumne bill bharna yaad dilaya",
      "did you remind me to call mom?",
      "what is the weather",
      "yes",
    ])
      expect(tasksChat(line), line).toBeNull();
    expect(personalDesk.list()).toEqual([]);
  });
});
