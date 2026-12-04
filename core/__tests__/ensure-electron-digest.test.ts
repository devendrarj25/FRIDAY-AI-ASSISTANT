/**
 * The Electron archive is run on the owner's PC, so it is never accepted on its ZIP header alone: it must equal a
 * pinned hash (the checksums.json that ships with the electron package) or a published SHASUMS256.txt, from every host.
 */
import { afterEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const ensure = require_("../../scripts/ensure-electron.cjs");

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function fixture(pinned?: Record<string, string>) {
  const dir = mkdtempSync(path.join(tmpdir(), "friday-ee-"));
  dirs.push(dir);
  const archive = path.join(dir, "a.zip");
  writeFileSync(archive, Buffer.from("PK-archive-bytes"));
  const digest = createHash("sha256").update(Buffer.from("PK-archive-bytes")).digest("hex");
  if (pinned) writeFileSync(path.join(dir, "checksums.json"), JSON.stringify(pinned));
  return { dir, archive, digest };
}

describe("archive digest policy", () => {
  it("refuses an archive with no pinned hash and no published list, from any host", () => {
    const { dir, archive } = fixture();
    expect(() =>
      ensure.verifyArchiveDigest(archive, { version: "1.2.3", published: null, electronDir: dir }),
    ).toThrow(/no pinned or published SHA-256/);
  });

  it("accepts an archive that equals the pinned hash even when no list was readable", () => {
    const probe = fixture();
    const name = ensure.archiveName("1.2.3");
    const { dir, archive, digest } = fixture({ [name]: probe.digest });
    expect(
      ensure.verifyArchiveDigest(archive, { version: "1.2.3", published: null, electronDir: dir }),
    ).toEqual({ expected: digest, source: "pinned" });
  });

  it("pinned hash wins: a published list that disagrees cannot make a different file pass", () => {
    const name = ensure.archiveName("1.2.3");
    const { dir, archive } = fixture({ [name]: "a".repeat(64) });
    expect(() =>
      ensure.verifyArchiveDigest(archive, {
        version: "1.2.3",
        published: createHash("sha256").update("PK-archive-bytes").digest("hex"),
        electronDir: dir,
      }),
    ).toThrow(/SHA-256 mismatch/);
  });

  it("accepts a published hash that matches when the package pins no hash for this version", () => {
    const { dir, archive, digest } = fixture({});
    expect(
      ensure.verifyArchiveDigest(archive, {
        version: "1.2.3",
        published: digest,
        electronDir: dir,
      }),
    ).toEqual({ expected: digest, source: "published" });
  });

  it("the download path no longer falls back to a ZIP-and-run check (source)", () => {
    const src = require_("node:fs").readFileSync(
      path.resolve(__dirname, "../../scripts/ensure-electron.cjs"),
      "utf8",
    );
    expect(src).not.toContain("ZIP and run checks only");
    expect(src).toContain("verifyArchiveDigest(archive");
  });
});

describe("the published hash comes from the official GitHub list only", () => {
  const VERSION = "1.2.3";
  const hash = "b".repeat(64);
  const listFor = (h: string) => `${h} *${ensure.archiveName(VERSION)}\n`;
  const fakeFetch = (githubOk: boolean) => {
    const asked: string[] = [];
    const fetchFn = async (url: string) => {
      asked.push(url);
      const official = url.startsWith("https://github.com/electron/electron/");
      if (official && !githubOk) return { ok: false, text: async () => "" };
      return { ok: true, text: async () => listFor(official ? hash : "c".repeat(64)) };
    };
    return { asked, fetchFn };
  };

  it("takes the hash of the GitHub SHASUMS256.txt", async () => {
    const { asked, fetchFn } = fakeFetch(true);
    expect(await ensure.expectedSha256(VERSION, fetchFn, undefined)).toBe(hash);
    expect(asked.every((url) => url.startsWith("https://github.com/electron/electron/"))).toBe(
      true,
    );
  });

  it("never accepts the SHASUMS256.txt of a mirror when GitHub's list is unreachable", async () => {
    const { asked, fetchFn } = fakeFetch(false);
    expect(await ensure.expectedSha256(VERSION, fetchFn, undefined)).toBeNull();
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.every((url) => url.startsWith("https://github.com/electron/electron/"))).toBe(
      true,
    );
  });
});
