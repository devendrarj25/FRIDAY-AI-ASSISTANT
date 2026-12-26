// The way of one complaint: letter, helpline, commission, with dates, the fee and the last day.
import {
  addDays,
  addMonths,
  amountFor,
  amounts,
  dates,
  given,
  inr,
  longDate,
  number,
  plain,
  say,
} from "./words.mjs";
import law from "../references/consumer-law.json" with { type: "json" };

const input = given();
const text = plain(input.prompt);
const today = input.today || new Date().toISOString().slice(0, 10);
const paid =
  (number(input.paid) > 0 ? number(input.paid) : null) ??
  amountFor(text, /paid|price|worth|cost|refund|liya|kharida|ka tha|paise|रिफंड|ख़रीदा|खरीदा/) ??
  amounts(text)[0]?.value ??
  null;
const day = input.day || dates(input.prompt)[0] || null;
const named =
  /(?:from|against|by)\s+([A-Z][\w&.]*(?:\s+[A-Z][\w&.]*)?)/.exec(String(input.prompt ?? "")) ||
  /([A-Z][\w&.]*(?:\s+[A-Z][\w&.]*)?)\s+(?:se|ne|ke khilaf|par)\b/.exec(String(input.prompt ?? ""));
const company = String(input.company || named?.[1] || "[company]");
const issue = String(
  input.issue ||
    (/defect|kharab|broken|toota|damaged|ख़राब|खराब/.test(text)
      ? "defective goods"
      : /not delivered|nahi (?:aaya|mila)|undelivered|नहीं आया/.test(text)
        ? "goods not delivered"
        : /refund|रिफंड/.test(text)
          ? "refund not paid"
          : /overcharg|zyada|mrp/.test(text)
            ? "price above what was agreed"
            : "[what went wrong]"),
);

const court =
  paid === null ? null : law.commissions.find((row) => row.upTo === null || paid <= row.upTo);
const fee = paid === null ? null : law.fees.find(([upTo]) => upTo === null || paid <= upTo)[1];
const last = day ? addMonths(day, law.limitYears * 12) : null;
const answerBy = addDays(today, 15);
const helplineOn = addDays(answerBy, 1);
const fileFrom = addDays(helplineOn, 30);
const late = last && today > last;
say({
  answer:
    (late
      ? `The two years since ${longDate(day)} ended on ${longDate(last)}: the commission takes the case only with a good reason for the delay. `
      : "") +
    `Write to ${company} today and give 15 days, until ${longDate(answerBy)}. No good answer: helpline ${law.helpline.phone}. Still nothing: ${court ? `the ${court.name}, fee ${fee ? inr(fee) : "nil"}` : "the consumer commission on e-Jagriti"}${last && !late ? `, at the latest on ${longDate(last)}` : ""}.`,
  steps: [
    {
      on: today,
      what: "Send the letter by e-mail and to the grievance officer; keep the proof of sending.",
    },
    {
      on: helplineOn,
      what: `National Consumer Helpline ${law.helpline.phone} or ${law.helpline.portal}: docket number, company answers there.`,
    },
    {
      on: fileFrom,
      what: `Complaint on ${law.court}: facts, bill, letter, helpline docket. No lawyer is needed.`,
    },
  ],
  ...(court
    ? { commission: court.name, fee, basis: law.basis }
    : { needs: "the amount you paid, to name the commission and the fee" }),
  ...(last
    ? { lastDay: last }
    : { needsDate: "the day of the purchase or of the refusal, to work out the last day" }),
  letter: [
    `To: The Grievance Officer, ${company}`,
    `Subject: ${issue[0].toUpperCase()}${issue.slice(1)}: order [number]${paid === null ? "" : `, ${inr(paid)}`}`,
    "",
    `On ${day ? longDate(day) : "[date]"} I bought [product or service] for ${paid === null ? "[amount]" : inr(paid)} (order and bill attached).`,
    `Problem: ${issue}. [Two lines: what happened, on which day.]`,
    "I told you on [dates] through [chat, call, e-mail]; reference [number].",
    `Please [refund ${paid === null ? "the amount" : inr(paid)} / replace / repair] and confirm it by ${longDate(answerBy)}.`,
    `If not, I shall go to the National Consumer Helpline and then to the ${court ? court.name : "Consumer Commission"} under the Consumer Protection Act 2019, and ask for compensation and costs as well.`,
    "",
    "[Name, address, telephone, date]",
  ].join("\n"),
  lawCheckedAt: law.checkedAt,
});
