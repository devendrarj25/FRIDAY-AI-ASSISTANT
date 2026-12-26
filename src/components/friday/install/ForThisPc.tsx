/** For this PC: three bundles that install what is missing in one go, and every download by what this PC can run. */
import { Cpu, Download, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { InstallerFitPanel } from "@/components/friday/InstallerFitPanel";
import { HudPanel, LoadingState, MetricBar } from "@/components/friday/ui";
import { BundleCard } from "./BundleCard";
import type { InstallPage } from "./use-install-page";

export function ForThisPc({ page }: { page: InstallPage }) {
  const { view, catalogState, requiredMissing, gpuRows, sizeOf, perCategory, counts, read } = page;
  const { onInstallRequired, onInstallToolkit, onInstallGpu } = page;
  if (view === "downloads") return <InstallerFitPanel scope="installManager" />;
  return (
    <>
      <HudPanel title="Bundles for this PC" hint="one click, one confirmation, official sources">
        <div className="grid gap-3 md:grid-cols-3">
          <BundleCard
            title="Required for FRIDAY"
            detail={
              !read
                ? "Reading this PC…"
                : requiredMissing.length
                  ? `${requiredMissing.length} missing · about ${sizeOf(requiredMissing.map((e) => e.pkg))}`
                  : "All present"
            }
            lines={
              requiredMissing.length
                ? requiredMissing.map((e) => e.pkg)
                : [
                    read
                      ? "Everything FRIDAY needs to run is installed."
                      : "The scan is still looking at what is installed.",
                  ]
            }
            tone={requiredMissing.length ? "magenta" : "accent"}
          >
            <Button
              size="sm"
              variant={requiredMissing.length ? "default" : "outline"}
              disabled={requiredMissing.length === 0}
              onClick={onInstallRequired}
            >
              <Download className="size-4" /> Install Required
            </Button>
          </BundleCard>
          <BundleCard
            title="Agent toolkit"
            detail="Only what is missing, in order"
            lines={[
              "Search, Git, build tools, Go, Rust, Java, WSL 2, Docker, Windows Sandbox; CUDA on an NVIDIA PC.",
              "Some show a Windows administrator prompt.",
            ]}
            tone="primary"
          >
            <Button size="sm" variant="outline" onClick={onInstallToolkit}>
              <Download className="size-4" /> Install agent toolkit
            </Button>
          </BundleCard>
          <BundleCard
            title="GPU stack for this PC"
            detail={
              !catalogState.catalog
                ? catalogState.offline
                  ? "Desktop app only"
                  : catalogState.error
                    ? "Could not read this PC's graphics"
                    : "Reading this PC's graphics…"
                : gpuRows.length
                  ? `${gpuRows.length} ready to add · about ${sizeOf(gpuRows.map((row) => row.id))}`
                  : "Nothing to add"
            }
            lines={
              gpuRows.length
                ? gpuRows.map((row) => row.name)
                : [
                    "What this PC's graphics card and driver are ready for, as the fit check reads them.",
                  ]
            }
            tone="accent"
          >
            {catalogState.error && !catalogState.catalog ? (
              <Button size="sm" variant="outline" onClick={() => catalogState.load()}>
                <RefreshCw className="size-4" /> Retry
              </Button>
            ) : (
              <Button
                size="sm"
                variant="outline"
                disabled={gpuRows.length === 0}
                onClick={onInstallGpu}
              >
                <Cpu className="size-4" /> Install GPU stack
              </Button>
            )}
          </BundleCard>
        </div>
      </HudPanel>
      <HudPanel
        title="Coverage by Category"
        hint={read ? `${counts.installed}/${counts.all} installed` : "reading this PC"}
      >
        {read ? (
          <ul className="grid gap-x-6 gap-y-2 md:grid-cols-2">
            {perCategory.map((c) => (
              <li key={c.name}>
                <MetricBar
                  label={`${c.name} · ${c.installed}/${c.total}`}
                  value={c.pct}
                  tone={c.pct > 70 ? "accent" : c.pct > 35 ? "primary" : "warning"}
                />
              </li>
            ))}
          </ul>
        ) : (
          <LoadingState label="Reading what is installed on this PC…" rows={3} />
        )}
      </HudPanel>
    </>
  );
}
