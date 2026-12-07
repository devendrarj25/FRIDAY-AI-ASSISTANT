/**
 * Extra install sources for the Install Manager's fallback chain.
 *
 * The chain for a tool is: its own package manager (winget, npm, pip), then the
 * vendor's release feed (SHA-256 checked), then Chocolatey, then Scoop. The last
 * two are used only when they are already on this PC (FRIDAY never installs a
 * package manager, and never pipes a downloaded script into a shell), and only
 * for the tools named here. A miss is not an error: the next source is tried.
 *
 * Package names are the managers' own (community.chocolatey.org, the Scoop main,
 * extras, versions and java buckets). A name must install the same major the Install
 * Manager row expects (the Python series FRIDAY takes now, .NET SDK 10, Temurin 25), read against the live
 * catalogues on 2026-11-28; a wrong name only means that source answers "not found"
 * and the job reports the sources it tried.
 */

/** The package names of the Python series FRIDAY takes; a damaged install that cannot read the pack uses the shared last resort. */
function pythonRow() {
  const pack = require("./toolchain-pack.cjs");
  try {
    return pack.pythonNames(pack.pythonSeries());
  } catch {
    return pack.pythonNames(pack.lastResort().pythonFallback);
  }
}

/** Install Manager tool id -> package name per manager. */
const ALT = Object.freeze({
  ripgrep: { choco: "ripgrep", scoop: "ripgrep" },
  SQLite: { choco: "sqlite", scoop: "sqlite" },
  "jq (JSON)": { choco: "jq", scoop: "jq" },
  "yq (YAML)": { choco: "yq", scoop: "yq" },
  Ninja: { choco: "ninja", scoop: "ninja" },
  "uv (Python)": { choco: "uv", scoop: "uv" },
  aria2: { choco: "aria2", scoop: "aria2" },
  FFmpeg: { choco: "ffmpeg", scoop: "ffmpeg" },
  Git: { choco: "git", scoop: "git" },
  "GitHub CLI": { choco: "gh", scoop: "gh" },
  "Git LFS": { choco: "git-lfs", scoop: "git-lfs" },
  CMake: { choco: "cmake", scoop: "cmake" },
  "7-Zip": { choco: "7zip", scoop: "7zip" },
  Pandoc: { choco: "pandoc", scoop: "pandoc" },
  Graphviz: { choco: "graphviz", scoop: "graphviz" },
  "Tesseract OCR": { choco: "tesseract", scoop: "tesseract" },
  "PowerShell 7": { choco: "powershell-core", scoop: "pwsh" },
  Go: { choco: "golang", scoop: "go" },
  Gradle: { choco: "gradle", scoop: "gradle" },
  Maven: { choco: "maven", scoop: "maven" },
  Rust: { choco: "rustup.install", scoop: "rustup" },
  "OpenJDK (Temurin)": { choco: "temurin25", scoop: "temurin25-jdk" },
  "GCC and G++ (WinLibs)": { choco: "mingw", scoop: "gcc" },
  Ruby: { choco: "ruby", scoop: "ruby" },
  PHP: { choco: "php", scoop: "php" },
  Composer: { choco: "composer", scoop: "composer" },
  ".NET SDK": { choco: "dotnet-10.0-sdk" },
  "eSpeak NG": { choco: "espeak-ng" },
  fd: { choco: "fd", scoop: "fd" },
  bat: { choco: "bat", scoop: "bat" },
  "Android Platform Tools (adb)": { choco: "adb", scoop: "adb" },
  "yt-dlp": { choco: "yt-dlp", scoop: "yt-dlp" },
  ExifTool: { choco: "exiftool", scoop: "exiftool" },
  scrcpy: { choco: "scrcpy", scoop: "scrcpy" },
  just: { choco: "just", scoop: "just" },
  hyperfine: { choco: "hyperfine", scoop: "hyperfine" },
  qpdf: { choco: "qpdf", scoop: "qpdf" },
  Tectonic: { choco: "tectonic", scoop: "tectonic" },
  delta: { choco: "delta", scoop: "delta" },
  fzf: { choco: "fzf", scoop: "fzf" },
  ImageMagick: { choco: "imagemagick", scoop: "imagemagick" },
  LibreOffice: { choco: "libreoffice-fresh" },
  "Vulkan SDK": { choco: "vulkan-sdk" },
  "Docker Desktop": { choco: "docker-desktop" },
  "WSL 2": { choco: "wsl2" },
  "CUDA Toolkit": { choco: "cuda" },
  // The series FRIDAY takes now (the python-fit answer, toolchain-pack `pythonSeries`), read when the row is used.
  get Python() {
    const { choco, scoop } = pythonRow();
    return { choco, scoop };
  },
  "Node.js LTS": { choco: "nodejs-lts", scoop: "nodejs-lts" },
  "Redis (Memurai)": { choco: "memurai-developer" },
  "Visual Studio Code": { choco: "vscode", scoop: "vscode" },
});

const MANAGERS = Object.freeze(["choco", "scoop"]);

/** Chocolatey installs machine-wide; Scoop installs per user. */
const needsAdmin = (manager) => manager === "choco";

/** Which managers know this tool. */
function managersFor(toolId) {
  const row = ALT[toolId];
  return row ? MANAGERS.filter((manager) => row[manager]) : [];
}

/**
 * The [exe, args] for one manager, or null when it does not know the tool.
 * Update uses the manager's own upgrade verb; uninstall is never routed here.
 */
function commandFor(manager, toolId, action) {
  const name = ALT[toolId]?.[manager];
  if (!name || action === "uninstall") return null;
  if (manager === "choco") {
    const verb = action === "update" ? "upgrade" : "install";
    const args = [verb, name, "-y", "--no-progress", "--limit-output"];
    if (action === "repair") args.push("--force");
    return ["choco", args];
  }
  if (manager === "scoop") {
    if (action === "update") return ["scoop", ["update", name]];
    return ["scoop", ["install", name]];
  }
  return null;
}

module.exports = { ALT, MANAGERS, managersFor, commandFor, needsAdmin };
