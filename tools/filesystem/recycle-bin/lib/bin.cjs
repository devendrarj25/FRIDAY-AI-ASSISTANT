// FRIDAY · tools/filesystem/recycle-bin · lib/bin
//
// The Windows Recycle Bin as it lies on disk: each drive keeps <drive>:\$Recycle.Bin\<user SID>, and there a deleted
// item is a pair, $R<id> (the item itself) and $I<id> (a small record: its old path, size and the moment it was
// deleted). Reading the record gives the same answer in every Windows language and date format. Nothing here follows a
// link out of the bin, and a record that does not fit its drive is left alone.
const fs = require("node:fs");
const path = require("node:path");

/** 100-nanosecond ticks from 1601 to 1970. */
const EPOCH = 116444736000000000n;
const NAME = /^\$I([A-Za-z0-9]{1,32})((?:\.[^\\/:*?"<>|]*)?)$/;
const MAX_ITEMS = 20000;

/** `{ originalPath, bytes, deletedMs }` from the bytes of a $I record (version 1: Vista to 8.1, 2: 10 and 11). */
function parseRecord(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 28) return null;
  const version = buffer.readBigInt64LE(0);
  const bytes = Number(buffer.readBigInt64LE(8));
  const deletedMs = Number((buffer.readBigInt64LE(16) - EPOCH) / 10000n);
  let text;
  if (version === 1n) text = buffer.subarray(24, 24 + 520).toString("utf16le");
  else if (version === 2n) {
    const chars = buffer.readUInt32LE(24);
    if (chars < 1 || chars > 32768 || buffer.length < 28 + chars * 2 - 2) return null;
    text = buffer.subarray(28, 28 + chars * 2).toString("utf16le");
  } else return null;
  const originalPath = text.split("\0")[0];
  // The bin holds items of its own drive only, under a full path.
  if (!/^[A-Za-z]:\\[^\0]+$/.test(originalPath)) return null;
  if (originalPath.split("\\").some((part) => part === ".." || part === ".")) return null;
  return { originalPath, bytes: Math.max(0, bytes), deletedMs };
}

const baseOf = (windowsPath) => path.win32.basename(windowsPath);
const folderOf = (windowsPath) => path.win32.dirname(windowsPath);

/**
 * Every item in one user's bin folder: `{ items, unreadable }`. `drive` is "C:"; `dir` is the folder holding the pairs.
 */
function readBin(drive, dir) {
  const items = [];
  let unreadable = 0;
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch (error) {
    // No bin yet on this drive is an empty bin; anything else is said.
    return {
      items,
      unreadable,
      error: error && error.code === "ENOENT" ? null : String(error.code),
    };
  }
  for (const name of names.slice(0, MAX_ITEMS)) {
    const hit = NAME.exec(name);
    if (!hit) continue;
    const record = path.join(dir, name);
    const content = path.join(dir, `$R${hit[1]}${hit[2]}`);
    let info = null;
    let kind = null;
    try {
      info = parseRecord(fs.readFileSync(record));
      kind = fs.lstatSync(content);
    } catch {
      /* the pair is not whole: a restore or an empty is under way, or the item is gone */
    }
    if (!info || !kind || info.originalPath.slice(0, 2).toUpperCase() !== drive.toUpperCase()) {
      unreadable += 1;
      continue;
    }
    items.push({
      id: `${drive[0].toUpperCase()}-${hit[1]}`,
      name: baseOf(info.originalPath),
      folder: folderOf(info.originalPath),
      originalPath: info.originalPath,
      drive: drive.toUpperCase(),
      kind: kind.isDirectory() ? "folder" : "file",
      bytes: info.bytes,
      deletedMs: info.deletedMs,
      record,
      content,
    });
  }
  return { items, unreadable, error: null };
}

/** A name that is free in the target folder: "plan.docx", then "plan (restored).docx", "plan (restored 2).docx". */
function freeName(target, isFile = true, exists = fs.existsSync, join = path) {
  if (!exists(target)) return target;
  const dir = join.dirname(target);
  const base = join.basename(target);
  const ext = isFile ? join.extname(base) : "";
  const stem = ext ? base.slice(0, -ext.length) : base;
  for (let n = 1; n < 1000; n += 1) {
    const next = join.join(dir, `${stem} (restored${n > 1 ? ` ${n}` : ""})${ext}`);
    if (!exists(next)) return next;
  }
  throw new Error(`There are too many restored copies of ${base}.`);
}

/** Moves a file or folder; across drives it is copied first and the source removed only when the copy is whole. */
async function moveTo(from, to) {
  await fs.promises.mkdir(path.dirname(to), { recursive: true });
  // Windows' rename replaces a file that is there: one made a moment ago must not be lost.
  if (fs.existsSync(to))
    throw new Error(`${path.basename(to)} exists now, so nothing was replaced.`);
  try {
    await fs.promises.rename(from, to);
  } catch (error) {
    if (!error || error.code !== "EXDEV") throw error;
    try {
      await fs.promises.cp(from, to, {
        recursive: true,
        errorOnExist: true,
        force: false,
        preserveTimestamps: true,
        verbatimSymlinks: true,
      });
    } catch (copyError) {
      await fs.promises.rm(to, { recursive: true, force: true });
      throw copyError;
    }
    await fs.promises.rm(from, { recursive: true, force: true });
  }
}

/** Removes one item for good: the item first, so a failure leaves the record that still names it. */
async function erase(item) {
  await fs.promises.rm(item.content, { recursive: true, force: true, maxRetries: 2 });
  if (fs.existsSync(item.content)) throw new Error("It is still there (another program holds it).");
  await fs.promises.rm(item.record, { force: true });
}

module.exports = { parseRecord, readBin, freeName, moveTo, erase, MAX_ITEMS };
