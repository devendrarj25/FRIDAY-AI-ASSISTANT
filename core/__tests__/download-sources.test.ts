/**
 * The download sources the CMD build and the Install Manager rely on stay consistent.
 * No network: this pins the facts that went wrong before (a winget ID that does not exist, a release pin that was
 * deleted upstream, a winget exit code that was read as success, a pin kept in two places that drifted apart).
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const root = path.resolve(__dirname, "..", "..");
const read = (p: string) => readFileSync(path.join(root, p), "utf8");

describe("download sources", () => {
  const toolchain = require("../../electron/toolchain.cjs");
  const alt = require("../../electron/alt-package-managers.cjs");
  const tools: Array<Record<string, any>> = toolchain.TOOLS ?? toolchain.tools ?? [];

  it("does not name winget packages that winget-pkgs does not have", () => {
    const wingetIds = tools.map((t) => String(t["winget"] || "")).filter(Boolean);
    expect(wingetIds).not.toContain("Gradle.Gradle");
    expect(wingetIds).not.toContain("Apache.Maven");
  });

  it("keeps Gradle and Maven installable through Chocolatey and Scoop", () => {
    for (const name of ["Gradle", "Maven"]) {
      const tool = tools.find((t) => t["id"] === name);
      expect(tool, name).toBeTruthy();
      const managers = alt.managersFor(name);
      expect(managers.length, name).toBeGreaterThan(0);
    }
  });

  it("names KoboldCpp once in the toolchain and in the runner list, both reading the same repository, with no pin", () => {
    const config = JSON.parse(read("config/local-runners.json"));
    const runner = config.runners.find((r: { id: string }) => r.id === "koboldcpp");
    const row = tools.find((t) => t["id"] === "KoboldCpp");
    expect(runner, "runner").toBeTruthy();
    expect(row, "toolchain row").toBeTruthy();
    // one repository in the runner choice, its source spec and the toolchain row's own release feed
    const repo = "LostRuins/koboldcpp";
    expect(runner.release.repo).toBe(repo);
    expect(runner.source.sources[0]).toMatchObject({ kind: "github-releases", repo });
    expect(row!["latest"]).toMatchObject({ kind: "github", ref: repo });
    // the row asks the runner's resolver; neither file writes a release tag, address or digest of it
    expect(row!["pinRunner"]).toBe("koboldcpp");
    expect(row!["installerUrl"]).toBeUndefined();
    expect(row!["sha256"]).toBeUndefined();
    for (const key of ["tag", "url", "bytes", "sha256"])
      expect(runner.release[key], key).toBeNull();
    const text = `${JSON.stringify(runner)}\n${read("electron/toolchain.cjs")}`;
    expect(text).not.toMatch(/koboldcpp\/releases\/download\/v[\d.]+\/koboldcpp\.exe/);
    expect(text).not.toContain("download/v1.123/");
  });

  it("does not read winget's 'no package found' code as success in the Windows setup", () => {
    const ps1 = read("scripts/setup-windows.ps1");
    const fn = ps1.slice(
      ps1.indexOf("function Install-WingetPackage"),
      ps1.indexOf("# ----", ps1.indexOf("function Install-WingetPackage")),
    );
    expect(fn).toMatch(/-eq -1978335212[\s\S]*throw/);
    expect(fn).not.toMatch(/-ne -1978335212/);
    expect(ps1).toContain("Git-*-64-bit.exe");
  });

  it("takes get-pip from the resolver's record of an immutable commit, never the rolling URL", () => {
    // bootstrap.pypa.io/get-pip.py changes with every pip release, so a SHA-256 pinned to it breaks the build
    // (PR Validation package-windows, 2026-11-03). The manifest names the pack and its source row only: the commit
    // address, size and SHA-256 are what the build resolves and records (cache/toolchain-packs.json).
    const manifest = JSON.parse(read("config/toolchain-manifest.json"));
    const entry = (manifest.packs as Array<Record<string, unknown>>).find(
      (t) => t["id"] === "get-pip",
    );
    expect(entry, "get-pip pack").toBeTruthy();
    expect(entry!["sourceRow"]).toBe("FRIDAY pip bootstrap");
    for (const key of ["url", "mirrors", "sha256", "bytes", "version"])
      expect(entry, key).not.toHaveProperty(key);
    expect(JSON.stringify(manifest)).not.toContain("bootstrap.pypa.io");
    expect(JSON.stringify(manifest)).not.toMatch(/get-pip\/[0-9a-f]{40}/);
    const pip = tools.find((t) => t["id"] === "FRIDAY pip bootstrap");
    expect(pip, "toolchain.cjs must name the same pack").toBeTruthy();
    expect(pip!["packId"]).toBe("get-pip");
    expect(pip!["installerUrl"]).toBeUndefined();
    expect(pip!["sha256"]).toBeUndefined();
    expect(pip!["needBytes"]).toBeUndefined();
  });
});
