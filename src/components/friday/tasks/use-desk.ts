/** The to-do list as the page draws it, and what the owner does with it. One store: personal-desk.ts. */
import { useEffect, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { onVisibleSecond } from "@/lib/friday/frame-clock";
import { personalDesk, type DeskState, type DeskTask } from "@/lib/friday/personal-desk";
import { whenText } from "@/lib/friday/task-view";

const EMPTY: DeskState = { tasks: [] };

export function useDesk(): DeskTask[] {
  return useSyncExternalStore(
    personalDesk.subscribe,
    () => personalDesk.getSnapshot(),
    () => EMPTY,
  ).tasks;
}

/** The time, moving on the app's one shared clock and at most every 30 seconds. */
export function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => onVisibleSecond((at) => setNow((prev) => (at - prev >= 30_000 ? at : prev))), []);
  return now;
}

/** Puts these tasks back as they were; what was added or changed since stays. */
const undoTo = (tasks: readonly DeskTask[]) => ({
  label: "Undo",
  onClick: () => personalDesk.put(tasks),
});
const all = () => personalDesk.getSnapshot().tasks;

/** Ticks or opens a task again; a repeating one says when it comes back. */
export function finishTask(task: DeskTask, done = !task.done): void {
  const settled = personalDesk.settle(task.id, done);
  if (!settled || !done) return;
  const next = settled.nextId ? all().find((row) => row.id === settled.nextId) : undefined;
  toast.success(`Finished: ${task.title}`, {
    ...(next?.dueAt ? { description: `Comes back ${whenText(next.dueAt, Date.now())}.` } : {}),
    action: { label: "Undo", onClick: () => void personalDesk.settle(task.id, false) },
  });
}

export function removeTasks(tasks: readonly DeskTask[]): void {
  if (!tasks.length) return;
  for (const task of tasks) personalDesk.remove(task.id);
  toast.success(
    tasks.length === 1 ? `Deleted: ${tasks[0]!.title}` : `Deleted ${tasks.length} to-dos`,
    {
      action: undoTo(tasks),
    },
  );
}

/** Gives the tasks a time, and says so with an Undo. */
export function moveTasks(tasks: readonly DeskTask[], dueAt: number | null): void {
  if (!tasks.length) return;
  for (const task of tasks) personalDesk.edit(task.id, { dueAt });
  const what = tasks.length === 1 ? tasks[0]!.title : `${tasks.length} to-dos`;
  toast.success(
    dueAt === null ? `${what}: no date now` : `${what}: ${whenText(dueAt, Date.now())}`,
    { action: undoTo(tasks) },
  );
}
