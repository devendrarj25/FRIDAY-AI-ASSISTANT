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
