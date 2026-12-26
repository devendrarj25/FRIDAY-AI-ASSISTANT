/**
 * What the owner decided about things that start by themselves, for the combined backup file: which of FRIDAY's own jobs
 * are off or paused, which triggers of a workflow he switched, and the times he gave his agents. His own workflows, his
 * reminders and his work setups are saved by the stores that hold them.
 */
import { agentMemory } from "./self/agent-memory";
import { backgroundTasks } from "./self/background-tasks";
import { describeSchedule } from "./self/workflow-schedule";
import { restoreTriggerSwitches, triggerSwitches } from "./workflow-trigger-switches";

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

export function savedAutomations(): Record<string, unknown> {
  const { jobs, running, started } = backgroundTasks.getSnapshot();
  return {
    off: jobs.filter((job) => !job.enabled).map((job) => job.id),
    paused: started && !running,
    triggers: triggerSwitches(),
    agents: agentMemory.choices(),
  };
}

/** Puts them back, a strange value is left out. Answers how many arrived. */
export function restoreAutomations(value: unknown): number {
  const saved = record(value);
  let count = 0;
  const known = new Set(backgroundTasks.getSnapshot().jobs.map((job) => job.id));
  for (const id of Array.isArray(saved["off"]) ? saved["off"] : [])
    if (typeof id === "string" && known.has(id)) {
      backgroundTasks.setEnabled(id, false);
      count += 1;
    }
  if (saved["paused"] === true) {
    backgroundTasks.stop();
    count += 1;
  }
  count += restoreTriggerSwitches(saved["triggers"]);
  for (const [id, raw] of Object.entries(record(saved["agents"]))) {
    const choice = record(raw);
    const { folder, schedule } = choice;
    if (!/^agents\/[a-z0-9._/-]{1,160}$/i.test(id) || id.includes("..")) continue;
    const patch = {
      ...(typeof folder === "string" ? { folder: folder.slice(0, 1000) } : {}),
      ...(typeof schedule === "string" && describeSchedule(schedule).ok ? { schedule } : {}),
      ...(choice["held"] === true ? { held: true } : {}),
    };
    if (!Object.keys(patch).length) continue;
    agentMemory.choose(id, patch);
    count += 1;
  }
  return count;
}
