const { readNumbers } = require("../../../math/calc-time/lib/read-numbers.cjs");

async function run({ text } = {}) {
  if (text == null) return { ok: false, error: "Text is required." };
  const values = readNumbers(String(text));
  return { ok: true, count: values.length, values: values.slice(0, 400) };
}
module.exports = { run };
