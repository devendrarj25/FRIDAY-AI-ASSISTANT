/**
 * Typed wrappers for the whole-folder update (Settings > Updates > Update the folder): the same engine as
 * `npm run update:root`, run by the main process in a worker (electron/root-update.cjs). The page never touches Git
 * or the token; it sends choices and shows the engine's own events and result.
 */

export type RootRecord = {
  updatedAt: string;
  updatedBy: "" | "in-app" | "cmd" | "assistant" | string;
  sourceCommit: string;
  branch: string;
  builtCommit: string;
  buildId: string;
  version: string;
  localChanges: string[];
  pendingSetup: string[];
  history: Omit<RootRecord, "history" | "schemaVersion">[];
};

export type RootLock =
  | { held: false; stale?: string; who?: string }
  | { held: true; who: string; pid?: number; since: number; handoff?: boolean };

export type RootSnapshot = {
  name: string;
  created: string;
  branch: string;
  from: string;
  to: string;
  finished: boolean;
  exitCode: number | null;
  phase: string;
  undone: boolean;
  files: number;
  bytes: number;
  hasPatch: boolean;
};

export type RootStatus = {
  ok?: boolean;
  error?: string;
  root?: string;
  isCheckout?: boolean;
  head?: string;
  branch?: string;
  detached?: boolean;
  remote?: string;
  remoteOfficial?: boolean;
  needsTrust?: boolean;
  dirtyFiles?: string[];
  shallow?: boolean;
  branches?: string[];
  record?: RootRecord;
  lock?: RootLock;
  snapshots?: RootSnapshot[];
  pendingSetup?: string[];
  stale?: { state: "current" | "stale" | "unknown"; reason: string };
  running?: boolean;
  packaged?: boolean;
  connected?: { repo: string; branch: string };
};

export type RootRow = { state: string; what: string; detail: string };

/** Engine exit classes: 0 done, 1 failed, 2 refused, 3 diverged, 4 collision, 5 data restored, 6 cancelled. */
export type RootResult = {
  ok?: boolean;
  busy?: boolean;
  declined?: boolean;
  error?: string;
  code?: number;
  message?: string;
  rows?: RootRow[];
  snapshot?: string;
  from?: string;
  to?: string;
  branch?: string;
  upToDate?: boolean;
  commitsAhead?: number;
  changedCount?: number;
  changedFiles?: { path: string; state: string }[] | Record<string, string>[];
  localChanged?: string[];
  overlap?: string[];
  needsYou?: string[];
  needsTrust?: boolean;
  notCheckout?: boolean;
  phase?: string;
  pendingSetup?: string[];
  dataCounts?: Record<string, number>;
  dataFiles?: number;
  dataPlaces?: number;
};

export type RootEvent =
  | { type: "step"; step: number; steps: number; text: string; at: number; op?: string }
  | { type: "row"; row: RootRow; at: number; op?: string }
  | { type: "fetch"; phase: string; percent: number; line: string; at: number; op?: string }
  | { type: "log"; line: string; scope?: string; at: number; op?: string }
  | { type: "done"; at: number; op?: string };

export type RootApplyChoice = {
  keepLocal?: boolean;
  discardLocal?: boolean;
  switchBranch?: boolean;
  build?: boolean;
  branch?: string;
};

type RootBridge = {
  rootUpdateStatus?: () => Promise<RootStatus>;
  rootUpdateCheck?: (payload?: RootApplyChoice) => Promise<RootResult>;
  rootUpdateApply?: (payload?: RootApplyChoice) => Promise<RootResult>;
  rootUpdateCancel?: () => Promise<unknown>;
  rootUpdateUndo?: (payload?: { snapshot?: string }) => Promise<RootResult>;
  rootUpdateRetrySetup?: () => Promise<RootResult>;
  rootUpdateSnapshots?: () => Promise<{ ok: boolean; snapshots?: RootSnapshot[] }>;
  rootUpdateRemoveSnapshot?: (payload: {
    name: string;
  }) => Promise<{ ok: boolean; error?: string }>;
  rootUpdateTrustFolder?: () => Promise<{ ok: boolean; error?: string; declined?: boolean }>;
  onRootUpdateProgress?: (fn: (event: RootEvent) => void) => () => void;
};

const bridge = (): RootBridge | undefined =>
  typeof window === "undefined" ? undefined : (window.friday as unknown as RootBridge | undefined);

const DESKTOP_ONLY = "Updating the folder runs in the installed FRIDAY desktop app.";

export const rootUpdateAvailable = () => Boolean(bridge()?.rootUpdateStatus);
export const rootUpdateStatus = async (): Promise<RootStatus> =>
  (await bridge()?.rootUpdateStatus?.()) ?? { ok: false, error: DESKTOP_ONLY };
export const rootUpdateCheck = async (choice?: RootApplyChoice): Promise<RootResult> =>
  (await bridge()?.rootUpdateCheck?.(choice)) ?? { ok: false, error: DESKTOP_ONLY };
export const rootUpdateApply = async (choice?: RootApplyChoice): Promise<RootResult> =>
  (await bridge()?.rootUpdateApply?.(choice)) ?? { ok: false, error: DESKTOP_ONLY };
export const rootUpdateCancel = async () => bridge()?.rootUpdateCancel?.();
export const rootUpdateUndo = async (snapshot?: string): Promise<RootResult> =>
  (await bridge()?.rootUpdateUndo?.(snapshot ? { snapshot } : {})) ?? {
    ok: false,
    error: DESKTOP_ONLY,
  };
export const rootUpdateRetrySetup = async (): Promise<RootResult> =>
  (await bridge()?.rootUpdateRetrySetup?.()) ?? { ok: false, error: DESKTOP_ONLY };
export const rootUpdateSnapshots = async () =>
  (await bridge()?.rootUpdateSnapshots?.()) ?? { ok: false, snapshots: [] };
export const rootUpdateRemoveSnapshot = async (name: string) =>
  (await bridge()?.rootUpdateRemoveSnapshot?.({ name })) ?? { ok: false, error: DESKTOP_ONLY };
export const rootUpdateTrustFolder = async () =>
  (await bridge()?.rootUpdateTrustFolder?.()) ?? { ok: false, error: DESKTOP_ONLY };
export const onRootUpdateProgress = (fn: (event: RootEvent) => void) =>
  bridge()?.onRootUpdateProgress?.(fn);

/** The eight steps of the engine, in order, for the live list (the engine names each one as it starts). */
export const ROOT_STEPS = 8;

/** A plain, honest sentence for each exit class of the engine. */
export function describeRootResult(result: RootResult, check: boolean): string {
  if (result.busy) return result.error || "Another update is running. Wait for it to finish.";
  if (result.declined) return "Nothing was changed.";
  const code = result.code;
  if (code === undefined) return result.error || "The folder update did not answer.";
  const detail = (result.message || "").trim();
  if (code === 0 && check) {
    return result.upToDate
      ? "The folder is already on the newest commit. Nothing would change."
      : `${result.commitsAhead ?? 0} new commit(s) are on GitHub and ${result.changedCount ?? 0} file(s) would change. Nothing was changed yet.`;
  }
  if (code === 0) {
    return result.upToDate
      ? "The folder was already on the newest commit."
      : "The folder was updated and your data was checked and is unchanged.";
  }
  if (code === 3)
    return detail || "This folder has commits GitHub does not have, so nothing was changed.";
  if (code === 4) return detail || "A file you made would be overwritten, so nothing was changed.";
  if (code === 5)
    return (
      detail || "A protected file changed during the update and was put back from the snapshot."
    );
  if (code === 6) return "Cancelled. Nothing was changed.";
  return detail || result.error || "The folder update did not finish. Nothing was changed.";
}

export const lockHolderText = (lock?: RootLock): string =>
  lock && lock.held
    ? `Another update is running (${lock.who}). Buttons that change files are off until it ends.`
    : "";
