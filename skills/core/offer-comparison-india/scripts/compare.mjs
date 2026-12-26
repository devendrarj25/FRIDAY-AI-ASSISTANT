// Two job offers as money that is left after a year. Offers: [{name, ctc, variable, variableChance, joining, rent, commute, basicPercent}]
import { amountFor, amounts, given, inr, number, plain, say, stop } from "./words.mjs";
import { rulesFor, yearOf } from "./tax-table.mjs";
import { inHand, PAY_CHECKED } from "./pay.mjs";

const input = given();
const today = input.today || new Date().toISOString().slice(0, 10);
const offers = Array.isArray(input.offers) ? input.offers : fromWords(plain(input.prompt));
if (offers.length < 2 || offers.some((one) => !(number(one.ctc) >= 60000)))
  stop(
    "I need both offers with their yearly CTC (for example: A 18 lakh with 2 lakh variable, B 16 lakh fixed).",
  );
const rules = rulesFor(yearOf(today));

const rows = offers.slice(0, 4).map((one, index) => {
  const ctc = number(one.ctc);
  const variable = Math.min(number(one.variable) ?? 0, ctc);
  const chance = number(one.variableChance) ?? 70;
  const worth = (percent) => {
    const bonus = (variable * percent) / 100;
    const pay = inHand({
      fixed: ctc - variable,
      basicPercent: number(one.basicPercent),
      bonus,
      day: today,
      rules,
    });
    const living =
      ((number(one.rent) ?? 0) + (number(one.commute) ?? 0) + (number(one.otherMonthly) ?? 0)) * 12;
    return { pay, left: pay.inHandYear + pay.ownPf + pay.employerPf - living, living };
  };
  const now = worth(chance);
  return {
    name: String(one.name || `Offer ${index + 1}`),
    ctc,
    monthInHand: now.pay.inHandMonth,
    yearInHand: now.pay.inHandYear,
    pfSaved: now.pay.ownPf + now.pay.employerPf,
    livingCost: now.living,
    left: now.left,
    leftIfNoVariable: worth(0).left,
    leftIfFullVariable: worth(100).left,
    ...(number(one.joining) ? { joiningBonusOnce: number(one.joining) } : {}),
    variableCounted: `${chance}%`,
  };
});
const [best, next] = [...rows].sort((a, b) => b.left - a.left);
const [safe] = [...rows].sort((a, b) => b.leftIfNoVariable - a.leftIfNoVariable);
const gap = best.left - next.left;
say({
  answer:
    `${best.name} leaves ${inr(gap)} more in a year than ${next.name} (${inr(best.left)} against ${inr(next.left)}, after tax and the living costs given).` +
    (safe.name === best.name
      ? " That stays true even if no variable pay comes."
      : ` If no variable pay comes, ${safe.name} is ahead: the choice hangs on the variable pay.`),
  offers: rows,
  better: best.name,
  gap,
  surer: safe.name,
  assumed: [
    "new regime, basic 50% unless given, PF on the legal ceiling",
    ...(rows.some((row) => row.livingCost === 0)
      ? ["rent and travel are 0 where they were not given"]
      : []),
  ],
  taxYear: rules.name,
  rulesCheckedAt: PAY_CHECKED,
});

/** "TCS 12 lakh pune vs Infosys 14 lakh with 2 lakh variable, rent 18000": the parts around vs, or, aur, ya. */
function fromWords(text) {
  return text
    .split(
      /\bvs\.?\b|\bversus\b|\bya\b|\bor\b|\bdoosr[ai]\b|\band\b(?=[^,]*(?:lakh|lpa|cr))|;|\n|\baur\b(?=[^,]*(?:lakh|lpa|cr))/,
    )
    .map((part) => {
      const taken = new Set();
      const rent = amountFor(part, /\brent|kiraya|किराया/, taken);
      const variable = amountFor(part, /variable|bonus/, taken);
      const ctc = amounts(part)
        .filter((one) => !taken.has(one.at))
        .sort((x, y) => y.value - x.value)[0];
      if (!ctc || ctc.value < 60000) return null;
      const name = part
        .slice(0, ctc.at)
        .replace(
          /\b(?:compare|offers?|job|me(?:in)?|from|at|the|kaunsa|kaun|sa|lu|between|two|do|is|ka|ki|ctc|package|se|company|which|better|hai|:)\b|[:₹,?]/g,
          " ",
        )
        .replace(/\s+/g, " ")
        .trim();
      return {
        name: name ? name.toUpperCase().slice(0, 40) : "",
        ctc: ctc.value,
        ...(variable ? { variable } : {}),
        ...(rent ? { rent } : {}),
      };
    })
    .filter(Boolean);
}
