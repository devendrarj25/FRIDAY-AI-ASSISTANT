/**
 * The sections of the Tasks page and its address: `/tasks?section=&status=&item=`. `status` is the filter of the to-do
 * list, `item` the open to-do or background job.
 */
import { sectionLink } from "./section-link";

/** The filters of the to-do list, in the order they are shown. */
export const TODO_FILTERS = [
  "open",
  "today",
  "overdue",
  "week",
  "undated",
  "waiting",
  "done",
  "all",
] as const;
export type TodoFilter = (typeof TODO_FILTERS)[number];

export const TASKS_ADDRESS = sectionLink({
  path: "/tasks",
  sections: [
    { key: "today", label: "Today" },
    { key: "todo", label: "To-do" },
    { key: "queue", label: "Queue" },
    { key: "waiting", label: "Waiting for your yes" },
    { key: "activity", label: "All activity" },
    { key: "reports", label: "Meetings & reports" },
  ],
  statuses: TODO_FILTERS,
});
export type TasksSection = (typeof TASKS_ADDRESS.sections)[number]["key"];
