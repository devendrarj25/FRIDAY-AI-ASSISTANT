/** The runtimes the Tools page lists: what the Install Manager found on this PC, and the one step each offers. */
import { toast } from "sonner";
import { installer, type JobAction } from "@/lib/friday/installer-engine";
import { useInstaller } from "@/lib/friday/use-installer";
import type { CapabilityPageState } from "../capability/use-capability-page";
import { DESKTOP_ONLY } from "../capability/use-switches";
import type { RuntimeRow } from "./RuntimesPanel";
import { runtimeOutdated } from "./tool-model";

export function useToolRuntimes({ supported, openInstallManager }: CapabilityPageState) {
  const state = useInstaller();
  // Runtime rows follow the live installer store on the desktop; the browser preview shows none.
  const runtimes: RuntimeRow[] = supported
    ? installer
        .entries()
        .filter((entry) => state.probed.includes(entry.pkg))
        .map((entry) => {
          const latest = installer.latestOf(entry);
          return {
            name: entry.pkg,
            installed: state.installed[entry.pkg] ?? null,
            latest,
            outdated: runtimeOutdated(installer.statusOf(entry), latest),
            source: entry.source,
            size: entry.size,
            kind: entry.category,
          };
        })
    : [];

  const onRuntime = (rt: RuntimeRow) => {
    if (!supported) {
      toast.error(DESKTOP_ONLY);
      return;
    }
    const action: JobAction = rt.installed ? (rt.outdated ? "update" : "repair") : "install";
    const job = installer.enqueue(rt.name, action);
    if (!job) {
      toast.error(`Unknown package: ${rt.name}. Nothing was queued.`);
      return;
    }
    const follow = { label: "Open", onClick: () => openInstallManager(rt.name) };
    if (job.phase === "Needs OK") {
      toast.warning("Waiting for your OK in Install Manager", { action: follow });
      return;
    }
    toast.info(
      `${action === "install" ? "Installing" : action === "update" ? "Updating" : "Reinstalling"} ${rt.name}… Follow it in Install Manager.`,
      { action: follow },
    );
  };

  const onScan = () => {
    if (!supported) {
      toast.error(DESKTOP_ONLY);
      return;
    }
    installer.scanAll();
    toast.info("Scanning installed runtimes…");
  };

  return {
    runtimes,
    updates: runtimes.filter((r) => r.outdated).length,
    scanning: state.scanning,
    jobFor: (pkg: string) => [...state.jobs].reverse().find((job) => job.pkg === pkg),
    onRuntime,
    onScan,
  };
}

export type ToolRuntimes = ReturnType<typeof useToolRuntimes>;
