import { Download, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { models as engine } from "@/lib/friday/models-engine";
import { detectModels } from "../look-again";
import { useModelsPage } from "../use-models-page";

/** Page header actions: detect installed models, update everything that has an update. */
export function ModelsHeaderActions() {
  const { state, counts } = useModelsPage();
  return (
    <div className="flex items-center gap-2">
      <Button size="sm" variant="outline" onClick={() => detectModels()} disabled={state.scanning}>
        {state.scanning ? null : <RefreshCw className="size-4" />}
        {state.scanning ? `Scanning ${Math.round(state.scanProgress)}%` : "Detect models"}
      </Button>
      <Button
        size="sm"
        onClick={() => engine.updateAll()}
        disabled={counts.updates === 0}
        title={
          counts.updates === 0
            ? "Nothing to update"
            : "Update every installed model that has an update"
        }
      >
        <Download className="size-4" />
        Update all
        {counts.updates > 0 ? (
          <span className="rounded-ctl bg-primary-foreground/20 px-1.5 text-meta-sm">
            {counts.updates}
          </span>
        ) : null}
      </Button>
    </div>
  );
}
