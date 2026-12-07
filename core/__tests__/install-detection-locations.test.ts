/**
 * What setup installs is what every later scan finds: one description of where a tool lives (config/agent-toolkit.json,
 * overlaid on the catalog rows), a program that exists counts as installed and a package-list line alone does not, the
 * install record matches the files on disk, and PATH is made current in one place before probing. Fixtures only (an
 * injected `exists`, temp folders); nothing here starts a process or reads the real PC. Windows behaviour is unverified.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const toolchain = require_(path.join(root, "electron/toolchain.cjs"));
const managedPath = require_(path.join(root, "electron/managed-path.cjs"));
const managedInstall = require_(path.join(root, "electron/managed-install.cjs"));
const winPath = require_(path.join(root, "electron/windows-path.cjs"));
const pinResolver = require_(path.join(root, "electron/pin-resolver.cjs"));
const scriptsWinPath = require_(path.join(root, "scripts/win-path.cjs"));

const tmp = () => mkdtempSync(path.join(tmpdir(), "friday-detect-"));
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const winEnv = {
  ProgramFiles: "C:\\Program Files",
  ProgramW6432: "C:\\Program Files",
  LOCALAPPDATA: "C:\\Users\\o\\AppData\\Local",
};

describe("the toolkit record is the one description of where a tool lives", () => {
  it("overlays archiveBin, fallbackBins and programRequired on the catalog rows (extension rows have none of their own)", () => {
    toolchain.syncExtensions("");
    const tectonic = toolchain.toolById("Tectonic");
    const qpdf = toolchain.toolById("qpdf");
    expect(tectonic.archiveBin).toBe("tectonic.exe");
    expect(tectonic.programRequired).toBe(true);
    // a `{version}` of the archive layout is found as a wildcard, as the marker writer does after unpacking
    expect(qpdf.archiveBin).toBe("qpdf-*-msvc64/bin/qpdf.exe");
    const office = toolchain.toolById("LibreOffice");
    expect(office.archiveBin).toBeUndefined();
    expect(office.programRequired).toBe(true);
  });

  it("LibreOffice is looked for in every Program Files folder, with every launcher, unresolved variables dropped", () => {
    const where = toolchain.toolkitLocations(
      { id: "LibreOffice" },
      { env: winEnv, platform: "win32" },
    );
    expect(where.probeNames).toEqual(["soffice.exe", "soffice.com"]);
    expect(where.fallbackBins).toContain("C:\\Program Files\\LibreOffice\\program\\soffice.exe");
    expect(where.fallbackBins).toContain("C:\\Program Files\\LibreOffice\\program\\soffice.com");
    // %ProgramFiles(x86)% and the per-user folder are not set in this env: no relative path is made of them
    expect(where.fallbackBins.every((f: string) => /^[A-Z]:\\/.test(f))).toBe(true);
    expect(where.fallbackBins.some((f: string) => f.includes("\0"))).toBe(false);
  });

  it("a toolkit entry is found without the app: the marker first, then the record's folders, then winget's", () => {
    const entry = { id: "qpdf", probe: { cmd: ["qpdf"] }, install: { winget: "QPDF.QPDF" } };
    const env = { ...winEnv, LOCALAPPDATA: path.join(tmpdir(), "u", "AppData", "Local") };
    const links = path.join(env.LOCALAPPDATA, "Microsoft", "WinGet", "Links");
    const there = new Set([path.join(links, "qpdf.exe")]);
    const found = toolchain.findToolkitProgram(entry, {
      env,
      exists: (file: string) => there.has(file),
    });
    expect(found).toBe(path.join(links, "qpdf.exe"));
    expect(toolchain.findToolkitProgram(entry, { env, exists: () => false })).toBeNull();
  });

  it("a winget zip package is found in its package folder, below its bin folder", () => {
    const local = path.join(tmpdir(), "u", "AppData", "Local");
    const pkg = path.join(
      local,
      "Microsoft",
      "WinGet",
      "Packages",
      "QPDF.QPDF_Microsoft.Winget.Source_8w",
    );
    const sub = path.join(pkg, "qpdf-12.3.2-msvc64");
    const exe = path.join(sub, "bin", "qpdf.exe");
    const found = toolchain.locateInstalledProgram(
      { id: "qpdf", cmd: "qpdf", winget: "QPDF.QPDF", probeNames: ["qpdf.exe"] },
      {
        env: { LOCALAPPDATA: local },
        exists: (file: string) => file === exe,
        readdir: (dir: string) =>
          dir.endsWith("Packages")
            ? ["QPDF.QPDF_Microsoft.Winget.Source_8w", "Other.Tool_x"]
            : dir === pkg
              ? ["qpdf-12.3.2-msvc64"]
              : [],
      },
    );
    expect(found).toBe(exe);
  });
});

describe("a scan finds what the job installed", () => {
  it("a Tectonic unpacked under runtime\\Tectonic is installed for the static catalog row, and its folder is on PATH", async () => {
    const dir = tmp();
    try {
      toolchain.syncExtensions("");
      mkdirSync(path.join(dir, "runtime", "Tectonic"), { recursive: true });
      writeFileSync(path.join(dir, "runtime", "Tectonic", "tectonic.exe"), "bin");
      managedInstall.writeMarker(
        dir,
        { id: "Tectonic", archiveBin: "tectonic.exe" },
        { version: "0.15.0" },
      );
      const row = toolchain.toolById("Tectonic");
      const got = await toolchain.probeTool(row, new Map(), "", dir);
      expect(got.installed).toBe(true);
      expect(got.version).toBe("0.15.0");
      expect(got.path).toBe(path.join(dir, "runtime", "Tectonic", "tectonic.exe"));
      expect(managedPath.managedBinDirs(dir, [row])).toEqual([
        path.join(dir, "runtime", "Tectonic"),
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a winget package-list line alone is not 'installed' for a tool that needs a program", async () => {
    toolchain.syncExtensions("");
    const row = { ...toolchain.toolById("qpdf"), cmd: "no-such-program-qpdf" };
    const listing = "Name Id Version\nqpdf QPDF.QPDF 12.3.2 winget\n";
    const got = await toolchain.probeTool(row, new Map(), listing, "");
    expect(got.installed).toBe(false);
    expect(got.status).toBe("Missing");
    expect(got.note).toMatch(/package is listed, but its program was not found/);
    expect(toolchain.jobSucceeded(0, "install", got)).toBe(false);
  });

  it("a row that names no program (presence by the package list) keeps the old reading", async () => {
    const row = {
      id: "X",
      category: "c",
      cmd: "no-such-program-x",
      winget: "Pub.X",
      source: "s",
      url: "u",
    };
    const got = await toolchain.probeTool(row, new Map(), "X Pub.X 1.2.3 winget\n", "");
    expect(got.installed).toBe(true);
  });

  it("a located program is installed even when --version prints nothing (a GUI launcher)", async () => {
    const dir = tmp();
    try {
      const exe = path.join(dir, "soffice");
      writeFileSync(exe, "");
      const row = {
        id: "Office",
        category: "c",
        cmd: exe,
        args: ["--version"],
        programRequired: true,
        source: "s",
        url: "u",
      };
      const got = await toolchain.probeTool(row, new Map(), "", "");
      expect(got.installed).toBe(true);
      expect(got.status).toBe("Ready");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a winget-placed program is recorded once with its full path and is read back before PATH", async () => {
    const dir = tmp();
    const other = tmp();
    try {
      const exe = path.join(other, "soffice.exe");
      writeFileSync(exe, "office");
      const row = { id: "LibreOffice", programRequired: true };
      managedInstall.writeMarker(dir, row, { version: "25.8.3", bin: exe, source: "winget" });
      const found = managedInstall.installedBin(dir, row);
      expect(found.bin).toBe(exe);
      expect(found.marker.source).toBe("winget");
      // not hash-pinned: a package manager may replace it, so the check never calls it 'differs'
      expect(found.marker.binSha256).toBeUndefined();
      expect(managedInstall.verifyBin(dir, row)).toEqual({ ok: true, managed: false });
      // the file going away makes the record stale, not a false 'installed'
      rmSync(exe);
      expect(managedInstall.installedBin(dir, row)).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(other, { recursive: true, force: true });
    }
  });
});

describe("the install record matches the files on disk", () => {
  it("records the program's own digest beside the download's, and reuses on the next run", () => {
    const dir = tmp();
    try {
      const tool = {
        id: "Tectonic",
        archiveBin: "tectonic.exe",
        resolvedPin: { digestSource: "official" },
      };
      mkdirSync(path.join(dir, "runtime", "Tectonic"), { recursive: true });
      writeFileSync(path.join(dir, "runtime", "Tectonic", "tectonic.exe"), "exe bytes");
      managedInstall.writeMarker(dir, tool, { version: "0.15.0" });
      mkdirSync(path.join(dir, "installer"), { recursive: true });
      const zip = path.join(dir, "installer", "tectonic.zip");
      writeFileSync(zip, "zip bytes");
      toolchain.recordResolvedInstall(
        { ...tool, releaseTag: "0.15.0" },
        zip,
        "https://github.com/x/y/z.zip",
        dir,
      );
      const stamp = pinResolver.stampOf("Tectonic", { root: dir });
      expect(stamp.sha256).toBe(sha("zip bytes"));
      expect(stamp.path).toBe(zip);
      expect(stamp.binSha256).toBe(sha("exe bytes"));
      expect(stamp.binPath).toBe(path.join(dir, "runtime", "Tectonic", "tectonic.exe"));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("an old record (the zip's digest only) is completed once from a verified marker", () => {
    const dir = tmp();
    try {
      const tool = { id: "Tectonic", archiveBin: "tectonic.exe" };
      mkdirSync(path.join(dir, "runtime", "Tectonic"), { recursive: true });
      writeFileSync(path.join(dir, "runtime", "Tectonic", "tectonic.exe"), "exe bytes");
      managedInstall.writeMarker(dir, tool, { version: "0.15.0" });
      pinResolver.recordInstall(
        "Tectonic",
        { version: "0.15.0", sha256: sha("zip bytes"), path: path.join(dir, "installer", "t.zip") },
        { root: dir },
      );
      const copy = managedInstall.installedBin(dir, tool);
      toolchain.upgradeArchiveStamp(tool, copy, dir);
      const stamp = pinResolver.stampOf("Tectonic", { root: dir });
      expect(stamp.binSha256).toBe(sha("exe bytes"));
      expect(stamp.sha256).toBe(sha("zip bytes"));
      // a program that no longer verifies is not vouched for
      writeFileSync(path.join(dir, "runtime", "Tectonic", "tectonic.exe"), "changed");
      pinResolver.recordInstall(
        "Other",
        { version: "1.0.0", sha256: sha("z"), path: "p" },
        { root: dir },
      );
      toolchain.upgradeArchiveStamp({ id: "Other", archiveBin: "o.exe" }, copy, dir);
      expect(pinResolver.stampOf("Other", { root: dir }).binSha256).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("recordInstall keeps a program digest only when it is a SHA-256 with a path", () => {
    const dir = tmp();
    try {
      pinResolver.recordInstall(
        "T",
        { version: "1.0.0", sha256: sha("a"), path: "p", binSha256: "nothex", binPath: "q" },
        { root: dir },
      );
      expect(pinResolver.stampOf("T", { root: dir }).binSha256).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("PATH is made current in one place, before probing", () => {
  it("one implementation: the script's win-path is the electron module", () => {
    expect(scriptsWinPath.mergePaths).toBe(winPath.mergePaths);
    expect(scriptsWinPath.refreshWindowsPath).toBe(winPath.refreshWindowsPath);
    expect(scriptsWinPath.refreshProcessPath).toBe(winPath.refreshProcessPath);
  });

  it("registry PATH, then managed and machine folders that exist now, each folder once", () => {
    const dir = tmp();
    try {
      const env: Record<string, string> = { PATH: "C:\\Windows" };
      const seen: string[] = [];
      const managed = {
        applyManagedPath: (r: string, _t: unknown, e: Record<string, string>) => {
          seen.push(`${r}|${e["PATH"]}`);
          e["PATH"] = `${e["PATH"]};C:\\Program Files\\LibreOffice\\program`;
          return { dirs: ["C:\\Program Files\\LibreOffice\\program"], changed: true };
        },
      };
      const got = winPath.refreshProcessPath({
        root: dir,
        env,
        platform: "win32",
        fresh: "C:\\Windows;C:\\Users\\o\\AppData\\Local\\Microsoft\\WinGet\\Links",
        managed,
      });
      // the registry was merged BEFORE the managed folders were applied
      expect(seen[0]).toContain("WinGet\\Links");
      expect(env["PATH"]).toBe(
        "C:\\Windows;C:\\Users\\o\\AppData\\Local\\Microsoft\\WinGet\\Links;C:\\Program Files\\LibreOffice\\program",
      );
      expect(got).toMatchObject({ registry: true, changed: true });
      // off Windows nothing is read from the registry
      const unixPath = ["", "usr", "bin"].join("/");
      const linux: Record<string, string> = { PATH: unixPath };
      expect(
        winPath.refreshProcessPath({ root: "", env: linux, platform: "linux", fresh: "C:\\x" })
          .registry,
      ).toBe(false);
      expect(linux["PATH"]).toBe(unixPath);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a program folder created after the first scan is on PATH at the next call, not the one after", () => {
    const dir = tmp();
    try {
      const env: Record<string, string> = { PATH: "C:\\Windows" };
      const created = new Set<string>();
      const exists = (d: string) => created.has(d);
      const tools = [{ id: "A", archiveBin: "bin/a.exe" }];
      const first = managedPath.applyManagedPath(dir, tools, env, { exists, platform: "win32" });
      expect(first.dirs).toEqual([]);
      const folder = path.join(dir, "runtime", "A", "bin");
      mkdirSync(folder, { recursive: true });
      writeFileSync(path.join(folder, "a.exe"), "x");
      const second = managedPath.applyManagedPath(dir, tools, env, { platform: "win32" });
      expect(second.dirs).toContain(folder);
      expect(env["PATH"]).toContain(folder);
      expect(existsSync(path.join(dir, "runtime", "managed-path.json"))).toBe(true);
      expect(
        JSON.parse(readFileSync(path.join(dir, "runtime", "managed-path.json"), "utf8")).dirs,
      ).toContain(folder);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the toolchain refresh reads the registry once, applies it, and never throws", async () => {
    const saved = process.env["PATH"];
    process.env["PATH"] = "C:\\Windows";
    try {
      let calls = 0;
      const exec = async () => {
        calls += 1;
        return Buffer.from("C:\\Windows;C:\\New\\Tool", "utf8").toString("base64");
      };
      expect(await toolchain.refreshProcessPath("", { exec, platformIsWin: true })).toBe(true);
      expect(process.env["PATH"]).toContain("C:\\New\\Tool");
      expect(calls).toBe(1);
      // a scan (not forced) within 20 s does not read the registry again
      await toolchain.refreshProcessPath("", { exec, platformIsWin: true, force: false });
      expect(calls).toBe(1);
      expect(
        await toolchain.refreshProcessPath("", {
          exec: async () => {
            throw new Error("boom");
          },
          platformIsWin: true,
        }),
      ).toBe(false);
    } finally {
      process.env["PATH"] = saved;
    }
  });

  it("%VAR% is read one way: an unset variable drops the folder, a set one is filled, winget package folders are listed", () => {
    expect(managedPath.expandEnv("%ProgramFiles%\\X", { ProgramFiles: "C:\\PF" })).toBe(
      "C:\\PF\\X",
    );
    expect(
      managedPath.toolkitProbeDirs(
        { probe: { dirs: ["%NOPE%\\LibreOffice", "%A%\\B"] } },
        { A: "C:" },
      ),
    ).toEqual(["C:\\B"]);
    const dirs = managedPath.wingetPackageFolders("QPDF.QPDF", "/l", (d: string) =>
      d.endsWith("Packages")
        ? ["QPDF.QPDF_x", "Nope_y"]
        : d.endsWith("QPDF.QPDF_x")
          ? ["qpdf-1"]
          : [],
    );
    expect(dirs).toEqual([
      path.join("/l", "Microsoft", "WinGet", "Packages", "QPDF.QPDF_x"),
      path.join("/l", "Microsoft", "WinGet", "Packages", "QPDF.QPDF_x", "qpdf-1"),
      path.join("/l", "Microsoft", "WinGet", "Packages", "QPDF.QPDF_x", "qpdf-1", "bin"),
    ]);
  });
});

describe("PHP: the official zip can be unpacked", () => {
  it("the row names the program inside the (flat) archive and gets a php.ini once", () => {
    const php = toolchain.toolById("PHP");
    expect(php.archiveBin).toBe("php.exe");
    const dir = tmp();
    try {
      mkdirSync(path.join(dir, "runtime", "PHP"), { recursive: true });
      writeFileSync(path.join(dir, "runtime", "PHP", "php.ini-development"), "dev");
      const said: string[] = [];
      return toolchain
        .runPostInstall(php, "install", (l: string) => said.push(l), dir)
        .then(async () => {
          expect(readFileSync(path.join(dir, "runtime", "PHP", "php.ini"), "utf8")).toBe("dev");
          writeFileSync(path.join(dir, "runtime", "PHP", "php.ini"), "mine");
          await toolchain.runPostInstall(php, "install", (l: string) => said.push(l), dir);
          expect(readFileSync(path.join(dir, "runtime", "PHP", "php.ini"), "utf8")).toBe("mine");
          expect(said).toHaveLength(1);
          rmSync(dir, { recursive: true, force: true });
        });
    } catch (error) {
      rmSync(dir, { recursive: true, force: true });
      throw error;
    }
  });
});
