// FRIDAY · tools/filesystem/code-search · lib/parse-rg
//
// Pure parsers for ripgrep's output, so the tests run on fixture text without ripgrep.

const path = require("node:path");

const MAX_LINE = 2000;

function textOf(field) {
  if (!field || typeof field !== "object") return "";
  if (typeof field.text === "string") return field.text;
  if (typeof field.bytes === "string") return Buffer.from(field.bytes, "base64").toString("utf8");
  return "";
}

const clip = (line) => {
  const one = String(line).replace(/\r?\n$/, "");
  return one.length > MAX_LINE ? `${one.slice(0, MAX_LINE)}…` : one;
};

const relativeTo = (base, file) => {
  if (!base) return file.replace(/\\/g, "/");
  const rel = path.relative(base, file);
  return (rel && !rel.startsWith("..") ? rel : file).replace(/\\/g, "/");
};

/**
 * `rg --json` output -> { hits:[{file, line, text, ranges:[[start,end]], before:[], after:[]}], files, truncated }.
 * `base` makes the file names relative; `maxHits` cuts the list (truncated:true); `context` is the -C value;
 * `skip(absPath)` drops a file's matches (credential files are never reported).
 */
function parseRgJson(stdout, { base = "", maxHits = 200, context = 0, skip = null } = {}) {
  const hits = [];
  const files = new Set();
  let truncated = false;
  let pending = [];
  let pendingFile = "";
  let last = null;
  for (const raw of String(stdout || "").split("\n")) {
    if (!raw.trim()) continue;
    let message;
    try {
      message = JSON.parse(raw);
    } catch {
      continue;
    }
    const data = message && message.data;
    if (!data) continue;
    if (message.type === "begin") {
      pending = [];
      pendingFile = textOf(data.path);
      last = null;
      continue;
    }
    if (message.type === "context") {
      const file = textOf(data.path);
      const entry = { line: data.line_number, text: clip(textOf(data.lines)) };
      if (last && last.abs === file && entry.line > last.line && entry.line - last.line <= context)
        last.after.push(entry);
      else {
        if (pendingFile !== file) pending = [];
        pendingFile = file;
        pending.push(entry);
      }
      continue;
    }
    if (message.type !== "match") continue;
    if (skip && skip(textOf(data.path))) continue;
    if (hits.length >= maxHits) {
      truncated = true;
      continue;
    }
    const abs = textOf(data.path);
    const hit = {
      abs,
      file: relativeTo(base, abs),
      line: data.line_number,
      text: clip(textOf(data.lines)),
      ranges: (Array.isArray(data.submatches) ? data.submatches : []).map((m) => [m.start, m.end]),
      before:
        pendingFile === abs ? pending.filter((p) => p.line < data.line_number).slice(-context) : [],
      after: [],
    };
    pending = [];
    files.add(hit.file);
    hits.push(hit);
    last = hit;
  }
  return { hits: hits.map(({ abs: _abs, ...rest }) => rest), files: files.size, truncated };
}

/** `rg --count-matches --with-filename` lines ("path:N"; Windows paths keep their drive colon). */
function parseRgCount(stdout, { base = "", skip = null } = {}) {
  const perFile = [];
  for (const raw of String(stdout || "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const at = line.lastIndexOf(":");
    if (at <= 0) continue;
    const count = Number(line.slice(at + 1));
    if (!Number.isFinite(count)) continue;
    if (skip && skip(line.slice(0, at))) continue;
    perFile.push({ file: relativeTo(base, line.slice(0, at)), count });
  }
  perFile.sort((a, b) => b.count - a.count || a.file.localeCompare(b.file));
  return { total: perFile.reduce((sum, f) => sum + f.count, 0), files: perFile.length, perFile };
}

/** Plain path-per-line output (`rg --files`, `rg -l`, `fd`). */
function parseLines(stdout, { base = "", max = Infinity } = {}) {
  const out = [];
  for (const raw of String(stdout || "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (out.length >= max) return { paths: out, truncated: true };
    out.push(relativeTo(base, line));
  }
  return { paths: out, truncated: false };
}

module.exports = { parseRgJson, parseRgCount, parseLines, relativeTo };
