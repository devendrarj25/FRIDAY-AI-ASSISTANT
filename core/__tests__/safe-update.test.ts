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

describe("main asks the owner itself before a channel switch, a test build or an unchecked release", () => {
  const staged = { version: "2.0.0", sha256: "ab".repeat(32), source: "v2.0.0", testBuild: false };

  it("installs only on the first button of a dialog main opened; the page's flags cannot answer for the owner", async () => {
    const seen: any[] = [];
    const yes = async (options: any) => (seen.push(options), 0);
    const no = async () => 1;
    for (const kind of ["channel", "test", "unverified"]) {
      const spec = { kind, staged, fromChannel: "stable", toChannel: "test", ask: yes };
      expect(await safety.approveInstall(spec), kind).toBe(true);
      expect(await safety.approveInstall({ ...spec, ask: no }), kind).toBe(false);
      expect(await safety.approveInstall({ ...spec, ask: null }), kind).toBe(false);
      expect(
        await safety.approveInstall({
          ...spec,
          ask: async () => {
            throw new Error("window gone");
          },
        }),
        kind,
      ).toBe(false);
    }
    const [channel, test, unverified] = [seen[0], seen[1], seen[2]];
    expect(channel.message).toBe("Switch to the test channel?");
    expect(test.message).toBe("Install this TEST build?");
    expect(unverified.message).toBe("This release has no checksum. Install anyway?");
    for (const options of seen) {
      expect(options.buttons).toHaveLength(2);
      expect(options.cancelId).toBe(1);
      expect(options.defaultId).toBe(1);
      expect(options.detail).toContain("v2.0.0");
      expect(options.detail).toContain(staged.sha256.slice(0, 12));
    }
    expect(
      (
        await (async () => {
          let opened: any;
          await safety.approveInstall({
            kind: "channel",
            staged,
            fromChannel: "test",
            toChannel: "stable",
            ask: async (o: any) => ((opened = o), 1),
          });
          return opened;
        })()
      ).message,
    ).toBe("Switch to the stable channel?");
  });

  it("asks again every time: an earlier yes is never remembered", async () => {
    let calls = 0;
    const ask = async () => (calls++, 0);
    const spec = { kind: "unverified", staged, fromChannel: "stable", toChannel: "stable", ask };
    await safety.approveInstall(spec);
    await safety.approveInstall(spec);
    expect(calls).toBe(2);
  });
});

describe("signature check before the installer runs", () => {
  const PUBLISHER = "Devendra Singh Meena (devendrarj25)";
  const file = () => {
    const f = path.join(root, "Setup.exe");
    fs.writeFileSync(f, Buffer.alloc(2 * 1024 * 1024, 7));
    return f;
  };
  const answer =
    (status: string, signer = "") =>
    async () =>
      JSON.stringify({ Status: status, Signer: signer });
  const check = (run: unknown, extra: Record<string, unknown> = {}) =>
    safety.checkSignature({ file: file(), platform: "win32", publisher: PUBLISHER, run, ...extra });

  it("allows an unsigned build on the hash alone, and records signed:false", async () => {
    const result = await check(answer("NotSigned"));
    expect(result).toMatchObject({ ok: true, signed: false, status: "NotSigned" });
  });

  it("accepts a valid signature from the FRIDAY publisher only", async () => {
    expect(await check(answer("Valid", PUBLISHER))).toMatchObject({ ok: true, signed: true });
    expect(await check(answer("Valid", PUBLISHER.toUpperCase()))).toMatchObject({
      ok: true,
      signed: true,
    });
    const other = await check(answer("Valid", "Someone Else"));
    expect(other.ok).toBe(false);
    expect(String(other.error)).toMatch(/publisher/i);
    expect((await check(answer("Valid", PUBLISHER), { publisher: "" })).ok).toBe(false);
  });

  it("refuses every other status", async () => {
    for (const status of [
      "HashMismatch",
      "NotTrusted",
      "UnknownError",
      "Incompatible",
      "NotSupportedFileFormat",
      "Whatever",
    ]) {
      expect((await check(answer(status, PUBLISHER))).ok, status).toBe(false);
    }
  });

  it("is skipped off Windows and never throws", async () => {
    expect(
      await safety.checkSignature({ file: file(), platform: "linux", publisher: PUBLISHER }),
    ).toMatchObject({ ok: true, skipped: true });
    const boom = async () => {
      throw new Error("powershell missing");
    };
    expect((await check(boom)).ok).toBe(true);
    expect((await check(async () => "not json")).ok).toBe(true);
    expect(
      (
        await safety.checkSignature({
          file: path.join(root, "nope.exe"),
          platform: "win32",
          publisher: PUBLISHER,
          run: boom,
        })
      ).ok,
    ).toBe(true);
  });

  it("a timeout or a failed run refuses only when the file carries a signature block", async () => {
    // A PE header whose certificate-table entry (data directory 4) is non-empty.
    const pe = (size: number) => {
      const buffer = Buffer.alloc(2 * 1024 * 1024, 0);
      buffer.write("MZ", 0, "latin1");
      buffer.writeUInt32LE(0x80, 0x3c);
      buffer.write("PE\0\0", 0x80, "latin1");
      buffer.writeUInt16LE(0x20b, 0x80 + 24);
      buffer.writeUInt32LE(0x1000, 0x80 + 24 + 112 + 4 * 8);
      buffer.writeUInt32LE(size, 0x80 + 24 + 112 + 4 * 8 + 4);
      const f = path.join(root, `pe-${size}.exe`);
      fs.writeFileSync(f, buffer);
      return f;
    };
    const timeout = async () => {
      throw Object.assign(new Error("timed out"), { killed: true, signal: "SIGTERM" });
    };
    const signed = await safety.checkSignature({
      file: pe(4096),
      platform: "win32",
      publisher: PUBLISHER,
      run: timeout,
    });
    expect(signed.ok).toBe(false);
    expect(String(signed.error)).toMatch(/signature/i);
    const unsigned = await safety.checkSignature({
      file: pe(0),
      platform: "win32",
      publisher: PUBLISHER,
      run: timeout,
    });
    expect(unsigned.ok).toBe(true);
    expect(unsigned.signed).toBe(false);
  });

  it("runs PowerShell with an argument array, the path in an environment variable and a 20 s limit", async () => {
    const calls: any[] = [];
    const f = file();
    await safety.checkSignature({
      file: f,
      platform: "win32",
      publisher: PUBLISHER,
      execFile: (
        cmd: string,
        args: string[],
        options: any,
        done: (e: Error | null, out?: string) => void,
      ) => {
        calls.push({ cmd, args, options });
        done(null, JSON.stringify({ Status: "NotSigned", Signer: "" }));
      },
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].cmd).toMatch(/powershell/i);
    expect(Array.isArray(calls[0].args)).toBe(true);
    expect(calls[0].args.join(" ")).not.toContain(f);
    expect(calls[0].args).toContain("-NoProfile");
    expect(calls[0].options.env.FRIDAY_SIGN_FILE).toBe(f);
    expect(calls[0].options.timeout).toBe(20000);
    expect(calls[0].options.windowsHide).toBe(true);
    expect(calls[0].options.shell).toBeFalsy();
  });
});

describe("FRIDAY and FRIDAY Test update side by side in one root", () => {
  const seed = (dir: string, voice: string) => {
    fs.mkdirSync(path.join(dir, "memory"), { recursive: true });
    fs.writeFileSync(path.join(dir, "memory", "m.txt"), voice);
    fs.mkdirSync(path.join(dir, "database"), { recursive: true });
    fs.writeFileSync(path.join(dir, "database", "friday.sqlite3"), voice);
  };
  const begin = (home: string, product: string, from: string, to: string) => {
    const backup = safety.backupState({ root: home, version: to, product });
    safety.beginInstall({
      root: home,
      version: to,
      currentVersion: from,
      backup: backup.backup,
      product,
    });
    return backup;
  };

  it("keeps the official paths where they are and gives Test its own profile folder", () => {
    expect(safety.productRoot(root, "production")).toBe(root);
    expect(safety.productRoot(root, "")).toBe(root);
    expect(safety.productRoot(root, "test")).toBe(path.join(root, "profiles", "test"));
  });

  it("backs up each product's own data: Test copies profiles/test, official never copies profiles", () => {
    const test = safety.productRoot(root, "test");
    seed(root, "official-data");
    seed(test, "test-data");
    const t = safety.backupState({ root: test, version: "2.0.0-test.1", product: "test" });
    expect(t.ok).toBe(true);
    expect(t.backup.startsWith(path.join(test, "backup", "releases"))).toBe(true);
    expect(fs.readFileSync(path.join(t.backup, "memory", "m.txt"), "utf8")).toBe("test-data");
    const o = safety.backupState({ root, version: "2.0.0" });
    expect(fs.readFileSync(path.join(o.backup, "memory", "m.txt"), "utf8")).toBe("official-data");
    expect(fs.existsSync(path.join(o.backup, "profiles"))).toBe(false);
    expect(JSON.parse(fs.readFileSync(path.join(t.backup, "backup.json"), "utf8")).product).toBe(
      "test",
    );
  });

  it("a Test update, then the official app opens: no failed record, no foreign rollback, Test's record untouched", () => {
    const test = safety.productRoot(root, "test");
    seed(root, "official-data");
    seed(test, "test-data");
    begin(test, "test", "1.0.0-test.1", "1.0.0-test.2");
    const official = safety.healthCheck({ root, version: "1.0.0" });
    expect(official.state).toBe("stable");
    expect(safety.pendingUpdate(root)).toBeNull();
    expect(safety.stable(root)).toMatchObject({ version: "1.0.0" });
    expect(safety.pendingUpdate(test, "test")).toMatchObject({
      state: "installing",
      product: "test",
    });
    expect(safety.stable(test, "test")).toBeNull();
  });

  it("an official update, then Test opens: Test is not marked failed and official's record stays", () => {
    const test = safety.productRoot(root, "test");
    seed(root, "official-data");
    seed(test, "test-data");
    begin(root, "production", "1.0.0", "1.1.0");
    const result = safety.healthCheck({ root: test, version: "1.0.0-test.1", product: "test" });
    expect(result.state).toBe("stable");
    expect(safety.pendingUpdate(root)).toMatchObject({
      state: "installing",
      product: "production",
    });
    expect(safety.stable(test, "test")?.installer ?? null).toBeNull();
  });

  it("a rollback in Test restores only Test's backup and leaves the official data alone; the reverse holds too", () => {
    const test = safety.productRoot(root, "test");
    seed(root, "official-old");
    seed(test, "test-old");
    const officialBackup = begin(root, "production", "1.0.0", "1.1.0");
    const testBackup = begin(test, "test", "1.0.0-test.1", "1.0.0-test.2");
    fs.writeFileSync(path.join(root, "memory", "m.txt"), "official-new");
    fs.writeFileSync(path.join(test, "memory", "m.txt"), "test-new");
    const crossed = safety.rollback({ root: test, backup: officialBackup.backup, product: "test" });
    expect(crossed.ok).toBe(false);
    expect(safety.rollback({ root, backup: testBackup.backup }).ok).toBe(false);
    expect(fs.readFileSync(path.join(root, "memory", "m.txt"), "utf8")).toBe("official-new");
    expect(safety.rollback({ root: test, backup: testBackup.backup, product: "test" }).ok).toBe(
      true,
    );
    expect(fs.readFileSync(path.join(test, "memory", "m.txt"), "utf8")).toBe("test-old");
    expect(fs.readFileSync(path.join(root, "memory", "m.txt"), "utf8")).toBe("official-new");
  });

  it("ignores a record or backup tagged for the other product even when it sits in this product's folder", () => {
    seed(root, "official-data");
    const backup = safety.backupState({ root, version: "2.0.0", product: "test" });
    // A backup made for Test, copied into the official folder, is not an official backup.
    expect(safety.rollback({ root, backup: backup.backup }).ok).toBe(false);
    fs.mkdirSync(path.join(root, "updates"), { recursive: true });
    fs.writeFileSync(
      path.join(root, "updates", "pending-update.json"),
      JSON.stringify({ state: "installing", product: "test", version: "9.9.9", from: "1.0.0" }),
    );
    fs.writeFileSync(
      path.join(root, "updates", "stable.json"),
      JSON.stringify({ product: "test", version: "9.0.0", installer: "test-9.exe" }),
    );
    expect(safety.pendingUpdate(root)).toBeNull();
    expect(safety.stable(root)).toBeNull();
    expect(safety.healthCheck({ root, version: "1.0.0" }).state).toBe("stable");
    expect(safety.stable(root)?.installer ?? null).toBeNull();
  });

  it("stores installers and prunes per product", () => {
    const test = safety.productRoot(root, "test");
    for (const home of [root, test]) {
      const dir = path.join(home, "updates", "installers");
      fs.mkdirSync(dir, { recursive: true });
      for (const n of ["a", "b", "c", "d"]) {
        fs.writeFileSync(path.join(dir, `${n}.exe`), "x");
        fs.utimesSync(
          path.join(dir, `${n}.exe`),
          new Date(1_000_000 + n.charCodeAt(0) * 1000),
          new Date(1_000_000 + n.charCodeAt(0) * 1000),
        );
      }
    }
    safety.pruneInstallers({ root: test, keep: 2 });
    expect(fs.readdirSync(path.join(test, "updates", "installers")).sort()).toEqual([
      "c.exe",
      "d.exe",
    ]);
    expect(fs.readdirSync(path.join(root, "updates", "installers"))).toHaveLength(4);
  });
});

describe("a Setup that did not run, and who signed the installer", () => {
  it("says why: exit code 2 names the folder or the open app, an unknown code is shown, no code stays generic", () => {
    const run = (setupExit: number | null) => {
      safety.beginInstall({ root, version: "2.0.0", currentVersion: "1.9.0", backup: "b" });
      return safety.healthCheck({ root, version: "1.9.0", setupExit });
    };
    const two = run(2);
    expect(two.state).toBe("setup-not-run");
    expect(two.message).toBe(
      "The update did not start: Setup refused the folder or could not close FRIDAY. FRIDAY is still v1.9.0.",
    );
    expect(run(3).message).toBe(
      "The update did not start: Setup could not write the new program completely, so it put the previous one back. FRIDAY is still v1.9.0.",
    );
    expect(run(5).message).toBe(
      "The update did not start: Setup stopped with code 5. FRIDAY is still v1.9.0.",
    );
    expect(run(null).message).toBe(
      "The update did not start: Setup did not run. FRIDAY is still v1.9.0.",
    );
  });

  it("reads the exit code the batch launcher left, and deletes the file", () => {
    const dir = path.join(root, "updates");
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, "last-setup-exit.txt");
    fs.writeFileSync(file, "2\r\n");
    expect(safety.takeSetupExit({ root })).toBe(2);
    expect(fs.existsSync(file)).toBe(false);
    expect(safety.takeSetupExit({ root })).toBeNull();
    fs.writeFileSync(file, "not a number");
    expect(safety.takeSetupExit({ root })).toBeNull();
    expect(fs.existsSync(file)).toBe(false);
  });

  const PUBLISHER = "Devendra Singh Meena (devendrarj25)";
  const sign =
    (signer: string, thumb = "AB12") =>
    async () =>
      JSON.stringify({ Status: "Valid", Signer: signer, Thumbprint: thumb });
  const exe = () => {
    const f = path.join(root, "S.exe");
    fs.writeFileSync(f, Buffer.alloc(2 * 1024 * 1024, 7));
    return f;
  };

  it("a certificate carries the owner's name, not the '(devendrarj25)' part of the publisher", async () => {
    const f = exe();
    for (const signer of ["Devendra Singh Meena", "devendra singh meena", PUBLISHER]) {
      expect(
        (
          await safety.checkSignature({
            file: f,
            platform: "win32",
            publisher: PUBLISHER,
            run: sign(signer),
          })
        ).ok,
        signer,
      ).toBe(true);
    }
    for (const signer of ["Devendra Singh", "Someone Else", "Devendra Singh Meena Fake"]) {
      expect(
        (
          await safety.checkSignature({
            file: f,
            platform: "win32",
            publisher: PUBLISHER,
            run: sign(signer),
          })
        ).ok,
        signer,
      ).toBe(false);
    }
  });

  it("an optional pinned thumbprint list must also match when it is present", async () => {
    const f = exe();
    const base = { file: f, platform: "win32", publisher: PUBLISHER };
    expect(
      (
        await safety.checkSignature({
          ...base,
          run: sign("Devendra Singh Meena", "ab 12"),
          pinned: ["AB12"],
        })
      ).ok,
    ).toBe(true);
    expect(
      (
        await safety.checkSignature({
          ...base,
          run: sign("Devendra Singh Meena", "FF00"),
          pinned: ["AB12"],
        })
      ).ok,
    ).toBe(false);
    expect(
      (
        await safety.checkSignature({
          ...base,
          run: sign("Devendra Singh Meena", "FF00"),
          pinned: [],
        })
      ).ok,
    ).toBe(true);
  });
});

describe("records and backups written before products were told apart", () => {
  const legacyPending = (extra: Record<string, unknown>) => {
    fs.mkdirSync(path.join(root, "updates"), { recursive: true });
    fs.writeFileSync(path.join(root, "updates", "pending-update.json"), JSON.stringify(extra));
  };

  it("an old Test build's record (test versions, no product) is never a production failure or a rollback offer", () => {
    const backup = safety.backupState({ root, version: "1.2.5.8-test.2" });
    fs.writeFileSync(
      path.join(backup.backup, "backup.json"),
      JSON.stringify({ version: "1.2.5.8-test.2" }),
    );
    legacyPending({
      state: "installing",
      from: "1.2.5.8-test.1",
      version: "1.2.5.8-test.2",
      backup: backup.backup,
    });
    const health = safety.healthCheck({ root, version: "1.2.5.8" });
    expect(health.state).not.toBe("failed");
    expect(health.ok).toBe(true);
    expect(health.backup ?? null).toBeNull();
    expect(health.legacy).toBe(true);
    expect(safety.pendingUpdate(root)).toBeNull();
    // Reported once: the record is gone, the next start is plain.
    expect(safety.healthCheck({ root, version: "1.2.5.8" }).legacy).toBeUndefined();
  });

  it("any unlabeled record that does not match the running version is cleared without an offer", () => {
    legacyPending({ state: "failed", from: "1.0.0", version: "1.1.0", backup: "b", attempts: 1 });
    const health = safety.healthCheck({ root, version: "1.0.5" });
    expect(health).toMatchObject({ ok: true, legacy: true });
    expect(health.state).not.toBe("failed");
    expect(safety.pendingUpdate(root)).toBeNull();
  });

  it("an unlabeled record whose version is the one running still counts as that update that came up", () => {
    legacyPending({ state: "installing", from: "1.0.0", version: "1.1.0", installer: "i.exe" });
    expect(safety.healthCheck({ root, version: "1.1.0" }).state).toBe("updated");
  });

  it("an unlabeled backup is never restored, and an unlabeled test-version stable record is not production's", () => {
    const backup = safety.backupState({ root, version: "2.0.0" });
    fs.writeFileSync(path.join(backup.backup, "backup.json"), JSON.stringify({ version: "2.0.0" }));
    expect(safety.rollback({ root, backup: backup.backup }).ok).toBe(false);
    fs.mkdirSync(path.join(root, "updates"), { recursive: true });
    fs.writeFileSync(
      path.join(root, "updates", "stable.json"),
      JSON.stringify({ version: "1.2.5.8-test.2", installer: "test.exe" }),
    );
    expect(safety.stable(root)).toBeNull();
  });
});

describe("the failed-update offer, from the saved state to the next start", () => {
  const fail = () => {
    const backup = safety.backupState({ root, version: "2.0.0" });
    safety.beginInstall({ root, version: "2.0.0", currentVersion: "1.9.0", backup: backup.backup });
    return safety.healthCheck({ root, version: "1.8.0" });
  };
  const window = (visible: boolean, minimized = false) => ({
    isDestroyed: () => false,
    isVisible: () => visible,
    isMinimized: () => minimized,
  });

  it("is offered at every start until acknowledged, hidden from the saved state once acknowledged, cleared at the next start", () => {
    expect(fail().state).toBe("failed");
    expect(safety.offerPending(root)).toMatchObject({ state: "failed" });
    // Not acknowledged: still offered after a restart.
    expect(safety.healthCheck({ root, version: "1.8.0" }).state).toBe("failed");
    expect(safety.offerPending(root)).not.toBeNull();
    expect(safety.acknowledgeOffer({ root, win: window(true) }).ok).toBe(true);
    // The saved state no longer shows it, though the record is still there until the next start clears it.
    expect(safety.offerPending(root)).toBeNull();
    expect(safety.pendingUpdate(root)).toMatchObject({ offerShown: true });
    expect(safety.healthCheck({ root, version: "1.8.0" }).state).toBe("stable");
    expect(safety.pendingUpdate(root)).toBeNull();
  });

  it("an acknowledgement from a hidden, minimised or missing window does not count", () => {
    fail();
    for (const win of [window(false), window(true, true), null, undefined]) {
      expect(safety.acknowledgeOffer({ root, win }).ok).toBe(false);
    }
    expect(safety.pendingUpdate(root)?.offerShown).toBeUndefined();
    expect(safety.healthCheck({ root, version: "1.8.0" }).state).toBe("failed");
  });

  it("a rollback by the owner clears the record", () => {
    const health = fail();
    expect(safety.rollback({ root, backup: health.backup }).ok).toBe(true);
    expect(safety.offerPending(root)).toBeNull();
    expect(safety.pendingUpdate(root)).toBeNull();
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
  it("passes /D=<root> as the very last installer argument, unquoted, from the batch launcher, and records Setup's exit code", () => {
    const written: Array<{ file: string; text: string }> = [];
    const launch = safety.installerLaunch({
      file: "C:\\Users\\Dev\\Setup.exe",
      appExe: "D:\\My FRIDAY\\App\\FRIDAY.exe",
      root: "D:\\My FRIDAY",
      platform: "win32",
      writeScript: (file: string, text: string) => written.push({ file, text }),
    });
    expect(launch.args).toEqual(["/d", "/c", ".\\run-update.cmd"]);
    const text = written[0]!.text;
    expect(text).toContain("/S --updated --force-run /D=D:\\My FRIDAY\r\n");
    // The exit code is written for every launch, and the old app reopens on any non-zero code.
    expect(text).toContain('>"last-setup-exit.txt" echo %FRIDAY_SETUP_EXIT%');
    expect(text).toContain(
      'if not "%FRIDAY_SETUP_EXIT%"=="0" start "" "D:\\My FRIDAY\\App\\FRIDAY.exe"',
    );
    // Nothing follows /D= on its line: NSIS reads the rest of the line as the folder.
    expect(text.indexOf("/D=")).toBeGreaterThan(text.indexOf("--force-run"));
    // The inline one-line form (which recorded no exit code) is gone.
    expect(launch.args.join(" ")).not.toContain("start");
  });

  it("without a root Setup still starts from the batch launcher (no /D=), and never drops /D= text cmd could reinterpret", () => {
    const written: string[] = [];
    const plain = safety.installerLaunch({
      file: "C:\\a\\Setup.exe",
      scriptDir: "C:\\f\\updates",
      platform: "win32",
      writeScript: (_f: string, text: string) => written.push(text),
    });
    expect(plain.args).toEqual(["/d", "/c", ".\\run-update.cmd"]);
    expect(written[0]).not.toContain("/D=");
    const lineFor = (root: string) => {
      const texts: string[] = [];
      safety.installerLaunch({
        file: "C:\\a\\Setup.exe",
        root,
        platform: "win32",
        writeScript: (_f: string, text: string) => texts.push(text),
      });
      return String(texts[0] ?? "");
    };
    // A folder cmd could reinterpret is escaped, never written raw.
    expect(lineFor("D:\\100%")).toContain("/D=D:\\100%%\r\n");
    expect(lineFor("D:\\a^b")).toContain("/D=D:\\a^^b\r\n");
    // A folder that is not an absolute drive path is dropped: Setup uses the folder it registered.
    for (const root of ["relative\\dir", "\\\\srv\\share\\F"]) {
      expect(lineFor(root), root).not.toContain("/D=");
    }
  });

  it("every path runs from a small batch file, written out here by hand, with spaces, unicode, percent and operators", () => {
    const expectedFor = (root: string, rootInBatch: string, dInBatch: string) =>
      [
        "@echo off",
        "setlocal DisableDelayedExpansion",
        "chcp 65001 >nul",
        `start "" /wait "${rootInBatch}\\updates\\installers\\FRIDAY-Setup.exe" /S --updated --force-run /D=${dInBatch}`,
        'set "FRIDAY_SETUP_EXIT=%errorlevel%"',
        '>"last-setup-exit.txt" echo %FRIDAY_SETUP_EXIT%',
        `if not "%FRIDAY_SETUP_EXIT%"=="0" start "" "${rootInBatch}\\App\\FRIDAY.exe"`,
        "",
      ].join("\r\n");
    const cases: Array<[string, string, string]> = [
      [
        "D:\\\u092b\u094d\u0930\u093e\u0907\u0921\u0947 50% (x)",
        "D:\\\u092b\u094d\u0930\u093e\u0907\u0921\u0947 50%% (x)",
        "D:\\\u092b\u094d\u0930\u093e\u0907\u0921\u0947 50%% ^(x^)",
      ],
      ["D:\\100% FRIDAY", "D:\\100%% FRIDAY", "D:\\100%% FRIDAY"],
      ["D:\\My FRIDAY (x86)", "D:\\My FRIDAY (x86)", "D:\\My FRIDAY ^(x86^)"],
      ["D:\\A&B", "D:\\A&B", "D:\\A^&B"],
    ];
    for (const [root, inBatch, dValue] of cases) {
      const written: Array<{ file: string; text: string }> = [];
      const launch = safety.installerLaunch({
        file: `${root}\\updates\\installers\\FRIDAY-Setup.exe`,
        appExe: `${root}\\App\\FRIDAY.exe`,
        root,
        platform: "win32",
        writeScript: (file: string, text: string) => written.push({ file, text }),
      });
      expect(launch, root).not.toBeNull();
      expect(written, root).toHaveLength(1);
      expect(written[0]!.text, root).toBe(expectedFor(root, inBatch, dValue));
      expect(written[0]!.file.endsWith(`updates${path.sep}run-update.cmd`), root).toBe(true);
      expect(launch.command).toBe("cmd.exe");
      // An explicit .\ path: with NoDefaultCurrentDirectoryInExePath a bare name is not looked up in the folder.
      expect(launch.args).toEqual(["/d", "/c", ".\\run-update.cmd"]);
      expect(String(launch.options.cwd)).toMatch(/updates$/);
      expect(launch.options).toMatchObject({ detached: true, windowsHide: true });
    }
  });

  it("keeps the batch launcher in the folder it is given, apart from /D=, so a Test profile has its own", () => {
    const written: string[] = [];
    safety.installerLaunch({
      file: "D:\\100%\\Setup.exe",
      root: "D:\\100%",
      scriptDir: "D:\\100%\\profiles\\test\\updates",
      platform: "win32",
      writeScript: (file: string) => written.push(file),
    });
    expect(written[0]).toMatch(/profiles.test.updates.run-update\.cmd$/);
  });

  it("the batch file is written for real inside <root>/updates, rewritten each time, and a failed write refuses the update", () => {
    const file = path.join(root, "updates", "installers", "FRIDAY-100%-Setup.exe");
    const args = { file, appExe: "C:\\FRIDAY\\App\\FRIDAY.exe", root, platform: "win32" };
    const first = safety.installerLaunch(args);
    const script = path.join(root, "updates", "run-update.cmd");
    expect(first).not.toBeNull();
    const text = fs.readFileSync(script, "utf8");
    expect(text).toContain("100%%-Setup.exe");
    fs.writeFileSync(script, "stale");
    safety.installerLaunch(args);
    expect(fs.readFileSync(script, "utf8")).toBe(text);
    const failing = safety.installerLaunch({
      ...args,
      writeScript: () => {
        throw new Error("disk full");
      },
    });
    expect(failing).toBeNull();
    // No folder to keep the file in: refused too, never a direct start.
    expect(safety.installerLaunch({ file: "C:\\100%.exe", platform: "win32" })).toBeNull();
    expect(safety.installerLaunch({ file: "C:\\a\\Setup.exe", platform: "win32" })).toBeNull();
    expect(safety.installerLaunch({ file: 'C:\\a"b.exe', root, platform: "win32" })).toBeNull();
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
    // The offer reached a visible window: the next start clears the record.
    expect(safety.markOfferShown({ root }).ok).toBe(true);
    expect(safety.healthCheck({ root, version: "1.8.0" }).state).toBe("stable");
    expect(safety.pendingUpdate(root)).toBeNull();
  });

  it("a failed record whose offer was never shown stays, and is reported again with the same backup", () => {
    const backup = safety.backupState({ root, version: "2.0.0" });
    safety.beginInstall({ root, version: "2.0.0", currentVersion: "1.9.0", backup: backup.backup });
    const first = safety.healthCheck({ root, version: "1.8.0" });
    const again = safety.healthCheck({ root, version: "1.8.0" });
    expect(again.state).toBe("failed");
    expect(again.backup).toBe(first.backup);
    expect(safety.pendingUpdate(root)?.attempts).toBe(1);
    // The owner acts: a rollback clears it; so does a newer update that comes up.
    expect(safety.rollback({ root, backup: first.backup }).ok).toBe(true);
    expect(safety.pendingUpdate(root)).toBeNull();
  });

  it("a rollback leaves the stable record's installer alone, so the next update still has a previous installer", () => {
    safety.markStable({ root, version: "1.9.0", installer: "old-1.9.exe" });
    const backup = safety.backupState({ root, version: "2.0.0" });
    safety.beginInstall({ root, version: "2.0.0", currentVersion: "1.9.0", backup: backup.backup });
    expect(safety.rollback({ root, backup: backup.backup }).ok).toBe(true);
    expect(safety.stable(root)).toMatchObject({ version: "1.9.0", installer: "old-1.9.exe" });
    safety.beginInstall({ root, version: "2.1.0", currentVersion: "1.9.0", backup: "b" });
    expect(safety.pendingUpdate(root)?.previousInstaller).toBe("old-1.9.exe");
  });

  it("a visible offer is never marked for a record that is not failed", () => {
    expect(safety.markOfferShown({ root }).ok).toBe(false);
    safety.beginInstall({ root, version: "2.0.0", currentVersion: "1.9.0", backup: "b" });
    expect(safety.markOfferShown({ root }).ok).toBe(false);
    expect(safety.pendingUpdate(root)?.offerShown).toBeUndefined();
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
    for (const dir of [root, path.join(root, "config")])
      expect(fs.readdirSync(dir).filter((name) => name.endsWith(".restoring"))).toEqual([]);
  });

  it("half a copy that a cut rollback left never stands for the whole one of the backup", async () => {
    const chats = path.join(root, "state", "notes.txt");
    fs.mkdirSync(path.dirname(chats), { recursive: true });
    fs.writeFileSync(chats, "all of it");
    const backup = safety.backupState({ root, version: "2.0.0" });
    for (const run of [safety.rollback, safety.rollbackAsync]) {
      safety.beginInstall({
        root,
        version: "2.0.0",
        currentVersion: "1.9.0",
        backup: backup.backup,
      });
      fs.rmSync(chats);
      fs.writeFileSync(`${chats}.restoring`, "all");
      expect((await run({ root, backup: backup.backup })).ok).toBe(true);
      expect(fs.readFileSync(chats, "utf8")).toBe("all of it");
      expect(fs.existsSync(`${chats}.restoring`)).toBe(false);
    }
  });

  it("keeps what the owner made after the update: the replaced folder is moved aside, not deleted", () => {
    fs.mkdirSync(path.join(root, "database"), { recursive: true });
    fs.writeFileSync(path.join(root, "database", "db"), "old");
    const backup = safety.backupState({ root, version: "2.0.0" });
    safety.beginInstall({ root, version: "2.0.0", currentVersion: "1.9.0", backup: backup.backup });
    fs.writeFileSync(path.join(root, "database", "db"), "NEW-USER-DATA-after-update");
    const rolled = safety.rollback({ root, backup: backup.backup });
    expect(rolled.ok).toBe(true);
    expect(fs.readFileSync(path.join(root, "database", "db"), "utf8")).toBe("old");
    expect(rolled.keptCurrent).toBeTruthy();
    expect(fs.readFileSync(path.join(String(rolled.keptCurrent), "database", "db"), "utf8")).toBe(
      "NEW-USER-DATA-after-update",
    );
    // Not an update backup, so it is never restored from or pruned as one.
    expect(String(rolled.keptCurrent)).not.toContain(path.join("backup", "releases"));
  });

  it("retries a rename an antivirus lock refused, and never leaves the data folder missing when it keeps failing", () => {
    const backup = safety.backupState({ root, version: "2.0.0" });
    safety.beginInstall({ root, version: "2.0.0", currentVersion: "1.9.0", backup: backup.backup });
    fs.writeFileSync(path.join(root, "config", "settings.json"), '{"voice":"newer"}');
    const real = fs.renameSync;
    let failed = 0;
    const flaky = vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      if (
        String(to).endsWith(".restoring") === false &&
        String(from).endsWith(`${path.sep}config${path.sep}settings.json`) &&
        failed < 1
      ) {
        failed += 1;
        throw Object.assign(new Error("EPERM"), { code: "EPERM" });
      }
      return real(from, to);
    });
    try {
      expect(safety.rollback({ root, backup: backup.backup }).ok).toBe(true);
    } finally {
      flaky.mockRestore();
    }
    expect(failed).toBe(1);

    // A staged copy that cannot be swapped in: the current folder is put back, not lost.
    safety.beginInstall({ root, version: "2.0.0", currentVersion: "1.9.0", backup: backup.backup });
    fs.writeFileSync(path.join(root, "config", "settings.json"), '{"voice":"newer"}');
    const stuck = vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      if (String(from).endsWith(".restoring"))
        throw Object.assign(new Error("EPERM"), { code: "EPERM" });
      return real(from, to);
    });
    try {
      expect(safety.rollback({ root, backup: backup.backup }).ok).toBe(false);
    } finally {
      stuck.mockRestore();
    }
    expect(fs.readFileSync(path.join(root, "config", "settings.json"), "utf8")).toContain("newer");
    for (const dir of [root, path.join(root, "config")])
      expect(fs.readdirSync(dir).filter((name) => name.endsWith(".restoring"))).toEqual([]);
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
    for (const dir of [root, path.join(root, "config")])
      expect(fs.readdirSync(dir).filter((name) => name.endsWith(".restoring"))).toEqual([]);
    // The pending record stays, so the owner can try the rollback again.
    expect(safety.pendingUpdate(root)?.state).toBe("installing");
  });

  const put = (rel: string, text: string, at = root) => {
    const file = path.join(at, ...rel.split("/"));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  };
  const text = (rel: string, at = root) => {
    try {
      return fs.readFileSync(path.join(at, ...rel.split("/")), "utf8");
    } catch {
      return null;
    }
  };
  const HERS = [
    "config/friday-version.json",
    "skills/core/lists/skill.json",
    "agents/system/x/manifest.json",
    "plugins/core/p/plugin.json",
  ];

  it("copies by class: his settings, chats, items and tools, never a shipped file or a store too big to copy", () => {
    const his = [
      "state/friday.chat.a.v1.json",
      "preferences/voice.json",
      "glossary/words.json",
      "data/modules/m/d.json",
      "tools/custom/mine/tool.json",
      "plugins/data/core__p/kv.json",
      "skills/custom/mine/skill.json",
      "config/github.json",
      "config/a-name-nobody-listed.json",
    ];
    const big = ["voices/me.onnx", "library/items/film.mp4", "projects/p/x.txt", "browser/c/x"];
    for (const rel of [...his, ...HERS, ...big]) put(rel, "{}");
    const backup = safety.backupState({ root, version: "2.0.0" });
    for (const rel of his) expect(text(rel, backup.backup), rel).toBe("{}");
    for (const rel of [...HERS, ...big]) expect(text(rel, backup.backup), rel).toBeNull();
    expect(backup).toMatchObject({ ok: true, complete: true });
    expect(backup.copied).toEqual(expect.arrayContaining(["state", "tools", "glossary", "data"]));
    expect(backup.keptInPlace).toEqual(expect.arrayContaining(["voices", "library", "projects"]));
  });

  for (const how of ["rollback", "rollbackAsync"] as const)
    it(`${how} reads the whole-folder backup of an older FRIDAY by class: shipped files, newer chats and newer items stay`, async () => {
      for (const rel of HERS) put(rel, "new version");
      put("config/github.json", "new choice");
      put("config/made-later.json", "later");
      put("state/friday.chat.a.v1.json", '{"chat":"newer"}');
      put("state/friday.chat.b.v1.json", "");
      put("state/friday.chat.c.v1.json", '{"cut":');
      put("agents/custom/later/manifest.json", "made later");
      put("agents/custom/mine/manifest.json", "changed");
      put("agents/custom/mine/extra.md", "of the changed one");
      const backup = path.join(root, "backup", "releases", "1.3.5.7-old");
      put("backup.json", JSON.stringify({ product: "production", version: "1.3.5.7" }), backup);
      for (const rel of HERS) put(rel, "old version", backup);
      put("config/github.json", "old choice", backup);
      put("agents/custom/mine/manifest.json", "as it was", backup);
      for (const id of "abcd") put(`state/friday.chat.${id}.v1.json`, '{"chat":"older"}', backup);
      const rolled = await safety[how]({ root, backup });
      expect(rolled.ok, rolled.error).toBe(true);
      for (const rel of HERS) expect(text(rel), rel).toBe("new version");
      expect(text("config/github.json")).toBe("old choice");
      expect(text("config/made-later.json")).toBeNull();
      expect(text("config/made-later.json", rolled.keptCurrent)).toBe("later");
      expect(text("state/friday.chat.a.v1.json")).toBe('{"chat":"newer"}');
      for (const id of "bcd")
        expect(text(`state/friday.chat.${id}.v1.json`), id).toBe('{"chat":"older"}');
      expect(text("state/friday.chat.c.v1.json", rolled.keptCurrent)).toBe('{"cut":');
      expect(text("agents/custom/later/manifest.json")).toBe("made later");
      expect(text("agents/custom/mine/manifest.json")).toBe("as it was");
      expect(text("agents/custom/mine/extra.md")).toBeNull();
      expect(text("agents/custom/mine/extra.md", rolled.keptCurrent)).toBe("of the changed one");
    });

  it("a module's database comes back only with the working files of the same moment", () => {
    const good = `SQLite format 3\0${"x".repeat(50)}`;
    put("data/modules/m/a.sqlite3", good);
    put("data/modules/m/a.sqlite3-wal", "wal then");
    const backup = safety.backupState({ root, version: "2.0.0" });
    put("data/modules/m/a.sqlite3", "damaged by a power cut");
    put("data/modules/m/a.sqlite3-wal", "wal of another moment");
    put("data/modules/m/a.sqlite3-shm", "shm of another moment");
    const rolled = safety.rollback({ root, backup: backup.backup });
    expect(rolled.ok, rolled.error).toBe(true);
    expect(text("data/modules/m/a.sqlite3")).toBe(good);
    expect(text("data/modules/m/a.sqlite3-wal")).toBe("wal then");
    expect(text("data/modules/m/a.sqlite3-shm")).toBeNull();
    // A healthy one with a newer working file is left alone.
    put("data/modules/m/a.sqlite3-wal", "newer work");
    expect(safety.rollback({ root, backup: backup.backup }).ok).toBe(true);
    expect(text("data/modules/m/a.sqlite3-wal")).toBe("newer work");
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
  const migrations = require("../../electron/data-migrations.cjs") as {
    run: (root: string, version?: string) => { applied: string[] };
    appliedMigrations: (root: string) => { id: string; appVersion?: string }[];
  };

  it("stamps each newly applied migration with the version that applied it", () => {
    const { applied } = migrations.run(root, "1.2.5.8");
    expect(applied.length).toBeGreaterThan(0);
    const rows = migrations.appliedMigrations(root);
    expect(rows.map((row) => row.id)).toEqual(applied);
    for (const row of rows) expect(row.appVersion).toBe("1.2.5.8");
  });

  it("is idempotent: a later run never re-applies or re-stamps a recorded migration", () => {
    migrations.run(root, "1.2.5.8");
    const first = migrations.appliedMigrations(root);
    expect(migrations.run(root, "1.2.5.9").applied).toEqual([]);
    expect(migrations.appliedMigrations(root)).toEqual(first);
  });

  it("keeps an old ledger row without appVersion as it is and still reads it", () => {
    fs.mkdirSync(path.join(root, "database"), { recursive: true });
    const old = { id: "0001-config-capabilities", appliedAt: 5 };
    fs.writeFileSync(path.join(root, "database", "migrations.json"), JSON.stringify([old]));
    expect(migrations.run(root, "1.2.5.8").applied).not.toContain(old.id);
    expect(migrations.appliedMigrations(root)[0]).toEqual(old);
  });

  it("omits the field when no version is given", () => {
    migrations.run(root);
    for (const record of migrations.appliedMigrations(root))
      expect(record).not.toHaveProperty("appVersion");
  });
});
