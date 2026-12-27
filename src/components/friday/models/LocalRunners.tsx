import { Fragment, useEffect, useState } from "react";
import { EmptyState, HudPanel, LoadingState, StatusPill } from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { desktopApi } from "@/lib/friday/desktop";
import {
  entryOf,
  installer,
  isJobActive as isInstallJobActive,
} from "@/lib/friday/installer-engine";
import {
  engineInstallAction,
  launcherLines,
  pinAgeLabel,
  runnerPackage,
} from "@/lib/friday/model-sections";
import {
  engineChips,
  runnerActionsFor,
  withInstallScan,
  type RunnerActionId,
} from "@/lib/friday/models-local";
import { inChainOrder, runnerUse } from "@/lib/friday/runners-view";
import { useInstaller } from "@/lib/friday/use-installer";
import { useRunners } from "@/lib/friday/use-runners";
import runnersFile from "../../../../config/local-runners.json";
import { EngineFacts, ModelToRun } from "./local/EngineFacts";
import { MainRunner } from "./local/MainRunner";
import { MoreEngines, OnnxRunnerTile } from "./local/MoreEngines";
import { useRunnerFlow } from "./local/use-runner-flow";
import { refreshRunnerStatus, useRunnerStatus } from "./local/runner-flow-status";
import { modelsPageClock } from "./use-models-page";

/**
 * Engines and launchers: the runners FRIDAY uses in the order she asks them (llama.cpp first, with what it holds), then
 * every other official launcher, each with the buttons that make sense for its state (Install, Update, Start, Stop), what
 * each model serves, and "More engines" for the runtimes without a tile.
 */
export function LocalRunners() {
  const { phase, status, error, refresh } = useRunnerStatus();
  const flow = useRunnerFlow();
  const tooOld = useRunners().state?.llamacpp.needsUpdate === true;
  // A finished install job changes what is installed: read the runner status again.
  const installerState = useInstaller();
  const finishedInstalls = installerState.jobs.filter(
    (job) => !isInstallJobActive(job.phase),
  ).length;
  useEffect(() => {
    if (finishedInstalls > 0) void refreshRunnerStatus();
  }, [finishedInstalls]);
  const [clicked, setClicked] = useState<Record<string, boolean>>({});
  /** The model each engine will be started with, by engine id. */
  const [toRun, setToRun] = useState<Record<string, string>>({});
  const [releaseNote, setReleaseNote] = useState<Record<string, string>>({});
  const pinLine = pinAgeLabel(runnersFile.checked, modelsPageClock);
  const scanOf = (id: string) => {
    const found = entryOf(runnerPackage(id));
    return found ? installer.statusOf(found) : null;
  };
  const runners = status?.runners.map((row) => withInstallScan(row, scanOf(row.id))) ?? [];
  const chips = engineChips(runnersFile.runners, status ? { runners } : null);
  return (
    <div className="grid gap-4">
      <HudPanel title="Runners" hint="official launchers, started and stopped here with your yes">
        {phase === "loading" && !status ? (
          <LoadingState label="Reading the engines..." rows={2} />
        ) : null}
        {phase === "error" ? (
          <ErrorState
            title="The engine status could not be read."
            error={error}
            onRetry={() => void refresh()}
          />
        ) : null}
        {phase === "offline" ? (
          <p className="mb-2 text-meta text-muted-foreground">
            Preview: engine status is read in the desktop app. The buttons below still show what
            each one does.
          </p>
        ) : null}
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {inChainOrder(runnersFile.runners).map((runner) => {
            const use = runnerUse(runner.id);
            // The main runner picks the model of each turn herself, so there is none to choose before a start.
            const isMain = runner.id === "llamacpp";
            const lines = launcherLines(runner, clicked[runner.id] === true);
            const live = runners.find((row) => row.id === runner.id) ?? null;
            const chip = chips.find((c) => c.id === runner.id);
            const actions = new Set<RunnerActionId>(
              runnerActionsFor(live, Boolean(runnerPackage(runner.id))),
            );
            // FRIDAY installs it herself when the Install Manager has it, whatever the launcher list says about a file.
            const check = runnerPackage(runner.id) ? "You will be asked first" : lines.check;
            const note = flow.notes[runner.id];
            const startModels =
              !isMain && live && actions.has("start") ? (live.startModels ?? []) : [];
            const model = startModels.find((one) => one.path === toRun[runner.id]);
            // The installer store's own row says whether this runner's package has an update (and never offers the
            // same update again once it ran); the tile shows Update for it, with the same two clicks as Install.
            const pkg = runnerPackage(runner.id);
            const entry = pkg ? entryOf(pkg) : undefined;
            const pkgJobActive = installerState.jobs.some(
              (job) => job.pkg === pkg && isInstallJobActive(job.phase),
            );
            // A tile that offers Install (the runner reads as not installed) never offers Update beside it.
            const canUpdate =
              !actions.has("install") &&
              !pkgJobActive &&
              entry !== undefined &&
              ((isMain && tooOld) ||
                engineInstallAction(installer.actionsOf(entry).actions) === "update");
            return (
              <Fragment key={runner.id}>
                <div className="hud-tile min-w-0 rounded-surface px-3 py-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <p className="truncate text-sm font-medium" title={runner.name}>
                      {runner.name}
                    </p>
                    <div className="flex shrink-0 items-center gap-1">
                      {isMain ? <StatusPill label="Main" tone="primary" /> : null}
                      {chip && live ? <StatusPill label={chip.label} tone={chip.tone} /> : null}
                      {isMain ? null : (
                        <Badge variant="outline" className="label-xs">
                          {runner.catalog === "none"
                            ? "Hugging Face or your files"
                            : runner.catalog}
                        </Badge>
                      )}
                    </div>
                  </div>
                  {use ? (
                    <p className="mt-1 text-note text-foreground/80" data-runner-use="">
                      {use}
                    </p>
                  ) : null}
                  <p
                    className="mt-1 truncate text-meta-sm text-muted-foreground"
                    title={lines.source}
                  >
                    {lines.source}
                  </p>
                  <p
                    className="truncate text-note text-muted-foreground"
                    title={runner.catalogNote}
                  >
                    {runner.catalogNote}
                  </p>
                  {isMain ? <MainRunner /> : null}
                  {live && !isMain ? (
                    <p
                      className="mt-1 text-note text-foreground/80"
                      title={live.line}
                      data-runner-state={live.state}
                    >
                      {live.line}
                    </p>
                  ) : null}
                  {note || actions.has("install") || actions.has("download") ? (
                    <p className="mt-1 text-note text-muted-foreground" title={note || check}>
                      {note || check}
                    </p>
                  ) : null}
                  <p
                    className="mt-1 text-note text-muted-foreground"
                    title={releaseNote[runner.id] || pinLine}
                  >
                    {releaseNote[runner.id] || pinLine}
                  </p>
                  {startModels.length > 1 ? (
                    <ModelToRun
                      engineName={runner.name}
                      choices={startModels}
                      value={model?.path ?? ""}
                      onChange={(path) => setToRun((prev) => ({ ...prev, [runner.id]: path }))}
                    />
                  ) : null}
                  <div className="mt-2 flex flex-wrap gap-1">
                    {actions.has("download") ? (
                      <Button
                        size="sm"
                        variant="outline"
                        aria-label={`Download ${runner.name}`}
                        title={`Opens ${runner.officialPage}`}
                        onClick={() => {
                          const open = desktopApi()?.openExternalUrl;
                          flow.note(
                            runner.id,
                            open
                              ? `Its official page is open. Install ${runner.name} from there, then press Detect models.`
                              : `Get it from ${runner.officialPage}`,
                          );
                          void open?.(runner.officialPage);
                        }}
                      >
                        Download
                      </Button>
                    ) : null}
                    {actions.has("check") ? (
                      <Button
                        size="sm"
                        variant="outline"
                        aria-label={`Check for update: ${runner.name}`}
                        onClick={() => {
                          const api = desktopApi();
                          if (!api?.checkLauncherRelease) {
                            setReleaseNote((prev) => ({
                              ...prev,
                              [runner.id]: `${pinLine} · check for update runs in the desktop app`,
                            }));
                            return;
                          }
                          void api
                            .checkLauncherRelease(runner.id)
                            .then((row) =>
                              setReleaseNote((prev) => ({
                                ...prev,
                                [runner.id]: row?.label || pinLine,
                              })),
                            )
                            .catch(() =>
                              setReleaseNote((prev) => ({
                                ...prev,
                                [runner.id]: `${pinLine} · the check did not connect`,
                              })),
                            );
                        }}
                      >
                        Check for update
                      </Button>
                    ) : null}
                    {actions.has("install") ? (
                      <Button
                        size="sm"
                        variant="outline"
                        aria-label={`Install ${runner.name}`}
                        title={check}
                        disabled={pkgJobActive}
                        onClick={() => {
                          setClicked((prev) => ({ ...prev, [runner.id]: true }));
                          flow.install(runner);
                        }}
                      >
                        {flow.confirmingInstall(runner.id) ? "Confirm install" : "Install"}
                      </Button>
                    ) : null}
                    {canUpdate ? (
                      <Button
                        size="sm"
                        variant="outline"
                        aria-label={`Update ${runner.name}`}
                        onClick={() => flow.install(runner, "update")}
                      >
                        {flow.confirmingUpdate(runner.id) ? "Confirm update" : "Update"}
                      </Button>
                    ) : null}
                    {actions.has("start") ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={`Start ${runner.name}`}
                        disabled={flow.busy === runner.id || (live?.needsModel === true && !model)}
                        title={
                          live?.needsModel && !model ? "Choose the model to run first" : undefined
                        }
                        onClick={() => flow.start(runner, model)}
                      >
                        {flow.confirmingStart(runner.id) ? "Confirm start" : "Start"}
                      </Button>
                    ) : null}
                    {actions.has("stop") ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={`Stop ${runner.name}`}
                        disabled={flow.busy === runner.id}
                        onClick={() => flow.stop(runner)}
                      >
                        {flow.confirmingStop(runner.id) ? "Confirm stop" : "Stop"}
                      </Button>
                    ) : null}
                    {actions.has("open") ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={`Open ${runner.name}`}
                        onClick={() => desktopApi()?.openExternalUrl?.(runner.officialPage)}
                      >
                        Open
                      </Button>
                    ) : null}
                    {actions.has("uninstall") ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={`Uninstall help for ${runner.name}`}
                        onClick={() => flow.note(runner.id, runner.uninstallHint)}
                      >
                        Uninstall help
                      </Button>
                    ) : null}
                  </div>
                  <EngineFacts engineId={runner.id} />
                </div>
                {runner.id === "ollama" ? <OnnxRunnerTile flow={flow} /> : null}
              </Fragment>
            );
          })}
        </div>
        {status?.models.length ? (
          <ul className="mt-3 space-y-1" aria-label="Local model status">
            {status.models.map((row) => (
              <li
                key={row.id}
                className="text-note text-muted-foreground"
                data-model-state={row.state}
              >
                {row.line}
              </li>
            ))}
          </ul>
        ) : phase === "ready" ? (
          <EmptyState
            title="No local model is reported yet."
            hint="Install a model, or start an engine."
          />
        ) : null}
      </HudPanel>
      <MoreEngines />
      <HudPanel title="Curated library" hint="official page plus a manual import">
        <ul className="space-y-1.5">
          {runnersFile.curated.map((row) => (
            <li key={row.id} className="flex items-center justify-between gap-2">
              <p className="truncate text-sm" title={row.name}>
                {row.name}
              </p>
              <Button
                size="sm"
                variant="ghost"
                aria-label={`Official page: ${row.name}`}
                onClick={() => desktopApi()?.openExternalUrl?.(row.officialPage)}
              >
                Official page
              </Button>
            </li>
          ))}
        </ul>
      </HudPanel>
    </div>
  );
}
