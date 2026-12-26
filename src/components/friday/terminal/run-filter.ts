/** The filters of the command history. Pure. */
import type { ConsoleRun } from "@/lib/friday/ops-engine";

export type RunFilter = "all" | "ok" | "failed" | "friday";

export function filterRuns(
  runs: readonly ConsoleRun[],
  filter: RunFilter,
  query = "",
): ConsoleRun[] {
  const wanted = query.trim().toLowerCase();
  return runs.filter(
    (run) =>
      (filter === "all" ||
        (filter === "ok" && run.ok) ||
        (filter === "failed" && !run.ok) ||
        (filter === "friday" && run.by === "friday")) &&
      (!wanted || `${run.command} ${run.cwd}`.toLowerCase().includes(wanted)),
  );
}

export const tookText = (ms: number): string =>
  ms < 1000
    ? `${ms} ms`
    : ms < 60_000
      ? `${(ms / 1000).toFixed(1)} s`
      : `${Math.round(ms / 60_000)} min`;
