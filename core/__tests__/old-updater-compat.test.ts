/**
 * An installed FRIDAY of 1.2.5.7 or earlier updates itself with ITS OWN updater code, which cannot be changed any more.
 * The new release has to stay readable and runnable by it: the asset it picks, the checksum list it reads, the silent
 * command line it starts Setup with. The old behaviour is written down here as constants (copied from tag v1.2.5.7:
 * electron/update-safety.cjs installerLaunch, electron/github-sync.cjs installerAsset and expectedChecksum); a later
 * change to installer.nsh, the asset names or the release manifest that would strand every old install fails here.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");
const nsh = read("installer/build/installer.nsh").replace(/\r\n/g, "\n");
const safety = require_(path.join(root, "electron/update-safety.cjs"));
const sync = require_(path.join(root, "electron/github-sync.cjs"));
const engine = require_(path.join(root, "scripts/release-engine.cjs"));

/** The command of the 1.2.5.7 updater: no /D=, no batch file, the reopen on any error. */
const OLD_SILENT_ARGS = ["/S", "--updated", "--force-run"];
const oldLaunchLine = (file: string, appExe: string) =>
  `"start "" /wait "${file}" ${OLD_SILENT_ARGS.join(" ")} || start "" "${appExe}""`;

/** installerAsset of 1.2.5.7, as it was. */
function oldInstallerAsset(assets: Array<{ name: string }>, { portable = false } = {}) {
  const score = (name = "") => {
    const n = String(name).toLowerCase();
    if (!n.endsWith(".exe")) return 0;
    if (n.includes("setup")) return portable ? 0 : 3;
    if (n.includes("portable")) return portable ? 3 : 2;
    return portable ? 0 : 1;
  };
  return (
    assets
      .map((a) => ({ ...a, score: score(a.name) }))
      .filter((a) => a.score > 0)
      .sort((a, b) => b.score - a.score)[0] || null
  );
}
/** expectedChecksum of 1.2.5.7: the sha256 of the asset's row in friday-update.json. */
const oldExpectedChecksum = (
  manifest: { assets?: Array<{ name: string; sha256?: string }> } | null,
  name: string,
) => (manifest?.assets || []).find((a) => a.name === name)?.sha256 || null;

describe("the silent launch of an old FRIDAY is still accepted by the new Setup", () => {
  it("the old command line and the new one pass Setup the same switches", () => {
    expect(safety.SILENT_UPDATE_ARGS).toEqual(OLD_SILENT_ARGS);
    const line = oldLaunchLine("C:\\u\\FRIDAY-Setup-1.2.5.8.exe", "D:\\FRIDAY\\App\\FRIDAY.exe");
    expect(line).toContain("/S --updated --force-run");
    expect(line).not.toContain("/D=");
  });

  it("without /D= a silent update finds the data folder from the registry, in the order the old updater relied on", () => {
    const init = nsh.slice(nsh.indexOf("!macro customInit"));
    // --updated is what makes it an update: no downgrade or folder question is asked of a silent run.
    expect(init.slice(0, 400)).toContain("${isUpdated}");
    const branch = init.slice(init.indexOf('${Else}\n    StrCpy $FridayRoot ""'));
    const workspace = branch.indexOf(
      'ReadRegStr $FridayRoot HKCU "Software\\FRIDAY" "WorkspacePath"',
    );
    const location = branch.indexOf("!insertmacro FridayRootFromInstallLocation");
    const fallback = branch.indexOf('StrCpy $FridayRoot "$PROFILE\\${FRIDAY_DEFAULT_ROOT_NAME}"');
    expect(workspace).toBeGreaterThan(0);
    expect(location).toBeGreaterThan(workspace);
    expect(fallback).toBeGreaterThan(location);
    // InstallLocation is <root>\App for an installed FRIDAY: the macro turns it back into <root>.
    const macro = nsh.slice(nsh.indexOf("!macro FridayRootFromInstallLocation"));
    expect(macro.slice(0, 900)).toContain('"InstallLocation"');
    expect(macro.slice(0, 1500)).toContain("${FRIDAY_APP_DIR}");
  });

  it("the downgrade guard leaves an update by an old FRIDAY to that FRIDAY's own refusal", () => {
    expect(nsh).toContain("The app's own update (--updated) is not asked");
  });
});

describe("what the new release publishes is still read by the old updater", () => {
  const names = ["FRIDAY-Setup-1.2.5.8.exe", "FRIDAY-Portable-1.2.5.8.exe"];

  it("the electron-builder artifact names still carry Setup and Portable, so the 1.2.5.7 asset choice lands on the right file", () => {
    const yaml = read("electron-builder.yml");
    expect(yaml).toContain("artifactName: FRIDAY-Setup-${version}.exe");
    expect(yaml).toContain("artifactName: FRIDAY-Portable-${version}.exe");
    const assets = [
      { name: "latest.yml" },
      ...names.map((name) => ({ name })),
      { name: "FRIDAY-Setup-1.2.5.8.exe.blockmap" },
    ];
    expect(oldInstallerAsset(assets)?.name).toBe("FRIDAY-Setup-1.2.5.8.exe");
    expect(oldInstallerAsset(assets, { portable: true })?.name).toBe("FRIDAY-Portable-1.2.5.8.exe");
    // The new choice agrees on every release that has both files.
    expect(sync.installerAsset(assets)?.name).toBe(oldInstallerAsset(assets)?.name);
    expect(sync.installerAsset(assets, { portable: true })?.name).toBe(
      oldInstallerAsset(assets, { portable: true })?.name,
    );
  });

  it("friday-update.json from the current release engine still lists assets[].name and assets[].sha256 for the old reader", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-compat-"));
    try {
      for (const name of [...names, "FRIDAY-Setup-1.2.5.8.exe.blockmap", "latest.yml"]) {
        fs.writeFileSync(path.join(dir, name), `body of ${name}`);
      }
      const res = path.join(dir, "win-unpacked", "resources");
      fs.mkdirSync(res, { recursive: true });
      fs.writeFileSync(path.join(res, "builtins.json"), '{"builtins":[]}');
      const built = require_(path.join(root, "scripts/release-manifest.cjs")).build({
        version: "1.2.5.8",
        releaseDir: dir,
        outDir: dir,
        syncLatest: false,
        resourcesDir: res,
        caller: "release",
        commit: null,
        env: {},
      });
      const written = JSON.parse(fs.readFileSync(path.join(dir, "friday-update.json"), "utf8"));
      for (const manifest of [built, written]) {
        for (const name of names) {
          const sha = oldExpectedChecksum(manifest, name);
          expect(sha, name).toMatch(/^[0-9a-f]{64}$/);
        }
      }
      // The new reader takes the same value from the same file.
      expect(sync.checksumInfo(written, names[0]).sha256).toBe(
        oldExpectedChecksum(written, names[0]!),
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("tags order the way the old updater expects: a later four-part build is newer, a test build sorts below its release", () => {
    expect(engine.compareBuilds("v1.2.5.8", "1.2.5.7")).toBeGreaterThan(0);
    expect(engine.compareBuilds("1.2.5.8-test.2", "1.2.5.8")).toBeLessThan(0);
    expect(engine.compareBuilds("1.2.5.8-test.2", "1.2.5.8-test.1")).toBeGreaterThan(0);
  });
});
