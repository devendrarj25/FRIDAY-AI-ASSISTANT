/**
 * One table for the closing rows of setup, Doctor and the build, cut to the console by what the eye sees, not by
 * the number of code units: a Devanagari combining mark takes no column, a wide character takes two.
 *
 *   displayWidth(text)                          columns the text takes
 *   fit(text, width, { ellipsis })              the text cut to `width` columns with an ellipsis
 *   wrap(text, width)                           the text broken at spaces into lines of at most `width` columns
 *   pad(text, width, align)                     the text padded to `width` columns (setup's closing table uses it)
 *   renderTable(rows, columns, { width, unicode }) -> string
 *
 * The one helper of setup, Doctor and the build (one width, one byte format, one state vocabulary, one prefix):
 *
 *   PREFIX                                      `[FRIDAY]`, the one tag of a printed sentence (table rows carry none)
 *   consoleWidth(env, stream) / lineWidth(...)  console columns clamped to 61..81 / the longest printed line, 60..80
 *   say(text, { width, prefix })                a sentence wrapped to the line width, the prefix once, a hanging indent
 *   renderList(items, { width, indent })        `name  reason` rows with a hanging indent
 *   fitLine(text, { width })                        one printed line (or several) wrapped, its own tag kept as the hanging indent
 *   formatBytes(n) / formatDuration(ms)         `820.0 MB` (decimal, one decimal) / `6m52s`
 *   STATES, READY_MARKS, statusWord, normalizeState, countText     the one state vocabulary and its plural
 *
 * `columns` is `[{ key, title, align?: "left"|"right", min?, max?, wrap?, flex?, cut? }]`: `flex` takes a share of the
 * room left over, `cut` is how a cell that does not fit ends (`end` with an ellipsis, `middle`, or `never` for numbers,
 * versions, ids and sizes); a column of numbers is right-aligned and never cut. A row `{ section: "TITLE" }` is a
 * heading line over the rows that follow. A number and its unit (`4.1 s`, `820.0 MB`) never split across lines.
 * A row cell is a string, or
 * `{ text, ascii }` where `ascii` is the Roman spelling shown when the console cannot print Hindi (`unicode: false`).
 * A table is never wider than `width - 1`: a wide console cell wraps its own width otherwise, and the cursor then
 * lands one row too low. A column with `wrap: true` breaks into lines; any other cell that does not fit ends in an ellipsis.
 */
"use strict";

const COMBINING = /^\p{M}$/u;
const WIDE = [
  [0x1100, 0x115f],
  [0x2e80, 0xa4cf],
  [0xac00, 0xd7a3],
  [0xf900, 0xfaff],
  [0xfe30, 0xfe6f],
  [0xff00, 0xff60],
  [0xffe0, 0xffe6],
  [0x1f300, 0x1f64f],
  [0x1f900, 0x1f9ff],
  [0x20000, 0x3fffd],
];
// Zero-width space, joiners and marks, variation selectors, the byte order mark.
const INVISIBLE = new Set([0x200b, 0x200c, 0x200d, 0x200e, 0x200f, 0x2060, 0xfeff]);

/** Columns one character takes: 0 for a mark or a control, 2 for a wide character, else 1. */
function charWidth(char) {
  const code = char.codePointAt(0);
  if (code < 0x20 || (code >= 0x7f && code < 0xa0) || INVISIBLE.has(code)) return 0;
  if (code >= 0xfe00 && code <= 0xfe0f) return 0;
  if (COMBINING.test(char)) return 0;
  for (const [from, to] of WIDE) if (code >= from && code <= to) return 2;
  return 1;
}

/** Columns the text takes on a console, without colour codes. */
function displayWidth(text) {
  let total = 0;
  for (const char of String(text).replace(/\x1b\[[0-9;]*[A-Za-z]/g, "")) total += charWidth(char);
  return total;
}

/** The text cut to `width` columns; the cut ends in an ellipsis, and never splits a character from its marks. */
function fit(text, width, { ellipsis = "…" } = {}) {
  const value = String(text);
  if (displayWidth(value) <= width) return value;
  const mark = displayWidth(ellipsis) <= width ? ellipsis : "";
  const room = width - displayWidth(mark);
  let out = "";
  let used = 0;
  for (const char of value) {
    const w = charWidth(char);
    if (used + w > room) {
      // A mark that belongs to the last kept character stays with it; a new base character stops the cut.
      if (w === 0) continue;
      break;
    }
    out += char;
    used += w;
  }
  return `${out}${mark}`;
}

const NBSP = "\u00a0";
// A number and its unit stay one word (`4.1 s`, `820.0 MB`, `16.4 MB/s`), so a line never breaks between them.
const NUMBER_UNIT = /(\d(?:[.,]\d+)?) (ms|s|B|KB|MB|GB|TB)((?:\/s)?)(?![\p{L}\d])/gu;
const glue = (text) => String(text).replace(NUMBER_UNIT, `$1${NBSP}$2$3`);
const unglue = (text) => text.replace(/\u00a0/g, " ");

/** The text broken at spaces into lines; line `at` holds at most `widthOf(at)` columns (a longer word is cut). */
function wrapLines(text, widthOf) {
  const lines = [];
  let line = "";
  const limitOf = () => Math.max(1, widthOf(lines.length));
  for (const word of glue(text)
    .split(/[ \t\r\n\f\v]+/)
    .filter(Boolean)) {
    let rest = word;
    while (rest) {
      const limit = limitOf();
      const gap = line ? 1 : 0;
      if (displayWidth(rest) + gap + displayWidth(line) <= limit) {
        line = line ? `${line} ${rest}` : rest;
        rest = "";
      } else if (line) {
        lines.push(line);
        line = "";
      } else {
        let head = "";
        let used = 0;
        let taken = 0;
        for (const char of rest) {
          const w = charWidth(char);
          if (used + w > limit && w > 0) break;
          head += char;
          used += w;
          taken += char.length;
        }
        // A path or a command word that has to be cut breaks after a separator (`/`, `\\`, `-`, `.`) and not inside a name,
        // when that keeps at least a third of the line.
        if (taken < rest.length) {
          const at = Math.max(
            head.lastIndexOf("/"),
            head.lastIndexOf("\\"),
            head.lastIndexOf("-"),
            head.lastIndexOf("."),
          );
          if (at >= 0 && at + 1 >= Math.ceil(limit / 3) && at + 1 < head.length) {
            head = head.slice(0, at + 1);
            taken = head.length;
          }
        }
        lines.push(head);
        rest = rest.slice(taken || rest.length);
      }
    }
  }
  if (line) lines.push(line);
  return lines.length ? lines.map(unglue) : [""];
}

/** The text broken at spaces into lines of at most `width` columns (a word longer than that is cut). */
function wrap(text, width) {
  return wrapLines(text, () => width);
}

/** The text cut to `width` columns with the ellipsis in the middle: the start and the end of an id stay readable. */
function fitMiddle(text, width, { ellipsis = "…" } = {}) {
  const value = String(text);
  if (displayWidth(value) <= width) return value;
  const mark = displayWidth(ellipsis) < width ? ellipsis : "";
  const room = width - displayWidth(mark);
  const chars = [...value];
  const take = (list, budget) => {
    const out = [];
    let used = 0;
    for (const char of list) {
      const w = charWidth(char);
      if (used + w > budget && w > 0) break;
      out.push(char);
      used += w;
    }
    return out;
  };
  const head = take(chars, Math.ceil(room / 2)).join("");
  const tail = take(chars.slice().reverse(), Math.floor(room / 2))
    .reverse()
    .join("");
  return `${head}${mark}${tail}`;
}

/** A wheel's file name without `.whl` and its python/abi/platform tags (`torch-2.11.0+cu130`); any other id as it is. */
function compactId(id) {
  const value = String(id ?? "");
  return /\.whl$/i.test(value)
    ? value.replace(/\.whl$/i, "").replace(/-(?:cp|py|pp)\d[\w.]*-[^-]+-[^-]+$/i, "")
    : value;
}

/**
 * An id (a model, a file, a wheel) cut to `width` columns so the part that tells it from its neighbours stays: a wheel
 * name loses `.whl` and its python/abi/platform tags (`torch-2.11.0+cu130-cp314-cp314-win_amd64.whl` is
 * `torch-2.11.0+cu130`); any other name keeps about 60% from its start (the family) and 40% from its end (the quant or
 * variant) around one `…`. `headShare` moves that split (0..1); `shortIds` uses it to keep a board's ids apart.
 */
function shortId(id, width, { headShare = 0.6 } = {}) {
  let value = String(id ?? "");
  if (displayWidth(value) <= width) return value;
  value = compactId(value);
  if (displayWidth(value) <= width) return value;
  if (width < 2) return [...value].slice(0, Math.max(0, width)).join("");
  const room = width - 1;
  const chars = [...value];
  const takeFrom = (list, budget) => {
    const out = [];
    let used = 0;
    for (const char of list) {
      const w = charWidth(char);
      if (used + w > budget && w > 0) break;
      out.push(char);
      used += w;
    }
    return out;
  };
  const headRoom = Math.max(1, Math.min(room - 1, Math.round(room * headShare)));
  const head = takeFrom(chars, headRoom).join("");
  const tail = takeFrom(chars.slice().reverse(), room - displayWidth(head))
    .reverse()
    .join("");
  return `${head}…${tail}`;
}

/** `id -> short` for every id of one board at `width`: ids that would print the same are re-cut with another split until they differ. */
function shortIds(ids, width) {
  const list = [...new Set(ids.map((id) => String(id ?? "")))];
  const out = new Map(list.map((id) => [id, shortId(id, width)]));
  for (const share of [0.5, 0.4, 0.3, 0.7, 0.8]) {
    const seen = new Map();
    for (const [id, text] of out) seen.set(text, [...(seen.get(text) || []), id]);
    const clashes = [...seen.values()].filter((group) => group.length > 1);
    if (!clashes.length) break;
    for (const group of clashes)
      for (const id of group) out.set(id, shortId(id, width, { headShare: share }));
  }
  return out;
}

const pad = (text, width, align) => {
  const gap = Math.max(0, width - displayWidth(text));
  return align === "right" ? `${" ".repeat(gap)}${text}` : `${text}${" ".repeat(gap)}`;
};

/** The text of a cell for this console: the Roman spelling when it cannot print Hindi, `?` for what is left. */
function cellText(cell, unicode) {
  const base =
    cell && typeof cell === "object" ? (unicode ? cell.text : (cell.ascii ?? cell.text)) : cell;
  const text = String(base ?? "").replace(/[\r\n]+/g, " ");
  return unicode ? text : text.replace(/[^\x20-\x7e]/g, "?");
}

const GAP = 2;
/** The longest word (a path, a command) a wrapping column keeps whole while another column can still give room. */
const WORD_FLOOR = 26;
const NUMERIC = /^[-+]?\d[\d.,]*(?: ?(?:%|ms|s|[KMGT]?B)(?:\/s)?)?$/;

/** A column whose every filled cell is a number (with its unit) is right-aligned and never cut. */
function numericColumn(cells, at) {
  const filled = cells.map((row) => row[at].trim()).filter((text) => text !== "" && text !== "-");
  return filled.length > 0 && filled.every((text) => NUMERIC.test(text));
}

/**
 * A `hold` column carries a command to copy, so its words are never cut. While the other columns keep a readable width
 * (12 columns for a wrapping one) it keeps its longest word whole; when they cannot, the column leaves the table and
 * each row's text is printed on its own line under the row (`NEXT  command`), broken at spaces only: a word wider than the
 * console overflows its own line instead of being cut.
 */
function holdPlan(rows, columns, room, unicode) {
  const at = columns.findIndex((col) => col.hold);
  if (at < 0) return { columns, below: null };
  const col = columns[at];
  const textOf = (row) => cellText(row[col.key], unicode);
  const data = rows.filter((row) => !(row && typeof row.section === "string"));
  const longest = Math.max(
    0,
    ...data.flatMap((row) =>
      glue(textOf(row))
        .split(/\s+/)
        .map((word) => displayWidth(word)),
    ),
  );
  const others = columns.filter((_, i) => i !== at);
  // What the other columns keep: a never-cut column its longest cell, a wrapping one its longest word (up to WORD_FLOOR).
  const longestWord = (c) =>
    Math.max(
      12,
      ...data.flatMap((row) =>
        glue(cellText(row[c.key], unicode))
          .split(/\s+/)
          .map((word) => Math.min(displayWidth(word), WORD_FLOOR)),
      ),
    );
  const longestCell = (c) =>
    Math.max(
      displayWidth(cellText(c.title ?? c.key, unicode)),
      ...data.map((row) => displayWidth(cellText(row[c.key], unicode))),
    );
  const minimum = others.reduce(
    (n, c) => n + (c.wrap ? longestWord(c) : c.cut === "never" ? longestCell(c) : 6),
    0,
  );
  if (minimum + GAP * others.length + longest <= room) {
    return {
      columns: columns.map((c, i) =>
        i === at ? { ...c, hold: false, min: Math.max(c.min ?? 1, longest) } : c,
      ),
      below: null,
    };
  }
  return { columns: others, below: { label: cellText(col.title ?? col.key, unicode), textOf } };
}

/** The text broken at spaces only: a word wider than `limit` stays whole on a line of its own (it overflows). */
function holdLines(text, limit) {
  const lines = [];
  let line = "";
  for (const word of glue(text).split(/\s+/).filter(Boolean)) {
    if (line && displayWidth(line) + 1 + displayWidth(word) > limit) {
      lines.push(line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  if (line) lines.push(line);
  return lines.map(unglue);
}

function renderTable(rows, allColumns, { width = 100, unicode = true } = {}) {
  const ellipsis = unicode ? "…" : "...";
  const room = Math.max(10, Number(width) - 1);
  const { columns, below } = holdPlan(rows, allColumns, room, unicode);
  const isSection = (row) => row && typeof row.section === "string";
  const body = rows.filter((row) => !isSection(row));
  const cells = body.map((row) => columns.map((col) => cellText(row[col.key], unicode)));
  const heads = columns.map((col) => cellText(col.title ?? col.key, unicode));
  const longestOf = (at) =>
    Math.max(displayWidth(heads[at]), ...cells.map((row) => displayWidth(row[at])));
  const numeric = columns.map((col, at) => numericColumn(cells, at));
  const aligns = columns.map((col, at) => col.align ?? (numeric[at] ? "right" : "left"));
  const never = columns.map(
    (col, at) => col.cut === "never" || (col.cut === undefined && numeric[at]),
  );
  const wanted = columns.map((col, at) =>
    Math.max(col.min ?? 1, Math.min(col.max ?? Infinity, longestOf(at))),
  );
  const sizes = wanted.slice();
  const gaps = GAP * Math.max(0, columns.length - 1);
  const sum = () => sizes.reduce((total, n) => total + n, 0);
  // Room left over goes to the `flex` columns by their share, never past what their longest cell needs.
  let spare = room - sum() - gaps;
  const flexed = columns
    .map((col, at) => ({ at, share: Number(col.flex) || 0 }))
    .filter((c) => c.share > 0);
  while (spare > 0 && flexed.length) {
    const open = flexed.filter((c) => sizes[c.at] < longestOf(c.at));
    if (!open.length) break;
    const shares = open.reduce((total, c) => total + c.share, 0);
    let given = 0;
    for (const c of open) {
      const add = Math.min(
        longestOf(c.at) - sizes[c.at],
        Math.max(1, Math.floor((spare * c.share) / shares)),
        spare - given,
      );
      if (add > 0) {
        sizes[c.at] += add;
        given += add;
      }
    }
    if (given <= 0) break;
    spare -= given;
  }
  // Too wide: take columns off the widest one that may shrink until the table fits. A column that is never cut keeps
  // what its longest cell needs until nothing else can give; a floor of 4 columns each otherwise.
  // A wrap column keeps its longest word whole (up to WORD_FLOOR columns: a path or a command) until nothing else can give.
  const wordOf = columns.map((col, at) =>
    col.wrap
      ? Math.max(
          0,
          ...cells.flatMap((row) =>
            glue(row[at])
              .split(/\s+/)
              .map((word) => displayWidth(word)),
          ),
        )
      : 0,
  );
  const floorOf = (i, last) =>
    never[i] && !last
      ? Math.max(wanted[i], columns[i].min ?? 1)
      : Math.max(4, columns[i].min ?? 1, last ? 0 : Math.min(wordOf[i], WORD_FLOOR, wanted[i]));
  let over = sum() + gaps - room;
  for (const last of [false, true]) {
    while (over > 0) {
      let at = -1;
      for (let i = 0; i < sizes.length; i++) {
        if (sizes[i] > floorOf(i, last) && (at === -1 || sizes[i] > sizes[at])) at = i;
      }
      if (at === -1) break;
      sizes[at] -= 1;
      over -= 1;
    }
  }
  const cutOf = (text, at) =>
    columns[at].cut === "middle"
      ? fitMiddle(text, sizes[at], { ellipsis })
      : fit(text, sizes[at], { ellipsis });
  const line = (parts) =>
    parts
      .map((text, at) => pad(text, sizes[at], aligns[at]))
      .join(" ".repeat(GAP))
      .trimEnd();
  const out = [
    line(heads.map((text, at) => cutOf(text, at))),
    "-".repeat(Math.min(room, sum() + gaps)),
  ];
  let next = 0;
  for (const row of rows) {
    if (isSection(row)) {
      out.push(...wrap(cellText(row.section, unicode), room));
      continue;
    }
    const row_ = cells[next++];
    const pieces = row_.map((text, at) =>
      columns[at].wrap ? wrap(text, sizes[at]) : [cutOf(text, at)],
    );
    const height = Math.max(...pieces.map((p) => p.length));
    for (let i = 0; i < height; i++) out.push(line(pieces.map((p) => p[i] ?? "")));
    const command = below ? below.textOf(row).trim() : "";
    if (command) {
      const pad_ = " ".repeat(displayWidth(below.label));
      const lead = GAP + displayWidth(below.label) + 1;
      holdLines(command, Math.max(10, room - lead)).forEach((piece, i) => {
        out.push(`${" ".repeat(GAP)}${i === 0 ? below.label : pad_} ${piece}`);
      });
    }
  }
  return out.join("\n");
}

/* ----------------------------------------------------------------------------- width, sentences, lists */

const PREFIX = "[FRIDAY]";
const clamp = (n, low, high) => Math.min(high, Math.max(low, n));

/** Console columns, clamped to 61..81: FRIDAY_COLUMNS, else the stream's columns, else 80. */
function consoleWidth(env = process.env, stream = process.stdout) {
  const given = Number(env && env.FRIDAY_COLUMNS) || Number(stream && stream.columns) || 80;
  return clamp(Math.floor(given), 61, 81);
}

/** The longest line any command prints (60..80): one less than the console, so the cursor never wraps. */
function lineWidth(env = process.env, stream = process.stdout) {
  return consoleWidth(env, stream) - 1;
}

/** A sentence wrapped to the line width: the prefix once, the next lines indented under the text. */
function say(text, { width = lineWidth(), prefix = PREFIX } = {}) {
  const lead = prefix ? `${prefix} ` : "";
  const lines = wrap(String(text ?? ""), Math.max(10, width - displayWidth(lead)));
  return lines
    .map((part, at) => `${at === 0 ? lead : " ".repeat(displayWidth(lead))}${part}`.trimEnd())
    .join("\n");
}

/** The lead of a printed line that stays as the hanging indent: `[FRIDAY] VERSION  `, `[FRIDAY] error    `, or plain spaces. */
const LINE_LEAD = /^(\[FRIDAY\] +(?:[A-Z]{2,}(?: [A-Z]+)? +|[A-Za-z]+ {2,})?|\s+)/;

/** A printed line that is wider than the line width, wrapped under its own tag; a line that fits is returned unchanged. */
function fitLine(text, { width = lineWidth() } = {}) {
  return String(text ?? "")
    .split("\n")
    .map((line) => {
      if (displayWidth(line) <= width) return line;
      const lead = (LINE_LEAD.exec(line) || [""])[0];
      const hang = " ".repeat(displayWidth(lead));
      const body = glue(line.slice(lead.length));
      const room = Math.max(10, width - displayWidth(lead));
      const parts = [];
      let current = "";
      for (const word of body.split(/\s+/).filter(Boolean)) {
        if (current && displayWidth(current) + 1 + displayWidth(word) > room) {
          parts.push(current);
          current = word;
        } else current = current ? `${current} ${word}` : word;
      }
      if (current) parts.push(current);
      // a word wider than the room (a link, a path) stays whole on its own line: cutting it would break it
      return parts
        .map((part, at) => `${at === 0 ? lead : hang}${unglue(part)}`.trimEnd())
        .join("\n");
    })
    .join("\n");
}

/** `name  reason` rows; a reason that does not fit hangs two columns under the name. */
function renderList(items, { width = lineWidth(), indent = 2 } = {}) {
  const lead = " ".repeat(Math.max(0, indent));
  const hang = `${lead}  `;
  const out = [];
  for (const item of items || []) {
    const name = String((item && item.name) ?? "");
    const reason = String((item && item.reason) ?? "");
    const text = reason ? `${name}${NBSP}${NBSP}${reason}` : name;
    const lines = wrapLines(text, (at) =>
      Math.max(10, width - displayWidth(at === 0 ? lead : hang)),
    );
    lines.forEach((part, at) => out.push(`${at === 0 ? lead : hang}${part}`.trimEnd()));
  }
  return out.join("\n");
}

/* --------------------------------------------------------------------------------- bytes and durations */

const BYTE_UNITS = ["B", "KB", "MB", "GB", "TB"];

/** Bytes as the owner reads them everywhere: decimal units, one decimal (`0 B`, `512 B`, `1.5 KB`, `820.0 MB`, `-` unknown). */
function formatBytes(bytes) {
  if (bytes === null || bytes === undefined || bytes === "") return "-";
  const value = Number(bytes);
  if (!Number.isFinite(value) || value < 0) return "-";
  if (value < 1000) return `${Math.round(value)} B`;
  let unit = 1;
  let scaled = value / 1000;
  // 999 950 000 B is 999.95 MB: it rounds up to the next unit instead of printing `1000.0 MB`.
  while (unit < BYTE_UNITS.length - 1 && Math.round(scaled * 10) / 10 >= 1000) {
    scaled /= 1000;
    unit += 1;
  }
  return `${scaled.toFixed(1)} ${BYTE_UNITS[unit]}`;
}

/** Elapsed time: `850 ms`, `4.1 s`, `6m52s`, `1h03m`. */
function formatDuration(ms) {
  const value = Number(ms);
  if (!Number.isFinite(value) || value < 0) return "-";
  if (value < 1000) return `${Math.round(value)} ms`;
  if (Math.round(value / 100) / 10 < 60) return `${(value / 1000).toFixed(1)} s`;
  const seconds = Math.round(value / 1000);
  const two = (n) => String(n).padStart(2, "0");
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m${two(seconds % 60)}s`;
  return `${Math.floor(seconds / 3600)}h${two(Math.floor((seconds % 3600) / 60))}m`;
}

/* ----------------------------------------------------------------------------------- one state vocabulary */

const STATES = Object.freeze([
  "DONE",
  "KEPT",
  "UPDATED",
  "FAILED",
  "NEEDS YOU",
  "FIXED",
  "STILL BROKEN",
  "NOTICE",
]);
const READY_MARKS = Object.freeze(["PASS", "NOTICE", "SKIP"]);

const LEGACY_STATES = new Map(
  Object.entries({
    DONE: ["ok", "installed", "done", "ready", "pass", "passed"],
    // What this PC does not get is a plan decision (data), never a printed word: an old "skip" or "left out" reads as KEPT.
    KEPT: [
      "kept",
      "reused",
      "verified",
      "already",
      "already on disk",
      "already current",
      "skip",
      "skipped",
      "left out",
      "not needed",
      "info",
    ],
    UPDATED: ["updated"],
    FAILED: ["fail", "failed", "missing", "error"],
    NOTICE: ["warn", "warning", "notice"],
    "NEEDS YOU": ["owner", "needs you", "needs owner"],
    FIXED: ["fixed"],
    "STILL BROKEN": ["still broken"],
  }).flatMap(([state, words]) => words.map((word) => [word, state])),
);

/** An older state word (`ok`, `PASS`, `FAIL`, `MISSING`, `WARN`, `INFO`, `left out` ...) as one of STATES; null when unknown. */
function normalizeState(legacy) {
  const key = String(legacy ?? "")
    .trim()
    .toLowerCase()
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ");
  return LEGACY_STATES.get(key) ?? null;
}

/** The word a state is printed as: one of STATES, `NOTICE` for anything unknown. */
function statusWord(state) {
  return normalizeState(state) ?? "NOTICE";
}

/** `1 item` or `3 items` (a noun ending in y, s, x, ch or sh takes its own plural). */
function countText(n, noun = "item") {
  const count = Number(n) || 0;
  if (count === 1) return `1 ${noun}`;
  const plural = /[^aeiou]y$/i.test(noun)
    ? `${noun.slice(0, -1)}ies`
    : /(s|x|ch|sh)$/i.test(noun)
      ? `${noun}es`
      : `${noun}s`;
  return `${count} ${plural}`;
}

module.exports = {
  renderTable,
  displayWidth,
  charWidth,
  fit,
  fitMiddle,
  shortId,
  shortIds,
  compactId,
  wrap,
  wrapLines,
  cellText,
  pad,
  PREFIX,
  consoleWidth,
  lineWidth,
  say,
  fitLine,
  renderList,
  formatBytes,
  formatDuration,
  STATES,
  READY_MARKS,
  statusWord,
  normalizeState,
  countText,
};
