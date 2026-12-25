// FRIDAY · tools/documents/format-convert · Format Converter
//
// Data formats in memory (JSON, YAML, TOML, XML, CSV, INI; py/data_convert.py), any document to Markdown
// (markitdown, bundled), documents between formats (Pandoc; Office files and PDF output through LibreOffice),
// Markdown and LaTeX to PDF (Tectonic or LibreOffice) and what a file really is. Converters that are missing answer
// with the Install Manager row to install; nothing is downloaded silently. Folder rules and process runs come from
// electron/toolkit-runtime.cjs; tests pass a stand-in runtime as the third argument.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const detectLib = require("./lib/detect.cjs");

const TITLE = "Format Converter";
const ELECTRON = path.join(__dirname, "..", "..", "..", "electron");
const runtime = () => require(path.join(ELECTRON, "toolkit-runtime.cjs"));
const DATA_SCRIPT = path.join(__dirname, "py", "data_convert.py");
const { decodeText } = require(path.join(ELECTRON, "workspace-file.cjs"));

/** A text file's words, whatever encoding Windows wrote. */
function plainText(abs) {
  const read = decodeText(fs.readFileSync(abs));
  if (!read) throw new Error(`${path.basename(abs)} is not a text file.`);
  return read.text;
}

const MD_SCRIPT = path.join(__dirname, "py", "to_markdown.py");
const MAX_TEXT = 2 * 1024 * 1024;
const MAX_FILE = 100 * 1024 * 1024;

/** Converters and the Install Manager rows that bring them. */
const BINS = {
  pandoc: {
    bin: "pandoc",
    catalogId: "Pandoc",
    does: "documents between Markdown, Word, HTML, ODT, EPUB and RTF",
  },
  soffice: {
    bin: "soffice",
    catalogId: "LibreOffice",
    does: "Office files to PDF and other Office formats",
  },
  tectonic: {
    bin: "tectonic",
    catalogId: "Tectonic",
    does: "LaTeX and Markdown to PDF (downloads its TeX files on first use)",
  },
};
const DATA_EXT = {
  json: "json",
  yaml: "yaml",
  yml: "yaml",
  toml: "toml",
  xml: "xml",
  csv: "csv",
  ini: "ini",
  cfg: "ini",
};
const OUT_EXT = {
  json: "json",
  yaml: "yaml",
  toml: "toml",
  xml: "xml",
  csv: "csv",
  markdown_table: "md",
};
const OFFICE_IN = new Set([
  "doc",
  "docx",
  "odt",
  "rtf",
  "wpd",
  "ppt",
  "pptx",
  "odp",
  "xls",
  "xlsx",
  "ods",
  "pages",
]);
const PANDOC_IN = new Set([
  "md",
  "markdown",
  "txt",
  "html",
  "htm",
  "docx",
  "odt",
  "epub",
  "rtf",
  "tex",
  "rst",
  "org",
  "ipynb",
  "textile",
]);
const PANDOC_OUT = { docx: "docx", html: "html", md: "gfm", odt: "odt", epub: "epub3", rtf: "rtf" };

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
const extOf = (p) =>
  path
    .extname(String(p || ""))
    .slice(1)
    .toLowerCase();

async function present(rt, key) {
  try {
    const found = await rt.which(BINS[key].bin);
    return found && found.present ? found.path || BINS[key].bin : null;
  } catch {
    return null;
  }
}

/** The binary's path, or the Install Manager answer to return. */
async function require_(rt, key) {
  const missing = await rt.need(BINS[key].bin, BINS[key].catalogId);
  if (missing) return { missing };
  // runBin takes the program name and finds it on PATH itself (it refuses a full path).
  return { bin: BINS[key].bin };
}

async function source(rt, c, p) {
  if (!p.path) return { error: "Say which file." };
  const res = await rt.resolveRead(c, String(p.path));
  if (!res || res.ok === false)
    return { error: (res && res.error) || "That file is outside FRIDAY's folders." };
  if (!fs.existsSync(res.path) || !fs.statSync(res.path).isFile())
    return { error: `${p.path} was not found.` };
  if (fs.statSync(res.path).size > MAX_FILE) return { error: "That file is over 100 MB." };
  return { abs: res.path };
}

async function outFile(rt, c, p, src, ext) {
  const res = await rt.outputPath(c, src || "", {
    out: p.out,
    overwrite: p.overwrite,
    suffix: "converted",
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

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "friday-convert-"));
const tail = (res) =>
  String((res && (res.stderr || res.stdout)) || "")
    .trim()
    .split(/\r?\n/)
    .slice(-3)
    .join(" ")
    .slice(0, 400);

/** LibreOffice headless into `dir`, with its own profile so an open LibreOffice never blocks it. */
async function soffice(rt, bin, src, to, dir) {
  const profile = pathToFileURL(path.join(dir, "lo-profile")).href;
  const outDir = path.join(dir, "lo-out");
  fs.mkdirSync(outDir, { recursive: true });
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
  const made = fs.readdirSync(outDir);
  return made.length
    ? { file: path.join(outDir, made[0]) }
    : { error: `LibreOffice could not convert it. ${tail(res)}`.trim() };
}

/**
 * Pandoc in its sandbox (readers and writers touch only the files named here, never a path a document points at).
 * Some Pandoc releases cannot reach their own reference files from the sandbox ("Could not find data file"); only
 * then is the run repeated without it.
 */
async function pandoc(rt, bin, args, cwd) {
  let res = await rt.runBin(bin, ["--sandbox", ...args], { cwd, timeoutMs: 3 * 60000 });
  if (res && res.code !== 0 && /could not find data file/i.test(String(res.stderr || "")))
    res = await rt.runBin(bin, args, { cwd, timeoutMs: 3 * 60000 });
  return res && res.code === 0
    ? { ok: true }
    : { error: `Pandoc could not convert it. ${tail(res)}`.trim() };
}

/* ------------------------------------------------------------------ actions */

async function formats(rt) {
  const converters = [];
  for (const key of Object.keys(BINS)) {
    const at = await present(rt, key);
    converters.push({
      name: BINS[key].catalogId,
      present: Boolean(at),
      does: BINS[key].does,
      ...(at ? {} : { install: "Install Manager" }),
    });
  }
  const py = await rt.runPython(DATA_SCRIPT, { op: "probe" }, { timeoutMs: 30000 });
  const modules = (py && py.modules) || {};
  converters.push(
    {
      name: "Data formats (Python)",
      present: Boolean(py && py.ok && modules.yaml && modules.tomllib),
      does: "JSON, YAML, TOML, XML, CSV and INI",
    },
    {
      name: "markitdown (Python)",
      present: Boolean(modules.markitdown),
      does: "PDF, HTML, CSV and more to Markdown",
    },
  );
  return {
    ok: true,
    converters,
    data: { read: ["json", "yaml", "toml", "xml", "csv", "ini"], write: Object.keys(OUT_EXT) },
    documents: Object.keys(PANDOC_OUT).concat("pdf"),
  };
}

async function data(rt, _c, p) {
  const text = String(p.text ?? "");
  if (!text.trim()) return fail("Give the text to convert.");
  if (Buffer.byteLength(text) > MAX_TEXT)
    return fail("That text is over 2 MB; use data_file for big files.");
  if (p.from === p.to && p.from !== "csv") return fail(`It is already ${p.from}.`);
  return rt.runPython(DATA_SCRIPT, { text, from: p.from, to: p.to }, { timeoutMs: 60000 });
}

async function dataFile(rt, c, p) {
  const src = await source(rt, c, p);
  if (src.error) return fail(src.error);
  const from = p.from || DATA_EXT[extOf(src.abs)];
  if (!from) return fail("Say which format the file is in (json, yaml, toml, xml, csv or ini).");
  if (fs.statSync(src.abs).size > MAX_TEXT * 10) return fail("That file is over 20 MB.");
  const out = await outFile(rt, c, p, src.abs, OUT_EXT[p.to] || "txt");
  if (out.error) return fail(out.error);
  if (p.probe) return { ok: true, probe: true, would: "data_file", out: shown(c, out.abs) };
  const res = await rt.runPython(
    DATA_SCRIPT,
    { text: plainText(src.abs), from, to: p.to },
    { timeoutMs: 120000 },
  );
  if (!res || res.ok === false) return res || fail("The converter gave no answer.");
  await save(out.abs, res.text);
  return { ok: true, file: shown(c, out.abs), from, to: p.to, bytes: Buffer.byteLength(res.text) };
}

/** The most rows of one sheet a Markdown table takes. */
const TABLE_ROWS = 5000;

const mdCell = (value) =>
  String(value == null ? "" : value)
    .replace(/\|/g, "\\|")
    .replace(/\r?\n/g, " ");

/**
 * A Markdown table per sheet of a .xlsx/.xlsm/.csv/.tsv file as `{ markdown, cut }`, or null for any other file (or
 * one that fails). `cut` names the sheets that are longer than a table takes.
 */
function tableMarkdown(abs, ext) {
  try {
    let sheets;
    if (ext === "xlsx" || ext === "xlsm") {
      sheets = require(path.join(ELECTRON, "xlsx-book.cjs")).readWorkbook(fs.readFileSync(abs), {
        maxRows: TABLE_ROWS,
      });
    } else if (ext === "csv" || ext === "tsv") {
      const text = plainText(abs);
      const { rows, truncated } = require(path.join(ELECTRON, "csv-table.cjs")).parse(text, {
        delimiter: ext === "tsv" ? "\t" : null,
        maxRows: TABLE_ROWS,
      });
      sheets = [{ name: path.basename(abs), rows, truncated }];
    } else return null;
    const parts = [];
    for (const sheet of sheets) {
      const rows = (sheet.rows || []).filter(
        (row) => Array.isArray(row) && row.some((cell) => cell != null && cell !== ""),
      );
      if (!rows.length) continue;
      const width = Math.max(...rows.map((row) => row.length));
      const line = (row) =>
        `| ${Array.from({ length: width }, (_, i) => mdCell(row[i])).join(" | ")} |`;
      parts.push(
        [
          sheets.length > 1 || ext.startsWith("xls") ? `## ${sheet.name}\n` : "",
          line(rows[0]),
          `| ${Array.from({ length: width }, () => "---").join(" | ")} |`,
          ...rows.slice(1).map(line),
        ]
          .filter(Boolean)
          .join("\n"),
      );
    }
    return parts.length
      ? {
          markdown: `${parts.join("\n\n")}\n`,
          cut: sheets.filter((sheet) => sheet.truncated).map((sheet) => sheet.name),
        }
      : null;
  } catch {
    return null;
  }
}

async function toMarkdown(rt, c, p) {
  const src = await source(rt, c, p);
  if (src.error) return fail(src.error);
  const ext = extOf(src.abs);
  // Sheets keep their table structure through the Spreadsheets toolkit's own reader (no extra Python package).
  const table = tableMarkdown(src.abs, ext);
  if (table)
    return {
      ok: true,
      engine: "tables",
      markdown: table.markdown.slice(0, 500000),
      chars: table.markdown.length,
      truncated: table.markdown.length > 500000 || table.cut.length > 0,
      file: shown(c, src.abs),
      ...(table.cut.length
        ? {
            note: `Only the first ${TABLE_ROWS.toLocaleString("en-IN")} rows of ${table.cut.map((name) => `“${name}”`).join(" and ")} are in the Markdown; the rows below them were left out.`,
          }
        : {}),
    };
  if (["md", "markdown", "txt"].includes(ext)) {
    // Already text: only the encoding Windows wrote it in is undone.
    const text = plainText(src.abs);
    return {
      ok: true,
      engine: "text",
      markdown: text.slice(0, 500000),
      chars: text.length,
      truncated: text.length > 500000,
      file: shown(c, src.abs),
    };
  }
  const res = await rt.runPython(MD_SCRIPT, { path: src.abs }, { timeoutMs: 120000 });
  if (res && res.ok && String(res.markdown || "").trim())
    return { ...res, file: shown(c, src.abs) };
  const pd = PANDOC_IN.has(ext) && ext !== "md" ? await present(rt, "pandoc") : null;
  if (pd) {
    const dir = tempDir();
    try {
      const out = path.join(dir, "out.md");
      const done = await pandoc(
        rt,
        BINS.pandoc.bin,
        [src.abs, "-t", "gfm", "-o", out],
        path.dirname(src.abs),
      );
      if (done.ok) {
        const markdown = fs.readFileSync(out, "utf8");
        return {
          ok: true,
          engine: "pandoc",
          markdown: markdown.slice(0, 500000),
          chars: markdown.length,
          truncated: markdown.length > 500000,
        };
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  // Last: FRIDAY's own text reader (plain text, no Markdown structure).
  const documents = require(path.join(ELECTRON, "document-extract.cjs"));
  const got = await documents.extractAsync({
    filename: path.basename(src.abs),
    bytes: fs.readFileSync(src.abs),
  });
  const text = String((got && got.text) || "");
  if (text.trim())
    return {
      ok: true,
      engine: "text",
      markdown: text.slice(0, 500000),
      chars: text.length,
      truncated: text.length > 500000,
      note: "Read as plain text: the structure (headings, tables) was not kept.",
    };
  return fail(
    (res && res.error) || (got && got.error) || "I could not read this file as Markdown.",
  );
}

/** An HTML file as Markdown text: Pandoc when present, else markitdown. { text, engine } or { error }. */
async function htmlToMarkdown(rt, htmlAbs, dir) {
  if (await present(rt, "pandoc")) {
    const out = path.join(dir, "from-html.md");
    const done = await pandoc(
      rt,
      BINS.pandoc.bin,
      [htmlAbs, "-f", "html", "-t", "gfm", "-o", out],
      path.dirname(htmlAbs),
    );
    if (done.ok) return { text: fs.readFileSync(out, "utf8"), engine: "pandoc" };
  }
  const res = await rt.runPython(MD_SCRIPT, { path: htmlAbs }, { timeoutMs: 120000 });
  if (res && res.ok && String(res.markdown || "").trim())
    return { text: String(res.markdown), engine: "markitdown" };
  return {
    error: (res && res.error) || "The converted document could not be turned into Markdown.",
  };
}

/** Markdown (a file) to PDF: Tectonic through Pandoc, or Pandoc to HTML then LibreOffice. */
async function mdFileToPdf(rt, c, srcAbs, outAbs, engine) {
  const pd = await require_(rt, "pandoc");
  if (pd.missing) return pd.missing;
  const tectonic = engine !== "soffice" ? await present(rt, "tectonic") : null;
  if (engine === "tectonic" && !tectonic)
    return rt.need(BINS.tectonic.bin, BINS.tectonic.catalogId);
  const dir = tempDir();
  try {
    if (tectonic) {
      const tmpPdf = path.join(dir, "out.pdf");
      const done = await pandoc(
        rt,
        pd.bin,
        [srcAbs, "-o", tmpPdf, `--pdf-engine=${tectonic}`],
        path.dirname(srcAbs),
      );
      if (done.error) return fail(done.error);
      await save(outAbs, fs.readFileSync(tmpPdf));
      return {
        ok: true,
        file: shown(c, outAbs),
        engine: "tectonic",
        note: "Tectonic downloads its TeX files the first time it runs.",
      };
    }
    const lo = await require_(rt, "soffice");
    if (lo.missing) return lo.missing;
    const html = path.join(dir, `${path.basename(outAbs, ".pdf")}.html`);
    const title = path.basename(srcAbs, path.extname(srcAbs));
    const done = await pandoc(
      rt,
      pd.bin,
      [srcAbs, "--standalone", "--metadata", `title=${title}`, "-o", html],
      path.dirname(srcAbs),
    );
    if (done.error) return fail(done.error);
    const conv = await soffice(rt, lo.bin, html, "pdf", dir);
    if (conv.error) return fail(conv.error);
    await save(outAbs, fs.readFileSync(conv.file));
    return { ok: true, file: shown(c, outAbs), engine: "LibreOffice" };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function documentAction(rt, c, p) {
  const src = await source(rt, c, p);
  if (src.error) return fail(src.error);
  const to = String(p.to || "");
  const ext = extOf(src.abs);
  if (ext === to || (to === "md" && ext === "markdown"))
    return fail(`It is already a .${to} file.`);
  const out = await outFile(rt, c, p, src.abs, to);
  if (out.error) return fail(out.error);
  if (p.probe) return { ok: true, probe: true, would: "document", out: shown(c, out.abs) };
  const viaOffice = OFFICE_IN.has(ext) && (to === "pdf" || !PANDOC_IN.has(ext));
  if (viaOffice) {
    const lo = await require_(rt, "soffice");
    if (lo.missing) return lo.missing;
    const dir = tempDir();
    try {
      const conv = await soffice(rt, lo.bin, src.abs, to === "md" ? "html" : to, dir);
      if (conv.error) return fail(conv.error);
      if (to === "md") {
        // LibreOffice writes HTML; Markdown is made from it (Pandoc, else markitdown), never HTML saved as .md.
        const markdown = await htmlToMarkdown(rt, conv.file, dir);
        if (markdown.error) return fail(markdown.error);
        await save(out.abs, markdown.text);
        return { ok: true, file: shown(c, out.abs), engine: `LibreOffice + ${markdown.engine}` };
      }
      await save(out.abs, fs.readFileSync(conv.file));
      return { ok: true, file: shown(c, out.abs), engine: "LibreOffice" };
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  if (!PANDOC_IN.has(ext))
    return fail(`I do not convert .${ext || "?"} files; try to_markdown to read it.`);
  if (to === "pdf") return mdFileToPdf(rt, c, src.abs, out.abs, p.engine);
  const pd = await require_(rt, "pandoc");
  if (pd.missing) return pd.missing;
  const dir = tempDir();
  try {
    const tmp = path.join(dir, `out.${to}`);
    const args = [
      src.abs,
      "-t",
      PANDOC_OUT[to],
      "-o",
      tmp,
      ...(["html", "epub"].includes(to) ? ["--standalone"] : []),
    ];
    if (to === "epub" || to === "html")
      args.push("--metadata", `title=${path.basename(src.abs, path.extname(src.abs))}`);
    const done = await pandoc(rt, pd.bin, args, path.dirname(src.abs));
    if (done.error) return fail(done.error);
    await save(out.abs, fs.readFileSync(tmp));
    return { ok: true, file: shown(c, out.abs), engine: "pandoc" };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function markdownToPdf(rt, c, p) {
  if (!p.out || !/\.pdf$/i.test(String(p.out)))
    return fail("Name the PDF to write, ending in .pdf.");
  const out = await rt.resolveWrite(c, String(p.out));
  if (!out || out.ok === false) return fail((out && out.error) || "FRIDAY may not write there.");
  if (fs.existsSync(out.path) && !p.overwrite) return fail(`${p.out} already exists.`);
  let srcAbs;
  let dir = null;
  if (p.path) {
    const src = await source(rt, c, p);
    if (src.error) return fail(src.error);
    srcAbs = src.abs;
  } else if (String(p.text || "").trim()) {
    if (Buffer.byteLength(String(p.text)) > MAX_TEXT) return fail("That text is over 2 MB.");
    dir = tempDir();
    srcAbs = path.join(dir, `${path.basename(out.path, ".pdf")}.md`);
    fs.writeFileSync(srcAbs, String(p.text));
  } else return fail("Give a Markdown file (path) or the Markdown text.");
  if (p.probe) {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    return { ok: true, probe: true, would: "markdown_to_pdf", out: shown(c, out.path) };
  }
  try {
    return await mdFileToPdf(rt, c, srcAbs, out.path, p.engine);
  } finally {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function texToPdf(rt, c, p) {
  const src = await source(rt, c, p);
  if (src.error) return fail(src.error);
  if (extOf(src.abs) !== "tex") return fail("Give a .tex file.");
  const tex = await require_(rt, "tectonic");
  if (tex.missing) return tex.missing;
  const out = await outFile(rt, c, p, src.abs, "pdf");
  if (out.error) return fail(out.error);
  if (p.probe) return { ok: true, probe: true, would: "tex_to_pdf", out: shown(c, out.abs) };
  const dir = tempDir();
  try {
    const res = await rt.runBin(tex.bin, [src.abs, "--outdir", dir, "--chatter", "minimal"], {
      cwd: path.dirname(src.abs),
      timeoutMs: 10 * 60000,
    });
    const pdf = path.join(dir, `${path.basename(src.abs, ".tex")}.pdf`);
    if (!fs.existsSync(pdf)) return fail(`Tectonic could not compile it. ${tail(res)}`.trim());
    await save(out.abs, fs.readFileSync(pdf));
    return {
      ok: true,
      file: shown(c, out.abs),
      engine: "tectonic",
      note: "Tectonic downloads its TeX files the first time it runs.",
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function detect(rt, c, p) {
  const src = await source(rt, c, p);
  if (src.error) return fail(src.error);
  const fd = fs.openSync(src.abs, "r");
  const head = Buffer.alloc(8192);
  const n = fs.readSync(fd, head, 0, head.length, 0);
  fs.closeSync(fd);
  const bytes = head.subarray(0, n);
  let zipNames = null;
  let zipMimetype = "";
  if (
    bytes.subarray(0, 4).toString("latin1") === "PK\u0003\u0004" &&
    fs.statSync(src.abs).size < MAX_FILE
  ) {
    try {
      // Only the ZIP's directory is read (nothing is inflated), so a ZIP bomb costs nothing here.
      const buf = fs.readFileSync(src.abs);
      const listing = require(path.join(ELECTRON, "xlsx-book.cjs")).zipListing(buf);
      zipNames = listing.map((entry) => entry.name);
      const mime = listing.find((entry) => entry.name === "mimetype" && entry.method === 0);
      if (mime && mime.size <= 200 && mime.offset + 30 <= buf.length) {
        const start =
          mime.offset +
          30 +
          buf.readUInt16LE(mime.offset + 26) +
          buf.readUInt16LE(mime.offset + 28);
        zipMimetype = buf.toString("utf8", start, start + mime.size).trim();
      }
    } catch {
      zipNames = [];
    }
  }
  const found = detectLib.sniff(bytes, { zipNames, zipMimetype });
  const ext = extOf(src.abs);
  const agrees = detectLib.agrees(found.kind, ext);
  return {
    ok: true,
    file: shown(c, src.abs),
    kind: found.kind.replace(/\?$/, ""),
    mime: found.mime,
    extension: ext || null,
    bytes: fs.statSync(src.abs).size,
    matchesExtension: agrees,
    ...(agrees
      ? {}
      : { warning: `The name says .${ext || "(none)"}, but the content is ${found.kind}.` }),
  };
}

const ACTIONS = {
  formats: (rt) => formats(rt),
  data,
  data_file: dataFile,
  to_markdown: toMarkdown,
  document: documentAction,
  markdown_to_pdf: markdownToPdf,
  tex_to_pdf: texToPdf,
  detect,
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

module.exports = { run, actions: Object.keys(ACTIONS), DATA_SCRIPT, MD_SCRIPT };
