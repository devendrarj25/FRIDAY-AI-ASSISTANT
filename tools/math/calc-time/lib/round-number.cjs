async function run({ value, places = 0 } = {}) {
  const n = Number(value);
  const p = Math.min(12, Math.max(0, Number(places) || 0));
  if (!Number.isFinite(n)) return { ok: false, error: "A number is required." };
  // Shifted as written digits, so 1.005 to two places is 1.01, and half goes away from zero on both sides.
  const shifted = Math.round(Number(`${Math.abs(n)}e${p}`));
  const rounded = Number(`${shifted}e-${p}`);
  const size = Number.isFinite(rounded) ? rounded : Math.abs(n);
  const out = n < 0 && size ? -size : size;
  return { ok: true, value: out, text: out.toFixed(p) };
}
module.exports = { run };
