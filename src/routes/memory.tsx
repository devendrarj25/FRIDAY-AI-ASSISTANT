/** Memory. The page is components/friday/memory/MemoryPage.tsx; the records live in lib/friday/self/memory-engine.ts. */
import { createFileRoute } from "@tanstack/react-router";
import { MemoryPage } from "@/components/friday/memory/MemoryPage";
import { MEMORY_ADDRESS } from "@/lib/friday/memory-sections";

export const Route = createFileRoute("/memory")({
  head: () => ({
    meta: [
      { title: "Memory — FRIDAY Console" },
      {
        name: "description",
        content:
          "Everything FRIDAY remembers in one list, with teaching, the search index, privacy, backup and files.",
      },
      { property: "og:title", content: "Memory — FRIDAY Console" },
      {
        property: "og:description",
        content: "Search, teach, index and transfer what FRIDAY remembers.",
      },
    ],
  }),
  validateSearch: MEMORY_ADDRESS.parse,
  component: MemoryPage,
});
