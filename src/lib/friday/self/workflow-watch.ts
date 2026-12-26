/**
 * FRIDAY · the watch for what starts a workflow, wired to the real app (loaded once the window is up)
 *
 * Listens to the sense feed, the shared-folder look and the end of other workflows, rides the minute job of
 * background-tasks.ts, and takes up the runs a restart left open. The rules are in workflow-triggers.ts and
 * workflow-schedule.ts.
 */
import { listWorkflowPacks, runWorkflowPack } from "../brain/workflow-forge";
import type { WorkflowRunRecord } from "../brain/workflow-engine";
import { batteryReading } from "../brain/pc-awareness";
import { timedEvents } from "../connector-watch";
import { onNewFiles } from "../folder-watch";
import { notifications } from "../notifications";
import { autonomy } from "./autonomy";
import { backgroundTasks } from "./background-tasks";
import { governance } from "./governance";
import {
  WorkflowTriggerWatch,
  fromSense,
  runRoute,
  type TriggerBridge,
  type TriggerHost,
} from "./workflow-triggers";

/** The minute job outlives a window that attaches again, so it always asks the newest watch. */
let current: WorkflowTriggerWatch | null = null;

/** Starts the watch. The answer stops it. */
export async function attachWorkflowTriggers(bridge: TriggerBridge): Promise<() => void> {
  const engine = await import("../brain/workflow-engine");
  const notice: TriggerHost["notice"] = (row) =>
    void notifications.push({ ...row, source: "Workflows" });
  const triggers = new WorkflowTriggerWatch({
    list: listWorkflowPacks,
    run: (id, options) => runWorkflowPack(id, options),
    submit: (action) => governance.submit(action),
    has: (id) => Boolean(governance.get(id)),
    gate: () => {
      const now = autonomy.getSnapshot();
      return { halted: now.halted, level: now.approvalLevel };
    },
    now: () => Date.now(),
    notice,
    battery: batteryReading,
    online: () => (typeof navigator === "undefined" ? true : navigator.onLine !== false),
    events: () => timedEvents(),
    resumeDue: (now) => engine.resumeDueRuns(now),
  });
  current = triggers;
  const quietly = (work: Promise<unknown>) => void work.catch(() => undefined);
  backgroundTasks.register({
    id: "workflows",
    label: "Workflows",
    everyMinutes: 1,
    always: true,
    run: async () => {
      if (!current) return "not watching";
      await current.tick();
      return "looked for due workflows";
    },
  });
  const stops = [
    bridge.onSenseEvent?.((raw) => {
      const event = fromSense(raw);
      if (event) quietly(triggers.event(event));
    }),
    engine.onWorkflowFinished((record) => quietly(triggers.finished(record))),
    onNewFiles((files) => {
      for (const { folder, name } of files)
        quietly(
          triggers.event({
            kind: "file",
            at: Date.now(),
            data: { file: `${folder}/${name}`, name, folder },
          }),
        );
    }),
  ];
  const left = await bridge.workflowRuns?.("", 50, true).catch(() => null);
  const cut = await engine.restoreWorkflowRuns((left?.runs ?? []) as WorkflowRunRecord[]);
  for (const record of cut)
    notice({
      id: `workflow-run:${record.id}`,
      title: `${record.name} was cut off`,
      detail: record.error ?? record.summary,
      level: "warn",
      route: runRoute(record.runId),
    });
  quietly(triggers.event({ kind: "app-start", at: Date.now(), data: {} }));
  return () => {
    for (const stop of stops) stop?.();
    if (current === triggers) current = null;
  };
}
