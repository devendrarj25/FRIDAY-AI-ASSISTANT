/**
 * One shared store for the update flow, so the "Updating FRIDAY" dialog, the "Update complete" dialog and Settings →
 * Updates read the same facts. It listens to the bridge events once (no timer of its own) and is hydrated from main's
 * saved state, so a page switch, a late window or a restart never loses what the owner must be told.
 */
import { useSyncExternalStore } from "react";
import {
  githubBridgeAvailable,
  onGithubUpdate,
  type GithubCheck,
  githubUpdateState,
  onGithubDownloadProgress,
  onGithubUpdateHealth,
  type UpdateDownloadProgress,
  type UpdateHealth,
} from "./github-updates";

export type UpdatePhase =
  "idle" | "downloading" | "verifying" | "backing-up" | "handing-over" | "closing";

export type UpdateOutcome =
  | { kind: "complete"; from: string | null; to: string; backup: string | null }
  | {
      kind: "failed";
      message: string;
      backup: string | null;
      version: string | null;
      previousInstaller: string | null;
    };

export type UpdateStoreState = {
  /** The last live transfer or step; null when nothing runs. */
  progress: UpdateDownloadProgress | null;
  /** An install the owner started is in flight (download, verify, back up, hand over, close). */
  applying: boolean;
  /** The flow ends in an install (the global dialog shows); false for a download-only job. */
  installing: boolean;
  phase: UpdatePhase;
  version: string | null;
  /** What happened at the last start after an update; shown once, then acknowledged in main. */
  outcome: UpdateOutcome | null;
  /** The newest check result (manual or background), so Settings → Updates opens already filled. */
  lastCheck: GithubCheck | null;
  hydrated: boolean;
};

const EMPTY: UpdateStoreState = {
  progress: null,
  applying: false,
  installing: false,
  phase: "idle",
  version: null,
  outcome: null,
  lastCheck: null,
  hydrated: false,
};

let state: UpdateStoreState = EMPTY;
const listeners = new Set<() => void>();
const set = (next: Partial<UpdateStoreState>) => {
  state = { ...state, ...next };
  for (const fn of listeners) fn();
};

/** The phase main (or the downloader) names, in the owner's order. */
export function phaseOf(progress: UpdateDownloadProgress | null | undefined): UpdatePhase {
  const text = `${progress?.phase ?? ""} ${progress?.state ?? ""}`;
  if (/clos/i.test(text)) return "closing";
  if (/hand/i.test(text)) return "handing-over";
  if (/back/i.test(text)) return "backing-up";
  if (/verif|check/i.test(text)) return "verifying";
  if (/download|retry|stag/i.test(text)) return "downloading";
  return "idle";
}

/** Percent of the whole update: the download is the first half, the four steps after it fill the rest. */
export function overallPercent(
  progress: UpdateDownloadProgress | null | undefined,
  phase: UpdatePhase,
): number | null {
  if (!progress) return null;
  const own =
    typeof progress.percent === "number" ? Math.max(0, Math.min(100, progress.percent)) : null;
  if (phase === "downloading") return own === null ? null : Math.round(own / 2);
  if (own === null) return null;
  return 50 + Math.round(own / 2);
}

export const updateStore = {
  get: () => state,
  subscribe(fn: () => void) {
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  },
  /** The owner pressed Install: from here the global dialog follows the update until main quits. */
  begin(version?: string | null, install = true) {
    set({
      applying: true,
      installing: install,
      phase: "downloading",
      version: version ?? state.version,
      progress: null,
    });
  },
  /** The install ended without handing over (error, cancel, or only staged). */
  end() {
    set({ applying: false, installing: false, phase: "idle", progress: null });
  },
  clearProgress() {
    set({ progress: null });
  },
  rememberCheck(check: GithubCheck | null) {
    set({ lastCheck: check });
  },
  /** Fold one progress event in. */
  progress(next: UpdateDownloadProgress) {
    const phase = phaseOf(next);
    const version = (next as { version?: string }).version;
    set({
      progress: next,
      ...(state.applying && phase !== "idle" ? { phase } : {}),
      ...(version ? { version } : {}),
    });
  },
  /** A health event or saved record from the start after an update. */
  health(health: UpdateHealth & { from?: string | null }) {
    if (health.state === "updated") {
      set({
        outcome: {
          kind: "complete",
          from: health.from ?? null,
          to: String(health.version ?? ""),
          backup: health.backup ?? null,
        },
      });
    } else if (health.state === "failed") {
      set({
        outcome: {
          kind: "failed",
          message: health.message || "The last update did not start.",
          backup: health.backup ?? null,
          version: health.expected ?? health.version ?? null,
          previousInstaller: health.previousInstaller ?? null,
        },
      });
    }
  },
  /** Close the notice. A completed update is acknowledged in main so it never shows twice. */
  dismiss() {
    const outcome = state.outcome;
    set({ outcome: null });
    if (outcome?.kind === "complete") void githubUpdateState("result").catch(() => undefined);
    else void githubUpdateState(true).catch(() => undefined);
  },
  reset() {
    state = EMPTY;
    started = false;
    for (const fn of listeners) fn();
  },
};

let started = false;

/** Hook the bridge once and read the saved state. Safe to call again; returns nothing to clean up on purpose. */
export function startUpdateStore(): void {
  if (started || !githubBridgeAvailable()) return;
  started = true;
  onGithubDownloadProgress((next) => updateStore.progress(next));
  onGithubUpdate((check) => updateStore.rememberCheck(check));
  onGithubUpdateHealth((health) => updateStore.health(health));
  void githubUpdateState()
    .then((saved) => {
      if (saved.justUpdated) {
        updateStore.health({
          ok: true,
          state: "updated",
          version: saved.justUpdated.to,
          from: saved.justUpdated.from,
          backup: saved.justUpdated.backup,
        });
      } else if (saved.pending?.state === "failed" && !state.outcome) {
        updateStore.health({
          ok: false,
          state: "failed",
          ...(saved.pending.version ? { expected: saved.pending.version } : {}),
          backup: saved.pending.backup ?? null,
          ...(saved.message ? { message: saved.message } : {}),
        });
      }
    })
    .catch(() => undefined)
    .finally(() => set({ hydrated: true }));
}

export const useUpdateStore = (): UpdateStoreState =>
  useSyncExternalStore(updateStore.subscribe, updateStore.get, updateStore.get);
