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

/**
 * The programs that hold the microphone now, from what `reg query` prints: a last use that has no end yet. A desktop
 * program that crashed leaves such an entry behind for good, so with the list of running programs (`running`) one that
 * does not run is no user. A Store app is named by its package, which that list does not show: it counts as before.
 */
function microphoneUsers(text, running = []) {
  const alive = new Set(running.map((name) => String(name).toLowerCase()));
  const users = [];
  let key = "";
  for (const line of String(text || "").split(/\r?\n/)) {
    if (/^HKEY_/i.test(line)) key = line.trim();
    else if (/\bLastUsedTimeStop\b.*\b0x0\s*$/i.test(line) && key) {
      // A desktop program is written as its path with # for \, a Store app as its package name.
      const last = key.split("\\").pop() || "";
      const name = last.split("#").pop() || last;
      if (alive.size && /\.exe$/i.test(name) && !alive.has(name.toLowerCase())) continue;
      users.push(name);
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

/** One answer serves everybody who asks within this time: the voice session and the plugins ask the same question. */
const SHARED_MS = 3000;
let shared = { at: 0, answer: null, open: false };

/** Is a call on? Two short Windows reads, never two of them at once. */
function status(run = defaultRun, platform = process.platform) {
  if (run !== defaultRun) return readStatus(run, platform);
  const now = Date.now();
  // A slow read is joined for as long as it runs; its answer then counts from when it came.
  if (shared.open || (shared.answer && now >= shared.at && now - shared.at <= SHARED_MS))
    return shared.answer;
  const answer = readStatus(run, platform);
  const mine = { at: now, answer, open: true };
  shared = mine;
  const settled = () => {
    mine.open = false;
    mine.at = Date.now();
  };
  answer.then(settled, settled);
  return answer;
}

async function readStatus(run, platform) {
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
    const app = callOf(microphoneUsers(microphone, names)) || zoom;
    return { ok: true, meeting: Boolean(app), app, names, reason: "" };
  }
  return { ok: true, meeting: meetingDetected(names), app: zoom, names, reason: "" };
}

module.exports = { meetingDetected, microphoneUsers, callOf, status };
