// FRIDAY · tools/documents/format-convert · lib/detect
//
// What a file really is, from its first bytes (and, for ZIP containers, the parts inside), compared with what its
// extension says. Pure: takes a Buffer head and a name.

const SIGNATURES = [
  {
    kind: "pdf",
    mime: "application/pdf",
    test: (b) => b.subarray(0, 5).toString("latin1") === "%PDF-",
  },
  {
    kind: "png",
    mime: "image/png",
    test: (b) =>
      b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  },
  {
    kind: "jpeg",
    mime: "image/jpeg",
    test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  },
  {
    kind: "gif",
    mime: "image/gif",
    test: (b) => /^GIF8[79]a/.test(b.subarray(0, 6).toString("latin1")),
  },
  {
    kind: "webp",
    mime: "image/webp",
    test: (b) =>
      b.subarray(0, 4).toString("latin1") === "RIFF" &&
      b.subarray(8, 12).toString("latin1") === "WEBP",
  },
  {
    kind: "wav",
    mime: "audio/wav",
    test: (b) =>
      b.subarray(0, 4).toString("latin1") === "RIFF" &&
      b.subarray(8, 12).toString("latin1") === "WAVE",
  },
  {
    kind: "bmp",
    mime: "image/bmp",
    test: (b) => b.subarray(0, 2).toString("latin1") === "BM" && b.length > 14,
  },
  {
    kind: "ico",
    mime: "image/x-icon",
    test: (b) => b[0] === 0 && b[1] === 0 && b[2] === 1 && b[3] === 0,
  },
  {
    kind: "tiff",
    mime: "image/tiff",
    test: (b) => ["II*\0", "MM\0*"].includes(b.subarray(0, 4).toString("latin1")),
  },
  {
    kind: "mp3",
    mime: "audio/mpeg",
    test: (b) =>
      b.subarray(0, 3).toString("latin1") === "ID3" || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0),
  },
  { kind: "flac", mime: "audio/flac", test: (b) => b.subarray(0, 4).toString("latin1") === "fLaC" },
  { kind: "ogg", mime: "audio/ogg", test: (b) => b.subarray(0, 4).toString("latin1") === "OggS" },
  { kind: "mp4", mime: "video/mp4", test: (b) => b.subarray(4, 8).toString("latin1") === "ftyp" },
  {
    kind: "mkv",
    mime: "video/x-matroska",
    test: (b) => b.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3])),
  },
  { kind: "gzip", mime: "application/gzip", test: (b) => b[0] === 0x1f && b[1] === 0x8b },
  {
    kind: "7z",
    mime: "application/x-7z-compressed",
    test: (b) => b.subarray(0, 6).equals(Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])),
  },
  {
    kind: "rar",
    mime: "application/vnd.rar",
    test: (b) => b.subarray(0, 4).toString("latin1") === "Rar!",
  },
  {
    kind: "exe",
    mime: "application/vnd.microsoft.portable-executable",
    test: (b) => b.subarray(0, 2).toString("latin1") === "MZ",
  },
  {
    kind: "sqlite",
    mime: "application/vnd.sqlite3",
    test: (b) => b.subarray(0, 16).toString("latin1") === "SQLite format 3\0",
  },
  {
    kind: "ole",
    mime: "application/x-ole-storage",
    test: (b) =>
      b.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])),
  },
  {
    kind: "rtf",
    mime: "application/rtf",
    test: (b) => b.subarray(0, 5).toString("latin1") === "{\\rtf",
  },
];

/** A ZIP's real kind from its part names (Office, OpenDocument, EPUB, JAR, plain zip). */
function zipKind(names, mimetype) {
  const has = (prefix) => names.some((n) => n.startsWith(prefix));
  if (mimetype) {
    if (mimetype.includes("opendocument.text")) return { kind: "odt", mime: mimetype };
    if (mimetype.includes("opendocument.spreadsheet")) return { kind: "ods", mime: mimetype };
    if (mimetype.includes("opendocument.presentation")) return { kind: "odp", mime: mimetype };
    if (mimetype.includes("epub")) return { kind: "epub", mime: mimetype };
  }
  if (has("word/"))
    return {
      kind: "docx",
      mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    };
  if (has("xl/"))
    return {
      kind: "xlsx",
      mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    };
  if (has("ppt/"))
    return {
      kind: "pptx",
      mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    };
  if (has("META-INF/MANIFEST.MF")) return { kind: "jar", mime: "application/java-archive" };
  return { kind: "zip", mime: "application/zip" };
}

/** Text guesses for a head that looks like text. */
function textKind(head) {
  const text = head
    .toString("utf8")
    .replace(/^\uFEFF/, "")
    .trimStart();
  if (/^[[{]/.test(text)) {
    try {
      JSON.parse(head.toString("utf8").replace(/^\uFEFF/, ""));
      return { kind: "json", mime: "application/json" };
    } catch {
      /* maybe cut off; still JSON-looking */
      return { kind: "json?", mime: "application/json" };
    }
  }
  if (/^<\?xml|^<svg\b/i.test(text))
    return /<svg\b/i.test(text)
      ? { kind: "svg", mime: "image/svg+xml" }
      : { kind: "xml", mime: "application/xml" };
  if (/^<!doctype html|^<html\b/i.test(text)) return { kind: "html", mime: "text/html" };
  if (/^%!PS/.test(text)) return { kind: "postscript", mime: "application/postscript" };
  if (/^\\documentclass|^\\begin\{document\}/.test(text))
    return { kind: "latex", mime: "application/x-tex" };
  const first = text.split(/\r?\n/, 1)[0] || "";
  if (/^(BEGIN:VCALENDAR)/.test(first)) return { kind: "ics", mime: "text/calendar" };
  if (/^#{1,6}\s/.test(first)) return { kind: "markdown", mime: "text/markdown" };
  if ((first.match(/,/g) || []).length >= 1 && /\r?\n/.test(text))
    return { kind: "csv?", mime: "text/csv" };
  return { kind: "text", mime: "text/plain" };
}

/** Text: no NUL byte and valid UTF-8 (a character cut off at the end of the head is allowed). */
const looksText = (head) => {
  if (head.includes(0)) return false;
  const text = head.toString("utf8");
  const bad = text.indexOf("\uFFFD");
  return bad < 0 || bad >= text.length - 3;
};

/** { kind, mime } of a file head. `zipNames` (and `zipMimetype`) are passed when the head is a ZIP. */
function sniff(head, { zipNames = null, zipMimetype = "" } = {}) {
  if (head.subarray(0, 4).toString("latin1") === "PK\u0003\u0004")
    return zipKind(zipNames || [], zipMimetype);
  for (const sig of SIGNATURES) if (sig.test(head)) return { kind: sig.kind, mime: sig.mime };
  if (!head.length) return { kind: "empty", mime: "application/octet-stream" };
  if (looksText(head)) return textKind(head);
  return { kind: "binary", mime: "application/octet-stream" };
}

/** Extensions each kind is known by (for the mismatch check). */
const EXTENSIONS = {
  pdf: ["pdf"],
  png: ["png"],
  jpeg: ["jpg", "jpeg", "jfif"],
  gif: ["gif"],
  webp: ["webp"],
  wav: ["wav"],
  bmp: ["bmp"],
  ico: ["ico"],
  tiff: ["tif", "tiff"],
  mp3: ["mp3"],
  flac: ["flac"],
  ogg: ["ogg", "oga", "opus"],
  mp4: ["mp4", "m4a", "m4v", "mov", "3gp", "heic", "avif"],
  mkv: ["mkv", "webm"],
  gzip: ["gz", "tgz"],
  "7z": ["7z"],
  rar: ["rar"],
  exe: ["exe", "dll", "sys", "scr"],
  sqlite: ["sqlite", "sqlite3", "db"],
  ole: ["doc", "xls", "ppt", "msi", "msg"],
  rtf: ["rtf"],
  zip: ["zip"],
  docx: ["docx", "docm", "dotx"],
  xlsx: ["xlsx", "xlsm", "xltx"],
  pptx: ["pptx", "pptm"],
  odt: ["odt"],
  ods: ["ods"],
  odp: ["odp"],
  epub: ["epub"],
  jar: ["jar", "apk"],
  json: ["json"],
  "json?": ["json"],
  xml: ["xml", "xsd", "xsl", "rss", "atom", "plist", "csproj"],
  svg: ["svg"],
  html: ["html", "htm", "xhtml"],
  latex: ["tex"],
  ics: ["ics"],
  markdown: ["md", "markdown"],
  "csv?": ["csv", "tsv", "txt"],
  postscript: ["ps", "eps"],
};

/** Does the extension agree with the bytes? Text files are lenient (any text extension is fine). */
function agrees(kind, ext) {
  const e = String(ext || "")
    .toLowerCase()
    .replace(/^\./, "");
  if (["text", "csv?", "markdown", "json?"].includes(kind)) return true;
  const known = EXTENSIONS[kind];
  return !known || known.includes(e);
}

module.exports = { sniff, agrees };
