/**
 * The `install` records of config/agent-toolkit.json keep the CHOICE of a tool (asset family, program inside the
 * archive, silent switches) and name a `source` for the pin resolver; they hold no version, address or hash. The
 * installer's toolkit road (withToolkitPin) needs a real SHA-256, so until the toolchain reads the resolver's answer a
 * row gets no road from a record and stays official-only: it never invents one.
 */
import { describe, expect, it } from "vitest";
import path from "node:path";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const toolchain = require_(path.join(root, "electron/toolchain.cjs"));
const vendor = require_(path.join(root, "electron/vendor-sources.cjs"));
const manifest = require_(path.join(root, "config/agent-toolkit.json"));

toolchain.syncExtensions("");
type Record_ = {
  source?: unknown;
  archive?: string;
  archiveBin?: string;
  silentArgs?: string[];
  home?: string;
  sizeHint?: number;
};
const record = (id: string): Record_ =>
  [...manifest.prefetch, ...manifest.onDemand].find(
    // By the record's own id, or by the catalog row it installs (scrcpy -> "scrcpy (phone screen mirroring)").
    (row: { id: string; catalog?: string }) => row.id === id || (row.catalog ?? row.id) === id,
  )?.install;
const pinned = (id: string) => toolchain.withToolkitPin(toolchain.toolById(id));
const rows = () => vendor.loadToolSources().rows as Record<string, { home: string }>;

describe("the toolkit records name where each tool comes from", () => {
  it("keeps the layout of fd and bat as a template, never a release number", () => {
    expect(record("fd").archiveBin).toBe("fd-v{version}-x86_64-pc-windows-msvc/fd.exe");
    expect(record("bat").archiveBin).toBe("bat-v{version}-x86_64-pc-windows-msvc/bat.exe");
    expect(record("Android Platform Tools (adb)").archiveBin).toBe("platform-tools/adb.exe");
    for (const id of ["fd", "bat", "Android Platform Tools (adb)"])
      expect(record(id).archive, id).toBe("zip");
  });

  it("names a single-file tool (yt-dlp) by the asset it is, not by an address", () => {
    const source = record("yt-dlp").source as { sources: { asset: string }[] };
    expect(source.sources[0]?.asset).toBe("^yt-dlp\\.exe$");
    expect(record("yt-dlp").archive).toBe("file");
  });

  it("names scrcpy by its release zip, with the layout of the zip as a template", () => {
    const source = record("scrcpy").source as {
      sources: { kind: string; repo: string; asset: string; strip: string }[];
    };
    expect(source.sources[0]).toMatchObject({ kind: "github-releases", repo: "Genymobile/scrcpy" });
    expect(source.sources[0]?.asset).toBe("^scrcpy-win64-v[0-9.]+\\.zip$");
    expect(record("scrcpy").archive).toBe("zip");
    expect(record("scrcpy").archiveBin).toBe("scrcpy-win64-v{version}/scrcpy.exe");
  });

  it("keeps the machine-wide installers' silent switches and their home", () => {
    expect(record("Vulkan SDK").silentArgs).toEqual([
      "--accept-licenses",
      "--default-answer",
      "--confirm-command",
      "install",
    ]);
    expect(record("Vulkan SDK").home).toBe("machine");
    expect(record("LibreOffice").archive).toBe("msi");
    expect(record("LibreOffice").home).toBe("machine");
  });

  it("every source is a tool-sources row or an inline spec with a home", () => {
    for (const id of [
      "fd",
      "bat",
      "Android Platform Tools (adb)",
      "yt-dlp",
      "Vulkan SDK",
      "LibreOffice",
      "ExifTool",
      "Noto Sans Devanagari",
    ]) {
      const source = record(id).source;
      if (typeof source === "string") expect(rows()[source], id).toBeTruthy();
      else expect((source as { home: string }).home, id).toMatch(/^(friday-root|machine)$/);
    }
  });
});

describe("withToolkitPin", () => {
  it("never invents a road: a record with no real SHA-256 leaves the row as it was", () => {
    for (const id of [
      "fd",
      "bat",
      "Android Platform Tools (adb)",
      "yt-dlp",
      "Vulkan SDK",
      "LibreOffice",
      "CUDA Toolkit",
      "ExifTool",
    ]) {
      const before = toolchain.toolById(id);
      const after = pinned(id);
      expect(after.installerUrl, id).toBe(before.installerUrl);
      expect(after.sha256, id).toBe(before.sha256);
    }
  });

  it("turns the resolver's answer for scrcpy into a versioned zip road with the program inside the zip", () => {
    // The digest is the one the project's doc/windows.md lists for scrcpy-win64-v5.0.1.zip (read 2026-12-06).
    const sha256 = "b12a2c4ee8be317422451fc7dcf8ee20a71b5ea7ef9ad73ddd825a25316227a5";
    const row = toolchain.withToolkitPin(toolchain.toolById("scrcpy"), {
      ok: true,
      url: "https://github.com/Genymobile/scrcpy/releases/download/v5.0.1/scrcpy-win64-v5.0.1.zip",
      version: "5.0.1",
      sha256,
      size: 11264634,
      digestSource: "official",
    });
    expect(row.installerUrl).toContain("/v5.0.1/scrcpy-win64-v5.0.1.zip");
    expect(row.sha256).toBe(sha256);
    expect(row.archiveBin).toBe("scrcpy-win64-v5.0.1/scrcpy.exe");
    expect(row.resolvedPin.ownDownload).toBe(false);
  });

  it("installs ExifTool from the author's zip: SourceForge address, exiftool.org digest list, program renamed", () => {
    const source = record("ExifTool").source as {
      download: { urlTemplate: string; digestUrl: string };
      hosts: string[];
    };
    expect(source.download.urlTemplate).toBe(
      "https://sourceforge.net/projects/exiftool/files/exiftool-{version}_64.zip/download",
    );
    expect(source.download.digestUrl).toBe("https://exiftool.org/checksums.txt");
    expect(source.hosts).toEqual(["exiftool.org"]);
    const sha256 = "5a8826d52ecbf52147ad97326b00b35e00168b83fa068931f11be3984295b7bf";
    const row = toolchain.withToolkitPin(toolchain.toolById("ExifTool"), {
      ok: true,
      url: "https://sourceforge.net/projects/exiftool/files/exiftool-13.68_64.zip/download",
      version: "13.68",
      sha256,
      digestSource: "vendor-sums",
    });
    expect(row.sha256).toBe(sha256);
    expect(row.archiveBin).toBe("exiftool-13.68_64/exiftool.exe");
    // The zip is saved under its real name, so it is unpacked as a zip (the address ends in "download").
    expect(row.installerFileName).toBe("exiftool-13.68_64.zip");
    expect(row.archiveRename).toEqual({
      "exiftool-13.68_64/exiftool(-k).exe": "exiftool-13.68_64/exiftool.exe",
    });
  });

  it("renames the unpacked program inside the folder only", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "friday-rename-"));
    try {
      mkdirSync(path.join(dir, "exiftool-13.68_64"), { recursive: true });
      writeFileSync(path.join(dir, "exiftool-13.68_64", "exiftool(-k).exe"), "x");
      writeFileSync(path.join(dir, "outside.txt"), "keep");
      toolchain.renameUnpacked(dir, {
        "exiftool-13.68_64/exiftool(-k).exe": "exiftool-13.68_64/exiftool.exe",
        "../outside.txt": "gone.txt",
        "missing.exe": "other.exe",
      });
      expect(existsSync(path.join(dir, "exiftool-13.68_64", "exiftool.exe"))).toBe(true);
      expect(existsSync(path.join(dir, "exiftool-13.68_64", "exiftool(-k).exe"))).toBe(false);
      expect(existsSync(path.join(dir, "outside.txt"))).toBe(true);
      expect(existsSync(path.join(dir, "gone.txt"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("leaves a row that already has its own pin untouched", () => {
    const git = toolchain.toolById("MinGit");
    expect(toolchain.withToolkitPin(git)).toBe(git);
  });

  it("no record carries a SHA-256 any more (the resolver answers it)", () => {
    for (const id of [
      "fd",
      "bat",
      "Android Platform Tools (adb)",
      "yt-dlp",
      "Vulkan SDK",
      "LibreOffice",
    ]) {
      expect(JSON.stringify(record(id)), id).not.toMatch(/[0-9a-f]{64}/);
    }
  });
});
