/**
 * "Recent runs" of a capability page: the newest lines of the one run log (`<workspace>/logs/tool-runs.jsonl`) for its
 * kind, with the gate's decision, how the run ended and how long it took. The log never keeps inputs or outputs
 * (privacy by design), so "Run again" puts the action and its example back in the Test box, never the old input.
 * The page owns the reading, the confirmation and the test box; this panel only shows the lines and names the choices.
 */
import { useState } from "react";
import { History, Loader2, RotateCcw, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DataTable,
  EmptyState,
  FilterTabs,
  HudPanel,
  LoadingState,
  StatusPill,
} from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import {
  askerWords,
  decisionWords,
  matchesRunFilter,
  relativeTime,
  tookWords,
  type ToolRun,
} from "../tools/tool-model";
import { useWords } from "./words";

/** Lines the panel shows at most. */
export const RECENT_RUNS = 50;

export function RunsPanel({
  runs,
  error,
  now,
  nameOf,
  askerOf = () => "",
  actionOf = (action) => action,
  onRetry,
  onRunAgain,
  onClear,
  clearing,
  canClear,
}: {
  /** Newest first; null while the log is read. */
  runs: ToolRun[] | null;
  error: string | null;
  now: number;
  /** An item's name for its id (the id when it is no longer listed). */
  nameOf: (id: string) => string;
  /** The name of an item of any kind, for the one that asked for a run; "" when it is not listed. */
  askerOf?: ((id: string) => string) | undefined;
  /** The action of a run in plain words. */
  actionOf?: ((action: string) => string) | undefined;
  onRetry: () => void;
  /** Puts this run's action and its example in the Test box. */
  onRunAgain: (run: ToolRun) => void;
  /** Asks first, then empties the run log. */
  onClear: () => void;
  clearing: boolean;
  /** False when this desktop app cannot empty the log. */
  canClear: boolean;
}) {
  const words = useWords();
  const [filter, setFilter] = useState("all");
  const all = (runs ?? []).slice(0, RECENT_RUNS);
  const shown = all.filter((run) => matchesRunFilter(run, filter));
  const count = (key: string) => all.filter((run) => matchesRunFilter(run, key)).length;
  return (
    <HudPanel
      title="Recent runs"
      icon={History}
      // The tab counts every run of today; a full list says that it holds only the newest.
      hint={
        all.length === RECENT_RUNS
          ? `the newest ${RECENT_RUNS} · inputs are not kept`
          : "inputs are not kept"
      }
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <FilterTabs
            value={filter}
            onChange={setFilter}
            tabs={[
              { key: "all", label: `All (${all.length})` },
              { key: "failed", label: `Failed (${count("failed")})` },
              { key: "asked", label: `Asked (${count("asked")})` },
              { key: "denied", label: `Denied (${count("denied")})` },
            ]}
          />
          <Button
            size="sm"
            variant="outline"
            className="h-7 px-2 text-note"
            disabled={!canClear || clearing || !all.length}
            title={
              canClear
                ? "Empty the run log"
                : "Clearing the run log needs the newer FRIDAY desktop app"
            }
            onClick={() => onClear()}
          >
            {clearing ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <Trash2 className="size-3.5" />
            )}
            Clear history
          </Button>
        </div>
      }
    >
      {error ? (
        <ErrorState title="The run log could not be read" error={error} onRetry={onRetry} />
      ) : runs === null ? (
        <LoadingState label="Reading the run log…" rows={3} />
      ) : shown.length ? (
        <DataTable
          pinLast
          step={20}
          rowKey={(index) => `${shown[index]?.at}-${shown[index]?.id}-${index}`}
          columns={["When", words.One, "Decision", "Result", "Time", "Do"]}
          rows={shown.map((run) => [
            <span
              key="w"
              className="text-note text-muted-foreground"
              title={new Date(run.at).toLocaleString()}
            >
              {relativeTime(run.at, now)}
            </span>,
            <span key="t" className="flex flex-col">
              <span className="text-foreground">{nameOf(run.id)}</span>
              <span className="font-mono text-note text-muted-foreground">
                {run.action ? actionOf(run.action) : "run"}
                {run.via ? ` · ${askerWords(run.via, askerOf)}` : ""}
              </span>
            </span>,
            <span key="d" className="text-note text-muted-foreground">
              {decisionWords(run.decision) || "—"}
            </span>,
            <span key="r" className="flex max-w-[22rem] items-center gap-1.5">
              <StatusPill
                label={run.ok ? "ok" : "failed"}
                tone={run.ok ? "accent" : "destructive"}
              />
              {run.error ? (
                <span className="truncate text-note text-destructive" title={run.error}>
                  {run.error}
                </span>
              ) : null}
            </span>,
            <span key="m" className="font-mono text-note text-muted-foreground">
              {tookWords(run.ms)}
            </span>,
            <Button
              key="a"
              size="sm"
              variant="outline"
              className="h-7 px-2 text-note"
              title="Put it and its example in the Test box"
              aria-label={`Run again: ${nameOf(run.id)} ${run.action ? actionOf(run.action) : "run"}`}
              onClick={() => onRunAgain(run)}
            >
              <RotateCcw className="size-3" />
              Run again
            </Button>,
          ])}
        />
      ) : (
        <EmptyState
          icon={History}
          title={all.length ? "No runs match this filter." : "No runs yet"}
          hint={
            all.length
              ? "Change the filter."
              : "Runs from chat, voice and the Test box show here. Inputs and outputs are never kept."
          }
        />
      )}
    </HudPanel>
  );
}
