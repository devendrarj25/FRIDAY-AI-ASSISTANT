// @vitest-environment jsdom
/**
 * The trigger watch as the app starts it: one minute job (the reminders' own timer), the sense feed, and the runs a
 * restart left open, which are told or taken up again.
 */
import { afterEach, describe, expect, it } from "vitest";
import { attachWorkflowTriggers } from "../../src/lib/friday/self/workflow-watch";
import { backgroundTasks } from "../../src/lib/friday/self/background-tasks";
import { notifications } from "../../src/lib/friday/notifications";
import { resetWorkflowRuns, workflowRunStore } from "../../src/lib/friday/brain/workflow-engine";

afterEach(() => resetWorkflowRuns());

describe("the watch in the app", () => {
  it("rides the minute job, hears the senses, and brings back what was open", async () => {
    let listening = 0;
    const open = (runId: string, over: object) => ({
      version: 1,
      runId,
      id: "workflows/saved/x",
      name: "Bill guard",
      mode: "real",
      trigger: { kind: "schedule" },
      prompt: "",
      inputs: {},
      steps: [],
      onFail: [],
      results: [],
      changes: [],
      undo: [],
      startedAt: 1,
      ms: 0,
      summary: "",
      ...over,
    });
    const asked: unknown[] = [];
    const off = await attachWorkflowTriggers({
      onSenseEvent: () => {
        listening += 1;
        return () => void (listening -= 1);
      },
      workflowRuns: async (...args) => {
        asked.push(args);
        return {
          ok: true,
          runs: [
            open("wf-a-1", {
              state: "waiting",
              waiting: { key: "q", step: "q", kind: "ask", since: 1, question: "Pay it?" },
            }),
            open("wf-a-2", { state: "running", inFlight: { key: "m", label: "Move the bill" } }),
          ],
        };
      },
    });
    expect(asked).toEqual([["", 50, true]]);
    expect(listening).toBe(1);
    expect(backgroundTasks.getSnapshot().jobs.find((job) => job.id === "workflows")).toMatchObject({
      everyMinutes: 1,
      enabled: true,
    });
    expect(workflowRunStore.get().waiting.map((run) => run.waitingFor?.question)).toEqual([
      "Pay it?",
    ]);
    const told = notifications.getSnapshot().items.find((row) => /was cut off/.test(row.title));
    expect(told).toMatchObject({
      title: "Bill guard was cut off",
      route: "/workflows?section=activity&run=wf-a-2",
    });
    // A window that attaches again replaces the first watch and leaves one listener.
    const again = await attachWorkflowTriggers({ onSenseEvent: () => () => undefined });
    off();
    expect(listening).toBe(0);
    expect(backgroundTasks.getSnapshot().jobs.filter((job) => job.id === "workflows")).toHaveLength(
      1,
    );
    again();
  });
});
