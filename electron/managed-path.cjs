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

const { toolDir, installedBin } = require("./managed-install.cjs");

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
  return out;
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
} = {}) {
  if (platform !== "win32") return [];
  // config/ sits beside the asar in the packed app, so it is read through the app's config loader.
  const entries =
    toolkit ||
    require("./resource-paths.cjs").readConfigJson("agent-toolkit.json", { prefetch: [] }).value;
  const home = env.USERPROFILE || "";
  const local = env.LOCALAPPDATA || (home ? path.join(home, "AppData", "Local") : "");
  const wanted = [
    // A `*` folder (Ruby*-x64, ImageMagick*) is matched against the folders that exist: PATH never gets a pattern.
    ...(entries.prefetch || []).flatMap((entry) =>
      toolkitProbeDirs(entry, env, { expand: true, readdir }),
    ),
    local ? path.join(local, "Microsoft", "WinGet", "Links") : "",
    path.join(env.CARGO_HOME || (home ? path.join(home, ".cargo") : ""), "bin"),
    // The folder a winget package unpacked into (a zip package is not linked into Links, its own folder is the program).
    ...(entries.prefetch || []).flatMap((entry) =>
      wingetPackageFolders(entry?.install?.winget, local, readdir),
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

/**
 * The folders of the winget package `id` under %LOCALAPPDATA%\Microsoft\WinGet\Packages (`<id>_<source>`), each with its
 * first-level subfolders (a bin folder). Only folders that exist; `readdir` is injected by the tests.
 */
function wingetPackageFolders(id, local, readdir = null) {
  const wanted = String(id || "").toLowerCase();
  if (!wanted || !local) return [];
  const list =
    readdir ||
    ((dir) =>
      fs
        .readdirSync(dir, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name));
  const out = [];
  try {
    const packages = path.join(local, "Microsoft", "WinGet", "Packages");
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
    /* no winget packages folder on this PC */
  }
  return out;
}

/**
 * Folders that go in FRONT of PATH: the managed copy of a tool whose update FRIDAY installed beside an
 * older PC-wide copy (CMake from winget at 4.1, the vendor's 4.2 unpacked under runtime\\). Recorded
 * by the toolkit step only after it checked the managed copy is the newer one; read back on every
 * apply, so FRIDAY's own terminal, agents and scans use the newest copy. Nothing outside FRIDAY changes.
 */
function readFirst(root) {
  try {
    const data = JSON.parse(fs.readFileSync(path.join(root, "runtime", FILE), "utf8"));
    return Array.isArray(data.first) ? data.first.filter((d) => typeof d === "string") : [];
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

/**
 * Apply the managed folders to this process (so every child inherits them) and
 * record them for the kernel. Returns what is now managed.
 */
function applyManagedPath(root, tools, env = process.env, io = {}) {
  if (!root) return { dirs: [], changed: false };
  const dirs = [
    ...managedBinDirs(root, tools, io.exists),
    ...machineToolDirs({ env, exists: io.exists, platform: io.platform }),
  ];
  const first = readFirst(root).filter((dir) => (io.exists || fs.existsSync)(dir));
  const next = withFirstPath(withManagedPath(env.PATH, dirs), first);
  const changed = next !== env.PATH;
  env.PATH = next;
  try {
    const file = path.join(root, "runtime", FILE);
    const body = JSON.stringify({ dirs, first: readFirst(root), at: Date.now() });
    const previous = (() => {
      try {
        return JSON.parse(fs.readFileSync(file, "utf8")).dirs;
      } catch {
        return null;
      }
    })();
    if (JSON.stringify(previous) !== JSON.stringify(dirs)) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, body);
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
  withManagedPath,
  withFirstPath,
  readFirst,
  preferManaged,
  applyManagedPath,
};
