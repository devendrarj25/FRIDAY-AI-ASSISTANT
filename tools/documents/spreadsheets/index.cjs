// FRIDAY · tools/documents/spreadsheets · Spreadsheets
//
// Read workbooks and CSV files, describe a column, filter, pivot and spot duplicates (all read-only), and write:
// CSV out, a new .xlsx from CSV, rows appended (with a backup copy first) and LibreOffice conversions. .ods and
// .xls are read through LibreOffice when it is installed. Folder rules and process runs come from
// electron/toolkit-runtime.cjs; tests pass a stand-in runtime as the third argument.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const table = require("./lib/table.cjs");

const TITLE = "Spreadsheets";
const ELECTRON = path.join(__dirname, "..", "..", "..", "electron");
const csv = require(path.join(ELECTRON, "csv-table.cjs"));
const { decodeText, encodeText } = require(path.join(ELECTRON, "workspace-file.cjs"));
const xlsx = require(path.join(ELECTRON, "xlsx-book.cjs"));
const runtime = () => require(path.join(ELECTRON, "toolkit-runtime.cjs"));
const MAX_BYTES = 50 * 1024 * 1024;
const XLSX = /\.(xlsx|xlsm)$/i;
const CSV = /\.(csv|tsv|txt)$/i;
const OFFICE = /\.(ods|xls|xlsb|fods)$/i;

const fail = (error, extra = {}) => ({ ok: false, error, ...extra });
const scope = (params, ctx) => ({
  ...ctx,
  root: params.root || null,
  workspace: params.root || null,
  folders: ctx.folders || (ctx.services && ctx.services.folders) || null,
});
const shown = (c, abs) => {
  if (!c.root) return abs;
  const rel = path.relative(c.root, abs);
  return rel && !rel.startsWith("..") && !path.isAbsolute(rel) ? rel.replace(/\\/g, "/") : abs;
};
const stamp = () => new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);

/* ------------------------------------------------------------------ LibreOffice */

async function office(rt) {
  const missing = await rt.need("soffice", "LibreOffice");
  if (missing) return { missing };
  // runBin takes the program name and finds it on PATH itself (it refuses a full path).
  return { bin: "soffice" };
}

/** LibreOffice headless conversion into a temp folder (with its own profile, so an open LibreOffice never blocks). */
async function sofficeConvert(rt, bin, src, to) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "friday-soffice-"));
  const profile = pathToFileURL(path.join(work, "profile")).href;
  const outDir = path.join(work, "out");
  fs.mkdirSync(outDir);
  const res = await rt.runBin(
    bin,
    [
      `-env:UserInstallation=${profile}`,
      "--headless",
      "--norestore",
      "--convert-to",
      to,
      "--outdir",
      outDir,
      src,
    ],
    { timeoutMs: 3 * 60000 },
  );
  const made = fs.existsSync(outDir) ? fs.readdirSync(outDir) : [];
  if (!made.length) {
    fs.rmSync(work, { recursive: true, force: true });
    const why = String((res && (res.stderr || res.stdout)) || "")
      .trim()
      .slice(-300);
    return { error: `LibreOffice could not convert it${why ? `: ${why}` : "."}` };
  }
  return {
    file: path.join(outDir, made[0]),
    cleanup: () => fs.rmSync(work, { recursive: true, force: true }),
  };
}

/* ------------------------------------------------------------------ load */

async function locate(rt, c, p) {
  if (!p.path) return { error: "Say which spreadsheet." };
  const res = await rt.resolveRead(c, String(p.path));
  if (!res || res.ok === false)
    return { error: (res && res.error) || "That file is outside FRIDAY's folders." };
  if (!fs.existsSync(res.path) || !fs.statSync(res.path).isFile())
    return { error: `${p.path} was not found.` };
  if (fs.statSync(res.path).size > MAX_BYTES) return { error: "That file is over 50 MB." };
  return { abs: res.path };
}

/** { abs, kind, sheets:[{name, rows}], delimiter? } */
async function load(rt, c, p) {
  const at = await locate(rt, c, p);
  if (at.error) return at;
  const { abs } = at;
  if (CSV.test(abs)) {
    const read = decodeText(fs.readFileSync(abs));
    if (!read) return { error: `${p.path} is not a text file, so it cannot be read as CSV.` };
    const parsed = csv.parse(read.text, /\.tsv$/i.test(abs) ? { delimiter: "\t" } : {});
    return {
      abs,
      kind: "csv",
      delimiter: parsed.delimiter,
      sheets: [
        {
          name: path.basename(abs, path.extname(abs)),
          rows: parsed.rows,
          truncated: parsed.truncated,
        },
      ],
    };
  }
  if (XLSX.test(abs)) return { abs, kind: "xlsx", sheets: xlsx.readWorkbook(fs.readFileSync(abs)) };
  if (OFFICE.test(abs)) {
    const lo = await office(rt);
    if (lo.missing) return { result: lo.missing };
    const conv = await sofficeConvert(rt, lo.bin, abs, "xlsx");
    if (conv.error) return conv;
    try {
      return { abs, kind: "office", sheets: xlsx.readWorkbook(fs.readFileSync(conv.file)) };
    } finally {
      conv.cleanup();
    }
  }
  return {
    error: "Spreadsheets reads .xlsx, .xlsm, .csv, .tsv, and .ods or .xls with LibreOffice.",
  };
}

function pick(book, sheet) {
  if (sheet == null || sheet === "") return book.sheets[0] || null;
  const want = String(sheet).trim().toLowerCase();
  return (
    book.sheets.find((s) => s.name.toLowerCase() === want) ||
    (/^\d+$/.test(want) ? book.sheets[Number(want) - 1] : null) ||
    null
  );
}

/** `{ note }` when a sheet is longer than FRIDAY reads, so a total of a part is never taken for the whole. */
function cutNote(...sheets) {
  const cut = sheets.filter((sheet) => sheet.truncated);
  if (!cut.length) return {};
  const parts = cut.map(
    (sheet) => `the first ${sheet.rows.length.toLocaleString("en-IN")} rows of “${sheet.name}”`,
  );
  return {
    note: `Only ${parts.join(" and ")} were read; the rows below them are not in this answer.`,
  };
}

/** Load and pick the sheet: { book, sheet, header, data } or an answer to return. */
async function sheetOf(rt, c, p) {
  const book = await load(rt, c, p);
  if (book.result) return { answer: book.result };
  if (book.error) return { answer: fail(book.error) };
  const sheet = pick(book, p.sheet);
  if (!sheet)
    return {
      answer: fail(`No sheet "${p.sheet}". Sheets: ${book.sheets.map((s) => s.name).join(", ")}.`),
    };
  const header = (sheet.rows[0] || []).map((h, i) =>
    h === "" || h == null ? xlsx.colName(i) : String(h),
  );
  return { book, sheet, header, data: sheet.rows.slice(1) };
}

function column(header, name) {
  const i = table.findColumn(header, name);
  return i < 0 ? { error: `No column "${name}". Columns: ${header.join(", ")}.` } : { index: i };
}

/* ------------------------------------------------------------------ write helpers */

async function outFile(rt, c, p, src, suffix, ext) {
  const res = await rt.outputPath(c, src || "", {
    out: p.out,
    overwrite: p.overwrite,
    suffix,
    ext,
  });
  if (!res || res.ok === false)
    return { error: (res && res.error) || "FRIDAY may not write there." };
  if (src && path.resolve(res.path) === path.resolve(src))
    return { error: "Write the result to a new file, not over the original." };
  return { abs: res.path };
}

async function save(abs, data) {
  const safeWrite = require(path.join(ELECTRON, "safe-write.cjs"));
  await safeWrite.writeFileSafeAsync(abs, data, { keepBackup: false });
}

/* ------------------------------------------------------------------ actions */

async function sheets(rt, c, p) {
  const book = await load(rt, c, p);
  if (book.result) return book.result;
  if (book.error) return fail(book.error);
  return {
    ok: true,
    file: shown(c, book.abs),
    kind: book.kind,
    count: book.sheets.length,
    sheets: book.sheets.map((s) => ({
      name: s.name,
      rows: s.rows.length,
      columns: s.rows.reduce((m, r) => Math.max(m, r.length), 0),
      header: (s.rows[0] || []).slice(0, 50),
      ...(s.truncated ? { truncated: true } : {}),
    })),
    ...cutNote(...book.sheets),
  };
}

async function read(rt, c, p) {
  const got = await sheetOf(rt, c, p);
  if (got.answer) return got.answer;
  const limit = Math.min(5000, Math.max(1, Number(p.limit) || 200));
  if (p.range) {
    let r;
    try {
      r = xlsx.parseRange(p.range);
    } catch (error) {
      return fail(error.message);
    }
    const cells = got.sheet.rows
      .slice(r.r1, r.r2 + 1)
      .slice(0, limit)
      .map((row) =>
        Array.from({ length: r.c2 - r.c1 + 1 }, (_, k) =>
          row[r.c1 + k] === undefined ? "" : row[r.c1 + k],
        ),
      );
    return {
      ok: true,
      sheet: got.sheet.name,
      range: String(p.range).toUpperCase(),
      rows: cells,
      count: cells.length,
      ...cutNote(got.sheet),
    };
  }
  return {
    ok: true,
    sheet: got.sheet.name,
    columns: got.header,
    rows: got.data.slice(0, limit),
    count: Math.min(limit, got.data.length),
    totalRows: got.data.length,
    truncated: got.data.length > limit || Boolean(got.sheet.truncated),
    ...cutNote(got.sheet),
  };
}

async function stats(rt, c, p) {
  const got = await sheetOf(rt, c, p);
  if (got.answer) return got.answer;
  const col = column(got.header, p.column);
  if (col.error) return fail(col.error);
  return {
    ok: true,
    sheet: got.sheet.name,
    column: got.header[col.index],
    ...table.stats(got.data.map((r) => r[col.index])),
    ...cutNote(got.sheet),
  };
}

async function filter(rt, c, p) {
  const got = await sheetOf(rt, c, p);
  if (got.answer) return got.answer;
  const where = p.where || {};
  const col = column(got.header, where.column);
  if (col.error) return fail(col.error);
  const limit = Math.min(5000, Math.max(1, Number(p.limit) || 500));
  const hits = got.data.filter((row) => table.test(row[col.index], where.op, where.value));
  return {
    ok: true,
    sheet: got.sheet.name,
    columns: got.header,
    matched: hits.length,
    rows: hits.slice(0, limit),
    truncated: hits.length > limit || Boolean(got.sheet.truncated),
    ...cutNote(got.sheet),
  };
}

async function pivotAction(rt, c, p) {
  const got = await sheetOf(rt, c, p);
  if (got.answer) return got.answer;
  const key = column(got.header, p.rows);
  if (key.error) return fail(key.error);
  const val = column(got.header, p.values);
  if (val.error) return fail(val.error);
  const agg = p.agg || "sum";
  const out = table.pivot(got.data, key.index, val.index, agg);
  return {
    ok: true,
    sheet: got.sheet.name,
    by: got.header[key.index],
    of: got.header[val.index],
    agg,
    groups: out.length,
    table: out.slice(0, 1000),
    ...cutNote(got.sheet),
  };
}

async function dedupePreview(rt, c, p) {
  const got = await sheetOf(rt, c, p);
  if (got.answer) return got.answer;
  const indices = [];
  for (const name of Array.isArray(p.columns) ? p.columns : []) {
    const col = column(got.header, name);
    if (col.error) return fail(col.error);
    indices.push(col.index);
  }
  const res = table.duplicates(got.data, indices);
  return {
    ok: true,
    sheet: got.sheet.name,
    on: indices.length ? indices.map((i) => got.header[i]) : "all columns",
    duplicateGroups: res.groups.length,
    extraRows: res.extraRows,
    groups: res.groups.slice(0, 100),
    note: ["Preview only: nothing was removed.", cutNote(got.sheet).note].filter(Boolean).join(" "),
  };
}

async function toCsv(rt, c, p) {
  const got = await sheetOf(rt, c, p);
  if (got.answer) return got.answer;
  const slug =
    got.sheet.name
      .replace(/[^\w-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .toLowerCase() || "sheet";
  const out = await outFile(rt, c, p, got.book.abs, slug, "csv");
  if (out.error) return fail(out.error);
  if (p.probe) return { ok: true, probe: true, would: "to_csv", out: shown(c, out.abs) };
  await save(out.abs, `\uFEFF${csv.stringify(got.sheet.rows)}\r\n`);
  return {
    ok: true,
    file: shown(c, out.abs),
    rows: got.sheet.rows.length,
    sheet: got.sheet.name,
    ...cutNote(got.sheet),
  };
}

async function fromCsv(rt, c, p) {
  const text = String(p.csv || "");
  if (!text.trim()) return fail("Give the CSV text to turn into a workbook.");
  if (!p.out || !/\.xlsx$/i.test(String(p.out)))
    return fail("Name the new workbook, ending in .xlsx.");
  const out = await rt.resolveWrite(c, String(p.out));
  if (!out || out.ok === false) return fail((out && out.error) || "FRIDAY may not write there.");
  if (fs.existsSync(out.path) && !p.overwrite) return fail(`${p.out} already exists.`);
  const parsed = csv.parse(text);
  const rows = parsed.rows.map((row, r) => (r === 0 ? row : row.map(xlsx.typed)));
  if (p.probe) return { ok: true, probe: true, would: "from_csv", rows: rows.length };
  await save(
    out.path,
    xlsx.writeWorkbook([{ name: p.sheet || "Sheet1", rows, dates: xlsx.markDates(rows) }]),
  );
  return { ok: true, file: shown(c, out.path), rows: rows.length, columns: (rows[0] || []).length };
}

async function appendRows(rt, c, p) {
  const rows = Array.isArray(p.rows) ? p.rows.filter(Array.isArray) : [];
  if (!rows.length) return fail("Give the rows to add, as lists of cells.");
  if (rows.length > 10000) return fail("Up to 10,000 rows at a time.");
  const at = await locate(rt, c, p);
  if (at.error) return fail(at.error);
  const can = await rt.resolveWrite(c, at.abs);
  if (!can || can.ok === false)
    return fail((can && can.error) || "FRIDAY may not change that file.");
  if (/\.xlsm$/i.test(at.abs))
    return fail("Appending would drop this workbook's macros; open it in Excel instead.");
  if (!CSV.test(at.abs) && !XLSX.test(at.abs))
    return fail("Rows can be added to .csv, .tsv and .xlsx files.");
  if (p.probe) return { ok: true, probe: true, would: "append_rows", rows: rows.length };
  if (CSV.test(at.abs)) {
    const read = decodeText(fs.readFileSync(at.abs));
    if (!read) return fail("That file is not a text file, so rows cannot be added to it.");
    const before = read.text;
    const delimiter = /\.tsv$/i.test(at.abs) ? "\t" : csv.sniff(before);
    const eol = before.includes("\r\n") ? "\r\n" : "\n";
    const lead = before && !/\r?\n$/.test(before) ? eol : "";
    const body = csv.stringify(rows, { delimiter }).split("\r\n").join(eol);
    const next = encodeText(`${before}${lead}${body}${eol}`, read.encoding);
    if (!next)
      return fail(
        "This CSV is saved in an old Windows encoding that has no such letters. Save it as CSV UTF-8 in Excel first.",
      );
    await save(at.abs, next);
    return { ok: true, file: shown(c, at.abs), added: rows.length };
  }
  if (!c.root) return fail("No FRIDAY folder is selected, so there is nowhere to keep the backup.");
  const book = await load(rt, c, p);
  if (book.error) return fail(book.error);
  const sheet = pick(book, p.sheet);
  if (!sheet) return fail(`No sheet "${p.sheet}".`);
  // The workbook is written again from what was read, so a sheet read in part would lose the rest.
  const long = book.sheets.find((s) => s.truncated);
  if (long)
    return fail(
      `The sheet “${long.name}” has more than ${long.rows.length.toLocaleString("en-IN")} rows, so FRIDAY cannot read it whole and adding rows would lose the rest. Nothing was changed; add them in Excel.`,
    );
  const backupDir = path.join(c.root, "backup", "toolkits", "spreadsheets", stamp());
  fs.mkdirSync(backupDir, { recursive: true });
  const backup = path.join(backupDir, path.basename(at.abs));
  fs.copyFileSync(at.abs, backup);
  const from = sheet.rows.length;
  sheet.rows.push(...rows);
  sheet.dates = xlsx.markDates(sheet.rows, { from, like: sheet.dates });
  await save(at.abs, xlsx.writeWorkbook(book.sheets));
  return {
    ok: true,
    file: shown(c, at.abs),
    sheet: sheet.name,
    added: rows.length,
    backup: shown(c, backup),
    note: "Values and dates were kept; other cell formatting, formulas and charts were not. The original is in the backup.",
  };
}

async function convert(rt, c, p) {
  const at = await locate(rt, c, p);
  if (at.error) return fail(at.error);
  const to = String(p.to || "").toLowerCase();
  if (!["xlsx", "csv", "pdf", "ods"].includes(to)) return fail("Convert to xlsx, csv, pdf or ods.");
  if (path.extname(at.abs).slice(1).toLowerCase() === to)
    return fail(`It is already a .${to} file.`);
  const lo = await office(rt);
  if (lo.missing) return lo.missing;
  const out = await outFile(rt, c, p, at.abs, "converted", to);
  if (out.error) return fail(out.error);
  if (p.probe) return { ok: true, probe: true, would: "convert", out: shown(c, out.abs) };
  const conv = await sofficeConvert(rt, lo.bin, at.abs, to);
  if (conv.error) return fail(conv.error);
  try {
    await save(out.abs, fs.readFileSync(conv.file));
  } finally {
    conv.cleanup();
  }
  return {
    ok: true,
    file: shown(c, out.abs),
    bytes: fs.statSync(out.abs).size,
    engine: "LibreOffice",
  };
}

const ACTIONS = {
  sheets,
  read,
  stats,
  filter,
  pivot: pivotAction,
  dedupe_preview: dedupePreview,
  to_csv: toCsv,
  from_csv: fromCsv,
  append_rows: appendRows,
  convert,
};

/** run({ action, ...params }, ctx, deps) — one toolkit, many actions. */
async function run(input = {}, ctx = {}, deps = null) {
  const { action, ...params } = input && typeof input === "object" ? input : {};
  const name = String(action || "");
  if (!Object.prototype.hasOwnProperty.call(ACTIONS, name))
    return fail(`Unknown action "${name}". ${TITLE} actions: ${Object.keys(ACTIONS).join(", ")}.`);
  let rt;
  try {
    rt = deps || runtime();
  } catch {
    return fail("FRIDAY's toolkit runtime is not available.");
  }
  try {
    return await ACTIONS[name](rt, scope(params, ctx || {}), params);
  } catch (error) {
    return fail(String((error && error.message) || error), { action: name });
  }
}

module.exports = { run, actions: Object.keys(ACTIONS) };
