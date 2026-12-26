/** FRIDAY's own jobs: what each is for, how often it runs, how it went, and a switch that a restart keeps. */
import { Pause, Play, Wrench } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DataTable, HudPanel, StatusPill } from "@/components/friday/ui";
import type { Automation } from "@/lib/friday/automations";
import { backgroundTasks } from "@/lib/friday/self/background-tasks";
import { LastCell, RowActions } from "./AutomationTable";
import { StatePill } from "./StatePill";
import type { AutomationsState } from "./use-automations";

const Table = ({ rows, state }: { rows: Automation[]; state: AutomationsState }) => (
  <DataTable
    pinLast
    rowKey={(index) => rows[index]?.id ?? index}
    columns={["Job", "How often", "Last run", "State", "Do"]}
    rows={rows.map((row) => [
      <span key="n" className="flex min-w-[14rem] max-w-[34rem] flex-col gap-0.5 whitespace-normal">
        <span className="font-medium text-foreground">{row.name}</span>
        <span className={`text-note ${row.why ? "text-warning" : "text-muted-foreground"}`}>
          {row.why || row.about}
        </span>
      </span>,
      <span key="e" className="text-note text-foreground">
        {row.starts[0]}
      </span>,
      <LastCell key="l" row={row} now={state.now} />,
      <StatePill key="s" row={row} />,
      <span key="do" className="flex items-center gap-1.5">
        <RowActions row={row} state={{ ...state, supported: true }} />
      </span>,
    ])}
  />
);

export function UpkeepPanel({ state, rows }: { state: AutomationsState; rows: Automation[] }) {
  const { jobs } = state;
  const always = new Set(jobs.jobs.filter((job) => job.always).map((job) => job.id));
  const counted = rows.filter((row) => always.has(row.ref));
  const own = rows.filter((row) => !always.has(row.ref));
  return (
    <>
      <HudPanel
        title="What you count on"
        icon={Wrench}
        hint="these bring your reminders and times, and a pause never stops them"
      >
        <Table rows={counted} state={state} />
      </HudPanel>
      <HudPanel
        title="FRIDAY's own upkeep"
        icon={Wrench}
        hint={
          jobs.running
            ? "runs while nothing else needs the PC"
            : "paused, also after a restart, until you resume it"
        }
        actions={
          <span className="flex items-center gap-2">
            <StatusPill
              label={jobs.running ? "running" : "paused"}
              tone={jobs.running ? "accent" : "warning"}
            />
            <Button
              size="sm"
              variant="outline"
              onClick={() => (jobs.running ? backgroundTasks.stop() : backgroundTasks.start())}
            >
              {jobs.running ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
              {jobs.running ? "Pause upkeep" : "Resume upkeep"}
            </Button>
          </span>
        }
      >
        <Table rows={own} state={state} />
      </HudPanel>
    </>
  );
}
