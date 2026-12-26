/** Every owner of something that starts by itself, read into one list: states, times, events, runs. */
import { describe, expect, it } from "vitest";
import {
  activityRows,
  agentRows,
  eventRows,
  filterAutomations,
  n8nRows,
  pluginRows,
  reminderRows,
  sortAutomations,
  upkeepRows,
  weekOf,
  windowsRows,
  workflowRows,
  NO_AUTOMATION_FILTER,
} from "../../src/lib/friday/automations";
import { TRIGGER_FORMS } from "../../src/lib/friday/self/workflow-triggers";

const NOW = new Date(2027, 0, 5, 10, 0).getTime();
const at = (day: number, hour: number, minute = 0) =>
  new Date(2027, 0, day, hour, minute).getTime();
const pack = (over: object) =>
  ({
    id: "workflows/saved/a",
    name: "A",
    description: "Does A.",
    schedule: "on demand",
    steps: [],
    risk: "safe",
    enabled: true,
    origin: "app",
    triggers: [{ kind: "schedule", when: "daily 9am" }],
    ...over,
  }) as never;
const flows = (over: object, facts: object = {}) =>
  workflowRows([pack(over)], { toggles: {}, runs: [], paused: () => 0, now: NOW, ...facts })[0]!;

describe("workflows", () => {
  it("is on, paused, ready or in need of a look, and says why", () => {
    expect(flows({})).toMatchObject({ state: "on", on: true, starts: ["Every day at 09:00"] });
    expect(flows({}).nextAfter(NOW)).toBe(at(6, 9));
    expect(flows({ enabled: false })).toMatchObject({ state: "ready", on: false });
    expect(flows({ enabled: false, origin: "workspace" }).state).toBe("paused");
    // The owner paused what starts it; the workflow itself is still his to run.
    const held = flows({ triggers: [{ kind: "schedule", when: "daily 9am", enabled: false }] });
    expect(held).toMatchObject({ state: "paused", on: false });
    expect(held.nextAfter(NOW)).toBeNull();
    expect(flows({}, { paused: () => 1 })).toMatchObject({ state: "attention", gaveUp: true });
    const deaf = flows({ triggers: [{ kind: "clipboard", like: "link" }] });
    expect(deaf).toMatchObject({ state: "attention", silent: ["senseClipboard"] });
    expect(deaf.why).toMatch(/does not watch/);
    expect(
      flows({ triggers: [{ kind: "clipboard" }] }, { toggles: { senseClipboard: true } }).state,
    ).toBe("on");
  });

  it("one the owner has to say, or start himself, is no automation", () => {
    const facts = { toggles: {}, runs: [], paused: () => 0, now: NOW };
    expect(workflowRows([pack({ triggers: [] })], facts)).toEqual([]);
    expect(workflowRows([pack({ triggers: [{ kind: "phrase", say: ["go"] }] })], facts)).toEqual(
      [],
    );
  });

  it("keeps a private result out of the list and the activity", () => {
    const run = {
      runId: "r1",
      id: "workflows/saved/a",
      name: "A",
      mode: "real",
      trigger: { kind: "schedule", label: "daily 9am" },
      state: "done",
      summary: "salary 90000",
      private: true,
      startedAt: at(5, 9),
      endedAt: at(5, 9, 1),
    } as never;
    const row = flows({}, { runs: [run] });
    expect(
      JSON.stringify([
        row,
        activityRows({
          workflows: [run],
          agents: [],
          plugins: [],
          jobs: [],
          n8n: [],
          reminders: [],
        }),
      ]),
    ).not.toContain("90000");
    expect(row.last).toMatchObject({ ok: true, at: at(5, 9, 1) });
    const failed = {
      ...(run as object),
      state: "failed",
      private: false,
      summary: "no internet",
    } as never;
    expect(flows({}, { runs: [failed] })).toMatchObject({ state: "attention" });
  });
});

describe("the other owners", () => {
  it("an agent has a row when it has a time; held is paused, not off", () => {
    const agent = {
      id: "agents/x/y",
      name: "Y",
      enabled: true,
      risk: "write",
      spec: { goal: "Look" },
    } as never;
    const facts = { paused: () => false, chosen: () => true, runs: [], now: NOW };
    expect(agentRows([agent], { ...facts, schedule: () => "" })).toEqual([]);
    const row = agentRows([agent], { ...facts, schedule: () => "every monday 08:00" })[0]!;
    expect(row).toMatchObject({ state: "on", asks: true, when: "every monday 08:00" });
    expect(row.nextAfter(NOW)).toBe(at(11, 8));
    expect(
      agentRows([agent], { ...facts, schedule: () => "daily 9am", paused: () => true })[0],
    ).toMatchObject({ state: "paused", on: false });
    expect(agentRows([agent], { ...facts, schedule: () => "when it rains" })[0]!.state).toBe(
      "attention",
    );
  });

  it("a plugin has its times and its events, and waits for the yes it needs", () => {
    const plugin = {
      id: "plugins/installed/p",
      name: "P",
      description: "",
      enabled: true,
      hooks: ["on-schedule", "on-clipboard"],
      permissions: [],
      schedule: [{ id: "a", at: "08:30", days: ["wed"] }],
    } as never;
    const table = {
      ok: true,
      permissions: [],
      events: [
        {
          hook: "on-clipboard",
          summary: "You copied text",
          fields: {},
          permission: null,
          sense: "senseClipboard",
          senseOn: false,
        },
      ],
    } as never;
    const row = pluginRows([plugin], { table, toggles: {} })[0]!;
    expect(row).toMatchObject({
      state: "on",
      starts: ["Every Wednesday at 08:30", "You copied text"],
      silent: ["senseClipboard"],
    });
    expect(row.nextAfter(NOW)).toBe(at(6, 8, 30));
    expect(
      pluginRows([{ ...(plugin as object), needsGrant: true } as never], { table, toggles: {} })[0],
    ).toMatchObject({ state: "attention", needsYes: true });
    // On, but not allowed yet: neither the clock nor an event starts it, so no page may say that it will.
    const asked = pluginRows([{ ...(plugin as object), needsGrant: true } as never], {
      table,
      toggles: { senseClipboard: true },
    });
    expect(asked[0]!.nextAfter(NOW)).toBeNull();
    expect(weekOf(asked, NOW)).toEqual([]);
    const copied = eventRows(asked, {
      table,
      toggles: {},
      kindsOf: () => ["on-clipboard"],
      needsOf: () => "",
    }).find((one) => one.key === "clipboard")!;
    expect([copied.live.length, copied.waiting.length]).toEqual([0, 1]);
    expect(
      pluginRows([{ ...(plugin as object), schedule: [] } as never], { table, toggles: {} })[0]!
        .state,
    ).toBe("attention");
  });

  it("a reminder rings once or again and again, and can be held", () => {
    const task = {
      id: "t",
      title: "Call",
      dueAt: at(5, 17),
      done: false,
      remindedAt: null,
      note: "",
      repeat: null,
    };
    expect(reminderRows([task as never], NOW)[0]!.nextAfter(NOW)).toBe(at(5, 17));
    const weekly = { ...task, repeat: { every: "week", weekdays: [2], hour: 17, minute: 0 } };
    const row = reminderRows([weekly as never], NOW)[0]!;
    expect(row.nextAfter(at(5, 18))).toBe(at(12, 17));
    expect(row.when).toBe("every tuesday 17:00");
    expect(reminderRows([{ ...task, paused: true } as never], NOW)[0]).toMatchObject({
      state: "paused",
      on: false,
    });
    expect(
      reminderRows([{ ...task, done: true } as never, { ...task, dueAt: null } as never], NOW),
    ).toEqual([]);
  });

  it("Windows tasks, n8n and her own jobs", () => {
    expect(windowsRows([{ name: "Backup", state: "Disabled" }])[0]).toMatchObject({
      state: "paused",
    });
    expect(
      windowsRows([
        { name: "Backup", state: "Ready", nextRun: new Date(at(6, 3)).toISOString() },
      ])[0]!.nextAfter(NOW),
    ).toBe(at(6, 3));
    expect(n8nRows([{ id: "1", name: "N", active: false, updatedAt: "" }], [])[0]!.state).toBe(
      "paused",
    );
    const job = {
      id: "desk-reminders",
      label: "Due reminders",
      everyMinutes: 1,
      lastAt: NOW,
      enabled: true,
      always: true,
      running: false,
    };
    // A pause of her upkeep leaves what the owner counts on alone.
    expect(upkeepRows([job], true)[0]!.state).toBe("on");
    expect(upkeepRows([{ ...job, id: "health", always: false }], true)[0]!.state).toBe("paused");
    expect(upkeepRows([{ ...job, enabled: false }], false)[0]).toMatchObject({
      state: "attention",
      why: expect.stringMatching(/no reminder rings/),
    });
  });
});

describe("the list, the week and the events", () => {
  const rows = [
    flows({ id: "workflows/saved/ready", name: "Ready one", enabled: false }),
    flows({
      id: "workflows/saved/late",
      name: "Late",
      triggers: [{ kind: "schedule", when: "daily 8pm" }],
    }),
    flows({
      id: "workflows/saved/often",
      name: "Often",
      triggers: [{ kind: "schedule", when: "every 15 minutes" }],
    }),
    flows({ id: "workflows/saved/copy", name: "Copy", triggers: [{ kind: "clipboard" }] }),
  ];
  it("shows what needs a look first, then what comes next; a search also finds what is off", () => {
    expect(sortAutomations(rows, NOW).map((row) => row.name)).toEqual([
      "Copy",
      "Often",
      "Late",
      "Ready one",
    ]);
    const names = (filter: object) =>
      filterAutomations(rows, { ...NO_AUTOMATION_FILTER, ...filter }).map((row) => row.name);
    expect(names({})).toEqual(["Late", "Often", "Copy"]);
    expect(names({ status: "ready" })).toEqual(["Ready one"]);
    expect(names({ query: "ready" })).toEqual(["Ready one"]);
    expect(names({ start: "event" })).toEqual(["Copy"]);
  });
  it("lists seven days, one line for what runs all day", () => {
    const week = weekOf(rows, NOW);
    expect(week).toHaveLength(7);
    expect(week[0]!.rows.map((row) => [row.automation.name, row.times.length, row.more])).toEqual([
      ["Late", 1, false],
      ["Often", 3, true],
    ]);
  });
  it("joins a trigger and a plugin event that are the same thing", () => {
    const events = eventRows(rows, {
      table: {
        ok: true,
        permissions: [],
        events: [
          {
            hook: "on-clipboard",
            summary: "x",
            fields: {},
            permission: null,
            sense: "senseClipboard",
            senseOn: false,
          },
          {
            hook: "on-idle",
            summary: "FRIDAY has nothing to do",
            fields: {},
            permission: null,
            sense: null,
            senseOn: null,
          },
        ],
      } as never,
      toggles: {},
      kindsOf: (row) => (row.name === "Copy" ? ["clipboard"] : []),
      needsOf: (kind) => TRIGGER_FORMS[kind as keyof typeof TRIGGER_FORMS]?.needs ?? "",
    });
    expect(events[0]).toMatchObject({
      key: "clipboard",
      senses: [{ toggle: "senseClipboard", on: false }],
    });
    expect(events[0]!.live.map((row) => row.name)).toEqual(["Copy"]);
    expect(events.filter((row) => row.key === "on-clipboard")).toEqual([]);
    expect(events.some((row) => row.key === "on-idle")).toBe(true);
  });
});
