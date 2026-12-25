// FRIDAY · tools/math/math-units · lib/days
//
// Days as people give them, for the toolkits that read rates and prices over time: an exact day (2024-03-31 or
// 31-03-2024), a month, a year, or "3 years ago". A day is a "YYYY-MM-DD" string everywhere, so no time zone can move
// it. "Today" is the owner's own day.
const DAY_MS = 86_400_000;
const pad = (n) => String(n).padStart(2, "0");

/** A real calendar day as "YYYY-MM-DD", or null (31 February is no day). */
function dayOf(year, month, day) {
  const at = new Date(Date.UTC(year, month - 1, day));
  if (year < 1900 || year > 2200) return null;
  return at.getUTCFullYear() === year && at.getUTCMonth() === month - 1 && at.getUTCDate() === day
    ? `${year}-${pad(month)}-${pad(day)}`
    : null;
}

/** The owner's day at a moment, or the day in the time zone named (a fund's day is India's). */
function today(at, timeZone) {
  const moment = new Date(at);
  if (!timeZone)
    return `${moment.getFullYear()}-${pad(moment.getMonth() + 1)}-${pad(moment.getDate())}`;
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    })
      .formatToParts(moment)
      .map((part) => [part.type, part.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}`;
}

const numberOf = (day) => Date.parse(`${day}T00:00:00Z`) / DAY_MS;
const daysBetween = (from, to) => numberOf(to) - numberOf(from);
const addDays = (day, count) =>
  new Date((numberOf(day) + count) * DAY_MS).toISOString().slice(0, 10);

/** The same day some months later; the 31st becomes the last day of a shorter month. */
function addMonths(day, count) {
  const [year, month, date] = day.split("-").map(Number);
  const index = year * 12 + (month - 1) + count;
  const toYear = Math.floor(index / 12);
  const toMonth = (index % 12) + 1;
  const last = new Date(Date.UTC(toYear, toMonth, 0)).getUTCDate();
  return `${toYear}-${pad(toMonth)}-${pad(Math.min(date, last))}`;
}

const MONTHS = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");
const monthOf = (word) => MONTHS.indexOf(String(word).slice(0, 3).toLowerCase()) + 1;

/**
 * The day some words name, or null. `end` reads a bare month or year as its last day ("until 2024"). `now` is a day.
 */
function readDay(words, now, { end = false } = {}) {
  const text = String(words == null ? "" : words)
    .trim()
    .toLowerCase()
    .replace(/(\d)(?:st|nd|rd|th)\b/g, "$1");
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[t ].*)?$/.exec(text);
  if (m) return dayOf(+m[1], +m[2], +m[3]);
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(text);
  if (m) return dayOf(+m[3], +m[2], +m[1]);
  m = /^(\d{1,2})[ -]([a-z]{3,9})[ ,-]+(\d{4})$/.exec(text);
  if (m && monthOf(m[2])) return dayOf(+m[3], monthOf(m[2]), +m[1]);
  const wholeMonth = (year, month) => {
    const first = dayOf(year, month, 1);
    return first && end ? addDays(addMonths(first, 1), -1) : first;
  };
  m = /^(\d{4})-(\d{1,2})$/.exec(text);
  if (m) return wholeMonth(+m[1], +m[2]);
  m = /^([a-z]{3,9})[ ,-]+(\d{4})$/.exec(text);
  if (m && monthOf(m[1])) return wholeMonth(+m[2], monthOf(m[1]));
  m = /^(\d{4})$/.exec(text);
  if (m) return end ? dayOf(+m[1], 12, 31) : dayOf(+m[1], 1, 1);
  if (/^(?:today|now|aaj|आज)$/.test(text)) return now;
  if (text === "yesterday") return addDays(now, -1);
  m = /^(\d{1,4}) (day|week|month|year)s?(?: ago)?$/.exec(text);
  if (!m) return null;
  const count = Number(m[1]);
  if (m[2] === "day") return addDays(now, -count);
  if (m[2] === "week") return addDays(now, -7 * count);
  return addMonths(now, -count * (m[2] === "year" ? 12 : 1));
}

/**
 * The days an action was asked for: `since` and `until` in words, or a length (`years`, `months`, `days`) that ends
 * at `until`. Answers `{ from, to }` or `{ error }`.
 */
function readSpan(input, now, { years: usualYears = 1 } = {}) {
  const to = input.until ? readDay(input.until, now, { end: true }) : now;
  if (!to) return { error: `“${input.until}” is not a day I can read. Give it like 2024-03-31.` };
  const end = to > now ? now : to;
  let from;
  if (input.since) {
    from = readDay(input.since, now);
    if (!from)
      return { error: `“${input.since}” is not a day I can read. Give it like 2024-03-31.` };
  } else if (Number(input.days) > 0) from = addDays(end, -Math.round(Number(input.days)));
  else {
    const months =
      Number(input.years) > 0
        ? Math.round(Number(input.years) * 12)
        : Number(input.months) > 0
          ? Math.round(Number(input.months))
          : usualYears * 12;
    from = addMonths(end, -Math.max(1, months));
  }
  if (from >= end) return { error: "The first day must be before the last day." };
  return { from, to: end };
}

/** At most `most` rows, evenly spread, always with the first and the last. */
function thin(rows, most) {
  if (rows.length <= most) return rows;
  const step = (rows.length - 1) / (most - 1);
  return Array.from({ length: most }, (_, i) => rows[Math.round(i * step)]);
}

module.exports = {
  DAY_MS,
  dayOf,
  today,
  daysBetween,
  addDays,
  addMonths,
  readDay,
  readSpan,
  thin,
};
