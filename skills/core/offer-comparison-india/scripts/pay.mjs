// FRIDAY · from the yearly cost to company to the money in hand. The same file stands in each skill that needs it;
// core/__tests__/skills-builtin.test.ts keeps the copies equal.
import pay from "../references/pay-rules.json" with { type: "json" };
import { incomeTax } from "./tax-table.mjs";

export const PAY_CHECKED = pay.checkedAt;
export const wageShare = pay.wageShare;
export const hraRule = pay.hra;
export const pfRule = (day) =>
  pay.providentFund.find((row) => row.from <= day && (!row.to || day <= row.to)) ||
  pay.providentFund.at(-1);

/**
 * `{ gross, basic, pf, employerPf, tax, professionalTax, inHandYear, inHandMonth }` of a year's fixed cost to company.
 * What is not said is assumed openly: basic is half, PF is counted on the legal ceiling, gratuity is inside the CTC.
 */
export function inHand({
  fixed,
  basicPercent,
  pfOnFull = false,
  gratuityInside = true,
  bonus = 0,
  day,
  rules,
  regime = "new",
  deductions = 0,
}) {
  const pct = basicPercent ?? 50;
  const basic = (fixed * pct) / 100;
  const pf = pfRule(day);
  const monthlyBase = pfOnFull ? basic / 12 : Math.min(basic / 12, pf.ceiling);
  const ownPf = Math.round((monthlyBase * pf.rate) / 100) * 12;
  const gratuity = gratuityInside ? (basic * pay.gratuityRate) / 100 : 0;
  const gross = fixed - ownPf - gratuity;
  const tax = incomeTax(rules, regime, {
    salary: gross + bonus,
    deductions: regime === "old" ? deductions : 0,
  });
  const professionalTax = pay.professionalTaxYear;
  // The tax on a bonus is taken when the bonus is paid; the monthly figure is the one without it.
  const taxFixed = bonus
    ? incomeTax(rules, regime, { salary: gross, deductions: regime === "old" ? deductions : 0 })
    : tax;
  return {
    basic: Math.round(basic),
    gross: Math.round(gross),
    ownPf,
    employerPf: ownPf,
    gratuity: Math.round(gratuity),
    professionalTax,
    tax: tax.total,
    inHandYear: Math.round(gross + bonus - ownPf - professionalTax - tax.total),
    inHandMonth: Math.round((gross - ownPf - professionalTax - taxFixed.total) / 12),
  };
}
