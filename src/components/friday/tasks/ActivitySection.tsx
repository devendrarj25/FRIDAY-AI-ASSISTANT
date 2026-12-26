/** One timeline of everything that ran, whoever started it, with filters; a row opens the item on its page. */
import { useDeferredValue, useMemo, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { Activity, ArrowRight, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ErrorState } from "@/components/friday/PageStates";
import { CapabilityToolbar } from "@/components/friday/capability/CapabilityToolbar";
import { SMALL_BUTTON } from "@/components/friday/tools/tool-button";
import { relativeTime } from "@/components/friday/tools/tool-model";
import { DataTable, EmptyState, HudPanel, LoadingState, StatusPill } from "@/components/friday/ui";
import { routeTarget } from "@/lib/friday/notifications";
import type { DeskTask } from "@/lib/friday/personal-desk";
import type { TaskRecord } from "@/lib/friday/self/task-ledger";
import {
  ACTIVITY_KINDS,
  STARTERS,
  activityRows,
  filterActivity,
  starterLabel,
  type ActivityResult,
} from "@/lib/friday/tasks-activity";
import type { RunLog } from "./use-run-log";

const RESULT: Record<
  ActivityResult,
  { label: string; tone: "accent" | "destructive" | "warning" | "muted" }
> = {
  ok: { label: "worked", tone: "accent" },
  failed: { label: "failed", tone: "destructive" },
  refused: { label: "refused", tone: "warning" },
  stopped: { label: "stopped", tone: "muted" },
};
const RESULTS = [
  { key: "", label: "All" },
  { key: "ok", label: "Worked" },
  { key: "failed", label: "Failed" },
  { key: "refused", label: "Refused" },
  { key: "stopped", label: "Stopped" },
];

const long = (ms: number | null) =>
  ms === null
    ? "—"
    : ms < 1000
      ? `${ms} ms`
      : ms < 60_000
        ? `${(ms / 1000).toFixed(1)} s`
        : `${Math.round(ms / 60_000)} min`;

export function ActivitySection({
  log,
  tasks,
  todos,
  now,
}: {
  log: RunLog;
  tasks: readonly TaskRecord[];
  todos: readonly DeskTask[];
  now: number;
}) {
  const navigate = useNavigate();
  const [text, setText] = useState("");
  const query = useDeferredValue(text);
  const [kind, setKind] = useState("");
  const [starter, setStarter] = useState("");
  const [result, setResult] = useState("");
  const searchRef = useRef<HTMLInputElement | null>(null);
  const all = useMemo(
    () => activityRows({ runs: log.runs ?? [], tasks, todos, actionOf: log.actionOf }),
    [log.runs, log.actionOf, tasks, todos],
  );
  const rest = useMemo(
    () => filterActivity(all, { kind, starter, result: "", text: query }, log.nameOf),
    [all, kind, starter, query, log.nameOf],
  );
  const rows = result ? rest.filter((row) => row.result === result) : rest;
  const filtered = Boolean(text || kind || starter || result);
  const clear = () => {
    setText("");
    setKind("");
    setStarter("");
    setResult("");
  };
  return (
    <HudPanel
      title="All activity"
      icon={Activity}
      hint={`${rows.length} of ${all.length} · what went in or out is never kept`}
      actions={
        <Button
          size="sm"
          variant="outline"
          className={SMALL_BUTTON}
          disabled={!log.supported}
          title={log.supported ? undefined : "The run log lives in the FRIDAY desktop app"}
          onClick={() => log.reload()}
        >
          <RefreshCw className="size-3.5" /> Refresh
        </Button>
      }
    >
      <CapabilityToolbar
        searchRef={searchRef}
        search={{
          value: text,
          onChange: setText,
          label: "Search activity",
          placeholder: "Search names, actions and errors…",
        }}
        selects={[
          {
            label: "Kind",
            value: kind,
            onChange: setKind,
            options: [{ key: "", label: "Every kind" }, ...ACTIVITY_KINDS],
          },
          {
            label: "Started by",
            value: starter,
            onChange: setStarter,
            options: [{ key: "", label: "Anyone" }, ...STARTERS],
          },
        ]}
        status={{
          value: result,
          onChange: setResult,
          tabs: RESULTS.map((one) => ({
            key: one.key,
            label: `${one.label} (${one.key ? rest.filter((row) => row.result === one.key).length : rest.length})`,
          })),
        }}
        filtered={filtered}
        onClear={clear}
      />
      {log.error ? (
        <ErrorState title="The run log could not be read" error={log.error} onRetry={log.reload} />
      ) : null}
      {log.supported && log.runs === null && !log.error ? (
        <LoadingState label="Reading the run log…" rows={3} />
      ) : rows.length ? (
        <DataTable
          key={`${kind}|${starter}|${result}|${query}`}
          pinLast
          step={20}
          rowKey={(index) => rows[index]!.key}
          columns={["When", "What", "Started by", "Result", "Time", "Do"]}
          rows={rows.map((row) => {
            const name = row.id ? log.nameOf(row.id) : row.name;
            return [
              <span
                key="w"
                className="text-note text-muted-foreground"
                title={new Date(row.at).toLocaleString()}
              >
                {relativeTime(row.at, now)}
              </span>,
              <span key="n" className="flex flex-col">
                <span className="block max-w-[26rem] truncate text-foreground" title={name}>
                  {name}
                </span>
                <span
                  className="block max-w-[26rem] truncate text-note text-muted-foreground"
                  title={row.detail}
                >
                  {ACTIVITY_KINDS.find((one) => one.key === row.kind)?.label}
                  {row.detail ? ` · ${row.detail}` : ""}
                </span>
              </span>,
              <span key="s" className="text-note text-muted-foreground">
                {row.starter ? starterLabel(row.starter) : "—"}
              </span>,
              <span key="r" className="flex max-w-[20rem] items-center gap-1.5">
                <StatusPill {...RESULT[row.result]} />
                {row.why ? (
                  <span className="truncate text-note text-destructive" title={row.why}>
                    {row.why}
                  </span>
                ) : null}
              </span>,
              <span key="m" className="font-mono text-note text-muted-foreground">
                {long(row.ms)}
              </span>,
              row.route ? (
                <Button
                  key="d"
                  size="sm"
                  variant="outline"
                  className={SMALL_BUTTON}
                  aria-label={`Open ${name}`}
                  onClick={() => navigate(routeTarget(row.route!) as never)}
                >
                  Open <ArrowRight className="size-3" />
                </Button>
              ) : (
                <span key="d" />
              ),
            ];
          })}
        />
      ) : (
        <EmptyState
          icon={Activity}
          title={all.length ? "Nothing matches." : "Nothing ran yet"}
          hint={
            all.length
              ? "Change the filter."
              : "What FRIDAY runs from chat, voice, a schedule or a page shows here, and what you finish yourself."
          }
          {...(filtered
            ? {
                action: (
                  <Button size="sm" variant="outline" onClick={clear}>
                    Clear filters
                  </Button>
                ),
              }
            : {})}
        />
      )}
    </HudPanel>
  );
}
