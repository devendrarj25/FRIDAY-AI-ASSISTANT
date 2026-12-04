/**
 * The `install` records of config/agent-toolkit.json keep the CHOICE of a tool (asset family, program inside the
 * archive, silent switches) and name a `source` for the pin resolver; they hold no version, address or hash. The
 * installer's toolkit road (withToolkitPin) needs a real SHA-256, so until the toolchain reads the resolver's answer a
 * row gets no road from a record and stays official-only: it never invents one.
 */
import { describe, expect, it } from "vitest";
import path from "node:path";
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
  [...manifest.prefetch, ...manifest.optional].find(
    (row: { id: string; catalog?: string }) => (row.catalog ?? row.id) === id,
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
