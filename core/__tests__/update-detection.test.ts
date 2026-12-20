/**
 * Seeing an update: the connection survives a restart, FRIDAY looks at start-up
 * and says so even with the Updates panel closed, GitHub's answers are used
 * sparingly and honestly, and the download shows size, speed and time left.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { describeTransfer } from "../../src/lib/friday/github-updates";
import { updatesSource } from "./helpers/updates-source";

const require_ = createRequire(import.meta.url);
const src = (rel: string) =>
  fs.readFileSync(path.resolve(import.meta.dirname, "../..", rel), "utf8");
const sync = require_(path.resolve(import.meta.dirname, "../../electron/github-sync.cjs"));

let root = "";
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-detect-"));
});
afterEach(() => {
  vi.unstubAllGlobals();
  fs.rmSync(root, { recursive: true, force: true });
});

describe("the repository stays connected across a restart", () => {
  it("keeps the address and watches it again after the app is reopened", async () => {
    await sync.writeConfig(root, { repo: "https://github.com/o/r.git", updateToken: "ro-token" });
    // A new process reads the same files: address on disk, token in the encrypted store.
    const reopened = sync.readConfig(root);
    expect(reopened.repo).toBe("o/r");
    expect(reopened.updateToken).toBe("ro-token");
    expect(reopened.autoCheck).toBe(true);
    expect(fs.readFileSync(path.join(root, "config", "github.json"), "utf8")).not.toContain(
      "ro-token",
    );
  });

  it("honours an owner who switched checking off", async () => {
    await sync.writeConfig(root, { repo: "o/r", autoCheck: false });
    expect(sync.readConfig(root).autoCheck).toBe(false);
  });

  it("reconnects at launch and checks once soon after, then on the interval", async () => {
    const main = src("electron/main.cjs");
    expect(main).toContain('id: "github-reconnect"');
    expect(main).toContain("async function runGithubCheck()");
    const scheduler = main.slice(main.indexOf("function scheduleGithubChecks()"));
    expect(scheduler.slice(0, 1600)).toContain("sinceLast >= 30 * 60_000");
    expect(scheduler.slice(0, 1600)).toContain("setTimeout(() => void runGithubCheck(), 15_000)");
    expect(scheduler.slice(0, 1600)).toContain("setInterval(() => void runGithubCheck(), every)");
    // Notify-only for an installed app: background polling never installs.
    const check = main.slice(main.indexOf("async function runGithubCheck()"));
    const guard = check.indexOf('if (app.isPackaged || result.channel === "release") {');
    expect(guard).toBeGreaterThan(0);
    // The auto-apply of a source checkout comes after that guard, goes through the journaled swap, and is blocked
    // whenever the packages would change.
    const apply = check.indexOf("sourceUpdate.applyStaged(");
    expect(apply).toBeGreaterThan(guard);
    expect(check.slice(apply, apply + 400)).toContain("blockOnDependencies: true");
    expect(check).not.toContain("importer.applyImport");
    expect(check.slice(guard, guard + 160)).toContain("await stageInBackground(root, result);");
  });

  it("asks GitHub itself when the panel opens before the start-up reconnect finished", () => {
    const panel = updatesSource();
    expect(panel).toContain('snapshot.state === "unknown"');
  });

  it("tells the owner about a new version even when Settings is not open", () => {
    const wiring = src("src/lib/friday/notification-wiring.ts");
    expect(wiring).toContain("onGithubUpdate((check) =>");
    expect(wiring).toContain("Nothing is installed without your go-ahead.");
  });
});

describe("GitHub is asked sparingly and answers honestly", () => {
  const json = (body: unknown, init: ResponseInit & { headers?: Record<string, string> } = {}) =>
    new Response(JSON.stringify(body), { status: 200, ...init });

  it("asks again with the ETag and reuses the answer GitHub says has not changed", async () => {
    const seen: (string | null)[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: { headers?: Record<string, string> } = {}) => {
        const sent = init.headers?.["if-none-match"] ?? null;
        seen.push(sent);
        return sent === '"v1"'
          ? new Response(null, { status: 304 })
          : json({ full_name: "o/r" }, { headers: { etag: '"v1"' } });
      }),
    );
    const cfg = { repo: "o/r", token: "t" };
    const first = await sync.api(cfg, "/repos/o/r/etag-case");
    const second = await sync.api(cfg, "/repos/o/r/etag-case");
    expect(first.body.full_name).toBe("o/r");
    expect(second).toMatchObject({ ok: true, cached: true });
    expect(second.body.full_name).toBe("o/r");
    expect(seen).toEqual([null, '"v1"']);
    // A different token never reuses another token's ETag.
    await sync.api({ repo: "o/r", token: "other" }, "/repos/o/r/etag-case");
    expect(seen.at(-1)).toBeNull();
  });

  it("calls an exhausted request limit what it is, with the reset time, not a bad token", async () => {
    const reset = Math.floor(Date.now() / 1000) + 600;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ message: "API rate limit exceeded for 1.2.3.4" }), {
            status: 403,
            headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(reset) },
          }),
      ),
    );
    const out = await sync.api({ repo: "o/r" }, "/repos/o/r/limit-case");
    expect(out).toMatchObject({ ok: false, status: 403, rateLimited: true });
    expect(out.resetAt).toBe(reset * 1000);
    expect(out.error).toContain("rate limit");
    expect(out.error).toContain("read-only token raises the limit");
    expect(out.error).not.toMatch(/Read and write|Actions/);
  });

  it("keeps the connection and says 'rate limit', not 'sign in again', while rate-limited", async () => {
    await sync.writeConfig(root, { repo: "o/r", updateToken: "ro" });
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ message: "rate limit" }), {
            status: 403,
            headers: { "x-ratelimit-remaining": "0" },
          }),
      ),
    );
    const state = await sync.connect(root);
    // A used-up limit is its own state, never "offline" (the PC is online; the limit ends at a known time).
    expect(state.state).toBe("rate-limited");
    expect(state.state).not.toBe("offline");
    expect(state.message).toContain("rate limit");
    expect(state.test).toMatchObject({ ok: false });
    expect(JSON.stringify(state)).not.toContain('"ro"');
    // The stored credential is still there.
    expect(sync.readConfig(root).updateToken).toBe("ro");
  });

  it("names the read-only permission when the update token is refused", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () => new Response(JSON.stringify({ message: "Bad credentials" }), { status: 401 }),
      ),
    );
    const out = await sync.api({ repo: "o/r", token: "x", readOnly: true }, "/repos/o/r/auth-case");
    expect(out.error).toContain("Bad credentials");
    expect(out.error).toContain("Contents: Read-only");
  });
});

describe("the download shows size, speed and time left", () => {
  it("writes only the parts it knows", () => {
    expect(describeTransfer(null)).toBe("");
    expect(describeTransfer({ phase: "Downloading", received: 5 * 1048576 })).toBe("5.0 MB");
    expect(
      describeTransfer({
        phase: "Downloading",
        received: 42 * 1048576,
        total: 180 * 1048576,
        speedBps: 3.2 * 1048576,
        etaSeconds: 43,
      }),
    ).toBe("42 MB of 180 MB · 3.2 MB/s · about 43 s left");
    expect(
      describeTransfer({
        phase: "Downloading",
        received: 1.2 * 1073741824,
        total: 2 * 1073741824,
        speedBps: 8 * 1048576,
        etaSeconds: 200,
      }),
    ).toBe("1.20 GB of 2.00 GB · 8.0 MB/s · about 3 min left");
  });

  it("does not promise a time when the speed is unknown, and shows no time at the end", () => {
    expect(
      describeTransfer({ phase: "x", received: 10, total: 100, speedBps: 0, etaSeconds: 5 }),
    ).toBe("10 B of 100 B");
    expect(
      describeTransfer({ phase: "x", received: 100, total: 100, speedBps: 50, etaSeconds: 0 }),
    ).toBe("100 B of 100 B · 50 B/s");
  });

  it("draws it under the bar for the installer, the source zip and packs", () => {
    const panel = updatesSource();
    expect(panel).toContain("describeTransfer(progress)");
    // Speed and ETA are drawn by describeTransfer (speedBps, etaSeconds) in the page bar and the global dialog.
    expect(src("src/lib/friday/github-updates.ts")).toContain("progress.speedBps");
    expect(src("src/components/friday/UpdateDialogs.tsx")).toContain(
      "describeTransfer(state.progress)",
    );
    // The source zip pull reports on the same channel the installer uses.
    const main = src("electron/main.cjs");
    const pull = main.slice(main.indexOf('ipcMain.handle("github:pull"'));
    expect(pull.slice(0, 1500)).toContain('send("github:download-progress", progress)');
  });
});

describe("the new installer is fetched ahead of time, and only fetched", () => {
  const main = src("electron/main.cjs");
  const staging = main.slice(main.indexOf("async function stageInBackground("));

  it("is on by default and can be switched off", async () => {
    expect(sync.readConfig(root).autoDownload).toBe(true);
    await sync.writeConfig(root, { repo: "o/r", autoDownload: false });
    expect(sync.readConfig(root).autoDownload).toBe(false);
    const panel = updatesSource();
    expect(panel).toContain("Download new versions in the background");
    // The switch flips the newest saved value through the ordered writer (a quick second press still counts).
    expect(panel).toContain('flip("autoDownload")');
    expect(panel).toContain("[key]: !shadow.current[key]");
  });

  it("never fetches a TEST build, never interrupts the owner's own download, never installs", () => {
    const body = staging.slice(0, staging.indexOf("/** One background look"));
    expect(body).toContain("if (live.autoDownload === false) return;");
    expect(body).toContain("if (result.testBuild ||");
    expect(body).toContain("if (installerDownload) return;");
    expect(body).not.toContain("install-update");
    expect(body).not.toContain("installerLaunch");
    // Only a verified file is announced as ready.
    expect(body).toContain("staged?.ok && staged.verified");
  });

  it("shares one download path with the button, which takes over a background download", async () => {
    expect(main).toContain("async function stageInstaller(");
    const button = main.slice(main.indexOf('ipcMain.handle("github:download-installer"'));
    expect(button.slice(0, 1800)).toContain("installerDownload?.abort();");
    expect(button.slice(0, 1800)).toContain("await stageInstaller(");
    const check = main.slice(main.indexOf("async function runGithubCheck()"));
    expect(check.slice(0, 900)).toContain("await stageInBackground(root, result);");
  });

  it("tells the owner when the installer is already waiting", () => {
    expect(src("src/lib/friday/notification-wiring.ts")).toContain(
      "Downloaded and checked in the background",
    );
    expect(updatesSource()).toContain("The installer is already downloaded and checked");
  });
});

describe("one start-up check, owned by the main process", () => {
  it("the shell no longer checks at start, so its answer cannot be thrown away while lastCheck is stamped", () => {
    const shell = src("src/lib/friday/shell-services.ts");
    expect(shell).not.toContain("githubCheck(");
    expect(shell).not.toMatch(/import\s*\{[^}]*\bgithubCheck\b[^}]*\}\s*from/);
    expect(shell).not.toContain("startUpdateCheck");
    // The toggle still saves autoCheck, and main's scheduler is what honours it.
    expect(src("src/components/friday/settings/GeneralSettings.tsx")).toContain(
      "githubSetConfig({ autoCheck: next })",
    );
    const main = src("electron/main.cjs");
    const scheduler = main.slice(main.indexOf("function scheduleGithubChecks()"));
    expect(scheduler.slice(0, 1600)).toContain(
      "if (!cfg.autoCheck || !githubSync.updateRepo(cfg)) return;",
    );
    // A manual check in Settings > Updates stays a manual answer: it is not turned into a notice.
    const handler = main.slice(main.indexOf('ipcMain.handle("github:check"'));
    expect(handler.slice(0, handler.indexOf('ipcMain.handle("github:pull"'))).not.toContain(
      "github:update-available",
    );
  });
});

describe("with no repository connected, the update reads follow the official one", () => {
  const identity = require_(path.resolve(import.meta.dirname, "../../scripts/identity.cjs"));
  const official = sync.normalizeRepo(identity.REPOSITORY);
  const releases = (tag: string) =>
    vi.fn(async (url: string) =>
      String(url).includes("/releases")
        ? new Response(
            JSON.stringify(
              String(url).includes("/latest")
                ? { tag_name: tag, draft: false, prerelease: false, assets: [] }
                : [{ tag_name: tag, draft: false, prerelease: false, assets: [] }],
            ),
            { status: 200 },
          )
        : new Response("{}", { status: 404 }),
    );

  it("is the official repository of the identity file", () => {
    expect(official).toBe("devendrarj25/FRIDAY-AI-ASSISTANT");
    expect(sync.officialRepo()).toBe(official);
  });

  it("a fresh install (no github.json) asks the official repository's releases and finds the newer one", async () => {
    const fetch = releases("v9.9.9.9");
    vi.stubGlobal("fetch", fetch);
    expect(fs.existsSync(path.join(root, "config", "github.json"))).toBe(false);
    // A token in the call (never saved) keeps this read off the shared anonymous limit gate other tests may close.
    const out = await sync.checkUpdate(root, {
      channel: "release",
      currentVersion: "1.0.0.0",
      updateToken: "t",
    });
    expect(out).toMatchObject({ ok: true, ref: "v9.9.9.9", updateAvailable: true });
    const urls = fetch.mock.calls.map((call) => String(call[0]));
    expect(urls.some((u) => u.includes(`/repos/${official}/releases`))).toBe(true);
    // The download path reads the same repository.
    const cfg = sync.updateCfg(sync.readConfig(root));
    expect(cfg.repo).toBe(official);
    expect(cfg.officialRepoDefault).toBe(true);
    // The stored address stays empty: the field shows what the owner saved, and Friday Hub gets no fallback.
    expect(sync.readConfig(root).repo).toBe("");
    expect(sync.publicConfig(sync.readConfig(root)).updateRepo).toBe(official);
  });

  it("an empty field saved over an empty one changes nothing, and a connected repository wins", async () => {
    await sync.writeConfig(root, { repo: "" });
    expect(sync.readConfig(root).repoCleared).toBe(false);
    expect(sync.updateRepo(sync.readConfig(root))).toBe(official);
    await sync.writeConfig(root, { repo: "https://github.com/o/r.git" });
    expect(sync.updateRepo(sync.readConfig(root))).toBe("o/r");
    expect(sync.updateCfg(sync.readConfig(root)).officialRepoDefault).toBeUndefined();
  });

  it("a repository the owner removed stays removed: no request, the honest 'not connected' answer", async () => {
    await sync.writeConfig(root, { repo: "o/r" });
    await sync.writeConfig(root, { repo: "" });
    expect(sync.readConfig(root).repoCleared).toBe(true);
    const fetch = releases("v9.9.9.9");
    vi.stubGlobal("fetch", fetch);
    const out = await sync.checkUpdate(root, { channel: "release", currentVersion: "1.0.0.0" });
    expect(out).toMatchObject({ ok: false, error: "No repository is connected." });
    expect(fetch).not.toHaveBeenCalled();
    expect(sync.updateRepo(sync.readConfig(root))).toBe("");
    // Saving one again switches the reads back on.
    await sync.writeConfig(root, { repo: "o/r2" });
    expect(sync.readConfig(root).repoCleared).toBe(false);
    expect(sync.updateRepo(sync.readConfig(root))).toBe("o/r2");
  });
});

describe("an installed FRIDAY notices its own folder in the background", () => {
  const record = require_(path.resolve(import.meta.dirname, "../../electron/update-record.cjs"));
  const A = "a".repeat(40);
  const B = "b".repeat(40);
  const C = "c".repeat(40);
  let resources = "";
  beforeEach(() => {
    resources = fs.mkdtempSync(path.join(os.tmpdir(), "friday-detect-res-"));
  });
  afterEach(() => {
    fs.rmSync(resources, { recursive: true, force: true });
  });
  const sourceFolder = () => {
    fs.writeFileSync(path.join(root, "package.json"), "{}");
    fs.mkdirSync(path.join(root, "config"), { recursive: true });
    fs.writeFileSync(path.join(root, "config", "friday-version.json"), "{}");
  };
  const built = (commit: string) =>
    fs.writeFileSync(
      path.join(resources, record.BUILD_INFO_NAME),
      JSON.stringify({ buildId: "b-1", commit }),
    );
  const folderAt = (commit: string) => {
    fs.mkdirSync(path.join(root, "system"), { recursive: true });
    expect(record.recordUpdate(root, { updatedBy: "cmd", sourceCommit: commit }).ok).toBe(true);
  };

  it("says nothing for the data folder of a Setup-only install, and asks GitHub nothing", async () => {
    built(A);
    const check = vi.fn();
    expect(await sync.checkFolder(root, { resourcesDir: resources, check })).toBeNull();
    expect(check).not.toHaveBeenCalled();
  });

  it("reports a build older than the folder (one payload, with both commits)", async () => {
    sourceFolder();
    built(A);
    folderAt(B);
    const check = vi.fn(async () => ({ ok: true, updateAvailable: false, appliedRef: B, ref: B }));
    const out = await sync.checkFolder(root, { resourcesDir: resources, check });
    expect(check).toHaveBeenCalledWith(root, { channel: "branch" });
    expect(out).toMatchObject({
      ok: true,
      stale: true,
      behind: false,
      folderCommit: B,
      builtCommit: A,
    });
  });

  it("reports a folder behind GitHub, and nothing when the build and the folder are current", async () => {
    sourceFolder();
    built(B);
    folderAt(B);
    const behind = await sync.checkFolder(root, {
      resourcesDir: resources,
      check: async () => ({
        ok: true,
        updateAvailable: true,
        appliedRef: B,
        ref: C,
        title: "fix: x",
      }),
    });
    expect(behind).toMatchObject({
      stale: false,
      behind: true,
      remoteCommit: C,
      remoteTitle: "fix: x",
    });
    const current = await sync.checkFolder(root, {
      resourcesDir: resources,
      check: async () => ({ ok: true, updateAvailable: false, appliedRef: B, ref: B }),
    });
    expect(current).toBeNull();
  });

  it("never calls a Git checkout with only its own newer commits 'behind', nor a folder whose commit is unknown", async () => {
    sourceFolder();
    built(B);
    folderAt(B);
    const ahead = await sync.checkFolder(root, {
      resourcesDir: resources,
      check: async () => ({
        ok: true,
        updateAvailable: true,
        appliedRef: B,
        ref: C,
        gitCheckout: true,
        compareStatus: "behind",
      }),
    });
    expect(ahead).toBeNull();
    const unknown = await sync.checkFolder(root, {
      resourcesDir: resources,
      check: async () => ({ ok: true, updateAvailable: true, appliedRef: null, ref: C }),
    });
    expect(unknown).toBeNull();
    // A failed read is silence, never a guess.
    const failed = await sync.checkFolder(root, {
      resourcesDir: resources,
      check: async () => {
        throw new Error("offline");
      },
    });
    expect(failed).toBeNull();
  });

  it("with the real branch reader, a folder already at GitHub's head (no .git, update record) is not behind", async () => {
    sourceFolder();
    built(C);
    folderAt(C);
    await sync.writeConfig(root, {
      repo: "o/r-folder",
      branch: "main",
      appliedRef: A,
      updateToken: "t",
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        String(url).includes("/commits/")
          ? new Response(
              JSON.stringify({
                sha: C,
                commit: { message: "m", committer: { date: "2030-01-01T00:00:00Z" } },
              }),
              { status: 200 },
            )
          : new Response("{}", { status: 404 }),
      ),
    );
    expect(await sync.checkFolder(root, { resourcesDir: resources })).toBeNull();
  });

  it("a folder without .git updated by update:root is compared from its recorded commit, not a shared release tag", async () => {
    sourceFolder();
    built(B);
    folderAt(B);
    // appliedRef is shared with the release channel: after an installer update it holds a tag, which must not win.
    await sync.writeConfig(root, {
      repo: "o/r-behind",
      branch: "main",
      appliedRef: "v1.3.5.7",
      updateToken: "t",
    });
    const compared: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        const text = String(url);
        if (text.includes("/compare/")) {
          compared.push(text);
          return new Response(
            JSON.stringify({
              status: "ahead",
              files: [{ filename: "src/x.ts", status: "modified", changes: 1 }],
            }),
            { status: 200 },
          );
        }
        if (text.includes("/commits/"))
          return new Response(
            JSON.stringify({
              sha: C,
              commit: {
                message: "new commit on main",
                committer: { date: "2030-01-01T00:00:00Z" },
              },
            }),
            { status: 200 },
          );
        return new Response("{}", { status: 404 });
      }),
    );
    const branch = await sync.checkUpdate(root, { channel: "branch" });
    expect(branch).toMatchObject({ ok: true, ref: C, appliedRef: B, updateAvailable: true });
    expect(compared.length).toBe(1);
    expect(compared[0]).toContain(`/compare/${B}...${C}`);
    const folder = await sync.checkFolder(root, { resourcesDir: resources });
    expect(folder).toMatchObject({ behind: true, folderCommit: B, remoteCommit: C });
  });

  it("main asks only from an installed app, after the release check, and leaves a running folder update alone", () => {
    const main = src("electron/main.cjs");
    const check = main.slice(main.indexOf("async function runGithubCheck()"));
    const body = check.slice(0, check.indexOf("\n}\n"));
    // In `finally`: it runs whether or not a release was found, after the release check and its download.
    const tail = body.slice(body.lastIndexOf("} finally {"));
    expect(tail).toContain("if (app.isPackaged) void noteFolderState(getWorkspaceRoot());");
    expect(body.lastIndexOf("} finally {")).toBeGreaterThan(
      body.indexOf("await stageInBackground(root, result);"),
    );
    const note = main.slice(main.indexOf("async function noteFolderState(root)"));
    // A failed release check is not followed by a second request unless it was a used-up API limit (the folder check
    // then reads the github.com feed); a running folder update is left alone.
    expect(note.slice(0, 600)).toMatch(
      /if \(\s*!root \|\|\s*rootUpdater\.running\(\) \|\|\s*!githubSync\.folderCheckAllowed\(githubSync\.readConfig\(root\)\)\s*\)\s*return;/,
    );
    expect(sync.folderCheckAllowed({ lastCheckError: "" })).toBe(true);
    expect(sync.folderCheckAllowed({ lastCheckError: "GitHub is unreachable." })).toBe(false);
    expect(
      sync.folderCheckAllowed({
        lastCheckError: "Repository not found",
        lastCheckRateLimited: false,
      }),
    ).toBe(false);
    expect(
      sync.folderCheckAllowed({
        lastCheckError: "GitHub's API limit is used up until 03:59.",
        lastCheckRateLimited: true,
      }),
    ).toBe(true);
    // The failure record says whether it was a limit, and a check that worked clears that too.
    const failure = main.slice(main.indexOf("function noteGithubCheckFailure(root, result)"));
    expect(failure.slice(0, 700)).toContain(
      "lastCheckRateLimited: Boolean(result?.rateLimited || result?.rateLimitedUntil)",
    );
    expect(src("electron/github-sync.cjs")).toMatch(
      /function markCheckOk\(root\)[\s\S]*?lastCheckRateLimited: false/,
    );
    expect(note.slice(0, 700)).toContain('send("root-update:stale", state)');
    expect(src("electron/preload.cjs")).toContain('onRootUpdateStale: on("root-update:stale")');
  });

  it("turns the payload into one notice per commit, routed to Settings, that runs nothing", async () => {
    const { folderUpdateNotices } = await import("../../src/lib/friday/notification-wiring");
    expect(folderUpdateNotices(null)).toEqual([]);
    expect(folderUpdateNotices({ stale: false, behind: false })).toEqual([]);
    const both = folderUpdateNotices({
      stale: true,
      behind: true,
      folderCommit: B,
      builtCommit: A,
      remoteCommit: C,
      remoteTitle: "fix: x",
    });
    expect(both.map((n) => n.id)).toEqual([
      `folder-update:behind:${C}`,
      `folder-update:stale:${B}`,
    ]);
    expect(both[0]!.title).toBe("Folder update available — commit ccccccc");
    for (const notice of both) {
      // Settings > Updates on the folder tab, where "Update the folder" is.
      expect(notice.route).toBe("/settings?section=updates&tab=root");
      expect(notice.source).toBe("Updates");
      expect(notice.detail).toMatch(/without your go-ahead/);
    }
    expect(both[0]!.detail).toContain("fix: x");
    // The same commit gives the same id (never stacks); a new commit is news again.
    expect(folderUpdateNotices({ behind: true, remoteCommit: C })[0]!.id).toBe(both[0]!.id);
    expect(folderUpdateNotices({ behind: true, remoteCommit: A })[0]!.id).not.toBe(both[0]!.id);
    // Two commits whose short forms are only digits stay two notices: the whole commit is in the id, so the notice key
    // (which drops a trailing all-digit segment as a counter) still tells them apart.
    const { noticeKey } = await import("../../src/lib/friday/notification-policy");
    const one = folderUpdateNotices({ behind: true, remoteCommit: "1234567" + "a".repeat(33) })[0]!;
    const two = folderUpdateNotices({ behind: true, remoteCommit: "7654321" + "b".repeat(33) })[0]!;
    expect(noticeKey(one.source, one.id)).not.toBe(noticeKey(two.source, two.id));
    // A commit with no usable characters gives no notice rather than an id with an empty subject.
    expect(folderUpdateNotices({ behind: true, remoteCommit: "  " })).toEqual([]);
    expect(src("src/lib/friday/notification-wiring.ts")).toContain(
      "onRootUpdateStale?.((state) =>",
    );
  });

  it("the folder notice opens Settings > Updates on the root tab: the route is a real deep link", async () => {
    const { routeTarget } = await import("../../src/lib/friday/notifications");
    expect(routeTarget("/settings?section=updates&tab=root")).toEqual({
      to: "/settings",
      search: { section: "updates", tab: "root" },
    });
    expect(routeTarget("/doctor")).toEqual({ to: "/doctor" });
    expect(routeTarget("/settings?")).toEqual({ to: "/settings" });
    // The notification centre navigates with the parsed search, and shows only the page name.
    const centre = src("src/components/friday/NotificationCenter.tsx");
    expect(centre).toContain("const target = routeTarget(item.route);");
    expect(centre).toContain("search: target.search as never");
    expect(centre).toContain("routeTarget(route).to.replace");
    // The settings page reads ?tab= and passes it to the Updates section, which starts on that tab.
    const page = src("src/routes/settings.tsx");
    expect(page).toContain('const tabParam = useSearchParam("tab");');
    expect(page).toContain("initialTab: updatesTab");
    const tabsType = /export type UpdatesTab = ([^;]+);/.exec(
      src("src/components/friday/settings/updates/UpdatesContext.ts"),
    )![1]!;
    const known = [...tabsType.matchAll(/"([a-z]+)"/g)].map((m) => m[1]).sort();
    const listed = /const UPDATES_TABS: readonly UpdatesTab\[\] = \[([^\]]+)\]/.exec(page)![1]!;
    expect([...listed.matchAll(/"([a-z]+)"/g)].map((m) => m[1]).sort()).toEqual(known);
    expect(known).toContain("root");
    expect(src("src/components/friday/settings/updates/UpdatesSection.tsx")).toContain(
      "useState<UpdatesTab>(initialTab ?? rememberedTab)",
    );
  });
});
