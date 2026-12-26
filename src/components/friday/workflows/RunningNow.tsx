/** Running now: what goes on, what waits for the owner, and what ended part way and can go on. */
import { useState } from "react";
import { Activity, CircleHelp, History, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState, HudPanel, LoadingState } from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import { RunView, type RunLinks } from "./RunView";
import type { RunFacts } from "./run-model";
import type { WorkflowRuns } from "./use-workflow-runs";

const FIRST = 3;

function Runs({ rows, runs, links }: { rows: RunFacts[]; runs: WorkflowRuns; links: RunLinks }) {
  const [all, setAll] = useState(false);
  return (
    <div className="space-y-3">
      {(all ? rows : rows.slice(0, FIRST)).map((run) => (
        <div key={run.runId} className="rounded-ctl border border-primary/20 p-3">
          <RunView run={run} runs={runs} links={links} />
        </div>
      ))}
      {rows.length > FIRST ? (
        <Button size="sm" variant="ghost" aria-expanded={all} onClick={() => setAll((v) => !v)}>
          {all ? "Show fewer" : `Show all ${rows.length}`}
        </Button>
      ) : null}
    </div>
  );
}

export function RunningNow({
  runs,
  links,
  onList,
}: {
  runs: WorkflowRuns;
  links: RunLinks;
  /** Opens the list, where a workflow can be started. */
  onList: () => void;
}) {
  const { running, waiting, cut } = runs;
  return (
    <>
      <HudPanel title="Running" icon={Activity} hint="Stop everything stops these too">
        {running.length ? (
          <Runs rows={running} runs={runs} links={links} />
        ) : (
          <EmptyState
            icon={Activity}
            title="Nothing is running"
            hint="A workflow you start here, in chat, by its schedule or by an event shows its steps here while it works."
            action={
              <Button size="sm" variant="outline" onClick={onList}>
                Pick one to run
              </Button>
            }
          />
        )}
      </HudPanel>
      {waiting.length ? (
        <HudPanel
          title="Waiting"
          icon={CircleHelp}
          hint="kept when FRIDAY closes, and it goes on after your answer"
        >
          <Runs rows={waiting} runs={runs} links={links} />
        </HudPanel>
      ) : null}
      <HudPanel
        title="Ended part way"
        icon={RotateCcw}
        hint="the newest run of each workflow; what worked is not done again"
      >
        {runs.error ? (
          <ErrorState
            title="The kept runs could not be read"
            error={runs.error}
            onRetry={() => void runs.load()}
          />
        ) : runs.recent === null ? (
          <LoadingState label="Reading the kept runs…" rows={2} />
        ) : cut.length ? (
          <Runs rows={cut} runs={runs} links={links} />
        ) : (
          <EmptyState
            icon={History}
            title="Nothing to pick up"
            hint="A run that fails or is stopped waits here, so you can go on from the step that did not work."
          />
        )}
      </HudPanel>
    </>
  );
}
