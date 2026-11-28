/**
 * FRIDAY · safe update guard
 *
 * Proves the rules the release/update system depends on:
 *   • a checksum mismatch or a non-newer version can never be installed
 *   • the protected FRIDAY data is copied aside before an install
 *   • a launch on the expected version marks it stable
 *   • a launch on the wrong version reports failure and can be rolled back
 */
import { describe, expect, it, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { appliedMigrations, runMigrations } from "../../installer/migration";

const require = createRequire(import.meta.url);
const safety = require(path.resolve(process.cwd(), "electron/update-safety.cjs"));

let root = "";

const makeInstaller = (dir: string) => {
  const file = path.join(dir, "FRIDAY-Setup-2.0.0.exe");
  fs.writeFileSync(file, Buffer.alloc(2 * 1024 * 1024, 7));
  return { file, sha256: crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex") };
};

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-update-"));
  fs.mkdirSync(path.join(root, "config"), { recursive: true });
  fs.writeFileSync(path.join(root, "config", "settings.json"), '{"voice":"swara"}');
});

afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe("update verification", () => {
  it("rejects an artifact whose checksum does not match the release", () => {
    const { file } = makeInstaller(root);
    const result = safety.verifyArtifact({ file, expected: "deadbeef" });
    expect(result.ok).toBe(false);
    expect(String(result.error)).toMatch(/checksum/i);
  });

  it("accepts the published artifact and reports it verified", () => {
    const { file, sha256 } = makeInstaller(root);
    const result = safety.verifyArtifact({
      file,
      expected: sha256,
      version: "2.0.0",
      currentVersion: "1.9.0",
    });
    expect(result.ok).toBe(true);
    expect(result.verified).toBe(true);
  });

  it("checks the update manifest sha512 before the installer smoke calls a build healthy", () => {
    const smoke = fs.readFileSync(
      path.resolve(process.cwd(), "scripts/windows-installer-smoke.ps1"),
      "utf8",
    );
    expect(smoke).toContain("sha512:");
    expect(smoke).toContain("update manifest");
    expect(smoke).toContain("Verify-UpdateManifest");
  });

  it("never installs a version that is not newer than the running one", () => {
    const { file, sha256 } = makeInstaller(root);
    const result = safety.verifyArtifact({
      file,
      expected: sha256,
      version: "1.0.0",
      currentVersion: "1.2.0",
    });
    expect(result.ok).toBe(false);
  });
});

describe("a staged installer is the only thing the install step trusts", () => {
  const stage = (dir: string) => {
    const installers = path.join(dir, "updates", "installers");
    fs.mkdirSync(installers, { recursive: true });
    return makeInstaller(installers);
  };

  it("a download with no published checksum stays unverified even when its own digest is passed back", async () => {
    const { file, sha256 } = stage(root);
    // The renderer hands back the digest of the file it just downloaded; that is not a published hash.
    const result = await safety.verifyArtifactAsync({
      file,
      expected: sha256,
      version: "2.0.0",
      currentVersion: "1.9.0",
      published: false,
    });
    expect(result.ok).toBe(true);
    expect(result.verified).toBe(false);
  });

  it("a file changed after the download no longer matches the recorded digest", async () => {
    const { file, sha256 } = stage(root);
    fs.appendFileSync(file, "tamper");
    const result = await safety.verifyArtifactAsync({ file, expected: sha256, published: true });
    expect(result.ok).toBe(false);
  });

  it("resolves the recorded download, ignoring what the renderer sent", () => {
    const { file, sha256 } = stage(root);
    const record = {
      file,
      sha256,
      verified: true,
      version: "2.0.0",
      testBuild: false,
      at: Date.now(),
    };
    const staged = safety.resolveStagedInstaller({ root, record, payloadFile: file });
    expect(staged).toMatchObject({ ok: true, file, sha256, verified: true, version: "2.0.0" });
  });

  it("requires the renderer to name the file, and lets a record expire after 30 minutes", () => {
    const { file, sha256 } = stage(root);
    const record = { file, sha256, verified: true, version: "2.0.0", at: 1_000_000 };
    expect(
      safety.resolveStagedInstaller({ root, record, payloadFile: "", now: 1_000_001 }).ok,
    ).toBe(false);
    expect(
      safety.resolveStagedInstaller({ root, record, payloadFile: file, now: 1_000_001 }).ok,
    ).toBe(true);
    const late = safety.resolveStagedInstaller({
      root,
      record,
      payloadFile: file,
      now: 1_000_000 + 31 * 60_000,
    });
    expect(late.ok).toBe(false);
    expect(String(late.error)).toMatch(/again/i);
    // A record with no time is not trusted either.
    expect(
      safety.resolveStagedInstaller({
        root,
        record: { ...record, at: undefined },
        payloadFile: file,
      }).ok,
    ).toBe(false);
  });

  it("runs only an .exe: a staged .bat or an extensionless file is refused", () => {
    const installers = path.join(root, "updates", "installers");
    fs.mkdirSync(installers, { recursive: true });
    for (const name of ["x.bat", "x.cmd", "x", "x.exe.bat", "x.EXE.txt"]) {
      const file = path.join(installers, name);
      fs.writeFileSync(file, Buffer.alloc(2 * 1024 * 1024, 5));
      const record = { file, sha256: "ab", verified: true, version: "2.0.0", at: Date.now() };
      expect(safety.resolveStagedInstaller({ root, record, payloadFile: file }).ok, name).toBe(
        false,
      );
    }
    const upper = path.join(installers, "FRIDAY-SETUP.EXE");
    fs.writeFileSync(upper, Buffer.alloc(2 * 1024 * 1024, 5));
    const record = { file: upper, sha256: "ab", verified: true, version: "2.0.0", at: Date.now() };
    expect(safety.resolveStagedInstaller({ root, record, payloadFile: upper }).ok).toBe(true);
  });

  it("refuses a missing record, another file than the one downloaded, and a file outside updates/installers", () => {
    const { file, sha256 } = stage(root);
    const record = { file, sha256, verified: true, version: "2.0.0", at: Date.now() };
    expect(safety.resolveStagedInstaller({ root, record: null, payloadFile: file }).ok).toBe(false);
    const other = path.join(root, "updates", "installers", "other.exe");
    fs.writeFileSync(other, Buffer.alloc(2 * 1024 * 1024, 1));
    expect(safety.resolveStagedInstaller({ root, record, payloadFile: other }).ok).toBe(false);
    const outside = path.join(root, "Elsewhere.exe");
    fs.writeFileSync(outside, Buffer.alloc(2 * 1024 * 1024, 2));
    const escaped = { ...record, file: outside };
    expect(safety.resolveStagedInstaller({ root, record: escaped, payloadFile: outside }).ok).toBe(
      false,
    );
    const nested = path.join(root, "updates", "installers", "..", "x.exe");
    fs.writeFileSync(path.join(root, "updates", "x.exe"), Buffer.alloc(2 * 1024 * 1024, 3));
    expect(
      safety.resolveStagedInstaller({
        root,
        record: { ...record, file: nested },
        payloadFile: nested,
      }).ok,
    ).toBe(false);
  });

  it("refuses a record that carries no version or no digest", () => {
    const { file, sha256 } = stage(root);
    expect(
      safety.resolveStagedInstaller({
        root,
        record: { file, sha256, verified: true, at: Date.now() },
        payloadFile: file,
      }).ok,
    ).toBe(false);
    expect(
      safety.resolveStagedInstaller({
        root,
        record: { file, verified: true, version: "2.0.0", at: Date.now() },
        payloadFile: file,
      }).ok,
    ).toBe(false);
  });

  it("refuses an installed version check that has no release version (the renderer cannot skip it)", () => {
    const { file, sha256 } = stage(root);
    const result = safety.verifyArtifact({ file, expected: sha256, currentVersion: "1.9.0" });
    expect(result.ok).toBe(false);
    expect(String(result.error)).toMatch(/version/i);
  });

  it("refuses an equal version and a lower one", () => {
    const { file, sha256 } = stage(root);
    for (const version of ["1.9.0", "1.8.0"]) {
      const result = safety.verifyArtifact({
        file,
        expected: sha256,
        version,
        currentVersion: "1.9.0",
      });
      expect(result.ok, version).toBe(false);
    }
  });
});

describe("rollback only restores a backup FRIDAY made", () => {
  it("refuses a backup path outside <root>/backup/releases, one without backup.json, and a traversal", () => {
    const made = safety.backupState({ root, version: "2.0.0" });
    expect(made.ok).toBe(true);
    const foreign = fs.mkdtempSync(path.join(os.tmpdir(), "friday-foreign-"));
    fs.mkdirSync(path.join(foreign, "config"), { recursive: true });
    fs.writeFileSync(path.join(foreign, "config", "settings.json"), '{"voice":"evil"}');
    fs.writeFileSync(path.join(foreign, "backup.json"), "{}");
    const bare = path.join(root, "backup", "releases", "bare");
    fs.mkdirSync(path.join(bare, "config"), { recursive: true });
    const traversal = path.join(made.backup, "..", "..", "..", path.basename(foreign));
    for (const backup of [foreign, bare, traversal, path.join(root, "backup", "releases"), root]) {
      const result = safety.rollback({ root, backup });
      expect(result.ok, backup).toBe(false);
    }
    expect(fs.readFileSync(path.join(root, "config", "settings.json"), "utf8")).toContain("swara");
    expect(safety.rollback({ root, backup: made.backup }).ok).toBe(true);
    fs.rmSync(foreign, { recursive: true, force: true });
  });
});

describe("update launch and health", () => {
  it("passes /D=<root> as the very last installer argument, unquoted, so a lost registry pointer cannot move the data", () => {
    const launch = safety.installerLaunch({
      file: "C:\\Users\\Dev\\Setup.exe",
      appExe: "D:\\My FRIDAY\\App\\FRIDAY.exe",
      root: "D:\\My FRIDAY",
      platform: "win32",
    });
    const line = launch.args[3] as string;
    expect(line).toContain("/S --updated --force-run /D=D:\\My FRIDAY||");
    expect(line).toContain('|| start "" "D:\\My FRIDAY\\App\\FRIDAY.exe"');
    // Nothing follows /D= before the cmd operator: NSIS reads the rest of the line as the folder.
    expect(line.indexOf("/D=")).toBeGreaterThan(line.indexOf("--force-run"));
  });

  it("still starts the installer when no root is known, and never drops /D= text cmd could reinterpret", () => {
    const plain = safety.installerLaunch({ file: "C:\\a\\Setup.exe", platform: "win32" });
    expect(plain.args[3]).not.toContain("/D=");
    for (const root of ["D:\\100%", "D:\\a^b", "relative\\dir", "D:\\a\\", "\\\\srv\\share\\F"]) {
      const launch = safety.installerLaunch({ file: "C:\\a\\Setup.exe", root, platform: "win32" });
      expect(String(launch?.args[3] ?? ""), root).not.toContain("/D=" + root);
    }
  });

  it("an unsafe root loses only /D=: Setup still runs under cmd and the installed app still reopens", () => {
    const root = "D:\\A&B";
    const launch = safety.installerLaunch({
      file: `${root}\\updates\\installers\\FRIDAY-Setup.exe`,
      appExe: `${root}\\App\\FRIDAY.exe`,
      root,
      platform: "win32",
    });
    expect(launch).not.toBeNull();
    const line = launch.args[3] as string;
    expect(line).not.toContain("/D=");
    expect(line).toContain(
      'start "" /wait "D:\\A&B\\updates\\installers\\FRIDAY-Setup.exe" /S --updated --force-run',
    );
    expect(line).toContain('|| start "" "D:\\A&B\\App\\FRIDAY.exe"');
    // A quote or a percent sign still cannot be written safely: no cmd line at all (the caller refuses or starts it directly).
    expect(safety.installerLaunch({ file: 'C:\\a"b.exe', platform: "win32" })).toBeNull();
    expect(safety.installerLaunch({ file: "C:\\100%.exe", platform: "win32" })).toBeNull();
  });

  it("records the installer of the update that came up, so the next update has a rollback target", () => {
    const installer = path.join(root, "updates", "installers", "FRIDAY-Setup-2.0.0.exe");
    safety.beginInstall({
      root,
      version: "2.0.0",
      currentVersion: "1.9.0",
      installer,
      backup: "b",
    });
    const health = safety.healthCheck({ root, version: "2.0.0", installer: undefined });
    expect(health.state).toBe("updated");
    expect(safety.stable(root)?.installer).toBe(installer);
    // A plain start of the same version keeps that record instead of erasing it.
    expect(safety.healthCheck({ root, version: "2.0.0" }).state).toBe("stable");
    expect(safety.stable(root)?.installer).toBe(installer);
    safety.beginInstall({
      root,
      version: "2.1.0",
      currentVersion: "2.0.0",
      installer: "n.exe",
      backup: "b",
    });
    expect(safety.pendingUpdate(root)?.previousInstaller).toBe(installer);
  });

  it("reports a Setup that never ran as such: no failed record, no rollback offer, the record is cleared", () => {
    const backup = safety.backupState({ root, version: "2.0.0" });
    safety.markStable({ root, version: "1.9.0", installer: "old-1.9.exe" });
    safety.beginInstall({
      root,
      version: "2.0.0",
      currentVersion: "1.9.0",
      installer: "new-2.0.exe",
      backup: backup.backup,
    });
    // main passes the pending installer on every launch; only an update that came up may record it.
    const health = safety.healthCheck({ root, version: "1.9.0", installer: "new-2.0.exe" });
    expect(health.state).toBe("setup-not-run");
    expect(safety.stable(root)).toMatchObject({ version: "1.9.0", installer: "old-1.9.exe" });
    expect(health.ok).toBe(true);
    expect(health.backup ?? null).toBeNull();
    expect(String(health.message)).toMatch(/setup did not run/i);
    expect(safety.pendingUpdate(root)).toBeNull();
    expect(safety.stable(root)?.version).toBe("1.9.0");
  });

  it("clears a failed record that an older build left behind when the running version is where it came from", () => {
    fs.mkdirSync(path.join(root, "updates"), { recursive: true });
    fs.writeFileSync(
      path.join(root, "updates", "pending-update.json"),
      JSON.stringify({
        state: "failed",
        version: "2.0.0",
        from: "1.9.0",
        backup: "b",
        attempts: 1,
      }),
    );
    safety.markStable({ root, version: "1.9.0", installer: "old-1.9.exe" });
    const health = safety.healthCheck({ root, version: "1.9.0", installer: "new-2.0.exe" });
    expect(health.ok).toBe(true);
    expect(health.state).not.toBe("failed");
    expect(safety.pendingUpdate(root)).toBeNull();
    expect(safety.stable(root)?.installer).toBe("old-1.9.exe");
  });

  it("a failed record is reported once: the next start clears it", () => {
    safety.beginInstall({ root, version: "2.0.0", currentVersion: "1.9.0", backup: "b" });
    expect(safety.healthCheck({ root, version: "1.8.0" }).state).toBe("failed");
    expect(safety.healthCheck({ root, version: "1.8.0" }).state).toBe("stable");
    expect(safety.pendingUpdate(root)).toBeNull();
  });

  it("a failed record becomes an update once the target version is what runs", () => {
    safety.beginInstall({
      root,
      version: "2.0.0",
      currentVersion: "1.9.0",
      installer: "i.exe",
      backup: "b",
    });
    expect(safety.healthCheck({ root, version: "1.8.0" }).state).toBe("failed");
    expect(safety.healthCheck({ root, version: "2.0.0" }).state).toBe("updated");
    expect(safety.pendingUpdate(root)).toBeNull();
  });
});

describe("backup, health check and rollback", () => {
  it("copies protected data aside before an install", () => {
    const backup = safety.backupState({ root, version: "2.0.0" });
    expect(backup.ok).toBe(true);
    expect(backup.copied).toContain("config");
    expect(fs.existsSync(path.join(backup.backup, "config", "settings.json"))).toBe(true);
  });

  it("marks the new version stable when it starts up", () => {
    const backup = safety.backupState({ root, version: "2.0.0" });
    safety.beginInstall({ root, version: "2.0.0", currentVersion: "1.9.0", backup: backup.backup });
    const health = safety.healthCheck({ root, version: "2.0.0" });
    expect(health.ok).toBe(true);
    expect(health.state).toBe("updated");
    expect(safety.stable(root)?.version).toBe("2.0.0");
  });

  it("can cancel a pending installer handoff without touching the backup", () => {
    const backup = safety.backupState({ root, version: "2.0.0" });
    safety.beginInstall({ root, version: "2.0.0", currentVersion: "1.9.0", backup: backup.backup });
    expect(safety.pendingUpdate(root)?.state).toBe("installing");
    expect(safety.cancelInstall({ root }).ok).toBe(true);
    expect(safety.pendingUpdate(root)).toBeNull();
    expect(fs.existsSync(path.join(backup.backup, "config", "settings.json"))).toBe(true);
  });

  it("reports failure and restores the backup when the update did not come up", () => {
    const backup = safety.backupState({ root, version: "2.0.0" });
    safety.beginInstall({ root, version: "2.0.0", currentVersion: "1.9.0", backup: backup.backup });
    // The installer ran but a build that is neither the old nor the new one is what launched.
    const health = safety.healthCheck({ root, version: "1.8.0" });
    expect(health.ok).toBe(false);
    expect(health.state).toBe("failed");

    fs.rmSync(path.join(root, "config", "settings.json"), { force: true });
    const rolled = safety.rollback({ root, backup: health.backup });
    expect(rolled.ok).toBe(true);
    expect(fs.readFileSync(path.join(root, "config", "settings.json"), "utf8")).toContain("swara");
  });

  it("restores the sqlite folder from the backup (kernel must be stopped by the caller first)", () => {
    fs.mkdirSync(path.join(root, "database"), { recursive: true });
    fs.writeFileSync(path.join(root, "database", "friday.sqlite3"), "v1-bytes");
    const backup = safety.backupState({ root, version: "2.0.0" });
    safety.beginInstall({ root, version: "2.0.0", currentVersion: "1.9.0", backup: backup.backup });
    fs.writeFileSync(path.join(root, "database", "friday.sqlite3"), "v2-bytes");
    const rolled = safety.rollback({ root, backup: backup.backup });
    expect(rolled.ok).toBe(true);
    expect(rolled.restored).toContain("database");
    expect(fs.readFileSync(path.join(root, "database", "friday.sqlite3"), "utf8")).toBe("v1-bytes");
  });

  it("leaves no staging folder behind after a rollback", () => {
    const backup = safety.backupState({ root, version: "2.0.0" });
    safety.beginInstall({ root, version: "2.0.0", currentVersion: "1.9.0", backup: backup.backup });
    expect(safety.rollback({ root, backup: backup.backup }).ok).toBe(true);
    expect(fs.readdirSync(root).filter((name) => name.endsWith(".restoring"))).toEqual([]);
  });

  it("keeps the current folder whole when the restore copy fails halfway", () => {
    const backup = safety.backupState({ root, version: "2.0.0" });
    safety.beginInstall({ root, version: "2.0.0", currentVersion: "1.9.0", backup: backup.backup });
    fs.writeFileSync(path.join(root, "config", "settings.json"), '{"voice":"newer"}');
    const spy = vi.spyOn(fs, "cpSync").mockImplementation(() => {
      throw new Error("ENOSPC: no space left on device");
    });
    try {
      const rolled = safety.rollback({ root, backup: backup.backup });
      expect(rolled.ok).toBe(false);
      expect(String(rolled.error)).toMatch(/Rollback failed.*ENOSPC/);
    } finally {
      spy.mockRestore();
    }
    // The folder that was running is untouched, and nothing half-restored is left beside it.
    expect(fs.readFileSync(path.join(root, "config", "settings.json"), "utf8")).toContain("newer");
    expect(fs.readdirSync(root).filter((name) => name.endsWith(".restoring"))).toEqual([]);
    // The pending record stays, so the owner can try the rollback again.
    expect(safety.pendingUpdate(root)?.state).toBe("installing");
  });

  it("never copies models into the per-update backup and never lists them as deletable", () => {
    expect(safety.PROTECTED).not.toContain("models");
    expect(safety.MUST_PRESERVE).toContain("models");
    expect(safety.MUST_PRESERVE).toContain("voices");
    expect(safety.MUST_PRESERVE).toEqual(expect.arrayContaining(safety.PROTECTED));
  });
});

describe("installer pruning keeps the rollback target", () => {
  const dir = () => path.join(root, "updates", "installers");
  const seed = (names: string[]) => {
    fs.mkdirSync(dir(), { recursive: true });
    // names[0] is the newest; every file gets its own, strictly older timestamp.
    names.forEach((name, index) => {
      const file = path.join(dir(), name);
      fs.writeFileSync(file, "x");
      const when = new Date(Date.UTC(2026, 0, 30 - index));
      fs.utimesSync(file, when, when);
    });
  };
  const left = () => fs.readdirSync(dir()).sort();

  it("keeps the installer named by stable.json even when it is older than the newest two", () => {
    seed([
      "FRIDAY-Setup-1.2.5.9.exe",
      "FRIDAY-Setup-1.2.5.8.exe",
      "FRIDAY-Setup-1.2.5.7.exe",
      "FRIDAY-Setup-1.2.5.6.exe",
    ]);
    safety.markStable({
      root,
      version: "1.2.5.6",
      installer: path.join(dir(), "FRIDAY-Setup-1.2.5.6.exe"),
    });
    const out = safety.pruneInstallers({ root, keep: 2 });
    expect(out.removed).toEqual(["FRIDAY-Setup-1.2.5.7.exe"]);
    expect(left()).toEqual([
      "FRIDAY-Setup-1.2.5.6.exe",
      "FRIDAY-Setup-1.2.5.8.exe",
      "FRIDAY-Setup-1.2.5.9.exe",
    ]);
  });

  it("finds the stable installer when stable.json holds a Windows path or a bare name", () => {
    seed(["a-3.exe", "a-2.exe", "a-1.exe", "a-0.exe"]);
    safety.markStable({
      root,
      version: "0",
      installer: "D:\\FRIDAY\\updates\\installers\\a-0.exe",
    });
    safety.pruneInstallers({ root, keep: 2 });
    expect(left()).toContain("a-0.exe");
    safety.markStable({ root, version: "1", installer: "a-1.exe" });
    seed(["a-3.exe", "a-2.exe", "a-1.exe", "a-0.exe"]);
    safety.pruneInstallers({ root, keep: 2 });
    expect(left()).toEqual(["a-1.exe", "a-2.exe", "a-3.exe"]);
  });

  it("keeps the previous installer a pending update will roll back to, and its blockmap", () => {
    seed(["n-3.exe", "n-2.exe", "n-1.exe", "n-0.exe"]);
    fs.writeFileSync(path.join(dir(), "n-0.exe.blockmap"), "map");
    safety.markStable({ root, version: "n-0", installer: "n-0.exe" });
    safety.beginInstall({ root, version: "n-3", currentVersion: "n-0", installer: "n-3.exe" });
    // Only the pending record names the rollback target now.
    fs.rmSync(path.join(root, "updates", "stable.json"));
    safety.pruneInstallers({ root, keep: 2 });
    expect(left()).toEqual(["n-0.exe", "n-0.exe.blockmap", "n-2.exe", "n-3.exe"]);
  });

  it("still keeps the newest two and removes the rest when there is no stable record", () => {
    seed(["z-3.exe", "z-2.exe", "z-1.exe", "z-0.exe"]);
    const out = safety.pruneInstallers({ root, keep: 2 });
    expect(out.removed.sort()).toEqual(["z-0.exe", "z-1.exe"]);
    expect(left()).toEqual(["z-2.exe", "z-3.exe"]);
  });

  it("never lets a stable record point outside the installers folder", () => {
    seed(["q-2.exe", "q-1.exe", "q-0.exe"]);
    const outside = path.join(root, "keep-me.exe");
    fs.writeFileSync(outside, "x");
    safety.markStable({ root, version: "0", installer: "../../keep-me.exe" });
    safety.pruneInstallers({ root, keep: 2 });
    expect(left()).toEqual(["q-1.exe", "q-2.exe"]);
    expect(fs.existsSync(outside)).toBe(true);
  });
});

describe("migration ledger records the app version", () => {
  it("stamps each newly applied migration with the version that applied it", () => {
    const applied = runMigrations(root, "1.2.5.8");
    expect(applied.length).toBeGreaterThan(0);
    for (const record of applied) expect(record.appVersion).toBe("1.2.5.8");
    expect(appliedMigrations(root)).toEqual(applied);
  });

  it("is idempotent: a later run never re-applies or re-stamps a recorded migration", () => {
    const first = runMigrations(root, "1.2.5.8");
    const second = runMigrations(root, "1.2.5.9");
    expect(second).toEqual(first);
  });

  it("keeps an old ledger row without appVersion as it is and still reads it", () => {
    fs.mkdirSync(path.join(root, "database"), { recursive: true });
    const old = [{ id: "0001-config-capabilities", appliedAt: 5 }];
    fs.writeFileSync(path.join(root, "database", "migrations.json"), JSON.stringify(old));
    expect(runMigrations(root, "1.2.5.8")).toEqual(old);
  });

  it("omits the field when no version is given", () => {
    const applied = runMigrations(root);
    for (const record of applied) expect(record).not.toHaveProperty("appVersion");
  });
});
