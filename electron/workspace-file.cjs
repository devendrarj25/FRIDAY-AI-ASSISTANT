/**
 * FRIDAY · one file of the FRIDAY folder, for the toolkits that read or change text (main process)
 *
 *   locate      the real place of a path inside the folder: a link that leads out of it is refused, and so is a file
 *               that holds keys or passwords (the same rule as the kernel and the toolkit runtime)
 *   decodeText  bytes -> text, whatever Windows wrote: UTF-8 with or without a mark, UTF-16 (Notepad, PowerShell `>`)
 *               and the old Windows code page (Excel's plain CSV); bytes that are no text answer null
 *   encodeText  text -> bytes in the encoding the file had, or null when that encoding has no such letter
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const contract = require("./friday-contract.cjs");

/** The real path, or that of the nearest existing parent with the rest added. */
function realPath(target) {
  const rest = [];
  let current = target;
  for (;;) {
    try {
      return path.join(fs.realpathSync(current), ...rest);
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return target;
      rest.unshift(path.basename(current));
      current = parent;
    }
  }
}

/** `{ ok, path, relative }` inside `root`, or `{ ok: false, error }`. `keys` lets a file with keys through. */
function locate(root, rel, { keys = false } = {}) {
  const found = contract.resolveInside(root, rel);
  if (!found.ok) return found;
  const real = realPath(found.path);
  const inside = path.relative(realPath(path.resolve(root)), real);
  if (inside === ".." || inside.startsWith(`..${path.sep}`) || path.isAbsolute(inside))
    return { ok: false, error: "That path is a link to a place outside the FRIDAY folder." };
  const { isSensitivePath } = require("./toolkit-runtime.cjs");
  if (!keys && (isSensitivePath(found.relative) || isSensitivePath(inside)))
    return {
      ok: false,
      refused: true,
      error: "That file holds keys or passwords, so FRIDAY does not open it. Open it yourself.",
    };
  return found;
}

/** The old Windows code page, byte by byte. */
let ansi = null;
function ansiLetters() {
  if (!ansi) {
    const decoder = new TextDecoder("windows-1252");
    ansi = Array.from({ length: 256 }, (_, byte) => decoder.decode(Uint8Array.of(byte)));
  }
  return ansi;
}

/** `{ text, encoding }` ("utf8", "utf8-bom", "utf16le", "utf16be" or "ansi"), or null for bytes that are no text. */
function decodeText(bytes) {
  const buffer = Buffer.from(bytes || []);
  if (buffer[0] === 0xff && buffer[1] === 0xfe)
    return { text: buffer.subarray(2).toString("utf16le"), encoding: "utf16le" };
  if (buffer[0] === 0xfe && buffer[1] === 0xff) {
    const even = Buffer.from(buffer.subarray(2, buffer.length - (buffer.length % 2)));
    return { text: even.swap16().toString("utf16le"), encoding: "utf16be" };
  }
  if (buffer.includes(0)) return null;
  const mark = buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
    return { text, encoding: mark ? "utf8-bom" : "utf8" };
  } catch {
    const letters = ansiLetters();
    let text = "";
    for (const byte of buffer) text += letters[byte];
    return { text, encoding: "ansi" };
  }
}

function encodeText(text, encoding) {
  const value = String(text);
  if (encoding === "utf8-bom") return Buffer.from(`\uFEFF${value}`, "utf8");
  if (encoding === "utf16le") return Buffer.from(`\uFEFF${value}`, "utf16le");
  if (encoding === "utf16be") return Buffer.from(`\uFEFF${value}`, "utf16le").swap16();
  if (encoding !== "ansi") return Buffer.from(value, "utf8");
  const letters = ansiLetters();
  const byteOf = new Map(letters.map((letter, byte) => [letter, byte]));
  const out = [];
  for (const letter of value) {
    const byte = byteOf.get(letter);
    if (byte === undefined) return null;
    out.push(byte);
  }
  return Buffer.from(out);
}

module.exports = { locate, decodeText, encodeText };
