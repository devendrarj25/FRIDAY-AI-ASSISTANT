// A pasted table as rows: delimiter found by itself, quoted cells kept whole, Indian and western numbers, dates.
export function parseTable(text) {
  const source = String(text || "")
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n");
  const first = source.split("\n").find((line) => line.trim()) || "";
  const mark = ["\t", ";", "|", ","].reduce(
    (best, one) => (first.split(one).length > first.split(best).length ? one : best),
    ",",
  );
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  const endRow = () => {
    row.push(cell);
    if (row.some((value) => value.trim())) rows.push(row);
    row = [];
    cell = "";
  };
  for (let i = 0; i < source.length; i += 1) {
    const letter = source[i];
    if (quoted) {
      if (letter !== '"') cell += letter;
      else if (source[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else quoted = false;
    } else if (letter === '"' && !cell.trim()) {
      cell = "";
      quoted = true;
    } else if (letter === mark) {
      row.push(cell);
      cell = "";
    } else if (letter === "\n") endRow();
    else cell += letter;
  }
  endRow();
  return { mark, header: rows[0] || [], rows: rows.slice(1) };
}

const PLAIN_NUMBER = /^[-+]?(?:\d+|\d{1,3}(?:,\d{2,3})+)(?:\.\d+)?$/;
/** The number a cell means, or null; `plain` is false when a sheet would keep the cell as text. */
export function numberOf(raw) {
  const text = String(raw ?? "").trim();
  if (!text) return null;
  const bracket = /^\((.+)\)$/.exec(text);
  const core = (bracket ? bracket[1] : text)
    .replace(/^(?:₹|Rs\.?|INR|\$|€|£)\s*/i, "")
    .replace(/\s*(?:\/-|%|₹|Rs\.?|INR)$/i, "")
    .replace(/(?<=\d)[\s\u00a0\u202f](?=\d)/g, "")
    .replace(/\u2212/g, "-")
    .trim();
  if (!PLAIN_NUMBER.test(core)) return null;
  const value = Number(core.replace(/,/g, "")) * (bracket ? -1 : 1);
  return {
    value,
    plain:
      /^[-+]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(String(raw).replace(/^ +| +$/g, "")) &&
      !/^\s|\s$/.test(String(raw)),
  };
}

const MONTHS = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");
const valid = (year, month, day) => {
  const time = Date.UTC(year, month - 1, day);
  const date = new Date(time);
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? time : null;
};
/** A date cell with the form it is written in; day first, as in India, when both readings are possible. */
export function dateOf(raw) {
  const text = String(raw ?? "").trim();
  let match = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(text);
  if (match) {
    const time = valid(+match[1], +match[2], +match[3]);
    return time === null ? null : { time, form: "year first", unsure: false };
  }
  match = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/.exec(text);
  if (match) {
    const year = +match[3] < 100 ? 2000 + +match[3] : +match[3];
    const [a, b] = [+match[1], +match[2]];
    if (a <= 12 && b <= 12) return { time: valid(year, b, a), form: "day first", unsure: a !== b };
    const time = b <= 12 ? valid(year, b, a) : valid(year, a, b);
    return time === null
      ? null
      : { time, form: b <= 12 ? "day first" : "month first", unsure: false };
  }
  match = /^(\d{1,2})[ -]([a-z]{3})[a-z]*[ ,-]+(\d{2}|\d{4})$/i.exec(text);
  const month = match ? MONTHS.indexOf(match[2].toLowerCase()) + 1 : 0;
  if (!month) return null;
  const time = valid(+match[3] < 100 ? 2000 + +match[3] : +match[3], month, +match[1]);
  return time === null ? null : { time, form: "month in words", unsure: false };
}

export const TOTAL =
  /^(?:grand\s*)?(?:sub[\s-]*)?(?:total|sum|kul|jod|योग|कुल|जोड़)\b|^(?:योग|कुल|जोड़)/i;
