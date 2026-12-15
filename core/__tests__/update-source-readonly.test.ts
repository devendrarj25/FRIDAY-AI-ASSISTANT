/**
 * Settings → Updates connects to the repository to READ: releases, installers
 * and the source zip. It has its own token (github.update.token) that can be
 * read-only; Friday Hub's write token stays separate. No network here: GitHub
 * is a stand-in.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { updatesSource } from "./helpers/updates-source";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const sync = require_(path.join(root, "electron/github-sync.cjs"));
const credentials = require_(path.join(root, "electron/credentials.cjs"));

let work = "";
beforeEach(() => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), "friday-upd-"));
});
afterEach(() => {
  vi.unstubAllGlobals();
  fs.rmSync(work, { recursive: true, force: true });
});

type Seen = { url: string; method: string; auth: string };

function stubGithub(opts: { push?: boolean; private?: boolean; releases?: unknown[] }) {
  const seen: Seen[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: { method?: string; headers?: Record<string, string> } = {}) => {
      seen.push({
        url: String(url),
        method: init.method || "GET",
        auth: init.headers?.["authorization"] || "",
      });
      const body = String(url).includes("/releases")
        ? (opts.releases ?? [])
        : {
            full_name: "owner/repo",
            private: opts.private ?? false,
            default_branch: "main",
            pushed_at: "2026-10-01T00:00:00Z",
            permissions: { push: Boolean(opts.push), pull: true },
          };
      return new Response(JSON.stringify(body), { status: 200 });
    }),
  );
  return seen;
}

const release = (tag: string, extra: Record<string, unknown> = {}) => ({
  tag_name: tag,
  name: tag,
  draft: false,
  prerelease: false,
  published_at: "2026-10-02T00:00:00Z",
  assets: [{ id: 1, name: `FRIDAY-Setup-${tag}.exe`, size: 5, browser_download_url: "https://x" }],
  ...extra,
});

describe("the update token is its own credential", () => {
  it("is stored apart from the Hub token and never leaves the main process in the public config", async () => {
    await sync.writeConfig(work, {
      repo: "owner/repo",
      token: "hub-write",
      updateToken: "upd-read",
    });
    expect(credentials.getSecret(work, sync.TOKEN_ID)).toBe("hub-write");
    expect(credentials.getSecret(work, sync.UPDATE_TOKEN_ID)).toBe("upd-read");
    const cfg = sync.readConfig(work);
    expect(cfg.token).toBe("hub-write");
    expect(cfg.updateToken).toBe("upd-read");
    const pub = sync.publicConfig(cfg);
    expect(JSON.stringify(pub)).not.toContain("upd-read");
    expect(JSON.stringify(pub)).not.toContain("hub-write");
    expect(pub).toMatchObject({ hasToken: true, hasUpdateToken: true, updateTokenShared: false });
    expect(fs.readFileSync(sync.configFile(work), "utf8")).not.toContain("upd-read");
  });

  it("clears only the update token when asked, and reports a shared token honestly", async () => {
    await sync.writeConfig(work, {
      repo: "owner/repo",
      token: "hub-write",
      updateToken: "upd-read",
    });
    await sync.writeConfig(work, { updateToken: null });
    const pub = sync.publicConfig(sync.readConfig(work));
    expect(pub).toMatchObject({ hasToken: true, hasUpdateToken: false, updateTokenShared: true });
  });

  it("makes the update path use the update token first and fall back to the Hub token", () => {
    expect(sync.updateCfg({ token: "hub", updateToken: "upd" })).toMatchObject({
      token: "upd",
      tokenKind: "update",
      readOnly: true,
    });
    expect(sync.updateCfg({ token: "hub" })).toMatchObject({ token: "hub", tokenKind: "shared" });
    expect(sync.updateCfg({})).toMatchObject({ token: "", tokenKind: "none", readOnly: true });
  });
});

describe("the update connection only reads", () => {
  it("refuses any write sent through a read-only config", async () => {
    const seen = stubGithub({});
    const out = await sync.api(
      sync.updateCfg({ repo: "owner/repo", updateToken: "t" }),
      "/repos/owner/repo/git/refs",
      { method: "POST", body: { ref: "refs/heads/x" } },
    );
    expect(out.ok).toBe(false);
    expect(out.error).toContain("read-only");
    expect(seen).toHaveLength(0);
  });

  it("tests a private repository with the update token and reports a read-only scope", async () => {
    await sync.writeConfig(work, {
      repo: "https://github.com/owner/repo",
      token: "hub-write",
      updateToken: "upd-read",
    });
    const seen = stubGithub({
      private: true,
      push: false,
      releases: [
        release("v1.2.0"),
        release("v1.3.0-test.1", { prerelease: true }),
        release("v1.1.0"),
      ],
    });
    const out = await sync.testUpdateSource(work);
    expect(out).toMatchObject({
      ok: true,
      private: true,
      tokenKind: "update",
      tokenScope: "read-only",
      readOnly: true,
    });
    expect(out.latestOfficial.tag).toBe("v1.2.0");
    expect(out.latestTest.tag).toBe("v1.3.0-test.1");
    expect(seen.every((call) => call.method === "GET")).toBe(true);
    expect(seen.every((call) => call.auth === "Bearer upd-read")).toBe(true);
  });

  it("warns when the token could also write, and when it is the shared Hub token", async () => {
    await sync.writeConfig(work, { repo: "owner/repo", token: "hub-write" });
    stubGithub({ private: true, push: true, releases: [release("v1.0.0")] });
    const out = await sync.testUpdateSource(work);
    expect(out).toMatchObject({
      tokenKind: "shared",
      tokenScope: "write-capable",
      readOnly: false,
    });
    expect(out.warning).toContain("same token as Friday Hub");
  });

  it("needs no token for a public repository and says what to do for a private one", async () => {
    await sync.writeConfig(work, { repo: "owner/repo" });
    stubGithub({ private: false, releases: [release("v1.0.0")] });
    const pub = await sync.testUpdateSource(work);
    expect(pub).toMatchObject({ ok: true, authenticated: false, tokenScope: "none" });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ message: "Not Found" }), { status: 404 })),
    );
    const hidden = await sync.testUpdateSource(work);
    expect(hidden.ok).toBe(false);
    expect(hidden.error).toContain("Contents: Read-only");
  });

  it("reports an offline GitHub as offline, not as a bad token", async () => {
    await sync.writeConfig(work, { repo: "owner/repo", updateToken: "upd-read" });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("getaddrinfo ENOTFOUND");
      }),
    );
    const out = await sync.testUpdateSource(work);
    expect(out).toMatchObject({ ok: false, offline: true });
    expect(credentials.getSecret(work, sync.UPDATE_TOKEN_ID)).toBe("upd-read");
  });
});

describe("what a release contains is recognised", () => {
  it("names each kind of published file and what FRIDAY does with it", () => {
    const kind = (name: string) => sync.classifyAsset(name);
    expect(kind("FRIDAY-Setup-1.1.4.0.exe")).toMatchObject({
      kind: "installer",
      installable: true,
    });
    expect(kind("FRIDAY-Portable-1.1.4.0.exe")).toMatchObject({
      kind: "portable",
      installable: true,
    });
    expect(kind("friday-update.json").kind).toBe("update-manifest");
    expect(kind("SHA256SUMS.txt").kind).toBe("checksums");
    expect(kind("latest.yml").kind).toBe("updater-metadata");
    expect(kind("CHANGELOG.md").kind).toBe("notes");
    expect(kind("FRIDAY-source.zip").kind).toBe("source-archive");
    expect(kind("random.bin")).toMatchObject({ kind: "other", installable: false });
    for (const name of ["friday-update.json", "SHA256SUMS.txt", "latest.yml", "random.bin"]) {
      expect(kind(name).installable, name).toBe(false);
      expect(kind(name).purpose.length, name).toBeGreaterThan(20);
    }
  });

  it("lists the full source zip next to the published files", () => {
    const files = sync.describeFiles(
      [sync.mapReleaseAsset({ id: 1, name: "FRIDAY-Setup-1.0.0.exe", size: 9 })],
      "https://api.github.com/repos/o/r/zipball/v1.0.0",
    );
    expect(files.map((f: { kind: string }) => f.kind)).toEqual(["installer", "source-zip"]);
    expect(files[1].purpose).toContain("merges it into a source checkout");
    expect(files[1].purpose).toContain("installed app updates through the installer");
    expect(files[1].purpose).toContain("never touched");
  });

  it("a checked release carries those files for the panel", async () => {
    await sync.writeConfig(work, { repo: "owner/repo", channel: "release", updateToken: "t" });
    stubGithub({ releases: [release("v2.0.0")] });
    const out = await sync.checkUpdate(work, { currentVersion: "1.0.0", channel: "release" });
    expect(out.ok).toBe(true);
    expect(out.updateAvailable).toBe(true);
    expect(out.files.map((f: { kind: string }) => f.kind)).toContain("source-zip");
  });
});

describe("the panel", () => {
  const panel = updatesSource();
  const guide = fs.readFileSync(
    path.join(root, "src/components/friday/settings/UpdateGuide.tsx"),
    "utf8",
  );
  const main = fs.readFileSync(path.join(root, "electron/main.cjs"), "utf8");

  it("saves the read-only token under its own name and asks for Contents: Read-only", () => {
    expect(panel).toContain("updateToken");
    expect(panel).toContain("Contents: Read-only");
    expect(panel).toContain("Read-only access token");
    expect(panel).toContain("Use the official FRIDAY repository");
    expect(panel).toContain("PROJECT_IDENTITY.repository");
    expect(main).toContain('["token", "updateToken"]');
    expect(main).toContain("githubSync.testUpdateSource(");
  });

  it("shows the guide and the per-file purposes", () => {
    expect(panel).toContain("<UpdateGuide />");
    expect(panel).toContain("<ReleaseFiles files={check.files} />");
    expect(guide).toContain("How updates work");
    expect(guide).toContain("Contents: Read-only");
    expect(guide).toContain("never touched");
    expect(guide).toContain("restore the backup");
  });
});

describe("installing a downloaded update", () => {
  const safety = require_(path.join(root, "electron/update-safety.cjs"));
  const main = fs.readFileSync(path.join(root, "electron/main.cjs"), "utf8");

  it("runs the installer silently in place and always ends with FRIDAY open", () => {
    expect(safety.SILENT_UPDATE_ARGS).toEqual(["/S", "--updated", "--force-run"]);
    const written: string[] = [];
    const launch = safety.installerLaunch({
      file: "C:\\Users\\Dev One\\FRIDAY-Setup-1.1.4.0.exe",
      appExe: "D:\\FRIDAY\\App\\FRIDAY.exe",
      scriptDir: "D:\\FRIDAY\\updates",
      platform: "win32",
      writeScript: (_f: string, text: string) => written.push(text),
    });
    expect(launch.command).toBe("cmd.exe");
    const text = written[0] as string;
    expect(text).toContain(
      'start "" /wait "C:\\Users\\Dev One\\FRIDAY-Setup-1.1.4.0.exe" /S --updated --force-run',
    );
    // A failed installer reopens the app that is still installed.
    expect(text).toContain('start "" "D:\\FRIDAY\\App\\FRIDAY.exe"');
    expect(launch.options).toMatchObject({ detached: true, windowsVerbatimArguments: true });
  });

  it("an installed FRIDAY never stages or runs the Portable file as Setup", () => {
    const stage = main.slice(main.indexOf("async function stageInstaller"));
    expect(stage.slice(0, 1400)).toContain(
      "PORTABLE_RUN ? portableData.isPortableAsset(a.name) : !portableData.isPortableAsset(a.name)",
    );
    const install = main.slice(main.indexOf("async function installDownloadedUpdate"));
    const guard = install.indexOf(
      "!PORTABLE_RUN && portableData.isPortableAsset(path.basename(file))",
    );
    expect(guard).toBeGreaterThan(0);
    // The refusal comes before the file is verified, backed up or launched.
    expect(guard).toBeLessThan(install.indexOf("updateSafety.installerLaunch("));
    expect(guard).toBeLessThan(install.indexOf("updateSafety.beginInstall("));
    expect(install.slice(guard, guard + 400)).toContain("Setup installer; download that one");
  });

  it("refuses to start Setup directly when no launcher can be built, and never launches off Windows", () => {
    for (const bad of ['C:\\a"b.exe', "C:\\100%.exe"]) {
      expect(safety.installerLaunch({ file: bad, platform: "win32" })).toBeNull();
      // No folder to keep the batch launcher in: refused, never a direct start.
      expect(safety.installerLaunch({ file: "C:\\a\\Setup.exe", platform: "win32" })).toBeNull();
    }
    expect(safety.installerLaunch({ file: "x.exe", platform: "linux" })).toBeNull();
    // A refused Setup under a direct start would leave FRIDAY closed: main refuses the update instead.
    expect(main).not.toContain("updateSafety.SILENT_UPDATE_ARGS");
    expect(main).not.toMatch(/spawn\(file, /);
    expect(main).toContain("Setup was not started and nothing was changed");
  });

  it("verifies, backs up the protected folders and records the update before it launches", async () => {
    const install = main.slice(main.indexOf('ipcMain.handle("github:install-update"'));
    const order = [
      "updateSafety.verifyArtifactAsync(",
      "await stopKernel()",
      "updateSafety.backupStateAsync(",
      "updateSafety.beginInstall(",
      "updateSafety.installerLaunch(",
      'life.requestShutdown("installer"',
    ].map((needle) => install.indexOf(needle));
    expect(order.every((at) => at > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("installs only the installer FRIDAY recorded for her own last download, never the renderer's file, digest or version", () => {
    const install = main.slice(
      main.indexOf('ipcMain.handle("github:install-update"'),
      main.indexOf('ipcMain.handle("github:update-state"'),
    );
    expect(install.indexOf("updateSafety.resolveStagedInstaller(")).toBeGreaterThan(-1);
    expect(install.indexOf("updateSafety.resolveStagedInstaller(")).toBeLessThan(
      install.indexOf("updateSafety.verifyArtifactAsync("),
    );
    expect(install).toContain("record: stagedInstallerRecord");
    expect(install).toContain("published: staged.verified");
    for (const trusted of ["payload.sha256", "payload.version", "payload.testBuild"]) {
      expect(install, trusted).not.toContain(trusted);
    }
    // The only thing read from the request about the file is a name that must match the recorded one.
    expect(install.match(/payload\.file/g)).toHaveLength(1);
    // An unpublished checksum still needs the owner's confirmation.
    expect(install).toContain("!verified.verified && payload.acceptUnverified !== true");
    // /D= is the folder that really holds the running program, never blindly the workspace root.
    expect(install).toMatch(/installerLaunch\(\{[^}]*root: updateSafety\.installFolderFor\(/s);
    const record = main.slice(
      main.indexOf("async function stageInstaller"),
      main.indexOf('ipcMain.handle("github:download-installer"'),
    );
    expect(record).toContain("stagedInstallerRecord = {");
    expect(record).toContain("verified: staged.verified === true");
  });

  it("records the installer that came up and starts the stale-runtime refresh after the first paint, never inline", () => {
    const health = main.slice(
      main.indexOf("function checkUpdateHealth"),
      main.indexOf("async function syncKernelDepsNow"),
    );
    expect(health).toContain("installer: pending.installer");
    expect(main).not.toContain("const stale = require");
    const task = main.indexOf('id: "bundled-runtime-refresh"');
    expect(task).toBeGreaterThan(main.indexOf('id: "catalogue-refresh"'));
    const block = main.slice(
      task - 80,
      main.indexOf('startupTasks.runPhase("after-first-paint")', task),
    );
    expect(block).toContain('phase: "after-first-paint"');
    expect(block).toContain("readiness: false");
    expect(block).toContain('require("./bundled-runtime.cjs").refreshStale?.({ root })');
    expect(block).toContain("void Promise.resolve(");
    expect(block).toMatch(/\.catch\(\s*\(\) => \{\},?\s*\)/);
    expect(block).not.toMatch(/await|return\s+(Promise|stale)/);
    // The phase that runs it is the one that comes after the window exists.
    expect(task).toBeGreaterThan(main.indexOf("createWindow();"));
    // Nothing at boot waits for the refresh: the only call is that background task, and no
    // refresh, materialise or refreshing() is awaited between the window and the first kernel start.
    expect(main.split("refreshStale").length - 1).toBe(1);
    const kernelStart = main.indexOf("await startKernel(root);", task);
    expect(kernelStart).toBeGreaterThan(task);
    const beforeKernel = main.slice(main.indexOf("createWindow();"), kernelStart);
    expect(beforeKernel).not.toMatch(/await[^;]*bundled-runtime/);
    expect(beforeKernel).not.toMatch(/await[^;]*(refreshStale|refreshing|materialise)\(/);
    expect(beforeKernel).not.toContain('phase: "before-kernel"');
  });

  it("takes only an asset of the release list main fetched itself, and never the renderer's url, id or size", () => {
    const stage = main.slice(
      main.indexOf("async function stageInstaller"),
      main.indexOf('ipcMain.handle("github:download-installer"'),
    );
    for (const forged of [
      "payload?.url",
      "payload?.apiUrl",
      "payload?.id",
      "payload?.bytes",
      "payload.url",
    ]) {
      expect(stage, forged).not.toContain(forged);
    }
    expect(stage).toContain("a.name === wantedName");
    expect(stage).toContain("/\\.exe$/i");
    expect(stage).toContain("does not list that installer");
  });

  it("routes the unified Update button through the same staging, so install-update finds its record", () => {
    const apply = main.slice(
      main.indexOf('ipcMain.handle("updates:apply"'),
      main.indexOf('ipcMain.handle("updates:rollback"'),
    );
    expect(apply).toContain("await stageInstaller(");
    expect(apply).not.toContain("githubSync.downloadInstaller(");
  });

  it("uses a download once, re-hashes it right before it runs, and never starts an installer it could not re-check", () => {
    const install = main.slice(
      main.indexOf('ipcMain.handle("github:install-update"'),
      main.indexOf('ipcMain.handle("github:update-state"'),
    );
    // One install attempt per download: spent when the hand-over starts (a "Wait" or a declined question keeps the
    // file and its record), and at once when a check on the file fails, so a bad file is never offered again.
    const spent = [...install.matchAll(/stagedInstallerRecord = null;/g)].map((m) => m.index ?? 0);
    expect(spent).toHaveLength(5);
    expect(spent[0]).toBeGreaterThan(install.indexOf("updateSafety.approveInstall("));
    expect(spent[0]).toBeGreaterThan(install.indexOf("updateSafety.verifyArtifactAsync("));
    expect(Math.min(...spent)).toBeGreaterThan(install.indexOf("payload.acceptChannelSwitch"));
    expect(spent[3]).toBeLessThan(install.indexOf('require("child_process").spawn'));
    expect(spent[4]).toBeGreaterThan(install.indexOf("async function installPortableUpdate"));
    const again = install.indexOf(".sha256Async(file)");
    expect(again).toBeGreaterThan(install.indexOf("updateSafety.beginInstall("));
    expect(again).toBeLessThan(install.indexOf("updateSafety.installerLaunch("));
    const portable = main.slice(
      main.indexOf("async function installPortableUpdate"),
      main.indexOf('ipcMain.handle("github:update-state"'),
    );
    expect(portable).toContain("updateSafety.sha256Async(candidate)");
    expect(portable.match(/await matches\(/g)?.length).toBeGreaterThanOrEqual(2);
    const sync = fs.readFileSync(path.join(root, "electron/github-sync.cjs"), "utf8");
    expect(sync).toContain(
      "verified: Boolean(expected) && digest.toLowerCase() === String(expected).toLowerCase()",
    );
  });

  it("asks the owner itself for a channel switch, a test build and an unchecked release; the page's flags only gate", () => {
    const install = main.slice(
      main.indexOf('ipcMain.handle("github:install-update"'),
      main.indexOf('ipcMain.handle("github:update-state"'),
    );
    expect(install.match(/updateSafety\.approveInstall\(/g)).toHaveLength(3);
    for (const kind of [
      'crossing ? "channel" : "test"',
      'kind: "unverified"',
      'kind: "downgrade"',
    ]) {
      expect(install, kind).toContain(kind);
    }
    expect(install.match(/ask: nativeUpdateAsk\(\)/g)).toHaveLength(3);
    // No window, readiness or self-test: there is nothing to ask with, and the answer is no.
    const ask = main.slice(
      main.indexOf("function nativeUpdateAsk"),
      main.indexOf("function updatePublisher"),
    );
    expect(ask).toContain("liveWin()");
    expect(ask).toContain("FRIDAY_READINESS");
    expect(ask).toContain("FRIDAY_BOOT_SELFTEST");
    expect(ask).toContain("return null");
    expect(ask).toContain("dialog.showMessageBox(target, options)");
    // The questions come before anything is stopped, backed up or run.
    expect(install.lastIndexOf("updateSafety.approveInstall(")).toBeLessThan(
      install.indexOf("await stopKernel()"),
    );
  });

  it("checks the installer's signature after the checksum and before the kernel is stopped, with FRIDAY's publisher from the identity file", () => {
    const install = main.slice(
      main.indexOf('ipcMain.handle("github:install-update"'),
      main.indexOf('ipcMain.handle("github:update-state"'),
    );
    const sig = install.indexOf("updateSafety.checkSignature(");
    expect(sig).toBeGreaterThan(install.indexOf("updateSafety.verifyArtifactAsync("));
    expect(sig).toBeLessThan(install.indexOf("await stopKernel()"));
    expect(install).toContain("publisher: updatePublisher()");
    expect(install).toContain("signed: signature.signed");
    expect(main).toContain('resolveResourceFile("scripts/identity.cjs")');
    expect(main).toContain("PUBLISHER");
  });

  it("updates each product in its own folder: every update-safety call and the download use the product root", () => {
    const start = main.indexOf("const updateProduct = ");
    expect(start).toBeGreaterThan(-1);
    expect(main.slice(start, start + 220)).toContain(
      "updateSafety.productRoot(root, updateProduct())",
    );
    expect(main).toContain("const updateProduct = () => paths.profile();");
    const handlers = main.slice(
      main.indexOf('ipcMain.handle("github:install-update"'),
      main.indexOf('ipcMain.handle("github:source-status"'),
    );
    expect(handlers).not.toMatch(/updateSafety\.\w+\(\{\s*root,/);
    expect(handlers).not.toMatch(/updateSafety\.\w+\(\{\s*root\s*\}/);
    for (const call of [
      "backupStateAsync",
      "beginInstall",
      "rollbackAsync",
      "resolveStagedInstaller",
    ]) {
      expect(handlers, call).toMatch(
        new RegExp(`updateSafety\\.${call}\\(\\{[^}]*root: (home|updateHome)`),
      );
    }
    expect(main).toContain("updatesRoot: updateHome(root)");
    const health = main.slice(
      main.indexOf("function checkUpdateHealth"),
      main.indexOf("async function syncKernelDepsNow"),
    );
    expect(health).toContain("root: home");
    expect(health).toContain("product,");
    expect(handlers).toContain('scriptDir: path.join(home, "updates")');
  });

  it("marks a failed update's offer as shown only when the page says so, and says why a refused Setup stopped", () => {
    const health = main.slice(
      main.indexOf("function checkUpdateHealth"),
      main.indexOf("async function syncKernelDepsNow"),
    );
    expect(health).not.toContain("markOfferShown(");
    expect(main).toContain(
      "if (ack === true && home) updateSafety.acknowledgeOffer({ root: home, product, win: liveWin() });",
    );
    expect(health).toContain("setupExit: updateSafety.takeSetupExit({ root: home })");
    expect(health).toContain('health.state === "setup-not-run"');
    // The renderer is told, and with no visible window the owner still gets a native notice, once (the record is cleared).
    expect(health).toContain('send("github:update-health", health)');
    expect(health).toContain("dialog");
    expect(health).toContain("message: health.message");
  });

  it("has no manual run-installer channel: everything installs through github:install-update", () => {
    const preload = fs.readFileSync(path.join(root, "electron/preload.cjs"), "utf8");
    const table = fs.readFileSync(path.join(root, "electron/ipc-budget-table.cjs"), "utf8");
    const client = fs.readFileSync(path.join(root, "src/lib/friday/github-updates.ts"), "utf8");
    for (const [name, text] of [
      ["main", main],
      ["preload", preload],
      ["budget table", table],
      ["client", client],
    ]) {
      expect(text, name).not.toContain("github:run-installer");
      expect(text, name).not.toContain("githubRunInstaller");
    }
  });

  it("restores a set-aside Test profile before the window exists, so no early call of the page can write under the root first", () => {
    const restore = main.indexOf("paths.restoreTestProfile(root");
    expect(restore).toBeGreaterThan(-1);
    expect(main.match(/paths\.restoreTestProfile\(/g)).toHaveLength(1);
    const rootAt = main.indexOf("const root = await resolveWorkspaceRoot();");
    expect(restore).toBeGreaterThan(rootAt);
    // The restore is cheap and synchronous and comes before the window; only the dialog-bearing recovery question follows it.
    const windowAt = main.indexOf("createWindow();", rootAt);
    expect(restore).toBeLessThan(windowAt);
    expect(restore).toBeLessThan(main.indexOf("await offerBootRecovery(root);"));
    // The folder layout is made by the chunks that run after the window (prepareRootAfterWindow).
    expect(restore).toBeLessThan(main.indexOf("await prepareRootAfterWindow(root);", restore));
    expect(restore).toBeLessThan(main.indexOf("openRootReady();", restore));
    expect(main.slice(restore, windowAt)).not.toContain("await ");
    // The comment no longer claims the restore waits for the window or the question.
    expect(main).not.toContain("Both still run");
  });

  it("answers an acknowledgement only through the shared check of a visible window, and shows only an unacknowledged offer", () => {
    const state = main.slice(
      main.indexOf('ipcMain.handle("github:update-state"'),
      main.indexOf('ipcMain.handle("github:rollback"'),
    );
    expect(state).toContain("updateSafety.acknowledgeOffer(");
    expect(state).toContain("win: liveWin()");
    expect(state).toContain("updateSafety.offerPending(");
  });

  it("keeps every user folder in the must-preserve list", () => {
    for (const name of [
      "config",
      "memory",
      "conversations",
      "models",
      "voices",
      "downloads",
      "database",
    ]) {
      expect(safety.MUST_PRESERVE, name).toContain(name);
    }
  });
});
