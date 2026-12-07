/**
 * Portable EXE update: copy, start, settle, roll back.
 *
 * The running Portable file can never replace itself, so an update is a second
 * file. This module makes that second file safe:
 *  - before copying: the folder must be writable and hold the file plus a margin;
 *  - the copy goes to `<new>.part` (a half copy is never a runnable EXE), is
 *    hashed against the verified download, and only then renamed into place;
 *  - a record, <home>/updates/portable-update.json, says "pending" before the new
 *    file is started and names the old one;
 *  - at the next start `settle` reads it: running the new file marks it done and
 *    keeps the old file as the rollback; running the old file again means the new
 *    one never came up, so the record is closed as "not-started" and the leftover
 *    part is removed;
 *  - rollback starts the old file again. Nothing is ever deleted by an update:
 *    both files stay until the owner removes one.
 * Injected: fs, hashing, the clock and free-space, so tests need no Windows.
 */
const fs = require("node:fs");
const path = require("node:path");

const MARGIN_BYTES = 64 * 1024 * 1024;

const recordFile = (home) => path.join(home, "updates", "portable-update.json");

function readRecord(home, fsImpl = fs) {
  try {
    const record = JSON.parse(fsImpl.readFileSync(recordFile(home), "utf8"));
    return record && typeof record === "object" ? record : null;
  } catch {
    return null;
  }
}

function writeRecord(home, record, fsImpl = fs) {
  const file = recordFile(home);
  fsImpl.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.tmp`;
  fsImpl.writeFileSync(temp, JSON.stringify(record, null, 2));
  fsImpl.renameSync(temp, file);
  return record;
}

const same = (a, b) =>
  Boolean(a) &&
  Boolean(b) &&
  path.resolve(String(a)).toLowerCase() === path.resolve(String(b)).toLowerCase();

const mb = (bytes) => `${Math.ceil(bytes / 1048576)} MB`;

/**
 * Copy the verified Portable file to `target` through `<target>.part`.
 * Returns { ok, target } or { ok:false, error }.
 */
async function stageCopy({
  file,
  target,
  sha256,
  hash,
  freeSpace = () => null,
  fsImpl = fs,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
  const size = fsImpl.statSync(file).size;
  const folder = path.dirname(target);
  const free = await freeSpace(folder);
  if (free !== null && free !== undefined && free < size + MARGIN_BYTES) {
    return {
      ok: false,
      error: `Not enough free disk space for the new Portable file: about ${mb(size + MARGIN_BYTES)} are needed and ${mb(free)} are free in ${folder}.`,
    };
  }
  const part = `${target}.part`;
  try {
    fsImpl.rmSync(part, { force: true });
    // Asynchronous when the file system offers it: a 150 MB copy never holds the window's thread.
    if (fsImpl.promises?.copyFile) await fsImpl.promises.copyFile(file, part);
    else fsImpl.copyFileSync(file, part);
    if (String((await hash(part)) || "").toLowerCase() !== String(sha256 || "").toLowerCase()) {
      fsImpl.rmSync(part, { force: true });
      return {
        ok: false,
        error: "The copied Portable file does not match the download, so it was not started.",
      };
    }
    let last = null;
    for (let attempt = 0; attempt < 6; attempt += 1) {
      try {
        fsImpl.rmSync(target, { force: true });
        fsImpl.renameSync(part, target);
        return { ok: true, target };
      } catch (error) {
        last = error;
        if (!["EPERM", "EBUSY", "EACCES"].includes(error?.code)) break;
        await sleep(250 * (attempt + 1));
      }
    }
    fsImpl.rmSync(part, { force: true });
    return {
      ok: false,
      error: String(last?.message || last || "The new file could not be put in place."),
    };
  } catch (error) {
    try {
      fsImpl.rmSync(part, { force: true });
    } catch {
      /* nothing to clean */
    }
    return { ok: false, error: String(error?.message || error) };
  }
}

/**
 * Wait until a spawned child really started. Node reports a spawn failure (blocked by SmartScreen or an antivirus,
 * access denied) on 'error' AFTER spawn() returned, so the caller must not close FRIDAY before this answers.
 * Resolves { ok: true } on 'spawn' (or when nothing failed within `timeoutMs`), { ok: false, error } on 'error'.
 */
function confirmStarted(
  child,
  { timeoutMs = 800, setTimer = setTimeout, clearTimer = clearTimeout } = {},
) {
  return new Promise((resolve) => {
    let settled = false;
    let timer = null;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimer(timer);
      resolve(result);
    };
    child.once("error", (error) => finish({ ok: false, error: String(error?.message || error) }));
    child.once("spawn", () => finish({ ok: true }));
    timer = setTimer(() => finish({ ok: true }), timeoutMs);
  });
}

/** Write "pending" before the new file is started: from now on a restart knows what was in flight. */
function beginUpdate({
  home,
  from,
  to,
  version,
  fromVersion = "",
  sha256,
  backup = "",
  now = Date.now,
  fsImpl = fs,
}) {
  return writeRecord(
    home,
    {
      v: 1,
      state: "pending",
      from: String(from || ""),
      to: String(to),
      version: String(version || ""),
      fromVersion: String(fromVersion || ""),
      sha256,
      backup,
      at: now(),
    },
    fsImpl,
  );
}

/** The new file failed to start: close the record so nothing says "pending" for good. */
function failUpdate({ home, reason = "", now = Date.now, fsImpl = fs }) {
  const record = readRecord(home, fsImpl);
  if (!record || record.state !== "pending") return null;
  return writeRecord(home, { ...record, state: "failed", reason, endedAt: now() }, fsImpl);
}

/**
 * At start. `running` is the Portable file this process runs from.
 * Returns { settled: "none" | "done" | "not-started", rollbackTo?, version? }.
 */
function settle({ home, running, now = Date.now, fsImpl = fs }) {
  const record = readRecord(home, fsImpl);
  if (!record || record.state !== "pending") return { settled: "none" };
  if (same(running, record.to)) {
    writeRecord(home, { ...record, state: "done", endedAt: now() }, fsImpl);
    const old = record.from && fsImpl.existsSync(record.from) ? record.from : "";
    return {
      settled: "done",
      version: record.version,
      fromVersion: record.fromVersion || "",
      backup: record.backup || "",
      ...(old ? { rollbackTo: old } : {}),
    };
  }
  // The old file is running again: the new one never came up. Its half-copy, if any, goes.
  try {
    fsImpl.rmSync(`${record.to}.part`, { force: true });
  } catch {
    /* next start */
  }
  writeRecord(home, { ...record, state: "not-started", endedAt: now() }, fsImpl);
  return {
    settled: "not-started",
    version: record.version,
    fromVersion: record.fromVersion || "",
    backup: record.backup || "",
  };
}

/**
 * The older Portable file the owner can go back to after a finished update, or null.
 * Only a "done" record whose old file is still there and is not the running file qualifies.
 */
function previous({ home, running, fsImpl = fs }) {
  const record = readRecord(home, fsImpl);
  if (!record || record.state !== "done" || !record.from) return null;
  if (same(record.from, running) || !fsImpl.existsSync(record.from)) return null;
  return { file: record.from, version: record.fromVersion || "" };
}

module.exports = {
  MARGIN_BYTES,
  recordFile,
  readRecord,
  stageCopy,
  confirmStarted,
  beginUpdate,
  failUpdate,
  settle,
  previous,
};
