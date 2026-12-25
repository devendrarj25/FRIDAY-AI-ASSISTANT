const { readDate, weekday } = require("./read-date.cjs");
async function run({ text, locale = "en-IN" } = {}) {
  const at = readDate(text);
  if (!at.ok) return at;
  return {
    ok: true,
    weekday: weekday(at, locale),
    iso: new Date(at.ms).toISOString(),
    ...(at.day ? { day: at.day } : {}),
  };
}
module.exports = { run };
