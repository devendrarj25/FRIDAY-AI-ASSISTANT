/**
 * FRIDAY · Settings → Updates (GitHub source)
 *
 * Connect FRIDAY to her own repository — public or private — so she can check
 * for changes, download them and apply them through the same backed-up,
 * rollback-able pipelines already in electron/updater.cjs and github-sync.cjs.
 * This page is read-only toward GitHub (check / download / install). Push,
 * commit, PR, branch and file-edit stay on Friday Hub.
 */
import { useCallback, useEffect, useState } from "react";
import { deferEffect } from "@/lib/friday/defer-effect";
import {
  GitBranch,
  Download,
  RefreshCw,
  PlugZap,
  History,
  PackageCheck,
  ShieldCheck,
  FlaskConical,
  RotateCcw,
  RotateCw,
} from "lucide-react";
import { toast } from "sonner";
import { desktopApi } from "@/lib/friday/desktop";
import { updateStore, useUpdateStore } from "@/lib/friday/update-store";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ContentUpdateReport } from "@/components/friday/CapabilityBadge";
import type { AlreadyInRelease, KeptYours } from "@/lib/friday/capability-trees";
import { HudPanel, StatusPill, ToggleRow } from "@/components/friday/ui";
import { ReleaseFiles, UpdateGuide } from "@/components/friday/settings/UpdateGuide";
import {
  DEFAULT_GITHUB_CONFIG,
  connectionLabel,
  githubBridgeAvailable,
  githubCheck,
  githubConfig,
  githubConnection,
  githubCancelDownload,
  githubDownloadInstaller,
  githubInstallUpdate,
  githubInstallerBundles,
  githubRollback,
  githubRunPreviousInstaller,
  githubUpdateState,
  onGithubUpdateHealth,
  describeTransfer,
  releaseInstaller,
  githubSetConfig,
  githubTest,
  githubUpdateNow,
  onGithubConnection,
  onGithubUpdate,
  type GithubAsset,
  type GithubCheck,
  type GithubConfig,
  type GithubConnection,
  type GithubTest,
  type InstallerBundle,
  type UpdateDownloadProgress,
  type UpdateHealth,
} from "@/lib/friday/github-updates";
import {
  applyUpdate as applyCheckedUpdate,
  checkForUpdates,
  restartApp,
  rollbackUpdate as rollbackPackUpdate,
  type UpdateInfo,
} from "@/lib/friday/desktop";
import { APP_VERSION_LABEL } from "@/lib/friday/version";
import { PROJECT_IDENTITY } from "@/lib/friday/brain/project-identity";

type PipelineState =
  "idle" | "checking" | "downloading" | "installing" | "ready-to-restart" | "failed";

const when = (ms?: number | null) =>
  ms
    ? new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })
    : "never";

const tokenIsRequired = (message?: string) => {
  const text = String(message || "").toLowerCase();
  return (
    text.includes("token") ||
    text.includes("private") ||
    text.includes("rate limit") ||
    text.includes("api rate") ||
    text.includes("403") ||
    text.includes("401")
  );
};

const pipelineTone = (state: PipelineState): "muted" | "accent" | "primary" | "warning" =>
  state === "failed"
    ? "warning"
    : state === "ready-to-restart" || state === "installing" || state === "downloading"
      ? "accent"
      : state === "checking"
        ? "primary"
        : "muted";

export function GithubUpdates() {
  const desktop = githubBridgeAvailable();
  const [config, setConfig] = useState<GithubConfig>(DEFAULT_GITHUB_CONFIG);
  const [token, setToken] = useState("");
  const [changingToken, setChangingToken] = useState(false);
  const stored = useUpdateStore();
  const [check, setCheck] = useState<GithubCheck | null>(stored.lastCheck);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [offerBackup, setOfferBackup] = useState<{ backup: string | null } | null>(null);
  const [unified, setUnified] = useState<UpdateInfo[]>([]);
  const [unifiedAt, setUnifiedAt] = useState(0);
  const [bundles, setBundles] = useState<InstallerBundle[]>([]);
  const [bundleError, setBundleError] = useState<string | null>(null);
  const [connection, setConnection] = useState<GithubTest | null>(null);
  const [session, setSession] = useState<GithubConnection>({ state: "unknown" });
  const offline =
    session.state === "offline" || (typeof navigator !== "undefined" && navigator.onLine === false);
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
  const [lastAction, setLastAction] = useState<{ kind: "unified"; update: UpdateInfo } | null>(
    null,
  );
  const [lastBuild, setLastBuild] = useState<{
    version?: string | undefined;
    testBuild?: boolean;
    assets?: GithubAsset[];
    channelSwitch?: boolean;
  } | null>(null);

  // A content report describes one update of one checked ref: a reload or another ref makes it stale.
  const reload = useCallback(async () => {
    setContentReport(null);
    setConfig(await githubConfig());
  }, []);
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

  useEffect(
    () =>
      deferEffect(() => {
        void reload();
        void refreshSession();
      }),
    [reload, refreshSession],
  );

  useEffect(() => onGithubUpdate((next) => setCheck(next)), []);
  useEffect(() => onGithubConnection((next) => setSession(next)), []);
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

  const patch = async (
    next: Partial<GithubConfig> & { token?: string | null; updateToken?: string | null },
  ) => {
    const result = await githubSetConfig(next);
    if (!result.ok) {
      toast.error(result.error || "Could not save the update source.");
      return false;
    }
    await reload();
    await refreshSession();
    return true;
  };

  const persistSource = async () => {
    const next: Partial<GithubConfig> & { token?: string | null; updateToken?: string | null } = {
      repo: config.repo,
      branch: config.branch,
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
      const [result, listed, listedBundles] = await Promise.all([
        githubCheck(),
        checkForUpdates(),
        githubInstallerBundles({ updateChannel: config.updateChannel }),
      ]);
      setCheck(result);
      setUnified(listed);
      setUnifiedAt(Date.now());
      if (listedBundles.ok) {
        setBundleError(null);
        setBundles(listedBundles.bundles ?? []);
      } else {
        setBundles([]);
        setBundleError(listedBundles.error || "The release list could not be read.");
      }
      await reload();
      setPipeline("idle");
      setCheckError(result.ok ? null : result.error || "Check failed.");
      if (!result.ok) {
        if (tokenIsRequired(result.error)) {
          setConnection({ ok: false, error: result.error || "Check failed." });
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

  const completeAppInstall = (
    started: Awaited<ReturnType<typeof githubInstallUpdate>>,
    extras?: { channelSwitch?: boolean },
  ) => {
    if (extras?.channelSwitch) void reload();
    // A handed-over install keeps the global "Updating FRIDAY" dialog open until main closes FRIDAY.
    if (!started.launched) updateStore.end();
    if (started.launched) {
      setPipeline("installing");
      setProgress({ phase: "Installing", percent: 100 });
      toast.success(
        portable
          ? "Verified and backed up — the new portable FRIDAY opens beside this one and this one closes. The old file stays so you can go back."
          : "Verified and backed up — FRIDAY will close and reopen updated.",
      );
      return;
    }
    if (started.staged) {
      setPipeline("idle");
      setProgress({ phase: "Installer staged", percent: 100 });
      toast.success(
        "Installer verified and staged. On Windows FRIDAY closes, the new EXE installs, then FRIDAY reopens on that version.",
      );
      return;
    }
    setPipeline("idle");
    toast.success("Verified and backed up — restart FRIDAY if it does not reopen on its own.");
  };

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

  /**
   * Download → verify checksum → back up FRIDAY's data → install. The same
   * routine serves the current channel and an explicit Stable ⇄ Test switch;
   * only application files are replaced, FRIDAY_ROOT is never touched.
   */
  const installBuild = async (build: {
    version?: string | undefined;
    testBuild?: boolean;
    assets?: GithubAsset[];
    channelSwitch?: boolean;
  }) => {
    updateStore.begin(build.version);
    setLastBuild(build);
    setInstallError(null);
    setPipeline("downloading");
    const fail = (message: string, description?: string) => {
      updateStore.end();
      setPipeline("failed");
      setInstallError(message);
      setProgress(null);
      toast.error(message, description ? { description } : undefined);
    };
    const asset = releaseInstaller({ assets: build.assets ?? [] } as GithubCheck);
    if (!asset) {
      fail("This release publishes no Windows EXE.");
      return;
    }
    setProgress({ phase: "Starting download", percent: 0 });
    const got = await githubDownloadInstaller({ ...asset, testBuild: Boolean(build.testBuild) });
    if (!got.ok || !got.file) {
      fail(
        got.cancelled
          ? "Download stopped — Retry continues from what already arrived."
          : got.error || "The installer could not be downloaded.",
      );
      return;
    }
    setPipeline("installing");
    const started = await githubInstallUpdate({
      file: got.file,
      version: build.version,
      sha256: got.sha256 ?? null,
      acceptUnverified: false,
      testBuild: Boolean(build.testBuild),
      acceptTest: Boolean(build.testBuild),
      acceptChannelSwitch: Boolean(build.channelSwitch),
    });
    if (!started.ok && started.channelMismatch) {
      fail(started.error || "This build belongs to another update channel.");
      return;
    }
    if (!started.ok && started.unverified) {
      fail(
        "This release publishes no checksum — it was not installed.",
        "Re-run Build & Release from Friday Hub so the update manifest is published.",
      );
      return;
    }
    if (!started.ok) {
      fail(started.error || "The installer could not be started.", got.file);
      return;
    }
    completeAppInstall(started, { channelSwitch: Boolean(build.channelSwitch) });
  };

  const applyUnified = async (update: UpdateInfo) => {
    updateStore.begin(update.available);
    setLastAction({ kind: "unified", update });
    setInstallError(null);
    setPackRollback(null);
    setPipeline("downloading");
    const result = await applyCheckedUpdate(update);
    if (!result.ok) {
      updateStore.end();
      setPipeline("failed");
      setInstallError(result.error || "The update could not be applied.");
      if (result.backup && result.target) {
        setPackRollback({ backup: result.backup, target: result.target });
      }
      toast.error(result.error || "The update could not be applied.");
      return;
    }
    if (update.kind === "application" || result.requiresApproval || result.manual) {
      if (!result.file) {
        updateStore.end();
        setPipeline("failed");
        setInstallError(result.error || "The installer was not downloaded.");
        toast.error(result.error || "The installer was not downloaded.");
        return;
      }
      setPipeline("installing");
      const started = await githubInstallUpdate({
        file: result.file,
        version: update.available,
        sha256: result.sha256 ?? null,
        acceptUnverified: false,
        testBuild: Boolean(update.testBuild),
        acceptTest: Boolean(update.testBuild),
      });
      if (!started.ok) {
        updateStore.end();
        setPipeline("failed");
        setInstallError(started.error || "The installer could not be started.");
        toast.error(started.error || "The installer could not be started.");
        return;
      }
      completeAppInstall(started);
      return;
    }
    updateStore.end();
    if (result.backup && result.target) {
      setPackRollback({ backup: result.backup, target: result.target });
    }
    if (result.restartRequired) {
      setPipeline("ready-to-restart");
      toast.success("Update applied — restart FRIDAY to finish.");
      return;
    }
    setPipeline("idle");
    toast.success(`Updated ${update.name} to ${update.available}.`);
  };

  const showTokenField =
    changingToken ||
    (!config.hasUpdateToken &&
      Boolean(
        connection?.private ||
        tokenIsRequired(connection?.error) ||
        session.state === "reauth-required" ||
        tokenIsRequired(session.message),
      ));

  const sessionTone: "muted" | "accent" | "primary" | "warning" =
    session.state === "connected"
      ? "primary"
      : session.state === "auth-failed" || session.state === "reauth-required"
        ? "warning"
        : session.state === "offline"
          ? "accent"
          : "muted";

  return (
    <div className="space-y-4">
      <UpdateGuide />
      <HudPanel
        title="Update source — GitHub repository"
        hint="FRIDAY only reads from this repository: releases, installers and the source zip. She never pushes or commits here. A read-only token is entered once, encrypted into this workspace and reloaded on every startup. Pushing and releasing use the separate connection on Friday Hub."
        actions={
          <div className="flex flex-wrap gap-2">
            <StatusPill
              label={desktop ? connectionLabel(session.state) : "desktop only"}
              tone={desktop ? sessionTone : "muted"}
            />
            <StatusPill label={pipeline} tone={pipelineTone(pipeline)} />
          </div>
        }
      >
        <div className="grid gap-3 md:grid-cols-2">
          <label className="space-y-1 text-xs text-muted-foreground">
            Repository URL
            <Input
              value={config.repo}
              placeholder="https://github.com/devendrarj25/FRIDAY-AI-ASSISTANT"
              onChange={(e) => setConfig({ ...config, repo: e.target.value })}
              onBlur={() => void patch({ repo: config.repo })}
            />
            <button
              type="button"
              className="text-note text-accent underline-offset-2 hover:underline"
              disabled={busy !== null || config.repo === PROJECT_IDENTITY.repository}
              onClick={() => {
                setConfig({ ...config, repo: PROJECT_IDENTITY.repository });
                void patch({ repo: PROJECT_IDENTITY.repository });
              }}
            >
              Use the official FRIDAY repository
            </button>
          </label>
          <label className="space-y-1 text-xs text-muted-foreground">
            Branch
            <Input
              value={config.branch}
              placeholder="main"
              onChange={(e) => setConfig({ ...config, branch: e.target.value })}
              onBlur={() => void patch({ branch: config.branch })}
            />
          </label>
          <label className="space-y-1 text-xs text-muted-foreground">
            Read-only access token{" "}
            {config.hasUpdateToken
              ? "(stored, encrypted — never shown again)"
              : config.updateTokenShared
                ? "(using the Friday Hub token — add a read-only one)"
                : "(private repos or GitHub rate limits; Contents: Read-only)"}
            {config.hasUpdateToken && !changingToken ? (
              <p className="rounded-surface border border-border/60 bg-background/40 px-3 py-2 text-xs text-foreground">
                Token stored · hasToken: true
              </p>
            ) : showTokenField ? (
              <Input
                type="password"
                value={token}
                placeholder="github_pat_… (Contents: Read-only)"
                onChange={(e) => setToken(e.target.value)}
              />
            ) : (
              <p className="rounded-surface border border-border/60 bg-background/40 px-3 py-2 text-xs">
                Left blank for a public repository unless a check needs a token.
              </p>
            )}
          </label>
          <div className="flex items-end gap-2">
            {showTokenField ? (
              <Button
                variant="outline"
                disabled={!token || busy !== null}
                onClick={() =>
                  run("token", async () => {
                    await patch({ updateToken: token });
                    setToken("");
                    setChangingToken(false);
                    toast.success("Token encrypted into this workspace's credential store.");
                  })
                }
              >
                Save token
              </Button>
            ) : config.hasUpdateToken ? (
              <Button
                variant="outline"
                disabled={busy !== null}
                onClick={() => {
                  setChangingToken(true);
                  setToken("");
                }}
              >
                Change token
              </Button>
            ) : (
              <Button
                variant="outline"
                disabled={busy !== null}
                onClick={() => setChangingToken(true)}
              >
                Add token
              </Button>
            )}
            {config.hasUpdateToken ? (
              <Button
                variant="ghost"
                disabled={busy !== null}
                onClick={() =>
                  run("token-clear", async () => {
                    await patch({ updateToken: null });
                    setChangingToken(false);
                    setToken("");
                  })
                }
              >
                Clear
              </Button>
            ) : null}
            {changingToken ? (
              <Button
                variant="ghost"
                disabled={busy !== null}
                onClick={() => {
                  setChangingToken(false);
                  setToken("");
                }}
              >
                Cancel
              </Button>
            ) : null}
          </div>
        </div>

        <div className="mt-3 flex flex-wrap gap-2">
          <Button
            variant="outline"
            disabled={!desktop || busy !== null}
            onClick={() =>
              run("test", async () => {
                if (!(await persistSource())) return;
                // persistSource already wrote the typed URL/token; test the
                // stored config so a pasted github.com URL is not sent raw.
                const result = await githubTest();
                setConnection(result);
                await refreshSession(true);

                if (result.ok) {
                  toast.success(
                    `Connected to ${result.repo}${result.private ? " (private)" : ""} · default ${result.defaultBranch}`,
                  );
                  if (result.warning) toast.warning(result.warning);
                } else toast.error(result.error || "Connection failed.");
              })
            }
          >
            <PlugZap className="size-4" /> Test connection
          </Button>
          <Button variant="outline" disabled={!desktop || busy !== null} onClick={() => checkNow()}>
            <RefreshCw className={busy === "check" ? "size-4 animate-spin" : "size-4"} /> Check for
            updates
          </Button>
          {/* Source "Download & apply" is a DEVELOPER action. An installed
              FRIDAY updates only through a verified release installer. */}
          {check?.packaged ? (
            <Button
              variant="outline"
              disabled={!desktop || busy !== null || !check?.ok || !check?.ref}
              title="Merge the new skills, agents, plugins, modules, workflows and docs of this release into your FRIDAY folder. The program itself updates through the installer."
              onClick={() =>
                run("content", async () => {
                  setContentReport(null);
                  const result = await githubUpdateNow(check?.ref, { contentOnly: true });
                  if (!result.ok) {
                    toast.error(result.error || "Update failed — nothing was changed.");
                    return;
                  }
                  setProgress(null);
                  await reload();
                  setContentReport({
                    alreadyInRelease: result.alreadyInRelease ?? [],
                    keptYours: result.keptYours ?? [],
                  });
                  toast.success(
                    result.applied
                      ? `Merged ${result.applied} file(s) of content${result.restartRequired ? " — restart FRIDAY to load them" : ""}`
                      : "Your skills, agents, plugins, modules and workflows already match this release.",
                  );
                })
              }
            >
              <Download className="size-4" /> Update content
            </Button>
          ) : (
            <Button
              disabled={!desktop || busy !== null || !check?.updateAvailable}
              onClick={() =>
                run("update", async () => {
                  const result = await githubUpdateNow(check?.ref);
                  if (!result.ok) {
                    toast.error(result.error || "Update failed — nothing was changed.");
                    return;
                  }
                  setCheck(null);
                  setProgress(null);
                  await reload();
                  toast.success(
                    `Updated ${result.applied} file(s)${result.restartRequired ? " — restart FRIDAY to load them" : ""}${
                      result.preserved
                        ? `. ${result.preserved} of your own data file(s) were left untouched.`
                        : ""
                    }`,
                  );
                  if (result.dependencyChanges?.length) {
                    toast.message(
                      `Dependencies changed (${result.dependencyChanges.map((d) => d.file).join(", ")}). Run ${[
                        ...new Set(result.dependencyChanges.map((d) => d.command)),
                      ].join(" and ")} before the next build.`,
                      { duration: 20000 },
                    );
                  }
                })
              }
            >
              <Download className="size-4" /> Download & apply
            </Button>
          )}

          {releaseInstaller(check) && check?.updateAvailable ? (
            <Button
              variant="outline"
              disabled={!desktop || busy !== null}
              onClick={() =>
                run("installer", async () => {
                  await installBuild({
                    version: check?.version,
                    testBuild: Boolean(check?.testBuild),
                    assets: check?.assets ?? [],
                  });
                })
              }
            >
              <PackageCheck className={busy === "installer" ? "size-4 animate-pulse" : "size-4"} />{" "}
              {portable
                ? check?.testBuild
                  ? "Update to the TEST portable"
                  : "Update the portable EXE"
                : check?.testBuild
                  ? "Install TEST build"
                  : "Install new EXE"}
            </Button>
          ) : null}
          {contentReport ? (
            <div className="basis-full">
              <ContentUpdateReport {...contentReport} />
            </div>
          ) : null}
          {check?.staged && check?.updateAvailable ? (
            <p className="basis-full text-xs text-muted-foreground">
              The installer is already downloaded and checked — Install starts right away.
            </p>
          ) : null}

          {pipeline === "ready-to-restart" ? (
            <Button
              disabled={!desktop || busy !== null}
              onClick={() =>
                run("restart", async () => {
                  await restartApp("update-applied");
                })
              }
            >
              <RotateCw className="size-4" /> Restart now to finish updating
            </Button>
          ) : null}

          {pipeline === "failed" && packRollback ? (
            <Button
              variant="outline"
              disabled={!desktop || busy !== null}
              onClick={() =>
                run("pack-rollback", async () => {
                  const result = await rollbackPackUpdate(packRollback);
                  if (!result.ok) {
                    toast.error(result.error || "The rollback could not be completed.");
                    return;
                  }
                  setPackRollback(null);
                  setInstallError(null);
                  setPipeline("idle");
                  toast.success("The previous pack was restored from the update backup.");
                })
              }
            >
              <RotateCcw className="size-4" /> Revert
            </Button>
          ) : null}
        </div>

        {checkError && !installError ? (
          <div
            role="alert"
            className="mt-3 flex flex-wrap items-center gap-2 rounded-surface border border-warning/40 bg-warning/5 p-3 text-xs"
          >
            <span className="text-warning">
              {offline
                ? "FRIDAY cannot reach GitHub right now (this PC looks offline). "
                : "The last check did not finish: "}
              {checkError}
            </span>
            <Button
              size="sm"
              variant="outline"
              disabled={!desktop || busy !== null}
              onClick={() => checkNow()}
            >
              <RefreshCw className="size-4" /> Retry
            </Button>
          </div>
        ) : offline && !installError ? (
          <p role="status" className="mt-3 text-xs text-muted-foreground">
            Offline — FRIDAY keeps working; Check for updates is available once the network is back.
          </p>
        ) : null}

        {progress || installError ? (
          <div className="mt-3 rounded-surface border border-border/60 bg-background/40 p-3 text-xs">
            {installError ? (
              <div className="space-y-2" role="alert">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-warning">{installError}</span>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!desktop || busy !== null || (!lastBuild && !lastAction)}
                    onClick={() =>
                      run("retry-install", async () => {
                        if (lastAction) await applyUnified(lastAction.update);
                        else if (lastBuild) await installBuild(lastBuild);
                      })
                    }
                  >
                    <RefreshCw className="size-4" /> Retry
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setInstallError(null);
                      setOfferBackup(null);
                      if (pipeline === "failed") setPipeline("idle");
                    }}
                  >
                    Dismiss
                  </Button>
                </div>
                {offerBackup ? (
                  <div className="flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      disabled={!desktop || busy !== null}
                      onClick={() => restoreBackup(offerBackup.backup)}
                    >
                      <RotateCcw className="size-4" /> Restore my data from before the update
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={!desktop || busy !== null}
                      onClick={() => runPreviousInstaller()}
                    >
                      Run the previous installer
                    </Button>
                  </div>
                ) : null}
              </div>
            ) : (
              <>
                <p className="text-foreground" aria-live="polite">
                  {progress?.phase}
                  {typeof progress?.percent === "number" ? ` · ${progress.percent}%` : ""}
                </p>
                {describeTransfer(progress) ? (
                  <p className="mt-0.5 text-muted-foreground">{describeTransfer(progress)}</p>
                ) : null}
                <div
                  role="progressbar"
                  aria-label="Update progress"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  {...(typeof progress?.percent === "number"
                    ? { "aria-valuenow": Math.round(progress.percent) }
                    : {})}
                  aria-valuetext={[progress?.phase, describeTransfer(progress)]
                    .filter(Boolean)
                    .join(", ")}
                  className="mt-2 h-1.5 overflow-hidden rounded-full bg-border/60"
                >
                  <div
                    className="h-full bg-primary transition-all"
                    style={{ width: `${Math.max(2, progress?.percent ?? 2)}%` }}
                  />
                </div>
                {pipeline === "downloading" && stored.applying ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="mt-2"
                    onClick={() => {
                      void githubCancelDownload();
                      toast.message(
                        "Download stopped. What arrived is kept; Retry continues from it.",
                      );
                    }}
                  >
                    Cancel download
                  </Button>
                ) : !stored.applying ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="mt-2"
                    onClick={() => updateStore.clearProgress()}
                  >
                    Dismiss
                  </Button>
                ) : null}
              </>
            )}
          </div>
        ) : null}

        {connection ? (
          <div className="mt-3 rounded-surface border border-border/60 p-3 text-xs">
            {connection.ok ? (
              <div className="space-y-1">
                <p className="text-foreground">
                  {connection.repo} · {connection.private ? "private" : "public"} · default branch{" "}
                  {connection.defaultBranch}
                </p>
                <div className="flex flex-wrap gap-2">
                  <StatusPill
                    label={connection.authenticated ? "token: stored" : "token: none"}
                    tone={connection.authenticated ? "primary" : "muted"}
                  />
                  {connection.authenticated ? (
                    <StatusPill
                      label={
                        connection.tokenScope === "write-capable"
                          ? "token can also write"
                          : "token is read-only"
                      }
                      tone={connection.tokenScope === "write-capable" ? "warning" : "primary"}
                    />
                  ) : null}
                  <StatusPill
                    label={connection.private ? "visibility: private" : "visibility: public"}
                    tone={connection.private ? "warning" : "primary"}
                  />
                </div>
                <p className="text-muted-foreground">
                  Newest official release:{" "}
                  {connection.latestOfficial
                    ? `${connection.latestOfficial.tag} (${connection.latestOfficial.files} files)`
                    : "none published"}
                  {" · "}Newest test build:{" "}
                  {connection.latestTest
                    ? `${connection.latestTest.tag} (${connection.latestTest.files} files)`
                    : "none published"}
                </p>
                {connection.warning ? (
                  <p className="text-muted-foreground">{connection.warning}</p>
                ) : null}
              </div>
            ) : (
              <p className="text-muted-foreground">{connection.error || "Connection failed."}</p>
            )}
          </div>
        ) : null}

        <div className="mt-3 space-y-1 text-xs text-muted-foreground">
          {desktop && session.message ? (
            <p>
              Session: {connectionLabel(session.state)} — {session.message}
            </p>
          ) : null}
          <p>Installed version: {APP_VERSION_LABEL}</p>
          <p>
            Latest on this channel:{" "}
            {check?.ok && check.version
              ? `v${check.version}${check.updateAvailable ? " — update available" : " — up to date"}`
              : "not checked yet"}
          </p>
          <p>Installed ref: {config.appliedRef ? config.appliedRef.slice(0, 12) : "unknown"}</p>
          <p>Last check: {when(config.lastCheck)}</p>
          <p>Token stored: {config.hasToken ? "true" : "false"}</p>
        </div>
      </HudPanel>

      {/* Update channel — stable is the default and the only official source. */}
      <HudPanel
        title="Update channel"
        hint="Stable installs official GitHub Releases only. Test shows test builds instead — they are never installed automatically, never downgrade FRIDAY and never become official releases."
        actions={
          <StatusPill
            label={config.updateChannel === "test" ? "TEST" : "STABLE"}
            tone={config.updateChannel === "test" ? "warning" : "primary"}
          />
        }
      >
        <div className="flex flex-wrap gap-2">
          <Button
            variant={config.updateChannel === "test" ? "outline" : "default"}
            disabled={busy !== null}
            onClick={() =>
              run("channel-stable", async () => {
                if (config.updateChannel === "stable") return;
                await patch({ updateChannel: "stable" });
                // Leaving TEST hides every test build again.
                setCheck(null);
                setUnified([]);
                setBundles([]);
                toast.success("Stable channel — official GitHub Releases only.");
              })
            }
          >
            <ShieldCheck className="size-4" /> Stable
          </Button>
          <Button
            variant={config.updateChannel === "test" ? "default" : "outline"}
            disabled={busy !== null}
            onClick={() =>
              run("channel-test", async () => {
                if (config.updateChannel === "test") return;
                await patch({ updateChannel: "test" });
                setCheck(null);
                setUnified([]);
                setBundles([]);
                toast.warning("Test channel — test builds only. Nothing installs on its own.");
              })
            }
          >
            <FlaskConical className="size-4" /> Include test builds
          </Button>
        </div>
        <div className="mt-2 space-y-1 text-xs text-muted-foreground">
          <p>
            Installed test build:{" "}
            {config.testAppliedRef ? config.testAppliedRef.slice(0, 16) : "none"}
          </p>
          {config.updateChannel === "test" ? (
            <p className="text-warning">
              TEST channel active — official releases are hidden and publishing a release is blocked
              until you switch back to Stable.
            </p>
          ) : null}
        </div>
      </HudPanel>

      {unifiedAt ? (
        <HudPanel
          title={unified.length ? "Available updates" : "No pending updates"}
          hint="One list from checkAllUpdates: the application plus plugins, modules, workflows and themes that publish a real update feed. Channel filtering is github-sync.isTestRelease, not a second rule."
        >
          {unified.length ? (
            <ul className="space-y-3">
              {unified.map((item) => (
                <li
                  key={`${item.kind}-${item.id}-${item.available}`}
                  className="rounded-surface border border-border/60 p-3 text-xs"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-sm text-foreground">
                        {item.name}{" "}
                        <span className="text-muted-foreground">
                          · {item.kind} · {item.current || "unknown"} → {item.available}
                        </span>
                      </p>
                      <div className="mt-1 flex flex-wrap gap-2">
                        <StatusPill
                          label={
                            item.testBuild ? "TEST" : item.channel === "test" ? "TEST" : "STABLE"
                          }
                          tone={item.testBuild || item.channel === "test" ? "warning" : "primary"}
                        />
                        {item.managedByReleaseChannel ? (
                          <StatusPill label="release installer" tone="accent" />
                        ) : null}
                      </div>
                      {item.notes ? (
                        <p className="mt-2 whitespace-pre-wrap text-muted-foreground">
                          {item.notes}
                        </p>
                      ) : null}
                    </div>
                    <Button
                      size="sm"
                      disabled={!desktop || busy !== null}
                      onClick={() => run(`apply-${item.kind}-${item.id}`, () => applyUnified(item))}
                    >
                      <Download className="size-4" /> Download
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-muted-foreground">
              Last unified check found no newer application, plugin, module, workflow or theme.
            </p>
          )}
        </HudPanel>
      ) : null}

      {check?.ok ? (
        <HudPanel
          title={`${check.testBuild ? "TEST BUILD · " : ""}${check.updateAvailable ? "Update available" : "Up to date"}`}
          hint={`${check.testBuild ? "Test build" : check.channel === "release" ? "Release" : "Commit"} ${check.shortRef ?? ""} · ${check.author || "unknown"} · ${when(check.at)}`}
          actions={check.testBuild ? <StatusPill label="TEST" tone="warning" /> : null}
        >
          <p className="whitespace-pre-wrap text-sm text-foreground">{check.title}</p>
          {check.notes ? (
            <div className="mt-2 max-h-72 overflow-auto rounded-surface border border-border/60 bg-background/40 p-3">
              <p className="mb-1 text-note uppercase tracking-wide text-accent">What's new</p>
              <p className="whitespace-pre-wrap text-xs text-muted-foreground">{check.notes}</p>
            </div>
          ) : (
            <p className="mt-2 text-xs text-muted-foreground">
              This build published no release notes.
            </p>
          )}
          <p className="mt-2 text-note text-muted-foreground">
            {check.verified
              ? "Checksum published — the download is verified before it is allowed to install."
              : "No checksum manifest was published with this build."}{" "}
            Your FRIDAY_ROOT (chats, memory, settings, credentials, models, runtimes and voices) is
            preserved and reused.
          </p>
          <ReleaseFiles files={check.files} />
          {check.changedFiles?.length ? (
            <ul className="mt-2 max-h-48 space-y-1 overflow-auto text-data text-muted-foreground">
              {check.changedFiles.slice(0, 200).map((file) => (
                <li key={file.path}>
                  <span className="text-accent">{file.state}</span> {file.path}
                </li>
              ))}
            </ul>
          ) : null}
        </HudPanel>
      ) : null}

      {check?.otherChannel ? (
        <HudPanel
          title={`Also published: ${check.otherChannel.label} ${check.otherChannel.version}`}
          hint="This build lives on the other update channel. Installing it is an explicit switch — it is never downloaded or installed on its own."
          actions={
            <StatusPill
              label={check.otherChannel.testBuild ? "TEST" : "STABLE"}
              tone={check.otherChannel.testBuild ? "warning" : "primary"}
            />
          }
        >
          <p className="text-sm text-foreground">{check.otherChannel.title}</p>
          {check.otherChannel.notes ? (
            <div className="mt-2 max-h-56 overflow-auto rounded-surface border border-border/60 bg-background/40 p-3">
              <p className="mb-1 text-note uppercase tracking-wide text-accent">What's new</p>
              <p className="whitespace-pre-wrap text-xs text-muted-foreground">
                {check.otherChannel.notes}
              </p>
            </div>
          ) : null}
          <ReleaseFiles files={check.otherChannel.files} />
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              disabled={!desktop || busy !== null || !check.otherChannel.assets?.length}
              onClick={() =>
                run("cross-install", async () => {
                  const other = check.otherChannel!;
                  await installBuild({
                    version: other.version,
                    testBuild: other.testBuild,
                    assets: other.assets,
                    channelSwitch: true,
                  });
                })
              }
            >
              <PackageCheck className="size-4" />{" "}
              {check.otherChannel.testBuild
                ? "Switch to this TEST build"
                : "Return to this Stable release"}
            </Button>
            <span className="text-note text-muted-foreground">
              Switches this install to the {check.otherChannel.testBuild ? "Test" : "Stable"}{" "}
              channel and keeps every FRIDAY file, model and setting in place.
            </span>
          </div>
        </HudPanel>
      ) : null}

      <HudPanel
        title="Download full installer"
        hint="Fetches the actual Windows Setup EXE from the GitHub release for this channel — for a fresh install or to share the file. Separate from the in-place update path above; this does not run the installer."
      >
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            disabled={!desktop || busy !== null}
            onClick={() =>
              run("bundles", async () => {
                const listed = await githubInstallerBundles({
                  updateChannel: config.updateChannel,
                });
                if (!listed.ok) {
                  setBundles([]);
                  setBundleError(listed.error || "The release list could not be read.");
                  toast.error(listed.error || "The release list could not be read.");
                  return;
                }
                setBundleError(null);
                setBundles(listed.bundles ?? []);
                if (!(listed.bundles ?? []).length) {
                  toast.info(
                    config.updateChannel === "test"
                      ? "No test-build installer is published on this channel."
                      : "No stable installer is published on this channel.",
                  );
                }
              })
            }
          >
            <PackageCheck className="size-4" /> List installers on this channel
          </Button>
        </div>
        {bundleError ? <p className="mt-2 text-xs text-warning">{bundleError}</p> : null}
        {bundles.length ? (
          <ul className="mt-3 space-y-2">
            {bundles.map((bundle) => (
              <li
                key={bundle.tag}
                className="flex flex-wrap items-center justify-between gap-2 rounded-surface border border-border/60 p-3 text-xs"
              >
                <div className="min-w-0">
                  <p className="text-sm text-foreground">
                    {bundle.name}{" "}
                    <span className="text-muted-foreground">· {bundle.installer.name}</span>
                  </p>
                  <div className="mt-1 flex flex-wrap gap-2">
                    <StatusPill
                      label={bundle.testBuild ? "TEST" : "STABLE"}
                      tone={bundle.testBuild ? "warning" : "primary"}
                    />
                    <span className="text-muted-foreground">
                      {bundle.version}
                      {bundle.installer.bytes
                        ? ` · ${Math.round(bundle.installer.bytes / 1048576)} MB`
                        : ""}
                    </span>
                  </div>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!desktop || busy !== null}
                  onClick={() =>
                    run(`bundle-${bundle.tag}`, async () => {
                      updateStore.begin(bundle.version, false);
                      setPipeline("downloading");
                      setInstallError(null);
                      const got = await githubDownloadInstaller({
                        ...bundle.installer,
                        testBuild: bundle.testBuild,
                      });
                      updateStore.end();
                      if (!got.ok || !got.file) {
                        setPipeline("failed");
                        setInstallError(got.error || "The installer could not be downloaded.");
                        toast.error(got.error || "The installer could not be downloaded.");
                        return;
                      }
                      setPipeline("idle");
                      toast.success(`Saved ${bundle.installer.name}`, { description: got.file });
                    })
                  }
                >
                  <Download className="size-4" /> Download full installer
                </Button>
              </li>
            ))}
          </ul>
        ) : null}
      </HudPanel>

      <HudPanel
        title="Automatic updates"
        hint="FRIDAY checks in the background and asks before touching anything, unless you let her apply updates on her own."
      >
        <ToggleRow
          label="Check this repository automatically"
          hint={`Every ${config.intervalHours} hour(s)`}
          on={config.autoCheck}
          onToggle={() => void patch({ autoCheck: !config.autoCheck })}
        />
        <ToggleRow
          label="Download new versions in the background"
          hint="Only fetches and checks the installer so Install is instant. Nothing is installed until you press Install. TEST builds are never fetched on their own."
          on={config.autoDownload}
          onToggle={() => void patch({ autoDownload: !config.autoDownload })}
        />
        <ToggleRow
          label="Let FRIDAY apply updates herself"
          hint="Applies to a source checkout only; an installed FRIDAY always asks before it installs. Still backs up and can roll back."
          on={config.autoApply}
          onToggle={() => void patch({ autoApply: !config.autoApply })}
        />
        <label className="mt-2 block space-y-1 text-xs text-muted-foreground">
          Check interval (hours)
          <Input
            type="number"
            min={1}
            max={168}
            value={config.intervalHours}
            onChange={(e) => setConfig({ ...config, intervalHours: Number(e.target.value) || 6 })}
            onBlur={() => void patch({ intervalHours: config.intervalHours })}
          />
        </label>
      </HudPanel>

      <HudPanel title="Update history" hint="Every applied update keeps a backup for rollback.">
        {config.history.length ? (
          <ul className="space-y-2 text-xs">
            {config.history.map((entry) => (
              <li key={`${entry.ref}-${entry.at}`} className="flex items-start gap-2">
                <History className="mt-0.5 size-3.5 text-accent" />
                <div className="min-w-0">
                  <p className="font-mono text-foreground">{entry.ref?.slice(0, 12)}</p>
                  <p className="text-muted-foreground">
                    {when(entry.at)} · {entry.applied} file(s) ·{" "}
                    {entry.areas?.join(", ") || "no areas"}
                  </p>
                  {entry.backup ? (
                    <Button
                      size="sm"
                      variant="outline"
                      className="mt-1"
                      disabled={!desktop || busy !== null}
                      onClick={() => restoreBackup(entry.backup)}
                    >
                      <RotateCcw className="size-4" /> Restore data from this backup
                    </Button>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-muted-foreground">
            No GitHub update has been applied yet. Manual ZIP and folder imports stay available in
            Import &amp; Build.
          </p>
        )}
      </HudPanel>

      <HudPanel
        title="Other ways to update"
        hint="Every route ends in the same backed-up importer."
      >
        <ul className="space-y-1.5 text-xs text-muted-foreground">
          <li className="flex gap-2">
            <GitBranch className="mt-0.5 size-3.5 text-accent" /> Import &amp; Build — upload a ZIP,
            a folder, loose files or a Git archive URL, review the diff, then apply.
          </li>
          <li className="flex gap-2">
            <GitBranch className="mt-0.5 size-3.5 text-accent" /> Import &amp; Build → Build — after
            applying, rebuild the Windows EXE and install it over the current one; your workspace,
            downloads and data stay untouched.
          </li>
          <li className="flex gap-2">
            <GitBranch className="mt-0.5 size-3.5 text-accent" /> Self-management — FRIDAY scans her
            own tree, decides hot-reload / restart / rebuild and asks before applying.
          </li>
        </ul>
      </HudPanel>
    </div>
  );
}

export default GithubUpdates;
