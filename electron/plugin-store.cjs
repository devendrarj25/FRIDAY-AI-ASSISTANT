/**
 * FRIDAY · what the main process keeps for a plugin, always outside the plugin's own folder.
 *
 *   grants    config/security/plugin-grants.json: what the owner said yes to when he switched it on, for exactly what it asked
 *   schedule  config/security/plugin-schedule.json: the times a plugin set, and when each last came
 *   storage   plugins/data/<plugin>/storage.json: its small key and value store
 *   memory    plugins/data/<plugin>/memory.json: its own notes, searched here on this PC and never mixed into FRIDAY's
 *
 * Every file is written whole (safe-write.cjs) and has a limit, so no plugin can fill the disk through FRIDAY.
 */
"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const safeWrite = require("./safe-write.cjs");
const permissions = require("./plugin-permissions.cjs");
const { shippedIdOf, formerIdOf } = require("./friday-contract.cjs");
const { otherKey } = require("./legacy-items.cjs");

const isPlain = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const fail = (error, extra = {}) => ({ ok: false, error, ...extra });
const read = (file) => {
  const { value } = safeWrite.readJsonSafe(file, null);
  return isPlain(value) ? value : null;
};
const write = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  safeWrite.writeJsonSafe(file, value);
};
/** A plugin's own small file: written beside and renamed, without the disk flush of a settings file. */
function writeData(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const part = `${file}.${process.pid}.part`;
  fs.writeFileSync(part, `${JSON.stringify(value)}\n`, "utf8");
  safeWrite.renameWithRetry(part, file);
}
/** `id` is a key of a record: never a name that an object already answers to. */
const plainKey = (value) => {
  const key = String(value ?? "").trim();
  return key && key.length <= 200 && !["__proto__", "constructor", "prototype"].includes(key)
    ? key
    : "";
};

/** The key of a plugin in a record: its id, or the other one it goes by when the record knows only that. */
const keyIn = (root, rows, id) => {
  if (Object.hasOwn(rows, id)) return id;
  const other = formerIdOf(id) || shippedIdOf(id);
  return other && Object.hasOwn(rows, other) && otherKey(root, id) ? other : id;
};

/* ------------------------------------------------------------------ grants */

const grantsFile = (root) => safeWrite.privateFile(root, "plugin-grants.json");
const cache = new Map();

/** A record file read again only when it changed on disk: a grant is asked for on every event. */
function cached(file) {
  let stamp = "none";
  try {
    const stat = fs.statSync(file);
    stamp = `${stat.mtimeMs}:${stat.size}`;
  } catch {
    /* not written yet */
  }
  const hit = cache.get(file);
  if (hit && hit.stamp === stamp) return hit.value;
  const value = (stamp === "none" ? null : read(file)) || {};
  if (cache.size > 50) cache.clear();
  cache.set(file, { stamp, value });
  return value;
}

/** What a plugin asks the owner for: every permission that is not harmless, and the tools it wants to use. */
function wantsOf(manifest) {
  const asked = permissions.describe(manifest?.permissions);
  return {
    permissions: asked
      .filter((entry) => entry.risk !== "safe" || entry.private)
      .map((entry) => entry.name)
      .sort(),
    uses: [...new Set((Array.isArray(manifest?.uses) ? manifest.uses : []).map(String))]
      .filter(Boolean)
      .slice(0, 40)
      .sort(),
  };
}

const grantStamp = (wants, codeHash) =>
  crypto
    .createHash("sha256")
    .update(JSON.stringify([wants.permissions, wants.uses, codeHash || ""]))
    .digest("hex");

function grantRow(root, id) {
  if (!root) return null;
  const rows = cached(grantsFile(root)).grants;
  if (!isPlain(rows)) return null;
  const key = keyIn(root, rows, id);
  return Object.hasOwn(rows, key) && isPlain(rows[key]) ? rows[key] : null;
}

/** Does the owner's yes cover what this plugin asks for now? A plugin that asks for more, or whose code changed, waits. */
function isGranted(root, id, manifest, codeHash = "") {
  const wants = wantsOf(manifest);
  if (!wants.permissions.length && !wants.uses.length) return true;
  return grantRow(root, id)?.stamp === grantStamp(wants, codeHash);
}

function editGrants(root, mutate) {
  if (!root) return fail("No FRIDAY workspace is selected.");
  try {
    const file = grantsFile(root);
    const record = read(file) || {};
    const grants = isPlain(record.grants) ? { ...record.grants } : {};
    mutate(grants);
    write(file, { schema: 1, grants });
    cache.delete(file);
    return { ok: true };
  } catch (error) {
    return fail(String(error?.message || error));
  }
}

const grant = (root, id, manifest, codeHash = "", now = Date.now()) => {
  const key = plainKey(id);
  if (!key) return fail("That is not a plugin.");
  const wants = wantsOf(manifest);
  return editGrants(root, (rows) => {
    rows[key] = {
      ...wants,
      stamp: grantStamp(wants, codeHash),
      at: now,
      files: rows[keyIn(root, rows, key)]?.files || [],
    };
  });
};

const revoke = (root, id) =>
  grantRow(root, id)
    ? editGrants(root, (rows) => {
        delete rows[keyIn(root, rows, id)];
        delete rows[id];
      })
    : { ok: true };

/** The files a plugin wrote into the FRIDAY folder: it may change those again, never one the owner had. */
const wroteFile = (root, id, rel) => (grantRow(root, id)?.files || []).includes(rel);
const noteFile = (root, id, rel) =>
  editGrants(root, (rows) => {
    const kept = rows[keyIn(root, rows, id)];
    const row = isPlain(kept) ? kept : {};
    rows[id] = { ...row, files: [...new Set([...(row.files || []), rel])].slice(-500) };
  });

/* ----------------------------------------------------------------- storage */

const MAX_KEYS = 200;
const MAX_VALUE = 64 * 1024;
const MAX_STORE = 1024 * 1024;

function storage(dataDir) {
  const file = path.join(dataDir, "storage.json");
  const all = () => read(file) || {};
  return {
    get: (key) => {
      const rows = all();
      const name = plainKey(key);
      return { ok: true, value: name && Object.hasOwn(rows, name) ? rows[name] : null };
    },
    set: (key, value) => {
      const name = plainKey(key);
      if (!name) return fail("A stored value needs a name.");
      const text = JSON.stringify(value ?? null);
      if (text === undefined) return fail("That value cannot be stored.");
      if (text.length > MAX_VALUE) return fail("One stored value may be at most 64 KB.");
      const rows = { ...all(), [name]: JSON.parse(text) };
      if (Object.keys(rows).length > MAX_KEYS)
        return fail(`At most ${MAX_KEYS} values can be stored.`);
      if (JSON.stringify(rows).length > MAX_STORE)
        return fail("The store of this plugin is full (1 MB).");
      writeData(file, rows);
      return { ok: true };
    },
    delete: (key) => {
      const rows = all();
      const name = plainKey(key);
      if (!name || !Object.hasOwn(rows, name)) return { ok: true, removed: false };
      delete rows[name];
      writeData(file, rows);
      return { ok: true, removed: true };
    },
    keys: () => ({ ok: true, keys: Object.keys(all()) }),
  };
}

/* ------------------------------------------------------------------ memory */

const MAX_NOTES = 500;
const wordsOf = (text) =>
  String(text || "")
    .toLowerCase()
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter((word) => word.length > 1);

function memory(dataDir, now = Date.now) {
  const file = path.join(dataDir, "memory.json");
  const all = () => (Array.isArray(read(file)?.notes) ? read(file).notes : []);
  return {
    add: (text, meta = {}) => {
      const body = String(text ?? "")
        .trim()
        .slice(0, 2000);
      if (!body) return fail("There is nothing to remember.");
      const note = {
        id: crypto.randomUUID(),
        text: body,
        title: String(meta?.title || "").slice(0, 120),
        at: now(),
      };
      writeData(file, { schema: 1, notes: [...all(), note].slice(-MAX_NOTES) });
      return { ok: true, id: note.id };
    },
    list: () => ({ ok: true, items: all().slice(-100).reverse() }),
    search: (query, k) => {
      const wanted = wordsOf(query);
      const limit = Math.min(50, Math.max(1, Number(k) || 8));
      const items = all()
        .map((note, index) => {
          const own = new Set(wordsOf(`${note.title} ${note.text}`));
          const score = wanted.filter(
            (word) =>
              own.has(word) || [...own].some((other) => word.length > 3 && other.startsWith(word)),
          ).length;
          return { note, score, index };
        })
        .filter((row) => row.score > 0)
        .sort((a, b) => b.score - a.score || b.index - a.index)
        .slice(0, limit)
        .map((row) => ({ ...row.note, score: row.score / wanted.length }));
      return { ok: true, items };
    },
    forget: (id) => {
      const notes = all();
      const left = notes.filter((note) => note.id !== String(id || ""));
      if (left.length !== notes.length) writeData(file, { schema: 1, notes: left });
      return { ok: true, removed: notes.length - left.length };
    },
  };
}

/* ---------------------------------------------------------------- schedule */

const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const MIN_EVERY = 5;
const MAX_TIMES = 20;
/** A time that passed longer ago than this came late: FRIDAY was closed, or the PC slept. */
const LATE_MS = 10 * 60_000;
const scheduleFile = (root) => safeWrite.privateFile(root, "plugin-schedule.json");

/** One time a plugin asks for, or the reason it cannot be: `{id, at:"08:00", days?}`, `{id, everyMinutes}`, `{id, once}`. */
function readTime(raw) {
  const id = plainKey(raw?.id);
  if (!isPlain(raw) || !id || id.length > 60) return fail("A time needs a short id.");
  const entry = { id };
  if (raw.data !== undefined) {
    const text = JSON.stringify(raw.data) || "null";
    if (text.length > 4000) return fail("The data of a time may be at most 4 KB.");
    entry.data = JSON.parse(text);
  }
  if (typeof raw.at === "string" && /^([01]?\d|2[0-3]):[0-5]\d$/.test(raw.at.trim())) {
    entry.at = raw.at.trim().padStart(5, "0");
    const days = (Array.isArray(raw.days) ? raw.days : []).map((day) =>
      String(day).toLowerCase().slice(0, 3),
    );
    if (days.some((day) => !DAYS.includes(day)))
      return fail("Days are mon, tue, wed, thu, fri, sat, sun.");
    if (days.length) entry.days = [...new Set(days)];
    return { ok: true, entry };
  }
  if (Number(raw.everyMinutes) > 0) {
    entry.everyMinutes = Math.min(
      7 * 24 * 60,
      Math.max(MIN_EVERY, Math.round(Number(raw.everyMinutes))),
    );
    return { ok: true, entry };
  }
  const once = typeof raw.once === "string" ? Date.parse(raw.once) : Number(raw.once);
  if (Number.isFinite(once) && once > 0) {
    entry.once = once;
    return { ok: true, entry };
  }
  return fail('A time is at:"08:00", everyMinutes:60 or once:<a moment>.');
}

/** The last moment at or before `now` this entry was due, or null. */
function lastDue(entry, now, last) {
  if (entry.once) return entry.once <= now ? entry.once : null;
  if (entry.everyMinutes) {
    const due = last + entry.everyMinutes * 60_000;
    return due <= now ? due : null;
  }
  const [hour, minute] = entry.at.split(":").map(Number);
  const day = new Date(now);
  for (let back = 0; back < 8; back += 1) {
    const due = new Date(day.getFullYear(), day.getMonth(), day.getDate() - back, hour, minute);
    if (due.getTime() > now) continue;
    if (!entry.days || entry.days.includes(DAYS[due.getDay()])) return due.getTime();
  }
  return null;
}

/** The times of one workspace: those in the manifests of the plugins and those they set while running. */
function schedule(root, now = Date.now) {
  const file = scheduleFile(root);
  const load = () => {
    const rows = cached(file).plugins;
    return isPlain(rows) ? structuredClone(rows) : {};
  };
  const save = (plugins) => {
    write(file, { schema: 1, plugins });
    cache.delete(file);
  };
  const rowOf = (rows, id) => {
    const key = keyIn(root, rows, id);
    const row = Object.hasOwn(rows, key) && isPlain(rows[key]) ? rows[key] : {};
    return {
      entries: Array.isArray(row.entries) ? row.entries : [],
      last: isPlain(row.last) ? row.last : {},
    };
  };
  const declared = (manifest) =>
    (Array.isArray(manifest?.schedule) ? manifest.schedule : [])
      .slice(0, MAX_TIMES)
      .map(readTime)
      .filter((one) => one.ok)
      .map((one) => one.entry);
  /** A time the plugin set itself wins over one of its manifest with the same id. */
  const entriesOf = (row, manifest) => {
    const own = new Set(row.entries.map((entry) => entry.id));
    return [...declared(manifest).filter((entry) => !own.has(entry.id)), ...row.entries];
  };
  return {
    list: (id, manifest) => entriesOf(rowOf(load(), id), manifest),
    set: (id, raw) => {
      const one = readTime(raw);
      if (!one.ok) return one;
      const rows = load();
      const row = rowOf(rows, id);
      row.entries = [...row.entries.filter((entry) => entry.id !== one.entry.id), one.entry];
      if (row.entries.length > MAX_TIMES)
        return fail(`A plugin may set at most ${MAX_TIMES} times.`);
      row.last[one.entry.id] = now();
      rows[id] = row;
      save(rows);
      return { ok: true, id: one.entry.id };
    },
    cancel: (id, entryId) => {
      const rows = load();
      const row = rowOf(rows, id);
      const left = row.entries.filter((entry) => entry.id !== String(entryId || ""));
      const removed = left.length !== row.entries.length;
      if (removed) {
        rows[id] = { ...row, entries: left };
        save(rows);
      }
      return { ok: true, removed };
    },
    forget: (id) => {
      const rows = load();
      const key = keyIn(root, rows, id);
      if (!Object.hasOwn(rows, key)) return;
      delete rows[key];
      save(rows);
    },
    /** Every time that came since the last look, each once: `[{ id, payload }]`. `plugins` is `[{ id, manifest }]`. */
    due: (plugins) => {
      const at = now();
      const rows = load();
      const out = [];
      let changed = false;
      for (const { id, manifest } of plugins) {
        const row = rowOf(rows, id);
        const entries = entriesOf(row, manifest);
        if (!entries.length) continue;
        for (const entry of entries) {
          const last = Number(row.last[entry.id]);
          // The first look at a time only starts its clock: a plugin switched on at noon has not missed its 08:00.
          if (!Number.isFinite(last)) {
            row.last[entry.id] = at;
            changed = true;
            if (!entry.once) continue;
          }
          const due = lastDue(entry, at, Number.isFinite(last) ? last : at);
          if (due === null || (!entry.once && due <= last)) continue;
          row.last[entry.id] = at;
          if (entry.once) row.entries = row.entries.filter((other) => other.id !== entry.id);
          changed = true;
          out.push({
            id,
            payload: {
              id: entry.id,
              at,
              dueAt: due,
              late: at - due > LATE_MS,
              data: entry.data ?? null,
            },
          });
        }
        rows[id] = row;
      }
      if (changed) save(rows);
      return out;
    },
  };
}

module.exports = {
  wantsOf,
  isGranted,
  grant,
  revoke,
  grantRow,
  wroteFile,
  noteFile,
  writeData,
  storage,
  memory,
  schedule,
  readTime,
};
