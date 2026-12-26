/**
 * The folders of tools FRIDAY installed for herself (runtime\<tool>\...), as one
 * PATH addition.
 *
 * A tool unpacked into <FRIDAY folder>\runtime is only useful if the things
 * FRIDAY starts can find it: the terminal, agents, the sandbox and the kernel's
 * command tools. The list is appended to PATH (after the system's own entries,
 * so an installed Git or Node still wins) and written to
 * runtime\managed-path.json, which the kernel reads for the commands it spawns.
 * The folders where PC-wide installs keep their commands (Go, Rust's cargo, CMake, 7-Zip ...) are
 * added the same way when they exist, so a tool installed by winget or its own installer is used
 * from where it is, even when this process started before the install and never saw its PATH entry.
 * Nothing here touches the registry or the system PATH.
 */
const fs = require("node:fs");
const path = require("node:path");

const { toolDir, installedBin, placeNow } = require("./managed-install.cjs");

const FILE = "managed-path.json";

/**
 * Existing bin folders for archive-installed tools.
 * `tools` is the toolchain list; a tool counts when it unpacks an archive
 * (`archiveBin`) and is not a stored installer or data file (`storeOnly`).
 */
function managedBinDirs(root, tools, exists = fs.existsSync) {
  if (!root) return [];
  const out = [];
  const add = (dir) => {
    if (dir && !out.includes(dir) && exists(dir)) out.push(dir);
  };
  for (const tool of tools || []) {
    if (!tool.archiveBin || tool.storeOnly) continue;
    const found = installedBin(root, tool, exists);
    if (!found) continue;
    const dir = path.dirname(found.bin);
    add(dir);
    // A Python also exposes its Scripts folder (pip, wheels' entry points).
    if (/python\.exe$/i.test(found.bin)) add(path.join(dir, "Scripts"));
  }
  // The FFmpeg FRIDAY fetches herself (runtime/engines/ffmpeg/<version>/...): last, so the PC's own FFmpeg is used first.
  const ffmpeg = ownFfmpegDir(root);
  if (ffmpeg) add(ffmpeg);
  return out;
}

/** The bin folder of the FFmpeg among FRIDAY's engines, or "" when there is none. Never throws. */
function ownFfmpegDir(root) {
  try {
    if (!fs.existsSync(path.join(root, "runtime", "engines", "ffmpeg"))) return "";
    const engines = require("./engine-install.cjs");
    const spec = engines.ENGINES["FFmpeg (LGPL, portable)"];
    const found = spec ? engines.detectEngine(root, spec) : null;
    return found?.installed ? path.dirname(found.path) : "";
  } catch {
    return "";
  }
}

/**
 * The managed bin folders as they are on disk now: the folders the install markers name (a Maven or Gradle unpacked
 * a moment ago into runtime\\Maven\\apache-maven-x.y.z\\bin) plus the ones recorded in runtime\\managed-path.json.
 * The recorded list alone is a copy written when the toolkit step started, so it misses a tool installed since.
 * Only folders that exist are returned.
 */
function liveManagedDirs(root, tools, io = {}) {
  const exists = io.exists || fs.existsSync;
  const out = [];
  const add = (dir) => {
    if (dir && !out.some((d) => d.toLowerCase() === dir.toLowerCase()) && exists(dir))
      out.push(dir);
  };
  for (const dir of managedBinDirs(root, tools, exists)) add(dir);
  try {
    const data = JSON.parse(fs.readFileSync(path.join(root, "runtime", FILE), "utf8"));
    for (const dir of Array.isArray(data.dirs) ? data.dirs : [])
      if (typeof dir === "string") add(dir);
  } catch {
    /* no recorded list yet */
  }
  return out;
}

/**
 * Where tools installed for the whole PC (or per user) keep their commands when the installer did
 * not put them on this process's PATH: the folders the agent toolkit probes (config/agent-toolkit.json),
 * winget's link folder and cargo's. They are used from where they are, never copied or downloaded
 * again, and only the ones that exist are returned. Windows only.
 */
function machineToolDirs({
  env = process.env,
  exists = fs.existsSync,
  platform = process.platform,
  toolkit = null,
  readdir = null,
  readJson = null,
} = {}) {
  if (platform !== "win32") return [];
  // config/ sits beside the asar in the packed app, so it is read through the app's config loader.
  const entries =
    toolkit ||
    require("./resource-paths.cjs").readConfigJson("agent-toolkit.json", { prefetch: [] }).value;
  const home = env.USERPROFILE || "";
  const winget = wingetRoots({ env, readJson });
  const wanted = [
    // A `*` folder (Ruby*-x64, ImageMagick*) is matched against the folders that exist: PATH never gets a pattern.
    ...(entries.prefetch || []).flatMap((entry) =>
      toolkitProbeDirs(entry, env, { expand: true, readdir }),
    ),
    // winget's link folders: the user's, and the machine-scope ones (`--scope machine`) where they exist.
    ...winget.links,
    path.join(env.CARGO_HOME || (home ? path.join(home, ".cargo") : ""), "bin"),
    // The folder a winget package unpacked into (a zip package is not linked into Links, its own folder is the program),
    // under the user and the machine package roots, or the roots the owner set in winget's settings.
    ...(entries.prefetch || []).flatMap((entry) =>
      wingetPackageFoldersIn(entry?.install?.winget, winget.packages, readdir),
    ),
  ];
  const out = [];
  for (const dir of wanted) {
    const key = dir.toLowerCase();
    if (dir && !dir.includes("\0") && !out.some((d) => d.toLowerCase() === key) && exists(dir)) {
      out.push(dir);
    }
  }
  return out;
}

/** `%NAME%` filled from `env`; a variable that is not set leaves a NUL, so the folder is dropped, never read as a relative path. */
function expandEnv(text, env = process.env) {
  return String(text || "").replace(/%([^%]+)%/g, (_m, name) => env[name] ?? "\0");
}

/**
 * The folders a toolkit entry's program can be in on this PC: its `probe.dirs`, expanded, unresolved variables dropped.
 * A `*` in a folder name (`%SystemDrive%\Ruby*-x64\bin`, `%ProgramFiles%\ImageMagick*`) is kept as a pattern for the
 * scan, which matches it when it probes (toolchain `probeCandidates`). With `expand`, it is matched now against the
 * folders that exist (`readdir` is injected by the tests), newest name first, and a pattern nothing matches is dropped,
 * so a folder that goes on PATH or is searched for a program is always a real one.
 */
function toolkitProbeDirs(entry, env = process.env, { expand = false, readdir = null } = {}) {
  const dirs = (entry?.probe?.dirs || [])
    .map((dir) => expandEnv(dir, env))
    .filter((dir) => dir && !dir.includes("\0"));
  return expand ? dirs.flatMap((dir) => expandProbeDir(dir, readdir)) : dirs;
}

/** The sub-folder names of `dir` (what `readdir` stands in for in the tests). */
function listDirs(dir) {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name);
}

/**
 * Every existing folder a Windows probe folder with `*` segments names, the newest name first in each segment (Ruby40-x64
 * before Ruby34-x64; numbers compared as numbers). A folder without `*` is returned as it is. Never throws.
 */
function expandProbeDir(dir, readdir = null) {
  const text = String(dir || "");
  if (!text.includes("*")) return text ? [text] : [];
  const list = readdir || listDirs;
  const parts = text.split(/[\\/]+/).filter((part, i) => part || i === 0);
  let bases = [/^[A-Za-z]:$/.test(parts[0]) ? `${parts[0]}\\` : parts[0] || "\\"];
  for (const part of parts.slice(1)) {
    if (!part.includes("*")) {
      bases = bases.map((base) => path.win32.join(base, part));
      continue;
    }
    const rx = new RegExp(
      `^${part.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`,
      "i",
    );
    const next = [];
    for (const base of bases) {
      let names = [];
      try {
        names = list(base).filter((name) => rx.test(name));
      } catch {
        names = [];
      }
      names.sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
      for (const name of names) next.push(path.win32.join(base, name));
    }
    bases = next;
    if (!bases.length) return [];
  }
  return bases;
}

/** Remove line and block comments outside strings (winget's settings.json is JSON with comments). */
function stripJsonComments(text) {
  let out = "";
  let inString = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      out += ch;
      if (ch === "\\") {
        out += text[i + 1] || "";
        i += 1;
      } else if (ch === '"') inString = false;
    } else if (ch === '"') {
      inString = true;
      out += ch;
    } else if (ch === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i += 1;
      out += "\n";
    } else if (ch === "/" && text[i + 1] === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i += 1;
      i += 1;
    } else out += ch;
  }
  return out;
}

/** winget's settings.json (the owner may move the portable package roots there), or null. Never throws. */
function readWingetSettings(env = process.env, readText = null) {
  const local =
    env.LOCALAPPDATA || (env.USERPROFILE ? path.join(env.USERPROFILE, "AppData", "Local") : "");
  if (!local) return null;
  const file = path.join(
    local,
    "Packages",
    "Microsoft.DesktopAppInstaller_8wekyb3d8bbwe",
    "LocalState",
    "settings.json",
  );
  try {
    const text = (readText || ((f) => fs.readFileSync(f, "utf8")))(file);
    const data = JSON.parse(stripJsonComments(String(text || "").replace(/^\uFEFF/, "")));
    return data && typeof data === "object" ? data : null;
  } catch {
    return null;
  }
}

/**
 * Where winget keeps portable and zip packages and its command links on this PC (Microsoft Learn, winget settings:
 * portablePackageUserRoot defaults to %LOCALAPPDATA%\Microsoft\WinGet\Packages, portablePackageMachineRoot to
 * %PROGRAMFILES%\WinGet\Packages; both can be moved in settings.json). The machine Links folders are probed only
 * where they exist (unverified on Windows). No drive letter is assumed: every root comes from a variable or the
 * owner's setting. `readJson` returns the parsed settings (the tests inject it).
 */
function wingetRoots({ env = process.env, readJson = null } = {}) {
  const home = env.USERPROFILE || "";
  const local = env.LOCALAPPDATA || (home ? path.join(home, "AppData", "Local") : "");
  const programFiles = env.ProgramFiles || env.ProgramW6432 || "";
  const programFilesX86 = env["ProgramFiles(x86)"] || "";
  let settings = null;
  try {
    settings = readJson ? readJson() : readWingetSettings(env);
  } catch {
    settings = null;
  }
  const behaviour = (settings && settings.installBehavior) || {};
  const own = (value) => {
    if (typeof value !== "string" || !value.trim()) return "";
    const dir = expandEnv(value.trim(), env).replace(/[\\/]+$/, "");
    // A Windows folder written with forward slashes (`D:/Pkgs`) is the same folder.
    return /^[A-Za-z]:/.test(dir) ? dir.replace(/\//g, "\\") : dir;
  };
  const userRoot = own(behaviour.portablePackageUserRoot);
  const machineRoot = own(behaviour.portablePackageMachineRoot);
  const packages = [
    userRoot && !userRoot.includes("\0") ? userRoot : "",
    local ? path.join(local, "Microsoft", "WinGet", "Packages") : "",
    machineRoot && !machineRoot.includes("\0") ? machineRoot : "",
    programFiles ? path.join(programFiles, "WinGet", "Packages") : "",
    programFilesX86 ? path.join(programFilesX86, "WinGet", "Packages") : "",
  ];
  const links = [
    local ? path.join(local, "Microsoft", "WinGet", "Links") : "",
    programFiles ? path.join(programFiles, "WinGet", "Links") : "",
    programFilesX86 ? path.join(programFilesX86, "WinGet", "Links") : "",
  ];
  const unique = (list) => {
    const out = [];
    for (const dir of list)
      if (dir && !out.some((d) => d.toLowerCase() === dir.toLowerCase())) out.push(dir);
    return out;
  };
  return { packages: unique(packages), links: unique(links) };
}

/**
 * The folders of the winget package `id` (`<id>_<source>`) under each of `roots` (winget package roots), each with its
 * first-level subfolders (a bin folder). Only folders that exist; `readdir` is injected by the tests.
 */
function wingetPackageFoldersIn(id, roots, readdir = null) {
  const wanted = String(id || "").toLowerCase();
  if (!wanted) return [];
  const list =
    readdir ||
    ((dir) =>
      fs
        .readdirSync(dir, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name));
  const out = [];
  for (const packages of roots || []) {
    if (!packages) continue;
    try {
      for (const name of list(packages)) {
        if (!name.toLowerCase().startsWith(`${wanted}_`)) continue;
        const top = path.join(packages, name);
        out.push(top);
        try {
          for (const sub of list(top)) out.push(path.join(top, sub), path.join(top, sub, "bin"));
        } catch {
          /* a package folder with nothing below it */
        }
      }
    } catch {
      /* this winget root does not exist on this PC */
    }
  }
  return out;
}

/** The folders of the winget package `id` under %LOCALAPPDATA%\Microsoft\WinGet\Packages (the user root). */
function wingetPackageFolders(id, local, readdir = null) {
  if (!local) return [];
  return wingetPackageFoldersIn(id, [path.join(local, "Microsoft", "WinGet", "Packages")], readdir);
}

/**
 * Folders that go in FRONT of PATH: the managed copy of a tool whose update FRIDAY installed beside an
 * older PC-wide copy (CMake from winget at 4.1, the vendor's 4.2 unpacked under runtime\\). Recorded
 * by the toolkit step only after it checked the managed copy is the newer one; read back on every
 * apply, so FRIDAY's own terminal, agents and scans use the newest copy. Nothing outside FRIDAY changes.
 * A folder recorded before the FRIDAY folder moved is read at its new place: a copied folder never puts the old one's tool
 * in front.
 */
function readFirst(root) {
  try {
    const data = JSON.parse(fs.readFileSync(path.join(root, "runtime", FILE), "utf8"));
    const dirs = Array.isArray(data.first) ? data.first.filter((d) => typeof d === "string") : [];
    return [...new Set(dirs.map((dir) => placeNow(root, dir)))];
  } catch {
    return [];
  }
}

function preferManaged(root, dir) {
  if (!root || !dir) return false;
  const first = readFirst(root).filter((d) => d.toLowerCase() !== String(dir).toLowerCase());
  first.unshift(dir);
  try {
    const file = path.join(root, "runtime", FILE);
    let data = {};
    try {
      data = JSON.parse(fs.readFileSync(file, "utf8")) || {};
    } catch {
      data = {};
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ ...data, first }));
    return true;
  } catch {
    return false;
  }
}

/** PATH with `dirs` moved or put in front (the same folder is never listed twice). */
function withFirstPath(currentPath, dirs, delimiter = path.delimiter) {
  const front = (dirs || []).filter(Boolean);
  const keys = new Set(front.map((d) => d.toLowerCase()));
  const rest = String(currentPath || "")
    .split(delimiter)
    .filter((part) => part && !keys.has(part.toLowerCase()));
  return [...front, ...rest].join(delimiter);
}

/** Append the managed folders to a PATH string without repeating any entry. */
function withManagedPath(currentPath, dirs, delimiter = path.delimiter) {
  const parts = String(currentPath || "")
    .split(delimiter)
    .filter(Boolean);
  const seen = new Set(parts.map((p) => p.toLowerCase()));
  for (const dir of dirs || []) {
    if (!seen.has(dir.toLowerCase())) {
      parts.push(dir);
      seen.add(dir.toLowerCase());
    }
  }
  return parts.join(delimiter);
}

/** The whole runtime\\managed-path.json record, or {} when there is none yet. Never throws. */
function readRecord(root) {
  if (!root) return {};
  try {
    const data = JSON.parse(fs.readFileSync(path.join(root, "runtime", FILE), "utf8"));
    return data && typeof data === "object" && !Array.isArray(data) ? data : {};
  } catch {
    return {};
  }
}

/** Absolute folders that exist, each once (case ignored). */
function existingDirs(list, exists) {
  const out = [];
  for (const dir of Array.isArray(list) ? list : []) {
    if (typeof dir !== "string" || !dir || dir.includes("\0")) continue;
    if (!(path.isAbsolute(dir) || path.win32.isAbsolute(dir))) continue;
    if (out.some((d) => d.toLowerCase() === dir.toLowerCase()) || !exists(dir)) continue;
    out.push(dir);
  }
  return out;
}

/** `{ "<exe name, lower case>": "<full path>" }` for program files that exist (App Paths, located programs). */
function existingPrograms(map, exists) {
  const out = {};
  for (const [name, file] of Object.entries(map && typeof map === "object" ? map : {})) {
    const key = String(name || "").toLowerCase();
    if (!key || typeof file !== "string" || !file || file.includes("\0")) continue;
    if (exists(file)) out[key] = file;
  }
  return out;
}

/**
 * Apply the managed folders to this process (so every child inherits them) and
 * record them for the kernel. Returns what is now managed.
 *
 * The record also carries what the desktop read from Windows, so a kernel that is already running sees an install
 * made after it started: `registry` (the Machine and User PATH folders), `vars` (the allow-listed variables such as
 * CUDA_PATH or JAVA_HOME, electron/windows-path.cjs ENV_NAMES), `unset` (variables Windows no longer holds) and
 * `programs` (programs registered under App Paths, which are never put on PATH). A call that does not pass one of
 * them keeps the recorded value; the file is rewritten only when something in it changed.
 */
function applyManagedPath(root, tools, env = process.env, io = {}) {
  if (!root) return { dirs: [], changed: false };
  const exists = io.exists || fs.existsSync;
  const dirs = [
    ...managedBinDirs(root, tools, io.exists),
    ...machineToolDirs({ env, exists: io.exists, platform: io.platform }),
  ];
  const first = readFirst(root).filter((dir) => exists(dir));
  const next = withFirstPath(withManagedPath(env.PATH, dirs), first);
  const changed = next !== env.PATH;
  env.PATH = next;
  try {
    const file = path.join(root, "runtime", FILE);
    const previous = readRecord(root);
    // A folder that is gone leaves the record: it is written again by the step that prefers a managed copy.
    const record = { dirs, first };
    const registry = io.registryDirs ? existingDirs(io.registryDirs, exists) : previous.registry;
    if (Array.isArray(registry)) record.registry = registry;
    const vars = io.vars && typeof io.vars === "object" ? io.vars : previous.vars;
    if (vars && typeof vars === "object") record.vars = vars;
    const unset = Array.isArray(io.unset) ? io.unset : previous.unset;
    if (Array.isArray(unset) && unset.length) record.unset = unset;
    const programs = io.programs ? existingPrograms(io.programs, exists) : previous.programs;
    if (programs && typeof programs === "object") record.programs = programs;
    const { at: _at, ...before } = previous;
    if (JSON.stringify(before) !== JSON.stringify(record)) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ ...record, at: Date.now() }));
    }
  } catch {
    /* the list is a convenience; a read-only root must not break a scan */
  }
  return { dirs, changed };
}

module.exports = {
  FILE,
  toolDir,
  managedBinDirs,
  liveManagedDirs,
  machineToolDirs,
  expandEnv,
  expandProbeDir,
  toolkitProbeDirs,
  wingetPackageFolders,
  wingetPackageFoldersIn,
  wingetRoots,
  readWingetSettings,
  stripJsonComments,
  readRecord,
  withManagedPath,
  withFirstPath,
  readFirst,
  preferManaged,
  applyManagedPath,
};
