// Which regime costs less, which form fits, and when the return is due, for one resident individual.
import { amountFor, amounts, given, inr, longDate, number, plain, say, stop } from "./words.mjs";
import { CHECKED, incomeTax, rulesFor, yearBefore, yearOf, yearSaid } from "./tax-table.mjs";

const input = given();
const text = plain(input.prompt);
const taken = new Set();
const read = (name, label) => number(input[name]) ?? amountFor(text, label, taken);

// "salary 18 lakh home loan interest 2 lakh": the sum right behind the word salary is the salary.
const paySaid =
  number(input.salary) ??
  amountFor(
    /(?:salary|ctc|package|pension|tankhwa\w*|vetan|वेतन|सैलरी|तनख्वाह)\s*(?:is|=|:|hai|है)?\s*(?:₹|rs\.?)?\s*\d+(?:\.\d+)?\s*(?:thousand|haza+r|lakhs?|lacs?|lpa|crores?|cr|k|l)?\b/.exec(
      text,
    )?.[0] ?? "",
    /salary|ctc|package|pension|tankhwa\w*|vetan|वेतन|सैलरी|तनख्वाह/,
  );
if (paySaid !== null) {
  const first = amounts(text).find((one) => one.value === paySaid);
  if (first) taken.add(first.at);
}
const deductions = read("deductions", /deductions?|80c|investments?|chhoot|कटौती/);
const homeInterest = read("homeLoanInterest", /home loan (?:interest|byaj)|housing loan interest/);
const hra = read("hraExempt", /hra(?: exemption| exempt)?/);
const interest = read("interest", /(?:fd|savings?|bank) (?:interest|byaj)|\binterest\b|\bbyaj\b/);
const rent = read("rentReceived", /rent (?:received|income)|kiraya aata|rental income/);
const longGains = read("equityLongGains", /ltcg|long[- ]term (?:capital )?gains?/);
const salary =
  paySaid ??
  read(
    "salary",
    /salary|ctc|package|pension|tankhwah|tankhwa|vetan|वेतन|सैलरी|तनख्वाह|income|kamai|आय|कमाई/,
  );
const paid = read("taxPaid", /\btds\b|tax (?:already )?(?:paid|deducted)|form 16 tax/);
const business =
  input.business ?? /freelanc|business|profession|consult|dukaan|dhandha|व्यापार|फ्रीलांस/.test(text);
const otherGains =
  input.otherCapitalGains ??
  /stcg|short[- ]term|property (?:sold|sale)|sold (?:a |my )?(?:flat|plot|house|shares)|crypto|intraday|f&o|futures/.test(
    text,
  );
const houses =
  number(input.houses) ??
  number(/(\d+)\s*(?:houses|house properties|ghar|makaan|flats)/.exec(text)?.[1]) ??
  1;

const today = input.today || new Date().toISOString().slice(0, 10);
const asked = input.year ? yearSaid(input.year) : yearSaid(input.prompt);
const filing = /\bitr\b|return|refund|bharna|bharni|file|filing|रिटर्न|आईटीआर/.test(text);
const fy = asked ?? (filing || !text ? yearBefore(yearOf(today)) : yearOf(today));
const rules = rulesFor(fy);
if (!rules) stop(`I have no rate table for ${fy}. It starts at FY 2024-25.`);
if (salary === null && !business)
  stop("I need the yearly salary or income (for example: salary 14 lakh, 80C 1.5 lakh).");
const receipts = business
  ? (number(input.businessProfit) ?? amountFor(text, /profit|munafa|मुनाफा/, taken))
  : 0;
if (business && receipts === null && salary === null)
  stop("I need the yearly business or freelance profit (after expenses).");

const pay = salary ?? 0;
const other = (interest ?? 0) + (rent ?? 0) * 0.7 + (receipts ?? 0);
const newer = incomeTax(rules, "new", { salary: pay, other });
const loss = Math.min(homeInterest ?? 0, 200000);
const older = incomeTax(rules, "old", {
  salary: pay,
  other,
  deductions: (deductions ?? 0) + (hra ?? 0) + loss,
});
const due = rules.filing ? (business ? rules.filing.business : rules.filing.salary) : null;
const late = Boolean(due && today > due);
// A person without business income loses the old regime with the due date.
const better = newer.total <= older.total || (late && !business) ? "new" : "old";
const closed = better === "new" && older.total < newer.total;
const saving = Math.abs(newer.total - older.total);

const total = pay + other + (longGains ?? 0);
const form = business
  ? /presumptive|44ada|44ad|section 58/.test(text) || input.presumptive
    ? "ITR-4"
    : "ITR-3"
  : otherGains || (longGains ?? 0) > 125000 || houses > 2 || total > 5000000
    ? "ITR-2"
    : "ITR-1";
const why = {
  "ITR-1":
    "salary, up to two houses, interest, long-term equity gains up to 1.25 lakh, total up to 50 lakh",
  "ITR-2": "capital gains, more than two houses, or income above 50 lakh, and no business",
  "ITR-3": "income from a business or profession with real accounts",
  "ITR-4": "business or profession on the presumptive option, total up to 50 lakh",
}[form];

const best = better === "new" ? newer.total : older.total;
say({
  answer:
    `For ${rules.name}: ${
      closed
        ? `only the new regime is open now, ${inr(best)} with cess; the old one would have been ${inr(older.total)} in a return filed in time`
        : `the ${better} regime costs less, ${inr(best)} with cess against ${inr(best + saving)} (${inr(saving)} saved)`
    }. Form ${form}: ${why}.` +
    (paid === null
      ? ""
      : paid >= best
        ? ` Tax already paid ${inr(paid)}: about ${inr(paid - best)} comes back.`
        : ` Tax already paid ${inr(paid)}: about ${inr(best - paid)} is still to pay.`) +
    (due
      ? late
        ? ` The due date ${longDate(due)} is over; ${today <= rules.filing.belated ? `a late return is possible until ${longDate(rules.filing.belated)}` : `the last day for a late return, ${longDate(rules.filing.belated)}, is over too, so ask a chartered accountant about an updated return`}.`
        : ` Due ${longDate(due)}.`
      : " Its filing dates are not announced in my table yet."),
  year: rules.name,
  yearInTable: rules.exact,
  newRegime: { taxableIncome: newer.taxable, taxWithCess: newer.total },
  oldRegime: {
    taxableIncome: older.taxable,
    taxWithCess: older.total,
    deductionsUsed: (deductions ?? 0) + (hra ?? 0) + loss,
  },
  cheaper: better,
  saving,
  form,
  notCounted: [
    ...((longGains ?? 0) > 0 || otherGains
      ? ["capital gains tax (use the capital gains skill, then add it)"]
      : []),
    ...(deductions === null
      ? [
          "80C, 80D and other deductions: none were given, so the old regime may look worse than it is",
        ]
      : []),
    "age 60 and above in the old regime, relief under section 89",
  ],
  ratesCheckedAt: CHECKED,
  source: rules.source,
});
