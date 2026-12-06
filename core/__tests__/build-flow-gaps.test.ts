/**
 * Build-flow gaps: a failed copy into the FRIDAY folder is shown, the size floor and the packs are measured against the
 * resolved toolchain record, the pack table prints once, verify-boot in a build boots only the packaged app, installers
 * are hashed in a stream, and signing keeps the PFX password off the command line.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const pipeline = require_(path.join(root, "scripts/build-pipeline.cjs"));
const place = require_(path.join(root, "scripts/place-build.cjs"));
const sign = require_(path.join(root, "scripts/no-sign.cjs"));
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");
const whole = pipeline.parseArgs(["node", "x", "--caller", "cmd"]);
const noFiles = { readdirSync: () => [], statSync: () => ({ size: 0 }), existsSync: () => false };
const summary = (placed: object) =>
  pipeline
    .readySummary(
      whole,
      { ok: true, phases: [{ name: "package", status: "ok", detail: "done" }, placed] },
      root,
      noFiles,
      { env: { FRIDAY_COLUMNS: "80" } },
    )
    .join("\n");

describe("B1 a failed placement is a notice", () => {
  it("lists it under CHECKS AND TESTS and NOTICES LEFT, and keeps the green build", () => {
    const row = place.rowFor({ status: "failed", reason: "sha256 mismatch for FRIDAY-Setup.exe" });
    expect(row.notice).toBe(true);
    const text = summary(row);
    expect(text).toMatch(/NOTICE\s+Copy to the FRIDAY folder/);
    expect(text).toMatch(/NOTICES LEFT[\s\S]*Copy to the FRIDAY[\s\S]*sha256 mismatch/);
    expect(text).toContain("FRIDAY BUILD READY");
    expect(text).toMatch(/1 (item|notice)/i);
  });
  it("an intended skip (CI, FRIDAY_PLACE_BUILD=0) shows no row and no item", () => {
    for (const reason of place.INTENDED_SKIPS) {
      const row = place.rowFor({ status: "skipped", reason });
      expect(row.notice).toBeUndefined();
      const text = summary(row);
      expect(text).not.toMatch(/Copy to the FRIDAY folder/);
      expect(text).toContain("Every check passed.");
    }
  });
  it("a missing bundle is a notice too", () => {
    expect(
      place.rowFor({ status: "skipped", reason: "no valid friday-bundle.json in release" }).notice,
    ).toBe(true);
  });
  it("closes the run record after the copy and records the notice", () => {
    const marks: unknown[][] = [];
    const state = {
      currentRunId: () => "build-abcdef",
      mark: (...args: unknown[]) => marks.push(args),
      done: () => true,
    };
    pipeline.closeRunState({ caller: "cmd" }, { ok: true }, {}, state, {
      name: "placed",
      notice: true,
      detail: "not placed (locked)",
    });
    expect(marks[0]![1]).toMatchObject({ state: "done", notice: "not placed (locked)" });
    const main = read("scripts/build-pipeline.cjs");
    const body = main.slice(main.indexOf("async function main()"));
    expect(body.indexOf("placedRow(")).toBeLessThan(body.indexOf("closeRunState("));
  });
});

describe("B2 the floor and the packs come from the resolved record", () => {
  it("an unresolved manifest has floor 0, the resolved one does not", () => {
    const raw = pipeline.resolvedManifest(root, {
      home: path.join(os.tmpdir(), "friday-no-record"),
    });
    expect(pipeline.installerBounds(raw).floor).toBe(0);
    const manifest = JSON.parse(read("config/toolchain-manifest.json"));
    const record = { schema: 1, packs: {} as Record<string, unknown> };
    for (const pack of manifest.packs.filter((p: { tier: string }) => p.tier === "bundled"))
      record.packs[pack.id] = {
        version: "1",
        url: "https://x",
        sha256: "a".repeat(64),
        bytes: 1000,
      };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-rec-"));
    try {
      const file = path.join(dir, "release/win-unpacked/resources/toolchain/toolchain-packs.json");
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(record));
      fs.mkdirSync(path.join(dir, "config"), { recursive: true });
      fs.copyFileSync(
        path.join(root, "config/toolchain-manifest.json"),
        path.join(dir, "config/toolchain-manifest.json"),
      );
      expect(pipeline.installerBounds(pipeline.resolvedManifest(dir)).floor).toBeGreaterThan(0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  it("the verify phase uses the resolved manifest, checks the SHA-256 and refuses a record without sizes", () => {
    const source = read("scripts/build-pipeline.cjs");
    const phase = source.slice(
      source.indexOf('if (phase === "verify-artifacts")'),
      source.indexOf('if (phase === "verify-boot")'),
    );
    expect(phase).toContain("resolvedManifest(root)");
    expect(phase).toContain("checkSha: true");
    expect(phase).toContain("no pack sizes");
  });
  it("a pack.bin with a different SHA-256 is refused", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-sha-"));
    try {
      const body = Buffer.from("pack body");
      const want = crypto.createHash("sha256").update(body).digest("hex");
      fs.mkdirSync(path.join(dir, "toolchain", "p1"), { recursive: true });
      fs.writeFileSync(path.join(dir, "toolchain", "p1", "pack.bin"), Buffer.from("pack bodz"));
      const plan = { packs: [{ id: "p1", dest: "toolchain", bytes: body.length, sha256: want }] };
      const problems = pipeline.packLayoutProblems({
        resourcesDir: dir,
        plan,
        manifest: {},
        checkSha: true,
      });
      expect(problems.join("\n")).toMatch(/p1\/pack\.bin has SHA-256/);
      fs.writeFileSync(path.join(dir, "toolchain", "p1", "pack.bin"), body);
      expect(
        pipeline.packLayoutProblems({ resourcesDir: dir, plan, manifest: {}, checkSha: true }),
      ).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("B4 the pack rows are shown once", () => {
  it("only electron-builder's context clears the marker, not phase 3", () => {
    expect(read("scripts/build-pipeline.cjs")).not.toContain("final: true");
    expect(read("scripts/stage-toolchain.cjs")).toMatch(
      /options\.packager \|\| options\.appOutDir/,
    );
  });
});

describe("B5 verify-boot in a build", () => {
  it("boots only the packaged app, repairs nothing and does not claim a skipped stage", () => {
    expect(read("scripts/build-pipeline.cjs")).toContain('["--packaged", "--no-repair"]');
    const boot = read("scripts/verify-boot.cjs");
    expect(boot).toContain("packagedOnly");
    expect(boot).not.toMatch(/SKIP[^\n]*\n\s*return null/);
    expect(boot).toContain("not run:");
  });
});

describe("B6 signing", () => {
  it("never puts the password on a command line and tries three time servers", () => {
    const args = sign.signArgs({
      thumbprint: "A".repeat(40),
      timestamp: sign.TIMESTAMP_URLS[0],
      target: "x.exe",
    });
    expect(args).not.toContain("/p");
    expect(args).toContain("/sha1");
    expect(sign.TIMESTAMP_URLS).toHaveLength(3);
    expect(read("scripts/no-sign.cjs")).not.toMatch(/"\/p"/);
    const ps = read("scripts/sign-windows.ps1");
    expect(ps).not.toContain('"/p"');
    for (const url of sign.TIMESTAMP_URLS.slice(1)) expect(ps).toContain(url);
    expect(ps).toContain("${env:ProgramFiles}");
  });
  it("falls through to the next time server", () => {
    const tried: string[] = [];
    const run = (_exe: string, args: string[]) => {
      tried.push(args[args.indexOf("/tr") + 1]!);
      if (tried.length < 3) throw new Error("down");
    };
    const used = sign.signWithTimestamps("signtool", { pfx: "a.pfx", target: "x.exe" }, run);
    expect(tried).toEqual(sign.TIMESTAMP_URLS);
    expect(used).toBe(sign.TIMESTAMP_URLS[2]);
  });
  it("imports the PFX with the password in the child environment only", () => {
    let seen: { args: string[]; env: Record<string, string> } | null = null;
    const thumb = "B".repeat(40);
    const out = sign.importPfx(
      "c.pfx",
      "s3cret",
      (_c: string, args: string[], o: { env: Record<string, string> }) => {
        seen = { args, env: o.env };
        return `${thumb}\n`;
      },
      {},
    );
    expect(out).toBe(thumb);
    expect(seen!.args.join(" ")).not.toContain("s3cret");
    expect(seen!.env["FRIDAY_PFX_PASSWORD"]).toBe("s3cret");
  });
});

describe("B7 hashing is streamed", () => {
  it("verify-build and verify-update-path stream, and name an oversized asset before hashing", () => {
    for (const file of ["scripts/verify-build.cjs", "scripts/verify-update-path.cjs"])
      expect(read(file)).toContain("sha256OfFile");
    expect(read("scripts/verify-update-path.cjs")).not.toMatch(/update\(fs\.readFileSync/);
    expect(read("scripts/verify-build.cjs")).not.toMatch(/update\(fs\.readFileSync\(file\)/);
    const build = read("scripts/verify-build.cjs");
    expect(build.indexOf("GITHUB_ASSET_LIMIT")).toBeLessThan(
      build.indexOf("sha256OfFile(fs, file)"),
    );
  });
});

describe("WF docs", () => {
  it("states the 8 GB floor, the private-runner need and the hosted reuse of tools", () => {
    const doc = read("docs/FRIDAY_GITHUB_ACTIONS.md");
    expect(doc).toContain("Windows 11 (every edition) and 8 GB of memory");
    expect(doc).toContain("a private one needs a larger runner label");
    expect(doc).not.toContain("16 GB of memory");
    expect(doc).toContain("a tool the image already has");
  });
});
