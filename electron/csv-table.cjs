// FRIDAY · CSV: the one CSV reader and writer of the main process (documents, the library, Data Toolkit, Spreadsheets).
//
// RFC 4180: quoted fields, doubled quotes, line breaks inside quotes, CRLF or LF, and the delimiter guessed from
// the first line (comma, semicolon or tab). Pure functions.

/** The delimiter the first written line uses most (outside quotes). */
function sniff(text) {
  const first =
    String(text || "")
      .replace(/^\uFEFF?[\r\n]*/, "")
      .split(/\r?\n/, 1)[0] || "";
  let best = ",";
  let most = -1;
  for (const d of [",", ";", "\t", "|"]) {
    let n = 0;
    let quoted = false;
    for (const ch of first) {
      if (ch === '"') quoted = !quoted;
      else if (ch === d && !quoted) n += 1;
    }
    if (n > most) {
      most = n;
      best = d;
    }
  }
  return best;
}

/** CSV text -> rows (arrays of strings). maxRows caps the parse. */
function parse(text, { delimiter = null, maxRows = 1000000 } = {}) {
  const src = String(text || "").replace(/^\uFEFF/, "");
  const d = delimiter || sniff(src);
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        quoted = false;
        i += 1;
        continue;
      }
      field += ch;
      i += 1;
      continue;
    }
    if (ch === '"' && field === "") {
      quoted = true;
      i += 1;
      continue;
    }
    if (ch === d) {
      row.push(field);
      field = "";
      i += 1;
      continue;
    }
    if (ch === "\r" || ch === "\n") {
      row.push(field);
      field = "";
      rows.push(row);
      row = [];
      if (rows.length >= maxRows) return { rows, delimiter: d, truncated: true };
      i += ch === "\r" && src[i + 1] === "\n" ? 2 : 1;
      continue;
    }
    field += ch;
    i += 1;
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return { rows, delimiter: d, truncated: false };
}

/**
 * CSV text -> `{ headers, rows }`: one object per data row, keyed by the header. An unnamed column is `col<n>` and a
 * repeated name gets a number, so no cell is lost. `lowerHeaders` is for code that looks a column up by name.
 */
function records(text, { delimiter = null, lowerHeaders = false } = {}) {
  const table = parse(text, { delimiter }).rows.filter((row) => row.some((v) => v.trim()));
  return fromTable(table, { lowerHeaders });
}

/** A grid whose first row is the header -> `{ headers, rows }` (see `records`). */
function fromTable(table, { lowerHeaders = false } = {}) {
  if (!table.length) return { headers: [], rows: [] };
  const width = table.reduce((most, row) => Math.max(most, row.length), 0);
  const used = new Set();
  const headers = Array.from({ length: width }, (_, i) => {
    const raw = String(table[0][i] ?? "").trim() || `col${i}`;
    const base = lowerHeaders ? raw.toLowerCase() : raw;
    let name = base;
    for (let n = 2; used.has(name); n += 1) name = `${base}_${n}`;
    used.add(name);
    return name;
  });
  const rows = table
    .slice(1)
    .map((row) => Object.fromEntries(headers.map((key, i) => [key, String(row[i] ?? "").trim()])));
  return { headers, rows };
}

function cell(value, d) {
  if (value == null) return "";
  const text = typeof value === "string" ? value : String(value);
  return /["\r\n]/.test(text) || text.includes(d) || /^\s|\s$/.test(text)
    ? `"${text.replace(/"/g, '""')}"`
    : text;
}

/** Rows -> CSV text (CRLF, as RFC 4180 and Excel expect). */
function stringify(rows, { delimiter = "," } = {}) {
  return rows
    .map((r) => (Array.isArray(r) ? r : []).map((v) => cell(v, delimiter)).join(delimiter))
    .join("\r\n");
}

module.exports = { parse, records, fromTable, stringify, sniff };
