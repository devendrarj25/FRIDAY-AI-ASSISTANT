// FRIDAY · canonical filesystem transaction for Import and Hub adoption.
// Records both existing and absent top-level destinations so failure/rollback
// restores the exact pre-operation tree instead of leaving newly-created files.
const fs = require("node:fs");
const path = require("node:path");
const { copyFileWithRetry, rmWithRetry } = require("./safe-write.cjs");
const { extendedPath } = require("./windows-path-limit.cjs");

function contains(base, target) {
  const rel = path.relative(path.resolve(base), path.resolve(target));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/** A root-relative file name that stays inside the root: no drive, no "..", not empty. */
function safeRelative(rel) {
  const text = String(rel || "").replace(/\\/g, "/");
  if (!text || text.startsWith("/") || /^[a-z]:/i.test(text)) return "";
  const parts = text.split("/");
  if (parts.some((part) => !part || part === "." || part === "..")) return "";
  return parts.join("/");
}

/**
 * Free space a per-file backup needs: a copy of every file it will replace, plus the incoming bytes, with a margin.
 * Returns { ok, requiredBytes, freeBytes, error }. When the free space cannot be read the check passes (never a false stop).
 */
function freeSpaceProblem({ root, replaceBytes = 0, incomingBytes = 0, statfs, margin = 1.1 }) {
  const requiredBytes = Math.ceil((Number(replaceBytes) + Number(incomingBytes)) * margin);
  let free = null;
  try {
    const stat = (statfs || ((where) => fs.statfsSync(where)))(root);
    free = Number(stat.bavail) * Number(stat.bsize);
    if (!Number.isFinite(free)) free = null;
  } catch {
    free = null;
  }
  if (free === null || free >= requiredBytes) {
    return { ok: true, requiredBytes, freeBytes: free, error: "" };
  }
  const mb = (n) => `${Math.ceil(n / 1048576)} MB`;
  return {
    ok: false,
    requiredBytes,
    freeBytes: free,
    error: `Not enough free disk space for the update: it needs about ${mb(requiredBytes)} and ${mb(free)} are free. Nothing was changed; free some space and run it again.`,
  };
}

/**
 * Per-file backup: only the files an import will replace are copied (and only the new ones are recorded), so a rollback
 * puts those files back and removes the files and folders the import created, and never removes a live top folder.
 */
function createFileBackup({ root, prefix, files, details = {} }) {
  const stamp = Date.now();
  const backup = path.join(root, "backups", `${prefix}-${stamp}`);
  const rels = [...new Set(files.map(safeRelative).filter(Boolean))];
  const entries = rels.map((rel) => ({ rel, existed: fs.existsSync(path.join(root, rel)) }));
  const dirsCreated = new Set();
  for (const entry of entries) {
    if (entry.existed) continue;
    const parts = entry.rel.split("/").slice(0, -1);
    for (let n = 1; n <= parts.length; n += 1) {
      const dir = parts.slice(0, n).join("/");
      if (!fs.existsSync(path.join(root, dir))) dirsCreated.add(dir);
    }
  }
  fs.mkdirSync(backup, { recursive: true });
  for (const entry of entries) {
    if (!entry.existed) continue;
    const dest = extendedPath(path.join(backup, "files", entry.rel));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    copyFileWithRetry(extendedPath(path.join(root, entry.rel)), dest);
  }
  const tops = [...new Set(entries.map((entry) => entry.rel.split("/")[0]))];
  fs.writeFileSync(
    path.join(backup, "import-manifest.json"),
    JSON.stringify(
      {
        ...details,
        at: stamp,
        root,
        kind: "files",
        files: entries,
        dirsCreated: [...dirsCreated],
        tops,
      },
      null,
      2,
    ),
  );
  return { backup, stamp, entries };
}

function restoreFileBackup({ root, backup, manifest, keepCurrent = false }) {
  const restored = [];
  if (keepCurrent)
    // He may have worked in these files since: what is there now is copied first, and nothing changes when that fails.
    for (const entry of manifest.files) {
      const rel = safeRelative(entry.rel);
      const now = rel ? extendedPath(path.join(root, rel)) : "";
      if (!now || !fs.existsSync(now)) continue;
      const kept = extendedPath(path.join(backup, "undone", rel));
      fs.mkdirSync(path.dirname(kept), { recursive: true });
      copyFileWithRetry(now, kept);
    }
  for (const entry of manifest.files) {
    const rel = safeRelative(entry.rel);
    if (!rel) throw new Error("Backup manifest contains an unsafe destination.");
    const target = extendedPath(path.join(root, rel));
    if (entry.existed) {
      const saved = extendedPath(path.join(backup, "files", rel));
      if (!fs.existsSync(saved)) throw new Error(`Backup is incomplete: ${rel}`);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      copyFileWithRetry(saved, target);
    } else {
      rmWithRetry(target);
    }
    restored.push(rel);
  }
  // Folders the import made go only when empty again (never recursive), deepest first.
  const dirs = (manifest.dirsCreated || [])
    .map(safeRelative)
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);
  for (const dir of dirs) {
    try {
      fs.rmdirSync(extendedPath(path.join(root, dir)));
    } catch {
      /* not empty or in use: it stays */
    }
  }
  return { ok: true, restored, files: restored.length };
}

function createBackup({ root, prefix, tops, details = {} }) {
  const stamp = Date.now();
  const backupRoot = path.join(root, "backups");
  const backup = path.join(backupRoot, `${prefix}-${stamp}`);
  const entries = [...new Set(tops)].map((top) => ({
    top,
    existed: fs.existsSync(path.join(root, top)),
  }));
  fs.mkdirSync(backup, { recursive: true });
  for (const entry of entries) {
    if (!entry.existed) continue;
    fs.cpSync(path.join(root, entry.top), path.join(backup, entry.top), {
      recursive: true,
      force: true,
    });
  }
  fs.writeFileSync(
    path.join(backup, "import-manifest.json"),
    JSON.stringify(
      { at: stamp, root, entries, tops: entries.map((entry) => entry.top), ...details },
      null,
      2,
    ),
  );
  return { backup, stamp, entries };
}

/** `keepCurrent`: the files of now are kept in the backup's undone/ folder first (his own "Roll back", not a cut update). */
function restoreBackup({ root, backup, keepCurrent = false }) {
  const backupRoot = path.join(root, "backups");
  if (!backup || !contains(backupRoot, backup) || !fs.existsSync(backup)) {
    return { ok: false, error: "No valid backup is available for this import." };
  }
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(backup, "import-manifest.json"), "utf8"));
    if (path.resolve(manifest.root || "") !== path.resolve(root)) {
      return { ok: false, error: "This backup belongs to a different FRIDAY workspace." };
    }
    if (manifest.kind === "files" && Array.isArray(manifest.files)) {
      return restoreFileBackup({ root, backup, manifest, keepCurrent });
    }
    const entries = Array.isArray(manifest.entries)
      ? manifest.entries
      : (manifest.tops || []).map((top) => ({
          top,
          existed: fs.existsSync(path.join(backup, top)),
        }));
    for (const entry of entries) {
      const top = String(entry.top || "");
      if (!top || top.includes("/") || top.includes("\\") || top === "." || top === "..") {
        throw new Error("Backup manifest contains an unsafe destination.");
      }
      const target = path.join(root, top);
      fs.rmSync(target, { recursive: true, force: true });
      if (entry.existed) {
        const saved = path.join(backup, top);
        if (!fs.existsSync(saved)) throw new Error(`Backup is incomplete: ${top}`);
        fs.cpSync(saved, target, { recursive: true });
      }
    }
    return { ok: true, restored: entries.map((entry) => entry.top) };
  } catch (error) {
    return { ok: false, error: String(error.message || error) };
  }
}

module.exports = {
  contains,
  createBackup,
  createFileBackup,
  freeSpaceProblem,
  restoreBackup,
};
