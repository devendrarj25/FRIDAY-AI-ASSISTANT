// FRIDAY · tools/documents/spreadsheets · lib/csv
//
// RFC 4180 CSV: quoted fields, doubled quotes, line breaks inside quotes, CRLF or LF, and the delimiter guessed from
// the first line (comma, semicolon or tab). Pure functions.

/** The delimiter the first line uses most (outside quotes). */
function sniff(text) {
  const first = String(text || "").split(/\r?\n/, 1)[0] || "";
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

module.exports = { parse, stringify, sniff };
