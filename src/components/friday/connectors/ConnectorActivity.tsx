/** What FRIDAY's services did: every call, who asked for it and how it went. What was sent or answered is not kept. */
import { useState } from "react";
import { History } from "lucide-react";
import { EmptyState, FilterTabs, HudPanel, LoadingState } from "@/components/friday/ui";
import { ErrorState } from "@/components/friday/PageStates";
import { RunRows } from "./RunRows";
import type { ConnectorRun } from "./use-connector-runs";

const FILTERS: { key: string; label: string; test: (run: ConnectorRun) => boolean }[] = [
  { key: "all", label: "All", test: () => true },
  { key: "failed", label: "Failed", test: (run) => !run.ok },
  {
    key: "alone",
    label: "Without you",
    test: (run) => /^(?:workflow|agent|event|schedule)$/.test(run.trigger ?? ""),
  },
  { key: "channel", label: "Channels", test: (run) => run.trigger === "channel" },
];

export function ConnectorActivity({
  runs,
  error,
  now,
  nameOf,
  onRetry,
}: {
  runs: ConnectorRun[] | null;
  error: string | null;
  now: number;
  nameOf: (id: string) => string;
  onRetry: () => void;
}) {
  const [filter, setFilter] = useState("all");
  const rows = runs ?? [];
  const shown = rows.filter(FILTERS.find((row) => row.key === filter)!.test);
  return (
    <HudPanel
      title="Recent calls"
      icon={History}
      hint="what was sent is not kept"
      actions={
        <FilterTabs
          label="Which calls"
          value={filter}
          onChange={setFilter}
          tabs={FILTERS.map((row) => ({
            key: row.key,
            label: `${row.label} (${rows.filter(row.test).length})`,
          }))}
        />
      }
    >
      {error ? (
        <ErrorState title="The run log could not be read" error={error} onRetry={onRetry} />
      ) : runs === null ? (
        <LoadingState label="Reading the run log…" rows={3} />
      ) : shown.length ? (
        <RunRows runs={shown} now={now} nameOf={nameOf} />
      ) : (
        <EmptyState
          icon={History}
          title={rows.length ? "No call matches this filter" : "Nothing was called yet"}
          hint={
            rows.length
              ? "Choose All to see every call."
              : "What chat, workflows, plugins and channels ask of your services shows here."
          }
        />
      )}
    </HudPanel>
  );
}
