/** Friday Hub. The page is components/friday/hub/HubPage.tsx; packages come in through lib/friday/hub-engine.ts. */
import { createFileRoute } from "@tanstack/react-router";
import { HubPage } from "@/components/friday/hub/HubPage";
import { HUB_ADDRESS } from "@/lib/friday/hub-sections";

export const Route = createFileRoute("/hub")({
  validateSearch: HUB_ADDRESS.parse,
  head: () => ({
    meta: [
      { title: "Friday Hub — FRIDAY" },
      {
        name: "description",
        content:
          "Clone from GitHub or import a ZIP, folder or file: FRIDAY inspects it, shows the exact install plan, health-tests it and registers it as a real capability.",
      },
      { property: "og:title", content: "Friday Hub — FRIDAY" },
      {
        property: "og:description",
        content: "Approval-gated capability installs wired straight into the Core Brain.",
      },
    ],
  }),
  component: HubPage,
});
