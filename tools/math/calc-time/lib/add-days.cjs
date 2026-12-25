const { readDate, addDays, weekday } = require("./read-date.cjs");
async function run({ text, days = 1 } = {}) {
  const start = readDate(text);
  if (!start.ok) return start;
  const shift = Number(days);
  if (!Number.isInteger(shift)) return { ok: false, error: "Need a whole number of days." };
  if (start.day) {
    const day = addDays(start.day, shift);
    const ms = Date.parse(`${day}T00:00:00Z`);
    const iso = new Date(ms).toISOString();
    return { ok: true, ms, iso, day, weekday: weekday({ day, ms }), days: shift };
  }
  // The same time of day that many days on, also across a change of the clocks.
  const at = new Date(start.ms);
  at.setDate(at.getDate() + shift);
  const ms = at.getTime();
  return { ok: true, ms, iso: at.toISOString(), weekday: weekday({ ms }), days: shift };
}
module.exports = { run };
