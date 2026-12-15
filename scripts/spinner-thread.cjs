/**
 * A spinner that keeps turning while the main thread is busy.
 *
 * The live row (scripts/live-console.cjs `LiveLine`) is redrawn by a timer on the main thread. A synchronous stretch of the
 * update (hashing the tree, reading the archive, copying files) holds that thread for seconds, and the row stands still: the
 * owner saw it "atak" (stall). This module adds a second thread that draws the SAME frame (its own LiveLine, same label,
 * same elapsed clock) whenever the main thread has not drawn for a moment, and stays quiet the rest of the time.
 *
 * How the two never fight over the console:
 *  - a small shared array holds a lock, an "active" flag (a spinner row is on screen), the main thread's last beat and the
 *    console width. Every write of the main thread's LiveLine runs under the lock and stamps the beat;
 *  - the worker draws only while the flag is set AND the beat is older than `STALE_MS`, takes the lock without waiting
 *    (a busy lock skips the frame), and writes with fs.writeSync straight to the console handle, so a blocked main thread
 *    cannot hold it back. Every frame starts with `\r\x1b[K`, so the main thread's next draw simply replaces it;
 *  - `stop`, `raw` (a child's own bar) and every other step that leaves the row clear the flag first, under the lock, so a
 *    late frame can never land over a table row, a prompt or a download board.
 *
 * Only a real colour console (the process's own stdout, a TTY) gets the thread; a test, a pipe, the app's panel and
 * `FRIDAY_SPINNER_THREAD=0` keep the plain LiveLine. It starts lazily with the first spinner row and never holds the process open.
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const wt = require("node:worker_threads");

const LOCK = 0;
const ACTIVE = 1;
const BEAT = 2;
const COLUMNS = 3;
const SLOTS = 4;
/** The main thread has not drawn for this long: the worker takes over the row. */
const STALE_MS = 260;
const EVERY_MS = 110;
/** A lock the other side never frees (a crashed worker) is taken after this long. */
const STEAL_MS = 60;

const clockMs = () => Date.now() % 2_000_000_000;

/** Whether this stream can have the thread: the process's own console, with the thread switched on and the API there. */
function available(stream = process.stdout, env = process.env) {
  if (String(env.FRIDAY_SPINNER_THREAD ?? "") === "0") return false;
  if (!wt.isMainThread || typeof SharedArrayBuffer !== "function") return false;
  return Boolean(stream) && stream === process.stdout && stream.isTTY === true;
}

/**
 * The LiveLine class with the thread behind it. `Base` is `live.LiveLine`; `fd` and `Worker` are injectable for a test.
 * Instances behave exactly like the base class; the extras are `closeThread()` and `shared`.
 */
function guardedLine(Base, { fd, Worker = wt.Worker, file = __filename, staleMs = STALE_MS } = {}) {
  return class GuardedLine extends Base {
    constructor(options = {}) {
      super(options);
      this.shared = new Int32Array(new SharedArrayBuffer(SLOTS * 4));
      this.depth = 0;
      this.thread = null;
      this.threadFd = fd ?? (this.stream && Number.isInteger(this.stream.fd) ? this.stream.fd : 1);
      this.staleMs = staleMs;
      // The worker cannot read the console width: a resize while this thread is blocked reaches it through the shared slot.
      if (this.stream && typeof this.stream.on === "function") {
        this.stream.on("resize", () => {
          Atomics.store(this.shared, COLUMNS, Number(this.stream.columns) || 0);
        });
      }
    }

    /** Runs `fn` with the shared lock held (re-entrant), stamps the beat, and publishes the console width. */
    locked(fn) {
      const s = this.shared;
      if (this.depth === 0) {
        const began = Date.now();
        while (Atomics.compareExchange(s, LOCK, 0, 1) !== 0) {
          if (Date.now() - began > STEAL_MS) {
            Atomics.store(s, LOCK, 1);
            break;
          }
          Atomics.wait(s, LOCK, 1, 2);
        }
      }
      this.depth += 1;
      try {
        return fn();
      } finally {
        this.depth -= 1;
        if (this.depth === 0) {
          Atomics.store(s, BEAT, clockMs());
          Atomics.store(s, COLUMNS, Number(this.stream && this.stream.columns) || 0);
          Atomics.store(s, LOCK, 0);
          Atomics.notify(s, LOCK, 1);
        }
      }
    }

    spawnThread() {
      if (this.thread) return;
      try {
        this.thread = new Worker(file, {
          workerData: { shared: this.shared.buffer, fd: this.threadFd, staleMs: this.staleMs },
          stdout: false,
          stderr: false,
        });
        this.thread.unref();
        this.thread.on("error", () => {
          this.thread = null;
        });
        this.thread.on("exit", () => {
          this.thread = null;
        });
      } catch {
        this.thread = null;
      }
    }

    post(message) {
      try {
        this.thread?.postMessage(message);
      } catch {
        /* the thread is gone: the plain line goes on alone */
      }
    }

    closeThread() {
      Atomics.store(this.shared, ACTIVE, 0);
      const thread = this.thread;
      this.thread = null;
      if (thread) thread.terminate().catch(() => {});
    }

    start(label) {
      this.locked(() => {
        super.start(label);
        if (!this.piped) {
          this.spawnThread();
          this.post({ label: this.label, started: this.started });
          Atomics.store(this.shared, ACTIVE, 1);
        }
      });
    }

    draw() {
      return this.locked(() => super.draw());
    }

    erase() {
      return this.locked(() => super.erase());
    }

    write(text, stream) {
      return this.locked(() =>
        stream === undefined ? super.write(text) : super.write(text, stream),
      );
    }

    raw(chunk) {
      return this.locked(() => {
        Atomics.store(this.shared, ACTIVE, 0);
        return super.raw(chunk);
      });
    }

    resume(closeRow) {
      return this.locked(() => {
        const out = super.resume(closeRow);
        if (this.active && !this.piped) Atomics.store(this.shared, ACTIVE, 1);
        return out;
      });
    }

    stop(finalLine) {
      return this.locked(() => {
        Atomics.store(this.shared, ACTIVE, 0);
        return super.stop(finalLine);
      });
    }
  };
}

/* ------------------------------------------------------------------------------------------------- the worker */

function runWorker() {
  const { shared: buffer, fd, staleMs } = wt.workerData;
  const s = new Int32Array(buffer);
  const live = require("./live-console.cjs");
  const fake = {
    isTTY: true,
    get columns() {
      return Atomics.load(s, COLUMNS) || Number(process.env.FRIDAY_COLUMNS) || 100;
    },
    write() {},
  };
  // fs.writeSync sends UTF-8 bytes; a Windows console reads them in its own output code page (437 or 850 by default), so
  // there a frame is plain ASCII. Elsewhere the same glyphs as the main thread's row are used.
  const ascii = process.platform === "win32";
  const line = new live.LiveLine({
    stream: fake,
    env: process.env,
    ...(ascii ? { frames: ["|", "/", "-", "\\"] } : {}),
  });
  const safe = (text) =>
    ascii ? text.replace(/[^\x00-\x7f]/g, (c) => (c === "\u00b7" ? "-" : "?")) : text;
  wt.parentPort.on("message", (message) => {
    if (!message || typeof message.label !== "string") return;
    line.label = message.label;
    line.started = Number(message.started) || Date.now();
    line.detail = "";
    line.progress = null;
  });
  const timer = setInterval(() => {
    if (Atomics.load(s, ACTIVE) !== 1) return;
    const age = (clockMs() - Atomics.load(s, BEAT) + 2_000_000_000) % 2_000_000_000;
    if (age < staleMs) return;
    // A busy lock means the main thread is writing right now: it is not stalled, and the frame is skipped.
    if (Atomics.compareExchange(s, LOCK, 0, 1) !== 0) return;
    try {
      if (Atomics.load(s, ACTIVE) !== 1) return;
      line.tick += 1;
      fs.writeSync(fd, `\r\x1b[K${safe(line.fitted())}`);
    } catch {
      /* a console that refuses a frame costs only that frame */
    } finally {
      Atomics.store(s, LOCK, 0);
      Atomics.notify(s, LOCK, 1);
    }
  }, EVERY_MS);
  void timer;
}

if (!wt.isMainThread && wt.workerData && wt.workerData.shared instanceof SharedArrayBuffer) {
  runWorker();
}

module.exports = {
  available,
  guardedLine,
  STALE_MS,
  EVERY_MS,
  SLOTS,
  file: path.resolve(__filename),
};
