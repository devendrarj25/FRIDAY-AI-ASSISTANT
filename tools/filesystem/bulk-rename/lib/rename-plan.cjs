// FRIDAY · tools/filesystem/bulk-rename · lib/rename-plan
//
// The pure half of Bulk Rename: rules turn a list of files into new names, and `check` finds everything that would go
// wrong before a single file is touched (a name Windows refuses, two files with one name, a name already taken, a path
// that is too long). Names are compared without case and in one Unicode form, as Windows compares them, on every PC.

const path = require("node:path");

/** Names Windows keeps for devices, with or without an extension. */
const RESERVED = /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]|conin\$|conout\$)$/i;
const ILLEGAL = /[<>:"/\\|?*\u0000-\u001f]/;
const MAX_NAME = 255;
const MAX_PATH = 259;

const keyOf = (name) => String(name).normalize("NFC").toLowerCase();
const natural = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
const byName = (a, b) => natural.compare(a.name, b.name) || (a.name < b.name ? -1 : 1);
const pad = (n, width = 2) => String(n).padStart(width, "0");

/** "IMG_1.JPG" → stem and extension. A name that only starts with a dot has no extension. */
function splitName(name) {
  const ext = path.extname(name);
  return { stem: ext ? name.slice(0, -ext.length) : name, ext };
}

/** Why Windows (or a program on it) would refuse this name, or "". */
function nameProblem(name, dir) {
  if (!name || !name.trim()) return "the name would be empty";
  const bad = ILLEGAL.exec(name);
  if (bad)
    return /[\u0000-\u001f]/.test(bad[0])
      ? "a control character is not allowed in a name"
      : `the character ${bad[0]} is not allowed in a name`;
  if (/[. ]$/.test(name)) return "a name cannot end with a dot or a space";
  if (RESERVED.test(name.split(".")[0].trim()))
    return `${name.split(".")[0]} is reserved by Windows`;
  if (name.length > MAX_NAME) return `the name is longer than ${MAX_NAME} characters`;
  if (path.join(dir, name).length > MAX_PATH)
    return `the full path is longer than ${MAX_PATH} characters`;
  return "";
}

/** A value from a file's metadata as a piece of a name: no path or reserved characters. */
const safePart = (value) =>
  String(value ?? "")
    .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, "-")
    .replace(/\s+/g, " ")
    .trim();

const DATE_TOKENS = {
  YYYY: (d) => pad(d.year, 4),
  YY: (d) => pad(d.year % 100),
  MM: (d) => pad(d.month),
  DD: (d) => pad(d.day),
  hh: (d) => pad(d.hour),
  mm: (d) => pad(d.minute),
  ss: (d) => pad(d.second),
};
const formatDate = (parts, format) =>
  String(format).replace(/YYYY|YY|MM|DD|hh|mm|ss/g, (token) => DATE_TOKENS[token](parts));

const joinParts = (parts, separator) => parts.filter(Boolean).join(separator);
const place = (stem, text, { position, separator }) =>
  position === "after"
    ? joinParts([stem, text], separator)
    : position === "replace"
      ? text
      : joinParts([text, stem], separator);

const titleCase = (text) =>
  text
    .toLowerCase()
    .replace(/(^|[\s_.()[\]-])(\p{L})/gu, (_all, gap, letter) => gap + letter.toUpperCase());

/** The style on one piece of text. */
function changeCase(text, style) {
  if (style === "upper") return text.toUpperCase();
  if (style === "title") return titleCase(text);
  if (style === "sentence") {
    const low = text.toLowerCase();
    return low.replace(/\p{L}/u, (letter) => letter.toUpperCase());
  }
  return text.toLowerCase();
}

/** A download-style name made plain: no "copy (2)", no %20, no symbols, one separator between words. */
function cleanStem(stem, separator = " ") {
  let text = stem.normalize("NFC");
  if (/%[0-9a-f]{2}/i.test(text)) {
    try {
      text = decodeURIComponent(text);
    } catch {
      /* a lone % is a symbol like any other */
    }
  }
  text = text.replace(/^copy( \(\d+\))? of /i, "");
  let before;
  do {
    before = text;
    text = text.replace(/\s*\(\d{1,3}\)$/, "").replace(/[\s_-]+copy(\s*\(?\d{1,3}\)?)?$/i, "");
  } while (text !== before && text.trim());
  if (!text.trim()) text = stem;
  return text
    .replace(/(\d)\.(?=\d)/g, "$1\u0001")
    .replace(/[^\u200d\p{L}\p{M}\p{N}\u200c\u0001-]+/gu, " ")
    .replace(/\s*-\s*/g, (gap) => (gap === "-" ? "-" : " "))
    .trim()
    .replace(/^-+|-+$/g, "")
    .replace(/\s+/g, separator)
    .replace(/\u0001/g, ".");
}

/** The scope a text rule works on: the name without its extension, the extension only, or both. */
function scoped(item, scope, change) {
  if (scope === "all") return change(item.name);
  if (scope === "extension") {
    const ext = item.ext.slice(1);
    if (!ext) return item.name;
    const next = change(ext);
    return next ? `${item.stem}.${next}` : item.stem;
  }
  return `${change(item.stem)}${item.ext}`;
}

/** Sorts for counters: by name (natural: 2 before 10), date changed, date taken or size. */
function ordered(items, order = "name", reverse = false) {
  const moment = (item) => {
    const d = item.meta && item.meta.taken;
    return d
      ? new Date(d.year, d.month - 1, d.day, d.hour, d.minute, d.second).getTime()
      : item.mtimeMs;
  };
  const list = [...items].sort((a, b) => {
    if (order === "modified") return a.mtimeMs - b.mtimeMs || byName(a, b);
    if (order === "taken") return moment(a) - moment(b) || byName(a, b);
    if (order === "size") return a.size - b.size || byName(a, b);
    return natural.compare(a.dir, b.dir) || byName(a, b);
  });
  return reverse ? list.reverse() : list;
}

/** Counters: `text`, the number and the old name in the order asked. */
function numbered(items, options = {}) {
  const start = Number(options.start ?? 1);
  const step = Number(options.step ?? 1);
  const position = options.position || (options.text ? "replace" : "before");
  const separator = options.separator ?? "-";
  const last = start + step * Math.max(0, items.length - 1);
  const digits = Number(options.digits) || Math.max(2, String(Math.max(start, last)).length);
  return ordered(items, options.order, options.reverse).map((item, index) => {
    const n = pad(start + step * index, digits);
    const label = joinParts([options.text, n], separator);
    return { item, name: `${place(item.stem, label, { position, separator })}${item.ext}` };
  });
}

/** The date for `date_prefix`: when the photo or video was taken, or when the file last changed. */
function dateOf(item, source) {
  if (source === "modified") return { parts: item.modified, from: "modified" };
  if (item.meta && item.meta.taken) return { parts: item.meta.taken, from: "taken" };
  return source === "taken" ? null : { parts: item.modified, from: "modified" };
}

function dated(items, options = {}) {
  const format = options.format || "YYYY-MM-DD";
  const separator = options.separator ?? " ";
  const position = options.position === "after" ? "after" : "before";
  return items.map((item) => {
    const date = dateOf(item, options.source || "auto");
    if (!date) return { item, skip: "no taken date in this file" };
    const text = formatDate(date.parts, format);
    if (position === "before" ? item.stem.startsWith(text) : item.stem.endsWith(text))
      return { item, skip: "the date is already in the name" };
    return { item, name: `${place(item.stem, text, { position, separator })}${item.ext}` };
  });
}

const EXIF_FIELDS = [
  "date",
  "time",
  "camera",
  "make",
  "model",
  "lens",
  "iso",
  "width",
  "height",
  "name",
];

/** "Canon" + "Canon EOS R5" → "Canon EOS R5"; "SONY" + "ILCE-7M3" → "SONY ILCE-7M3". */
function cameraOf(meta) {
  const make = safePart(meta.make);
  const model = safePart(meta.model);
  if (!make || !model) return model || make;
  return model.toLowerCase().startsWith(make.split(" ")[0].toLowerCase())
    ? model
    : `${make} ${model}`;
}

function fromExif(items, pattern = "{date}_{time}_{camera}") {
  const wanted = [...String(pattern).matchAll(/\{([^{}]*)\}/g)].map((m) => m[1]);
  const unknown = wanted.find((name) => !EXIF_FIELDS.includes(name));
  if (unknown !== undefined)
    throw new Error(
      `{${unknown}} is not a field. Fields: ${EXIF_FIELDS.map((f) => `{${f}}`).join(" ")}.`,
    );
  if (!wanted.length) throw new Error("The pattern needs a field, for example {date}_{time}.");
  return items.map((item) => {
    const meta = item.meta || {};
    const values = {
      date: meta.taken && formatDate(meta.taken, "YYYY-MM-DD"),
      time: meta.taken && formatDate(meta.taken, "hh-mm-ss"),
      camera: cameraOf(meta),
      make: safePart(meta.make),
      model: safePart(meta.model),
      lens: safePart(meta.lens),
      iso: meta.iso,
      width: meta.width,
      height: meta.height,
      name: item.stem,
    };
    const missing = wanted.filter((name) => !values[name]);
    if (missing.length) return { item, skip: `no ${missing.join(", ")} in this file` };
    const stem = String(pattern).replace(/\{([^{}]*)\}/g, (_all, name) => String(values[name]));
    return { item, name: `${stem}${item.ext}` };
  });
}

/**
 * New names from the rows of a list. Two columns: the current name and the new one. One column: new names in the order
 * of the files. A new name without an extension keeps the file's own.
 */
function fromRows(items, rows) {
  const clean = rows
    .map((row) => row.map((cell) => String(cell ?? "").trim()))
    .filter((row) => row.some(Boolean));
  const HEAD_OLD = /^(?:(old|current|from|original|file)(\s*name)?|name)$/i;
  const HEAD_NEW = /^(new|to|rename|target|name)(\s*(name|to))?$/i;
  if (
    clean.length &&
    clean[0].length > 1 &&
    HEAD_OLD.test(clean[0][0]) &&
    HEAD_NEW.test(clean[0][1])
  )
    clean.shift();
  else if (clean.length && clean[0].filter(Boolean).length === 1 && HEAD_NEW.test(clean[0][0]))
    clean.shift();
  if (!clean.length) throw new Error("The list is empty.");
  // "Report v1.5" and "Mr.Sharma" end in no file type: without its own ending the file would not open any more.
  const withExt = (item, name) =>
    name &&
    splitName(name).ext.toLowerCase() !== item.ext.toLowerCase() &&
    !/^\.(?=.{0,4}[a-z])[a-z0-9]{1,5}$/i.test(splitName(name).ext)
      ? `${name}${item.ext}`
      : name;
  if (clean.every((row) => row.filter(Boolean).length === 1)) {
    const list = ordered(items);
    if (clean.length !== list.length)
      throw new Error(
        `The list has ${clean.length} names for ${list.length} files. Give one name per file, or two columns: the current name and the new name.`,
      );
    return {
      entries: list.map((item, i) => ({ item, name: withExt(item, clean[i].find(Boolean)) })),
      notFound: [],
    };
  }
  const byKey = new Map();
  for (const item of items) {
    for (const key of [keyOf(item.name), keyOf(item.stem)])
      byKey.set(key, byKey.has(key) && byKey.get(key) !== item ? null : item);
  }
  // A full name always wins over another file's name without its extension.
  for (const item of items) byKey.set(keyOf(item.name), item);
  const entries = [];
  const notFound = [];
  const used = new Set();
  for (const [from, to] of clean) {
    const item = byKey.get(keyOf(from));
    if (!item) {
      notFound.push(item === null ? `${from} (more than one file has that name)` : from);
      continue;
    }
    if (used.has(item)) throw new Error(`${from} is in the list twice.`);
    used.add(item);
    entries.push(
      to ? { item, name: withExt(item, to) } : { item, skip: "no new name in the list" },
    );
  }
  return { entries, notFound };
}

/**
 * Checks the new names together. `taken(dir)` lists every name now in a folder. `onConflict`: "stop" reports a clash,
 * "number" gives the later file the next free " (2)", "skip" leaves it alone.
 */
function check(entries, { taken, onConflict = "stop" }) {
  const changes = [];
  const skipped = [];
  const problems = [];
  const moving = new Set(
    entries.filter((e) => e.name !== undefined && e.name !== e.item.name).map((e) => e.item.path),
  );
  // Every name that stays in each folder: files outside this rename, and files it leaves as they are.
  const busy = new Map();
  const busyIn = (dir) => {
    if (!busy.has(dir))
      busy.set(
        dir,
        new Map(
          taken(dir)
            .filter((name) => !moving.has(path.join(dir, name)))
            .map((name) => [keyOf(name), name]),
        ),
      );
    return busy.get(dir);
  };
  let unchanged = 0;
  for (const { item, name, skip } of entries) {
    if (skip !== undefined) {
      skipped.push({ file: item.name, reason: skip });
      continue;
    }
    if (name === item.name) {
      unchanged += 1;
      continue;
    }
    const names = busyIn(item.dir);
    let final = name;
    const wrong = nameProblem(final, item.dir);
    if (wrong) {
      problems.push({ from: item.name, to: name, problem: wrong });
      names.set(keyOf(item.name), item.name);
      continue;
    }
    if (names.has(keyOf(final)) && onConflict === "number") {
      const { stem, ext } = splitName(name);
      for (let n = 2; names.has(keyOf(final)); n += 1) final = `${stem} (${n})${ext}`;
      const long = nameProblem(final, item.dir);
      if (long) {
        problems.push({ from: item.name, to: final, problem: long });
        continue;
      }
    }
    if (final === item.name) {
      names.set(keyOf(final), final);
      unchanged += 1;
      continue;
    }
    if (names.has(keyOf(final))) {
      const problem = `${names.get(keyOf(final))} is already used in this folder`;
      if (onConflict === "skip") {
        skipped.push({ file: item.name, reason: problem });
        // The file stays, so its own name is taken: any later file that wanted it is checked against it.
        const own = names.get(keyOf(item.name));
        if (own !== undefined) problems.push({ from: item.name, to: name, problem });
        names.set(keyOf(item.name), item.name);
      } else problems.push({ from: item.name, to: name, problem });
      continue;
    }
    names.set(keyOf(final), final);
    changes.push({
      dir: item.dir,
      from: item.name,
      to: final,
      size: item.size,
      mtimeMs: item.mtimeMs,
      ino: item.ino,
    });
  }
  return { changes, skipped, problems, unchanged };
}

module.exports = {
  splitName,
  nameProblem,
  keyOf,
  formatDate,
  changeCase,
  cleanStem,
  scoped,
  ordered,
  numbered,
  dated,
  fromExif,
  fromRows,
  check,
};
