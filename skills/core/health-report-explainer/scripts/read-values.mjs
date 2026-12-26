// Puts each value of a lab report beside the range the report itself prints. It knows no range of its own and names no
// illness: a line without a range is listed as not judged. {"text":"Hemoglobin 10.2 g/dL 13.0 - 17.0\n..."}
import { pasted } from "./pasted.mjs";
import { given as read, say, stop } from "./words.mjs";
const given = read();
const source = String(given.text || pasted(given.prompt)).trim();
if (!source) stop("I need the lines of the report: name, value, unit and the range it prints.");
const N = "\\d+(?:,\\d{2,3})*(?:\\.\\d+)?";
const number = (text) => Number(String(text).replace(/,/g, ""));
const RANGE = [
  [
    new RegExp(`(${N})\\s*(?:-|–|—|to)\\s*(${N})`, "gi"),
    (m) => ({ low: number(m[1]), high: number(m[2]) }),
  ],
  [
    new RegExp(`(?:<=?|≤|up\\s*to|upto|less than|below)\\s*(${N})`, "gi"),
    (m) => ({ low: null, high: number(m[1]) }),
  ],
  [
    new RegExp(`(?:>=?|≥|more than|above|greater than)\\s*(${N})`, "gi"),
    (m) => ({ low: number(m[1]), high: null }),
  ],
];
const rows = [];
const unread = [];
for (const raw of source.split(/\r?\n/)) {
  const line = raw
    .replace(/\t|\|/g, "  ")
    .replace(/\s{3,}/g, "  ")
    .trim();
  if (!line || !/\d/.test(line)) continue;
  // The range is the last one on the line; what stands before it holds the name and the value.
  let range = null;
  for (const [pattern, read] of RANGE) {
    const match = [...line.matchAll(pattern)].at(-1);
    if (match && (!range || match.index + match[0].length > range.end))
      range = { ...read(match), at: match.index, end: match.index + match[0].length };
    if (range && pattern === RANGE[0][0]) break;
  }
  const head = range ? line.slice(0, range.at) : line;
  const value = new RegExp(
    `^(.*?(?:[\\p{L})%]|\\p{L}\\d{1,3}))[\\s:=.*]*(?:\\b([HL])\\b\\s*)?(?<![\\p{L}\\d])([<>]?\\s*${N})\\s*(.*)$`,
    "u",
  ).exec(head.replace(/[(\[]\s*$/, ""));
  if (!value || !/\p{L}[\p{L}\d]/u.test(value[1])) {
    if (range) unread.push(line);
    continue;
  }
  const name = value[1].replace(/[\s:=.*-]+$/, "").trim();
  // An age, a date or a report number is no lab value.
  if (
    /^(?:age|date|sample|report|collected|received|registered|lab\s*(?:no|id)|patient|ref(?:erred)?|mobile|phone|page|uhid|bill)\b/i.test(
      name,
    )
  )
    continue;
  const number_ = number(value[3].replace(/[<>\s]/g, ""));
  const unit = value[4]
    .replace(/\b[HL]\b|high|low|normal/gi, "")
    .replace(/(?:ref(?:erence)?|normal|range|bio(?:logical)?)\b.*$/i, "")
    .replace(/[\s(:[-]+$/, "")
    .trim();
  const low = range?.low ?? null;
  const high = range?.high ?? null;
  const state = !range
    ? "no range printed"
    : low !== null && high !== null && low > high
      ? "range not readable"
      : low !== null && number_ < low
        ? "below"
        : high !== null && number_ > high
          ? "above"
          : "in range";
  const edge = state === "below" ? low : high;
  rows.push({
    test: name,
    value: number_,
    unit,
    range: range
      ? low === null
        ? `up to ${high}`
        : high === null
          ? `from ${low}`
          : `${low} to ${high}`
      : null,
    state,
    ...(state === "below" || state === "above"
      ? { offPercent: edge ? Math.round((Math.abs(number_ - edge) / edge) * 1000) / 10 : null }
      : {}),
  });
}
if (!rows.length)
  stop("I could not read a value in these lines. Paste them as: name, value, unit, range.");
const outside = rows
  .filter((row) => row.offPercent !== undefined)
  .sort((a, b) => (b.offPercent ?? 0) - (a.offPercent ?? 0));
const open = rows.filter((row) => /range/.test(row.state) && row.state !== "in range");
say({
  private: true,
  values: rows,
  outside: outside.map((row) => row.test),
  notJudged: open.map((row) => row.test),
  unread,
  answer: `${rows.length} value${rows.length > 1 ? "s" : ""} read. ${outside.length ? `Outside the report's own range: ${outside.map((row) => `${row.test} ${row.value}${row.unit ? ` ${row.unit}` : ""} (${row.state} ${row.range})`).join(", ")}.` : "None is outside the range the report prints."}${open.length ? ` Not judged, because no range is printed: ${open.map((row) => row.test).join(", ")}.` : ""}${unread.length ? ` ${unread.length} line(s) I could not read.` : ""} This is no diagnosis: ask the doctor who ordered the test.`,
});
