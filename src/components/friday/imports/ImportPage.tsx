/** Import, Upgrade & Build: bring anything in, test it, put it into FRIDAY with a way back, and package it. */
import { Boxes, HardDriveDownload, History, Loader2, RefreshCw, Upload, Wand2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { AppShell } from "@/components/friday/AppShell";
import { AskFridayPanel } from "@/components/friday/AskFridayPanel";
import { SectionPageTabs, SectionPanel } from "@/components/friday/SectionPageTabs";
import { handleImportIntent } from "@/lib/friday/import-chat";
import { formatBytes, imports } from "@/lib/friday/import-engine";
import { IMPORT_ADDRESS } from "@/lib/friday/import-sections";
import { usePageLink } from "@/lib/friday/use-page-section";
import { SettleStrip, type SettleItem } from "../capability/SettleStrip";
import { SummaryTiles } from "../capability/SummaryTiles";
import { BuildSection } from "./BuildSection";
import { ImportHistory } from "./ImportHistory";
import { NewImport } from "./NewImport";
import { SourcesSection } from "./SourcesSection";
import { UpgradeOptions } from "./UpgradeOptions";
import { UpgradeSection } from "./UpgradeSection";
import { useInstallApprovals } from "./use-install-approvals";
import { useBuildDesk } from "./use-build-desk";
import { useImportDesk } from "./use-import-desk";
import { useUpgradeDesk } from "./use-upgrade-desk";

const ICONS = {
  import: Upload,
  sources: Boxes,
  upgrade: Wand2,
  build: HardDriveDownload,
  activity: History,
};

export function ImportPage() {
  const [link, go] = usePageLink(IMPORT_ADDRESS);
  const section = link.section ?? IMPORT_ADDRESS.defaultSection;
  const desk = useImportDesk();
  const upgrade = useUpgradeDesk((item) => go({ section: "upgrade", item }));
  const build = useBuildDesk(desk.items, desk.builds, () => go({ section: "sources" }));
  const approvals = useInstallApprovals();
  const { items, builds, installed } = desk;
  const picked = items.find((item) => item.id === link.item && section === "import") ?? items[0];
  const waiting = upgrade.runs.filter((run) => run.status === "ready");
  const running = builds.filter((job) => job.status === "running").length;
  const failed = items.filter((item) => item.status === "error" || item.verified === "failed");

  const settle: SettleItem[] = [
    ...approvals.map((item): SettleItem => ({
      id: item.id,
      text: `${item.title} waits for your yes`,
      detail: `${item.rationale}\n${item.evidence.join("\n")}`,
      tone: "approval",
      action: { label: "Allow", run: () => desk.decide(item.id, true) },
      why: () => desk.decide(item.id, false),
      whyLabel: "Deny",
    })),
    ...waiting.map((run): SettleItem => ({
      id: run.id,
      text: `${run.name} passed its tests and can be applied`,
      tone: "warning",
      action: { label: "Read and apply", run: () => go({ section: "upgrade", item: run.id }) },
    })),
    ...failed.map((item): SettleItem => ({
      id: `bad:${item.id}`,
      text: `${item.name}: ${item.status === "error" ? item.message || "not imported" : item.verifyMessage || "a test failed"}`,
      tone: "destructive",
      action: { label: "Open Sources", run: () => go({ section: "sources" }) },
    })),
  ];

  return (
    <AppShell
      title="Import, Upgrade & Build"
      subtitle="Bring files, projects and packs in, test them, put them into FRIDAY with a way back, and package an app"
      importStrip={false}
      actions={
        <Button
          size="sm"
          variant="outline"
          disabled={build.busy !== ""}
          onClick={() => build.readKept()}
        >
          {build.busy === "kept" ? (
            <Loader2 className="size-4 animate-spin" />
          ) : (
            <RefreshCw className="size-4" />
          )}
          Refresh
        </Button>
      }
    >
      <div className="space-y-3">
        <SummaryTiles
          label="Imports at a glance"
          tiles={[
            {
              key: "sources",
              label: "Imports",
              value: items.length,
              state: items.length
                ? `${items.reduce((n, i) => n + i.fileCount, 0)} files, ${formatBytes(items.reduce((n, i) => n + i.bytes, 0))}`
                : "not installed yet",
              tone: "primary",
              does: "Open Sources",
              onPress: () => go({ section: "sources" }),
            },
            {
              key: "upgrades",
              label: "Upgrades",
              value: upgrade.runs.length,
              state: waiting.length ? `${waiting.length} can be applied` : "runs kept",
              tone: waiting.length ? "warning" : "muted",
              does: "Open Self-upgrade",
              onPress: () => go({ section: "upgrade" }),
            },
            {
              key: "builds",
              label: "Builds",
              value: builds.filter((job) => job.status === "done").length,
              state: running ? `${running} running` : "finished",
              tone: running ? "primary" : "muted",
              does: "Open Build & package",
              onPress: () => go({ section: "build" }),
            },
            {
              key: "installed",
              label: "Installed from here",
              value: installed.filter((row) => !row.rolledBackAt).length,
              state: installed.some((row) => row.backup && !row.rolledBackAt)
                ? "can be rolled back"
                : "none yet",
              tone: "accent",
              does: "Open Activity",
              onPress: () => go({ section: "activity" }),
            },
          ]}
        />
        <SettleStrip items={settle} />
        <SectionPageTabs
          address={IMPORT_ADDRESS}
          label="Import, upgrade and build sections"
          value={section}
          onChange={(next) => go({ section: next })}
          icons={ICONS}
          badges={{
            sources: {
              count: items.length,
              ...(failed.length ? { warning: `${failed.length} need a look` } : {}),
            },
            upgrade: {
              count: upgrade.runs.length,
              ...(waiting.length ? { warning: `${waiting.length} can be applied` } : {}),
            },
            build: { count: builds.length },
          }}
        />
        <SectionPanel address={IMPORT_ADDRESS} value={section}>
          {section === "import" ? (
            <div className="grid gap-4 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
              <NewImport desk={desk} onIn={() => go({ section: "sources" })} />
              <UpgradeOptions
                desk={upgrade}
                items={items}
                picked={picked}
                onPick={(item) => go({ section: "import", item })}
              />
            </div>
          ) : section === "sources" ? (
            <SourcesSection
              desk={desk}
              upgrade={upgrade}
              onImport={() => go({ section: "import" })}
            />
          ) : section === "upgrade" ? (
            <UpgradeSection
              desk={upgrade}
              picked={link.item}
              onPick={(item) => go({ section: "upgrade", item })}
              onImport={() => go({ section: "import" })}
              onBuild={() => go({ section: "build" })}
            />
          ) : section === "build" ? (
            <BuildSection desk={build} items={items} builds={builds} />
          ) : (
            <ImportHistory desk={desk} />
          )}
        </SectionPanel>
        <AskFridayPanel
          page="import"
          about="Ask what an import holds and where it would land, or say what to do: verify it, only install the skills, analyse this, build a zip. She uses the same steps as the buttons, and an install waits for your yes."
          placeholder="what's in this zip · analyse this · build friday exe · build zip of this project"
          answer={async (text) => (await handleImportIntent(text, imports.list())).text}
        />
      </div>
    </AppShell>
  );
}
