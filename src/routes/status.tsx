/** FRIDAY Status. The page is components/friday/status/StatusPage.tsx; the parts come from lib/friday/system-map.ts. */
import { createFileRoute } from "@tanstack/react-router";
import { StatusPage } from "@/components/friday/status/StatusPage";
import { STATUS_ADDRESS } from "@/lib/friday/status-sections";

export const Route = createFileRoute("/status")({
  head: () => ({
    meta: [
      { title: "Status — FRIDAY Console" },
      {
        name: "description",
        content:
          "Live FRIDAY status board: brain core, agents, plugins, models and workflow health with a real-time activity feed.",
      },
      { property: "og:title", content: "Status — FRIDAY Console" },
      { property: "og:description", content: "Real-time health of every FRIDAY subsystem." },
    ],
  }),
  validateSearch: STATUS_ADDRESS.parse,
  component: StatusPage,
});
