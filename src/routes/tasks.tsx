/** Tasks. The page and its parts live in src/components/friday/tasks/. */
import { createFileRoute } from "@tanstack/react-router";
import { TasksPage } from "@/components/friday/tasks/TasksPage";
import { TASKS_ADDRESS } from "@/lib/friday/tasks-sections";

export const Route = createFileRoute("/tasks")({
  head: () => ({
    meta: [
      { title: "Tasks — FRIDAY" },
      {
        name: "description",
        content:
          "Your to-dos with dates and repeats, FRIDAY's queue, everything that waits for your yes, one timeline of all that ran, and day and week reviews.",
      },
      { property: "og:title", content: "Tasks — FRIDAY" },
      {
        property: "og:description",
        content: "To-dos, the live queue, approvals, activity and reviews in one place.",
      },
    ],
  }),
  validateSearch: TASKS_ADDRESS.parse,
  component: TasksPage,
});
