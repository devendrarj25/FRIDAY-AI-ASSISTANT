async function run({ text } = {}) {
  if (text == null) return { ok: false, error: "Text is required." };
  const end = /\r?\n$/.exec(String(text));
  const lines = [
    ...new Set(
      String(text)
        .slice(0, end ? end.index : undefined)
        .split(/\r?\n/),
    ),
  ];
  return { ok: true, text: lines.join("\n") + (end ? "\n" : ""), count: lines.length };
}
module.exports = { run };
