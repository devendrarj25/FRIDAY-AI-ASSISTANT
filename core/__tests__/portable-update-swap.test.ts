/**
 * Portable EXE update: free-space check, copy through .part, pending record, settle at the next start, rollback.
 * Plus the engine handlers of the final update round (static contract on main.cjs) and the silent self-install gate.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const base = path.resolve(import.meta.dirname, "../..");
const pu = require_(path.join(base, "electron/portable-update.cjs"));
const selfMaintenance = require_(path.join(base, "electron/self-maintenance.cjs"));
const updateSafety = require_(path.join(base, "electron/update-safety.cjs"));

let dir = "";
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-pu-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const sha = (b: Buffer) => crypto.createHash("sha256").update(b).digest("hex");
const hash = async (file: string) => sha(fs.readFileSync(file));

describe("portable update copy", () => {
  const exe = Buffer.alloc(4096, 9);
  const mk = () => {
    const file = path.join(dir, "dl", "FRIDAY-Portable-2.0.0.0.exe");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, exe);
    return file;
  };

  it("copies through .part, checks the copy and only then gives it the real name", async () => {
    const file = mk();
    const target = path.join(dir, "app", "FRIDAY-Portable-2.0.0.0.exe");
    fs.mkdirSync(path.dirname(target));
    const out = await pu.stageCopy({ file, target, sha256: sha(exe), hash });
    expect(out).toEqual({ ok: true, target });
    expect(sha(fs.readFileSync(target))).toBe(sha(exe));
    expect(fs.existsSync(`${target}.part`)).toBe(false);
  });

  it("stops before copying when the folder cannot hold the file", async () => {
    const file = mk();
    const target = path.join(dir, "app", "n.exe");
    fs.mkdirSync(path.dirname(target));
    const out = await pu.stageCopy({
      file,
      target,
      sha256: sha(exe),
      hash,
      freeSpace: async () => 1000,
    });
    expect(out.ok).toBe(false);
    expect(out.error).toMatch(/free disk space/);
    expect(fs.existsSync(`${target}.part`)).toBe(false);
  });

  it("never leaves a runnable half copy: a bad copy is removed", async () => {
    const file = mk();
    const target = path.join(dir, "app", "n.exe");
    fs.mkdirSync(path.dirname(target));
    const out = await pu.stageCopy({ file, target, sha256: "0".repeat(64), hash });
    expect(out.ok).toBe(false);
    expect(fs.existsSync(target)).toBe(false);
    expect(fs.existsSync(`${target}.part`)).toBe(false);
  });
});

describe("portable update record", () => {
  const home = () => path.join(dir, "home");
  const old = () => path.join(dir, "FRIDAY-Portable-1.0.0.0.exe");
  const next = () => path.join(dir, "FRIDAY-Portable-2.0.0.0.exe");
  beforeEach(() => {
    fs.mkdirSync(home(), { recursive: true });
    fs.writeFileSync(old(), "old");
    fs.writeFileSync(next(), "new");
  });

  it("settles as done when the new file runs, and keeps the old one as the way back", () => {
    pu.beginUpdate({
      home: home(),
      from: old(),
      to: next(),
      version: "2.0.0.0",
      fromVersion: "1.0.0.0",
      sha256: "x",
    });
    const settled = pu.settle({ home: home(), running: next() });
    expect(settled).toMatchObject({ settled: "done", rollbackTo: old(), version: "2.0.0.0" });
    expect(pu.readRecord(home()).state).toBe("done");
    expect(pu.previous({ home: home(), running: next() })).toEqual({
      file: old(),
      version: "1.0.0.0",
    });
    // Running the old file is not "going back to itself".
    expect(pu.previous({ home: home(), running: old() })).toBeNull();
  });

  it("closes the record as not-started when the old file is running again, and drops a leftover part", () => {
    fs.writeFileSync(`${next()}.part`, "half");
    pu.beginUpdate({ home: home(), from: old(), to: next(), version: "2.0.0.0", sha256: "x" });
    expect(pu.settle({ home: home(), running: old() }).settled).toBe("not-started");
    expect(fs.existsSync(`${next()}.part`)).toBe(false);
    expect(pu.readRecord(home()).state).toBe("not-started");
    expect(pu.settle({ home: home(), running: old() }).settled).toBe("none");
  });

  it("has nothing to go back to once the old file is gone", () => {
    pu.beginUpdate({ home: home(), from: old(), to: next(), version: "2", sha256: "x" });
    pu.settle({ home: home(), running: next() });
    fs.rmSync(old());
    expect(pu.previous({ home: home(), running: next() })).toBeNull();
  });

  it("marks a start that failed", () => {
    pu.beginUpdate({ home: home(), from: old(), to: next(), version: "2", sha256: "x" });
    pu.failUpdate({ home: home(), reason: "no start" });
    expect(pu.readRecord(home())).toMatchObject({ state: "failed", reason: "no start" });
  });
});

describe("silent self-maintenance install", () => {
  const root = () => path.join(dir, "ws");
  const installer = () => path.join(root(), "dist", "FRIDAY-Setup-9.exe");
  beforeEach(() => {
    fs.mkdirSync(path.dirname(installer()), { recursive: true });
    fs.writeFileSync(installer(), Buffer.alloc(2 * 1024 * 1024, 1));
  });

  it("starts the verified installer through the launcher that reopens FRIDAY when Setup refuses", async () => {
    const started: any[] = [];
    const out = await selfMaintenance
      .installSilently(installer(), {
        platform: "win32",
        root: "C:\\Friday",
        spawn: (command: string, args: string[]) => (
          started.push({ command, args }),
          { on() {}, unref() {} }
        ),
        updateSafety: {
          ...updateSafety,
          installerLaunch: (o: any) =>
            updateSafety.installerLaunch({ ...o, platform: "win32", writeScript: () => {} }),
        },
      })
      .catch((e: Error) => ({ ok: false, error: e.message }));
    // The installer sits outside C:\Friday here, so it is refused; inside the root it starts.
    expect(out.ok).toBe(false);
    const inside = await selfMaintenance.installSilently(installer(), {
      platform: "win32",
      root: root(),
      spawn: (command: string, args: string[]) => (
        started.push({ command, args }),
        { on() {}, unref() {} }
      ),
      updateSafety: {
        ...updateSafety,
        installerLaunch: () => ({ command: "cmd.exe", args: ["/c", "x"], options: {} }),
      },
    });
    expect(inside).toMatchObject({ ok: true, installer: installer() });
    expect(started.at(-1).command).toBe("cmd.exe");
  });

  it.skipIf(process.platform !== "win32")(
    "refuses an installer on another drive than the FRIDAY folder",
    async () => {
      const drive = path.parse(installer()).root[0]!.toUpperCase();
      const other = drive === "Z" ? "Y" : "Z";
      const out = await selfMaintenance.installSilently(installer(), {
        platform: "win32",
        root: `${other}:\\Friday`,
        spawn: () => ({ on() {}, unref() {} }),
      });
      expect(out.ok).toBe(false);
      expect(String(out.error)).toMatch(/outside the FRIDAY folder/);
    },
  );

  it("does not run a missing, tiny, moved or non-Windows installer", async () => {
    const win = { platform: "win32", root: root() };
    expect(
      (await selfMaintenance.installSilently(installer(), { platform: "linux", root: root() })).ok,
    ).toBe(false);
    expect((await selfMaintenance.installSilently(path.join(root(), "none.exe"), win)).ok).toBe(
      false,
    );
    const tiny = path.join(root(), "dist", "tiny.exe");
    fs.writeFileSync(tiny, "x");
    expect((await selfMaintenance.installSilently(tiny, win)).error).toMatch(/too small/);
    expect(
      (await selfMaintenance.installSilently(path.join(dir, "elsewhere.exe"), win)).error,
    ).toMatch(/outside/);
  });
});

describe("the engine handlers (contract on main.cjs)", () => {
  const main = fs.readFileSync(path.join(base, "electron/main.cjs"), "utf8");

  it("registers the three new channels and the check state, and keeps update-state", () => {
    for (const channel of [
      "github:list-releases",
      "github:download-asset",
      "github:apply-source-zip",
      "github:check-state",
      "github:update-state",
    ]) {
      expect(main).toContain(`ipcMain.handle("${channel}"`);
    }
    const table = fs.readFileSync(path.join(base, "electron/ipc-budget-table.cjs"), "utf8");
    for (const channel of [
      "github:list-releases",
      "github:download-asset",
      "github:apply-source-zip",
      "github:check-state",
    ]) {
      expect(table).toContain(`"${channel}"`);
    }
  });

  it("answers check-state with the failure, when it happened and when it retries", () => {
    const handler = main.slice(main.indexOf('ipcMain.handle("github:check-state"'));
    for (const field of ["lastCheckError", "lastFailedAt", "nextRetryAt"])
      expect(handler.slice(0, 900)).toContain(field);
    expect(main).toContain("nextRetryAt: Date.now() + wait");
  });

  it("blocks the source apply for a packaged app and cancels every running download", () => {
    const apply = main.slice(main.indexOf('ipcMain.handle("github:apply-source-zip"'));
    expect(apply.slice(0, 1400)).toContain("app.isPackaged");
    expect(apply.slice(0, 1400)).toContain("sourceUpdateBlocked: true");
    const cancel = main.slice(main.indexOf('ipcMain.handle("github:cancel-download"'));
    expect(cancel.slice(0, 400)).toContain("assetDownloads.values()");
  });

  it("recovers an interrupted source update and settles a portable update at start, and prunes after an update", () => {
    expect(main).toContain('id: "source-update-recovery"');
    expect(main).toContain("sourceUpdate.recoverSourceApply(");
    expect(main).toContain('id: "portable-update-settle"');
    expect(main).toContain("sourceUpdate.pruneUpdates({ root, home, keep: 2 })");
  });

  it("copies the portable file through the part file with a pending record, never over the running one", () => {
    const portable = main.slice(main.indexOf("async function installPortableUpdate"));
    expect(portable.slice(0, 4200)).toContain("portableUpdate.stageCopy(");
    expect(portable.slice(0, 4200)).toContain("portableUpdate.beginUpdate(");
  });
});

describe("installer folder retention", () => {
  it("removes week-old part tables and the sparse part of a pruned installer, never a fresh one", () => {
    const folder = path.join(dir, "updates", "installers");
    fs.mkdirSync(folder, { recursive: true });
    const old = new Date(Date.now() - 9 * 86_400_000);
    for (const name of ["a.exe.segments.part", "a.exe.segments.part.json"]) {
      fs.writeFileSync(path.join(folder, name), "x");
      fs.utimesSync(path.join(folder, name), old, old);
    }
    fs.writeFileSync(path.join(folder, "b.exe.segments.part.json"), "x");
    updateSafety.pruneInstallers({ root: dir, keep: 2 });
    expect(fs.existsSync(path.join(folder, "a.exe.segments.part"))).toBe(false);
    expect(fs.existsSync(path.join(folder, "a.exe.segments.part.json"))).toBe(false);
    expect(fs.existsSync(path.join(folder, "b.exe.segments.part.json"))).toBe(true);
  });
});
