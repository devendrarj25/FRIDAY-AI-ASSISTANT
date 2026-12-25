/** The tools FRIDAY is writing or has written this session, from the one forge store (the page, chat and voice share it). */
import { useSyncExternalStore } from "react";
import { toolForgeStore, type ToolForgeRun } from "@/lib/friday/brain/tool-forge";

const NO_RUNS: ToolForgeRun[] = [];

export const useForgeRuns = () =>
  useSyncExternalStore(
    toolForgeStore.subscribe,
    () => toolForgeStore.list(),
    () => NO_RUNS,
  );

export const isForging = (run: ToolForgeRun) => run.stage !== "done" && run.stage !== "failed";

/** Whether FRIDAY writes or tests a tool right now, anywhere in the app. One that waits for your yes does not count. */
export const useForging = (): boolean =>
  useForgeRuns().some((run) => isForging(run) && !run.awaitingApproval);
