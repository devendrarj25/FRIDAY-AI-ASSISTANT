async function run({ text, unique = false } = {}) {
  if (text == null) return { ok: false, error: "Text is required." };
  // The line end of the last line is not an empty line of its own.
  const end = /\r?\n$/.exec(String(text));
  let lines = String(text)
    .slice(0, end ? end.index : undefined)
    .split(/\r?\n/);
  lines.sort((a, b) => a.localeCompare(b));
  if (unique) lines = [...new Set(lines)];
  return { ok: true, text: lines.join("\n") + (end ? "\n" : ""), count: lines.length };
}
module.exports = { run };
