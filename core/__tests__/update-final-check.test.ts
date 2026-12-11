/**
 * The final check of the update flow, check to install: nothing heavy runs on the window's thread, the dialog's bar
 * and step list only move forward, a Portable update says how it ended, a launch that fails leaves FRIDAY open, and a
 * check that worked clears an earlier failure.
 */
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { overallPercent, updateStore } from "../../src/lib/friday/update-store";
import { updatesSource } from "./helpers/updates-source";

const require = createRequire(import.meta.url);
const cwd = process.cwd();
const sync = require(path.resolve(cwd, "electron/github-sync.cjs"));
const safety = require(path.resolve(cwd, "electron/update-safety.cjs"));
const portable = require(path.resolve(cwd, "electron/portable-update.cjs"));
const sourceUpdate = require(path.resolve(cwd, "electron/source-update.cjs"));
const read = (file: string) =>
  fs.readFileSync(path.resolve(cwd, file), "utf8").replace(/\r\n/g, "\n");
const sha = (b: Buffer) => crypto.createHash("sha256").update(b).digest("hex");

let dir = "";
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-final-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("hashing never holds the main thread", () => {
  it("streams the digest and reuses the one computed while the download was verified", async () => {
    const body = Buffer.alloc(3 * 1024 * 1024, 5);
    const root = path.join(dir, "ws");
    fs.mkdirSync(root, { recursive: true });
    const file = path.join(dir, "x.bin");
    fs.writeFileSync(file, body);
    expect(await sync.sha256FileAsync(file)).toBe(sha(body));

    const hashed: string[] = [];
    const spy = vi.spyOn(fs, "createReadStream");
    const downloader = async ({
      dest,
      validate,
    }: {
      dest: string;
      validate: (p: string) => Promise<string>;
    }) => {
      const part = `${dest}.part`;
      fs.writeFileSync(part, body);
      const problem = await validate(part);
      if (problem) return { ok: false, error: problem };
      fs.renameSync(part, dest);
      return { ok: true, file: dest, bytes: body.length };
    };
    const out = await sync.downloadInstaller({
      root,
      url: "https://example.invalid/FRIDAY-Setup-9.0.0.0.exe",
      name: "FRIDAY-Setup-9.0.0.0.exe",
      sha256: sha(body),
      bytes: body.length,
      repo: "o/r",
      downloader,
      onProgress: (p: { state?: string }) => hashed.push(String(p.state)),
    });
    const streams = spy.mock.calls.filter(([f]) => String(f).includes("FRIDAY-Setup")).length;
    spy.mockRestore();
    expect(out).toMatchObject({ ok: true, sha256: sha(body), verified: true });
    expect(streams).toBe(1);
  });

  it("has no synchronous whole-file hash left in the installer download or the release-file download", () => {
    const body = (src: string, from: string, to: string) =>
      src.slice(src.indexOf(from), src.indexOf(to));
    const s = read("electron/github-sync.cjs");
    expect(body(s, "async function downloadInstaller(", "// ---- Hub").length).toBeGreaterThan(0);
    const dl = s.slice(
      s.indexOf("async function downloadInstaller("),
      s.indexOf("const SELF_CONNECTION_ID"),
    );
    expect(dl).not.toMatch(/\bsha256File\(/);
    // Only the fallback for a fake that has no streamed hasher remains.
    expect(read("electron/github-assets.cjs").match(/githubSync\.sha256File\(/g)).toHaveLength(1);
  });
});

describe("the dialog's bar and steps only move forward", () => {
  beforeEach(() => updateStore.reset());
  it("walks the real event sequence without a step back", () => {
    updateStore.begin("9.0.0", true);
    const events = [
      { phase: "Downloading installer", percent: 0, state: "DOWNLOADING" },
      { phase: "Downloading installer", percent: 60, state: "DOWNLOADING" },
      { phase: "Verifying download", percent: 100, state: "VERIFYING" },
      { phase: "Installer ready", percent: 100, state: "STAGED" },
      { phase: "Verifying the installer", state: "APPLYING", step: 1, steps: 4, percent: 25 },
      { phase: "Backing up your data", state: "APPLYING", step: 2, steps: 4, percent: 50 },
      { phase: "Handing over to Setup", state: "APPLYING", step: 3, steps: 4, percent: 75 },
      {
        phase: "Closing FRIDAY to install the update",
        state: "APPLYING",
        step: 4,
        steps: 4,
        percent: 100,
      },
    ];
    const order = ["downloading", "verifying", "backing-up", "handing-over", "closing"];
    let lastPct = -1;
    let lastStep = -1;
    for (const e of events) {
      updateStore.progress(e);
      const s = updateStore.get();
      const pct = overallPercent(s.progress, s.phase, s.mode) ?? 0;
      expect(pct).toBeGreaterThanOrEqual(lastPct);
      expect(order.indexOf(s.phase)).toBeGreaterThanOrEqual(lastStep);
      lastPct = pct;
      lastStep = order.indexOf(s.phase);
    }
    expect(lastPct).toBe(100);
  });

  it("shows the restart dialog only for an application update", () => {
    const page = updatesSource();
    expect(page).toContain('updateStore.begin(update.available, update.kind === "application")');
  });

  it("gives the Updating dialog a way out while the download runs", () => {
    const dialogs = read("src/components/friday/UpdateDialogs.tsx");
    expect(dialogs).toContain("githubCancelDownload");
    expect(dialogs).toContain("Cancel download");
  });
});

describe("a launch that fails leaves FRIDAY open", () => {
  const child = () => new EventEmitter() as EventEmitter;
  it("answers ok on spawn, and the error when the file is blocked", async () => {
    const a = child();
    const p = portable.confirmStarted(a);
    a.emit("spawn");
    expect(await p).toEqual({ ok: true });
    const b = child();
    const q = portable.confirmStarted(b);
    b.emit("error", new Error("EACCES blocked"));
    expect(await q).toEqual({ ok: false, error: "EACCES blocked" });
  });
  it("answers ok when nothing failed in time", async () => {
    const c = child();
    expect(await portable.confirmStarted(c, { timeoutMs: 5 })).toEqual({ ok: true });
  });
  it("main waits for it before every shutdown after a launch", () => {
    const main = read("electron/main.cjs");
    const portableFn = main.slice(
      main.indexOf("async function installPortableUpdate("),
      main.indexOf("function sendApplyStep("),
    );
    expect(portableFn.indexOf("confirmStarted(child)")).toBeGreaterThan(0);
    expect(portableFn.indexOf("confirmStarted(child)")).toBeLessThan(
      portableFn.indexOf("requestShutdown"),
    );
    for (const n of [2, 3, 4]) expect(portableFn).toContain(`sendApplyStep(${n},`);
    const handler = main.slice(
      main.indexOf('ipcMain.handle("github:install-update"'),
      main.indexOf("async function installPortableUpdate("),
    );
    expect(handler.indexOf("confirmStarted(child)")).toBeLessThan(
      handler.indexOf('requestShutdown("installer"'),
    );
    const prev = main.slice(
      main.indexOf('ipcMain.handle("github:run-previous-installer"'),
      main.indexOf("// ---- Source push"),
    );
    expect(prev.match(/confirmStarted\(child\)/g)).toHaveLength(2);
  });
  it("spends the staged installer record at hand-over, not before the confirmations", () => {
    const main = read("electron/main.cjs");
    const handler = main.slice(
      main.indexOf('ipcMain.handle("github:install-update"'),
      main.indexOf("async function installPortableUpdate("),
    );
    expect(handler.indexOf("stagedInstallerRecord = null")).toBeGreaterThan(
      handler.indexOf("approveInstall"),
    );
    const spend = handler.indexOf("stagedInstallerRecord = null; // the hand-over starts");
    expect(spend).toBeGreaterThan(handler.indexOf("confirmUpdateWorkLoss"));
    expect(spend).toBeLessThan(handler.indexOf('require("child_process").spawn'));
  });
});

describe("a Portable update says how it ended", () => {
  it("writes the 'Update complete' record the page reads", () => {
    expect(
      safety.recordPortableOutcome({
        root: dir,
        ok: true,
        from: "1.0.0",
        to: "2.0.0",
        backup: path.join(dir, "b", "x"),
      }).ok,
    ).toBe(true);
    const seen = safety.updateResult(dir, undefined, { ack: true });
    expect(seen).toMatchObject({ from: "1.0.0", to: "2.0.0", backup: "x" });
    expect(safety.updateResult(dir, undefined)).toBeNull();
  });
  it("writes a failed offer that the health check repeats instead of clearing", () => {
    safety.recordPortableOutcome({
      root: dir,
      ok: false,
      to: "2.0.0",
      backup: path.join(dir, "b"),
    });
    const health = safety.healthCheck({ root: dir, version: "1.0.0" });
    expect(health.state).toBe("failed");
    expect(health.message).toContain("2.0.0");
  });
  it("is wired into the settle task and returns what it needs", () => {
    expect(read("electron/main.cjs")).toContain("updateSafety.recordPortableOutcome(");
    const home = dir;
    const run = path.join(dir, "new.exe");
    portable.beginUpdate({
      home,
      from: path.join(dir, "old.exe"),
      to: run,
      version: "2.0.0",
      fromVersion: "1.0.0",
      sha256: "a",
      backup: "bk",
    });
    expect(portable.settle({ home, running: run })).toMatchObject({
      settled: "done",
      fromVersion: "1.0.0",
      backup: "bk",
    });
  });
});

describe("rollback and copy leave the window responsive", () => {
  it("rollbackAsync restores what rollback restores", async () => {
    fs.mkdirSync(path.join(dir, "config"), { recursive: true });
    fs.writeFileSync(path.join(dir, "config", "settings.json"), '{"v":1}');
    const made = safety.backupState({ root: dir, version: "2.0.0" });
    fs.writeFileSync(path.join(dir, "config", "settings.json"), '{"v":2}');
    const out = await safety.rollbackAsync({ root: dir, backup: made.backup });
    expect(out.ok).toBe(true);
    expect(fs.readFileSync(path.join(dir, "config", "settings.json"), "utf8")).toBe('{"v":1}');
    expect(out.keptCurrent).toBeTruthy();
    expect((await safety.rollbackAsync({ root: dir, backup: path.join(dir, "nope") })).ok).toBe(
      false,
    );
    expect(read("electron/main.cjs")).toContain("await updateSafety.rollbackAsync(");
  });
  it("stageCopy copies through the async file API", async () => {
    const body = Buffer.alloc(2048, 3);
    const file = path.join(dir, "a.exe");
    fs.writeFileSync(file, body);
    const target = path.join(dir, "b.exe");
    const copyFile = vi.fn(async (a: string, b: string) => fs.copyFileSync(a, b));
    const sync = vi.spyOn(fs, "copyFileSync");
    const fsImpl = { ...fs, promises: { copyFile } };
    const out = await portable.stageCopy({
      file,
      target,
      sha256: sha(body),
      hash: async (f: string) => sha(fs.readFileSync(f)),
      fsImpl,
    });
    expect(out.ok).toBe(true);
    expect(copyFile).toHaveBeenCalledTimes(1);
    expect(sync).toHaveBeenCalledTimes(1); // the one inside the fake above, never the direct call
    sync.mockRestore();
  });
});

describe("the check state and the budgets are honest", () => {
  it("every check that worked clears the failure record", () => {
    const s = read("electron/github-sync.cjs");
    expect(s).toMatch(
      /function markCheckOk\(root\)[\s\S]*?lastCheckError: ""[\s\S]*?lastFailedAt: 0[\s\S]*?nextRetryAt: 0/,
    );
    expect(s).not.toContain("writeStoredConfig(root, { lastCheck: Date.now() })");
    expect(read("electron/main.cjs")).toMatch(
      /if \(result\?\.ok\) \{\s*githubRetryStep = 0;\s*clearTimeout\(githubRetryTimer\)/,
    );
  });
  it("calls that talk to GitHub or restore data are not cut at the quick budget", () => {
    for (const ch of [
      "github:test",
      "github:set-config",
      "github:installer-bundles",
      "github:connection",
      "github:rollback",
      "github:run-previous-installer",
    ]) {
      expect(read("electron/ipc-budget-table.cjs")).toContain(`"${ch}": "long-job"`);
    }
  });
});

describe("leftover half-downloads are swept", () => {
  it("removes old .part files of release files and source archives in both update folders", () => {
    const home = path.join(dir, "profile");
    const root = path.join(dir, "ws");
    const old = Date.now() - 3 * 86_400_000;
    const make = (folder: string, name: string, mtime: number) => {
      fs.mkdirSync(folder, { recursive: true });
      const f = path.join(folder, name);
      fs.writeFileSync(f, "x");
      fs.utimesSync(f, mtime / 1000, mtime / 1000);
      return f;
    };
    const stale = [
      make(path.join(home, "updates", "sources"), ".download-ab12.part", old),
      make(path.join(home, "updates", "release-files", "v1"), "a.zip.part", old),
      make(path.join(root, "updates"), ".download-cd34.part", old),
    ];
    const fresh = make(path.join(home, "updates", "release-files", "v1"), "b.zip.part", Date.now());
    sourceUpdate.pruneUpdates({ root, home, partsOnly: true });
    for (const f of stale) expect(fs.existsSync(f)).toBe(false);
    expect(fs.existsSync(fresh)).toBe(true);
  });
});
