/** Workflows. The page is the shared capability page with the parts only workflows have (components/friday/workflows/). */
import { createFileRoute } from "@tanstack/react-router";
import { CapabilityPage } from "@/components/friday/capability/CapabilityPage";
import { workflowsConfig } from "@/components/friday/workflows/workflows-config";
import { parseWorkflowsSearch } from "@/lib/friday/workflows-sections";

export const Route = createFileRoute("/workflows")({
  head: () => ({
    meta: [
      { title: "Workflows — FRIDAY Console" },
      {
        name: "description",
        content:
          "Installed workflows with their steps, their runs, what starts them, and a builder for your own.",
      },
      { property: "og:title", content: "Workflows — FRIDAY Console" },
      {
        property: "og:description",
        content: "Run, schedule, build and follow workflows, with every step on record.",
      },
    ],
  }),
  validateSearch: parseWorkflowsSearch,
  component: () => <CapabilityPage config={workflowsConfig} />,
});
