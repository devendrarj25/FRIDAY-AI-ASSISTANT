/**
 * Stop everything must cancel kernel tasks by every id it knows: the open-task query can fail or lag, and a task
 * the renderer started must still be cancelled. It also asks a running voice repair to stop, best effort. The
 * kernel and the desktop bridge are fakes: no network, no kernel, no hardware.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import kernelApi from "../../src/lib/friday/kernel-api";
import { autonomy, describeStop } from "../../src/lib/friday/self/autonomy";

type Bridge = Record<string, unknown>;
const g = globalThis as unknown as { window?: { friday?: Bridge; localStorage?: Storage } };
g.window ??= globalThis as never;

type TasksWithStarted = { startedIds?: () => string[] };
const tasksApi = kernelApi.tasks as unknown as TasksWithStarted;

let cancelled: string[] = [];

beforeEach(() => {
  autonomy.reset();
  cancelled = [];
  g.window!.friday = {};
  vi.spyOn(kernelApi.tasks, "cancel").mockImplementation(((taskId: string) => {
    cancelled.push(taskId);
    return Promise.resolve({ ok: true, taskId, state: "cancelled" });
  }) as never);
});

afterEach(() => {
  autonomy.resume();
  autonomy.reset();
  vi.restoreAllMocks();
  delete tasksApi.startedIds;
  delete g.window!.friday;
});

describe("Stop everything and kernel tasks", () => {
  it("cancels startedIds when pending() rejects", async () => {
    vi.spyOn(kernelApi.tasks, "pending").mockRejectedValue(new Error("kernel down"));
    tasksApi.startedIds = () => ["k-1", "k-2"];
    const report = autonomy.stopEverything();
    const summary = await report.settled;
    expect(cancelled.sort()).toEqual(["k-1", "k-2"]);
    expect(summary.kernelTasks).toBe(2);
  });

  it("cancels the union of pending and started ids once each", async () => {
    vi.spyOn(kernelApi.tasks, "pending").mockResolvedValue({
      tasks: [
        { taskId: "k-a", state: "running" },
        { taskId: "k-b", state: "waiting" },
        { taskId: "k-done", state: "done" },
      ],
    } as never);
    tasksApi.startedIds = () => ["k-b", "k-c", "k-a"];
    const summary = await autonomy.stopEverything().settled;
    expect(cancelled.sort()).toEqual(["k-a", "k-b", "k-c"]);
    expect(summary.kernelTasks).toBe(3);
    expect(summary.kernelSilent).toBeUndefined();
  });

  it("still reports kernelSilent when a cancel gets no answer", async () => {
    vi.spyOn(kernelApi.tasks, "pending").mockResolvedValue({
      tasks: [{ taskId: "k-a", state: "running" }],
    } as never);
    (kernelApi.tasks.cancel as unknown as ReturnType<typeof vi.fn>).mockImplementation(() =>
      Promise.reject(new Error("no answer")),
    );
    tasksApi.startedIds = () => ["k-z"];
    const summary = await autonomy.stopEverything().settled;
    expect(summary.kernelSilent).toBe(true);
    expect(summary.kernelTasks).toBe(0);
  });

  it("reports kernelSilent when pending() fails and nothing else is known", async () => {
    vi.spyOn(kernelApi.tasks, "pending").mockRejectedValue(new Error("kernel down"));
    const summary = await autonomy.stopEverything().settled;
    expect(summary.kernelSilent).toBe(true);
    expect(cancelled).toEqual([]);
  });

  it("works when startedIds is absent", async () => {
    vi.spyOn(kernelApi.tasks, "pending").mockResolvedValue({
      tasks: [{ taskId: "k-only", state: "running" }],
    } as never);
    expect(typeof tasksApi.startedIds).toBe("undefined");
    const summary = await autonomy.stopEverything().settled;
    expect(cancelled).toEqual(["k-only"]);
    expect(summary.kernelTasks).toBe(1);
  });

  it("a throwing startedIds does not stop the cancel of the open tasks", async () => {
    vi.spyOn(kernelApi.tasks, "pending").mockResolvedValue({
      tasks: [{ taskId: "k-open", state: "running" }],
    } as never);
    tasksApi.startedIds = () => {
      throw new Error("boom");
    };
    const summary = await autonomy.stopEverything().settled;
    expect(cancelled).toEqual(["k-open"]);
    expect(summary.kernelTasks).toBe(1);
  });
});

describe("Stop everything and the voice repair", () => {
  beforeEach(() => {
    vi.spyOn(kernelApi.tasks, "pending").mockResolvedValue({ tasks: [] } as never);
  });

  it("stopEverything calls the voice repair cancel and never throws when the bridge lacks it", async () => {
    let calls = 0;
    g.window!.friday = {
      cancelVoiceRepair: async () => {
        calls += 1;
        return { ok: true, running: true };
      },
    };
    const report = autonomy.stopEverything();
    await report.settled;
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(calls).toBe(1);

    g.window!.friday = {};
    expect(() => autonomy.stopEverything()).not.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 10));

    g.window!.friday = {
      cancelVoiceRepair: () => Promise.reject(new Error("bridge down")),
    };
    const third = autonomy.stopEverything();
    await expect(third.settled).resolves.toBeTruthy();
    expect(third.settings.halted).toBe(true);

    g.window!.friday = {
      cancelVoiceRepair: () => {
        throw new Error("sync throw");
      },
    };
    expect(() => autonomy.stopEverything()).not.toThrow();
  });

  it("describeStop keeps its wording and does not mention the voice repair", () => {
    expect(describeStop({ graphs: 0, kernelTasks: 0, terminalRuns: 0 })).toBe(
      "Stopped. Nothing else was running.",
    );
    expect(describeStop({ graphs: 1, kernelTasks: 2, terminalRuns: 0 })).toBe(
      "Stopped: paused 1 background task and cancelled 2 kernel tasks.",
    );
    expect(describeStop({ graphs: 0, kernelTasks: 0, terminalRuns: 0, kernelSilent: true })).toBe(
      "Stopped here. The kernel did not answer, so its tasks may still be running.",
    );
    expect(describeStop({ graphs: 0, kernelTasks: 1, terminalRuns: 1 })).not.toMatch(
      /voice|repair/i,
    );
  });
});
