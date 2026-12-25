// FRIDAY · tools/system/event-logs · lib/parse-events
//
// Pure rules for the Event Logs toolkit: the log allowlist (the Security log is refused), level words, the
// shape of an event (message capped and marked untrusted), and the presets each action asks for. No OS access.

/** The logs FRIDAY reads. Security is never on this list: it needs administrator rights and holds sign-ins. */
const LOGS = Object.freeze([
  "System",
  "Application",
  "Setup",
  "Microsoft-Windows-WindowsUpdateClient/Operational",
  "Microsoft-Windows-Diagnostics-Performance/Operational",
  "Microsoft-Windows-TaskScheduler/Operational",
  "Microsoft-Windows-Windows Defender/Operational",
  "Microsoft-Windows-Kernel-Power/Thermal-Operational",
  "Microsoft-Windows-Time-Service/Operational",
]);

const LEVELS = Object.freeze({ critical: 1, error: 2, warning: 3, info: 4 });
const LEVEL_WORDS = Object.freeze({
  0: "info",
  1: "critical",
  2: "error",
  3: "warning",
  4: "info",
  5: "verbose",
});
const MESSAGE_MAX = 1000;

/** The allowlisted spelling of a log, or a refusal. */
function checkLog(log) {
  const wanted = String(log || "")
    .trim()
    .toLowerCase();
  if (wanted === "security" || /(^|\/)security$/.test(wanted))
    return {
      ok: false,
      refused: true,
      error:
        "FRIDAY does not read the Security log (it holds sign-in records and needs administrator rights).",
    };
  const hit = LOGS.find((name) => name.toLowerCase() === wanted);
  return hit
    ? { ok: true, log: hit }
    : { ok: false, error: `log must be one of: ${LOGS.join(", ")}.` };
}

/** Events as returned to FRIDAY: newest first, message capped and flagged as untrusted text. */
function shapeEvents(rows, limit = 50) {
  return (rows || [])
    .map((row) => ({
      time: row.time || null,
      log: row.log || null,
      level: LEVEL_WORDS[row.level] || "info",
      source: row.provider || row.source || null,
      id: Number(row.id),
      message: String(row.message || "")
        .replace(/\s+\n/g, "\n")
        .trim()
        .slice(0, MESSAGE_MAX),
    }))
    .sort((a, b) => String(b.time).localeCompare(String(a.time)))
    .slice(0, limit);
}

const BOOT_IDS = Object.freeze({
  6005: "started",
  6006: "clean shutdown",
  6008: "unexpected shutdown",
  41: "restarted without a clean shutdown",
  1074: "shutdown or restart requested",
});
/** Kernel events of a start. Fast Startup resumes the kernel, so it writes 27 but never 6005. */
const KERNEL_BOOT = Object.freeze({
  providers: ["Microsoft-Windows-Kernel-Boot", "Microsoft-Windows-Kernel-General"],
  ids: [12, 27],
});

/** What a boot-history event says, or null for one that is not about starting or stopping. */
function bootWhat(ev) {
  if (/Kernel-General$/i.test(ev.source || "")) return ev.id === 12 ? "started" : null;
  if (/Kernel-Boot$/i.test(ev.source || "")) {
    if (ev.id !== 27) return null;
    const type = Number((/0x[0-9a-f]+/i.exec(ev.message) || [0])[0]);
    return ["started", "started (Fast Startup)", "woke from hibernation"][type] || "started";
  }
  return BOOT_IDS[ev.id] || null;
}

/** How many times the PC started: one start writes up to three events within a few minutes. */
function countBoots(events) {
  const times = events
    .filter((ev) => /^started/.test(ev.what || ""))
    .map((ev) => Date.parse(ev.time))
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  return times.filter((at, i) => i === 0 || at - times[i - 1] > 3 * 60_000).length;
}

/** The program an Application Error 1000, Application Hang 1002 or Windows Error Reporting 1001 message names. */
function crashedApp(message) {
  const text = String(message || "");
  const hit =
    /Faulting application name:\s*([^,\r\n]+)/i.exec(text) ||
    /^\s*The program (.+?) version \S+ stopped/i.exec(text) ||
    /^\s*P1:\s*(\S[^\r\n]*)/im.exec(text);
  return hit ? hit[1].trim() : null;
}

/**
 * One entry per crash or hang. Windows Error Reporting (1001) writes its own record of the same failure seconds or
 * minutes later, and sometimes two; such a record joins the crash it belongs to and counts only when it stands alone.
 */
function crashEntries(events) {
  const at = (ev) => Date.parse(ev.time) || 0;
  const oldest = [...events].sort((a, b) => at(a) - at(b));
  const entries = [];
  const reports = new Set();
  for (const ev of oldest.filter((row) => row.id !== 1001))
    entries.push({ ...ev, app: crashedApp(ev.message), kind: ev.id === 1002 ? "hang" : "crash" });
  for (const ev of oldest.filter((row) => row.id === 1001)) {
    if (!/APPCRASH|AppHang|BEX|CLR20r3|MoAppCrash/i.test(ev.message)) continue;
    const report = (/Report Id:\s*([0-9a-f-]{36})/i.exec(ev.message) || [])[1];
    if (report && reports.has(report)) continue;
    if (report) reports.add(report);
    const app = crashedApp(ev.message);
    const same = entries.find(
      (row) =>
        !row.reported &&
        app &&
        String(row.app || "").toLowerCase() === app.toLowerCase() &&
        Math.abs(at(ev) - at(row)) <= 10 * 60_000,
    );
    if (same) same.reported = true;
    else
      entries.push({
        ...ev,
        app,
        kind: /AppHang/i.test(ev.message) ? "hang" : "crash",
        reported: true,
      });
  }
  return entries.map(({ reported: _reported, ...row }) => row).sort((a, b) => at(b) - at(a));
}

/** The bugcheck code in a WER-SystemErrorReporting 1001 message. */
function bugcheckCode(message) {
  const hit = /bugcheck was:\s*(0x[0-9a-f]+)/i.exec(String(message || ""));
  return hit ? hit[1].toLowerCase() : null;
}

/** The update named in a WindowsUpdateClient 19, 20 or 43 message. */
function updateTitle(message) {
  const hit = /(?:following update|installation of the update)[^:]*:\s*(.+?)(?:\r?\n|$)/i.exec(
    String(message || ""),
  );
  return hit ? hit[1].trim() : null;
}

/** Clamp a number param into [min, max] with a default. */
function clamp(value, min, max, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : fallback;
}

module.exports = {
  LOGS,
  LEVELS,
  MESSAGE_MAX,
  BOOT_IDS,
  checkLog,
  shapeEvents,
  KERNEL_BOOT,
  bootWhat,
  countBoots,
  crashedApp,
  crashEntries,
  bugcheckCode,
  updateTitle,
  clamp,
};
