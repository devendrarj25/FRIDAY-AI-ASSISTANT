import { useSyncExternalStore } from "react";
import { desktopApi, type KnowledgeStatusRow } from "@/lib/friday/desktop";

/**
 * The pricing evidence rows (which official page proves which provider's free models, how old the copy is), read from the
 * main process. One store, read when the first block mounts and again after a refresh: no timer. The Free models block
 * (Cloud) and the Free proof block (Limits) show the same rows, so they read the same copy.
 */
export type KnowledgeSnapshot = {
  phase: "loading" | "ready" | "error" | "offline";
  rows: KnowledgeStatusRow[];
  error: string | null;
};

const START: KnowledgeSnapshot = { phase: "loading", rows: [], error: null };
let snap: KnowledgeSnapshot = START;
let started = false;
const listeners = new Set<() => void>();

function publish(next: Partial<KnowledgeSnapshot>) {
  snap = { ...snap, ...next };
  listeners.forEach((fn) => fn());
}

async function load(): Promise<void> {
  const api = desktopApi();
  if (!api?.knowledgeStatus) {
    publish({ phase: "offline", rows: [], error: null });
    return;
  }
  publish({ phase: "loading", error: null });
  try {
    const rows = await api.knowledgeStatus();
    publish({ phase: "ready", rows: Array.isArray(rows) ? rows : [] });
  } catch (error) {
    publish({ phase: "error", error: error instanceof Error ? error.message : String(error) });
  }
}

export const knowledgeStore = {
  getSnapshot: (): KnowledgeSnapshot => snap,
  subscribe(fn: () => void) {
    listeners.add(fn);
    if (!started) {
      started = true;
      void load();
    }
    return () => {
      listeners.delete(fn);
    };
  },
  load,
  reset() {
    snap = START;
    started = false;
  },
};

export function useKnowledgeRows(): KnowledgeSnapshot {
  return useSyncExternalStore(
    knowledgeStore.subscribe,
    knowledgeStore.getSnapshot,
    knowledgeStore.getSnapshot,
  );
}
