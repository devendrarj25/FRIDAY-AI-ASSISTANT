// FRIDAY · Excel workbooks: the one .xlsx reader and writer (documents, the library, Spreadsheets, Format Converter).
//
// Read every sheet of an .xlsx (with its name) through the ZIP reader in document-extract.cjs, and write a minimal
// valid workbook (strings, numbers, booleans and dates, a bold header row, one or more sheets) zipped by the same
// module's packZip. Values only: formulas keep their last computed value. Excel stores a date as a day count and only
// the cell's number format says so: such a cell is read as ISO text (2026-12-01, 2026-12-01T09:30:00, 09:30) and is
// remembered in the sheet's `dates`, so writing the sheet again makes it a real date cell.

const zip = () => require("./document-extract.cjs");

const MAX_ROWS = 200000;
/** A workbook that would inflate past this (all parts together) is refused before anything is inflated. */
const MAX_INFLATED_BYTES = 512 * 1024 * 1024;
const MAX_MEMBER_RATIO = 1000;
/** Excel's own last column (XFD) and last row; a reference past them is not from a workbook. */
const MAX_COLUMNS = 16384;
const MAX_SHEET_ROW = 1048576;
/** Cells one workbook may take in memory, the empty ones before a value included. */
const MAX_CELLS = 20_000_000;

/* ------------------------------------------------------------------ zip listing */

/**
 * The ZIP central directory only (nothing is inflated): [{name, method, compressed, size, offset}]. It lets a
 * reader refuse a ZIP bomb before inflating it, and lets Format Converter name a ZIP's parts.
 */
function zipListing(bytes) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  const eocd = buf.lastIndexOf(Buffer.from("PK\x05\x06"));
  if (eocd < 0 || eocd + 22 > buf.length) throw new Error("Not a ZIP archive.");
  const entries = buf.readUInt16LE(eocd + 10);
  let cursor = buf.readUInt32LE(eocd + 16);
  const out = [];
  for (let i = 0; i < entries && cursor + 46 <= buf.length; i += 1) {
    if (buf.readUInt32LE(cursor) !== 0x02014b50) break;
    const nameLen = buf.readUInt16LE(cursor + 28);
    out.push({
      name: buf.toString("utf8", cursor + 46, cursor + 46 + nameLen).replace(/\\/g, "/"),
      method: buf.readUInt16LE(cursor + 10),
      compressed: buf.readUInt32LE(cursor + 20),
      size: buf.readUInt32LE(cursor + 24),
      offset: buf.readUInt32LE(cursor + 42),
    });
    cursor += 46 + nameLen + buf.readUInt16LE(cursor + 30) + buf.readUInt16LE(cursor + 32);
  }
  return out;
}

/** Throws when the parts would inflate past the cap, or one part is a bomb (a ratio no real workbook has). */
function guardZip(bytes) {
  let total = 0;
  for (const entry of zipListing(bytes)) {
    if (entry.size === 0xffffffff)
      throw new Error("This workbook uses ZIP64, which FRIDAY does not read.");
    total += entry.size;
    if (
      entry.compressed > 0 &&
      entry.size > 10 * 1024 * 1024 &&
      entry.size / entry.compressed > MAX_MEMBER_RATIO
    )
      throw new Error(
        "This file inflates far beyond its size (a ZIP bomb), so FRIDAY does not open it.",
      );
  }
  if (total > MAX_INFLATED_BYTES)
    throw new Error("This workbook would inflate past 512 MB, so FRIDAY does not open it.");
}

/* ------------------------------------------------------------------ cells */

/** "A" -> 0, "AB" -> 27. */
function colIndex(letters) {
  let n = 0;
  for (const ch of String(letters).toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

/** 0 -> "A", 27 -> "AB". */
function colName(index) {
  let n = index + 1;
  let out = "";
  while (n > 0) {
    const r = (n - 1) % 26;
    out = String.fromCharCode(65 + r) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

/** "B2:D10" -> {c1:1, r1:1, c2:3, r2:9} (0-based, inclusive); "B2" is one cell. */
function parseRange(spec) {
  const m = String(spec || "")
    .trim()
    .toUpperCase()
    .match(/^([A-Z]{1,3})(\d+)(?::([A-Z]{1,3})(\d+))?$/);
  if (!m) throw new Error(`"${spec}" is not a range (use A1:F50).`);
  const c1 = colIndex(m[1]);
  const r1 = Number(m[2]) - 1;
  const c2 = m[3] ? colIndex(m[3]) : c1;
  const r2 = m[4] ? Number(m[4]) - 1 : r1;
  if (r1 < 0 || r2 < r1 || c2 < c1) throw new Error(`"${spec}" is not a forward range.`);
  return { c1, r1, c2, r2 };
}

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
function decode(text) {
  return String(text).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, code) => {
    if (code[0] === "#") {
      const point =
        code[1] === "x" || code[1] === "X" ? parseInt(code.slice(2), 16) : Number(code.slice(1));
      return point <= 0x10ffff ? String.fromCodePoint(point) : "\ufffd";
    }
    return ENTITIES[code.toLowerCase()] ?? all;
  });
}

function encode(text) {
  return String(text)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/* ------------------------------------------------------------------ dates */

const DAY_S = 86400;
const pad = (n, width = 2) => String(n).padStart(width, "0");
/** Built-in number formats that show a date or a time (ECMA-376 18.8.30, with the East Asian ones). */
const TIME_FORMATS = new Set([18, 19, 20, 21, 32, 33, 34, 35, 45, 46, 47, 55, 56]);
const DATE_FORMATS = new Set([
  14, 15, 16, 17, 22, 27, 28, 29, 30, 31, 36, 50, 51, 52, 53, 54, 57, 58,
]);

/** What a number format shows: "date", "time", "elapsed" ([h]:mm counts past 24 hours), or "" for a plain number. */
function formatKind(id, code) {
  if (code == null) {
    if (id === 46) return "elapsed";
    return DATE_FORMATS.has(id) ? "date" : TIME_FORMATS.has(id) ? "time" : "";
  }
  if (/^general$/i.test(code)) return "";
  const elapsed = /\[(h+|m+|s+)\]/i.test(code);
  // Quoted text, escaped and padded characters, colours, conditions and locales are not date letters.
  const bare = code
    .replace(/"[^"]*"|\\.|[_*]./g, "")
    .replace(/\[(?!h+\]|m+\]|s+\])[^\]]*\]/gi, "")
    .split(";")[0]
    .toLowerCase();
  if (elapsed) return "elapsed";
  if (/[yd]/.test(bare)) return "date";
  if (/[hs]/.test(bare)) return "time";
  return /m/.test(bare) ? "date" : "";
}

/** xl/styles.xml -> for each cell style index, what its number format shows. */
function styleKinds(xml) {
  const codes = new Map();
  for (const m of xml.matchAll(/<numFmt\b[^>]*>/g))
    codes.set(Number(attr(m[0], "numFmtId")), attr(m[0], "formatCode") || "");
  const block = (xml.match(/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/) || [])[1] || "";
  return [...block.matchAll(/<xf\b[^>]*>/g)].map((m) => {
    const id = Number(attr(m[0], "numFmtId") || 0);
    return formatKind(id, codes.has(id) ? codes.get(id) : null);
  });
}

/** An Excel day count as ISO text, or null when it is not a date Excel can show. */
function serialToIso(serial, kind, date1904 = false) {
  if (!Number.isFinite(serial) || serial < 0 || serial >= 2958466) return null;
  let days = Math.floor(serial);
  let seconds = Math.round((serial - days) * DAY_S);
  if (seconds === DAY_S) {
    days += 1;
    seconds = 0;
  }
  const clock = (hours) => {
    const s = seconds % 60;
    return `${pad(hours)}:${pad(Math.floor(seconds / 60) % 60)}${s ? `:${pad(s)}` : ""}`;
  };
  const hours = Math.floor(seconds / 3600);
  if (kind === "elapsed") return clock(days * 24 + hours);
  if (days === 0 && !date1904) return kind === "time" || seconds ? clock(hours) : null;
  // The 1900 calendar has a 29 February that never was, so the count is one short before 1 March 1900.
  const epoch = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, days < 60 ? 31 : 30);
  const day = new Date(epoch + days * DAY_S * 1000).toISOString().slice(0, 10);
  if (!seconds) return day;
  return `${day}T${pad(hours)}:${pad(Math.floor(seconds / 60) % 60)}:${pad(seconds % 60)}`;
}

/** ISO text -> `{ serial, kind }` in the 1900 calendar, or null when it is not exactly a date, a date-time or a time. */
function isoToSerial(value) {
  const text = typeof value === "string" ? value.trim() : "";
  const time = text.match(/^(\d{1,5}):([0-5]\d)(?::([0-5]\d))?$/);
  if (time) {
    const seconds = Number(time[1]) * 3600 + Number(time[2]) * 60 + Number(time[3] || 0);
    return { serial: seconds / DAY_S, kind: Number(time[1]) < 24 ? "time" : "elapsed" };
  }
  const m = text.match(
    /^(\d{4})-(\d{2})-(\d{2})(?:[T ]([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?)?$/,
  );
  if (!m) return null;
  const at = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (new Date(at).toISOString().slice(0, 10) !== text.slice(0, 10)) return null;
  let days = Math.round((at - Date.UTC(1899, 11, 30)) / (DAY_S * 1000));
  if (days < 61) days -= 1;
  if (days < 1) return null;
  const seconds = Number(m[4] || 0) * 3600 + Number(m[5] || 0) * 60 + Number(m[6] || 0);
  return { serial: days + seconds / DAY_S, kind: m[4] ? "datetime" : "date" };
}

const cellKey = (row, column) => `${row},${column}`;

/**
 * Marks the date cells of `rows` from row `from` on (a full date only: a bare "09:30" may be a score or a ratio).
 * With `like`, only in the columns that already hold dates there, times included.
 */
function markDates(rows, { from = 1, like = null } = {}) {
  const dates = new Set(like || []);
  const columns = like ? new Set([...like].map((key) => Number(key.split(",")[1]))) : null;
  for (let r = from; r < rows.length; r += 1)
    (rows[r] || []).forEach((value, c) => {
      if (columns && !columns.has(c)) return;
      const hit = isoToSerial(value);
      if (hit && (columns || hit.kind === "date" || hit.kind === "datetime"))
        dates.add(cellKey(r, c));
    });
  return dates;
}

/**
 * Every `<tag …>inner</tag>` and `<tag …/>` of the text in order, as `{ attrs, inner }` (`inner` is null for the short
 * form). One pass: an element that is never closed ends the search, so a broken file cannot make it slow.
 */
function* elements(xml, tag) {
  const open = `<${tag}`;
  const close = `</${tag}>`;
  let at = 0;
  while ((at = xml.indexOf(open, at)) >= 0) {
    const after = at + open.length;
    if (!/[\s/>]/.test(xml[after] || "")) {
      at = after;
      continue;
    }
    const end = xml.indexOf(">", after);
    if (end < 0) return;
    if (xml[end - 1] === "/") {
      yield { attrs: xml.slice(after, end - 1), inner: null };
      at = end + 1;
      continue;
    }
    const shut = xml.indexOf(close, end);
    if (shut < 0) return;
    yield { attrs: xml.slice(after, end), inner: xml.slice(end + 1, shut) };
    at = shut + close.length;
  }
}

const runs = (xml) => [...elements(String(xml), "t")].map((t) => decode(t.inner ?? "")).join("");

/* ------------------------------------------------------------------ read */

function attr(tag, name) {
  const m = tag.match(new RegExp(`\\b${name}="([^"]*)"`));
  return m ? decode(m[1]) : null;
}

/**
 * Every sheet: [{name, rows:[[...]], dates}]; rows are dense arrays (empty cells are ""), `dates` holds the "row,column"
 * of each cell Excel keeps as a date. `truncated` says rows past `maxRows` were left out.
 */
function readWorkbook(bytes, { maxRows = MAX_ROWS } = {}) {
  guardZip(bytes);
  const files = zip().unzip(bytes);
  const text = (name) => (files.get(name) ? files.get(name).toString("utf8") : "");
  const workbook = text("xl/workbook.xml");
  if (!workbook) throw new Error("This is not an .xlsx workbook.");
  const rels = new Map();
  for (const m of text("xl/_rels/workbook.xml.rels").matchAll(/<Relationship\b[^>]*>/g)) {
    const target = attr(m[0], "Target") || "";
    rels.set(attr(m[0], "Id"), target.startsWith("/") ? target.slice(1) : `xl/${target}`);
  }
  // An empty string can be written as <si/>; it still holds its place in the table.
  const shared = [...elements(text("xl/sharedStrings.xml"), "si")].map((si) =>
    si.inner == null ? "" : runs(si.inner),
  );
  const styles = {
    kinds: styleKinds(text("xl/styles.xml")),
    date1904: /<workbookPr\b[^>]*\bdate1904="(1|true)"/.test(workbook),
  };
  const sheets = [];
  const room = { cells: MAX_CELLS };
  for (const m of workbook.matchAll(/<sheet\b[^>]*>/g)) {
    const name = attr(m[0], "name") || `Sheet${sheets.length + 1}`;
    const rid = attr(m[0], "r:id");
    const part = rels.get(rid) || `xl/worksheets/sheet${sheets.length + 1}.xml`;
    const xml = text(part.replace(/\/\.\//g, "/"));
    const dates = new Set();
    const { rows, truncated } = readSheet(xml, shared, maxRows, styles, dates, room);
    sheets.push({ name, rows, dates, truncated });
  }
  return sheets;
}

function readSheet(xml, shared, maxRows, styles, dates, room) {
  const grid = [];
  let truncated = false;
  let rowAuto = 0;
  for (const row of elements(xml, "row")) {
    const rAttr = row.attrs.match(/\br="(\d+)"/);
    const r = rAttr ? Number(rAttr[1]) - 1 : rowAuto;
    rowAuto = r + 1;
    if (r < 0 || r >= MAX_SHEET_ROW)
      throw new Error("A row number in this workbook is not one Excel can have, so it is damaged.");
    if (r >= maxRows) {
      truncated ||= /<(?:v|t)[\s>]/.test(row.inner || "");
      continue;
    }
    const cells = [];
    let colAuto = 0;
    for (const cell of elements(row.inner || "", "c")) {
      const ref = cell.attrs.match(/\br="([A-Z]+)\d+"/);
      const c = ref ? colIndex(ref[1]) : colAuto;
      if (c >= MAX_COLUMNS)
        throw new Error(
          "A column in this workbook is past the last one Excel has, so it is damaged.",
        );
      colAuto = c + 1;
      const type = (cell.attrs.match(/\bt="([^"]+)"/) || [])[1] || "n";
      const inner = cell.inner || "";
      const v = (inner.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
      let value = "";
      if (type === "s") value = shared[Number(v)] ?? "";
      else if (type === "inlineStr") value = runs(inner);
      else if (type === "b") value = v === "1";
      else if (type === "str" || type === "e") value = v != null ? decode(v) : "";
      else if (v != null && v !== "") {
        value = Number.isFinite(Number(v)) ? Number(v) : decode(v);
        const kind = styles.kinds[Number((cell.attrs.match(/\bs="(\d+)"/) || [])[1] || 0)];
        const iso = kind ? serialToIso(Number(v), kind, styles.date1904) : null;
        if (iso) {
          value = iso;
          dates.add(cellKey(r, c));
        }
      }
      cells[c] = value;
    }
    // Styled but empty cells out to the last column are not data.
    if (cells.length > 256)
      while (cells.length && (cells[cells.length - 1] ?? "") === "") cells.pop();
    room.cells -= cells.length;
    if (room.cells < 0)
      throw new Error("This workbook has more cells than FRIDAY can hold in memory.");
    while (grid.length < r) grid.push([]);
    grid[r] = Array.from({ length: cells.length }, (_, i) =>
      cells[i] === undefined ? "" : cells[i],
    );
  }
  // Trailing empty rows say nothing.
  while (grid.length && grid[grid.length - 1].every((v) => v === "")) grid.pop();
  return { rows: grid, truncated };
}

/* ------------------------------------------------------------------ write */

const SAFE_NAME = (name, i) =>
  String(name || `Sheet${i + 1}`)
    .replace(/[[\]:*?/\\]/g, " ")
    .trim()
    .slice(0, 31) || `Sheet${i + 1}`;

/** The cell styles writeWorkbook declares after the plain and the bold header one. */
const DATE_STYLES = { date: 2, datetime: 3, time: 4, elapsed: 5 };

function sheetXml(rows, { header = true, dates = null } = {}) {
  const out = [];
  rows.forEach((row, r) => {
    const cells = [];
    (Array.isArray(row) ? row : []).forEach((value, c) => {
      if (value === null || value === undefined || value === "") return;
      const ref = `${colName(c)}${r + 1}`;
      const style = header && r === 0 ? ' s="1"' : "";
      const date = dates && dates.has(cellKey(r, c)) ? isoToSerial(value) : null;
      if (date) {
        cells.push(`<c r="${ref}" s="${DATE_STYLES[date.kind]}"><v>${date.serial}</v></c>`);
        return;
      }
      if (typeof value === "number" && Number.isFinite(value))
        cells.push(`<c r="${ref}"${style}><v>${value}</v></c>`);
      else if (typeof value === "boolean")
        cells.push(`<c r="${ref}"${style} t="b"><v>${value ? 1 : 0}</v></c>`);
      else
        cells.push(
          `<c r="${ref}"${style} t="inlineStr"><is><t xml:space="preserve">${encode(value)}</t></is></c>`,
        );
    });
    out.push(`<row r="${r + 1}">${cells.join("")}</row>`);
  });
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    (header && rows.length
      ? '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>'
      : "") +
    `<sheetData>${out.join("")}</sheetData></worksheet>`
  );
}

/** [{name, rows, dates?}] -> .xlsx bytes. A cell named in `dates` is written as a real date. The first row of each sheet is the bold, frozen header. */
function writeWorkbook(sheets, { header = true } = {}) {
  const list = (
    Array.isArray(sheets) && sheets.length ? sheets : [{ name: "Sheet1", rows: [] }]
  ).map((s, i) => ({
    name: SAFE_NAME(s.name, i),
    rows: s.rows || [],
    dates: s.dates || null,
  }));
  const seen = new Set();
  for (const s of list) {
    let name = s.name;
    let n = 2;
    while (seen.has(name.toLowerCase())) name = `${s.name.slice(0, 28)} ${n++}`;
    seen.add(name.toLowerCase());
    s.name = name;
  }
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  const files = [
    {
      name: "[Content_Types].xml",
      data:
        `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
        list
          .map(
            (_, i) =>
              `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
          )
          .join("") +
        "</Types>",
    },
    {
      name: "_rels/.rels",
      data:
        `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
        "</Relationships>",
    },
    {
      name: "xl/workbook.xml",
      data:
        `${head}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>` +
        list
          .map((s, i) => `<sheet name="${encode(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
          .join("") +
        "</sheets></workbook>",
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      data:
        `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
        list
          .map(
            (_, i) =>
              `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`,
          )
          .join("") +
        `<Relationship Id="rId${list.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
        "</Relationships>",
    },
    {
      name: "xl/styles.xml",
      data:
        `${head}<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
        '<numFmts count="4"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd"/><numFmt numFmtId="165" formatCode="yyyy\\-mm\\-dd\\ hh:mm:ss"/><numFmt numFmtId="166" formatCode="hh:mm:ss"/><numFmt numFmtId="167" formatCode="[h]:mm:ss"/></numFmts>' +
        '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>' +
        '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
        '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
        '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
        '<cellXfs count="6"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>' +
        [164, 165, 166, 167]
          .map(
            (id) =>
              `<xf numFmtId="${id}" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>`,
          )
          .join("") +
        "</cellXfs>" +
        '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
        "</styleSheet>",
    },
    ...list.map((s, i) => ({
      name: `xl/worksheets/sheet${i + 1}.xml`,
      data: sheetXml(s.rows, { header, dates: s.dates }),
    })),
  ];
  return zip().packZip(files.map((f) => ({ name: f.name, data: Buffer.from(f.data, "utf8") })));
}

/** A CSV cell as a number when it is plainly one ("007" and "1e5" stay text, so IDs and codes keep their form). */
function typed(value) {
  if (typeof value !== "string") return value;
  const t = value.trim();
  if (/^-?(0|[1-9]\d{0,14})(\.\d+)?$/.test(t)) return Number(t);
  if (/^(true|false)$/i.test(t)) return t.toLowerCase() === "true";
  return value;
}

module.exports = {
  readWorkbook,
  writeWorkbook,
  parseRange,
  colIndex,
  colName,
  typed,
  markDates,
  serialToIso,
  isoToSerial,
  decode,
  zipListing,
  guardZip,
};
