/**
 * FRIDAY · the to-do list as the page and the chat read it
 *
 * Which tasks a filter means, how they are searched, grouped and ordered, and what a day or a week came to. The rows are
 * the desk's own (personal-desk.ts); nothing is kept here. Pure: `now` is always passed in.
 */
import { meaningWords } from "./brain/tool-phrases";
import type { DeskTask, TaskPriority } from "./personal-desk";
import type { TodoFilter } from "./tasks-sections";

const RANK: Record<TaskPriority, number> = { high: 0, normal: 1, low: 2 };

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

export type TodoQuery = {
  filter: TodoFilter;
  text?: string;
  list?: string;
  project?: string;
  priority?: TaskPriority | "";
};

const saidIn = (task: DeskTask) =>
  [
    task.title,
    task.note,
    task.list,
    task.project,
    task.waitingOn,
    ...task.steps.map((step) => step.title),
  ].join("\n");

/** Every word of the search is in the task as typed, or by its meaning ("bijli" finds "electricity"). */
export function matchesText(task: DeskTask, text: string): boolean {
  const typed = text.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!typed.length) return true;
  const hay = saidIn(task).toLowerCase();
  if (typed.every((word) => hay.includes(word))) return true;
  const meant = meaningWords(text);
  const has = new Set(meaningWords(hay));
  return meant.length > 0 && meant.every((word) => has.has(word));
}

export const filterTasks = (
  tasks: readonly DeskTask[],
  query: TodoQuery,
  now: number,
): DeskTask[] =>
  tasks.filter(
    (task) =>
      passesFilter(task, query.filter, now) &&
      (!query.list || task.list === query.list) &&
      (!query.project || task.project === query.project) &&
      (!query.priority || task.priority === query.priority) &&
      matchesText(task, query.text ?? ""),
  );

export const TODO_SORTS = [
  { key: "due", label: "Due first" },
  { key: "priority", label: "Priority" },
  { key: "mine", label: "My order" },
  { key: "newest", label: "Newest" },
  { key: "title", label: "Name" },
] as const;
export type TodoSort = (typeof TODO_SORTS)[number]["key"];

const byDue = (a: DeskTask, b: DeskTask) =>
  (a.dueAt ?? Infinity) === (b.dueAt ?? Infinity)
    ? 0
    : (a.dueAt ?? Infinity) - (b.dueAt ?? Infinity);

/** Open ones first in the chosen order; finished ones after them, the last finished on top. */
export function sortTasks(tasks: readonly DeskTask[], sort: TodoSort): DeskTask[] {
  const order: Record<TodoSort, (a: DeskTask, b: DeskTask) => number> = {
    due: (a, b) => byDue(a, b) || RANK[a.priority] - RANK[b.priority],
    priority: (a, b) => RANK[a.priority] - RANK[b.priority] || byDue(a, b),
    mine: () => 0,
    newest: (a, b) => b.createdAt - a.createdAt,
    title: (a, b) => a.title.localeCompare(b.title),
  };
  return [...tasks].sort(
    (a, b) =>
      Number(a.done) - Number(b.done) ||
      (a.done ? (b.doneAt ?? 0) - (a.doneAt ?? 0) : order[sort](a, b)),
  );
}

export const TODO_GROUPS = [
  { key: "date", label: "Date" },
  { key: "list", label: "List" },
  { key: "project", label: "Project" },
  { key: "priority", label: "Priority" },
  { key: "none", label: "No groups" },
] as const;
export type TodoGroupBy = (typeof TODO_GROUPS)[number]["key"];
export type TodoGroup = { key: string; label: string; tasks: DeskTask[] };

function dateGroup(task: DeskTask, now: number): [rank: number, label: string] {
  if (task.done) return [7, "Finished"];
  if (isOverdue(task, now)) return [0, "Overdue"];
  if (isForToday(task, now)) return [1, "Today"];
  const at = task.dueAt ?? (task.day ? new Date(`${task.day}T00:00:00`).getTime() : null);
  if (at === null) return [6, "No date"];
  if (at < dayStart(now, 2)) return [2, "Tomorrow"];
  if (at < dayStart(now, 7)) return [3, "In the next 7 days"];
  return [4, "Later"];
}

/** The tasks under headings, each keeping the order it came in. */
export function groupTasks(tasks: readonly DeskTask[], by: TodoGroupBy, now: number): TodoGroup[] {
  if (by === "none") return tasks.length ? [{ key: "all", label: "", tasks: [...tasks] }] : [];
  const groups = new Map<string, TodoGroup & { rank: number | string }>();
  for (const task of tasks) {
    const [rank, label]: [number | string, string] =
      by === "date"
        ? dateGroup(task, now)
        : task.done
          ? ["\uffff\uffff", "Finished"]
          : by === "list"
            ? [task.list || "\uffff", task.list || "No list"]
            : by === "project"
              ? [task.project || "\uffff", task.project || "No project"]
              : [
                  RANK[task.priority],
                  { high: "High", normal: "Normal", low: "Low" }[task.priority],
                ];
    const group = groups.get(label) ?? { key: label, label, rank, tasks: [] };
    group.tasks.push(task);
    groups.set(label, group);
  }
  return [...groups.values()]
    .sort((a, b) =>
      typeof a.rank === "number" && typeof b.rank === "number"
        ? a.rank - b.rank
        : String(a.rank).localeCompare(String(b.rank)),
    )
    .map(({ rank: _rank, ...group }) => group);
}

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

/** The names in use, for the selects and the suggestions. */
export const namesIn = (tasks: readonly DeskTask[], field: "list" | "project" | "waitingOn") =>
  [...new Set(tasks.map((task) => task[field]).filter(Boolean))].sort((a, b) => a.localeCompare(b));

const clock = (at: number) =>
  new Date(at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

/** When a task is due, as short as it can be said: "14:30", "tomorrow 09:00", "Fri 1 Jan 09:00". */
export function whenText(at: number, now: number): string {
  if (at >= dayStart(now) && at < dayStart(now, 1)) return `today ${clock(at)}`;
  if (at >= dayStart(now, 1) && at < dayStart(now, 2)) return `tomorrow ${clock(at)}`;
  if (at >= dayStart(now, -1) && at < dayStart(now)) return `yesterday ${clock(at)}`;
  const far = new Date(at).getFullYear() !== new Date(now).getFullYear();
  const day = new Date(at).toLocaleDateString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    ...(far ? { year: "numeric" } : {}),
  });
  return `${day.replace(",", "")} ${clock(at)}`;
}

export type ReviewRange = "day" | "yesterday" | "week" | "lastWeek";
export const REVIEW_RANGES: { key: ReviewRange; label: string }[] = [
  { key: "day", label: "Today" },
  { key: "yesterday", label: "Yesterday" },
  { key: "week", label: "This week" },
  { key: "lastWeek", label: "Last week" },
];

export type TaskReview = {
  from: number;
  to: number;
  done: DeskTask[];
  /** Of those, finished after their due time. */
  late: number;
  added: number;
  slipped: DeskTask[];
  coming: DeskTask[];
  /** One entry per day of the range that has begun. */
  days: { start: number; done: number }[];
};

/** What a day or a week came to: finished, slipped, added, and what comes in the seven days after now. Weeks begin on Monday. */
export function reviewOf(tasks: readonly DeskTask[], range: ReviewRange, now: number): TaskReview {
  const monday = dayStart(now, -((new Date(now).getDay() + 6) % 7));
  const [from, to] = {
    day: [dayStart(now), dayStart(now, 1)],
    yesterday: [dayStart(now, -1), dayStart(now)],
    week: [monday, dayStart(monday, 7)],
    lastWeek: [dayStart(monday, -7), monday],
  }[range] as [number, number];
  const inside = (at: number | null) => at !== null && at >= from && at < to;
  const done = tasks
    .filter((task) => task.done && inside(task.doneAt))
    .sort((a, b) => (a.doneAt ?? 0) - (b.doneAt ?? 0));
  const cut = Math.min(to, now);
  const days: TaskReview["days"] = [];
  for (let start = from; start < cut; start = dayStart(start, 1))
    days.push({
      start,
      done: done.filter((task) => task.doneAt! >= start && task.doneAt! < dayStart(start, 1))
        .length,
    });
  return {
    from,
    to,
    done,
    late: done.filter((task) => task.dueAt !== null && task.doneAt! > task.dueAt).length,
    added: tasks.filter((task) => inside(task.createdAt)).length,
    slipped: tasks.filter((task) => !task.done && task.dueAt !== null && task.dueAt < cut),
    coming: tasks
      .filter((task) => !task.done && task.dueAt !== null && task.dueAt >= now)
      .filter((task) => task.dueAt! < dayStart(now, 8))
      .sort(byDue),
    days,
  };
}

/** The review as text to copy or keep. */
export function reviewText(review: TaskReview, label: string, now: number): string {
  const part = (
    title: string,
    rows: readonly DeskTask[],
    when: (task: DeskTask) => number | null,
  ) =>
    rows.length
      ? [
          `${title} (${rows.length}):`,
          ...rows.map((task) => {
            const at = when(task);
            return `- ${task.title}${at === null ? "" : ` (${whenText(at, now)})`}`;
          }),
        ]
      : [`${title}: nothing.`];
  return [
    label,
    ...part("Finished", review.done, (task) => task.doneAt),
    ...(review.late ? [`${review.late} of them after the due time.`] : []),
    ...part("Overdue", review.slipped, (task) => task.dueAt),
    ...part("Coming in 7 days", review.coming, (task) => task.dueAt),
    `Added in this time: ${review.added}.`,
  ].join("\n");
}
