/** The commands of this session with what each came to: run one again, keep it, or ask why it failed. */
import { useRef, useState } from "react";
import { BookmarkPlus, Copy, History, MessageSquare, Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DataTable, EmptyState, HudPanel, StatusPill } from "@/components/friday/ui";
import { CapabilityToolbar } from "@/components/friday/capability/CapabilityToolbar";
import { SMALL_BUTTON } from "@/components/friday/tools/tool-button";
import { relativeTime } from "@/components/friday/tools/tool-model";
import type { ConsoleRun } from "@/lib/friday/ops-engine";
import type { RunFilter } from "./run-filter";
import { filterRuns, tookText } from "./run-filter";

const FILTERS: readonly { key: RunFilter; label: string }[] = [
  { key: "all", label: "All" },
  { key: "ok", label: "Worked" },
  { key: "failed", label: "Failed" },
  { key: "friday", label: "Run by FRIDAY" },
];

export function HistorySection({
  runs,
  now,
  filter,
  onFilter,
  held,
  onAgain,
  onSave,
  onCopy,
  onAsk,
}: {
  runs: readonly ConsoleRun[];
  now: number;
  filter: RunFilter;
  onFilter: (filter: RunFilter) => void;
  held: string;
  onAgain: (run: ConsoleRun) => void;
  onSave: (command: string) => void;
  onCopy: (text: string, what: string) => void;
  onAsk: (run: ConsoleRun) => void;
}) {
  const searchRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const shown = filterRuns(runs, filter, query);
  return (
    <HudPanel
      title="History"
      icon={History}
      hint={`${shown.length} of ${runs.length} since FRIDAY opened`}
      className="overflow-visible"
    >
      <CapabilityToolbar
        search={{
          value: query,
          onChange: setQuery,
          label: "Search history",
          placeholder: "Search by command or folder…",
        }}
        searchRef={searchRef}
        status={{
          value: filter,
          onChange: (key) => onFilter(key as RunFilter),
          tabs: FILTERS.map((tab) => ({
            key: tab.key,
            label: `${tab.label} (${filterRuns(runs, tab.key, query).length})`,
          })),
        }}
        filtered={filter !== "all" || Boolean(query)}
        onClear={() => {
          setQuery("");
          onFilter("all");
        }}
      />
      {shown.length ? (
        <DataTable
          columns={["Command", "Result", "Took", "When", "Do"]}
          pinLast
          rowKey={(index) => shown[index]!.id}
          rows={shown.map((run) => [
            <div className="max-w-[32rem]">
              <p className="truncate font-mono text-xs" title={run.command}>
                {run.command}
              </p>
              <p className="truncate text-meta-sm text-muted-foreground" title={run.cwd}>
                {run.by === "friday" ? "FRIDAY" : "You"} · {run.shell} · {run.cwd}
              </p>
            </div>,
            <span title={run.error}>
              <StatusPill
                label={run.ok ? "worked" : run.code === null ? "stopped" : `exit ${run.code}`}
                tone={run.ok ? "accent" : "destructive"}
              />
            </span>,
            tookText(run.ms),
            relativeTime(run.at, now),
            <div className="flex gap-1">
              <Button
                size="sm"
                variant="outline"
                className={SMALL_BUTTON}
                disabled={Boolean(held)}
                title={held || "Run it again in the same shell"}
                aria-label={`Run again: ${run.command}`}
                onClick={() => onAgain(run)}
              >
                <Play className="size-3.5" /> Again
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className={SMALL_BUTTON}
                aria-label={`Save: ${run.command}`}
                onClick={() => onSave(run.command)}
              >
                <BookmarkPlus className="size-3.5" /> Save
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className={SMALL_BUTTON}
                aria-label={`Copy: ${run.command}`}
                onClick={() => onCopy(run.command, "The command")}
              >
                <Copy className="size-3.5" /> Copy
              </Button>
              {run.ok ? null : (
                <Button
                  size="sm"
                  variant="ghost"
                  className={SMALL_BUTTON}
                  aria-label={`Ask why it failed: ${run.command}`}
                  onClick={() => onAsk(run)}
                >
                  <MessageSquare className="size-3.5" /> Why
                </Button>
              )}
            </div>,
          ])}
        />
      ) : (
        <EmptyState
          icon={History}
          title={runs.length ? "No command matches" : "No command ran yet"}
          hint={
            runs.length
              ? "Change the search or the filter."
              : "Commands you or FRIDAY run in the console are listed here until FRIDAY closes."
          }
        />
      )}
    </HudPanel>
  );
}
