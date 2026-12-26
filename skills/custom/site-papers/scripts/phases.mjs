// A dated phase plan for a small building, or the effect of a change on the price and the end of a contract.
import {
  addDays,
  amountFor,
  dates,
  given,
  inr,
  longDate,
  number,
  plain,
  say,
  stop,
} from "./words.mjs";

const input = given();
const text = plain(input.prompt);
const taken = new Set();
const change =
  number(input.changeAmount) ?? amountFor(text, /change|extra|variation|additional/, taken);
if (change !== null) changeOrder();
else phases();

function changeOrder() {
  const contract = number(input.contract) ?? amountFor(text, /contract|original|project/, taken);
  if (!contract) stop("I need the contract amount to show the share of this change.");
  const days = number(input.days) ?? number(/(\d+)\s*days/.exec(text)?.[1]) ?? 0;
  const end = input.end || dates(input.prompt)[0] || null;
  const share = (change / contract) * 100;
  say({
    answer: `Change of ${inr(change)} is ${share.toFixed(1)}% of the contract; new amount ${inr(contract + change)}${end ? `, new end ${longDate(addDays(end, days))}` : days ? `, ${days} days more` : ""}.`,
    changeAmount: change,
    sharePercent: Math.round(share * 100) / 100,
    newContract: contract + change,
    extraDays: days,
    ...(end ? { newEnd: addDays(end, days) } : {}),
    ...(share > 10
      ? {
          note: "Above 10%: many contracts then ask for a new rate or a fresh approval. Look at the variation clause.",
        }
      : {}),
  });
}

function phases() {
  const weeks =
    number(input.weeks) ??
    number(/(\d+)\s*(?:weeks?|hafte|hafta|हफ्ते|सप्ताह)/.exec(text)?.[1]) ??
    (number(/(\d+)\s*months/.exec(text)?.[1])
      ? Math.round(number(/(\d+)\s*months/.exec(text)[1]) * 4.345)
      : null);
  if (!weeks || weeks < 4 || weeks > 260)
    stop("I need how many weeks the building work may take (4 to 260).");
  const floors = Math.max(
    1,
    Math.min(
      6,
      number(input.floors) ?? number(/(\d)\s*(?:floors?|manzil|storey)/.exec(text)?.[1]) ?? 1,
    ),
  );
  const start =
    input.start || dates(input.prompt)[0] || input.today || new Date().toISOString().slice(0, 10);
  const parts = [
    ["Paper, marking and excavation", 6, "plan approved, corners checked by diagonal"],
    ["Footing, plinth and filling", 11, "reinforcement checked before concrete, anti-termite done"],
    ...Array.from({ length: floors }, (_, at) => [
      `Columns and slab, floor ${at + 1}`,
      26 / floors,
      "reinforcement, cover and shuttering checked before concrete",
    ]),
    ["Brickwork and lintels", 12, "openings against the drawing"],
    [
      "Conduits, pipes and waterproofing",
      10,
      "pressure test and 48-hour water test before covering",
    ],
    ["Plaster and curing", 10, "seven days of curing"],
    ["Flooring, tiles, doors and windows", 13, "slope to the drain"],
    ["Paint and fittings", 8, "wall dry"],
    ["Testing, cleaning and handover", 4, "snag list closed, papers handed over"],
  ];
  const total = parts.reduce((sum, part) => sum + part[1], 0);
  let passed = 0;
  const rows = parts.map(([name, share, hold]) => {
    const from = addDays(start, Math.round((passed / total) * weeks * 7));
    passed += share;
    const to = addDays(start, Math.max(1, Math.round((passed / total) * weeks * 7)) - 1);
    return { phase: name, from, to, checkBefore: hold };
  });
  say({
    answer: `${weeks} weeks from ${longDate(start)} to ${longDate(rows.at(-1).to)} in ${rows.length} phases; the structure ends ${longDate(rows[1 + floors].to)}.`,
    phases: rows,
    note: "Shares are usual for a small concrete building, one phase after the other. Keep a buffer of two weeks for rain, and let the engineer set the days for striking the slab shuttering.",
  });
}
