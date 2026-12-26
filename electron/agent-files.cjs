// FRIDAY · files as an agent handles them (main process).
//
// One owner of what every file agent must get right:
//   - two files are the same only when their whole content is the same,
//   - a move or a copy never lands on a file that is there,
//   - nothing is removed for good: a file goes to the Recycle Bin, or, where there is none, into FRIDAY's own
//     .friday-trash with the record the Recycle Bin toolkit reads,
//   - every move is written down, so it can be taken back.
// The agents under agents/ load it by its path in the checkout; in the installed app agents.cjs maps that path here.
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const CHUNK = 1024 * 1024;
const HEAD = 64 * 1024;
const TRASH = ".friday-trash";
const ORIGINS = "origins.jsonl";
const UNDO_DIR = path.join("logs", "agent-undo");
const UNDO_ID = /^[a-z0-9][a-z0-9-]{5,79}$/i;
const UNDO_KEEP = 50;

const messageOf = (error) => String((error && error.message) || error);

/* ------------------------------------------------------------- same files */

/** The sha256 of a file, or of its first `limit` bytes. Read in parts, so the app stays responsive on a large file. */
async function hashFile(file, limit = Infinity, signal) {
  const hash = crypto.createHash("sha256");
  const handle = await fs.promises.open(file, "r");
  try {
    const buffer = Buffer.allocUnsafe(CHUNK);
    let left = limit;
    while (left > 0) {
      if (signal?.aborted) throw new Error("stopped");
      const { bytesRead } = await handle.read(buffer, 0, Math.min(CHUNK, left), null);
      if (!bytesRead) break;
      hash.update(buffer.subarray(0, bytesRead));
      left -= bytesRead;
    }
    return hash.digest("hex");
  } finally {
    await handle.close();
  }
}

/**
 * The groups of files with the very same content, each in the order given: `files` are `{ path, bytes }`. Only files of
 * one size are opened, their first part tells most apart, and the rest is read to the last byte. Empty files and
 * unreadable ones are in no group.
 */
async function sameFiles(files, { signal } = {}) {
  const split = async (groups, keyOf) => {
    const out = [];
    for (const group of groups) {
      const byKey = new Map();
      for (const file of group) {
        let key;
        try {
          key = await keyOf(file);
        } catch (error) {
          if (signal?.aborted) throw error;
          continue;
        }
        if (!byKey.has(key)) byKey.set(key, []);
        byKey.get(key).push(file);
      }
      for (const same of byKey.values()) if (same.length > 1) out.push(same);
    }
    return out;
  };
  const sized = await split(
    [files.filter((file) => Number(file.bytes) > 0)],
    async (file) => file.bytes,
  );
  const alike = await split(sized, (file) => hashFile(file.path, HEAD, signal));
  return split(alike, async (file) => {
    const hash = await hashFile(file.path, Infinity, signal);
    // A file that grew or shrank while it was read is not the file that was listed.
    if ((await fs.promises.stat(file.path)).size !== file.bytes) throw new Error("changed");
    return hash;
  });
}

/* -------------------------------------------------------------- free names */

const exists = (file) => fs.lstatSync(file, { throwIfNoEntry: false }) !== undefined;

/** `target`, or the first free "name (2).ext" beside it. */
function freeName(target) {
  if (!exists(target)) return target;
  const { dir, name, ext } = path.parse(target);
  for (let n = 2; n < 10_000; n += 1) {
    const next = path.join(dir, `${name} (${n})${ext}`);
    if (!exists(next)) return next;
  }
  throw new Error(`no free name for ${path.basename(target)}`);
}

/** Copies `from` to a free name at `to` (never over a file) and gives the name it got. */
async function copyToFree(from, to) {
  await fs.promises.mkdir(path.dirname(to), { recursive: true });
  for (let tries = 0; tries < 20; tries += 1) {
    const target = freeName(to);
    try {
      await fs.promises.copyFile(from, target, fs.constants.COPYFILE_EXCL);
      return target;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
  }
  throw new Error(`no free name for ${path.basename(to)}`);
}

/**
 * Moves one file to a free name at `to` and gives the name it got. The name is taken first (a hard link, which fails when
 * it exists), so another program that writes there at the same moment loses nothing. Across drives the copy is read back
 * and compared before the original goes.
 */
async function moveToFree(from, to) {
  await fs.promises.mkdir(path.dirname(to), { recursive: true });
  for (let tries = 0; tries < 20; tries += 1) {
    const target = freeName(to);
    try {
      await fs.promises.link(from, target);
    } catch (error) {
      if (error.code === "EEXIST") continue;
      break; // another drive, or a file system without links
    }
    try {
      await fs.promises.unlink(from);
    } catch (error) {
      await fs.promises.unlink(target).catch(() => {});
      throw error;
    }
    return target;
  }
  const before = await fs.promises.stat(from);
  const target = await copyToFree(from, to);
  try {
    if ((await hashFile(from)) !== (await hashFile(target)))
      throw new Error("the copy does not match");
    await fs.promises.utimes(target, before.atime, before.mtime);
    await fs.promises.unlink(from);
  } catch (error) {
    await fs.promises.unlink(target).catch(() => {});
    throw error;
  }
  return target;
}

/* ------------------------------------------------------------------ remove */

/** The Recycle Bin of the desktop, or null where the app is not running in it. */
function desktopTrash() {
  if (!process.versions.electron) return null;
  try {
    const { shell } = require("electron");
    return shell && typeof shell.trashItem === "function" ? (file) => shell.trashItem(file) : null;
  } catch {
    return null;
  }
}

const workspaceOf = (ctx) => ctx?.workspaceRoot || require("./friday-contract.cjs").rootFromEnv();
const two = (n) => String(n).padStart(2, "0");
const stampOf = (at) =>
  `${at.getFullYear()}${two(at.getMonth() + 1)}${two(at.getDate())}-${two(at.getHours())}${two(at.getMinutes())}${two(at.getSeconds())}`;

/** Keeps one item in <workspace>/.friday-trash under the name and record that `recycle-bin` lists and restores. */
async function keepInTrash(file, root) {
  const dir = path.join(root, TRASH);
  await fs.promises.mkdir(dir, { recursive: true });
  const stamp = stampOf(new Date());
  let kept = `${stamp}-${path.basename(file)}`;
  for (let n = 2; exists(path.join(dir, kept)); n += 1)
    kept = `${stamp}-${n}-${path.basename(file)}`;
  const target = path.join(dir, kept);
  if (fs.lstatSync(file).isDirectory()) {
    try {
      await fs.promises.rename(file, target);
    } catch (error) {
      if (error.code !== "EXDEV") throw error;
      await fs.promises.cp(file, target, { recursive: true, errorOnExist: true, force: false });
      await fs.promises.rm(file, { recursive: true });
    }
  } else await moveToFree(file, target);
  await fs.promises.appendFile(
    path.join(dir, ORIGINS),
    `${JSON.stringify({ kept: `${TRASH}/${kept}`, from: file })}\n`,
    "utf8",
  );
  return target;
}

/** Puts one file or folder where it can be brought back from. It is left alone when there is no such place. */
async function recycle(file, ctx = {}) {
  const trash = ctx?.trashItem || desktopTrash();
  if (trash) {
    await trash(file);
    return "recycle-bin";
  }
  const root = workspaceOf(ctx);
  if (!root) throw new Error("there is no recycle bin here, so it was left where it is");
  await keepInTrash(file, root);
  return "friday-trash";
}

/* --------------------------------------------- what an approved run applies */

/** The part of a plan the owner said yes to: `input.only` (paths) when it is given, else the whole plan. */
function approvedPart(candidates, input) {
  const rows = Array.isArray(candidates) ? candidates : [];
  if (!Array.isArray(input?.only)) return rows;
  const only = new Set(input.only.map(String));
  return rows.filter((row) => only.has(String(row.path)));
}

async function each(rows, ctx, work) {
  const failed = [];
  let stopped = false;
  for (const row of rows) {
    if (ctx?.signal?.aborted) {
      stopped = true;
      break;
    }
    try {
      await work(row);
    } catch (error) {
      failed.push({ name: row.name, path: row.path, error: messageOf(error) });
    }
  }
  return { failed, ...(stopped ? { stopped: true } : {}) };
}

/**
 * Removes the approved rows. A row with `emptyFolder` is taken away only while it is still empty; a row with `sameAs` only
 * while that other file still exists with the same size.
 */
async function removeAll(candidates, input, ctx) {
  const deleted = [];
  const removed = [];
  let place = "";
  const result = await each(approvedPart(candidates, input), ctx, async (row) => {
    if (row.emptyFolder) await fs.promises.rmdir(row.path);
    else {
      if (row.sameAs) {
        const kept = fs.statSync(row.sameAs, { throwIfNoEntry: false });
        if (!kept || kept.size !== row.bytes)
          throw new Error("the other copy is gone or has changed, so this one was kept");
      }
      place = await recycle(row.path, ctx);
    }
    deleted.push(row.name);
    removed.push(row.path);
  });
  return { deleted, removed, ...(place ? { place } : {}), ...result };
}

/** Moves the approved rows to their `dest`, never over a file, and records them for `undo`. */
async function moveAll(candidates, input, ctx) {
  const moved = [];
  const result = await each(approvedPart(candidates, input), ctx, async (row) => {
    const dest = await moveToFree(row.path, row.dest);
    moved.push({ name: row.name, from: row.path, dest });
  });
  const undo = moved.length ? writeUndo(moved, ctx) : null;
  return { moved, ...result, ...(undo ? { undo } : {}) };
}

/** Copies the approved rows to their `dest`. A copy that is already there, the same to the last byte, is not made again. */
async function copyAll(candidates, input, ctx) {
  const copied = [];
  const already = [];
  const result = await each(approvedPart(candidates, input), ctx, async (row) => {
    const there = fs.statSync(row.dest, { throwIfNoEntry: false });
    if (
      there?.isFile() &&
      there.size === fs.statSync(row.path).size &&
      (await hashFile(row.dest)) === (await hashFile(row.path))
    ) {
      already.push(row.relative || row.name);
      return;
    }
    await copyToFree(row.path, row.dest);
    copied.push(row.relative || row.name);
  });
  return { copied, ...(already.length ? { already } : {}), ...result };
}

/** The size of what a run really removed, in words. */
function freed(candidates, done) {
  const removed = new Set(done.removed);
  let value = (candidates || [])
    .filter((row) => removed.has(row.path))
    .reduce((sum, row) => sum + (Number(row.bytes) || 0), 0);
  const units = ["B", "KB", "MB", "GB", "TB"];
  let unit = 0;
  for (; value >= 1024 && unit < units.length - 1; unit += 1) value /= 1024;
  return `${Math.round(value * 10) / 10} ${units[unit]}`;
}

/* -------------------------------------------------------------------- undo */

/**
 * Writes down how a change is taken back: `moves` ({from, dest}) of files, and `contents` ({file, copy, hash}) of files
 * that were written anew, with the copy of what stood there and the hash of what was written.
 */
function writeUndo(moves, ctx, contents = []) {
  const root = workspaceOf(ctx);
  if (!root) return null;
  try {
    const dir = path.join(root, UNDO_DIR);
    fs.mkdirSync(dir, { recursive: true });
    const id = `${stampOf(new Date())}-${crypto.randomBytes(4).toString("hex")}`;
    fs.writeFileSync(
      path.join(dir, `${id}.json`),
      `${JSON.stringify({ id, agent: ctx?.agentId || "", moves: moves.map(({ from, dest }) => ({ from, to: dest })), ...(contents.length ? { contents } : {}) })}\n`,
      { encoding: "utf8", flag: "wx" },
    );
    const old = fs
      .readdirSync(dir)
      .filter((name) => name.endsWith(".json"))
      .sort();
    for (const name of old.slice(0, Math.max(0, old.length - UNDO_KEEP)))
      fs.rmSync(path.join(dir, name));
    return { id, count: moves.length + contents.length };
  } catch {
    return null;
  }
}

/** Puts back what a file held, unless somebody wrote into it since. */
async function putContentBack({ file, copy, hash }) {
  if (!exists(file)) throw Object.assign(new Error("it is no longer there"), { gone: true });
  if ((await hashFile(file)) !== hash)
    throw Object.assign(new Error("it was changed again since, so it was left as it is"), {
      gone: true,
    });
  await fs.promises.copyFile(copy, file);
}

/** Takes the changes of one run back, last first. What cannot go back stays in the record. */
async function undo(root, id) {
  if (!root || !UNDO_ID.test(String(id || "")))
    return { ok: false, error: "There is nothing to undo." };
  const file = path.join(root, UNDO_DIR, `${id}.json`);
  let record;
  try {
    record = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return {
      ok: false,
      error: "There is nothing to undo: this was undone before, or it is too old.",
    };
  }
  const restored = [];
  const failed = [];
  for (const move of [...(record.moves || [])].reverse()) {
    if (!exists(move.to)) {
      failed.push({ ...move, gone: true, error: "it is no longer where the agent put it" });
      continue;
    }
    try {
      restored.push(await moveToFree(move.to, move.from));
      // A folder the agent made is empty again; any other one refuses this.
      await fs.promises.rmdir(path.dirname(move.to)).catch(() => {});
    } catch (error) {
      failed.push({ ...move, error: messageOf(error) });
    }
  }
  for (const row of [...(record.contents || [])].reverse())
    try {
      await putContentBack(row);
      restored.push(row.file);
    } catch (error) {
      failed.push({ ...row, from: row.file, gone: error.gone === true, error: messageOf(error) });
    }
  const left = failed.filter((row) => !row.gone);
  if (left.length)
    fs.writeFileSync(
      file,
      `${JSON.stringify({
        ...record,
        moves: left
          .filter((row) => row.to)
          .map(({ from, to }) => ({ from, to }))
          .reverse(),
        contents: left
          .filter((row) => row.copy)
          .map(({ file: at, copy, hash }) => ({ file: at, copy, hash }))
          .reverse(),
      })}\n`,
    );
  else fs.rmSync(file, { force: true });
  return {
    ok: failed.length === 0,
    restored: restored.length,
    ...(failed.length
      ? {
          failed,
          error: `${restored.length} put back, ${failed.length} not: ${path.basename(failed[0].from)}, ${failed[0].error}.`,
        }
      : {}),
  };
}

/* ----------------------------------------------------------------- folders */

const KNOWN = ["Documents", "Downloads", "Desktop", "Pictures", "Videos", "Music"];

/** One of the owner's own folders by name; his home folder when that one is not there. Never the program's own folder. */
function defaultFolder(name = "Documents", home = os.homedir()) {
  const wanted = KNOWN.includes(name) ? name : "Documents";
  // Windows may keep the folder elsewhere (another drive, OneDrive): the app knows where.
  if (process.versions.electron && home === os.homedir()) {
    try {
      return require("electron").app.getPath(wanted.toLowerCase());
    } catch {
      /* before the app is ready, or not in the main process */
    }
  }
  const folder = path.join(home, wanted);
  return fs.existsSync(folder) ? folder : home;
}

/** A folder as the owner says it ("downloads", "~/Work", "D:\\Work") as a full path, or "" for a name nobody knows. */
function namedFolder(value, home = os.homedir()) {
  const said = String(value || "").trim();
  if (!said) return "";
  if (path.isAbsolute(said) || path.win32.isAbsolute(said)) return path.normalize(said);
  if (/^~(?:[\\/]|$)/.test(said)) return path.join(home, said.slice(1));
  const known = KNOWN.find((name) => name.toLowerCase() === said.toLowerCase());
  return known ? defaultFolder(known, home) : "";
}

module.exports = {
  KNOWN,
  namedFolder,
  hashFile,
  sameFiles,
  freeName,
  moveToFree,
  recycle,
  removeAll,
  freed,
  moveAll,
  copyAll,
  writeUndo,
  undo,
  defaultFolder,
};
