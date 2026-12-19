import { useEffect, useMemo, useSyncExternalStore } from "react";
import { desktopApi, isDesktopApp, type EngineStatus } from "@/lib/friday/desktop";
import { livePoller } from "@/lib/friday/live-poll";

/**
 * The engines the desktop starts and stops by id (`models:engines`), with whether each runs and can start: the live
 * half of "More engines". One read, one poll on the shared poller while the panel is mounted, and again right after a
 * start, a stop or an install.
 */
export type EngineListSnapshot = {
  phase: "offline" | "loading" | "ready" | "error";
  engines: EngineStatus[] | null;
  error: string;
};

const POLL_KEY = "models.engine-list";
const EVERY_MS = 20_000;

let snapshot: EngineListSnapshot = {
  phase: isDesktopApp() ? "loading" : "offline",
  engines: null,
  error: "",
};
const listeners = new Set<() => void>();
let inFlight: Promise<void> | null = null;

const emit = (next: EngineListSnapshot) => {
  snapshot = next;
  for (const listener of listeners) listener();
};

/** Read the engine list once; calls in flight share one read. A failed read keeps the last good list. */
export function refreshEngineList(): Promise<void> {
  const api = desktopApi();
  if (!api?.modelEngines) {
    emit({ phase: "offline", engines: null, error: "" });
    return Promise.resolve();
  }
  inFlight ||= api
    .modelEngines()
    .then((engines) =>
      emit({ phase: "ready", engines: Array.isArray(engines) ? engines : [], error: "" }),
    )
    .catch((error: unknown) =>
      emit({
        phase: "error",
        engines: snapshot.engines,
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

export function useEngineList(): EngineListSnapshot & { refresh: () => Promise<void> } {
  const view = useSyncExternalStore(
    subscribe,
    () => snapshot,
    () => snapshot,
  );
  useEffect(() => {
    if (!desktopApi()?.modelEngines) return;
    void refreshEngineList();
    return livePoller().subscribe(POLL_KEY, refreshEngineList, EVERY_MS, undefined, false);
  }, []);
  return useMemo(() => ({ ...view, refresh: refreshEngineList }), [view]);
}

export function resetEngineListForTest(): void {
  snapshot = { phase: isDesktopApp() ? "loading" : "offline", engines: null, error: "" };
  inFlight = null;
  listeners.clear();
}
