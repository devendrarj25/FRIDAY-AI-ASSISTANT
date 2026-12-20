/**
 * The desktop settings: the bootstrap pointer in userData (how the chosen folder is found at all) and the
 * authoritative copy in <FRIDAY_ROOT>/config/friday-settings.json.
 *
 * Settings are saved on every chat and voice turn (router health, usage, billing mirrors, window moves). A synchronous
 * save flushes, backs up and renames two files on the thread that owns the window, and a rename that an antivirus
 * scanner holds for a moment waited up to 465 ms per file on that thread. So a runtime save goes through the write
 * queue with the asynchronous writer (same guarantees: temporary file, flush, `.bak`, rename with retry, newest body
 * wins), and until it lands `read()` answers the body on its way, so a read right after a save never sees the older
 * file. The pointer is rewritten only when the folder changed. Start-up and the folder choice keep `writeSync`, which
 * must be on disk before the caller goes on; it also stops an older asynchronous save from landing over it.
 */
"use strict";

const KEY = "settings";

const copyOf = (value) =>
  value !== null && typeof value === "object" ? structuredClone(value) : value;

function createSettingsStore({
  readJson,
  bootstrapFile,
  workspaceFile,
  queue,
  safeWrite,
  log = () => {},
}) {
  /** The newest body still on its way to the disk, or null. */
  let pending = null;

  const pointerHolds = (file, root) => {
    const current = readJson(file) || {};
    // The pointer holds only when it is exactly `{ workspaceRoot }`: an older pointer file that still carries settings
    // of its own is rewritten, as every save did before, or a key a save removed would come back from it on the next
    // read (readSettings merges the pointer under the workspace body).
    const keys = Object.keys(current);
    return (
      keys.length === 1 && keys[0] === "workspaceRoot" && (current.workspaceRoot || null) === root
    );
  };

  /** Writes the pointer only when it does not already name `root`. True when it was written. */
  function writePointer(root) {
    const file = bootstrapFile();
    const value = root || null;
    if (file && pointerHolds(file, value)) return false;
    // Whole or not at all: a half-written pointer would send the next start to the folder picker as if FRIDAY were new.
    safeWrite.writeJsonSafe(file, { workspaceRoot: value });
    return true;
  }

  function read() {
    const bootstrap = readJson(bootstrapFile()) || {};
    if (pending) return { ...bootstrap, ...copyOf(pending) };
    const file = workspaceFile(bootstrap.workspaceRoot);
    if (!file) return bootstrap;
    return { ...bootstrap, ...(readJson(file) || {}) };
  }

  /** Start-up and the folder choice: on disk before this returns. */
  function writeSync(next) {
    writePointer(next.workspaceRoot);
    const file = workspaceFile(next.workspaceRoot);
    pending = null;
    try {
      return queue.writeNow(KEY, next, (body) => {
        if (!file) return false;
        safeWrite.writeJsonSafe(file, body);
        return true;
      });
    } catch (error) {
      log(`settings could not be written to the workspace: ${error?.message || error}`);
      return false;
    }
  }

  /** Every runtime save: off the thread, newest body wins, readable at once. Resolves to whether it landed. */
  function writeAsync(next) {
    try {
      writePointer(next.workspaceRoot);
    } catch (error) {
      log(`settings pointer could not be written: ${error?.message || error}`);
    }
    if (!workspaceFile(next.workspaceRoot)) return Promise.resolve(false);
    pending = next;
    return queue.submit(KEY, next, {
      write: async (body, { shouldCommit }) => {
        const ok = await safeWrite.writeJsonSafeAsync(workspaceFile(body.workspaceRoot), body, 2, {
          shouldCommit,
        });
        if (pending === body) pending = null;
        return ok;
      },
      writeSync: (body) => {
        safeWrite.writeJsonSafe(workspaceFile(body.workspaceRoot), body);
        if (pending === body) pending = null;
        return true;
      },
      onError: (error) => log(`settings were not saved: ${error?.message || error}`),
    });
  }

  return {
    read,
    writeSync,
    writeAsync,
    writePointer,
    /** True while a body is on its way to the disk. */
    pending: () => pending !== null,
    idle: () => queue.idle(KEY),
  };
}

module.exports = { KEY, createSettingsStore };
