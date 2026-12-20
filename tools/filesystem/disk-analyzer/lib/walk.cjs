// FRIDAY · tools/filesystem/disk-analyzer · lib/walk
//
// The one folder walker of the filesystem toolkits (Disk Space Analyzer, Code & File Search, Backup & Sync).
// Asynchronous (fs.promises.opendir and lstat run on libuv's pool, so the main process stays responsive),
// capped by entry count, and never follows a link or a junction: a link is reported, not entered.

const fs = require("node:fs");
const path = require("node:path");

const DEFAULT_MAX = 200000;

/** Folders that are never worth walking for code or space answers unless the caller asks. */
const NOISE_DIRS = new Set([
  ".git",
  "node_modules",
  ".venv",
  "__pycache__",
  ".cache",
  "dist-electron",
]);

/**
 * Walks `root` and calls `visit(entry)` for every file and folder below it (not root itself).
 * entry = { abs, rel, name, dir:boolean, link:boolean, bytes, mtimeMs, depth }.
 * `visit` may return "skip" for a folder to stay out of it.
 * Options: maxEntries (cap), skipDirs (Set of folder names), stats (lstat every entry; default true).
 * Resolves to { entries, truncated, errors }.
 */
async function walk(root, visit, { maxEntries = DEFAULT_MAX, skipDirs = null, stats = true } = {}) {
  let entries = 0;
  let errors = 0;
  let truncated = false;
  const stack = [{ abs: root, rel: "", depth: 0 }];
  while (stack.length) {
    const folder = stack.pop();
    let dir;
    try {
      dir = await fs.promises.opendir(folder.abs);
    } catch {
      errors += 1;
      continue;
    }
    try {
      for await (const dirent of dir) {
        if (entries >= maxEntries) {
          truncated = true;
          break;
        }
        entries += 1;
        const abs = path.join(folder.abs, dirent.name);
        const rel = folder.rel ? `${folder.rel}/${dirent.name}` : dirent.name;
        const link = dirent.isSymbolicLink();
        const isDir = dirent.isDirectory();
        let bytes = 0;
        let mtimeMs = 0;
        if (stats && !isDir) {
          try {
            const st = await fs.promises.lstat(abs);
            bytes = st.size;
            mtimeMs = st.mtimeMs;
          } catch {
            errors += 1;
          }
        } else if (stats && isDir) {
          try {
            mtimeMs = (await fs.promises.lstat(abs)).mtimeMs;
          } catch {
            errors += 1;
          }
        }
        const entry = {
          abs,
          rel,
          name: dirent.name,
          dir: isDir,
          link,
          bytes,
          mtimeMs,
          depth: folder.depth + 1,
        };
        const answer = await visit(entry);
        if (isDir && !link && answer !== "skip" && !(skipDirs && skipDirs.has(dirent.name)))
          stack.push({ abs, rel, depth: folder.depth + 1 });
      }
    } catch {
      errors += 1;
    }
    if (truncated) break;
  }
  return { entries, truncated, errors };
}

/**
 * A glob ("*.ts", "src/**\/*.md", "{a,b}.txt", "?") as a RegExp over a "/" separated relative path.
 * A glob without "/" matches the file name anywhere, as ripgrep and fd do.
 */
function globToRegExp(glob) {
  const text = String(glob || "").replace(/\\/g, "/");
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "*") {
      if (text[i + 1] === "*") {
        const slash = text[i + 2] === "/";
        out += slash ? "(?:.*/)?" : ".*";
        i += slash ? 2 : 1;
      } else out += "[^/]*";
    } else if (ch === "?") out += "[^/]";
    else if (ch === "{") {
      const end = text.indexOf("}", i);
      if (end < 0) out += "\\{";
      else {
        out += `(?:${text
          .slice(i + 1, end)
          .split(",")
          .map((part) => part.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*"))
          .join("|")})`;
        i = end;
      }
    } else out += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  const anchored = text.includes("/") ? `^${out}$` : `(?:^|/)${out}$`;
  return new RegExp(anchored, process.platform === "win32" ? "i" : "");
}

/** Human bytes: 1536 -> "1.5 KB". */
function human(bytes) {
  const n = Number(bytes) || 0;
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = n;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${unit === 0 ? value : value.toFixed(1)} ${units[unit]}`;
}

module.exports = { walk, globToRegExp, human, NOISE_DIRS, DEFAULT_MAX };
