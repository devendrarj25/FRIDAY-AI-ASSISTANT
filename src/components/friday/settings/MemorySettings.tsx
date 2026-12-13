import { useEffect, useRef, useState } from "react";
import {
  exportMemoryBackup,
  importMemoryBackup,
  projectLifecycle,
  rebuildProjection,
  tidyFabric,
} from "@/lib/friday/brain/memory-fabric";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { Download, RefreshCw, Save, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { HudPanel, MetricBar, ToggleRow } from "@/components/friday/ui";
import { MemoryControls } from "@/components/friday/MemoryControls";
import { memory, memoryTiers } from "@/lib/friday/self/memory-engine";
import { clearTierEverywhere } from "@/lib/friday/brain/memory-fabric";
import { useMemory } from "@/lib/friday/self/use-self";
import { preferences } from "@/lib/friday/preferences";
import { usePreferences } from "@/lib/friday/use-preferences";
import { formatOwnerDate, shouldRememberChats } from "@/lib/friday/settings-runtime";
import { forgetOwner, ownerSnapshot } from "@/lib/friday/owner-model";
import { peopleMemory } from "@/lib/friday/brain/people-memory";

/**
 * Memory *settings* — toggles, caps overview, and snapshot/transfer.
 * Search, teach, pin and per-tier clear live on the Memory page.
 */
export function MemorySettings() {
  const navigate = useNavigate();
  const state = useMemory();
  const prefs = usePreferences();
  const [backupAt, setBackupAt] = useState<number | null>(() => memory.lastBackupAt());
  const [restoring, setRestoring] = useState(false);

  const restoreNow = async (): Promise<void> => {
    if (restoring) return;
    setRestoring(true);
    try {
      const { found, restored } = await memory.restoreSnapshot();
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
  const [noticedTick, setNoticedTick] = useState(0);
  // Goals he states in chat or by voice land while this page is open, and the saved copy can arrive after it opens.
  useEffect(() => {
    const people = peopleMemory();
    void people.sync().catch(() => undefined);
    return people.subscribe(() => setNoticedTick((tick) => tick + 1));
  }, []);
  const fileRef = useRef<HTMLInputElement>(null);
  const [seenWrite, setSeenWrite] = useState(state.lastWriteAt);
  if (seenWrite !== state.lastWriteAt) {
    setSeenWrite(state.lastWriteAt);
    setBackupAt(memory.lastBackupAt());
  }
  // The browser keys can be cleared (new root, reinstall) while the desktop copy of the snapshot is still there.
  useEffect(() => {
    let live = true;
    void memory.lastBackupAtAnywhere().then((at) => {
      if (live && at) setBackupAt((current) => current ?? at);
    });
    return () => {
      live = false;
    };
  }, [seenWrite]);

  const isOn = (k: string) => prefs.toggles[k] === true;
  const flip = (k: string) => preferences.setToggle(k, !isOn(k));
  const total = state.items.length;

  const onImport = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    try {
      const added = importMemoryBackup(await file.text());
      toast.success(`Imported ${added} memory item(s)`);
    } catch (error) {
      toast.error(`Import failed — ${String((error as Error).message ?? error)}`);
    }
  };

  return (
    <div className="space-y-4">
      <HudPanel
        title="Memory Tiers"
        hint={`${total} item(s) stored`}
        actions={
          <Button size="sm" variant="outline" onClick={() => navigate({ to: "/memory" })}>
            Open Memory →
          </Button>
        }
      >
        <div className="space-y-2">
          {memoryTiers.map((tier) => {
            const count = state.counts[tier.id] ?? 0;
            return (
              <div key={tier.id}>
                <MetricBar
                  label={tier.label}
                  value={tier.cap ? Math.min(100, Math.round((count / tier.cap) * 100)) : 0}
                  detail={`${count} of ${tier.cap} items`}
                  tone={count >= tier.cap ? "warning" : "primary"}
                />
                <p className="mt-1 truncate text-note text-muted-foreground">{tier.note}</p>
              </div>
            );
          })}
        </div>
      </HudPanel>

      <HudPanel title="Memory Behaviour">
        <ToggleRow
          label="Memory optimization (compact and de-duplicate)"
          on={isOn("memOpt")}
          onToggle={() => flip("memOpt")}
        />
        <ToggleRow
          label="Auto clear expired working memory"
          on={isOn("autoClear")}
          onToggle={() => flip("autoClear")}
        />
        <ToggleRow
          label="Long term memory"
          on={isOn("longTerm")}
          onToggle={() => flip("longTerm")}
        />
        <ToggleRow
          label="Remember conversations automatically"
          on={shouldRememberChats()}
          onToggle={() => preferences.setToggle("rememberChats", !shouldRememberChats())}
        />
        <ToggleRow
          label="Snapshot memory before every self-update"
          on={isOn("memorySnapshot")}
          onToggle={() => flip("memorySnapshot")}
        />
        <ToggleRow
          label="Clear unpinned working memory when FRIDAY quits"
          on={isOn("clearWorkingOnQuit")}
          onToggle={() => flip("clearWorkingOnQuit")}
        />
      </HudPanel>

      <HudPanel
        title="Snapshot & Transfer"
        hint={backupAt ? `last snapshot ${formatOwnerDate(backupAt)}` : "no snapshot yet"}
      >
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            onClick={() => {
              const count = memory.backup();
              setBackupAt(memory.lastBackupAt());
              toast.success(`Snapshot taken — ${count} item(s)`);
            }}
          >
            <Save className="size-4" /> Snapshot now
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={!backupAt || restoring}
            onClick={() => restoreNow()}
          >
            <RefreshCw className="size-4" /> {restoring ? "Restoring…" : "Restore snapshot"}
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              const blob = new Blob([exportMemoryBackup()], { type: "application/json" });
              const url = URL.createObjectURL(blob);
              const link = document.createElement("a");
              link.href = url;
              link.download = `friday-memory-${new Date().toISOString().slice(0, 10)}.json`;
              link.click();
              URL.revokeObjectURL(url);
              toast.success("Memory exported");
            }}
          >
            <Download className="size-4" /> Export JSON
          </Button>
          <Button size="sm" variant="outline" onClick={() => fileRef.current?.click()}>
            <Upload className="size-4" /> Import JSON
          </Button>
          <Button
            size="sm"
            variant="outline"
            title="Look for records that contradict each other and settle verified episodic ones as knowledge"
            onClick={() => {
              const out = tidyFabric();
              const links = projectLifecycle(memory.getSnapshot().items);
              const kinds = ["supersession", "contradiction", "coexistence", "merge"] as const;
              const counts = kinds
                .map((kind) => `${links.filter((row) => row.link === kind).length} ${kind}`)
                .join(", ");
              toast.success(
                `${out.contradictions} new contradiction(s), ${out.promoted} promoted. Links: ${counts}`,
              );
            }}
          >
            Check memory health
          </Button>
          <Button
            size="sm"
            variant="outline"
            title="Rebuild the compiled lines and the link index from the stored records"
            onClick={() => {
              const rebuilt = rebuildProjection(memory.getSnapshot().items, Date.now());
              toast.success(
                `Index rebuilt from ${rebuilt.records.length} record(s); ${rebuilt.omitted.length} left out (forgotten, replaced or archived)`,
              );
            }}
          >
            Rebuild index
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              const dropped = memory.optimize();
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
            onClick={() => {
              if (!window.confirm("Clear unpinned working memory?")) return;
              clearTierEverywhere("working");
              toast.success("Working memory cleared");
            }}
          >
            Clear working
          </Button>
          <input
            ref={fileRef}
            type="file"
            accept="application/json,.json"
            className="hidden"
            onChange={(e) => {
              void onImport(e.target.files);
              e.target.value = "";
            }}
          />
        </div>
      </HudPanel>
      <HudPanel title="What FRIDAY noticed">
        <p className="text-xs text-muted-foreground">
          Goals, habits, and names from this session. Local only.
        </p>
        <p className="mt-2 font-mono text-xs text-foreground">
          {noticedTick >= 0 ? ownerSnapshot().goals.join(", ") || "No goals yet." : ""}
        </p>
        <Button
          size="sm"
          variant="outline"
          className="mt-2"
          onClick={() => {
            forgetOwner("all");
            setNoticedTick((tick) => tick + 1);
          }}
        >
          Forget these notes
        </Button>
      </HudPanel>
      <MemoryControls />
    </div>
  );
}
