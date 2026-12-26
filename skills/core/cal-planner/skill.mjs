// FRIDAY · skill: cal-planner
// Runs inside the sandbox harness, which calls run(input). Deterministic, offline, no network.
// Calendar event files, cron schedules and day plans. Turns plans into calendar files, schedules and timed day plans.
// It holds 3 small tools (parts). A request that names one runs it; otherwise every tool whose topic matches the
// request runs, the first answer is the main result and the others are listed under "also". Pass part to pick one.

/** Text tools take the words as they are: nothing the owner pasted is changed. */
const heard = (text) => text;

const PARTS = [
  {
    id: "cal-ics-event",
    lead: /\bics\b|calendar (?:event|file|entry)|कैलेंडर\s*(?:फ़?ाइल|इवेंट)/,
    gate: null,
    run: (() => {
      // FRIDAY · skill: cal-ics-event
      // Runs inside the sandbox harness, which calls run(input). Deterministic, offline, no network.
      // Builds a standards-correct iCalendar (.ics) event that Outlook, Google Calendar and phones import,
      // without any calendar account or connector. Text is escaped and long lines are folded as RFC 5545 requires.

      const pad = (n, w = 2) => String(n).padStart(w, "0");

      function parseWhen(text, offsetMinutes) {
        const s = String(text ?? "").trim();
        const m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{1,2}):(\d{2}))?(Z)?$/);
        if (!m) return null;
        const allDay = m[4] === undefined;
        const local = Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 0), +(m[5] ?? 0));
        const utc = m[6] ? local : local - offsetMinutes * 60000;
        return { allDay, utc, local, y: +m[1], mo: +m[2], d: +m[3] };
      }
      const utcStamp = (ms) => {
        const d = new Date(ms);
        return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
      };
      const dateStamp = (ms) => utcStamp(ms).slice(0, 8);

      const escapeText = (v) =>
        String(v ?? "")
          .replace(/\\/g, "\\\\")
          .replace(/;/g, "\\;")
          .replace(/,/g, "\\,")
          .replace(/\r?\n/g, "\\n");

      /** Lines longer than 75 octets continue on the next line after CRLF + one space. */
      function fold(line) {
        const bytes = new TextEncoder().encode(line);
        if (bytes.length <= 75) return line;
        const out = [];
        let current = "";
        let size = 0;
        let limit = 75;
        for (const ch of line) {
          const n = new TextEncoder().encode(ch).length;
          if (size + n > limit) {
            out.push(current);
            current = "";
            size = 0;
            limit = 74; // the leading space of a continuation counts too
          }
          current += ch;
          size += n;
        }
        out.push(current);
        return out.join("\r\n ");
      }

      function hash(text) {
        let h = 5381;
        for (let i = 0; i < text.length; i += 1) h = ((h << 5) + h + text.charCodeAt(i)) >>> 0;
        return h.toString(16).padStart(8, "0");
      }

      const offsetOf = (text) => {
        const m = String(text ?? "+5:30")
          .trim()
          .match(/^(?:UTC)?([+-])?(\d{1,2})(?::?(\d{2}))?$/i);
        if (!m) return 330;
        const minutes = Number(m[2]) * 60 + Number(m[3] ?? 0);
        return m[1] === "-" ? -minutes : minutes;
      };

      const MONTHS = "jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec";
      /** "Calendar event for the dentist on 5 Jan at 11 am": the name, the day and the time that are said. */
      function heardEvent(text, today) {
        let rest = ` ${text.split("\n")[0]} `;
        const take = (pattern) => {
          const found = pattern.exec(rest);
          if (found) rest = rest.replace(found[0], " ");
          return found;
        };
        const now = /^\d{4}-\d{2}-\d{2}/.test(String(today ?? ""))
          ? new Date(`${String(today).slice(0, 10)}T00:00:00Z`)
          : new Date(
              Date.UTC(
                ...[new Date()].flatMap((d) => [d.getFullYear(), d.getMonth(), d.getDate()]),
              ),
            );
        const text10 = (d) => d.toISOString().slice(0, 10);
        const date = (y, m, d) => {
          const one = new Date(Date.UTC(y, m - 1, d));
          return one.getUTCMonth() === m - 1 && one.getUTCDate() === d ? one : null;
        };
        const coming = (m, d) => {
          const one = date(now.getUTCFullYear(), m, d);
          return one && one < now ? date(now.getUTCFullYear() + 1, m, d) : one;
        };
        let day = null;
        let m = take(/(?:\bon\s+)?\b(\d{4})-(\d{2})-(\d{2})\b/i);
        if (m) day = date(+m[1], +m[2], +m[3]);
        else if ((m = take(/(?:\bon\s+)?\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})\b/i)))
          day = date(+m[3], +m[2], +m[1]);
        else if (
          (m = take(
            new RegExp(
              `(?:\\bon\\s+)?\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MONTHS})[a-z]*(?:,?\\s+(\\d{4}))?\\b`,
              "i",
            ),
          ))
        ) {
          const month = MONTHS.split("|").indexOf(m[2].toLowerCase()) + 1;
          day = m[3] ? date(+m[3], month, +m[1]) : coming(month, +m[1]);
        } else if (
          (m = take(
            /\b(?:(day after tomorrow|parson)|(tomorrow|kal)|(today|aaj))\b|(परसों)|(कल)|(आज)/i,
          ))
        )
          day = new Date(now.getTime() + (m[1] || m[4] ? 2 : m[2] || m[5] ? 1 : 0) * 86400000);
        let hour = null;
        let minute = 0;
        const part = take(
          /(?:\b(?:in the\s+)?(subah|morning)\b|\b(?:in the\s+)?(dopahar|afternoon|shaam|sham|evening|raat|night)\b|(सुबह)|(दोपहर|शाम|रात))(?:\s*(?:ko|को))?/i,
        );
        const pm = part ? Boolean(part[2] || part[4]) : null;
        m =
          take(/(?:\bat\s+)?\b(\d{1,2}):(\d{2})\s*(am|pm)?\b/i) ??
          take(/(?:\bat\s+)?\b(\d{1,2})()\s*(am|pm)\b/i) ??
          take(/\b(\d{1,2})()()\s*(?:baje|bje|बजे|o'?clock)/i);
        if (m) {
          hour = +m[1];
          minute = +(m[2] || 0);
          const late = m[3] ? m[3].toLowerCase() === "pm" : pm;
          if (late === true && hour < 12) hour += 12;
          if (late === false && hour === 12) hour = 0;
        }
        // "for 30 minutes" is how long it lasts, never a part of the name.
        const lasts = take(
          /\b(?:for\s+)?(\d+(?:\.\d+)?)\s*(hours?|hrs?|ghante|minutes?|mins?|min)\b(?:\s+(?:ka|ke liye))?/i,
        );
        const durationMinutes = lasts
          ? Math.round(Number(lasts[1]) * (/^[hg]/i.test(lasts[2]) ? 60 : 1))
          : undefined;
        const name =
          /\b(?:calendar (?:event|file|entry)(?: file)?|ics(?: file| event)?|event)\s+(?:for|named|called)\s+(.+)$/i.exec(
            rest,
          )?.[1] ??
          /^(.+?)\s+(?:ka|ki|ke liye|का|की|के लिए)\s+(?:calendar|ics|event)/i.exec(rest)?.[1] ??
          // "calendar event dentist", "मीटिंग कैलेंडर फाइल बनाओ": what is left when the words of the order are gone.
          rest.replace(
            /\b(?:(?:make|create|add|please|banao|bana do|a|an|the)\b\s*)|\b(?:calendar (?:event|file|entry)(?: file)?|ics(?: file| event)?|event)\b|कैलेंडर|फ़?ाइल|इवेंट|बनाओ|बना दो/giu,
            " ",
          );
        return {
          durationMinutes,
          title: name
            .replace(/\s+(?:on|at|ko|को|par|पर)\s*$/i, "")
            .replace(/^(?:the|my|a|an)\s+/i, "")
            .replace(/[\s,.]+/g, " ")
            .trim(),
          start: day
            ? text10(day) +
              (hour !== null && hour < 24 && minute < 60 ? ` ${pad(hour)}:${pad(minute)}` : "")
            : undefined,
        };
      }

      async function run(input = {}) {
        const heardOf = heardEvent(String(input?.prompt ?? ""), input?.today);
        input = { ...input, start: input?.start ?? heardOf.start };
        const title = String(input?.title ?? input?.summary ?? heardOf.title).trim();
        const offset = offsetOf(input?.utcOffset ?? input?.timezone);
        const start = parseWhen(input?.start, offset);
        if (!title) return { ok: false, needsInput: ["title"], error: "Give the event a title." };
        if (!start)
          return {
            ok: false,
            needsInput: ["start"],
            error: "Give a start such as 2026-11-12 15:30 (or 2026-11-12 for an all-day event).",
          };
        let end = input?.end ? parseWhen(input.end, offset) : null;
        if (input?.end && !end)
          return { ok: false, error: "The end must look like 2026-11-12 16:30." };
        const minutes = Number(input?.durationMinutes ?? heardOf.durationMinutes ?? 60);
        const endUtc = end
          ? end.utc
          : start.allDay
            ? start.utc + 86400000
            : start.utc + (Number.isFinite(minutes) && minutes > 0 ? minutes : 60) * 60000;
        if (endUtc <= start.utc && !start.allDay)
          return { ok: false, error: "The end must be after the start." };
        const stamp = input?.stamp ? Date.parse(input.stamp) : Date.now();
        const lines = [
          "BEGIN:VCALENDAR",
          "VERSION:2.0",
          "PRODID:-//FRIDAY//Calendar event//EN",
          "CALSCALE:GREGORIAN",
          "METHOD:PUBLISH",
          "BEGIN:VEVENT",
        ];
        lines.push(
          `UID:${hash(`${title}|${input.start}|${input.end ?? ""}|${input.location ?? ""}`)}@friday.local`,
        );
        lines.push(`DTSTAMP:${utcStamp(Number.isFinite(stamp) ? stamp : Date.now())}`);
        if (start.allDay) {
          lines.push(
            `DTSTART;VALUE=DATE:${dateStamp(start.local)}`,
            `DTEND;VALUE=DATE:${dateStamp(end && end.allDay ? end.local + 86400000 : start.local + 86400000)}`,
          );
        } else {
          lines.push(`DTSTART:${utcStamp(start.utc)}`, `DTEND:${utcStamp(endUtc)}`);
        }
        lines.push(`SUMMARY:${escapeText(title)}`);
        if (input?.location) lines.push(`LOCATION:${escapeText(input.location)}`);
        if (input?.description) lines.push(`DESCRIPTION:${escapeText(input.description)}`);
        const repeat = String(input?.repeat ?? "").toLowerCase();
        if (["daily", "weekly", "monthly", "yearly"].includes(repeat)) {
          const count = Number(input?.count);
          lines.push(
            `RRULE:FREQ=${repeat.toUpperCase()}${Number.isInteger(count) && count > 0 ? `;COUNT=${count}` : ""}`,
          );
        }
        const reminder = Number(input?.reminderMinutes);
        if (Number.isFinite(reminder) && reminder >= 0) {
          lines.push(
            "BEGIN:VALARM",
            "ACTION:DISPLAY",
            `DESCRIPTION:${escapeText(title)}`,
            `TRIGGER:-PT${Math.round(reminder)}M`,
            "END:VALARM",
          );
        }
        lines.push("END:VEVENT", "END:VCALENDAR");
        const ics = `${lines.map(fold).join("\r\n")}\r\n`;
        return {
          ok: true,
          answer: `Calendar file for "${title}" (${`${new Date(start.local)
            .toISOString()
            .slice(0, start.allDay ? 10 : 16)
            .replace(
              "T",
              " ",
            )}${start.allDay ? ", all day" : `, ${Math.round((endUtc - start.utc) / 60000)} min`}`}). Save the text as event.ics and open it.`,
          fileName: `${
            title
              .toLowerCase()
              .replace(/[^a-z0-9]+/g, "-")
              .replace(/^-|-$/g, "")
              .slice(0, 40) || "event"
          }.ics`,
          ics,
          note: `Times without a Z are read in UTC${offset >= 0 ? "+" : "-"}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)} (set utcOffset to change it) and written as UTC, so every calendar shows the right moment.`,
        };
      }

      return run;
    })(),
  },
  {
    id: "cal-time-blocks",
    lead: /time blocks?|plan my day|day plan|din (?:ka )?plan|दिन (?:का )?प्लान/,
    gate: null,
    run: (() => {
      // FRIDAY · skill: cal-time-blocks
      // Runs inside the sandbox harness, which calls run(input). Deterministic, offline, no network.
      // Lay a list of tasks with durations out as a timed schedule from a start time, with a short break between them.

      const hhmm = (mins) => {
        const m = ((mins % 1440) + 1440) % 1440;
        return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
      };
      const DUR = /(\d+(?:\.\d+)?)\s*(hours?|hrs?|h|minutes?|mins?|m)\b/i;

      async function run(input = {}) {
        let text = String(input?.prompt ?? input?.text ?? "");
        let buffer = input.buffer != null ? Number(input.buffer) : 5;
        const bm = /(\d+)\s*(?:min(?:ute)?s?|m)\s*(?:break|buffer|gap)s?/i.exec(text);
        if (bm) {
          if (input.buffer == null) buffer = Number(bm[1]);
          text = text.replace(bm[0], " ");
        }
        // "9-11 study", "14:00 to 15:30 call": a task with its own hours stands where it was put.
        const fixed = [];
        text = text.replace(
          /(^|[,;\n:]|\band\b)\s*(?:from\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*(?:-|–|to|se)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s+([^,;\n]+)/gi,
          (all, lead, h1, m1, a1, h2, m2, a2, name) => {
            if (DUR.test(`${h2} ${name}`)) return all;
            const at = (h, m, half) =>
              ((Number(h) % 12) + (half ? (/pm/i.test(half) ? 12 : 0) : Number(h) >= 12 ? 12 : 0)) *
                60 +
              Number(m ?? 0);
            const from = at(h1, m1, a1 ?? (a2 && Number(h1) <= Number(h2) ? a2 : undefined));
            let to = at(h2, m2, a2);
            if (!a2 && to <= from) to += 720;
            if (Number(h1) > 23 || Number(h2) > 24 || to <= from) return all;
            fixed.push({ task: name.trim(), from, to });
            return `${lead} `;
          },
        );
        let start = 9 * 60;
        const tm =
          /\b(\d{1,2}):(\d{2})\s*(am|pm)?/i.exec(text) || /\b(\d{1,2})()\s*(am|pm)\b/i.exec(text);
        if (tm) {
          let h = Number(tm[1]);
          const mm = Number(tm[2] || 0);
          const ap = (tm[3] || "").toLowerCase();
          if (ap === "pm" && h < 12) h += 12;
          if (ap === "am" && h === 12) h = 0;
          if (h < 24 && mm < 60) start = h * 60 + mm;
          text = text.replace(tm[0], " ");
        }
        if (input.start != null) {
          const sm = /^(\d{1,2}):(\d{2})$/.exec(String(input.start));
          if (sm) start = Number(sm[1]) * 60 + Number(sm[2]);
        }
        const pieces = text.split(/[,;\n]|\band\b|\bthen\b|->/i);
        const tasks = [];
        for (const piece of pieces) {
          const d = DUR.exec(piece);
          if (!d) continue;
          const minutes = Math.round(Number(d[1]) * (/^h/i.test(d[2]) ? 60 : 1));
          if (minutes < 1 || minutes > 1440) continue;
          let name = piece.replace(d[0], " ").replace(/\bfor\b/gi, " ");
          for (let i = 0; i < 3; i++) {
            name = name.replace(
              /^[\s:,.-]*(?:plan|schedule|my day|day plan|timetable|starting|start|begin|at|from)\b[\s:,.-]*/i,
              "",
            );
          }
          name = name.replace(/^[\s:,.()-]+|[\s:,.()-]+$/g, "").replace(/\s+/g, " ");
          tasks.push({ task: name || `Task ${tasks.length + 1}`, minutes });
        }
        if (!tasks.length && !fixed.length) {
          return {
            ok: false,
            needsInput: ["text"],
            error: "Give tasks with durations, e.g. plan 9:00: report 45m, email 20m, gym 30m.",
          };
        }
        fixed.sort((a, b) => a.from - b.from);
        const clash = fixed.find((one, at) => at && one.from < fixed[at - 1].to);
        if (clash)
          return {
            ok: false,
            error: `"${clash.task}" begins before the task in front of it has ended.`,
          };
        const rows = fixed.map((one) => ({ ...one, minutes: one.to - one.from }));
        let t = start;
        for (const one of tasks) {
          // The next free place that is long enough, between what has its own hours.
          for (const own of fixed)
            if (t < own.to + buffer && t + one.minutes > own.from - (t < own.from ? 0 : buffer))
              t = own.to + buffer;
          rows.push({ task: one.task, from: t, to: t + one.minutes, minutes: one.minutes });
          t += one.minutes + buffer;
        }
        rows.sort((a, b) => a.from - b.from);
        const schedule = rows.map((row) => ({
          task: row.task,
          start: hhmm(row.from),
          end: hhmm(row.to),
          minutes: row.minutes,
        }));
        t = Math.max(...rows.map((row) => row.to));
        const total = rows.reduce((a, x) => a + x.minutes, 0);
        return {
          ok: true,
          schedule,
          bufferMinutes: buffer,
          totalMinutes: total,
          finish: hhmm(t),
          answer:
            schedule.map((r) => `${r.start}-${r.end}  ${r.task} (${r.minutes} min)`).join("\n") +
            `\nDone by ${hhmm(t)}${t > 1440 ? " the next day: that is more than one day holds" : ""}.`,
        };
      }

      return run;
    })(),
  },
  {
    id: "ops-cron-explain",
    lead: /cron/,
    gate: null,
    run: (() => {
      // FRIDAY · skill: ops-cron-explain
      // Runs inside the sandbox harness, which calls run(input). Deterministic, offline, no network.
      // Explains a 5-field cron expression in words, validates it and lists the next run times.

      const MONTHS = [
        "JAN",
        "FEB",
        "MAR",
        "APR",
        "MAY",
        "JUN",
        "JUL",
        "AUG",
        "SEP",
        "OCT",
        "NOV",
        "DEC",
      ];
      const DAYS = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];
      const MACROS = {
        "@yearly": "0 0 1 1 *",
        "@annually": "0 0 1 1 *",
        "@monthly": "0 0 1 * *",
        "@weekly": "0 0 * * 0",
        "@daily": "0 0 * * *",
        "@midnight": "0 0 * * *",
        "@hourly": "0 * * * *",
      };
      const FIELDS = [
        { name: "minute", min: 0, max: 59 },
        { name: "hour", min: 0, max: 23 },
        { name: "day of month", min: 1, max: 31 },
        { name: "month", min: 1, max: 12, names: MONTHS, offset: 1 },
        { name: "day of week", min: 0, max: 7, names: DAYS, offset: 0 },
      ];

      function value(token, field) {
        const upper = token.toUpperCase();
        if (field.names) {
          const at = field.names.indexOf(upper);
          if (at >= 0) return at + field.offset;
        }
        if (!/^\d+$/.test(token))
          throw new Error(`"${token}" is not a number or name for ${field.name}`);
        const n = Number(token);
        if (n < field.min || n > field.max)
          throw new Error(`${n} is outside ${field.min}-${field.max} for ${field.name}`);
        return n;
      }

      function parseField(text, field) {
        const set = new Set();
        let wildcard = false;
        for (const part of text.split(",")) {
          const [range, stepText] = part.split("/");
          let step = 1;
          if (stepText !== undefined) {
            if (!/^\d+$/.test(stepText) || Number(stepText) < 1)
              throw new Error(`bad step "${stepText}" in ${field.name}`);
            step = Number(stepText);
          }
          let from;
          let to;
          if (range === "*" || range === "?") {
            from = field.min;
            to = field.name === "day of week" ? 6 : field.max;
            if (stepText === undefined) wildcard = true;
          } else if (range.includes("-")) {
            const [a, b] = range.split("-");
            from = value(a, field);
            to = value(b, field);
            if (from > to) throw new Error(`range ${range} runs backwards in ${field.name}`);
          } else {
            from = value(range, field);
            to = stepText !== undefined ? (field.name === "day of week" ? 6 : field.max) : from;
          }
          for (let n = from; n <= to; n += step)
            set.add(field.name === "day of week" && n === 7 ? 0 : n);
        }
        return { set, wildcard };
      }

      function parse(expression) {
        const trimmed = String(expression).trim();
        const expanded = MACROS[trimmed.toLowerCase()] ?? trimmed;
        const parts = expanded.split(/\s+/);
        if (parts.length !== 5)
          throw new Error(
            `Expected 5 fields (minute hour day-of-month month day-of-week), got ${parts.length}.`,
          );
        const parsed = parts.map((p, i) => parseField(p, FIELDS[i]));
        return { text: expanded, fields: parsed };
      }

      function matches(parsed, d) {
        const [min, hour, dom, mon, dow] = parsed.fields;
        if (
          !min.set.has(d.getUTCMinutes()) ||
          !hour.set.has(d.getUTCHours()) ||
          !mon.set.has(d.getUTCMonth() + 1)
        )
          return false;
        const domOk = dom.set.has(d.getUTCDate());
        const dowOk = dow.set.has(d.getUTCDay());
        // Standard cron: when both day fields are restricted, either one may match.
        if (!dom.wildcard && !dow.wildcard) return domOk || dowOk;
        return domOk && dowOk;
      }

      function nextRuns(parsed, from, count, offsetMinutes) {
        const out = [];
        // Work in "local" wall time by shifting the clock, then shift each result back.
        const start = new Date(from.getTime() + offsetMinutes * 60000);
        start.setUTCSeconds(0, 0);
        const cursor = new Date(start.getTime() + 60000);
        const limit = cursor.getTime() + 5 * 366 * 24 * 3600 * 1000;
        while (out.length < count && cursor.getTime() < limit) {
          const [, hour, dom, mon, dow] = parsed.fields;
          if (!mon.set.has(cursor.getUTCMonth() + 1)) {
            cursor.setUTCMonth(cursor.getUTCMonth() + 1, 1);
            cursor.setUTCHours(0, 0, 0, 0);
            continue;
          }
          const domOk = dom.set.has(cursor.getUTCDate());
          const dowOk = dow.set.has(cursor.getUTCDay());
          const dayOk = !dom.wildcard && !dow.wildcard ? domOk || dowOk : domOk && dowOk;
          if (!dayOk) {
            cursor.setUTCDate(cursor.getUTCDate() + 1);
            cursor.setUTCHours(0, 0, 0, 0);
            continue;
          }
          if (!hour.set.has(cursor.getUTCHours())) {
            cursor.setUTCHours(cursor.getUTCHours() + 1, 0, 0, 0);
            continue;
          }
          if (matches(parsed, cursor)) out.push(new Date(cursor.getTime() - offsetMinutes * 60000));
          cursor.setUTCMinutes(cursor.getUTCMinutes() + 1);
        }
        return out;
      }

      function describeField(field, spec) {
        if (spec.wildcard) return `every ${field.name}`;
        const values = [...spec.set].sort((a, b) => a - b);
        const label = (n) =>
          field.name === "month"
            ? MONTHS[n - 1]
            : field.name === "day of week"
              ? DAYS[n]
              : String(n).padStart(field.name === "minute" || field.name === "hour" ? 2 : 1, "0");
        return `${field.name} ${values.map(label).join(", ")}`;
      }

      function sentence(parsed) {
        const [min, hour, dom, mon, dow] = parsed.fields;
        const when =
          !min.wildcard && !hour.wildcard && min.set.size === 1 && hour.set.size === 1
            ? `at ${String([...hour.set][0]).padStart(2, "0")}:${String([...min.set][0]).padStart(2, "0")}`
            : [describeField(FIELDS[1], hour), describeField(FIELDS[0], min)].join(", ");
        const days = [];
        if (!dom.wildcard) days.push(describeField(FIELDS[2], dom));
        if (!dow.wildcard) days.push(describeField(FIELDS[4], dow));
        const monthPart = !mon.wildcard ? ` in ${describeField(FIELDS[3], mon)}` : "";
        const joiner = !dom.wildcard && !dow.wildcard ? " or " : " and ";
        return `${when}${days.length ? `, on ${days.join(joiner)}` : ", every day"}${monthPart}`;
      }

      function offsetOf(text) {
        const m = String(text ?? "0")
          .trim()
          .match(/^(?:UTC)?([+-])?(\d{1,2})(?::?(\d{2}))?$/i);
        if (!m) return 0;
        const minutes = Number(m[2]) * 60 + Number(m[3] ?? 0);
        return m[1] === "-" ? -minutes : minutes;
      }

      /** The first @macro, or five consecutive cron-looking words that start like a minute field. */
      function fromText(text) {
        const macro = text.match(/@\w+/);
        if (macro && MACROS[macro[0].toLowerCase()]) return macro[0];
        const words = text.split(/\s+/).filter(Boolean);
        const cronWord = /^[0-9A-Za-z*?,\-/]+$/;
        const minute = /^(\*|\?|\d[\d,\-/]*|\*\/\d+)$/;
        // "next 5 runs of 0 0 31 * *": what follows "of" or "cron" is tried first, so a count is no minute.
        const after = /\b(?:of|for|cron(?: expression)?)\b:?\s+([\d*?@].*)$/i.exec(text)?.[1];
        if (after && after !== text) {
          const inner = fromText(after);
          if (inner) return inner;
        }
        for (let i = 0; i + 5 <= words.length; i += 1) {
          const window = words.slice(i, i + 5);
          if (minute.test(window[0]) && window.every((w) => cronWord.test(w)))
            return window.join(" ");
        }
        return "";
      }

      const DAY_WORDS = [
        ["SUN", /\b(?:sun(?:day)?s?|ravivar|itvaar|itwar)\b|रविवार|इतवार/],
        ["MON", /\b(?:mon(?:day)?s?|somvar|somwar)\b|सोमवार/],
        ["TUE", /\b(?:tue(?:s(?:day)?)?s?|mangalvar|mangalwar)\b|मंगलवार/],
        ["WED", /\b(?:wed(?:nesday)?s?|budhvar|budhwar)\b|बुधवार/],
        ["THU", /\b(?:thu(?:rs(?:day)?)?s?|guruvar|guruwar|veervar)\b|गुरुवार/],
        ["FRI", /\b(?:fri(?:day)?s?|shukravar|shukrawar)\b|शुक्रवार/],
        ["SAT", /\b(?:sat(?:urday)?s?|shanivar|shaniwar)\b|शनिवार/],
      ];
      /** "every weekday at 9:30", "har somvar 8 baje", "every 15 minutes": the expression for a time said in words. */
      function fromWords(text) {
        const said = text.toLowerCase();
        const every = /(?:every|har|हर)\s+(\d+)?\s*(minutes?|mins?|hours?|ghante|मिनट|घंटे)/.exec(
          said,
        );
        if (every) {
          const n = Number(every[1] ?? 1);
          const hourly = /^(?:h|g|घ)/.test(every[2]);
          const whole = hourly ? 24 : 60;
          if (n >= 1 && n < whole && whole % n === 0)
            return hourly
              ? `0 ${n === 1 ? "*" : `*/${n}`} * * *`
              : `${n === 1 ? "*" : `*/${n}`} * * * *`;
          if (!hourly && n % 60 === 0 && n < 1440 && 1440 % n === 0) return `0 */${n / 60} * * *`;
          return {
            error: `Cron cannot run every ${n} ${hourly ? "hours" : "minutes"}: the steps start again at each full ${hourly ? "day" : "hour"}. Take a number that divides ${whole}${hourly ? "" : ", or whole hours"}.`,
          };
        }
        if (!/every|each|daily|weekday|weekend|monthly|\bhar\b|\broz\b|हर|रोज/.test(said))
          return "";
        const clock =
          /(\d{1,2}):(\d{2})\s*(am|pm)?/.exec(said) ??
          /(\d{1,2})()\s*(am|pm)\b/.exec(said) ??
          /(\d{1,2})()()\s*(?:baje|bje|बजे|o'?clock)/.exec(said);
        if (!clock) return "";
        let hour = Number(clock[1]);
        const late = clock[3] === "pm" || /shaam|sham\b|raat|evening|night|शाम|रात/.test(said);
        if (late && hour < 12) hour += 12;
        if (clock[3] === "am" && hour === 12) hour = 0;
        const days = DAY_WORDS.filter(([, word]) => word.test(said)).map(([name]) => name);
        const monthly = /(\d{1,2})(?:st|nd|rd|th)\b/.exec(said);
        const dow = /weekday|working day/.test(said)
          ? "MON-FRI"
          : /weekend/.test(said)
            ? "SAT,SUN"
            : days.join(",") || "*";
        return `${Number(clock[2] || 0)} ${hour} ${monthly && /month/.test(said) ? monthly[1] : "*"} * ${dow}`;
      }

      async function run(input = {}) {
        const words = String(input?.prompt ?? input?.text ?? "");
        const made = input?.cron || input?.expression || fromText(words) ? "" : fromWords(words);
        if (made?.error) return { ok: false, error: made.error };
        const raw =
          made ||
          String(input?.cron ?? input?.expression ?? "").trim() ||
          fromText(String(input?.prompt ?? input?.text ?? ""));
        if (!raw)
          return {
            ok: false,
            error: "Give a cron expression such as */15 * * * * or 0 9 * * MON-FRI.",
          };
        let parsed;
        try {
          parsed = parse(raw);
        } catch (error) {
          return { ok: false, error: `Not a valid cron expression: ${error.message}` };
        }
        const from = input?.from ? new Date(input.from) : new Date();
        if (Number.isNaN(from.getTime()))
          return { ok: false, error: "from must be a date such as 2026-11-07T09:00:00Z." };
        const count = Math.max(1, Math.min(20, Number(input?.count) || 5));
        const zone = input?.utcOffset ?? input?.timezone;
        // Asked in a sentence, the times are those of the clock of this PC.
        const own = zone == null && words.trim() !== "";
        const offset = own ? -new Date().getTimezoneOffset() : offsetOf(zone);
        const runs = nextRuns(parsed, from, count, offset);
        const pad = (n) => String(n).padStart(2, "0");
        const local = (d) => {
          const t = new Date(d.getTime() + offset * 60000);
          return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())} ${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())}`;
        };
        return {
          ok: true,
          expression: parsed.text,
          answer: `${made ? `${parsed.text} : runs` : "Runs"} ${sentence(parsed)}.${own ? (runs.length ? ` Next on this PC's clock: ${runs.slice(0, 3).map(local).join(", ")}.` : " It never comes: there is no such day.") : ""}`,
          utcOffsetMinutes: offset,
          nextRuns: runs.map((d) => ({ utc: d.toISOString(), local: local(d) })),
          note: "Day-of-month and day-of-week both set means either one matches (standard cron). Times are in the offset you gave; the default is UTC.",
        };
      }

      return run;
    })(),
  },
  {
    id: "rsn-timebox-plan",
    only: true,
    lead: /time ?box/,
    async run(input) {
      const said = String(input.prompt ?? "");
      const minutes = Math.round(
        Number(input.minutes ?? /(\d+)\s*-?\s*(?:min|minute|minat|मिनट)/i.exec(said)?.[1] ?? 25),
      );
      const body = String(input.text ?? /^[^\n]*?[:\n]\s*([\s\S]+)$/.exec(said)?.[1] ?? "");
      const tasks = body
        .split(/\r?\n|,(?!\d)|;/)
        .map((line) => line.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "").trim())
        .filter(Boolean);
      if (!tasks.length)
        return {
          ok: false,
          needsInput: ["text"],
          error: "Which tasks? One a line, or with commas between them.",
        };
      if (!(minutes >= 5 && minutes <= 240))
        return {
          ok: false,
          needsInput: ["minutes"],
          error: "How long is one box? 5 to 240 minutes.",
        };
      const from = /(\d{1,2}):(\d{2})/.exec(String(input.start ?? said.split(/[:\n]\s/)[0]));
      const start = from ? +from[1] * 60 + +from[2] : 0;
      const clock = (value) =>
        `${String(Math.floor(value / 60) % 24).padStart(2, "0")}:${String(value % 60).padStart(2, "0")}`;
      let now = start;
      const boxes = tasks.map((task, at) => {
        const box = { box: at + 1, from: clock(now), to: clock(now + minutes), task };
        now += minutes + ((at + 1) % 4 ? 5 : 15);
        return box;
      });
      return {
        ok: true,
        answer: `${boxes.map((one) => `${one.from}-${one.to} ${one.task}`).join(", ")}. ${minutes * tasks.length} minutes of work, 5 minutes between and 15 after every fourth${from ? "" : " (counted from 0:00; say when you start)"}.`,
        minutes,
        totalFocused: minutes * tasks.length,
        boxes,
      };
    },
  },
];

/** How the same things are said in Hindi and Hinglish, in the words the tools below read. */
const SPOKEN = [
  [/जनवरी/g, "jan"],
  [/फरवरी|फ़रवरी/g, "feb"],
  [/मार्च/g, "mar"],
  [/अप्रैल/g, "apr"],
  [/मई/g, "may"],
  [/जून/g, "jun"],
  [/जुलाई/g, "jul"],
  [/अगस्त/g, "aug"],
  [/सितंबर|सितम्बर/g, "sep"],
  [/अक्टूबर/g, "oct"],
  [/नवंबर|नवम्बर/g, "nov"],
  [/दिसंबर|दिसम्बर/g, "dec"],
  [/कैलेंडर इवेंट/gi, "calendar event"],
  [/क्रॉन/gi, "cron"],
];
/** Only the request itself: nothing that is pasted under it or behind a colon is changed. */
function inOneTongue(text) {
  const at = text.search(/\n|：|(?<!https?|\b[a-z]):(?!\d\d(?!\d))/i);
  const ask = (at < 0 ? text : text.slice(0, at)).normalize("NFC");
  const known = SPOKEN.reduce((line, [from, to]) => line.replace(from, to), ask);
  return at < 0 ? known : known + text.slice(at);
}

/** What to ask for when the tool that was meant lacks something. */
const NEEDS = {
  "cal-ics-event": (line) => (/\d/.test(line) ? ["title"] : ["start"]),
  "ops-cron-explain": ["cron"],
};
/** "What is a cron schedule" asks what it is, not for one to be read. */
const ASKS_ABOUT =
  /^\s*(?:what (?:is|are)|what's|how do(?:es)?|why)\b(?!.*\b(?:my|mine|this|these)\b)|(?:kya|क्या) (?:hai|hota|hoti|होता|होती)\s*\??\s*$/;

/** What to say when no tool could answer: the one that named a real fault speaks, else what this skill does and how to ask. */
const ABOUT =
  "Calendar event files, cron schedules and day plans: that is what this skill does. Say it like: plan 9:00: report 45m, email 20m.";
function whatFits(misses) {
  const said = [...new Set(misses.map((miss) => miss.result?.error).filter(Boolean))];
  const fault = said.find((line) => !/^(?:Give|Say|Need|Try|Paste|No )/.test(line));
  return fault ?? (said.length === 1 ? said[0] : ABOUT);
}

// `agent` names who asks; it is no value for a tool.
const PLAIN = new Set(["prompt", "text", "previous", "agent"]);

export async function run(input = {}) {
  const wanted = input?.part != null ? String(input.part) : "";
  const said = String(input?.prompt ?? "");
  // What is asked may be said in Hindi or Hinglish; `heard` puts it into the words the tools below read.
  if (said && !wanted) input = { ...input, prompt: heard(inOneTongue(said)) };
  const prompt = String(input?.prompt ?? input?.text ?? "").toLowerCase();
  const structured = Object.keys(input ?? {}).some((k) => !PLAIN.has(k));
  const chosen = wanted ? PARTS.filter((p) => p.id === wanted) : PARTS;
  if (wanted && !chosen.length) {
    return {
      ok: false,
      error: `Unknown part "${wanted}". Parts: ${PARTS.map((p) => p.id).join(", ")}.`,
    };
  }
  // The tool whose own words stand in the request leads, and when it lacks something it asks: no other one answers for it.
  const leads = wanted ? [] : PARTS.filter((p) => p.lead?.test(prompt));
  const named = leads.find((p) => p.only) ?? leads[0] ?? null;
  const order = named?.only
    ? [named]
    : named
      ? [named, ...chosen.filter((p) => p !== named)]
      : chosen;
  const hits = [];
  const misses = [];
  for (const p of order) {
    if (p !== named && !wanted && (p.only || (p.gate && !structured && !p.gate.test(prompt))))
      continue;
    let r;
    try {
      r = await p.run(input);
    } catch (error) {
      r = { ok: false, error: String(error?.message ?? error) };
    }
    if (r && r.ok === true) hits.push({ part: p.id, result: r });
    else misses.push({ part: p.id, result: r });
    if (p === named && !hits.length) {
      const lacks = ASKS_ABOUT.test(prompt) ? [] : (NEEDS[p.id] ?? []);
      const needsInput = r?.needsInput ?? (typeof lacks === "function" ? lacks(prompt) : lacks);
      return { ...(r ?? {}), ok: false, part: p.id, ...(needsInput.length ? { needsInput } : {}) };
    }
  }
  if (!hits.length) {
    if (wanted) return { ...(misses[0]?.result ?? { ok: false }), ok: false, part: wanted };
    return {
      ok: false,
      error: whatFits(misses),
      parts: PARTS.map((p) => p.id),
    };
  }
  const [first, ...rest] = hits;
  const out = { ...first.result, part: first.part };
  if (rest.length) out.also = rest.map((h) => ({ part: h.part, answer: h.result.answer ?? null }));
  return out;
}

export default run;
