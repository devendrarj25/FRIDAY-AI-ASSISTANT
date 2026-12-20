// FRIDAY · tools/system/system-monitor · lib/process-list (was tools/system/process-list)
//
// tasklist / ps via electron/sandbox.cjs runCommand. Read-only. The output is parsed into program names with a
// count and the memory they use; no user name, PID, command line or folder is returned, and every name is scrubbed.
// `running: "<name>"` answers whether one program is running (a name match, never a guess).
const path = require("node:path");
const ELECTRON = path.join(__dirname, "..", "..", "..", "..", "electron");

const MAX_GROUPS = 120;

function splitCsv(line) {
  const cells = [];
  const pattern = /"((?:[^"]|"")*)"|([^,]+)/g;
  let hit;
  while ((hit = pattern.exec(line))) cells.push((hit[1] ?? hit[2] ?? "").replace(/""/g, '"'));
  return cells;
}

/** tasklist CSV (name, pid, session, session no, "12,345 K") or ps rows (pid user rss comm) to name groups. */
function parseProcessList(output, platform) {
  const groups = new Map();
  for (const raw of String(output || "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    let name = "";
    let kb = 0;
    if (platform === "win32") {
      const cells = splitCsv(line);
      name = (cells[0] || "").replace(/\.exe$/i, "");
      kb = Number(String(cells[4] || "").replace(/[^\d]/g, "")) || 0;
    } else {
      const parts = line.split(/\s+/);
      kb = Number(parts[2]) || 0;
      name = parts.slice(3).join(" ");
    }
    name = name.trim();
    if (!name) continue;
    const entry = groups.get(name) || { name, count: 0, memoryMb: 0 };
    entry.count += 1;
    entry.memoryMb += kb / 1024;
    groups.set(name, entry);
  }
  return [...groups.values()]
    .map((entry) => ({ ...entry, memoryMb: Math.round(entry.memoryMb) }))
    .sort((a, b) => b.memoryMb - a.memoryMb)
    .slice(0, MAX_GROUPS);
}

async function run(input = {}, deps = {}) {
  const win = (deps.platform || process.platform) === "win32";
  const sandbox = deps.sandbox || require(path.join(ELECTRON, "sandbox.cjs"));
  const { redactPcText } = require(path.join(ELECTRON, "pc-inventory.cjs"));
  const result = win
    ? await sandbox.runCommand("tasklist", ["/fo", "csv", "/nh"], process.cwd(), 8000)
    : await sandbox.runCommand(
        "ps",
        ["-eo", "pid,user,rss,comm", "--no-headers"],
        process.cwd(),
        8000,
      );
  const processes = parseProcessList(result.output, win ? "win32" : "posix").map((entry) => ({
    ...entry,
    name: redactPcText(entry.name).slice(0, 60),
  }));
  const wanted = String(input?.running || "")
    .toLowerCase()
    .replace(/\.exe$/, "")
    .replace(/\s+/g, "");
  const base = {
    ok: Boolean(result.ok) || processes.length > 0,
    platform: deps.platform || process.platform,
    count: processes.length,
    processes,
    ...(result.ok ? {} : { error: redactPcText(result.output).slice(0, 200) }),
  };
  if (!wanted) return base;
  const match = processes.find((entry) => entry.name.toLowerCase().replace(/\s+/g, "") === wanted);
  return { ...base, query: wanted, running: processes.length ? Boolean(match) : null };
}

module.exports = { run, parseProcessList };
