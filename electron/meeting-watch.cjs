/**
 * FRIDAY · call and meeting pause.
 *
 * A call is on when a meeting program or a browser holds the microphone now: Windows itself keeps that list (the same
 * one its privacy page shows), so Teams waiting in the tray is no meeting, and a call in the browser is one. Only when
 * that list cannot be read does a known meeting process count. Off Windows this returns unsupported and does not spawn
 * anything. The Windows reads are unverified until the owner's PC runs them.
 */
const { execFile } = require("child_process");

const MEETING = [/teams/i, /zoom/i, /cpthost/i, /webex/i, /skype/i];
/** Programs that are only a call while they hold the microphone. */
const CALLS = [
  ...MEETING,
  /slack/i,
  /discord/i,
  /whatsapp/i,
  /telegram/i,
  /signal/i,
  /gotomeeting/i,
];
const BROWSERS = /^(?:chrome|msedge|firefox|brave|opera|vivaldi|arc)(?:\.exe)?$/i;
/** The window of a Zoom meeting itself, which is there only while one is on. */
const IN_CALL = /^cpthost/i;
const MICROPHONE =
  "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone";

function meetingDetected(names) {
  return (names || []).some((name) => MEETING.some((pattern) => pattern.test(String(name))));
}

/** The programs that hold the microphone now, from what `reg query` prints: a last use that has no end yet. */
function microphoneUsers(text) {
  const users = [];
  let key = "";
  for (const line of String(text || "").split(/\r?\n/)) {
    if (/^HKEY_/i.test(line)) key = line.trim();
    else if (/\bLastUsedTimeStop\b.*\b0x0\s*$/i.test(line) && key) {
      // A desktop program is written as its path with # for \, a Store app as its package name.
      const last = key.split("\\").pop() || "";
      users.push(last.split("#").pop() || last);
    }
  }
  return [...new Set(users)];
}

/** Which of these is a call: a meeting program or a browser. "" when none is. */
function callOf(users) {
  const app = (users || []).find(
    (name) => BROWSERS.test(name) || CALLS.some((pattern) => pattern.test(name)),
  );
  if (!app) return "";
  return BROWSERS.test(app)
    ? "Browser"
    : app
        .replace(/_[a-z0-9]{13}$/i, "")
        .replace(/\.exe$/i, "")
        .replace(/^.*\./, "");
}

const defaultRun = (file, args) =>
  new Promise((resolve) => {
    execFile(file, args, { timeout: 4000, windowsHide: true }, (error, stdout) =>
      resolve(error ? null : String(stdout || "")),
    );
  });

async function status(run = defaultRun, platform = process.platform) {
  if (platform !== "win32") return { ok: true, meeting: false, names: [], reason: "unsupported" };
  const [microphone, tasks] = await Promise.all([
    run("reg", ["query", MICROPHONE, "/s", "/v", "LastUsedTimeStop"]),
    run("tasklist", ["/FO", "CSV", "/NH"]),
  ]);
  if (microphone === null && tasks === null)
    return { ok: false, meeting: false, names: [], reason: "unsupported" };
  const names = String(tasks || "")
    .split(/\r?\n/)
    .map((line) => line.split(",")[0]?.replace(/"/g, "") || "")
    .filter(Boolean);
  const zoom = names.find((name) => IN_CALL.test(name)) ? "Zoom" : "";
  if (microphone !== null) {
    const app = callOf(microphoneUsers(microphone)) || zoom;
    return { ok: true, meeting: Boolean(app), app, names, reason: "" };
  }
  return { ok: true, meeting: meetingDetected(names), app: zoom, names, reason: "" };
}

module.exports = { meetingDetected, microphoneUsers, callOf, status };
