/**
 * FRIDAY · shared telemetry ring (main process).
 *
 * One in-memory ring for logs, IPC traffic and performance samples. Log lines
 * are also appended to `<FRIDAY_ROOT>/logs/main.log` so the Logs page, Chat,
 * Auto Mode and a restart all see the same stream. Sampling is passive —
 * nothing here polls. Caps keep a long session from growing unbounded.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const paths = require("./friday-paths.cjs");

const LIMIT = 300;
const LEVELS = new Set(["info", "debug", "warn", "error"]);

const ring = (limit = LIMIT) => {
  const items = [];
  return {
    push(entry) {
      items.push(entry);
      if (items.length > limit) items.splice(0, items.length - limit);
      return entry;
    },
    list(count = limit) {
      return items.slice(-count);
    },
    clear() {
      items.length = 0;
    },
    get size() {
      return items.length;
    },
  };
};

const logs = ring();
const ipc = ring();
const perf = ring(120);

let seq = 0;
let ipcSeq = 0;
let hydrating = false;
let emit = () => {};

/** How often queued rows go to the page, and how many rows one message may carry. */
const BATCH_MS = 250;
const BATCH_MAX = 200;
/** A log writer flushes at most this often, or sooner past this many bytes. */
const WRITE_MS = 250;
const WRITE_BYTES = 64 * 1024;

let watchers = 0;
let queuedLogs = [];
let queuedIpc = [];
let batchTimer = null;

function init(send) {
  emit = typeof send === "function" ? send : () => {};
  watchers = 0;
  queuedLogs = [];
  queuedIpc = [];
  if (batchTimer) clearTimeout(batchTimer);
  batchTimer = null;
}

/**
 * The Logs page asks to be fed (+1) and stops (-1). With nobody watching, no row is sent to the page at all: the
 * rings keep every row, the page reads them when it opens. This keeps diagnostics off the thread Windows watches.
 */
function watch(delta) {
  watchers = Math.max(0, watchers + (delta < 0 ? -1 : 1));
  if (watchers === 0) {
    queuedLogs = [];
    queuedIpc = [];
  }
  return watchers;
}

/** Sends what is queued, one message per kind, at most BATCH_MAX rows each. */
function flush() {
  if (batchTimer) clearTimeout(batchTimer);
  batchTimer = null;
  const logsOut = queuedLogs.slice(-BATCH_MAX);
  const ipcOut = queuedIpc.slice(-BATCH_MAX);
  queuedLogs = [];
  queuedIpc = [];
  if (logsOut.length) sendToRenderer("telemetry:log-batch", logsOut);
  if (ipcOut.length) sendToRenderer("telemetry:ipc-batch", ipcOut);
}

function enqueue(kind, row) {
  if (watchers <= 0) return;
  (kind === "log" ? queuedLogs : queuedIpc).push(row);
  if (!batchTimer) {
    batchTimer = setTimeout(flush, BATCH_MS);
    if (typeof batchTimer.unref === "function") batchTimer.unref();
  }
}

function asLevel(value) {
  const level = String(value || "info").toLowerCase();
  return LEVELS.has(level) ? level : "info";
}

function nextId() {
  seq += 1;
  return `log-${seq}`;
}

function logPath() {
  try {
    return paths.logFile();
  } catch {
    return null;
  }
}

function formatLogLine(entry) {
  const iso = new Date(entry.at || Date.now()).toISOString();
  return `[${iso}] [${asLevel(entry.level)}] ${entry.source || "main"} ${String(entry.message || "")}`;
}

/** Parse one disk line (modern stamp or the older `[ISO] message` form). */
function parseLogLine(line) {
  const text = String(line || "").replace(/\s+$/, "");
  if (!text) return null;
  const modern = /^\[([^\]]+)\] \[([a-z]+)\] (\S+) ([\s\S]*)$/i.exec(text);
  if (modern) {
    const at = Date.parse(modern[1]);
    return {
      at: Number.isFinite(at) ? at : Date.now(),
      level: asLevel(modern[2]),
      source: modern[3],
      message: modern[4],
    };
  }
  const legacy = /^\[([^\]]+)\] ([\s\S]*)$/.exec(text);
  if (legacy) {
    const at = Date.parse(legacy[1]);
    return {
      at: Number.isFinite(at) ? at : Date.now(),
      level: "info",
      source: "main",
      message: legacy[2],
    };
  }
  return { at: Date.now(), level: "info", source: "main", message: text };
}

/**
 * A buffered log writer: lines wait in memory and go out in one append every WRITE_MS (or past WRITE_BYTES), never one
 * synchronous append per line on the main thread. `flushSync` is for quitting and for a crash.
 */
function createLogWriter(deps = {}) {
  const fsApi = deps.fs || fs;
  const setTimer = deps.setTimer || ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer || ((h) => clearTimeout(h));
  let pending = [];
  let bytes = 0;
  let handle = null;
  let target = null;
  let busy = null;
  const take = () => {
    const text = pending.join("");
    pending = [];
    bytes = 0;
    return text;
  };
  const writeAsync = () => {
    handle = null;
    if (busy) {
      handle = setTimer(writeAsync, WRITE_MS);
      return busy;
    }
    const text = take();
    if (!text || !target) return Promise.resolve();
    const file = target;
    busy = fsApi.promises
      .mkdir(path.dirname(file), { recursive: true })
      .then(() => fsApi.promises.appendFile(file, text, "utf8"))
      .catch(() => {
        /* logging must never take the app down */
      })
      .then(() => {
        busy = null;
      });
    return busy;
  };
  return {
    push(file, line) {
      if (target && target !== file) writeAsync();
      target = file;
      pending.push(line);
      bytes += line.length;
      if (bytes >= WRITE_BYTES) {
        if (handle) clearTimer(handle);
        void writeAsync();
      } else if (!handle) handle = setTimer(writeAsync, WRITE_MS);
    },
    flush: writeAsync,
    flushSync() {
      if (handle) clearTimer(handle);
      handle = null;
      const text = take();
      if (!text || !target) return;
      try {
        fsApi.mkdirSync(path.dirname(target), { recursive: true });
        fsApi.appendFileSync(target, text, "utf8");
      } catch {
        /* nothing left to do while quitting */
      }
    },
    get queued() {
      return pending.length;
    },
  };
}

const writer = createLogWriter();

function printsToConsole() {
  // A packaged GUI process has no reader on stdout; a blocked pipe write freezes the thread that owns the window.
  return Boolean(process.stdout && process.stdout.isTTY) || process.env.FRIDAY_DEBUG === "1";
}

function persist(entry) {
  if (hydrating) return;
  if (process.env.VITEST) return;
  // Kernel stdout is already forwarded by main.cjs; everything else prints when someone can read it.
  // Boot self-test and readiness redirect stdout. A blocking write there
  // freezes the main thread before the window mounts. Marker files carry
  // those results. A normal launch still prints.
  if (
    printsToConsole() &&
    entry.source !== "kernel" &&
    !process.env.FRIDAY_BOOT_SELFTEST &&
    process.env.FRIDAY_READINESS !== "1"
  ) {
    try {
      process.stdout.write(`${formatLogLine(entry)}\n`);
    } catch {
      /* stdout gone */
    }
  }
  const file = logPath();
  if (!file) return;
  writer.push(file, `${formatLogLine(entry)}\n`);
}

function sendToRenderer(channel, payload) {
  try {
    emit(channel, payload);
  } catch {
    /* renderer gone */
  }
}

function recordLog(level, source, message) {
  const entry = {
    id: nextId(),
    at: Date.now(),
    level: asLevel(level),
    source: String(source || "main"),
    message: String(message).slice(0, 4000),
  };
  logs.push(entry);
  persist(entry);
  enqueue("log", entry);
  return entry;
}

/** Recorded by the ipcMain wrapper for every call, success or failure. */
function recordIpc(entry) {
  ipcSeq += 1;
  const row = { id: `ipc-${ipcSeq}`, at: Date.now(), ...entry };
  ipc.push(row);
  enqueue("ipc", row);
  return row;
}

/** A reply this big is never serialised just to be counted. */
const SIZE_NODE_BUDGET = 400;

/**
 * An approximate byte size of a reply for the Logs page. Strings and buffers are exact; an object is a bounded walk
 * (a lower bound once it is large), never a JSON.stringify on the UI thread. -1 means it cannot be counted.
 */
function sizeOf(value) {
  if (value === undefined || value === null) return 0;
  if (typeof value === "string") return value.length;
  if (typeof value !== "object") return String(value).length;
  if (Buffer.isBuffer(value) || ArrayBuffer.isView(value)) return value.byteLength;
  let nodes = 0;
  let total = 0;
  const stack = [value];
  const seen = new Set();
  while (stack.length && nodes < SIZE_NODE_BUDGET) {
    const item = stack.pop();
    nodes += 1;
    if (typeof item === "string") total += item.length;
    else if (typeof item === "number" || typeof item === "boolean") total += 8;
    else if (item && typeof item === "object") {
      if (seen.has(item)) continue;
      seen.add(item);
      if (Buffer.isBuffer(item) || ArrayBuffer.isView(item)) {
        total += item.byteLength;
        continue;
      }
      if (typeof item.then === "function" || typeof item === "function") return -1;
      const keys = Array.isArray(item) ? null : Object.keys(item);
      if (keys) {
        for (const key of keys) {
          total += key.length;
          stack.push(item[key]);
        }
      } else for (const entry of item) stack.push(entry);
    }
  }
  return total;
}

function samplePerformance(extra = {}) {
  const mem = process.memoryUsage();
  return perf.push({
    at: Date.now(),
    rssMb: Math.round((mem.rss / (1024 * 1024)) * 10) / 10,
    heapMb: Math.round((mem.heapUsed / (1024 * 1024)) * 10) / 10,
    uptimeSec: Math.round(process.uptime()),
    loadAvg: Math.round((os.loadavg()[0] || 0) * 100) / 100,
    freeMemMb: Math.round(os.freemem() / (1024 * 1024)),
    ...extra,
  });
}

function readTail(file, maxBytes = 256000) {
  const stat = fs.statSync(file);
  const start = Math.max(0, stat.size - maxBytes);
  const fd = fs.openSync(file, "r");
  try {
    const buf = Buffer.alloc(stat.size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    return buf.toString("utf8");
  } finally {
    fs.closeSync(fd);
  }
}

function hydrateFromText(text) {
  hydrating = true;
  try {
    const parsed = [];
    for (const line of String(text || "").split(/\r?\n/)) {
      const entry = parseLogLine(line);
      if (entry) parsed.push(entry);
    }
    const keep = parsed.slice(-LIMIT);
    for (const entry of keep) {
      logs.push({ id: nextId(), ...entry });
    }
    return keep.length;
  } finally {
    hydrating = false;
  }
}

/** Replace the ring with the tail of `<root>/logs/main.log`. */
function hydrate() {
  logs.clear();
  seq = 0;
  const file = logPath();
  let result = { ok: true, loaded: 0, file: file || null };
  if (!paths.root() || !file) {
    sendToRenderer("telemetry:cleared", { at: Date.now(), reason: "hydrate" });
    return result;
  }
  try {
    if (!fs.existsSync(file)) {
      sendToRenderer("telemetry:cleared", { at: Date.now(), reason: "hydrate" });
      return { ok: true, loaded: 0, file };
    }
    const loaded = hydrateFromText(readTail(file));
    result = { ok: true, loaded, file };
  } catch (error) {
    result = { ok: false, loaded: 0, file, error: String(error.message || error) };
  }
  sendToRenderer("telemetry:cleared", { at: Date.now(), reason: "hydrate" });
  return result;
}

function clearLogs() {
  logs.clear();
  sendToRenderer("telemetry:cleared", { at: Date.now() });
  return { ok: true };
}

function listFiles() {
  if (!paths.root()) return { ok: false, error: "No FRIDAY workspace is selected.", files: [] };
  const file = logPath();
  if (!file) return { ok: false, error: "Log folder is not available.", files: [] };
  const dir = path.dirname(file);
  try {
    if (!fs.existsSync(dir)) return { ok: true, dir, files: [] };
    const files = [];
    const walk = (current, rel) => {
      if (files.length >= 80) return;
      let entries = [];
      try {
        entries = fs.readdirSync(current, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (files.length >= 80) return;
        const relative = rel ? `${rel}/${entry.name}` : entry.name;
        const full = path.join(current, entry.name);
        if (entry.isDirectory()) walk(full, relative);
        else if (entry.isFile()) {
          let size = 0;
          let mtime = 0;
          try {
            const st = fs.statSync(full);
            size = st.size;
            mtime = st.mtimeMs;
          } catch {
            /* skip */
          }
          files.push({ rel: relative, size, mtime });
        }
      }
    };
    walk(dir, "");
    files.sort((a, b) => b.mtime - a.mtime);
    return { ok: true, dir, files };
  } catch (error) {
    return { ok: false, dir, files: [], error: String(error.message || error) };
  }
}

function readLogFile(rel = "main.log", limit = 80000) {
  if (!paths.root()) return { ok: false, error: "No FRIDAY workspace is selected." };
  const file = logPath();
  if (!file) return { ok: false, error: "Log folder is not available." };
  const dir = path.resolve(path.dirname(file));
  const target = path.resolve(dir, String(rel || "main.log").replace(/^[\\/]+/, ""));
  if (target !== dir && !target.startsWith(dir + path.sep)) {
    return { ok: false, error: "Path escapes the logs folder." };
  }
  try {
    if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
      return { ok: false, error: "That log file is not there." };
    }
    const text = readTail(target, limit);
    return { ok: true, rel: path.relative(dir, target).replace(/\\/g, "/"), text };
  } catch (error) {
    return { ok: false, error: String(error.message || error) };
  }
}

function snapshot() {
  samplePerformance();
  return {
    at: Date.now(),
    logs: logs.list(),
    ipc: ipc.list(),
    perf: perf.list(60),
    counts: { logs: logs.size, ipc: ipc.size, perf: perf.size },
    file: logPath(),
  };
}

module.exports = {
  LIMIT,
  BATCH_MS,
  WRITE_MS,
  init,
  watch,
  flush,
  createLogWriter,
  flushLogsSync: () => writer.flushSync(),
  recordLog,
  recordIpc,
  samplePerformance,
  sizeOf,
  snapshot,
  hydrate,
  hydrateFromText,
  clearLogs,
  listFiles,
  readLogFile,
  parseLogLine,
  formatLogLine,
  logs,
  ipc,
  perf,
};
