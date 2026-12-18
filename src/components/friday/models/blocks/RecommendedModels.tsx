import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { sourceCount } from "@/lib/friday/model-sources";
import { formatGb, models as engine } from "@/lib/friday/models-engine";
import { useModelsPage } from "../use-models-page";
import { useCatalogScope } from "../catalog-scope";

/** Recommended for this PC, and bigger models for a bigger rig. */
export function RecommendedModels() {
  const { state, recommended, stretch } = useModelsPage();
  const { scope } = useCatalogScope();
  if (!(scope === "local" && (recommended.length > 0 || stretch.length > 0))) return null;
  return (
    <div className="mb-3 grid gap-2 lg:grid-cols-2">
      <div className="rounded-surface border border-border/60 bg-muted/20 p-2">
        <p className="label-xs mb-1.5 text-muted-foreground">
          Recommended for this PC · {state.system.gpu || "CPU"} · {state.system.vramGb} GB VRAM ·{" "}
          {state.system.ramGb} GB RAM
        </p>
        <div className="space-y-1">
          {recommended.map((m) => (
            <div
              key={m.id}
              className="flex items-center justify-between gap-2 rounded px-2 py-1 text-xs hover:bg-muted/40"
            >
              <div className="min-w-0">
                <div className="truncate font-medium">{m.name}</div>
                <div className="truncate text-meta-sm text-muted-foreground">
                  {m.category} · {formatGb(m.sizeGb)} · {sourceCount(m.id)} source(s)
                </div>
              </div>
              <Button
                size="sm"
                variant="outline"
                disabled={Boolean(state.installed[m.id])}
                onClick={() => engine.install(m.id)}
              >
                {state.installed[m.id] ? "Installed" : "Download"}
              </Button>
            </div>
          ))}
          {recommended.length === 0 ? (
            <p className="px-2 py-1 text-xs text-muted-foreground">
              No catalog model fits this machine yet — run a hardware scan.
            </p>
          ) : null}
        </div>
      </div>
      <div className="rounded-surface border border-border/60 bg-muted/20 p-2">
        <p className="label-xs mb-1.5 text-muted-foreground">
          Bigger rigs · downloadable, needs more VRAM/RAM
        </p>
        <div className="space-y-1">
          {stretch.map((m) => (
            <div
              key={m.id}
              className="flex items-center justify-between gap-2 rounded px-2 py-1 text-xs hover:bg-muted/40"
            >
              <div className="min-w-0">
                <div className="truncate font-medium">{m.name}</div>
                <div className="truncate text-meta-sm text-muted-foreground">
                  {m.category} · {formatGb(m.sizeGb)} · wants {m.vramGb} GB VRAM
                </div>
              </div>
              <Button
                size="sm"
                variant="ghost"
                aria-label={`Install ${m.name}`}
                title="Install"
                onClick={() => engine.install(m.id)}
              >
                <Download className="size-3.5" />
              </Button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
