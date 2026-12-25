/** What FRIDAY is writing or has written this session, one kind at a time, from the one forge store (page, chat, voice). */
import { useMemo, useSyncExternalStore } from "react";
import { toolForgeStore, type ToolForgeRun } from "@/lib/friday/brain/tool-forge";
import type { CapabilityKind } from "./capability-model";

const NO_RUNS: ToolForgeRun[] = [];

export function useForgeRuns(kind: CapabilityKind): ToolForgeRun[] {
  const runs = useSyncExternalStore(
    toolForgeStore.subscribe,
    () => toolForgeStore.list(),
    () => NO_RUNS,
  );
  return useMemo(() => runs.filter((run) => (run.tree ?? "tools") === kind), [runs, kind]);
}

export const isForging = (run: ToolForgeRun) => run.stage !== "done" && run.stage !== "failed";

/** Whether FRIDAY writes or tests one of this kind right now, anywhere in the app. One that waits for your yes does not count. */
export const useForging = (kind: CapabilityKind): boolean =>
  useForgeRuns(kind).some((run) => isForging(run) && !run.awaitingApproval);
