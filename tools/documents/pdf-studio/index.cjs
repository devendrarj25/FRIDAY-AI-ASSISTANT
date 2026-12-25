// FRIDAY · tools/documents/pdf-studio · PDF Studio
//
// Read, OCR, merge, split, render, rotate, extract, reorder, compress, watermark, protect and unlock PDFs. qpdf (Install Manager)
// does the page surgery and encryption when present; the bundled pypdfium2 merges, splits, and does rotate, extract,
// reorder, watermark and unlock without it (py/pdf_tool.py). Folder rules and process runs come from electron/toolkit-runtime.cjs; tests pass a stand-in runtime as the third argument.

const fs = require("node:fs");
const path = require("node:path");
const pages = require("./lib/page-range.cjs");
const qpdf = require("./lib/qpdf.cjs");

const TITLE = "PDF Studio";
const ELECTRON = path.join(__dirname, "..", "..", "..", "electron");
const runtime = () => require(path.join(ELECTRON, "toolkit-runtime.cjs"));
const SCRIPT = path.join(__dirname, "py", "pdf_tool.py");
const MAX_OCR_BYTES = 80 * 1024 * 1024;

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

async function source(rt, c, p) {
  if (!p.path) return { error: "Say which PDF." };
  const res = await rt.resolveRead(c, String(p.path));
  if (!res || res.ok === false)
    return { error: (res && res.error) || "That file is outside FRIDAY's folders." };
  if (!fs.existsSync(res.path) || !fs.statSync(res.path).isFile())
    return { error: `${p.path} was not found.` };
  if (!/\.pdf$/i.test(res.path)) return { error: `${p.path} is not a .pdf file.` };
  return { abs: res.path };
}

/** The output file: the runtime's outputPath (beside the input as "<name>-<suffix>.pdf" unless `out` is given). */
async function target(rt, c, p, src, suffix) {
  const res = await rt.outputPath(c, src, {
    out: p.out,
    overwrite: p.overwrite,
    suffix,
    ext: "pdf",
  });
  if (!res || res.ok === false)
    return { error: (res && res.error) || "FRIDAY may not write there." };
  if (path.resolve(res.path) === path.resolve(src))
    return { error: "Write the result to a new file, not over the original." };
  return { abs: res.path };
}

function segmentsOf(spec) {
  try {
    return { segments: pages.parse(spec) };
  } catch (error) {
    return { error: error.message };
  }
}

async function hasQpdf(rt) {
  try {
    const found = await rt.which("qpdf");
    return Boolean(found && found.present);
  } catch {
    return false;
  }
}

async function runQpdf(rt, args, { secret = false } = {}) {
  let file = null;
  try {
    if (secret) file = qpdf.argFile(args);
    const res = await rt.runBin("qpdf", file ? file.args : args, { timeoutMs: 5 * 60000 });
    if (res && qpdf.succeeded(res.code)) return { ok: true, warnings: res.code === 3 };
    const detail = String((res && res.stderr) || "qpdf did not finish")
      .trim()
      .split(/\r?\n/)
      .slice(-2)
      .join(" ");
    return { ok: false, error: `qpdf: ${detail.slice(0, 300)}` };
  } finally {
    if (file) file.cleanup();
  }
}

const python = (rt, payload, timeoutMs = 5 * 60000) => rt.runPython(SCRIPT, payload, { timeoutMs });

const written = (c, abs, extra = {}) => {
  let bytes = null;
  try {
    bytes = fs.statSync(abs).size;
  } catch {
    /* reported below */
  }
  return bytes == null
    ? fail("The result file was not written.")
    : { ok: true, file: shown(c, abs), bytes, ...extra };
};

/* ------------------------------------------------------------------ actions */

async function info(rt, c, p) {
  const src = await source(rt, c, p);
  if (src.error) return fail(src.error);
  const res = await python(rt, { op: "info", path: src.abs }, 60000);
  if (!res || res.ok === false) return res || fail("PDF Studio's helper gave no answer.");
  return {
    ...res,
    file: shown(c, src.abs),
  };
}

async function pageText(rt, c, p) {
  const src = await source(rt, c, p);
  if (src.error) return fail(src.error);
  const seg = segmentsOf(p.pages);
  if (seg.error) return fail(seg.error);
  return python(rt, { op: "page_text", path: src.abs, segments: seg.segments });
}

async function ocr(rt, c, p) {
  const src = await source(rt, c, p);
  if (src.error) return fail(src.error);
  const size = fs.statSync(src.abs).size;
  if (size > MAX_OCR_BYTES)
    return fail("That PDF is over 80 MB; split it first (PDF Studio › split).");
  // A PDF with real text is read directly (pdfplumber, seconds); only a scanned one goes on to OCR.
  const direct = await python(rt, { op: "page_text", path: src.abs, segments: null });
  if (direct && direct.ok && Array.isArray(direct.pages)) {
    const joined = direct.pages.map((page) => String(page.text || "")).join("\n\n");
    if (/[\p{L}\p{N}]{3,}/u.test(joined))
      return {
        ok: true,
        ocr: false,
        engine: "pdf-text",
        chars: joined.length,
        text: joined.slice(0, 100000),
        truncated: joined.length > 100000 || Boolean(direct.truncated),
        note: "This PDF already has real text, so it was read directly (no OCR needed).",
      };
  }
  const documents = require(path.join(ELECTRON, "document-extract.cjs"));
  const out = await documents.extractAsync({
    filename: path.basename(src.abs),
    bytes: fs.readFileSync(src.abs),
  });
  if (!out || out.error || !String(out.text || "").trim())
    return fail((out && out.error) || "No text was found.");
  const text = String(out.text);
  return {
    ok: true,
    ocr: Boolean(out.ocr),
    engine: out.engine || (out.ocr ? "ocr" : "pdf-text"),
    chars: text.length,
    text: text.slice(0, 100000),
    truncated: text.length > 100000 || Boolean(out.truncated),
    note: out.ocr
      ? out.pagesRead
        ? `Only the first ${out.pagesRead} of ${out.pages} pages were read. Split the PDF to read the rest.`
        : undefined
      : "This PDF already has real text, so it was read directly (no OCR needed).",
  };
}

async function renderPages(rt, c, p) {
  const src = await source(rt, c, p);
  if (src.error) return fail(src.error);
  const seg = segmentsOf(p.pages);
  if (seg.error) return fail(seg.error);
  const dpi = Math.min(300, Math.max(72, Number(p.dpi) || 150));
  const wanted =
    p.out ||
    path.join(path.dirname(src.abs), `${path.basename(src.abs, path.extname(src.abs))}-pages`);
  const dir = await rt.resolveWrite(c, String(wanted));
  if (!dir || dir.ok === false) return fail((dir && dir.error) || "FRIDAY may not write there.");
  if (fs.existsSync(dir.path) && fs.readdirSync(dir.path).length && !p.overwrite)
    return fail(`${shown(c, dir.path)} already has files. Say overwrite, or name another folder.`);
  if (p.probe) return { ok: true, probe: true, would: "render", folder: shown(c, dir.path) };
  const res = await python(rt, {
    op: "render",
    path: src.abs,
    segments: seg.segments,
    dpi,
    outDir: dir.path,
  });
  if (!res || res.ok === false) return res || fail("PDF Studio's helper gave no answer.");
  return { ...res, folder: shown(c, dir.path), dpi };
}

/** rotate, extract_pages and reorder: qpdf when present, else pdfium. */
async function pageSurgery(rt, c, p, kind) {
  const src = await source(rt, c, p);
  if (src.error) return fail(src.error);
  let segments;
  try {
    segments = kind === "reorder" ? pages.fromOrder(p.order) : pages.parse(p.pages);
  } catch (error) {
    return fail(error.message);
  }
  if (kind === "extract" && !segments) return fail("Say which pages to keep, for example 1-3,5.");
  const degrees = Number(p.degrees);
  if (kind === "rotate" && ![90, 180, 270].includes(degrees))
    return fail("Rotate by 90, 180 or 270 degrees.");
  const out = await target(
    rt,
    c,
    p,
    src.abs,
    { rotate: "rotated", extract: "pages", reorder: "reordered" }[kind],
  );
  if (out.error) return fail(out.error);
  if (p.probe) return { ok: true, probe: true, would: kind, out: shown(c, out.abs) };
  if (await hasQpdf(rt)) {
    const range = pages.toQpdf(segments);
    const args =
      kind === "rotate"
        ? qpdf.rotate(src.abs, out.abs, degrees, range)
        : qpdf.select(src.abs, out.abs, range);
    const res = await runQpdf(rt, args);
    if (!res.ok) return fail(res.error);
    return written(c, out.abs, {
      engine: "qpdf",
      ...(res.warnings ? { note: "qpdf finished with warnings." } : {}),
    });
  }
  const res = await python(rt, {
    op: kind === "rotate" ? "rotate" : "select",
    path: src.abs,
    segments,
    degrees,
    out: out.abs,
  });
  if (!res || res.ok === false) return res || fail("PDF Studio's helper gave no answer.");
  return written(c, out.abs, { engine: "pdfium", pages: res.pages });
}

async function imagesToPdf(rt, c, p) {
  const list = Array.isArray(p.paths) ? p.paths.map(String).filter(Boolean) : [];
  if (!list.length) return fail("List the images to put in the PDF.");
  if (list.length > 500) return fail("Up to 500 images at a time.");
  const abs = [];
  for (const item of list) {
    const res = await rt.resolveRead(c, item);
    if (!res || res.ok === false)
      return fail(`${item}: ${(res && res.error) || "outside FRIDAY's folders"}`);
    if (!fs.existsSync(res.path)) return fail(`${item} was not found.`);
    abs.push(res.path);
  }
  if (!p.out || !/\.pdf$/i.test(String(p.out))) return fail("Name the new PDF, ending in .pdf.");
  const out = await rt.resolveWrite(c, String(p.out));
  if (!out || out.ok === false) return fail((out && out.error) || "FRIDAY may not write there.");
  if (fs.existsSync(out.path) && !p.overwrite) return fail(`${p.out} already exists.`);
  if (p.probe) return { ok: true, probe: true, would: "images_to_pdf", count: abs.length };
  const res = await python(rt, { op: "images_to_pdf", paths: abs, out: out.path });
  if (!res || res.ok === false) return res || fail("PDF Studio's helper gave no answer.");
  return written(c, out.path, { pages: res.pages });
}

async function merge(rt, c, p) {
  const list = Array.isArray(p.paths) ? p.paths.map(String).filter(Boolean) : [];
  if (list.length < 2) return fail("List at least two PDFs, in the order you want them.");
  if (list.length > 200) return fail("Up to 200 PDFs at a time.");
  const abs = [];
  for (const item of list) {
    const src = await source(rt, c, { path: item });
    if (src.error) return fail(src.error);
    abs.push(src.abs);
  }
  if (p.out && !/\.pdf$/i.test(String(p.out))) return fail("Name the new PDF, ending in .pdf.");
  const out = await target(rt, c, p, abs[0], "merged");
  if (out.error) return fail(out.error);
  if (abs.some((file) => path.resolve(file) === path.resolve(out.abs)))
    return fail("Write the result to a new file, not over one of the originals.");
  if (p.probe)
    return { ok: true, probe: true, would: "merge", count: abs.length, out: shown(c, out.abs) };
  const res = await python(rt, { op: "merge", paths: abs, out: out.abs });
  if (!res || res.ok === false) return res || fail("PDF Studio's helper gave no answer.");
  return written(c, out.abs, { merged: abs.length, pages: res.pages, engine: res.engine });
}

async function split(rt, c, p) {
  const src = await source(rt, c, p);
  if (src.error) return fail(src.error);
  const seg = segmentsOf(p.pages);
  if (seg.error) return fail(seg.error);
  const every = p.every == null ? 1 : Number(p.every);
  if (!Number.isInteger(every) || every < 1) return fail("Say how many pages each file gets.");
  const stem = path.basename(src.abs, path.extname(src.abs));
  const dir = await rt.resolveWrite(
    c,
    String(p.out || path.join(path.dirname(src.abs), `${stem}-parts`)),
  );
  if (!dir || dir.ok === false) return fail((dir && dir.error) || "FRIDAY may not write there.");
  if (fs.existsSync(dir.path)) {
    if (!fs.statSync(dir.path).isDirectory())
      return fail(`${shown(c, dir.path)} is a file. Name a folder for the parts.`);
    if (fs.readdirSync(dir.path).length && !p.overwrite)
      return fail(
        `${shown(c, dir.path)} already has files. Say overwrite, or name another folder.`,
      );
  }
  if (p.probe) return { ok: true, probe: true, would: "split", folder: shown(c, dir.path) };
  const res = await python(rt, {
    op: "split",
    path: src.abs,
    segments: seg.segments,
    every,
    outDir: dir.path,
    stem,
  });
  if (!res || res.ok === false) return res || fail("PDF Studio's helper gave no answer.");
  return { ...res, folder: shown(c, dir.path) };
}

async function needQpdf(rt) {
  const missing = await rt.need("qpdf", "qpdf");
  return missing || null;
}

async function compress(rt, c, p) {
  const src = await source(rt, c, p);
  if (src.error) return fail(src.error);
  const missing = await needQpdf(rt);
  if (missing) return missing;
  const out = await target(rt, c, p, src.abs, "compressed");
  if (out.error) return fail(out.error);
  if (p.probe) return { ok: true, probe: true, would: "compress", out: shown(c, out.abs) };
  const res = await runQpdf(rt, qpdf.compress(src.abs, out.abs));
  if (!res.ok) return fail(res.error);
  const before = fs.statSync(src.abs).size;
  const after = fs.statSync(out.abs).size;
  return {
    ...written(c, out.abs),
    beforeBytes: before,
    afterBytes: after,
    savedPercent: before ? Math.round(((before - after) / before) * 1000) / 10 : 0,
    note: after >= before ? "This PDF was already compact; the copy is no smaller." : undefined,
  };
}

async function watermark(rt, c, p) {
  const src = await source(rt, c, p);
  if (src.error) return fail(src.error);
  if (!String(p.text || "").trim()) return fail("Say what the watermark should read.");
  const seg = segmentsOf(p.pages);
  if (seg.error) return fail(seg.error);
  const out = await target(rt, c, p, src.abs, "watermarked");
  if (out.error) return fail(out.error);
  if (p.probe) return { ok: true, probe: true, would: "watermark", out: shown(c, out.abs) };
  const res = await python(rt, {
    op: "watermark",
    path: src.abs,
    text: String(p.text).slice(0, 200),
    opacity: p.opacity,
    segments: seg.segments,
    out: out.abs,
  });
  if (!res || res.ok === false) return res || fail("PDF Studio's helper gave no answer.");
  return written(c, out.abs, {
    pages: res.pages,
    engine: res.engine,
    ...(res.note ? { note: res.note } : {}),
  });
}

async function protect(rt, c, p) {
  const src = await source(rt, c, p);
  if (src.error) return fail(src.error);
  const password = String(p.password || "");
  if (password.length < 4) return fail("Use a password of at least 4 characters.");
  const missing = await needQpdf(rt);
  if (missing) return missing;
  const out = await target(rt, c, p, src.abs, "protected");
  if (out.error) return fail(out.error);
  if (p.probe) return { ok: true, probe: true, would: "protect", out: shown(c, out.abs) };
  const res = await runQpdf(rt, qpdf.protect(src.abs, out.abs, password), { secret: true });
  if (!res.ok) return fail(res.error.split(password).join("•••"));
  return written(c, out.abs, {
    encryption: "AES-256",
    note: "Keep the password safe: FRIDAY does not store it.",
  });
}

async function unlock(rt, c, p) {
  const src = await source(rt, c, p);
  if (src.error) return fail(src.error);
  const password = String(p.password || "");
  if (!password) return fail("Give the PDF's password.");
  const out = await target(rt, c, p, src.abs, "unlocked");
  if (out.error) return fail(out.error);
  if (p.probe) return { ok: true, probe: true, would: "unlock", out: shown(c, out.abs) };
  if (await hasQpdf(rt)) {
    const res = await runQpdf(rt, qpdf.unlock(src.abs, out.abs, password), { secret: true });
    if (!res.ok)
      return fail(
        /invalid password/i.test(res.error)
          ? "That password does not open this PDF."
          : res.error.split(password).join("•••"),
      );
    return written(c, out.abs, { engine: "qpdf" });
  }
  const res = await python(rt, { op: "unlock", path: src.abs, password, out: out.abs });
  if (!res || res.ok === false) return res || fail("PDF Studio's helper gave no answer.");
  return written(c, out.abs, { engine: "pdfium" });
}

const ACTIONS = {
  info,
  page_text: pageText,
  ocr,
  render_pages: renderPages,
  rotate: (rt, c, p) => pageSurgery(rt, c, p, "rotate"),
  extract_pages: (rt, c, p) => pageSurgery(rt, c, p, "extract"),
  reorder: (rt, c, p) => pageSurgery(rt, c, p, "reorder"),
  merge,
  split,
  images_to_pdf: imagesToPdf,
  compress,
  watermark,
  protect,
  unlock,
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
    const text = String((error && error.message) || error);
    return fail(params.password ? text.split(String(params.password)).join("•••") : text, {
      action: name,
    });
  }
}

module.exports = { run, actions: Object.keys(ACTIONS), SCRIPT };
