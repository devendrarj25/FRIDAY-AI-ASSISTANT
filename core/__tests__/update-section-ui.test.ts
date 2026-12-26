/**
 * Settings → Updates is the read-only GitHub update UI. Write-side
 * (push / PR / dispatch) lives on Friday Hub. These tests lock that split
 * and the real IPC the page calls.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { updatesSource } from "./helpers/updates-source";

const ROOT = path.resolve(__dirname, "..", "..");
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

const HUB = "src/components/friday/hub/HubPage.tsx";
const RELEASE = "src/components/friday/settings/ReleaseControls.tsx";

describe("Settings → Updates stays read-only toward GitHub", () => {
  const panel = updatesSource();

  it("calls the real connect, check, apply, rollback and restart bridges", () => {
    expect(panel).toContain("persistSource");
    expect(panel).toContain("githubTest()");
    expect(panel).toContain("githubCheck()");
    expect(panel).toContain("checkForUpdates");
    expect(panel).toContain("applyCheckedUpdate");
    expect(panel).toContain("rollbackPackUpdate");
    expect(panel).toContain('restartApp("update-applied")');
    expect(panel).toContain("githubInstallerBundles");
    expect(panel).toContain("githubDownloadInstaller");
    expect(panel).toContain("githubInstallUpdate");
    // One progress stream (github:download-progress) through the shared store; Import & Build progress is not an update.
    expect(panel).toContain("useUpdateStore()");
    expect(panel).not.toContain("onUpdateProgress");
    expect(read("src/lib/friday/update-store.ts")).toContain("onGithubDownloadProgress(");
    expect(panel).toContain("Change token");
    expect(panel).toContain("hasToken");
    expect(panel).toContain("Download full installer");
    expect(panel).toContain("Restart now to finish updating");
    expect(panel).toContain("completeAppInstall");
    expect(panel).toContain("started.staged");
    expect(panel).toContain("started.launched");
    expect(panel).toContain("releaseInstaller(check) && check?.updateAvailable");
    expect(panel).toContain('session.state === "reauth-required"');
  });

  it("never shows a saved token and never mounts Hub write chrome", () => {
    expect(panel).not.toContain("ReleaseControls");
    expect(panel).not.toContain("githubPush");
    expect(panel).not.toContain("githubPushAndSync");
    expect(panel).not.toContain("githubPushSource");
    expect(panel).not.toContain("githubDispatchRelease");
    expect(panel).not.toContain("githubBuildAndRelease");
    expect(panel).not.toContain("githubTestBuild");
    expect(panel).not.toContain("githubAnalyze");
    expect(panel).not.toContain("devOpenPullRequest");
    expect(panel).not.toContain("dev-workflow");
    expect(panel).not.toContain("contents: write");
    expect(panel).not.toContain("canRelease");
  });

  it("keeps the packaged-app source apply gate and channel switch", () => {
    // An installed app has no source "Download & apply", only the content merge.
    expect(panel).toContain("check?.packaged ? (");
    expect(panel).toContain("Update content");
    expect(panel).toContain("contentOnly: true");
    expect(panel.indexOf("check?.packaged ? (")).toBeLessThan(
      panel.lastIndexOf("Download & apply"),
    );
    expect(panel).toContain("Download & apply");
    expect(panel).toContain("updateChannel");
    expect(panel).toContain("Include test builds");
    expect(panel).toContain("What's new");
  });
});

describe("Friday Hub keeps write-side release controls", () => {
  it("mounts ReleaseControls next to DevControl and does not check for app updates", () => {
    const hub = read(HUB);
    expect(hub).toContain("ReleaseControls");
    expect(hub).toContain("DevControl");
    expect(hub).not.toContain("githubCheck");
    expect(hub).not.toContain("checkForUpdates");
    expect(hub).not.toContain("checkAllUpdates");
    expect(read(RELEASE)).toContain("githubBuildAndRelease");
  });
});

describe("installer-bundle IPC is read-only", () => {
  it("exposes github:installer-bundles through main and preload", () => {
    expect(read("electron/main.cjs")).toContain('ipcMain.handle("github:installer-bundles"');
    expect(read("electron/preload.cjs")).toContain("github:installer-bundles");
    expect(read("electron/github-release.cjs")).toContain("listInstallerBundles");
    expect(read("electron/github-release.cjs")).toContain("sync.isTestRelease");
    expect(read("electron/github-release.cjs")).toContain("sync.installerAsset");
  });
});

describe("Updates persist and private EXE download identity", () => {
  const main = read("electron/main.cjs");

  it("awaits reconnectGithub after a successful github:set-config", () => {
    const set = main.slice(
      main.indexOf('ipcMain.handle("github:set-config"'),
      main.indexOf('ipcMain.handle("github:test"'),
    );
    expect(set).toContain("await reconnectGithub()");
  });

  it("passes apiUrl and assetId through updates:apply installApp", () => {
    const apply = main.slice(
      main.indexOf('ipcMain.handle("updates:apply"'),
      main.indexOf('ipcMain.handle("updates:rollback"'),
    );
    // the apply flow stages through the shared stageInstaller, which carries the private-asset identity
    expect(apply).toContain("stageInstaller(");
    const stage = main.slice(
      main.indexOf("async function stageInstaller"),
      main.indexOf("async function stageInstaller") + 6000,
    );
    expect(stage).toContain("apiUrl: asset.apiUrl");
    expect(stage).toContain("assetId: asset.id");
    expect(apply).toContain('updateChannel: wantTest ? "test" : "stable"');
    expect(apply).toContain("if (!check?.ok)");
  });
});

describe("a failed update's rollback offer reaches the owner and is acknowledged", () => {
  const panel = updatesSource();
  const wiring = read("src/lib/friday/notification-wiring.ts");
  const client = read("src/lib/friday/github-updates.ts");
  const preload = read("electron/preload.cjs");

  it("reads the saved state when Settings → Updates opens, shows main's own words, and acknowledges once shown", () => {
    expect(panel).toContain("githubUpdateState");
    expect(panel).toContain('saved.pending?.state === "failed"');
    // The page offers the way back persistently (buttons, not a 30 s toast); the acknowledgement is sent once the
    // global dialog was closed (update-store dismiss), never merely because a page opened.
    expect(panel).not.toContain("githubUpdateState(true)");
    expect(read("src/lib/friday/update-store.ts")).toContain("githubUpdateState(true)");
    expect(panel).toContain("Restore my data from before the update");
    expect(panel).toContain("githubRunPreviousInstaller()");
    expect(panel).toContain('health.state === "setup-not-run"');
    expect(panel).toContain("if (health.message) toast.error(health.message)");
  });

  it("raises a notification from the shell even when the Updates panel is closed, without acknowledging", () => {
    expect(wiring).toContain("onGithubUpdateHealth((health) =>");
    expect(wiring).toContain("githubUpdateState().then(");
    expect(wiring).toContain("saved.message");
    expect(wiring).not.toContain("githubUpdateState(true)");
  });

  it("carries the acknowledgement over the existing github:update-state channel, no new channel", () => {
    expect(client).toContain(
      'export const githubUpdateState = async (ack: boolean | "result" = false)',
    );
    expect(preload).toContain('"github:update-state"');
    expect(preload).toContain("ack === true ? true");
    expect(preload).toContain('ack === "result" ? "result" : false');
  });
});
