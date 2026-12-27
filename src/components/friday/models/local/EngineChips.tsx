import { useState } from "react";
import { Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import { entryOf, installer } from "@/lib/friday/installer-engine";
import { runnerPackage } from "@/lib/friday/model-sections";
import { engineChips, withInstallScan, type EngineChipTone } from "@/lib/friday/models-local";
import { inChainOrder } from "@/lib/friday/runners-view";
import { useInstaller } from "@/lib/friday/use-installer";
import { cn } from "@/lib/utils";
import { useModelsJump } from "../use-models-jump";
import { useRunnerFlow, type Runner } from "./use-runner-flow";
import { useRunnerStatus } from "./runner-flow-status";
import runnersFile from "../../../../../config/local-runners.json";

const DOT: Record<EngineChipTone, string> = {
  accent: "bg-accent",
  primary: "bg-primary",
  warning: "bg-warning",
  destructive: "bg-destructive",
  muted: "bg-muted-foreground",
};

/** How many engine chips show before "+N more". */
const SHOWN = 3;

/**
 * The engines row of Live Runtime: one chip per launcher in config/local-runners.json with its real state, a quick Start on
 * a stopped one (the same two-click handler as Engines and launchers), and the way to the full list. It adds no engine of
 * its own and starts nothing without the second click.
 */
export function EngineChips() {
  const jump = useModelsJump();
  const runners = useRunnerStatus();
  const flow = useRunnerFlow();
  const [all, setAll] = useState(false);
  useInstaller();
  const live = runners.status?.runners.map((row) => {
    const entry = entryOf(runnerPackage(row.id));
    return withInstallScan(row, entry ? installer.statusOf(entry) : null);
  });
  const chips = engineChips(inChainOrder(runnersFile.runners), live ? { runners: live } : null);
  const shown = all ? chips : chips.slice(0, SHOWN);
  const hidden = chips.length - shown.length;
  const noteLine = chips.map((chip) => flow.notes[chip.id]).find(Boolean);

  return (
    <div className="space-y-1.5" data-engine-chips="">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-meta text-muted-foreground">Engines</span>
        {runners.phase === "loading" ? (
          <span role="status" className="text-meta text-muted-foreground">
            Reading the engines…
          </span>
        ) : runners.phase === "offline" ? (
          <span role="status" className="text-meta text-muted-foreground">
            Engine status is reported by the FRIDAY desktop app.
          </span>
        ) : (
          shown.map((chip) => {
            const runner = runnersFile.runners.find((item) => item.id === chip.id) as Runner;
            return (
              <span
                key={chip.id}
                data-engine={chip.id}
                data-engine-state={chip.label}
                className="hud-tile inline-flex items-center gap-2 rounded-full px-3 py-1 text-meta"
              >
                <span aria-hidden="true" className={cn("size-2 rounded-full", DOT[chip.tone])} />
                <span className="font-medium text-foreground">{chip.name}</span>
                <span className="text-muted-foreground">{chip.label}</span>
                {chip.canStart &&
                !runners.status?.runners.some((row) => row.id === chip.id && row.needsModel) ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-6 px-2"
                    aria-label={`Start ${chip.name}`}
                    disabled={flow.busy === chip.id}
                    onClick={() => flow.start(runner)}
                  >
                    <Play className="size-3" aria-hidden="true" />
                    {flow.confirmingStart(chip.id) ? "Confirm start" : "Start"}
                  </Button>
                ) : null}
              </span>
            );
          })
        )}
        {runners.phase === "ready" || runners.phase === "error" ? (
          hidden > 0 ? (
            <Button size="sm" variant="outline" onClick={() => setAll(true)}>
              +{hidden} more
            </Button>
          ) : all && chips.length > SHOWN ? (
            <Button size="sm" variant="ghost" onClick={() => setAll(false)}>
              Show fewer
            </Button>
          ) : null
        ) : null}
        <Button
          size="sm"
          variant="outline"
          className="ml-auto"
          onClick={() => jump({ section: "local", open: "engines" })}
        >
          Manage engines
        </Button>
      </div>
      {runners.phase === "error" ? (
        <p role="alert" className="flex flex-wrap items-center gap-2 text-note text-destructive">
          The engines could not be read: {runners.error}
          <Button size="sm" variant="outline" onClick={() => runners.refresh()}>
            Retry
          </Button>
        </p>
      ) : null}
      {noteLine ? (
        <p role="status" className="text-note text-muted-foreground">
          {noteLine}
        </p>
      ) : null}
    </div>
  );
}
