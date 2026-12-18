import { Gauge } from "lucide-react";
import { DataTable } from "@/components/friday/ui";
import { ModelPanel } from "../ModelPanel";
import { modelById } from "@/lib/friday/model-catalog";
import { useModelsPage } from "../use-models-page";

/** Benchmarks and comparison table. */
export function Benchmarks() {
  const { state } = useModelsPage();
  return (
    <ModelPanel
      title="Benchmarks & comparison"
      hint={`${Object.keys(state.benchmarks).length} measured`}
    >
      {Object.keys(state.benchmarks).length === 0 ? (
        <p className="py-6 text-center text-sm text-muted-foreground">
          No benchmark yet — press <Gauge className="inline size-3.5" /> on a model in the catalog.
        </p>
      ) : (
        <DataTable
          columns={[
            "Model",
            "Tokens/s",
            "First token",
            "Prompt tok/s",
            "Quality",
            "Peak VRAM",
            "Measured",
          ]}
          rows={Object.values(state.benchmarks)
            .sort((a, b) => b.tokensPerSec - a.tokensPerSec)
            .map((b) => {
              const m = modelById.get(b.modelId)!;
              return [
                <span key="n" className="font-medium">
                  {m.name}
                </span>,
                <span key="t" className="text-meta text-accent">
                  {b.tokensPerSec}
                </span>,
                <span key="f" className="text-meta text-muted-foreground">
                  {b.firstTokenMs} ms
                </span>,
                <span key="p" className="text-meta text-muted-foreground">
                  {b.promptTokensPerSec}
                </span>,
                <span key="q" className="text-meta text-primary">
                  {b.scoreQuality}
                </span>,
                <span key="v" className="text-meta text-warning">
                  {b.peakVramGb} GB
                </span>,
                <span key="a" className="text-meta-sm text-muted-foreground">
                  {new Date(b.at).toLocaleTimeString()}
                </span>,
              ];
            })}
        />
      )}
    </ModelPanel>
  );
}
