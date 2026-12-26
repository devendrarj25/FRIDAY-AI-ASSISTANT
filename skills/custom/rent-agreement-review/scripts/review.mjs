// Checks a rent agreement against a list and quotes it, or works out the money at the start and over the term.
import {
  amountFor,
  amounts,
  given,
  inr,
  monthsSaid,
  number,
  plain,
  rateFor,
  say,
  stop,
} from "./words.mjs";
import { check, sentences } from "./clauses.mjs";

const input = given();
const long =
  String(input.prompt ?? "").length > 400 ||
  // A few clauses are read too, not only a whole agreement.
  (String(input.prompt ?? "")
    .split(/[.;\n]+/)
    .filter((part) => part.trim().split(/\s+/).length > 3).length >= 3 &&
    /landlord|tenant|lessor|licens(?:or|ee)/i.test(String(input.prompt)))
    ? input.prompt
    : "";
const paper = String(input.agreement ?? long);
if (paper) review();
else money();

function review() {
  const list = sentences(paper);
  const table = check(list, [
    {
      name: "Who and where",
      find: /(?:landlord|owner|lessor|licensor).{0,200}(?:tenant|lessee|licensee)|situated at|premises (?:at|bearing)/i,
      need: true,
      say: "Names, address and flat number must fit the ID and the ownership paper.",
      missing: "Parties and the exact flat must be named.",
    },
    {
      name: "Rent and day",
      find: /(?:monthly )?rent (?:of|shall be|is)|rs\.?\s*[\d,]+.{0,30}(?:per month|p\.?m|monthly)/i,
      need: true,
      say: "Rent, day of payment, what is inside (maintenance?).",
      missing: "The rent and its day are not written.",
    },
    {
      name: "Deposit",
      find: /security deposit|\bdeposit\b/i,
      red: /non-?refundable|forfeit/i,
      need: true,
      say: "How much, and back within how many days?",
      redSay:
        "Part or all of the deposit can be lost. Ask to limit it to unpaid rent and proven damage.",
      missing: "The deposit and its return are not written: the most common fight.",
    },
    {
      name: "Return of the deposit",
      find: /(?:refund|return)(?:ed)?.{0,80}deposit|deposit.{0,120}(?:refund|return)(?:ed)?/i,
      need: true,
      say: "A number of days should stand here.",
      missing:
        "Add: 'refunded on the day the keys are handed over, less listed deductions with bills'.",
    },
    {
      name: "Lock-in",
      find: /lock-?in|minimum (?:period|stay)/i,
      red: /(?:entire|whole|remaining|balance).{0,40}(?:rent|period)|forfeit/i,
      say: "Until when can nobody leave? It should bind both sides.",
      redSay: "Leaving early costs the rent of the time that is left. Ask for one month instead.",
      missing: "No lock-in is written: good for a tenant, ask if the owner means one.",
    },
    {
      name: "Notice",
      find: /notice/i,
      red: /(?:without|no) (?:any )?(?:prior )?notice|(?:landlord|owner|licensor).{0,60}immediate(?:ly)?/i,
      need: true,
      say: "Same length for both sides?",
      redSay: "The owner can end it without notice. Ask for the same notice on both sides.",
      missing: "Add one or two months' notice for both sides.",
    },
    {
      name: "Rent rise",
      find: /(?:increase|escalat|enhance|hike)/i,
      red: /(?:sole|any time|discretion)|\b(?:1[1-9]|[2-9]\d)\s*%/i,
      say: "Percent and from when.",
      redSay: "More than 10% or at the owner's will. 5 to 10% a year is usual.",
      missing: "The rise at renewal is not written.",
    },
    {
      name: "Repairs",
      find: /repair|maintenance|wear and tear/i,
      red: /(?:tenant|lessee|licensee).{0,60}(?:all|any|major|structural) repairs/i,
      need: true,
      say: "Small ones the tenant, large ones the owner is usual.",
      redSay:
        "The tenant pays all repairs. Structure, plumbing in walls and wiring should be the owner's.",
      missing: "Who repairs what is not written.",
    },
    {
      name: "Entry of the owner",
      find: /(?:enter|inspect|visit).{0,80}(?:premises|flat|house)|inspection/i,
      red: /at any time|without (?:prior )?(?:notice|permission)/i,
      say: "With a day's notice.",
      redSay: "The owner may come at any time. Ask for 24 hours' notice.",
      missing: "Add: entry with 24 hours' notice, except in an emergency.",
    },
    {
      name: "Bills",
      find: /electricity|water charges|gas|society/i,
      need: true,
      say: "Write the meter readings of the first day down.",
      missing: "Who pays electricity, water and society charges is not written.",
    },
    {
      name: "Fittings list",
      find: /inventory|fittings|fixtures|furnish|annexure|schedule/i,
      say: "Check it on the day of the keys, with photos.",
      missing: "Add a list with photos: fan, AC, geyser, kitchen.",
    },
    {
      name: "Sub-letting and use",
      find: /sub-?let|residential (?:purpose|use)|commercial/i,
      say: "Working from home and guests should be allowed.",
      missing: "Nothing on use or guests.",
    },
    {
      name: "Painting and cleaning",
      find: /paint(?:ing)?|cleaning charges|deep clean/i,
      red: /deduct|one month|\d/i,
      say: "Only beyond normal use.",
      redSay: "A fixed cut from the deposit for paint. Ask to drop it for a stay under two years.",
      missing: "Nothing is written on painting.",
    },
    {
      name: "Registration and stamp",
      find: /stamp|regist(?:er|ration)/i,
      say: "Who pays?",
      missing:
        "Stamp paper and registration are not mentioned: see the reference for the state's rule.",
    },
    {
      name: "Disputes",
      find: /jurisdiction|arbitrat|dispute/i,
      say: "Court of the place of the flat.",
      missing: "No place for disputes is named.",
    },
  ]);
  const red = table.filter((row) => row.state === "red");
  const gone = table.filter((row) => row.state === "missing");
  say({
    answer: `${red.length} red ${red.length === 1 ? "point" : "points"} (${red.map((row) => row.point).join(", ") || "none"}), ${gone.length} missing (${gone.map((row) => row.point).join(", ") || "none"}) in ${list.length} sentences read.`,
    points: table,
    askFor: [...red, ...gone].map((row) => `${row.point}: ${row.say}`),
    note: "A reading aid, not legal advice. Points marked 'look' were found; read the quote.",
  });
}

function money() {
  const text = plain(input.prompt);
  const taken = new Set();
  const depositMonths =
    number(input.depositMonths) ??
    number(
      /(\d+)\s*months?\s*(?:ka |ki |of )?(?:security |rent )?(?:deposit|advance)/.exec(text)?.[1],
    );
  const deposit =
    number(input.deposit) ??
    (depositMonths ? null : amountFor(text, /deposit|security|advance|जमा/, taken));
  const broker = number(input.brokerage) ?? amountFor(text, /broker(?:age)?|dalal/, taken) ?? 0;
  const rent =
    number(input.rent) ??
    amountFor(text, /rent|kiraya|किराया/, taken) ??
    amounts(text).filter((one) => !taken.has(one.at))[0]?.value ??
    null;
  if (rent === null)
    stop(
      "I need the agreement's text (paste it or drop the file), or the rent and deposit to work out the money.",
    );
  const held = deposit ?? (depositMonths ? depositMonths * rent : null);
  const months = number(input.months) ?? (depositMonths ? null : monthsSaid(text)) ?? 11;
  const rise = number(input.risePercent) ?? rateFor(text) ?? 0;
  let total = 0;
  for (let month = 0; month < months; month += 1)
    total += rent * (1 + rise / 100) ** Math.floor(month / (number(input.riseEveryMonths) ?? 11));
  const share = held === null ? null : held / rent;
  say({
    answer:
      `To move in: ${inr(rent + (held ?? 0) + broker)} (first rent${held === null ? "" : `, deposit ${inr(held)}`}${broker ? `, broker ${inr(broker)}` : ""}). Rent over ${months} months: ${inr(total)}${rise ? ` with a rise of ${rise}%` : ""}.` +
      (share === null
        ? " The deposit was not given."
        : share > 2
          ? ` The deposit is ${Number(share.toFixed(1))} months' rent; the Model Tenancy Act says at most two where a state has taken it over.`
          : ` The deposit is ${Number(share.toFixed(1))} months' rent, within the two months of the Model Tenancy Act.`),
    moveIn: Math.round(rent + (held ?? 0) + broker),
    rentOverTerm: Math.round(total),
    ...(held === null ? {} : { deposit: held, depositMonths: Number(share.toFixed(2)) }),
    months,
    ...(rent > 50000
      ? { tds: "Rent above ₹50,000 a month: the tenant cuts 2% tax and pays it in." }
      : {}),
  });
}
