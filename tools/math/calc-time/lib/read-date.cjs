// FRIDAY · tools/math/calc-time · lib/read-date
//
// A date as the owner gives it: 2026-09-06, 5/1/2027 (day first, as India writes it), 5 January, kal, a full time stamp
// or Unix time. A plain day is kept as a day ("YYYY-MM-DD"), so no time zone can move it to the day before; 30 February
// is refused instead of becoming 2 March.
const path = require("node:path");

const ELECTRON = path.join(__dirname, "..", "..", "..", "..", "electron");
const { readWhen } = require(path.join(ELECTRON, "when-text.cjs"));
const days = require("../../math-units/lib/days.cjs");

const HOW = "Give it like 2027-01-05, 5/1/2027 or 5 January 2027.";
const no = (text) => ({ ok: false, error: `I could not read “${text}” as a date. ${HOW}` });
const ofDay = (day) => ({ ok: true, day, ms: Date.parse(`${day}T00:00:00Z`) });

/** `{ ok, day, ms }` for a plain day (ms is its midnight in UTC), `{ ok, ms }` for a moment, or `{ ok: false, error }`. */
function readDate(value, now = Date.now()) {
  const text = String(value ?? "").trim();
  if (!text) return { ok: true, ms: now };
  if (/^-?\d{9,14}$/.test(text)) {
    const n = Number(text);
    return { ok: true, ms: Math.abs(n) < 1e11 ? n * 1000 : n };
  }
  const today = days.today(now);
  const stamp = /^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}/i.exec(text);
  if (stamp) {
    const ms = Date.parse(text);
    return days.readDay(stamp[1], today) && Number.isFinite(ms) ? { ok: true, ms } : no(text);
  }
  const plain = /^\d{4}$/.test(text) ? null : days.readDay(text, today);
  if (plain) return ofDay(plain);
  // The sentence reader looks ahead only, so words about the past are not guessed.
  if (/\b(last|ago|past|pichh?l[aei]|pehle)\b|पिछल|पहले/i.test(text)) return no(text);
  const early = readWhen(text, now, { defaultHour: 9 });
  if (!early.at || early.repeat || !Number.isFinite(new Date(early.at).getTime())) return no(text);
  const later = readWhen(text, now, { defaultHour: 10 });
  // The hour moved with the usual one, so the words named a day and no time.
  return early.at === later.at ? { ok: true, ms: early.at } : ofDay(days.today(early.at));
}

const localeOf = (locale) => {
  try {
    return Intl.getCanonicalLocales(String(locale || "en-IN"))[0] || "en-IN";
  } catch {
    return "en-IN";
  }
};
const weekday = (at, locale) =>
  new Intl.DateTimeFormat(localeOf(locale), {
    weekday: "long",
    ...(at.day ? { timeZone: "UTC" } : {}),
  }).format(at.ms);

module.exports = { readDate, weekday, localeOf, addDays: days.addDays };
