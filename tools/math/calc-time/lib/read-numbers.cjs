// FRIDAY · tools/math/calc-time · lib/read-numbers
//
// The numbers in a text as people write them: 1,50,000 and 1,500 are one number each, Hindi digits count, and a dash
// between two numbers (10-20, 2026-12-25) is not a minus. A bare run such as 100,200,300 is a list when `list` is set.
const RUN = /(?<![\d.,])\d{1,3}(?:,\d{2,3})*,\d{3}(?![\d,])/g;

function readNumbers(value, { list = false } = {}) {
  if (Array.isArray(value)) return value.map(Number).filter(Number.isFinite);
  let text = String(value ?? "")
    .replace(/[\u0966-\u096f]/g, (digit) => String(digit.charCodeAt(0) - 0x0966))
    .replace(/\u2212/g, "-")
    .trim();
  if (text.startsWith("[")) {
    try {
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed)) return parsed.map(Number).filter(Number.isFinite);
    } catch {
      /* not JSON: read it as text */
    }
  }
  if (!(list && /^[\d,]+$/.test(text))) text = text.replace(RUN, (run) => run.replace(/,/g, ""));
  const pattern = list ? /-?\d+(?:\.\d+)?/g : /(?<![\p{L}\d])-?\d+(?:\.\d+)?|\d+(?:\.\d+)?/gu;
  return (text.match(pattern) || []).map(Number).filter(Number.isFinite);
}

/** A sum or a mean without the binary noise (0.1 + 0.2 is 0.3). */
const clean = (number) => Number(number.toPrecision(15));

module.exports = { readNumbers, clean };
