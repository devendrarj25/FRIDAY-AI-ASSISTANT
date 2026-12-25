/**
 * FRIDAY · document extract (main process)
 *
 * Reads CSV (csv-table.cjs), XLSX (xlsx-book.cjs), DOCX and PDFs from real
 * bytes. A PDF is read with PDF Studio's bundled page reader; a scanned one
 * goes on to Tesseract OCR when it is installed (kernel/document_ocr.py), then
 * to the bundled RapidOCR, and only then fails honestly instead of inventing
 * clauses.
 *
 * `extract` is synchronous and a scanned PDF waits for Python (OCR takes up to two minutes), so the main process never calls it
 * for a PDF, an archive or a large office file: `extractAsync` runs those in a worker thread (this same file, started
 * with `workerData`), and the message loop keeps pumping while the OCR runs.
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const zlib = require("node:zlib");
const { isMainThread, Worker, parentPort, workerData } = require("node:worker_threads");
const { execFileSync } = require("node:child_process");
const { resolveManagedPython } = require("./python.cjs");
const fridayPaths = require("./friday-paths.cjs");
const csvTable = require("./csv-table.cjs");

// The kernel folder ships next to app.asar (extraResources), not inside it; Python cannot read a script from an
// archive, so the packaged path comes from resource-paths and the checkout path is only the development fallback.
const OCR_SCRIPT =
  require("./resource-paths.cjs").resolveResourceFile("kernel/document_ocr.py") ||
  path.join(__dirname, "..", "kernel", "document_ocr.py");
/** PDF Studio's Python helper: page text, and OCR with the engine FRIDAY bundles. */
const PDF_HELPER =
  require("./resource-paths.cjs").resolveResourceFile(
    "tools/documents/pdf-studio/py/pdf_tool.py",
  ) || path.join(__dirname, "..", "tools", "documents", "pdf-studio", "py", "pdf_tool.py");
const INVENT_REFUSAL = "I will not invent the missing words.";

function pythonExecutable(workspaceRoot = undefined) {
  const named = process.env.FRIDAY_PYTHON;
  if (named && fs.existsSync(named)) return named;
  const selected =
    workspaceRoot !== undefined ? workspaceRoot : fridayPaths.hasRoot() ? fridayPaths.root() : null;
  if (selected) {
    const workspace = resolveManagedPython(selected);
    if (workspace.exe) return workspace.exe;
  }
  const app = resolveManagedPython(path.join(__dirname, ".."));
  if (app.exe) return app.exe;
  return process.platform === "win32" ? "python" : "python3";
}

function refusePdf(detail) {
  const body = String(detail || "This PDF has no extractable text.")
    .replace(/\s+/g, " ")
    .trim();
  const error = body.endsWith(".") ? `${body} ${INVENT_REFUSAL}` : `${body}. ${INVENT_REFUSAL}`;
  return { text: "", rows: [], error };
}

/** Runs a Python script that prints one JSON line; the last line parsed, or `{ ok:false, failed }`. Never throws. */
function pythonJson(args, { input = "", timeoutMs }) {
  try {
    const stdout = execFileSync(pythonExecutable(), args, {
      encoding: "utf8",
      input,
      timeout: timeoutMs,
      windowsHide: true,
      maxBuffer: 32 * 1024 * 1024,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const line = String(stdout).trim().split(/\n/).filter(Boolean).pop();
    const answer = line ? JSON.parse(line) : null;
    return answer && typeof answer === "object" ? answer : { ok: false, failed: "no answer" };
  } catch (error) {
    return { ok: false, failed: String(error.message || error).slice(0, 240) };
  }
}

/** One request to PDF Studio's helper. */
const pdfHelper = (request, timeoutMs) =>
  pythonJson(["-I", "-X", "utf8", PDF_HELPER], { input: JSON.stringify(request), timeoutMs });

/** The words of a scanned PDF: Tesseract when it is installed (it reads Hindi too), else the bundled RapidOCR. */
function ocrPdf(file) {
  const first = pythonJson([OCR_SCRIPT, file], { timeoutMs: 60_000 });
  const words = tidyOcr(first.text);
  if (first.ok && hasWords(words))
    return {
      text: words,
      rows: [],
      ocr: Boolean(first.ocr),
      engine: first.engine || "tesseract",
    };
  const rapid = pdfHelper({ op: "ocr", path: file, maxPages: 15, budgetSeconds: 60 }, 80_000);
  const text = tidyOcr((rapid.pages || []).map((page) => page.text).join("\n\n"));
  if (!rapid.ok || !hasWords(text))
    return refusePdf(
      first.error ||
        `This PDF has no extractable text and OCR ${first.failed ? `failed (${first.failed})` : "found no words"}`,
    );
  return {
    text,
    rows: [],
    ocr: true,
    engine: rapid.engine,
    pages: rapid.count,
    ...(rapid.truncated ? { truncated: true, pagesRead: rapid.pages.length } : {}),
  };
}

const tidyOcr = (text) =>
  String(text || "")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

/** What this PC can read a PDF with (Doctor and the tests ask). */
function probePdfOcr() {
  const found = pythonJson([OCR_SCRIPT, "--probe"], { timeoutMs: 15_000 });
  const modules = pdfHelper({ op: "probe" }, 15_000).modules || {};
  return {
    ...found,
    ...(found.failed ? { error: found.failed } : {}),
    rapidocr: modules.rapidocr === true,
  };
}

function asBuffer(bytes) {
  if (Buffer.isBuffer(bytes)) return bytes;
  if (bytes instanceof Uint8Array) return Buffer.from(bytes);
  if (typeof bytes === "string") return Buffer.from(bytes, "binary");
  throw new Error("Need file bytes.");
}

/** What one ZIP may inflate to in memory (a docx, xlsx or pptx is far below): a ZIP bomb stops here, not in RAM. */
const UNZIP_MAX_MEMBER_BYTES = 256 * 1024 * 1024;
const UNZIP_MAX_TOTAL_BYTES = 512 * 1024 * 1024;
const ZIP_TOO_LARGE = "The archive expands too far to read safely.";

function unzip(
  bytes,
  { maxMemberBytes = UNZIP_MAX_MEMBER_BYTES, maxTotalBytes = UNZIP_MAX_TOTAL_BYTES } = {},
) {
  const buf = asBuffer(bytes);
  const files = new Map();
  let total = 0;
  const eocd = buf.lastIndexOf(Buffer.from("PK\x05\x06"));
  if (eocd < 0) throw new Error("Not a ZIP archive.");
  const cdOffset = buf.readUInt32LE(eocd + 16);
  const cdEntries = buf.readUInt16LE(eocd + 10);
  let cursor = cdOffset;
  for (let i = 0; i < cdEntries; i += 1) {
    if (buf.toString("binary", cursor, cursor + 4) !== "PK\x01\x02") break;
    const method = buf.readUInt16LE(cursor + 10);
    const compressed = buf.readUInt32LE(cursor + 20);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const localOffset = buf.readUInt32LE(cursor + 42);
    const name = buf.toString("utf8", cursor + 46, cursor + 46 + nameLen);
    cursor += 46 + nameLen + extraLen + commentLen;

    const localNameLen = buf.readUInt16LE(localOffset + 26);
    const localExtra = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtra;
    const packed = buf.subarray(dataStart, dataStart + compressed);
    let data = packed;
    const room = Math.min(maxMemberBytes, maxTotalBytes - total);
    if (room <= 0) throw new Error(ZIP_TOO_LARGE);
    if (method === 8) {
      try {
        data = zlib.inflateRawSync(packed, { maxOutputLength: room });
      } catch (error) {
        if (error instanceof RangeError || error?.code === "ERR_BUFFER_TOO_LARGE")
          throw new Error(ZIP_TOO_LARGE);
        throw error;
      }
    } else if (method !== 0) continue;
    if (data.length > room) throw new Error(ZIP_TOO_LARGE);
    total += data.length;
    files.set(name.replace(/\\/g, "/"), data);
  }
  return files;
}

const MAX_ARCHIVE_MEMBERS = 40;
const MAX_MEMBER_BYTES = 2 * 1024 * 1024;
const MAX_ARCHIVE_BYTES = 8 * 1024 * 1024;
const TEXT_MEMBER =
  /\.(txt|md|markdown|json|jsonc|ya?ml|toml|ini|cfg|conf|env|csv|tsv|log|html?|xml|svg|css|scss|js|jsx|mjs|cjs|ts|tsx|py|rb|go|rs|java|kt|c|h|cpp|hpp|cs|php|sh|bash|ps1|bat|cmd|sql)$/i;
const OFFICE_MEMBER = /\.(pdf|docx|xlsx|xlsm)$/i;

function crc32(buf) {
  let crc = ~0;
  for (let i = 0; i < buf.length; i += 1) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return ~crc >>> 0;
}

/** Store-method ZIP so Chat/Library can pack selected items without a second zipper. */
function packZip(files) {
  const entries = Array.isArray(files) ? files : [];
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const file of entries) {
    const name = Buffer.from(String(file.name || "file.txt").replace(/\\/g, "/"), "utf8");
    const data = Buffer.isBuffer(file.data) ? file.data : Buffer.from(file.data || "");
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.write("PK\x03\x04", 0);
    local.writeUInt16LE(20, 4);
    // The name is UTF-8: without this mark Windows reads a Hindi file name in the old code page.
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(Buffer.concat([local, name, data]));
    const central = Buffer.alloc(46);
    central.write("PK\x01\x02", 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(Buffer.concat([central, name]));
    offset += 30 + name.length + data.length;
  }
  const localBuf = Buffer.concat(locals);
  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.write("PK\x05\x06", 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(localBuf.length, 16);
  return Buffer.concat([localBuf, centralBuf, eocd]);
}

function parseTar(buf) {
  const files = new Map();
  let offset = 0;
  const body = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  while (offset + 512 <= body.length) {
    const block = body.subarray(offset, offset + 512);
    if (block.every((b) => b === 0)) break;
    const name = block.toString("utf8", 0, 100).replace(/\0.*$/, "").trim();
    const sizeStr = block.toString("ascii", 124, 136).replace(/\0.*$/, "").trim();
    const size = Number.parseInt(sizeStr, 8) || 0;
    const typeFlag = String.fromCharCode(block[156] || 0);
    offset += 512;
    if (name && (typeFlag === "0" || typeFlag === "\0")) {
      files.set(name.replace(/\\/g, "/"), Buffer.from(body.subarray(offset, offset + size)));
    }
    offset += Math.ceil(size / 512) * 512;
  }
  return files;
}

function looksLikeZip(buf) {
  return Buffer.isBuffer(buf) && buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b;
}

function memberKind(name) {
  if (TEXT_MEMBER.test(name)) return "text";
  if (OFFICE_MEMBER.test(name)) return "office";
  if (/\.zip$/i.test(name)) return "zip";
  return "binary";
}

function unzipCapped(bytes) {
  const buf = asBuffer(bytes);
  const files = new Map();
  const skipped = [];
  const listing = [];
  const eocd = buf.lastIndexOf(Buffer.from("PK\x05\x06"));
  if (eocd < 0) throw new Error("Not a ZIP archive.");
  const cdOffset = buf.readUInt32LE(eocd + 16);
  const cdEntries = buf.readUInt16LE(eocd + 10);
  let cursor = cdOffset;
  for (let i = 0; i < cdEntries; i += 1) {
    if (buf.toString("binary", cursor, cursor + 4) !== "PK\x01\x02") break;
    const method = buf.readUInt16LE(cursor + 10);
    const compressed = buf.readUInt32LE(cursor + 20);
    const uncompressed = buf.readUInt32LE(cursor + 24);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const localOffset = buf.readUInt32LE(cursor + 42);
    const name = buf.toString("utf8", cursor + 46, cursor + 46 + nameLen).replace(/\\/g, "/");
    cursor += 46 + nameLen + extraLen + commentLen;
    listing.push(name);
    const localNameLen = buf.readUInt16LE(localOffset + 26);
    const localExtra = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtra;
    const packed = buf.subarray(dataStart, dataStart + compressed);
    if (uncompressed === 0xffffffff || uncompressed > MAX_MEMBER_BYTES) {
      skipped.push(`${name}: skipped (member larger than 2 MB)`);
      continue;
    }
    if (compressed > 0 && uncompressed / compressed > 80) {
      skipped.push(`${name}: skipped (zip bomb ratio)`);
      continue;
    }
    let data = packed;
    try {
      if (method === 8) {
        data = zlib.inflateRawSync(packed, { maxOutputLength: MAX_MEMBER_BYTES });
      } else if (method !== 0) {
        skipped.push(`${name}: skipped (unsupported zip method ${method})`);
        continue;
      }
    } catch (error) {
      skipped.push(`${name}: skipped (${String(error.message || error).slice(0, 80)})`);
      continue;
    }
    files.set(name, data);
  }
  return { files, skipped, listing };
}

function extractArchive(bytes, { filename = "archive.zip", nested = 0 } = {}) {
  const name = String(filename || "").toLowerCase();
  const skipped = [];
  const members = [];
  const texts = [];
  let total = 0;
  let map;
  let listing = [];
  try {
    if (name.endsWith(".tar.gz") || name.endsWith(".tgz")) {
      map = parseTar(zlib.gunzipSync(asBuffer(bytes), { maxOutputLength: MAX_ARCHIVE_BYTES }));
      listing = [...map.keys()];
    } else {
      const capped = unzipCapped(bytes);
      map = capped.files;
      listing = capped.listing.length ? capped.listing : [...map.keys()];
      skipped.push(...capped.skipped);
    }
  } catch (error) {
    return {
      kind: name.endsWith(".gz") ? "tar.gz" : "zip",
      text: "",
      rows: [],
      members: [],
      skipped: [String(error.message || error)],
      truncated: false,
      error: `${String(error.message || error)} I will not invent the missing files.`,
    };
  }
  texts.push(
    `Archive ${filename} listing (${listing.length} member(s)): ${listing.slice(0, 40).join(", ") || "(empty)"}`,
  );
  for (const [memberName, data] of map.entries()) {
    if (members.length >= MAX_ARCHIVE_MEMBERS) {
      skipped.push(`${memberName}: skipped (member cap ${MAX_ARCHIVE_MEMBERS})`);
      continue;
    }
    const size = data.length;
    if (size > MAX_MEMBER_BYTES) {
      skipped.push(`${memberName}: skipped (member larger than 2 MB)`);
      members.push({ name: memberName, size, skipped: "too large" });
      continue;
    }
    if (total + size > MAX_ARCHIVE_BYTES) {
      skipped.push(`${memberName}: skipped (archive total cap 8 MB)`);
      members.push({ name: memberName, size, skipped: "archive too large" });
      continue;
    }
    total += size;
    const kind = memberKind(memberName);
    if (kind === "zip") {
      if (nested >= 1) {
        skipped.push(`${memberName}: nested zip beyond one level — skipped`);
        members.push({ name: memberName, size, skipped: "nested zip cap" });
        continue;
      }
      const inner = extractArchive(data, { filename: memberName, nested: nested + 1 });
      members.push({ name: memberName, size });
      if (inner.text) texts.push(`--- nested ${memberName} ---\n${inner.text}`);
      skipped.push(...(inner.skipped || []).map((row) => `${memberName}/${row}`));
      continue;
    }
    if (kind === "binary") {
      members.push({ name: memberName, size, skipped: "binary — listed only" });
      skipped.push(`${memberName}: binary — name/size only`);
      continue;
    }
    members.push({ name: memberName, size });
    if (kind === "office") {
      try {
        const nestedDoc = extract({ filename: memberName, bytes: data });
        if (nestedDoc.error) {
          skipped.push(`${memberName}: ${nestedDoc.error}`);
          texts.push(`FILE: ${memberName}\n  Could not extract: ${nestedDoc.error}`);
        } else {
          texts.push(`FILE: ${memberName}\n--- content ---\n${nestedDoc.text || ""}\n--- end ---`);
        }
      } catch (error) {
        skipped.push(`${memberName}: ${String(error.message || error)}`);
      }
      continue;
    }
    const body = data.toString("utf8");
    texts.push(`FILE: ${memberName}\n--- content ---\n${body}\n--- end ---`);
  }
  const text = texts.join("\n\n");
  const truncated = listing.length > members.length || skipped.length > 0;
  return {
    kind: name.endsWith(".gz") ? "tar.gz" : "zip",
    text,
    rows: [],
    members,
    skipped,
    truncated,
    listing,
    error: text.trim() ? undefined : skipped[0] || "This archive produced no extractable text.",
  };
}

function xmlText(xml, tag) {
  const out = [];
  const re = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, "gi");
  let match;
  while ((match = re.exec(String(xml)))) out.push(match[1].replace(/<[^>]+>/g, ""));
  return out;
}

/** One character by its number; a number that is no character is shown as the replacement mark. */
const character = (point) => (point <= 0x10ffff ? String.fromCodePoint(point) : "\ufffd");

function decodeXml(value) {
  return (
    String(value || "")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&#x([0-9a-f]+);/gi, (_, n) => character(parseInt(n, 16)))
      .replace(/&#(\d+);/g, (_, n) => character(Number(n)))
      // Last, so "&amp;lt;" stays the text "&lt;".
      .replace(/&amp;/g, "&")
  );
}

/** CSV text -> one object per row. Column names keep their case only with `keepHeaders`; ledgers look them up lower-cased. */
function parseCsv(text, { keepHeaders = false, delimiter = null } = {}) {
  return csvTable.records(text, { delimiter, lowerHeaders: !keepHeaders }).rows;
}

/** Every sheet of a workbook: its real names, the first sheet with cells as rows, and all of them as text. */
function parseXlsx(bytes, { keepHeaders = false } = {}) {
  const book = require("./xlsx-book.cjs").readWorkbook(bytes);
  if (!book.length) throw new Error("This workbook has no sheet I can read.");
  const filled = book
    .map((sheet) => ({
      name: sheet.name,
      rows: sheet.rows.filter((row) => row.some((cell) => String(cell).trim())),
    }))
    .filter((sheet) => sheet.rows.length);
  const text = filled
    .map((sheet) => {
      const body = sheet.rows.map((row) => row.join("\t")).join("\n");
      return filled.length > 1 ? `Sheet: ${sheet.name}\n${body}` : body;
    })
    .join("\n\n");
  const { rows } = csvTable.fromTable(filled[0]?.rows || [], { lowerHeaders: !keepHeaders });
  return { sheets: book.map((sheet) => sheet.name), sheet: filled[0]?.name || null, rows, text };
}

/** The words of a Word file with its lines kept: a paragraph or a break is a new line, a table row is tab-separated. */
function parseDocx(bytes) {
  const files = unzip(bytes);
  const doc = files.get("word/document.xml");
  if (!doc) throw new Error("This DOCX has no document.xml.");
  const xml = doc
    .toString("utf8")
    // Tab stops are settings, not tabs, and a fallback repeats the drawing text before it.
    .replace(/<w:tabs>[\s\S]*?<\/w:tabs>/g, "")
    .replace(/<mc:Fallback\b[^>]*>[\s\S]*?<\/mc:Fallback>/g, "");
  const out = [];
  let cells = 0;
  let cellHasText = false;
  const token =
    /<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:(tab|br|cr|noBreakHyphen)\b[^>]*\/?>|<w:p\b[^>]*\/>|<\/w:(p|tc|tr)>|<w:tc\b[^>]*>/g;
  let m;
  while ((m = token.exec(xml))) {
    if (m[1] !== undefined) {
      // A second paragraph in one table cell stays in that cell.
      if (cells && cellHasText && out[out.length - 1] === "") out.push(" ");
      out.push(decodeXml(m[1]));
      if (m[1]) cellHasText = true;
    } else if (m[2]) out.push({ tab: cells ? " " : "\t", noBreakHyphen: "-" }[m[2]] || "\n");
    else if (m[3] === "tc") {
      cells = Math.max(0, cells - 1);
      out.push("\t");
    } else if (m[3] === "tr") out.push("\n");
    else if (m[0].startsWith("<w:tc")) {
      cells += 1;
      cellHasText = false;
    } else out.push(cells ? "" : "\n");
  }
  const text = out
    .join("")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (!text) throw new Error("This DOCX has no extractable text.");
  return { text, rows: [] };
}

/** True when stream-extracted bytes look like language, not image payload. */
function isCleanPdfText(text) {
  const src = String(text || "");
  let printable = 0;
  for (let i = 0; i < src.length; i += 1) {
    const c = src.charCodeAt(i);
    if (c === 9 || c === 10 || c === 13 || (c >= 32 && c <= 126)) printable += 1;
  }
  if (src.length && printable / src.length < 0.92) return false;
  return (src.match(/[A-Za-z]{3,}/g) || []).length >= 2;
}

/** How much page content the in-process reader looks at (it only serves a PC whose Python is not set up). */
const PDF_STREAM_BYTES = 24 * 1024 * 1024;

/** The plain (Tj, TJ) strings of a PDF's content streams: simple PDFs only, in one linear pass. */
function pdfStreamText(buf) {
  const raw = buf.toString("latin1");
  const literal = (body) =>
    body
      .replace(/\\n/g, "\n")
      .replace(/\\([0-7]{1,3})/g, (_, code) => String.fromCharCode(parseInt(code, 8)))
      .replace(/\\(.)/g, "$1");
  const out = [];
  let left = PDF_STREAM_BYTES;
  const stream = /stream\r?\n/g;
  let start;
  while (left > 0 && (start = stream.exec(raw))) {
    const from = start.index + start[0].length;
    const end = raw.indexOf("endstream", from);
    if (end < 0) break;
    stream.lastIndex = end + "endstream".length;
    const blob = buf.subarray(from, end);
    let body = blob;
    try {
      body = zlib.inflateSync(blob, {
        maxOutputLength: left,
        finishFlush: zlib.constants.Z_SYNC_FLUSH,
      });
    } catch {
      /* not deflated, or too large: looked at as it is */
    }
    left -= body.length;
    const page = body.toString("latin1");
    if (!/\bBT\b/.test(page)) continue;
    const op =
      /\[((?:\((?:\\[\s\S]|[^\\()])*\)|[^[\]()])*)\]\s*TJ|\(((?:\\[\s\S]|[^\\()])*)\)\s*(Tj|'|")|\b(?:T[dDm]\b|T\*|ET\b)/g;
    let hit;
    while ((hit = op.exec(page))) {
      if (hit[1] !== undefined) {
        const parts = hit[1].matchAll(/\(((?:\\[\s\S]|[^\\()])*)\)|(-?\d+(?:\.\d+)?)/g);
        for (const part of parts) {
          if (part[1] !== undefined) out.push(literal(part[1]));
          else if (Number(part[2]) < -200) out.push(" ");
        }
      } else if (hit[2] !== undefined) out.push(hit[3] === "Tj" ? "" : "\n", literal(hit[2]));
      else out.push("\n");
    }
  }
  return out
    .join("")
    .replace(/[ \t]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .trim();
}

/** Enough letters or digits (any script) to be the text of a page and not a stray mark. */
const hasWords = (text) => (String(text || "").match(/[\p{L}\p{N}]/gu) || []).length >= 8;

/**
 * A PDF's text: PDF Studio's page reader (pdfium, in FRIDAY's Python), then the plain strings of a simple PDF when that
 * Python is not there, and OCR last, for a scan. It waits for Python, so the main process calls it through `extractAsync`.
 */
function parsePdf(bytes) {
  const buf = asBuffer(bytes);
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "friday-pdf-"));
  const file = path.join(folder, "document.pdf");
  try {
    fs.writeFileSync(file, buf);
    const read = pdfHelper(
      { op: "page_text", path: file, fast: true, maxChars: 2_000_000 },
      40_000,
    );
    if (read.locked)
      return refusePdf("This PDF is password-protected. Unlock it in PDF Studio, then try again.");
    const pages = Array.isArray(read.pages) ? read.pages : [];
    const text = pages
      .map((page) => String(page.text || "").trim())
      .filter(Boolean)
      .join("\n\n");
    if (hasWords(text))
      return {
        text,
        rows: [],
        ocr: false,
        engine: read.engine || "pdfium",
        pages: read.count,
        ...(read.truncated ? { truncated: true } : {}),
      };
    if (!read.ok) {
      const plain = pdfStreamText(buf);
      if (isCleanPdfText(plain)) return { text: plain, rows: [], ocr: false, engine: "pdf-stream" };
      // The page reader ran and could not open the file, so OCR, which needs the same page, cannot either.
      if (!read.failed && !read.needsPython) return refusePdf("This PDF could not be opened");
    }
    const scanned = ocrPdf(file);
    // A page with only a few characters and no readable scan still has those characters.
    return scanned.error && text ? { text, rows: [], ocr: false, engine: read.engine } : scanned;
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

/** Visible text of an HTML or XHTML page. Scripts and styles are not text. */
function htmlText(html) {
  return decodeXml(
    String(html || "")
      .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, " ")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|div|li|tr|h[1-6]|section|article)>/gi, "\n")
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;/g, " "),
  )
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

/** PowerPoint: one block per slide, in slide order. */
function parsePptx(bytes) {
  const files = unzip(bytes);
  const slides = [...files.keys()]
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name))
    .sort((a, b) => Number(a.match(/\d+/g).pop()) - Number(b.match(/\d+/g).pop()));
  if (!slides.length) throw new Error("This PPTX has no slides.");
  const text = slides
    .map((name, index) => {
      const words = xmlText(files.get(name).toString("utf8"), "a:t").map(decodeXml);
      return `Slide ${index + 1}: ${words.join(" ").trim()}`;
    })
    .join("\n")
    .trim();
  return { text, rows: [], slides: slides.length };
}

/** OpenDocument text, sheet, or slides: content.xml paragraphs. */
function parseOpenDocument(bytes) {
  const files = unzip(bytes);
  const content = files.get("content.xml");
  if (!content) throw new Error("This OpenDocument file has no content.xml.");
  const xml = content
    .toString("utf8")
    .replace(/<text:(p|h)\b[^>]*\/>/g, "\n")
    .replace(/<\/text:(p|h)>/g, "\n")
    .replace(/<\/table:table-cell>/g, "\t")
    .replace(/<\/table:table-row>/g, "\n");
  const text = decodeXml(xml.replace(/<[^>]+>/g, ""))
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (!text) throw new Error("This OpenDocument file has no text.");
  return { text, rows: [] };
}

/** EPUB: every XHTML chapter, in archive order. */
function parseEpub(bytes) {
  const files = unzip(bytes);
  const pages = [...files.keys()].filter((name) => /\.(x?html?)$/i.test(name)).sort();
  if (!pages.length) throw new Error("This EPUB has no chapters.");
  const text = pages
    .map((name) => htmlText(files.get(name).toString("utf8")))
    .filter(Boolean)
    .join("\n\n");
  return { text, rows: [] };
}

/** RTF: drop control words and groups, keep the words. */
function parseRtf(bytes) {
  const raw = asBuffer(bytes).toString("latin1");
  const text = raw
    .replace(/\\par[d]?\b/g, "\n")
    .replace(/\\'([0-9a-f]{2})/gi, (_m, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\{\\\*[^{}]*\}/g, "")
    .replace(/\\[a-z]+-?\d* ?/gi, "")
    .replace(/[{}]/g, "")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s+/g, "\n")
    .trim();
  return { text, rows: [] };
}

function decodeMimeBody(body, encoding) {
  const enc = String(encoding || "").toLowerCase();
  if (enc === "base64") return Buffer.from(body.replace(/\s+/g, ""), "base64").toString("utf8");
  if (enc === "quoted-printable") {
    return body
      .replace(/=\r?\n/g, "")
      .replace(/=([0-9A-F]{2})/gi, (_m, hex) => String.fromCharCode(parseInt(hex, 16)));
  }
  return body;
}

/** An .eml message: the main headers and the plain text (or HTML) body. Attachments are not opened. */
function parseEml(bytes) {
  const raw = asBuffer(bytes).toString("utf8").replace(/\r\n/g, "\n");
  const split = raw.indexOf("\n\n");
  const head = split >= 0 ? raw.slice(0, split) : raw;
  const body = split >= 0 ? raw.slice(split + 2) : "";
  const header = (name) => {
    const hit = new RegExp(`^${name}:\\s*(.*(?:\\n[ \\t].*)*)`, "im").exec(head);
    return hit ? hit[1].replace(/\n[ \t]+/g, " ").trim() : "";
  };
  const type = header("Content-Type");
  let text = "";
  const boundary = /boundary="?([^";]+)"?/i.exec(type)?.[1];
  if (boundary) {
    const parts = body.split(`--${boundary}`);
    const pick = (want) =>
      parts.find((part) => new RegExp(`content-type:\\s*${want}`, "i").test(part));
    const part = pick("text/plain") || pick("text/html") || "";
    const gap = part.indexOf("\n\n");
    const partHead = gap >= 0 ? part.slice(0, gap) : "";
    const encoding = /content-transfer-encoding:\s*([\w-]+)/i.exec(partHead)?.[1];
    const decoded = decodeMimeBody(gap >= 0 ? part.slice(gap + 2) : "", encoding);
    text = /content-type:\s*text\/html/i.test(partHead) ? htmlText(decoded) : decoded;
  } else {
    const decoded = decodeMimeBody(body, header("Content-Transfer-Encoding"));
    text = /text\/html/i.test(type) ? htmlText(decoded) : decoded;
  }
  const lines = ["From", "To", "Date", "Subject"]
    .map((name) => (header(name) ? `${name}: ${header(name)}` : ""))
    .filter(Boolean);
  return { text: `${lines.join("\n")}\n\n${text.trim()}`.trim(), rows: [] };
}

/** Plain text, config, and source files read as UTF-8. */
const TEXT_FILE =
  /\.(txt|md|markdown|log|json|jsonl|xml|yaml|yml|toml|ini|cfg|conf|env\.example|js|cjs|mjs|ts|tsx|jsx|py|ps1|bat|cmd|sh|java|kt|c|h|cpp|hpp|cs|go|rs|rb|php|sql|css|scss|svg|srt|vtt)$/i;

function extract({ filename = "", text = "", bytes = null, keepHeaders = false } = {}) {
  const name = String(filename || "").toLowerCase();
  if (text && !bytes) {
    if (/,/.test(text) && /\n/.test(text))
      return { kind: "csv", text, rows: parseCsv(text, { keepHeaders }) };
    return { kind: "text", text: String(text), rows: [] };
  }
  if (!bytes)
    return { kind: "empty", text: "", rows: [], error: "No document bytes or text were given." };
  if (name.endsWith(".csv") || name.endsWith(".tsv")) {
    const body = asBuffer(bytes).toString("utf8");
    const delimiter = name.endsWith(".tsv") ? "\t" : null;
    return { kind: "csv", text: body, rows: parseCsv(body, { keepHeaders, delimiter }) };
  }
  if (name.endsWith(".xlsx") || name.endsWith(".xlsm")) {
    return { kind: "xlsx", ...parseXlsx(bytes, { keepHeaders }) };
  }
  if (name.endsWith(".docx")) return { kind: "docx", ...parseDocx(bytes) };
  if (name.endsWith(".pdf")) return { kind: "pdf", ...parsePdf(bytes) };
  if (name.endsWith(".pptx")) return { kind: "pptx", ...parsePptx(bytes) };
  if (/\.(odt|ods|odp)$/.test(name)) return { kind: "opendocument", ...parseOpenDocument(bytes) };
  if (name.endsWith(".epub")) return { kind: "epub", ...parseEpub(bytes) };
  if (name.endsWith(".rtf")) return { kind: "rtf", ...parseRtf(bytes) };
  if (name.endsWith(".eml")) return { kind: "email", ...parseEml(bytes) };
  if (/\.(html?|xhtml)$/.test(name)) {
    return { kind: "html", text: htmlText(asBuffer(bytes).toString("utf8")), rows: [] };
  }
  if (TEXT_FILE.test(name)) {
    const body = asBuffer(bytes).toString("utf8");
    return { kind: "text", text: body, rows: [] };
  }
  if (name.endsWith(".zip") || name.endsWith(".tar.gz") || name.endsWith(".tgz")) {
    return extractArchive(bytes, { filename: name });
  }
  return {
    kind: "unknown",
    text: "",
    rows: [],
    error: `I do not extract “${name || "this type"}” yet.`,
  };
}

/** The longest a worker may run: the page reader (40 s), Tesseract (60 s) and RapidOCR (80 s) each have their own limit. */
const WORKER_LIMIT_MS = 200_000;

/** An office or e-book file at least this big is unzipped and parsed in the worker too (a large sheet takes seconds). */
const WORKER_BYTES = 512 * 1024;

/**
 * Whether a document is read in a worker thread instead of in place: a PDF (it may wait on OCR for minutes), an archive
 * (its PDFs reach the same OCR), and a large zipped office or e-book file. Small text, CSV and office files stay in
 * place, where a worker would cost more than the read.
 */
function needsWorker(payload = {}) {
  const name = String((payload && payload.filename) || "").toLowerCase();
  if (!payload || !payload.bytes) return false;
  if (name.endsWith(".pdf") || /\.(zip|tar\.gz|tgz)$/.test(name)) return true;
  const size = Number(payload.bytes.length ?? payload.bytes.byteLength ?? 0);
  return /\.(docx|xlsx|xlsm|pptx|odt|ods|odp|epub)$/.test(name) && size >= WORKER_BYTES;
}

/**
 * The same answer as `extract`, without blocking the caller: a PDF, an archive or a large office file (`needsWorker`)
 * is extracted in a worker thread, everything else is cheap and runs in place. Never rejects: a failed worker is an
 * error result.
 */
function extractAsync(payload = {}, { WorkerClass = Worker, limitMs = WORKER_LIMIT_MS } = {}) {
  const name = String((payload && payload.filename) || "").toLowerCase();
  if (!needsWorker(payload || {})) {
    try {
      return Promise.resolve(extract(payload || {}));
    } catch (error) {
      return Promise.resolve({
        kind: "unknown",
        text: "",
        rows: [],
        error: String(error.message || error),
      });
    }
  }
  return new Promise((resolve) => {
    let settled = false;
    let worker = null;
    let timer = null;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try {
        void worker?.terminate();
      } catch {
        /* already gone */
      }
      resolve(result);
    };
    const failed = (detail) =>
      finish(
        name.endsWith(".pdf")
          ? {
              kind: "pdf",
              ...refusePdf(`This PDF has no extractable text and OCR failed (${detail})`),
            }
          : {
              kind: "unknown",
              text: "",
              rows: [],
              error: `The document was not read (${detail}).`,
            },
      );
    try {
      worker = new WorkerClass(__filename, {
        workerData: { fridayDocumentExtract: true, payload },
        env: { ...process.env, FRIDAY_PYTHON: pythonExecutable() },
      });
      worker.once("message", (result) => finish(result));
      worker.once("error", (error) =>
        failed(String((error && error.message) || error).slice(0, 240)),
      );
      worker.once("exit", (code) => failed(`worker exited with ${code}`));
      timer = setTimeout(() => failed("timed out"), limitMs);
      timer.unref?.();
    } catch (error) {
      failed(String((error && error.message) || error).slice(0, 240));
    }
  });
}

if (!isMainThread && workerData && workerData.fridayDocumentExtract) {
  let result;
  try {
    result = extract(workerData.payload || {});
  } catch (error) {
    result = { kind: "unknown", text: "", rows: [], error: String(error.message || error) };
  }
  parentPort.postMessage(result);
}

module.exports = {
  extractAsync,
  needsWorker,
  WORKER_BYTES,
  unzip,
  packZip,
  parseTar,
  extractArchive,
  parseCsv,
  parseXlsx,
  parseDocx,
  parsePdf,
  parsePptx,
  parseOpenDocument,
  parseEpub,
  parseRtf,
  parseEml,
  htmlText,
  extract,
  probePdfOcr,
  pythonExecutable,
};
