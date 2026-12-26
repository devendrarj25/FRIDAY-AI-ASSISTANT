// Two jobs: finds the clauses of a policy with a quote and a page, or works out what a hospital bill leaves to pay.
import { amountFor, given, inr, number, plain, rateFor, say, stop } from "./words.mjs";
import { check, sentences } from "./clauses.mjs";
import rules from "../references/health-rules.json" with { type: "json" };

const input = given();
/** Two clauses of a policy or more, pasted without the rest of it. */
function clausesIn(text) {
  return (
    String(text ?? "")
      .split(/[.;\n]+/)
      .filter((part) =>
        /waiting period|pre-?existing|room rent|co-?pay|sub-?limit|deductible|exclusion|sum insured|cashless|restoration/i.test(
          part,
        ),
      ).length >= 2
  );
}
const paper = String(
  input.policy ??
    (String(input.prompt ?? "").length > 600 || clausesIn(input.prompt) ? input.prompt : ""),
);
if (paper) readPolicy();
else workOutClaim();

function readPolicy() {
  const list = sentences(paper);
  const points = [
    {
      name: "First 30 days",
      find: /(?:30|thirty)[ -]days?.{0,60}(?:wait|cover|illness)|initial waiting/i,
      need: true,
      say: "No cover for illness in the first weeks; accidents are covered from day one.",
      missing: "Ask for the initial waiting period.",
    },
    {
      name: "Pre-existing disease",
      find: /pre-?existing/i,
      red: /48 months|four years|4 years/i,
      need: true,
      say: "Count the months from the first policy without a break.",
      redSay: "More than 36 months: since April 2024 a policy may ask at most 36.",
      missing: "Ask how long pre-existing diseases wait.",
    },
    {
      name: "Listed diseases",
      find: /(?:specified|specific|listed|named) (?:disease|illness|ailment|procedure)|cataract|hernia|joint replacement/i,
      need: true,
      say: "Read the list: these wait even when they are new.",
      missing: "Ask for the list of illnesses with a waiting period of their own.",
    },
    {
      name: "Room rent limit",
      find: /room rent|room category|icu charges?|single (?:private )?room/i,
      red: /\d+(?:\.\d+)?\s*%|per day|shall not exceed|proportion/i,
      need: true,
      say: "Check which room is allowed.",
      redSay: "A cap: a dearer room can cut the whole bill in proportion, not only the room.",
      missing: "Ask in writing that there is no room limit.",
    },
    {
      name: "Co-payment",
      find: /co-?pay(?:ment)?/i,
      red: /\d+\s*%/,
      say: "See whom it is for (age, city, hospital).",
      redSay: "You pay this share of every claim.",
      missing: "No co-payment is named here.",
    },
    {
      name: "Deductible",
      find: /deductible/i,
      say: "You pay this amount first.",
      missing: "No deductible is named here.",
    },
    {
      name: "Sub-limits",
      find: /sub-?limit|maximum (?:amount )?payable (?:for|towards)/i,
      red: /\d/,
      say: "Each named treatment has its own ceiling.",
      redSay: "A ceiling below the sum insured for these treatments.",
      missing: "No sub-limit is named here.",
    },
    {
      name: "Exclusions",
      find: /exclu(?:ded|sion|des)|not (?:be )?(?:covered|payable)/i,
      need: true,
      say: "Never paid, whatever the sum insured.",
      missing: "The list of exclusions is not in this text.",
    },
    {
      name: "Consumables",
      find: /consumable|non-?medical (?:item|expense)|gloves|ppe/i,
      say: "Often 5 to 10% of a bill.",
      missing: "Ask whether consumables are paid.",
    },
    {
      name: "Restoration",
      find: /restor(?:e|ation)|refill|reinstate/i,
      say: "See whether it works for the same illness again.",
      missing: "No refill of the sum insured is named.",
    },
    {
      name: "Claim path",
      find: /intimat|notif(?:y|ication)|within \d+ (?:hours|days)|pre-?authori[sz]ation|cashless/i,
      need: true,
      say: "Write the hours on a card in the wallet.",
      missing: "Ask by when a hospital stay must be reported.",
    },
    {
      name: "Renewal and break",
      find: /grace period|renew/i,
      need: true,
      say: "A break starts the waiting periods again.",
      missing: "Ask for the grace period.",
    },
  ];
  const table = check(list, points);
  const red = table.filter((row) => row.state === "red");
  const gone = table.filter((row) => row.state === "missing");
  say({
    answer: `Read ${list.length} sentences: ${red.length} points cost money (${red.map((row) => row.point).join(", ") || "none"}), ${gone.length} are not in this text (${gone.map((row) => row.point).join(", ") || "none"}). Every line below quotes the policy.`,
    clauses: table,
    today: rules.rules.map(({ topic, atMost, from }) => ({ topic, atMost, from })),
    rulesCheckedAt: rules.checkedAt,
  });
}

function workOutClaim() {
  const text = plain(input.prompt);
  const taken = new Set();
  const sum =
    number(input.sumInsured) ??
    amountFor(text, /sum insured|policy|cover(?:age)?|insurance|बीमा|पॉलिसी/, taken);
  const roomPct =
    number(input.roomLimitPercent) ?? rateFor(text, /room (?:rent )?(?:limit|cap)|room/);
  const copay = number(input.copayPercent) ?? rateFor(text, /co-?pay(?:ment)?/) ?? 0;
  const roomLimit =
    number(input.roomLimit) ??
    (roomPct !== null && sum
      ? (sum * roomPct) / 100
      : amountFor(text, /room (?:rent )?(?:limit|cap)/, taken));
  const room =
    number(input.roomPerDay) ??
    amountFor(text, /(?:actual |took |liya )?room(?: rent| per days| ka rent)?/, taken);
  const bill = number(input.bill) ?? amountFor(text, /\bbill|hospital|kharch[ae]?|बिल/, taken);
  const deductible = number(input.deductible) ?? amountFor(text, /deductible/, taken) ?? 0;
  const never = number(input.notCovered) ?? amountFor(text, /consumables?|not covered/, taken) ?? 0;
  if (!bill || !sum)
    stop(
      "I need the policy text (paste it or drop the file), or for a hospital bill: the bill and the sum insured.",
    );
  let payable = bill - never;
  const steps = [
    `Bill ${inr(bill)}${never ? ` minus ${inr(never)} that is never covered` : ""} = ${inr(payable)}`,
  ];
  if (roomLimit && room && room > roomLimit) {
    const share = roomLimit / room;
    steps.push(
      `Room ${inr(room)} a day against a limit of ${inr(roomLimit)}: only ${(share * 100).toFixed(1)}% counts (in the worst case for the whole bill) = ${inr(payable * share)}`,
    );
    payable *= share;
  }
  if (deductible) {
    payable = Math.max(0, payable - deductible);
    steps.push(`Deductible ${inr(deductible)} = ${inr(payable)}`);
  }
  if (copay) {
    payable *= 1 - copay / 100;
    steps.push(`Your co-payment of ${copay}% = ${inr(payable)}`);
  }
  if (payable > sum) {
    payable = sum;
    steps.push(`At most the sum insured = ${inr(sum)}`);
  }
  say({
    answer: `The insurer pays about ${inr(payable)}, you pay about ${inr(bill - payable)} of the bill of ${inr(bill)}.`,
    insurerPays: Math.round(payable),
    youPay: Math.round(bill - payable),
    steps,
    note: "Medicine and implants are often left out of the cut for the room: check the clause on 'associated medical expenses'.",
  });
}
