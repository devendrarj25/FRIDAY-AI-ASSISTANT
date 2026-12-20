// FRIDAY · tools/system/task-manager · lib/parse-procs
//
// Pure helpers for the Processes, Services & Startup toolkit: CPU from two samples, the process tree, the
// protected-process refusal, command-line redaction, the StartupApproved byte encoding and the service rules.
// No OS access, so the tests run them on fixture data on any machine.

/**
 * Processes FRIDAY never ends: the kernel and session core of Windows, the service hosts and the desktop shell
 * (unless the owner asks for the shell by name with allowShell), and Microsoft Defender. FRIDAY's own process
 * tree is refused too. The list only grows; ps/procs.ps1 keeps the same list for its stop op.
 */
const PROTECTED_PROCESSES = Object.freeze([
  "system",
  "idle",
  "system idle process",
  "registry",
  "memory compression",
  "secure system",
  "smss",
  "csrss",
  "wininit",
  "winlogon",
  "lsass",
  "lsaiso",
  "services",
  "svchost",
  "fontdrvhost",
  "dwm",
  "sihost",
  "sgrmbroker",
  // Microsoft Defender and Windows Security: ending them would lower this PC's defences.
  "msmpeng",
  "nissrv",
  "mpdefendercoreservice",
  "securityhealthservice",
  "mssense",
]);
const PROTECTED_PIDS = Object.freeze([0, 4]);
const SHELL = "explorer";

/** Services FRIDAY never stops or restarts: without them Windows itself breaks or loses its defences. */
const PROTECTED_SERVICES = Object.freeze([
  "rpcss",
  "rpceptmapper",
  "dcomlaunch",
  "lsm",
  "samss",
  "eventlog",
  "winmgmt",
  "plugplay",
  "power",
  "profsvc",
  "bfe",
  "mpssvc",
  "windefend",
  "wdnissvc",
  "mdcoresvc",
  "sense",
  "securityhealthservice",
  "sgrmbroker",
  "wscsvc",
  "cryptsvc",
  "schedule",
  "gpsvc",
  "brokerinfrastructure",
  "coremessagingregistrar",
  "systemeventsbroker",
  "usermanager",
]);

/** A Windows service key name: letters, digits, `_ . -` only (it is passed to `sc` as one argument). */
const SERVICE_NAME = /^[A-Za-z0-9_.-]{1,128}$/;

const bare = (name) =>
  String(name || "")
    .trim()
    .toLowerCase()
    .replace(/\.exe$/, "");

/** Why a process may not be ended, or null when it may. `own` is the set of FRIDAY's own pids. */
function protectedReason(proc, { own = new Set(), allowShell = false } = {}) {
  const pid = Number(proc && proc.pid);
  const name = bare(proc && proc.name);
  if (PROTECTED_PIDS.includes(pid)) return "a core Windows process";
  if (PROTECTED_PROCESSES.includes(name)) return `${name} is a core Windows process`;
  if (name === SHELL && !allowShell)
    return "explorer is the desktop shell (say allowShell to restart it)";
  if (own.has(pid)) return "it is part of FRIDAY";
  return null;
}

/** Every pid at or below `root` in a [{pid, ppid}] list (a pid is never its own ancestor twice). */
function descendants(processes, root) {
  const children = new Map();
  for (const proc of processes || []) {
    if (proc.pid === proc.ppid) continue;
    if (!children.has(proc.ppid)) children.set(proc.ppid, []);
    children.get(proc.ppid).push(proc.pid);
  }
  const out = new Set([root]);
  const queue = [root];
  while (queue.length) {
    for (const child of children.get(queue.shift()) || []) {
      if (out.has(child)) continue;
      out.add(child);
      queue.push(child);
    }
  }
  return out;
}

/** FRIDAY's own pids: its main process tree and the chain of parents that launched it. */
function ownTree(processes, selfPid) {
  const own = descendants(processes, selfPid);
  const byPid = new Map((processes || []).map((proc) => [proc.pid, proc]));
  let at = byPid.get(selfPid);
  // The launcher above main (an electron helper or the dev shell) is FRIDAY's too, up to explorer.
  for (let hop = 0; at && hop < 3; hop += 1) {
    const parent = byPid.get(at.ppid);
    if (!parent || bare(parent.name) === SHELL || PROTECTED_PROCESSES.includes(bare(parent.name)))
      break;
    if (!/friday|electron|node/.test(bare(parent.name))) break;
    own.add(parent.pid);
    at = parent;
  }
  return own;
}

/** Nested tree under `rootPid` (or every root when none), depth-capped. */
function buildTree(processes, rootPid = null, maxDepth = 6) {
  const list = (processes || []).map((proc) => ({ ...proc }));
  const byPid = new Map(list.map((proc) => [proc.pid, proc]));
  const kids = new Map();
  for (const proc of list) {
    if (proc.pid === proc.ppid) continue;
    if (!kids.has(proc.ppid)) kids.set(proc.ppid, []);
    kids.get(proc.ppid).push(proc);
  }
  const node = (proc, depth, seen) => ({
    pid: proc.pid,
    name: proc.name,
    memoryMB: proc.ws != null ? Math.round(Number(proc.ws) / 1048576) : null,
    children:
      depth >= maxDepth
        ? []
        : (kids.get(proc.pid) || [])
            .filter((child) => !seen.has(child.pid))
            .map((child) => node(child, depth + 1, new Set([...seen, child.pid]))),
  });
  if (rootPid != null) {
    const root = byPid.get(rootPid);
    return root ? [node(root, 0, new Set([root.pid]))] : [];
  }
  const roots = list.filter((proc) => !byPid.has(proc.ppid) || proc.ppid === proc.pid);
  return roots.map((root) => node(root, 0, new Set([root.pid])));
}

/** CPU % per process from two Get-Process samples (CPU seconds), across all cores; plus memory. */
function computeTop(sample, by = "cpu", limit = 15) {
  const before = new Map((sample.first || []).map((row) => [row.pid, Number(row.cpu) || 0]));
  const seconds = Math.max(0.1, Number(sample.elapsedMs || 1000) / 1000);
  const cores = Math.max(1, Number(sample.cores) || 1);
  const rows = (sample.second || []).map((row) => {
    const delta = before.has(row.pid)
      ? Math.max(0, (Number(row.cpu) || 0) - before.get(row.pid))
      : 0;
    return {
      pid: row.pid,
      name: row.name,
      cpuPercent: Math.round((delta / seconds / cores) * 1000) / 10,
      memoryMB: Math.round((Number(row.ws) || 0) / 1048576),
    };
  });
  const key = by === "memory" ? "memoryMB" : "cpuPercent";
  return rows
    .filter((row) => row.pid !== 0)
    .sort((a, b) => b[key] - a[key] || b.memoryMB - a.memoryMB)
    .slice(0, Math.max(1, Math.min(50, limit)));
}

const SECRET_WORD =
  "(?:pass(?:word|wd)?|pwd|token|secret|api[_-]?key|apikey|auth(?:orization)?|credential)";

/** Hide secret-looking values in a command line: `--token=x`, `--password x`, `user:pass@host`. */
function redactCommandLine(text) {
  if (text == null) return null;
  return String(text)
    .replace(
      new RegExp(`([\\w.-]*${SECRET_WORD}[\\w.-]*\\s*[=:]\\s*)("[^"]*"|\\S+)`, "gi"),
      "$1***",
    )
    .replace(
      new RegExp(`(--?[\\w.-]*${SECRET_WORD}[\\w.-]*)\\s+("[^"]*"|[^\\s-]\\S*)`, "gi"),
      "$1 ***",
    )
    .replace(/(\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+):[^\s@/]+@/gi, "$1:***@")
    .slice(0, 2000);
}

/** StartupApproved: an even first byte (02, 06) is enabled, an odd one (03, 07) disabled; no value is enabled. */
function startupEnabled(hex) {
  if (!hex) return true;
  const first = parseInt(String(hex).slice(0, 2), 16);
  return Number.isFinite(first) ? first % 2 === 0 : true;
}

/** The 12-byte StartupApproved value Task Manager writes: 02 + zeros, or 03 + three zeros + FILETIME now. */
function approvedBytes(enable, nowMs = Date.now()) {
  const buf = Buffer.alloc(12);
  if (enable) {
    buf[0] = 0x02;
  } else {
    buf[0] = 0x03;
    const filetime = BigInt(Math.floor(nowMs)) * 10000n + 116444736000000000n;
    buf.writeBigUInt64LE(filetime, 4);
  }
  return buf.toString("hex");
}

/** Where a startup entry's StartupApproved value lives, by the location the read reported. */
const STARTUP_TARGET = Object.freeze({
  "user-run": { hive: "HKCU", sub: "Run", admin: false },
  "machine-run": { hive: "HKLM", sub: "Run", admin: true },
  "machine-run32": { hive: "HKLM", sub: "Run32", admin: true },
  "user-folder": { hive: "HKCU", sub: "StartupFolder", admin: false },
  "machine-folder": { hive: "HKLM", sub: "StartupFolder", admin: true },
});

/** Startup rows as the owner sees them (enabled from the approved bytes; the command line redacted). */
function startupRows(entries) {
  return (entries || []).map((entry) => ({
    name: entry.name,
    command: redactCommandLine(entry.command),
    location: entry.location,
    enabled: startupEnabled(entry.approved),
    forAllUsers: Boolean(STARTUP_TARGET[entry.location] && STARTUP_TARGET[entry.location].admin),
  }));
}

/** Services filtered by a name or display-name fragment and a state. */
function filterServices(services, { filter = "", state = "all" } = {}) {
  const needle = String(filter || "").toLowerCase();
  return (services || [])
    .filter((svc) => state === "all" || String(svc.state || "").toLowerCase() === state)
    .filter(
      (svc) =>
        !needle ||
        String(svc.name || "")
          .toLowerCase()
          .includes(needle) ||
        String(svc.displayName || "")
          .toLowerCase()
          .includes(needle),
    )
    .sort((a, b) => String(a.displayName).localeCompare(String(b.displayName)));
}

/** Restart Manager application types, in words. */
const RM_TYPE = Object.freeze({
  0: "unknown",
  1: "app window",
  2: "app",
  3: "service",
  4: "explorer",
  5: "console",
  1000: "critical",
});

module.exports = {
  PROTECTED_PROCESSES,
  PROTECTED_PIDS,
  PROTECTED_SERVICES,
  SERVICE_NAME,
  STARTUP_TARGET,
  RM_TYPE,
  protectedReason,
  descendants,
  ownTree,
  buildTree,
  computeTop,
  redactCommandLine,
  startupEnabled,
  approvedBytes,
  startupRows,
  filterServices,
};
