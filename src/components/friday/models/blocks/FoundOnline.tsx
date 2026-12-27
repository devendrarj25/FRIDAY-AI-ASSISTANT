import { ExternalLink, Trash2 } from "lucide-react";
import { StatusPill } from "@/components/friday/ui";
import { Badge } from "@/components/ui/badge";
import { fitChip, fitFromSupport } from "@/lib/friday/model-chips";
import { ModelChipPill } from "../ModelChipPill";
import { Button } from "@/components/ui/button";
import { onlineFit } from "@/lib/friday/model-sections";
import { models as engine } from "@/lib/friday/models-engine";
import { useModelsPage } from "../use-models-page";
import { useCatalogScope } from "../catalog-scope";

/** Models found online for the last search, with Install, Refresh and Delete. */
export function FoundOnline() {
  const { state } = useModelsPage();
  const { scope, foundArranged, foundWindow, foundKey, foundStamp, setFoundStamp, setFoundPages } =
    useCatalogScope();
  // Models found online are local models to get: only the Get models list shows them.
  if (scope !== "local") return null;
  if (!(state.discovered.length > 0 || state.discoveryError)) return null;
  return (
    <section
      aria-label="Found online"
      data-found-online=""
      className="rounded-surface border border-border/60 bg-muted/20 p-2"
    >
      <div className="mb-1.5 flex items-center justify-between">
        <span className="label-xs text-muted-foreground">
          {state.discoveryError
            ? state.discoveryError
            : `${foundArranged.shown.length} models found online${
                foundArranged.hidden ? ` (${foundArranged.hidden} too big for this PC hidden)` : ""
              }${
                state.discoveryAt ? ` · ${new Date(state.discoveryAt).toLocaleTimeString()}` : ""
              }`}
        </span>
        {state.discovered.length ? (
          <Button size="sm" variant="ghost" onClick={() => engine.clearDiscovery()}>
            Clear
          </Button>
        ) : null}
      </div>
      {foundWindow.rows[0]?.noRunner ? (
        <p className="mb-1.5 text-meta text-muted-foreground">{foundWindow.rows[0].noRunner}</p>
      ) : null}
      <div className="max-h-56 space-y-1 overflow-y-auto">
        {foundWindow.rows.map((d) => (
          <div
            key={d.id}
            className="flex items-center justify-between gap-2 rounded px-2 py-1 text-xs hover:bg-muted/40"
          >
            <div className="min-w-0">
              <div className="truncate font-medium">{d.name}</div>
              <div className="truncate text-meta text-muted-foreground">
                {d.vendor} · {d.format} · {d.params} · {d.source}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {(() => {
                const fit = onlineFit(d, state.system);
                const kind = fitFromSupport(fit.level);
                return kind ? (
                  <span title={fit.reason}>
                    <ModelChipPill chip={fitChip(kind)} />
                  </span>
                ) : (
                  <span title={fit.reason}>
                    <StatusPill label={fit.level} tone={fit.tone} />
                  </span>
                );
              })()}
              <Badge variant="outline" className="label-xs">
                {d.category}
              </Badge>
              {engine.isDiscoveredInstalled(d) ? (
                <StatusPill label="Installed" tone="primary" />
              ) : null}
              {d.noRunner ? (
                <a
                  href={d.url}
                  target="_blank"
                  rel="noreferrer"
                  title={d.noRunner}
                  className="inline-flex items-center gap-1 rounded-ctl px-2 py-1 text-meta text-primary hover:underline"
                >
                  Official page
                  <ExternalLink className="size-3.5" aria-hidden="true" />
                </a>
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  title={
                    engine.isDiscoveredInstalled(d) ? "Download it again" : "Get it on this PC"
                  }
                  onClick={() => engine.installDiscovered(d)}
                >
                  {engine.isDiscoveredInstalled(d) ? "Refresh" : "Install"}
                </Button>
              )}
              {engine.isDiscoveredInstalled(d) ? (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => engine.removeDiscovered(d)}
                  title="Delete"
                  aria-label={`Delete ${d.name}`}
                >
                  <Trash2 className="size-3.5 text-destructive" />
                </Button>
              ) : null}
            </div>
          </div>
        ))}
        {foundWindow.more ? (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setFoundStamp(foundKey);
              setFoundPages((pages) => (foundStamp === foundKey ? pages + 1 : 2));
            }}
          >
            Show more
          </Button>
        ) : null}
      </div>
    </section>
  );
}
