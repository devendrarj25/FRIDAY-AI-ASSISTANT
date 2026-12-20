/**
 * The one-press actions of Settings > Updates: test the connection or the token, merge content, apply a source
 * update, restart, revert a pack, download an installer only, and copy the log of this session.
 */
import { toast } from "sonner";
import { updateStore } from "@/lib/friday/update-store";
import {
  githubDownloadAsset,
  githubDownloadInstaller,
  githubTest,
  githubTokenTest,
  githubUpdateNow,
  releaseInstaller,
  type GithubCheck,
  type GithubConfig,
  type GithubTest,
  type GithubTokenTest,
  type InstallerBundle,
  type UpdateDownloadProgress,
} from "@/lib/friday/github-updates";
import { restartApp, rollbackUpdate as rollbackPackUpdate } from "@/lib/friday/desktop";
import { APP_VERSION_LABEL } from "@/lib/friday/version";
import type { AlreadyInRelease, KeptYours } from "@/lib/friday/capability-trees";
import type { ConfigPatch, PipelineState } from "./shared";
import type { LastAction } from "./useUpdateInstalls";

export type ActionContext = {
  config: GithubConfig;
  check: GithubCheck | null;
  progress: UpdateDownloadProgress | null;
  installError: string | null;
  packRollback: { backup: string; target: string } | null;
  attempts: string[];
  run: (id: string, fn: () => Promise<void>) => Promise<void>;
  note: (line: string) => void;
  persistSource: () => Promise<boolean>;
  reload: () => Promise<void>;
  setConnection: (next: GithubTest | null) => void;
  setTokenTest: (next: GithubTokenTest | null) => void;
  setContentReport: (
    next: { alreadyInRelease: AlreadyInRelease[]; keptYours: KeptYours[] } | null,
  ) => void;
  setCheck: (next: GithubCheck | null) => void;
  setProgress: (next: UpdateDownloadProgress | null) => void;
  setPipeline: (next: PipelineState) => void;
  setInstallError: (next: string | null) => void;
  setPackRollback: (next: { backup: string; target: string } | null) => void;
  setLastAction: (next: LastAction) => void;
  setSavedInstaller: (next: { name: string; path: string; sha256: string | null }) => void;
};

export type { ConfigPatch };

export function useUpdateActions(ctx: ActionContext) {
  const {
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
  } = ctx;
  /** Download a full installer to this PC without installing it; remembered so Retry works. */
  const downloadBundle = (bundle: InstallerBundle) =>
    run(`bundle-${bundle.tag}`, async () => {
      setLastAction({ kind: "bundle", bundle });
      updateStore.begin(bundle.version, false);
      setPipeline("downloading");
      setInstallError(null);
      note(`download ${bundle.installer.name} (${bundle.version})`);
      const got = await githubDownloadInstaller({
        ...bundle.installer,
        testBuild: bundle.testBuild,
      });
      updateStore.end();
      if (!got.ok || !got.file) {
        setPipeline("failed");
        setInstallError(got.error || "The installer could not be downloaded.");
        note(`download failed: ${got.error || "unknown"}`);
        toast.error(got.error || "The installer could not be downloaded.");
        return;
      }
      setPipeline("idle");
      setSavedInstaller({ name: bundle.installer.name, path: got.file, sha256: got.sha256 ?? null });
      note(`saved ${got.file} sha256=${got.sha256 ?? "none"}`);
      toast.success(`Saved ${bundle.installer.name}`, { description: got.file });
    });



  const testConnection = () =>
    run("test", async () => {
      if (!(await persistSource())) return;
      // persistSource already wrote the typed URL/token; test the stored config so a pasted github.com URL is not sent raw.
      // One test: main sets the session (the CONNECTED chip) from this same answer and sends it to every window, so no
      // second reconnect runs after it (each test costs several of the 60 anonymous GitHub requests an hour).
      const result = await githubTest();
      setConnection(result);
      note(`test connection: ${result.ok ? "ok" : result.error || "failed"}`);
      if (result.ok) {
        toast.success(
          `Connected to ${result.repo}${result.private ? " (private)" : ""} · default ${result.defaultBranch}`,
        );
        if (result.warning) toast.warning(result.warning);
      } else toast.error(result.error || "Connection failed.");
    });

  /** Test the saved token on its own (GET /rate_limit never counts against the budget); the token never returns. */
  const testToken = () =>
    run("token-test", async () => {
      const result = await githubTokenTest();
      setTokenTest(result);
      if (result.ok && result.valid !== false) toast.success(result.message || "The token is accepted.");
      else toast.error(result.message || result.error || "The token was not accepted.");
    });

  /** Merge a release's content (skills, agents, plugins, ...) into the folder of an installed FRIDAY. */
  const mergeContent = () =>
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
    });

  /** The source checkout's "Download & apply": the new files are in place after this; only a restart loads them. */
  const applySource = () =>
    run("update", async () => {
      const result = await githubUpdateNow(check?.ref);
      if (!result.ok) {
        toast.error(result.error || "Update failed — nothing was changed.");
        return;
      }
      setCheck(null);
      setProgress(null);
      await reload();
      if (result.restartRequired) setPipeline("ready-to-restart");
      toast.success(
        `Replaced ${result.applied} file(s)${result.restartRequired ? " — restart FRIDAY to finish and load them" : ""}${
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
    });

  const restartNow = () =>
    run("restart", async () => {
      await restartApp("update-applied");
    });

  const revertPack = () =>
    run("pack-rollback", async () => {
      if (!packRollback) return;
      const result = await rollbackPackUpdate(packRollback);
      if (!result.ok) {
        toast.error(result.error || "The rollback could not be completed.");
        return;
      }
      setPackRollback(null);
      setInstallError(null);
      setPipeline("idle");
      toast.success("The previous pack was restored from the update backup.");
    });

  /** Download the newest release's Setup EXE to this PC and show it in its folder; nothing is installed. */
  const showInstallerFolder = () =>
    run("show-folder", async () => {
      const asset = releaseInstaller(check);
      if (!asset || check?.channel !== "release" || !check.ref) return;
      note(`download ${asset.name} and show the folder`);
      const got = await githubDownloadAsset({ tag: check.ref, name: asset.name, then: "open-folder" });
      if (!got.ok) {
        toast.error(got.error || "The file could not be downloaded.");
        return;
      }
      toast.success(`Saved ${asset.name}`, { description: got.path ?? "" });
    });

  /** The attempt as plain text for a bug report: versions, what failed and the last steps. No token is ever in it. */
  const copyLog = async () => {
    const text = [
      `FRIDAY ${APP_VERSION_LABEL}`,
      `repository: ${config.repo} (${config.branch}) channel: ${config.updateChannel}`,
      check
        ? `check: ${check.ok ? `ok, newest ${check.version ?? check.shortRef ?? "?"}, update ${check.updateAvailable ? "available" : "none"}` : `failed: ${check.error ?? "unknown"}`}${check.source ? ` via ${check.source}` : ""}`
        : "check: none yet",
      installError ? `error: ${installError}` : "",
      progress ? `progress: ${progress.phase} ${progress.percent ?? ""}%` : "",
      ...attempts,
    ]
      .filter(Boolean)
      .join("\n");
    try {
      await navigator.clipboard.writeText(text);
      toast.success("The update log was copied.");
    } catch {
      toast.error("The log could not be copied. Select it from the History tab instead.");
    }
  };


  return {
    testConnection,
    testToken,
    mergeContent,
    applySource,
    restartNow,
    revertPack,
    showInstallerFolder,
    downloadBundle,
    copyLog,
  };
}
