async function run({ text, limit = 20 } = {}) {
  if (text == null || text === "") return { ok: false, error: "NDJSON text is required." };
  const cap = Math.min(100, Math.max(1, Number(limit) || 20));
  const rows = [];
  const errors = [];
  let more = false;
  for (const line of String(text).split(/\r?\n/)) {
    if (!line.trim()) continue;
    if (rows.length >= cap) {
      more = true;
      break;
    }
    try {
      rows.push(JSON.parse(line));
    } catch (error) {
      errors.push(String(error.message || error));
    }
  }
  return {
    ok: true,
    count: rows.length,
    rows,
    errors: errors.slice(0, 5),
    ...(more ? { truncated: true, note: `Only the first ${cap} rows are shown.` } : {}),
  };
}
module.exports = { run };
