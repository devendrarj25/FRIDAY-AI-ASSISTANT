import { useState } from "react";
import { EmptyState, HudPanel, StatusPill } from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import { Button } from "@/components/ui/button";
import type { CatalogStatus } from "@/lib/friday/catalog";
import { desktopApi, type EngineStatus } from "@/lib/friday/desktop";
import { entryOf, installer, isJobActive } from "@/lib/friday/installer-engine";
import {
  engineInstallAction,
  moreEngineRows,
  type MoreEngineRow,
} from "@/lib/friday/model-sections";
import { runnerUse, TILE_OF_ITS_OWN } from "@/lib/friday/runners-view";
import { useInstaller } from "@/lib/friday/use-installer";
import runnersFile from "../../../../../config/local-runners.json";
import { useEngineList } from "./engine-list-status";
import { EngineFacts, ModelToRun } from "./EngineFacts";
import { useRunnerFlow, type FlowRunner } from "./use-runner-flow";

const TILE_IDS = runnersFile.runners.map((runner) => runner.id);

const STATUS_TONE: Record<CatalogStatus, "accent" | "warning" | "muted"> = {
  "Up to date": "accent",
  "Update available": "warning",
  "Not installed": "muted",
  Unknown: "muted",
};

/**
 * Engines and launchers > More engines: every runtime the Models page owns that has no launcher tile (vLLM, LocalAI,
 * llama-cpp-python, FRIDAY Core, the Hugging Face CLI ...), with its installed state from the one installer store, the
 * engine's live state from the desktop, and Install, Update, Start and Stop through the same two-click flow as the
 * tiles. Nothing runs on the first click; the second is the owner's OK and goes with the job.
 */
export function MoreEngines() {
  const state = useInstaller();
  const engines = useEngineList();
  const flow = useRunnerFlow();
  // FRIDAY Core has a panel of its own under this one, with its switch, and the runners stand together above.
  const rows = moreEngineRows(installer.modelEntries(), TILE_IDS, engines.engines ?? []).filter(
    (row) => row.pkg !== "friday-core" && row.engineId !== TILE_OF_ITS_OWN,
  );
  return (
    <HudPanel
      title="More engines"
      hint="runtimes without a launcher tile, installed, updated and started here with your yes"
    >
      {engines.phase === "loading" && !engines.engines ? (
        <p role="status" className="mb-2 text-meta text-muted-foreground">
          Reading the engines…
        </p>
      ) : null}
      {engines.phase === "error" ? (
        <ErrorState
          title="The engines could not be read."
          error={engines.error}
          onRetry={() => void engines.refresh()}
        />
      ) : null}
      {engines.phase === "offline" ? (
        <p className="mb-2 text-meta text-muted-foreground">
          Preview: whether an engine runs is read in the desktop app. Install and Update here run on
          this PC only in the desktop app.
        </p>
      ) : null}
      {rows.length === 0 ? (
        <EmptyState
          title="Every engine has its own tile above."
          hint="Runtimes without a launcher show here."
        />
      ) : (
        <ul aria-label="More engines" className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {rows.map((row) => (
            <MoreEngineTile
              key={row.key}
              row={row}
              live={engines.engines?.find((item) => item.id === row.engineId) ?? null}
              jobActive={state.jobs.some((job) => job.pkg === row.pkg && isJobActive(job.phase))}
              scanning={state.scanning}
              flow={flow}
            />
          ))}
        </ul>
      )}
    </HudPanel>
  );
}

/** The ONNX runner among the runners of the order: installed like a package, started by FRIDAY with its model. */
export function OnnxRunnerTile({ flow }: { flow: ReturnType<typeof useRunnerFlow> }) {
  const state = useInstaller();
  const engines = useEngineList().engines;
  const row = moreEngineRows(installer.modelEntries(), TILE_IDS).find(
    (one) => one.engineId === TILE_OF_ITS_OWN,
  );
  if (!row) return null;
  return (
    <MoreEngineTile
      as="div"
      row={row}
      use={runnerUse(TILE_OF_ITS_OWN)}
      live={engines?.find((item) => item.id === TILE_OF_ITS_OWN) ?? null}
      jobActive={state.jobs.some((job) => job.pkg === row.pkg && isJobActive(job.phase))}
      scanning={state.scanning}
      flow={flow}
    />
  );
}

function MoreEngineTile({
  as: Tile = "li",
  row,
  use = "",
  live,
  jobActive,
  scanning,
  flow,
}: {
  as?: "li" | "div";
  row: MoreEngineRow;
  /** What it is for, when it is one of the runners FRIDAY uses. */
  use?: string;
  live: EngineStatus | null;
  jobActive: boolean;
  scanning: boolean;
  flow: ReturnType<typeof useRunnerFlow>;
}) {
  const [path, setPath] = useState("");
  const startModels = live && !live.running ? (live.startModels ?? []) : [];
  const model = startModels.find((one) => one.path === path);
  const entry = row.pkg ? entryOf(row.pkg) : undefined;
  const status = entry ? installer.statusOf(entry) : null;
  const rowActions = entry ? installer.actionsOf(entry) : { actions: [], note: null };
  const action = jobActive ? null : engineInstallAction(rowActions.actions);
  const id = row.engineId ?? row.key;
  const runner: FlowRunner = {
    id,
    name: row.name,
    officialPage: entry?.url ?? "",
    stopHint: live?.hint ?? "",
    pkg: row.pkg,
  };
  const installed = entry ? installer.installedVersion(entry.pkg) : null;
  const missing =
    live?.running !== true &&
    (live?.installed === false || (status === "Not installed" && !live?.canStart));
  const liveLine = missing
    ? "Not on this PC yet."
    : live
      ? live.running
        ? `Running${live.hint && !live.canStop ? ` · ${live.hint}` : ""}`
        : live.canStart
          ? "Stopped, ready to start"
          : live.needsModel
            ? "Stopped. Choose the model to run, then start it."
            : live.hint || "Not running"
      : "";
  const note = flow.notes[id];
  return (
    <Tile
      className="hud-tile min-w-0 rounded-surface px-3 py-2.5"
      data-more-engine={row.key}
      data-engine-running={live ? String(live.running) : undefined}
    >
      <div className="flex items-center justify-between gap-2">
        <p className="truncate text-sm font-medium" title={row.name}>
          {row.name}
        </p>
        <div className="flex shrink-0 items-center gap-1">
          {live?.running ? <StatusPill label="Running" tone="primary" /> : null}
          {status ? <StatusPill label={status} tone={STATUS_TONE[status]} /> : null}
        </div>
      </div>
      {use ? (
        <p className="mt-1 text-note text-foreground/80" data-runner-use="">
          {use}
        </p>
      ) : null}
      {entry ? (
        <p className="mt-1 truncate text-meta-sm text-muted-foreground" title={entry.source}>
          {entry.source}
          {installed ? ` · ${installed}` : ""}
        </p>
      ) : null}
      {liveLine ? (
        <p className="mt-1 text-note text-foreground/80" title={liveLine}>
          {liveLine}
        </p>
      ) : null}
      {note || rowActions.note || jobActive ? (
        <p className="mt-1 text-note text-muted-foreground">
          {note || (jobActive ? "In the Install Manager queue." : rowActions.note)}
        </p>
      ) : null}
      {startModels.length > 1 ? (
        <ModelToRun
          engineName={row.name}
          choices={startModels}
          value={model?.path ?? ""}
          onChange={setPath}
        />
      ) : null}
      <div className="mt-2 flex flex-wrap gap-1">
        {action === "install" ? (
          <Button
            size="sm"
            variant="outline"
            aria-label={`Install ${row.name}`}
            onClick={() => flow.install(runner, "install")}
          >
            {flow.confirmingInstall(id) ? "Confirm install" : "Install"}
          </Button>
        ) : null}
        {action === "update" ? (
          <Button
            size="sm"
            variant="outline"
            aria-label={`Update ${row.name}`}
            onClick={() => flow.install(runner, "update")}
          >
            {flow.confirmingUpdate(id) ? "Confirm update" : "Update"}
          </Button>
        ) : null}
        {rowActions.actions.includes("scan") ? (
          <Button
            size="sm"
            variant="outline"
            aria-label={`Scan for ${row.name}`}
            disabled={scanning}
            onClick={() => installer.scanAll()}
          >
            Scan
          </Button>
        ) : null}
        {row.engineId && live && !live.running && (live.canStart || live.needsModel) ? (
          <Button
            size="sm"
            variant="ghost"
            aria-label={`Start ${row.name}`}
            disabled={flow.busy === id || (live.needsModel === true && !model)}
            title={live.needsModel && !model ? "Choose the model to run first" : undefined}
            onClick={() => flow.start(runner, model)}
          >
            {flow.confirmingStart(id) ? "Confirm start" : "Start"}
          </Button>
        ) : null}
        {row.engineId && live?.running && live.canStop ? (
          <Button
            size="sm"
            variant="ghost"
            aria-label={`Stop ${row.name}`}
            disabled={flow.busy === id}
            onClick={() => flow.stop(runner)}
          >
            {flow.confirmingStop(id) ? "Confirm stop" : "Stop"}
          </Button>
        ) : null}
        {entry?.url ? (
          <Button
            size="sm"
            variant="ghost"
            aria-label={`Official page: ${row.name}`}
            onClick={() => desktopApi()?.openExternalUrl?.(entry.url)}
          >
            Official page
          </Button>
        ) : null}
      </div>
      {row.engineId ? <EngineFacts engineId={row.engineId} /> : null}
    </Tile>
  );
}
