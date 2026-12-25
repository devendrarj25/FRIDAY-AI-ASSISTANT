// FRIDAY · tools/math/calc-time · lib/days-between
//
// How far apart two dates are: in days, in weeks and days, and in years, months and days. Every calendar day counts;
// working days are the Holidays toolkit's. A date said without its year is the one that fits the other date ("20
// December to 5 January" runs into the new year), and a side that is left out is today.
const { readDate, weekday } = require("./read-date.cjs");
const days = require("../../math-units/lib/days.cjs");

/** The day some words name as `{ day }`, or `{ error }`. "5/1" is a date only where one is asked for, as it is here. */
function dayIn(text, now) {
  const at = readDate(/^\d{1,2}\/\d{1,2}$/.test(text) ? `on ${text}` : text, now);
  return at.ok ? { day: at.day || days.today(at.ms) } : at;
}

const ANCHORS = [new Date(2024, 0, 1, 12).getTime(), new Date(2026, 2, 1, 12).getTime()];
/** The "MM-DD" of a date said without its year: the same day of the year whenever it is read. Otherwise null. */
function yearless(text) {
  const [a, b] = ANCHORS.map((now) => dayIn(text, now).day);
  return a && b && a !== b && a.slice(5) === b.slice(5) ? a.slice(5) : null;
}

/** That day of the year on or after a day (step 1), or on or before it (step -1). */
function nearest(monthDay, day, step) {
  const [month, date] = monthDay.split("-").map(Number);
  // 29 February may be a few years away.
  for (let i = 0; i <= 8; i += 1) {
    const at = days.dayOf(Number(day.slice(0, 4)) + step * i, month, date);
    if (at && (step > 0 ? at >= day : at <= day)) return at;
  }
  return day;
}

/** Whole years and months and the days left over; the 31st counts to the last day of a shorter month. */
function calendarSpan(first, last) {
  const [y1, m1] = first.split("-").map(Number);
  const [y2, m2] = last.split("-").map(Number);
  let months = (y2 - y1) * 12 + (m2 - m1);
  if (days.addMonths(first, months) > last) months -= 1;
  return {
    years: Math.floor(months / 12),
    months: months % 12,
    days: days.daysBetween(days.addMonths(first, months), last),
  };
}

const plural = (n, word) => `${n.toLocaleString("en-IN")} ${word}${n === 1 ? "" : "s"}`;
const listed = (parts) =>
  parts
    .filter(([n]) => n)
    .map(([n, word]) => plural(n, word))
    .join(" ");
const named = (day) => `${weekday({ day, ms: Date.parse(`${day}T00:00:00Z`) })} ${day}`;

async function run({ from, to, now = Date.now() } = {}) {
  const said = [from, to].map((value) => String(value ?? "").trim());
  if (!said[0] && !said[1])
    return { ok: false, error: "Give the two dates, for example 2027-01-05 and 2027-03-20." };
  const read = said.map((text) => (text ? dayIn(text, now) : { day: days.today(now) }));
  const bad = read.find((at) => !at.day);
  if (bad) return { ok: false, error: bad.error };
  let [first, last] = read.map((at) => at.day);
  const [firstLoose, lastLoose] = said.map((text) => (text ? yearless(text) : null));
  if (firstLoose && !lastLoose) first = nearest(firstLoose, last, -1);
  else if (lastLoose) last = nearest(lastLoose, first, 1);

  const backwards = last < first;
  const [early, late] = backwards ? [last, first] : [first, last];
  const total = days.daysBetween(early, late);
  const weeks = { weeks: Math.floor(total / 7), days: total % 7 };
  const span = calendarSpan(early, late);
  const answer = !total
    ? `Both dates are ${named(early)}: 0 days.`
    : `${[
        `${plural(total, "day")} from ${named(early)} to ${named(late)} (${(total + 1).toLocaleString("en-IN")} when both are counted)`,
        ...(weeks.weeks
          ? [
              `that is ${listed([
                [weeks.weeks, "week"],
                [weeks.days, "day"],
              ])}`,
            ]
          : []),
        ...(span.years || span.months
          ? [
              `or ${listed([
                [span.years, "year"],
                [span.months, "month"],
                [span.days, "day"],
              ])}`,
            ]
          : []),
      ].join(", ")}.`;
  return {
    ok: true,
    from: first,
    to: last,
    days: total,
    weeks,
    calendar: span,
    // The second date comes before the first.
    ...(backwards ? { backwards } : {}),
    answer,
  };
}

module.exports = { run };
