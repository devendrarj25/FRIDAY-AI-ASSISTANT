/**
 * scripts/ensure-electron.cjs fetches the Electron zip through the one download engine
 * (electron/model-download.cjs `fetchWithFallback`): GitHub first, the mirrors after it, the SHA-256 known before
 * any byte is fetched, and the same refusal as before when no hash exists. The engine's transfer is injected.
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const ensure = require_("../../scripts/ensure-electron.cjs");

const ZIP = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(64, 7)]);
const SHA = createHash("sha256").update(ZIP).digest("hex");
const VERSION = "0.0.1-test";

describe("ensure-electron through the download engine", () => {
  it("hands GitHub first and the mirrors after it to the engine", () => {
    const sources = ensure.releaseSources(VERSION);
    expect(sources[0]).toMatchObject({ kind: "official" });
    expect(sources[0].url).toMatch(
      /^https:\/\/github\.com\/electron\/electron\/releases\/download\//,
    );
    expect(sources.slice(1).every((s: { kind: string }) => s.kind === "mirror")).toBe(true);
    expect(sources.at(-1).url).toContain("cdn.npmmirror.com/binaries/electron/");
  });

  it("downloads with the pin, falls back on a failed GitHub and checks the zip", async () => {
    const asked: string[] = [];
    const ok = await ensure.downloadResolvedRelease(VERSION, {
      sha256: SHA,
      skipInstall: true,
      extract: async () => {},
      fetchDeps: {
        head: () => ({ ok: false }),
        assertRoom: () => ({ ok: true }),
        timers: { set: () => 1, clear: () => {} },
        transfer: async (ctx: { source: { host: string }; part: string }) => {
          asked.push(ctx.source.host);
          if (ctx.source.host === "github.com") throw new Error("HTTP 502");
          writeFileSync(ctx.part, ZIP);
        },
      },
    });
    expect(ok).toBe(true);
    expect(asked[0]).toBe("github.com");
    expect(asked.at(-1)).toBe("cdn.npmmirror.com");
  });

  it("fails when every source hands over the wrong bytes", async () => {
    await expect(
      ensure.downloadResolvedRelease(VERSION, {
        sha256: SHA,
        skipInstall: true,
        extract: async () => {},
        fetchDeps: {
          head: () => ({ ok: false }),
          assertRoom: () => ({ ok: true }),
          timers: { set: () => 1, clear: () => {} },
          transfer: async (ctx: { part: string }) => writeFileSync(ctx.part, Buffer.from("PKnot")),
        },
      }),
    ).rejects.toThrow(/checksum mismatch/);
  });

  it("no longer carries a download loop of its own", () => {
    const source = readFileSync(require_.resolve("../../scripts/ensure-electron.cjs"), "utf8");
    expect(source).toContain("engine.fetchWithFallback(");
    expect(source).not.toContain("Readable.fromWeb(");
    expect(source).toContain("verifyArchiveDigest(archive");
  });
});

describe("an Electron binary that only timed out is kept, never deleted", () => {
  const timedOut = () => ({
    status: null,
    signal: "SIGTERM",
    stdout: "",
    stderr: "",
    error: Object.assign(new Error("spawnSync electron.exe ETIMEDOUT"), { code: "ETIMEDOUT" }),
  });
  it("a timeout or a spawn error is inconclusive; a crash or a wrong answer is not", () => {
    const at = (r: unknown) => ensure.verifyBinary({ isPresent: () => true, spawnSync: () => r });
    expect(at(timedOut())).toMatchObject({ present: true, runnable: false, inconclusive: true });
    expect(at({ status: null, error: { code: "EBUSY" } })).toMatchObject({ inconclusive: true });
    expect(at({ status: 1, stdout: "", stderr: "bad image" })).toMatchObject({
      runnable: false,
      inconclusive: false,
    });
    expect(at({ status: null, signal: "SIGSEGV", stdout: "" })).toMatchObject({
      inconclusive: false,
    });
    expect(at({ status: 0, stdout: "42.0.0" })).toMatchObject({
      runnable: true,
      inconclusive: false,
    });
  });
  it("ensureElectron keeps the binary and downloads nothing when the first start only timed out", async () => {
    const fs = require_("node:fs");
    const removed: string[] = [];
    const realRm = fs.rmSync;
    fs.rmSync = (target: string) => {
      removed.push(String(target));
    };
    const prevRun = process.env["FRIDAY_RUN_ID"];
    delete process.env["FRIDAY_RUN_ID"];
    try {
      const ok = await ensure.ensureElectron({
        probe: { isPresent: () => true, spawnSync: timedOut },
        engine: { fetchWithFallback: () => Promise.reject(new Error("no download expected")) },
      });
      expect(ok).toBe(true);
      expect(removed.filter((p) => /[\\/]dist$/.test(p))).toEqual([]);
    } finally {
      fs.rmSync = realRm;
      if (prevRun !== undefined) process.env["FRIDAY_RUN_ID"] = prevRun;
    }
  });
});
