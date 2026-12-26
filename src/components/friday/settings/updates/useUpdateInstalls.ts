/**
 * The install paths of Settings > Updates: download, verify, back up, hand over to Setup (or the portable swap).
 * Moved verbatim out of the page; every refusal ends in a message with a Retry.
 */
import { askConfirm } from "@/lib/friday/ask-owner";
import { useState } from "react";
import { toast } from "sonner";
import { updateStore } from "@/lib/friday/update-store";
import {
  compareReleaseVersions,
  githubDownloadAsset,
  githubDownloadInstaller,
  githubInstallUpdate,
  releaseInstaller,
  type GithubAsset,
  type GithubCheck,
  type GithubConfig,
  type InstallerBundle,
  type ReleaseAssetRow,
  type ReleaseRow,
  type UpdateDownloadProgress,
} from "@/lib/friday/github-updates";
import { applyUpdate as applyCheckedUpdate, type UpdateInfo } from "@/lib/friday/desktop";
import { APP_VERSION, APP_VERSION_LABEL } from "@/lib/friday/version";
import type { PipelineState } from "./shared";

export type LastBuild = {
  version?: string | undefined;
  testBuild?: boolean;
  assets?: GithubAsset[];
  channelSwitch?: boolean;
};
export type LastAction =
  | { kind: "unified"; update: UpdateInfo }
  | { kind: "release"; release: ReleaseRow; asset: ReleaseAssetRow }
  | { kind: "bundle"; bundle: InstallerBundle }
  | null;

export type InstallContext = {
  shadow: { current: GithubConfig };
  portable: boolean;
  reload: () => Promise<void>;
  setPipeline: (next: PipelineState | ((current: PipelineState) => PipelineState)) => void;
  setProgress: (next: UpdateDownloadProgress | null) => void;
  setInstallError: (next: string | null) => void;
  setLastAction: (next: LastAction) => void;
  setLastBuild: (next: LastBuild | null) => void;
  setPackRollback: (next: { backup: string; target: string } | null) => void;
  note: (line: string) => void;
};

export type UnverifiedInstall = {
  file: string;
  version?: string | undefined;
  testBuild: boolean;
  channelSwitch: boolean;
  downgrade?: boolean;
};

export function useUpdateInstalls(ctx: InstallContext) {
  const {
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
  } = ctx;
  // A release with no published checksum waits here for the owner's explicit "Install anyway".
  const [unverified, setUnverified] = useState<UnverifiedInstall | null>(null);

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
    note(`install ${build.version ?? "?"}${build.testBuild ? " (TEST)" : ""}`);
    setInstallError(null);
    setPipeline("downloading");
    const fail = (message: string, description?: string) => {
      note(`failed: ${message}`);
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
    await handOver(
      got.file,
      {
        version: build.version,
        sha256: got.sha256 ?? null,
        testBuild: Boolean(build.testBuild),
        channelSwitch: Boolean(build.channelSwitch),
      },
      fail,
    );
  };

  /** Verify, back up and hand a downloaded installer to Setup; every refusal ends in a message with a Retry. */
  const handOver = async (
    file: string,
    meta: {
      version?: string | undefined;
      sha256: string | null;
      testBuild: boolean;
      channelSwitch: boolean;
      downgrade?: boolean;
    },
    fail: (message: string, description?: string) => void,
    acceptUnverified = false,
  ) => {
    setPipeline("installing");
    setUnverified(null);
    const started = await githubInstallUpdate({
      file,
      version: meta.version,
      sha256: meta.sha256,
      acceptUnverified,
      testBuild: meta.testBuild,
      acceptTest: meta.testBuild,
      acceptChannelSwitch: meta.channelSwitch,
      ...(meta.downgrade ? { acceptDowngrade: true } : {}),
    });
    if (!started.ok && started.channelMismatch) {
      fail(started.error || "This build belongs to another update channel.");
      return;
    }
    if (!started.ok && started.unverified) {
      // Declined in the native question: nothing more to offer. Otherwise "Install anyway" asks it (main asks its own yes).
      if (!started.declined) {
        setUnverified({
          file,
          version: meta.version,
          testBuild: meta.testBuild,
          channelSwitch: meta.channelSwitch,
          ...(meta.downgrade ? { downgrade: true } : {}),
        });
      }
      fail(
        "This release publishes no checksum — it was not installed.",
        "Install anyway asks for your confirmation. Or re-run Build & Release from Friday Hub so the update manifest is published.",
      );
      return;
    }
    if (!started.ok) {
      fail(started.error || "The installer could not be started.", file);
      return;
    }
    completeAppInstall(started, { channelSwitch: meta.channelSwitch });
  };

  /**
   * Install any published release from the Releases list: its file is downloaded and checked on its own, then the
   * same backed-up hand-over as an update runs. An older release asks the downgrade question first; main refuses a
   * downgrade the owner did not confirm.
   */
  const installRelease = async (release: ReleaseRow, asset: ReleaseAssetRow) => {
    const test = release.prerelease || release.channel === "test";
    const older = compareReleaseVersions(release.tag, APP_VERSION) < 0;
    if (
      older &&
      !(await askConfirm({
        title: `Install ${release.tag}?`,
        lines: [
          `It is OLDER than the installed ${APP_VERSION_LABEL}.`,
          "FRIDAY closes, installs it over this one and reopens. Your data, installs and downloads stay where they are.",
        ],
        confirmLabel: "Install the older one",
      }))
    )
      return;
    const version = release.tag.replace(/^v/i, "");
    updateStore.begin(version);
    setLastAction({ kind: "release", release, asset });
    note(`install release ${release.tag} (${asset.name})`);
    setInstallError(null);
    setPipeline("downloading");
    const fail = (message: string, description?: string) => {
      note(`failed: ${message}`);
      updateStore.end();
      setPipeline("failed");
      setInstallError(message);
      setProgress(null);
      toast.error(message, description ? { description } : undefined);
    };
    setProgress({ phase: "Starting download", percent: 0 });
    const got = await githubDownloadAsset({ tag: release.tag, name: asset.name });
    if (!got.ok || !got.path) {
      fail(
        got.cancelled
          ? "Download stopped — Retry continues from what already arrived."
          : got.error || "The installer could not be downloaded.",
      );
      return;
    }
    await handOver(
      got.path,
      {
        version,
        sha256: got.sha256 ?? null,
        testBuild: test,
        channelSwitch: (test ? "test" : "stable") !== shadow.current.updateChannel,
        downgrade: older,
      },
      fail,
    );
  };

  const applyUnified = async (update: UpdateInfo) => {
    // Only an application update closes and restarts FRIDAY; a skill, plugin or content pack applies in place.
    updateStore.begin(update.available, update.kind === "application");
    setLastAction({ kind: "unified", update });
    note(`apply ${update.kind} ${update.name} ${update.current ?? "?"} -> ${update.available}`);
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
      // An approved or manual hand-over of a non-application update still restarts FRIDAY: show the restart dialog.
      if (update.kind !== "application") updateStore.begin(update.available, true);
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
  /** "Install anyway" for a release with no checksum: main shows its own native confirmation before anything runs. */
  const installUnverified = async (waiting: UnverifiedInstall) => {
    updateStore.begin(waiting.version);
    note(`install without a published checksum ${waiting.version ?? "?"}`);
    setInstallError(null);
    const fail = (message: string, description?: string) => {
      note(`failed: ${message}`);
      updateStore.end();
      setPipeline("failed");
      setInstallError(message);
      setProgress(null);
      toast.error(message, description ? { description } : undefined);
    };
    await handOver(
      waiting.file,
      {
        version: waiting.version,
        sha256: null,
        testBuild: waiting.testBuild,
        channelSwitch: waiting.channelSwitch,
        ...(waiting.downgrade ? { downgrade: true } : {}),
      },
      fail,
      true,
    );
  };
  const installAnyway = () => {
    if (unverified) void installUnverified(unverified);
  };
  return {
    completeAppInstall,
    installBuild,
    handOver,
    installRelease,
    applyUnified,
    unverified,
    installAnyway,
  };
}
