// FRIDAY · tools/filesystem/pc-search · lib/query
//
// Builds the one kind of statement Instant PC Search sends to the Windows Search index: SELECT TOP n … FROM
// SystemIndex WHERE …, from typed fields only. Words are escaped as the Windows Search SQL reference says (a quote is
// doubled, a LIKE wildcard sits in brackets), a folder becomes a local SCOPE, dates go as UTC. Pure: golden strings
// pin it in the tests.

const TYPES = Object.freeze({
  photos: "jpg jpeg png gif webp bmp heic heif tif tiff raw cr2 nef arw dng svg avif",
  videos: "mp4 mkv mov avi wmv webm m4v mpg mpeg 3gp ts flv",
  music: "mp3 m4a wav flac ogg opus aac wma",
  pdf: "pdf",
  documents: "doc docx odt rtf txt md pdf pages epub",
  spreadsheets: "xls xlsx xlsm ods csv tsv",
  presentations: "ppt pptx odp key",
  code: "js ts tsx jsx mjs cjs py java kt c h cpp cs go rs php rb html css scss sql sh ps1 json yml yaml xml ipynb",
  archives: "zip rar 7z tar gz iso",
  installers: "exe msi msix appx",
});
const extensionsOf = (type) =>
  Object.prototype.hasOwnProperty.call(TYPES, type) ? TYPES[type].split(" ") : [];

const COLUMNS = [
  "System.ItemPathDisplay",
  "System.FileName",
  "System.Size",
  "System.DateModified",
  "System.DateCreated",
  "System.ItemType",
  "System.ItemUrl",
];

const quote = (text) => `'${String(text).replace(/'/g, "''")}'`;
/** Text matched as it is inside LIKE: %, _ and [ lose their meaning. */
const like = (text) => String(text).replace(/[[%_]/g, "[$&]");

/** The words of a request: letters, digits and the marks Indian scripts need; at most 8. */
const wordsOf = (text) =>
  (
    String(text || "")
      .normalize("NFC")
      .match(/[\p{L}\p{M}\p{N}]+(?:[.+#-][\p{L}\p{M}\p{N}]+)*/gu) || []
  ).slice(0, 8);

const two = (n) => String(n).padStart(2, "0");
/** A moment as the index's date literal, in UTC. */
const literal = (ms) => {
  const d = new Date(ms);
  return `'${d.getUTCFullYear()}/${two(d.getUTCMonth() + 1)}/${two(d.getUTCDate())} ${two(d.getUTCHours())}:${two(d.getUTCMinutes())}:${two(d.getUTCSeconds())}'`;
};

/**
 * The real path of an index row. System.ItemPathDisplay carries translated folder names on a Windows in another
 * language, so the path is read from System.ItemUrl ("file:C:/Users/me/a b.txt"); the display path decides only
 * whether that address was percent-encoded, and stands in when there is no address.
 */
function pathOfRow({ url, path: display }) {
  const hit = /^file:\/{0,3}([A-Za-z]:\/.*)$/i.exec(String(url || ""));
  if (!hit) return String(display || "");
  const windows = (text) => text.replace(/\//g, "\\");
  const leaf = (text) => text.split("\\").pop().toLowerCase();
  const plain = windows(hit[1]);
  if (/%[0-9a-f]{2}/i.test(plain) && leaf(plain) !== leaf(String(display || ""))) {
    try {
      const decoded = windows(decodeURIComponent(hit[1]));
      if (leaf(decoded) === leaf(String(display || ""))) return decoded;
    } catch {
      /* the name itself holds a percent sign */
    }
  }
  return plain;
}

/** A local folder as a SCOPE value ("file:C:/Users/me/Downloads"); null for a network or relative path. */
function scopeOf(folder) {
  const text = String(folder || "").trim();
  if (!/^[A-Za-z]:([\\/]|$)/.test(text) || /[\0\r\n*?"<>|]/.test(text)) return null;
  const parts = text.replace(/\\/g, "/").split("/").filter(Boolean);
  if (parts.some((part) => part === ".." || part === ".")) return null;
  return `file:${parts.length === 1 ? `${parts[0]}/` : parts.join("/")}`;
}

const any = (list) => (list.length === 1 ? list[0] : `(${list.join(" OR ")})`);

/**
 * One statement. `fields`: { words, patterns (sets: one of each set must fit), contents, phrase, extensions, from, to, dateField, minBytes, maxBytes,
 * scope, exclude, sort: "changed"|"created"|"size"|"rank", top }.
 */
function buildQuery(fields = {}) {
  const top = Math.min(2000, Math.max(1, Math.round(Number(fields.top) || 100)));
  const where = [`SCOPE=${quote(fields.scope || "file:")}`];
  for (const scope of fields.exclude || []) where.push(`NOT SCOPE=${quote(scope)}`);
  if (!fields.withFolders) where.push("System.ItemType <> 'Directory'");
  for (const word of fields.words || [])
    where.push(`System.FileName LIKE ${quote(`%${like(word)}%`)}`);
  for (const set of fields.patterns || [])
    if (set.length) where.push(any(set.map((pattern) => `System.FileName LIKE ${quote(pattern)}`)));
  if (fields.contents && fields.contents.length) {
    const said = fields.phrase
      ? `"${fields.contents.join(" ")}"`
      : fields.contents.map((word) => `"${word}*"`).join(" AND ");
    where.push(`CONTAINS(System.Search.Contents, ${quote(said)})`);
  }
  if (fields.extensions && fields.extensions.length)
    where.push(any(fields.extensions.map((ext) => `System.FileExtension = ${quote(`.${ext}`)}`)));
  const date = fields.dateField === "created" ? "System.DateCreated" : "System.DateModified";
  if (Number.isFinite(fields.from)) where.push(`${date} >= ${literal(fields.from)}`);
  if (Number.isFinite(fields.to)) where.push(`${date} < ${literal(fields.to)}`);
  if (fields.minBytes > 0) where.push(`System.Size >= ${Math.round(fields.minBytes)}`);
  if (fields.maxBytes > 0) where.push(`System.Size <= ${Math.round(fields.maxBytes)}`);
  const sort = {
    changed: "System.DateModified DESC",
    created: "System.DateCreated DESC",
    size: "System.Size DESC",
    rank: "System.Search.Rank DESC",
  }[fields.sort || "changed"];
  const columns = fields.sort === "rank" ? [...COLUMNS, "System.Search.Rank"] : COLUMNS;
  return `SELECT TOP ${top} ${columns.join(", ")} FROM SystemIndex WHERE ${where.join(" AND ")} ORDER BY ${sort}`;
}

/* ------------------------------------------------------------------- dates */

const PERIODS = [
  "today",
  "yesterday",
  "this_week",
  "last_week",
  "this_month",
  "last_month",
  "this_year",
  "last_year",
];

/** A named period in this PC's own time: { from, to } (to is the first moment after it). A week starts on Monday. */
function period(name, nowMs) {
  const d = new Date(nowMs);
  const y = d.getFullYear();
  const m = d.getMonth();
  const day = d.getDate();
  const at = (yy, mm, dd) => new Date(yy, mm, dd).getTime();
  const monday = day - ((d.getDay() + 6) % 7);
  const spans = {
    today: [at(y, m, day), at(y, m, day + 1)],
    yesterday: [at(y, m, day - 1), at(y, m, day)],
    this_week: [at(y, m, monday), at(y, m, monday + 7)],
    last_week: [at(y, m, monday - 7), at(y, m, monday)],
    this_month: [at(y, m, 1), at(y, m + 1, 1)],
    last_month: [at(y, m - 1, 1), at(y, m, 1)],
    this_year: [at(y, 0, 1), at(y + 1, 0, 1)],
    last_year: [at(y - 1, 0, 1), at(y, 0, 1)],
  };
  const span = spans[name];
  return span ? { from: span[0], to: span[1] } : null;
}

/** A calendar day "2026-12-19" at its local start, or null. */
function dayStart(text, plus = 0) {
  const hit = /^(\d{4})-(\d\d)-(\d\d)$/.exec(String(text || "").trim());
  if (!hit) return null;
  const [y, m, d] = hit.slice(1).map(Number);
  const date = new Date(y, m - 1, d);
  if (date.getMonth() !== m - 1 || date.getDate() !== d) return null;
  return new Date(y, m - 1, d + plus).getTime();
}

module.exports = {
  TYPES,
  PERIODS,
  extensionsOf,
  wordsOf,
  like,
  scopeOf,
  pathOfRow,
  literal,
  buildQuery,
  period,
  dayStart,
};
