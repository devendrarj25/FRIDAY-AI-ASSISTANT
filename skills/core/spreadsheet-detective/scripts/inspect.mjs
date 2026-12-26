// Why is this sheet wrong? Finds numbers kept as text, broken totals, doubled rows, mixed dates and holes, and gives a
// corrected copy. {"csv":"Item,Qty,Amount\n...","key":"Invoice"}   (split a long table over several arguments)
import { TOTAL, dateOf, numberOf, parseTable } from "./table.mjs";
import { tableIn } from "./pasted.mjs";
import { given as read, say, stop } from "./words.mjs";
const given = read();
const { header, rows, mark } = parseTable(given.csv || tableIn(given.prompt));
if (!header.length || !rows.length)
  stop("I need the table: a line of headings and at least one row.");
const names = header.map((name, at) => name.trim() || `Column ${at + 1}`);
const line = (index) => index + 2;
const some = (list) =>
  `${list.slice(0, 6).join(", ")}${list.length > 6 ? ` and ${list.length - 6} more` : ""}`;
const problems = [];
const add = (kind, text, where = {}) => problems.push({ kind, text, ...where });
const tidy = (value) => Math.round(value * 100) / 100;

const doubled = names.filter(
  (name, at) => names.findIndex((one) => one.toLowerCase() === name.toLowerCase()) < at,
);
if (doubled.length) add("headings", `The heading ${some(doubled)} is there twice.`);
rows.forEach((row, at) => {
  if (row.length !== header.length)
    add("shape", `Line ${line(at)} has ${row.length} cells, the headings have ${header.length}.`, {
      line: line(at),
    });
});

/** A column that holds a date like 15/02 and none like 02/15 is written day first throughout. */
const dayFirst = (dates) => {
  const sure = dates.map(({ raw }) => dateOf(raw)).filter((one) => !one.unsure);
  return (
    sure.some((one) => one.form === "day first") && !sure.some((one) => one.form === "month first")
  );
};
const isTotal = rows.map((row) => row.some((cell) => TOTAL.test(cell.trim())));
const body = rows.map((row, at) => ({ row, at })).filter(({ at }) => !isTotal[at]);
const columns = names.map((name, col) => {
  const cells = body.map(({ row, at }) => ({ raw: row[col] ?? "", at }));
  const filled = cells.filter(({ raw }) => raw.trim());
  const numbers = filled.filter(({ raw }) => numberOf(raw));
  const dates = filled.filter(({ raw }) => dateOf(raw));
  const most = (list) => filled.length > 0 && list.length / filled.length >= 0.6;
  // A code or a phone number is no amount: leading zeros and long unbroken digits are never "repaired".
  const code =
    /(?:^|\b)(?:id|no|code|pin|phone|mobile|gstin|hsn|account|a\/c)\b/i.test(name) ||
    filled.some(({ raw }) => /^0\d+$/.test(raw.trim()));
  const type = most(dates) ? "date" : !code && most(numbers) ? "number" : "text";
  const blank = cells.filter(({ raw }) => !raw.trim()).map(({ at }) => line(at));
  if (blank.length && filled.length / cells.length >= 0.5)
    add("empty", `${name}: empty on line ${some(blank)}.`, { column: name });
  if (type === "number") {
    const text = numbers.filter(({ raw }) => !numberOf(raw).plain);
    if (text.length)
      add(
        "number as text",
        `${name}: ${text.length} number${text.length > 1 ? "s are" : " is"} kept as text, so SUM leaves ${text.length > 1 ? "them" : "it"} out (line ${some(text.map(({ raw, at }) => `${line(at)}: “${raw}”`))}).`,
        { column: name },
      );
    const words = filled.filter(({ raw }) => !numberOf(raw));
    if (words.length)
      add(
        "word in a number column",
        `${name}: no number on line ${some(words.map(({ raw, at }) => `${line(at)} (“${raw.trim()}”)`))}.`,
        { column: name },
      );
  }
  if (type === "date") {
    const forms = new Set(dates.map(({ raw }) => dateOf(raw).form));
    const unsure = dayFirst(dates) ? 0 : dates.filter(({ raw }) => dateOf(raw).unsure).length;
    if (forms.size > 1)
      add(
        "mixed dates",
        `${name}: dates are written in ${forms.size} ways (${[...forms].join(", ")})${unsure ? `; ${unsure} can be read as day-month or month-day` : ""}.`,
        { column: name },
      );
    const bad = filled.filter(({ raw }) => !dateOf(raw));
    if (bad.length)
      add(
        "not a date",
        `${name}: no real date on line ${some(bad.map(({ raw, at }) => `${line(at)} (“${raw.trim()}”)`))}.`,
        { column: name },
      );
  }
  return {
    name,
    type,
    filled: filled.length,
    ...(type === "date" ? { dayFirst: dayFirst(dates) } : {}),
  };
});

const seen = new Map();
const twice = [];
for (const { row, at } of body) {
  const key = row.map((cell) => cell.trim().toLowerCase()).join("\u0001");
  if (seen.has(key)) twice.push(`${line(at)} (same as ${line(seen.get(key))})`);
  else seen.set(key, at);
}
if (twice.length) add("doubled rows", `The same row again on line ${some(twice)}.`);
if (given.key) {
  const col = names.findIndex((name) => name.toLowerCase() === String(given.key).toLowerCase());
  if (col < 0) stop(`There is no column ${given.key}.`);
  const keys = new Map();
  for (const { row, at } of body) {
    const key = (row[col] ?? "").trim();
    if (key) keys.set(key, [...(keys.get(key) || []), line(at)]);
  }
  const again = [...keys].filter(([, lines]) => lines.length > 1);
  if (again.length)
    add(
      "doubled key",
      `${names[col]} is used more than once: ${some(again.map(([key, lines]) => `${key} (line ${lines.join(", ")})`))}.`,
    );
}

const totals = [];
columns.forEach(({ name, type }, col) => {
  if (type !== "number") return;
  let from = 0;
  rows.forEach((row, at) => {
    if (!isTotal[at]) return;
    const written = numberOf(row[col]);
    const grand = /grand/i.test(row.join(" "));
    const part = body.filter((one) => one.at < at && (grand || one.at >= from));
    const right = tidy(part.reduce((sum, one) => sum + (numberOf(one.row[col])?.value ?? 0), 0));
    if (!grand) from = at + 1;
    if (!written || !part.length) return;
    const ok = Math.abs(written.value - right) < 0.011;
    totals.push({ line: line(at), column: name, written: written.value, right, ok });
    if (ok) return;
    const plainOnly = tidy(
      part.reduce((sum, one) => {
        const value = numberOf(one.row[col]);
        return sum + (value?.plain ? value.value : 0);
      }, 0),
    );
    add(
      "wrong total",
      `${name}: the total on line ${line(at)} says ${written.value}, the rows above add up to ${right}${Math.abs(plainOnly - written.value) < 0.011 ? ": it left out exactly the numbers kept as text" : ` (off by ${tidy(written.value - right)})`}.`,
      { column: name, line: line(at) },
    );
  });
});

/** The corrected copy: amounts as plain numbers, dates as 2027-01-31, right totals. Nothing is taken out. */
const quote = (cell) =>
  new RegExp(`["\\n${mark === "|" ? "\\|" : mark}]`).test(cell)
    ? `"${cell.replace(/"/g, '""')}"`
    : cell;
const fixed = rows.map((row, at) =>
  names.map((name, col) => {
    const raw = (row[col] ?? "").trim();
    const total = isTotal[at] && totals.find((one) => one.line === line(at) && one.column === name);
    if (total) return String(total.right);
    if (columns[col].type === "number" && numberOf(raw)) return String(numberOf(raw).value);
    const date = columns[col].type === "date" ? dateOf(raw) : null;
    return date && (!date.unsure || columns[col].dayFirst)
      ? new Date(date.time).toISOString().slice(0, 10)
      : raw;
  }),
);
say({
  rows: body.length,
  columns,
  problems,
  totals,
  corrected: problems.length
    ? [names, ...fixed].map((row) => row.map(quote).join(mark)).join("\n")
    : null,
  answer: problems.length
    ? `${problems.length} problem${problems.length > 1 ? "s" : ""} in ${body.length} rows. ${problems.map((one) => one.text).join(" ")}`
    : `Nothing wrong found in ${body.length} rows: types, doubles, dates and ${totals.length ? "totals" : "holes"} are in order.`,
});
