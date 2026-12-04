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
 * `columns` is `[{ key, title, align?: "left"|"right", min?, max?, wrap? }]`; a row cell is a string, or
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

/** The text broken at spaces into lines of at most `width` columns (a word longer than that is cut). */
function wrap(text, width) {
  const limit = Math.max(1, width);
  const lines = [];
  let line = "";
  for (const word of String(text).split(/\s+/).filter(Boolean)) {
    let rest = word;
    while (rest) {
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
        lines.push(head);
        rest = rest.slice(taken || rest.length);
      }
    }
  }
  if (line) lines.push(line);
  return lines.length ? lines : [""];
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

function renderTable(rows, columns, { width = 100, unicode = true } = {}) {
  const ellipsis = unicode ? "…" : "...";
  const room = Math.max(10, Number(width) - 1);
  const cells = rows.map((row) => columns.map((col) => cellText(row[col.key], unicode)));
  const heads = columns.map((col) => cellText(col.title ?? col.key, unicode));
  const wanted = columns.map((col, at) => {
    const longest = Math.max(displayWidth(heads[at]), ...cells.map((row) => displayWidth(row[at])));
    return Math.max(col.min ?? 1, Math.min(col.max ?? Infinity, longest));
  });
  const sizes = wanted.slice();
  const gaps = GAP * Math.max(0, columns.length - 1);
  // Too wide: take columns off the widest one that may shrink until the table fits (a floor of 4 columns each).
  let over = sizes.reduce((sum, n) => sum + n, 0) + gaps - room;
  while (over > 0) {
    let at = -1;
    for (let i = 0; i < sizes.length; i++) {
      if (sizes[i] > Math.max(4, columns[i].min ?? 1) && (at === -1 || sizes[i] > sizes[at]))
        at = i;
    }
    if (at === -1) break;
    sizes[at] -= 1;
    over -= 1;
  }
  const line = (parts) =>
    parts
      .map((text, at) => pad(text, sizes[at], columns[at].align))
      .join(" ".repeat(GAP))
      .trimEnd();
  const out = [
    line(heads.map((text, at) => fit(text, sizes[at], { ellipsis }))),
    "-".repeat(Math.min(room, sizes.reduce((s, n) => s + n, 0) + gaps)),
  ];
  for (const row of cells) {
    const pieces = row.map((text, at) =>
      columns[at].wrap ? wrap(text, sizes[at]) : [fit(text, sizes[at], { ellipsis })],
    );
    const height = Math.max(...pieces.map((p) => p.length));
    for (let i = 0; i < height; i++) out.push(line(pieces.map((p) => p[i] ?? "")));
  }
  return out.join("\n");
}

module.exports = { renderTable, displayWidth, charWidth, fit, wrap, cellText, pad };
