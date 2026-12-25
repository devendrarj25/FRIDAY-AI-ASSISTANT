// FRIDAY · tools/system/task-scheduler · lib/parse-sched
//
// Pure rules and parsers for the Task Scheduler toolkit: the \FRIDAY\ confinement of every change, the
// create-request check (open a file or run a FRIDAY workflow, never a free-form command), the task XML
// parser and the last-result words. No OS access, so the tests run them on fixture text on any machine.
const path = require("node:path");

/** The one folder FRIDAY changes. Every write names a task inside it; the path is never the caller's. */
const FRIDAY_FOLDER = "\\FRIDAY\\";
const TASK_NAME = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/;
const TASK_FOLDER = /^\\(?:[A-Za-z0-9 ._-]+\\)*$/;
const WORKFLOW_ID = /^[A-Za-z0-9._-]{1,80}$/;
/**
 * File types Windows runs, installs or follows rather than opens as a document: an open-a-file task never
 * targets one (sched.ps1 refuses the same list).
 */
const PROGRAM_TYPE =
  /\.(exe|com|bat|cmd|pif|scr|cpl|msi|msp|mst|msc|msix|msixbundle|appx|appxbundle|appinstaller|application|appref-ms|gadget|ps1|psm1|psd1|ps1xml|psc1|vb|vbs|vbe|js|jse|ws|wsf|wsc|wsh|hta|jar|py|pyw|pyc|lnk|url|website|scf|inf|reg|chm|hlp|xll|xbap|iqy|slk|diagcab|settingcontent-ms|library-ms|search-ms|searchconnector-ms|theme|themepack|deskthemepack|sys|dll|ocx)$/i;
const TRIGGERS = Object.freeze(["once", "daily", "weekly", "logon"]);
const KINDS = Object.freeze(["open_file", "run_friday_workflow"]);
const DAYS = Object.freeze([
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
]);

/**
 * A change's target, confined to \FRIDAY\. A bare name lands there; a name that carries any other folder
 * (or any path separator at all) is refused, so "\Microsoft\Windows\Defrag\ScheduledDefrag" can never be
 * enabled, disabled, run or deleted.
 */
function fridayTask(name) {
  let value = String(name || "").trim();
  if (value.toUpperCase().startsWith(FRIDAY_FOLDER)) value = value.slice(FRIDAY_FOLDER.length);
  if (/[\\/]/.test(value))
    return {
      ok: false,
      refused: true,
      error: "FRIDAY changes only tasks in its own \\FRIDAY\\ folder.",
    };
  if (!TASK_NAME.test(value))
    return { ok: false, error: "Task names use letters, digits, space . _ - (up to 64)." };
  return { ok: true, name: value, full: FRIDAY_FOLDER + value };
}

/** A read's folder: any well-formed task folder, default every folder. */
function readFolder(folder) {
  if (folder == null || folder === "") return { ok: true, folder: "" };
  const value = String(folder).endsWith("\\") ? String(folder) : `${folder}\\`;
  return TASK_FOLDER.test(value)
    ? { ok: true, folder: value }
    : { ok: false, error: "A task folder looks like \\Microsoft\\Windows\\ ." };
}

/** A read's task: a name in a folder (default \FRIDAY\); "\Folder\Name" is split. */
function readTask(name, folder) {
  let value = String(name || "").trim();
  let where = folder;
  const at = value.lastIndexOf("\\");
  if (at >= 0) {
    where = value.slice(0, at + 1) || "\\";
    value = value.slice(at + 1);
  }
  const f = readFolder(where || FRIDAY_FOLDER);
  if (!f.ok) return f;
  if (!TASK_NAME.test(value))
    return { ok: false, error: "Task names use letters, digits, space . _ - (up to 64)." };
  return { ok: true, name: value, folder: f.folder || FRIDAY_FOLDER };
}

/** Check a create request. `exists(p)` is injected (fs on the PC, a fake in the tests). */
function checkCreate(input, { exists = () => false, isWindows = true } = {}) {
  const task = fridayTask(input.name);
  if (!task.ok) return task;
  const trigger = String(input.trigger || "");
  if (!TRIGGERS.includes(trigger))
    return { ok: false, error: `trigger must be one of: ${TRIGGERS.join(", ")}.` };
  const kind = String(input.kind || "");
  if (!KINDS.includes(kind))
    return {
      ok: false,
      refused: true,
      error: "A FRIDAY task can only open a file or run a FRIDAY workflow.",
    };
  if (input.command != null || input.arguments != null || input.execute != null)
    return { ok: false, refused: true, error: "A FRIDAY task never runs a free-form command." };
  let at = null;
  if (trigger !== "logon") {
    at = String(input.at || "").trim();
    if (!/^(\d{4}-\d{2}-\d{2}[T ])?\d{1,2}:\d{2}(:\d{2})?$/.test(at))
      return { ok: false, error: "at is a time like 09:30 or 2026-12-24T09:30." };
  }
  let day = null;
  if (trigger === "weekly") {
    day = DAYS.find((d) => d.toLowerCase() === String(input.day || "").toLowerCase()) || null;
    if (!day) return { ok: false, error: `day must be one of: ${DAYS.join(", ")}.` };
  }
  const target = String(input.target || "").trim();
  if (kind === "open_file") {
    const absolute = isWindows ? path.win32.isAbsolute(target) : path.isAbsolute(target);
    if (!target || /["\r\n]/.test(target) || !absolute)
      return { ok: false, error: "target is the full path of the file to open." };
    // "a.exe." and "a.exe " open as a.exe, and "a.pdf:x" names a hidden stream: none is a plain document.
    if (PROGRAM_TYPE.test(target) || /[. ]$/.test(target) || target.indexOf(":", 2) >= 0)
      return {
        ok: false,
        refused: true,
        error: "A FRIDAY task opens documents, not programs or scripts.",
      };
    if (!exists(target)) return { ok: false, error: "That file does not exist." };
  } else if (!WORKFLOW_ID.test(target)) {
    return { ok: false, error: "target is the workflow's id (letters, digits . _ -)." };
  }
  return { ok: true, name: task.name, full: task.full, trigger, kind, at, day, target };
}

const between = (xml, tag) => {
  const hit = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, "i").exec(xml);
  return hit ? hit[1].trim() : null;
};
const unescape = (text) =>
  text == null
    ? null
    : String(text)
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&amp;/g, "&");

const TRIGGER_KINDS = [
  "TimeTrigger",
  "CalendarTrigger",
  "LogonTrigger",
  "BootTrigger",
  "IdleTrigger",
  "EventTrigger",
  "RegistrationTrigger",
  "SessionStateChangeTrigger",
];

/** A task's XML (Export-ScheduledTask): triggers, actions (arguments shortened), run level and settings. */
function parseTaskXml(xml) {
  const text = String(xml || "");
  const triggersXml = between(text, "Triggers") || "";
  const triggers = [];
  const re = new RegExp(
    `<(${TRIGGER_KINDS.join("|")})(?:\\s[^>]*)?(?:/>|>([\\s\\S]*?)</\\1>)`,
    "g",
  );
  let hit;
  while ((hit = re.exec(triggersXml))) {
    const body = hit[2] || "";
    const trig = {
      kind: hit[1].replace(/Trigger$/, "").toLowerCase(),
      start: between(body, "StartBoundary"),
      enabled: between(body, "Enabled") !== "false",
    };
    const repeat = between(body, "Interval");
    if (repeat) trig.repeatEvery = repeat;
    const daysInterval = between(body, "DaysInterval");
    if (daysInterval) trig.everyDays = Number(daysInterval);
    const week = between(body, "DaysOfWeek");
    if (week) trig.days = [...week.matchAll(/<(\w+)\s*\/>/g)].map((m) => m[1]);
    if (/<ScheduleByMonth/i.test(body)) trig.monthly = true;
    triggers.push(trig);
  }
  const actions = [];
  for (const m of (between(text, "Actions") || "").matchAll(/<Exec>([\s\S]*?)<\/Exec>/g)) {
    const args = unescape(between(m[1], "Arguments"));
    actions.push({
      kind: "exec",
      command: unescape(between(m[1], "Command")),
      arguments: args ? args.slice(0, 300) : null,
    });
  }
  for (const m of (between(text, "Actions") || "").matchAll(
    /<ComHandler>([\s\S]*?)<\/ComHandler>/g,
  ))
    actions.push({ kind: "com", classId: between(m[1], "ClassId") });
  const settings = between(text, "Settings") || "";
  return {
    triggers,
    actions,
    runLevel: between(text, "RunLevel") || "LeastPrivilege",
    enabled: between(settings, "Enabled") !== "false",
    hidden: between(settings, "Hidden") === "true",
  };
}

/** LastTaskResult codes the Task Scheduler UI words for people. */
const RESULT_WORDS = Object.freeze({
  0: "completed successfully",
  1: "incorrect function or unknown command",
  2: "file not found",
  267008: "ready",
  267009: "running",
  267010: "disabled",
  267011: "has not run yet",
  267012: "no more runs scheduled",
  267014: "terminated by the user",
  2147750687: "an instance is already running",
  2147943645: "the service is not available (run only when the user is signed in)",
  3221225786: "ended by Ctrl+C or the window closing",
});

function resultWords(code) {
  if (code == null) return null;
  const n = Number(code) >>> 0;
  return {
    code: n,
    hex: `0x${n.toString(16).toUpperCase()}`,
    meaning: RESULT_WORDS[n] || "see the code",
  };
}

module.exports = {
  FRIDAY_FOLDER,
  PROGRAM_TYPE,
  TASK_NAME,
  TRIGGERS,
  KINDS,
  DAYS,
  fridayTask,
  readFolder,
  readTask,
  checkCreate,
  parseTaskXml,
  resultWords,
};
