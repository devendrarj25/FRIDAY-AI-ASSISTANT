const { readDate, localeOf } = require("./read-date.cjs");
async function run({ text, locale = "en-IN" } = {}) {
  const at = readDate(text);
  if (!at.ok) return at;
  return {
    ok: true,
    ms: at.ms,
    text: new Intl.DateTimeFormat(
      localeOf(locale),
      // A plain day has no time of its own to show.
      at.day ? { dateStyle: "full", timeZone: "UTC" } : { dateStyle: "full", timeStyle: "long" },
    ).format(new Date(at.ms)),
  };
}
module.exports = { run };
