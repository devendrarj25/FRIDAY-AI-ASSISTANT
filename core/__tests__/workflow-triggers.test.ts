/**
 * What starts a workflow: every kind of schedule and its next moment, files, the battery, the internet, the calendar,
 * copied text, another workflow. Once per occasion, late with a word about it, through the owner's yes when it changes
 * something, paused after three failures, and silent under Stop everything.
 */
import { describe, expect, it } from "vitest";
import type { WorkflowPackManifest } from "../../src/lib/friday/brain/workflow-forge";
import type { WorkflowRunResult } from "../../src/lib/friday/brain/workflow-engine";
import {
  normalizeTriggers,
  normalizeWorkflowSteps,
  type WorkflowTrigger,
} from "../../src/lib/friday/brain/workflow-model";
import {
  describeSchedule,
  nextRunOf,
  planScheduledRuns,
} from "../../src/lib/friday/self/workflow-schedule";
import {
  WorkflowTriggerWatch,
  describeTrigger,
  fromSense,
  nameMatches,
  triggerNeeds,
  type TriggerHost,
} from "../../src/lib/friday/self/workflow-triggers";
import { lastOccurrence, nextOccurrence, parseRecurrence } from "../../src/lib/friday/speech-parse";

// Saturday 12 December 2026, 10:00 local time.
const NOW = new Date(2026, 11, 12, 10, 0, 0).getTime();
const at = (month: number, day: number, hour: number, minute = 0, year = 2026) =>
  new Date(year, month - 1, day, hour, minute, 0).getTime();
const MINUTE = 60_000;

describe("reading a schedule", () => {
  const next = (text: string, now = NOW) => nextOccurrence(parseRecurrence(text)!, now);

  it("knows minutes, hours, days, weeks, quarters, years and the last working day", () => {
    for (const [text, expected] of [
      ["every 15 minutes", at(12, 12, 10, 15)],
      ["every 30m", at(12, 12, 10, 30)],
      ["har 15 minute", at(12, 12, 10, 15)],
      ["every 6h", at(12, 12, 12)],
      ["har 2 ghante", at(12, 12, 12)],
      ["quarterly", at(1, 1, 9, 0, 2027)],
      ["quarterly on the last day at 8pm", at(12, 31, 20)],
      ["yearly on 1 april", at(4, 1, 9, 0, 2027)],
      ["every year on march 15 at 7am", at(3, 15, 7, 0, 2027)],
      // 31 December 2026 is a Thursday; 31 January 2027 is a Sunday.
      ["last working day of the month at 6pm", at(12, 31, 18)],
      ["last day of the month 8pm", at(12, 31, 20)],
      ["daily 7:30am", at(12, 13, 7, 30)],
    ] as const)
      expect([text, next(text)], text).toEqual([text, expected]);
    expect(next("last working day of the month", at(1, 2, 0, 0, 2027))).toBe(at(1, 29, 9, 0, 2027));
    const other = parseRecurrence("every 2 days at 9am")!;
    const first = nextOccurrence(other, NOW)!;
    expect(nextOccurrence(other, first)! - first).toBe(2 * 24 * 60 * MINUTE);
    expect(lastOccurrence(other, first)).toBe(first);
  });

  it("an interval starts at midnight each day, and says no to what it cannot read", () => {
    const rule = parseRecurrence("every 7 hours")!;
    expect(nextOccurrence(rule, at(12, 12, 21, 30))).toBe(at(12, 13, 0));
    expect(lastOccurrence(rule, at(12, 12, 21, 30))).toBe(at(12, 12, 21));
    expect(describeSchedule("0 9 * * *", NOW)).toMatchObject({ ok: false });
    expect(describeSchedule("on release", NOW).error).toMatch(/cannot read "on release"/);
    expect(describeSchedule("weekly", NOW)).toMatchObject({
      ok: true,
      meaning: "every Monday at 09:00",
      next: at(12, 14, 9),
    });
    expect(describeSchedule("on demand", NOW)).toMatchObject({ ok: true, next: null });
  });
});

const pack = (over: Partial<WorkflowPackManifest> = {}): WorkflowPackManifest => ({
  id: "workflows/saved/demo",
  name: "Demo",
  description: "",
  category: "saved",
  schedule: "on demand",
  steps: normalizeWorkflowSteps([{ id: "s1", kind: "tool", ref: "tools/x/y", risk: "safe" }]),
  risk: "safe",
  enabled: true,
  ...over,
});
const triggers = (...rows: object[]) => normalizeTriggers(rows) as WorkflowTrigger[];

describe("the marks of a schedule", () => {
  it("a changed schedule and one switched on again start fresh, two schedules are one run", () => {
    const morning = pack({ schedule: "daily 9am" });
    const seen = planScheduledRuns([morning], {}, NOW - 24 * 60 * MINUTE).handled;
    expect(planScheduledRuns([morning], seen, NOW).due).toHaveLength(1);
    expect(planScheduledRuns([{ ...morning, schedule: "daily 8am" }], seen, NOW).due).toEqual([]);
    const off = planScheduledRuns([{ ...morning, enabled: false }], seen, NOW).handled;
    expect(planScheduledRuns([morning], off, NOW).due).toEqual([]);

    const twice = pack({
      triggers: triggers(
        { kind: "schedule", when: "daily 8am" },
        { kind: "schedule", when: "daily 9am" },
        { kind: "schedule", when: "daily 9:30am", enabled: false },
        { kind: "schedule", when: "daily 9:45am", days: ["mon"] },
      ),
    });
    const before = planScheduledRuns([twice], {}, NOW - 24 * 60 * MINUTE).handled;
    const due = planScheduledRuns([twice], before, NOW).due;
    expect(due.map((item) => [item.when, item.lateMs])).toEqual([["daily 9am", 60 * MINUTE]]);
    expect(nextRunOf(twice, NOW)).toBe(at(12, 13, 8));
  });
});

/** A watch over fakes: a clock, the marks, and what would have run, been asked or been told. */
function watch(packs: WorkflowPackManifest[], over: Partial<TriggerHost> = {}) {
  const log = {
    runs: [] as { id: string; dryRun: boolean; data: unknown; label: string | undefined }[],
    asked: [] as { title: string; rationale: string; apply: () => Promise<{ ok: boolean }> }[],
    notices: [] as { title: string; detail: string; level: string; route: string }[],
  };
  const state = { now: NOW, halted: false, ok: true, battery: { level: 0.5, charging: false } };
  let marks: Record<string, number> = {};
  let kept = { fired: {}, failures: {}, paused: {} } as ReturnType<
    NonNullable<TriggerHost["state"]>["read"]
  >;
  const result = (id: string): WorkflowRunResult => ({
    ok: state.ok,
    runId: "wf-1-1",
    id,
    name: "Demo",
    state: state.ok ? "done" : "failed",
    steps: [],
    summary: "1 step done",
    changes: [],
    ms: 1,
    ...(state.ok ? {} : { error: "no disk" }),
  });
  const host: TriggerHost = {
    list: async () => packs,
    run: async (id, options) => {
      log.runs.push({
        id,
        dryRun: options.dryRun,
        data: options.trigger?.data,
        label: options.trigger?.label,
      });
      return result(id);
    },
    submit: async (item) => void log.asked.push(item as never),
    has: () => false,
    gate: () => ({ halted: state.halted, level: "balanced" }),
    now: () => state.now,
    notice: (row) => log.notices.push(row),
    battery: async () => state.battery,
    online: () => true,
    schedule: { read: () => ({ ...marks }), write: (value) => (marks = value) },
    state: { read: () => structuredClone(kept), write: (value) => (kept = value) },
    ...over,
  };
  return { ...log, state, watch: new WorkflowTriggerWatch(host), paused: () => kept.paused };
}

describe("a due workflow", () => {
  it("runs once after a gap, says it was late, and once more at the next time", async () => {
    const demo = pack({ schedule: "daily 9am" });
    const { runs, notices, state, watch: it_ } = watch([demo]);
    await it_.tick();
    expect(runs).toEqual([]);
    state.now += 3 * 24 * 60 * MINUTE;
    await it_.tick();
    await it_.tick();
    expect(runs).toHaveLength(1);
    expect(notices).toEqual([
      expect.objectContaining({
        title: "Demo finished",
        level: "info",
        route: "/workflows?section=activity&run=wf-1-1",
        detail: expect.stringMatching(/^It was due at 09:00 and ran at 10:00, because/),
      }),
    ]);
  });

  it("tells a failure, stops starting by itself after three, and says so", async () => {
    const {
      runs,
      notices,
      state,
      watch: it_,
      paused,
    } = watch([pack({ schedule: "every 5 minutes" })]);
    state.ok = false;
    for (let look = 0; look < 6; look += 1) {
      await it_.tick();
      state.now += 5 * MINUTE;
    }
    expect(runs).toHaveLength(3);
    expect(notices.map((row) => row.title)).toEqual([
      "Demo failed",
      "Demo failed",
      "Demo no longer starts by itself",
    ]);
    expect(Object.keys(paused())).toEqual(["workflows/saved/demo"]);
  });

  it("does nothing under Stop everything, and says nothing when it is told to be quiet", async () => {
    const quiet = watch([pack({ schedule: "every 5 minutes", notify: "problems" })]);
    await quiet.watch.tick();
    quiet.state.now += 5 * MINUTE;
    quiet.state.halted = true;
    await quiet.watch.tick();
    expect(quiet.runs).toEqual([]);
    quiet.state.halted = false;
    await quiet.watch.tick();
    expect(quiet.runs).toHaveLength(1);
    expect(quiet.notices).toEqual([]);
  });
});

describe("events", () => {
  it("a file: the folder, the name, a quiet moment, one run each or one for all, never its own echo", async () => {
    const row = { kind: "file", folder: "Bills", pattern: "*.pdf", quietSeconds: 60 };
    const { runs, state, watch: it_ } = watch([pack({ triggers: triggers(row) })]);
    const lands = (path: string) =>
      it_.event(fromSense({ sense: "folder", at: state.now, text: path.split("/").pop(), path })!);
    await lands("bills/may.pdf");
    await lands("bills/may.txt");
    await lands("other/june.pdf");
    await it_.tick();
    expect(runs).toEqual([]);
    state.now += MINUTE;
    await it_.tick();
    expect(runs.map((run) => run.data)).toEqual([
      {
        file: "bills/may.pdf",
        name: "may.pdf",
        folder: "bills",
        files: ["bills/may.pdf"],
        count: 1,
      },
    ]);
    // What the run itself writes there right after does not start it again.
    await lands("bills/may-copy.pdf");
    state.now += 2 * MINUTE;
    await it_.tick();
    expect(runs).toHaveLength(1);

    const all = watch([pack({ triggers: triggers({ ...row, batch: true }) })]);
    for (const name of ["a.pdf", "b.pdf"])
      await all.watch.event(fromSense({ sense: "folder", at: NOW, path: `Bills/${name}` })!);
    all.state.now += MINUTE;
    await all.watch.tick();
    expect(all.runs).toHaveLength(1);
    expect(all.runs[0]!.data).toMatchObject({ count: 2 });
  });

  it("matches names with a star only, whatever the pattern holds", () => {
    expect(nameMatches("*.pdf", "May.PDF")).toBe(true);
    expect(nameMatches("inv*2026*.pdf, *.png", "invoice-2026-05.pdf")).toBe(true);
    expect(nameMatches("a*a", "a")).toBe(false);
    expect(nameMatches("(a+)+$", "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa!")).toBe(false);
  });

  it("the battery crosses a limit once, the charger and the internet are read each minute", async () => {
    let online = true;
    const {
      runs,
      state,
      watch: it_,
    } = watch(
      [
        pack({ id: "workflows/saved/low", triggers: triggers({ kind: "battery", below: 20 }) }),
        pack({
          id: "workflows/saved/plug",
          triggers: triggers({ kind: "battery", on: "charger" }),
        }),
        pack({
          id: "workflows/saved/gone",
          triggers: triggers({ kind: "network", on: "offline", minutes: 2 }),
        }),
        pack({ id: "workflows/saved/back", triggers: triggers({ kind: "network", on: "online" }) }),
      ],
      { online: () => online },
    );
    const minute = async (level: number, charging = false) => {
      state.battery = { level, charging };
      await it_.tick();
      state.now += MINUTE;
    };
    for (const level of [0.21, 0.19, 0.18]) await minute(level);
    expect(runs.map((run) => run.id)).toEqual(["workflows/saved/low"]);
    await minute(0.18, true);
    online = false;
    for (let look = 0; look < 4; look += 1) await minute(0.5, true);
    online = true;
    await minute(0.6, true);
    expect(runs.map((run) => run.id.split("/").pop())).toEqual(["low", "plug", "gone", "back"]);
  });

  it("a calendar event, once, that many minutes before", async () => {
    const meeting = { at: NOW + 12 * MINUTE, title: "Review with Asha" };
    const {
      runs,
      state,
      watch: it_,
    } = watch(
      [pack({ triggers: triggers({ kind: "calendar", minutesBefore: 10, matching: "review" }) })],
      { events: () => [meeting, { at: NOW - MINUTE, title: "Old review" }] },
    );
    for (let look = 0; look < 6; look += 1) {
      await it_.tick();
      state.now += MINUTE;
    }
    expect(runs).toHaveLength(1);
    expect(runs[0]!.data).toMatchObject({ title: "Review with Asha", time: "10:12" });
  });

  it("unlock after a time once a day, copied text of a kind, a window, and coming back", async () => {
    const {
      runs,
      state,
      watch: it_,
    } = watch([
      pack({
        id: "workflows/saved/unlock",
        triggers: triggers({ kind: "unlock", after: "06:00", oncePerDay: true }),
      }),
      pack({ id: "workflows/saved/clip", triggers: triggers({ kind: "clipboard", like: "link" }) }),
      pack({ id: "workflows/saved/app", triggers: triggers({ kind: "app", matching: "excel" }) }),
      pack({ id: "workflows/saved/back", triggers: triggers({ kind: "return" }) }),
    ]);
    const say = (sense: string, text: string) => {
      const event = fromSense({ sense, text, at: state.now });
      return event ? it_.event(event) : undefined;
    };
    state.now = at(12, 12, 5);
    await say("lock", "unlocked");
    state.now = at(12, 12, 7);
    await say("lock", "unlocked");
    await say("lock", "locked");
    await say("lock", "unlocked");
    await say("clipboard", "hello");
    await say("clipboard", "see https://example.com/x");
    await say("foreground", "Budget.xlsx - Excel");
    await say("idle", "idle");
    await say("idle", "back");
    expect(runs.map((run) => run.id.split("/").pop())).toEqual(["unlock", "clip", "app", "back"]);
  });

  it("after another workflow, and two that wait for each other never go round", async () => {
    const first = pack({
      id: "workflows/saved/a",
      triggers: triggers({ kind: "workflow", ref: "b", on: "any" }),
    });
    const second = pack({
      id: "workflows/saved/b",
      triggers: triggers({ kind: "workflow", ref: "a", on: "done" }),
    });
    const { runs, watch: it_ } = watch([first, second]);
    const ended = (id: string, chain: string[] = [], over = {}) =>
      it_.finished({
        id,
        state: "done",
        trigger: { kind: "event", chain },
        summary: "ok",
        ...over,
      });
    await ended(first.id);
    expect(runs.map((run) => run.id)).toEqual([second.id]);
    await ended(second.id, [first.id]);
    expect(runs).toHaveLength(2);
    await ended(first.id, [first.id, second.id]);
    await ended(first.id, [], { state: "failed" });
    await ended(first.id, [], { state: "stopped" });
    expect(runs).toHaveLength(2);
  });

  it("one that changes something waits for the yes, and a late yes still meets Stop everything", async () => {
    const {
      runs,
      asked,
      state,
      watch: it_,
    } = watch([
      pack({
        risk: "write",
        triggers: triggers({ kind: "app-start" }),
        steps: normalizeWorkflowSteps([
          {
            id: "b",
            kind: "branch",
            then: [{ id: "w", kind: "tool", ref: "tools/x/y", risk: "write" }],
          },
        ]),
      }),
    ]);
    await it_.event({ kind: "app-start", at: NOW, data: {} });
    expect(runs).toEqual([]);
    expect(asked[0]!.rationale).toMatch(
      /starts when FRIDAY starts\. 1 step\(s\) change or start something/,
    );
    state.halted = true;
    expect((await asked[0]!.apply()).ok).toBe(false);
    state.halted = false;
    expect((await asked[0]!.apply()).ok).toBe(true);
    expect(runs).toMatchObject([{ dryRun: false }]);
  });

  it("each is told in plain words, with the switch it needs", () => {
    const say = (row: object) => describeTrigger(triggers(row)[0]!, NOW);
    expect(say({ kind: "schedule", when: "every 6h" })).toBe("every 6 hours");
    expect(say({ kind: "file", folder: "Bills", pattern: "*.pdf", days: ["mon", "tue"] })).toBe(
      "when a file like *.pdf arrives in Bills (only mon, tue)",
    );
    expect(say({ kind: "network", on: "offline", minutes: 2 })).toBe(
      "when the internet is gone for 2 minutes",
    );
    expect(triggerNeeds({ kind: "file", folder: "x" })).toBe("senseFolder");
    expect(triggerNeeds({ kind: "battery" })).toBe("");
    // No address on the internet can start one.
    expect(triggers({ kind: "webhook", url: "https://x" })).toEqual([]);
  });
});
