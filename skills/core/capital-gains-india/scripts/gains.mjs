// Shares and equity funds first in first out from trade rows, or one property sale. Rates by the day of sale.
import {
  addMonths,
  amountFor,
  amounts,
  dates,
  given,
  inr,
  longDate,
  number,
  plain,
  round,
  say,
  stop,
} from "./words.mjs";
import rules from "../references/gains-rules.json" with { type: "json" };

const input = given();
const text = plain(input.prompt);
const yearOf = (day) => {
  const start = Number(day.slice(0, 4)) - (Number(day.slice(5, 7)) >= 4 ? 0 : 1);
  return `${start}-${String((start + 1) % 100).padStart(2, "0")}`;
};
const within = (row, day) => row.from <= day && (!row.to || day <= row.to);
const isLong = (bought, sold, months) => sold > addMonths(bought, months);

const rowsText = String(input.trades ?? input.prompt ?? "");
if (!input.trades && !input.kind && !/\d{4}[^\n]*,[^\n]*(?:buy|sell)/i.test(rowsText)) {
  const [rate, long] = /crypto|bitcoin|\bbtc\b|\beth\b|\bvda\b|क्रिप्टो/.test(text)
    ? ["30% on every gain, no matter how long it was held, and a loss is never set off", null]
    : /\bgold\b|\bsona\b|sgb|unlisted|सोना/.test(text)
      ? [
          "held 24 months or less: added to the income, slab rate; longer: 12.5% without indexation",
          24,
        ]
      : [null, null];
  if (rate)
    stop(
      `${long ? "Gold or unlisted shares" : "Crypto"} sold from 23 July 2024 on: ${rate}; cess of 4% on top (rates checked ${rules.checkedAt}). My table works out listed shares, equity funds and property only.`,
    );
}
const property =
  input.kind === "property" ||
  (!input.trades &&
    /property|flat|plot|house|makaan|makan|zameen|jameen|land|ghar|मकान|फ्लैट|प्लॉट|ज़मीन|जमीन|घर/.test(
      text,
    ));
if (property) saleOfProperty();
else shares();

/** "25 lakh me 10/06/2010 ko liya, 90 lakh me 03/05/2026 ko becha": two sums in the order of the two verbs. */
function twoSums(least) {
  const two = amounts(text).filter((one) => one.scaled || one.value >= least);
  const [buys, sells] = [
    text.search(/bought|purchase|\bbuy|khari?d|\bliya\b|\bliye\b|\bli thi\b|ख़रीद|खरीद|लिया|लिए/),
    text.search(/sold|\bsell|\bsale\b|bech|बेच/),
  ];
  if (two.length !== 2 || buys < 0 || sells < 0) return null;
  return buys < sells ? [two[0].value, two[1].value] : [two[1].value, two[0].value];
}

/** "Bought shares for 2 lakh on 01/05/2024, sold for 3.5 lakh on 10/10/2025": one lot, bought and sold whole. */
function oneLot() {
  if (!/share|stock|equity|mutual fund|शेयर|म्यूचुअल/.test(text)) return [];
  const days = dates(input.prompt).slice(0, 2).sort();
  const sums = twoSums(2100);
  if (days.length < 2 || !sums) return [];
  const [name, qty] = ["shares", 1];
  return [
    { name, qty, side: "buy", day: days[0], price: sums[0] },
    { name, qty, side: "sell", day: days[1], price: sums[1] },
  ];
}

function saleOfProperty() {
  const taken = new Set();
  const days = dates(input.prompt);
  const bought = input.buyDate || days[0];
  const sold = input.sellDate || days[1];
  const saleSaid =
    number(input.sellPrice) ?? amountFor(text, /sold|sale|sell|bech[a-z]*|becha|बेचा|बेच/, taken);
  const costSaid =
    number(input.buyPrice) ??
    amountFor(text, /bought|purchase[d]?|buy|cost|khari?d[a-z]*|liya|ख़रीदा|खरीदा/, taken);
  const extra =
    number(input.costs) ?? amountFor(text, /brokerage|transfer|expenses?|kharcha/, taken) ?? 0;
  const works =
    number(input.improvement) ?? amountFor(text, /improvement|renovation|construction/, taken) ?? 0;
  let [sale, cost] = [saleSaid, costSaid];
  if (!input.sellPrice && !input.buyPrice && (!saleSaid || !costSaid)) {
    const two = twoSums(10000);
    if (two) [cost, sale] = two;
  }
  if (!cost)
    stop(
      "I need the price the property was bought for (stamp duty and registration may be added).",
    );
  if (!sale) stop("I need the price it was sold for.");
  if (!bought || !sold)
    stop("I need both dates, bought and sold (for example 12/06/2012 and 03/05/2026).");
  if (sold <= bought) stop("The sale date is not after the purchase date.");
  const rule = rules.property;
  if (sold < rule.newRuleFrom)
    stop("This sale is before 23 July 2024. My table starts with the rule from that day.");
  const net = sale - extra;
  if (!isLong(bought, sold, rule.longAfterMonths)) {
    say({
      answer: `Short-term gain ${inr(net - cost - works)}: held 24 months or less, so it is added to the income and taxed at the slab rate.`,
      term: "short",
      gain: round(net - cost - works),
      year: yearOf(sold),
      ratesCheckedAt: rules.checkedAt,
    });
    return;
  }
  const flat = Math.max(0, net - cost - works);
  const options = [
    {
      way: "12.5% without indexation",
      gain: round(flat),
      tax: round((flat * rule.longRate) / 100),
    },
  ];
  const cii = rules.costInflationIndex;
  if (bought < rule.indexedIfBoughtBefore) {
    const [from, to] = [
      cii[yearOf(bought < "2001-04-01" ? "2001-04-01" : bought)],
      cii[yearOf(sold)],
    ];
    if (from && to) {
      const gain = Math.max(0, net - (cost * to) / from - works);
      options.push({
        way: `20% with indexation (${to}/${from})`,
        gain: round(gain),
        tax: round((gain * rule.indexedRate) / 100),
      });
    }
  }
  const best = options.reduce((a, b) => (b.tax < a.tax ? b : a));
  say({
    answer: `Long-term gain, sold ${longDate(sold)} (${yearOf(sold)}). Cheapest way: ${best.way}, gain ${inr(best.gain)}, tax ${inr(best.tax)} before cess and surcharge.`,
    term: "long",
    year: yearOf(sold),
    options,
    taxWithCess: round(best.tax * 1.04),
    notes: [
      ...(bought < "2001-04-01"
        ? [
            "Bought before April 2001: the fair value on 1 April 2001 may be used as cost; the index above starts there.",
          ]
        : []),
      ...(works ? ["Improvement cost is taken as it was paid, not indexed."] : []),
      "A new house (section 54) or the bonds of section 54EC can lower this; both have time limits.",
      "If the stamp value is more than 10% above the price, the stamp value counts.",
    ],
    ratesCheckedAt: rules.checkedAt,
  });
}

function shares() {
  let trades = readTrades(rowsText);
  if (!trades.length) trades = oneLot();
  if (!trades.length)
    stop(
      "I need the trades: the broker's CSV, or rows like `2024-05-10, INFY, buy, 10, 1450` (or the bought and sold price with both dates, for one lot or a property).",
    );
  const books = new Map();
  const early = trades.find((one) => one.side === "sell" && one.day < rules.equity[0].from);
  if (early)
    stop(
      `The sale of ${early.name} on ${longDate(early.day)} is before 1 April 2018. My table starts there; leave the sales of the years before out.`,
    );
  const matched = [];
  const short = [];
  // The day decides, and buys of a day come before its sales; intraday is told apart below.
  trades.sort((a, b) =>
    a.day < b.day ? -1 : a.day > b.day ? 1 : a.side === b.side ? 0 : a.side === "buy" ? -1 : 1,
  );
  for (const trade of trades) {
    const book = books.get(trade.name) || [];
    books.set(trade.name, book);
    if (trade.side === "buy") {
      book.push({ ...trade, left: trade.qty });
      continue;
    }
    let open = trade.qty;
    while (open > 1e-9 && book.length) {
      const lot = book[0];
      const qty = Math.min(open, lot.left);
      const rule = rules.equity.find((row) => within(row, trade.day));
      const long = rule ? isLong(lot.day, trade.day, rule.longAfterMonths) : false;
      matched.push({
        name: trade.name,
        qty: round(qty),
        bought: lot.day,
        sold: trade.day,
        cost: round(qty * lot.price),
        value: round(qty * trade.price),
        gain: round(qty * (trade.price - lot.price)),
        term: lot.day === trade.day ? "intraday" : long ? "long" : "short",
        rate: lot.day === trade.day || !rule ? null : long ? rule.longRate : rule.shortRate,
        year: yearOf(trade.day),
        ...(lot.day < "2018-02-01" ? { grandfathered: true } : {}),
      });
      lot.left -= qty;
      open -= qty;
      if (lot.left <= 1e-9) book.shift();
    }
    if (open > 1e-9) short.push({ name: trade.name, sold: trade.day, qty: round(open) });
  }
  if (!matched.length)
    stop(
      "There is no sale with an earlier purchase in these rows, so there is no gain to work out.",
    );
  const years = [...new Set(matched.map((row) => row.year))].sort().map((year) =>
    summary(
      year,
      matched.filter((row) => row.year === year),
    ),
  );
  const total = round(matched.reduce((sum, row) => sum + row.gain, 0));
  const last = years.at(-1);
  say({
    answer: `${years.map((y) => `${y.year}: short-term ${inr(y.shortTerm)}, long-term ${inr(y.longTerm)}, tax about ${inr(y.tax)} before cess and surcharge`).join(". ")}. All matched gains together: ${inr(total)}.${years.some((y) => y.intraday) ? ` Same-day trades of ${inr(years.reduce((sum, y) => sum + y.intraday, 0))} are business income and not in this tax.` : ""}`,
    years,
    totalGain: total,
    check: {
      buys: trades.filter((t) => t.side === "buy").length,
      sales: trades.filter((t) => t.side === "sell").length,
      rowsNotRead: trades.skipped,
      matchedValue: round(matched.reduce((s, r) => s + r.value, 0)),
    },
    ...(short.length ? { soldWithoutPurchase: short } : {}),
    sales: matched.slice(0, 40),
    ...(matched.length > 40 ? { moreSales: matched.length - 40 } : {}),
    stillHeld: [...books]
      .map(([name, book]) => ({ name, qty: round(book.reduce((s, lot) => s + lot.left, 0)) }))
      .filter((row) => row.qty > 0)
      .slice(0, 40),
    notes: [
      "Taken as listed shares or equity funds with STT. Debt funds bought from April 2023 are taxed at the slab rate instead.",
      ...(matched.some((row) => row.grandfathered)
        ? [
            "Some lots were bought before 1 February 2018: their cost may be the price of 31 January 2018. Give me that price for the exact figure.",
          ]
        : []),
      ...(matched.some((row) => row.term === "intraday")
        ? [
            "Same-day trades are speculative business income, not capital gains, and are not in the tax above.",
          ]
        : []),
      ...(last.exempt
        ? [`The first ${inr(last.exempt)} of long-term equity gains of a year is free.`]
        : []),
    ],
    ratesCheckedAt: rules.checkedAt,
  });
}

function summary(year, rows) {
  const of = (term) => rows.filter((row) => row.term === term);
  const sum = (list) => list.reduce((s, row) => s + row.gain, 0);
  const free = rules.equityExemption.find((row) => within(row, rows[0].sold))?.amount ?? 0;
  const [short, long] = [sum(of("short")), sum(of("long"))];
  // A short-term loss may also be set off against long-term gains, never the other way round.
  const longLeft = Math.max(0, long + Math.min(0, short));
  const taxable = Math.max(0, longLeft - free);
  const mean = (list, whole) =>
    whole > 0
      ? list.filter((r) => r.gain > 0).reduce((s, r) => s + r.gain * r.rate, 0) /
        list.filter((r) => r.gain > 0).reduce((s, r) => s + r.gain, 0)
      : 0;
  const tax =
    (Math.max(0, short) * mean(of("short"), short) + taxable * mean(of("long"), long)) / 100;
  return {
    year,
    shortTerm: round(short),
    longTerm: round(long),
    intraday: round(sum(of("intraday"))),
    exempt: free,
    taxableLongTerm: round(taxable),
    tax: round(tax),
    taxWithCess: round(tax * 1.04),
  };
}

/** Trades out of a broker's CSV with a header, or plain rows of date, name, buy or sell, quantity and price. */
function readTrades(source) {
  const lines = String(source)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const cells = (line) =>
    (line.match(/"[^"]*"|[^,\t;|]+/g) || []).map((cell) => cell.replace(/^"|"$/g, "").trim());
  const out = [];
  out.skipped = 0;
  let head = null;
  for (const line of lines) {
    const row = cells(line);
    const low = row.map((cell) => cell.toLowerCase());
    const find = (re) => low.findIndex((cell) => re.test(cell));
    if (
      !head &&
      !dates(line).length &&
      find(/qty|quantity|units/) >= 0 &&
      find(/price|rate|nav/) >= 0
    ) {
      head = {
        name: find(/symbol|scrip|stock|scheme|name|isin/),
        day: find(/date/),
        side: find(/type|side|buy|action/),
        qty: find(/qty|quantity|units/),
        price: find(/price|rate|nav/),
      };
      continue;
    }
    const day = dates(head && head.day >= 0 ? row[head.day] || "" : line)[0];
    const sideText =
      head && head.side >= 0
        ? low[head.side] || ""
        : low.find((cell) =>
            /^(?:b|s|buy|sell|bought|sold|purchase|redemption|kharida|becha)$/.test(cell),
          ) || "";
    const side = /^(?:b|buy|bought|purchase|sip|kharida)/.test(sideText)
      ? "buy"
      : /^(?:s|sell|sold|redemption|becha)/.test(sideText)
        ? "sell"
        : null;
    const value = (cell) => Number(String(cell ?? "").replace(/[₹,\s]/g, ""));
    const numbers = row
      .map(value)
      .filter((n, at) => Number.isFinite(n) && row[at] !== "" && !dates(row[at]).length);
    const qty = head ? value(row[head.qty]) : numbers[0];
    const price = head ? value(row[head.price]) : numbers[1];
    const name =
      (head && head.name >= 0
        ? row[head.name]
        : row.find(
            (cell, at) => /[a-z]/i.test(cell) && low[at] !== sideText && !dates(cell).length,
          )) || "";
    if (day && side && qty > 0 && price > 0 && name)
      out.push({ day, side, qty, price, name: name.toUpperCase() });
    else if (/\d/.test(line) && row.length >= 4) out.skipped += 1;
  }
  return out;
}
