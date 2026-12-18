import { useSyncExternalStore } from "react";
import { desktopApi } from "@/lib/friday/desktop";
import { modelRegistry } from "@/lib/friday/model-registry";
import type { AllowSaved } from "@/lib/friday/models-cloud";

/**
 * The saved cloud allowlist, read from the main process once and kept by one small store, so the summary on the Cloud
 * tab and the editor in Manage always agree about what is saved. No timer: it reads when the first block mounts, and
 * again after a save or on Retry. The main process stays the authority; this only reads it and asks it to change.
 */
export type AllowlistSnapshot = {
  phase: "loading" | "ready" | "error" | "offline";
  saved: AllowSaved | null;
  error: string | null;
  saving: boolean;
};

const START: AllowlistSnapshot = { phase: "loading", saved: null, error: null, saving: false };

let snap: AllowlistSnapshot = START;
let started = false;
const listeners = new Set<() => void>();

function publish(next: Partial<AllowlistSnapshot>) {
  snap = { ...snap, ...next };
  listeners.forEach((fn) => fn());
}

async function load(): Promise<void> {
  const api = desktopApi();
  if (!api?.modelAllowlist) {
    publish({ phase: "offline", saved: null, error: null });
    return;
  }
  publish({ phase: "loading", error: null });
  try {
    const row = await api.modelAllowlist();
    publish({
      phase: "ready",
      saved: row
        ? { saved: Boolean(row.saved), ids: row.ids ?? [], paidEnabled: Boolean(row.paidEnabled) }
        : { saved: false, ids: [], paidEnabled: false },
    });
  } catch (error) {
    publish({ phase: "error", error: error instanceof Error ? error.message : String(error) });
  }
}

export const allowlistStore = {
  getSnapshot: (): AllowlistSnapshot => snap,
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
  /** Save the list. An empty list clears the restriction (the main process says so with `cleared`). */
  async save(value: { ids: readonly string[]; paidEnabled: boolean }) {
    const api = desktopApi();
    if (!api?.setModelAllowlist) {
      return { ok: false as const, error: "Saving runs in the FRIDAY desktop app." };
    }
    publish({ saving: true });
    try {
      const result = await api.setModelAllowlist({
        ids: [...value.ids],
        paidEnabled: value.paidEnabled,
      });
      publish({
        saving: false,
        phase: "ready",
        saved: result.cleared
          ? { saved: false, ids: [], paidEnabled: false }
          : {
              saved: true,
              ids: result.ids ?? [...value.ids],
              paidEnabled: Boolean(result.paidEnabled),
            },
      });
      void modelRegistry.refresh(true);
      return { ok: true as const, cleared: Boolean(result.cleared) };
    } catch (error) {
      publish({ saving: false });
      return { ok: false as const, error: error instanceof Error ? error.message : String(error) };
    }
  },
  reset() {
    snap = START;
    started = false;
  },
};

export function useAllowlist(): AllowlistSnapshot {
  return useSyncExternalStore(
    allowlistStore.subscribe,
    allowlistStore.getSnapshot,
    allowlistStore.getSnapshot,
  );
}
