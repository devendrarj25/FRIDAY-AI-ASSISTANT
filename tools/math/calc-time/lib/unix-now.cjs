async function run() {
  const now = new Date();
  const ms = now.getTime();
  // iso is UTC; "what time is it" is answered by local.
  return {
    ok: true,
    ms,
    seconds: Math.floor(ms / 1000),
    iso: now.toISOString(),
    local: now.toString(),
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  };
}
module.exports = { run };
