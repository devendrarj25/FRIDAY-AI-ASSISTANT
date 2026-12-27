import { useMemo, useSyncExternalStore } from "react";
import { desktopApi, isDesktopApp, type RunnerActionResult, type RunnersState } from "./desktop";

/**
 * Which runner serves each model on this PC (`runners:state`), shared by the Models page, the HUD, Settings and chat.
 * One read on first use, then the main process sends the new state after every change (`runners:changed`); no timer.
 */
export type RunnersSnapshot = {
  phase: "offline" | "loading" | "ready" | "error";
  state: RunnersState | null;
  error: string;
};

const first = (): RunnersSnapshot => ({
  phase: isDesktopApp() ? "loading" : "offline",
  state: null,
  error: "",
});

let snapshot: RunnersSnapshot = first();
const listeners = new Set<() => void>();
let inFlight: Promise<void> | null = null;
let stopFeed: (() => void) | null = null;
let feedOf: unknown = null;

const usable = (state: unknown): state is RunnersState =>
  Boolean(state) && Array.isArray((state as RunnersState).llamacpp?.models);

const emit = (next: RunnersSnapshot) => {
  snapshot = next;
  for (const listener of listeners) listener();
};

/** Listen to the desktop's own changes once per window; a test that swaps the bridge gets a fresh feed. */
function listen(): void {
  const api = desktopApi();
  if (!api?.onRunnersChanged || feedOf === api) return;
  stopFeed?.();
  feedOf = api;
  const stop = api.onRunnersChanged((state) => {
    if (usable(state)) emit({ phase: "ready", state, error: "" });
    else void refreshRunners();
  });
  stopFeed = typeof stop === "function" ? stop : null;
}

/** Read the state again. Calls in flight share one read, and a failed read keeps the last good state. */
export function refreshRunners(): Promise<void> {
  const api = desktopApi();
  if (!api?.runnersState) {
    emit({ phase: "offline", state: null, error: "" });
    return Promise.resolve();
  }
  listen();
  inFlight ||= api
    .runnersState()
    .then((state) => {
      if (!usable(state)) throw new Error("FRIDAY did not report her runners");
      emit({ phase: "ready", state, error: "" });
    })
    .catch((error: unknown) =>
      emit({
        phase: "error",
        state: snapshot.state,
        error: error instanceof Error ? error.message : String(error),
      }),
    )
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}

/** The last state, for callers that are not components. */
export const runnersSnapshot = (): RunnersSnapshot => snapshot;

export function subscribeRunners(listener: () => void): () => void {
  listeners.add(listener);
  // The first one to look reads; the feed then keeps it fresh for everyone.
  if (snapshot.phase !== "ready" || feedOf !== desktopApi()) void refreshRunners();
  return () => {
    listeners.delete(listener);
  };
}

export function useRunners(): RunnersSnapshot & { refresh: () => Promise<void> } {
  const view = useSyncExternalStore(subscribeRunners, runnersSnapshot, runnersSnapshot);
  return useMemo(() => ({ ...view, refresh: refreshRunners }), [view]);
}

async function act(run: (() => Promise<RunnerActionResult>) | undefined): Promise<string> {
  if (!run) return "This runs in the FRIDAY desktop app on this PC.";
  try {
    const done = await run();
    await refreshRunners();
    return done?.ok ? "" : (done?.error ?? done?.reason ?? "it was refused");
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/** Test a model on the main runner again. "" when it runs there now, else why not. */
export const retryMainRunner = (tag: string): Promise<string> => {
  const retry = desktopApi()?.retryRunner;
  return act(retry && (() => retry(tag)));
};

/** The owner's runner for one model ("" follows FRIDAY's order). "" when it is stored, else why not. */
export const pickRunner = (tag: string, runner: string): Promise<string> => {
  const choose = desktopApi()?.chooseRunner;
  return act(choose && (() => choose(tag, runner)));
};

export function resetRunnersForTest(): void {
  stopFeed?.();
  stopFeed = null;
  feedOf = null;
  inFlight = null;
  snapshot = first();
  listeners.clear();
}
