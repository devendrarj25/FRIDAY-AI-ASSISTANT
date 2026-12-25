// FRIDAY · agents/core/git-dirty-scanner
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

function plan(input = {}) {
  const folder = input.folder || DEFAULT_FOLDER;
  if (!fs.existsSync(folder)) return missing(folder);
  const gitDir = path.join(folder, ".git");
  if (!fs.existsSync(gitDir)) {
    return {
      ok: true,
      folder,
      scanned: 0,
      candidates: [],
      count: 0,
      actionable: false,
      note: "No .git directory in this folder.",
    };
  }
  let output = "";
  try {
    output = execFileSync("git", ["-C", folder, "status", "--porcelain=v1", "-b"], {
      encoding: "utf8",
      timeout: 20000,
      windowsHide: true,
    });
  } catch (error) {
    return {
      ok: true,
      folder,
      scanned: 0,
      candidates: [],
      count: 0,
      actionable: false,
      note: String(error.message || error),
    };
  }
  const lines = String(output)
    .split(/\n/)
    .filter((line) => line && !line.startsWith("##"));
  const branch =
    String(output)
      .split(/\n/)
      .find((line) => line.startsWith("##")) || "";
  const candidates = lines.slice(0, 400).map((line) => ({
    name: line.slice(3),
    path: path.join(folder, line.slice(3).trim()),
    bytes: 0,
    status: line.slice(0, 2),
    reason: "git dirty",
  }));
  return {
    ok: true,
    folder,
    branch,
    scanned: candidates.length,
    candidates,
    count: candidates.length,
    actionable: candidates.length > 0,
  };
}

async function run(input = {}) {
  const preview = plan(input);
  if (!preview.ok) return preview;
  const dryRun = input.dryRun !== false;
  if (dryRun) return { ...preview, dryRun: true };
  if (!input.approved)
    return { ...preview, dryRun: true, error: "Recording this report requires an approved plan." };
  return { ...preview, dryRun: false, applied: "report-only" };
}

module.exports = { plan, run };
