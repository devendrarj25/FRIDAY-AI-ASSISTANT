/** Models. The page is components/friday/models/ModelsPage.tsx; its tabs and address are lib/friday/model-sections.ts. */
import { createFileRoute } from "@tanstack/react-router";
import { ModelsPage } from "@/components/friday/models/ModelsPage";
import { parseModelsSearch, type ModelsLink } from "@/lib/friday/model-sections";

export const Route = createFileRoute("/models")({
  head: () => ({
    meta: [
      { title: "Models Manager — FRIDAY" },
      {
        name: "description",
        content:
          "Detect, download, import, connect, benchmark and route every local and cloud AI model FRIDAY uses — Ollama, LM Studio, llama.cpp, vLLM, OpenAI, Claude, Gemini and more.",
      },
      { property: "og:title", content: "Models Manager — FRIDAY" },
      {
        property: "og:description",
        content:
          "One orchestration layer for local engines and cloud providers, with live telemetry and task routing.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  // Every key is always returned (undefined when invalid): the router merges this over the raw
  // search, so a key left out would let ?section=bogus through to the page.
  validateSearch: (search: Record<string, unknown>): ModelsLink & { tab?: undefined } => {
    const link = parseModelsSearch(search);
    return {
      section: link.section,
      view: link.view,
      open: link.open,
      kind: link.kind,
      tab: undefined,
    };
  },
  component: ModelsPage,
});
