/**
 * What is running now, from the one status the main process already keeps (`governor:status`): which plugins and MCP
 * servers the capability host has started, which local models are held in memory, and how the last turn was routed.
 * Nothing here starts a timer: the store reads on first use, on a governor notice, on a capability change and after
 * each action, so a page that is not open costs nothing. Pure helpers are exported for the pages and the tests.
 */
import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import {
  desktopApi,
  isDesktopApp,
  type CapabilityLiveRow,
  type ChatRoute,
  type GovernorStatus,
} from "./desktop";

/** The four states an owner sees; `starting` and `stopping` are the moments between them. */
export type CapabilityRunState = "cold" | "starting" | "ready" | "idle" | "stopping" | "failed";

export const RUN_STATE_LABELS: Record<CapabilityRunState, string> = {
  cold: "Cold",
  starting: "Starting",
  ready: "Ready",
  idle: "Idle",
  stopping: "Stopping",
  failed: "Failed",
};

export const RUN_STATE_TONES: Record<
  CapabilityRunState,
  "primary" | "accent" | "warning" | "destructive" | "muted"
> = {
  cold: "muted",
  starting: "warning",
  ready: "accent",
  idle: "primary",
  stopping: "warning",
  failed: "destructive",
};

/** A host state name as one of the owner's states. An item the host does not list is cold. */
export function runStateOf(
  row: Pick<CapabilityLiveRow, "state"> | null | undefined,
): CapabilityRunState {
  switch (row?.state) {
    case "warming":
      return "starting";
    case "ready":
      return "ready";
    case "idle":
      return "idle";
    case "stopping":
      return "stopping";
    case "failed":
      return "failed";
    default:
      return "cold";
  }
}

/** The live rows by id. */
export function liveById(status: GovernorStatus | null): Map<string, CapabilityLiveRow> {
  const map = new Map<string, CapabilityLiveRow>();
  for (const row of status?.capabilities?.live ?? []) if (row?.id) map.set(row.id, row);
  return map;
}

/** "just now", "3 min ago", "2 h ago": when an item was last used; "never used" when it has not been. */
export function lastUsedText(lastUsedAt: number | null | undefined, now: number): string {
  if (!lastUsedAt || lastUsedAt <= 0) return "never used";
  const seconds = Math.max(0, Math.round((now - lastUsedAt) / 1000));
  if (seconds < 45) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  return `${Math.round(minutes / 60)} h ago`;
}

/** Which of the plugin or MCP rows may be started, stopped or retried in this state. */
export function runActions(state: CapabilityRunState): { start: boolean; stop: boolean } {
  return {
    start: state === "cold" || state === "failed" || state === "idle",
    stop: state === "ready" || state === "idle" || state === "starting" || state === "failed",
  };
}

/** One line for the status area: what is loaded right now. Empty parts are left out; nothing loaded says so. */
export function loadedNowLine(status: GovernorStatus | null): string {
  if (!status) return "not reported";
  const models = status.resident?.length ?? 0;
  const live = status.capabilities?.live ?? [];
  const running = live.filter(
    (row) => row.state === "ready" || row.state === "idle" || row.state === "warming",
  );
  const plugins = running.filter((row) => row.kind !== "mcp").length;
  const mcp = running.filter((row) => row.kind === "mcp").length;
  const parts: string[] = [];
  if (models) parts.push(`${models} local ${models === 1 ? "model" : "models"}`);
  if (plugins) parts.push(`${plugins} ${plugins === 1 ? "plugin" : "plugins"}`);
  if (mcp) parts.push(`${mcp} MCP ${mcp === 1 ? "server" : "servers"}`);
  return parts.length ? parts.join(" · ") : "nothing loaded";
}

/** The route line of the last turn, or empty when there is none. */
export function routeLineOf(route: Pick<ChatRoute, "reason"> | null | undefined): string {
  return route?.reason?.trim() || "";
}

/** The shapes where two models ran or one stood in for another: worth a line beside the answer. */
const NOTABLE_SHAPES = new Set(["cascade-up", "cascade-down", "hedge", "race", "ensemble"]);
export const isNotableRoute = (
  route: Pick<ChatRoute, "strategy" | "reason"> | null | undefined,
): boolean => Boolean(route && NOTABLE_SHAPES.has(route.strategy) && routeLineOf(route));

// ---------------------------------------------------------------- the shared store

type Phase = "loading" | "offline" | "error" | "ready";
export type RuntimeSnapshot = {
  phase: Phase;
  status: GovernorStatus | null;
  error: string;
  at: number;
};

let snapshot: RuntimeSnapshot = {
  phase: isDesktopApp() ? "loading" : "offline",
  status: null,
  error: "",
  at: 0,
};
const listeners = new Set<() => void>();
let inFlight: Promise<void> | null = null;
let stopFeeds: Array<() => void> = [];

const emit = (next: RuntimeSnapshot) => {
  snapshot = next;
  for (const listener of listeners) listener();
};

/** The last status the shared store read, for callers that are not components (the brain). */
export const runtimeSnapshot = (): RuntimeSnapshot => snapshot;

/** Read the status once (calls in flight share one read). A failed read keeps the last good status. */
export function refreshRuntime(): Promise<void> {
  const api = desktopApi();
  if (!api?.governorStatus) {
    emit({ phase: "offline", status: null, error: "", at: Date.now() });
    return Promise.resolve();
  }
  inFlight ||= api
    .governorStatus()
    .then((status) => {
      if (!status || status.ok === false) {
        throw new Error(String(status?.error || "FRIDAY did not report what is running"));
      }
      emit({ phase: "ready", status, error: "", at: Date.now() });
    })
    .catch((error) => {
      emit({
        phase: "error",
        status: snapshot.status,
        error: error instanceof Error ? error.message : String(error),
        at: Date.now(),
      });
    })
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) {
    const api = desktopApi();
    const again = () => void refreshRuntime();
    const feeds = [
      api?.onGovernorNotice?.(again),
      (
        api as { onCapabilitiesChanged?: (cb: () => void) => () => void } | undefined
      )?.onCapabilitiesChanged?.(again),
    ];
    stopFeeds = feeds.filter((feed): feed is () => void => typeof feed === "function");
    void refreshRuntime();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      for (const stop of stopFeeds) stop();
      stopFeeds = [];
    }
  };
}

/** The shared runtime status. Any number of components share one read and one pair of feeds. */
export function useRuntimeStatus(): RuntimeSnapshot & { refresh: () => Promise<void> } {
  const view = useSyncExternalStore(
    subscribe,
    () => snapshot,
    () => snapshot,
  );
  return useMemo(() => ({ ...view, refresh: refreshRuntime }), [view]);
}

export type RunResult = { ok: boolean; error?: string };

async function act(name: "startCapability" | "stopCapability", id: string): Promise<RunResult> {
  const call = desktopApi()?.[name];
  if (!call) return { ok: false, error: "This needs the FRIDAY desktop app." };
  try {
    const result = await call(id);
    await refreshRuntime();
    return result?.ok ? { ok: true } : { ok: false, error: result?.error || "It did not start." };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export const startCapability = (id: string) => act("startCapability", id);
export const stopCapability = (id: string) => act("stopCapability", id);

// ---------------------------------------------------------------- keep loaded and idle release

/** The "release after idle" choices: minutes, as the residency table scales them (Normal is the table as shipped). */
export const IDLE_PRESETS = [
  { id: "short", label: "Short", minutes: 3 },
  { id: "normal", label: "Normal", minutes: 10 },
  { id: "long", label: "Long", minutes: 30 },
] as const;

export const idlePresetFor = (minutes: number) =>
  IDLE_PRESETS.find((preset) => preset.minutes === minutes) ?? null;

/** A model id in or out of the keep-loaded list; the list is capped at 16 like the main process caps it. */
export function toggleKeepLoaded(ids: readonly string[], id: string): string[] {
  const next = ids.includes(id) ? ids.filter((item) => item !== id) : [...ids, id];
  return next.slice(0, 16);
}

/** Read and change the owner's keep-loaded list through the main process; the list lives in its settings. */
export function useKeepLoaded() {
  const api = desktopApi();
  const supported = Boolean(api?.keepLoadedModels && api?.setKeepLoadedModels);
  const ids = useStoreIds();
  const toggle = useCallback(async (id: string) => {
    const bridge = desktopApi();
    if (!bridge?.setKeepLoadedModels) return false;
    const before = keepLoadedSnapshot;
    emitKeep(toggleKeepLoaded(before, id));
    try {
      const saved = await bridge.setKeepLoadedModels(toggleKeepLoaded(before, id));
      emitKeep(saved?.ids ?? before);
      return true;
    } catch {
      emitKeep(before);
      return false;
    }
  }, []);
  return { supported, ids, toggle };
}

let keepLoadedSnapshot: string[] = [];
const keepListeners = new Set<() => void>();
let keepRead = false;
const emitKeep = (next: string[]) => {
  keepLoadedSnapshot = next;
  for (const listener of keepListeners) listener();
};
function useStoreIds(): string[] {
  useEffect(() => {
    if (keepRead) return;
    keepRead = true;
    void desktopApi()
      ?.keepLoadedModels?.()
      .then((answer) => emitKeep(answer?.ids ?? []))
      .catch(() => {
        keepRead = false;
      });
  }, []);
  return useSyncExternalStore(
    (listener) => {
      keepListeners.add(listener);
      return () => void keepListeners.delete(listener);
    },
    () => keepLoadedSnapshot,
    () => keepLoadedSnapshot,
  );
}

/** Test seam: forget what the stores learned. */
export function resetRuntimeStoresForTest() {
  snapshot = { phase: isDesktopApp() ? "loading" : "offline", status: null, error: "", at: 0 };
  keepLoadedSnapshot = [];
  keepRead = false;
  inFlight = null;
}
