// FRIDAY · memory vault (main process).
//
// A personal-sensitive memory row (health, religion, politics, sexuality, money, identity) keeps its words here, in
// <FRIDAY root>/memory/sensitive.vault.json, sealed with the OS keystore through electron/secret-box.cjs (the one
// module that talks to safeStorage). The renderer's row is a stub with no text, so the state file, the SQLite copy,
// the search index, the vector copy, the mirror and an export never hold the words. Nothing is stored in plain text:
// when the keystore is not available the vault refuses and the fact is not stored.
const fs = require("node:fs");
const secretBox = require("./secret-box.cjs");

const ID_PATTERN = /^[A-Za-z0-9._-]{1,80}$/;
const MAX_TITLE = 120;
const MAX_TEXT = 4000;
const MAX_IDS = 500;

const cleanId = (id) => (typeof id === "string" && ID_PATTERN.test(id) ? id : "");
const cleanIds = (ids) =>
  (Array.isArray(ids) ? ids : []).map(cleanId).filter(Boolean).slice(0, MAX_IDS);

/** Whether the keystore can seal text right now. */
async function status() {
  try {
    return { available: Boolean(await secretBox.available()) };
  } catch {
    return { available: false };
  }
}

/** Seal one row's words. Resolves `{ ok: false }` for a bad id, an empty text or an unavailable keystore. */
async function set(file, id, entry) {
  const key = cleanId(id);
  const text = typeof entry?.text === "string" ? entry.text.slice(0, MAX_TEXT) : "";
  if (!file || !key || !text.trim()) return { ok: false };
  const title = typeof entry?.title === "string" ? entry.title.slice(0, MAX_TITLE) : "";
  const saved = await secretBox.setEntry(file, key, JSON.stringify({ title, text }), {
    allowPlain: false,
  });
  return { ok: Boolean(saved?.ok && saved.encrypted) };
}

/** The words of the named rows, `{ [id]: { title, text } }`. A row the keystore cannot open is left out. */
async function get(file, ids) {
  const wanted = cleanIds(ids);
  if (!file || !wanted.length) return {};
  await secretBox.prime(file).catch(() => undefined);
  const { values } = secretBox.readEntries(file);
  const out = {};
  for (const id of wanted) {
    if (typeof values[id] !== "string") continue;
    try {
      const parsed = JSON.parse(values[id]);
      if (parsed && typeof parsed.text === "string") {
        out[id] = { title: String(parsed.title || ""), text: parsed.text };
      }
    } catch {
      /* an entry that is not the vault's own shape is skipped */
    }
  }
  return out;
}

/** Delete the named rows' words. Idempotent. */
async function remove(file, ids) {
  const wanted = cleanIds(ids);
  if (!file || !wanted.length) return { removed: 0 };
  let removed = 0;
  for (const id of wanted) {
    const done = await secretBox.setEntry(file, id, "", { allowPlain: false });
    if (done?.ok) removed += 1;
  }
  if (removed) scrubBackup(file);
  return { removed };
}

/**
 * The store keeps a rolling `.bak` of the file before each write, so after a delete it still holds the removed
 * words. Make the backup the same as the file now: the removed rows are in no copy, and a torn file falls back to
 * a backup that does not bring them back. With no file left the backup goes too.
 */
function scrubBackup(file) {
  const backup = `${file}.bak`;
  try {
    if (fs.existsSync(file)) fs.copyFileSync(file, backup);
    else fs.rmSync(backup, { force: true });
  } catch {
    try {
      fs.rmSync(backup, { force: true });
    } catch {
      /* a backup that cannot be replaced or deleted is reported by the read-back in the caller's test */
    }
  }
}

module.exports = { status, set, get, remove, MAX_TEXT };
