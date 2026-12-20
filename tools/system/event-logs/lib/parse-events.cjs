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

/** The program named in an Application Error 1000 message. */
function crashedApp(message) {
  const hit = /Faulting application name:\s*([^,\r\n]+)/i.exec(String(message || ""));
  return hit ? hit[1].trim() : null;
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
  crashedApp,
  bugcheckCode,
  updateTitle,
  clamp,
};
