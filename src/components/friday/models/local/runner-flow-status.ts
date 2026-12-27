import { useEffect, useMemo, useSyncExternalStore } from "react";
import { desktopApi, isDesktopApp, type LocalModelStatus } from "@/lib/friday/desktop";
import { livePoller } from "@/lib/friday/live-poll";
import { mainRunnerLive } from "@/lib/friday/runners-view";
import { useRunners } from "@/lib/friday/use-runners";

/**
 * The status of the local engines (Ollama, LM Studio, llama.cpp ...) as the desktop reads it, shared by the engine chips
 * in Live Runtime and the launcher tiles in Engines and launchers: one read, one poll, so the two never disagree. It is
 * read on the shared poller while a block that shows it is mounted, and again right after an install or a start.
 * llama.cpp, the main runner, has a live state of its own (`runners:state`), and its row here is made from that one.
 */
export type RunnerStatusSnapshot = {
  phase: "offline" | "loading" | "ready" | "error";
  status: LocalModelStatus | null;
  error: string;
};

const POLL_KEY = "models.local-status";
const EVERY_MS = 20_000;

let snapshot: RunnerStatusSnapshot = {
  phase: isDesktopApp() ? "loading" : "offline",
  status: null,
  error: "",
};
const listeners = new Set<() => void>();
let inFlight: Promise<void> | null = null;

const emit = (next: RunnerStatusSnapshot) => {
  snapshot = next;
  for (const listener of listeners) listener();
};

/** Read the status once; calls in flight share one read. A failed read keeps the last good status. */
export function refreshRunnerStatus(): Promise<void> {
  const api = desktopApi();
  if (!api?.localModelStatus) {
    emit({ phase: "offline", status: null, error: "" });
    return Promise.resolve();
  }
  inFlight ||= api
    .localModelStatus()
    .then((status) => emit({ phase: "ready", status, error: "" }))
    .catch((error: unknown) =>
      emit({
        phase: "error",
        status: snapshot.status,
        error: error instanceof Error ? error.message : String(error),
      }),
    )
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useRunnerStatus(): RunnerStatusSnapshot & { refresh: () => Promise<void> } {
  const view = useSyncExternalStore(
    subscribe,
    () => snapshot,
    () => snapshot,
  );
  useEffect(() => {
    if (!desktopApi()?.localModelStatus) return;
    void refreshRunnerStatus();
    return livePoller().subscribe(POLL_KEY, refreshRunnerStatus, EVERY_MS, undefined, false);
  }, []);
  const main = useRunners().state;
  return useMemo(() => {
    const status =
      view.status && main
        ? {
            ...view.status,
            runners: [
              mainRunnerLive(main),
              ...view.status.runners.filter((row) => row.id !== "llamacpp"),
            ],
          }
        : view.status;
    return { ...view, status, refresh: refreshRunnerStatus };
  }, [view, main]);
}

export function resetRunnerStatusForTest(): void {
  snapshot = { phase: isDesktopApp() ? "loading" : "offline", status: null, error: "" };
  inFlight = null;
  listeners.clear();
}
