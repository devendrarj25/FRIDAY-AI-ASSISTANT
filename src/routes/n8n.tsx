/** n8n. The page is components/friday/n8n/N8nPage.tsx; the connection is the n8n connector (src/lib/friday/n8n.ts). */
import { createFileRoute } from "@tanstack/react-router";
import { N8nPage } from "@/components/friday/n8n/N8nPage";
import { N8N_ADDRESS } from "@/lib/friday/n8n-sections";

export const Route = createFileRoute("/n8n")({
  head: () => ({
    meta: [
      { title: "n8n Automation — FRIDAY Console" },
      {
        name: "description",
        content:
          "Your local or self-hosted n8n: its workflows and runs, templates to add, and exports turned into FRIDAY workflows.",
      },
      { property: "og:title", content: "n8n Automation — FRIDAY Console" },
      {
        property: "og:description",
        content: "n8n connection, workflows, runs, templates and import.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  validateSearch: N8N_ADDRESS.parse,
  component: N8nPage,
});
