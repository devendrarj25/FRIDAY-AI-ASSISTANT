/**
 * The pinned `install` records of config/agent-toolkit.json are read by the installer: a row whose record carries a
 * real SHA-256 and a layout FRIDAY knows gets a vendor road (address, hash, size, program inside the archive) so a
 * PC without winget still installs it. A row with no pinned hash or no known layout stays official-only.
 */
import { describe, expect, it } from "vitest";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const toolchain = require_(path.join(root, "electron/toolchain.cjs"));
const manifest = require_(path.join(root, "config/agent-toolkit.json"));

toolchain.syncExtensions("");
const record = (id: string) =>
  [...manifest.prefetch, ...manifest.optional].find(
    (row: { id: string; catalog?: string }) => (row.catalog ?? row.id) === id,
  )?.install;
const pinned = (id: string) => toolchain.withToolkitPin(toolchain.toolById(id));

describe("withToolkitPin", () => {
  it("gives fd and bat their pinned release zip, hash, size and the program inside the archive", () => {
    const fd = pinned("fd");
    expect(fd.installerUrl).toBe(
      "https://github.com/sharkdp/fd/releases/download/v10.5.2/fd-v10.5.2-x86_64-pc-windows-msvc.zip",
    );
    expect(fd.sha256).toBe(record("fd").sha256);
    expect(fd.needBytes).toBe(record("fd").bytes);
    expect(fd.archiveBin).toBe("fd-v10.5.2-x86_64-pc-windows-msvc/fd.exe");
    expect(pinned("bat").archiveBin).toBe("bat-v0.26.1-x86_64-pc-windows-msvc/bat.exe");
    expect(pinned("Android Platform Tools (adb)").archiveBin).toBe("platform-tools/adb.exe");
  });

  it("stores a single-file tool (yt-dlp) under its own name", () => {
    const row = pinned("yt-dlp");
    expect(row.installerUrl).toBe(record("yt-dlp").url);
    expect(row.storeOnly).toBe(true);
    expect(row.archiveBin).toBe("yt-dlp.exe");
  });

  it("runs the machine-wide installers elevated, with the record's silent switches", () => {
    const vulkan = pinned("Vulkan SDK");
    expect(vulkan.installerUrl).toBe(record("Vulkan SDK").url);
    expect(vulkan.elevate).toBe(true);
    expect(vulkan.installerArgs).toEqual([
      "--accept-licenses",
      "--default-answer",
      "--confirm-command",
      "install",
    ]);
    const office = pinned("LibreOffice");
    expect(office.installerUrl.endsWith(".msi")).toBe(true);
    expect(office.elevate).toBe(true);
  });

  it("adds the pinned address to the installer host allowlist and the direct installer", () => {
    const fd = pinned("fd");
    expect(toolchain.installerExtraHosts(fd.installerUrl)).toEqual([fd.installerUrl]);
    expect(toolchain.directInstaller(fd)).toEqual({ url: fd.installerUrl });
  });

  it("never invents a road: no pinned hash or no known layout leaves the row as it was", () => {
    // CUDA Toolkit has sha256 null (official-only); ExifTool's archive layout is not verified.
    for (const id of ["CUDA Toolkit", "ExifTool"]) {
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

  it("only reads records whose hash is a real SHA-256", () => {
    for (const id of [
      "fd",
      "bat",
      "Android Platform Tools (adb)",
      "yt-dlp",
      "Vulkan SDK",
      "LibreOffice",
    ]) {
      expect(record(id).sha256, id).toMatch(/^[0-9a-f]{64}$/);
    }
  });
});
