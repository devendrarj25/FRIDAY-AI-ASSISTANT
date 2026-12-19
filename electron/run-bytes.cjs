/**
 * The network bytes of one setup run, counted where they arrive.
 *
 * Folder growth is not a download counter: it also counts `.part` files, the Hugging Face client's cache and bytes that a
 * resume kept. Every download engine (the segmented model downloader, the single-file resolver, the wheel pool, the Ollama
 * pull) calls `add(engine, bytes)` with the bytes it fetched NOW, never the bytes a resumed file already had, and the
 * closing line of a run reads `read()`: `Downloaded this run 34.6 GB (plan 31.7 GB)` is then a measurement.
 *
 * The record is `<root>/runtime/run-bytes.json`:
 *
 *   { runId, startedAt, updatedAt, total, engines: { "<engine>": bytes }, samples: [{ engine, id, bytes, seconds, at }] }
 *
 * `samples` are finished files (bytes fetched in that file's own seconds): electron/net-line.cjs reads them to know how fast
 * this PC's line really is. A new run id (FRIDAY_RUN_ID) starts a new record; without a run id the record goes on until
 * `reset()`. Writes are gathered in memory and reach the disk at most every two seconds, on `flush()` and when the process
 * exits (no timer is started). Nothing here ever throws: a counter that cannot be written only means a smaller number.
 *
 * `counter(engine, { resumedFrom })` turns the cumulative `done` of a progress event into the bytes fetched now:
 *   const count = runBytes.counter("model-download", { resumedFrom: kept });
 *   onProgress: (event) => count.update(event.done);   // adds only the growth above `resumedFrom`
 *   count.finish({ id, seconds });                     // records the finished file as a speed sample
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const FILE = "run-bytes.json";
const FLUSH_EVERY_MS = 2000;
const MAX_SAMPLES = 40;

const pending = new Map();
let exitHooked = false;

const fileOf = (root) => path.join(String(root), "runtime", FILE);
const rootOf = (options = {}) => String(options.root || process.env.FRIDAY_ROOT || "");
const runIdOf = (options = {}) => String(options.runId ?? process.env.FRIDAY_RUN_ID ?? "");
const whole = (value) => {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) && n > 0 ? n : 0;
};

/** The smallest file electron/net-line.cjs reads as a line sample (its `sampleMinBytes`), read once; 8 MB when unreadable. */
let smallSampleBytes = null;
function smallSample() {
  if (smallSampleBytes === null) {
    try {
      smallSampleBytes =
        Number(require("./net-line.cjs").tiersConfig().sampleMinBytes) || 8_000_000;
    } catch {
      smallSampleBytes = 8_000_000;
    }
  }
  return smallSampleBytes;
}

/**
 * The newest `MAX_SAMPLES` samples. When there are more, the oldest SMALL ones (below what the line reader counts) go
 * first: a step of many small files (a wheel pool) never pushes the large transfers of an earlier step out of the record
 * the line tier is read from. Order is kept.
 */
function keepSamples(list) {
  if (!Array.isArray(list)) return [];
  if (list.length <= MAX_SAMPLES) return list;
  const small = smallSample();
  let extra = list.length - MAX_SAMPLES;
  const kept = list.filter((one) => {
    if (extra > 0 && whole(one?.bytes) < small) {
      extra -= 1;
      return false;
    }
    return true;
  });
  return kept.slice(-MAX_SAMPLES);
}

function blank(runId, at) {
  return { runId, startedAt: at, updatedAt: at, total: 0, engines: {}, samples: [] };
}

/** The record on disk for this run (a blank one when there is none, it is unreadable, or it belongs to another run). */
function readFile(root, runId, io = fs) {
  const at = Date.now();
  try {
    const doc = JSON.parse(io.readFileSync(fileOf(root), "utf8"));
    if (!doc || typeof doc !== "object" || (runId && doc.runId !== runId)) return blank(runId, at);
    return {
      runId: String(doc.runId || runId),
      startedAt: Number(doc.startedAt) || at,
      updatedAt: Number(doc.updatedAt) || at,
      total: whole(doc.total),
      engines: doc.engines && typeof doc.engines === "object" ? { ...doc.engines } : {},
      samples: keepSamples(doc.samples),
    };
  } catch {
    return blank(runId, at);
  }
}

function writeFile(root, doc, io = fs) {
  const file = fileOf(root);
  io.mkdirSync(path.dirname(file), { recursive: true });
  // Written beside and renamed over: a second process or a crash never leaves half a file.
  const temp = `${file}.${process.pid}.tmp`;
  io.writeFileSync(temp, `${JSON.stringify(doc)}\n`);
  io.renameSync(temp, file);
}

/** The key one pending batch is kept under (one per root and run). */
const batchKey = (root, runId) => `${root}\u0000${runId}`;

/**
 * Run `fn` while this process holds the record's lock file (created exclusively, stale after five seconds), so two processes
 * that finish a file at once do not overwrite each other's read-modify-write. The lock is a courtesy: when it cannot be taken
 * in half a second (or the folder will not hold it) `fn` runs without it, as it always did.
 */
/** How long a flush waits for another process's write (milliseconds); the last flush at exit waits longer. */
const LOCK_WAIT_MS = 2_000;
const EXIT_LOCK_WAIT_MS = 10_000;
// On Windows a lock file whose delete is still pending answers EPERM or EACCES to a new create, and an antivirus scan
// EBUSY: all three mean "someone else's write", exactly like EEXIST.
const LOCK_BUSY_CODES = new Set(["EEXIST", "EPERM", "EACCES", "EBUSY"]);

/**
 * Runs `fn` while this process holds the counter's lock file. A lock that cannot be had in time is never bypassed: a
 * read-add-write without it can overwrite another process's count, so this throws and the caller keeps its bytes for
 * the next flush.
 */
function withLock(root, io, fn, waitMs = LOCK_WAIT_MS) {
  const lock = `${fileOf(root)}.lock`;
  const until = Date.now() + waitMs;
  let held = false;
  let cleared = false;
  for (;;) {
    try {
      io.mkdirSync(path.dirname(lock), { recursive: true });
      io.closeSync(io.openSync(lock, "wx"));
      held = true;
      break;
    } catch (error) {
      if (!LOCK_BUSY_CODES.has(error?.code)) break;
      try {
        if (!cleared && Date.now() - io.statSync(lock).mtimeMs > 5000) {
          cleared = true;
          io.rmSync(lock, { force: true });
          continue;
        }
      } catch {
        /* the holder just released it */
      }
      if (Date.now() >= until) break;
      try {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
      } catch {
        break;
      }
    }
  }
  if (!held)
    throw Object.assign(new Error("the run counter is being written by another process"), {
      code: "ELOCKBUSY",
    });
  try {
    return fn();
  } finally {
    if (held) {
      try {
        io.rmSync(lock, { force: true });
      } catch {
        /* a stale lock is cleared by the next writer */
      }
    }
  }
}

/** Write what is gathered to disk now. Returns true when something was written. */
function flush(options = {}) {
  let wrote = false;
  const io = options.fs || fs;
  for (const batch of pending.values()) {
    const engines = batch.engines;
    const samples = batch.samples;
    if (!batch.root || (!Object.keys(engines).length && !samples.length)) continue;
    batch.engines = {};
    batch.samples = [];
    try {
      withLock(
        batch.root,
        io,
        () => {
          const doc = readFile(batch.root, batch.runId, io);
          doc.runId = batch.runId || doc.runId;
          for (const [engine, bytes] of Object.entries(engines)) {
            doc.engines[engine] = whole(doc.engines[engine]) + bytes;
            doc.total += bytes;
          }
          doc.samples = keepSamples([...doc.samples, ...samples]);
          doc.updatedAt = Date.now();
          writeFile(batch.root, doc, io);
        },
        options.lockWaitMs || LOCK_WAIT_MS,
      );
      wrote = true;
    } catch {
      // The write failed (a file another program holds open, an antivirus scan): what was gathered is kept for the next flush,
      // so the closing line is not short by those bytes. The counter is a record, never a gate.
      for (const [engine, bytes] of Object.entries(engines))
        batch.engines[engine] = (batch.engines[engine] || 0) + bytes;
      batch.samples = keepSamples([...samples, ...batch.samples]);
    }
  }
  return wrote;
}

function batchOf(options) {
  const root = rootOf(options);
  const runId = runIdOf(options);
  const key = batchKey(root, runId);
  let batch = pending.get(key);
  if (!batch) {
    batch = { root, runId, engines: {}, samples: [], flushedAt: 0 };
    pending.set(key, batch);
  }
  if (!exitHooked) {
    exitHooked = true;
    process.once("exit", () => flush({ lockWaitMs: EXIT_LOCK_WAIT_MS }));
  }
  return batch;
}

/**
 * Count `bytes` fetched by `engine` (bytes that crossed the network now; a resumed file's earlier bytes are not passed).
 * Returns the bytes counted (0 for anything that is not a positive number).
 */
function add(engine, bytes, options = {}) {
  const n = whole(bytes);
  if (!n || !engine) return 0;
  const batch = batchOf(options);
  if (!batch.root) return 0;
  batch.engines[String(engine)] = (batch.engines[String(engine)] || 0) + n;
  const at = (options.now || Date.now)();
  if (at - batch.flushedAt >= FLUSH_EVERY_MS) {
    batch.flushedAt = at;
    flush(options);
  }
  return n;
}

/**
 * Record one finished file as a speed sample: the bytes it fetched now and the seconds its own transfer took (never the
 * seconds of the whole step). A file under a megabyte says nothing about the line and is left out by the reader.
 */
function sample(engine, { id = "", bytes, seconds } = {}, options = {}) {
  const b = whole(bytes);
  const s = Number(seconds);
  if (!engine || !b || !(s > 0)) return false;
  const batch = batchOf(options);
  if (!batch.root) return false;
  batch.samples.push({
    engine: String(engine),
    id: String(id || "").slice(0, 80),
    bytes: b,
    seconds: Math.round(s * 100) / 100,
    at: (options.now || Date.now)(),
  });
  flush(options);
  return true;
}

/**
 * The counter of one transfer: `update(done)` takes the cumulative bytes of the file and adds only the growth above
 * `resumedFrom` (the part an earlier run kept); `finish({ id, seconds })` adds the rest and records the speed sample.
 */
function counter(engine, { resumedFrom = 0, ...options } = {}) {
  const floor = whole(resumedFrom);
  let seen = floor;
  return {
    update(done) {
      const at = whole(done);
      if (at > seen) {
        add(engine, at - seen, options);
        seen = at;
      }
      return Math.max(0, seen - floor);
    },
    finish({ id = "", seconds } = {}) {
      const fetched = Math.max(0, seen - floor);
      sample(engine, { id, bytes: fetched, seconds }, options);
      return fetched;
    },
    get fetched() {
      return Math.max(0, seen - floor);
    },
  };
}

/**
 * The counter of one engine for a setup run, or an idle one that counts nothing: only while the run has an id
 * (FRIDAY_RUN_ID) and a root is known, so an in-app download keeps no file. Never throws.
 */
function forRun(engine, resumedFrom = 0, root = "", env = process.env) {
  const idle = { update: () => 0, finish: () => 0, fetched: 0 };
  try {
    const runId = String(env?.FRIDAY_RUN_ID || "").trim();
    const place = String(root || env?.FRIDAY_ROOT || "");
    if (!runId || !place) return idle;
    return counter(engine, { resumedFrom, root: place, runId });
  } catch {
    return idle;
  }
}

/** `add` for a setup run only: while the run has an id (FRIDAY_RUN_ID) and a root is known. Never throws. Returns the bytes. */
function addForRun(engine, bytes, root = "", env = process.env) {
  try {
    const runId = String(env?.FRIDAY_RUN_ID || "").trim();
    const place = String(root || env?.FRIDAY_ROOT || "");
    if (!runId || !place) return 0;
    return add(engine, bytes, { root: place, runId });
  } catch {
    return 0;
  }
}

/** Bytes of every file under `dir` (a bounded walk; a folder that vanishes counts as 0). `since` (ms): only newer files. */
function bytesUnder(dir, { since = 0, io = fs, budgetMs = 10_000, maxFiles = 500_000 } = {}) {
  const started = Date.now();
  let total = 0;
  let files = 0;
  const stack = [dir];
  while (stack.length && Date.now() - started <= budgetMs && files <= maxFiles) {
    const here = stack.pop();
    let entries = [];
    try {
      entries = io.readdirSync(here, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(here, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile()) {
        try {
          const stat = io.statSync(full);
          files += 1;
          if (!since || stat.mtimeMs >= since) total += stat.size;
        } catch {
          /* a file that is being replaced */
        }
      }
    }
  }
  return total;
}

/** The names directly in `dir` (an empty list when it cannot be read). */
function namesIn(dir, io = fs) {
  try {
    return io.readdirSync(dir).map(String);
  } catch {
    return [];
  }
}

/**
 * The network bytes of one pip or uv step, read from the download cache it writes to (pip and uv report no byte count of
 * their own). A cache hit writes nothing new, so only what this step fetched is counted; the venv the step installs into is
 * never looked at. Two kinds of cache folder:
 *
 *   files:   folders whose NEW files are downloads (pip's http cache: one file per response, written by pip now);
 *   entries: folders whose NEW top-level entries are downloads (uv's archive cache: one folder per fetched wheel). uv keeps
 *            a wheel unpacked there, so this is an upper bound of the compressed bytes, never a lower one.
 *
 * `cacheWatch(engine, { files, entries })` notes the start; `finish()` adds the growth to the run's counter (addForRun) and
 * returns it. The folders may be given as a function, read at the start and again at the end, so a cache folder the step
 * itself creates counts whole. `options.localDists()` names the `name==version` wheels a local folder already held: their
 * unpacked entries are not counted. Never throws: a cache that cannot be read only means a smaller number.
 */
function cacheWatch(engine, folders = {}, options = {}) {
  const io = options.fs || fs;
  const now = options.now || Date.now;
  const resolve = () => {
    try {
      const got = typeof folders === "function" ? folders() : folders;
      return {
        files: (got?.files || []).filter(Boolean).map(String),
        entries: (got?.entries || []).filter(Boolean).map(String),
      };
    } catch {
      return { files: [], entries: [] };
    }
  };
  // One second of slack: a file system that rounds a time down still counts a file written as the step began.
  const since = now() - 1000;
  const before = new Map(resolve().entries.map((dir) => [dir, new Set(namesIn(dir, io))]));
  let done = false;
  const measure = () => {
    const end = resolve();
    let bytes = 0;
    // One time budget for the whole measure (a slow disk or a scanner never holds the step's end for long).
    const stopAt = Date.now() + (options.budgetMs ?? 20_000);
    const left = () => Math.max(0, stopAt - Date.now());
    for (const dir of new Set(end.files)) bytes += bytesUnder(dir, { since, io, budgetMs: left() });
    // Wheels a local folder already held (the parallel pool fetched them, counted by fetch-file, or an earlier run did) are
    // unpacked into the cache too, but nothing crossed the network for them now.
    let local = null;
    try {
      local = typeof options.localDists === "function" ? options.localDists() : null;
    } catch {
      local = null;
    }
    for (const dir of new Set(end.entries)) {
      const had = before.get(dir) || new Set();
      for (const name of namesIn(dir, io)) {
        if (had.has(name)) continue;
        const entry = path.join(dir, name);
        if (local && local.size && local.has(archiveEntryDist(entry, io))) continue;
        if (!left()) break;
        bytes += bytesUnder(entry, { io, budgetMs: left() });
      }
    }
    return bytes;
  };
  return {
    measure,
    finish() {
      if (done) return 0;
      done = true;
      try {
        return addForRun(engine, measure(), options.root || "", options.env || process.env);
      } catch {
        return 0;
      }
    },
  };
}

/** A distribution name as PEP 503 compares it (lowercase, runs of `-`, `_`, `.` as one `-`). */
const distName = (name) =>
  String(name || "")
    .trim()
    .toLowerCase()
    .replace(/[-_.]+/g, "-");

/** `name==version` of a wheel file name (`torch-2.9.1+cu126-cp312-cp312-win_amd64.whl`), or "" for anything else. */
function wheelFileDist(file) {
  const m = /^([^-]+)-([^-]+)(?:-\d[^-]*)?-[^-]+-[^-]+-[^-]+\.whl$/i.exec(
    path.basename(String(file || "")),
  );
  return m ? `${distName(m[1])}==${m[2]}` : "";
}

/** `name==version` of an unpacked wheel (its `<name>-<version>.dist-info` folder), or "" when it holds none. */
function archiveEntryDist(dir, io = fs) {
  for (const name of namesIn(dir, io)) {
    const m = /^(.+?)-([^-]+)\.dist-info$/i.exec(name);
    if (m) return `${distName(m[1])}==${m[2]}`;
  }
  return "";
}

/** The `name==version` set of the wheel files in `dirs` (the local wheel folders a step installs from). */
function wheelDistsIn(dirs, io = fs) {
  const out = new Set();
  for (const dir of dirs || [])
    for (const name of namesIn(dir, io)) {
      const dist = wheelFileDist(name);
      if (dist) out.add(dist);
    }
  return out;
}

/** pip's download cache folders under its cache dir (`http`, `http-v2`, a later `http-vN`): one file per response. */
function pipHttpCacheDirs(cacheDir, io = fs) {
  if (!cacheDir) return [];
  return namesIn(cacheDir, io)
    .filter((name) => /^http(-v\d+)?$/.test(name))
    .map((name) => path.join(cacheDir, name));
}

/**
 * uv's cache folders of one download: the unpacked wheels (`archive-vN`, one new folder per wheel fetched) and the http
 * metadata of `wheels-vN` (new files). Pass it to cacheWatch as a function, so folders the step creates count too.
 */
function uvCacheDirs(cacheDir, io = fs) {
  if (!cacheDir) return { files: [], entries: [] };
  const names = namesIn(cacheDir, io);
  return {
    entries: names.filter((name) => /^archive-v\d+$/.test(name)).map((n) => path.join(cacheDir, n)),
    files: names.filter((name) => /^wheels-v\d+$/.test(name)).map((n) => path.join(cacheDir, n)),
  };
}

/** What the run fetched so far: `{ runId, startedAt, total, engines, samples }`. Gathered bytes of this process are included. */
function read(options = {}) {
  flush(options);
  const root = rootOf(options);
  if (!root) return blank(runIdOf(options), Date.now());
  return readFile(root, runIdOf(options), options.fs || fs);
}

/** Start the record again (a new run without a run id). */
function reset(options = {}) {
  const root = rootOf(options);
  const batch = pending.get(batchKey(root, runIdOf(options)));
  if (batch) {
    batch.engines = {};
    batch.samples = [];
  }
  if (!root) return;
  try {
    writeFile(root, blank(runIdOf(options), Date.now()), options.fs || fs);
  } catch {
    /* nothing to reset */
  }
}

module.exports = {
  add,
  addForRun,
  sample,
  counter,
  forRun,
  cacheWatch,
  bytesUnder,
  pipHttpCacheDirs,
  uvCacheDirs,
  wheelFileDist,
  archiveEntryDist,
  wheelDistsIn,
  read,
  flush,
  reset,
  fileOf,
  FILE,
  MAX_SAMPLES,
  keepSamples,
  LOCK_WAIT_MS,
};
