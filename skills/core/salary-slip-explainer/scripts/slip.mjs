// Reads a payslip's lines or a yearly CTC: adds up, checks PF and the half-of-pay wage rule, and gives the money in hand.
import {
  amountFor,
  amounts,
  given,
  inr,
  longDate,
  number,
  plain,
  rateFor,
  say,
  stop,
} from "./words.mjs";
import { rulesFor, yearOf, yearSaid } from "./tax-table.mjs";
import { inHand, pfRule, PAY_CHECKED, wageShare } from "./pay.mjs";

const input = given();
const text = plain(input.prompt);
const today = input.today || new Date().toISOString().slice(0, 10);
const day = input.month ? `${String(input.month).slice(0, 7)}-28` : today;
const rules = rulesFor(yearSaid(input.prompt) ?? yearOf(day));
if (!rules) stop("I have no tax table for that year. It starts at FY 2024-25.");

const taken = new Set();
const read = (name, label) => number(input[name]) ?? amountFor(text, label, taken);
const EARN = {
  basic: /\bbasic(?: pay| salary)?\b|मूल वेतन|बेसिक/,
  da: /\bda\b|dearness/,
  hra: /\bhra\b|house rent/,
  special: /special(?: allowance)?/,
  conveyance: /conveyance|transport allowance/,
  medical: /medical(?: allowance)?/,
  bonus: /bonus|incentive/,
  other: /other allowances?/,
};
const CUT = {
  pf: /\be?pf\b|provident fund|पीएफ/,
  professionalTax: /professional tax|\bp\.?t\.?\b|prof\.? tax/,
  tds: /\btds\b|income tax/,
  esi: /\besic?\b/,
  loan: /loan|advance recovery/,
};
const earnings = Object.fromEntries(
  Object.entries(EARN)
    .map(([name, label]) => [name, read(name, label)])
    .filter(([, value]) => value),
);
const cuts = Object.fromEntries(
  Object.entries(CUT)
    .map(([name, label]) => [name, read(name, label)])
    .filter(([, value]) => value),
);
const net = read("net", /net(?: pay| salary)?|in[- ]?hand|haath me|credited/);

if (earnings.basic && Object.keys(earnings).length + Object.keys(cuts).length >= 2) slip();
else fromCtc();

function slip() {
  const gross = Object.values(earnings).reduce((a, b) => a + b, 0);
  const cut = Object.values(cuts).reduce((a, b) => a + b, 0);
  const wages = (earnings.basic || 0) + (earnings.da || 0);
  const pf = pfRule(day);
  const flags = [];
  const excluded = gross - wages;
  const need = Math.max(0, excluded - (gross * wageShare.percent) / 100);
  if (day >= wageShare.from && need > 0)
    flags.push(
      `Allowances are ${Math.round((excluded / gross) * 100)}% of the pay. What is above half (${inr(need)}) counts as wages for PF and gratuity since 21 November 2025.`,
    );
  const base = wages + (day >= wageShare.from ? need : 0);
  const least = Math.round((Math.min(base, pf.ceiling) * pf.rate) / 100);
  const full = Math.round((base * pf.rate) / 100);
  const before = pfRule("2026-09-01");
  const oldLeast = Math.round((Math.min(base, before.ceiling) * before.rate) / 100);
  if (cuts.pf) {
    if (Math.abs(cuts.pf - least) <= 2)
      flags.push(
        `PF ${inr(cuts.pf)} is 12% on ${base > pf.ceiling ? `the legal ceiling of ${inr(pf.ceiling)}` : `wages of ${inr(base)}`}.`,
      );
    else if (pf.ceiling !== before.ceiling && Math.abs(cuts.pf - oldLeast) <= 2)
      flags.push(
        `PF ${inr(cuts.pf)} is still 12% on the old ceiling of ${inr(before.ceiling)}. Since ${longDate(pf.from)} the ceiling is ${inr(pf.ceiling)}, so ${inr(least)} is due: ask payroll.`,
      );
    else if (Math.abs(cuts.pf - full) <= 2)
      flags.push(
        `PF ${inr(cuts.pf)} is 12% on the full wages, more than the law asks for (${inr(least)}).`,
      );
    else
      flags.push(
        `PF ${inr(cuts.pf)} fits neither 12% on the ceiling (${inr(least)}) nor on the full wages (${inr(full)}): ask payroll which base they use.`,
      );
  } else if (wages > 0)
    flags.push(
      "There is no PF line: ask whether the company is covered, or whether you opted out at joining.",
    );
  const worked = gross - cut;
  if (net !== null && Math.abs(net - worked) > 1)
    flags.push(
      `The lines give ${inr(worked)}, the slip says ${inr(net)}: ${inr(Math.abs(net - worked))} is not explained by the lines you gave.`,
    );
  say({
    answer: `Earnings ${inr(gross)}, deductions ${inr(cut)}, in hand ${inr(worked)} for the month.`,
    earnings,
    deductions: cuts,
    gross,
    totalDeductions: cut,
    inHand: worked,
    wagesForPf: Math.round(base),
    flags,
    yearlyIfTheSame: worked * 12,
    taxYear: rules.name,
    rulesCheckedAt: PAY_CHECKED,
  });
}

function fromCtc() {
  const ctc =
    read("ctc", /ctc|package|cost to company|salary|सीटीसी|सैलरी|पैकेज|offer/) ??
    (amounts(text).length === 1 ? amounts(text)[0].value : null);
  if (ctc === null || ctc < 60000)
    stop("I need the yearly CTC, or the lines of the payslip (basic, HRA, allowances, PF, tax).");
  const variable =
    number(input.variable) ?? amountFor(text, /variable|performance bonus/, taken) ?? 0;
  const basicPercent = number(input.basicPercent) ?? rateFor(text, /basic/);
  const pfOnFull = input.pfOnFull ?? /pf on full|full pf|12% of basic/.test(text);
  const out = inHand({ fixed: ctc - variable, basicPercent, pfOnFull, day, rules });
  say({
    answer: `A CTC of ${inr(ctc)} is about ${inr(out.inHandMonth)} a month in hand in ${rules.name}, new regime${variable ? `, without the variable part of ${inr(variable)}` : ""}.`,
    ...out,
    assumed: [
      basicPercent === null ? "basic is 50% of the fixed pay" : null,
      pfOnFull ? null : `PF is cut on the legal ceiling of ${inr(pfRule(day).ceiling)} a month`,
      "gratuity and the employer's PF are inside the CTC",
      `professional tax ${inr(out.professionalTax)} a year (it differs by state)`,
      "no insurance premium, meal card or loan is cut",
    ].filter(Boolean),
    rulesCheckedAt: PAY_CHECKED,
  });
}
