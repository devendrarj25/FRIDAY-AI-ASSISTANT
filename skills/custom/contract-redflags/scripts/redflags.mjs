// Reads a service or freelance contract against fourteen points and quotes it, or counts a late payment.
import {
  addDays,
  amountFor,
  amounts,
  dates,
  daysBetween,
  given,
  inr,
  longDate,
  number,
  plain,
  rateFor,
  round,
  say,
  stop,
} from "./words.mjs";
import { check, sentences } from "./clauses.mjs";

const input = given();
const long =
  String(input.prompt ?? "").length > 400 ||
  // A few clauses are read too, not only a whole contract.
  (String(input.prompt ?? "")
    .split(/[.;\n]+/)
    .filter((part) => part.trim().split(/\s+/).length > 3).length >= 3 &&
    /client|contractor|freelancer|agreement|intellectual|terminat|indemnif|party/i.test(
      String(input.prompt),
    ))
    ? input.prompt
    : "";
const paper = String(input.contract ?? long);
if (paper) review();
else latePayment();

function review() {
  const list = sentences(paper);
  const table = check(list, [
    {
      name: "Scope of work",
      find: /scope|deliverables?|services? (?:(?:to be )?(?:provided|described)|include)|statement of work/i,
      red: /including but not limited|as (?:may be )?(?:required|directed|requested)|from time to time/i,
      need: true,
      say: "Is there a list with numbers?",
      redSay: "The work has no end. Ask for a list, and a rate for what is not on it.",
      missing: "Add an annexure with the deliverables and rounds of changes.",
    },
    {
      name: "Payment day",
      find: /(?:pay(?:ment|able)?|invoice).{0,120}(?:days?|within|upon|on receipt|milestone)/i,
      red: /\b(?:6\d|7\d|8\d|9\d|1[0-9]\d)\s*(?:\([^)]*\)\s*)?days|back-?to-?back|paid when paid|upon receipt (?:of payment )?from (?:the )?(?:end )?client/i,
      need: true,
      say: "How many days, and from when?",
      redSay:
        "Paid very late, or only when somebody else pays. Ask for 15 to 30 days from the invoice.",
      missing: "No payment day: add 'within 15 days of the invoice'.",
    },
    {
      name: "Advance",
      find: /advance|upfront|retainer|mobili[sz]ation/i,
      say: "Is it adjusted and not refundable for work done?",
      missing: "No advance. Ask for 30 to 50% before starting.",
    },
    {
      name: "Late payment",
      find: /(?:late|delayed|overdue).{0,60}(?:interest|fee|payment)|interest (?:at|of|@)/i,
      say: "Percent and from which day.",
      missing: "Add: 'interest of 1.5% a month on late amounts; work may stop after 15 days'.",
    },
    {
      name: "Acceptance",
      find: /accept(?:ance|ed)|approv(?:al|ed)|satisf/i,
      red: /sole (?:discretion|satisfaction)|satisfaction of the (?:client|company)/i,
      need: true,
      say: "By when is silence a yes?",
      redSay:
        "They alone decide when it is good. Ask for written tests and 'accepted if no answer in 7 days'.",
      missing: "Add: 'accepted if no written objection in 7 days'.",
    },
    {
      name: "Rights in the work",
      find: /intellectual property|copyright|work (?:made )?for hire|ownership of/i,
      red: /(?:upon|on) creation|irrevocabl|all (?:pre-?existing|background)|moral rights|regardless of payment/i,
      need: true,
      say: "The right should pass on full payment.",
      redSay:
        "Rights go over before the money comes, or your older work goes too. Ask for 'on full payment' and keep your own tools.",
      missing: "Who owns the work is not written.",
    },
    {
      name: "Not working for others",
      find: /non-?compet|not (?:directly or indirectly )?(?:engage|work|compete)|exclusiv/i,
      red: /(?:after|following|post).{0,40}(?:terminat|expir|end)|\d+\s*(?:months?|years?)/i,
      say: "Fine while the work runs.",
      redSay: "A ban after the end is void in India (section 27), but strike it out anyway.",
      missing: "No ban on other clients.",
    },
    {
      name: "Secrecy",
      find: /confidential|non-?disclosure/i,
      red: /perpetu|indefinit|in perpetuity/i,
      say: "What is secret, and until when?",
      redSay: "It never ends. Ask for two or three years, except real trade secrets.",
      missing: "No secrecy clause.",
    },
    {
      name: "Making good a loss",
      find: /indemnif|hold harmless/i,
      red: /any and all|all (?:losses|claims)|whatsoever/i,
      say: "Both sides, and only for own fault.",
      redSay: "You carry every loss of theirs. Limit it to your proven breach.",
      missing: "No indemnity.",
    },
    {
      name: "Ceiling on liability",
      find: /limitation of liability|aggregate liability|liab(?:le|ility).{0,60}(?:exceed|limited)|unlimited liability/i,
      red: /unlimited/i,
      need: true,
      say: "Up to the fees of the contract is fair.",
      redSay: "Without a ceiling one mistake can cost everything.",
      missing: "Add: 'total liability is limited to the fees paid in the last six months'.",
    },
    {
      name: "Ending it",
      find: /terminat/i,
      red: /(?:client|company).{0,80}(?:at any time|without (?:any )?(?:cause|reason|notice)|sole discretion)|immediate(?:ly)?/i,
      need: true,
      say: "Same notice for both, and pay for work done?",
      redSay: "They can stop at once. Ask for 15 to 30 days and payment of all work done.",
      missing: "How it ends is not written.",
    },
    {
      name: "Penalties",
      find: /penalt|liquidated damages|deduct/i,
      red: /\d+(?:\.\d+)?\s*%|per day|per week/i,
      say: "With a ceiling?",
      redSay: "Ask for a ceiling of 5 to 10% and none when the delay is theirs.",
      missing: "No penalty.",
    },
    {
      name: "Changes and renewal",
      find: /amend|modif(?:y|ication)|auto(?:matic(?:ally)?)?[- ]?renew/i,
      red: /auto(?:matic(?:ally)?)?[- ]?renew|sole discretion|without (?:prior )?notice/i,
      say: "Only in writing by both.",
      redSay: "It renews or changes by itself. Ask for a yes in writing.",
      missing: "Add: 'changes only in writing by both'.",
    },
    {
      name: "Law and place",
      find: /governing law|jurisdiction|arbitrat|courts? (?:of|at|in)/i,
      red: /(?:courts?|laws?|seat).{0,40}(?:singapore|london|new york|delaware|california|dubai|england)/i,
      need: true,
      say: "Your city or a neutral one?",
      redSay: "A fight abroad costs more than the contract. Ask for India, or online arbitration.",
      missing: "No law and place are named.",
    },
  ]);
  const red = table.filter((row) => row.state === "red");
  const gone = table.filter((row) => row.state === "missing");
  say({
    answer: `${red.length} red ${red.length === 1 ? "flag" : "flags"} (${red.map((row) => row.point).join(", ") || "none"}) and ${gone.length} missing ${gone.length === 1 ? "point" : "points"} (${gone.map((row) => row.point).join(", ") || "none"}) in ${list.length} sentences.`,
    points: table,
    note: "Read for the side that does the work. A reading aid, not legal advice.",
  });
}

function latePayment() {
  const text = plain(input.prompt);
  const amount =
    number(input.amount) ??
    amountFor(text, /invoice|bill|amount|payment|baki|due/) ??
    amounts(text)[0]?.value ??
    null;
  const accepted = input.accepted || dates(input.prompt)[0];
  if (!amount || !accepted)
    stop(
      "I need the contract's text (paste it or drop the file), or for a late payment: the amount and the day the work was accepted.",
    );
  const today =
    input.paidOn || dates(input.prompt)[1] || input.today || new Date().toISOString().slice(0, 10);
  const agreed = Math.min(
    45,
    number(input.agreedDays) ?? number(/(\d+)\s*days/.exec(text)?.[1]) ?? 15,
  );
  const due = addDays(accepted, agreed);
  const late = daysBetween(due, today);
  const bank = number(input.bankRate) ?? rateFor(text, /bank rate/);
  const out = {
    answer:
      late <= 0
        ? `The payment is due on ${longDate(due)}; it is not late yet.`
        : `The payment was due on ${longDate(due)} and is ${late} days late.`,
    amount,
    due,
    daysLate: Math.max(0, late),
    rule: "At most 45 days for a micro or small enterprise with an Udyam registration, 15 days without an agreement (MSMED Act, section 15).",
  };
  if (late > 0 && bank) {
    // Compounded with monthly rests at three times the bank rate.
    const month = (bank * 3) / 1200;
    const interest = amount * ((1 + month) ** (late / (365 / 12)) - 1);
    out.interest = round(interest);
    out.answer += ` Interest at three times the bank rate of ${bank}%: ${inr(interest)}.`;
  } else if (late > 0)
    out.needs =
      "today's RBI bank rate in percent, to work out the interest (three times that rate, monthly rests)";
  say(out);
}
