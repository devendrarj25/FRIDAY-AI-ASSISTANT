// FRIDAY · memory consolidation files (main process).
//
// The nightly memory consolidator (src/lib/friday/self/memory-consolidator.ts) keeps two kinds of small JSON files
// inside the FRIDAY root, and nothing else is reachable through this module:
//
//   memory/consolidations/<runId>.json   the full "before" copy of every row a run touched, written and flushed to
//                                        disk before the first row changes, so an undo restores it exactly.
//   memory/summaries/<date>.json         what a day's runs learned, changed and dropped.
//
// A write goes to a temporary file in the same folder, is flushed, and is then renamed over the target, so a power
// cut leaves the old file or the new one, never half of one. A name is a plain file name: no folder part, no dots
// that climb out, so a page cannot point this module at another file.
const fs = require("node:fs");
const path = require("node:path");

const KINDS = new Set(["consolidations", "summaries"]);
const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const MAX_BYTES = 32 * 1024 * 1024;
const MAX_LIST = 400;

const cleanKind = (kind) => (typeof kind === "string" && KINDS.has(kind) ? kind : "");
const cleanName = (name) =>
  typeof name === "string" && NAME_PATTERN.test(name) && !name.includes("..") ? name : "";

function target(folderOf, kind, name) {
  const k = cleanKind(kind);
  const n = cleanName(name);
  if (!k || !n) return null;
  return { dir: folderOf(k), file: path.join(folderOf(k), `${n}.json`) };
}

/** Writes one file atomically. Resolves true only after the bytes are flushed and the rename is done. */
async function write(folderOf, kind, name, body) {
  const spot = target(folderOf, kind, name);
  if (!spot) return false;
  let text;
  try {
    text = JSON.stringify(body);
  } catch {
    return false;
  }
  if (typeof text !== "string" || Buffer.byteLength(text) > MAX_BYTES) return false;
  const temp = `${spot.file}.${process.pid}.${Date.now().toString(36)}.tmp`;
  let handle;
  try {
    await fs.promises.mkdir(spot.dir, { recursive: true });
    handle = await fs.promises.open(temp, "w");
    await handle.writeFile(text, "utf8");
    await handle.sync();
    await handle.close();
    handle = undefined;
    await fs.promises.rename(temp, spot.file);
    return true;
  } catch {
    if (handle) await handle.close().catch(() => undefined);
    await fs.promises.rm(temp, { force: true }).catch(() => undefined);
    return false;
  }
}

/** The parsed body of one file, or null when it is missing or not JSON. */
async function read(folderOf, kind, name) {
  const spot = target(folderOf, kind, name);
  if (!spot) return null;
  try {
    const raw = await fs.promises.readFile(spot.file, "utf8");
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/** The file names (without `.json`) of one kind, newest name last. */
async function list(folderOf, kind) {
  const k = cleanKind(kind);
  if (!k) return [];
  try {
    const entries = await fs.promises.readdir(folderOf(k), { withFileTypes: true });
    return entries
      .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
      .map((entry) => entry.name.slice(0, -".json".length))
      .filter((name) => cleanName(name))
      .sort()
      .slice(-MAX_LIST);
  } catch {
    return [];
  }
}

module.exports = { write, read, list, cleanKind, cleanName, MAX_BYTES };
