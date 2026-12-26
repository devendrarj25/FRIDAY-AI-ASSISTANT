/**
 * FRIDAY · which to-dos a filter means, and how many there are
 *
 * Apart from task-view.ts because every turn carries these numbers, while searching and grouping belong to the page.
 * Pure: `now` is always passed in.
 */
import type { DeskTask } from "./personal-desk";
import type { TodoFilter } from "./tasks-sections";

/** Local midnight of the day `days` after the day of `at`. */
export function dayStart(at: number, days = 0): number {
  const day = new Date(at);
  return new Date(day.getFullYear(), day.getMonth(), day.getDate() + days).getTime();
}

/** The day of a moment as the desk stores it: YYYY-MM-DD. */
export function dayKey(at: number): string {
  const day = new Date(at);
  return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
}

export const isOverdue = (task: DeskTask, now: number): boolean =>
  !task.done && task.dueAt !== null && task.dueAt < now;

/** It asks for the owner today: due by tonight, or he planned it for today or an earlier day. */
export const isForToday = (task: DeskTask, now: number): boolean =>
  !task.done &&
  ((task.dueAt !== null && task.dueAt < dayStart(now, 1)) ||
    (task.day !== null && task.day <= dayKey(now)));

const PASSES: Record<TodoFilter, (task: DeskTask, now: number) => boolean> = {
  open: (task) => !task.done,
  today: isForToday,
  overdue: isOverdue,
  week: (task, now) => !task.done && task.dueAt !== null && task.dueAt < dayStart(now, 7),
  undated: (task) => !task.done && task.dueAt === null && task.day === null,
  waiting: (task) => !task.done && task.waitingOn !== "",
  done: (task) => task.done,
  all: () => true,
};

export const passesFilter = (task: DeskTask, filter: TodoFilter, now: number): boolean =>
  PASSES[filter](task, now);

export type TodoCounts = Record<TodoFilter, number> & { doneToday: number };

export function countTasks(tasks: readonly DeskTask[], now: number): TodoCounts {
  const count = (filter: TodoFilter) => tasks.filter((task) => PASSES[filter](task, now)).length;
  const today = dayStart(now);
  return {
    open: count("open"),
    today: count("today"),
    overdue: count("overdue"),
    week: count("week"),
    undated: count("undated"),
    waiting: count("waiting"),
    done: count("done"),
    all: tasks.length,
    doneToday: tasks.filter((task) => task.done && (task.doneAt ?? 0) >= today).length,
  };
}
