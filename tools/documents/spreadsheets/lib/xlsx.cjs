// FRIDAY · tools/documents/spreadsheets · lib/xlsx
//
// Read every sheet of an .xlsx (with its name) through the ZIP reader in electron/document-extract.cjs, and write a
// minimal valid workbook (strings, numbers and booleans, a bold header row, one or more sheets) zipped by the same
// module's packZip. Values only: formulas keep their last computed value, formatting is not carried.

const path = require("node:path");

const ELECTRON = path.join(__dirname, "..", "..", "..", "..", "electron");
const zip = () => require(path.join(ELECTRON, "document-extract.cjs"));

const MAX_ROWS = 200000;
/** A workbook that would inflate past this (all parts together) is refused before anything is inflated. */
const MAX_INFLATED_BYTES = 512 * 1024 * 1024;
const MAX_MEMBER_RATIO = 1000;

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
    if (code[0] === "#")
      return String.fromCodePoint(
        code[1] === "x" || code[1] === "X" ? parseInt(code.slice(2), 16) : Number(code.slice(1)),
      );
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

const runs = (xml) =>
  [...String(xml).matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => decode(m[1])).join("");

/* ------------------------------------------------------------------ read */

function attr(tag, name) {
  const m = tag.match(new RegExp(`\\b${name}="([^"]*)"`));
  return m ? decode(m[1]) : null;
}

/** Every sheet: [{name, rows:[[...]]}]; rows are dense arrays (empty cells are ""). */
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
  const shared = [
    ...text("xl/sharedStrings.xml").matchAll(/<si(?:\s[^>]*)?(?:\/>|>([\s\S]*?)<\/si>)/g),
  ].map((m) => (m[1] == null ? "" : runs(m[1])));
  const sheets = [];
  for (const m of workbook.matchAll(/<sheet\b[^>]*>/g)) {
    const name = attr(m[0], "name") || `Sheet${sheets.length + 1}`;
    const rid = attr(m[0], "r:id");
    const part = rels.get(rid) || `xl/worksheets/sheet${sheets.length + 1}.xml`;
    const xml = text(part.replace(/\/\.\//g, "/"));
    sheets.push({ name, rows: xml ? readSheet(xml, shared, maxRows) : [], truncated: false });
  }
  return sheets;
}

function readSheet(xml, shared, maxRows) {
  const grid = [];
  const rowRe = /<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g;
  let rm;
  let rowAuto = 0;
  while ((rm = rowRe.exec(xml)) && grid.length < maxRows) {
    const rAttr = rm[1].match(/\br="(\d+)"/);
    const r = rAttr ? Number(rAttr[1]) - 1 : rowAuto;
    rowAuto = r + 1;
    const cells = [];
    const body = rm[2] || "";
    const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    let cm;
    let colAuto = 0;
    while ((cm = cellRe.exec(body))) {
      const ref = cm[1].match(/\br="([A-Z]+)\d+"/);
      const c = ref ? colIndex(ref[1]) : colAuto;
      colAuto = c + 1;
      const type = (cm[1].match(/\bt="([^"]+)"/) || [])[1] || "n";
      const inner = cm[2] || "";
      const v = (inner.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
      let value = "";
      if (type === "s") value = shared[Number(v)] ?? "";
      else if (type === "inlineStr") value = runs(inner);
      else if (type === "b") value = v === "1";
      else if (type === "str" || type === "e") value = v != null ? decode(v) : "";
      else if (v != null && v !== "") value = Number.isFinite(Number(v)) ? Number(v) : decode(v);
      cells[c] = value;
    }
    while (grid.length < r) grid.push([]);
    grid[r] = Array.from({ length: cells.length }, (_, i) =>
      cells[i] === undefined ? "" : cells[i],
    );
  }
  // Trailing empty rows say nothing.
  while (grid.length && grid[grid.length - 1].every((v) => v === "")) grid.pop();
  return grid;
}

/* ------------------------------------------------------------------ write */

const SAFE_NAME = (name, i) =>
  String(name || `Sheet${i + 1}`)
    .replace(/[[\]:*?/\\]/g, " ")
    .trim()
    .slice(0, 31) || `Sheet${i + 1}`;

function sheetXml(rows, { header = true } = {}) {
  const out = [];
  rows.forEach((row, r) => {
    const cells = [];
    (Array.isArray(row) ? row : []).forEach((value, c) => {
      if (value === null || value === undefined || value === "") return;
      const ref = `${colName(c)}${r + 1}`;
      const style = header && r === 0 ? ' s="1"' : "";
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

/** [{name, rows}] -> .xlsx bytes. The first row of each sheet is the bold, frozen header. */
function writeWorkbook(sheets, { header = true } = {}) {
  const list = (
    Array.isArray(sheets) && sheets.length ? sheets : [{ name: "Sheet1", rows: [] }]
  ).map((s, i) => ({
    name: SAFE_NAME(s.name, i),
    rows: s.rows || [],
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
        '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>' +
        '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
        '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
        '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
        '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs>' +
        '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
        "</styleSheet>",
    },
    ...list.map((s, i) => ({
      name: `xl/worksheets/sheet${i + 1}.xml`,
      data: sheetXml(s.rows, { header }),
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
  decode,
  zipListing,
  guardZip,
};
