/** Friday Hub: packages from outside, and the repositories FRIDAY and the owner work on. */
import { useState } from "react";
import {
  FolderGit2,
  GitPullRequest,
  Loader2,
  PackageOpen,
  RefreshCw,
  Rocket,
  Undo2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { AppShell } from "@/components/friday/AppShell";
import { AskFridayPanel } from "@/components/friday/AskFridayPanel";
import { SectionPageTabs, SectionPanel } from "@/components/friday/SectionPageTabs";
import { EmptyState } from "@/components/friday/ui";
import { handleHubIntent } from "@/lib/friday/hub-chat";
import { HUB_ADDRESS } from "@/lib/friday/hub-sections";
import { useHub } from "@/lib/friday/use-hub";
import { usePageLink } from "@/lib/friday/use-page-section";
import { SettleStrip } from "../capability/SettleStrip";
import { SummaryTiles } from "../capability/SummaryTiles";
import { ReleaseControls } from "../settings/ReleaseControls";
import { CapabilitiesSection } from "./CapabilitiesSection";
import { DevControl } from "./DevControl";
import { HubRepoActions } from "./HubRepoActions";
import { matchesHub, type HubFilter } from "./hub-words";
import { RepoSwitch } from "./RepoSwitch";
import { RepositoriesSection } from "./RepositoriesSection";
import { ResourceDetails } from "./ResourceDetails";
import { RevertCenter } from "./RevertCenter";
import { repoName, useHubRepo } from "./use-hub-repo";
import { useResourceActions } from "./use-resource-actions";

const ICONS = {
  capabilities: PackageOpen,
  changes: GitPullRequest,
  releases: Rocket,
  revert: Undo2,
  repositories: FolderGit2,
};

export function HubPage() {
  const [link, go] = usePageLink(HUB_ADDRESS);
  const section = link.section ?? HUB_ADDRESS.defaultSection;
  const state = useHub();
  const repo = useHubRepo();
  const actions = useResourceActions();
  const [filter, setFilter] = useState<HubFilter>("all");
  const count = (key: HubFilter) =>
    state.resources.filter((row) => matchesHub(row, key, "")).length;
  const waiting = state.resources.filter((row) => row.status === "awaiting-approval");
  const broken = state.resources.filter((row) => matchesHub(row, "attention", ""));
  const open = state.resources.find((row) => row.id === link.item);
  const show = (next: HubFilter) => {
    setFilter(next);
    go({ section: "capabilities" });
  };
  const tile = (
    key: HubFilter,
    label: string,
    says: string,
    tone: "warning" | "accent" | "muted",
  ) => ({
    key,
    label,
    value: count(key),
    state: says,
    tone,
    on: section === "capabilities" && filter === key && key !== "all",
    does: "Show them",
    onPress: () => show(key),
  });
  return (
    <AppShell
      title="Friday Hub"
      subtitle="Bring in capabilities, approve and test them, and work on a repository up to its release"
      actions={
        repo.desktop ? (
          <div className="flex flex-wrap items-center gap-2">
            <RepoSwitch repo={repo} />
            <Button
              size="sm"
              variant="outline"
              disabled={repo.busy !== ""}
              onClick={() => repo.refresh()}
            >
              {repo.busy === "refresh" ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <RefreshCw className="size-3.5" />
              )}
              Refresh
            </Button>
          </div>
        ) : null
      }
    >
      <div className="space-y-3">
        <SummaryTiles
          label="The Hub at a glance"
          tiles={[
            tile(
              "waiting",
              "Waiting for you",
              waiting.length ? "read and approve" : "nothing waits",
              waiting.length ? "warning" : "muted",
            ),
            tile(
              "installed",
              "Installed",
              `${state.resources.filter((row) => row.status === "installed" && row.active).length} on`,
              "accent",
            ),
            tile(
              "attention",
              "Needs a look",
              broken.length ? "failed a test" : "all fine",
              broken.length ? "warning" : "muted",
            ),
            {
              key: "repo",
              label: "Repository",
              value: repo.list ? repo.list.length : null,
              state: repo.selected ? `in use: ${repoName(repo.selected)}` : "desktop app only",
              tone: "primary",
              does: "Open Repositories",
              onPress: () => go({ section: "repositories" }),
            },
          ]}
        />
        <SettleStrip
          items={[
            ...waiting.map((row) => ({
              id: `wait:${row.id}`,
              text: `${row.name} waits for your yes`,
              detail: `${row.planFiles} file(s) from ${row.origin}`,
              tone: "approval" as const,
              action: {
                label: "Read and decide",
                run: () => go({ section: "capabilities", item: row.id }),
              },
            })),
            ...broken.map((row) => ({
              id: `broken:${row.id}`,
              text: `${row.name}: ${row.healthMessage}`,
              tone: "destructive" as const,
              action: {
                label: "Open it",
                run: () => go({ section: "capabilities", item: row.id }),
              },
            })),
          ]}
        />
        <SectionPageTabs
          address={HUB_ADDRESS}
          label="Friday Hub sections"
          value={section}
          onChange={(next) => go({ section: next })}
          icons={ICONS}
          badges={{
            capabilities: {
              count: state.resources.length,
              ...(waiting.length ? { warning: `${waiting.length} waiting for your yes` } : {}),
            },
            ...(repo.list ? { repositories: { count: repo.list.length } } : {}),
          }}
        />
        <SectionPanel address={HUB_ADDRESS} value={section}>
          {section === "capabilities" ? (
            <CapabilitiesSection
              state={state}
              actions={actions}
              filter={filter}
              onFilter={setFilter}
              onOpen={(item) => go({ section: "capabilities", item })}
            />
          ) : !repo.desktop ? (
            <EmptyState
              icon={ICONS[section]}
              title="This needs the FRIDAY desktop app"
              hint="Branches, pull requests, releases and repositories work with git and your stored token on your PC."
            />
          ) : section === "changes" ? (
            <DevControl turn={repo.turn} />
          ) : section === "releases" ? (
            <>
              {repo.role === "self" ? <ReleaseControls turn={repo.turn} /> : null}
              <HubRepoActions
                key={repo.selected?.id ?? "self"}
                repo={repo.selected}
                turn={repo.turn}
              />
            </>
          ) : section === "revert" ? (
            <RevertCenter key={repo.selected?.id ?? "self"} turn={repo.turn} />
          ) : (
            <RepositoriesSection repo={repo} />
          )}
        </SectionPanel>
        <AskFridayPanel
          page="hub"
          about="Ask about the repository in use: review this diff, failing tests, is it safe to merge. She reads the live checkout, its history and its checks, and a change she proposes to a file waits for your approval."
          placeholder="review this diff · find the bug · validate before I push"
          answer={async (text) => (await handleHubIntent(text)).text}
        />
      </div>
      {open ? (
        <ResourceDetails
          key={open.id}
          resource={open}
          actions={actions}
          onClose={() => go({ section })}
        />
      ) : null}
    </AppShell>
  );
}
