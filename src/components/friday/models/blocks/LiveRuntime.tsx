import { Square } from "lucide-react";
import { IdleReleaseTabs, KeepLoadedButton } from "@/components/friday/ModelResidencyControls";
import { EmptyState, HudPanel, MetricBar, StatusPill } from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import { Button } from "@/components/ui/button";
import { useKeepLoaded, useRuntimeStatus } from "@/lib/friday/capability-runtime";
import { modelByTag, registryTag } from "@/lib/friday/model-catalog";
import { models as engine } from "@/lib/friday/models-engine";
import { loadedRows, memoryBars, type ResidentRow } from "@/lib/friday/models-local";
import { fridayGpuUse } from "@/lib/friday/pc-status";
import { runnerRowOf } from "@/lib/friday/runners-view";
import { GPU_COMPUTE_ROLES, useSystemSample } from "@/lib/friday/use-live-metrics";
import { useRunners } from "@/lib/friday/use-runners";
import { EngineChips } from "../local/EngineChips";
import { refreshLoaded } from "../local/local-actions";
import { useModelsPage } from "../use-models-page";

const normalTag = (id: string) =>
  String(id ?? "")
    .trim()
    .toLowerCase()
    .replace(/:latest$/, "");

/** What the governor holds that is no chat model, in the owner's words. */
const RESIDENT_NAMES: Record<string, string> = { "speech-worker": "Speech engine (hears you)" };

/** The governor lists a resident model by engine tag; the page knows it by catalogue id. */
function matchResident(id: string, resident: readonly ResidentRow[]): ResidentRow | null {
  const spec = engine.specOf(id);
  const tag = spec ? registryTag(spec) : null;
  return (
    resident.find(
      (row) =>
        normalTag(row.id) === normalTag(id) ||
        (tag !== null && normalTag(row.id) === normalTag(tag)),
    ) ?? null
  );
}

/**
 * Block "runtime" (Local): what is loaded on this PC right now. The engines row comes first (state and a quick
 * Start), then every loaded model with its size, where it sits (GPU or CPU), context and idle timer, and Unload and Keep
 * loaded. Short, Normal and Long set how long an idle model stays. VRAM and storage bars close the block; a bar says
 * "estimate" when the numbers are the preview's and not read from this PC.
 */
export function LiveRuntime() {
  const { state, counts, vramUsed } = useModelsPage();
  const runtime = useRuntimeStatus();
  const keep = useKeepLoaded();
  const runners = useRunners().state;
  // What of FRIDAY's really sits on the graphics card now (chat runner, speech, kernel), measured by the Windows GPU
  // counters through the one shared sampler: the honest answer to "is chat on the GPU".
  const sample = useSystemSample();
  const counted = Boolean(sample?.gpu.available && sample.gpu.source?.includes("counters"));
  const onCard = fridayGpuUse(
    (sample?.gpu.processes ?? []).filter((p) => GPU_COMPUTE_ROLES.has(p.role)),
  );
  const resident = (runtime.status?.resident ?? []) as readonly ResidentRow[];
  const rows = loadedRows({
    runtimes: Object.values(state.runtimes),
    resident,
    keptIds: keep.ids,
    nameOf: (id) => engine.specOf(id)?.name ?? RESIDENT_NAMES[id] ?? id,
    ctxOf: (id) => engine.specOf(id)?.ctxK ?? 0,
    servedOf: (id) => {
      const spec = engine.specOf(id);
      return runnerRowOf(runners, spec ? (registryTag(spec) ?? spec.engineTag) : id);
    },
    matchResident,
    isKnownResident: (row) =>
      modelByTag(row.id) !== null ||
      state.ownSpecs.some((spec) => normalTag(spec.engineTag ?? "") === normalTag(row.id)),
  });
  const loaded = rows.filter((row) => engine.specOf(row.id)).length;
  const others = rows.length - loaded;
  const preview = state.bridge !== "desktop";
  const estimate = preview || !state.system.probedAt;
  const bars = memoryBars({
    vramUsedGb: vramUsed,
    vramTotalGb: state.system.vramGb,
    gpu: state.system.gpu,
    storageGb: counts.diskGb,
    diskFreeGb: state.system.diskFreeGb,
  });

  return (
    <HudPanel
      title="Live Runtime"
      hint={`${loaded} loaded${others ? `, ${others} other in memory` : ""}`}
      actions={<IdleReleaseTabs />}
      bodyClassName="@container space-y-3"
    >
      <EngineChips />
      <div role="region" aria-label="Loaded models — live telemetry" className="space-y-3">
        {runtime.phase === "error" && rows.length === 0 ? (
          <ErrorState
            title="What is loaded could not be read"
            error={runtime.error}
            onRetry={() => void runtime.refresh()}
          />
        ) : rows.length === 0 ? (
          <EmptyState
            title="Nothing is loaded."
            hint={
              runtime.phase === "loading"
                ? "Reading what is loaded…"
                : "FRIDAY loads a model when a turn needs it."
            }
          />
        ) : (
          <ul
            aria-label="Loaded models"
            className="hud-tile divide-y divide-border/60 rounded-surface"
          >
            {rows.map((row) => (
              <li
                key={row.id}
                data-loaded-model={row.id}
                className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-3 py-2.5 @3xl:grid-cols-[minmax(0,1fr)_5rem_6rem_6rem_9rem_auto]"
              >
                <span className="min-w-0 truncate font-medium" title={row.name}>
                  {row.name}
                  {row.runner ? (
                    <span className="ml-2 text-meta-sm font-normal text-muted-foreground">
                      {row.runner}
                    </span>
                  ) : null}
                </span>
                <span className="text-meta text-muted-foreground">{row.size}</span>
                <span>{row.device ? <StatusPill label={row.device} tone="primary" /> : null}</span>
                <span className="text-meta text-muted-foreground">{row.ctx}</span>
                <span className="text-meta text-muted-foreground">{row.idle}</span>
                <span className="flex items-center justify-end gap-1.5">
                  {engine.specOf(row.id) ? (
                    <>
                      <Button
                        size="sm"
                        variant="outline"
                        aria-label={`Unload: ${row.name}`}
                        onClick={() => {
                          engine.unload(row.id);
                          refreshLoaded();
                        }}
                      >
                        <Square className="size-3.5" aria-hidden="true" />
                        Unload
                      </Button>
                      <KeepLoadedButton modelId={row.id} name={row.name} labelled />
                    </>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        )}
        {onCard.length || counted ? (
          <div
            className="flex flex-wrap items-center gap-1.5 text-meta text-muted-foreground"
            aria-label="FRIDAY on the graphics card now"
          >
            <span>On the graphics card now:</span>
            {onCard.length ? (
              onCard.map((line) => <StatusPill key={line} label={line} tone="primary" />)
            ) : (
              <span>no model or speech (measured)</span>
            )}
          </div>
        ) : null}
        <div className="grid gap-4 md:grid-cols-2">
          {bars.vram ? (
            <MetricBar
              label="VRAM in use"
              value={bars.vram.percent}
              detail={bars.vram.detail}
              tone="primary"
            />
          ) : (
            <p className="text-meta text-muted-foreground">
              VRAM in use: unknown until the PC is checked.
            </p>
          )}
          {bars.storage ? (
            <MetricBar
              label="Model storage"
              value={bars.storage.percent}
              detail={bars.storage.detail}
              tone="primary"
            />
          ) : (
            <p className="text-meta text-muted-foreground">
              Model storage: free disk is not known yet.
            </p>
          )}
        </div>
        {estimate ? (
          <p className="flex items-center gap-2 text-meta-sm text-muted-foreground">
            <StatusPill label="estimate" tone="muted" />
            {preview
              ? "Preview mode: these numbers are estimates until the desktop app reads them."
              : "Check system reads the real numbers."}
          </p>
        ) : null}
      </div>
    </HudPanel>
  );
}
