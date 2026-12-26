/** Work: give an agent something to do, answer what waits, and follow or read every run. */
import { useState } from "react";
import { Hammer, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState, FilterTabs, HudPanel } from "@/components/friday/ui";
import { agentRuns } from "@/lib/friday/self/agent-run-store";
import { SELECT_CLASS } from "../tools/tool-args";
import { WORK_FILTERS, workGroup, type WorkFilter } from "./agent-view";
import { RunCard } from "./RunCard";
import { StartBox } from "./StartBox";
import type { AgentsPage } from "./use-agent-work";

/** Finished runs drawn at first. */
const STEP = 20;

export function WorkSection({ page }: { page: AgentsPage }) {
  const work = page.extra;
  const [filter, setFilter] = useState<WorkFilter>("all");
  const [agent, setAgent] = useState("all");
  const [limit, setLimit] = useState(STEP);
  const names = new Map(work.runs.map((run) => [run.agentId, run.agentName]));
  // The numbers on the chips are of the runs the chips choose from.
  const mine = agent === "all" ? work.runs : work.runs.filter((run) => run.agentId === agent);
  const count = (key: WorkFilter) =>
    key === "all" ? mine.length : mine.filter((run) => workGroup(run) === key).length;
  const shown = mine.filter((run) => filter === "all" || workGroup(run) === filter);
  // The run a link points at is drawn even when it is an old one.
  const visible = shown.filter((run, i) => i < limit || run.id === work.focus);
  const clear = () =>
    page.ask({
      title: `Clear ${work.counts.ended} finished ${work.counts.ended === 1 ? "run" : "runs"}?`,
      lines: [
        "Their plans, reports and evidence go, and with them the Undo of what they moved.",
        "Runs that work or wait stay, and so do the lines in Activity and what each agent remembers.",
      ],
      confirmLabel: "Clear finished",
      destructive: true,
      run: () => agentRuns.clearFinished(),
    });
  if (!page.supported)
    return (
      <EmptyState
        icon={Hammer}
        title="Agents work in the desktop app"
        hint="Open FRIDAY on your PC to give an agent work and follow it here."
      />
    );
  return (
    <div className="space-y-3">
      <HudPanel
        title="Give an agent work"
        icon={Hammer}
        hint="three at once, the rest wait in line"
      >
        <StartBox
          page={page}
          onStarted={(id) => {
            setFilter("all");
            setAgent("all");
            work.showRun(id);
          }}
        />
      </HudPanel>
      <HudPanel
        title="Runs of your agents"
        hint={`${shown.length} shown`}
        actions={
          <>
            {names.size > 1 ? (
              <select
                aria-label="Runs of which agent"
                value={agent}
                className={`${SELECT_CLASS} max-w-[14rem]`}
                onChange={(event) => setAgent(event.target.value)}
              >
                <option value="all">Every agent</option>
                {[...names]
                  .sort((a, b) => a[1].localeCompare(b[1]))
                  .map(([id, name]) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
              </select>
            ) : null}
            <Button
              size="sm"
              variant="outline"
              className="h-7 px-2 text-note"
              disabled={!work.counts.ended}
              title={work.counts.ended ? undefined : "No run has ended yet"}
              onClick={clear}
            >
              <Trash2 className="size-3.5" />
              Clear finished
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <FilterTabs
            value={filter}
            onChange={(key) => {
              setFilter(key as WorkFilter);
              setLimit(STEP);
            }}
            tabs={WORK_FILTERS.map(({ key, label }) => ({
              key,
              label: `${label} (${count(key)})`,
            }))}
          />
          {visible.length ? (
            visible.map((run) => (
              <RunCard key={run.id} run={run} page={page} focused={run.id === work.focus} />
            ))
          ) : (
            <EmptyState
              icon={Hammer}
              title={work.runs.length ? "No run matches this filter." : "No agent has worked yet"}
              hint={
                work.runs.length
                  ? "Pick another group or agent."
                  : "Give one work above, or ask in chat. Its plan, its questions and its report show here."
              }
            />
          )}
          {shown.length > visible.length ? (
            <div className="flex items-center justify-center gap-2 text-meta text-muted-foreground">
              Showing {visible.length} of {shown.length}
              <Button size="sm" variant="outline" onClick={() => setLimit(limit + STEP)}>
                Show more
              </Button>
            </div>
          ) : null}
        </div>
      </HudPanel>
    </div>
  );
}
