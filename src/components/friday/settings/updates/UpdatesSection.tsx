/**
 * Settings > Updates. Six tabs, one controller: Overview, Check, Download and install, Update the folder,
 * Repository and token, History and safety. What is true right now (lock, offline, errors, progress) sits above
 * the tabs so it never jumps and is never hidden by the tab chosen.
 */
import { SectionPageTabs, SectionPanel } from "@/components/friday/SectionPageTabs";
import { SETTINGS_TABS } from "@/lib/friday/settings-sections";
import { CheckTab } from "./CheckTab";
import { HistoryTab } from "./HistoryTab";
import { InstallTab } from "./InstallTab";
import { OverviewTab } from "./OverviewTab";
import { RepositoryTab } from "./RepositoryTab";
import { RootTab } from "./RootTab";
import { UpdateAlerts } from "./UpdateAlerts";
import { UpdatesProvider, type UpdatesTab } from "./UpdatesContext";
import { useUpdatesController } from "./useUpdatesController";

// The tab chosen is kept while the owner moves between Settings pages in this session; an address names its own.
let rememberedTab: UpdatesTab = "overview";

const ADDRESS = {
  path: "/settings" as const,
  sections: SETTINGS_TABS.updates,
  isSection: (value: unknown): value is UpdatesTab =>
    SETTINGS_TABS.updates.some((tab) => tab.key === value),
};

export function UpdatesSection({
  tab: named,
  onTab,
}: {
  tab?: UpdatesTab;
  onTab: (tab: UpdatesTab) => void;
}) {
  const controller = useUpdatesController();
  const tab = named ?? rememberedTab;
  const goTab = (next: UpdatesTab) => {
    rememberedTab = next;
    onTab(next);
  };
  const running = controller.stored.applying || controller.root.running;
  return (
    <UpdatesProvider value={{ ...controller, goTab }}>
      <div className="space-y-4" data-updates-running={running ? "true" : "false"}>
        <SectionPageTabs
          address={ADDRESS}
          label="Updates tabs"
          value={tab}
          onChange={goTab}
          badges={{
            ...(controller.stored.applying ? { install: { warning: "An update is running" } } : {}),
            ...(controller.root.running
              ? { root: { warning: "The folder is being updated" } }
              : {}),
          }}
        />
        <UpdateAlerts />
        <SectionPanel address={ADDRESS} value={tab}>
          {tab === "overview" ? <OverviewTab /> : null}
          {tab === "check" ? <CheckTab /> : null}
          {tab === "install" ? <InstallTab /> : null}
          {tab === "root" ? <RootTab /> : null}
          {tab === "repository" ? <RepositoryTab /> : null}
          {tab === "history" ? <HistoryTab /> : null}
        </SectionPanel>
      </div>
    </UpdatesProvider>
  );
}
