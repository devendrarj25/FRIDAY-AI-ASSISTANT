// FRIDAY · agents/core/stale-download-scanner
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const agentFiles = require("../../../electron/agent-files.cjs");

const DEFAULT_FOLDER = path.join(os.homedir(), "Downloads");
const RISKY = /\.(exe|bat|cmd|scr|ps1|vbs|js|msi|com|pif|hta|dll|reg)$/i;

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

function plan({ folder = DEFAULT_FOLDER, olderThanDays = 30 } = {}) {
  if (!fs.existsSync(folder)) return { ok: false, error: `Folder not found: ${folder}` };
  const cutoff = Date.now() - Number(olderThanDays) * 86400000;
  const candidates = [];
  let scanned = 0;
  for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    scanned += 1;
    if (!RISKY.test(entry.name)) continue;
    const full = path.join(folder, entry.name);
    let stat;
    try {
      stat = fs.statSync(full);
    } catch {
      continue;
    }
    if (stat.mtimeMs >= cutoff) continue;
    candidates.push({
      name: entry.name,
      path: full,
      size: humanSize(stat.size),
      bytes: stat.size,
      age: `${Math.round((Date.now() - stat.mtimeMs) / 86400000)}d`,
      reason: "stale risky download",
    });
    if (candidates.length >= 200) break;
  }
  const total = candidates.reduce((sum, f) => sum + f.bytes, 0);
  return {
    ok: true,
    folder,
    olderThanDays: Number(olderThanDays),
    scanned,
    candidates,
    reclaim: humanSize(total),
    reclaimBytes: total,
    actionable: candidates.length > 0,
  };
}

async function run(input = {}, ctx = {}) {
  const preview = plan(input);
  if (!preview.ok) return preview;
  const dryRun = input.dryRun !== false;
  if (dryRun) return { ...preview, dryRun: true, deleted: [] };
  if (!input.approved)
    return { ...preview, dryRun: true, error: "Deletion requires an approved plan." };
  const done = await agentFiles.removeAll(preview.candidates, input, ctx);
  return { ...preview, dryRun: false, ...done, freed: agentFiles.freed(preview.candidates, done) };
}

module.exports = { plan, run, DEFAULT_FOLDER };
