/**
 * FRIDAY · change of the FRIDAY folder
 *
 * The owner's data goes to another folder by copy, never by move: every file of a class that is his (contract KINDS
 * `move`) is written beside its new name, compared (size and SHA-256; weights and installations, which can be fetched
 * again, by size), and
 * only then given that name. A database is also asked whether it is whole. The folder in use changes after all of that, so
 * a cut, a full disk or a locked file leaves the old folder in use, untouched. The old folder is always kept.
 *
 * <old folder>/system/root-move.json is the journal: `copying` until the change, then `moved`, so the installed app, which
 * otherwise belongs to the folder it lies in, goes on in the folder he chose (`follow`). A copy that was cut goes on from
 * there: what arrived whole is not copied again.
 */
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { Transform } = require("node:stream");
const { pipeline } = require("node:stream/promises");
const { Worker } = require("node:worker_threads");

const contract = require("./friday-contract.cjs");
const safeWrite = require("./safe-write.cjs");

const journalFile = (root) => path.join(root, "system", "root-move.json");
/** What a copy is called until it is whole. A left-over one is never read and is written again. */
const COPY_SUFFIX = ".copy.partial";
/** Free space that must stay beside the copy itself. */
const SPARE_BYTES = 200 * 1024 * 1024;
const PASSES = 8;
/** So many files that cannot be read are one cause (a program holds them), not many: the copy stops there. */
const FAILED_MAX = 10;
const WAITS_MS = [100, 400, 1500, 4000];
const BUSY = new Set(["EBUSY", "EPERM", "EACCES", "ETXTBSY", "ECHANGED"]);
const DATABASE = /\.(?:sqlite3?|db)$/i;
/** Files SQLite keeps beside a database: they belong to exactly that database file. */
const BESIDE_DATABASE = ["-wal", "-shm", "-journal"];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const at = (root, relative) => path.join(root, ...relative.split("/"));
const errorText = (error) => String(error?.message || error);

function samePlace(a, b, platform = process.platform) {
  const [left, right] = [path.resolve(String(a)), path.resolve(String(b))];
  return platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;
}

/** Is `inner` the folder `outer` itself or a place in it? */
function isInside(outer, inner, platform = process.platform) {
  const fold = (value) => (platform === "win32" ? value.toLowerCase() : value);
  const relative = path.relative(fold(path.resolve(outer)), fold(path.resolve(inner)));
  return relative === "" || (!/^\.\.(?:[\\/]|$)/.test(relative) && !path.isAbsolute(relative));
}

/* ----------------------------------------------------------------- journal */

function readJournal(root) {
  if (!root) return null;
  const value = safeWrite.readJsonSafe(journalFile(root), null).value;
  return value && value.schema === 1 && typeof value.to === "string" && value.to ? value : null;
}

function writeJournal(root, value) {
  safeWrite.writeJsonSafe(journalFile(root), { schema: 1, ...value }, 2, { keepBackup: false });
}

/** The folder in use is this one again (chosen, or CMD setup ran in it): what the journal said before is over. */
function forget(root) {
  if (!root) return;
  try {
    fs.rmSync(journalFile(root), { force: true });
  } catch {
    /* read-only: `follow` still says where the data went */
  }
}

/** The owner's choice stands: `from` points to `to` from now on, and `to` points nowhere. */
function settle(from, to, { now = Date.now, copied = false } = {}) {
  forget(to);
  if (!from || samePlace(from, to)) return;
  try {
    writeJournal(from, { phase: "moved", to: path.resolve(to), copied, at: now() });
  } catch {
    /* the pointers in the registry and the settings name the new folder; only the installed app reads this */
  }
}

/** Where the data of `root` is now: `root` itself, or the folder it was moved to from there (also in several steps). */
function follow(root) {
  const seen = [];
  let current = root;
  while (current && !seen.some((one) => samePlace(one, current))) {
    seen.push(current);
    const journal = readJournal(current);
    if (journal?.phase !== "moved") return current;
    current = journal.to;
  }
  return root;
}

/** A copy that was cut before the change of the folder: `{ to, startedAt }`, or null. */
function unfinished(root) {
  const journal = readJournal(root);
  return journal?.phase === "copying" ? { to: journal.to, startedAt: journal.startedAt } : null;
}

/* -------------------------------------------------------------- what to copy */

/** Does this row of the table go along? Its own word counts before its kind's. */
const moves = (row) => row.move ?? Boolean(contract.KINDS[row.kind]?.move);
/** What a repair or a download can bring again is compared by size and time: weights, environments, engines. */
const isLight = (file) => ["download", "install"].includes(file.kind);

/** Folders of the table that hold a place that goes along, although they themselves stay (`logs` for `logs/agent-undo`). */
const HOLDERS = (() => {
  const out = new Set();
  for (const row of contract.PATHS) {
    if (!moves(row)) continue;
    const parts = row.path.replace(/\/$/, "").toLowerCase().split("/");
    for (let i = 1; i < parts.length; i += 1) out.add(parts.slice(0, i).join("/"));
  }
  return out;
})();

/**
 * Every file of his in `root`: `{ rel, size, mtimeMs, kind }`. `unknown` are entries at the top that no class knows and
 * `links` the links that lie among his things: neither is copied, both are named to him.
 */
async function listOwn(root) {
  const files = [];
  const unknown = [];
  const links = [];
  const walk = async (folder) => {
    const entries = await fs.promises.readdir(folder ? at(root, folder) : root, {
      withFileTypes: true,
    });
    for (const entry of entries) {
      const rel = folder ? `${folder}/${entry.name}` : entry.name;
      if (entry.name.endsWith(COPY_SUFFIX)) continue;
      const isFolder = entry.isDirectory();
      const row = contract.classOf(isFolder ? `${rel}/` : rel);
      const { kind } = row;
      const own = moves(row);
      if (!folder && kind === "unknown") {
        unknown.push(isFolder ? `${rel}/` : rel);
        continue;
      }
      if (isFolder) {
        if (own || HOLDERS.has(rel.toLowerCase())) await walk(rel);
        continue;
      }
      if (!own) continue;
      if (entry.isSymbolicLink()) {
        // An environment on other systems is made of links and is repaired in the new folder.
        if (kind !== "install") links.push(rel);
        continue;
      }
      if (!entry.isFile() || /-shm$/.test(entry.name)) continue;
      const stat = await fs.promises.stat(at(root, rel));
      files.push({ rel, size: stat.size, mtimeMs: stat.mtimeMs, kind });
    }
  };
  await walk("");
  return { files, unknown, links };
}

/* ------------------------------------------------------------------ one file */

async function hashOf(file) {
  const hash = crypto.createHash("sha256");
  for await (const chunk of fs.createReadStream(file, { highWaterMark: 1 << 20 }))
    hash.update(chunk);
  return hash.digest("hex");
}

const statOf = (file) => fs.promises.lstat(file).catch(() => null);
/** File systems keep the time of a file with different care: two seconds is the coarsest (FAT, exFAT). */
const sameStat = (stat, file) =>
  stat.size === file.size && Math.abs(stat.mtimeMs - file.mtimeMs) <= 2000;

/** Is the file already there, whole? Weights by size and time, everything else byte by byte. */
async function arrived(source, target, file) {
  const stat = await statOf(target);
  if (!stat || !stat.isFile() || stat.size !== file.size) return false;
  if (isLight(file)) return sameStat(stat, file);
  return (await hashOf(source)) === (await hashOf(target));
}

/** No folder on the way to a target may be a link: the copy would land outside the folder he chose. */
async function refuseLinks(root, relative) {
  let current = root;
  for (const part of relative.split("/")) {
    current = path.join(current, part);
    const stat = await statOf(current);
    if (!stat) return;
    if (stat.isSymbolicLink()) throw new Error(`${current} is a link, so nothing is written there`);
  }
}

/** Copies one file; resolves when the whole file has its name in the new folder, and throws when it could not. */
async function copyOne(from, to, file, { setAside, waits, onBytes }) {
  const source = at(from, file.rel);
  const target = at(to, file.rel);
  const temp = `${target}${COPY_SUFFIX}`;
  await refuseLinks(to, file.rel);
  for (let attempt = 0; ; attempt += 1) {
    try {
      const before = await fs.promises.stat(source);
      Object.assign(file, { size: before.size, mtimeMs: before.mtimeMs });
      if (await arrived(source, target, file)) return "kept";
      await fs.promises.mkdir(path.dirname(target), { recursive: true });
      const hash = crypto.createHash("sha256");
      let bytes = 0;
      const measure = new Transform({
        transform(chunk, _encoding, done) {
          hash.update(chunk);
          bytes += chunk.length;
          onBytes(chunk.length);
          done(null, chunk);
        },
      });
      await pipeline(
        fs.createReadStream(source, { highWaterMark: 1 << 20 }),
        measure,
        fs.createWriteStream(temp, { flush: true }),
      );
      const after = await fs.promises.stat(source);
      if (after.size !== before.size || after.mtimeMs !== before.mtimeMs || bytes !== before.size)
        throw Object.assign(new Error("the file changed while it was copied"), {
          code: "ECHANGED",
        });
      const landed = await fs.promises.stat(temp);
      if (landed.size !== bytes || (!isLight(file) && (await hashOf(temp)) !== hash.digest("hex")))
        throw new Error("the copy is not the same as the file");
      await fs.promises.utimes(temp, before.atime, before.mtime);
      if (await statOf(target)) await setAside(file.rel);
      await fs.promises.rename(temp, target);
      return "copied";
    } catch (error) {
      if (!BUSY.has(error?.code) || attempt >= waits.length) {
        await fs.promises.rm(temp, { force: true }).catch(() => {});
        throw error;
      }
      await sleep(waits[attempt]);
    }
  }
}

/* ----------------------------------------------------------------- databases */

/** Off the main thread: a large database takes seconds. A copy that waits for its journal is opened to finish it. */
const CHECK_SOURCE = `
const { parentPort, workerData } = require("node:worker_threads");
const { DatabaseSync } = require("node:sqlite");
const check = (readOnly) => {
  const db = new DatabaseSync(workerData.file, { readOnly });
  try {
    return db.prepare("PRAGMA integrity_check(5)").all().map((row) => String(Object.values(row)[0])).join("; ");
  } finally {
    db.close();
  }
};
let answer;
try {
  answer = check(true);
} catch (error) {
  answer = String(error.message || error);
  if (workerData.repair)
    try {
      answer = check(false);
    } catch {}
}
parentPort.postMessage(answer);
`;

/** "ok", or what SQLite says is wrong with the file. `repair` (a copy only) may finish a transaction that was cut. */
function checkDatabase(file, { repair = false } = {}) {
  return new Promise((resolve) => {
    let worker;
    try {
      worker = new Worker(CHECK_SOURCE, { eval: true, workerData: { file, repair } });
    } catch (error) {
      resolve(errorText(error));
      return;
    }
    worker.once("message", resolve);
    worker.once("error", (error) => resolve(errorText(error)));
    worker.once("exit", () => resolve("the check ended without an answer"));
  });
}

async function isDatabase(file) {
  if (!DATABASE.test(file)) return false;
  const handle = await fs.promises.open(file, "r").catch(() => null);
  if (!handle) return false;
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(16), 0, 16, 0);
    return bytesRead === 16 && buffer.toString("latin1") === "SQLite format 3\u0000";
  } finally {
    await handle.close();
  }
}

/* ------------------------------------------------------------------- the copy */

const freeBytes = async (folder) => {
  const stat = await fs.promises.statfs(folder);
  return stat.bavail * stat.bsize;
};
const gb = (bytes) => `${(bytes / 1024 ** 3).toFixed(1)} GB`;

/**
 * Copies his data from one folder to the other and answers whether everything arrived. It never changes the folder in
 * use: the caller does, when `ok`, and calls `settle`. The caller has stopped what writes in the old folder; what changes
 * all the same (a chat saved meanwhile) is found and copied in a further pass. A file of another content that already has
 * a name in the new folder goes to `<to>/backup/before-copy-<time>/`.
 * `onProgress({ folder, bytes, total })` runs when a new top folder begins.
 */
async function copyOwn(
  from,
  to,
  {
    onProgress = () => {},
    now = Date.now,
    waits = WAITS_MS,
    free = freeBytes,
    check = checkDatabase,
    idle = async () => {},
  } = {},
) {
  const report = {
    ok: false,
    from,
    to,
    copied: [],
    failed: [],
    files: 0,
    bytes: 0,
    unknown: [],
    links: [],
    setAside: null,
    notes: [],
  };
  const fail = (folder, error) => report.failed.push({ folder, error: errorText(error) });
  if (isInside(from, to)) {
    fail("*", "The new folder lies inside the FRIDAY folder. Choose a folder outside it.");
    return report;
  }
  const startedAt = now();
  const asideRoot = path.join(to, "backup", `before-copy-${startedAt}`);
  const setAside = async (rel) => {
    const kept = at(asideRoot, rel);
    await fs.promises.mkdir(path.dirname(kept), { recursive: true });
    await fs.promises.rename(at(to, rel), kept);
    report.setAside = asideRoot;
  };
  try {
    writeJournal(from, { phase: "copying", to: path.resolve(to), startedAt });
    const placed = new Map();
    const folders = new Set();
    const checked = new Map();
    /** Asks each copied database, once for each copy of it, whether it is whole. True when one was asked now. */
    const askDatabases = async () => {
      let asked = false;
      for (const [rel, { mtimeMs }] of placed) {
        const copy = at(to, rel);
        if (checked.get(rel) === mtimeMs || !(await isDatabase(copy))) continue;
        checked.set(rel, mtimeMs);
        asked = true;
        const answer = await check(copy, { repair: true });
        if (answer === "ok") continue;
        // The copy is byte for byte the file: when the original answers the same, the fault was there before.
        const original = await check(at(from, rel));
        if (original === answer) report.notes.push(`${rel} was already damaged: ${answer}`);
        else fail(rel, `the copied database is not whole: ${answer}`);
      }
      return asked;
    };
    let total = 0;
    for (let pass = 0; pass < PASSES; pass += 1) {
      await idle();
      const { files, unknown, links } = await listOwn(from);
      Object.assign(report, { unknown, links });
      const todo = files.filter((file) => {
        const before = placed.get(file.rel);
        return !before || before.size !== file.size || before.mtimeMs !== file.mtimeMs;
      });
      const present = new Set(files.map((file) => file.rel));
      const gone = [...placed.keys()].filter((rel) => !present.has(rel));
      if (!todo.length && !gone.length) {
        // The check takes time, so what was written meanwhile is looked for once more: `ok` means nothing is left behind now.
        const asked = await askDatabases();
        if (report.failed.length) return report;
        if (asked) continue;
        report.ok = true;
        break;
      }
      if (pass === 0) {
        let need = 0;
        for (const file of files) {
          const stat = await statOf(at(to, file.rel));
          if (!stat || stat.size !== file.size) need += file.size;
        }
        total = need;
        const room = await free(to).catch(() => Infinity);
        if (room < need + SPARE_BYTES)
          throw new Error(
            `The new drive has ${gb(room)} free and the data needs ${gb(need + SPARE_BYTES)}.`,
          );
      }
      if (pass === 0) {
        // What lies beside another database of that name in the new folder would be read as part of this one.
        for (const file of files) {
          const [source, target] = [at(from, file.rel), at(to, file.rel)];
          if (!DATABASE.test(file.rel) || (await arrived(source, target, file))) continue;
          for (const tail of BESIDE_DATABASE)
            if (await statOf(`${target}${tail}`)) await setAside(`${file.rel}${tail}`);
        }
      }
      // A file FRIDAY removed meanwhile (the journal of a database that was closed) must not stay beside the new copy.
      for (const rel of gone) {
        await fs.promises.rm(at(to, rel), { force: true });
        placed.delete(rel);
      }
      for (const file of todo) {
        const [folder] = file.rel.split("/");
        if (!folders.has(folder)) {
          folders.add(folder);
          onProgress({ folder, bytes: report.bytes, total });
        }
        try {
          await copyOne(from, to, file, {
            setAside,
            waits,
            onBytes: (count) => (report.bytes += count),
          });
          placed.set(file.rel, { size: file.size, mtimeMs: file.mtimeMs });
        } catch (error) {
          // Taken away between the listing and the copy: the next pass sees it is gone.
          if (error?.code === "ENOENT" && !(await statOf(at(from, file.rel)))) continue;
          if (error?.code === "ENOSPC") throw new Error("The new drive is full.");
          fail(file.rel, error);
          if (report.failed.length >= FAILED_MAX) return report;
        }
      }
      if (report.failed.length) return report;
    }
    report.files = placed.size;
    report.copied = [...folders];
    if (!report.ok)
      fail("*", "The data kept changing while it was copied. Close running work and try again.");
  } catch (error) {
    report.ok = false;
    fail("*", error);
  }
  return report;
}

module.exports = {
  journalFile,
  settle,
  forget,
  follow,
  unfinished,
  isInside,
  listOwn,
  checkDatabase,
  copyOwn,
};
