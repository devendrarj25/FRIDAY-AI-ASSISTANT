// FRIDAY · tools/productivity/task-planner · lib/ics
//
// Tasks as an RFC 5545 calendar. "events" writes a block that starts at the due time (Google Calendar and Outlook import events and
// ignore to-dos); "todos" writes VTODO rows for an app that reads them. Lines end in CRLF and fold at 75 bytes without
// cutting a character.
const { MIN } = require("./when.cjs");

const two = (n) => String(n).padStart(2, "0");
const utc = (at) => {
  const d = new Date(at);
  return `${d.getUTCFullYear()}${two(d.getUTCMonth() + 1)}${two(d.getUTCDate())}T${two(d.getUTCHours())}${two(d.getUTCMinutes())}${two(d.getUTCSeconds())}Z`;
};
const escape = (text) =>
  String(text)
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r\n|\r|\n/g, "\\n")
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, " ");

function fold(line) {
  const out = [];
  let part = "";
  let bytes = 0;
  for (const ch of line) {
    const size = Buffer.byteLength(ch);
    if (bytes + size > 75) {
      out.push(part);
      part = " ";
      bytes = 1;
    }
    part += ch;
    bytes += size;
  }
  out.push(part);
  return out.join("\r\n");
}

const PRIORITY = { high: 1, normal: 5, low: 9 };

function toIcs(tasks, { kind = "events", now }) {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//FRIDAY//Tasks//EN",
    "CALSCALE:GREGORIAN",
  ];
  for (const task of tasks) {
    const type = kind === "todos" ? "VTODO" : "VEVENT";
    lines.push(`BEGIN:${type}`, `UID:${escape(task.id)}@friday.local`, `DTSTAMP:${utc(now)}`);
    if (kind === "todos") {
      if (task.dueAt != null) lines.push(`DUE:${utc(task.dueAt)}`);
      lines.push(`STATUS:${task.done ? "COMPLETED" : "NEEDS-ACTION"}`);
      if (task.done && task.doneAt) lines.push(`COMPLETED:${utc(task.doneAt)}`);
    } else {
      const length = Math.max(5, Number(task.estimateMin) || 30) * MIN;
      lines.push(`DTSTART:${utc(task.dueAt)}`, `DTEND:${utc(task.dueAt + length)}`);
    }
    lines.push(`SUMMARY:${escape(task.title)}`, `PRIORITY:${PRIORITY[task.priority] ?? 5}`);
    if (task.note) lines.push(`DESCRIPTION:${escape(task.note)}`);
    if (task.list) lines.push(`CATEGORIES:${escape(task.list)}`);
    lines.push(`END:${type}`);
  }
  lines.push("END:VCALENDAR", "");
  return lines.map(fold).join("\r\n");
}

module.exports = { toIcs, fold };
