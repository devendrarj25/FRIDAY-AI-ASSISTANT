/** The Memory page: numbers that open what they count, what the owner has to settle, and one tab per job. */
import { Database, DatabaseZap, GraduationCap, HardDrive, ShieldCheck } from "lucide-react";
import { lazy, Suspense } from "react";
import { useNavigate } from "@tanstack/react-router";
import { AppShell } from "@/components/friday/AppShell";
import { AskFridayPanel } from "@/components/friday/AskFridayPanel";
import { SectionPageTabs, SectionPanel } from "@/components/friday/SectionPageTabs";
import { SettleStrip, type SettleItem } from "@/components/friday/capability/SettleStrip";
import { SummaryTiles } from "@/components/friday/capability/SummaryTiles";
import { Button } from "@/components/ui/button";
import { useVectorIndex } from "@/lib/friday/brain/use-brain-memory";
import { MEMORY_ADDRESS, type MemoryStatus } from "@/lib/friday/memory-sections";
import { pauseMemory, setOffRecord } from "@/lib/friday/self/memory-controls";
import { useMemory } from "@/lib/friday/self/use-self";
import { useBrain } from "@/lib/friday/use-brain";
import { useSecondsTick } from "@/lib/friday/use-clock-tick";
import { usePageSection } from "@/lib/friday/use-page-section";
import { usePreferences } from "@/lib/friday/use-preferences";
import { MemoryControls } from "../MemoryControls";
import { BackupPanels } from "./BackupPanels";
import { IndexSection } from "./IndexSection";
import { MemoriesSection } from "./MemoriesSection";
import { hasMemoryStatus, memoryRows } from "./memory-rows";
import { TeachSection } from "./TeachSection";

const ImportBar = lazy(() =>
  import("@/components/friday/ImportBar").then((m) => ({ default: m.ImportBar })),
);

const ICONS = {
  memories: Database,
  teach: GraduationCap,
  index: DatabaseZap,
  privacy: ShieldCheck,
  files: HardDrive,
};

export function MemoryPage() {
  const navigate = useNavigate();
  const [section, setSection] = usePageSection(MEMORY_ADDRESS);
  const { items } = useMemory();
  const records = useBrain().memory;
  const vector = useVectorIndex();
  const toggles = usePreferences().toggles;
  useSecondsTick(15);

  const offRecord = toggles["memIncognito"] === true;
  const paused = toggles["rememberChats"] === false;
  const rows = memoryRows(items, records);
  const many = (status: MemoryStatus) => rows.filter((row) => hasMemoryStatus(row, status)).length;
  const contradictions = many("contradiction");
  const list = (status: MemoryStatus) => () =>
    void navigate({
      to: MEMORY_ADDRESS.path,
      search: MEMORY_ADDRESS.link({ section: "memories", status }).search as never,
      resetScroll: false,
    });

  const settle: SettleItem[] = [
    ...(contradictions
      ? [
          {
            id: "contradictions",
            text: `${contradictions} memories disagree with another`,
            tone: "warning" as const,
            action: { label: "Settle them", run: list("contradiction") },
          },
        ]
      : []),
    ...(offRecord
      ? [
          {
            id: "off-record",
            text: "Off the record is on: nothing is remembered",
            tone: "warning" as const,
            action: { label: "Turn it off", run: () => setOffRecord(false) },
            why: () => setSection("privacy"),
          },
        ]
      : paused
        ? [
            {
              id: "paused",
              text: "Remembering chats is paused",
              tone: "warning" as const,
              action: { label: "Go on", run: () => pauseMemory(false) },
              why: () => setSection("privacy"),
            },
          ]
        : []),
  ];

  return (
    <AppShell
      title="Memory"
      subtitle="What FRIDAY remembers: read it, correct it, teach her, or make her forget"
      importStrip={false}
      actions={
        <Button size="sm" variant="outline" onClick={() => setSection("teach")}>
          <GraduationCap className="size-4" /> Teach
        </Button>
      }
    >
      <div className="space-y-3">
        <SummaryTiles
          label="Memory at a glance"
          tiles={[
            {
              key: "records",
              label: "Records",
              value: rows.length,
              state: `${items.length} durable`,
              tone: "primary",
              does: "Show all memories",
              onPress: list("all"),
            },
            {
              key: "pinned",
              label: "Pinned",
              value: many("pinned"),
              state: "never dropped",
              tone: "accent",
              does: "Show the pinned ones",
              onPress: list("pinned"),
            },
            {
              key: "verify",
              label: "To verify",
              value: many("unverified"),
              state: "not confirmed",
              tone: "muted",
              does: "Show what is not verified",
              onPress: list("unverified"),
            },
            {
              key: "contradictions",
              label: "Contradictions",
              value: contradictions,
              state: contradictions ? "need your word" : "none",
              tone: contradictions ? "warning" : "muted",
              does: "Show the ones that disagree",
              onPress: list("contradiction"),
            },
            {
              key: "index",
              label: "Index",
              value: vector.checkedAt ? (vector.available ? vector.synced : "Off") : null,
              state: vector.available
                ? vector.autoSync
                  ? "syncs by itself"
                  : "synced by hand"
                : "does not answer",
              tone: vector.available ? "accent" : "warning",
              does: "Open Index",
              on: section === "index",
              onPress: () => setSection("index"),
            },
            {
              key: "record",
              label: "Remembering",
              value: offRecord ? "Off" : paused ? "Paused" : "On",
              state: offRecord
                ? "off the record"
                : paused
                  ? "chats are not kept"
                  : "chats are kept",
              tone: offRecord || paused ? "warning" : "accent",
              does: "Open Privacy",
              on: section === "privacy",
              onPress: () => setSection("privacy"),
            },
          ]}
        />
        <SettleStrip items={settle} />
        <SectionPageTabs
          address={MEMORY_ADDRESS}
          label="Memory sections"
          value={section}
          onChange={setSection}
          icons={ICONS}
          badges={{
            memories: {
              count: rows.length,
              ...(contradictions ? { warning: `${contradictions} disagree` } : {}),
            },
            ...(vector.checkedAt && !vector.available
              ? { index: { warning: "The index does not answer" } }
              : {}),
            ...(offRecord ? { privacy: { warning: "Off the record is on" } } : {}),
          }}
        />
        <SectionPanel address={MEMORY_ADDRESS} value={section}>
          {section === "teach" ? (
            <TeachSection />
          ) : section === "index" ? (
            <IndexSection />
          ) : section === "privacy" ? (
            <MemoryControls part="privacy" />
          ) : section === "files" ? (
            <>
              <BackupPanels />
              <MemoryControls part="files" />
              <Suspense fallback={null}>
                <ImportBar target="Memory" />
              </Suspense>
            </>
          ) : (
            <MemoriesSection />
          )}
        </SectionPanel>
        <AskFridayPanel
          page="memory"
          about="Ask what she knows about something, tell her a fact, or tell her to forget one. It is the same chat as the main window."
          placeholder="What do you remember about my work?"
        />
      </div>
    </AppShell>
  );
}
