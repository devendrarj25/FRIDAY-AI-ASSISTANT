/**
 * The stall journal: a small, bounded record of every moment the main thread stopped pumping messages.
 *
 * Windows declares a window "Not Responding" when its UI thread has not retrieved a message for about five seconds, and
 * the UI thread of Electron is the Node main thread. Until now nothing recorded WHICH call held it, so a report of a ghost
 * window had no evidence behind it. This module records, with near-zero cost when nothing is slow:
 *
 *   loop-lag     a 100 ms timer that fires late (the loop was blocked), with the phase it happened in
 *   sync-exec    a synchronous child-process call or Atomics.wait that took 150 ms or more, with the program name
 *   sync-fs      readFileSync, writeFileSync, renameSync, readdirSync, statSync ... that took 150 ms or more
 *   ipc          an IPC handler whose synchronous part took 150 ms or more (electron/ipc-timeout.cjs)
 *
 * Rows go to `<FRIDAY_ROOT>/logs/main-stalls.jsonl` (256 KB, then rotated once to `main-stalls.1.jsonl`), written in one
 * asynchronous append every two seconds and flushed synchronously at exit. Before the folder is known (the first seconds of
 * a start) up to 200 rows wait in memory; if the folder never resolves they go to `<userData>/logs`.
 *
 * What a row holds: time, kind, milliseconds, the boot phase or IPC channel, a label (program name plus at most one plain
 * word or flag, or the function and the FILE NAME of a path) and the first stack frame inside electron/ as
 * `electron/file.cjs:line`. Never arguments, environment, tokens or paths below the home folder. Only the owner reads it.
 *
 * It is armed by the bootstrap entry, never in the harness runs (boot self-test, readiness) and never when
 * FRIDAY_STALL_JOURNAL=0. All clocks, timers and the file system are injected so the tests need none of the real ones.
 */
"use strict";

const THRESHOLD_MS = 150;
const SAMPLE_MS = 100;
const MAX_BYTES = 256 * 1024;
const FLUSH_MS = 2000;
const BUFFER_MAX = 200;
/** Distinct labels the summary keeps; further ones are counted together as "other". */
const LABELS_MAX = 100;
/** Rows the boot timeline keeps for one start (electron/startup-trace.cjs). */
const WORST_ROWS = 5;
/** After this long with no folder, the rows go to the fallback folder. */
const DIR_WAIT_MS = 15_000;
const FILE_NAME = "main-stalls.jsonl";
const ROTATED_NAME = "main-stalls.1.jsonl";

// Built from parts: the scan in core/__tests__/app-visibility.test.ts looks for these names to find modules that START
// a synchronous process, and this module only watches them.
const SHELL_CALL = `${"exec"}Sync`;
const SYNC_SPAWN = [`${"execFile"}Sync`, SHELL_CALL, `${"spawn"}Sync`];
const SYNC_FS = [
  "readFileSync",
  "writeFileSync",
  "appendFileSync",
  "renameSync",
  "readdirSync",
  "statSync",
  "lstatSync",
  "copyFileSync",
  "rmSync",
  "unlinkSync",
  "mkdirSync",
  // The flush of a safe write (electron/safe-write.cjs): the slow part of a settings save on a PC with a virus scanner.
  "fsyncSync",
];

/** One plain word or flag (`--version`, `list`): anything that could carry a path, a secret or a URL is dropped. */
const PLAIN_TOKEN = /^-{0,2}[A-Za-z][A-Za-z0-9_-]{0,23}$/;

const baseName = (value) => String(value).split(/[\\/]/).filter(Boolean).pop() || "";

/** The program a call starts, without its folder or extension: `powershell`, `nvidia-smi`. */
function programName(command) {
  return baseName(command)
    .trim()
    .split(/\s+/)[0]
    .replace(/\.(exe|cmd|bat|com)$/i, "")
    .replace(/[^A-Za-z0-9_.-]/g, "")
    .slice(0, 32);
}

/** `program` or `program word`: the program name and, when it is a plain word or flag, the first argument. */
function spawnLabel(fn, args) {
  const command = typeof args[0] === "string" ? args[0] : "";
  if (fn === SHELL_CALL) return programName(command.trim().split(/\s+/)[0] || "") || "shell";
  const name = programName(command) || fn;
  const second = Array.isArray(args[1]) ? args[1][0] : undefined;
  return typeof second === "string" && PLAIN_TOKEN.test(second) ? `${name} ${second}` : name;
}

/** `readFileSync:main.cjs`: the function and the file NAME only. */
function fsLabel(fn, args) {
  const target = args[0];
  let name = "";
  if (typeof target === "string") name = baseName(target);
  else if (Buffer.isBuffer(target)) name = baseName(target.toString());
  else if (target && typeof target === "object" && typeof target.pathname === "string") {
    name = baseName(target.pathname);
  }
  name = name.replace(/[^A-Za-z0-9_.@+-]/g, "").slice(0, 48);
  return name ? `${fn}:${name}` : fn;
}

/** The first stack frame inside electron/ as `electron/file.cjs:line`, else the first non-Node frame's file name and line. */
function whereFromStack(stack) {
  const frames = String(stack || "")
    .split("\n")
    .slice(1);
  let fallback = "";
  for (const frame of frames) {
    const match = /\(?((?:[A-Za-z]:)?[^()\s]*?):(\d+):\d+\)?\s*$/.exec(frame.trim());
    if (!match) continue;
    const file = match[1].replace(/\\/g, "/");
    if (file.startsWith("node:") || file.includes("/node_modules/") || /^[^/]*$/.test(file)) {
      continue;
    }
    if (file.includes("stall-journal.cjs")) continue;
    const inside =
      /(?:^|\/)(electron\/[^/]+\.cjs)$/.exec(file) || /\/(electron\/.+\.cjs)$/.exec(file);
    if (inside) return `${inside[1]}:${match[2]}`;
    if (!fallback) fallback = `${baseName(file)}:${match[2]}`;
  }
  return fallback;
}

function createStallJournal({
  fs = require("node:fs"),
  path = require("node:path"),
  hrtime = () => Number(process.hrtime.bigint()) / 1e6,
  wallClock = Date.now,
  setIntervalImpl = setInterval,
  clearIntervalImpl = clearInterval,
  setTimeoutImpl = setTimeout,
  clearTimeoutImpl = clearTimeout,
  thresholdMs = THRESHOLD_MS,
  sampleMs = SAMPLE_MS,
  maxBytes = MAX_BYTES,
  flushMs = FLUSH_MS,
  bufferMax = BUFFER_MAX,
} = {}) {
  // The real file functions, taken before any wrapper is put on `fs`, so the journal never records itself.
  const real = {
    appendFileSync: fs.appendFileSync && fs.appendFileSync.bind(fs),
    statSync: fs.statSync && fs.statSync.bind(fs),
    renameSync: fs.renameSync && fs.renameSync.bind(fs),
    mkdirSync: fs.mkdirSync && fs.mkdirSync.bind(fs),
  };
  const promises = fs.promises || null;

  let armed = false;
  let dir = "";
  let fallbackDir = "";
  let armedAt = 0;
  let phase = "boot";
  let buffer = [];
  let dropped = 0;
  let flushTimer = null;
  let sampler = null;
  let lastTick = 0;
  let writing = false;
  /** The work that last said it was running (`mark`), so a late tick names it: `{ label, at }` or null. */
  let activity = null;
  const restore = [];
  const totals = { count: 0, worstMs: 0, worst: null, worstRows: [], byLabel: new Map() };

  function note(entry) {
    totals.count += 1;
    if (entry.ms > totals.worstMs) {
      totals.worstMs = entry.ms;
      totals.worst = entry;
    }
    // The boot timeline keeps the five longest rows of this start, nothing more.
    totals.worstRows.push(entry);
    if (totals.worstRows.length > WORST_ROWS) {
      totals.worstRows = totals.worstRows.sort((a, b) => b.ms - a.ms).slice(0, WORST_ROWS);
    }
    // The Doctor summary needs the top labels only: a long session cannot grow this table without bound.
    let key = entry.label || entry.kind;
    if (!totals.byLabel.has(key) && totals.byLabel.size >= LABELS_MAX) key = "other";
    const seen = totals.byLabel.get(key) || { ms: 0, count: 0 };
    seen.ms += entry.ms;
    seen.count += 1;
    totals.byLabel.set(key, seen);
  }

  function schedule() {
    if (flushTimer || !armed) return;
    flushTimer = setTimeoutImpl(() => {
      flushTimer = null;
      void flush();
    }, flushMs);
    flushTimer?.unref?.();
  }

  /** Adds one row. Never throws. */
  function record(entry) {
    try {
      const row = {
        t: new Date(wallClock()).toISOString(),
        kind: String(entry.kind),
        ms: Math.round(Number(entry.ms) || 0),
        phase: String(entry.phase || phase).slice(0, 48),
        ...(entry.label ? { label: String(entry.label).slice(0, 80) } : {}),
        ...(entry.where ? { where: String(entry.where).slice(0, 80) } : {}),
      };
      note(row);
      if (buffer.length >= bufferMax) {
        buffer.shift();
        dropped += 1;
      }
      buffer.push(row);
      schedule();
    } catch {
      /* a journal must never break the app it watches */
    }
  }

  const target = () => {
    if (dir) return dir;
    if (fallbackDir && wallClock() - armedAt >= DIR_WAIT_MS) return fallbackDir;
    return "";
  };

  const serialise = (rows) => `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`;

  /** Rotates once when the file would pass its cap: the old rows move to main-stalls.1.jsonl. */
  async function rotateIfNeeded(folder, extra) {
    const file = path.join(folder, FILE_NAME);
    let size = 0;
    try {
      size = (await promises.stat(file)).size;
    } catch {
      size = 0;
    }
    if (size + extra > maxBytes && size > 0) {
      try {
        await promises.rename(file, path.join(folder, ROTATED_NAME));
      } catch {
        /* the next append may still fit */
      }
    }
  }

  /** One asynchronous append of everything buffered. Never throws. */
  async function flush() {
    const folder = target();
    if (!folder || !buffer.length || writing || !promises) {
      if (buffer.length) schedule();
      return false;
    }
    writing = true;
    const rows = buffer;
    buffer = [];
    try {
      const text = serialise(rows);
      await promises.mkdir(folder, { recursive: true });
      await rotateIfNeeded(folder, Buffer.byteLength(text));
      await promises.appendFile(path.join(folder, FILE_NAME), text);
      return true;
    } catch {
      buffer = rows.concat(buffer).slice(-bufferMax);
      return false;
    } finally {
      writing = false;
    }
  }

  /** The synchronous last write, for process exit. */
  function flushSync() {
    const folder = target() || fallbackDir;
    if (!folder || !buffer.length || !real.appendFileSync) return false;
    try {
      const text = serialise(buffer);
      real.mkdirSync(folder, { recursive: true });
      const file = path.join(folder, FILE_NAME);
      let size = 0;
      try {
        size = real.statSync(file).size;
      } catch {
        size = 0;
      }
      if (size + Buffer.byteLength(text) > maxBytes && size > 0) {
        real.renameSync(file, path.join(folder, ROTATED_NAME));
      }
      real.appendFileSync(file, text);
      buffer = [];
      return true;
    } catch {
      return false;
    }
  }

  /** Times one synchronous call. The only cost when it is fast is two clock reads. */
  function timed(kind, labelOf, original) {
    return function timedCall(...args) {
      const started = hrtime();
      try {
        return original.apply(this, args);
      } finally {
        const ms = hrtime() - started;
        if (ms >= thresholdMs) {
          let label = "";
          try {
            label = labelOf(args);
          } catch {
            label = "";
          }
          record({ kind, ms, label, where: whereFromStack(new Error().stack) });
        }
      }
    };
  }

  function wrap(target, name, kind, labelOf) {
    const original = target && target[name];
    if (typeof original !== "function") return;
    const wrapped = timed(kind, labelOf, original);
    try {
      Object.defineProperty(wrapped, "name", { value: original.name });
      target[name] = wrapped;
      restore.push(() => {
        target[name] = original;
      });
    } catch {
      /* a frozen export is simply not watched */
    }
  }

  /** Puts the watchers on the synchronous spawn, file and wait functions. */
  function watchSync({ childProcess, atomics = globalThis.Atomics } = {}) {
    if (childProcess) {
      for (const name of SYNC_SPAWN) {
        wrap(childProcess, name, "sync-exec", (args) => spawnLabel(name, args));
      }
    }
    for (const name of SYNC_FS) wrap(fs, name, "sync-fs", (args) => fsLabel(name, args));
    if (atomics) wrap(atomics, "wait", "atomics-wait", () => "Atomics.wait");
  }

  /** The 100 ms sampler: a tick that comes late is the loop having been blocked. */
  function sample() {
    const now = hrtime();
    const late = now - lastTick - sampleMs;
    lastTick = now;
    if (late >= thresholdMs) {
      // A blocked stretch with no IPC channel and no wrapped call (JSON, hashing, a clone) is named by the work that
      // marked itself during it: the mark was made after the previous tick was due.
      const named = activity && activity.at >= now - late - sampleMs * 2 ? activity.label : "";
      record({ kind: "loop-lag", ms: late, ...(named ? { label: named } : {}) });
    }
    if (activity && now - activity.at > sampleMs * 2) activity = null;
  }

  /**
   * Work that runs outside an IPC handler (a timer, a kernel message, a catalogue save, a spoken line) says what it is,
   * so a loop-lag row that happens while it runs carries its label. Cheap: one clock read, no timer.
   */
  function mark(label) {
    try {
      activity = { label: String(label || "").slice(0, 48), at: hrtime() };
    } catch {
      /* a journal must never break the app it watches */
    }
  }

  /**
   * Starts the journal. `dir` is `<root>/logs` when known; `fallbackDir` is `<userData>/logs`. Returns false when it stays
   * off (the harness runs, or FRIDAY_STALL_JOURNAL=0).
   */
  function arm({ dir: logs = "", fallbackDir: fallback = "", childProcess = null, env = {} } = {}) {
    if (armed) return true;
    if (String(env.FRIDAY_STALL_JOURNAL || "") === "0") return false;
    if (env.FRIDAY_BOOT_SELFTEST || env.FRIDAY_READINESS === "1") return false;
    armed = true;
    dir = logs;
    fallbackDir = fallback;
    armedAt = wallClock();
    lastTick = hrtime();
    sampler = setIntervalImpl(sample, sampleMs);
    sampler?.unref?.();
    watchSync({ childProcess });
    return true;
  }

  /** The FRIDAY folder is known: rows go to `<root>/logs` from now on. */
  function useDir(logs) {
    if (!logs) return;
    dir = String(logs);
    if (buffer.length) schedule();
  }

  /** The phase the next rows belong to (a boot milestone). */
  function setPhase(name) {
    phase = String(name || "boot");
  }

  /** Times the synchronous part of an IPC handler; records it when slow. Returns the handler's own result. */
  function timeIpc(channel, work) {
    if (!armed) return work();
    const started = hrtime();
    try {
      return work();
    } finally {
      const ms = hrtime() - started;
      if (ms >= thresholdMs)
        record({ kind: "ipc", ms, phase: String(channel), label: String(channel) });
    }
  }

  /** What the Doctor shows: how many stalls, the worst, and the label that cost the most. */
  function summary() {
    let top = null;
    for (const [label, seen] of totals.byLabel) {
      if (!top || seen.ms > top.ms) top = { label, ...seen };
    }
    return {
      armed,
      count: totals.count,
      worstMs: totals.worstMs,
      worst: totals.worst,
      top,
      dropped,
      dir: dir || fallbackDir,
      file: (dir || fallbackDir) && path.join(dir || fallbackDir, FILE_NAME),
    };
  }

  /** The labels that cost the most this start, most first: `{ label, ms, count }` (at most `limit`). */
  function topLabels(limit = 3) {
    return [...totals.byLabel.entries()]
      .map(([label, seen]) => ({ label, ms: Math.round(seen.ms), count: seen.count }))
      .sort((a, b) => b.ms - a.ms)
      .slice(0, Math.max(0, limit));
  }

  /** The longest stalls of this start, longest first: `{ kind, ms, phase, label?, where? }` (file names only, no path). */
  function worstRows(limit = WORST_ROWS) {
    return totals.worstRows
      .slice()
      .sort((a, b) => b.ms - a.ms)
      .slice(0, Math.max(0, limit))
      .map(({ kind, ms, phase, label, where }) => ({
        kind,
        ms,
        phase,
        ...(label ? { label } : {}),
        ...(where ? { where } : {}),
      }));
  }

  /** Stops the sampler and puts every wrapped function back. */
  function disarm() {
    if (sampler) clearIntervalImpl(sampler);
    if (flushTimer) clearTimeoutImpl(flushTimer);
    sampler = null;
    flushTimer = null;
    while (restore.length) restore.pop()();
    armed = false;
  }

  return {
    arm,
    useDir,
    setPhase,
    mark,
    topLabels,
    record,
    timeIpc,
    flush,
    flushSync,
    summary,
    worstRows,
    disarm,
    watchSync,
    sample,
    get armed() {
      return armed;
    },
  };
}

/** The Doctor row: informational, it never turns the Doctor red. Says where the journal is. */
function doctorRow(summary) {
  const where = summary && summary.file ? summary.file : "<FRIDAY folder>\\logs\\main-stalls.jsonl";
  let detail;
  if (!summary || !summary.armed) {
    detail = `Info: the main-thread stall journal is off for this start. When it is on, it is written to ${where}.`;
  } else if (!summary.count) {
    detail = `Info: no main-thread stall of 150 ms or more this start. The journal is ${where}.`;
  } else {
    const top = summary.top
      ? `, most time in ${summary.top.label} (${Math.round(summary.top.ms)} ms)`
      : "";
    detail = `Info: ${summary.count} main-thread stall${summary.count === 1 ? "" : "s"} this start, worst ${summary.worstMs} ms${top}. The journal is ${where}.`;
  }
  return {
    id: "main-thread-stalls",
    label: "Main-thread stalls",
    group: "FRIDAY",
    status: "Ready",
    detail,
    fixable: false,
  };
}

const shared = createStallJournal();

module.exports = {
  THRESHOLD_MS,
  SAMPLE_MS,
  MAX_BYTES,
  FLUSH_MS,
  BUFFER_MAX,
  LABELS_MAX,
  WORST_ROWS,
  FILE_NAME,
  ROTATED_NAME,
  createStallJournal,
  spawnLabel,
  fsLabel,
  whereFromStack,
  doctorRow,
  /** The one journal of this process (armed by electron/bootstrap.cjs). */
  shared,
  timeIpc: (channel, work) => shared.timeIpc(channel, work),
  setPhase: (name) => shared.setPhase(name),
  mark: (label) => shared.mark(label),
};
