/** The Models page: what is in use now, what waits for the owner, one tab per area with its sub-tabs, and Ask FRIDAY. */
import { useNavigate, useSearch } from "@tanstack/react-router";
import { Cloud, HardDrive, MessageSquare, Scale, Volume2 } from "lucide-react";
import { AppShell } from "@/components/friday/AppShell";
import { AskFridayPanel } from "@/components/friday/AskFridayPanel";
import { ErrorState } from "@/components/friday/PageStates";
import { SectionPageTabs, SectionPanel } from "@/components/friday/SectionPageTabs";
import { modelRegistry } from "@/lib/friday/model-registry";
import {
  modelsFacts,
  MODELS_TABS,
  parseModelsSearch,
  type ModelsLink,
} from "@/lib/friday/model-sections";
import { ActivityPopover } from "./ActivityPopover";
import { ModelsHeaderActions } from "./blocks/ModelsHeaderActions";
import { ChatSection } from "./ChatSection";
import { CloudSection } from "./CloudSection";
import { useLimitsWarning } from "./limits/use-budget";
import { LimitsSection } from "./LimitsSection";
import { LocalSection } from "./LocalSection";
import { ModelsAttention } from "./ModelsAttention";
import { ModelsPreviewBanner } from "./ModelsPreviewBanner";
import { ModelsStrip } from "./ModelsStrip";
import { ModelsPageProvider, useModelsPage } from "./use-models-page";
import { VoiceSection } from "./VoiceSection";

const ICONS = {
  chat: MessageSquare,
  voice: Volume2,
  local: HardDrive,
  cloud: Cloud,
  limits: Scale,
};

export function ModelsPage() {
  const navigate = useNavigate();
  const raw = (useSearch({ strict: false, shouldThrow: false }) ?? {}) as Record<string, unknown>;
  const go = (to: ModelsLink) =>
    void navigate({
      to: "/models",
      search: { section: to.section, view: to.view, open: to.open, kind: to.kind } as never,
      resetScroll: false,
    });
  return (
    <ModelsPageProvider link={parseModelsSearch(raw)} onGo={go}>
      <ModelsPageView />
    </ModelsPageProvider>
  );
}

/** The page shell. Each tab owns its own blocks. */
function ModelsPageView() {
  const { registry, section, view, setSection, counts, summary } = useModelsPage();
  const limitsWarning = useLimitsWarning();
  return (
    <AppShell
      title="Models Manager"
      subtitle="Universal orchestration for local engines and cloud providers"
      live={{ at: registry.at || null, everyMs: 120_000 }}
      importStrip={false}
      actions={<ModelsHeaderActions />}
    >
      <div className="model-chip space-y-3">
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
        <SectionPageTabs
          address={MODELS_TABS}
          label="Models"
          value={section}
          onChange={setSection}
          icons={ICONS}
          badges={{
            local: { count: counts.installed },
            cloud: { count: counts.cloud },
            limits: limitsWarning ? { warning: limitsWarning } : {},
          }}
        />
        <SectionPanel address={MODELS_TABS} value={section}>
          {section === "chat" ? <ChatSection /> : null}
          {section === "voice" ? <VoiceSection /> : null}
          {section === "local" ? <LocalSection /> : null}
          {section === "cloud" ? <CloudSection /> : null}
          {section === "limits" ? <LimitsSection /> : null}
        </SectionPanel>
        <AskFridayPanel
          page="models"
          about="Ask which model answers and why, what fits this PC, or tell her to get, start, stop or use a model. It is the same chat as the main window."
          placeholder="Which model is best for coding on this PC?"
          extra={() => modelsFacts(summary, { section, view })}
        />
      </div>
    </AppShell>
  );
}
