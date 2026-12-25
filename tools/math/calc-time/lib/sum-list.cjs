const { readNumbers, clean } = require("./read-numbers.cjs");
async function run({ text } = {}) {
  if (text == null || text === "") return { ok: false, error: "Numbers are required." };
  const values = readNumbers(text, { list: true });
  if (!values.length) return { ok: false, error: "No numbers found." };
  return { ok: true, count: values.length, sum: clean(values.reduce((a, b) => a + b, 0)) };
}
module.exports = { run };
