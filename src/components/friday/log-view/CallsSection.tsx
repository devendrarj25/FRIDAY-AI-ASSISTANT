/** The calls the window made to FRIDAY's engine: what failed, what was slow, one by one or added up by name. */
import { useMemo, useRef, useState } from "react";
import { ArrowLeftRight } from "lucide-react";
import { DataTable, EmptyState, HudPanel } from "@/components/friday/ui";
import { CapabilityToolbar } from "@/components/friday/capability/CapabilityToolbar";
import { toneText } from "@/components/friday/tones";
import {
  SLOW_CALL_MS,
  callTotals,
  filterCalls,
  type CallFilter,
  type IpcLine,
} from "@/lib/friday/log-stream";

const FILTERS: readonly { key: CallFilter; label: string }[] = [
  { key: "all", label: "All" },
  { key: "failed", label: "Failed" },
  { key: "slow", label: `Slow, over ${SLOW_CALL_MS} ms` },
];

const took = (ms: number) => (
  <span className={ms >= SLOW_CALL_MS ? toneText("warning") : undefined}>{ms} ms</span>
);

export function CallsSection({
  calls,
  filter,
  onFilter,
}: {
  calls: readonly IpcLine[];
  filter: CallFilter;
  onFilter: (filter: CallFilter) => void;
}) {
  const searchRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [view, setView] = useState("each");
  const shown = useMemo(() => filterCalls(calls, filter, query), [calls, filter, query]);
  const totals = useMemo(() => (view === "name" ? callTotals(shown) : []), [view, shown]);
  const newest = useMemo(() => [...shown].reverse(), [shown]);
  return (
    <HudPanel
      title="Calls"
      icon={ArrowLeftRight}
      hint={
        view === "name"
          ? `${totals.length} names, slowest first`
          : `${shown.length} of the last ${calls.length}, newest first`
      }
      className="overflow-visible"
    >
      <CapabilityToolbar
        search={{
          value: query,
          onChange: setQuery,
          label: "Search calls",
          placeholder: "Search by name or error…",
        }}
        searchRef={searchRef}
        selects={[
          {
            label: "Show",
            value: view,
            onChange: setView,
            options: [
              { key: "each", label: "Every call" },
              { key: "name", label: "Added up by name" },
            ],
          },
        ]}
        status={{
          value: filter,
          onChange: (key) => onFilter(key as CallFilter),
          tabs: FILTERS.map((tab) => ({
            key: tab.key,
            label: `${tab.label} (${filterCalls(calls, tab.key, query).length})`,
          })),
        }}
        filtered={Boolean(query) || filter !== "all"}
        onClear={() => {
          setQuery("");
          onFilter("all");
        }}
      />
      {!shown.length ? (
        <EmptyState
          icon={ArrowLeftRight}
          title={
            calls.length && filter === "failed" && !query
              ? "No call failed"
              : calls.length
                ? "No call matches"
                : "No calls recorded yet"
          }
          hint={
            calls.length
              ? "The last 300 calls are kept."
              : "Calls appear as you use the app; the last 300 are kept."
          }
        />
      ) : view === "name" ? (
        <DataTable
          columns={["Call", "Times", "Failed", "Typical", "Slowest"]}
          rowKey={(index) => totals[index]!.channel}
          rows={totals.map((row) => [
            <span className="font-mono text-xs">{row.channel}</span>,
            row.times,
            <span className={row.failed ? toneText("destructive") : undefined}>{row.failed}</span>,
            took(row.typicalMs),
            took(row.slowestMs),
          ])}
        />
      ) : (
        <DataTable
          columns={["Time", "Call", "Took", "Result"]}
          rowKey={(index) => newest[index]!.id}
          rows={newest.map((row) => [
            <span className="font-mono text-xs text-muted-foreground">{row.at}</span>,
            <span className="font-mono text-xs">{row.channel}</span>,
            took(row.ms),
            row.ok ? (
              <span className={toneText("accent")}>Done</span>
            ) : (
              <span className={`${toneText("destructive")} whitespace-normal break-words`}>
                Failed{row.error ? `: ${row.error}` : ""}
              </span>
            ),
          ])}
        />
      )}
    </HudPanel>
  );
}
