// FRIDAY · income tax of a resident individual from the dated table in ../references/india-tax.json.
// The same file stands in each skill that needs it; core/__tests__/skills-builtin.test.ts keeps the copies equal.
import table from "../references/india-tax.json" with { type: "json" };

export const CHECKED = table.checkedAt;
export const ADVANCE = table.advanceTax;

/** The year a request names ("AY 2026-27" is the year before it), or null. */
export function yearSaid(text) {
  const line = String(text ?? "").toLowerCase();
  const said = /\b(ay|assessment year)?\s*(20\d\d)\s*[-–/]\s*(?:20)?(\d\d)(?![\d-])/.exec(line);
  if (!said || Number(said[3]) !== (Number(said[2]) + 1) % 100) return null;
  const start = Number(said[2]) - (said[1] ? 1 : 0);
  return `${start}-${String((start + 1) % 100).padStart(2, "0")}`;
}

/** The financial year a day falls in. */
export function yearOf(day) {
  const [year, month] = day.split("-").map(Number);
  const start = month >= 4 ? year : year - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, "0")}`;
}

/** The year before one: what a return filed now is about. */
export function yearBefore(fy) {
  const start = Number(fy.slice(0, 4)) - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, "0")}`;
}

/** The rules of a year. A year the table does not hold yet is answered with the newest one, and says so. */
export function rulesFor(fy) {
  const found = table.years.find((year) => year.fy === fy);
  const last = table.years.at(-1);
  if (found) return { ...found, exact: true };
  return fy > last.fy ? { ...last, exact: false } : null;
}

function slabTax(income, slabs) {
  let tax = 0;
  let floor = 0;
  for (const [limit, rate] of slabs) {
    const top = limit ?? Infinity;
    if (income > floor) tax += ((Math.min(income, top) - floor) * rate) / 100;
    floor = top;
  }
  return tax;
}

function withSurcharge(taxable, set) {
  const own = slabTax(taxable, set.slabs);
  let floor = 0;
  let below = 0;
  for (const [limit, rate] of table.surcharge) {
    const pct = Math.min(rate, set.topSurcharge);
    if (taxable <= (limit ?? Infinity)) {
      const full = own * (1 + pct / 100);
      if (!pct) return full;
      // Marginal relief: a rupee above the line never costs more than that rupee.
      const atLine = slabTax(floor, set.slabs) * (1 + below / 100);
      return Math.min(full, atLine + (taxable - floor));
    }
    floor = limit;
    below = pct;
  }
  return own;
}

/** `{ taxable, tax, total }` in one regime for a year's gross income: slabs, rebate, marginal relief, surcharge, cess. */
export function incomeTax(rules, regime, { salary = 0, other = 0, deductions = 0 }) {
  const set = rules[regime];
  const standard = Math.min(salary, set.standardDeduction);
  const taxable = Math.max(0, Math.round((salary - standard + other - deductions) / 10) * 10);
  let tax = withSurcharge(taxable, set);
  if (taxable <= set.rebateIncome) tax = Math.max(0, tax - set.rebateMax);
  else if (regime === "new") tax = Math.min(tax, taxable - set.rebateIncome);
  const total = Math.round((tax * (1 + table.cess / 100)) / 10) * 10;
  return { taxable, tax: Math.round(tax), total, standardDeduction: standard };
}
