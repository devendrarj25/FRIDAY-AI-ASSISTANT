import { createFileRoute } from "@tanstack/react-router";
import { AppShell } from "@/components/friday/AppShell";
import { ErrorState } from "@/components/friday/PageStates";
import { ActivityPopover } from "@/components/friday/models/ActivityPopover";
import { ModelsHeaderActions } from "@/components/friday/models/blocks/ModelsHeaderActions";
import { ChatSection } from "@/components/friday/models/ChatSection";
import { CloudSection } from "@/components/friday/models/CloudSection";
import { LimitsSection } from "@/components/friday/models/LimitsSection";
import { LocalSection } from "@/components/friday/models/LocalSection";
import { ModelsAttention } from "@/components/friday/models/ModelsAttention";
import { ModelsPreviewBanner } from "@/components/friday/models/ModelsPreviewBanner";
import { ModelsStrip } from "@/components/friday/models/ModelsStrip";
import { ModelsTabs } from "@/components/friday/models/ModelsTabs";
import { VoiceSection } from "@/components/friday/models/VoiceSection";
import { useLimitsWarning } from "@/components/friday/models/limits/use-budget";
import { ModelsPageProvider, useModelsPage } from "@/components/friday/models/use-models-page";
import { modelRegistry } from "@/lib/friday/model-registry";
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
  // Both keys are always returned (undefined when invalid): the router merges this over the raw
  // search, so a key left out would let ?section=bogus through to the page.
  validateSearch: (search: Record<string, unknown>): ModelsLink & { tab?: undefined } => {
    const link = parseModelsSearch(search);
    return { section: link.section, open: link.open, tab: undefined };
  },
  component: ModelsPage,
});

function ModelsPage() {
  const link = Route.useSearch();
  return (
    <ModelsPageProvider link={link}>
      <ModelsPageView />
    </ModelsPageProvider>
  );
}

/** The page shell: header, banner, strip, one tab row and the open tab. Each tab owns its own blocks. */
function ModelsPageView() {
  const { registry, section, setSection, counts } = useModelsPage();
  const limitsWarning = useLimitsWarning();
  return (
    <AppShell
      title="Models Manager"
      subtitle="Universal orchestration for local engines and cloud providers"
      live={{ at: registry.at || null, everyMs: 120_000 }}
      actions={<ModelsHeaderActions />}
    >
      <div className="model-chip space-y-4">
        <ModelsPreviewBanner />
        {registry.error ? (
          <ErrorState
            title="The model list could not refresh"
            error={registry.error}
            onRetry={() => modelRegistry.refresh(true)}
          />
        ) : null}
        <ModelsStrip />
        <ModelsAttention />
        <ActivityPopover />
        <ModelsTabs
          value={section}
          onChange={setSection}
          badges={{
            local: { count: counts.installed },
            cloud: { count: counts.cloud },
            limits: limitsWarning ? { warning: limitsWarning } : {},
          }}
        />
        <div role="tabpanel" id="models-panel" aria-labelledby={`models-tab-${section}`}>
          {section === "chat" ? <ChatSection /> : null}
          {section === "voice" ? <VoiceSection /> : null}
          {section === "local" ? <LocalSection /> : null}
          {section === "cloud" ? <CloudSection /> : null}
          {section === "limits" ? <LimitsSection /> : null}
        </div>
      </div>
    </AppShell>
  );
}
