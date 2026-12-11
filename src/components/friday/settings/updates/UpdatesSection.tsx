/**
 * Settings > Updates. Six tabs, one controller: Overview, Check, Download and install, Update the folder,
 * Repository and token, History and safety. What is true right now (lock, offline, errors, progress) sits above
 * the tabs so it never jumps and is never hidden by the tab chosen.
 */
import { useState } from "react";
import { FilterTabs } from "@/components/friday/ui";
import { CheckTab } from "./CheckTab";
import { HistoryTab } from "./HistoryTab";
import { InstallTab } from "./InstallTab";
import { OverviewTab } from "./OverviewTab";
import { RepositoryTab } from "./RepositoryTab";
import { RootTab } from "./RootTab";
import { UpdateAlerts } from "./UpdateAlerts";
import { UpdatesProvider, type UpdatesTab } from "./UpdatesContext";
import { useUpdatesController } from "./useUpdatesController";

// The tab chosen is kept while the owner moves between Settings pages in this session.
let rememberedTab: UpdatesTab = "overview";

export function UpdatesSection({ initialTab }: { initialTab?: UpdatesTab }) {
  const controller = useUpdatesController();
  const [tab, setTab] = useState<UpdatesTab>(initialTab ?? rememberedTab);
  const goTab = (next: UpdatesTab) => {
    rememberedTab = next;
    setTab(next);
  };
  const running = controller.stored.applying || controller.root.running;
  const tabs: { key: UpdatesTab; label: string }[] = [
    { key: "overview", label: "Overview" },
    { key: "check", label: "Check" },
    { key: "install", label: controller.stored.applying ? "Download and install · running" : "Download and install" },
    { key: "root", label: controller.root.running ? "Update the folder · running" : "Update the folder" },
    { key: "repository", label: "Repository and token" },
    { key: "history", label: "History and safety" },
  ];
  return (
    <UpdatesProvider value={{ ...controller, goTab }}>
      <div className="space-y-4" data-updates-running={running ? "true" : "false"}>
        <FilterTabs tabs={tabs} value={tab} onChange={(key) => goTab(key as UpdatesTab)} wrap />
        <UpdateAlerts />
        <div role="tabpanel" className="space-y-4">
          {tab === "overview" ? <OverviewTab /> : null}
          {tab === "check" ? <CheckTab /> : null}
          {tab === "install" ? <InstallTab /> : null}
          {tab === "root" ? <RootTab /> : null}
          {tab === "repository" ? <RepositoryTab /> : null}
          {tab === "history" ? <HistoryTab /> : null}
        </div>
      </div>
    </UpdatesProvider>
  );
}
