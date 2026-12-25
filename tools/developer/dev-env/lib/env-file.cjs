// FRIDAY · tools/developer/dev-env · lib/env-file
//
// Reads a .env file for its KEY names and its shape. No value ever leaves this module: the answer carries names, line
// numbers and yes/no facts only.
"use strict";

const PLACEHOLDER =
  /^(?:x{3,}|<.*>|\.{3,}|\[.*\]|change[_-]?me|your[_-].*|todo|replace[_-]?me|example|placeholder|dummy)$/i;

/** Notepad's "Unicode" and `echo … > .env` in Windows PowerShell write UTF-16 with this mark in front. */
const isUtf16 = (bytes) => bytes.length > 1 && bytes[0] === 0xff && bytes[1] === 0xfe;
const decode = (bytes) => bytes.toString(isUtf16(bytes) ? "utf16le" : "utf8");

/** `{ keys, empty, placeholders, duplicates, badLines }` of one file's text. */
function parse(text) {
  const keys = [];
  const values = new Map();
  const duplicates = new Set();
  const badLines = [];
  const lines = String(text || "")
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line || line.startsWith("#")) continue;
    const match = line.match(/^(?:export\s+)?([A-Za-z_][\w.-]*)\s*=\s*(.*)$/);
    if (!match) {
      badLines.push(i + 1);
      continue;
    }
    const [, key, rest] = match;
    let value = rest;
    const quote = /^["'`]/.test(rest) ? rest[0] : "";
    if (quote) {
      // A quoted value may run over several lines (a key file pasted in); its lines are part of the value.
      let body = rest.slice(1);
      const start = i;
      while (!closes(body, quote) && i + 1 < lines.length) body += `\n${lines[(i += 1)]}`;
      if (!closes(body, quote)) {
        badLines.push(start + 1);
        i = start;
      }
      value = body.replace(new RegExp(`${quote}[^${quote}]*$`), "");
    } else value = rest.replace(/\s+#.*$/, "").trim();
    if (values.has(key)) duplicates.add(key);
    else keys.push(key);
    values.set(key, value);
  }
  return {
    keys,
    empty: keys.filter((key) => !values.get(key)),
    placeholders: keys.filter((key) => PLACEHOLDER.test(values.get(key))),
    duplicates: [...duplicates],
    badLines,
  };
}

function closes(body, quote) {
  for (let i = 0; i < body.length; i += 1) {
    if (body[i] === "\\" && quote === '"') i += 1;
    else if (body[i] === quote) return true;
  }
  return false;
}

/** The live file against its example. */
function compare(live, example) {
  const has = new Set(live.keys);
  const wanted = new Set(example.keys);
  return {
    missing: example.keys.filter((key) => !has.has(key)),
    extra: live.keys.filter((key) => !wanted.has(key)),
  };
}

module.exports = { decode, isUtf16, parse, compare };
