import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const root = path.resolve(__dirname, "..", "..");
const toolchain = require(path.join(root, "electron", "toolchain.cjs"));
const alt = require(path.join(root, "electron", "alt-package-managers.cjs"));
const pack = require(path.join(root, "electron", "toolchain-pack.cjs"));
const { jobSucceeded } = toolchain;
const winget = (id: string): string => toolchain.toolById(id)?.winget;

describe("Windows installer result handling", () => {
  it("accepts a verified install when winget returns an already-installed code", () => {
    expect(jobSucceeded(0x8a15002b, "install", { installed: true })).toBe(true);
    expect(jobSucceeded(0x8a15002b, "update", { installed: true })).toBe(true);
  });

  it("treats a reboot-needed or already-installed answer as success when the tool is there", () => {
    // MSI 3010 / 1641, winget 0x8A150109 / 0x8A15010B (reboot) and 0x8A150061 / 1638 (already installed).
    for (const code of [3010, 1641, 2316632329, 2316632331, 2316632161, 1638]) {
      expect(jobSucceeded(code, "install", { installed: true })).toBe(true);
      expect(jobSucceeded(code, "install", { installed: false })).toBe(false);
    }
    expect(jobSucceeded(5, "install", { installed: true })).toBe(false);
  });

  it("names the codes that mean a restart is needed", () => {
    for (const code of [3010, 1641, 2316632329, 2316632331]) {
      expect(toolchain.restartExitCode(code)).toBe(true);
    }
    for (const code of [0, 1, 2316632161, 2316632107, 1638]) {
      expect(toolchain.restartExitCode(code)).toBe(false);
    }
    expect(toolchain.exitCodeText(3010)).toMatch(/restart/i);
    expect(toolchain.exitCodeText(2316632161)).toMatch(/already installed/i);
  });

  it("requires the requested post-install state", () => {
    expect(jobSucceeded(0, "install", { installed: false })).toBe(false);
    expect(jobSucceeded(0, "uninstall", { installed: false })).toBe(true);
    expect(jobSucceeded(1, "repair", { installed: true })).toBe(false);
  });
});
describe("windows batch launchers", () => {
  const source = readFileSync(path.join(root, "electron", "toolchain.cjs"), "utf8");

  it("routes .cmd launchers through the command processor", () => {
    expect(source).toContain("function spawnCommand");
    expect(source).toContain("loadWinSpawn");
    expect(source).toContain(".spawnChild(cmd, args || [], {");
    // No keyboard is attached to an installer: stdin is closed so a prompt cannot hang.
    expect(source).toContain('stdio: ["ignore", "pipe", "pipe"]');
    expect(source).toContain("child = spawnCommand(command[0], command[1])");
    const spawn = readFileSync(path.join(root, "scripts", "win-spawn.cjs"), "utf8");
    expect(spawn).toContain("process.env.ComSpec");
    expect(spawn).toContain("windowsVerbatimArguments: true");
  });

  it("falls back to the vendor installer when the package manager fails", () => {
    expect(source).toContain("function directInstaller");
    expect(source).toContain("function downloadInstaller");
    expect(source).toContain("function installerCommand");
    expect(source).toContain("manualUrl: tool.url");
  });

  it("uses npm.cmd on Windows for global installs and uninstalls", () => {
    const npmLines = source.split("\n").filter((l) => l.includes('"npm", ['));
    for (const line of npmLines) expect(line).toContain("npm.cmd");
  });

  it("reports components without an unattended installer as Manual", () => {
    const voiceInstall = require(path.join(root, "electron", "voice-install.cjs"));
    const vendor = voiceInstall.installOutcome({
      vendorOnly: true,
      vendorStep: "enable the optional Windows feature, then reboot",
    });
    expect(vendor.phase).toBe("Manual");
    expect(vendor.error).toMatch(/optional Windows feature/);
    const missing = voiceInstall.installOutcome({ pythonFound: false, cause: "no-python" });
    expect(missing.phase).toBe("Failed");
    expect(missing.manual).toBe(false);
    expect(missing.error).toMatch(/Python/);
    expect(source).toContain("phase: outcome.phase");
    expect(source).toContain("vendor-manual");
  });
});

describe("fallback package ids install the same major as the data row", () => {
  it("winget ids follow the newest major the rows download", () => {
    expect(winget("Visual Studio")).toBe("Microsoft.VisualStudio.Community");
    expect(winget("VS Build Tools")).toBe("Microsoft.VisualStudio.BuildTools");
    expect(winget("Windows SDK")).toBe("Microsoft.WindowsSDK.10.0.28000");
    expect(winget("PHP")).toBe("PHP.PHP.8.6");
    expect(winget("Ruby")).toBe("RubyInstallerTeam.Ruby.4.0");
    expect(winget("OpenJDK (Temurin)")).toBe("EclipseAdoptium.Temurin.25.JDK");
  });

  it("Chocolatey and Scoop names keep the supported major", () => {
    // The Python row follows the series FRIDAY takes now (python-fit), not a typed minor.
    const names = pack.pythonNames(pack.pythonSeries());
    expect(alt.ALT["Python"]).toEqual({ choco: names.choco, scoop: names.scoop });
    expect(names.choco).toMatch(/^python3\d+$/);
    expect(alt.ALT[".NET SDK"]).toEqual({ choco: "dotnet-10.0-sdk" });
    expect(alt.ALT["OpenJDK (Temurin)"]).toEqual({ choco: "temurin25", scoop: "temurin25-jdk" });
    expect(alt.ALT["Redis (Memurai)"]).toEqual({ choco: "memurai-developer" });
    expect(alt.managersFor(".NET SDK")).toEqual(["choco"]);
  });
});

describe("a data-file download carries its own mirrors", () => {
  it("the vendor installer takes alt.mirrors and never empties them", () => {
    const source = readFileSync(path.join(root, "electron", "toolchain.cjs"), "utf8");
    const start = source.indexOf("const tryVendorInstaller = async (alt = null)");
    const block = source.slice(start, start + 1200);
    expect(block).toContain("installerMirrors: alt.mirrors || [],");
    expect(block).not.toMatch(/installerMirrors:\s*\[\]/);
  });
});

describe("a newer feed release does not inherit the pinned file's mirrors", () => {
  it("keeps a pin mirror only when the feed names the same digest", () => {
    const source = readFileSync(path.join(root, "electron", "toolchain.cjs"), "utf8");
    const start = source.indexOf("function applyFeed(tool, feed)");
    const block = source.slice(start, start + 700);
    expect(block).toContain("tool.sha256 === feed.install.sha256");
    expect(block).toContain("samePin ? tool.installerMirrors || [] : []");
  });
});

describe("the bundled and on-demand archives are resolved, never pinned in the row", () => {
  const manifest = JSON.parse(
    readFileSync(path.join(root, "config", "toolchain-manifest.json"), "utf8"),
  );
  const pack = (id: string) => manifest.packs.find((p: { id: string }) => p.id === id);
  const sources = require(path.join(root, "electron/vendor-sources.cjs")).loadToolSources().rows;
  const PACK_ROWS: Record<string, string> = {
    "FRIDAY Node": "node-win",
    MinGit: "mingit",
    "Temurin JDK zip": "temurin-jdk",
    "FRIDAY GitHub CLI": "gh-cli",
    "FRIDAY Python": "python-standalone",
    "FRIDAY Python embed": "python-embed",
    "FRIDAY pip bootstrap": "get-pip",
    "whisper.cpp": "whisper-cpp",
    "ggml-base": "ggml-base",
    "ggml-tiny": "ggml-tiny",
    w64devkit: "w64devkit",
  };

  it("each archive row points at its pack, and the pack at a tool-sources row", () => {
    for (const [id, packId] of Object.entries(PACK_ROWS)) {
      const row = toolchain.toolById(id);
      expect(row.packId, id).toBe(packId);
      expect(sources[pack(packId).sourceRow], `${id}: ${pack(packId).sourceRow}`).toBeTruthy();
    }
  });

  it("no row carries an address, a digest, a size or a version of its own", () => {
    for (const id of [...Object.keys(PACK_ROWS), "Gradle", "Maven", "Composer", "Graphviz", "D2"]) {
      const row = toolchain.toolById(id);
      for (const key of ["installerUrl", "sha256", "needBytes", "installerMirrors"])
        expect(row[key], `${id}.${key}`).toBeUndefined();
    }
  });

  it("the program inside the archive follows the version through a * or {version}, as the pack entry does", () => {
    expect(toolchain.toolById("FRIDAY Node").archiveBin).toBe(pack("node-win").entry);
    expect(toolchain.toolById("Temurin JDK zip").archiveBin).toBe(pack("temurin-jdk").entry);
    for (const id of ["Gradle", "Maven", "Graphviz", "D2"])
      expect(toolchain.toolById(id).archiveBin, id).toContain("*");
    expect(toolchain.toolById("w64devkit").archiveBin).toContain("{version}");
  });

  it("the archive rows without a pack name their tool-sources row or an inline spec", () => {
    for (const id of ["Gradle", "Maven", "Graphviz", "D2", "Tesseract OCR"])
      expect(sources[toolchain.toolById(id).pinRow], id).toBeTruthy();
    expect(toolchain.toolById("Composer").pinSource.sources[0].kind).toBe("github-releases");
    expect(toolchain.toolById("KoboldCpp").pinRunner).toBe("koboldcpp");
    expect(toolchain.toolById("llama.cpp").pinRunner).toBe("llamacpp");
  });
});
