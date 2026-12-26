/** The idle worker: is it on, what its last passes found, and her own upkeep jobs (their switches are in Automations). */
import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { Clock, Orbit, Play, RefreshCw, Square } from "lucide-react";
import { toast } from "sonner";
import { SMALL_BUTTON } from "@/components/friday/tools/tool-button";
import { relativeTime } from "@/components/friday/tools/tool-model";
import { DataTable, EmptyState, HudPanel, StatusPill } from "@/components/friday/ui";
import { Button } from "@/components/ui/button";
import { AUTOMATIONS_ADDRESS } from "@/lib/friday/automations-sections";
import { autonomousCore } from "@/lib/friday/self/autonomous-core";
import { backgroundTasks } from "@/lib/friday/self/background-tasks";
import { useAutonomousCore, useAutonomy, useBackgroundTasks } from "@/lib/friday/self/use-self";
import { cn } from "@/lib/utils";

function CorePanel({ now }: { now: number }) {
  const core = useAutonomousCore();
  // The worker may be started while the policy keeps it from doing anything.
  const { autonomyEnabled } = useAutonomy();
  const [busy, setBusy] = useState(false);
  const runCycle = async () => {
    setBusy(true);
    try {
      const cycle = await autonomousCore.cycle();
      toast[cycle ? "success" : "message"](
        cycle ? cycle.note : "Skipped — FRIDAY is already busy or autonomy is off",
      );
    } catch (failure) {
      toast.error(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  };
  return (
    <HudPanel
      title="Autonomous core"
      icon={Orbit}
      hint="health, project review, research, proposals"
      actions={
        <>
          <StatusPill
            label={!core.running ? "stopped" : autonomyEnabled ? "running" : "off in the policy"}
            tone={core.running && autonomyEnabled ? "accent" : "muted"}
          />
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              if (core.running) autonomousCore.stop();
              else autonomousCore.start();
              toast.message(core.running ? "The idle worker is stopped." : "The idle worker runs.");
            }}
          >
            {core.running ? <Square className="size-3.5" /> : <Play className="size-3.5" />}
            {core.running ? "Stop" : "Start"}
          </Button>
          <Button size="sm" disabled={busy} onClick={() => runCycle()}>
            <RefreshCw className={cn("size-3.5", busy && "animate-spin")} /> Run cycle
          </Button>
        </>
      }
    >
      {core.health.length ? (
        <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-1">
          {core.health.map((row) => (
            <li
              key={row.id}
              className="hud-tile flex items-center justify-between gap-2 rounded-lg px-3 py-1.5"
            >
              <span className="min-w-0">
                <span className="block truncate text-sm text-foreground">{row.label}</span>
                <span className="block truncate text-note text-muted-foreground" title={row.detail}>
                  {row.detail}
                </span>
              </span>
              <StatusPill
                label={row.ok ? "ok" : "problem"}
                tone={row.ok ? "accent" : "destructive"}
              />
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState
          icon={Orbit}
          title="No health readings yet"
          hint="Run cycle collects them now; the idle worker does it on its own time."
        />
      )}
      {core.cycles.length ? (
        <ul
          className="mt-3 grid max-h-[200px] gap-1.5 overflow-y-auto pr-1"
          aria-label="Last passes"
        >
          {core.cycles.map((cycle) => (
            <li key={cycle.at} className="text-meta text-muted-foreground/80">
              {relativeTime(cycle.at, now)} · {cycle.discovered} found · {cycle.researched}{" "}
              researched · {cycle.note}
            </li>
          ))}
        </ul>
      ) : null}
    </HudPanel>
  );
}

function UpkeepPanel({ now }: { now: number }) {
  const { jobs, runs, running } = useBackgroundTasks();
  const on = jobs.filter((job) => job.enabled).length;
  return (
    <HudPanel
      title="Background work"
      icon={Clock}
      hint={`${on} of ${jobs.length} upkeep jobs are on`}
      actions={
        <>
          <StatusPill
            label={running ? "scheduled" : "paused"}
            tone={running ? "accent" : "muted"}
          />
          <Button
            size="sm"
            variant="outline"
            title="Reminders and set times go on either way"
            onClick={() => {
              if (running) backgroundTasks.stop();
              else backgroundTasks.start();
              toast.message(
                running ? "Upkeep is paused. Reminders and set times go on." : "Upkeep runs again.",
              );
            }}
          >
            {running ? "Pause" : "Resume"}
          </Button>
          <Button size="sm" variant="outline" className={SMALL_BUTTON} asChild>
            <Link
              to={AUTOMATIONS_ADDRESS.path}
              search={AUTOMATIONS_ADDRESS.link({ section: "upkeep" }).search as never}
            >
              Switches and Run now
            </Link>
          </Button>
        </>
      }
    >
      {runs.length ? (
        <DataTable
          step={10}
          rowKey={(index) => runs[index]?.id ?? index}
          columns={["When", "Job", "Took", "Result"]}
          rows={runs.map((run) => [
            <span key="w" className="text-note text-muted-foreground">
              {relativeTime(run.at, now)}
            </span>,
            <span key="j" className="block max-w-[12rem] truncate">
              {run.job}
            </span>,
            <span key="t" className="font-mono text-xs text-muted-foreground">
              {run.ms} ms
            </span>,
            <span
              key="n"
              title={run.note}
              className={cn(
                "block max-w-[14rem] truncate 2xl:max-w-[30rem]",
                run.ok ? "text-muted-foreground" : "text-destructive",
              )}
            >
              {run.note}
            </span>,
          ])}
        />
      ) : (
        <EmptyState
          icon={Clock}
          title="No job ran yet"
          hint="Health, memory, connection and self-improvement jobs show their results here."
        />
      )}
    </HudPanel>
  );
}

export function CorePart({ now }: { now: number }) {
  return (
    <div className="grid items-start gap-4 xl:grid-cols-2">
      <CorePanel now={now} />
      <UpkeepPanel now={now} />
    </div>
  );
}
