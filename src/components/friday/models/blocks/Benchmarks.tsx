import { Button } from "@/components/ui/button";
import { DataTable, EmptyState } from "@/components/friday/ui";
import { ModelPanel } from "../ModelPanel";
import { modelById } from "@/lib/friday/model-catalog";
import { useModelsPage } from "../use-models-page";
import { useModelsJump } from "../use-models-jump";

/** Benchmarks and comparison table. A model measured once stays here until it is measured again. */
export function Benchmarks() {
  const { state } = useModelsPage();
  const jump = useModelsJump();
  const measured = Object.values(state.benchmarks).filter((b) => modelById.has(b.modelId));
  return (
    <ModelPanel title="Benchmarks & comparison" hint={`${measured.length} measured`}>
      {measured.length === 0 ? (
        <EmptyState
          title="No benchmark yet."
          hint="Open Installed models, More, Benchmark on a model."
          action={
            <Button
              size="sm"
              variant="outline"
              onClick={() => jump({ section: "local", open: "installed" })}
            >
              Open Installed models
            </Button>
          }
        />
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
          rows={[...measured]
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
