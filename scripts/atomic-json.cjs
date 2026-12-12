"use strict";
/**
 * The one way a setup record (a JSON file other stages read) is written and updated. Stdlib only.
 *  - atomicWriteJson: temp file in the same folder, fsync, rename; the temp file is removed when anything fails, so a
 *    crash or a failed rename never leaves a half record or a stray `.tmp`.
 *  - readJsonSafe: the file, else its last good copy (`.bak`), else the fallback; a truncated file never throws.
 *  - updateJson: lock, read, mutate, write, so two writers at once lose nothing (stamps, the run tally); a lock that stays held throws ELOCKED, never a silent unlocked write. The last good
 *    copy is kept as `.bak`, so a file that is found corrupt does not wipe the other stages' entries.
 */
const fs = require("node:fs");
const path = require("node:path");

const LOCK_STALE_MS = 10_000;
const LOCK_WAIT_MS = 15_000;
const RENAME_RETRIES = 5;
const TRANSIENT_LOCK_CODES = new Set(["EPERM", "EACCES", "EBUSY"]);
const TRANSIENT_LOCK_GRACE_MS = 1_500;

function sleep(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      /* a short spin where Atomics.wait is unavailable */
    }
  }
}

/**
 * A Windows drive path ("C:/friday") means nothing off Windows: joined onto the working directory it would create a
 * folder named `C:` in the repository. Off Windows such a path is refused before any folder is made.
 */
function assertUsablePath(file) {
  if (process.platform !== "win32" && /^[A-Za-z]:[\\/]/.test(String(file))) {
    throw Object.assign(
      new Error(`${file} is a Windows drive path and cannot be written on this OS`),
      {
        code: "EINVAL",
      },
    );
  }
}

let counter = 0;
function tempName(file) {
  counter += 1;
  return `${file}.${process.pid}.${counter}.${Date.now().toString(36)}.tmp`;
}

/** Writes `text` to `file` atomically. Throws when it cannot; leaves no temp file behind either way. */
function atomicWriteText(file, text, { fsApi = fs, fsync = true } = {}) {
  if (fsApi === fs) assertUsablePath(file);
  fsApi.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = tempName(file);
  try {
    const fd = fsApi.openSync(tmp, "w");
    try {
      fsApi.writeFileSync(fd, text, "utf8");
      if (fsync) {
        try {
          fsApi.fsyncSync(fd);
        } catch {
          /* a file system without fsync still gets the rename */
        }
      }
    } finally {
      fsApi.closeSync(fd);
    }
    let last;
    for (let attempt = 0; attempt < RENAME_RETRIES; attempt += 1) {
      try {
        fsApi.renameSync(tmp, file);
        return file;
      } catch (err) {
        last = err;
        // Windows holds a file open for a moment (a scanner, a reader): retry only those codes.
        if (!["EPERM", "EBUSY", "EACCES"].includes(err && err.code)) break;
        sleep(20 * (attempt + 1));
      }
    }
    throw last;
  } catch (err) {
    try {
      fsApi.rmSync(tmp, { force: true });
    } catch {
      /* nothing left to clean */
    }
    throw err;
  }
}

function atomicWriteJson(file, data, { space = 2, newline = true, ...rest } = {}) {
  const body = space ? JSON.stringify(data, null, space) : JSON.stringify(data);
  return atomicWriteText(file, newline ? `${body}\n` : body, rest);
}

/** The parsed file, else its last good copy, else `fallback`. Never throws. */
function readJsonSafe(file, fallback = null, { fsApi = fs } = {}) {
  for (const candidate of [file, `${file}.bak`]) {
    try {
      const value = JSON.parse(fsApi.readFileSync(candidate, "utf8"));
      if (value !== null && value !== undefined) return value;
    } catch {
      /* try the next copy */
    }
  }
  return fallback;
}

/**
 * Takes over a lock that looked stale (`seen` is its inode and modification time when it was judged). The folder is
 * renamed to a name only this caller uses (a rename has one winner), and what was renamed is checked to be the very
 * folder that was judged: when another process had already taken it over and made a fresh lock in between, that fresh
 * lock is put back and nothing is removed.
 */
function takeOverStale(lock, seen, staleMs) {
  counter += 1;
  const parked = `${lock}.stale.${process.pid}.${counter}.${Date.now().toString(36)}`;
  try {
    fs.renameSync(lock, parked);
  } catch {
    return; // another process took it, or it was released: the next mkdir decides
  }
  try {
    const st = fs.statSync(parked);
    if (`${st.ino}:${st.mtimeMs}` !== seen && Date.now() - st.mtimeMs <= staleMs) {
      try {
        fs.renameSync(parked, lock); // a live lock was taken by mistake: give it back
        return;
      } catch {
        /* the lock was made again meanwhile; this one is removed below */
      }
    }
  } catch {
    /* gone already */
  }
  try {
    fs.rmSync(parked, { recursive: true, force: true });
  } catch {
    /* a leftover parked folder is harmless */
  }
}

/**
 * Runs `fn` while holding `<file>.lock`; a lock older than 10 s is taken over (see takeOverStale). Waits up to `waitMs`
 * (15 s, longer than the stale age, so a lock a crashed process left is taken over, never waited out); a lock that
 * stays held past that throws ELOCKED instead of running `fn` unlocked. A folder that cannot hold a lock at all
 * (read-only, no right to create one) runs `fn` unlocked, and the write is still atomic. Returns fn's value.
 */
function withFileLock(file, fn, { waitMs = LOCK_WAIT_MS, staleMs = LOCK_STALE_MS } = {}) {
  const lock = `${file}.lock`;
  assertUsablePath(file);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const deadline = Date.now() + waitMs;
  let held = false;
  const transientUntil = Date.now() + TRANSIENT_LOCK_GRACE_MS;
  for (;;) {
    try {
      fs.mkdirSync(lock);
      held = true;
      break;
    } catch (err) {
      if (!err || err.code !== "EEXIST") {
        // Windows answers EPERM, EACCES or EBUSY for a mkdir on a lock folder another process is just removing
        // (delete pending). That is a lock in its last moment, not a folder that cannot hold one: wait briefly and
        // try again, so two writers never both run unlocked and lose an update.
        if (err && TRANSIENT_LOCK_CODES.has(err.code) && Date.now() < transientUntil) {
          sleep(5);
          continue;
        }
        break; // cannot lock here: go on unlocked, the write is still atomic
      }
      try {
        const st = fs.statSync(lock);
        if (Date.now() - st.mtimeMs > staleMs) {
          takeOverStale(lock, `${st.ino}:${st.mtimeMs}`, staleMs);
          continue;
        }
      } catch {
        continue; // released between the two calls
      }
      if (Date.now() > deadline)
        throw Object.assign(new Error(`${lock} is held by another process`), { code: "ELOCKED" });
      sleep(15);
    }
  }
  try {
    return fn();
  } finally {
    if (held) {
      try {
        fs.rmSync(lock, { recursive: true, force: true });
      } catch {
        /* a stale lock is taken over */
      }
    }
  }
}

/**
 * Read-modify-write under the lock. `mutate(current)` returns the next value (or mutates and returns nothing).
 * `current` is the file, else its `.bak`, else `fallback()`. Throws like atomicWriteJson.
 */
function updateJson(file, mutate, { fallback = () => ({}), ...opts } = {}) {
  return withFileLock(file, () => {
    const current = readJsonSafe(file, null);
    const base = current && typeof current === "object" ? current : fallback();
    const next = mutate(base);
    const value = next === undefined ? base : next;
    atomicWriteJson(file, value, opts);
    try {
      atomicWriteJson(`${file}.bak`, value, { ...opts, fsync: false });
    } catch {
      /* the last good copy is a courtesy */
    }
    return value;
  });
}

module.exports = {
  atomicWriteText,
  atomicWriteJson,
  readJsonSafe,
  withFileLock,
  updateJson,
  takeOverStale,
};
