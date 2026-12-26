// A loan paid as it is, with a prepayment that shortens it or lowers the EMI, and the same money invested instead.
import {
  amountFor,
  amounts,
  given,
  inr,
  monthsSaid,
  number,
  plain,
  rateFor,
  round,
  say,
  stop,
} from "./words.mjs";

const input = given();
const text = plain(input.prompt);
const taken = new Set();
// "extra 5000 a month" is paid every month, not once.
const everyMonth =
  /(?:extra|more|zyada|ज़्यादा)\s*(?:₹|rs\.?)?\s*(\d+(?:\.\d+)?)\s*(thousand|k|haza+r)?\s*(?:a|per|every|har|each|हर|\/)\s*months?|(?:har|every|each|हर)\s*months?\s*(?:₹|rs\.?)?\s*(\d+(?:\.\d+)?)\s*(thousand|k|haza+r)?\s*(?:extra|more|zyada)/.exec(
    text,
  );
const monthlySaid = everyMonth
  ? Number(everyMonth[1] ?? everyMonth[3]) * (everyMonth[2] || everyMonth[4] ? 1000 : 1)
  : null;
if (monthlySaid !== null) {
  const place = amounts(text).find((one) => one.value === monthlySaid);
  if (place) taken.add(place.at);
}
const lump =
  number(input.lump) ??
  amountFor(
    text,
    /extra|prepay(?:ment|ing)?|pre-?payment|part ?payment|lump ?sum|bonus|spare|ek saath|प्रीपे|एक्स्ट्रा/,
    taken,
  ) ??
  0;
const monthly =
  number(input.extraMonthly) ??
  monthlySaid ??
  amountFor(text, /(?:extra )?(?:per|every|har|each) months?|monthly extra|हर months/, taken) ??
  0;
const emiSaid = number(input.emi) ?? amountFor(text, /\bemi\b|kist|किस्त|ईएमआई/, taken);
const left =
  number(input.outstanding) ??
  amountFor(text, /outstanding|balance|loan|baki|bacha|karz|लोन|बाकी/, taken) ??
  amounts(text)
    .filter((one) => !taken.has(one.at))
    .sort((a, b) => b.value - a.value)[0]?.value ??
  null;
const invest =
  number(input.investReturn) ?? rateFor(text, /returns?|invest[a-z]*|sip|fd|mutual funds?/);
const rates = [...text.matchAll(/(\d+(?:\.\d+)?)\s*%/g)]
  .map((hit) => Number(hit[1]))
  .filter((value) => value !== invest);
const rate =
  number(input.rate) ?? rateFor(text, /interest|byaj|rate|loan|ब्याज/) ?? rates[0] ?? null;
let months =
  number(input.monthsLeft) ??
  (number(input.yearsLeft) !== null ? Math.round(number(input.yearsLeft) * 12) : monthsSaid(text));
if (left === null) stop("I need the loan amount that is still outstanding.");
if (rate === null) stop("I need the yearly interest rate of the loan in percent.");
if (rate < 0 || rate > 60) stop("The interest rate must be between 0 and 60 percent a year.");
const r = rate / 1200;
if (!months && emiSaid) {
  if (emiSaid <= left * r)
    stop(
      `An EMI of ${inr(emiSaid)} does not even cover the interest of ${inr(left * r)} a month. Please check the numbers.`,
    );
  months = Math.ceil(r ? -Math.log(1 - (left * r) / emiSaid) / Math.log(1 + r) : left / emiSaid);
}
if (!months) stop("I need how long the loan still runs (years or months), or the EMI.");
if (lump >= left)
  stop(
    `The extra money (${inr(lump)}) covers the whole loan (${inr(left)}). Closing it saves all interest that is left; ask the bank for the foreclosure figure of that day.`,
  );

const emiFor = (sum, count) => (r ? (sum * r) / (1 - (1 + r) ** -count) : sum / count);
const emi =
  emiSaid && !number(input.monthsLeft) && !monthsSaid(text) && !number(input.yearsLeft)
    ? emiSaid
    : emiFor(left, months);
/** Pays a loan off month by month; `{ months, interest }`. */
function run(balance, pay) {
  let interest = 0;
  let count = 0;
  while (balance > 0.5 && count < 1200) {
    const due = balance * r;
    interest += due;
    balance = balance + due - Math.min(pay, balance + due);
    count += 1;
  }
  return { months: count, interest: round(interest) };
}
const span = (count) =>
  [
    Math.floor(count / 12) ? `${Math.floor(count / 12)} years` : "",
    count % 12 ? `${count % 12} months` : "",
  ]
    .filter(Boolean)
    .join(" ") || "0 months";
const asIs = run(left, emi);
if (!lump && !monthly) {
  say({
    answer: `The loan costs ${inr(emi)} a month and still ${inr(asIs.interest)} of interest over ${span(asIs.months)}. Tell me how much extra you can pay (once, or every month) and I compare.`,
    emi: round(emi),
    interestLeft: asIs.interest,
    monthsLeft: asIs.months,
  });
} else {
  const shorter = run(left - lump, emi + monthly);
  const lowerEmi = emiFor(left - lump, asIs.months);
  const lighter = run(left - lump, lowerEmi + monthly);
  const fee = number(input.feePercent) ? (lump * number(input.feePercent)) / 100 : 0;
  const saved = asIs.interest - shorter.interest - fee;
  const out = {
    answer: `Pay ${[lump ? inr(lump) : "", monthly ? `${inr(monthly)} more every month` : ""].filter(Boolean).join(" and ")} and keep the EMI: the loan ends ${span(asIs.months - shorter.months)} earlier and saves ${inr(saved)} of interest.`,
    asItIs: { emi: round(emi), months: asIs.months, interest: asIs.interest },
    keepEmi: {
      emi: round(emi + monthly),
      months: shorter.months,
      interest: shorter.interest,
      saved: round(saved),
    },
    ...(lump
      ? {
          lowerEmi: {
            emi: round(lowerEmi),
            months: lighter.months,
            interest: lighter.interest,
            saved: round(asIs.interest - lighter.interest - fee),
            lessPerMonth: round(emi - lowerEmi),
          },
        }
      : {}),
    ...(fee ? { fee: round(fee) } : {}),
  };
  if (invest !== null) {
    // Same cash both ways: the money goes to the loan, and the EMIs that fall away are invested until the old end date;
    // or it is invested now and the loan runs on.
    const m = (1 + invest / 100) ** (1 / 12) - 1;
    const grow = (sum, count) => sum * (1 + m) ** count;
    const series = (pay, count) => (m ? (pay * ((1 + m) ** count - 1)) / m : pay * count);
    const viaLoan = series(emi + monthly, asIs.months - shorter.months);
    const viaInvest = grow(lump, asIs.months) + series(monthly, asIs.months);
    out.invest = {
      returnPercent: invest,
      atOldEndIfPrepaid: round(viaLoan),
      atOldEndIfInvested: round(viaInvest),
    };
    out.answer +=
      viaInvest > viaLoan
        ? ` Invested at ${invest}% a year instead, the same money would be ${inr(viaInvest - viaLoan)} more at the old end date, before tax and only if that return really comes.`
        : ` Investing at ${invest}% a year would leave ${inr(viaLoan - viaInvest)} less than prepaying.`;
  }
  say(out);
}
