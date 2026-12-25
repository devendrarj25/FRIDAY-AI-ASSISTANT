// FRIDAY · tools/filesystem/backup-sync · lib/tree
//
// The Node engine of Backup & Sync (every OS; Robocopy is used on Windows): list two folders, tell what is new,
// changed or extra, copy what a backup needs (never deleting), and hash a sample to verify a copy.

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { walk, globToRegExp } = require("../../disk-analyzer/lib/walk.cjs");
const { splitExcludes } = require("./robocopy.cjs");

/** Two times within 2 s are the same time (FAT and exFAT keep 2-second times). */
const SLACK_MS = 2000;

/** Every file under dir: Map(rel -> {bytes, mtimeMs}), plus the folders. */
async function list(dir, { exclude = [], maxEntries = 200000 } = {}) {
  const { files: xf, dirs: xd } = splitExcludes(exclude);
  const fileRes = xf.map(globToRegExp);
  const dirNames = new Set(xd.map((d) => d.toLowerCase()));
  const files = new Map();
  const dirs = new Set();
  const walked = await walk(
    dir,
    (e) => {
      if (e.link) return undefined;
      if (e.dir) {
        if (dirNames.has(e.name.toLowerCase())) return "skip";
        dirs.add(e.rel);
        return undefined;
      }
      if (fileRes.some((re) => re.test(e.rel))) return undefined;
      files.set(e.rel, { bytes: e.bytes, mtimeMs: e.mtimeMs });
      return undefined;
    },
    { maxEntries },
  );
  return { files, dirs, truncated: walked.truncated };
}

/** What differs between source and destination listings. */
function diff(src, dst) {
  const added = [];
  const newer = [];
  const older = [];
  const changed = [];
  const extra = [];
  for (const [rel, a] of src.files) {
    const b = dst.files.get(rel);
    if (!b) added.push(rel);
    else if (a.mtimeMs > b.mtimeMs + SLACK_MS) newer.push(rel);
    else if (a.mtimeMs < b.mtimeMs - SLACK_MS) older.push(rel);
    else if (a.bytes !== b.bytes) changed.push(rel);
  }
  for (const rel of dst.files.keys()) if (!src.files.has(rel)) extra.push(rel);
  const extraDirs = [...dst.dirs].filter((d) => !src.dirs.has(d));
  return { added, newer, older, changed, extra, extraDirs };
}

async function copyOne(from, to) {
  await fs.promises.mkdir(path.dirname(to), { recursive: true });
  await fs.promises.copyFile(from, to);
  const st = await fs.promises.stat(from);
  await fs.promises.utimes(to, st.atime, st.mtime);
}

/** Copy the named relative files from source to dest: { copied, bytes, failed }. */
/** Copies the listed files; `stopped()` (Stop everything) ends it between two files. */
async function copyFiles(source, dest, rels, srcFiles, stopped = () => false) {
  let copied = 0;
  let bytes = 0;
  const failed = [];
  for (const rel of rels) {
    if (stopped()) break;
    try {
      await copyOne(path.join(source, rel), path.join(dest, rel));
      copied += 1;
      bytes += (srcFiles.get(rel) || {}).bytes || 0;
    } catch (error) {
      failed.push({ path: rel, error: String(error.message || error).slice(0, 200) });
    }
  }
  return { copied, bytes, failed };
}

async function sha256(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    fs.createReadStream(file)
      .on("error", reject)
      .on("data", (chunk) => hash.update(chunk))
      .on("end", () => resolve(hash.digest("hex")));
  });
}

/** An evenly spread sample of n items (stable, so a re-run checks the same files). */
function sample(items, n) {
  const sorted = [...items].sort();
  if (sorted.length <= n) return sorted;
  const step = sorted.length / n;
  return Array.from({ length: n }, (_, i) => sorted[Math.floor(i * step)]);
}

module.exports = { list, diff, copyFiles, sha256, sample, SLACK_MS };
