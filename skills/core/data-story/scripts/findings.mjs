// What a table really says: change over time, who makes up most of it, what moves together, what stands out. Every number
// is worked out here, so the story quotes it instead of guessing. {"csv":"Month,City,Sales\n..."}
import { TOTAL, dateOf, numberOf, parseTable } from "./table.mjs";
import { tableIn } from "./pasted.mjs";
import { given as read, say, stop } from "./words.mjs";
const given = read();
const { header, rows } = parseTable(given.csv || tableIn(given.prompt));
const body = rows.filter((row) => !row.some((cell) => TOTAL.test(cell.trim())));
if (body.length < 3) stop("I need the table: a line of headings and at least three rows.");
const round = (value, digits = 4) =>
  Math.abs(value) >= 1000 ? Math.round(value) : Number(value.toPrecision(digits));
const names = header.map((name, at) => name.trim() || `Column ${at + 1}`);
const MONTHS = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");
/** The order of a time cell: a date, "Mar 2027", "2027-03", "Q2 2027", a year or a month name. */
const timeOf = (raw) => {
  const text = String(raw ?? "")
    .trim()
    .toLowerCase();
  const date = dateOf(text);
  if (date?.time) return date.time;
  let match = /^([a-z]{3})[a-z]*[ '-]*(\d{4}|\d{2})?$/.exec(text);
  if (match && MONTHS.includes(match[1]))
    return Date.UTC(
      match[2] ? (+match[2] < 100 ? 2000 + +match[2] : +match[2]) : 2000,
      MONTHS.indexOf(match[1]),
      1,
    );
  match = /^(\d{4})-(\d{2})$/.exec(text);
  if (match) return Date.UTC(+match[1], +match[2] - 1, 1);
  match = /^q([1-4])[ '-]*(\d{4})$/.exec(text);
  if (match) return Date.UTC(+match[2], (+match[1] - 1) * 3, 1);
  return /^(?:19|20)\d{2}$/.test(text) ? Date.UTC(+text, 0, 1) : null;
};
const share = (list, test) => list.filter(test).length / Math.max(1, list.length);
const cells = (col) => body.map((row) => (row[col] ?? "").trim());
const kinds = names.map((name, col) => {
  const filled = cells(col).filter(Boolean);
  if (filled.length && share(filled, (cell) => timeOf(cell) !== null) >= 0.9) return "time";
  if (/(?:^|\b)(?:id|no|code|pin|phone|mobile|s\.?\s*no|roll)\b/i.test(name)) return "code";
  if (filled.length && share(filled, (cell) => numberOf(cell)) >= 0.8) return "number";
  return new Set(filled).size <= Math.max(12, filled.length / 2) ? "group" : "text";
});
const at = (kind) => kinds.flatMap((one, col) => (one === kind ? [col] : []));
const value = (row, col) => numberOf(row[col])?.value ?? null;
const numbers = at("number");
if (!numbers.length) stop("I find no column of numbers in this table.");
const average = /rate|price|percent|%|score|rating|avg|average|age|temp|marks/i;
const findings = [];
const add = (kind, strength, text, chart, facts) =>
  findings.push({ kind, strength, text, chart, ...facts });

const time = at("time")[0];
if (time !== undefined)
  for (const col of numbers) {
    const periods = new Map();
    for (const row of body) {
      const [when, much] = [timeOf(row[time]), value(row, col)];
      if (when === null || much === null) continue;
      const one = periods.get(when) || { label: row[time].trim(), sum: 0, n: 0 };
      one.sum += much;
      one.n += 1;
      periods.set(when, one);
    }
    const line = [...periods]
      .sort((a, b) => a[0] - b[0])
      .map(([, one]) => ({
        label: one.label,
        value: average.test(names[col]) ? one.sum / one.n : one.sum,
      }));
    if (line.length < 3 || !line[0].value) continue;
    const [first, last] = [line[0], line.at(-1)];
    const change = (last.value - first.value) / Math.abs(first.value);
    const ups = line.slice(1).filter((one, index) => one.value > line[index].value).length;
    const high = line.reduce((top, one) => (one.value > top.value ? one : top));
    const low = line.reduce((top, one) => (one.value < top.value ? one : top));
    add(
      "change",
      Math.min(1, Math.abs(change)),
      `${names[col]} went from ${round(first.value)} (${first.label}) to ${round(last.value)} (${last.label}): ${change >= 0 ? "up" : "down"} ${round(Math.abs(change) * 100, 3)}%. It rose in ${ups} of ${line.length - 1} steps; highest ${high.label} (${round(high.value)}), lowest ${low.label} (${round(low.value)}).`,
      "line",
      {
        column: names[col],
        changePercent: round(change * 100),
        points: line.map((one) => ({ ...one, value: round(one.value) })),
      },
    );
  }

for (const by of at("group"))
  for (const col of numbers.filter((one) => !average.test(names[one]))) {
    const groups = new Map();
    for (const row of body) {
      const much = value(row, col);
      const name = (row[by] ?? "").trim();
      if (much !== null && name) groups.set(name, (groups.get(name) || 0) + much);
    }
    const order = [...groups].sort((a, b) => b[1] - a[1]);
    const total = order.reduce((sum, [, much]) => sum + much, 0);
    if (order.length < 2 || !(total > 0) || order.some(([, much]) => much < 0)) continue;
    const top = order[0][1] / total;
    let sum = 0;
    const most = order.findIndex(([, much]) => (sum += much) >= total * 0.8) + 1;
    add(
      "share",
      Math.min(1, (top - 1 / order.length) * 1.5),
      `${order[0][0]} makes ${round(top * 100, 3)}% of all ${names[col]} (${round(order[0][1])} of ${round(total)}); ${most} of ${order.length} ${names[by]} groups make 80%.`,
      "bar",
      {
        column: names[col],
        by: names[by],
        groups: order.slice(0, 12).map(([name, much]) => ({
          name,
          value: round(much),
          percent: round((much / total) * 100, 3),
        })),
      },
    );
  }

numbers.forEach((a, index) => {
  for (const b of numbers.slice(index + 1)) {
    const pairs = body
      .map((row) => [value(row, a), value(row, b)])
      .filter(([x, y]) => x !== null && y !== null);
    if (pairs.length < 5) continue;
    const mean = (side) => pairs.reduce((sum, pair) => sum + pair[side], 0) / pairs.length;
    const [mx, my] = [mean(0), mean(1)];
    const sum = (f) => pairs.reduce((all, [x, y]) => all + f(x - mx, y - my), 0);
    const r = sum((x, y) => x * y) / Math.sqrt(sum((x) => x * x) * sum((_, y) => y * y));
    if (!(Math.abs(r) >= 0.6)) continue;
    add(
      "together",
      Math.abs(r) * 0.8,
      `${names[a]} and ${names[b]} move ${r > 0 ? "together" : "against each other"} (r = ${round(r, 2)} over ${pairs.length} rows). That is no proof that one causes the other.`,
      "scatter",
      { columns: [names[a], names[b]], r: round(r, 3) },
    );
  }
});

for (const col of numbers) {
  const list = body
    .map((row, index) => ({ value: value(row, col), row, index }))
    .filter((one) => one.value !== null);
  const sorted = list.map((one) => one.value).sort((a, b) => a - b);
  const quarter = (part) => {
    const place = (sorted.length - 1) * part;
    const low = Math.floor(place);
    return (
      sorted[low] + (sorted[Math.min(low + 1, sorted.length - 1)] - sorted[low]) * (place - low)
    );
  };
  const [q1, middle, q3] = [quarter(0.25), quarter(0.5), quarter(0.75)];
  const width = q3 - q1;
  if (list.length < 6 || !width) continue;
  const far = list.filter((one) => one.value > q3 + 1.5 * width || one.value < q1 - 1.5 * width);
  if (!far.length || far.length > list.length / 5) continue;
  const top = far.reduce((a, b) =>
    Math.abs(b.value - middle) > Math.abs(a.value - middle) ? b : a,
  );
  const label = [time, ...at("group"), ...at("text")]
    .filter((one) => one !== undefined)
    .map((one) => (top.row[one] ?? "").trim())
    .filter(Boolean)
    .slice(0, 2)
    .join(", ");
  add(
    "outlier",
    0.55,
    `${names[col]}: line ${top.index + 2}${label ? ` (${label})` : ""} is ${round(top.value)} while half of the rows lie between ${round(q1)} and ${round(q3)}. Check whether it is a slip or the story.`,
    "dot",
    { column: names[col], lines: far.map((one) => one.index + 2) },
  );
}

const caveats = [];
if (body.length < 30) caveats.push(`Only ${body.length} rows: treat it as a sign, not as proof.`);
numbers.forEach((col) => {
  const holes = body.filter((row) => value(row, col) === null).length;
  if (holes)
    caveats.push(`${names[col]} is missing or unreadable in ${holes} of ${body.length} rows.`);
});
if (rows.length > body.length)
  caveats.push(`${rows.length - body.length} total row(s) left out of the sums.`);
findings.sort((a, b) => b.strength - a.strength);
// Three findings of different kinds say more than three of one kind.
const chosen = [];
for (const one of [...findings, ...findings])
  if (
    chosen.length < 3 &&
    !chosen.includes(one) &&
    (chosen.length >= new Set(findings.map((row) => row.kind)).size ||
      !chosen.some((row) => row.kind === one.kind))
  )
    chosen.push(one);
say({
  rows: body.length,
  columns: names.map((name, col) => ({ name, kind: kinds[col] })),
  findings: chosen.map(({ strength: _strength, ...one }) => one),
  others: findings
    .filter((one) => !chosen.includes(one))
    .slice(0, 5)
    .map((one) => one.text),
  caveats,
  answer: chosen.length
    ? chosen.map((one, index) => `${index + 1}. ${one.text}`).join(" ")
    : "Nothing in this table stands out: no clear change, no group that dominates, nothing far from the rest.",
});
