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
      samples: Array.isArray(doc.samples) ? doc.samples.slice(-MAX_SAMPLES) : [],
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
function withLock(root, io, fn) {
  const lock = `${fileOf(root)}.lock`;
  const until = Date.now() + 500;
  let held = false;
  let cleared = false;
  for (;;) {
    try {
      io.mkdirSync(path.dirname(lock), { recursive: true });
      io.closeSync(io.openSync(lock, "wx"));
      held = true;
      break;
    } catch (error) {
      if (error?.code !== "EEXIST") break;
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
      withLock(batch.root, io, () => {
        const doc = readFile(batch.root, batch.runId, io);
        doc.runId = batch.runId || doc.runId;
        for (const [engine, bytes] of Object.entries(engines)) {
          doc.engines[engine] = whole(doc.engines[engine]) + bytes;
          doc.total += bytes;
        }
        doc.samples = [...doc.samples, ...samples].slice(-MAX_SAMPLES);
        doc.updatedAt = Date.now();
        writeFile(batch.root, doc, io);
      });
      wrote = true;
    } catch {
      // The write failed (a file another program holds open, an antivirus scan): what was gathered is kept for the next flush,
      // so the closing line is not short by those bytes. The counter is a record, never a gate.
      for (const [engine, bytes] of Object.entries(engines))
        batch.engines[engine] = (batch.engines[engine] || 0) + bytes;
      batch.samples = [...samples, ...batch.samples].slice(-MAX_SAMPLES);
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
    process.once("exit", () => flush());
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

module.exports = { add, sample, counter, forRun, read, flush, reset, fileOf, FILE, MAX_SAMPLES };
