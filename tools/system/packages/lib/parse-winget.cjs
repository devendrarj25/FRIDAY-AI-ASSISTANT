// FRIDAY · tools/system/packages · lib/parse-winget
//
// Pure parsers for winget's text: the column table of search, list and upgrade (sliced by display width, so a
// CJK or other wide name does not shift the columns), the `show` key-value page, choco's limit-output lines, the
// package id rule and the Install Manager catalog match. No OS access; the tests run them on fixture text.

/** A winget package id: letters, digits and . + _ - (2 to 128). Nothing that could read as a flag. */
const PACKAGE_ID = /^[A-Za-z0-9][A-Za-z0-9.+_-]{1,127}$/;
/**
 * The id winget gives an app it did not install: `ARP\Machine\X64\{GUID}` or a name with spaces (Add/Remove Programs),
 * `MSIX\...` (a Store package). It reaches winget as one argument, so spaces are safe; quotes and control characters are
 * not, and one cut off with an ellipsis is not a whole id.
 */
const LOCAL_ID =
  /^(?:ARP\\(?:Machine|User)\\(?:X86|X64|Arm|Arm64|Neutral)|MSIX)\\[^\s"\u0000-\u001f\u2026](?:[^"\u0000-\u001f\u2026]{0,250}[^\s"\\\u0000-\u001f\u2026])?$/i;
/** A search word: no leading dash (it would read as a flag), printable, short. */
const QUERY = /^[^\s-][^\r\n\t"]{0,79}$/;

/** East Asian wide and fullwidth characters take two console columns. */
function charWidth(code) {
  if (code < 0x1100) return 1;
  if (
    code <= 0x115f ||
    (code >= 0x2e80 && code <= 0xa4cf && code !== 0x303f) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe30 && code <= 0xfe4f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6) ||
    (code >= 0x1f300 && code <= 0x1f64f) ||
    (code >= 0x1f900 && code <= 0x1f9ff) ||
    (code >= 0x20000 && code <= 0x3fffd)
  )
    return 2;
  return 1;
}

/** Cut a line into cells at the given display-column starts. */
function sliceByWidth(line, starts) {
  const cells = starts.map(() => "");
  let column = 0;
  for (const ch of line) {
    let index = 0;
    for (let i = 0; i < starts.length; i += 1) if (column >= starts[i]) index = i;
    cells[index] += ch;
    column += charWidth(ch.codePointAt(0));
  }
  return cells.map((cell) => cell.trim());
}

/** True when a line keeps to the table's columns: a space before each column start. A summary sentence runs across. */
function onColumns(line, starts) {
  const before = new Set(starts.slice(1).map((start) => start - 1));
  let column = 0;
  for (const ch of line) {
    const width = charWidth(ch.codePointAt(0));
    if (ch !== " " && (before.has(column) || (width === 2 && before.has(column + 1)))) return false;
    column += width;
  }
  return true;
}

/** What the console shows for a line winget redrew with carriage returns (spinners, progress bars). */
const visible = (line) => {
  const parts = String(line).replace(/\r+$/, "").split("\r");
  return parts[parts.length - 1].replace(/[\u2580-\u259f]+/g, "").replace(/\s+$/, "");
};

const ENGLISH = {
  name: "name",
  id: "id",
  version: "version",
  available: "available",
  match: "match",
  source: "source",
};

/**
 * winget's table (search, list, upgrade): the header is the line above the dashes; columns start where a header
 * word starts. English headers map by name; another language maps by order (Name, Id, Version, ...).
 */
function parseTable(text, order = ["name", "id", "version", "available", "source"]) {
  const lines = String(text || "")
    .split(/\n/)
    .map(visible);
  const dash = lines.findIndex((line) => /^-{8,}\s*$/.test(line));
  if (dash < 1) return [];
  const header = lines[dash - 1];
  const starts = [];
  const words = [];
  let column = 0;
  let prevSpace = true;
  let word = "";
  for (const ch of header) {
    const space = ch === " ";
    if (!space && prevSpace) {
      starts.push(column);
      if (word) words.push(word.trim());
      word = "";
    }
    word += ch;
    prevSpace = space;
    column += charWidth(ch.codePointAt(0));
  }
  if (word) words.push(word.trim());
  const keys = words.map((w, i) => ENGLISH[w.toLowerCase()] || order[i] || `col${i}`);
  const rows = [];
  for (const line of lines.slice(dash + 1)) {
    if (!line.trim()) break;
    if (/^-{8,}\s*$/.test(line)) continue;
    const cells = sliceByWidth(line, starts);
    const row = {};
    keys.forEach((key, i) => {
      row[key] = cells[i] || null;
    });
    // A package row fills the id and version columns; a summary line ("2 upgrades available.") does not. An id may hold
    // spaces only when the row keeps to the columns, as an app from Add/Remove Programs does.
    if (!row.id || !row.version || (/\s/.test(row.id) && !onColumns(line, starts))) continue;
    if (row.id.endsWith("\u2026")) row.idCut = true;
    rows.push(row);
  }
  return rows;
}

/** `winget show`: the name and id from "Found X [Id]", then top-level `Key: value`, nested keys under a parent. */
function parseShow(text) {
  const lines = String(text || "")
    .split(/\n/)
    .map(visible);
  const out = {};
  let parent = null;
  let lastKey = null;
  for (const line of lines) {
    const found = /^Found\s+(.+?)\s+\[([^\]]+)\]\s*$/.exec(line);
    if (found) {
      out.name = found[1];
      out.id = found[2];
      continue;
    }
    const kv = /^(\s*)([A-Za-z][A-Za-z ]*?):\s?(.*)$/.exec(line);
    if (kv && !/^https?$/i.test(kv[2])) {
      const indent = kv[1].length;
      const key = kv[2]
        .trim()
        .toLowerCase()
        .replace(/\s+(\w)/g, (_, c) => c.toUpperCase());
      if (indent === 0) {
        parent = kv[3] ? null : key;
        lastKey = key;
        out[key] = kv[3] || (out[key] ?? null);
      } else if (parent) {
        if (!out[parent] || typeof out[parent] !== "object") out[parent] = {};
        out[parent][key] = kv[3];
        lastKey = null;
      }
      continue;
    }
    const item = /^\s+(\S.*)$/.exec(line);
    if (item && parent) {
      if (!Array.isArray(out[parent])) out[parent] = [];
      out[parent].push(item[1].trim());
    } else if (item && lastKey && typeof out[lastKey] === "string") {
      out[lastKey] = `${out[lastKey]}\n${item[1].trim()}`.slice(0, 2000);
    }
  }
  return out;
}

/** winget's own words for "nothing matched". */
const NOTHING =
  /No package found|No installed package found|No applicable update found|No available upgrade found/i;

/** `choco search --limit-output`: "name|version" lines. */
function parseChoco(text) {
  return String(text || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^[^|\s]+\|[^|\s]+$/.test(line))
    .map((line) => {
      const [name, version] = line.split("|");
      return { name, version, source: "chocolatey" };
    });
}

/** The Install Manager row a winget id or a row id belongs to, or null. */
function catalogRow(catalog, id) {
  const wanted = String(id || "").toLowerCase();
  const rows = [...((catalog && catalog.prefetch) || []), ...((catalog && catalog.onDemand) || [])];
  return (
    rows.find(
      (row) =>
        String(row.id || "").toLowerCase() === wanted ||
        String((row.install && row.install.winget) || "").toLowerCase() === wanted,
    ) || null
  );
}

module.exports = {
  PACKAGE_ID,
  LOCAL_ID,
  QUERY,
  NOTHING,
  charWidth,
  sliceByWidth,
  parseTable,
  parseShow,
  parseChoco,
  catalogRow,
};
