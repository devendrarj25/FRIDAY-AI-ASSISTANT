// FRIDAY · agents/core/duplicate-pdf-finder
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const { execFileSync } = require("node:child_process");
const agentFiles = require("../../../electron/agent-files.cjs");

const SKIP = new Set([
  "node_modules",
  ".git",
  "dist",
  "release",
  ".venv",
  "__pycache__",
  ".next",
  "coverage",
  "win-unpacked",
]);

function humanSize(bytes) {
  const units = ["B", "KB", "MB", "GB"];
  let value = Number(bytes) || 0;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${Math.round(value * 10) / 10} ${units[unit]}`;
}

function missing(folder) {
  return {
    ok: true,
    folder,
    scanned: 0,
    candidates: [],
    count: 0,
    reclaim: "0 B",
    reclaimBytes: 0,
    actionable: false,
    note: `Folder not found: ${folder}`,
  };
}

function walk(folder, depth, maxDepth, onFile, onDir) {
  if (depth > maxDepth) return;
  let entries;
  try {
    entries = fs.readdirSync(folder, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = path.join(folder, entry.name);
    if (entry.isDirectory()) {
      if (onDir) onDir(full, entry.name);
      if (SKIP.has(entry.name) || entry.name === "." || entry.name === "..") continue;
      walk(full, depth + 1, maxDepth, onFile, onDir);
    } else if (entry.isFile() && onFile) {
      try {
        const stat = fs.statSync(full);
        onFile({
          name: entry.name,
          path: full,
          bytes: stat.size,
          mtime: stat.mtimeMs,
          mode: stat.mode,
        });
      } catch {
        /* skip unreadable */
      }
    }
  }
}

function hashOf(file, bytes = 262144) {
  const fd = fs.openSync(file, "r");
  try {
    const buffer = Buffer.alloc(bytes);
    const read = fs.readSync(fd, buffer, 0, bytes, 0);
    return crypto.createHash("sha1").update(buffer.subarray(0, read)).digest("hex");
  } finally {
    fs.closeSync(fd);
  }
}

function readText(file, limit = 200000) {
  try {
    const stat = fs.statSync(file);
    if (stat.size > limit)
      return fs.readFileSync(file, { encoding: "utf8", flag: "r" }).slice(0, limit);
    return fs.readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

const DEFAULT_FOLDER = agentFiles.defaultFolder("Documents");

async function plan(input = {}, ctx = {}) {
  const folder = input.folder || DEFAULT_FOLDER;
  const maxDepth = Number(input.maxDepth) || 3;
  if (!fs.existsSync(folder)) return missing(folder);
  const files = [];
  walk(folder, 0, maxDepth, (file) => {
    if (/\.pdf$/i.test(file.name)) files.push(file);
  });
  const extras = [];
  // Only files that are the same to the last byte: a shared beginning and size prove nothing.
  for (const [first, ...rest] of await agentFiles.sameFiles(files, { signal: ctx.signal }))
    for (const file of rest)
      extras.push({
        ...file,
        size: humanSize(file.bytes),
        duplicateOf: first.name,
        sameAs: first.path,
        reason: `the same as ${path.relative(folder, first.path)}`,
      });
  const reclaimBytes = extras.reduce((s, f) => s + f.bytes, 0);
  return {
    ok: true,
    folder,
    scanned: files.length,
    candidates: extras.slice(0, 400),
    count: extras.length,
    reclaim: humanSize(reclaimBytes),
    reclaimBytes,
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

module.exports = { plan, run };
