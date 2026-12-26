/** The upgrade runs of the Import page: their options (kept), starting one, applying it and going back. */
import { useState } from "react";
import { toast } from "sonner";
import { askConfirm } from "@/lib/friday/ask-owner";
import type { ImportItem } from "@/lib/friday/import-engine";
import { readLocalState, restoreFromDisk, writeState } from "@/lib/friday/persist";
import { upgrades, type UpgradeRun } from "@/lib/friday/upgrade-engine";
import { useUpgrades } from "@/lib/friday/use-upgrades";
import { useAppVersion } from "@/lib/friday/version";

const KEY = "friday.upgrade-options.v1";
// The FRIDAY folder is the store and the browser copy its cache: a new browser profile (a reinstall) reads it back.
restoreFromDisk(KEY, () => undefined);
type Switches = { autoFix: boolean; runTests: boolean; keepBackup: boolean };
export type UpgradeOptionsState = Switches & { version: string };

const stored = (): Switches => {
  const kept = readLocalState<Partial<Switches>>(KEY) ?? {};
  return {
    autoFix: kept.autoFix !== false,
    runTests: kept.runTests !== false,
    keepBackup: kept.keepBackup !== false,
  };
};

export function useUpgradeDesk(onStarted: (runId: string) => void) {
  const { runs, running } = useUpgrades();
  const { version: appVersion } = useAppVersion();
  const [switches, setSwitches] = useState(stored);
  const [typed, setTyped] = useState<string | null>(null);
  const [busy, setBusy] = useState("");
  const options: UpgradeOptionsState = { ...switches, version: typed ?? appVersion };

  const act = async (key: string, job: () => Promise<void>) => {
    if (busy) return;
    setBusy(key);
    try {
      await job();
    } catch (failure) {
      toast.error(failure instanceof Error ? failure.message : "It did not work.");
    } finally {
      setBusy("");
    }
  };

  return {
    runs,
    running,
    busy,
    options,
    setOption<K extends keyof UpgradeOptionsState>(key: K, value: UpgradeOptionsState[K]) {
      if (key === "version") {
        setTyped(String(value));
        return;
      }
      const next = { ...switches, [key]: value };
      setSwitches(next);
      writeState(KEY, next);
    },
    start(item: ImportItem) {
      if (upgrades.getSnapshot().running) {
        toast.error("A run is going on. It ends first.");
        return;
      }
      const id = upgrades.start(item, {
        autoFix: options.autoFix,
        runTests: options.runTests,
        keepBackup: options.keepBackup,
        bumpVersion: options.version.trim() || appVersion,
      });
      toast.success(`Looking through ${item.name}`, {
        description: "Every step is listed as it happens. Nothing is copied before your yes.",
      });
      onStarted(id);
    },
    apply: async (run: UpgradeRun) => {
      const code = run.placements.filter((p) => p.kind === "code").length;
      const yes = await askConfirm({
        title: `Apply ${run.name} to FRIDAY?`,
        lines: [
          `${run.placements.length} file(s) are copied in${code ? `, ${code} of them FRIDAY's own code or settings` : ""}.`,
          run.keepBackup === false
            ? "No backup is kept, so this cannot be rolled back."
            : "What they replace is backed up first.",
        ],
        confirmLabel: "Apply",
        destructive: run.keepBackup === false,
      });
      if (!yes) return;
      await act(`apply:${run.id}`, async () => {
        const done = await upgrades.apply(run.id);
        if (done.pending)
          toast.success("It waits for your yes", {
            description: "The approval stands at the top of this page.",
          });
        else if (done.ok) toast.success(`${run.name} is in FRIDAY`, { description: done.message });
        else toast.error(`${run.name} was not applied`, { description: done.error });
      });
    },
    rollback: async (run: UpgradeRun) => {
      const yes = await askConfirm({
        title: `Roll back ${run.name}?`,
        lines: ["Its files are taken out and what they replaced is put back."],
        confirmLabel: "Roll back",
        destructive: true,
      });
      if (!yes) return;
      await act(`rollback:${run.id}`, async () => {
        const done = await upgrades.rollback(run.id);
        if (done.ok) toast.success(`${run.name} is rolled back.`);
        else toast.error(`${run.name} was not rolled back`, { description: done.error });
      });
    },
    fix: (run: UpgradeRun, findingId: string) =>
      act(`fix:${findingId}`, async () => {
        const done = await upgrades.fix(run.id, findingId);
        if (done.ok) toast.success("Repaired in the staged copy. Start the run again to test it.");
        else toast.error("It was not repaired", { description: done.error });
      }),
    forget: (run: UpgradeRun) => upgrades.remove(run.id),
  };
}

export type UpgradeDesk = ReturnType<typeof useUpgradeDesk>;
