/**
 * Settings cache: a JSON file is read and parsed once, and again only when it has really changed.
 *
 * The main process asks for the same few small files again and again (the settings pointer, the workspace settings,
 * the preferences): every window creation, every toggle check and every IPC handler reads one. Each read is a
 * synchronous open, read and parse on the thread that owns the window. This keeps the parsed body per file, keyed by
 * the file's modified time and size, which one `stat` answers: an untouched file costs one stat, not a read.
 *
 * "A stored setting is honoured" is the rule that must not break, so the cache is never trusted past a change:
 *   - a save through safe-write.cjs drops the entry at once (write-through, `onWrite`), and `write()` saves and drops;
 *   - a program that writes the file by another route (an editor, another process, `fs.writeFileSync`) moves its
 *     modified time or size, and the next read sees that;
 *   - the stat is taken BEFORE the read, so a change that lands between the two shows as a mismatch next time;
 *   - a file that is missing, unreadable or not valid JSON is never cached, so the repair path runs every time;
 *   - every answer is a copy, so a caller that edits what it got cannot change what the next caller reads.
 */
const fs = require("node:fs");
const path = require("node:path");
const safeWrite = require("./safe-write.cjs");

const MAX_ENTRIES = 64;

const keyOf = (file) => {
  const resolved = path.resolve(String(file));
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
};

const copyOf = (value) =>
  value !== null && typeof value === "object" ? structuredClone(value) : value;

/**
 * A cache over `fsApi` (the real file system by default). `subscribe: false` keeps it out of the write notifications
 * of safe-write.cjs, for a cache over a fake file system.
 *
 * `read(file)` answers `{ ok: true, value }` for a parsed body, or `{ ok: false, reason }` where reason is "absent"
 * (no such file), "unreadable" (any other read error) or "invalid" (not JSON; `raw` carries the text, so the caller
 * can quarantine it).
 */
function createSettingsCache({ fsApi = fs, maxEntries = MAX_ENTRIES, subscribe = true } = {}) {
  const entries = new Map();
  const counters = { hits: 0, misses: 0, reads: 0 };

  const remember = (file, stat, value) => {
    const key = keyOf(file);
    entries.delete(key);
    entries.set(key, { mtimeMs: stat.mtimeMs, size: stat.size, value });
    while (entries.size > maxEntries) entries.delete(entries.keys().next().value);
  };

  const lookup = (file, stat) => {
    const hit = entries.get(keyOf(file));
    return hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size ? hit : null;
  };

  const failure = (error) => ({
    ok: false,
    reason: error?.code === "ENOENT" ? "absent" : "unreadable",
    error,
  });

  const parse = (file, stat, raw) => {
    counters.reads += 1;
    try {
      const value = JSON.parse(raw);
      remember(file, stat, value);
      return { ok: true, value: copyOf(value) };
    } catch (error) {
      entries.delete(keyOf(file));
      return { ok: false, reason: "invalid", error, raw };
    }
  };

  const cache = {
    read(file) {
      let stat;
      try {
        stat = fsApi.statSync(file);
      } catch (error) {
        entries.delete(keyOf(file));
        return failure(error);
      }
      const hit = lookup(file, stat);
      if (hit) {
        counters.hits += 1;
        return { ok: true, value: copyOf(hit.value) };
      }
      counters.misses += 1;
      let raw;
      try {
        raw = fsApi.readFileSync(file, "utf8");
      } catch (error) {
        entries.delete(keyOf(file));
        return failure(error);
      }
      return parse(file, stat, raw);
    },

    /** The same answer without blocking the thread on the disk. */
    async readAsync(file) {
      let stat;
      try {
        stat = await fsApi.promises.stat(file);
      } catch (error) {
        entries.delete(keyOf(file));
        return failure(error);
      }
      const hit = lookup(file, stat);
      if (hit) {
        counters.hits += 1;
        return { ok: true, value: copyOf(hit.value) };
      }
      counters.misses += 1;
      let raw;
      try {
        raw = await fsApi.promises.readFile(file, "utf8");
      } catch (error) {
        entries.delete(keyOf(file));
        return failure(error);
      }
      return parse(file, stat, raw);
    },

    /** The parsed body, or `fallback` for a file that is absent, unreadable or not JSON. */
    get(file, fallback = {}) {
      const result = cache.read(file);
      return result.ok ? result.value : fallback;
    },

    /** Forget one file (a write that did not go through this module), or every file. */
    invalidate(file) {
      if (file === undefined) entries.clear();
      else entries.delete(keyOf(file));
    },

    /** Saves `value` as JSON with the safe writer (temporary file, backup, rename) and drops the cached body. */
    write(file, value, options) {
      try {
        safeWrite.writeJsonSafe(file, value, 2, options);
      } finally {
        entries.delete(keyOf(file));
      }
    },

    async writeAsync(file, value, options) {
      try {
        return await safeWrite.writeJsonSafeAsync(file, value, 2, options);
      } finally {
        entries.delete(keyOf(file));
      }
    },

    stats: () => ({ ...counters, size: entries.size }),

    /** Stops listening to safe-write.cjs and forgets everything. */
    dispose() {
      stopListening();
      entries.clear();
    },
  };

  const stopListening = subscribe ? safeWrite.onWrite((file) => cache.invalidate(file)) : () => {};
  return cache;
}

/** The one cache the main process shares, so every reader sees every write. */
const settingsCache = createSettingsCache();

module.exports = { MAX_ENTRIES, createSettingsCache, settingsCache };
