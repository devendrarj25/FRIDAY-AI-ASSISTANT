const { readDate, weekday } = require("./read-date.cjs");
async function run({ text } = {}) {
  if (!text) return { ok: false, error: "A date string is required." };
  const at = readDate(text);
  if (!at.ok) return at;
  const date = new Date(at.ms);
  return {
    ok: true,
    ms: at.ms,
    iso: date.toISOString(),
    utc: date.toUTCString(),
    ...(at.day ? { day: at.day } : {}),
    weekday: weekday(at),
  };
}
module.exports = { run };
