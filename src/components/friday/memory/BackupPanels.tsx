/** The saved copies of memory, and its upkeep: how full each tier is, compacting and clearing. */
import { useRef, useState } from "react";
import { toast } from "sonner";
import { Copy, Download, Save, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DataTable, HudPanel } from "@/components/friday/ui";
import { askConfirm } from "@/lib/friday/ask-owner";
import {
  clearTierEverywhere,
  exportMemoryBackup,
  importMemoryBackup,
} from "@/lib/friday/brain/memory-fabric";
import { copyText } from "@/lib/friday/clipboard";
import { memory as memoryEngine, memoryTiers } from "@/lib/friday/self/memory-engine";
import { useMemory } from "@/lib/friday/self/use-self";
import { cn } from "@/lib/utils";
import { relative, ttlLabel } from "../brain/brain-words";
import { saveTextFile } from "../modules/save-text-file";

export function BackupPanels() {
  const state = useMemory();
  const [restoring, setRestoring] = useState(false);
  const [backupAt, setBackupAt] = useState(() => memoryEngine.lastBackupAt());
  const fileRef = useRef<HTMLInputElement>(null);

  const restoreNow = async (): Promise<void> => {
    if (restoring) return;
    setRestoring(true);
    try {
      const { found, restored } = await memoryEngine.restoreSnapshot();
      if (restored) toast.success(`${restored} record(s) restored`);
      else if (found)
        toast.info("Nothing to restore: the snapshot is empty or holds only forgotten records");
      else toast.error("No backup found");
    } catch (error) {
      toast.error(`Restore failed: ${error instanceof Error ? error.message : String(error)}`, {
        action: { label: "Retry", onClick: () => void restoreNow() },
      });
    } finally {
      setRestoring(false);
    }
  };

  const clearWorking = async () => {
    const loose = state.items.filter((item) => item.tier === "working" && !item.pinned).length;
    if (!loose) {
      toast.info("Working memory is empty already.");
      return;
    }
    const yes = await askConfirm({
      title: "Clear unpinned working memory?",
      lines: [`${loose} record(s) of the current work are forgotten. Pinned ones stay.`],
      confirmLabel: "Clear",
      destructive: true,
    });
    if (!yes) return;
    clearTierEverywhere("working");
    toast.success("Working memory cleared");
  };

  return (
    <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
      <HudPanel title="Backup" icon={Save} hint={`last backup ${relative(backupAt)}`}>
        <div className="flex flex-wrap gap-1.5">
          <Button
            size="sm"
            onClick={() => {
              const n = memoryEngine.backup();
              setBackupAt(memoryEngine.lastBackupAt());
              toast.success(`${n} record(s) backed up`);
            }}
          >
            <Save className="size-4" /> Backup
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={restoring}
            onClick={() => void restoreNow()}
          >
            {restoring ? "Restoring…" : "Restore"}
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              saveTextFile(
                `friday-memory-${new Date().toISOString().slice(0, 10)}.json`,
                exportMemoryBackup(),
                "application/json",
              );
              toast.success("Memory exported");
            }}
          >
            <Download className="size-4" /> Export memory
          </Button>
          <Button size="sm" variant="outline" onClick={() => fileRef.current?.click()}>
            <Upload className="size-4" /> Import JSON
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={async () =>
              (await copyText(exportMemoryBackup()))
                ? toast.success("Memory exported to the clipboard")
                : toast.error("Copying was blocked")
            }
          >
            <Copy className="size-4" /> Copy JSON
          </Button>
        </div>
        <p className="mt-3 text-note text-muted-foreground">
          The backup stays on this PC. An export holds no private memory: those words never leave
          the vault. A forgotten record is not brought back by a restore.
        </p>
        <input
          ref={fileRef}
          type="file"
          accept="application/json,.json"
          className="hidden"
          aria-label="Memory file"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (!file) return;
            void file.text().then((text) => {
              try {
                const added = importMemoryBackup(text);
                toast[added ? "success" : "info"](
                  added ? `Imported ${added} memory item(s)` : "Nothing in that file was new",
                );
              } catch (error) {
                toast.error(`Import failed — ${String((error as Error).message ?? error)}`);
              }
            });
          }}
        />
      </HudPanel>

      <HudPanel
        title="Memory tiers"
        hint={`${state.items.length} records · last write ${relative(state.lastWriteAt)}`}
      >
        <DataTable
          columns={["Tier", "Records", "Kept for", "Full"]}
          rowKey={(index) => memoryTiers[index]!.id}
          rows={memoryTiers.map((tier) => {
            const count = state.counts[tier.id] ?? 0;
            const full = Math.min(100, Math.round((count / tier.cap) * 100));
            return [
              <span key="t" className="text-foreground" title={tier.note}>
                {tier.label}
              </span>,
              <span key="c" className="text-meta text-primary">
                {count} of {tier.cap}
              </span>,
              <span key="r" className="text-meta text-muted-foreground">
                {ttlLabel(tier.ttlMs)}
              </span>,
              <span key="g" className="flex items-center gap-2">
                <span className="h-1.5 w-20 overflow-hidden rounded-full bg-border">
                  <span
                    className={cn("block h-full", full > 85 ? "bg-warning" : "bg-primary")}
                    style={{ width: `${full}%` }}
                  />
                </span>
                <span className="text-meta-sm text-muted-foreground">{full}%</span>
              </span>,
            ];
          })}
        />
        <div className="mt-3 flex flex-wrap gap-1.5">
          <Button
            size="sm"
            variant="outline"
            title="Drop what is over the cap or past its time"
            onClick={() => {
              const dropped = memoryEngine.optimize();
              toast.success(
                dropped ? `Compacted — ${dropped} record(s) dropped` : "Already within caps",
              );
            }}
          >
            Compact now
          </Button>
          <Button
            size="sm"
            variant="outline"
            title="Archive what was not used for long, then compact"
            onClick={() => {
              const { archived, dropped } = memoryEngine.hygiene();
              toast.success(
                archived || dropped
                  ? `Hygiene — ${archived} archived, ${dropped} compacted`
                  : "Already clean",
              );
            }}
          >
            Hygiene now
          </Button>
          <Button size="sm" variant="outline" onClick={() => void clearWorking()}>
            Clear working
          </Button>
        </div>
        <p className="mt-2 text-note text-muted-foreground">
          Tiers expire and consolidate on their own. Pinned records are never swept.
        </p>
      </HudPanel>
    </div>
  );
}
