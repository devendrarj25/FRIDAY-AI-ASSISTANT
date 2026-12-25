const { clean } = require("./read-numbers.cjs");
async function run({ part, whole } = {}) {
  const a = Number(part);
  const b = Number(whole);
  if (!Number.isFinite(a) || !Number.isFinite(b))
    return { ok: false, error: "Need part and whole." };
  if (b === 0) return { ok: false, error: "Whole cannot be zero." };
  // "15 percent of 200" and "15 out of 200 in percent" both give these two numbers: each is answered by its own.
  const percent = clean((a / b) * 100);
  const value = clean((a * b) / 100);
  return {
    ok: true,
    value,
    percent,
    answer: `${a} percent of ${b} is ${value}. ${a} out of ${b} is ${percent} percent.`,
  };
}
module.exports = { run };
