import { describe, expect, it } from "vitest";
import type { WorkflowPackManifest } from "../../src/lib/friday/brain/workflow-forge";
import {
  packIsReadOnly,
  planScheduledRuns,
  runDueWorkflows,
  type ScheduleHost,
} from "../../src/lib/friday/self/workflow-schedule";

// Saturday 12 December 2026, 10:00 local time.
const NOW = new Date(2026, 11, 12, 10, 0, 0).getTime();
const at = (d: number, h: number) => new Date(2026, 11, d, h, 0, 0).getTime();

const step = (id: string, risk: "safe" | "write" | "exec" = "safe") => ({
  id,
  label: `step ${id}`,
  kind: "note" as const,
  ref: id,
  risk,
});

const pack = (over: Partial<WorkflowPackManifest> = {}): WorkflowPackManifest => ({
  id: "workflows/saved/morning-check",
  name: "Morning check",
  description: "",
  category: "saved",
  schedule: "daily 9am",
  steps: [step("a")],
  risk: "safe",
  enabled: true,
  ...over,
});

function fakeHost(packs: WorkflowPackManifest[]) {
  const calls: { run: { id: string; dryRun: boolean }[]; submitted: string[] } = {
    run: [],
    submitted: [],
  };
  const known = new Set<string>();
  const host: ScheduleHost = {
    list: async () => packs,
    run: async (id, options) => {
      calls.run.push({ id, dryRun: options.dryRun });
      return {
        ok: true,
        runId: "",
        id,
        name: id,
        state: "done",
        steps: [],
        summary: "",
        changes: [],
        ms: 0,
      };
    },
    submit: async (action) => {
      calls.submitted.push(String(action.id));
      known.add(String(action.id));
      return {};
    },
    has: (id) => known.has(id),
  };
  return { host, calls };
}

function memoryStore(initial: Record<string, number> = {}) {
  let value = { ...initial };
  return {
    read: () => ({ ...value }),
    write: (next: Record<string, number>) => {
      value = { ...next };
    },
    peek: () => value,
  };
}

describe("planScheduledRuns", () => {
  it("gives a pack seen for the first time a baseline and runs nothing", () => {
    const plan = planScheduledRuns([pack()], {}, NOW);
    expect(plan.due).toEqual([]);
    expect(plan.handled["workflows/saved/morning-check"]).toBe(at(12, 9));
  });

  it("is due once its occurrence is newer than the one handled", () => {
    const handled = { "workflows/saved/morning-check": at(11, 9) };
    const plan = planScheduledRuns([pack()], handled, NOW);
    expect(plan.due.map((d) => d.at)).toEqual([at(12, 9)]);
    expect(
      planScheduledRuns([pack()], { ...handled, "workflows/saved/morning-check": at(12, 9) }, NOW)
        .due,
    ).toEqual([]);
  });

  it("covers a long gap with one run, not a burst", () => {
    const plan = planScheduledRuns([pack()], { "workflows/saved/morning-check": at(1, 9) }, NOW);
    expect(plan.due).toHaveLength(1);
  });

  it("never considers a pack the owner did not enable, or one with no schedule", () => {
    const off = pack({ enabled: false });
    const manual = pack({ id: "workflows/saved/manual", schedule: "on demand" });
    const plan = planScheduledRuns([off, manual], { [off.id]: 0, [manual.id]: 0 }, NOW);
    expect(plan.due).toEqual([]);
  });

  it("reads weekly and monthly fields", () => {
    const weekly = pack({ id: "w", schedule: "every monday 8am" });
    const monthly = pack({ id: "m", schedule: "monthly on the 5th at 10am" });
    const plan = planScheduledRuns([weekly, monthly], { w: 0, m: 0 }, NOW);
    expect(plan.due.map((d) => [d.pack.id, d.at])).toEqual([
      ["w", at(7, 8)],
      ["m", at(5, 10)],
    ]);
  });
});

describe("packIsReadOnly", () => {
  it("is false when a step writes even if the pack says safe", () => {
    expect(packIsReadOnly(pack())).toBe(true);
    expect(packIsReadOnly(pack({ steps: [step("a"), step("b", "write")] }))).toBe(false);
    expect(packIsReadOnly(pack({ risk: "exec" }))).toBe(false);
  });
});

describe("runDueWorkflows", () => {
  const due = { "workflows/saved/morning-check": at(11, 9) };

  it("runs a safe pack as a dry run under Balanced", async () => {
    const { host, calls } = fakeHost([pack()]);
    const store = memoryStore(due);
    const out = await runDueWorkflows(host, { halted: false, level: "balanced" }, NOW, store);
    expect(out.ran).toEqual(["Morning check"]);
    expect(calls.run).toEqual([{ id: "workflows/saved/morning-check", dryRun: true }]);
    expect(store.peek()["workflows/saved/morning-check"]).toBe(at(12, 9));
    // The same occurrence is not run twice.
    const again = await runDueWorkflows(host, { halted: false, level: "balanced" }, NOW, store);
    expect(again.ran).toEqual([]);
    expect(calls.run).toHaveLength(1);
  });

  it("files a pack with a write step through governance and does not run it", async () => {
    const writer = pack({ steps: [step("a"), step("b", "write")], risk: "write" });
    const { host, calls } = fakeHost([writer]);
    const out = await runDueWorkflows(
      host,
      { halted: false, level: "full" },
      NOW,
      memoryStore(due),
    );
    expect(out.filed).toEqual(["Morning check"]);
    expect(out.ran).toEqual([]);
    expect(calls.run).toEqual([]);
    expect(calls.submitted).toHaveLength(1);
  });

  it("files even a safe pack under Ask every time", async () => {
    const { host, calls } = fakeHost([pack()]);
    const out = await runDueWorkflows(
      host,
      { halted: false, level: "strict" },
      NOW,
      memoryStore(due),
    );
    expect(out.filed).toHaveLength(1);
    expect(calls.run).toEqual([]);
  });

  it("does nothing while Stop everything is on and keeps the marks", async () => {
    const { host, calls } = fakeHost([pack()]);
    const store = memoryStore(due);
    const out = await runDueWorkflows(host, { halted: true, level: "full" }, NOW, store);
    expect(out.held).toMatch(/Stop everything/);
    expect(calls.run).toEqual([]);
    expect(store.peek()).toEqual(due);
  });

  it("survives a list that cannot be read", async () => {
    const { host } = fakeHost([]);
    host.list = async () => {
      throw new Error("offline");
    };
    const out = await runDueWorkflows(
      host,
      { halted: false, level: "balanced" },
      NOW,
      memoryStore(),
    );
    expect(out.held).toBe("workflows not readable");
  });
});
