import { createFileRoute } from "@tanstack/react-router";
import { LogsPage } from "@/components/friday/log-view/LogsPage";
import { LOGS_ADDRESS } from "@/lib/friday/logs-sections";

export const Route = createFileRoute("/logs")({
  head: () => ({
    meta: [
      { title: "Logs — FRIDAY" },
      {
        name: "description",
        content:
          "Live kernel, main-process, IPC and disk logs for debugging what FRIDAY did and why.",
      },
      { property: "og:title", content: "Logs — FRIDAY" },
      { property: "og:description", content: "Live local kernel and disk logs." },
    ],
  }),
  validateSearch: LOGS_ADDRESS.parse,
  component: LogsPage,
});
