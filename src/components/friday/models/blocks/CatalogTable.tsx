import { Download, ExternalLink, Gauge, Play, Square, Trash2 } from "lucide-react";
import { KeepLoadedButton } from "@/components/friday/ModelResidencyControls";
import { DataTable, StatusPill, toneForStatus } from "@/components/friday/ui";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { modelSourceLine } from "@/lib/friday/knowledge-age";
import { checkSupport, providerById } from "@/lib/friday/model-catalog";
import { modalityOf } from "@/lib/friday/model-sections";
import { sourceCount } from "@/lib/friday/model-sources";
import { formatGb, isJobActive, models as engine } from "@/lib/friday/models-engine";
import { modelsPageClock, useModelsPage } from "../use-models-page";
import { useCatalogScope } from "../catalog-scope";

/** The catalogue table (or the installed list) with its row actions and Show more. */
export function CatalogTable() {
  const { state, statuses } = useModelsPage();
  const { catalogWindow, catalogKey, catalogStamp, setCatalogStamp, setCatalogPages } =
    useCatalogScope();
  return (
    <>
      <DataTable
        columns={["Model", "Provider", "Type", "Size / Ctx", "Support", "Status", "Actions"]}
        rows={catalogWindow.rows.map((m) => {
          const status = statuses.get(m.id)!;
          const support = checkSupport(m, state.system);
          const runtime = state.runtimes[m.id];
          const busy = state.jobs.some((j) => j.modelId === m.id && isJobActive(j.phase));
          return [
            <div key="n" className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="truncate font-medium">{m.name}</span>
                {m.caps.includes("vision") ? (
                  <Badge variant="outline" className="label-xs">
                    vision
                  </Badge>
                ) : null}
                {m.caps.includes("tools") ? (
                  <Badge variant="outline" className="label-xs">
                    tools
                  </Badge>
                ) : null}
              </div>
              <p className="truncate text-meta-sm text-muted-foreground">
                {m.params} · {m.quant} · {m.format} · {m.license}
                {m.kind === "local" ? ` · ${sourceCount(m.id)} download source(s)` : ""}
              </p>
              <p className="truncate text-note-sm text-muted-foreground">
                {modelSourceLine(m, modelsPageClock)}
              </p>
            </div>,
            <span key="p" className="text-meta text-muted-foreground">
              {providerById.get(m.provider)?.name}
            </span>,
            <span key="c" className="text-meta text-muted-foreground">
              {m.category}
              <span className="block text-meta-sm" title="input → output">
                {modalityOf(m).label}
              </span>
            </span>,
            <span key="s" className="text-meta text-muted-foreground">
              {m.kind === "cloud" ? "hosted" : formatGb(m.sizeGb)} · {m.ctxK}k
            </span>,
            <span key="sup" title={support.reason}>
              <StatusPill label={support.level} tone={support.tone} />
            </span>,
            <span key="st" className="flex items-center gap-1.5">
              <StatusPill
                label={status}
                tone={toneForStatus(
                  status === "Installed" || status === "Connected" ? "ready" : status,
                )}
              />
              {runtime ? (
                <StatusPill
                  label={runtime.state}
                  tone={runtime.state === "Running" ? "accent" : "primary"}
                />
              ) : null}
            </span>,
            <div key="a" className="flex items-center gap-1">
              {m.kind === "local" && status !== "Installed" ? (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => engine.install(m.id)}
                >
                  <Download className="size-3.5" />
                  {status === "Update available" ? "Update" : "Download"}
                </Button>
              ) : null}
              {m.kind === "local" && state.installed[m.id] ? (
                <KeepLoadedButton modelId={m.id} name={m.name} />
              ) : null}
              {runtime ? (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => engine.unload(m.id)}
                  title="Unload"
                >
                  <Square className="size-3.5" />
                </Button>
              ) : (
                <Button size="sm" variant="ghost" onClick={() => engine.load(m.id)} title="Load">
                  <Play className="size-3.5" />
                </Button>
              )}
              <Button
                size="sm"
                variant="ghost"
                onClick={() => engine.benchmark(m.id)}
                title="Benchmark"
              >
                <Gauge className="size-3.5" />
              </Button>
              {m.kind === "local" && state.installed[m.id] ? (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => engine.remove(m.id)}
                  title="Delete"
                >
                  <Trash2 className="size-3.5 text-destructive" />
                </Button>
              ) : null}
              <a
                href={m.url}
                target="_blank"
                rel="noreferrer"
                className="grid size-8 place-items-center rounded-ctl text-muted-foreground hover:text-primary"
                title="Official source"
              >
                <ExternalLink className="size-3.5" />
              </a>
            </div>,
          ];
        })}
      />
      {catalogWindow.more ? (
        <Button
          size="sm"
          variant="ghost"
          className="mt-2"
          onClick={() => {
            setCatalogStamp(catalogKey);
            setCatalogPages((pages) => (catalogStamp === catalogKey ? pages + 1 : 2));
          }}
        >
          Show more
        </Button>
      ) : null}
    </>
  );
}
