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
  pendingVersion?: string;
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

/** One saved copy an update left (any of the three kinds) and the CMD line that restores it. */
export type SavedCopy = {
  kind: "root-snapshot" | "release-backup" | "import-backup";
  /** Root-relative path with forward slashes; the same text the restore command takes. */
  id: string;
  name: string;
  created: string;
  summary: string;
  restorable: boolean;
  command: string;
};

export type RootStatus = {
  ok?: boolean;
  error?: string;
  /** The read was refused because another read or job held the worker (older main): not a broken folder. */
  busy?: boolean;
  root?: string;
  isCheckout?: boolean;
  /** A FRIDAY source tree is here (package.json and config/friday-version.json); an installed app's data folder has none. */
  sourceFolder?: boolean;
  remoteName?: string;
  savedRepo?: string;
  savedBranch?: string;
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
  backups?: SavedCopy[];
  pendingSetup?: string[];
  stale?: { state: "current" | "stale" | "unknown"; reason: string };
  /** A folder job runs now (in this app; the CMD route shows as `lock`). Always a plain boolean from main. */
  running?: boolean;
  /** Which job runs when `running` is true ("apply", "build", ...), or "". */
  runningOp?: string;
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
  /** An installed app: its program updates from the release installer, not from the folder route. */
  packagedInstall?: boolean;
  /** A private or unreadable repository: a read-only token (Settings > Updates > Repository) is needed. */
  needsToken?: boolean;
  /** GitHub did not say which commit is newest (so no count is honest). */
  unknownHead?: boolean;
  /** A folder without .git: the source (GitHub or a zip) has to be chosen first. */
  needsSource?: boolean;
  newestCommit?: string;
  currentCommit?: string;
  upstream?: string;
  /** Both histories moved: how many commits each side holds that the other lacks (the owner then chooses merge or rebase). */
  diverged?: { local: number; remote: number };
  /** The way a diverged branch was joined ("merge" or "rebase") and the ref that keeps the owner's own commits. */
  join?: "merge" | "rebase";
  safetyRef?: string;
  built?: boolean;
  buildCode?: number;
  buildLogTail?: string[];
  runningInside?: boolean;
  missingTools?: string[];
  dataCounts?: Record<string, number>;
  dataFiles?: number;
  dataPlaces?: number;
};

export type RootEvent =
  | { type: "step"; step: number; steps: number; text: string; at: number; op?: string }
  | { type: "row"; row: RootRow; at: number; op?: string }
  | { type: "fetch"; phase: string; percent: number; line: string; at: number; op?: string }
  | { type: "log"; line: string; scope?: string; at: number; op?: string }
  | { type: "done"; at: number; op?: string }
  /** Main's closing event of a job that streams progress (check, apply, undo, retry-setup, build). */
  | { type: "end"; at: number; op?: string; code?: number };

/** The jobs the page shows as a run; a status read, a snapshot list, a removal or a trust fix never are. */
export const ROOT_PROGRESS_OPS = ["check", "apply", "undo", "retry-setup", "build"] as const;
export type RootProgressOp = (typeof ROOT_PROGRESS_OPS)[number];

export type RootRunState = {
  op: RootProgressOp;
  step: number;
  steps: number;
  text: string;
  stepTexts: Record<number, string>;
  rows: RootRow[];
  fetch: { phase: string; percent: number } | null;
  log: string[];
};

/**
 * One progress event folded into the run this page owns. Pure: no run (the page started no job), another job's event,
 * a read-only op or a closing "end"/"done" never creates or changes a run, so a status read or a late event after the
 * job settled can never leave a phantom "running" behind.
 */
export function foldRootEvent(run: RootRunState | null, event: RootEvent): RootRunState | null {
  if (!run) return null;
  if (event.type === "end" || event.type === "done") return run;
  if (event.op && event.op !== run.op) return run;
  const next: RootRunState = { ...run };
  if (event.type === "step") {
    next.step = event.step;
    next.steps = event.steps;
    next.text = event.text;
    next.stepTexts = { ...run.stepTexts, [event.step]: event.text };
  } else if (event.type === "row") next.rows = [...run.rows, event.row].slice(-300);
  else if (event.type === "fetch") next.fetch = { phase: event.phase, percent: event.percent };
  else if (event.type === "log") next.log = [...run.log, event.line].slice(-300);
  else return run;
  return next;
}

/** Where the newest FRIDAY comes from: GitHub, a zip the owner picked (by its opaque id), or this checkout's Git remote. */
export type RootSource = "github" | "local" | "git";

export type RootApplyChoice = {
  keepLocal?: boolean;
  discardLocal?: boolean;
  switchBranch?: boolean;
  build?: boolean;
  branch?: string;
  /** The branch the folder is on now, shown in the native "switch branch" question. */
  currentBranch?: string | undefined;
  /** A downloaded folder: "github" or "local" (the zip is named by zipId, never by a path). "git" keeps the Git route. */
  source?: RootSource;
  zipId?: string | undefined;
  /** A repository the folder really has but that is not the one connected in Settings; main asks the owner natively. */
  remote?: string;
  /** A diverged Git checkout (your commits and GitHub's both moved): the owner's own pick, never made for them. */
  join?: RootJoin;
};

/** How a diverged checkout is joined: GitHub merged into the branch (a merge commit) or the own commits replayed on top. */
export type RootJoin = "merge" | "rebase";

/** What to do with the owner's own edits, mirroring the CLI: merge them in, stop on a clash, or replace them with a patch saved. */
export type RootPolicy = "merge" | "stop" | "replace";

export const ROOT_POLICIES: ReadonlyArray<{ id: RootPolicy; label: string; hint: string }> = [
  {
    id: "merge",
    label: "Merge my edits in",
    hint: "Your edits to files the update also changes are merged in; where the same lines changed the new version is used and yours is saved in the snapshot.",
  },
  {
    id: "stop",
    label: "Stop if my edits clash",
    hint: "Nothing changes when an incoming file overlaps one of your edits. You choose again.",
  },
  {
    id: "replace",
    label: "Replace my edits with GitHub's",
    hint: "Your edits are saved as a patch in the snapshot first, then the files match GitHub.",
  },
];

export const policyChoice = (policy: RootPolicy): RootApplyChoice => ({
  keepLocal: policy === "merge",
  discardLocal: policy === "replace",
});

export type PickedZip = {
  ok: boolean;
  declined?: boolean;
  error?: string;
  id?: string;
  name?: string;
  bytes?: number;
};

type RootBridge = {
  rootUpdateStatus?: () => Promise<RootStatus>;
  rootUpdateCheck?: (payload?: RootApplyChoice) => Promise<RootResult>;
  rootUpdateApply?: (payload?: RootApplyChoice) => Promise<RootResult>;
  rootUpdatePickZip?: () => Promise<PickedZip>;
  rootUpdateBuild?: () => Promise<RootResult>;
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
export const rootUpdatePickZip = async (): Promise<PickedZip> =>
  (await bridge()?.rootUpdatePickZip?.()) ?? { ok: false, error: DESKTOP_ONLY };
export const rootUpdateBuild = async (): Promise<RootResult> =>
  (await bridge()?.rootUpdateBuild?.()) ?? { ok: false, error: DESKTOP_ONLY };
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

/** The folders whose change means the running app is still the old code until FRIDAY restarts. */
const RESTART_PREFIXES = ["electron/", "kernel/", "src/", "package.json"];

/** Does this update leave the running FRIDAY on old code? True when the program's own folders changed. */
export function restartNeeded(result: RootResult): boolean {
  const files = (result.changedFiles ?? []) as { path?: string }[];
  return files.some((f) => RESTART_PREFIXES.some((p) => String(f.path || "").startsWith(p)));
}

/** The files of an incoming update, as { path, state } rows (the engine sends either shape). */
export function changedList(result: RootResult): { path: string; state: string }[] {
  const raw = (result.changedFiles ?? []) as { path?: string; state?: string }[];
  return raw
    .filter((f) => f && f.path)
    .map((f) => ({ path: String(f.path), state: String(f.state || "") }));
}

/** Your edits that stay untouched, and those that overlap an incoming file, from a result. */
export function editGroups(result: RootResult): { untouched: string[]; overlap: string[] } {
  const overlap = result.overlap ?? [];
  const mine = result.localChanged ?? [];
  return { untouched: mine.filter((f) => !overlap.includes(f)), overlap };
}

/**
 * The next step after a failed build: Build the EXE, or, when FRIDAY runs from what the build replaces (release/), where
 * the in-app build is refused, the CMD build after closing FRIDAY.
 */
export const rebuildStep = (result: RootResult): string =>
  result.runningInside
    ? "close FRIDAY and build from CMD: scripts\\build-windows.cmd"
    : "press Build the EXE";

/** A plain, honest sentence for each exit class of the engine. */
export function describeRootResult(result: RootResult, check: boolean): string {
  if (result.busy) return result.error || "Another update is running. Wait for it to finish.";
  if (result.declined) return "Nothing was changed.";
  const code = result.code;
  if (code === undefined) return result.error || "The folder update did not answer.";
  const detail = (result.message || "").trim();
  if (result.packagedInstall) {
    return "This is an installed FRIDAY: its program updates from the release installer. Open Install new EXE.";
  }
  if (result.needsToken) {
    return (
      detail ||
      "GitHub shows no commit of this repository without a sign-in. Save a read-only token in Settings, Updates, Repository and token, then press Retry."
    );
  }
  if (result.needsSource)
    return detail || "Choose where the newest FRIDAY comes from, then press Check.";
  if (code === 0 && result.upToDate && result.built === true && !check) {
    return "The folder was already on the newest commit and the EXE was built.";
  }
  if (code === 0 && result.unknownHead) {
    return detail || "The newest commit is unknown: GitHub did not say. Nothing was changed.";
  }
  if (result.upToDate && result.built === false) {
    return `The folder is already on the newest commit, but the build failed (exit ${result.buildCode ?? code}). The sources were not changed. Read the build output, fix it, then ${rebuildStep(result)}.`;
  }
  if (
    result.phase === "sources-updated-build-failed" ||
    (result.built === false && code !== 0 && code !== 6)
  ) {
    const exit = result.buildCode ?? code;
    return `The folder was updated, but the build failed (exit ${exit}). The sources are new and your data is unchanged. Read the build output, fix it, then ${rebuildStep(result)}.`;
  }
  if (code === 0 && check) {
    if (result.upToDate) return "The folder is already on the newest commit. Nothing would change.";
    const newest = result.newestCommit || result.upstream;
    if (result.commitsAhead === undefined && result.changedCount === undefined) {
      return newest
        ? `A newer commit exists (${newest.slice(0, 12)}); this folder is on ${result.currentCommit ? result.currentCommit.slice(0, 12) : "an unknown commit"}. The file count is known only after the download. Nothing was changed yet.`
        : "The folder can be checked, but no commit count is known yet. Nothing was changed.";
    }
    return `${result.commitsAhead ?? "An unknown number of"} new commit(s) are on GitHub and ${result.changedCount ?? "an unknown number of"} file(s) would change. Nothing was changed yet.`;
  }
  if (code === 0 && result.built === true) {
    return "The folder was updated and the EXE was built. Your data was checked and is unchanged.";
  }
  if (code === 0 && result.built === false) return detail || "The build did not run.";
  if (code === 0) {
    return result.upToDate
      ? "The folder was already on the newest commit."
      : "The folder was updated and your data was checked and is unchanged.";
  }
  if (code === 3 && result.diverged) {
    const { local, remote } = result.diverged;
    return `Your commits and GitHub's both moved (${local} of yours, ${remote} on GitHub). Nothing was changed${check ? " by this check" : ""}. Choose Merge or Rebase below, or stop here.`;
  }
  if (code === 3)
    return detail || "This folder has commits GitHub does not have, so nothing was changed.";
  if (code === 4) return detail || "A file you made would be overwritten, so nothing was changed.";
  if (code === 5)
    return (
      detail || "A protected file changed during the update and was put back from the snapshot."
    );
  if (code === 6) return detail || "Cancelled. Nothing was changed.";
  if (code === 7)
    return detail || "The packages did not install. Run npm run setup, then update again.";
  return detail || result.error || "The folder update did not finish. Nothing was changed.";
}

/** Asks the main process to restart FRIDAY (its own native "Restart now / Later" question). The one restart path. */
export const rootUpdateRestart = async (reason: string): Promise<boolean> => {
  const w = (typeof window === "undefined" ? undefined : window.friday) as
    { confirmRestart?: (reason: string) => Promise<boolean> } | undefined;
  return Boolean(await w?.confirmRestart?.(reason));
};

export const lockHolderText = (lock?: RootLock): string =>
  lock && lock.held
    ? `Another update is running (${lock.who}). Buttons that change files are off until it ends.`
    : "";
