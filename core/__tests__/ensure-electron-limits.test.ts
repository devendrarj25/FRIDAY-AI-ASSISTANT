/**
 * scripts/ensure-electron.cjs limits and leftovers: the electron package's own installer runs under the `electron`
 * step limit (idle and hard time, the whole tree stopped) on a console and in quiet mode, and the release zip is kept
 * in one stable folder per version, so a failed or stopped run leaves its part for the next run to resume and a
 * finished one leaves nothing. Old one-off `friday-electron-*` folders are swept. Fakes only: no network, no spawn.
 */
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const ensure = require_("../../scripts/ensure-electron.cjs");
const { STEP_LIMITS } = require_("../../scripts/live-console.cjs");

const ZIP = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(64, 7)]);
const SHA = createHash("sha256").update(ZIP).digest("hex");
const VERSION = "0.0.2-test";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const temp = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "friday-ee-limits-"));
  dirs.push(dir);
  return dir;
};

describe("the electron installer step", () => {
  it("runs under the electron step limit on a console", () => {
    const calls: unknown[][] = [];
    ensure.runInstaller({
      quiet: false,
      installer: __filename,
      withActivityCommand: (...args: unknown[]) => {
        calls.push(args);
        return { status: 1 };
      },
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.[5]).toMatchObject({ limit: "electron" });
  });

  it("a zip already in the cache is unpacked without the live download row", () => {
    const live: unknown[][] = [];
    const seen: Array<Record<string, unknown>> = [];
    ensure.runInstaller({
      quiet: false,
      cachedBefore: true,
      isUsable: () => true,
      installer: __filename,
      withActivityCommand: (...args: unknown[]) => {
        live.push(args);
        return { status: 0 };
      },
      spawnSync: (_cmd: string, _args: string[], options: Record<string, unknown>) => {
        seen.push(options);
        return { status: 0 };
      },
    });
    expect(live).toHaveLength(0);
    expect(seen[0]?.["timeout"]).toBe(STEP_LIMITS.electron.hardMs);
  });

  it("has a hard time limit in quiet mode too, and a killed installer is a failure", () => {
    const seen: Array<Record<string, unknown>> = [];
    const ok = ensure.runInstaller({
      quiet: true,
      installer: __filename,
      spawnSync: (_cmd: string, _args: string[], options: Record<string, unknown>) => {
        seen.push(options);
        return {
          status: null,
          signal: "SIGTERM",
          error: Object.assign(new Error("spawnSync ETIMEDOUT"), { code: "ETIMEDOUT" }),
        };
      },
    });
    expect(ok).toBe(false);
    expect(seen[0]?.["timeout"]).toBe(STEP_LIMITS.electron.hardMs);
  });
});

describe("the release zip folder", () => {
  const transferWrites = (bytes: Buffer, fail: boolean) => async (ctx: { part: string }) => {
    writeFileSync(ctx.part, bytes);
    if (fail)
      throw new TypeError("fetch failed", {
        cause: Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }),
      });
  };
  const fetchDeps = (transfer: (ctx: { part: string }) => Promise<void>) => ({
    head: () => ({ ok: false }),
    assertRoom: () => ({ ok: true }),
    timers: { set: () => 1, clear: () => {} },
    sleep: async () => {},
    transfer,
  });

  it("keeps a failed run's part in one stable folder per version, and removes the folder after success", async () => {
    const root = temp();
    await expect(
      ensure.downloadResolvedRelease(VERSION, {
        sha256: SHA,
        skipInstall: true,
        extract: async () => {},
        tempRoot: root,
        fetchDeps: fetchDeps(transferWrites(ZIP.subarray(0, 20), true)),
      }),
    ).rejects.toThrow();
    const folder = path.join(root, "friday-electron-download", `v${VERSION}`);
    expect(readdirSync(folder).some((name) => name.endsWith(".part"))).toBe(true);

    await expect(
      ensure.downloadResolvedRelease(VERSION, {
        sha256: SHA,
        skipInstall: true,
        extract: async () => {},
        tempRoot: root,
        fetchDeps: fetchDeps(transferWrites(ZIP, false)),
      }),
    ).resolves.toBe(true);
    expect(existsSync(folder)).toBe(false);
  });

  it("sweeps one-off friday-electron-* folders older than a day and other versions' folders", async () => {
    const root = temp();
    const old = path.join(root, "friday-electron-Ab12Cd");
    const fresh = path.join(root, "friday-electron-Zz99Yy");
    const otherVersion = path.join(root, "friday-electron-download", "v0.0.1-old");
    for (const dir of [old, fresh, otherVersion]) mkdirSync(dir, { recursive: true });
    const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    utimesSync(old, twoDaysAgo, twoDaysAgo);
    await ensure.downloadResolvedRelease(VERSION, {
      sha256: SHA,
      skipInstall: true,
      extract: async () => {},
      tempRoot: root,
      fetchDeps: fetchDeps(transferWrites(ZIP, false)),
    });
    expect(existsSync(old)).toBe(false);
    expect(existsSync(fresh)).toBe(true);
    expect(existsSync(otherVersion)).toBe(false);
  });
});
