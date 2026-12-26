/** Brain. The page is components/friday/brain/BrainPage.tsx; its rules live in lib/friday/brain/identity.ts. */
import { createFileRoute } from "@tanstack/react-router";
import { BrainPage } from "@/components/friday/brain/BrainPage";
import { BRAIN_ADDRESS } from "@/lib/friday/brain-sections";

export const Route = createFileRoute("/brain")({
  head: () => ({
    meta: [
      { title: "Brain — FRIDAY Orchestration Core" },
      {
        name: "description",
        content:
          "FRIDAY's brain: what she does now, the rules she follows, her personality, what she learned, her roles and schedule, and what she could do better.",
      },
      { property: "og:title", content: "Brain — FRIDAY Orchestration Core" },
      {
        property: "og:description",
        content:
          "The reasoning layer that turns a request into rules, roles, models, memory and validated answers.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  validateSearch: BRAIN_ADDRESS.parse,
  component: BrainPage,
});
