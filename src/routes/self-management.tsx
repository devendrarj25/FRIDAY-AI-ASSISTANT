/** Self-Management. The page is components/friday/self/SelfPage.tsx; the work is done in lib/friday/self/. */
import { createFileRoute } from "@tanstack/react-router";
import { SelfPage } from "@/components/friday/self/SelfPage";
import { SELF_ADDRESS } from "@/lib/friday/self-management-sections";

export const Route = createFileRoute("/self-management")({
  head: () => ({
    meta: [
      { title: "Self-Management — FRIDAY Console" },
      {
        name: "description",
        content:
          "FRIDAY's self-diagnosis, self-repair, self-upgrade and self-growth center with a live task ledger and approval gates on every risky change.",
      },
      { property: "og:title", content: "Self-Management — FRIDAY Console" },
      {
        property: "og:description",
        content:
          "Watch FRIDAY diagnose, repair, upgrade and improve itself — every action tracked, reversible and approved.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  validateSearch: SELF_ADDRESS.parse,
  component: SelfPage,
});
