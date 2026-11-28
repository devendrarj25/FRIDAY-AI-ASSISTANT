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
