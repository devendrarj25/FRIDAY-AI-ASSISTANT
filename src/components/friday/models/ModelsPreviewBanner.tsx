import { Info } from "lucide-react";
import { useModelsPage } from "./use-models-page";

/** One banner for the whole page when the desktop is not connected, instead of a pill on each panel. */
export function ModelsPreviewBanner() {
  const { state } = useModelsPage();
  if (state.bridge === "desktop") return null;
  return (
    <div
      role="status"
      className="flex items-center gap-2 rounded-surface border border-primary/30 bg-primary/10 px-3 py-2 text-xs text-foreground"
    >
      <Info className="size-4 shrink-0 text-primary" aria-hidden="true" />
      <span className="min-w-0">
        Preview mode: desktop not connected. Numbers are estimates and your choices are saved.
      </span>
    </div>
  );
}
