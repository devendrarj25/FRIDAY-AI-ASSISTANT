import { createFileRoute } from "@tanstack/react-router";
import { AutomationsPage } from "@/components/friday/automations/AutomationsPage";
import { AUTOMATIONS_ADDRESS } from "@/lib/friday/automations-sections";

export const Route = createFileRoute("/automations")({
  head: () => ({
    meta: [
      { title: "Automations — FRIDAY" },
      {
        name: "description",
        content:
          "Everything FRIDAY starts by herself: workflows, agents, plugins, reminders and her own upkeep, with the next start, the last result and one switch.",
      },
      { property: "og:title", content: "Automations — FRIDAY" },
      {
        property: "og:description",
        content: "What starts by itself, when it comes next, and how to stop it.",
      },
    ],
  }),
  validateSearch: AUTOMATIONS_ADDRESS.parse,
  component: AutomationsPage,
});
