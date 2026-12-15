/**
 * Update and data-move gaps found in the installer/update audit: a version that never reaches its health check, a
 * version that is up but not working, a channel switch that Setup refused, work an update would cut short, the
 * folder move copying every owner-data folder, and the setup-pending mark.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { updatesSource } from "./helpers/updates-source";

const require = createRequire(import.meta.url);
const safety = require("../../electron/update-safety.cjs");
const contract = require("../../electron/friday-contract.cjs");
const friday = require("../../electron/friday-paths.cjs");

let root = "";
const main = fs.readFileSync(path.join(__dirname, "../../electron/main.cjs"), "utf8");

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-lifecycle-"));
  fs.mkdirSync(path.join(root, "database"), { recursive: true });
  fs.writeFileSync(path.join(root, "database", "db"), "old");
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

const begin = (extra: Record<string, unknown> = {}) => {
  const backup = safety.backupState({ root, version: "2.0.0" });
  safety.beginInstall({
    root,
    version: "2.0.0",
    currentVersion: "1.9.0",
    backup: backup.backup,
    ...extra,
  });
  return backup;
};

describe("a new version that never reaches its health check", () => {
  it("is flagged on the second launch, with the backup and the previous installer to offer", () => {
    const backup = begin();
    const first = safety.noteBoot({ root, version: "2.0.0" });
    expect(first).toMatchObject({ attempts: 1, stuck: false });
    const second = safety.noteBoot({ root, version: "2.0.0" });
    expect(second).toMatchObject({ attempts: 2, stuck: true, backup: backup.backup });
  });

  it("does not count a launch of the old version or a launch with no pending update", () => {
    expect(safety.noteBoot({ root, version: "2.0.0" }).stuck).toBe(false);
    begin();
    expect(safety.noteBoot({ root, version: "1.9.0" }).attempts).toBe(0);
  });

  it("starts the early recovery from the boot path: behind the window, before any folder work or the kernel", () => {
    expect(main).toMatch(/await offerBootRecovery\(root\)/);
    expect(main).toMatch(/noteBoot\(\{ root: home/);
    const recovery = main.indexOf("await offerBootRecovery(root);");
    expect(recovery).toBeGreaterThan(
      main.indexOf("createWindow();", main.indexOf("const root = await resolveWorkspaceRoot();")),
    );
    expect(recovery).toBeLessThan(main.indexOf("await prepareRootAfterWindow(root);", recovery));
    expect(recovery).toBeLessThan(main.indexOf("await startKernel(root);", recovery));
  });
});

describe("a version that is up but not working is not 'healthy'", () => {
  it("waits while the AI service is not ready, then fails with the reason and offers the rollback", () => {
    begin();
    const wait = safety.healthCheck({
      root,
      version: "2.0.0",
      proof: { kernelReady: false, migrationError: null },
    });
    expect(wait.state).toBe("waiting");
    expect(safety.pendingUpdate(root)?.state).toBe("installing");
    const failed = safety.healthCheck({
      root,
      version: "2.0.0",
      proof: { kernelReady: false, migrationError: null },
      final: true,
    });
    expect(failed.state).toBe("failed");
    expect(failed.message).toContain("AI service did not start");
    // the next launch of the same version offers it again until the page showed it
    expect(safety.healthCheck({ root, version: "2.0.0" }).state).toBe("failed");
  });

  it("fails on a data migration error", () => {
    begin();
    const result = safety.healthCheck({
      root,
      version: "2.0.0",
      proof: { kernelReady: true, migrationError: "boom" },
      final: true,
    });
    expect(result.state).toBe("failed");
    expect(result.message).toContain("data migration failed");
  });

  it("is healthy, and the record cleared, once the service is ready and migrations are clean", () => {
    begin();
    const ok = safety.healthCheck({
      root,
      version: "2.0.0",
      proof: { kernelReady: true, migrationError: null },
    });
    expect(ok.state).toBe("updated");
    expect(safety.pendingUpdate(root)).toBeNull();
  });
});

describe("a Stable/Test switch is applied only when the new version came up", () => {
  it("returns the recorded channel on 'updated' and drops it when Setup never ran", () => {
    begin({ channel: "test" });
    expect(safety.healthCheck({ root, version: "2.0.0" })).toMatchObject({
      state: "updated",
      targetChannel: "test",
    });
    begin({ channel: "test" });
    const refused = safety.healthCheck({ root, version: "1.9.0" });
    expect(refused.state).toBe("setup-not-run");
    expect(refused.targetChannel).toBeUndefined();
  });

  it("does not write the channel right after Setup is spawned any more", () => {
    expect(main).not.toMatch(/Move channels only after Windows accepted/);
    expect(main).toMatch(/channel: crossing \? targetChannel : null/);
    expect(main).toMatch(/health\.state === "updated" && health\.targetChannel/);
  });
});

describe("work an update would cut short", () => {
  it("names the running work and asks once; without a window the answer is no", async () => {
    const work = safety.runningWork({ finetune: true, downloads: 2, installJobs: 1 });
    expect(work).toEqual(["a fine-tune", "2 model downloads", "an Install Manager job"]);
    expect(await safety.confirmWorkLoss({ work: [], ask: undefined })).toBe(true);
    expect(await safety.confirmWorkLoss({ work, ask: undefined })).toBe(false);
    expect(await safety.confirmWorkLoss({ work, ask: async () => 1 })).toBe(false);
    expect(await safety.confirmWorkLoss({ work, ask: async () => 0 })).toBe(true);
  });

  it("is asked before the kernel stops, on the installed and the portable update", () => {
    const asks = main.match(/const busy = await confirmUpdateWorkLoss\(\);/g) || [];
    expect(asks.length).toBe(2);
  });
});

describe("Change FRIDAY folder > Copy my data copies every owner-data folder", () => {
  it("lists each data, backed-up and shared folder of OWNERSHIP unless it is explicitly skipped", () => {
    const folders = contract.migrationFolders();
    for (const name of [
      "security",
      "brain-data",
      "library",
      "knowledge",
      "state",
      "tasks",
      "projects",
      "workspace",
      "preferences",
      "skills",
      "agents",
      "plugins",
      "modules",
      "workflows",
      "tools",
    ])
      expect(folders).toContain(name);
    const owned = new Set([
      ...contract.OWNERSHIP.data,
      ...contract.OWNERSHIP.backedUp,
      ...contract.OWNERSHIP.shared,
    ]);
    for (const name of owned) {
      if (contract.MIGRATION_SKIPPED.includes(name)) continue;
      expect(folders, `${name} is owner data and must be migrated or listed as skipped`).toContain(
        name,
      );
    }
    for (const name of ["updates", "backup", "temporary", "installer"])
      expect(folders).not.toContain(name);
  });

  it("uses that list in the move and stops the AI service before copying", () => {
    expect(main).toMatch(
      /MIGRATED_FOLDERS = require\("\.\/friday-contract\.cjs"\)\.migrationFolders\(\)/,
    );
    expect(main).toMatch(/const stopped = await stopKernel\(\);\s*const report = stopped/);
  });

  it("reports every source file as arrived and none missing after a whole copy", async () => {
    const from = path.join(root, "from");
    const to = path.join(root, "to");
    fs.mkdirSync(path.join(from, "a"), { recursive: true });
    fs.writeFileSync(path.join(from, "a", "one.txt"), "1");
    fs.writeFileSync(path.join(from, "two.txt"), "2");
    const done = await friday.copyVerified(from, to);
    expect(done).toMatchObject({ ok: true, sourceCount: 2, targetCount: 2, missing: 0 });
    expect(fs.readFileSync(path.join(to, "a", "one.txt"), "utf8")).toBe("1");
  });
});

describe("Setup's PythonSetupPending mark", () => {
  it("is read from reg output, cleared once the runtime works, and never throws", async () => {
    expect(
      friday.parseSetupPending("\r\n    PythonSetupPending    REG_SZ    runtime-repair-1\r\n"),
    ).toBe("runtime-repair-1");
    const calls: string[][] = [];
    const execFile = (
      _f: string,
      args: string[],
      _o: unknown,
      cb: (e: Error | null, out?: string) => void,
    ) => {
      calls.push(args);
      cb(null, "    PythonSetupPending    REG_SZ    runtime-helper-missing\r\n");
    };
    expect(await friday.readSetupPending({ execFile })).toBe("runtime-helper-missing");
    expect(await friday.clearSetupPending({ execFile })).toBe(true);
    expect(calls[0]).toEqual(["query", "HKCU\\Software\\FRIDAY", "/v", "PythonSetupPending"]);
    expect(calls[1]).toContain("delete");
    const boom = () => {
      throw new Error("no reg");
    };
    expect(await friday.readSetupPending({ execFile: boom })).toBe("");
    expect(main).toMatch(/kernelHealthyAt = Date\.now\(\);[\s\S]*?void settleSetupPending\(\);/);
  });
});

describe("a recorded FRIDAY folder that is not reachable", () => {
  it("is handed to the folder page as staleWorkspace, with a Retry that reopens that same folder", () => {
    expect(main).toMatch(/staleWorkspace: getWorkspaceRoot\(\) \? null : staleWorkspaceRoot/);
    const page = fs.readFileSync(
      path.join(__dirname, "../../src/components/friday/WorkspaceSetup.tsx"),
      "utf8",
    );
    expect(page).toContain("is not available (drive not connected?)");
    expect(page).toMatch(/onClick=\{\(\) => open\(stale\)\}/);
  });
});

describe("a release whose checksum list could not be read", () => {
  it("is a retry, not an unverified release", () => {
    expect(main).toMatch(/release\?\.manifestStatus === "unreadable"/);
    expect(main).toMatch(/manifestUnreadable: true/);
  });
});

describe("what a backup covers", () => {
  it("says what was copied, what was absent and what is kept in place without being copied", () => {
    fs.mkdirSync(path.join(root, "memory"), { recursive: true });
    fs.writeFileSync(path.join(root, "memory", "m"), "x");
    fs.mkdirSync(path.join(root, "models"), { recursive: true });
    fs.writeFileSync(path.join(root, "models", "w.gguf"), "w");
    fs.mkdirSync(path.join(root, "voices"), { recursive: true });
    const out = safety.backupState({ root, version: "2.0.0" });
    expect(out.ok).toBe(true);
    expect(out.copied).toEqual(expect.arrayContaining(["database", "memory"]));
    expect(out.copied).not.toContain("models");
    expect(out.absent).toEqual(expect.arrayContaining(["conversations", "security"]));
    expect(out.absent).not.toContain("memory");
    expect(out.keptInPlace).toEqual(expect.arrayContaining(["models", "voices"]));
    expect(out.keptInPlace).not.toContain("memory");
    expect(out.complete).toBe(true);
    const written = JSON.parse(fs.readFileSync(path.join(out.backup, "backup.json"), "utf8"));
    expect(written).toMatchObject({
      copied: out.copied,
      absent: out.absent,
      keptInPlace: out.keptInPlace,
    });
  });

  it("is the same for the async backup, and a failed copy is an error with nothing left behind", async () => {
    const out = await safety.backupStateAsync({ root, version: "2.0.0" });
    expect(out).toMatchObject({ ok: true, complete: true });
    expect(out.copied).toEqual(["database"]);
    const tooBig = safety.backupState({ root, version: "2.0.0", freeSpace: () => 1024 });
    expect(tooBig.ok).toBe(false);
    expect(tooBig.copied).toBeUndefined();
  });
});

describe("running the previous installer after a rollback", () => {
  const sha = (text: string) =>
    require("node:crypto").createHash("sha256").update(text).digest("hex");
  const keep = (name: string, body: string, recordSha: string | null) => {
    const dir = path.join(root, "updates", "installers");
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, name);
    fs.writeFileSync(file, body);
    fs.writeFileSync(
      path.join(root, "updates", "stable.json"),
      JSON.stringify({
        product: "production",
        version: "1.9.0",
        installer: file,
        sha256: recordSha,
      }),
    );
    return file;
  };

  it("is offered only for the file whose checksum matches the one recorded when that version was installed", async () => {
    const file = keep("Setup-1.9.0.exe", "older", sha("older"));
    const ok = await safety.previousInstaller({ root, hash: async () => sha("older") });
    expect(ok).toMatchObject({ ok: true, version: "1.9.0" });
    expect(fs.realpathSync(file)).toBe(ok.file);
    const changed = await safety.previousInstaller({ root, hash: async () => sha("tampered") });
    expect(changed.ok).toBe(false);
    expect(changed.error).toContain(file);
    expect(changed.error).toContain("checksum no longer matches");
  });

  it("names the path and does not run a file with no recorded checksum, a missing file or a file elsewhere", async () => {
    const file = keep("Setup-1.9.0.exe", "older", null);
    expect((await safety.previousInstaller({ root })).error).toMatch(/No checksum was recorded/);
    fs.rmSync(file);
    const gone = await safety.previousInstaller({ root });
    expect(gone.error).toContain(file);
    expect(gone.error).toContain("no longer there");
    const outside = path.join(root, "elsewhere.exe");
    fs.writeFileSync(outside, "older");
    fs.writeFileSync(
      path.join(root, "updates", "stable.json"),
      JSON.stringify({
        product: "production",
        version: "1.9.0",
        installer: outside,
        sha256: sha("older"),
      }),
    );
    expect((await safety.previousInstaller({ root })).error).toMatch(
      /not in FRIDAY's updates folder/,
    );
    fs.rmSync(path.join(root, "updates", "stable.json"));
    expect((await safety.previousInstaller({ root })).ok).toBe(false);
  });

  it("keeps the checksum with the installer when an update comes up, and the toast and handler start it with its wizard", () => {
    const stableFile = path.join(root, "updates", "stable.json");
    safety.markStable({
      root,
      version: "1.9.0",
      installer: "C:\\u\\Setup.exe",
      sha256: "a".repeat(64),
    });
    safety.markStable({ root, version: "1.9.0" });
    expect(JSON.parse(fs.readFileSync(stableFile, "utf8"))).toMatchObject({
      installer: "C:\\u\\Setup.exe",
      sha256: "a".repeat(64),
    });
    safety.markStable({ root, version: "2.0.0", installer: "C:\\u\\Setup2.exe" });
    expect(JSON.parse(fs.readFileSync(stableFile, "utf8")).sha256).toBeNull();
    expect(main).toMatch(/ipcMain\.handle\("github:run-previous-installer"/);
    expect(main).toMatch(/spawn\(found\.file, \[\], \{/);
    const ui = updatesSource();
    expect(ui).toContain("Run the previous installer");
  });
});
