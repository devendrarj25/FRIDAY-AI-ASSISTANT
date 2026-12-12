/**
 * The hand-over of an in-app update: the shared lock stays held for the whole Setup run, a downgrade needs main's own
 * native yes, Setup is never run from a source checkout and told the right folder, a Portable update is judged by the
 * same health record, a slow first start is not a failed update, a cut-short backup never crowds out a whole one, and the
 * work an update would cut short is named. Pure functions and the text of main.cjs; nothing is installed.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const record = require_("../../electron/update-record.cjs");
const safety = require_("../../electron/update-safety.cjs");
const MAIN = fs.readFileSync(path.resolve(process.cwd(), "electron/main.cjs"), "utf8");

let root = "";
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-handover-"));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe("the update lock follows the hand-over to Setup", () => {
  it("a lock whose app is gone but whose Setup launcher lives is NOT stale, and no second updater can start", async () => {
    const out = await record.withUpdateLock(
      root,
      "in-app",
      async () => ({ ok: true, launched: "x.exe", handoffPid: process.pid }),
      {
        heartbeat: false,
        keepWhen: (r: { ok: boolean }) => r.ok,
        handoffOf: (r: { handoffPid: number; launched: string }) => ({
          pid: r.handoffPid,
          file: r.launched,
        }),
      },
    );
    expect(out.ok).toBe(true);
    const file = record.lockFile(root);
    const body = JSON.parse(fs.readFileSync(file, "utf8"));
    expect(body.handoff.pid).toBe(process.pid);
    // The app that took the lock is gone (any pid check says dead) but the launcher is alive.
    const second = record.acquireUpdateLock(root, "cmd", {
      heartbeat: false,
      alive: (pid: number) => pid === body.handoff.pid,
    });
    expect(second.ok).toBe(false);
    expect(second.message).toMatch(/Another FRIDAY update is running/);
    expect(record.lockStatus(root)).toMatchObject({ held: true, handoff: true, who: "in-app" });
  });

  it("is taken over once the launcher is gone, and once the fifteen minutes are up", () => {
    const file = record.lockFile(root);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const now = Date.now();
    fs.writeFileSync(
      file,
      JSON.stringify({
        pid: 1,
        who: "in-app",
        token: "t",
        startedAt: now,
        heartbeatAt: now,
        handoff: { pid: 4242, file: "x", startedAt: now },
      }),
    );
    const first = record.acquireUpdateLock(root, "cmd", { heartbeat: false, alive: () => false });
    expect(first.ok).toBe(true);
    first.release();
    fs.rmSync(file, { force: true });
    fs.writeFileSync(
      file,
      JSON.stringify({
        pid: 1,
        who: "in-app",
        token: "t",
        startedAt: now,
        heartbeatAt: now,
        handoff: { pid: 4242, file: "x", startedAt: now - record.HANDOFF_MAX_MS - 1000 },
      }),
    );
    expect(record.acquireUpdateLock(root, "cmd", { heartbeat: false, alive: () => true }).ok).toBe(
      true,
    );
  });

  it("clearHandoff ends only a hand-over lock, never one a live updater holds", () => {
    const live = record.acquireUpdateLock(root, "cmd", { heartbeat: false });
    expect(record.clearHandoff(root)).toBe(false);
    expect(fs.existsSync(record.lockFile(root))).toBe(true);
    live.release();
    const file = record.lockFile(root);
    fs.writeFileSync(
      file,
      JSON.stringify({
        pid: 1,
        who: "in-app",
        token: "t",
        startedAt: 1,
        handoff: { pid: 2, startedAt: Date.now() },
      }),
    );
    expect(record.clearHandoff(root)).toBe(true);
    expect(fs.existsSync(file)).toBe(false);
  });

  it("main hands the lock to the launcher it spawned and ends it when the health check settles", () => {
    expect(MAIN).toContain("handoffOf:");
    expect(MAIN).toContain("handoffPid: handoffChild?.pid");
    expect(MAIN).toMatch(/clearHandoff\(root\)/);
    const health = MAIN.slice(MAIN.indexOf("function checkUpdateHealth"));
    expect(health.indexOf("clearHandoff")).toBeLessThan(
      health.indexOf('send("github:update-health", health)'),
    );
  });
});

describe("a downgrade is main's own decision", () => {
  it("asks natively with the old and the new version and defaults to No", async () => {
    let seen: { buttons: string[]; defaultId: number; message: string; detail: string } | null =
      null;
    const yes = await safety.approveInstall({
      kind: "downgrade",
      staged: { version: "1.2.5.7", currentVersion: "1.2.5.8", sha256: "a".repeat(64) },
      ask: async (o: typeof seen) => {
        seen = o;
        return 0;
      },
    });
    expect(yes).toBe(true);
    expect(seen!.buttons).toEqual(["Install older version", "Cancel"]);
    expect(seen!.defaultId).toBe(1);
    expect(seen!.message).toMatch(/1\.2\.5\.7/);
    expect(seen!.detail).toMatch(/1\.2\.5\.8/);
    expect(await safety.approveInstall({ kind: "downgrade", staged: {}, ask: async () => 1 })).toBe(
      false,
    );
    expect(await safety.approveInstall({ kind: "downgrade", staged: {}, ask: null })).toBe(false);
  });

  it("the flag the page sends only gates: main asks, and a decline installs nothing", () => {
    const install = MAIN.slice(MAIN.indexOf("async function installDownloadedUpdate"));
    const flagAt = install.indexOf("payload.acceptDowngrade === true");
    const askAt = install.indexOf('kind: "downgrade"');
    const verifyAt = install.indexOf("updateSafety.verifyArtifactAsync(");
    expect(flagAt).toBeGreaterThan(0);
    expect(askAt).toBeGreaterThan(flagAt);
    expect(askAt).toBeLessThan(verifyAt);
    expect(install).toContain("channelSwitch: crossing || isDowngrade");
    expect(install.slice(askAt, verifyAt)).toContain("declined: true");
  });
});

describe("Setup is never run from a source checkout and is told the right folder", () => {
  it("refuses an unpackaged run before anything is stopped, with the way forward", () => {
    const install = MAIN.slice(MAIN.indexOf("async function installDownloadedUpdate"));
    const guard = install.indexOf("!app.isPackaged");
    expect(guard).toBeGreaterThan(0);
    expect(guard).toBeLessThan(install.indexOf("await stopKernel()"));
    expect(install.slice(guard, guard + 700)).toContain("Update the whole folder");
  });

  it("/D= is passed only when the running program really sits in <workspace>\\App", () => {
    const folder = (execPath: string, rootPath: string) =>
      safety.installFolderFor({ execPath, root: rootPath, platform: "win32" });
    expect(folder("D:\\FRIDAY\\App\\FRIDAY.exe", "D:\\FRIDAY")).toBe("D:\\FRIDAY");
    expect(folder("D:\\FRIDAY\\App\\FRIDAY.exe", "d:\\friday\\")).toBe("d:\\friday");
    expect(folder("D:\\FRIDAY\\TestApp\\FRIDAY Test.exe", "D:\\FRIDAY")).toBe("D:\\FRIDAY");
    // after "Change FRIDAY folder": the data root moved, the program did not
    expect(folder("D:\\FRIDAY\\App\\FRIDAY.exe", "E:\\FRIDAYDATA")).toBe("");
    // an electron.exe of a source run
    expect(
      folder("C:\\src\\friday\\node_modules\\electron\\dist\\electron.exe", "C:\\src\\friday"),
    ).toBe("");
    expect(safety.installFolderFor({ execPath: "/x/App/f", root: "/x", platform: "linux" })).toBe(
      "",
    );
  });

  it("with no folder Setup is launched without /D= (it uses the folder it registered)", () => {
    const written: string[] = [];
    const launch = safety.installerLaunch({
      file: "C:\\u\\FRIDAY-Setup-1.exe",
      appExe: "D:\\FRIDAY\\App\\FRIDAY.exe",
      root: "",
      scriptDir: "D:\\FRIDAY\\updates",
      platform: "win32",
      writeScript: (_f: string, text: string) => written.push(text),
    });
    expect(launch).not.toBeNull();
    expect(written[0]).not.toContain("/D=");
  });
});

describe("a Portable update is judged by the same health record", () => {
  it("records the pending update before the new file starts, applies the channel switch only after it came up", () => {
    const portable = MAIN.slice(MAIN.indexOf("async function installPortableUpdate"));
    const begin = portable.indexOf("updateSafety.beginInstall(");
    expect(begin).toBeGreaterThan(0);
    expect(begin).toBeLessThan(portable.indexOf("portableUpdate.beginUpdate("));
    expect(portable.slice(begin, begin + 500)).toContain(
      "channel: crossing ? targetChannel : null",
    );
    expect(portable.slice(0, portable.indexOf("Pending/stable update state"))).not.toContain(
      "githubSync.writeStoredConfig(root, { updateChannel: targetChannel })",
    );
    expect(portable).toContain("updateSafety.cancelInstall({ root: home })");
    expect(MAIN).toContain("const healthDecides");
  });
});

describe("a slow first start is not a failed update", () => {
  const update = (version: string) =>
    safety.beginInstall({
      root,
      product: "friday",
      version,
      currentVersion: "1.0.0.0",
      installer: "x.exe",
      backup: root,
      sha256: "a".repeat(64),
      channel: null,
    });

  it("fails after the budget with the AI service down, and settles as updated when the service is up later", () => {
    update("1.2.5.8");
    const failed = safety.healthCheck({
      root,
      product: "friday",
      version: "1.2.5.8",
      proof: { kernelReady: false, migrationError: "" },
      final: true,
    });
    expect(failed.state).toBe("failed");
    expect(failed.message).toMatch(/AI service did not start/);
    const late = safety.healthCheck({
      root,
      product: "friday",
      version: "1.2.5.8",
      proof: { kernelReady: true, migrationError: "" },
      final: true,
    });
    expect(late.state).toBe("updated");
  });

  it("a failure from a failed MIGRATION is never withdrawn by a ready service", () => {
    update("1.2.5.8");
    const failed = safety.healthCheck({
      root,
      product: "friday",
      version: "1.2.5.8",
      proof: { kernelReady: true, migrationError: "bad schema" },
      final: true,
    });
    expect(failed.state).toBe("failed");
    const again = safety.healthCheck({
      root,
      product: "friday",
      version: "1.2.5.8",
      proof: { kernelReady: true, migrationError: "bad schema" },
      final: true,
    });
    expect(again.state).toBe("failed");
  });

  it("main re-judges when the service comes up after the budget", () => {
    expect(MAIN).toContain("lateHealthWatch");
    expect(MAIN).toMatch(/UPDATE_HEALTH_RETRIES = 12/);
  });
});

describe("backups and work in progress", () => {
  it("a backup folder cut short (no backup.json) is not counted, and is removed once it is old; whole ones are kept", () => {
    const base = path.join(root, "backup", "releases");
    const make = (name: string, whole: boolean, ageMs: number) => {
      const dir = path.join(base, name);
      fs.mkdirSync(path.join(dir, "conversations"), { recursive: true });
      fs.writeFileSync(path.join(dir, "conversations", "a.json"), "{}");
      if (whole) fs.writeFileSync(path.join(dir, "backup.json"), "{}");
      const at = new Date(Date.now() - ageMs);
      fs.utimesSync(dir, at, at);
    };
    make("old-whole-1", true, 5 * 86_400_000);
    make("old-whole-2", true, 4 * 86_400_000);
    make("cut-1", false, 2 * 3_600_000);
    make("cut-2", false, 1 * 3_600_000);
    make("running-now", false, 30_000);
    const out = safety.pruneBackups({ root, keep: 2 });
    expect(out.removed.sort()).toEqual(["cut-1", "cut-2"]);
    expect(fs.readdirSync(base).sort()).toEqual(["old-whole-1", "old-whole-2", "running-now"]);
  });

  it("the free-space need includes the program folder and the installer, and names the drive", async () => {
    fs.mkdirSync(path.join(root, "App"), { recursive: true });
    fs.writeFileSync(path.join(root, "App", "FRIDAY.exe"), Buffer.alloc(2_000_000));
    const need = async (extraBytes: number, free: number) =>
      safety.backupStateAsync({
        root,
        version: "9.9.9.9",
        product: "friday",
        freeSpace: () => free,
        extraBytes,
      });
    const mb = 1048576;
    // 256 MB margin + 2 MB program: 258 MB fits in 300 MB, but not once a 100 MB installer is added
    expect((await need(0, 300 * mb)).ok).toBe(true);
    const short = await need(100 * mb, 300 * mb);
    expect(short.ok).toBe(false);
    expect(short.error).toMatch(
      /Not enough free disk space for the safety backup and the new program on /,
    );
  });

  it("runningWork names voice, agents, chats, release downloads as well as the old three", () => {
    expect(
      safety.runningWork({
        finetune: true,
        downloads: 2,
        installJobs: 1,
        assetDownloads: 1,
        agents: 2,
        tasks: 3,
        auto: true,
      }),
    ).toEqual([
      "a fine-tune",
      "2 model downloads",
      "an Install Manager job",
      "a release download",
      "2 agent runs",
      "3 chats or tasks",
      "an Auto mode session",
    ]);
    expect(safety.runningWork({ listening: true })).toEqual(["a voice session"]);
    expect(safety.runningWork({})).toEqual([]);
    expect(MAIN).toContain("assetDownloads: assetDownloads.size");
  });
});
