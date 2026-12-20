/**
 * The state and the handlers of Settings > Updates. The panels of the section read this one controller (through
 * UpdatesContext), so a check, an install or a restore started in one tab is seen in every other tab.
 * The handlers are moved verbatim from the former single page; the install paths live in useUpdateInstalls.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { deferEffect } from "@/lib/friday/defer-effect";
import { toast } from "sonner";
import { desktopApi } from "@/lib/friday/desktop";
import { updateStore, useUpdateStore } from "@/lib/friday/update-store";
import type { AlreadyInRelease, KeptYours } from "@/lib/friday/capability-trees";
import {
  DEFAULT_GITHUB_CONFIG,
  githubDownloadAsset,
  githubTest,
  githubTokenTest,
  githubUpdateNow,
  releaseInstaller,
  type GithubTokenTest,
  createConfigWriter,
  githubBridgeAvailable,
  githubCheck,
  githubConfig,
  githubConnection,
  githubDownloadInstaller,
  githubInstallerBundles,
  githubRollback,
  githubRunPreviousInstaller,
  githubSetConfig,
  githubUpdateState,
  onGithubConnection,
  onGithubUpdate,
  onGithubUpdateHealth,
  type GithubCheck,
  type GithubConfig,
  type GithubConnection,
  type GithubTest,
  type InstallerBundle,
  type UpdateDownloadProgress,
  type UpdateHealth,
} from "@/lib/friday/github-updates";
import {
  checkForUpdates,
  restartApp,
  rollbackUpdate as rollbackPackUpdate,
  type UpdateInfo,
} from "@/lib/friday/desktop";
import { APP_VERSION_LABEL } from "@/lib/friday/version";
import {
  connectionView,
  unchangedPatch,
  type ConfigPatch,
  type ListLoad,
  type PipelineState,
  type Tone,
} from "./shared";
import { useUpdateInstalls, type LastAction, type LastBuild } from "./useUpdateInstalls";
import { useRootUpdate } from "./useRootUpdate";
import { useUpdateActions } from "./useUpdateActions";

export function useUpdatesController() {
  const desktop = githubBridgeAvailable();
  const [config, setConfig] = useState<GithubConfig>(DEFAULT_GITHUB_CONFIG);
  // The settings as the newest choice made them, readable inside a handler that runs before the next render. Writes go
  // through one queue (createConfigWriter), so a quick second toggle or a token save never overtakes the first.
  const shadow = useRef<GithubConfig>(DEFAULT_GITHUB_CONFIG);
  // Text typed in a field and not saved yet: a reload from main must not wipe it.
  const draft = useRef<Partial<GithubConfig>>({});
  // The settings as main last confirmed them: a save of the same values (a blur, a second press) is not sent again,
  // because each real change of the source asks GitHub (the anonymous budget is 60 requests an hour).
  const confirmed = useRef<GithubConfig>(DEFAULT_GITHUB_CONFIG);
  const [configReady, setConfigReady] = useState(false);
  const [writer] = useState(() =>
    createConfigWriter({
      write: (next) => githubSetConfig(next as ConfigPatch),
      read: githubConfig,
    }),
  );
  const commit = useCallback((next: GithubConfig) => {
    shadow.current = next;
    setConfig(next);
  }, []);
  const [token, setToken] = useState("");
  const [changingToken, setChangingToken] = useState(false);
  const stored = useUpdateStore();
  const [check, setCheck] = useState<GithubCheck | null>(stored.lastCheck);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [offerBackup, setOfferBackup] = useState<{ backup: string | null } | null>(null);
  const [unified, setUnified] = useState<UpdateInfo[]>([]);
  const [unifiedAt, setUnifiedAt] = useState(0);
  const [unifiedLoad, setUnifiedLoad] = useState<ListLoad>("idle");
  const [unifiedError, setUnifiedError] = useState<string | null>(null);
  const [bundles, setBundles] = useState<InstallerBundle[]>([]);
  const [bundleLoad, setBundleLoad] = useState<ListLoad>("idle");
  const [bundleError, setBundleError] = useState<string | null>(null);
  const [connection, setConnection] = useState<GithubTest | null>(null);
  const [session, setSession] = useState<GithubConnection>({ state: "unknown" });
  const [busy, setBusy] = useState<string | null>(null);
  const [contentReport, setContentReport] = useState<{
    alreadyInRelease: AlreadyInRelease[];
    keptYours: KeptYours[];
  } | null>(null);
  // The portable EXE updates by replacing itself with the new Portable file; it never runs the Setup installer.
  const [portable, setPortable] = useState(false);
  useEffect(() => {
    void desktopApi()
      ?.paths?.()
      .then((info) => setPortable(Boolean(info?.portable)))
      .catch(() => undefined);
  }, []);
  const [pipelineState, setPipeline] = useState<PipelineState>("idle");
  // While an install is in flight the shared store decides, so the pill is right after leaving and reopening this page.
  // Another job holds the page: a check, a save, an install or a download. Cancel is the one control that stays live.
  const locked = busy !== null || stored.applying;
  const pipeline: PipelineState = stored.applying
    ? stored.phase === "downloading"
      ? "downloading"
      : "installing"
    : pipelineState;
  const [packRollback, setPackRollback] = useState<{ backup: string; target: string } | null>(null);
  // Download/install feedback: live progress, the error that stopped it, and
  // the exact build so "Retry" repeats the same attempt rather than guessing.
  // The transfer lives in the shared store: leaving this page mid-download no longer loses the bar or Cancel.
  const progress: UpdateDownloadProgress | null = stored.progress;
  const setProgress = (next: UpdateDownloadProgress | null) =>
    next ? updateStore.progress(next) : updateStore.clearProgress();
  const [installError, setInstallError] = useState<string | null>(null);
  const [tokenTest, setTokenTest] = useState<GithubTokenTest | null>(null);
  const [savedInstaller, setSavedInstaller] = useState<{ name: string; path: string; sha256: string | null } | null>(null);
  const [lastAction, setLastAction] = useState<LastAction>(null);
  const [lastBuild, setLastBuild] = useState<LastBuild | null>(null);
  // A bounded in-memory log of this session's update attempts, for "Copy log". Nothing is written to disk.
  const [attempts, setAttempts] = useState<string[]>([]);
  const note = useCallback((line: string) => {
    setAttempts((list) => [...list, `${new Date().toISOString()} ${line}`].slice(-60));
  }, []);

  // A content report describes one update of one checked ref: a reload or another ref makes it stale.
  const reload = useCallback(async () => {
    setContentReport(null);
    const fresh = await githubConfig();
    confirmed.current = fresh;
    // A write still queued will read the settings back itself when it ends; an older answer must not overwrite it.
    if (writer.pending() === 0) commit({ ...fresh, ...draft.current });
    setConfigReady(true);
  }, [writer, commit]);
  const installs = useUpdateInstalls({
    shadow,
    portable,
    reload,
    setPipeline,
    setProgress,
    setInstallError,
    setLastAction,
    setLastBuild,
    setPackRollback,
    note,
  });
  const { installBuild, installRelease, applyUnified, unverified, installAnyway } = installs;
  const [reportRef, setReportRef] = useState(check?.ref);
  if (check?.ref !== reportRef) {
    setReportRef(check?.ref);
    setContentReport(null);
  }

  // The credential is stored once and restored by the main process at startup;
  // the UI only ever reads the resulting session state.
  const refreshSession = useCallback(async (verify = false) => {
    const snapshot = await githubConnection(verify);
    setSession(snapshot);
    // Opened before the start-up reconnect finished: ask GitHub now instead of
    // showing "unknown" until it does.
    if (!verify && snapshot.state === "unknown") setSession(await githubConnection(true));
  }, []);

  /** The unified list and the installer files of the channel: read on opening, so the page is never an empty box. */
  const loadUnified = useCallback(async () => {
    setUnifiedLoad("loading");
    setUnifiedError(null);
    try {
      const listed = await checkForUpdates();
      setUnified(listed);
      setUnifiedAt(Date.now());
      setUnifiedLoad("ready");
      return listed;
    } catch (error) {
      setUnifiedError(String((error as Error)?.message || error));
      setUnifiedLoad("error");
      return [];
    }
  }, []);
  const loadBundles = useCallback(async (updateChannel: GithubConfig["updateChannel"]) => {
    setBundleLoad("loading");
    setBundleError(null);
    try {
      const listed = await githubInstallerBundles({ updateChannel });
      if (listed.ok) {
        setBundles(listed.bundles ?? []);
        setBundleLoad("ready");
      } else {
        setBundles([]);
        setBundleError(listed.error || "The release list could not be read.");
        setBundleLoad("error");
      }
      return listed;
    } catch (error) {
      setBundles([]);
      setBundleError(String((error as Error)?.message || error));
      setBundleLoad("error");
      return { ok: false as const };
    }
  }, []);

  useEffect(
    () =>
      deferEffect(() => {
        void reload();
        void refreshSession();
        void updateStore.refreshFailure();
      }),
    [reload, refreshSession],
  );
  // The settings are known: read the lists once, in the background of the page.
  useEffect(
    () =>
      deferEffect(() => {
        if (!configReady || !desktop) return;
        void loadUnified();
        void loadBundles(shadow.current.updateChannel);
      }),
    [configReady, desktop, loadUnified, loadBundles],
  );

  useEffect(() => onGithubUpdate((next) => setCheck(next)), []);
  // A session set from a newer test (a save, startup, another window) replaces this page's older answer: one truth.
  useEffect(() => onGithubConnection((next) => {
    setSession(next);
    if (next.test) setConnection(null);
  }), []);
  // Progress arrives once, through the shared store (github:download-progress only; Import & Build progress is no
  // longer mistaken for an update). The pill follows the store, also after this page was closed and opened again.
  useEffect(() => {
    if (check) updateStore.rememberCheck(check);
  }, [check]);

  // A launch that followed an update reports whether the new version came up.
  // When it did not, the pre-update backup can be restored from right here. The offer is also read from the saved
  // state when this page opens, and main is told once it was shown: until then it is offered again at every start.
  useEffect(() => {
    const offer = (health: UpdateHealth) => {
      setPipeline("failed");
      setInstallError(health.message || "The last update did not start.");
      setOfferBackup({ backup: health.backup ?? null });
    };
    void githubUpdateState().then((saved) => {
      if (saved.pending?.state === "failed") {
        offer({
          ok: false,
          state: "failed",
          backup: saved.pending.backup ?? null,
          ...(saved.message ? { message: saved.message } : {}),
        });
      }
    });
    return onGithubUpdateHealth((health) => {
      // "Update complete" is the global dialog's job (shared store, shown once on any page).
      if (health.state === "setup-not-run") {
        if (health.message) toast.error(health.message);
        return;
      }
      if (health.state === "failed") offer(health);
    });
  }, []);

  /** Restore the data saved before an update. Used by the failure panel and by each history entry. */
  const restoreBackup = (backup: string | null) =>
    run(`restore-${backup ?? "latest"}`, async () => {
      if (
        !window.confirm(
          "Restore your FRIDAY data from the backup taken before that update? What you changed since then is kept in a separate folder, not deleted.",
        )
      )
        return;
      const result = await githubRollback(backup);
      if (!result.ok) {
        const message = result.error || "The rollback could not be completed.";
        setInstallError(message);
        toast.error(message);
        return;
      }
      setPipeline("idle");
      setInstallError(null);
      setOfferBackup(null);
      void reload();
      toast.success("Your FRIDAY data was restored from the pre-update backup.", {
        description: [
          result.keptCurrent ? `What you made since then is kept in ${result.keptCurrent}.` : "",
          result.previousInstaller
            ? `To go back to the older program, use "Run the previous installer".`
            : "",
        ]
          .filter(Boolean)
          .join(" "),
      });
    });

  const runPreviousInstaller = () =>
    run("previous-installer", async () => {
      if (
        !window.confirm(
          "Run the installer of the previous FRIDAY version? FRIDAY closes, installs it over this one and reopens. Your data stays.",
        )
      )
        return;
      const result = await githubRunPreviousInstaller();
      if (!result.ok) {
        const message = result.error || "The installer could not be started.";
        setInstallError(message);
        toast.error(message);
      }
    });

  /** Edit a field the owner types in: shown at once, kept across reloads, saved when the field is left. */
  const edit = (change: Partial<GithubConfig>) => {
    draft.current = { ...draft.current, ...change };
    commit({ ...shadow.current, ...change });
  };

  /**
   * Save a change to the update settings. It shows at once, writes in order behind earlier changes, and on a failure
   * puts back only what it changed (and only where a later change has not replaced it). Tokens never enter the state.
   */
  const patch = async (next: ConfigPatch) => {
    const { token: _hub, updateToken: _read, ...plain } = next;
    const keys = Object.keys(plain) as (keyof GithubConfig)[];
    if (unchangedPatch(next, confirmed.current) && writer.pending() === 0) {
      for (const key of keys) delete draft.current[key];
      return true;
    }
    const before: Record<string, unknown> = {};
    for (const key of keys) before[key] = shadow.current[key];
    for (const key of keys) delete draft.current[key];
    const result = await writer.submit(next as Record<string, unknown>, {
      optimistic: () => commit({ ...shadow.current, ...plain }),
      rollback: () => {
        const undo: Record<string, unknown> = {};
        for (const key of keys) {
          if (shadow.current[key] === (plain as Record<string, unknown>)[key])
            undo[key] = before[key];
        }
        commit({ ...shadow.current, ...undo });
      },
      settle: (fresh) => {
        confirmed.current = fresh;
        commit({ ...fresh, ...draft.current });
      },
    });
    if (!result.ok) {
      toast.error(result.error || "Could not save the update source.");
      return false;
    }
    setContentReport(null);
    await refreshSession();
    return true;
  };

  /** A switch of the Automatic updates panel, flipped from the newest value so two quick presses both count. */
  const flip = (key: "autoCheck" | "autoDownload" | "autoApply") =>
    patch({ [key]: !shadow.current[key] });

  const persistSource = async () => {
    const next: ConfigPatch = {
      repo: shadow.current.repo,
      branch: shadow.current.branch,
    };
    // This section's token only reads. Friday Hub keeps its own write token.
    if (token.trim()) next.updateToken = token.trim();
    const saved = await patch(next);
    if (saved && token.trim()) {
      setToken("");
      setChangingToken(false);
    }
    return saved;
  };

  const checkNow = () =>
    run("check", async () => {
      if (!(await persistSource())) return;
      setPipeline("checking");
      const [result, listed] = await Promise.all([
        githubCheck(),
        loadUnified(),
        loadBundles(shadow.current.updateChannel),
      ]);
      setCheck(result);
      await reload();
      await updateStore.refreshFailure();
      setPipeline("idle");
      setCheckError(result.ok ? null : result.error || "Check failed.");
      if (!result.ok) {
        if (result.status === 401 || result.status === 403 || result.status === 404) {
          setConnection({
            ok: false,
            error: result.error || "Check failed.",
            ...(result.status ? { status: result.status } : {}),
          });
        }
        toast.error(result.error || "Check failed.");
      } else if (result.updateAvailable)
        toast[result.testBuild ? "warning" : "success"](
          `${result.testBuild ? "TEST build" : "Update"} available · ${result.shortRef}`,
        );
      else if (listed.length)
        toast.success(
          `${listed.length} update${listed.length === 1 ? "" : "s"} in the unified list.`,
        );
      else
        toast.info(
          result.testBuild ? "No newer test build is published." : "FRIDAY is already up to date.",
        );
    });

  const run = async (id: string, fn: () => Promise<void>) => {
    setBusy(id);
    try {
      await fn();
    } catch (error) {
      // A rejected bridge call (IPC timeout, long-job failure) must not leave the pill on "checking" or the bar on
      // "downloading": the flow ends here, in a state that carries the reason and a Retry.
      const message = String((error as Error)?.message || error);
      updateStore.end();
      if (id === "check") setCheckError(message);
      setPipeline((current) =>
        current === "checking" ? "idle" : current === "ready-to-restart" ? current : "failed",
      );
      if (id !== "check") setInstallError((current) => current ?? message);
      toast.error(message);
    } finally {
      setBusy(null);
    }
  };

  // One truth for the chip, the access pill and the alerts (see connectionView).
  const { offline, tested, rateLimitedUntil, rateLimited, access, sessionTone } = connectionView({
    connection,
    session,
    check,
    hasUpdateToken: Boolean(config.hasUpdateToken),
    online: typeof navigator === "undefined" ? true : navigator.onLine !== false,
  });
  const reauth = session.state === "reauth-required";
  const showTokenField =
    changingToken ||
    (!config.hasUpdateToken && reauth) ||
    (!config.hasUpdateToken &&
      (access === "private-no-token" ||
        access === "token-rejected" ||
        access === "token-scope-insufficient" ||
        access === "token-expired"));

  const actions = useUpdateActions({
    config,
    check,
    progress,
    installError,
    packRollback,
    attempts,
    run,
    note,
    persistSource,
    reload,
    setConnection,
    setTokenTest,
    setContentReport,
    setCheck,
    setProgress,
    setPipeline,
    setInstallError,
    setPackRollback,
    setLastAction,
    setSavedInstaller,
  });
  const {
    testConnection,
    testToken,
    mergeContent,
    applySource,
    restartNow,
    revertPack,
    showInstallerFolder,
    downloadBundle,
    copyLog,
  } = actions;

  const root = useRootUpdate();
  // Someone else holds the shared update lock (npm run update:root, an assistant or a second window): not this page.
  const lockHolder =
    root.status?.lock && root.status.lock.held && !root.running && !stored.applying && busy === null
      ? root.status.lock.who
      : null;
  // `blocked` is for what changes files or starts a job that would clash with a folder update (install, restore, the
  // folder's own buttons). Reading GitHub (Test connection, Check for updates) and saving the encrypted settings only
  // wait for this page's own job (`locked`), never for a folder update.
  const blocked = locked || lockHolder !== null || root.running;

  return {
    desktop, config, configReady, token, setToken, changingToken, setChangingToken, stored, check, setCheck,
    checkError, offerBackup, setOfferBackup, unified, unifiedAt, unifiedLoad, unifiedError, bundles, bundleLoad,
    bundleError, connection: tested, session, offline, rateLimitedUntil, rateLimited, busy, contentReport, setContentReport, portable, pipeline,
    setPipeline, packRollback, setPackRollback, unverified, installAnyway, progress, installError, setInstallError, lastAction, lastBuild,
    shadow, access, showTokenField, sessionTone, locked, blocked, lockHolder, root, savedInstaller,
    reload, refreshSession, loadUnified, loadBundles, restoreBackup, runPreviousInstaller, edit, patch, flip,
    persistSource, checkNow, run, installBuild, installRelease, applyUnified, downloadBundle, copyLog,
    tokenTest, testConnection, testToken, mergeContent, applySource, restartNow, revertPack, showInstallerFolder, reauth, setConnection, setUnified, setBundles, setProgress, attempts, note,
  };
}

export type UpdatesController = ReturnType<typeof useUpdatesController>;

