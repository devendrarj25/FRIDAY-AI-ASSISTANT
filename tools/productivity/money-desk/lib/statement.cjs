// FRIDAY · tools/productivity/money-desk · lib/statement
//
// A bank or wallet statement as rows for the books. It finds the header under the bank's own lines at the top, knows
// the column names Indian banks and wallets use, reads the dates day first, and checks its own reading against the
// running balance when there is one. Pure functions over a grid of cells.
const { dayIso, MONTHS, categoryOf } = require("./amounts.cjs");

const norm = (v) =>
  String(v ?? "")
    .toLowerCase()
    .replace(/\(.*?\)/g, " ")
    .replace(/[^a-z0-9/]+/g, " ")
    .trim();

// In order: a header is given to the first role it fits, so "withdrawal amt" is a debit, not an amount.
const ROLES = [
  ["balance", /\bbalance\b|\bbal\b/],
  ["status", /^(?:(?:txn|transaction|payment) )?status$/],
  ["type", /^(?:dr ?\/ ?cr|cr ?\/ ?dr|type|txn type|transaction type|debit ?\/ ?credit)$/],
  ["debit", /\b(?:debit|withdrawals?|dr|paid out|money out|spent)\b/],
  ["credit", /\b(?:credit|deposits?|cr|paid in|money in)\b/],
  ["date", /^(?:txn|tran|trans|transaction|posting|post|booking)? ?date\b/],
  ["valueDate", /\bdate\b/],
  ["amount", /\b(?:amount|amt|inr|rs)\b/],
  ["ref", /\b(?:ref|reference|chq|cheque|utr|transaction id|txn id|order id)\b/],
  [
    "payee",
    /\bsource\/destination\b|\b(?:narration|description|particulars|details|remarks?|payee|merchant|name|paid to|transaction)\b/,
  ],
];

/** Which column plays which part in one header row. */
function mapHeader(cells) {
  const map = {};
  cells.forEach((cell, i) => {
    const name = norm(cell);
    if (!name || name.length > 60) return;
    // "Amount, Dr / Cr, Balance, Dr / Cr": the second mark belongs to the balance.
    if (map.type !== undefined && TYPE.test(name)) {
      if (map.balance === i - 1) map.balanceType = i;
      return;
    }
    const role = ROLES.find(([key, re]) => map[key] === undefined && re.test(name));
    if (role) map[role[0]] = i;
  });
  if (map.date === undefined && map.valueDate !== undefined) map.date = map.valueDate;
  return map;
}
const TYPE = ROLES.find(([key]) => key === "type")[1];
const usable = (map) =>
  map.date !== undefined &&
  (map.amount !== undefined || map.debit !== undefined || map.credit !== undefined);

function findHeader(grid) {
  let best = null;
  grid.slice(0, 60).forEach((cells, row) => {
    const map = mapHeader(cells);
    if (usable(map) && (!best || Object.keys(map).length > Object.keys(best.map).length))
      best = { row, map };
  });
  return best;
}

/** The owner's own column names over the found ones: `{ map }` or `{ error }`. */
function applyColumns(header, map, columns) {
  const out = { ...map };
  for (const [role, name] of Object.entries(columns || {})) {
    if (!["date", "payee", "debit", "credit", "amount", "type", "balance"].includes(role))
      return {
        error: `“${role}” is not a part of a statement. Use date, payee, debit, credit, amount, type or balance.`,
      };
    const at = header.findIndex((h) => norm(h) === norm(name));
    if (at < 0)
      return {
        error: `There is no column “${name}”. Columns: ${header.filter(Boolean).join(", ")}.`,
      };
    out[role] = at;
  }
  return { map: out };
}

/** "1,234.50 Cr", "(500)", "-20" -> { paise (signed), mark:"cr"|"dr"|null }, or null for an empty or unreadable cell. */
function moneyCell(cell) {
  if (typeof cell === "number")
    return Number.isFinite(cell) ? { paise: Math.round(cell * 100), mark: null } : null;
  let text = String(cell ?? "").trim();
  if (!text) return null;
  const mark = /\bcr\.?\)?$|^\(?cr\b|^\+|\+$/i.test(text)
    ? "cr"
    : /\bdr\.?\)?$|^\(?dr\b/i.test(text)
      ? "dr"
      : null;
  const minus = /^\(.*\)$/.test(text) || /^[-−]|[-−]$/.test(text.replace(/[₹\s]|rs\.?|inr/gi, ""));
  text = text.replace(/\b(?:cr|dr|inr|rs)\b\.?|[₹,()\s+−-]/gi, "");
  if (!/^\d*\.?\d+$/.test(text)) return null;
  return { paise: Math.round(Number(text) * 100) * (minus ? -1 : 1), mark };
}

const SERIAL_ZERO = Date.UTC(1899, 11, 30);
/** A statement date cell as { y, a, b } day parts still in file order, or an ISO day when there is no doubt. */
function dateCell(cell) {
  if (typeof cell === "number" && cell > 20000 && cell < 80000)
    return {
      iso: new Date(SERIAL_ZERO + Math.floor(cell) * 86_400_000).toISOString().slice(0, 10),
    };
  const text = String(cell ?? "").trim();
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(text);
  if (m) return { iso: dayIso(+m[1], +m[2], +m[3]) };
  const year = (y) => (y.length === 2 ? 2000 + Number(y) : Number(y));
  if ((m = /^(\d{1,2})[-/. ]?([a-z]{3})[a-z]*\.?[-/., '’]*(\d{4}|\d{2})/i.exec(text)))
    return { iso: dayIso(year(m[3]), MONTHS.indexOf(m[2].toLowerCase()) + 1, +m[1]) };
  if ((m = /^([a-z]{3})[a-z]*\.? (\d{1,2}),? (\d{4})/i.exec(text)))
    return { iso: dayIso(+m[3], MONTHS.indexOf(m[1].toLowerCase()) + 1, +m[2]) };
  if ((m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})(?!\d)/.exec(text)))
    return { y: year(m[3]), a: +m[1], b: +m[2] };
  return { iso: null };
}

const CODES =
  /^(?:upi|upiint|upiout|dr|cr|p2m|p2a|p2p|neft|imps|rtgs|pos|ecom|ach|nach|mmt|inb|ib|tpt|mb|billpay|bil|onl|to|by|transfer|payment|paid|from|ref|no|na|collect|intent|\W*)$/i;
/** The person or shop inside a bank's narration ("UPI/DR/4123/RAHUL SHARMA/HDFC/…"), or the narration itself. */
function payeeOf(narration) {
  const text = String(narration || "")
    .replace(/\s+/g, " ")
    .trim()
    // "TO TRANSFER-UPI/DR/…"
    .replace(/^(?:to|by) transfer[- ]+(?=(?:upi|neft|imps|rtgs|inb)\b)/i, "");
  if (!/^(?:upi|neft|imps|rtgs|pos|ach|nach|mmt|inb)\b/i.test(text)) return text.slice(0, 120);
  const part = text
    .split(/[/*:]|-(?!\d{1,2}-)/)
    .map((p) => p.trim())
    .find(
      (p) =>
        !CODES.test(p) &&
        !p.includes("@") &&
        /[\p{L}]{3}/u.test(p) &&
        !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(p) &&
        !/^[A-Z]*\d{5,}/.test(p),
    );
  return (part || text).slice(0, 120);
}

// "Total" alone, or "Total debits"; "Total Energies" is a petrol pump.
const NOT_A_ROW =
  /^(?:opening|closing) balance|^(?:grand |sub ?)?total(?:\W*$|\s+(?:amount|balance|debits?|credits?|withdrawals?|deposits?|transactions?|of)\b)|^(?:balance )?(?:b\/f|c\/f|brought forward|carried forward)/i;

const NOT_PAID = /\b(?:fail(?:ed|ure)?|declined|cancell?ed|rejected|pending|expired)\b/i;
/** The way the money went, in the words of a type column: "cr", "dr" or null. */
const typeMark = (cell) => {
  const type = String(cell ?? "").toLowerCase();
  if (/\b(?:cr|credit(?:ed)?|deposit|received|in|income)\b/.test(type)) return "cr";
  return /\b(?:dr|debit(?:ed)?|withdrawal|paid|sent|out|expense|payment)\b/.test(type)
    ? "dr"
    : null;
};
/**
 * A narration with a comma in it and no quotes pushes every later cell one place on, so a debit would be read as a
 * credit. The extra cells go back into the narration when that makes every money column readable again.
 */
function rejoin(cells, width, map) {
  let end = cells.length;
  while (end > width && !String(cells[end - 1] ?? "").trim()) end -= 1;
  if (end <= width || map.payee === undefined) return cells;
  const over = end - width;
  const joined = [
    ...cells.slice(0, map.payee),
    cells.slice(map.payee, map.payee + over + 1).join(","),
    ...cells.slice(map.payee + over + 1, end),
  ];
  const fits = (row) =>
    ["debit", "credit", "amount", "balance"].every(
      (key) =>
        map[key] === undefined || !String(row[map[key]] ?? "").trim() || moneyCell(row[map[key]]),
    );
  return !fits(cells) && fits(joined) ? joined : cells;
}

/**
 * `readStatement(grid, { columns, dateOrder })` ->
 * `{ rows:[{date, amount, side, payee, memo, category?}], skipped:[{row, reason}], header, mapping, dateOrder,
 *    balance:{checked, agree}|null }` or `{ error }`.
 */
function readStatement(grid, { columns, dateOrder } = {}) {
  const found = findHeader(grid);
  // With every column named by the owner, any row that holds those names is the header.
  const named = columns && Object.values(columns).map(norm).filter(Boolean);
  const at =
    named && named.length
      ? grid.slice(0, 60).findIndex((cells) => named.every((n) => cells.some((c) => norm(c) === n)))
      : -1;
  const row = at >= 0 ? at : found ? found.row : -1;
  if (row < 0)
    return {
      error:
        "I could not find the header row of a statement: it needs a date column and an amount, or debit and credit. Name the columns if they are called something else.",
    };
  const header = grid[row].map((c) => String(c ?? "").trim());
  const chosen = applyColumns(header, mapHeader(header), columns);
  if (chosen.error) return chosen;
  const { map } = chosen;
  if (columns && (columns.debit || columns.credit) && !columns.amount) delete map.amount;
  if (columns && columns.amount) {
    if (!columns.debit) delete map.debit;
    if (!columns.credit) delete map.credit;
  }
  if (!usable(map))
    return {
      error: "The statement needs a date column, and an amount or debit and credit columns.",
    };

  const width = header.findLastIndex(Boolean) + 1;
  const data = grid
    .slice(row + 1)
    .map((cells, i) => ({ cells: rejoin(cells, width, map), line: row + 2 + i }));
  const dates = data.map(({ cells }) => dateCell(cells[map.date]));
  // 13/05 can only be day first and 05/13 only month first; with neither in the file it is India's order.
  const dayFirst = dates.some((d) => d.a > 12);
  const monthFirst = dates.some((d) => d.b > 12);
  if (!dateOrder && dayFirst && monthFirst)
    return {
      error:
        "The dates in that file are written in two different orders. Fix them in the sheet first.",
    };
  const order = dateOrder || (monthFirst && !dayFirst ? "mdy" : "dmy");

  const rows = [];
  const skipped = [];
  const balances = [];
  const unsigned = [];
  // A card statement marks only the refunds ("500.00 Cr"): every amount without a mark is then money out.
  const amounts =
    map.amount === undefined
      ? []
      : data.map(({ cells }) => {
          const amount = moneyCell(cells[map.amount]);
          const mark = map.type === undefined ? null : typeMark(cells[map.type]);
          return amount && { ...amount, mark: mark || amount.mark };
        });
  const onlyCredits =
    amounts.some((a) => a && a.mark === "cr") &&
    !amounts.some((a) => a && (a.mark === "dr" || a.paise < 0));
  data.forEach(({ cells, line }, i) => {
    if (!cells.some((c) => String(c ?? "").trim())) return;
    const said =
      map.payee === undefined
        ? ""
        : String(cells[map.payee] ?? "")
            .replace(/\s+/g, " ")
            .trim();
    const drop = (reason) => skipped.push({ row: line, reason });
    const d = dates[i];
    const date =
      d.iso !== undefined ? d.iso : order === "dmy" ? dayIso(d.y, d.b, d.a) : dayIso(d.y, d.a, d.b);
    if (
      NOT_A_ROW.test(said) ||
      cells.some((c) => /^(?:opening|closing) balance$/i.test(String(c ?? "").trim()))
    )
      return drop("a balance or total line");
    if (!date) return drop("no date");
    if (map.status !== undefined && NOT_PAID.test(String(cells[map.status] ?? "")))
      return drop("the payment did not go through");
    let signed = null;
    const debit = map.debit === undefined ? null : moneyCell(cells[map.debit]);
    const credit = map.credit === undefined ? null : moneyCell(cells[map.credit]);
    if ((debit && debit.paise) || (credit && credit.paise))
      signed = Math.abs(credit ? credit.paise : 0) - Math.abs(debit ? debit.paise : 0);
    else if (map.amount !== undefined) {
      const amount = amounts[i];
      if (amount) {
        const mark = amount.mark || (onlyCredits ? "dr" : null);
        if (!mark && amount.paise > 0) unsigned.push(line);
        signed = mark ? Math.abs(amount.paise) * (mark === "dr" ? -1 : 1) : amount.paise;
      }
    }
    if (!signed) return drop("no amount");
    const balance = map.balance === undefined ? null : moneyCell(cells[map.balance]);
    if (balance) {
      const mark =
        balance.mark || (map.balanceType === undefined ? null : typeMark(cells[map.balanceType]));
      balances.push({
        signed,
        balance: Math.abs(balance.paise) * (mark === "dr" || balance.paise < 0 ? -1 : 1),
      });
    }
    const payee = payeeOf(said) || "(no description)";
    const category = categoryOf(said);
    rows.push({
      date,
      amount: Math.abs(signed) / 100,
      side: signed > 0 ? "income" : "expense",
      payee,
      memo: said === payee ? "" : said.slice(0, 300),
      ...(category ? { category } : {}),
    });
  });
  // One amount column with no sign, no Dr/Cr and no minus anywhere does not say which way the money went.
  if (rows.length && unsigned.length === rows.length)
    return {
      error:
        "The amounts have no sign and no debit or credit mark, so I cannot tell spending from income. Name the debit, credit or type column.",
      header,
    };
  return {
    rows,
    skipped,
    header,
    mapping: Object.fromEntries(
      Object.entries(map)
        .filter(([key]) => !["valueDate", "ref", "balanceType"].includes(key))
        .map(([key, i]) => [key, header[i]]),
    ),
    dateOrder: order,
    balance: checkBalance(balances),
  };
}

/** How many steps of the running balance agree with the rows, read forwards or backwards (newest first). */
function checkBalance(list) {
  if (list.length < 2) return null;
  let down = 0;
  let up = 0;
  for (let i = 1; i < list.length; i += 1) {
    if (Math.abs(list[i - 1].balance + list[i].signed - list[i].balance) <= 1) down += 1;
    if (Math.abs(list[i].balance + list[i - 1].signed - list[i - 1].balance) <= 1) up += 1;
  }
  return { checked: list.length - 1, agree: Math.max(down, up) };
}

module.exports = { readStatement, payeeOf, moneyCell, dateCell, mapHeader };
