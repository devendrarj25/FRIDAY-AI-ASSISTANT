// FRIDAY · agents/core/duplicate-photo-finder
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const agentFiles = require("../../../electron/agent-files.cjs");

const DEFAULT_FOLDER = path.join(os.homedir(), "Pictures");
const IMAGE = /\.(jpe?g|png|gif|webp|bmp|heic|tif?f)$/i;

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

function walk(folder, depth, maxDepth, files) {
  if (depth > maxDepth || files.length >= 2000) return;
  let entries;
  try {
    entries = fs.readdirSync(folder, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = path.join(folder, entry.name);
    if (entry.isDirectory()) walk(full, depth + 1, maxDepth, files);
    else if (entry.isFile() && IMAGE.test(entry.name)) {
      try {
        const stat = fs.statSync(full);
        files.push({ name: entry.name, path: full, bytes: stat.size });
      } catch {
        /* skip unreadable */
      }
    }
    if (files.length >= 2000) return;
  }
}

async function plan({ folder = DEFAULT_FOLDER, maxDepth = 2 } = {}, ctx = {}) {
  if (!fs.existsSync(folder)) return { ok: false, error: `Folder not found: ${folder}` };
  const files = [];
  walk(folder, 0, Number(maxDepth) || 2, files);
  const groups = [];
  const extras = [];
  // Only files that are the same to the last byte: a shared beginning and size prove nothing.
  for (const cluster of await agentFiles.sameFiles(files, { signal: ctx.signal })) {
    groups.push(cluster.map((file) => file.name));
    const [first, ...rest] = cluster;
    for (const file of rest)
      extras.push({ ...file, sameAs: first.path, keeps: path.relative(folder, first.path) });
  }
  const total = extras.reduce((sum, f) => sum + f.bytes, 0);
  return {
    ok: true,
    folder,
    scanned: files.length,
    groups: groups.length,
    candidates: extras.map((f) => ({
      name: f.name,
      path: f.path,
      size: humanSize(f.bytes),
      bytes: f.bytes,
      sameAs: f.sameAs,
      reason: `the same as ${f.keeps}`,
    })),
    reclaim: humanSize(total),
    reclaimBytes: total,
    actionable: extras.length > 0,
  };
}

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
