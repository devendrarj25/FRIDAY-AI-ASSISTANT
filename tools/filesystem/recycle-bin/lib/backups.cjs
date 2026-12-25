// FRIDAY · tools/filesystem/recycle-bin · lib/backups
//
// The copies FRIDAY keeps by herself: what fs.delete moved into <workspace>/.friday-trash, the copy fs.write made of a
// file before she wrote over it (.friday-trash/before-write), and the originals a search-and-replace changed
// (backup/toolkits/code-search/<time>). Lists them, and says where each came from when that is known.
const fs = require("node:fs");
const path = require("node:path");

const TRASH = ".friday-trash";
const BEFORE = "before-write";
const REPLACED = path.join("backup", "toolkits", "code-search");
/** fs.delete's own record of where an item was: one JSON line `{ kept, from }` per deletion. */
const ORIGINS = "origins.jsonl";
/** "20261219-101500-plan.txt" and "20261219-101500-2-plan.txt". */
const STAMPED = /^(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d)-(?:([2-9]|\d\d+)-)?(.+)$/;
const MAX_FILES = 5000;

/** The time and the old name in a kept copy's name (local time, as the kernel writes it). */
function readStamp(name) {
  const hit = STAMPED.exec(name);
  if (!hit) return null;
  const [, y, mo, d, h, mi, s, , rest] = hit;
  const at = new Date(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s));
  return Number.isFinite(at.getTime()) ? { at: at.getTime(), name: rest } : null;
}

function origins(root) {
  const map = new Map();
  try {
    const text = fs.readFileSync(path.join(root, TRASH, ORIGINS), "utf8");
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const row = JSON.parse(line);
        if (typeof row.kept === "string" && typeof row.from === "string")
          map.set(row.kept, row.from);
      } catch {
        /* a cut line names nothing */
      }
    }
  } catch {
    /* nothing was recorded */
  }
  return map;
}

const slash = (text) => text.replace(/\\/g, "/");

function rowOf(root, abs, kind, extra) {
  const stat = fs.lstatSync(abs);
  if (stat.isSymbolicLink()) return null;
  return {
    id: slash(path.relative(root, abs)),
    kind,
    type: stat.isDirectory() ? "folder" : "file",
    bytes: stat.isDirectory() ? null : stat.size,
    abs,
    ...extra(stat),
  };
}

function stampedRows(root, dir, kind, from) {
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const out = [];
  for (const name of names) {
    if (name === BEFORE || name === ORIGINS) continue;
    const stamp = readStamp(name);
    if (!stamp) continue;
    try {
      const row = rowOf(root, path.join(dir, name), kind, () => ({
        name: stamp.name,
        at: stamp.at,
      }));
      if (!row) continue;
      const old = from.get(row.id) || null;
      out.push({ ...row, from: old, ...(old ? { name: slash(old).split("/").pop() } : {}) });
    } catch {
      /* it went away while the list was made */
    }
  }
  return out;
}

/** The originals of a search-and-replace, one row per file, their path below the folder that was searched kept. */
function replacedRows(root) {
  const out = [];
  const walk = (dir, runDir) => {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (out.length >= MAX_FILES) return;
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(abs, runDir || abs);
      else if (entry.isFile() && runDir) {
        try {
          // The run's folder is named by its time: 2026-12-19T10-15-00-000Z.
          const named = path
            .basename(runDir)
            .replace(/^(\d{4}-\d\d-\d\dT\d\d)-(\d\d)-(\d\d)-(\d{3}Z)$/, "$1:$2:$3.$4");
          const made = Date.parse(named) || fs.statSync(runDir).mtimeMs;
          const row = rowOf(root, abs, "before-replace", () => ({ name: entry.name, at: made }));
          if (row) out.push({ ...row, from: null, below: slash(path.relative(runDir, abs)) });
        } catch {
          /* it went away while the list was made */
        }
      }
    }
  };
  walk(path.join(root, REPLACED), null);
  return out;
}

/** Every copy, newest first. */
function listBackups(root) {
  const from = origins(root);
  return [
    ...stampedRows(root, path.join(root, TRASH), "deleted", from),
    ...stampedRows(root, path.join(root, TRASH, BEFORE), "before-write", from),
    ...replacedRows(root),
  ].sort((a, b) => b.at - a.at);
}

module.exports = { readStamp, listBackups, TRASH, BEFORE, ORIGINS };
