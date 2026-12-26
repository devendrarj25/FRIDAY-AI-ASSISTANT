// What to do now, until when the bank must be told, and a letter to the bank, from what is known of the fraud.
import {
  addDays,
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
import law from "../references/liability.json" with { type: "json" };

const input = given();
const text = plain(input.prompt);
const today = input.today || new Date().toISOString().slice(0, 10);
const list = amounts(text);
const amount =
  number(input.amount) ??
  amountFor(text, /kat|cut|debited|lost|gone|fraud|gaye|taken|कट|गए/) ??
  list[0]?.value ??
  null;
const day =
  input.day ||
  dates(input.prompt)[0] ||
  (/yesterday|\bkal\b|कल/.test(text)
    ? addDays(today, -1)
    : /today|abhi|\baaj\b|just now|आज|अभी/.test(text)
      ? today
      : null);
const shared =
  input.sharedSecret ??
  /(?:gave|shared|told|bata|diya|de di|entered|बता)[^.]{0,30}(?:otp|pin|password|cvv)|(?:otp|pin|password|cvv)[^.]{0,30}(?:gave|shared|told|bata|diya|de di|entered|बता)/.test(
    text,
  );
const way =
  input.way ||
  (/upi|gpay|phonepe|paytm|bhim|यूपीआई/.test(text)
    ? "UPI"
    : /credit card|debit card|card|कार्ड/.test(text)
      ? "card"
      : /net ?banking|imps|neft|rtgs/.test(text)
        ? "bank transfer"
        : "electronic payment");

const when = day ?? today;
const rule =
  law.rules.find((row) => row.from <= when && (!row.to || when <= row.to)) || law.rules.at(-1);
/** The last day of so many days after one; Sundays and the second and fourth Saturday are no working days. */
function lastDay(from, count, working) {
  if (!working) return addDays(from, count);
  let at = from;
  for (let left = count; left > 0;) {
    at = addDays(at, 1);
    const date = new Date(`${at}T00:00:00Z`);
    const week = Math.ceil(date.getUTCDate() / 7);
    const closed = date.getUTCDay() === 0 || (date.getUTCDay() === 6 && (week === 2 || week === 4));
    if (!closed) left -= 1;
  }
  return at;
}
const until = lastDay(when, rule.zeroWithin, rule.days === "working days");
const lateEnd = rule.limitedWithin ? lastDay(when, rule.limitedWithin, true) : null;
const steps = [
  `Now: call ${law.helpline}. Say the amount, the time, the payment reference (UTR) and where it went. They can still hold the money on its way.`,
  `Now: call the bank's own number (from the card or passbook, never from a search result) and block ${way === "card" ? "the card" : way === "UPI" ? "UPI and the account's debits" : "net banking and debits"}. Write down the complaint number and the time.`,
  "In the next minutes: cut the device off the internet if a screen-sharing or unknown app was installed; do not delete anything yet.",
  `Today: file the complaint at ${law.portal} with the acknowledgement of ${law.helpline}, and send the bank the letter below in writing.`,
  "Keep: SMS, bank statement line, UTR, chat, number, link, screenshots with the time. Copies, not only the phone.",
  "Then: new passwords and UPI PIN from another device, and check e-mail forwarding rules and linked devices.",
  "Never: no fee, no 'refund officer', no remote app. Nobody needs an OTP to give money back.",
];
const fill = (value, blank) => value ?? `[${blank}]`;
say({
  answer:
    `${amount ? `${inr(amount)} gone${day ? ` on ${longDate(day)}` : ""}: ` : ""}${amount ? "call" : "Call"} ${law.helpline} and the bank now, in this order. ` +
    (today > until
      ? `The ${rule.zeroWithin} ${rule.days} for full cover ended on ${longDate(until)}; ${lateEnd && today <= lateEnd ? `until ${longDate(lateEnd)} your share is capped` : "report anyway, today"}.`
      : `Tell the bank in writing by ${longDate(until)} (${rule.zeroWithin} ${rule.days}).`),
  steps,
  deadline: until,
  ...(lateEnd ? { cappedUntil: lateEnd } : {}),
  ...(day ? {} : { assumed: "the payment was today: tell me the day if not" }),
  yourPosition: shared ? rule.own : rule.zero,
  ifLater: rule.late,
  bankMust: `credit the amount for the time being within ${rule.creditWithin}, decide within ${rule.decideWithin} days; after that the RBI ombudsman (${law.bankOmbudsman}), free of charge`,
  rule: { name: rule.name, source: rule.source, checkedAt: law.checkedAt },
  letter: [
    "To: The Branch Manager / Nodal Officer, [bank and branch]",
    `Subject: Unauthorised ${way} transaction of ${amount ? inr(amount) : "[amount]"}: report, block and reversal`,
    "",
    `On ${day ? longDate(day) : "[date]"} at [time] an amount of ${amount ? inr(amount) : "[amount]"} left my account ending [last 4 digits] by ${way}. Reference (UTR): ${fill(input.reference, "UTR")}. Paid to: [name or UPI id shown].`,
    shared
      ? "I was deceived into sharing a code or PIN; I report this as soon as I understood it."
      : "I did not make or allow this payment. [Only if it is true: I shared no OTP, PIN or password.]",
    `I called ${law.helpline} at [time], acknowledgement [number], and your helpline at [time], complaint [number].`,
    `Please block further debits, mark the receiving account, credit the amount under the ${rule.name}, and confirm this report in writing.`,
    "",
    "[Name, mobile number, signature, date]",
  ].join("\n"),
});
