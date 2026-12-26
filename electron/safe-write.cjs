/**
 * Writing the files FRIDAY cannot lose: settings, the workspace record, the library index, durable state.
 *
 * A plain `writeFileSync` truncates the file first. A power cut, a crash or a full disk in the middle leaves half a
 * JSON file, and the next start reads it as "no settings" and quietly falls back to defaults. This writes the new
 * body to a temporary file in the same folder, flushes it to disk, keeps the previous good body as `<file>.bak`, and
 * renames the temporary file over the target in one step.
 *
 * On Windows the rename can fail with EPERM, EBUSY or EACCES while an antivirus scanner, the search indexer or a
 * cloud-sync client holds the target for a moment. That is transient, so the rename is retried with a short wait.
 * If it still fails, the body is copied over the target as a last resort rather than losing the save.
 */
const fs = require("node:fs");
const path = require("node:path");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let tempCounter = 0;

const TRANSIENT = new Set(["EPERM", "EBUSY", "EACCES"]);
const WAITS_MS = [15, 30, 60, 120, 240];

const writeListeners = new Set();

/**
 * Tells `listener(file)` after every save through this module, whether it landed or failed part way: a read-through
 * cache (settings-cache.cjs) drops what it holds for that file, so a saved setting is never answered from before the
 * save. Returns the function that removes the listener. A listener that throws never fails the save.
 */
function onWrite(listener) {
  writeListeners.add(listener);
  return () => writeListeners.delete(listener);
}

function notifyWritten(file) {
  for (const listener of writeListeners) {
    try {
      listener(file);
    } catch {
      /* a listener must never turn a good save into a failure */
    }
  }
}

/** A short pause that does not spin the CPU. Only reached after a rename has already failed. */
function pause(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    const until = Date.now() + ms;
    while (Date.now() < until) {
      /* a runtime without Atomics.wait: a short spin is still better than losing the save */
    }
  }
}

function renameWithRetry(from, to, { fsApi = fs, wait = pause, waits = WAITS_MS } = {}) {
  let lastError = null;
  for (let attempt = 0; attempt <= waits.length; attempt += 1) {
    try {
      fsApi.renameSync(from, to);
      return;
    } catch (error) {
      lastError = error;
      if (!error || !TRANSIENT.has(error.code) || attempt === waits.length) break;
      wait(waits[attempt]);
    }
  }
  throw lastError;
}

/**
 * copyFileSync that waits out a file another program holds for a moment (EPERM, EBUSY, EACCES: a virus scan of a
 * freshly written file). Same waits as renameWithRetry unless `waits` (a list of milliseconds) says otherwise, as the
 * source update does for the files of the program itself; the last error is thrown when the file stays held.
 */
function copyFileWithRetry(from, to, { fsApi = fs, wait = pause, waits = WAITS_MS } = {}) {
  let lastError = null;
  for (let attempt = 0; attempt <= waits.length; attempt += 1) {
    try {
      fsApi.copyFileSync(from, to);
      return;
    } catch (error) {
      lastError = error;
      if (!error || !TRANSIENT.has(error.code) || attempt === waits.length) break;
      wait(waits[attempt]);
    }
  }
  throw lastError;
}

/**
 * Runs one synchronous file operation and retries it when Windows reports the file held for a moment (EPERM, EBUSY,
 * EACCES: a scanner, the indexer, a sync client). Any other error, and the last transient one, is thrown unchanged.
 */
function retrySync(operation, { wait = pause, waits = WAITS_MS } = {}) {
  let lastError = null;
  for (let attempt = 0; attempt <= waits.length; attempt += 1) {
    try {
      return operation();
    } catch (error) {
      lastError = error;
      if (!error || !TRANSIENT.has(error.code) || attempt === waits.length) break;
      wait(waits[attempt]);
    }
  }
  throw lastError;
}

/** rmSync (recursive, force) that waits out a held file the same way. */
function rmWithRetry(
  target,
  { fsApi = fs, wait = pause, recursive = false, waits = WAITS_MS } = {},
) {
  retrySync(() => fsApi.rmSync(target, { recursive, force: true }), { wait, waits });
}

/** Largest JSON body read back to check it parses before it is backed up. */
const MAX_PARSE_CHECK = 8 * 1024 * 1024;
const parses = (body) => {
  try {
    JSON.parse(String(body).replace(/^\uFEFF/, ""));
    return true;
  } catch {
    return false;
  }
};

/**
 * A `.json` main file that does not parse while a `.bak` exists: copying it over the backup
 * would replace the last good body with the damaged one. Any trouble reading it means "not
 * known to be damaged", so the old behaviour (copy) stays.
 */
function isDamagedJson(file, fsApi) {
  if (!/\.json$/i.test(file)) return false;
  let body;
  try {
    if (!fsApi.existsSync(`${file}.bak`) || fsApi.statSync(file).size > MAX_PARSE_CHECK)
      return false;
    body = fsApi.readFileSync(file, "utf8");
  } catch {
    return false;
  }
  return !parses(body);
}

async function isDamagedJsonAsync(file, fsApi) {
  if (!/\.json$/i.test(file)) return false;
  let body;
  try {
    await fsApi.stat(`${file}.bak`);
    if ((await fsApi.stat(file)).size > MAX_PARSE_CHECK) return false;
    body = await fsApi.readFile(file, "utf8");
  } catch {
    return false;
  }
  return !parses(body);
}

function writeFileSafe(file, data, { fsApi = fs, wait = pause, keepBackup = true } = {}) {
  fsApi.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  let fd = null;
  try {
    fd = fsApi.openSync(tmp, "w");
    fsApi.writeSync(fd, data);
    try {
      fsApi.fsyncSync(fd);
    } catch {
      /* a file system without fsync still gets the atomic rename */
    }
    fsApi.closeSync(fd);
    fd = null;
    if (keepBackup) {
      try {
        if (fsApi.existsSync(file) && !isDamagedJson(file, fsApi))
          fsApi.copyFileSync(file, `${file}.bak`);
      } catch {
        /* the backup is a bonus; the save goes on without it */
      }
    }
    try {
      renameWithRetry(tmp, file, { fsApi, wait });
    } catch (error) {
      if (!error || !TRANSIENT.has(error.code)) throw error;
      // The target stays locked: copy the body over it instead of losing the save.
      fsApi.copyFileSync(tmp, file);
    }
  } finally {
    if (fd !== null) {
      try {
        fsApi.closeSync(fd);
      } catch {
        /* already closed */
      }
    }
    try {
      fsApi.rmSync(tmp, { force: true });
    } catch {
      /* a leftover temp file is removed by the next save with the same pid, or by storage cleanup */
    }
    notifyWritten(file);
  }
}

/** The same retry as `renameWithRetry`, waiting with a timer so the main process keeps answering its window. */
async function renameWithRetryAsync(from, to, { fsApi = fs.promises, wait = sleep } = {}) {
  let lastError = null;
  for (let attempt = 0; attempt <= WAITS_MS.length; attempt += 1) {
    try {
      await fsApi.rename(from, to);
      return;
    } catch (error) {
      lastError = error;
      if (!error || !TRANSIENT.has(error.code) || attempt === WAITS_MS.length) break;
      await wait(WAITS_MS[attempt]);
    }
  }
  throw lastError;
}

/**
 * `writeFileSafe` without blocking the main process. The synchronous version stops the thread that owns the window
 * for the whole write, flush and retry: on a busy disk (a model download, the AI service writing) that is long enough
 * for Windows to mark the window "Not Responding". Same steps and same guarantees: temporary file, flush, backup,
 * rename with retry, copy as the last resort. `shouldCommit` lets a newer synchronous save (the app is closing) cancel
 * a write that is still in flight, so an older body can never land after the newer one.
 */
async function writeFileSafeAsync(
  file,
  data,
  { fsApi = fs.promises, wait = sleep, keepBackup = true, shouldCommit = () => true } = {},
) {
  await fsApi.mkdir(path.dirname(file), { recursive: true });
  tempCounter += 1;
  const tmp = `${file}.${process.pid}.${tempCounter}.tmp`;
  let handle = null;
  try {
    handle = await fsApi.open(tmp, "w");
    await handle.writeFile(data);
    try {
      await handle.sync();
    } catch {
      /* a file system without fsync still gets the atomic rename */
    }
    await handle.close();
    handle = null;
    if (!shouldCommit()) return false;
    if (keepBackup) {
      try {
        if (!(await isDamagedJsonAsync(file, fsApi))) await fsApi.copyFile(file, `${file}.bak`);
      } catch {
        /* no earlier file, or the backup is a bonus: the save goes on without it */
      }
    }
    try {
      await renameWithRetryAsync(tmp, file, { fsApi, wait });
    } catch (error) {
      if (!error || !TRANSIENT.has(error.code)) throw error;
      await fsApi.copyFile(tmp, file);
    }
    return true;
  } finally {
    if (handle) {
      try {
        await handle.close();
      } catch {
        /* already closed */
      }
    }
    try {
      await fsApi.rm(tmp, { force: true });
    } catch {
      /* a leftover temp file is removed by storage cleanup */
    }
    notifyWritten(file);
  }
}

function writeJsonSafeAsync(file, value, space = 2, options) {
  return writeFileSafeAsync(file, `${JSON.stringify(value, null, space)}\n`, options);
}

function writeJsonSafe(file, value, space = 2, options) {
  writeFileSafe(file, `${JSON.stringify(value, null, space)}\n`, options);
}

/**
 * Read a JSON file; if it is missing or damaged, read its `.bak`; if that fails too, return `fallback`.
 * `source` says which one answered, so the caller can tell the owner a backup was used.
 */
function readJsonSafe(file, fallback = null, { fsApi = fs } = {}) {
  for (const [candidate, source] of [
    [file, "file"],
    [`${file}.bak`, "backup"],
  ]) {
    try {
      return { value: JSON.parse(fsApi.readFileSync(candidate, "utf8")), source };
    } catch {
      /* try the next one */
    }
  }
  return { value: fallback, source: "none" };
}

const settled = new Set();

/**
 * Where a record about the owner's own choices lies: `config/security/<name>`, which is never committed or packed. An
 * earlier FRIDAY wrote it to `config/<name>`: such a file moves over once (the newer of the two stays, the other becomes
 * its backup), so nothing he chose is lost.
 */
function privateFile(workspaceRoot, name) {
  const file = path.join(workspaceRoot, "config", "security", name);
  if (settled.has(file)) return file;
  const old = path.join(workspaceRoot, "config", name);
  const stat = (target) => fs.statSync(target, { throwIfNoEntry: false });
  try {
    const before = stat(old) ? old : stat(`${old}.bak`) ? `${old}.bak` : "";
    const now = stat(file);
    if (before) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const newer = !now || stat(before).mtimeMs > now.mtimeMs;
      if (newer && now) copyFileWithRetry(file, `${file}.bak`);
      copyFileWithRetry(before, newer ? file : `${file}.bak`);
      if (newer) notifyWritten(file);
      for (const left of [old, `${old}.bak`]) rmWithRetry(left);
    }
    settled.add(file);
  } catch {
    // Held by another program: what is there is used now, and the move is tried again at the next read.
    if (!stat(file) && stat(old)) return old;
  }
  return file;
}

module.exports = {
  onWrite,
  privateFile,
  writeFileSafe,
  writeFileSafeAsync,
  writeJsonSafe,
  writeJsonSafeAsync,
  renameWithRetryAsync,
  readJsonSafe,
  renameWithRetry,
  copyFileWithRetry,
  retrySync,
  rmWithRetry,
  TRANSIENT,
  WAITS_MS,
};
