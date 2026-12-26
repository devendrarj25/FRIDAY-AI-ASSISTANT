// FRIDAY · which added capability may run (config/security/capability-trust.json).
//
// The one record that says so, kept outside every pack (and, like all of config/security, out of git and the installer).
// A manifest's own words about being tested, enabled or safe are only its author's. A row names an item of any tree and
// the exact hash (tool-pack.cjs packHash) that passed its check, or that the owner switched on himself. Other bytes on
// disk are not that item any more.
//
//   status   "verified" (its check passed), "owner" (he turned it on untested), "release" (Update content placed it),
//            "pending" (a new version waits for its check), "failed" (`error` says why it stays off)
//   check    the last check as FRIDAY saw it: `applied` (the switches she wrote, so a different one now is his own choice),
//            `choices` (what he set himself, kept across updates), `trusted` (the hash and tiers his "on" holds for),
//            `previous` (the kept version a failed check goes back to), `warningsCleared`
//   here     true: it was in his folder and on before this record began (capabilities.cjs adoptTrust), so it is on without
//            a switch of its own
//   source   where it came from, as the main process saw it; shadowedSwitches  the switches of the shipped item it covers
const fs = require("node:fs");
const path = require("node:path");

const safeWrite = require("./safe-write.cjs");

const FILE = path.join("config", "security", "capability-trust.json");
const SCHEMA = 1;
const PASSING = new Set(["verified", "owner", "release"]);
const MAX_ROWS = 5000;

const isPlain = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const own = (object, key) => Object.prototype.hasOwnProperty.call(object || {}, key);
const fileOf = (workspaceRoot) => path.join(workspaceRoot, FILE);

function parse(file) {
  try {
    const value = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
    return isPlain(value) && isPlain(value.items) ? value : null;
  } catch {
    return null;
  }
}

/** The stamp of the record on disk; "" while there is none. */
function token(workspaceRoot) {
  if (!workspaceRoot) return "";
  const stat = fs.statSync(fileOf(workspaceRoot), { throwIfNoEntry: false });
  return stat ? `${stat.size}:${stat.mtimeMs}:${stat.ino}` : "";
}

const cache = new Map();

/** `{ exists, items }`. A damaged record is read from its backup; with neither, nothing is trusted. */
function read(workspaceRoot) {
  if (!workspaceRoot) return { exists: false, items: {} };
  const stamp = token(workspaceRoot);
  const hit = cache.get(workspaceRoot);
  if (hit && hit.stamp === stamp) return hit.value;
  const file = fileOf(workspaceRoot);
  const found = (stamp && parse(file)) || parse(`${file}.bak`);
  const value = { exists: Boolean(stamp || found), items: found ? found.items : {} };
  if (cache.size > 20) cache.clear();
  cache.set(workspaceRoot, { stamp, value });
  return value;
}

/** One guarded edit. `mutate(items)` changes the rows in place; `false` means nothing to write. */
function edit(workspaceRoot, mutate) {
  if (!workspaceRoot) return { ok: false, error: "No FRIDAY workspace is selected." };
  try {
    const items = { ...read(workspaceRoot).items };
    if (mutate(items) === false) return { ok: true, changed: false };
    const keys = Object.keys(items);
    for (const key of keys.slice(0, Math.max(0, keys.length - MAX_ROWS))) delete items[key];
    safeWrite.writeJsonSafe(fileOf(workspaceRoot), { schema: SCHEMA, items });
    cache.delete(workspaceRoot);
    return { ok: true, changed: true };
  } catch (error) {
    cache.delete(workspaceRoot);
    return {
      ok: false,
      error: `config/security/capability-trust.json could not be written: ${error?.message || error}`,
    };
  }
}

/** The row of one item, or null. */
function trustOf(workspaceRoot, id) {
  const { items } = read(workspaceRoot);
  return own(items, id) && isPlain(items[id]) ? items[id] : null;
}

/** Writes (or, with null, removes) the row of one item. */
function setTrust(workspaceRoot, id, row) {
  return edit(workspaceRoot, (items) => {
    if (row === null) {
      if (!own(items, id)) return false;
      delete items[id];
      return true;
    }
    items[id] = row;
    return true;
  });
}

/** Does this row let exactly these bytes run? */
const isTrusted = (row, sha256) =>
  Boolean(row && sha256 && PASSING.has(row.status) && row.sha256 === sha256);

/** Did some version of this item pass once, so other bytes now mean "changed" rather than "never tested"? */
const wasTrusted = (row) => Boolean(row && PASSING.has(row.status) && row.sha256);

module.exports = { FILE, token, read, edit, trustOf, setTrust, isTrusted, wasTrusted };
