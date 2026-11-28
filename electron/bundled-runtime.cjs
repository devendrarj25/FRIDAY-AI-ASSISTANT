/**
 * First run on this PC. Staged pack.bin files stay inside the install.
 * Extraction writes only under the user runtime folder. No admin step.
 */
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync, execFile } = require("node:child_process");

const layout = require("./runtime-layout.cjs");
const archive = require("./archive-safe.cjs");
const packApi = require("./toolchain-pack.cjs");

const STAMP = ".friday-pack.json";

function sha256File(file) {
  const hash = crypto.createHash("sha256");
  hash.update(fs.readFileSync(file));
  return hash.digest("hex");
}

function defaultRun(cmd, args) {
  const result = spawnSync(cmd, args, {
    encoding: "utf8",
    windowsHide: true,
    timeout: 180000,
  });
  return {
    status: result.status,
    stdout: `${result.stdout || ""}${result.stderr || ""}`,
    error: result.error ? String(result.error.message || result.error) : "",
  };
}

function readStamp(dir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, STAMP), "utf8"));
  } catch {
    return null;
  }
}

function writeStamp(dir, stamp) {
  fs.writeFileSync(path.join(dir, STAMP), `${JSON.stringify(stamp)}\n`);
}

function quarantineMessage() {
  return "Security software may have quarantined the runtime file. Allow FRIDAY, then retry.";
}

function flattenSingleRoot(dir) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const dirs = entries.filter((entry) => entry.isDirectory() && entry.name !== STAMP);
  const files = entries.filter((entry) => entry.isFile() && entry.name !== STAMP);
  if (files.length || dirs.length !== 1) return;
  const nested = path.join(dir, dirs[0].name);
  for (const name of fs.readdirSync(nested)) {
    archive.renameWithRetry(path.join(nested, name), path.join(dir, name));
  }
  fs.rmSync(nested, { recursive: true, force: true });
}

function headerOk(file) {
  let fd = null;
  try {
    fd = fs.openSync(file, "r");
    const buf = Buffer.alloc(16);
    const read = fs.readSync(fd, buf, 0, 16, 0);
    if (read < 16) return false;
    if (buf[0] === 0x50 && buf[1] === 0x4b) return false;
    return true;
  } catch {
    return false;
  } finally {
    if (fd != null) fs.closeSync(fd);
  }
}

function proveTool(id, runtimeRoot, run) {
  const spec = layout.toolSpec(id);
  if (!spec) return { ok: false, stdout: "", error: "unknown tool" };
  if (spec.prove === "header") {
    const file = layout.entryFile(runtimeRoot, id);
    const ok = headerOk(file);
    return { ok, stdout: ok ? "header ok" : "model header is short", error: "" };
  }
  const argv = layout.proveArgv(runtimeRoot, id);
  if (!argv) return { ok: true, stdout: "", error: "" };
  const result = run(argv[0], argv.slice(1)) || {};
  const stdout = String(result.stdout || "");
  const ok = result.status === 0 && stdout.trim().length > 0;
  return { ok, stdout, error: String(result.error || "") };
}

/**
 * Put the freshly extracted `sibling` in `dest`'s place without ever leaving a half-deleted tree and
 * without ever copying: the old copy is renamed to .old-<id>-<pid>, the new one moved in, the user's
 * pip packages moved over, and the old copy deleted last. Any failure moves the old copy back; when
 * even that move fails, the old tree (with the owner's packages, which can be gigabytes) stays in
 * .old-* and settleLeftovers puts it back on the next run. It is never deleted and never duplicated.
 */
function swapInto({ id, sibling, dest, runtimeRoot, rename }) {
  const move = (from, to) => archive.renameWithRetry(from, to, rename ? { rename } : {});
  const old = path.join(runtimeRoot, `.old-${id}-${process.pid}`);
  const out = `${sibling}-out`;
  // A same-named .old-* folder the cleanup could not settle may be the only copy: leave it alone.
  if (fs.existsSync(old)) {
    return {
      ok: false,
      error: new Error(`${id}: an earlier copy still waits in ${path.basename(old)}`),
    };
  }
  const hadOld = fs.existsSync(dest);
  const drop = (folder) => {
    try {
      fs.rmSync(folder, { recursive: true, force: true });
    } catch {
      /* a leftover is removed by the next run */
    }
  };
  const restore = () => {
    try {
      if (!hadOld) return;
      // The new tree moves out first; the old one comes back only into an empty place.
      if (fs.existsSync(dest) && !move(dest, out).ok) return;
      if (move(old, dest).ok) return;
      // The old tree would not move back: keep the new one live; the old one waits in .old-*.
      if (fs.existsSync(out)) move(out, dest);
    } catch {
      /* the old copy stays in .old-* for the next run to put back */
    } finally {
      drop(out);
    }
  };
  try {
    if (hadOld) {
      const aside = move(dest, old);
      if (!aside.ok) return { ok: false, error: aside.error };
    }
    const placed = move(sibling, dest);
    if (!placed.ok) {
      restore();
      return { ok: false, error: placed.error };
    }
    const packages = path.join(old, "Lib", "site-packages");
    if (hadOld && id === "python-embed" && fs.existsSync(packages)) {
      const keep = path.join(dest, "Lib", "site-packages");
      fs.mkdirSync(path.dirname(keep), { recursive: true });
      fs.rmSync(keep, { recursive: true, force: true });
      const carried = move(packages, keep);
      if (!carried.ok) {
        restore();
        return { ok: false, error: carried.error };
      }
    }
  } catch (error) {
    restore();
    return { ok: false, error };
  }
  if (hadOld) drop(old);
  return { ok: true };
}

function materialiseOne(input) {
  const id = input.id;
  const spec = layout.toolSpec(id);
  const pack = (input.manifest.packs || []).find((item) => item.id === id);
  const now = typeof input.now === "function" ? input.now : Date.now;
  const run = input.run || defaultRun;
  const progress = input.onProgress || (() => {});
  if (!spec || !pack) {
    return { id, ok: false, step: "manifest", message: `${id} is not a bundled pack` };
  }
  const runtimeRoot = input.runtimeRoot;
  const dest = path.join(runtimeRoot, spec.dir);
  const entry = layout.entryFile(runtimeRoot, id);
  const stamp = readStamp(dest);
  if (id === "get-pip" && !input.force && entry && fs.existsSync(entry) && stamp && stamp.proved) {
    progress({ id, phase: "ready" });
    return {
      id,
      ok: true,
      step: "ready",
      file: entry,
      version: pack.version,
      source: stamp.source || "bundled pack",
      hashOk: true,
      lastRun: stamp.provedAt || null,
      proved: true,
      message: `${id} is already extracted`,
    };
  }
  if (
    !input.force &&
    stamp &&
    stamp.sha256 === pack.sha256 &&
    entry &&
    fs.existsSync(entry) &&
    (spec.prove !== "header" ? true : headerOk(entry))
  ) {
    if (stamp.proved || input.prove === false) {
      progress({ id, phase: "ready" });
      return {
        id,
        ok: true,
        step: "ready",
        file: entry,
        version: pack.version,
        source: stamp.source || "bundled pack",
        hashOk: true,
        lastRun: stamp.provedAt || null,
        proved: Boolean(stamp.proved),
        message: `${id} is already extracted`,
      };
    }
  }
  const packFile = layout.findPack(id, input.resourcesRoots || []);
  if (!packFile) {
    return {
      id,
      ok: false,
      step: "missing",
      message: `${id} pack.bin was not found under the app resources folder`,
    };
  }
  progress({ id, phase: "hash" });
  // A refresh already hashed this pack without blocking the main thread.
  const trusted = input.trustedPack === packFile;
  const hash = trusted ? pack.sha256 : sha256File(packFile);
  const bytes = trusted ? pack.bytes : fs.statSync(packFile).size;
  if (bytes !== pack.bytes || hash !== pack.sha256) {
    return {
      id,
      ok: false,
      step: "hash",
      hashOk: false,
      message: `${id} failed SHA-256 or size check`,
    };
  }
  const sibling = path.join(runtimeRoot, `.partial-${id}-${process.pid}`);
  fs.rmSync(sibling, { recursive: true, force: true });
  fs.mkdirSync(sibling, { recursive: true });
  const extract = input.extract || archive.extractArchiveFile;
  let extracted = false;
  let lastError = null;
  for (let attempt = 0; attempt < 2 && !extracted; attempt += 1) {
    try {
      progress({ id, phase: "extract", attempt });
      if (spec.kind === "file") {
        const named = path.join(sibling, spec.fileName || spec.entry);
        fs.mkdirSync(path.dirname(named), { recursive: true });
        fs.copyFileSync(packFile, named);
      } else {
        extract(packFile, sibling);
        if (spec.flatten) flattenSingleRoot(sibling);
      }
      if (id === "python-embed") packApi.writeEmbedPth(sibling);
      if (!fs.existsSync(path.join(sibling, ...spec.entry.split("/")))) {
        lastError = new Error(quarantineMessage());
        lastError.code = "EPERM";
        continue;
      }
      extracted = true;
    } catch (error) {
      lastError = error;
      const text = String(error && (error.code || error.message));
      if (!/EPERM|EBUSY|quarantine|antivirus/i.test(text)) break;
    }
  }
  if (!extracted) {
    fs.rmSync(sibling, { recursive: true, force: true });
    const code = lastError && lastError.code;
    const antivirus =
      code === "EPERM" || code === "EBUSY" || /quarantine|antivirus/i.test(String(lastError));
    return {
      id,
      ok: false,
      step: antivirus ? "antivirus" : "extract",
      message: antivirus ? quarantineMessage() : String(lastError && lastError.message),
    };
  }
  if (id === "get-pip") {
    const pythonDir = path.join(runtimeRoot, "python");
    fs.mkdirSync(pythonDir, { recursive: true });
    fs.copyFileSync(path.join(sibling, "get-pip.py"), path.join(pythonDir, "get-pip.py"));
    fs.rmSync(sibling, { recursive: true, force: true });
  } else {
    const swapped = swapInto({ id, sibling, dest, runtimeRoot, rename: input.rename });
    if (!swapped.ok || !fs.existsSync(entry)) {
      fs.rmSync(sibling, { recursive: true, force: true });
      return {
        id,
        ok: false,
        step: "extract",
        message: swapped.error
          ? String(swapped.error.message || swapped.error)
          : `${id} entry is missing`,
      };
    }
  }
  if (id === "python-embed") {
    const pipPack = (input.manifest.packs || []).find((item) => item.id === "get-pip");
    const pipFile = pipPack ? layout.findPack("get-pip", input.resourcesRoots || []) : null;
    if (
      pipFile &&
      pipPack &&
      fs.statSync(pipFile).size === pipPack.bytes &&
      sha256File(pipFile) === pipPack.sha256
    ) {
      fs.copyFileSync(pipFile, path.join(dest, "get-pip.py"));
    }
  }
  const landed = id === "get-pip" ? path.join(runtimeRoot, "python", "get-pip.py") : entry;
  if (!fs.existsSync(landed)) {
    return { id, ok: false, step: "extract", message: `${id} entry is missing after extract` };
  }
  // The pack is on disk: record it now, so a failed prove does not make it count as stale again.
  if (id !== "get-pip") {
    writeStamp(dest, {
      id,
      sha256: pack.sha256,
      version: pack.version,
      source: packFile,
      proved: false,
      provedAt: null,
      proveOut: "",
    });
  }
  let proved = false;
  let proveOut = "";
  if (input.prove !== false && (id === "python-embed" || id === "get-pip")) {
    const pythonExe = path.join(runtimeRoot, "python", "python.exe");
    const pipScript = path.join(runtimeRoot, "python", "get-pip.py");
    if (fs.existsSync(pythonExe) && fs.existsSync(pipScript)) {
      const boot = run(pythonExe, [pipScript]) || {};
      if (boot.status !== 0) {
        const text = `${boot.stdout || ""} ${boot.error || ""}`;
        return {
          id,
          ok: false,
          step: /antivirus|quarantine|EPERM/i.test(text) ? "antivirus" : "pip",
          file: landed,
          hashOk: true,
          version: pack.version,
          source: packFile,
          message: /antivirus|quarantine|EPERM/i.test(text)
            ? quarantineMessage()
            : `get-pip did not finish (${String(boot.stdout || boot.error || "no output").slice(0, 180)})`,
        };
      }
    }
  }
  if (input.prove !== false) {
    const proveId = id === "get-pip" ? "python-embed" : id;
    const result = proveTool(proveId, runtimeRoot, run);
    proved = result.ok;
    proveOut = result.stdout;
    if (!proved) {
      return {
        id,
        ok: false,
        step: "prove",
        file: landed,
        hashOk: true,
        version: pack.version,
        source: packFile,
        message: `${id} did not run (${String(result.error || result.stdout || "no output").slice(0, 180)})`,
      };
    }
  }
  const provedAt = proved ? new Date(now()).toISOString() : null;
  if (id !== "get-pip") {
    writeStamp(dest, {
      id,
      sha256: pack.sha256,
      version: pack.version,
      source: packFile,
      proved: Boolean(proved),
      provedAt,
      proveOut: String(proveOut || "").slice(0, 200),
    });
  }
  progress({ id, phase: proved ? "ready" : "extracted" });
  return {
    id,
    ok: input.prove === false ? true : Boolean(proved),
    step: proved ? "ready" : "extracted",
    file: id === "get-pip" ? path.join(runtimeRoot, "python", "get-pip.py") : entry,
    version: pack.version,
    source: packFile,
    hashOk: true,
    lastRun: provedAt,
    proved: Boolean(proved),
    message: proved ? `${id} is ready` : `${id} is extracted`,
  };
}

/** A lock older than this is a run that was killed (Setup's close-friday, power loss), not a live extraction. */
const LOCK_STALE_MS = 10 * 60 * 1000;

function processIsAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: the process exists but belongs to someone else.
    return Boolean(error && error.code === "EPERM");
  }
}

/** True when the lock file belongs to no running extraction: its process is gone, or it is too old to be one. */
function lockIsStale(lock, { now, isAlive }) {
  let owner = null;
  try {
    owner = JSON.parse(fs.readFileSync(lock, "utf8"));
  } catch {
    /* an empty or older lock file carries no pid: its age decides */
  }
  let writtenAt = Number(owner && owner.at);
  if (!Number.isFinite(writtenAt)) {
    try {
      writtenAt = fs.statSync(lock).mtimeMs;
    } catch {
      return true;
    }
  }
  if (now() - writtenAt > LOCK_STALE_MS) return true;
  return Boolean(owner && Number.isInteger(owner.pid) && !isAlive(owner.pid));
}

/** `{ fd }` when this run now owns the lock (a stale one is replaced once), else `{ error }`. */
function acquireLock(lock, deps) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = fs.openSync(lock, "wx");
      try {
        fs.writeSync(fd, JSON.stringify({ pid: process.pid, at: deps.now() }));
      } catch {
        /* an unreadable lock is judged by its age */
      }
      return { fd };
    } catch (error) {
      if (error.code !== "EEXIST" || attempt > 0 || !lockIsStale(lock, deps)) return { error };
      fs.rmSync(lock, { force: true });
    }
  }
  return { error: Object.assign(new Error("locked"), { code: "EEXIST" }) };
}

/** Temp folders a refresh in this process is still using; a cleanup never deletes them. */
const ACTIVE = new Set();

/**
 * Before a leftover `.old-<id>-<pid>` folder is deleted it may hold the only copy of something: a crash
 * between "set aside" and "move in" leaves no live folder, and a crash before the pip packages were
 * carried over leaves them behind. Put those back first; an `.old-*` folder that cannot be settled is
 * kept for the next run. Returns the leftover folders that are safe to delete.
 */
function settleLeftovers(runtimeRoot) {
  let names = [];
  try {
    names = fs.readdirSync(runtimeRoot).sort();
  } catch {
    return [];
  }
  const doomed = [];
  for (const name of names) {
    if (!name.startsWith(".partial-") && !name.startsWith(".old-")) continue;
    const full = path.join(runtimeRoot, name);
    if (ACTIVE.has(full)) continue;
    if (name.startsWith(".old-")) {
      const id = name.slice(".old-".length).replace(/-\d+(-refresh)?$/, "");
      const spec = layout.toolSpec(id);
      if (spec) {
        try {
          const live = path.join(runtimeRoot, spec.dir);
          if (!fs.existsSync(live)) {
            fs.renameSync(full, live);
            continue;
          }
          const kept = path.join(full, "Lib", "site-packages");
          const liveKept = path.join(live, "Lib", "site-packages");
          if (id === "python-embed" && fs.existsSync(kept) && !fs.existsSync(liveKept)) {
            fs.mkdirSync(path.dirname(liveKept), { recursive: true });
            fs.renameSync(kept, liveKept);
          }
        } catch {
          continue;
        }
      }
    }
    doomed.push(full);
  }
  return doomed;
}

function removeLeftoverPartials(runtimeRoot) {
  for (const full of settleLeftovers(runtimeRoot)) {
    try {
      fs.rmSync(full, { recursive: true, force: true });
    } catch {
      /* a folder held open by a scanner is retried by the next run */
    }
  }
}

function materialise(input = {}) {
  const runtimeRoot = input.runtimeRoot;
  if (!runtimeRoot)
    return { ok: false, step: "path", tools: {}, events: [], log: ["no runtime folder"] };
  fs.mkdirSync(runtimeRoot, { recursive: true });
  const lock = path.join(runtimeRoot, ".bundled-runtime.lock");
  const nowMs = () => {
    const value = typeof input.now === "function" ? Number(input.now()) : NaN;
    return Number.isFinite(value) ? value : Date.now();
  };
  const acquired = acquireLock(lock, {
    now: nowMs,
    isAlive: input.isAlive || processIsAlive,
  });
  if (acquired.error) {
    const error = acquired.error;
    if (error.code === "EEXIST") {
      return {
        ok: false,
        step: "busy",
        tools: {},
        events: [],
        log: ["another first-run is still extracting"],
      };
    }
    const denied = error.code === "EPERM" || error.code === "EACCES" || error.code === "EROFS";
    return {
      ok: false,
      step: denied ? "permission" : "path",
      tools: {},
      events: [],
      log: [
        denied
          ? "The runtime folder could not be written. A per-user folder is enough."
          : String(error.message || error),
      ],
    };
  }
  const fd = acquired.fd;
  // This run holds the lock, so no other extraction is active: the .partial-* folders an interrupted
  // run left behind are dead weight and are removed.
  removeLeftoverPartials(runtimeRoot);
  const events = [];
  const tools = {};
  const log = [];
  try {
    const manifest = input.manifest || packApi.readManifest();
    const ids = input.ids || layout.BUNDLED_IDS;
    for (const id of ids) {
      let row;
      try {
        row = materialiseOne({
          ...input,
          id,
          manifest,
          onProgress: (event) => {
            events.push(event);
            if (typeof input.onProgress === "function") input.onProgress(event);
          },
        });
      } catch (error) {
        row = {
          id,
          ok: false,
          step: "extract",
          message: String((error && error.message) || error),
        };
      }
      tools[id] = row;
      log.push(row.message);
    }
    const ok = Object.values(tools).every((row) => row.ok);
    return { ok, step: ok ? "ready" : "partial", tools, events, log };
  } finally {
    fs.closeSync(fd);
    fs.rmSync(lock, { force: true });
  }
}

const tick = () => new Promise((resolve) => setImmediate(resolve));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const fsp = fs.promises;
let inFlight = null;

/** No single off-thread extraction runs longer than this; a hung worker is stopped. */
const EXTRACT_LIMIT_MS = 10 * 60 * 1000;
/** Packs whose refresh waits for the next start (in use, locked, or a failed worker), with the reason. */
const PENDING = ".friday-refresh-pending.json";

/** The refresh running in this process, or an already resolved promise. */
function refreshing() {
  return inFlight || Promise.resolve({ refreshed: [], skipped: [] });
}

function readPending(runtimeRoot) {
  try {
    const value = JSON.parse(fs.readFileSync(path.join(runtimeRoot, PENDING), "utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

/** Record (reason) or clear (null) a pack whose refresh waits for the next start. Never throws. */
function markPending(runtimeRoot, id, reason, at) {
  try {
    const all = readPending(runtimeRoot);
    if (reason) all[id] = { reason, at: at || null };
    else if (Object.prototype.hasOwnProperty.call(all, id)) delete all[id];
    else return;
    const file = path.join(runtimeRoot, PENDING);
    if (Object.keys(all).length) fs.writeFileSync(file, `${JSON.stringify(all)}\n`);
    else fs.rmSync(file, { force: true });
  } catch {
    /* the stale stamp alone still brings the pack back next start */
  }
}

/** Mirrors archive-safe: EPERM and EACCES are lock errors only on Windows. */
function transientError(error, windows) {
  const code = error && error.code;
  if (!["EPERM", "EBUSY", "EACCES", "ENOTEMPTY", "EMFILE", "ENFILE"].includes(code)) return false;
  return windows || (code !== "EPERM" && code !== "EACCES");
}

/** A folder another process holds open (a running python.exe, whisper-server or node.exe). */
function inUseError(error) {
  return ["EBUSY", "EPERM", "EACCES"].includes(error && error.code);
}

/** renameWithRetry without the synchronous sleep: the retries wait on a timer. */
async function moveAsync(from, to, opts = {}) {
  const rename = opts.rename || fs.renameSync;
  const windows = opts.windows ?? process.platform === "win32";
  let last = null;
  for (let i = 0; i < 6; i += 1) {
    try {
      if (i) await sleep(20 * i);
      rename(from, to);
      return { ok: true };
    } catch (error) {
      last = error;
      if (!transientError(error, windows)) break;
    }
  }
  return { ok: false, error: last };
}

let extractSource = null;
const EXTRACT_WORKER = `
const { parentPort, workerData } = require("node:worker_threads");
const vm = require("node:vm");
try {
  const mod = { exports: {} };
  vm.compileFunction(workerData.source, ["require", "module", "exports"], {
    filename: workerData.filename,
  })(require, mod, mod.exports);
  mod.exports.extractArchiveFile(workerData.file, workerData.dest);
  parentPort.postMessage({ ok: true });
} catch (error) {
  parentPort.postMessage({
    ok: false,
    code: error && error.code,
    message: String((error && error.message) || error),
  });
}
`;

function defaultCreateWorker(code, options) {
  const { Worker } = require("node:worker_threads");
  return new Worker(code, options);
}

/**
 * Run the same archive-safe extractor on a worker thread. The worker gets the extractor's source text
 * (it needs only Node built-ins), so nothing has to load from inside app.asar. Only a worker that never
 * comes online (this host cannot start one) falls back to the in-thread extractor. A worker that dies
 * after it started, or runs past `limitMs`, fails the pack with code EWORKER; the worker is always
 * terminated, and awaited, before the promise settles, so the caller may remove its folder.
 */
function extractOffThread(file, dest, limitMs, createWorker = defaultCreateWorker) {
  const inThread = () => {
    archive.extractArchiveFile(file, dest);
  };
  let worker;
  try {
    if (!extractSource) {
      const filename = require.resolve("./archive-safe.cjs");
      extractSource = { filename, source: fs.readFileSync(filename, "utf8") };
    }
    worker = createWorker(EXTRACT_WORKER, {
      eval: true,
      workerData: { ...extractSource, file, dest },
    });
  } catch {
    return Promise.resolve().then(inThread);
  }
  return new Promise((resolve, reject) => {
    let online = false;
    let settled = false;
    const workerFailed = (message) => Object.assign(new Error(message), { code: "EWORKER" });
    const finish = (error, fallback = false) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      Promise.resolve()
        .then(() => worker.terminate())
        .catch(() => {})
        .then(() => {
          if (fallback) inThread();
          else if (error) throw error;
        })
        .then(resolve, reject);
    };
    const timer = setTimeout(
      () => finish(workerFailed("extraction ran past its time limit")),
      Math.max(0, limitMs),
    );
    worker.on("online", () => {
      online = true;
    });
    worker.on("message", (message) => {
      if (message && message.ok) return finish(null);
      return finish(
        Object.assign(new Error(String((message && message.message) || "extract failed")), {
          code: message && message.code,
        }),
      );
    });
    // Never online: this host cannot run a worker, so extract in this thread (slower, still correct).
    // Online and then gone (out of memory, crash): the pack fails and waits for the next start.
    worker.on("error", (error) =>
      online ? finish(workerFailed(String((error && error.message) || error))) : finish(null, true),
    );
    worker.on("exit", (code) =>
      online ? finish(workerFailed(`extract worker exited ${code}`)) : finish(null, true),
    );
  });
}

/** Extract or copy one pack into its `.partial-*` folder, with the same antivirus retry as first run. */
async function extractPartial({ id, spec, packFile, sibling, input }) {
  let lastError = null;
  const limitMs =
    Number(input.extractLimitMs) > 0 ? Number(input.extractLimitMs) : EXTRACT_LIMIT_MS;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      if (spec.kind === "file") {
        const named = path.join(sibling, spec.fileName || spec.entry);
        await fsp.mkdir(path.dirname(named), { recursive: true });
        await fsp.copyFile(packFile, named);
      } else {
        if (typeof input.extract === "function") input.extract(packFile, sibling);
        else await extractOffThread(packFile, sibling, limitMs, input.createWorker);
        if (spec.flatten) flattenSingleRoot(sibling);
      }
      if (id === "python-embed") packApi.writeEmbedPth(sibling);
      if (!fs.existsSync(path.join(sibling, ...spec.entry.split("/")))) {
        lastError = Object.assign(new Error(quarantineMessage()), { code: "EPERM" });
        continue;
      }
      return { ok: true };
    } catch (error) {
      lastError = error;
      if (error && error.code === "EWORKER") break;
      if (!/EPERM|EBUSY|quarantine|antivirus/i.test(String(error && (error.code || error.message))))
        break;
    }
  }
  return { ok: false, error: lastError };
}

/**
 * swapInto without blocking and without ever copying: the old copy goes aside, the new one moves in,
 * the pip packages are moved over, and any failure moves the old copy back. Nothing is copied, so the
 * owner's packages (torch can be gigabytes) are never duplicated: when a move fails they stay where
 * they are, in the live folder or in `.old-*`, and settleLeftovers moves them back on the next run.
 * `pending` is "in-use" when a folder could not be moved because another process holds it.
 */
async function swapIntoAsync({ id, sibling, dest, runtimeRoot, rename, windows }) {
  const opts = { rename, windows };
  const old = path.join(runtimeRoot, `.old-${id}-${process.pid}-refresh`);
  const out = `${sibling}-out`;
  // A same-named .old-* folder the cleanup could not settle may be the only copy: leave it alone.
  if (fs.existsSync(old)) return { ok: false, old, out, kept: true };
  ACTIVE.add(old);
  ACTIVE.add(out);
  const hadOld = fs.existsSync(dest);
  const restore = async () => {
    if (!hadOld) return { ok: true };
    // Move the new tree out first; the old one comes back only into an empty place.
    if (fs.existsSync(dest) && !(await moveAsync(dest, out, opts)).ok) return { ok: false };
    if ((await moveAsync(old, dest, opts)).ok) return { ok: true };
    // The old tree would not move back: keep the new one live; the old one waits in .old-*.
    if (fs.existsSync(out)) await moveAsync(out, dest, opts);
    return { ok: false };
  };
  try {
    if (hadOld) {
      const aside = await moveAsync(dest, old, opts);
      if (!aside.ok) {
        return { ok: false, error: aside.error, old, out, kept: false, ...pendingOf(aside.error) };
      }
    }
    const placed = await moveAsync(sibling, dest, opts);
    if (!placed.ok) {
      const back = await restore();
      return { ok: false, error: placed.error, old, out, kept: !back.ok };
    }
    const packages = path.join(old, "Lib", "site-packages");
    if (hadOld && id === "python-embed" && fs.existsSync(packages)) {
      const keep = path.join(dest, "Lib", "site-packages");
      await fsp.mkdir(path.dirname(keep), { recursive: true });
      await fsp.rm(keep, { recursive: true, force: true });
      const carried = await moveAsync(packages, keep, opts);
      if (!carried.ok) {
        const back = await restore();
        return { ok: false, error: carried.error, old, out, kept: !back.ok, pending: "in-use" };
      }
    }
  } catch (error) {
    const back = await restore().catch(() => ({ ok: false }));
    return { ok: false, error, old, out, kept: !back.ok };
  }
  return { ok: true, old, out, kept: false };
}

function pendingOf(error) {
  return inUseError(error) ? { pending: "in-use" } : {};
}

/** Wait briefly when the lock is held by an earlier step of this same process. */
async function acquireLockAsync(lock, deps) {
  for (let i = 0; i < 120; i += 1) {
    const got = acquireLock(lock, deps);
    if (!got.error || got.error.code !== "EEXIST") return got;
    let owner = null;
    try {
      owner = JSON.parse(fs.readFileSync(lock, "utf8"));
    } catch {
      /* an unreadable lock is someone else's */
    }
    if (!owner || owner.pid !== process.pid) return got;
    await sleep(25);
  }
  return acquireLock(lock, deps);
}

function releaseLock(acquired, lock) {
  try {
    fs.closeSync(acquired.fd);
  } catch {
    /* already closed */
  }
  fs.rmSync(lock, { force: true });
}

/**
 * The cheap check for a pack that was in use or locked at an earlier start: take the lock and move
 * the live folder aside and straight back, before any hash or extract. `{ pending }` when it still
 * cannot be replaced, `{}` when the refresh may go ahead.
 */
async function probeLive({ id, runtimeRoot, input, deps }) {
  const spec = layout.toolSpec(id);
  const dest = path.join(runtimeRoot, spec.dir);
  if (!fs.existsSync(dest)) return {};
  const acquired = await acquireLockAsync(deps.lock, deps);
  if (acquired.error) return { pending: "locked" };
  try {
    const rename = input.rename || fs.renameSync;
    const probe = path.join(runtimeRoot, `.old-${id}-${process.pid}-refresh`);
    try {
      rename(dest, probe);
    } catch (error) {
      return inUseError(error) ? { pending: "in-use" } : {};
    }
    const back = await moveAsync(probe, dest, { rename, windows: input.windows });
    // Should the move back fail, settleLeftovers puts the folder back on the next run.
    return back.ok ? {} : { pending: "in-use" };
  } finally {
    releaseLock(acquired, deps.lock);
  }
}

/**
 * Refresh one stale pack without blocking the main thread: extract (worker) or copy (async) into a
 * `.partial-*` folder, then take the lock only for the swap. Never throws past the caller's catch.
 * `{ ok, pending }`: pending names why the pack waits for the next start.
 */
async function refreshOne({
  input,
  id,
  pack,
  packFile,
  manifest,
  runtimeRoot,
  resourcesRoots,
  deps,
}) {
  const spec = layout.toolSpec(id);
  const dest = path.join(runtimeRoot, spec.dir);
  const entry = layout.entryFile(runtimeRoot, id);
  const sibling = path.join(runtimeRoot, `.partial-${id}-${process.pid}-refresh`);
  ACTIVE.add(sibling);
  let swapped = null;
  let doomed = [];
  try {
    await fsp.rm(sibling, { recursive: true, force: true });
    await fsp.mkdir(sibling, { recursive: true });
    const extracted = await extractPartial({ id, spec, packFile, sibling, input });
    if (!extracted.ok) {
      const failedWorker = extracted.error && extracted.error.code === "EWORKER";
      return { ok: false, ...(failedWorker ? { pending: "worker" } : {}) };
    }
    if (id === "get-pip") {
      const pythonDir = path.join(runtimeRoot, "python");
      await fsp.mkdir(pythonDir, { recursive: true });
      await fsp.copyFile(path.join(sibling, "get-pip.py"), path.join(pythonDir, "get-pip.py"));
      return { ok: true };
    }
    const acquired = await acquireLockAsync(deps.lock, deps);
    if (acquired.error) return { ok: false, pending: "locked" };
    try {
      doomed = settleLeftovers(runtimeRoot);
      swapped = await swapIntoAsync({
        id,
        sibling,
        dest,
        runtimeRoot,
        rename: input.rename,
        windows: input.windows,
      });
    } finally {
      releaseLock(acquired, deps.lock);
    }
    if (!swapped.ok) return { ok: false, ...(swapped.pending ? { pending: swapped.pending } : {}) };
    if (!entry || !fs.existsSync(entry)) return { ok: false };
    if (id === "python-embed") {
      const pipPack = (manifest.packs || []).find((item) => item.id === "get-pip");
      const pipFile = pipPack ? layout.findPack("get-pip", resourcesRoots) : null;
      if (
        pipFile &&
        fs.statSync(pipFile).size === pipPack.bytes &&
        (await sha256FileAsync(pipFile)) === pipPack.sha256
      ) {
        await fsp.copyFile(pipFile, path.join(dest, "get-pip.py"));
      }
    }
    // The pack is on disk: record it now, so a failed prove does not make it count as stale again.
    writeStamp(dest, {
      id,
      sha256: pack.sha256,
      version: pack.version,
      source: packFile,
      proved: false,
      provedAt: null,
      proveOut: "",
    });
    return { ok: true };
  } finally {
    await fsp.rm(sibling, { recursive: true, force: true }).catch(() => {});
    ACTIVE.delete(sibling);
    if (swapped) {
      // An old tree still holding the only copy (a restore that failed) is never deleted.
      if (!swapped.kept) doomed.push(swapped.old);
      doomed.push(swapped.out);
    }
    for (const full of doomed) {
      await fsp.rm(full, { recursive: true, force: true }).catch(() => {});
    }
    if (swapped) {
      ACTIVE.delete(swapped.old);
      ACTIVE.delete(swapped.out);
    }
  }
}

function sha256FileAsync(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    const stream = fs.createReadStream(file);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

function defaultRunAsync(cmd, args) {
  return new Promise((resolve) => {
    execFile(
      cmd,
      args,
      { encoding: "utf8", windowsHide: true, timeout: 180000 },
      (error, stdout, stderr) => {
        resolve({
          status: error ? (typeof error.code === "number" ? error.code : 1) : 0,
          stdout: `${stdout || ""}${stderr || ""}`,
          error: error ? String(error.message || error) : "",
        });
      },
    );
  });
}

/** Which extracted copies no longer match the pack shipped with this app. Reads stamps only. */
function findStale(runtimeRoot, manifest, ids) {
  const stale = [];
  const skipped = [];
  const current = [];
  for (const id of ids) {
    try {
      const spec = layout.toolSpec(id);
      const pack = (manifest.packs || []).find((item) => item.id === id);
      const entry = layout.entryFile(runtimeRoot, id);
      if (!spec || !pack || !entry) continue;
      if (!fs.existsSync(entry)) {
        skipped.push(id);
        continue;
      }
      if (id === "get-pip") {
        // get-pip has no stamp of its own: its size against the shipped pack tells.
        (fs.statSync(entry).size !== pack.bytes ? stale : current).push(id);
        continue;
      }
      const stamp = readStamp(path.join(runtimeRoot, spec.dir));
      (!stamp || stamp.sha256 !== pack.sha256 ? stale : current).push(id);
    } catch {
      skipped.push(id);
    }
  }
  return { stale, skipped, current };
}

async function proveAsync(id, runtimeRoot, runAsync) {
  const spec = layout.toolSpec(id);
  if (!spec) return false;
  if (spec.prove === "header") return headerOk(layout.entryFile(runtimeRoot, id));
  const argv = layout.proveArgv(runtimeRoot, id);
  if (!argv) return true;
  const result = (await runAsync(argv[0], argv.slice(1))) || {};
  return result.status === 0 && String(result.stdout || "").trim().length > 0;
}

async function refreshRun(input) {
  const refreshed = [];
  const skipped = [];
  const pending = [];
  await tick();
  try {
    const env = input.env || process.env;
    const runtimeRoot = input.runtimeRoot || (input.root ? path.join(input.root, "runtime") : "");
    if (!runtimeRoot || !fs.existsSync(runtimeRoot)) return { refreshed, skipped };
    const manifest = input.manifest || packApi.readManifest();
    // Stats and stamp reads only: a boot with nothing stale stops here.
    const found = findStale(runtimeRoot, manifest, input.ids || layout.BUNDLED_IDS);
    skipped.push(...found.skipped);
    for (const id of found.current) markPending(runtimeRoot, id, null);
    const stale = found.stale;
    if (!stale.length) return { refreshed, skipped };
    if (env.FRIDAY_READINESS === "1" || env.FRIDAY_BOOT_SELFTEST) {
      return { refreshed, skipped: [...skipped, ...stale], reason: "readiness" };
    }
    const resourcesRoots =
      input.resourcesRoots ||
      layout.resourceRoots({
        resourcesPath: process.resourcesPath,
        devRoot: path.join(__dirname, ".."),
        execPath: process.execPath,
        portableDir: env.PORTABLE_EXECUTABLE_DIR || "",
      });
    const prove = input.prove === undefined ? process.platform === "win32" : input.prove;
    const runAsync =
      input.runAsync ||
      (input.run ? (cmd, args) => Promise.resolve(input.run(cmd, args)) : defaultRunAsync);
    const nowMs = () => {
      const value = typeof input.now === "function" ? Number(input.now()) : NaN;
      return Number.isFinite(value) ? value : Date.now();
    };
    const deps = {
      lock: path.join(runtimeRoot, ".bundled-runtime.lock"),
      now: nowMs,
      isAlive: input.isAlive || processIsAlive,
    };
    const inUse = (id) => {
      try {
        return typeof input.inUse === "function" && Boolean(input.inUse(id));
      } catch {
        return false;
      }
    };
    const wait = (id, reason) => {
      skipped.push(id);
      pending.push(id);
      markPending(runtimeRoot, id, reason, new Date(nowMs()).toISOString());
    };
    const waiting = readPending(runtimeRoot);
    const landed = [];
    for (const id of stale) {
      await tick();
      // A pack a running process holds is never touched: the next start tries again.
      if (inUse(id)) {
        wait(id, "in-use");
        continue;
      }
      try {
        // In use or locked last time: the cheap probe first, so a still-held pack costs no hash or extract.
        if (waiting[id]) {
          const probe = await probeLive({ id, runtimeRoot, input, deps });
          if (probe.pending) {
            wait(id, probe.pending);
            continue;
          }
        }
        const pack = (manifest.packs || []).find((item) => item.id === id);
        const packFile = layout.findPack(id, resourcesRoots);
        if (!pack || !packFile) {
          skipped.push(id);
          continue;
        }
        // The big hash runs as a stream, off the main thread's critical path.
        const hash = await sha256FileAsync(packFile);
        if (hash !== pack.sha256 || fs.statSync(packFile).size !== pack.bytes) {
          skipped.push(id);
          continue;
        }
        const row = await refreshOne({
          input,
          id,
          pack,
          packFile,
          manifest,
          runtimeRoot,
          resourcesRoots,
          deps,
        });
        if (row.ok) {
          refreshed.push(id);
          landed.push(id);
          markPending(runtimeRoot, id, null);
        } else if (row.pending) {
          wait(id, row.pending);
        } else {
          skipped.push(id);
        }
      } catch {
        skipped.push(id);
      }
    }
    if (prove) {
      // Prove each landed tool off the main thread; one pip bootstrap at most, only when pip is missing.
      for (const id of landed) {
        if (id === "get-pip") continue;
        await tick();
        try {
          if (id === "python-embed") {
            const python = path.join(runtimeRoot, "python", "python.exe");
            const script = path.join(runtimeRoot, "python", "get-pip.py");
            const pip = path.join(runtimeRoot, "python", "Lib", "site-packages", "pip");
            if (fs.existsSync(python) && fs.existsSync(script) && !fs.existsSync(pip)) {
              await runAsync(python, [script]);
            }
          }
          if (await proveAsync(id, runtimeRoot, runAsync)) {
            const spec = layout.toolSpec(id);
            const dir = path.join(runtimeRoot, spec.dir);
            const stamp = readStamp(dir);
            const pack = (manifest.packs || []).find((item) => item.id === id);
            // Only when no one re-extracted the tool in the meantime.
            if (stamp && pack && stamp.sha256 === pack.sha256) {
              writeStamp(dir, {
                ...stamp,
                proved: true,
                provedAt: new Date(nowMs()).toISOString(),
              });
            }
          }
        } catch {
          /* an unproved tool stays Warning in Doctor; the next Repair proves it */
        }
      }
    }
  } catch {
    /* a refresh never stops the app */
  }
  return pending.length ? { refreshed, skipped, pending } : { refreshed, skipped };
}

/**
 * After an app update the shipped packs may differ from the copies already extracted under
 * <root>/runtime. One background refresh after first paint re-extracts every extracted copy whose
 * stamp no longer matches the shipped pack, one pack per tick; nothing at boot waits for it. The
 * extract runs on a worker thread and every copy, move and delete is asynchronous, so the main thread
 * never waits on a pack. A pack in use (`inUse`, or a live folder Windows will not let go of), a held
 * lock, or a worker that died is not replaced and is recorded in .friday-refresh-pending.json; the
 * next start probes it cheaply first. A runtime that was never extracted is left alone, one failing
 * pack never stops the others, nothing is ever copied over the owner's pip packages, nothing outside
 * <root>/runtime is written, and nothing runs in readiness mode. Never throws.
 */
function refreshStale(input = {}) {
  if (inFlight) return inFlight;
  const run = refreshRun(input).finally(() => {
    if (inFlight === run) inFlight = null;
  });
  inFlight = run;
  return run;
}

function inspect(input = {}) {
  const manifest = input.manifest || packApi.readManifest();
  const ids = input.ids || layout.BUNDLED_IDS;
  const waiting = input.runtimeRoot ? readPending(input.runtimeRoot) : {};
  const tools = ids.map((id) => {
    const pack = (manifest.packs || []).find((item) => item.id === id);
    const spec = layout.toolSpec(id);
    const file = input.runtimeRoot ? layout.entryFile(input.runtimeRoot, id) : "";
    const present = Boolean(file && fs.existsSync(file));
    const stamp =
      spec && input.runtimeRoot ? readStamp(path.join(input.runtimeRoot, spec.dir)) : null;
    let hashOk = Boolean(stamp && pack && stamp.sha256 === pack.sha256);
    if (id === "get-pip" && present && pack) {
      try {
        hashOk = sha256File(file) === pack.sha256 && fs.statSync(file).size === pack.bytes;
      } catch {
        hashOk = false;
      }
    }
    return {
      id,
      name: pack ? pack.name : id,
      version: pack ? pack.version : "",
      present,
      proved: Boolean(present && stamp && stamp.proved),
      hashOk,
      // Whether the hash was compared with the pack at all: a stamp (or, for get-pip, its own file) to compare.
      hashChecked: id === "get-pip" ? Boolean(present && pack) : Boolean(stamp && pack),
      // get-pip shares the Python folder and its stamp; name each pack's own file.
      source: layout.findPack(id, input.resourcesRoots || []) || (stamp ? stamp.source : null),
      lastRun: stamp ? stamp.provedAt : null,
      // A refresh that waits for the next start (the files were in use); gone once the copy is current.
      pending: present && !hashOk && waiting[id] ? String(waiting[id].reason || "in-use") : null,
      manual: null,
    };
  });
  return { tools };
}

function doctorRows(states) {
  return (states || []).map((state) => {
    if (state.present && state.pending) {
      return {
        id: `toolchain:${state.id}`,
        label: state.name || state.id,
        group: "Bundled runtime",
        status: "Warning",
        detail: [
          state.version ? `version ${state.version}` : "",
          "out of date, will refresh at next start",
          state.lastRun ? `last run ${state.lastRun}` : "",
        ]
          .filter(Boolean)
          .join(" · "),
        cause:
          state.pending === "worker"
            ? "The app was updated and the background refresh of this tool stopped before it finished."
            : "The app was updated while this tool was in use, so its files could not be replaced yet.",
        fix: "FRIDAY refreshes it at the next start, before the tool runs. Press Repair to do it now.",
        fixable: !state.manual,
      };
    }
    if (state.present && state.hashOk === false && state.proved === true) {
      return {
        id: `toolchain:${state.id}`,
        label: state.name || state.id,
        group: "Bundled runtime",
        status: "Warning",
        detail: [
          state.version ? `version ${state.version}` : "",
          "out of date, will refresh",
          state.lastRun ? `last run ${state.lastRun}` : "",
        ]
          .filter(Boolean)
          .join(" · "),
        cause: "The extracted copy is older than the pack shipped with this app version.",
        fix: "FRIDAY refreshes it on the next start. Press Repair to do it now.",
        fixable: !state.manual,
      };
    }
    const ready = state.proved === true;
    // A pack still inside the install is the fallback, not a fault: it is
    // extracted the first time no installed runtime is found.
    if (!ready && !state.present && state.source) {
      return {
        id: `toolchain:${state.id}`,
        label: state.name || state.id,
        group: "Bundled runtime",
        status: "Ready",
        detail: [
          state.version ? `version ${state.version}` : "",
          "staged in the install, extracted on first use when no installed runtime is found",
          `source ${state.source}`,
        ]
          .filter(Boolean)
          .join(" · "),
        cause: null,
        fix: null,
        fixable: false,
      };
    }
    const parts = [
      state.version ? `version ${state.version}` : "",
      state.source ? `source ${state.source}` : "",
      state.hashOk ? "hash OK" : state.hashChecked ? "hash differs" : "hash not checked",
      state.lastRun ? `last run ${state.lastRun}` : "not run",
    ].filter(Boolean);
    return {
      id: `toolchain:${state.id}`,
      label: state.name || state.id,
      group: "Bundled runtime",
      status: ready ? "Ready" : state.present ? "Warning" : "Missing",
      detail: parts.join(" · "),
      cause: ready
        ? null
        : state.present
          ? "The tool is on disk, but FRIDAY has not run it once to prove it works."
          : "The bundled pack is not extracted yet.",
      fix: ready
        ? null
        : state.manual ||
          (state.present
            ? "Press Repair: FRIDAY re-checks the pack and runs the tool once. Nothing is broken until that fails."
            : "Re-extract the bundled pack from the installed resources folder."),
      fixable: !ready && !state.manual,
    };
  });
}

module.exports = {
  materialise,
  refreshStale,
  refreshing,
  inspect,
  doctorRows,
  sha256File,
  quarantineMessage,
  flattenSingleRoot,
};
