import { useEffect, useState } from "react";
import { HudPanel } from "@/components/friday/ui";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { desktopApi, type LocalModelStatus } from "@/lib/friday/desktop";
import { installer, isJobActive as isInstallJobActive } from "@/lib/friday/installer-engine";
import { launcherLines, pinAgeLabel, runnerPackage } from "@/lib/friday/model-sections";
import { useInstaller } from "@/lib/friday/use-installer";
import runnersFile from "../../../../config/local-runners.json";
import { ComfyPanel } from "./ComfyPanel";
import { modelsPageClock } from "./use-models-page";

export function LocalRunners({ comfy = true }: { comfy?: boolean } = {}) {
  const [status, setStatus] = useState<LocalModelStatus | null>(null);
  const [confirming, setConfirming] = useState<string>("");
  const [installing, setInstalling] = useState<string>("");
  const [starting, setStarting] = useState<string>("");
  const refreshStatus = () => {
    const api = desktopApi();
    if (!api?.localModelStatus) return;
    // A failed read keeps the status the page already shows.
    api
      .localModelStatus()
      .then((row) => setStatus(row))
      .catch(() => undefined);
  };
  useEffect(refreshStatus, []);
  // A finished install job changes what is installed: read the runner status again.
  const finishedInstalls = useInstaller().jobs.filter(
    (job) => !isInstallJobActive(job.phase),
  ).length;
  useEffect(refreshStatus, [finishedInstalls]);
  const [clicked, setClicked] = useState<Record<string, boolean>>({});
  const [note, setNote] = useState<Record<string, string>>({});
  const [releaseNote, setReleaseNote] = useState<Record<string, string>>({});
  const pinLine = pinAgeLabel(runnersFile.checked, modelsPageClock);
  return (
    <div className="grid gap-4">
      <HudPanel title="Runners" hint="official launchers, not started from here">
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {runnersFile.runners.map((runner) => {
            const lines = launcherLines(runner, clicked[runner.id] === true);
            return (
              <div key={runner.id} className="hud-tile min-w-0 rounded-surface px-3 py-2.5">
                <div className="flex items-center justify-between gap-2">
                  <p className="truncate text-sm font-medium" title={runner.name}>
                    {runner.name}
                  </p>
                  <Badge variant="outline" className="label-xs">
                    {runner.catalog === "none" ? "no catalog" : runner.catalog}
                  </Badge>
                </div>
                <p
                  className="mt-1 truncate text-meta-sm text-muted-foreground"
                  title={lines.source}
                >
                  {lines.source}
                </p>
                <p className="truncate text-note text-muted-foreground" title={runner.catalogNote}>
                  {runner.catalogNote}
                </p>
                {(() => {
                  const live = status?.runners.find((row) => row.id === runner.id);
                  return live ? (
                    <p
                      className="mt-1 text-note text-foreground/80"
                      title={live.line}
                      data-runner-state={live.state}
                    >
                      {live.line}
                    </p>
                  ) : null;
                })()}
                <p
                  className="mt-1 text-note text-muted-foreground"
                  title={note[runner.id] || lines.check}
                >
                  {note[runner.id] || lines.check}
                </p>
                <p
                  className="mt-1 text-note text-muted-foreground"
                  title={releaseNote[runner.id] || pinLine}
                >
                  {releaseNote[runner.id] || pinLine}
                </p>
                <div className="mt-2 flex flex-wrap gap-1">
                  <Button
                    size="sm"
                    variant="outline"
                    aria-label={`Download ${runner.name}`}
                    onClick={() =>
                      setNote((prev) => ({
                        ...prev,
                        [runner.id]: `${lines.source} · ${lines.size || "size not pinned"} · ${lines.check}`,
                      }))
                    }
                  >
                    Download
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    aria-label={`Check ${runner.name} for a newer official release`}
                    onClick={() => {
                      const api = desktopApi();
                      if (!api?.checkLauncherRelease) {
                        setReleaseNote((prev) => ({
                          ...prev,
                          [runner.id]: `${pinLine} · check for update runs in the desktop app`,
                        }));
                        return;
                      }
                      void api.checkLauncherRelease(runner.id).then((row) => {
                        setReleaseNote((prev) => ({
                          ...prev,
                          [runner.id]: row?.label || pinLine,
                        }));
                      });
                    }}
                  >
                    Check for update
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    aria-label={`Install ${runner.name}`}
                    title={launcherLines(runner, true).check}
                    onClick={() => {
                      setClicked((prev) => ({ ...prev, [runner.id]: true }));
                      const pkg = runnerPackage(runner.id);
                      if (!pkg) {
                        setNote((prev) => ({
                          ...prev,
                          [runner.id]: `${runner.name} installs from its official page: ${runner.officialPage}`,
                        }));
                        return;
                      }
                      if (installing !== runner.id) {
                        setInstalling(runner.id);
                        setNote((prev) => ({
                          ...prev,
                          [runner.id]: `FRIDAY will download ${runner.name} from its official source and install it through the Install Manager. Click Install again to allow it.`,
                        }));
                        return;
                      }
                      setInstalling("");
                      const job = installer.enqueue(pkg, "install");
                      setNote((prev) => ({
                        ...prev,
                        [runner.id]: job
                          ? `Installing ${runner.name}. Progress is in the Install Manager; the status above updates when it finishes.`
                          : `${runner.name} could not be queued.`,
                      }));
                    }}
                  >
                    {installing === runner.id ? "Confirm install" : "Install"}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`Start ${runner.name}`}
                    disabled={starting === runner.id}
                    onClick={() => {
                      const api = desktopApi();
                      if (!api?.startModelEngine) {
                        setNote((prev) => ({
                          ...prev,
                          [runner.id]: "Start runs in the desktop app on this PC.",
                        }));
                        return;
                      }
                      if (confirming !== runner.id) {
                        setConfirming(runner.id);
                        setNote((prev) => ({
                          ...prev,
                          [runner.id]: `FRIDAY will launch ${runner.name} on this PC. Click Start again to allow it.`,
                        }));
                        return;
                      }
                      setConfirming("");
                      setStarting(runner.id);
                      setNote((prev) => ({ ...prev, [runner.id]: `Starting ${runner.name}…` }));
                      void api
                        .startModelEngine(runner.id)
                        .then((result) =>
                          setNote((prev) => ({
                            ...prev,
                            [runner.id]: result.ok
                              ? `${runner.name} is running. Its models are now routable.`
                              : `failed: ${result.error || "it did not start"}`,
                          })),
                        )
                        .finally(() => {
                          setStarting("");
                          refreshStatus();
                        });
                    }}
                  >
                    {confirming === runner.id ? "Confirm start" : "Start"}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`Stop ${runner.name}`}
                    onClick={() => setNote((prev) => ({ ...prev, [runner.id]: runner.stopHint }))}
                  >
                    Stop
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`Open ${runner.name}`}
                    onClick={() => desktopApi()?.openExternalUrl?.(runner.officialPage)}
                  >
                    Open
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`Uninstall help for ${runner.name}`}
                    onClick={() =>
                      setNote((prev) => ({ ...prev, [runner.id]: runner.uninstallHint }))
                    }
                  >
                    Uninstall help
                  </Button>
                </div>
              </div>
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
        ) : null}
      </HudPanel>
      {comfy ? <ComfyPanel /> : null}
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
                aria-label={`Open ${row.name}`}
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
