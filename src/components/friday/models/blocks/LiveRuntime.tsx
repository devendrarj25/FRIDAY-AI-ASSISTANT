import { Play, Square } from "lucide-react";
import { ResidencyStatus } from "@/components/friday/ModelResidencyControls";
import { DataTable, StatusPill } from "@/components/friday/ui";
import { ModelPanel } from "../ModelPanel";
import { Button } from "@/components/ui/button";
import { modelById, providerById } from "@/lib/friday/model-catalog";
import { models as engine } from "@/lib/friday/models-engine";
import { useModelsPage } from "../use-models-page";

/** Loaded models with live telemetry and Unload. */
export function LiveRuntime() {
  const { state, counts } = useModelsPage();
  return (
    <ModelPanel title="Live Runtime" hint={`${counts.running} running`}>
      <div role="region" aria-label="Loaded models — live telemetry">
        <div className="mb-3">
          <ResidencyStatus />
        </div>
        {Object.keys(state.runtimes).length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">
            No model loaded. Press <Play className="inline size-3.5" /> on any installed model to
            bring it online.
          </p>
        ) : (
          <DataTable
            columns={["Model", "State", "Tokens/s", "Latency", "VRAM", "CPU / GPU", "Requests", ""]}
            rows={Object.values(state.runtimes).map((rt) => {
              const m = modelById.get(rt.modelId)!;
              return [
                <div key="n" className="min-w-0">
                  <p className="truncate font-medium">{m.name}</p>
                  <p className="text-meta-sm text-muted-foreground">
                    {providerById.get(m.provider)?.name} · ctx {m.ctxK}k
                  </p>
                </div>,
                <StatusPill
                  key="s"
                  label={rt.state}
                  tone={rt.state === "Running" ? "accent" : "primary"}
                />,
                <span key="t" className="text-meta text-accent">
                  {rt.tokensPerSec.toFixed(1)}
                </span>,
                <span key="l" className="text-meta text-muted-foreground">
                  {rt.latencyMs} ms
                </span>,
                <span key="v" className="text-meta text-warning">
                  {rt.vramGb.toFixed(1)} GB
                </span>,
                <span key="c" className="text-meta text-muted-foreground">
                  {rt.cpuPct}% / {rt.gpuPct}%
                </span>,
                <span key="r" className="text-meta text-muted-foreground">
                  {rt.requests}
                </span>,
                <Button key="a" size="sm" variant="ghost" onClick={() => engine.unload(rt.modelId)}>
                  <Square className="size-3.5" />
                  Unload
                </Button>,
              ];
            })}
          />
        )}
      </div>
    </ModelPanel>
  );
}
