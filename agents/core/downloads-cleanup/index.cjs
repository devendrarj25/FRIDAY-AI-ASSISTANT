// FRIDAY · agents/core/downloads-cleanup
//
// Real agent. Two phases:
//   plan()  — reads the folder and returns the exact file list it would remove
//   run()   — moves to the Recycle Bin ONLY the files in an approved plan (dryRun defaults true)
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const agentFiles = require("../../../electron/agent-files.cjs");

const DEFAULT_FOLDER = path.join(os.homedir(), "Downloads");

function humanSize(bytes) {
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${Math.round(value * 10) / 10} ${units[unit]}`;
}

async function plan({ folder = DEFAULT_FOLDER, olderThanDays = 60, largeMb = 512 } = {}, ctx = {}) {
  if (!fs.existsSync(folder)) return { ok: false, error: `Folder not found: ${folder}` };
  const cutoff = Date.now() - Number(olderThanDays) * 86400000;
  const files = [];
  for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const full = path.join(folder, entry.name);
    let stat;
    try {
      stat = fs.statSync(full);
    } catch {
      continue;
    }
    files.push({ name: entry.name, path: full, bytes: stat.size, mtime: stat.mtimeMs });
  }

  // The newest copy stays: an old copy that is also stale must never take a fresh one with it.
  const newestFirst = [...files].sort((a, b) => b.mtime - a.mtime);
  const duplicates = [];
  for (const [first, ...rest] of await agentFiles.sameFiles(newestFirst, { signal: ctx.signal }))
    for (const file of rest)
      duplicates.push({ ...file, duplicateOf: first.name, twin: first.path });

  const stale = files.filter((f) => f.mtime < cutoff);
  const large = files.filter((f) => f.bytes > Number(largeMb) * 1048576);
  const candidates = [...new Map([...stale, ...duplicates].map((f) => [f.path, f])).values()];
  const total = candidates.reduce((sum, f) => sum + f.bytes, 0);

  return {
    ok: true,
    folder,
    olderThanDays: Number(olderThanDays),
    scanned: files.length,
    stale: stale.length,
    duplicates: duplicates.length,
    large: large.map((f) => ({ name: f.name, size: humanSize(f.bytes) })),
    candidates: candidates.map((f) => ({
      name: f.name,
      path: f.path,
      bytes: f.bytes,
      size: humanSize(f.bytes),
      age: `${Math.round((Date.now() - f.mtime) / 86400000)}d`,
      // A fresh duplicate goes only while its newer twin is still there.
      ...(f.twin && f.mtime >= cutoff ? { sameAs: f.twin } : {}),
      reason: f.duplicateOf ? `duplicate of ${f.duplicateOf}` : "stale",
    })),
    reclaim: humanSize(total),
    reclaimBytes: total,
    actionable: candidates.length > 0,
  };
}

/**
 * dryRun defaults to true: nothing is ever deleted unless the caller has shown
 * the plan to the owner and explicitly passes dryRun:false with approved:true.
 */
async function run(input = {}, ctx = {}) {
  const preview = await plan(input, ctx);
  if (!preview.ok) return preview;
  const dryRun = input.dryRun !== false;
  if (dryRun) return { ...preview, dryRun: true, deleted: [] };
  if (!input.approved)
    return { ...preview, dryRun: true, error: "Deletion requires an approved plan." };

  const done = await agentFiles.removeAll(preview.candidates, input, ctx);
  return { ...preview, dryRun: false, ...done, freed: agentFiles.freed(preview.candidates, done) };
}

module.exports = { plan, run, DEFAULT_FOLDER };
