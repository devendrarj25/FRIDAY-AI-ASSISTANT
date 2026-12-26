// GST registration, the presumptive option against real expenses, and the advance tax plan of one year.
import {
  addDays,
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
import { ADVANCE, CHECKED, incomeTax, rulesFor, yearOf, yearSaid } from "./tax-table.mjs";
import law from "../references/gst-and-presumptive.json" with { type: "json" };

const input = given();
const text = plain(input.prompt);
const taken = new Set();
const expenses =
  number(input.expenses) ?? amountFor(text, /expenses?|kharch[ae]?|costs?|ख़र्च|खर्च/, taken);
const tds = number(input.tds) ?? amountFor(text, /\btds\b|tax (?:cut|deducted)/, taken) ?? 0;
const salary = number(input.salary) ?? amountFor(text, /salary|job|naukri/, taken) ?? 0;
const receipts =
  number(input.receipts) ??
  amountFor(
    text,
    /receipts?|turnover|billing|revenue|earn(?:ed|ing|ings)?|income|kama(?:i|ya|ta|ti)|sales?|कमाई|आय|freelanc[a-z]*|फ्रीलांस/,
    taken,
  ) ??
  (amounts(text).filter((one) => !taken.has(one.at)).length === 1
    ? amounts(text).find((one) => !taken.has(one.at)).value
    : null);
if (receipts === null)
  stop(
    "I need the yearly receipts before expenses (for example: freelance receipts 18 lakh a year).",
  );

const today = input.today || new Date().toISOString().slice(0, 10);
const fy = (input.year ? yearSaid(input.year) : yearSaid(input.prompt)) ?? yearOf(today);
const rules = rulesFor(fy);
if (!rules) stop(`I have no rate table for ${fy}. It starts at FY 2024-25.`);

const goods =
  input.supply === "goods" ||
  (!input.supply &&
    /goods|products?|shop|dukaan|dukan|maal|trad(?:er|ing)|kirana|retail|wholesale|vyapar|दुकान|माल|व्यापारी/.test(
      text,
    ));
const state = input.state
  ? String(input.state)
  : (law.gstRegistration.goodsTwentyLakh.find((name) => text.includes(name.toLowerCase())) ?? "");
const special = law.gstRegistration.specialStates.some(
  (name) => name.toLowerCase() === state.toLowerCase(),
);
const g = law.gstRegistration;
const limit = goods
  ? g.goodsTwentyLakh.some((name) => name.toLowerCase() === state.toLowerCase())
    ? g.goodsSpecialStates
    : g.goods
  : special
    ? g.servicesSpecialStates
    : g.services;
const otherState =
  input.otherState ??
  /(?:other|another|different|outside|doosre|dusre) states?|inter-?state/.test(text);
const abroad =
  input.abroad ?? /abroad|foreign|export|overseas|usd|dollar|us client|videsh|विदेश/.test(text);
const mustNow = receipts > limit || (goods && otherState);

const cash = number(input.cashPercent) ?? rateFor(text, /cash|nakad|नकद/) ?? 0;
// The 50% option is for the listed professions alone. Making videos or posts is not among them, though the return has a
// code for it; work on commission is out of the business option as well.
const creator =
  !input.kind && /influenc|youtub|content creat|blogg|vlog|instagram|reels|यूट्यूब|इन्फ्लुएंसर/.test(text);
const agent = !input.kind && /commission|affiliate|brokerage|\bagent\b|कमीशन/.test(text);
const option = law.presumptive.find(
  (row) =>
    row.kind ===
    (goods || creator || agent || input.kind === "business" ? "business" : "profession"),
);
const roof = cash <= 5 ? option.digitalLimit : option.limit;
const may = receipts <= roof && !agent && !creator;
const pct = option.digitalProfitPercent
  ? (option.digitalProfitPercent * (100 - cash) + option.profitPercent * cash) / 100
  : option.profitPercent;
const assumed = (receipts * pct) / 100;
const real = expenses === null ? null : Math.max(0, receipts - expenses);
const taxOf = (profit) => incomeTax(rules, "new", { salary, other: profit });
const way = may && (real === null || assumed <= real) ? "presumptive" : "real";
if (!may && real === null)
  stop(
    agent
      ? "Work on commission has no presumptive option: neither the 50% of the professions nor the 6% to 8% of a business. I need the yearly expenses to work out the profit."
      : creator
        ? "Content work is not in the list of professions of the 50% option, so 50% is not safe to count on, and advert or brand money is often questioned under the business option too. I need the yearly expenses to work out the profit; ask a chartered accountant before you choose a presumptive option."
        : `Receipts of ${inr(receipts)} are above the presumptive limit of ${inr(roof)}. I need the yearly expenses to work out the profit.`,
  );
const profit = way === "presumptive" ? assumed : real;
const tax = taxOf(profit);
const net = Math.max(0, tax.total - tds);
const startYear = Number(fy.slice(0, 4));
const plan =
  net >= ADVANCE.from ? (way === "presumptive" ? ADVANCE.presumptive : ADVANCE.dates) : [];
let paid = 0;
const dates = plan.map(([day, share]) => {
  const due = `${day.startsWith("03") ? startYear + 1 : startYear}-${day}`;
  const amount = Math.round((net * share) / 100) - paid;
  paid += amount;
  return { due, share: `${share}% in all`, amount, ...(due < today ? { past: true } : {}) };
});
const next = dates.find((row) => !row.past);
say({
  answer:
    `${rules.name}: ${way === "presumptive" ? `presumptive option, profit taken as ${pct}% = ${inr(profit)}` : `real accounts, profit ${inr(profit)}`}; tax ${inr(tax.total)} in the new regime${tds ? (tds > tax.total ? `, so about ${inr(tds - tax.total)} of the TDS comes back with the return` : `, ${inr(net)} after TDS of ${inr(tds)}`) : ""}. ` +
    (net < ADVANCE.from
      ? "No advance tax: less than ₹10,000 is left. "
      : next
        ? `Next advance tax: ${inr(next.amount)} by ${longDate(next.due)}. `
        : "All advance tax dates of this year are over; pay the rest as self-assessment tax. ") +
    (mustNow
      ? `GST registration is needed${receipts > limit ? `: above ${inr(limit)}` : ": goods go to another state"}; apply within 30 days.`
      : `GST registration is not needed yet: the limit for ${goods ? "goods" : "services"} is ${inr(limit)}, ${inr(limit - receipts)} is left.`),
  year: rules.name,
  receipts,
  presumptive: {
    allowed: may,
    limit: roof,
    profitPercent: pct,
    profit: assumed,
    tax: taxOf(assumed).total,
    sections: option.sections,
  },
  ...(real === null ? {} : { realAccounts: { profit: real, tax: taxOf(real).total } }),
  cheaperWay: way,
  advanceTax: dates,
  gst: {
    needed: mustNow,
    limit,
    ...(abroad
      ? {
          export:
            "Services to a client abroad are zero-rated: with a registration, file the LUT once a year and invoice without GST; keep the bank's foreign inward papers.",
        }
      : {}),
  },
  ...(mustNow && !goods ? { applyBy: longDate(addDays(today, 30)) } : {}),
  notes: [
    ...(way === "presumptive"
      ? [
          "Who takes the business option and leaves it within five years cannot come back for five years.",
          option.who
            ? `The 50% option is only for the listed professions: ${option.who.join(", ")}. Others use the business option or real accounts.`
            : "",
        ].filter(Boolean)
      : ["Real accounts need books and bills for every expense."]),
    `Clients in India cut TDS (usually 10% for professional work); it shows in 26AS.`,
  ],
  ratesCheckedAt: CHECKED,
});
