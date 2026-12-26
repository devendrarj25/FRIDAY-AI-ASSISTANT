/** The kept runs, newest first: one line each, and the whole record of the one that is open. */
import { useState } from "react";
import { ChevronDown, ChevronRight, History } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState, FilterTabs, HudPanel, LoadingState, StatusPill } from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import { relativeTime } from "../tools/tool-model";
import { RunView, type RunLinks } from "./RunView";
import { RUN_WORDS, lengthOf, matchesRun, startedBy } from "./run-model";
import type { WorkflowRuns } from "./use-workflow-runs";

const FILTERS = [
  { key: "all", label: "All" },
  { key: "wrong", label: "Failed" },
  { key: "waiting", label: "Open" },
  { key: "self", label: "By themselves" },
] as const;
const STEP = 20;

export function RunHistory({
  runs,
  links,
  now,
  id,
  openRun,
  onOpenRun,
}: {
  runs: WorkflowRuns;
  links: RunLinks;
  now: number;
  /** Only the runs of this workflow. */
  id?: string;
  openRun: string;
  onOpenRun: (runId: string) => void;
}) {
  const [filter, setFilter] = useState("all");
  const [limit, setLimit] = useState(STEP);
  const all = (runs.recent ?? []).filter((run) => !id || run.id === id);
  const fits = all.filter((run) => matchesRun(run, filter));
  const wanted = openRun ? fits.findIndex((run) => run.runId === openRun) : -1;
  // A linked run may lie further down than the first lines.
  const shown = fits.slice(0, Math.max(limit, wanted + 1));
  const lost =
    Boolean(openRun) && runs.recent !== null && !all.some((run) => run.runId === openRun);

  const list = runs.error ? (
    <ErrorState
      title="The kept runs could not be read"
      error={runs.error}
      onRetry={() => void runs.load()}
    />
  ) : runs.recent === null ? (
    <LoadingState label="Reading the kept runs…" rows={4} />
  ) : (
    <div className="space-y-2">
      {lost ? (
        <p role="status" className="text-meta text-warning">
          That run is no longer kept. The newest 20 of each workflow are, for 90 days.
        </p>
      ) : null}
      {shown.length ? (
        <ul className="divide-y divide-border/60" aria-label="Kept runs">
          {shown.map((run) => {
            const open = run.runId === openRun;
            const words = RUN_WORDS[run.state];
            return (
              <li key={run.runId} className="py-1">
                <button
                  type="button"
                  aria-expanded={open}
                  className="friday-btn flex w-full flex-wrap items-center gap-x-3 gap-y-1 rounded-ctl px-1 py-1.5 text-left transition-colors hover:bg-primary/6 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  onClick={() => onOpenRun(open ? "" : run.runId)}
                >
                  {open ? (
                    <ChevronDown className="size-3.5 shrink-0 text-primary" />
                  ) : (
                    <ChevronRight className="size-3.5 shrink-0 text-primary" />
                  )}
                  <span
                    className="w-20 shrink-0 text-note text-muted-foreground"
                    title={run.startedAt ? new Date(run.startedAt).toLocaleString("en-GB") : ""}
                  >
                    {relativeTime(run.startedAt ?? null, now)}
                  </span>
                  <span className="min-w-0 flex-1 basis-64">
                    {id ? null : <span className="text-meta text-foreground">{run.name}</span>}
                    <span
                      className={`block truncate text-note ${run.state === "failed" ? "text-destructive" : "text-muted-foreground"}`}
                      title={run.summary}
                    >
                      {run.summary || run.error || "going on"}
                    </span>
                  </span>
                  <span className="text-note text-muted-foreground">{startedBy(run.trigger)}</span>
                  <span className="w-20 text-right font-mono text-note text-muted-foreground">
                    {lengthOf(run.ms)}
                  </span>
                  <StatusPill label={words.label} tone={words.tone} />
                </button>
                {open ? (
                  <div className="my-1 rounded-ctl border border-primary/20 p-3">
                    <RunView
                      run={runs.find(run.runId) ?? run}
                      runs={runs}
                      links={links}
                      named={false}
                    />
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : (
        <EmptyState
          icon={History}
          title={all.length ? "No runs match this filter." : "No runs yet"}
          hint={
            all.length
              ? "Change the filter."
              : "Every real run is kept here with its steps, its answers and what can be taken back. A preview is not."
          }
        />
      )}
      {fits.length > shown.length ? (
        <Button size="sm" variant="ghost" onClick={() => setLimit(shown.length + STEP)}>
          Show {Math.min(STEP, fits.length - shown.length)} more
        </Button>
      ) : null}
    </div>
  );

  const filters = (
    <FilterTabs
      value={filter}
      onChange={setFilter}
      tabs={FILTERS.map(({ key, label }) => ({
        key,
        label: `${label} (${all.filter((run) => matchesRun(run, key)).length})`,
      }))}
    />
  );
  return id ? (
    <div className="space-y-3">
      {filters}
      {list}
    </div>
  ) : (
    <HudPanel
      title="Runs"
      icon={History}
      hint="the newest 20 of each workflow, for 90 days"
      actions={filters}
    >
      {list}
    </HudPanel>
  );
}
