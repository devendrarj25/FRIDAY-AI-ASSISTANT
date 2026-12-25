// FRIDAY · tools/math/calc-time · lib/timezone-now (was tools/system/timezone-now)
//
// Intl.DateTimeFormat resolved options + ISO timestamp.

async function run() {
  const now = new Date();
  const resolved = Intl.DateTimeFormat().resolvedOptions();
  return {
    ok: true,
    iso: now.toISOString(),
    local: now.toString(),
    today: new Intl.DateTimeFormat("en-IN", { dateStyle: "full" }).format(now),
    time: new Intl.DateTimeFormat("en-IN", { timeStyle: "short" }).format(now),
    timeZone: resolved.timeZone,
    locale: resolved.locale,
    epochMs: now.getTime(),
  };
}

module.exports = { run };
