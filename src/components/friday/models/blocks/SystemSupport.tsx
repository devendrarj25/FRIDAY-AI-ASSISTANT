import { MonitorCog } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { FilterTabs, MetricBar, StatusPill } from "@/components/friday/ui";
import { ModelPanel } from "../ModelPanel";
import { supportedFormats } from "@/lib/friday/model-catalog";
import { formatGb, models as engine } from "@/lib/friday/models-engine";
import { useModelsPage } from "../use-models-page";

/** What this PC can run: facts, VRAM and storage bars, device choice, formats. */
export function SystemSupport() {
  const { state, vramUsed, counts } = useModelsPage();
  return (
    <ModelPanel
      title="System support"
      hint={
        state.system.probedAt
          ? `probed ${new Date(state.system.probedAt).toLocaleTimeString()}`
          : "not probed"
      }
      actions={
        <>
          <StatusPill
            label={state.bridge === "desktop" ? "kernel bridge" : "preview mode"}
            tone={state.bridge === "desktop" ? "accent" : "muted"}
          />
          <Button size="sm" variant="outline" onClick={() => engine.probeSystem()}>
            <MonitorCog className="size-4" />
            Check system
          </Button>
        </>
      }
    >
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
        <div className="grid gap-2 sm:grid-cols-2">
          {[
            ["Operating system", state.system.os],
            [
              "CPU",
              state.system.probedAt
                ? `${state.system.cpu} · ${state.system.cores} threads`
                : "unknown",
            ],
            [
              "System RAM",
              state.system.probedAt && state.system.ramGb ? `${state.system.ramGb} GB` : "unknown",
            ],
            ["GPU", state.system.gpu],
            [
              "VRAM",
              state.system.probedAt
                ? state.system.vramGb
                  ? `${state.system.vramGb} GB`
                  : "unknown"
                : "unknown",
            ],
            ["Accelerator", state.system.cuda ?? "unknown"],
            [
              "Free disk",
              state.system.probedAt && state.system.diskFreeGb
                ? `${state.system.diskFreeGb} GB`
                : "unknown",
            ],
            ["Execution device", state.device],
          ].map(([k, v]) => (
            <div key={k} className="hud-tile rounded-surface px-3 py-2">
              <p className="label-xs text-muted-foreground">{k}</p>
              <p className="truncate text-meta text-foreground">{v}</p>
            </div>
          ))}
        </div>
        <div className="space-y-3">
          <MetricBar
            label="VRAM in use"
            value={
              state.system.vramGb
                ? Math.min(100, Math.round((vramUsed / state.system.vramGb) * 100))
                : 0
            }
            detail={`${vramUsed.toFixed(1)} GB resident across ${counts.running} loaded model(s)`}
            tone="warning"
          />
          <MetricBar
            label="Model storage"
            value={
              state.system.diskFreeGb > 0
                ? Math.min(100, Math.round((counts.diskGb / state.system.diskFreeGb) * 100))
                : 0
            }
            detail={
              state.system.diskFreeGb > 0
                ? `${formatGb(counts.diskGb)} of ${state.system.diskFreeGb} GB free disk`
                : "free disk unknown"
            }
            tone="primary"
          />
          <div className="flex flex-wrap items-center gap-2">
            <span className="label-xs text-muted-foreground">Device</span>
            <FilterTabs
              tabs={[
                { key: "auto", label: "Auto" },
                { key: "gpu", label: "GPU" },
                { key: "cpu", label: "CPU" },
              ]}
              value={state.device}
              onChange={(k) => engine.setDevice(k as typeof state.device)}
            />
          </div>
          <div className="flex flex-wrap gap-1.5">
            {supportedFormats.map((f) => (
              <Badge key={f.format} variant="outline" className="label-xs" title={f.note}>
                {f.format}
              </Badge>
            ))}
          </div>
        </div>
      </div>
    </ModelPanel>
  );
}
